import JSZip from 'jszip';
import {
  formatMoney,
  type ProposalCalculationResult,
  type ProposalCurrency,
} from '../lib/pricingEngine.ts';
import type { MidTemplateCatalog } from './midTemplateCatalog.ts';

export interface MidFormSelections {
  coverSlide?: number;
  aboutUsSlides?: number[];
  practiceSlides?: number[];
  optionalServiceSlides?: number[];
  bioKeys?: string[];
  bioStyle?: 'half' | 'full';
}

export interface TemplatePopulationInput {
  format: 'short' | 'mid';
  templateBuffer: Buffer;
  templateFileName: string;
  templateSource: 'sharepoint' | 'local';
  referenceNumber: string;
  title: string;
  clientName: string;
  practiceArea: string;
  jurisdiction: string;
  office: string;
  currency: ProposalCurrency;
  matterDescription?: string;
  executiveSummary: string;
  assumptions: string[];
  requestingPartner: {
    name: string;
    title?: string;
    email?: string;
    bio?: string;
  };
  phases: Array<{
    phaseOrder: number;
    name: string;
    scopeDescription: string;
    assumptions?: string;
    timeline: string;
    feeStructure: string;
    discountPct: number;
    successFeeDescription?: string;
    successFeeTriggerPct?: number;
  }>;
  calc: ProposalCalculationResult;
  dealTitle?: string;
  proposalDate?: string;
  partnerContacts?: Array<{
    name: string;
    title?: string;
    email?: string;
    bio?: string;
    cardImageDataUri?: string;
  }>;
  firstPaymentPct?: number;
  secondPaymentWeeks?: number;
  includeHourlyRates?: boolean;
  includeCostsAndExpenses?: boolean;
  includeAssumptions?: boolean;
  hourlyRatesSchedule?: Array<{ grade: string; rate: number }>;
  version?: number;
  midSelections?: MidFormSelections;
  midCatalog?: MidTemplateCatalog | null;
}

// Authoritative fixed USD standard-rate card (matches Hourani Short & Mid templates exactly; never staff cost rates)
export const FIXED_USD_STANDARD_RATE_CARD: ReadonlyArray<{ grade: string; rate: number }> = [
  { grade: 'Partner', rate: 1150 },
  { grade: 'Counsel', rate: 990 },
  { grade: 'Senior Associate', rate: 875 },
  { grade: 'Mid-level Associate', rate: 790 },
  { grade: 'Associate', rate: 720 },
  { grade: 'Junior Associate', rate: 610 },
  { grade: 'Trainee Associate', rate: 465 },
  { grade: 'Paralegal', rate: 420 },
];

// Matches template rounding exactly (nearest $5: e.g., 990*0.9=891->890, 875*0.9=787.5->790, 790*0.9=711->710, 720*0.9=648->650)
export function roundDiscountedUsdRate(standardUsd: number, discountPct: 5 | 10 | 15): number {
  const raw = (standardUsd * (100 - discountPct)) / 100;
  return Math.round(raw / 5) * 5;
}

const noEmDash = (s: string) => String(s ?? '').replace(/\u2014/g, '-');

function escapeXml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(raw: string): string {
  return String(raw ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function buildVersionedProposalFileName(title: string, version?: number): string {
  const rawTitle = noEmDash(title || 'Fee Proposal').trim();
  const safeBase = rawTitle
    .replace(/[\\/:*?"<>|#%]+/g, ' ')
    .replace(/\.+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
    .trim() || 'Fee Proposal';
  const verNum = Number.isFinite(version) && Number(version) >= 1 ? Math.floor(Number(version)) : 1;
  return `${safeBase} v${verNum}.pptx`;
}

function formatHumanDate(isoDate?: string): string {
  const raw = String(isoDate || '').trim();
  const d = raw && /^\d{4}-\d{2}-\d{2}/.test(raw) ? new Date(`${raw.slice(0, 10)}T00:00:00Z`) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function toRoman(num: number): string {
  const pairs: Array<[number, string]> = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let n = Math.max(1, Math.min(39, Math.floor(num)));
  let out = '';
  for (const [val, sym] of pairs) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

function numberToEnglishWord(n: number): string {
  const map: Record<number, string> = {
    0: 'zero',
    1: 'one',
    2: 'two',
    3: 'three',
    4: 'four',
    5: 'five',
    6: 'six',
    7: 'seven',
    8: 'eight',
    9: 'nine',
    10: 'ten',
    12: 'twelve',
  };
  return map[n] ? `${map[n]} (${n})` : `${n}`;
}

function replaceInParagraphs(
  xml: string,
  replacements: Array<{ pattern: RegExp | string; value: string }>
): string {
  return xml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (paraXml) => {
    const runRegex = /<a:r\b[^>]*>[\s\S]*?<\/a:r>/g;
    const textMatches = [...paraXml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)];
    if (textMatches.length === 0) return paraXml;

    const applyToText = (rawText: string): string => {
      let cur = rawText;
      for (const rep of replacements) {
        if (typeof rep.pattern === 'string') {
          if (cur.includes(rep.pattern)) {
            cur = cur.split(rep.pattern).join(rep.value);
          }
        } else {
          cur = cur.replace(rep.pattern, rep.value);
        }
      }
      return cur;
    };

    const originalJoined = textMatches.map((m) => unescapeXml(m[1])).join('');
    const targetJoined = applyToText(originalJoined);
    if (targetJoined === originalJoined) return paraXml;

    // Preserve multi-run bolding whenever per-run replacement yields the exact same joined text
    const perRunReplaced = paraXml.replace(
      /(<a:t(?:\s[^>]*)?>)([\s\S]*?)(<\/a:t>)/g,
      (_full, open: string, inner: string, close: string) => {
        const next = applyToText(unescapeXml(inner));
        return `${open}${escapeXml(next)}${close}`;
      }
    );
    const afterPerRunJoined = [...perRunReplaced.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
      .map((m) => unescapeXml(m[1]))
      .join('');

    if (afterPerRunJoined === targetJoined) return perRunReplaced;

    const firstRunMatch = paraXml.match(runRegex);
    if (!firstRunMatch) return perRunReplaced;
    let firstDone = false;
    return paraXml.replace(runRegex, (runXml) => {
      if (!firstDone) {
        firstDone = true;
        return runXml.replace(
          /<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/,
          `<a:t xml:space="preserve">${escapeXml(targetJoined)}</a:t>`
        );
      }
      return runXml.replace(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/, '<a:t></a:t>');
    });
  });
}

function getShapeId(spXml: string): string | null {
  const m = spXml.match(/<p:cNvPr\b[^>]*\bid="([^"]+)"/);
  return m ? m[1] : null;
}

function getShapeText(spXml: string): string {
  return [...spXml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
    .map((m) => unescapeXml(m[1]))
    .join('');
}

function replaceShapeByPredicate(
  slideXml: string,
  predicate: (spXml: string, shapeId: string | null, shapeText: string) => boolean,
  transform: (spXml: string) => string
): string {
  return slideXml.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (spXml) => {
    if (predicate(spXml, getShapeId(spXml), getShapeText(spXml))) {
      return transform(spXml);
    }
    return spXml;
  });
}

function removeShapesByIds(slideXml: string, idsToRemove: Set<string>): string {
  if (idsToRemove.size === 0) return slideXml;
  let out = slideXml.replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, (spXml) => {
    const id = getShapeId(spXml);
    return id && idsToRemove.has(id) ? '' : spXml;
  });
  out = out.replace(/<p:graphicFrame\b[^>]*>[\s\S]*?<\/p:graphicFrame>/g, (gfXml) => {
    const id = getShapeId(gfXml);
    return id && idsToRemove.has(id) ? '' : gfXml;
  });
  return out;
}

function extractFirstRPr(xml: string): string {
  const m = xml.match(/<a:rPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:rPr>)/);
  return m ? m[0] : '<a:rPr lang="en-US" sz="1050"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr>';
}

function extractFirstPPr(xml: string): string {
  const m = xml.match(/<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/);
  return m ? m[0] : '<a:pPr/>';
}

function extractFirstEndParaRPr(xml: string): string {
  const m = xml.match(/<a:endParaRPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:endParaRPr>)/);
  return m ? m[0] : '';
}

function replaceTxBodyParagraphs(spOrCellXml: string, paragraphsXml: string[]): string {
  return spOrCellXml.replace(
    /(<p:txBody>|<a:txBody>)([\s\S]*?)(<\/p:txBody>|<\/a:txBody>)/,
    (_m, open: string, inner: string, close: string) => {
      const bodyPrMatch = inner.match(/<a:bodyPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:bodyPr>)/);
      const lstStyleMatch = inner.match(/<a:lstStyle\b[^>]*?(?:\/>|>[\s\S]*?<\/a:lstStyle>)/);
      const bodyPr = bodyPrMatch ? bodyPrMatch[0] : '<a:bodyPr/>';
      const lstStyle = lstStyleMatch ? lstStyleMatch[0] : '<a:lstStyle/>';
      return `${open}${bodyPr}${lstStyle}${paragraphsXml.join('')}${close}`;
    }
  );
}

/**
 * Strips typed bullet prefixes (-, •, *, 1., a), etc.) so the PowerPoint template's
 * native bullet style renders ONE clean bullet list without duplicate markers.
 */
function splitScopeIntoBullets(scope: string): string[] {
  const cleaned = noEmDash(scope || '').trim();
  if (!cleaned) return ['Scope of legal services as agreed with the client.'];
  const stripMarker = (s: string) =>
    s
      .replace(/^\s*(?:[•·◦▪▸►\-\*]+|\d+[.)]|[a-zA-Z][.)])\s+/, '')
      .replace(/^\s*[•·◦▪▸►]+\s*/, '')
      .trim();
  const lines = cleaned
    .split(/\r?\n+/)
    .map(stripMarker)
    .filter(Boolean);
  if (lines.length > 1) return lines;
  if (cleaned.length <= 220) return [stripMarker(cleaned)];
  return cleaned
    .split(/(?<=[.;])\s+/)
    .map(stripMarker)
    .filter(Boolean);
}

function buildPhaseRowXml(
  templateRowXml: string,
  col1Title: string,
  col1Bullets: string[],
  col2Lines: string[],
  col3Text: string,
  opts?: { isTotalRow?: boolean }
): string {
  const cellMatches = [...templateRowXml.matchAll(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g)];
  if (cellMatches.length < 3) return templateRowXml;

  let cellIdx = 0;
  return templateRowXml.replace(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g, (tcXml) => {
    const idx = cellIdx++;
    if (idx === 0) {
      const titlePara = `<a:p><a:pPr/><a:r><a:rPr lang="en-US" sz="1000" b="1"><a:solidFill><a:srgbClr val="${opts?.isTotalRow ? '1E3A5F' : '57574D'}"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(col1Title)}</a:t></a:r></a:p>`;
      const bulletParas = col1Bullets
        .map((b) => b.trim())
        .filter(Boolean)
        .map(
          (b) =>
            `<a:p><a:pPr marL="171450" indent="-171450"><a:buFont typeface="Arial"/><a:buChar char="&#x2022;"/></a:pPr><a:r><a:rPr lang="en-US" sz="950"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(b)}</a:t></a:r></a:p>`
        );
      let updated = replaceTxBodyParagraphs(tcXml, [titlePara, ...bulletParas]);
      if (opts?.isTotalRow) {
        updated = updated.replace(
          /<a:solidFill><a:schemeClr val="tx2"[\s\S]*?<\/a:schemeClr><\/a:solidFill>/,
          '<a:solidFill><a:srgbClr val="E8EEF5"/></a:solidFill>'
        );
      }
      return updated;
    }
    const lines = idx === 1 ? col2Lines.filter(Boolean) : [col3Text];
    const paras = (lines.length > 0 ? lines : ['']).map(
      (ln, li) =>
        `<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="${li === 0 ? '980' : '880'}" b="${opts?.isTotalRow || li === 0 ? '1' : '0'}"><a:solidFill><a:srgbClr val="${opts?.isTotalRow ? '1E3A5F' : '57574D'}"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(ln)}</a:t></a:r></a:p>`
    );
    let updated = replaceTxBodyParagraphs(tcXml, paras);
    if (opts?.isTotalRow) {
      updated = updated.replace(
        /<a:solidFill><a:schemeClr val="tx2"[\s\S]*?<\/a:schemeClr><\/a:solidFill>/,
        '<a:solidFill><a:srgbClr val="E8EEF5"/></a:solidFill>'
      );
    }
    return updated;
  });
}

function replaceTableRows(
  slideXml: string,
  tableIndex: number,
  buildRows: (headerRow: string, dataRowTemplate: string, allRows: string[]) => string[]
): string {
  let currentTbl = 0;
  return slideXml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/g, (tblXml) => {
    const thisIdx = currentTbl++;
    if (thisIdx !== tableIndex) return tblXml;
    const rows = [...tblXml.matchAll(/<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g)].map((m) => m[0]);
    if (rows.length < 2) return tblXml;
    const nextRows = buildRows(rows[0], rows[1], rows);
    const firstRowStart = tblXml.indexOf('<a:tr');
    const lastRowEnd = tblXml.lastIndexOf('</a:tr>') + '</a:tr>'.length;
    if (firstRowStart < 0 || lastRowEnd <= firstRowStart) return tblXml;
    return `${tblXml.slice(0, firstRowStart)}${nextRows.join('')}${tblXml.slice(lastRowEnd)}`;
  });
}

/**
 * Rebuilds the USD standard hourly-rate table dynamically with exact column widths:
 * - Always uses fixed USD standard-rate card (no staff costs!)
 * - Adds one column per distinct approved discounted-hourly tier (5%, 10%, 15%) rounded to nearest $5
 * - When no discounted-hourly phase applies, shows Standard Hourly Rate (US$) only
 */
function rebuildHourlyRatesTable(
  slideXml: string,
  clientName: string,
  discountTiers: Array<5 | 10 | 15>
): string {
  return slideXml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/g, (tblXml) => {
    if (!tblXml.includes('Standard Hourly Rate') && !tblXml.includes('Designation')) {
      return tblXml;
    }
    const gridMatch = tblXml.match(/<a:tblGrid>[\s\S]*?<\/a:tblGrid>/);
    const origCols = gridMatch ? [...gridMatch[0].matchAll(/<a:gridCol\b[^>]*\bw="(\d+)"/g)].map((m) => Number(m[1])) : [];
    const totalW = origCols.length > 0 ? origCols.reduce((s, w) => s + w, 0) : 3462492;

    const colHeaders = [
      'Designation',
      'Standard Hourly Rate (US$)',
      ...discountTiers.map((pct) => `${clientName} (${pct}% Disc., US$)`),
    ];
    const numCols = colHeaders.length;
    const firstColW = Math.round(totalW * (numCols === 2 ? 0.56 : numCols === 3 ? 0.42 : numCols === 4 ? 0.34 : 0.28));
    const remW = totalW - firstColW;
    const eachW = Math.floor(remW / (numCols - 1));
    const colWidths = colHeaders.map((_, idx) =>
      idx === 0 ? firstColW : idx === numCols - 1 ? totalW - firstColW - eachW * (numCols - 2) : eachW
    );

    const newGrid = `<a:tblGrid>${colWidths.map((w) => `<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>`;

    const cellBorders = `<a:lnL w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:lnL><a:lnR w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:lnR><a:lnT w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:lnT><a:lnB w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:lnB>`;
    const fontSz = numCols >= 5 ? 820 : numCols === 4 ? 900 : 1000;

    const headerCells = colHeaders.map(
      (hdr) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="${fontSz}" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(hdr)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="50000" marR="50000" marT="40000" marB="40000" anchor="ctr">${cellBorders}<a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill></a:tcPr></a:tc>`
    );
    const headerRow = `<a:tr h="420000">${headerCells.join('')}</a:tr>`;

    const dataRows = FIXED_USD_STANDARD_RATE_CARD.map((row, ri) => {
      const bgHex = ri % 2 === 0 ? 'F1F0EC' : 'FAF9F6';
      const vals = [
        row.grade,
        row.rate.toLocaleString('en-US'),
        ...discountTiers.map((pct) => roundDiscountedUsdRate(row.rate, pct).toLocaleString('en-US')),
      ];
      const cells = vals.map(
        (v, ci) =>
          `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${ci === 0 ? 'l' : 'ctr'}"/><a:r><a:rPr lang="en-US" sz="${fontSz}"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(v)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="50000" marR="50000" marT="32000" marB="32000" anchor="ctr">${cellBorders}<a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill></a:tcPr></a:tc>`
      );
      return `<a:tr h="315000">${cells.join('')}</a:tr>`;
    });

    let updated = tblXml.replace(/<a:tblGrid>[\s\S]*?<\/a:tblGrid>/, newGrid);
    const firstRowStart = updated.indexOf('<a:tr');
    const lastRowEnd = updated.lastIndexOf('</a:tr>') + '</a:tr>'.length;
    return `${updated.slice(0, firstRowStart)}${headerRow}${dataRows.join('')}${updated.slice(lastRowEnd)}`;
  });
}

function paginatePhases<T extends { scopeDescription: string; name: string }>(
  phases: T[],
  maxCharsPerSlide = 950,
  maxPhasesPerSlide = 3
): T[][] {
  if (phases.length === 0) return [];
  const pages: T[][] = [];
  let cur: T[] = [];
  let curWeight = 0;

  for (const ph of phases) {
    const bullets = splitScopeIntoBullets(ph.scopeDescription);
    const weight = Math.max(180, ph.name.length + bullets.join(' ').length + 80);
    if (cur.length > 0 && (cur.length >= maxPhasesPerSlide || curWeight + weight > maxCharsPerSlide)) {
      pages.push(cur);
      cur = [];
      curWeight = 0;
    }
    cur.push(ph);
    curWeight += weight;
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}

function paginateAssumptions(items: string[], maxItemsPerSlide = 8, maxCharsPerSlide = 1450): string[][] {
  const clean = items.map((x) => noEmDash(x).trim()).filter(Boolean);
  if (clean.length === 0) return [];
  const pages: string[][] = [];
  let cur: string[] = [];
  let curChars = 0;
  for (const item of clean) {
    if (cur.length > 0 && (cur.length >= maxItemsPerSlide || curChars + item.length > maxCharsPerSlide)) {
      pages.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += item.length;
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}

function parseDataUri(uri: string): { mime: string; ext: string; buffer: Buffer } | null {
  const m = String(uri || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
  if (!m) return null;
  const mimeRaw = m[1].toLowerCase();
  const ext = mimeRaw.includes('jpeg') || mimeRaw.includes('jpg') ? 'jpg' : mimeRaw.includes('webp') ? 'webp' : 'png';
  const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const buffer = Buffer.from(m[2], 'base64');
  return buffer.length > 0 ? { mime, ext, buffer } : null;
}

function renderContactElement(
  c: { name: string; title?: string; email?: string; bio?: string; rId?: string },
  idBase: number,
  x: number,
  y: number,
  w: number,
  h: number
): string {
  if (c.rId) {
    return `<p:pic>
        <p:nvPicPr>
          <p:cNvPr id="${idBase}" name="${escapeXml(c.name)} Contact Card"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="${c.rId}"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
        </p:spPr>
      </p:pic>`;
  }
  const bioLine = c.bio
    ? `<a:p><a:pPr><a:spcBef><a:spcPts val="600"/></a:spcBef></a:pPr><a:r><a:rPr lang="en-US" sz="950"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(noEmDash(c.bio).slice(0, 420))}</a:t></a:r></a:p>`
    : '';
  const emailLine = c.email
    ? `<a:p><a:r><a:rPr lang="en-US" sz="1000"><a:solidFill><a:srgbClr val="334155"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(c.email)}</a:t></a:r></a:p>`
    : '';

  return `<p:sp>
        <p:nvSpPr><p:cNvPr id="${idBase}" name="${escapeXml(c.name)} Card BG"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill>
          <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="${idBase + 100}" name="${escapeXml(c.name)} Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="91440" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="B8934A"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="${idBase + 200}" name="${escapeXml(c.name)} Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${x + 260000}" y="${y + 200000}"/><a:ext cx="${w - 420000}" cy="${h - 320000}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" anchor="ctr" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="1500" b="1"><a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(noEmDash(c.name))}</a:t></a:r></a:p>
          <a:p><a:r><a:rPr lang="en-US" sz="1050" b="1"><a:solidFill><a:srgbClr val="B8934A"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(noEmDash(c.title || 'Partner'))}</a:t></a:r></a:p>
          ${emailLine}
          ${bioLine}
        </p:txBody>
      </p:sp>`;
}

function buildKeyContactsSlideXml(params: {
  slideNumber: number;
  contacts: Array<{ name: string; title?: string; email?: string; bio?: string; rId?: string }>;
  slideWidthEmu: number;
  slideHeightEmu: number;
}): string {
  const { slideNumber, contacts, slideWidthEmu, slideHeightEmu } = params;
  const marginX = 457200;
  const usableW = slideWidthEmu - marginX * 2;
  const gapY = 260000;
  const headerBottomY = 1480000;
  const footerTopY = slideHeightEmu - 620000;
  const availableH = Math.max(2000000, footerTopY - headerBottomY);
  const count = Math.min(3, Math.max(1, contacts.length));

  const cardShapes: string[] = [];
  let nextId = 20;

  if (count === 1) {
    const c = contacts[0];
    const cardW = Math.min(usableW, 5600000);
    const cardX = Math.round((slideWidthEmu - cardW) / 2);
    const cardH = Math.min(availableH, 5200000);
    const cardY = headerBottomY + 250000;
    cardShapes.push(renderContactElement(c, nextId++, cardX, cardY, cardW, cardH));
  } else {
    const cardH = Math.floor((availableH - gapY * (count - 1)) / count);
    const maxCardH = Math.min(cardH, count === 2 ? 3600000 : 2550000);
    contacts.slice(0, 3).forEach((c, idx) => {
      const cardY = headerBottomY + idx * (maxCardH + gapY);
      cardShapes.push(renderContactElement(c, nextId++, marginX, cardY, usableW, maxCardH));
    });
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Top Gold Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="${slideWidthEmu}" cy="91440"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="B8934A"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Contacts Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="520000"/><a:ext cx="${usableW}" cy="460000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="2200" b="1"><a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t>${count > 1 ? 'Key Contacts' : 'Key Contact'}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Contacts Subtitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="990000"/><a:ext cx="${usableW}" cy="280000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="1050"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t>Your primary points of contact at Hourani &amp; Partners</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="5" name="Divider"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="1310000"/><a:ext cx="1200000" cy="30000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="B8934A"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
      </p:sp>
      ${cardShapes.join('\n      ')}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="9" name="Slide Footer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="${slideHeightEmu - 440000}"/><a:ext cx="${usableW}" cy="240000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:pPr algn="r"/><a:r><a:rPr lang="en-US" sz="900"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t>${slideNumber}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildAssumptionsContinuationSlideXml(params: {
  slideNumber: number;
  items: string[];
  slideWidthEmu: number;
  slideHeightEmu: number;
}): string {
  const { slideNumber, items, slideWidthEmu, slideHeightEmu } = params;
  const marginX = 457200;
  const usableW = slideWidthEmu - marginX * 2;
  const paras = items
    .map(
      (line) =>
        `<a:p><a:pPr marL="188913" indent="-188913"><a:spcAft><a:spcPts val="700"/></a:spcAft><a:buFont typeface="Arial"/><a:buChar char="&#x2022;"/></a:pPr><a:r><a:rPr lang="en-US" sz="1020"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(line)}</a:t></a:r></a:p>`
    )
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Top Gold Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="${slideWidthEmu}" cy="91440"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="B8934A"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Assumptions Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="580000"/><a:ext cx="${usableW}" cy="400000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="1800" b="1"><a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t>Assumptions (Continued)</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Assumptions Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="1180000"/><a:ext cx="${usableW}" cy="${slideHeightEmu - 1850000}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          ${paras}
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="9" name="Slide Footer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${marginX}" y="${slideHeightEmu - 440000}"/><a:ext cx="${usableW}" cy="240000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
          <a:lstStyle/>
          <a:p><a:pPr algn="r"/><a:r><a:rPr lang="en-US" sz="900"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t>${slideNumber}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function ensureContentTypeDefault(contentTypesXml: string, ext: string, mime: string): string {
  const re = new RegExp(`Extension="${ext}"`, 'i');
  if (re.test(contentTypesXml)) return contentTypesXml;
  return contentTypesXml.replace('</Types>', `<Default Extension="${ext}" ContentType="${mime}"/></Types>`);
}

function ensureContentTypeOverride(contentTypesXml: string, partName: string, contentType: string): string {
  if (contentTypesXml.includes(`PartName="${partName}"`)) return contentTypesXml;
  return contentTypesXml.replace('</Types>', `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`);
}

function resolveRelTarget(sourceZipPath: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = sourceZipPath.split('/');
  parts.pop();
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/**
 * Safely prunes unreferenced slides and media files from a huge template deck (like the 26 MB Mid form)
 * so the exported presentation is compact and fast to save to SharePoint, with zero broken relationships.
 */
async function pruneUnreferencedParts(zip: JSZip, keptSlideZipPaths: string[]): Promise<void> {
  const keptSlideSet = new Set(keptSlideZipPaths);
  const referencedMedia = new Set<string>();
  const visitedParts = new Set<string>();
  const queue: string[] = [...keptSlideZipPaths];

  while (queue.length > 0) {
    const part = queue.shift()!;
    if (visitedParts.has(part)) continue;
    visitedParts.add(part);

    const lastSlash = part.lastIndexOf('/');
    const dir = lastSlash >= 0 ? part.slice(0, lastSlash) : '';
    const base = lastSlash >= 0 ? part.slice(lastSlash + 1) : part;
    const relsPath = dir ? `${dir}/_rels/${base}.rels` : `_rels/${base}.rels`;
    const relsFile = zip.file(relsPath);
    if (!relsFile) continue;

    const relsXml = await relsFile.async('string');
    for (const m of relsXml.matchAll(/<Relationship\b[^>]*\bTarget="([^"]+)"(?:[^>]*\bTargetMode="([^"]+)")?/g)) {
      if (m[2] && m[2].toLowerCase() === 'external') continue;
      const resolved = resolveRelTarget(part, m[1]);
      if (resolved.startsWith('ppt/media/')) {
        referencedMedia.add(resolved);
      } else if (
        resolved.startsWith('ppt/slideLayouts/') ||
        resolved.startsWith('ppt/slideMasters/') ||
        resolved.startsWith('ppt/theme/') ||
        resolved.startsWith('ppt/charts/') ||
        resolved.startsWith('ppt/notesSlides/') ||
        resolved.startsWith('ppt/embeddings/')
      ) {
        if (resolved.endsWith('.xml') && !visitedParts.has(resolved)) {
          queue.push(resolved);
        } else {
          referencedMedia.add(resolved);
        }
      }
    }
  }

  let contentTypesXml = (await zip.file('[Content_Types].xml')?.async('string')) || '';
  const removedSlidePaths = new Set<string>();

  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name];
    if (!entry || entry.dir) continue;
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name) && !keptSlideSet.has(name)) {
      removedSlidePaths.add(name);
      zip.remove(name);
      zip.remove(name.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels');
      contentTypesXml = contentTypesXml.replace(
        new RegExp(`<Override\\b[^>]*PartName="/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`, 'g'),
        ''
      );
    } else if (name.startsWith('ppt/media/') && !referencedMedia.has(name)) {
      zip.remove(name);
    }
  }

  if (removedSlidePaths.size > 0) {
    const presRelsXml = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) || '';
    if (presRelsXml) {
      const cleanedPresRels = presRelsXml.replace(/<Relationship\b[^>]*\/>/g, (tag) => {
        const tm = tag.match(/\bTarget="([^"]+)"/);
        if (!tm) return tag;
        const resolved = resolveRelTarget('ppt/presentation.xml', tm[1]);
        if (removedSlidePaths.has(resolved)) return '';
        return tag;
      });
      zip.file('ppt/_rels/presentation.xml.rels', cleanedPresRels);
    }
  }

  if (contentTypesXml) {
    zip.file('[Content_Types].xml', contentTypesXml);
  }
}

function getPhaseFeeDisplayLines(
  ph: TemplatePopulationInput['phases'][number],
  calc: ProposalCalculationResult,
  currency: ProposalCurrency
): string[] {
  const cp = calc.phases.find((x) => x.phaseOrder === ph.phaseOrder);
  const feeVal = cp ? cp.effectiveFee : 0;

  if (ph.feeStructure === 'standard_hourly') {
    // Never show an estimated-fee tally in hourly phase rows!
    return ['Standard Hourly Rates', '(per USD rate card)'];
  }
  if (ph.feeStructure === 'discounted_hourly') {
    // Never show an estimated-fee tally in hourly phase rows!
    const disc = [5, 10, 15].includes(Number(ph.discountPct)) ? Number(ph.discountPct) : 10;
    return ['Discounted Hourly Rates', `(${disc}% discount on USD rates)`];
  }
  if (ph.feeStructure === 'success_fee') {
    const lines = ['Success Fee'];
    if (typeof ph.successFeeTriggerPct === 'number' && ph.successFeeTriggerPct > 0) {
      lines.push(`${ph.successFeeTriggerPct}%`);
    }
    if (ph.successFeeDescription?.trim()) {
      lines.push(noEmDash(ph.successFeeDescription.trim()).slice(0, 180));
    }
    return lines;
  }
  if (ph.feeStructure === 'fee_estimate') {
    return ['Fee Estimate', formatMoney(feeVal, currency)];
  }
  // Fixed fee
  return [formatMoney(feeVal, currency)];
}

function mergeAssumptions(templateTexts: string[], proposalAssumptions: string[], phaseAssumptions: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  const push = (raw: string) => {
    const t = noEmDash(raw).replace(/\s+/g, ' ').trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(t);
  };
  for (const t of templateTexts) push(t);
  for (const t of proposalAssumptions) push(t);
  for (const t of phaseAssumptions) push(t);
  return merged;
}

function extractTemplateGeneralAssumptions(slideXml: string): string[] {
  const out: string[] = [];
  for (const spMatch of slideXml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)) {
    const text = getShapeText(spMatch[0]).toLowerCase();
    if (
      text.includes('we will only advise in respect') ||
      text.includes('financial, tax and/or zakat')
    ) {
      for (const pMatch of spMatch[0].matchAll(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g)) {
        const pt = [...pMatch[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
          .map((m) => unescapeXml(m[1]))
          .join('')
          .trim();
        if (pt) out.push(pt);
      }
    }
  }
  return out;
}

export async function populateProposalTemplatePptx(input: TemplatePopulationInput): Promise<{
  buffer: Buffer;
  fileName: string;
  templateSource: 'sharepoint' | 'local';
  templateFileName: string;
  validation: {
    totalFee: number;
    currency: ProposalCurrency;
    phaseCount: number;
    assumptionCount: number;
    format: 'short' | 'mid';
    checksPassed: boolean;
  };
}> {
  const zip = await JSZip.loadAsync(input.templateBuffer);

  const clientName = noEmDash(input.clientName || 'Client').trim();
  const proposalTitle = noEmDash(input.title || 'Fee Proposal').trim();
  const displayDealTitle = noEmDash(input.dealTitle || proposalTitle).trim();
  // Short matter description for introduction (concise phrase, NOT a lengthy narrative)
  const rawShortDesc = noEmDash(
    input.matterDescription?.trim() ||
      input.executiveSummary?.trim().split(/\r?\n/)[0] ||
      proposalTitle
  ).trim();
  const matterDescription = rawShortDesc.length > 160 ? `${rawShortDesc.slice(0, 157).trim()}...` : rawShortDesc;

  const formattedDate = formatHumanDate(input.proposalDate);
  const jurisdiction = noEmDash(input.jurisdiction || 'United Arab Emirates').trim();

  const firstPct =
    typeof input.firstPaymentPct === 'number' && Number.isFinite(input.firstPaymentPct)
      ? Math.max(0, Math.min(100, Math.round(input.firstPaymentPct)))
      : 50;
  const secondPct = Math.max(0, 100 - firstPct);
  const secondWeeks =
    typeof input.secondPaymentWeeks === 'number' && Number.isFinite(input.secondPaymentWeeks)
      ? Math.max(0, Math.round(input.secondPaymentWeeks))
      : 4;
  const weeksPhrase = `${numberToEnglishWord(secondWeeks)} week${secondWeeks === 1 ? '' : 's'}`;

  const includeHourlyRates = input.includeHourlyRates !== false;
  const includeCostsAndExpenses = input.includeCostsAndExpenses !== false;
  const includeAssumptions = input.includeAssumptions !== false;

  const fixedPhases = input.phases.filter((p) => p.feeStructure === 'fixed_fee');
  const variablePhases = input.phases.filter((p) => p.feeStructure !== 'fixed_fee');

  // Distinct approved discounted-hourly tiers (5%, 10%, 15%) actually used on proposal phases
  const discountTiersSet = new Set<5 | 10 | 15>();
  for (const ph of input.phases) {
    if (ph.feeStructure === 'discounted_hourly') {
      const pct = Number(ph.discountPct);
      if (pct === 5 || pct === 10 || pct === 15) discountTiersSet.add(pct);
      else discountTiersSet.add(10);
    }
  }
  const discountTiers = [...discountTiersSet].sort((a, b) => a - b) as Array<5 | 10 | 15>;

  const phaseAssumptions = input.phases
    .flatMap((p) => String(p.assumptions || '').split(/\r?\n+/))
    .map((a) => a.replace(/^\s*(?:[•·◦▪\-\*]+|\d+[.)])\s+/, '').trim())
    .filter(Boolean);

  const presXmlPath = 'ppt/presentation.xml';
  const presRelsPath = 'ppt/_rels/presentation.xml.rels';
  let presXml = await zip.file(presXmlPath)?.async('string');
  let presRelsXml = await zip.file(presRelsPath)?.async('string');
  let contentTypesXml = (await zip.file('[Content_Types].xml')?.async('string')) || '';
  if (!presXml || !presRelsXml) {
    throw new Error('Template PPTX is missing presentation.xml or relationships.');
  }

  const sldSzMatch = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  const slideWidthEmu = sldSzMatch ? Number(sldSzMatch[1]) : 7559675;
  const slideHeightEmu = sldSzMatch ? Number(sldSzMatch[2]) : 10691813;

  const relMap = new Map<string, string>();
  for (const m of presRelsXml.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) {
    relMap.set(m[1], m[2]);
  }
  const allSlideEntries = [...presXml.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"[^>]*\br:id="([^"]+)"/g)].map(
    (m, i) => ({
      slideNumber: i + 1,
      sldId: m[1],
      rId: m[2],
      target: relMap.get(m[2]) || '',
      zipPath: `ppt/${(relMap.get(m[2]) || '').replace(/^\/?ppt\//, '').replace(/^\/+/, '')}`,
    })
  );

  // Determine next free IDs for any added continuation / Key Contacts slides
  let nextSlideFileNum =
    Math.max(
      0,
      ...Object.keys(zip.files).map((p) => {
        const m = p.match(/^ppt\/slides\/slide(\d+)\.xml$/);
        return m ? Number(m[1]) : 0;
      })
    ) + 1;
  let nextPresRIdNum =
    Math.max(0, ...[...presRelsXml.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]))) + 1;
  let nextSldIdNum =
    Math.max(300, ...allSlideEntries.map((e) => Number(e.sldId) || 0)) + 1;

  const addNewSlideToPackage = (slideXml: string, relsEntries: string[], partBaseName?: string) => {
    const num = nextSlideFileNum++;
    const zipPath = `ppt/slides/slide${num}.xml`;
    const rId = `rId${nextPresRIdNum++}`;
    const sldId = String(nextSldIdNum++);
    zip.file(zipPath, slideXml);
    zip.file(
      `ppt/slides/_rels/slide${num}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relsEntries.join('')}</Relationships>`
    );
    presRelsXml = (presRelsXml ?? '').replace(
      '</Relationships>',
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/></Relationships>`
    );
    contentTypesXml = ensureContentTypeOverride(
      contentTypesXml,
      `/${zipPath}`,
      'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
    );
    void partBaseName;
    return { sldId, rId, zipPath };
  };

  const commonReplacements: Array<{ pattern: RegExp | string; value: string }> = [
    { pattern: /Add a Title Related to the Deal/gi, value: displayDealTitle },
    { pattern: /Prepared for \(company name\)/gi, value: `Prepared for ${clientName}` },
    { pattern: /Prepared for \{client name\}/gi, value: `Prepared for ${clientName}` },
    { pattern: /XX\s+Month\s+20\d{2}/gi, value: formattedDate },
    { pattern: /\{client name\}/gi, value: clientName },
    { pattern: /\{clients name\}/gi, value: clientName },
    { pattern: /\{client's name\}/gi, value: clientName },
    { pattern: /\{company name\}/gi, value: clientName },
    { pattern: /\{Matter description\}/gi, value: matterDescription },
    { pattern: /\{matter name\}/gi, value: proposalTitle },
    { pattern: /\{deal title\}/gi, value: displayDealTitle },
    { pattern: /\{date\}/gi, value: formattedDate },
    { pattern: /\{proposal date\}/gi, value: formattedDate },
    { pattern: /\{reference\}/gi, value: input.referenceNumber },
    { pattern: /Saudi Arabia\/United Arab Emirates/gi, value: jurisdiction },
    { pattern: /United Arab Emirates\/Saudi Arabia/gi, value: jurisdiction },
    { pattern: /the laws of the United Arab Emirates/gi, value: `the laws of ${jurisdiction}` },
    // Remove redundant "(Fixed Fee)" wording from Scope & Fee slide intro per spec
    { pattern: /\(Fixed Fee\)\s*/gi, value: '' },
    { pattern: /equivalent to 50% of the Fixed Fee/gi, value: `equivalent to ${firstPct}% of the Fixed Fee` },
    { pattern: /remaining 50% of the Fixed Fee/gi, value: `remaining ${secondPct}% of the Fixed Fee` },
    { pattern: /four \(4\) weeks from the commencement/gi, value: `${weeksPhrase} from the commencement` },
    { pattern: /Scope of Work\/Phase xxxx\/transaction/gi, value: proposalTitle },
  ];

  const contacts = (input.partnerContacts ?? []).slice(0, 3);
  const attachContactCardsSlide = async (layoutTarget: string): Promise<{ sldId: string; rId: string; zipPath: string }> => {
    const slideRelEntries = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${layoutTarget}"/>`,
    ];
    const mediaRefs: Array<{ name: string; title?: string; email?: string; bio?: string; rId?: string }> = [];
    let imgIdx = 0;
    for (const c of contacts) {
      let assignedRId: string | undefined;
      if (c.cardImageDataUri) {
        const parsed = parseDataUri(c.cardImageDataUri);
        if (parsed) {
          imgIdx += 1;
          const mediaFileName = `proposal_contact_${nextSlideFileNum}_${imgIdx}.${parsed.ext}`;
          zip.file(`ppt/media/${mediaFileName}`, parsed.buffer);
          contentTypesXml = ensureContentTypeDefault(contentTypesXml, parsed.ext, parsed.mime);
          assignedRId = `rId${imgIdx + 1}`;
          slideRelEntries.push(
            `<Relationship Id="${assignedRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaFileName}"/>`
          );
        }
      }
      mediaRefs.push({ name: c.name, title: c.title, email: c.email, bio: c.bio, rId: assignedRId });
    }
    const xml = buildKeyContactsSlideXml({
      slideNumber: 1,
      contacts: mediaRefs,
      slideWidthEmu,
      slideHeightEmu,
    });
    return addNewSlideToPackage(xml, slideRelEntries);
  };

  // Build final ordered slide list (<p:sldId id="..." r:id="..."/>)
  const finalOrderedSlides: Array<{ sldId: string; rId: string; zipPath: string }> = [];

  const isMidForm = input.format === 'mid' && allSlideEntries.length >= 100;
  const blankLayoutTarget = zip.file('ppt/slideLayouts/slideLayout3.xml')
    ? '../slideLayouts/slideLayout3.xml'
    : '../slideLayouts/slideLayout1.xml';

  if (isMidForm) {
    const sel = input.midSelections ?? {};
    const entryByNum = new Map(allSlideEntries.map((e) => [e.slideNumber, e]));

    // 1. Selected Cover slide (default by jurisdiction/office)
    let defaultCover = 4; // Generic cover 1
    const jLow = `${input.jurisdiction} ${input.office}`.toLowerCase();
    if (jLow.includes('uae') || jLow.includes('dubai') || jLow.includes('abu dhabi') || jLow.includes('emirates')) defaultCover = 1;
    else if (jLow.includes('saudi') || jLow.includes('ksa') || jLow.includes('riyadh') || jLow.includes('jeddah')) defaultCover = 2;
    const coverEntry = entryByNum.get(sel.coverSlide && sel.coverSlide >= 1 && sel.coverSlide <= 20 ? sel.coverSlide : defaultCover) ?? entryByNum.get(4);
    if (coverEntry) {
      const f = zip.file(coverEntry.zipPath);
      if (f) zip.file(coverEntry.zipPath, replaceInParagraphs(await f.async('string'), commonReplacements));
      finalOrderedSlides.push({ sldId: coverEntry.sldId, rId: coverEntry.rId, zipPath: coverEntry.zipPath });
    }

    // 2. Generic Introduction slide (S098) with client name + short matter description
    const introEntry = entryByNum.get(98);
    if (introEntry) {
      const f = zip.file(introEntry.zipPath);
      if (f) zip.file(introEntry.zipPath, replaceInParagraphs(await f.async('string'), commonReplacements));
      finalOrderedSlides.push({ sldId: introEntry.sldId, rId: introEntry.rId, zipPath: introEntry.zipPath });
    }

    // 3. Selected About Us slides (default: all 4 S023-S026)
    const aboutNums = Array.isArray(sel.aboutUsSlides) ? sel.aboutUsSlides : [23, 24, 25, 26];
    for (const n of aboutNums) {
      const e = entryByNum.get(n);
      if (e) finalOrderedSlides.push({ sldId: e.sldId, rId: e.rId, zipPath: e.zipPath });
    }

    // 4. Selected Practice Area & Credentials slides (auto-matched from practiceArea when not explicitly chosen)
    let practiceNums: number[] = Array.isArray(sel.practiceSlides) ? sel.practiceSlides : [];
    if (practiceNums.length === 0 && input.midCatalog?.practiceAreas && input.practiceArea) {
      const pTokens = input.practiceArea
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && t !== 'and');
      practiceNums = input.midCatalog.practiceAreas
        .filter((p) => pTokens.some((tok) => p.label.toLowerCase().includes(tok)))
        .slice(0, 4)
        .map((p) => p.slideNumber);
    }
    for (const n of practiceNums) {
      const e = entryByNum.get(n);
      if (e) finalOrderedSlides.push({ sldId: e.sldId, rId: e.rId, zipPath: e.zipPath });
    }

    // (S099 internal divider instruction slide is ALWAYS skipped!)

    // 5. Scope of Work & Fee Structure — Fixed Fee (S100, paginated)
    const cloneCommercialSlide = async (
      srcEntry: typeof allSlideEntries[number],
      xmlContent: string
    ) => {
      const relsPath = srcEntry.zipPath.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
      const relsXml = (await zip.file(relsPath)?.async('string')) || '';
      const relEntries = [...relsXml.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => m[0]);
      return addNewSlideToPackage(xmlContent, relEntries);
    };

    const fixedEntry = entryByNum.get(100);
    if (fixedEntry && fixedPhases.length > 0) {
      const baseXml = replaceInParagraphs(await zip.file(fixedEntry.zipPath)!.async('string'), commonReplacements);
      const pages = paginatePhases(fixedPhases);
      const totalFixedFee = fixedPhases.reduce((s, p) => {
        const cp = input.calc.phases.find((x) => x.phaseOrder === p.phaseOrder);
        return s + (cp ? cp.effectiveFee : 0);
      }, 0);
      let phaseCounter = 0;
      for (let pi = 0; pi < pages.length; pi++) {
        const pagePhases = pages[pi];
        const isLast = pi === pages.length - 1;
        let pageXml = baseXml;
        if (pi > 0) {
          // Drop intro sentence on continuation pages
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('based on the information shared'),
            () => ''
          );
        }
        if (!isLast) {
          // Payment schedule only on last Fixed Fee page
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('first tranche payment'),
            () => ''
          );
        }
        pageXml = replaceTableRows(pageXml, 0, (headerRow, dataRowTemplate) => {
          const rows = [headerRow];
          for (const ph of pagePhases) {
            phaseCounter += 1;
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(phaseCounter)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                getPhaseFeeDisplayLines(ph, input.calc, input.currency),
                ph.timeline || 'TBD'
              )
            );
          }
          if (isLast && fixedPhases.length > 1) {
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                'Total Fixed Fee (excl. VAT & expenses)',
                [],
                [formatMoney(totalFixedFee, input.currency)],
                '',
                { isTotalRow: true }
              )
            );
          }
          return rows;
        });
        if (pi === 0) {
          zip.file(fixedEntry.zipPath, pageXml);
          finalOrderedSlides.push({ sldId: fixedEntry.sldId, rId: fixedEntry.rId, zipPath: fixedEntry.zipPath });
        } else {
          finalOrderedSlides.push(await cloneCommercialSlide(fixedEntry, pageXml));
        }
      }
    }

    // 6. Scope of Work & Fee Structure — Soft/Hard Cap, Hourly, Estimate, Success Fee (S101, paginated)
    const varEntry = entryByNum.get(101);
    if (varEntry && variablePhases.length > 0) {
      const baseXml = replaceInParagraphs(await zip.file(varEntry.zipPath)!.async('string'), commonReplacements);
      const pages = paginatePhases(variablePhases);
      let phaseCounter = fixedPhases.length;
      for (let pi = 0; pi < pages.length; pi++) {
        const pagePhases = pages[pi];
        let pageXml = baseXml;
        if (pi > 0) {
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('based on the information shared'),
            () => ''
          );
        }
        pageXml = replaceInParagraphs(pageXml, [
          { pattern: /US\$\s*X,XXX/gi, value: formatMoney(input.calc.totalEffectiveFee, input.currency) },
        ]);
        pageXml = replaceTableRows(pageXml, 0, (headerRow, dataRowTemplate) => {
          const rows = [headerRow];
          for (const ph of pagePhases) {
            phaseCounter += 1;
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(phaseCounter)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                getPhaseFeeDisplayLines(ph, input.calc, input.currency),
                ph.timeline || 'TBD'
              )
            );
          }
          return rows;
        });
        if (pi === 0) {
          zip.file(varEntry.zipPath, pageXml);
          finalOrderedSlides.push({ sldId: varEntry.sldId, rId: varEntry.rId, zipPath: varEntry.zipPath });
        } else {
          finalOrderedSlides.push(await cloneCommercialSlide(varEntry, pageXml));
        }
      }
    }

    // 7. Hourly Rates + Costs & Expenses (S102)
    const ratesEntry = entryByNum.get(102);
    if (ratesEntry && (includeHourlyRates || includeCostsAndExpenses)) {
      let xml = replaceInParagraphs(await zip.file(ratesEntry.zipPath)!.async('string'), commonReplacements);
      const idsToDrop = new Set<string>();
      const shapeMatches = [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)];
      const frameMatches = [...xml.matchAll(/<p:graphicFrame\b[^>]*>[\s\S]*?<\/p:graphicFrame>/g)];

      if (!includeHourlyRates) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.includes('hourly rate') || t.includes('adjustment annually'))) idsToDrop.add(id);
        }
        for (const m of frameMatches) {
          const id = getShapeId(m[0]);
          if (id && m[0].includes('Standard Hourly Rate')) idsToDrop.add(id);
        }
      } else {
        if (discountTiers.length === 0) {
          xml = replaceInParagraphs(xml, [
            { pattern: /Discounted Hourly Rates/gi, value: 'Standard Hourly Rates' },
            { pattern: /after applying a 10% good faith discount/gi, value: '(in US$)' },
          ]);
        } else {
          xml = replaceInParagraphs(xml, [
            {
              pattern: /after applying a 10% good faith discount/gi,
              value: `after applying agreed good faith discount (${discountTiers.map((d) => `${d}%`).join(' / ')})`,
            },
          ]);
        }
        xml = rebuildHourlyRatesTable(xml, clientName, discountTiers);
      }

      if (!includeCostsAndExpenses) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.trim() === 'costs and expenses' || t.includes('following costs, disbursement'))) {
            idsToDrop.add(id);
          }
        }
      }
      xml = removeShapesByIds(xml, idsToDrop);
      zip.file(ratesEntry.zipPath, xml);
      finalOrderedSlides.push({ sldId: ratesEntry.sldId, rId: ratesEntry.rId, zipPath: ratesEntry.zipPath });
    }

    // 8. Assumptions (S103 + continuation slides when long!)
    const assumEntry = entryByNum.get(103);
    if (assumEntry && includeAssumptions) {
      let xml = replaceInParagraphs(await zip.file(assumEntry.zipPath)!.async('string'), commonReplacements);
      const tplAssumptions = extractTemplateGeneralAssumptions(xml);
      const combined = mergeAssumptions(tplAssumptions, input.assumptions, phaseAssumptions);
      const pages = paginateAssumptions(combined);
      if (pages.length > 0) {
        xml = replaceShapeByPredicate(
          xml,
          (_sp, _id, t) => t.toLowerCase().includes('financial, tax and/or zakat'),
          (sp) => {
            const pPr = extractFirstPPr(sp);
            const rPr = extractFirstRPr(sp);
            const endRPr = extractFirstEndParaRPr(sp);
            const paras = pages[0].map(
              (line) => `<a:p>${pPr}<a:r>${rPr}<a:t xml:space="preserve">${escapeXml(line)}</a:t></a:r>${endRPr}</a:p>`
            );
            return replaceTxBodyParagraphs(sp, paras);
          }
        );
      }
      zip.file(assumEntry.zipPath, xml);
      finalOrderedSlides.push({ sldId: assumEntry.sldId, rId: assumEntry.rId, zipPath: assumEntry.zipPath });
      for (let pi = 1; pi < pages.length; pi++) {
        const contXml = buildAssumptionsContinuationSlideXml({
          slideNumber: 1,
          items: pages[pi],
          slideWidthEmu,
          slideHeightEmu,
        });
        finalOrderedSlides.push(
          addNewSlideToPackage(contXml, [
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${blankLayoutTarget}"/>`,
          ])
        );
      }
    }

    // 9. Key Contacts slide with authentic partner contact card images
    if (contacts.length > 0) {
      finalOrderedSlides.push(await attachContactCardsSlide(blankLayoutTarget));
    }

    // 10. Embedded Lawyer Biographies (STRICTLY sorted by seniority order!)
    if (Array.isArray(sel.bioKeys) && sel.bioKeys.length > 0 && input.midCatalog?.biographies) {
      const wanted = new Set(sel.bioKeys);
      const orderedBios = input.midCatalog.biographies
        .filter((b) => wanted.has(b.key))
        .sort((a, b) => a.seniorityRank - b.seniorityRank || a.name.localeCompare(b.name));
      for (const bio of orderedBios) {
        const nums =
          sel.bioStyle === 'full' && bio.fullPageSlides.length > 0
            ? bio.fullPageSlides
            : bio.halfPageSlide
              ? [bio.halfPageSlide]
              : bio.fullPageSlides;
        for (const n of nums) {
          const e = entryByNum.get(n);
          if (e) finalOrderedSlides.push({ sldId: e.sldId, rId: e.rId, zipPath: e.zipPath });
        }
      }
    }

    // 11. Optional Services slides (S206-S207)
    if (Array.isArray(sel.optionalServiceSlides)) {
      for (const n of sel.optionalServiceSlides) {
        const e = entryByNum.get(n);
        if (e) finalOrderedSlides.push({ sldId: e.sldId, rId: e.rId, zipPath: e.zipPath });
      }
    }

    // 12. Closing slide (S105)
    const closingEntry = entryByNum.get(105);
    if (closingEntry) {
      finalOrderedSlides.push({ sldId: closingEntry.sldId, rId: closingEntry.rId, zipPath: closingEntry.zipPath });
    }
  } else {
    // SHORT FORM (`short_form_template.pptx`: 4 A4 slides)
    const coverEntry = allSlideEntries[0];
    if (coverEntry) {
      let xml = replaceInParagraphs(await zip.file(coverEntry.zipPath)!.async('string'), commonReplacements);
      if (!includeHourlyRates) {
        xml = replaceShapeByPredicate(
          xml,
          (_sp, _id, t) => t.trim().toLowerCase() === 'discounted hourly rates',
          (sp) => replaceInParagraphs(sp, [{ pattern: /Discounted Hourly Rates/gi, value: '' }])
        );
      } else if (discountTiers.length === 0) {
        xml = replaceShapeByPredicate(
          xml,
          (_sp, _id, t) => t.trim().toLowerCase() === 'discounted hourly rates',
          (sp) => replaceInParagraphs(sp, [{ pattern: /Discounted Hourly Rates/gi, value: 'Standard Hourly Rates' }])
        );
      }
      if (!includeCostsAndExpenses) {
        xml = replaceShapeByPredicate(
          xml,
          (_sp, _id, t) => t.trim().toLowerCase() === 'costs and expenses',
          (sp) => replaceInParagraphs(sp, [{ pattern: /Costs and Expenses/gi, value: '' }])
        );
      }
      if (!includeAssumptions) {
        xml = removeShapesByIds(
          xml,
          new Set(
            [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)]
              .filter((m) => ['04', 'assumptions'].includes(getShapeText(m[0]).trim().toLowerCase()))
              .map((m) => getShapeId(m[0]))
              .filter((id): id is string => Boolean(id))
          )
        );
      }
      zip.file(coverEntry.zipPath, xml);
      finalOrderedSlides.push({ sldId: coverEntry.sldId, rId: coverEntry.rId, zipPath: coverEntry.zipPath });
    }

    // Insert partner contact cards right after Introduction (up to 3)
    if (contacts.length > 0) {
      finalOrderedSlides.push(await attachContactCardsSlide(blankLayoutTarget));
    }

    const cloneShortSlide = async (srcEntry: typeof allSlideEntries[number], xmlContent: string) => {
      const relsPath = srcEntry.zipPath.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
      const relsXml = (await zip.file(relsPath)?.async('string')) || '';
      const relEntries = [...relsXml.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => m[0]);
      return addNewSlideToPackage(xmlContent, relEntries);
    };

    // Short Form Slide 2 (Fixed Fee) — paginated cleanly, redundant "(Fixed Fee)" stripped
    const fixedEntry = allSlideEntries[1];
    if (fixedEntry && (fixedPhases.length > 0 || variablePhases.length === 0)) {
      const phasesToRender = fixedPhases.length > 0 ? fixedPhases : input.phases;
      const baseXml = replaceInParagraphs(await zip.file(fixedEntry.zipPath)!.async('string'), commonReplacements);
      const pages = paginatePhases(phasesToRender);
      const sumFee = phasesToRender.reduce((s, p) => {
        const cp = input.calc.phases.find((x) => x.phaseOrder === p.phaseOrder);
        return s + (cp ? cp.effectiveFee : 0);
      }, 0);
      let phaseCounter = 0;
      for (let pi = 0; pi < pages.length; pi++) {
        const pagePhases = pages[pi];
        const isLast = pi === pages.length - 1;
        let pageXml = baseXml;
        if (pi > 0) {
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('based on the information shared'),
            () => ''
          );
        }
        if (!isLast) {
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('first tranche payment'),
            () => ''
          );
        }
        pageXml = replaceTableRows(pageXml, 0, (headerRow, dataRowTemplate) => {
          const rows = [headerRow];
          for (const ph of pagePhases) {
            phaseCounter += 1;
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(phaseCounter)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                getPhaseFeeDisplayLines(ph, input.calc, input.currency),
                ph.timeline || 'TBD'
              )
            );
          }
          if (isLast && phasesToRender.length > 1) {
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                'Total Fixed Fee (excl. VAT & expenses)',
                [],
                [formatMoney(sumFee, input.currency)],
                '',
                { isTotalRow: true }
              )
            );
          }
          return rows;
        });
        if (pi === 0) {
          zip.file(fixedEntry.zipPath, pageXml);
          finalOrderedSlides.push({ sldId: fixedEntry.sldId, rId: fixedEntry.rId, zipPath: fixedEntry.zipPath });
        } else {
          finalOrderedSlides.push(await cloneShortSlide(fixedEntry, pageXml));
        }
      }
    }

    // Short Form Slide 3 (Soft Cap / Hard Cap / Estimate / Hourly / Success Fee)
    const varEntry = allSlideEntries[2];
    if (varEntry && variablePhases.length > 0) {
      const baseXml = replaceInParagraphs(await zip.file(varEntry.zipPath)!.async('string'), commonReplacements);
      const pages = paginatePhases(variablePhases);
      let phaseCounter = fixedPhases.length;
      for (let pi = 0; pi < pages.length; pi++) {
        const pagePhases = pages[pi];
        let pageXml = baseXml;
        if (pi > 0) {
          pageXml = replaceShapeByPredicate(
            pageXml,
            (_sp, _id, t) => t.toLowerCase().includes('based on the information shared'),
            () => ''
          );
        }
        pageXml = replaceInParagraphs(pageXml, [
          { pattern: /US\$\s*X,XXX/gi, value: formatMoney(input.calc.totalEffectiveFee, input.currency) },
        ]);
        pageXml = replaceTableRows(pageXml, 0, (headerRow, dataRowTemplate) => {
          const rows = [headerRow];
          for (const ph of pagePhases) {
            phaseCounter += 1;
            rows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(phaseCounter)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                getPhaseFeeDisplayLines(ph, input.calc, input.currency),
                ph.timeline || 'TBD'
              )
            );
          }
          return rows;
        });
        if (pi === 0) {
          zip.file(varEntry.zipPath, pageXml);
          finalOrderedSlides.push({ sldId: varEntry.sldId, rId: varEntry.rId, zipPath: varEntry.zipPath });
        } else {
          finalOrderedSlides.push(await cloneShortSlide(varEntry, pageXml));
        }
      }
    }

    // Short Form Slide 4 (Hourly Rates, Costs & Expenses, Combined Assumptions, GTOB)
    const termsEntry = allSlideEntries[3];
    if (termsEntry) {
      let xml = replaceInParagraphs(await zip.file(termsEntry.zipPath)!.async('string'), commonReplacements);
      const idsToDrop = new Set<string>();
      const shapeMatches = [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)];
      const frameMatches = [...xml.matchAll(/<p:graphicFrame\b[^>]*>[\s\S]*?<\/p:graphicFrame>/g)];

      if (!includeHourlyRates) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.trim() === 'discounted hourly rates' || t.includes('based on our current hourly rates'))) {
            idsToDrop.add(id);
          }
        }
        for (const m of frameMatches) {
          const id = getShapeId(m[0]);
          if (id && m[0].includes('Standard Hourly Rate')) idsToDrop.add(id);
        }
      } else {
        if (discountTiers.length === 0) {
          xml = replaceInParagraphs(xml, [
            { pattern: /Discounted Hourly Rates/gi, value: 'Standard Hourly Rates' },
            { pattern: /after applying a 10% good faith discount/gi, value: '(in US$)' },
          ]);
        } else {
          xml = replaceInParagraphs(xml, [
            {
              pattern: /after applying a 10% good faith discount/gi,
              value: `after applying agreed good faith discount (${discountTiers.map((d) => `${d}%`).join(' / ')})`,
            },
          ]);
        }
        xml = rebuildHourlyRatesTable(xml, clientName, discountTiers);
      }

      if (!includeCostsAndExpenses) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.trim() === 'costs and expenses' || t.includes('following costs, disbursement'))) {
            idsToDrop.add(id);
          }
        }
      }

      let extraAssumptionPages: string[][] = [];
      if (!includeAssumptions) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.trim() === 'assumptions' || t.includes('financial, tax and/or zakat'))) {
            idsToDrop.add(id);
          }
        }
      } else {
        const tplAssumptions = extractTemplateGeneralAssumptions(xml);
        const combined = mergeAssumptions(tplAssumptions, input.assumptions, phaseAssumptions);
        const pages = paginateAssumptions(combined);
        if (pages.length > 0) {
          xml = replaceShapeByPredicate(
            xml,
            (_sp, _id, t) => t.toLowerCase().includes('financial, tax and/or zakat'),
            (sp) => {
              const pPr = extractFirstPPr(sp);
              const rPr = extractFirstRPr(sp);
              const endRPr = extractFirstEndParaRPr(sp);
              const paras = pages[0].map(
                (line) => `<a:p>${pPr}<a:r>${rPr}<a:t xml:space="preserve">${escapeXml(line)}</a:t></a:r>${endRPr}</a:p>`
              );
              return replaceTxBodyParagraphs(sp, paras);
            }
          );
          extraAssumptionPages = pages.slice(1);
        }
      }

      xml = removeShapesByIds(xml, idsToDrop);
      zip.file(termsEntry.zipPath, xml);
      finalOrderedSlides.push({ sldId: termsEntry.sldId, rId: termsEntry.rId, zipPath: termsEntry.zipPath });

      for (const extraPage of extraAssumptionPages) {
        const contXml = buildAssumptionsContinuationSlideXml({
          slideNumber: 1,
          items: extraPage,
          slideWidthEmu,
          slideHeightEmu,
        });
        finalOrderedSlides.push(
          addNewSlideToPackage(contXml, [
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${blankLayoutTarget}"/>`,
          ])
        );
      }
    }
  }

  // Write the exact final <p:sldIdLst>
  const newSldIdLst = `<p:sldIdLst>${finalOrderedSlides.map((s) => `<p:sldId id="${s.sldId}" r:id="${s.rId}"/>`).join('')}</p:sldIdLst>`;
  presXml = presXml.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/, newSldIdLst);

  zip.file(presXmlPath, presXml);
  zip.file(presRelsPath, presRelsXml);
  zip.file('[Content_Types].xml', contentTypesXml);

  // Renumber static slide number placeholders sequentially
  for (let i = 0; i < finalOrderedSlides.length; i++) {
    const sPath = finalOrderedSlides[i].zipPath;
    const sFile = zip.file(sPath);
    if (!sFile) continue;
    const sXml = await sFile.async('string');
    const updated = replaceShapeByPredicate(
      sXml,
      (sp, _id, t) =>
        /name="Slide Number Placeholder/i.test(sp) ||
        (/name="Slide Footer"/i.test(sp) && /^\d+$/.test(t.trim())),
      (sp) => sp.replace(/<a:t(?:\s[^>]*)?>\s*\d+\s*<\/a:t>/g, `<a:t>${i + 1}</a:t>`)
    );
    if (updated !== sXml) zip.file(sPath, updated);
  }

  // Prune unused slides & media (keeps Mid form output compact and fast to upload to SharePoint!)
  await pruneUnreferencedParts(zip, finalOrderedSlides.map((s) => s.zipPath));

  // Update document metadata
  const coreXml = await zip.file('docProps/core.xml')?.async('string');
  if (coreXml) {
    const nowIso = new Date().toISOString();
    let updatedCore = coreXml
      .replace(/<dc:title>[\s\S]*?<\/dc:title>/, `<dc:title>${escapeXml(proposalTitle)}</dc:title>`)
      .replace(/<dc:creator>[\s\S]*?<\/dc:creator>/, `<dc:creator>${escapeXml(input.requestingPartner.name || 'Hourani & Partners')}</dc:creator>`)
      .replace(/<dcterms:modified[^>]*>[\s\S]*?<\/dcterms:modified>/, `<dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>`);
    zip.file('docProps/core.xml', updatedCore);
  }

  const outBuf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    buffer: outBuf,
    fileName: buildVersionedProposalFileName(proposalTitle, input.version),
    templateSource: input.templateSource,
    templateFileName: input.templateFileName,
    validation: {
      totalFee: input.calc.totalEffectiveFee,
      currency: input.currency,
      phaseCount: input.phases.length,
      assumptionCount: input.assumptions.filter((a) => a.trim()).length + phaseAssumptions.length,
      format: input.format,
      checksPassed: input.phases.length > 0 && input.calc.totalEffectiveFee >= 0,
    },
  };
}
