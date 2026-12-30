/**
 * Single Authoritative Proposal Pricer Calculation Engine.
 * Used identically by: Proposal Editor, Quick Pricing, Summaries, Admin Reporting,
 * Phase Analytics, Pricing Committee Approvals, and PowerPoint Exports.
 */

export type FeeStructure =
  | 'fixed_fee'
  | 'fee_estimate'
  | 'standard_hourly'
  | 'discounted_hourly'
  | 'success_fee';

export type ApprovedDiscountPct = 0 | 5 | 10 | 15;

export type ProposalCurrency = 'USD' | 'AED' | 'SAR' | 'EUR' | 'GBP';

export type ProposalStatus = 'draft' | 'sent' | 'won' | 'lost';

export type ProposalApprovalStatus =
  | 'not_required'
  | 'pending_committee'
  | 'pending_partner'
  | 'approved'
  | 'rejected'
  | 'invalidated';

export const APPROVED_DISCOUNT_OPTIONS: ReadonlyArray<ApprovedDiscountPct> = [5, 10, 15];
export const DEFAULT_HOURLY_DISCOUNT_PCT: ApprovedDiscountPct = 10;
export const MAX_RISK_ADJUSTMENT_PCT = 12.5;
export const MAX_PROPOSAL_PHASES = 10;

export const CURRENCY_RATES_TO_USD: Record<ProposalCurrency, number> = {
  USD: 1,
  AED: 3.6725,
  SAR: 3.75,
  EUR: 0.92,
  GBP: 0.79,
};

export interface RiskQuestionDef {
  id: string;
  label: string;
  description: string;
  allocationPct: number;
}

export interface ProposalRiskOption {
  id: string;
  label: string;
  pct: number;
}

export interface ProposalRiskQuestion {
  id: string;
  title: string;
  question: string;
  description: string;
  kind?: 'client_type' | 'standard';
  defaultOptionId: string;
  active: boolean;
  options: ProposalRiskOption[];
}

export interface ProposalRiskMatrixConfig {
  maxCapPct: number;
  questions: ProposalRiskQuestion[];
  updatedAt?: string;
  updatedBy?: string;
}

export type RiskAnswerMap = Record<string, string | boolean>;

export const DEFAULT_PROPOSAL_RISK_MATRIX: ProposalRiskMatrixConfig = {
  maxCapPct: MAX_RISK_ADJUSTMENT_PCT,
  questions: [
    {
      id: 'client_type',
      title: 'Client Type',
      question: 'Is the client an individual or a corporate?',
      description: 'Individual clients carry a higher collection and engagement risk.',
      kind: 'client_type',
      defaultOptionId: 'corporate',
      active: true,
      options: [
        { id: 'corporate', label: 'Corporate', pct: 0 },
        { id: 'individual', label: 'Individual', pct: 1.5 },
      ],
    },
    {
      id: 'scope_clarity',
      title: 'Scope Clarity',
      question: 'How well defined are the deliverables?',
      description: 'Risk of scope creep; clarity of what is in and out of scope.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.5 },
      ],
    },
    {
      id: 'matter_complexity',
      title: 'Matter Complexity',
      question: 'How complex or novel is the matter?',
      description: 'Legal/technical difficulty, novelty, multi-jurisdictional issues.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.5 },
      ],
    },
    {
      id: 'client_behavior',
      title: 'Client Behavior',
      question: 'How demanding is the client to work with?',
      description: 'Responsiveness, decisiveness, number of stakeholders, demands.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.0 },
      ],
    },
    {
      id: 'iteration_intensity',
      title: 'Iteration & Negotiation Intensity',
      question: 'How much drafting and negotiation is expected?',
      description: 'Drafts, negotiation rounds, opposing party dynamics.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.0 },
      ],
    },
    {
      id: 'duration_dependencies',
      title: 'Duration & External Dependencies',
      question: 'How exposed is the timeline to outside parties?',
      description: 'Court delays, regulators, counterparties, deal velocity.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.0 },
      ],
    },
    {
      id: 'commercial_collection_risk',
      title: 'Commercial & Collection Risk',
      question: 'How much fee or payment pressure is there?',
      description: 'Fee pressure, payment risk, strategic discounting.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.5 },
      ],
    },
  ],
};

export function normalizeClientEntityCategory(raw?: string | null): 'Corporate' | 'Individual' {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'person' || s === 'individual' || s === 'ind' || s === 'natural' || s.startsWith('pers') || s.startsWith('ind')) {
    return 'Individual';
  }
  return 'Corporate';
}

function slugId(raw: string, fallback: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return cleaned || fallback;
}

export function sanitizeProposalRiskMatrix(raw: unknown): ProposalRiskMatrixConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_PROPOSAL_RISK_MATRIX;
  const obj = raw as Record<string, unknown>;
  const rawCap = Number(obj.maxCapPct);
  const maxCapPct =
    Number.isFinite(rawCap) && rawCap >= 0 && rawCap <= 50
      ? Number(rawCap.toFixed(2))
      : MAX_RISK_ADJUSTMENT_PCT;

  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  const seenQ = new Set<string>();
  const questions: ProposalRiskQuestion[] = [];

  for (let i = 0; i < Math.min(rawQuestions.length, 30); i++) {
    const rq = (rawQuestions[i] && typeof rawQuestions[i] === 'object' ? rawQuestions[i] : {}) as Record<string, unknown>;
    const title = String(rq.title ?? '').trim().slice(0, 120);
    if (!title) continue;
    let qid = slugId(String(rq.id ?? title), `factor_${i + 1}`);
    while (seenQ.has(qid)) qid = `${qid}_${i + 1}`;
    seenQ.add(qid);

    const rawOpts = Array.isArray(rq.options) ? rq.options : [];
    const seenOpt = new Set<string>();
    const options: ProposalRiskOption[] = [];
    for (let j = 0; j < Math.min(rawOpts.length, 10); j++) {
      const ro = (rawOpts[j] && typeof rawOpts[j] === 'object' ? rawOpts[j] : {}) as Record<string, unknown>;
      const label = String(ro.label ?? '').trim().slice(0, 60);
      if (!label) continue;
      let oid = slugId(String(ro.id ?? label), `opt_${j + 1}`);
      while (seenOpt.has(oid)) oid = `${oid}_${j + 1}`;
      seenOpt.add(oid);
      const pctNum = Number(ro.pct);
      const pct = Number.isFinite(pctNum) ? Math.max(0, Math.min(50, Number(pctNum.toFixed(2)))) : 0;
      options.push({ id: oid, label, pct });
    }
    if (options.length < 2) continue;
    const rawDef = String(rq.defaultOptionId ?? '');
    const defaultOptionId = options.some((o) => o.id === rawDef) ? rawDef : options[0].id;
    questions.push({
      id: qid,
      title,
      question: String(rq.question ?? '').trim().slice(0, 240),
      description: String(rq.description ?? '').trim().slice(0, 320),
      kind: rq.kind === 'client_type' ? 'client_type' : 'standard',
      defaultOptionId,
      active: rq.active !== false,
      options,
    });
  }

  if (questions.length === 0) return DEFAULT_PROPOSAL_RISK_MATRIX;
  return {
    maxCapPct,
    questions,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
    updatedBy: typeof obj.updatedBy === 'string' ? obj.updatedBy : undefined,
  };
}

export function getDefaultRiskAnswers(
  matrix?: ProposalRiskMatrixConfig | null,
  clientCategory?: 'Corporate' | 'Individual'
): Record<string, string> {
  const m = matrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
  const answers: Record<string, string> = {};
  for (const q of m.questions) {
    if (q.kind === 'client_type' && clientCategory) {
      const target = clientCategory.toLowerCase();
      const matched = q.options.find(
        (o) => o.id.toLowerCase() === target || o.label.toLowerCase() === target
      );
      answers[q.id] = matched?.id ?? q.defaultOptionId;
    } else {
      answers[q.id] = q.defaultOptionId;
    }
  }
  return answers;
}

export function riskPctToRating(pct: number, maxCapPct = MAX_RISK_ADJUSTMENT_PCT): InitialRiskRating {
  if (pct >= Math.min(maxCapPct, 8)) return 'Critical';
  if (pct >= 5) return 'High';
  if (pct >= 2) return 'Medium';
  return 'Low';
}

export interface RiskBreakdownResult {
  rawTotalPct: number;
  cappedTotalPct: number;
  maxCapPct: number;
  isCapped: boolean;
  rating: InitialRiskRating;
  items: Array<{
    questionId: string;
    title: string;
    optionId: string;
    optionLabel: string;
    pct: number;
  }>;
}

export function computeRiskBreakdown(
  riskAnswers: RiskAnswerMap | null | undefined,
  matrix?: ProposalRiskMatrixConfig | null
): RiskBreakdownResult {
  const m = matrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
  const ans = riskAnswers && typeof riskAnswers === 'object' ? riskAnswers : {};
  const items: RiskBreakdownResult['items'] = [];
  let rawTotal = 0;

  for (const q of m.questions) {
    if (!q.active || q.options.length === 0) continue;
    const rawVal = ans[q.id];
    let selectedOpt =
      typeof rawVal === 'string'
        ? q.options.find(
            (o) => o.id.toLowerCase() === rawVal.trim().toLowerCase() || o.label.toLowerCase() === rawVal.trim().toLowerCase()
          )
        : undefined;
    if (!selectedOpt) {
      selectedOpt = q.options.find((o) => o.id === q.defaultOptionId) ?? q.options[0];
    }
    rawTotal += selectedOpt.pct;
    items.push({
      questionId: q.id,
      title: q.title,
      optionId: selectedOpt.id,
      optionLabel: selectedOpt.label,
      pct: selectedOpt.pct,
    });
  }

  // Legacy boolean fallback for older saved proposals created before the matrix
  if (items.length > 0 && rawTotal === 0) {
    for (const q of RISK_QUESTIONNAIRE) {
      if (ans[q.id] === true) rawTotal += q.allocationPct;
    }
  }

  const rawTotalPct = Number(rawTotal.toFixed(2));
  const cappedTotalPct = Math.min(m.maxCapPct, rawTotalPct);
  const isCapped = rawTotalPct > m.maxCapPct;
  return {
    rawTotalPct,
    cappedTotalPct,
    maxCapPct: m.maxCapPct,
    isCapped,
    rating: riskPctToRating(cappedTotalPct, m.maxCapPct),
    items,
  };
}

/**
 * Legacy fixed proposal-level risk questionnaire definitions retained strictly for backward-compatible scoring of older proposals.
 */
export const RISK_QUESTIONNAIRE: ReadonlyArray<RiskQuestionDef> = [
  {
    id: 'multi_jurisdiction',
    label: 'Multi-jurisdiction coordination',
    description: 'Matter spans 2+ legal jurisdictions or regulators.',
    allocationPct: 2.5,
  },
  {
    id: 'compressed_timeline',
    label: 'Compressed / urgent timeline',
    description: 'Accelerated deliverables requiring out-of-hours resourcing.',
    allocationPct: 2.5,
  },
  {
    id: 'novel_or_complex_law',
    label: 'Novel / complex legal issues',
    description: 'Unsettled regulatory framework, bespoke structuring, or high litigation complexity.',
    allocationPct: 2.5,
  },
  {
    id: 'counterparty_adversarial',
    label: 'Heightened counterparty / enforcement risk',
    description: 'Hostile negotiations, multi-party dispute, or high-profile public scrutiny.',
    allocationPct: 2.5,
  },
  {
    id: 'third_party_dependency',
    label: 'Heavy external / client dependency',
    description: 'Scope depends significantly on external advisors, incomplete data, or approvals.',
    allocationPct: 2.5,
  },
];

export const DEFAULT_ASSUMPTIONS_ORDERED: ReadonlyArray<string> = [
  'Our fees are exclusive of applicable VAT, court fees, filing fees, translation costs, and out-of-pocket disbursements.',
  'Fees are based on the scope, deliverables, and timelines outlined in this proposal; material scope changes will be agreed in writing.',
  'Our work relies on timely receipt of complete, accurate instructions and documentation from the client and its advisers.',
  'Unless expressly stated otherwise, this proposal covers legal advice under the specified governing law and jurisdiction only.',
  'Invoices are payable within 30 days of issue in the stated proposal currency. USD rate cards remain our reference benchmark.',
  'Standard conflicts clearance, AML/KYC onboarding, and execution of our engagement letter are required prior to commencing work.',
];

export interface RateCardEntry {
  id: string;
  entryKind: 'grade_default' | 'individual';
  userId?: string | null;
  displayName: string;
  grade: string;
  office: string;
  currency: ProposalCurrency;
  standardHourlyRate: number;
  gradeAvgHourlyCost: number;
  actualHourlyCost: number;
  bioSummary?: string;
  active: boolean;
  isBaselinePlaceholder?: boolean;
}

export interface AllocationInput {
  id: string;
  userId?: string | null;
  timekeeperName: string;
  grade: string;
  hours: number;
  hourlyRate: number;
  actualHourlyCost?: number;
}

export interface PhaseInput {
  id: string;
  phaseOrder: number;
  name: string;
  scopeDescription: string;
  assumptions: string;
  timeline: string;
  feeStructure: FeeStructure;
  discountPct: number;
  quotedFee: number;
  successFeeDescription?: string;
  successFeeTriggerPct?: number;
  allocations: AllocationInput[];
}

export interface PricingVisibilityContext {
  isPartnerViewer: boolean;
  hasFullCalculator: boolean;
  canViewIndividualRates: boolean;
  canViewStaffCosts: boolean;
}

export interface PhaseCalculation {
  phaseId: string;
  phaseOrder: number;
  name: string;
  feeStructure: FeeStructure;
  discountPct: ApprovedDiscountPct;
  totalHours: number;
  eligibleEarnerCount2h: number;
  standardFee: number;
  recommendedFee: number;
  quotedFee: number;
  effectiveFee: number;
  partnerActualMinFee: number;
  gradeAvgMinFee: number;
  applicableMinFee: number;
  belowPartnerMinimum: boolean;
  belowApplicableMinimum: boolean;
  actualCostTotal: number;
  gradeAvgCostTotal: number;
  marginAmount: number;
  marginPct: number;
  blendedRate: number;
  limitedThresholdMet: boolean;
}

export interface ProposalCalculationResult {
  currency: ProposalCurrency;
  riskAdjustmentPct: number;
  phases: PhaseCalculation[];
  totalHours: number;
  totalEligibleEarners2h: number;
  limitedThresholdMet: boolean;
  totalStandardFee: number;
  totalRecommendedFee: number;
  totalQuotedFee: number;
  totalEffectiveFee: number;
  totalPartnerActualMinFee: number;
  totalGradeAvgMinFee: number;
  totalApplicableMinFee: number;
  requiresPricingCommittee: boolean;
  totalActualCost: number;
  totalGradeAvgCost: number;
  grossMarginAmount: number;
  grossMarginPct: number;
  blendedRate: number;
}

/**
 * Approved rounded rate table helper: rounds hourly rates cleanly to nearest $25 (or $5 if < $100).
 */
export function roundApprovedRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  if (rate < 100) return Math.round(rate / 5) * 5;
  return Math.round(rate / 25) * 25;
}

/**
 * Rounds fee totals cleanly to nearest 50.
 */
export function roundFeeAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount / 50) * 50;
}

/**
 * Computes discounted hourly rate using the approved rounded rate table.
 */
export function getDiscountedHourlyRate(standardRate: number, discountPct: number): number {
  const safeDisc = normalizeDiscountPct(discountPct);
  if (safeDisc === 0) return roundApprovedRate(standardRate);
  return roundApprovedRate(standardRate * (1 - safeDisc / 100));
}

export function normalizeDiscountPct(val: unknown): ApprovedDiscountPct {
  const n = Number(val);
  if (n === 5 || n === 10 || n === 15) return n;
  return 0;
}

export function computeRiskAdjustmentPct(
  riskAnswers: RiskAnswerMap | null | undefined,
  matrix?: ProposalRiskMatrixConfig | null
): number {
  return computeRiskBreakdown(riskAnswers, matrix).cappedTotalPct;
}

function resolveGradeDefaultCost(grade: string, rateCards: ReadonlyArray<RateCardEntry>): number {
  const g = (grade || '').toLowerCase();
  const exact = rateCards.find(
    (rc) => rc.entryKind === 'grade_default' && rc.grade.toLowerCase() === g
  );
  if (exact && exact.gradeAvgHourlyCost > 0) return exact.gradeAvgHourlyCost;
  if (g.includes('partner')) return 410;
  if (g.includes('counsel')) return 315;
  if (g.includes('senior')) return 240;
  if (g.includes('junior')) return 125;
  if (g.includes('paralegal') || g.includes('trainee')) return 85;
  return 175;
}

function resolveEffectiveMinimumMultiplier(): number {
  // Minimum fee threshold preserves a 1.35x recovery floor above cost baseline
  return 1.35;
}

export function calculateProposalPricing(params: {
  currency: ProposalCurrency;
  phases: ReadonlyArray<PhaseInput>;
  riskAnswers?: RiskAnswerMap | null;
  riskMatrix?: ProposalRiskMatrixConfig | null;
  rateCards: ReadonlyArray<RateCardEntry>;
  isPartnerViewer: boolean;
}): ProposalCalculationResult {
  const riskAdjustmentPct = computeRiskAdjustmentPct(params.riskAnswers, params.riskMatrix);
  const riskMultiplier = 1 + riskAdjustmentPct / 100;
  const minMult = resolveEffectiveMinimumMultiplier();
  const globalEarnerHours = new Map<string, number>();

  const phases: PhaseCalculation[] = params.phases.map((phase) => {
    const discPct: ApprovedDiscountPct =
      phase.feeStructure === 'discounted_hourly'
        ? normalizeDiscountPct(phase.discountPct || DEFAULT_HOURLY_DISCOUNT_PCT) || DEFAULT_HOURLY_DISCOUNT_PCT
        : 0;

    let totalHours = 0;
    let standardFee = 0;
    let discountedHourlyFee = 0;
    let actualCostTotal = 0;
    let gradeAvgCostTotal = 0;
    const phaseEarnerHours = new Map<string, number>();

    for (const alloc of phase.allocations || []) {
      const hours = Math.max(0, Number(alloc.hours) || 0);
      const stdRate = Math.max(0, Number(alloc.hourlyRate) || 0);
      const gradeAvgCost = resolveGradeDefaultCost(alloc.grade, params.rateCards);
      const matchedInd = alloc.userId
        ? params.rateCards.find((r) => r.entryKind === 'individual' && r.userId === alloc.userId)
        : undefined;
      const actualCost =
        typeof alloc.actualHourlyCost === 'number' && alloc.actualHourlyCost > 0
          ? alloc.actualHourlyCost
          : matchedInd && matchedInd.actualHourlyCost > 0
            ? matchedInd.actualHourlyCost
            : gradeAvgCost;

      totalHours += hours;
      standardFee += hours * stdRate;
      discountedHourlyFee += hours * getDiscountedHourlyRate(stdRate, discPct);
      actualCostTotal += hours * actualCost;
      gradeAvgCostTotal += hours * gradeAvgCost;

      if (hours > 0) {
        const key = (alloc.userId || alloc.timekeeperName || alloc.id).toLowerCase().trim();
        phaseEarnerHours.set(key, (phaseEarnerHours.get(key) ?? 0) + hours);
        globalEarnerHours.set(key, (globalEarnerHours.get(key) ?? 0) + hours);
      }
    }

    const eligibleEarnerCount2h = Array.from(phaseEarnerHours.values()).filter((h) => h >= 2).length;
    const limitedThresholdMet = eligibleEarnerCount2h >= 2;

    const partnerActualMinFee = roundFeeAmount(actualCostTotal * minMult);
    const gradeAvgMinFee = roundFeeAmount(gradeAvgCostTotal * minMult);
    const applicableMinFee = params.isPartnerViewer ? partnerActualMinFee : gradeAvgMinFee;
    const recommendedFee = roundFeeAmount(standardFee * riskMultiplier);

    const rawQuoted = Math.max(0, Number(phase.quotedFee) || 0);
    const effectiveFee =
      phase.feeStructure === 'standard_hourly'
        ? roundFeeAmount(standardFee)
        : phase.feeStructure === 'discounted_hourly'
          ? roundFeeAmount(discountedHourlyFee)
          : rawQuoted;

    const belowPartnerMinimum = effectiveFee > 0 && partnerActualMinFee > 0 && effectiveFee < partnerActualMinFee;
    const belowApplicableMinimum = effectiveFee > 0 && applicableMinFee > 0 && effectiveFee < applicableMinFee;

    const costBasis = params.isPartnerViewer ? actualCostTotal : gradeAvgCostTotal;
    const marginAmount = Number((effectiveFee - costBasis).toFixed(2));
    const marginPct = effectiveFee > 0 ? Number(((marginAmount / effectiveFee) * 100).toFixed(1)) : 0;
    const blendedRate = totalHours > 0 ? Number((effectiveFee / totalHours).toFixed(2)) : 0;

    return {
      phaseId: phase.id,
      phaseOrder: phase.phaseOrder,
      name: phase.name,
      feeStructure: phase.feeStructure,
      discountPct: discPct,
      totalHours: Number(totalHours.toFixed(2)),
      eligibleEarnerCount2h,
      standardFee: roundFeeAmount(standardFee),
      recommendedFee,
      quotedFee: roundFeeAmount(rawQuoted),
      effectiveFee,
      partnerActualMinFee,
      gradeAvgMinFee,
      applicableMinFee,
      belowPartnerMinimum,
      belowApplicableMinimum,
      actualCostTotal: Number(actualCostTotal.toFixed(2)),
      gradeAvgCostTotal: Number(gradeAvgCostTotal.toFixed(2)),
      marginAmount,
      marginPct,
      blendedRate,
      limitedThresholdMet,
    };
  });

  const totalEligibleEarners2h = Array.from(globalEarnerHours.values()).filter((h) => h >= 2).length;
  const limitedThresholdMet = totalEligibleEarners2h >= 2;

  const totalHours = Number(phases.reduce((s, p) => s + p.totalHours, 0).toFixed(2));
  const totalStandardFee = roundFeeAmount(phases.reduce((s, p) => s + p.standardFee, 0));
  const totalRecommendedFee = roundFeeAmount(phases.reduce((s, p) => s + p.recommendedFee, 0));
  const totalQuotedFee = roundFeeAmount(phases.reduce((s, p) => s + p.quotedFee, 0));
  const totalEffectiveFee = roundFeeAmount(phases.reduce((s, p) => s + p.effectiveFee, 0));
  const totalPartnerActualMinFee = roundFeeAmount(phases.reduce((s, p) => s + p.partnerActualMinFee, 0));
  const totalGradeAvgMinFee = roundFeeAmount(phases.reduce((s, p) => s + p.gradeAvgMinFee, 0));
  const totalApplicableMinFee = params.isPartnerViewer ? totalPartnerActualMinFee : totalGradeAvgMinFee;
  const totalActualCost = Number(phases.reduce((s, p) => s + p.actualCostTotal, 0).toFixed(2));
  const totalGradeAvgCost = Number(phases.reduce((s, p) => s + p.gradeAvgCostTotal, 0).toFixed(2));

  const costBasis = params.isPartnerViewer ? totalActualCost : totalGradeAvgCost;
  const grossMarginAmount = Number((totalEffectiveFee - costBasis).toFixed(2));
  const grossMarginPct =
    totalEffectiveFee > 0 ? Number(((grossMarginAmount / totalEffectiveFee) * 100).toFixed(1)) : 0;
  const blendedRate = totalHours > 0 ? Number((totalEffectiveFee / totalHours).toFixed(2)) : 0;

  // Pricing Committee approval triggers ONLY when a phase quote OR total quote is below its Partner actual-cost minimum
  const requiresPricingCommittee =
    phases.some((p) => p.belowPartnerMinimum) ||
    (totalEffectiveFee > 0 && totalPartnerActualMinFee > 0 && totalEffectiveFee < totalPartnerActualMinFee);

  return {
    currency: params.currency,
    riskAdjustmentPct,
    phases,
    totalHours,
    totalEligibleEarners2h,
    limitedThresholdMet,
    totalStandardFee,
    totalRecommendedFee,
    totalQuotedFee,
    totalEffectiveFee,
    totalPartnerActualMinFee,
    totalGradeAvgMinFee,
    totalApplicableMinFee,
    requiresPricingCommittee,
    totalActualCost,
    totalGradeAvgCost,
    grossMarginAmount,
    grossMarginPct,
    blendedRate,
  };
}

/**
 * Strict server-side visibility projection:
 * - Never leaks raw staff costs unless canViewStaffCosts === true.
 * - Never leaks individual lawyer rates unless canViewIndividualRates === true AND hasFullCalculator === true.
 * - Enforces Limited Calculator rule across ALL fee structures: totals suppressed until >= 2 earners each have >= 2 hours.
 */
export function projectCalculationForViewer(
  calc: ProposalCalculationResult,
  visibility: PricingVisibilityContext
) {
  const showTotals = visibility.hasFullCalculator || calc.limitedThresholdMet;
  const showCosts = visibility.canViewStaffCosts;

  return {
    currency: calc.currency,
    riskAdjustmentPct: calc.riskAdjustmentPct,
    limitedModeActive: !visibility.hasFullCalculator,
    limitedThresholdMet: calc.limitedThresholdMet,
    suppressedReason: !showTotals
      ? 'Limited calculator visibility requires at least 2 fee earners with 2+ hours each before totals can be displayed.'
      : null,
    requiresPricingCommittee: calc.requiresPricingCommittee,
    totalHours: showTotals ? calc.totalHours : null,
    totalStandardFee: showTotals ? calc.totalStandardFee : null,
    totalRecommendedFee: showTotals ? calc.totalRecommendedFee : null,
    totalQuotedFee: showTotals ? calc.totalQuotedFee : null,
    totalEffectiveFee: showTotals ? calc.totalEffectiveFee : null,
    totalApplicableMinFee: showTotals ? calc.totalApplicableMinFee : null,
    blendedRate: showTotals && visibility.hasFullCalculator ? calc.blendedRate : null,
    // Staff cost & full margin math ONLY exposed when explicit opt-in permission is held
    ...(showCosts
      ? {
          totalActualCost: calc.totalActualCost,
          totalGradeAvgCost: calc.totalGradeAvgCost,
          totalPartnerActualMinFee: calc.totalPartnerActualMinFee,
          grossMarginAmount: calc.grossMarginAmount,
          grossMarginPct: calc.grossMarginPct,
        }
      : {
          // Summary view profitability indicator permitted when threshold met, without exposing raw costs
          grossMarginBand:
            showTotals
              ? calc.grossMarginPct >= 45
                ? 'Strong'
                : calc.grossMarginPct >= 25
                  ? 'Acceptable'
                  : 'Below Target'
              : null,
        }),
    phases: calc.phases.map((p) => {
      const showPhaseTotals = visibility.hasFullCalculator || p.limitedThresholdMet;
      return {
        phaseId: p.phaseId,
        phaseOrder: p.phaseOrder,
        name: p.name,
        feeStructure: p.feeStructure,
        discountPct: p.discountPct,
        limitedThresholdMet: p.limitedThresholdMet,
        belowMinimum: p.belowPartnerMinimum,
        totalHours: showPhaseTotals ? p.totalHours : null,
        standardFee: showPhaseTotals ? p.standardFee : null,
        recommendedFee: showPhaseTotals ? p.recommendedFee : null,
        quotedFee: showPhaseTotals ? p.quotedFee : null,
        effectiveFee: showPhaseTotals ? p.effectiveFee : null,
        applicableMinFee: showPhaseTotals ? p.applicableMinFee : null,
        blendedRate: showPhaseTotals && visibility.hasFullCalculator ? p.blendedRate : null,
        ...(showCosts
          ? {
              actualCostTotal: p.actualCostTotal,
              gradeAvgCostTotal: p.gradeAvgCostTotal,
              marginAmount: p.marginAmount,
              marginPct: p.marginPct,
            }
          : {}),
      };
    }),
  };
}

export function sanitizeAllocationsForViewer(
  allocations: ReadonlyArray<AllocationInput>,
  visibility: PricingVisibilityContext
) {
  return allocations.map((a) => ({
    id: a.id,
    userId: a.userId ?? null,
    timekeeperName: a.timekeeperName,
    grade: a.grade,
    hours: a.hours,
    hourlyRate: visibility.canViewIndividualRates && visibility.hasFullCalculator ? a.hourlyRate : null,
    ...(visibility.canViewStaffCosts ? { actualHourlyCost: a.actualHourlyCost ?? null } : {}),
  }));
}

export function formatMoney(amount: number | null | undefined, currency: ProposalCurrency): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'Restricted';
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
}

export const STANDARD_JURISDICTIONS: ReadonlyArray<string> = [
  'UAE Onshore',
  'DIFC',
  'ADGM',
  'Kingdom of Saudi Arabia',
  'Bahrain',
  'Qatar',
  'Kuwait',
  'Oman',
  'Egypt',
  'United Kingdom',
  'France',
  'United States',
  'Multi-Jurisdiction',
];

export function inferJurisdictionFromOfficeOrCountry(params: {
  office?: string | null;
  countryCode?: string | null;
  currency?: string | null;
}): string | null {
  const office = String(params.office ?? '').toLowerCase();
  if (office.includes('dubai') || office.includes('abu dhabi') || office.includes('uae')) return 'UAE Onshore';
  if (office.includes('difc')) return 'DIFC';
  if (office.includes('adgm')) return 'ADGM';
  if (office.includes('riyadh') || office.includes('jeddah') || office.includes('khobar') || office.includes('saudi')) {
    return 'Kingdom of Saudi Arabia';
  }
  if (office.includes('paris') || office.includes('france')) return 'France';
  if (office.includes('united kingdom') || office.includes('london') || office.includes('uk')) return 'United Kingdom';
  if (office.includes('new york') || office.includes('united states') || office.includes('usa')) return 'United States';

  const country = String(params.countryCode ?? '').trim().toUpperCase();
  const byCountry: Record<string, string> = {
    AE: 'UAE Onshore',
    UAE: 'UAE Onshore',
    SA: 'Kingdom of Saudi Arabia',
    KSA: 'Kingdom of Saudi Arabia',
    SAU: 'Kingdom of Saudi Arabia',
    BH: 'Bahrain',
    QA: 'Qatar',
    KW: 'Kuwait',
    OM: 'Oman',
    EG: 'Egypt',
    GB: 'United Kingdom',
    UK: 'United Kingdom',
    FR: 'France',
    US: 'United States',
    USA: 'United States',
  };
  if (country && byCountry[country]) return byCountry[country];

  const cur = String(params.currency ?? '').trim().toUpperCase();
  if (cur === 'SAR') return 'Kingdom of Saudi Arabia';
  if (cur === 'AED') return 'UAE Onshore';
  if (cur === 'GBP') return 'United Kingdom';
  return null;
}

export type InitialRiskRating = 'Low' | 'Medium' | 'High' | 'Critical';

export type ConflictFlagLevel = 'none' | 'potential' | 'confirmed';

export interface InitialRiskAssessmentInput {
  pepOrGovEntity?: boolean;
  sanctionsOrHighRiskJurisdiction?: boolean;
  newUnverifiedClient?: boolean;
  crossBorderMatter?: boolean;
  complexOwnershipStructure?: boolean;
  adverseMediaOrReputational?: boolean;
  regulatedFinancialEntity?: boolean;
  conflictConcern?: ConflictFlagLevel;
  notes?: string;
}

export interface InitialRiskFactorDef {
  key: keyof Omit<InitialRiskAssessmentInput, 'conflictConcern' | 'notes'>;
  label: string;
  description: string;
  weight: number;
}

export const INITIAL_RISK_FACTORS: ReadonlyArray<InitialRiskFactorDef> = [
  {
    key: 'pepOrGovEntity',
    label: 'PEP / Government / State-Owned Entity',
    description: 'Client, UBO, or key counterparty is a politically exposed person or public body.',
    weight: 35,
  },
  {
    key: 'sanctionsOrHighRiskJurisdiction',
    label: 'Sanctions / High-Risk Jurisdiction Nexus',
    description: 'Involves sanctioned parties, export controls, or FATF high-risk jurisdictions.',
    weight: 35,
  },
  {
    key: 'adverseMediaOrReputational',
    label: 'Adverse Media / Reputational Sensitivity',
    description: 'Public scrutiny, regulatory investigation, or high-profile dispute exposure.',
    weight: 25,
  },
  {
    key: 'newUnverifiedClient',
    label: 'New / Unverified Client (No 3E KYC)',
    description: 'Client is not yet onboarded in Elite 3E and requires full AML/KYC clearance.',
    weight: 15,
  },
  {
    key: 'complexOwnershipStructure',
    label: 'Complex Ownership / Trust / Offshore',
    description: 'Multi-layered SPVs, trusts, foundations, or opaque beneficial ownership.',
    weight: 15,
  },
  {
    key: 'crossBorderMatter',
    label: 'Cross-Border / Multi-Jurisdiction Scope',
    description: 'Mandate spans multiple jurisdictions, governing laws, or foreign counsel.',
    weight: 10,
  },
  {
    key: 'regulatedFinancialEntity',
    label: 'Regulated Financial / Publicly Listed',
    description: 'Central bank, CMA, DFSA, FSRA, or listed-issuer regulatory requirements.',
    weight: 5,
  },
];

export interface InitialRiskAssessmentResult {
  score: number;
  rating: InitialRiskRating;
  triggers: string[];
  recommendedAction: string;
  normalizedInput: Required<Omit<InitialRiskAssessmentInput, 'notes'>> & { notes: string };
}

export function computeInitialRiskAssessment(
  raw: InitialRiskAssessmentInput | null | undefined,
  opts?: { clientType?: 'existing' | 'new' }
): InitialRiskAssessmentResult {
  const input = raw && typeof raw === 'object' ? raw : {};
  const conflictConcern: ConflictFlagLevel =
    input.conflictConcern === 'confirmed' || input.conflictConcern === 'potential'
      ? input.conflictConcern
      : 'none';
  const normalizedInput = {
    pepOrGovEntity: Boolean(input.pepOrGovEntity),
    sanctionsOrHighRiskJurisdiction: Boolean(input.sanctionsOrHighRiskJurisdiction),
    newUnverifiedClient:
      input.newUnverifiedClient !== undefined
        ? Boolean(input.newUnverifiedClient)
        : opts?.clientType === 'new',
    crossBorderMatter: Boolean(input.crossBorderMatter),
    complexOwnershipStructure: Boolean(input.complexOwnershipStructure),
    adverseMediaOrReputational: Boolean(input.adverseMediaOrReputational),
    regulatedFinancialEntity: Boolean(input.regulatedFinancialEntity),
    conflictConcern,
    notes: String(input.notes ?? '').slice(0, 1500),
  };

  let score = 0;
  const triggers: string[] = [];
  for (const f of INITIAL_RISK_FACTORS) {
    if (normalizedInput[f.key]) {
      score += f.weight;
      triggers.push(f.label);
    }
  }
  if (conflictConcern === 'potential') {
    score += 15;
    triggers.push('Potential conflict check concern');
  } else if (conflictConcern === 'confirmed') {
    score += 35;
    triggers.push('Confirmed conflict concern - clearance required');
  }

  score = Math.min(100, Math.round(score));
  let rating: InitialRiskRating = 'Low';
  let recommendedAction = 'Proceed with standard proposal terms; complete routine conflicts & KYC before engagement.';
  if (score >= 75 || conflictConcern === 'confirmed' || (normalizedInput.pepOrGovEntity && normalizedInput.sanctionsOrHighRiskJurisdiction)) {
    rating = 'Critical';
    recommendedAction = 'Escalate immediately to MLRO, Conflicts & Managing Partner before sending engagement letter.';
  } else if (score >= 50) {
    rating = 'High';
    recommendedAction = 'Flag for Enhanced Due Diligence (EDD) and Compliance / Conflicts review prior to engagement.';
  } else if (score >= 25) {
    rating = 'Medium';
    recommendedAction = 'Note elevated factors in proposal assumptions and run standard pre-engagement conflicts & AML screening.';
  }

  return { score, rating, triggers, recommendedAction, normalizedInput };
}

