import JSZip from 'jszip';
import {
  formatMoney,
  type ProposalCalculationResult,
  type ProposalCurrency,
} from '../lib/pricingEngine.ts';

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
    timeline: string;
    feeStructure: string;
    discountPct: number;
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
    const now = new Date();
    return now.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function feeStructureLabel(fs: string, discountPct: number): string {
  switch (fs) {
    case 'fixed_fee':
      return 'Fixed Fee';
    case 'fee_estimate':
      return 'Fee Estimate';
    case 'standard_hourly':
      return 'Hourly Rates';
    case 'discounted_hourly':
      return discountPct > 0 ? `Hourly (${discountPct}% Disc.)` : 'Discounted Hourly';
    case 'success_fee':
      return 'Success Fee';
    default:
      return 'Fee Arrangement';
  }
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

/**
 * Replaces text occurrences strictly inside <a:p> paragraphs even when PowerPoint
 * splits placeholders across multiple <a:r> runs, preserving run styling (<a:rPr>).
 */
function replaceInParagraphs(
  xml: string,
  replacements: Array<{ pattern: RegExp | string; value: string }>
): string {
  return xml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (paraXml) => {
    const runRegex = /<a:r\b[^>]*>[\s\S]*?<\/a:r>/g;
    const textMatches = [...paraXml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)];
    if (textMatches.length === 0) return paraXml;

    // 1. Fast path: try direct replacements within individual <a:t> nodes (preserves multi-run bolding!)
    let working = paraXml;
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

    // Try per-run replacement first
    const perRunReplaced = working.replace(
      /(<a:t(?:\s[^>]*)?>)([\s\S]*?)(<\/a:t>)/g,
      (_full, open: string, inner: string, close: string) => {
        const next = applyToText(unescapeXml(inner));
        return `${open}${escapeXml(next)}${close}`;
      }
    );
    const afterPerRunJoined = [...perRunReplaced.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
      .map((m) => unescapeXml(m[1]))
      .join('');

    if (afterPerRunJoined === targetJoined) {
      return perRunReplaced;
    }

    // 2. Cross-run fallback: collapse the matched paragraph's text into the first run preserving its rPr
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
    const id = getShapeId(spXml);
    const text = getShapeText(spXml);
    if (predicate(spXml, id, text)) {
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

function buildPhaseRowXml(
  templateRowXml: string,
  col1Title: string,
  col1Bullets: string[],
  col2Text: string,
  col3Text: string,
  opts?: { isTotalRow?: boolean }
): string {
  const cellMatches = [...templateRowXml.matchAll(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g)];
  if (cellMatches.length < 3) return templateRowXml;

  let cellIdx = 0;
  return templateRowXml.replace(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g, (tcXml) => {
    const idx = cellIdx++;
    if (idx === 0) {
      const titlePara = `<a:p><a:pPr/><a:r><a:rPr lang="en-US" sz="1050" b="1"><a:solidFill><a:srgbClr val="${opts?.isTotalRow ? '1E3A5F' : '57574D'}"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(col1Title)}</a:t></a:r></a:p>`;
      const bulletParas = col1Bullets
        .map((b) => b.trim())
        .filter(Boolean)
        .slice(0, 8)
        .map(
          (b) =>
            `<a:p><a:pPr marL="171450" indent="-171450"><a:buFont typeface="Arial"/><a:buChar char="&#x2022;"/></a:pPr><a:r><a:rPr lang="en-US" sz="1000"><a:solidFill><a:srgbClr val="57574D"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(b)}</a:t></a:r></a:p>`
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
    const textVal = idx === 1 ? col2Text : col3Text;
    const pXml = `<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1050" b="${opts?.isTotalRow ? '1' : '0'}"><a:solidFill><a:srgbClr val="${opts?.isTotalRow ? '1E3A5F' : '57574D'}"/></a:solidFill><a:latin typeface="Avenir"/></a:rPr><a:t xml:space="preserve">${escapeXml(textVal)}</a:t></a:r></a:p>`;
    let updated = replaceTxBodyParagraphs(tcXml, [pXml]);
    if (opts?.isTotalRow) {
      updated = updated.replace(
        /<a:solidFill><a:schemeClr val="tx2"[\s\S]*?<\/a:schemeClr><\/a:solidFill>/,
        '<a:solidFill><a:srgbClr val="E8EEF5"/></a:solidFill>'
      );
    }
    return updated;
  });
}

function buildGenericRateRowXml(
  templateRowXml: string,
  values: string[]
): string {
  let cellIdx = 0;
  return templateRowXml.replace(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g, (tcXml) => {
    const val = values[cellIdx] ?? '';
    const rPr = extractFirstRPr(tcXml);
    const pPr = extractFirstPPr(tcXml);
    const pXml = `<a:p>${pPr}<a:r>${rPr}<a:t xml:space="preserve">${escapeXml(val)}</a:t></a:r></a:p>`;
    cellIdx += 1;
    return replaceTxBodyParagraphs(tcXml, [pXml]);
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
    const headerRow = rows[0];
    const dataRowTemplate = rows[1];
    const nextRows = buildRows(headerRow, dataRowTemplate, rows);
    const firstRowStart = tblXml.indexOf('<a:tr');
    const lastRowEnd = tblXml.lastIndexOf('</a:tr>') + '</a:tr>'.length;
    if (firstRowStart < 0 || lastRowEnd <= firstRowStart) return tblXml;
    return `${tblXml.slice(0, firstRowStart)}${nextRows.join('')}${tblXml.slice(lastRowEnd)}`;
  });
}

function splitScopeIntoBullets(scope: string): string[] {
  const cleaned = noEmDash(scope || '').trim();
  if (!cleaned) return ['Scope of legal services as agreed with the client.'];
  const lines = cleaned
    .split(/\r?\n+/)
    .map((l) => l.replace(/^[\s•\-*]+/, '').trim())
    .filter(Boolean);
  if (lines.length > 1) return lines.slice(0, 8);
  // Keep single paragraph intact if concise, otherwise split cleanly by sentences
  if (cleaned.length <= 220) return [cleaned];
  const sentences = cleaned
    .split(/(?<=[.;])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.length > 0 ? sentences.slice(0, 8) : [cleaned];
}

function parseDataUri(uri: string): { mime: string; ext: string; buffer: Buffer } | null {
  const m = String(uri || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
  if (!m) return null;
  const mimeRaw = m[1].toLowerCase();
  const ext = mimeRaw.includes('jpeg') || mimeRaw.includes('jpg') ? 'jpg' : mimeRaw.includes('webp') ? 'webp' : 'png';
  const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const buffer = Buffer.from(m[2], 'base64');
  if (buffer.length === 0) return null;
  return { mime, ext, buffer };
}

function buildKeyContactsSlideXml(params: {
  slideNumber: number;
  contacts: Array<{
    name: string;
    title?: string;
    email?: string;
    bio?: string;
    rId?: string;
  }>;
  slideWidthEmu: number;
  slideHeightEmu: number;
}): string {
  const { slideNumber, contacts, slideWidthEmu, slideHeightEmu } = params;
  const marginX = 457200; // 0.5 in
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
    // Vertical stack fits A4 portrait beautifully and keeps contact cards crisp and readable!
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

function ensureContentTypeDefault(contentTypesXml: string, ext: string, mime: string): string {
  const re = new RegExp(`Extension="${ext}"`, 'i');
  if (re.test(contentTypesXml)) return contentTypesXml;
  return contentTypesXml.replace(
    '</Types>',
    `<Default Extension="${ext}" ContentType="${mime}"/></Types>`
  );
}

function ensureContentTypeOverride(contentTypesXml: string, partName: string, contentType: string): string {
  if (contentTypesXml.includes(`PartName="${partName}"`)) return contentTypesXml;
  return contentTypesXml.replace(
    '</Types>',
    `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`
  );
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
  const matterDescription = noEmDash(
    input.executiveSummary?.trim()
      ? input.executiveSummary.trim().split(/\r?\n/)[0].slice(0, 220)
      : proposalTitle
  ).trim();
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

  // Inspect presentation.xml to determine slide size & ordered slide files
  const presXmlPath = 'ppt/presentation.xml';
  const presRelsPath = 'ppt/_rels/presentation.xml.rels';
  let presXml = await zip.file(presXmlPath)?.async('string');
  let presRelsXml = await zip.file(presRelsPath)?.async('string');
  if (!presXml || !presRelsXml) {
    throw new Error('Template PPTX is missing presentation.xml or relationships.');
  }

  const sldSzMatch = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  const slideWidthEmu = sldSzMatch ? Number(sldSzMatch[1]) : 7559675;
  const slideHeightEmu = sldSzMatch ? Number(sldSzMatch[2]) : 10691813;

  // Map rId -> target slide path
  const relMap = new Map<string, string>();
  for (const m of presRelsXml.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) {
    relMap.set(m[1], m[2]);
  }
  const orderedSlideEntries = [...presXml.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"[^>]*\br:id="([^"]+)"/g)].map(
    (m) => ({
      sldId: m[1],
      rId: m[2],
      target: relMap.get(m[2]) || '',
      zipPath: `ppt/${(relMap.get(m[2]) || '').replace(/^\/?ppt\//, '').replace(/^\/+/, '')}`,
    })
  );

  // Common placeholder replacements applied across ALL slides (handles both Short and Mid SharePoint templates!)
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
    { pattern: /equivalent to 50% of the Fixed Fee/gi, value: `equivalent to ${firstPct}% of the Fixed Fee` },
    { pattern: /remaining 50% of the Fixed Fee/gi, value: `remaining ${secondPct}% of the Fixed Fee` },
    { pattern: /four \(4\) weeks from the commencement/gi, value: `${weeksPhrase} from the commencement` },
  ];

  // Track which slide entries to omit (e.g., omit unused Fixed Fee or unused Cap/Estimate slide in Short Form)
  const slideRIdsToRemove = new Set<string>();

  for (let sIdx = 0; sIdx < orderedSlideEntries.length; sIdx++) {
    const entry = orderedSlideEntries[sIdx];
    const file = zip.file(entry.zipPath);
    if (!file) continue;
    let xml = await file.async('string');

    // Apply common text replacements across every slide
    xml = replaceInParagraphs(xml, commonReplacements);

    const lowerText = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
      .map((m) => unescapeXml(m[1]))
      .join(' ')
      .toLowerCase();

    // Update Slide 1 contents lines if optional sections are unchecked
    if (sIdx === 0) {
      if (!includeHourlyRates) {
        xml = replaceShapeByPredicate(
          xml,
          (_sp, _id, t) => t.trim().toLowerCase() === 'discounted hourly rates',
          (sp) => replaceInParagraphs(sp, [{ pattern: /Discounted Hourly Rates/gi, value: '' }])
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
              .filter((m) => {
                const t = getShapeText(m[0]).trim().toLowerCase();
                return t === '04' || t === 'assumptions';
              })
              .map((m) => getShapeId(m[0]))
              .filter((id): id is string => Boolean(id))
          )
        );
      }
    }

    // Detect Fixed Fee table slide (Short form Slide 2)
    const isFixedFeeSlide =
      lowerText.includes('(fixed fee)') ||
      (lowerText.includes('scope of work') && lowerText.includes('fixed fee') && lowerText.includes('tranche payment'));

    if (isFixedFeeSlide) {
      if (fixedPhases.length === 0 && variablePhases.length > 0) {
        slideRIdsToRemove.add(entry.rId);
      } else {
        const phasesToRender = fixedPhases.length > 0 ? fixedPhases : input.phases;
        const sumFee = phasesToRender.reduce((s, p) => {
          const cp = input.calc.phases.find((x) => x.phaseOrder === p.phaseOrder);
          return s + (cp ? cp.effectiveFee : 0);
        }, 0);
        xml = replaceTableRows(xml, 0, (headerRow, dataRowTemplate) => {
          const nextRows = [headerRow];
          phasesToRender.forEach((ph, idx) => {
            const cp = input.calc.phases.find((x) => x.phaseOrder === ph.phaseOrder);
            const feeVal = cp ? cp.effectiveFee : 0;
            nextRows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(idx + 1)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                formatMoney(feeVal, input.currency),
                ph.timeline || 'TBD'
              )
            );
          });
          if (phasesToRender.length > 1) {
            nextRows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                'Total Fixed Fee (excl. VAT & expenses)',
                [],
                formatMoney(sumFee, input.currency),
                '',
                { isTotalRow: true }
              )
            );
          }
          return nextRows;
        });
      }
    }

    // Detect Soft Cap / Hard Cap / Fee Estimate slide (Short form Slide 3)
    const isEstimateSlide =
      lowerText.includes('soft cap') || lowerText.includes('hard cap') || lowerText.includes('fee estimate');

    if (isEstimateSlide && !isFixedFeeSlide) {
      if (variablePhases.length === 0 && fixedPhases.length > 0) {
        slideRIdsToRemove.add(entry.rId);
      } else {
        const phasesToRender = variablePhases.length > 0 ? variablePhases : input.phases;
        const sumFee = phasesToRender.reduce((s, p) => {
          const cp = input.calc.phases.find((x) => x.phaseOrder === p.phaseOrder);
          return s + (cp ? cp.effectiveFee : 0);
        }, 0);
        xml = replaceInParagraphs(xml, [
          { pattern: /US\$\s*X,XXX/gi, value: formatMoney(sumFee, input.currency) },
        ]);
        xml = replaceTableRows(xml, 0, (headerRow, dataRowTemplate) => {
          const nextRows = [headerRow];
          phasesToRender.forEach((ph, idx) => {
            const cp = input.calc.phases.find((x) => x.phaseOrder === ph.phaseOrder);
            const feeVal = cp ? cp.effectiveFee : 0;
            const basis = feeStructureLabel(ph.feeStructure, ph.discountPct);
            nextRows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                `Phase ${toRoman(idx + 1)} - ${ph.name}`,
                splitScopeIntoBullets(ph.scopeDescription),
                `${basis}\n${formatMoney(feeVal, input.currency)}`,
                ph.timeline || 'TBD'
              )
            );
          });
          if (phasesToRender.length > 1) {
            nextRows.push(
              buildPhaseRowXml(
                dataRowTemplate,
                'Total Estimated Fees (excl. VAT & expenses)',
                [],
                formatMoney(sumFee, input.currency),
                '',
                { isTotalRow: true }
              )
            );
          }
          return nextRows;
        });
      }
    }

    // Detect Rates / Costs / Assumptions slide (Short form Slide 4)
    const hasRatesHeading = lowerText.includes('discounted hourly rates');
    const hasCostsHeading = lowerText.includes('costs and expenses');
    const hasAssumptionsHeading = lowerText.includes('assumptions');

    if (hasRatesHeading && hasCostsHeading && hasAssumptionsHeading && sIdx > 0) {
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
      } else if (Array.isArray(input.hourlyRatesSchedule) && input.hourlyRatesSchedule.length > 0) {
        // Compute representative discount % from proposal phases if any, default 10%
        const avgDisc =
          input.phases.length > 0
            ? Math.round(
                input.phases.reduce((s, p) => s + (Number(p.discountPct) || 0), 0) / input.phases.length
              )
            : 10;
        const appliedDisc = avgDisc > 0 ? avgDisc : 10;
        xml = replaceInParagraphs(xml, [
          { pattern: /10% good faith discount/gi, value: `${appliedDisc}% good faith discount` },
          { pattern: /Scope of Work\/Phase xxxx\/transaction/gi, value: proposalTitle },
        ]);
        xml = replaceTableRows(xml, 0, (headerRow, dataRowTemplate) => {
          const updatedHeader = replaceInParagraphs(headerRow, [
            { pattern: /\{Client name\}/gi, value: clientName },
          ]);
          const rows = [updatedHeader];
          for (const rc of input.hourlyRatesSchedule!.slice(0, 10)) {
            const std = Math.round(rc.rate);
            const disc = Math.round((std * (100 - appliedDisc)) / 100);
            rows.push(
              buildGenericRateRowXml(dataRowTemplate, [
                noEmDash(rc.grade),
                std.toLocaleString('en-US'),
                disc.toLocaleString('en-US'),
              ])
            );
          }
          return rows;
        });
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

      if (!includeAssumptions) {
        for (const m of shapeMatches) {
          const t = getShapeText(m[0]).toLowerCase();
          const id = getShapeId(m[0]);
          if (id && (t.trim() === 'assumptions' || t.includes('financial, tax and/or zakat'))) {
            idsToDrop.add(id);
          }
        }
      } else {
        const cleanAssumptions = (input.assumptions ?? []).map((a) => noEmDash(a).trim()).filter(Boolean);
        if (cleanAssumptions.length > 0) {
          xml = replaceShapeByPredicate(
            xml,
            (_sp, _id, t) => t.toLowerCase().includes('financial, tax and/or zakat'),
            (sp) => {
              const pPr = extractFirstPPr(sp);
              const rPr = extractFirstRPr(sp);
              const endRPr = extractFirstEndParaRPr(sp);
              const paras = cleanAssumptions.slice(0, 10).map(
                (line) =>
                  `<a:p>${pPr}<a:r>${rPr}<a:t xml:space="preserve">${escapeXml(line)}</a:t></a:r>${endRPr}</a:p>`
              );
              return replaceTxBodyParagraphs(sp, paras);
            }
          );
        }
      }

      xml = removeShapesByIds(xml, idsToDrop);
    }

    zip.file(entry.zipPath, xml);
  }

  // Remove unused slide entries (e.g., Soft Cap slide when all phases are Fixed Fee)
  if (slideRIdsToRemove.size > 0) {
    presXml = presXml.replace(/<p:sldId\b[^>]*\br:id="([^"]+)"[^>]*\/>/g, (tag, rid: string) =>
      slideRIdsToRemove.has(rid) ? '' : tag
    );
  }

  // Append branded A4 Key Contacts slide right after Slide 1 (Introduction) when partner contact cards are selected
  const contacts = (input.partnerContacts ?? []).slice(0, 3);
  if (contacts.length > 0) {
    let contentTypesXml = (await zip.file('[Content_Types].xml')?.async('string')) || '';
    const existingSlideNums = Object.keys(zip.files)
      .map((p) => {
        const m = p.match(/^ppt\/slides\/slide(\d+)\.xml$/);
        return m ? Number(m[1]) : 0;
      })
      .filter((n) => n > 0);
    const nextSlideNum = (existingSlideNums.length > 0 ? Math.max(...existingSlideNums) : 0) + 1;
    const newSlideZipPath = `ppt/slides/slide${nextSlideNum}.xml`;
    const newSlideRelTarget = `slides/slide${nextSlideNum}.xml`;

    // Find next free rId in presentation.xml.rels
    const usedRIds = [...presRelsXml.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
    const newPresRId = `rId${(usedRIds.length > 0 ? Math.max(...usedRIds) : 10) + 1}`;
    const usedSldIds = [...presXml.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]));
    const newSldId = String((usedSldIds.length > 0 ? Math.max(...usedSldIds) : 300) + 1);

    // Choose a clean blank layout target if slideLayout3.xml exists
    const layoutTarget = zip.file('ppt/slideLayouts/slideLayout3.xml')
      ? '../slideLayouts/slideLayout3.xml'
      : '../slideLayouts/slideLayout1.xml';

    const slideRelEntries = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${layoutTarget}"/>`,
    ];

    const mediaRefs: Array<{
      name: string;
      title?: string;
      email?: string;
      bio?: string;
      rId?: string;
    }> = [];

    let imgIdx = 0;
    for (const c of contacts) {
      let assignedRId: string | undefined;
      if (c.cardImageDataUri) {
        const parsed = parseDataUri(c.cardImageDataUri);
        if (parsed) {
          imgIdx += 1;
          const mediaFileName = `proposal_contact_${nextSlideNum}_${imgIdx}.${parsed.ext}`;
          zip.file(`ppt/media/${mediaFileName}`, parsed.buffer);
          contentTypesXml = ensureContentTypeDefault(contentTypesXml, parsed.ext, parsed.mime);
          assignedRId = `rId${imgIdx + 1}`;
          slideRelEntries.push(
            `<Relationship Id="${assignedRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaFileName}"/>`
          );
        }
      }
      mediaRefs.push({
        name: c.name,
        title: c.title,
        email: c.email,
        bio: c.bio,
        rId: assignedRId,
      });
    }

    const contactsSlideXml = buildKeyContactsSlideXml({
      slideNumber: 2,
      contacts: mediaRefs,
      slideWidthEmu,
      slideHeightEmu,
    });
    const contactsRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRelEntries.join('')}</Relationships>`;

    zip.file(newSlideZipPath, contactsSlideXml);
    zip.file(`ppt/slides/_rels/slide${nextSlideNum}.xml.rels`, contactsRelsXml);

    presRelsXml = presRelsXml.replace(
      '</Relationships>',
      `<Relationship Id="${newPresRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${newSlideRelTarget}"/></Relationships>`
    );

    // Insert right after the first <p:sldId .../> (Introduction slide)
    const firstSldIdMatch = presXml.match(/<p:sldId\b[^>]*\/>/);
    if (firstSldIdMatch) {
      presXml = presXml.replace(
        firstSldIdMatch[0],
        `${firstSldIdMatch[0]}<p:sldId id="${newSldId}" r:id="${newPresRId}"/>`
      );
    } else {
      presXml = presXml.replace(
        '</p:sldIdLst>',
        `<p:sldId id="${newSldId}" r:id="${newPresRId}"/></p:sldIdLst>`
      );
    }

    contentTypesXml = ensureContentTypeOverride(
      contentTypesXml,
      `/${newSlideZipPath}`,
      'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
    );
    zip.file('[Content_Types].xml', contentTypesXml);
  }

  zip.file(presXmlPath, presXml);
  zip.file(presRelsPath, presRelsXml);

  // Renumber static slide number placeholders to match final slide order
  const finalRelMap = new Map<string, string>();
  for (const m of presRelsXml.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) {
    finalRelMap.set(m[1], m[2]);
  }
  const finalSlides = [...presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)]
    .map((m) => finalRelMap.get(m[1]) || '')
    .filter(Boolean)
    .map((tgt) => `ppt/${tgt.replace(/^\/?ppt\//, '').replace(/^\/+/, '')}`);
  for (let i = 0; i < finalSlides.length; i++) {
    const sPath = finalSlides[i];
    const sFile = zip.file(sPath);
    if (!sFile) continue;
    let sXml = await sFile.async('string');
    const updated = replaceShapeByPredicate(
      sXml,
      (sp, _id, t) =>
        /name="Slide Number Placeholder/i.test(sp) ||
        (/name="Slide Footer"/i.test(sp) && /^\d+$/.test(t.trim())),
      (sp) =>
        sp.replace(/<a:t(?:\s[^>]*)?>\s*\d+\s*<\/a:t>/g, `<a:t>${i + 1}</a:t>`)
    );
    if (updated !== sXml) {
      zip.file(sPath, updated);
    }
  }

  // Update docProps/core.xml metadata
  const coreXml = await zip.file('docProps/core.xml')?.async('string');
  if (coreXml) {
    const nowIso = new Date().toISOString();
    let updatedCore = coreXml.replace(
      /<dc:title>[\s\S]*?<\/dc:title>/,
      `<dc:title>${escapeXml(proposalTitle)}</dc:title>`
    );
    updatedCore = updatedCore.replace(
      /<dc:creator>[\s\S]*?<\/dc:creator>/,
      `<dc:creator>${escapeXml(input.requestingPartner.name || 'Hourani & Partners')}</dc:creator>`
    );
    updatedCore = updatedCore.replace(
      /<dcterms:modified[^>]*>[\s\S]*?<\/dcterms:modified>/,
      `<dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>`
    );
    zip.file('docProps/core.xml', updatedCore);
  }

  const outBuf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const fileName = buildVersionedProposalFileName(proposalTitle, input.version);

  return {
    buffer: outBuf,
    fileName,
    templateSource: input.templateSource,
    templateFileName: input.templateFileName,
    validation: {
      totalFee: input.calc.totalEffectiveFee,
      currency: input.currency,
      phaseCount: input.phases.length,
      assumptionCount: input.assumptions.filter((a) => a.trim()).length,
      format: input.format,
      checksPassed: input.phases.length > 0 && input.calc.totalEffectiveFee >= 0,
    },
  };
}
