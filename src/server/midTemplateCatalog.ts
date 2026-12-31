import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';

export interface MidTemplateSlideOption {
  slideNumber: number; // 1-based index in presentation.xml
  zipPath: string;
  label: string;
  category: 'cover' | 'intro' | 'about' | 'practice' | 'optional_service' | 'bio' | 'core';
  layoutName: string;
}

export interface MidTemplateBioOption {
  key: string;
  name: string;
  roleTitle: string;
  seniorityRank: number; // 1=Managing Partner/Principal, 2=Partner, 3=Counsel, 4=Senior Associate, 5=Associate, 6=Trainee, 7=Other
  halfPageSlide?: number;
  fullPageSlides: number[];
  preview: string;
}

export interface MidTemplateCatalog {
  ok: boolean;
  fileName: string;
  totalSlides: number;
  covers: MidTemplateSlideOption[];
  aboutUs: MidTemplateSlideOption[];
  practiceAreas: MidTemplateSlideOption[];
  optionalServices: MidTemplateSlideOption[];
  biographies: MidTemplateBioOption[];
  error?: string;
}

const CATALOG_TTL_MS = 30 * 60 * 1000;
let cachedCatalog: { expiresAt: number; value: MidTemplateCatalog } | null = null;

function unescapeXml(raw: string): string {
  return String(raw ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractPlainTexts(xml: string): string[] {
  return [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
    .map((m) => unescapeXml(m[1]).trim())
    .filter(Boolean);
}

function inferSeniority(text: string): { roleTitle: string; rank: number } {
  const lower = text.toLowerCase();
  if (lower.includes('managing partner') || lower.includes('managing principal')) {
    return { roleTitle: lower.includes('managing principal') ? 'Managing Principal' : 'Managing Partner', rank: 1 };
  }
  if (lower.includes('managing attorney') || lower.includes('principal at zh')) {
    return { roleTitle: 'Managing Attorney / Principal', rank: 1 };
  }
  if (/\bpartner\b/.test(lower) || lower.includes('head of ')) {
    return { roleTitle: 'Partner', rank: 2 };
  }
  if (/\bcounsel\b/.test(lower) || lower.includes('senior corporate attorney') || lower.includes('20+ pqe')) {
    return { roleTitle: 'Counsel', rank: 3 };
  }
  if (lower.includes('senior associate')) {
    return { roleTitle: 'Senior Associate', rank: 4 };
  }
  if (/\btrainee\b/.test(lower)) {
    return { roleTitle: 'Trainee Associate', rank: 6 };
  }
  if (/\bassociate\b/.test(lower)) {
    return { roleTitle: 'Associate', rank: 5 };
  }
  return { roleTitle: 'Attorney', rank: 5 };
}

function extractPersonKeyFromBio(fullText: string): { key: string; name: string } | null {
  const clean = fullText.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const alt = clean.match(/,\s+([A-Z][a-zA-Zïéèäöü'-]+(?:\s+[A-Z][a-zA-Zïéèäöü'-]+)?)\s+(?:advises|is|serves|specializes|represents|regularly)/);
  if (alt && alt[1]) {
    const nm = alt[1].trim();
    return { key: nm.toLowerCase().split(/\s+/)[0], name: nm };
  }
  const m = clean.match(/^([A-Z][a-zA-Zïéèäöü'-]+(?:\s+[A-Z][a-zA-Zïéèäöü'-]+){0,2})\s+(?:is|serves|advises|specializes|represents|regularly|works|acts|holds|has)\b/);
  if (m && m[1]) {
    const nm = m[1].trim();
    return { key: nm.toLowerCase().split(/\s+/)[0], name: nm };
  }
  const fb = clean.match(/^([A-Z][a-zA-Zïéèäöü'-]{2,})/);
  if (fb) {
    return { key: fb[1].toLowerCase(), name: fb[1] };
  }
  return null;
}

export const MID_TEMPLATE_LOCAL_PATH = 'server-assets/proposals/templates/mid_form_template_optional_services.pptx';
export const SHORT_TEMPLATE_LOCAL_PATH = 'server-assets/proposals/templates/short_form_template.pptx';

// Canonical distinctive labels matching the full name for known partners in the Mid template
const BIO_NAME_ENRICHMENT: Record<string, string> = {
  amgad: 'Amgad Husein',
  anas: 'Anas Akel',
  chadi: 'Chadi Hourani',
  daniel: 'Daniel Xu',
  edoardo: 'Edoardo Betto',
  hayel: 'Hayel Hourani',
  julia: 'Julia Snyder',
  'mohamed abdelrehiem': 'Mohamed Abdelrehiem',
  nadim: 'Nadim Khan',
  rudolf: 'Rudolf Goldschmidt',
  salim: 'Salim Sader',
  sunita: 'Sunita Singh-Dalal',
};

// Bios whose titles sit inside a header graphic image rather than XML text
const BIO_ROLE_OVERRIDES: Record<string, { roleTitle: string; rank: number }> = {
  amgad: { roleTitle: 'Partner', rank: 2 },
  anas: { roleTitle: 'Partner', rank: 2 },
  rudolf: { roleTitle: 'Partner', rank: 2 },
  salim: { roleTitle: 'Partner', rank: 2 },
  sunita: { roleTitle: 'Partner', rank: 2 },
};

export async function getMidTemplateCatalog(forceRefresh = false): Promise<MidTemplateCatalog> {
  const now = Date.now();
  if (!forceRefresh && cachedCatalog && cachedCatalog.expiresAt > now) {
    return cachedCatalog.value;
  }

  const fullPath = path.resolve(process.cwd(), MID_TEMPLATE_LOCAL_PATH);
  let buf: Buffer;
  try {
    buf = await fs.readFile(fullPath);
  } catch (err) {
    return {
      ok: false,
      fileName: path.basename(MID_TEMPLATE_LOCAL_PATH),
      totalSlides: 0,
      covers: [],
      aboutUs: [],
      practiceAreas: [],
      optionalServices: [],
      biographies: [],
      error: `Mid form template not found at ${MID_TEMPLATE_LOCAL_PATH}: ${(err as Error).message}`,
    };
  }

  const zip = await JSZip.loadAsync(buf);
  const presXml = (await zip.file('ppt/presentation.xml')?.async('string')) || '';
  const presRelsXml = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) || '';

  const relMap = new Map<string, string>();
  for (const m of presRelsXml.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) {
    relMap.set(m[1], m[2]);
  }

  const sldIds = [...presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map((m) => m[1]);
  const layoutNameCache = new Map<string, string>();

  const covers: MidTemplateSlideOption[] = [];
  const aboutUs: MidTemplateSlideOption[] = [];
  const practiceAreas: MidTemplateSlideOption[] = [];
  const optionalServices: MidTemplateSlideOption[] = [];
  const bioMap = new Map<string, MidTemplateBioOption>();

  for (let i = 0; i < sldIds.length; i++) {
    const slideNumber = i + 1;
    const target = relMap.get(sldIds[i]) || '';
    if (!target) continue;
    const zipPath = `ppt/${target.replace(/^\/?ppt\//, '').replace(/^\/+/, '')}`;
    const relsPath = zipPath.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
    const relsXml = (await zip.file(relsPath)?.async('string')) || '';

    let layoutName = '';
    const lm = relsXml.match(/Type="[^"]*\/slideLayout"[^>]*Target="([^"]+)"/);
    if (lm) {
      const lZip = `ppt/${lm[1].replace(/^\.\.\//, '').replace(/^\/+/, '')}`;
      if (layoutNameCache.has(lZip)) {
        layoutName = layoutNameCache.get(lZip)!;
      } else {
        const lXml = (await zip.file(lZip)?.async('string')) || '';
        const nm = lXml.match(/<p:cSld\b[^>]*\bname="([^"]*)"/);
        layoutName = nm ? unescapeXml(nm[1]).trim() : '';
        layoutNameCache.set(lZip, layoutName);
      }
    }

    const cleanLabel = layoutName.replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || `Slide ${slideNumber}`;

    if (slideNumber >= 1 && slideNumber <= 20) {
      covers.push({ slideNumber, zipPath, label: cleanLabel, category: 'cover', layoutName });
    } else if (slideNumber >= 23 && slideNumber <= 26) {
      aboutUs.push({ slideNumber, zipPath, label: cleanLabel, category: 'about', layoutName });
    } else if (slideNumber >= 28 && slideNumber <= 97) {
      practiceAreas.push({ slideNumber, zipPath, label: cleanLabel, category: 'practice', layoutName });
    } else if (slideNumber >= 206) {
      optionalServices.push({
        slideNumber,
        zipPath,
        label: cleanLabel.replace(/Valude/gi, 'Value'),
        category: 'optional_service',
        layoutName,
      });
    } else if (slideNumber >= 106 && slideNumber <= 205) {
      const sXml = (await zip.file(zipPath)?.async('string')) || '';
      const texts = extractPlainTexts(sXml);
      const fullText = texts.join(' ').replace(/\s+/g, ' ').trim();
      const isHalf = /half\s*page/i.test(layoutName);
      const parsed = extractPersonKeyFromBio(fullText);
      // Continuation slides (like deal lists for Salim/Sunita) attach to the previous bio
      const looksLikeContinuation =
        !parsed ||
        /^(?:aliph|the\s+patriarch|advising\b|represented\b|representing\b)/i.test(fullText.trim()) ||
        (fullText.length < 250 && !/\b(?:is|serves|advises|specializes)\b/i.test(fullText.slice(0, 80)));

      if (looksLikeContinuation && bioMap.size > 0) {
        const lastKey = [...bioMap.keys()].pop()!;
        const prev = bioMap.get(lastKey)!;
        if (!prev.fullPageSlides.includes(slideNumber) && prev.halfPageSlide !== slideNumber) {
          prev.fullPageSlides.push(slideNumber);
        }
        continue;
      }

      if (!parsed) continue;
      // Differentiate people who share first name "Mohamed" / "Mohammed" by including first 2 words when surname present
      const firstTwo = fullText.split(/\s+/).slice(0, 2).join(' ').toLowerCase();
      const isUniqueMohamed = /^moham+ed\s+abdelrehiem/.test(firstTwo);
      let bioKey = isUniqueMohamed ? 'mohamed abdelrehiem' : parsed.key;
      let displayName = BIO_NAME_ENRICHMENT[bioKey] || parsed.name;

      // Distinguish multiple "Mohamed" / "Mohammed" associates from one another using snippet key
      if (!isUniqueMohamed && /^moham+ed$/.test(parsed.key)) {
        const roleTag = fullText.toLowerCase().includes('saudi attorney')
          ? 'disputes-ksa'
          : fullText.toLowerCase().includes('zh partners')
            ? 'zh-principal'
            : fullText.toLowerCase().includes('corporate and commercial')
              ? 'corporate'
              : 'disputes';
        bioKey = `mohamed-${roleTag}`;
        displayName =
          roleTag === 'zh-principal'
            ? 'Mohammed (ZH Partners)'
            : roleTag === 'disputes-ksa'
              ? 'Mohammed (Saudi Disputes)'
              : roleTag === 'corporate'
                ? 'Mohammed (Corporate)'
                : 'Mohamed (Disputes Associate)';
      }

      const sen = BIO_ROLE_OVERRIDES[bioKey] || inferSeniority(fullText.slice(0, 360));
      const existing = bioMap.get(bioKey);
      if (existing) {
        if (isHalf && !existing.halfPageSlide) {
          existing.halfPageSlide = slideNumber;
        } else if (!existing.fullPageSlides.includes(slideNumber)) {
          existing.fullPageSlides.push(slideNumber);
        }
        if (sen.rank < existing.seniorityRank) {
          existing.seniorityRank = sen.rank;
          existing.roleTitle = sen.roleTitle;
        }
      } else {
        bioMap.set(bioKey, {
          key: bioKey,
          name: displayName,
          roleTitle: sen.roleTitle,
          seniorityRank: sen.rank,
          halfPageSlide: isHalf ? slideNumber : undefined,
          fullPageSlides: isHalf ? [] : [slideNumber],
          preview: fullText.slice(0, 140),
        });
      }
    }
  }

  const biographies = [...bioMap.values()].sort(
    (a, b) => a.seniorityRank - b.seniorityRank || a.name.localeCompare(b.name)
  );

  const catalog: MidTemplateCatalog = {
    ok: true,
    fileName: path.basename(MID_TEMPLATE_LOCAL_PATH),
    totalSlides: sldIds.length,
    covers,
    aboutUs,
    practiceAreas,
    optionalServices,
    biographies,
  };

  cachedCatalog = { expiresAt: now + CATALOG_TTL_MS, value: catalog };
  return catalog;
}
