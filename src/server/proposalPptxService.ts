import PptxGenJS from 'pptxgenjs';
import {
  formatMoney,
  type ProposalCalculationResult,
  type ProposalCurrency,
} from '../lib/pricingEngine.ts';
import type { MidTemplateCatalog } from './midTemplateCatalog.ts';
import {
  buildVersionedProposalFileName,
  populateProposalTemplatePptx,
  type MidFormSelections,
} from './proposalTemplateService.ts';

export type ProposalPptxFormat = 'short' | 'mid' | 'long';

const NAVY = '1E3A5F';
const GOLD = 'B8934A';
const SLATE = '334155';
const MUTED = '64748B';
const LIGHT_BG = 'F8FAFC';
const BORDER = 'CBD5E1';
const FONT = 'Avenir';

export interface ProposalPptxInput {
  format: ProposalPptxFormat;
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
  includePartnerBio?: boolean;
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
  templateBuffer?: Buffer | null;
  templateFileName?: string;
  templateSource?: 'sharepoint' | 'local';
  midSelections?: MidFormSelections;
  midCatalog?: MidTemplateCatalog | null;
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

function addSlideHeader(slide: PptxGenJS.Slide, title: string, subtitle?: string) {
  slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: GOLD } });
  slide.addText(title, {
    x: 0.65,
    y: 0.35,
    w: 10.5,
    h: 0.5,
    fontFace: FONT,
    fontSize: 22,
    bold: true,
    color: NAVY,
    autoFit: true,
  });
  if (subtitle) {
    slide.addText(subtitle, {
      x: 0.65,
      y: 0.82,
      w: 11.8,
      h: 0.3,
      fontFace: FONT,
      fontSize: 10,
      color: MUTED,
      autoFit: true,
    });
  }
  slide.addText('HOURANI & PARTNERS', {
    x: 10.6,
    y: 0.38,
    w: 2.1,
    h: 0.3,
    align: 'right',
    fontFace: FONT,
    fontSize: 9,
    bold: true,
    color: GOLD,
    charSpacing: 1.5,
  });
}

function addSlideFooter(slide: PptxGenJS.Slide, ref: string, pageNum: number) {
  slide.addShape('line', { x: 0.65, y: 7.02, w: 12.03, h: 0, line: { color: BORDER, width: 0.5 } });
  slide.addText(`Confidential Legal Proposal  |  ${ref}`, {
    x: 0.65,
    y: 7.08,
    w: 8.5,
    h: 0.28,
    fontFace: FONT,
    fontSize: 8,
    color: MUTED,
  });
  slide.addText(`${pageNum}`, {
    x: 11.8,
    y: 7.08,
    w: 0.88,
    h: 0.28,
    align: 'right',
    fontFace: FONT,
    fontSize: 8,
    color: MUTED,
  });
}

export async function generateProposalPptxBuffer(input: ProposalPptxInput): Promise<{
  buffer: Buffer;
  fileName: string;
  templateSource: 'sharepoint' | 'local' | 'generated';
  templateFileName?: string;
  validation: {
    totalFee: number;
    currency: ProposalCurrency;
    phaseCount: number;
    assumptionCount: number;
    format: ProposalPptxFormat;
    checksPassed: boolean;
  };
}> {
  if (input.format === 'long') {
    throw new Error('Long form PowerPoint format is not yet approved for production export. Please use Short form or Mid form.');
  }

  // Prefer authentic Hourani PowerPoint template (.pptx) population preserving all masters, layouts, logos & A4 geometry
  if (input.templateBuffer && input.templateBuffer.length > 0) {
    const populated = await populateProposalTemplatePptx({
      ...input,
      format: input.format,
      templateBuffer: input.templateBuffer,
      templateFileName: input.templateFileName || `${input.format}_form_template.pptx`,
      templateSource: input.templateSource || 'local',
      version: input.version,
    });
    return {
      buffer: populated.buffer,
      fileName: populated.fileName,
      templateSource: populated.templateSource,
      templateFileName: populated.templateFileName,
      validation: populated.validation,
    };
  }

  const noEmDash = (s: string) => String(s ?? '').replace(/\u2014/g, '-');
  const cleanInput: ProposalPptxInput = {
    ...input,
    title: noEmDash(input.title),
    clientName: noEmDash(input.clientName),
    practiceArea: noEmDash(input.practiceArea),
    jurisdiction: noEmDash(input.jurisdiction),
    office: noEmDash(input.office),
    executiveSummary: noEmDash(input.executiveSummary),
    assumptions: (input.assumptions ?? []).map((a) => noEmDash(a)),
    phases: (input.phases ?? []).map((ph) => ({
      ...ph,
      name: noEmDash(ph.name),
      scopeDescription: noEmDash(ph.scopeDescription),
      timeline: noEmDash(ph.timeline),
    })),
    requestingPartner: {
      ...input.requestingPartner,
      name: noEmDash(input.requestingPartner.name),
      title: input.requestingPartner.title ? noEmDash(input.requestingPartner.title) : input.requestingPartner.title,
      bio: input.requestingPartner.bio ? noEmDash(input.requestingPartner.bio) : input.requestingPartner.bio,
    },
    dealTitle: input.dealTitle ? noEmDash(input.dealTitle) : undefined,
    proposalDate: input.proposalDate ? noEmDash(input.proposalDate) : undefined,
    partnerContacts: (input.partnerContacts ?? []).slice(0, 3).map((pc) => ({
      name: noEmDash(pc.name),
      title: pc.title ? noEmDash(pc.title) : undefined,
      email: pc.email ? noEmDash(pc.email) : undefined,
      bio: pc.bio ? noEmDash(pc.bio) : undefined,
      cardImageDataUri: pc.cardImageDataUri,
    })),
  };
  input = cleanInput;

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pptx.author = 'Hourani & Partners';
  pptx.company = 'Hourani & Partners';
  pptx.subject = input.title;
  pptx.title = `${input.referenceNumber} - ${input.title}`;

  let pageNum = 1;

  // Slide 1: Branded Cover Slide
  const cover = pptx.addSlide();
  cover.background = { color: NAVY };
  cover.addShape('rect', { x: 0, y: 0, w: 0.22, h: 7.5, fill: { color: GOLD } });
  cover.addText('HOURANI & PARTNERS', {
    x: 0.9,
    y: 1.0,
    w: 6.0,
    h: 0.4,
    fontFace: FONT,
    fontSize: 12,
    bold: true,
    color: GOLD,
    charSpacing: 3,
  });
  cover.addText('FEE PROPOSAL', {
    x: 0.9,
    y: 2.0,
    w: 11.0,
    h: 0.4,
    fontFace: FONT,
    fontSize: 13,
    color: 'CBD5E1',
    charSpacing: 2,
  });
  cover.addText(input.title.slice(0, 140), {
    x: 0.9,
    y: 2.45,
    w: 11.2,
    h: 1.6,
    fontFace: FONT,
    fontSize: 34,
    bold: true,
    color: 'FFFFFF',
    shrinkText: true,
  });
  cover.addShape('rect', { x: 0.9, y: 4.35, w: 1.8, h: 0.05, fill: { color: GOLD } });
  cover.addText(`Prepared for ${input.clientName}`, {
    x: 0.9,
    y: 4.65,
    w: 10.0,
    h: 0.45,
    fontFace: FONT,
    fontSize: 16,
    color: 'E2E8F0',
    shrinkText: true,
  });
  cover.addText(
    `${input.practiceArea}  |  ${input.jurisdiction}  |  ${input.office}  |  Ref: ${input.referenceNumber}${input.proposalDate ? `  |  Date: ${input.proposalDate}` : ''}`,
    {
      x: 0.9,
      y: 5.2,
      w: 11.2,
      h: 0.35,
      fontFace: FONT,
      fontSize: 11,
      color: '94A3B8',
    }
  );
  if (input.dealTitle?.trim()) {
    cover.addText(`Deal: ${input.dealTitle.trim().slice(0, 120)}`, {
      x: 0.9,
      y: 5.6,
      w: 10.5,
      h: 0.35,
      fontFace: FONT,
      fontSize: 11,
      italic: true,
      color: GOLD,
    });
  }
  cover.addText(
    `Requesting Partner: ${input.requestingPartner.name}${input.requestingPartner.email ? `  •  ${input.requestingPartner.email}` : ''}`,
    {
      x: 0.9,
      y: 6.4,
      w: 11.0,
      h: 0.35,
      fontFace: FONT,
      fontSize: 10,
      color: 'CBD5E1',
    }
  );

  // Slide 2: Executive Summary & Scope Overview (Mid Form includes full summary slide; Short form keeps concise)
  pageNum += 1;
  const scopeSlide = pptx.addSlide();
  addSlideHeader(
    scopeSlide,
    input.format === 'short' ? 'Mandate Overview & Scope' : 'Executive Summary & Approach',
    `${input.clientName} - ${input.practiceArea} (${input.jurisdiction})`
  );
  if (input.executiveSummary.trim()) {
    scopeSlide.addText(input.executiveSummary.trim().slice(0, 1100), {
      x: 0.65,
      y: 1.3,
      w: 12.03,
      h: 1.45,
      fontFace: FONT,
      fontSize: 12,
      color: SLATE,
      valign: 'top',
      shrinkText: true,
    });
  }

  const scopeRows: PptxGenJS.TableRow[] = [
    [
      { text: 'Phase', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
      { text: 'Scope Summary', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
      { text: 'Timeline', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
    ],
  ];
  for (const p of input.phases.slice(0, 10)) {
    scopeRows.push([
      { text: `${p.phaseOrder}. ${p.name.slice(0, 48)}`, options: { bold: true, color: NAVY, fill: { color: LIGHT_BG } } },
      { text: (p.scopeDescription || '-').slice(0, 260), options: { color: SLATE } },
      { text: p.timeline || 'TBD', options: { color: SLATE, align: 'center' } },
    ]);
  }
  scopeSlide.addTable(scopeRows, {
    x: 0.65,
    y: input.executiveSummary.trim() ? 2.9 : 1.35,
    w: 12.03,
    colW: [3.2, 6.83, 2.0],
    fontFace: FONT,
    fontSize: 10,
    border: { type: 'solid', color: BORDER, pt: 0.5 },
    margin: 0.08,
    autoPage: true,
  });
  addSlideFooter(scopeSlide, input.referenceNumber, pageNum);

  // Slide 3: Editable Native PowerPoint Fee Table
  pageNum += 1;
  const feeSlide = pptx.addSlide();
  addSlideHeader(
    feeSlide,
    'Proposed Fees',
    `All figures shown in ${input.currency}. Hourly rate cards remain benchmarked in USD where applicable.`
  );

  const feeRows: PptxGenJS.TableRow[] = [
    [
      { text: 'Phase', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
      { text: 'Basis', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
      { text: 'Timeline', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY }, align: 'center' } },
      { text: `Amount (${input.currency})`, options: { bold: true, color: 'FFFFFF', fill: { color: NAVY }, align: 'right' } },
    ],
  ];

  for (const p of input.phases.slice(0, 10)) {
    const calcPhase = input.calc.phases.find((cp) => cp.phaseOrder === p.phaseOrder);
    const amount = calcPhase ? calcPhase.effectiveFee : 0;
    feeRows.push([
      { text: `${p.phaseOrder}. ${p.name.slice(0, 60)}`, options: { color: SLATE } },
      { text: feeStructureLabel(p.feeStructure, p.discountPct), options: { color: SLATE } },
      { text: p.timeline || 'TBD', options: { color: SLATE, align: 'center' } },
      { text: formatMoney(amount, input.currency), options: { bold: true, color: NAVY, align: 'right' } },
    ]);
  }
  feeRows.push([
    { text: 'Total Proposed Fees', options: { bold: true, color: NAVY, fill: { color: 'EFF6FF' }, colspan: 3 } },
    {
      text: formatMoney(input.calc.totalEffectiveFee, input.currency),
      options: { bold: true, color: NAVY, fill: { color: 'EFF6FF' }, align: 'right' },
    },
  ]);

  feeSlide.addTable(feeRows, {
    x: 0.65,
    y: 1.4,
    w: 12.03,
    colW: [5.2, 2.5, 1.9, 2.43],
    fontFace: FONT,
    fontSize: 11,
    border: { type: 'solid', color: BORDER, pt: 0.5 },
    margin: 0.1,
  });

  const firstPct =
    typeof input.firstPaymentPct === 'number' && Number.isFinite(input.firstPaymentPct)
      ? Math.max(0, Math.min(100, input.firstPaymentPct))
      : 50;
  const secondWeeks =
    typeof input.secondPaymentWeeks === 'number' && Number.isFinite(input.secondPaymentWeeks)
      ? Math.max(0, Math.round(input.secondPaymentWeeks))
      : 4;
  const remainingPct = Math.max(0, Number((100 - firstPct).toFixed(1)));

  feeSlide.addShape('roundRect', {
    x: 0.65,
    y: 5.75,
    w: 12.03,
    h: 0.55,
    fill: { color: LIGHT_BG },
    line: { color: BORDER, width: 0.5 },
  });
  feeSlide.addText(
    `Payment Schedule:  First payment ${firstPct}% of fixed fee on engagement  |  Second payment (${remainingPct}%) due after ${secondWeeks} week${secondWeeks === 1 ? '' : 's'}`,
    {
      x: 0.85,
      y: 5.87,
      w: 11.6,
      h: 0.3,
      fontFace: FONT,
      fontSize: 10,
      bold: true,
      color: NAVY,
    }
  );

  if (input.includeCostsAndExpenses !== false) {
    feeSlide.addText(
      'Costs & Expenses: Amounts exclude applicable VAT, statutory/court filing fees, translation costs, and third-party disbursements.',
      {
        x: 0.65,
        y: 6.45,
        w: 12.03,
        h: 0.35,
        fontFace: FONT,
        fontSize: 9,
        italic: true,
        color: MUTED,
      }
    );
  }
  addSlideFooter(feeSlide, input.referenceNumber, pageNum);

  // Optional Slide: Standard Hourly Rates Schedule
  if (input.includeHourlyRates !== false && Array.isArray(input.hourlyRatesSchedule) && input.hourlyRatesSchedule.length > 0) {
    pageNum += 1;
    const rateSlide = pptx.addSlide();
    addSlideHeader(rateSlide, 'Standard Hourly Rates', 'Reference hourly rates (USD) for out-of-scope or hourly work');
    const rateRows: PptxGenJS.TableRow[] = [
      [
        { text: 'Grade / Title', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY } } },
        { text: 'Standard Hourly Rate (USD)', options: { bold: true, color: 'FFFFFF', fill: { color: NAVY }, align: 'right' } },
      ],
    ];
    for (const r of input.hourlyRatesSchedule.slice(0, 12)) {
      rateRows.push([
        { text: noEmDash(r.grade), options: { color: SLATE } },
        { text: `USD ${Math.round(r.rate).toLocaleString('en-US')}`, options: { bold: true, color: NAVY, align: 'right' } },
      ]);
    }
    rateSlide.addTable(rateRows, {
      x: 0.65,
      y: 1.45,
      w: 12.03,
      colW: [8.03, 4.0],
      fontFace: FONT,
      fontSize: 11,
      border: { type: 'solid', color: BORDER, pt: 0.5 },
      margin: 0.1,
    });
    addSlideFooter(rateSlide, input.referenceNumber, pageNum);
  }

  // Optional Slide: Ordered Assumptions
  if (input.includeAssumptions !== false) {
    pageNum += 1;
    const assumSlide = pptx.addSlide();
    addSlideHeader(assumSlide, 'Key Assumptions', 'Basis of preparation for the proposed mandate');
    const assumptionBullets = input.assumptions
      .filter((a) => a.trim())
      .map((a, idx) => ({
        text: `${idx + 1}.  ${a.trim().slice(0, 320)}`,
        options: { fontFace: FONT, fontSize: 11.5, color: SLATE, paraSpaceAfter: 10 },
      }));
    if (assumptionBullets.length > 0) {
      assumSlide.addText(assumptionBullets, {
        x: 0.75,
        y: 1.4,
        w: 11.8,
        h: 5.2,
        valign: 'top',
        shrinkText: true,
      });
    } else {
      assumSlide.addText('Standard engagement terms and assumptions apply.', {
        x: 0.75,
        y: 1.5,
        w: 10,
        h: 0.5,
        fontFace: FONT,
        fontSize: 12,
        color: MUTED,
      });
    }
    addSlideFooter(assumSlide, input.referenceNumber, pageNum);
  }

  // Key Contact Cards (up to 3 partner contact cards when selected in Proposal Lab, or Mid Form default)
  const contacts =
    input.partnerContacts && input.partnerContacts.length > 0
      ? input.partnerContacts.slice(0, 3)
      : input.format === 'mid' || input.includePartnerBio
        ? [input.requestingPartner]
        : [];

  if (contacts.length > 0) {
    pageNum += 1;
    const bioSlide = pptx.addSlide();
    addSlideHeader(
      bioSlide,
      contacts.length > 1 ? 'Key Contacts' : 'Key Contact',
      'Your primary points of contact at Hourani & Partners'
    );
    const gap = 0.3;
    const totalW = 12.03;
    const cardW = (totalW - gap * (contacts.length - 1)) / contacts.length;
    contacts.forEach((c, idx) => {
      const cx = 0.65 + idx * (cardW + gap);
      const cardDataUri =
        'cardImageDataUri' in c && typeof c.cardImageDataUri === 'string'
          ? c.cardImageDataUri
          : undefined;
      if (cardDataUri) {
        // Render authentic designed partner contact card image fetched from SharePoint Assets
        bioSlide.addShape('roundRect', {
          x: cx,
          y: 1.4,
          w: cardW,
          h: 4.9,
          fill: { color: 'FFFFFF' },
          line: { color: BORDER, width: 0.75 },
        });
        bioSlide.addImage({
          data: cardDataUri,
          x: cx + 0.12,
          y: 1.52,
          w: cardW - 0.24,
          h: 4.66,
          sizing: { type: 'contain', w: cardW - 0.24, h: 4.66 },
        });
        return;
      }
      bioSlide.addShape('roundRect', {
        x: cx,
        y: 1.5,
        w: cardW,
        h: 4.1,
        fill: { color: LIGHT_BG },
        line: { color: BORDER, width: 0.75 },
      });
      bioSlide.addShape('rect', { x: cx, y: 1.5, w: 0.12, h: 4.1, fill: { color: GOLD } });
      bioSlide.addText(c.name, {
        x: cx + 0.32,
        y: 1.85,
        w: cardW - 0.5,
        h: 0.55,
        fontFace: FONT,
        fontSize: contacts.length === 1 ? 22 : contacts.length === 2 ? 17 : 14,
        bold: true,
        color: NAVY,
        shrinkText: true,
      });
      bioSlide.addText(c.title || 'Partner', {
        x: cx + 0.32,
        y: 2.4,
        w: cardW - 0.5,
        h: 0.35,
        fontFace: FONT,
        fontSize: 11,
        bold: true,
        color: GOLD,
        shrinkText: true,
      });
      if (c.email) {
        bioSlide.addText(c.email, {
          x: cx + 0.32,
          y: 2.8,
          w: cardW - 0.5,
          h: 0.3,
          fontFace: FONT,
          fontSize: 10,
          color: SLATE,
          shrinkText: true,
        });
      }
      if (c.bio) {
        bioSlide.addText(c.bio.slice(0, contacts.length === 1 ? 800 : 420), {
          x: cx + 0.32,
          y: 3.25,
          w: cardW - 0.5,
          h: 2.0,
          fontFace: FONT,
          fontSize: contacts.length === 1 ? 11 : 9.5,
          color: SLATE,
          valign: 'top',
          shrinkText: true,
        });
      }
    });
    addSlideFooter(bioSlide, input.referenceNumber, pageNum);
  }

  const rawBuf = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  const fileName = buildVersionedProposalFileName(input.title, input.version);

  return {
    buffer: Buffer.from(rawBuf),
    fileName,
    templateSource: 'generated',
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
