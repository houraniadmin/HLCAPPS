import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import {
  canAccessFunction,
  canAccessPage,
} from '../lib/accessControl.ts';
import {
  calculateProposalPricing,
  computeInitialRiskAssessment,
  computeRiskAdjustmentPct,
  computeRiskBreakdown,
  CURRENCY_RATES_TO_USD,
  DEFAULT_ASSUMPTIONS_ORDERED,
  DEFAULT_HOURLY_DISCOUNT_PCT,
  DEFAULT_PROPOSAL_RISK_MATRIX,
  inferJurisdictionFromOfficeOrCountry,
  MAX_PROPOSAL_PHASES,
  normalizeClientEntityCategory,
  normalizeDiscountPct,
  projectCalculationForViewer,
  sanitizeAllocationsForViewer,
  sanitizeProposalRiskMatrix,
  STANDARD_JURISDICTIONS,
  type AllocationInput,
  type FeeStructure,
  type InitialRiskAssessmentInput,
  type PhaseInput,
  type PricingVisibilityContext,
  type ProposalCurrency,
  type ProposalRiskMatrixConfig,
  type RateCardEntry,
  type RiskAnswerMap,
} from '../lib/pricingEngine.ts';
import { userHasAnyRole } from '../lib/roles.ts';
import type { UserPersona } from '../types/domain.ts';
import { getCachedAccessMatrix } from './accessMatrixStore.ts';
import { getDbPool } from './db.ts';
import {
  executeSafeODataPreviewGet,
  getElite3EPreviewReadiness,
  searchElite3EODataPreviewClients,
} from './elite3eManager.ts';
import {
  draftExperienceCredentialContent,
  extractTextFromRfpBuffer,
  generateProposalDraftFromBrief,
  isProposalAiConfigured,
} from './proposalAiService.ts';
import {
  generateProposalPptxBuffer,
  type ProposalPptxFormat,
} from './proposalPptxService.ts';
import { getMidTemplateCatalog } from './midTemplateCatalog.ts';
import {
  DEFAULT_PROPOSAL_ASSETS_SP_FOLDER,
  fetchPartnerContactCardDataUri,
  fetchProposalTemplateBuffer,
  listLocalProposalAssetsManifest,
  listSharePointProposalAssets,
} from './proposalAssetsService.ts';
import {
  deleteSharePointDriveItemById,
  getSharePointConfigStatus,
  listSharePointFolderChildren,
  parseSharePointFolderInput,
  searchSharePointFiles,
  uploadProposalFileToSharePoint,
} from './sharePointGraphAdapter.ts';

interface ProposalRouteDeps {
  state: {
    personas: UserPersona[];
    requests: Array<{ id: string; referenceNumber: string; title: string; clientName?: string }>;
  };
  getActiveUser: (req: Request) => UserPersona;
  recordAudit: (entry: {
    actor: UserPersona;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
  }) => void;
}

const VALID_CURRENCIES = new Set<ProposalCurrency>(['USD', 'AED', 'SAR', 'EUR', 'GBP']);
const VALID_FEE_STRUCTURES = new Set<FeeStructure>([
  'fixed_fee',
  'fee_estimate',
  'standard_hourly',
  'discounted_hourly',
  'success_fee',
]);
const VALID_STATUSES = new Set(['draft', 'sent', 'won', 'lost']);

const PARTNER_ROLES = ['responsible_partner', 'management_committee'] as const;

// Per-user sliding-window rate limiter specifically for sensitive AI & export routes (20 req/min)
const sensitiveRateBuckets = new Map<string, number[]>();
function checkSensitiveRateLimit(userId: string, scope: string, maxPerMin = 20): boolean {
  const key = `${scope}:${userId}`;
  const now = Date.now();
  const hits = (sensitiveRateBuckets.get(key) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= maxPerMin) return false;
  hits.push(now);
  sensitiveRateBuckets.set(key, hits);
  if (sensitiveRateBuckets.size > 2_000) {
    for (const [k, arr] of sensitiveRateBuckets) {
      if (arr.length === 0 || now - arr[arr.length - 1] >= 60_000) sensitiveRateBuckets.delete(k);
    }
  }
  return true;
}

function getVisibilityContext(user: UserPersona): PricingVisibilityContext {
  const matrix = getCachedAccessMatrix();
  const isPartnerViewer = userHasAnyRole(user, [...PARTNER_ROLES]);
  return {
    isPartnerViewer,
    hasFullCalculator: canAccessFunction(user, 'proposal_calculator_full', matrix),
    canViewIndividualRates: canAccessFunction(user, 'proposal_view_individual_rates', matrix),
    canViewStaffCosts: canAccessFunction(user, 'proposal_view_staff_costs', matrix),
  };
}

function isProposalAdmin(user: UserPersona): boolean {
  return canAccessPage(user, 'proposal_admin', getCachedAccessMatrix());
}

function safeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function genProposalRef(): string {
  const year = new Date().getUTCFullYear();
  const rand = crypto.randomInt(1000, 9999);
  return `PROP-${year}-${rand}`;
}

function requirePool(res: Response): Pool | null {
  const pool = getDbPool();
  if (!pool) {
    res.status(503).json({ error: 'PostgreSQL database is unavailable for Proposal Pricer operations.' });
    return null;
  }
  return pool;
}

async function loadRateCards(poolOrClient: Pool | PoolClient): Promise<RateCardEntry[]> {
  const res = await poolOrClient.query<{
    id: string;
    entry_kind: 'grade_default' | 'individual';
    user_id: string | null;
    display_name: string;
    grade: string;
    office: string;
    currency: ProposalCurrency;
    standard_hourly_rate: string | number;
    grade_avg_hourly_cost: string | number;
    actual_hourly_cost: string | number;
    bio_summary: string;
    active: boolean;
    is_baseline_placeholder: boolean;
  }>(`SELECT * FROM public.proposal_rate_cards WHERE active = TRUE ORDER BY entry_kind, grade, display_name`);
  return res.rows.map((r) => ({
    id: r.id,
    entryKind: r.entry_kind,
    userId: r.user_id,
    displayName: r.display_name,
    grade: r.grade,
    office: r.office,
    currency: VALID_CURRENCIES.has(r.currency) ? r.currency : 'USD',
    standardHourlyRate: Number(r.standard_hourly_rate || 0),
    gradeAvgHourlyCost: Number(r.grade_avg_hourly_cost || 0),
    actualHourlyCost: Number(r.actual_hourly_cost || 0),
    bioSummary: r.bio_summary || '',
    active: Boolean(r.active),
    isBaselinePlaceholder: Boolean(r.is_baseline_placeholder),
  }));
}

async function loadProposalFull(poolOrClient: Pool | PoolClient, proposalId: string) {
  const pRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposals WHERE id = $1 LIMIT 1`,
    [proposalId]
  );
  const p = pRes.rows[0];
  if (!p) return null;

  // Execute sequentially so a single request never fans out into 6 parallel pool connections
  const phRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_phases WHERE proposal_id = $1 ORDER BY phase_order ASC`,
    [proposalId]
  );
  const alRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_allocations WHERE proposal_id = $1 ORDER BY id ASC`,
    [proposalId]
  );
  const coRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_contributors WHERE proposal_id = $1 ORDER BY added_at ASC`,
    [proposalId]
  );
  const apRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_approvals WHERE proposal_id = $1 ORDER BY created_at DESC`,
    [proposalId]
  );
  const exRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_exports WHERE proposal_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [proposalId]
  );
  const prRes = await poolOrClient.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_precedent_refs WHERE proposal_id = $1 ORDER BY added_at DESC`,
    [proposalId]
  );

  const allocsByPhase = new Map<string, AllocationInput[]>();
  for (const a of alRes.rows) {
    const pid = String(a.phase_id);
    const list = allocsByPhase.get(pid) ?? [];
    list.push({
      id: String(a.id),
      userId: a.user_id ? String(a.user_id) : null,
      timekeeperName: String(a.timekeeper_name),
      grade: String(a.grade),
      hours: Number(a.hours || 0),
      hourlyRate: Number(a.hourly_rate || 0),
      actualHourlyCost: Number(a.actual_hourly_cost || 0),
    });
    allocsByPhase.set(pid, list);
  }

  const phases: PhaseInput[] = phRes.rows.map((ph) => ({
    id: String(ph.id),
    phaseOrder: Number(ph.phase_order),
    name: String(ph.name),
    scopeDescription: String(ph.scope_description || ''),
    assumptions: String(ph.assumptions || ''),
    timeline: String(ph.timeline || ''),
    feeStructure: (VALID_FEE_STRUCTURES.has(String(ph.fee_structure) as FeeStructure)
      ? String(ph.fee_structure)
      : 'fixed_fee') as FeeStructure,
    discountPct: Number(ph.discount_pct || 0),
    quotedFee: Number(ph.quoted_fee || 0),
    successFeeDescription: String(ph.success_fee_description || ''),
    successFeeTriggerPct: Number(ph.success_fee_trigger_pct || 0),
    allocations: allocsByPhase.get(String(ph.id)) ?? [],
  }));

  return {
    row: p,
    phases,
    contributors: coRes.rows.map((c) => ({
      userId: String(c.user_id),
      userName: String(c.user_name),
      addedBy: String(c.added_by),
      addedAt: new Date(String(c.added_at)).toISOString(),
    })),
    approvals: apRes.rows.map((ap) => ({
      id: String(ap.id),
      stage: String(ap.stage),
      decision: String(ap.decision),
      reviewerUserId: String(ap.reviewer_user_id),
      reviewerName: String(ap.reviewer_name),
      pricingVersion: Number(ap.pricing_version),
      comments: String(ap.comments || ''),
      invalidated: Boolean(ap.invalidated),
      invalidatedAt: ap.invalidated_at ? new Date(String(ap.invalidated_at)).toISOString() : null,
      createdAt: new Date(String(ap.created_at)).toISOString(),
    })),
    exports: exRes.rows.map((ex) => ({
      id: String(ex.id),
      format: String(ex.format),
      fileName: String(ex.file_name),
      currency: String(ex.currency),
      pricingVersion: Number(ex.pricing_version),
      destination: String(ex.destination),
      sharepointWebUrl: ex.sharepoint_web_url ? String(ex.sharepoint_web_url) : null,
      sharepointFolderPath: ex.sharepoint_folder_path ? String(ex.sharepoint_folder_path) : null,
      createdBy: String(ex.created_by),
      createdAt: new Date(String(ex.created_at)).toISOString(),
    })),
    precedentRefs: prRes.rows.map((pr) => ({
      id: String(pr.id),
      sourceKind: String(pr.source_kind),
      sourceId: String(pr.source_id),
      title: String(pr.title),
      practiceArea: pr.practice_area ? String(pr.practice_area) : null,
      webUrl: pr.web_url ? String(pr.web_url) : null,
      addedBy: String(pr.added_by),
      addedAt: new Date(String(pr.added_at)).toISOString(),
    })),
  };
}

async function loadProposalsBatch(pool: Pool, limit = 200): Promise<Array<NonNullable<Awaited<ReturnType<typeof loadProposalFull>>>>> {
  // 7 sequential queries total regardless of proposal count (avoids N+1 pool exhaustion)
  const pRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposals ORDER BY updated_at DESC LIMIT $1`,
    [limit]
  );
  if (pRes.rows.length === 0) return [];
  const ids = pRes.rows.map((r) => String(r.id));

  const phRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_phases WHERE proposal_id = ANY($1::text[]) ORDER BY phase_order ASC`,
    [ids]
  );
  const alRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_allocations WHERE proposal_id = ANY($1::text[]) ORDER BY id ASC`,
    [ids]
  );
  const coRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_contributors WHERE proposal_id = ANY($1::text[]) ORDER BY added_at ASC`,
    [ids]
  );
  const apRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_approvals WHERE proposal_id = ANY($1::text[]) ORDER BY created_at DESC`,
    [ids]
  );
  const exRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_exports WHERE proposal_id = ANY($1::text[]) ORDER BY created_at DESC`,
    [ids]
  );
  const prRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM public.proposal_precedent_refs WHERE proposal_id = ANY($1::text[]) ORDER BY added_at DESC`,
    [ids]
  );

  const allocsByPhase = new Map<string, AllocationInput[]>();
  for (const a of alRes.rows) {
    const pid = String(a.phase_id);
    const list = allocsByPhase.get(pid) ?? [];
    list.push({
      id: String(a.id),
      userId: a.user_id ? String(a.user_id) : null,
      timekeeperName: String(a.timekeeper_name),
      grade: String(a.grade),
      hours: Number(a.hours || 0),
      hourlyRate: Number(a.hourly_rate || 0),
      actualHourlyCost: Number(a.actual_hourly_cost || 0),
    });
    allocsByPhase.set(pid, list);
  }

  const phasesByProp = new Map<string, PhaseInput[]>();
  for (const ph of phRes.rows) {
    const propId = String(ph.proposal_id);
    const list = phasesByProp.get(propId) ?? [];
    list.push({
      id: String(ph.id),
      phaseOrder: Number(ph.phase_order),
      name: String(ph.name),
      scopeDescription: String(ph.scope_description || ''),
      assumptions: String(ph.assumptions || ''),
      timeline: String(ph.timeline || ''),
      feeStructure: (VALID_FEE_STRUCTURES.has(String(ph.fee_structure) as FeeStructure)
        ? String(ph.fee_structure)
        : 'fixed_fee') as FeeStructure,
      discountPct: Number(ph.discount_pct || 0),
      quotedFee: Number(ph.quoted_fee || 0),
      successFeeDescription: String(ph.success_fee_description || ''),
      successFeeTriggerPct: Number(ph.success_fee_trigger_pct || 0),
      allocations: allocsByPhase.get(String(ph.id)) ?? [],
    });
    phasesByProp.set(propId, list);
  }

  const contribByProp = new Map<string, Array<{ userId: string; userName: string; addedBy: string; addedAt: string }>>();
  for (const c of coRes.rows) {
    const propId = String(c.proposal_id);
    const list = contribByProp.get(propId) ?? [];
    list.push({
      userId: String(c.user_id),
      userName: String(c.user_name),
      addedBy: String(c.added_by),
      addedAt: new Date(String(c.added_at)).toISOString(),
    });
    contribByProp.set(propId, list);
  }

  const approvalsByProp = new Map<
    string,
    Array<{
      id: string;
      stage: string;
      decision: string;
      reviewerUserId: string;
      reviewerName: string;
      pricingVersion: number;
      comments: string;
      invalidated: boolean;
      invalidatedAt: string | null;
      createdAt: string;
    }>
  >();
  for (const ap of apRes.rows) {
    const propId = String(ap.proposal_id);
    const list = approvalsByProp.get(propId) ?? [];
    list.push({
      id: String(ap.id),
      stage: String(ap.stage),
      decision: String(ap.decision),
      reviewerUserId: String(ap.reviewer_user_id),
      reviewerName: String(ap.reviewer_name),
      pricingVersion: Number(ap.pricing_version),
      comments: String(ap.comments || ''),
      invalidated: Boolean(ap.invalidated),
      invalidatedAt: ap.invalidated_at ? new Date(String(ap.invalidated_at)).toISOString() : null,
      createdAt: new Date(String(ap.created_at)).toISOString(),
    });
    approvalsByProp.set(propId, list);
  }

  const exportsByProp = new Map<
    string,
    Array<{
      id: string;
      format: string;
      fileName: string;
      currency: string;
      pricingVersion: number;
      destination: string;
      sharepointWebUrl: string | null;
      sharepointFolderPath: string | null;
      createdBy: string;
      createdAt: string;
    }>
  >();
  for (const ex of exRes.rows) {
    const propId = String(ex.proposal_id);
    const list = exportsByProp.get(propId) ?? [];
    if (list.length < 20) {
      list.push({
        id: String(ex.id),
        format: String(ex.format),
        fileName: String(ex.file_name),
        currency: String(ex.currency),
        pricingVersion: Number(ex.pricing_version),
        destination: String(ex.destination),
        sharepointWebUrl: ex.sharepoint_web_url ? String(ex.sharepoint_web_url) : null,
        sharepointFolderPath: ex.sharepoint_folder_path ? String(ex.sharepoint_folder_path) : null,
        createdBy: String(ex.created_by),
        createdAt: new Date(String(ex.created_at)).toISOString(),
      });
      exportsByProp.set(propId, list);
    }
  }

  const refsByProp = new Map<
    string,
    Array<{
      id: string;
      sourceKind: string;
      sourceId: string;
      title: string;
      practiceArea: string | null;
      webUrl: string | null;
      addedBy: string;
      addedAt: string;
    }>
  >();
  for (const pr of prRes.rows) {
    const propId = String(pr.proposal_id);
    const list = refsByProp.get(propId) ?? [];
    list.push({
      id: String(pr.id),
      sourceKind: String(pr.source_kind),
      sourceId: String(pr.source_id),
      title: String(pr.title),
      practiceArea: pr.practice_area ? String(pr.practice_area) : null,
      webUrl: pr.web_url ? String(pr.web_url) : null,
      addedBy: String(pr.added_by),
      addedAt: new Date(String(pr.added_at)).toISOString(),
    });
    refsByProp.set(propId, list);
  }

  return pRes.rows.map((row) => {
    const pid = String(row.id);
    return {
      row,
      phases: phasesByProp.get(pid) ?? [],
      contributors: contribByProp.get(pid) ?? [],
      approvals: approvalsByProp.get(pid) ?? [],
      exports: exportsByProp.get(pid) ?? [],
      precedentRefs: refsByProp.get(pid) ?? [],
    };
  });
}

function canUserAccessProposal(
  user: UserPersona,
  row: Record<string, unknown>,
  contributors: Array<{ userId: string }>
): boolean {
  if (isProposalAdmin(user)) return true;
  if (canAccessFunction(user, 'proposal_pricing_committee', getCachedAccessMatrix())) return true;
  if (String(row.creator_user_id) === user.id) return true;
  if (String(row.requesting_partner_id) === user.id) return true;
  if (contributors.some((c) => c.userId === user.id)) return true;
  return false;
}

function serializeProposalForViewer(
  full: NonNullable<Awaited<ReturnType<typeof loadProposalFull>>>,
  user: UserPersona,
  rateCards: RateCardEntry[],
  riskMatrix?: ProposalRiskMatrixConfig | null
) {
  const vis = getVisibilityContext(user);
  const currency = (VALID_CURRENCIES.has(String(full.row.currency) as ProposalCurrency)
    ? String(full.row.currency)
    : 'USD') as ProposalCurrency;
  const riskAnswers =
    full.row.risk_answers_jsonb && typeof full.row.risk_answers_jsonb === 'object'
      ? (full.row.risk_answers_jsonb as RiskAnswerMap)
      : {};
  const riskBreakdown = computeRiskBreakdown(riskAnswers, riskMatrix);
  const calc = calculateProposalPricing({
    currency,
    phases: full.phases,
    riskAnswers,
    riskMatrix,
    rateCards,
    isPartnerViewer: vis.isPartnerViewer,
  });
  const projectedCalc = projectCalculationForViewer(calc, vis);
  const assumptions = Array.isArray(full.row.assumptions_jsonb)
    ? (full.row.assumptions_jsonb as unknown[]).map((a) => String(a))
    : [...DEFAULT_ASSUMPTIONS_ORDERED];

  const clientType: 'existing' | 'new' =
    String(full.row.client_type) === 'existing' ? 'existing' : 'new';
  const clientDetails =
    full.row.client_details_jsonb && typeof full.row.client_details_jsonb === 'object'
      ? (full.row.client_details_jsonb as Record<string, unknown>)
      : {};
  const rawInitialRisk =
    full.row.initial_risk_jsonb && typeof full.row.initial_risk_jsonb === 'object'
      ? (full.row.initial_risk_jsonb as InitialRiskAssessmentInput)
      : {};
  const initialRiskEval = computeInitialRiskAssessment(rawInitialRisk, { clientType });

  return {
    id: String(full.row.id),
    referenceNumber: String(full.row.reference_number),
    title: String(full.row.title),
    clientName: String(full.row.client_name),
    clientType,
    clientDetails,
    clientId: full.row.client_id ? String(full.row.client_id) : null,
    threeEClientNumber: full.row.three_e_client_number ? String(full.row.three_e_client_number) : null,
    matterNumber: full.row.matter_number ? String(full.row.matter_number) : null,
    intakeRequestId: full.row.intake_request_id ? String(full.row.intake_request_id) : null,
    practiceArea: String(full.row.practice_area),
    office: String(full.row.office),
    jurisdiction: String(full.row.jurisdiction),
    currency,
    exchangeRateToUsd: Number(full.row.exchange_rate_to_usd || 1),
    requestingPartnerId: String(full.row.requesting_partner_id),
    requestingPartnerName: String(full.row.requesting_partner_name),
    creatorUserId: String(full.row.creator_user_id),
    creatorName: String(full.row.creator_name),
    status: String(full.row.status),
    approvalStatus: String(full.row.approval_status),
    executiveSummary: String(full.row.executive_summary || ''),
    assumptions,
    riskAnswers,
    riskAdjustmentPct: riskBreakdown.cappedTotalPct,
    riskBreakdown,
    initialRisk: initialRiskEval.normalizedInput,
    initialRiskScore: Number(full.row.initial_risk_score ?? Math.round(riskBreakdown.cappedTotalPct * 8)),
    initialRiskRating: riskBreakdown.rating,
    initialRiskEvaluation: initialRiskEval,
    pricingVersion: Number(full.row.pricing_version || 1),
    rowVersion: Number(full.row.row_version || 1),
    sharepointFolderUrl: full.row.sharepoint_folder_url ? String(full.row.sharepoint_folder_url) : null,
    createdAt: new Date(String(full.row.created_at)).toISOString(),
    updatedAt: new Date(String(full.row.updated_at)).toISOString(),
    phases: full.phases.map((ph) => ({
      ...ph,
      allocations: sanitizeAllocationsForViewer(ph.allocations, vis),
    })),
    contributors: full.contributors,
    approvals: full.approvals,
    exports: full.exports,
    precedentRefs: full.precedentRefs,
    calculation: projectedCalc,
    viewerPermissions: {
      ...vis,
      canDelete:
        isProposalAdmin(user) ||
        String(full.row.creator_user_id) === user.id,
      canSignAsPartner: String(full.row.requesting_partner_id) === user.id,
      canVoteCommittee: canAccessFunction(user, 'proposal_pricing_committee', getCachedAccessMatrix()),
      canShare: canAccessFunction(user, 'proposal_collaborate_share', getCachedAccessMatrix()),
      canExport: canAccessFunction(user, 'proposal_export_sharepoint', getCachedAccessMatrix()),
    },
  };
}

function normalizePhasesInput(rawPhases: unknown, rateCards: RateCardEntry[], existingCosts?: Map<string, number>): PhaseInput[] {
  if (!Array.isArray(rawPhases)) return [];
  return rawPhases.slice(0, MAX_PROPOSAL_PHASES).map((raw, idx) => {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const feeStructure = (VALID_FEE_STRUCTURES.has(String(obj.feeStructure) as FeeStructure)
      ? String(obj.feeStructure)
      : 'fixed_fee') as FeeStructure;
    const discountPct =
      feeStructure === 'discounted_hourly'
        ? normalizeDiscountPct(obj.discountPct ?? DEFAULT_HOURLY_DISCOUNT_PCT) || DEFAULT_HOURLY_DISCOUNT_PCT
        : 0;
    const rawAllocs = Array.isArray(obj.allocations) ? obj.allocations : [];
    const allocations: AllocationInput[] = rawAllocs.slice(0, 30).map((ra) => {
      const ao = (ra && typeof ra === 'object' ? ra : {}) as Record<string, unknown>;
      const aid = typeof ao.id === 'string' && ao.id.trim() ? ao.id.trim() : safeId('pa');
      const userId = typeof ao.userId === 'string' && ao.userId.trim() ? ao.userId.trim() : null;
      const grade = String(ao.grade ?? 'Associate').trim().slice(0, 60) || 'Associate';
      const indCard = userId
        ? rateCards.find((r) => r.entryKind === 'individual' && r.userId === userId)
        : undefined;
      const gradeCard = rateCards.find(
        (r) => r.entryKind === 'grade_default' && r.grade.toLowerCase() === grade.toLowerCase()
      );
      // Authoritative server-side rate & cost lookup (never trust client-supplied staff cost)
      const authoritativeRate =
        typeof ao.hourlyRate === 'number' && ao.hourlyRate > 0
          ? ao.hourlyRate
          : indCard?.standardHourlyRate ?? gradeCard?.standardHourlyRate ?? 475;
      const authoritativeCost =
        indCard?.actualHourlyCost ??
        existingCosts?.get(aid) ??
        gradeCard?.gradeAvgHourlyCost ??
        175;
      return {
        id: aid,
        userId,
        timekeeperName: String(ao.timekeeperName ?? indCard?.displayName ?? grade).trim().slice(0, 120) || 'Team Member',
        grade,
        hours: Math.max(0, Math.min(5000, Number(ao.hours) || 0)),
        hourlyRate: Math.max(0, Math.min(25_000, authoritativeRate)),
        actualHourlyCost: Math.max(0, authoritativeCost),
      };
    });

    return {
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : safeId('ph'),
      phaseOrder: idx + 1,
      name: String(obj.name ?? `Phase ${idx + 1}`).trim().slice(0, 120) || `Phase ${idx + 1}`,
      scopeDescription: String(obj.scopeDescription ?? '').slice(0, 4000),
      assumptions: String(obj.assumptions ?? '').slice(0, 2000),
      timeline: String(obj.timeline ?? '').trim().slice(0, 100),
      feeStructure,
      discountPct,
      quotedFee: Math.max(0, Math.min(100_000_000, Number(obj.quotedFee) || 0)),
      successFeeDescription: String(obj.successFeeDescription ?? '').slice(0, 1000),
      successFeeTriggerPct: Math.max(0, Math.min(100, Number(obj.successFeeTriggerPct) || 0)),
      allocations,
    };
  });
}

async function resolvePartnerName(
  poolOrClient: Pool | PoolClient,
  personas: UserPersona[],
  partnerId: string,
  fallbackName: string
): Promise<string> {
  const persona = personas.find((u) => u.id === partnerId);
  if (persona?.name) return persona.name;
  if (partnerId) {
    const e3Res = await poolOrClient.query<{ display_name: string }>(
      `SELECT display_name FROM public.elite3e_partners WHERE id = $1 OR timekeeper_id = $1 LIMIT 1`,
      [partnerId]
    ).catch(() => ({ rows: [] as Array<{ display_name: string }> }));
    if (e3Res.rows[0]?.display_name) return e3Res.rows[0].display_name;
  }
  return fallbackName.slice(0, 140);
}

const DEFAULT_PROPOSAL_SP_FOLDER = 'Proposal Templates & Toolkit/Precedent Proposals';

async function getProposalIntegrationConfig(pool: Pool) {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT proposal_sharepoint_enabled,
            proposal_sharepoint_retrieve_enabled,
            proposal_sharepoint_save_enabled,
            proposal_sharepoint_base_folder,
            proposal_sharepoint_approved_folders_jsonb,
            proposal_ai_enabled
       FROM public.integration_settings
      WHERE id = 'default'
      LIMIT 1`
  ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  const r = res.rows[0] ?? {};
  const approvedFolders = Array.isArray(r.proposal_sharepoint_approved_folders_jsonb)
    ? (r.proposal_sharepoint_approved_folders_jsonb as unknown[]).map((f) => String(f)).filter(Boolean)
    : ['Corporate', 'Disputes', 'Banking & Finance', 'Real Estate', 'Regulatory', 'Employment', 'Tax'];
  const rawBase = r.proposal_sharepoint_base_folder ? String(r.proposal_sharepoint_base_folder) : '';
  const parsedBase = parseSharePointFolderInput(rawBase);
  const sharePointBaseFolder =
    !parsedBase || parsedBase === 'Proposals' || parsedBase === 'Precedent Proposals'
      ? DEFAULT_PROPOSAL_SP_FOLDER
      : parsedBase;
  return {
    sharePointEnabled: r.proposal_sharepoint_enabled !== false,
    sharePointRetrieveEnabled: r.proposal_sharepoint_retrieve_enabled !== false,
    sharePointSaveEnabled: r.proposal_sharepoint_save_enabled !== false,
    sharePointBaseFolder,
    approvedFolders,
    aiEnabled: r.proposal_ai_enabled !== false,
    aiConfigured: isProposalAiConfigured(),
    sharePointConfigured: getSharePointConfigStatus().configured,
  };
}

async function getProposalRiskMatrix(poolOrClient: Pool | PoolClient): Promise<ProposalRiskMatrixConfig> {
  const res = await poolOrClient
    .query<{ proposal_risk_matrix_jsonb: unknown }>(
      `SELECT proposal_risk_matrix_jsonb FROM public.integration_settings WHERE id = 'default' LIMIT 1`
    )
    .catch(() => ({ rows: [] as Array<{ proposal_risk_matrix_jsonb: unknown }> }));
  const raw = res.rows[0]?.proposal_risk_matrix_jsonb;
  if (!raw) return DEFAULT_PROPOSAL_RISK_MATRIX;
  return sanitizeProposalRiskMatrix(raw);
}

function isSystem3EAccount(name: string, tkId?: string | null): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('lawsyst') ||
    n.includes('icb timekeeper') ||
    n.startsWith('0000') ||
    n.startsWith('test ') ||
    tkId === '9999' ||
    tkId === '0000'
  );
}

export function registerProposalRoutes(app: Express, deps: ProposalRouteDeps) {
  // 1. Reference metadata for Proposal Pricer UI (eligible partners, synced 3E partners/practices/offices/clients/matters, rate defaults)
  app.get('/api/proposals/meta', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to Proposal Pricer.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const vis = getVisibilityContext(actor);
      const rateCards = await loadRateCards(pool);
      const activeUsers = deps.state.personas.filter((u) => u.active && u.role !== 'none');

      const requestingPartners = activeUsers
        .filter((u) => canAccessFunction(u, 'proposal_requesting_partner_eligible', matrix))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          office: u.office,
          practice: u.practice,
          roleLabel: u.roleLabel,
          source: 'platform' as const,
        }));

      const eligibleContributors = activeUsers.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        office: u.office,
        practice: u.practice,
        roleLabel: u.roleLabel,
      }));

      // Sequential metadata queries so /api/proposals/meta uses 1 connection at a time
      const clientsRes = await pool.query<{
        client_index: string;
        number: string;
        entity_no: string | null;
        display_name: string;
        cli_status_type: string | null;
        cli_type: string | null;
        partner_name: string | null;
        currency: string | null;
        is_active: boolean;
      }>(
        `SELECT client_index::text AS client_index,
                COALESCE(number, '') AS number,
                entity_no::text AS entity_no,
                display_name,
                cli_status_type,
                cli_type,
                partner_name,
                raw_json->>'Currency' AS currency,
                COALESCE(is_active, TRUE) AS is_active
           FROM public.elite3e_listing_clients
          WHERE display_name IS NOT NULL AND TRIM(display_name) <> ''
          ORDER BY display_name ASC
          LIMIT 400`
      ).catch(() => ({ rows: [] }));
      const mattersRes = await pool.query<{
        matter_number: string;
        display_name: string;
        client_index: string | null;
        client_name: string | null;
        client_number: string | null;
        is_open: boolean;
      }>(
        `SELECT m.matter_number,
                m.display_name,
                m.client_index::text AS client_index,
                c.display_name AS client_name,
                c.number AS client_number,
                COALESCE(m.is_open, TRUE) AS is_open
           FROM public.elite3e_matters_index m
           LEFT JOIN public.elite3e_listing_clients c ON c.client_index = m.client_index
          WHERE m.matter_number IS NOT NULL
          ORDER BY m.is_open DESC, m.matter_number DESC
          LIMIT 300`
      ).catch(() => ({ rows: [] }));
      const practicesRes = await pool.query<{ practice_code: string; practice_name: string }>(
        `SELECT practice_code, practice_name
           FROM public.elite3e_practices
          WHERE is_active = TRUE AND UPPER(practice_code) <> 'CONVERSION'
          ORDER BY practice_name ASC`
      ).catch(() => ({ rows: [] }));
      const officesRes = await pool.query<{ office_code: string; office_name: string }>(
        `SELECT office_code, office_name
           FROM public.elite3e_offices
          WHERE is_active = TRUE AND office_code <> '00'
          ORDER BY office_name ASC`
      ).catch(() => ({ rows: [] }));
      const partners3eRes = await pool.query<{
        id: string;
        timekeeper_id: string | null;
        display_name: string;
        email: string | null;
        title: string | null;
        office_code: string | null;
        practice_code: string | null;
        linked_user_id: string | null;
      }>(
        `SELECT id, timekeeper_id, display_name, email, title, office_code, practice_code, linked_user_id
           FROM public.elite3e_partners
          WHERE is_active = TRUE
            AND (LOWER(COALESCE(title, '')) LIKE '%partner%' OR linked_user_id IS NOT NULL)
          ORDER BY
            CASE WHEN LOWER(COALESCE(title, '')) LIKE '%partner%' THEN 0 ELSE 1 END,
            display_name ASC
          LIMIT 120`
      ).catch(() => ({ rows: [] }));

      const partners3e = partners3eRes.rows
        .filter((p) => !isSystem3EAccount(p.display_name, p.timekeeper_id))
        .map((p) => {
          const officeName = p.office_code ?? '';
          const practiceName =
            p.practice_code && !['General', 'Administration'].includes(p.practice_code)
              ? p.practice_code
              : '';
          return {
            id: p.linked_user_id && activeUsers.some((u) => u.id === p.linked_user_id) ? p.linked_user_id : p.id,
            elite3ePartnerId: p.id,
            timekeeperId: p.timekeeper_id,
            name: p.display_name,
            email: p.email ?? '',
            title: p.title ?? 'Partner',
            office: officeName,
            practice: practiceName,
            jurisdiction: inferJurisdictionFromOfficeOrCountry({ office: officeName }) ?? '',
            linkedUserId: p.linked_user_id,
            source: 'elite3e' as const,
          };
        });

      const offices3e = officesRes.rows.map((o) => ({
        code: o.office_code,
        name: o.office_name,
        jurisdiction: inferJurisdictionFromOfficeOrCountry({ office: o.office_name }) ?? 'UAE Onshore',
      }));

      const practices3e = practicesRes.rows.map((p) => ({
        code: p.practice_code,
        name: p.practice_name,
      }));

      const jurisdictionSet = new Set<string>(STANDARD_JURISDICTIONS);
      for (const o of offices3e) {
        if (o.jurisdiction) jurisdictionSet.add(o.jurisdiction);
      }

      const cfg = await getProposalIntegrationConfig(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      const e3Readiness = getElite3EPreviewReadiness();

      const safeRateCards = rateCards.map((rc) => ({
        id: rc.id,
        entryKind: rc.entryKind,
        userId: rc.userId,
        displayName: rc.displayName,
        grade: rc.grade,
        office: rc.office,
        currency: rc.currency,
        standardHourlyRate: vis.canViewIndividualRates && vis.hasFullCalculator ? rc.standardHourlyRate : null,
        bioSummary: rc.bioSummary ?? '',
        isBaselinePlaceholder: rc.isBaselinePlaceholder,
        ...(vis.canViewStaffCosts
          ? { gradeAvgHourlyCost: rc.gradeAvgHourlyCost, actualHourlyCost: rc.actualHourlyCost }
          : {}),
      }));

      res.json({
        viewerPermissions: vis,
        riskMatrix,
        requestingPartners,
        partners3e,
        eligibleContributors,
        practices3e,
        offices3e,
        jurisdictions: Array.from(jurisdictionSet),
        clients3e: clientsRes.rows.map((r) => ({
          clientIndex: r.client_index,
          clientNumber: r.number,
          entityNo: r.entity_no,
          name: r.display_name,
          status: r.cli_status_type ?? 'Open',
          clientType: r.cli_type ?? 'Org',
          clientCategory: normalizeClientEntityCategory(r.cli_type),
          partnerName: r.partner_name ?? '',
          currency: r.currency && VALID_CURRENCIES.has(r.currency as ProposalCurrency) ? r.currency : null,
          jurisdiction: inferJurisdictionFromOfficeOrCountry({ currency: r.currency }) ?? null,
          isActive: r.is_active,
        })),
        matters3e: mattersRes.rows.map((r) => ({
          matterNumber: r.matter_number,
          name: r.display_name,
          clientIndex: r.client_index,
          clientName: r.client_name,
          clientNumber: r.client_number,
          isOpen: r.is_open,
        })),
        intakes: deps.state.requests.slice(0, 100).map((r) => ({
          id: r.id,
          referenceNumber: r.referenceNumber,
          title: r.title,
          clientName: r.clientName ?? '',
        })),
        rateCards: safeRateCards,
        integrationStatus: {
          ...cfg,
          elite3eLiveReady: e3Readiness.ready,
        },
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 1b. Existing Client Lookup (Synced PostgreSQL 3E tables + optional/fallback live Elite 3E OData API)
  app.get('/api/proposals/clients/lookup', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to client lookup.' });
    }
    const pool = requirePool(res);
    if (!pool) return;

    const rawQ = String(req.query.q ?? '').trim().slice(0, 120);
    const liveMode = String(req.query.live ?? 'auto').toLowerCase();

    if (rawQ.length === 0) {
      return res.json({
        query: '',
        candidates: [],
        syncedCount: 0,
        totalMatched: 0,
        liveCount: 0,
        liveApiStatus: 'skipped',
        liveApiNote: null,
      });
    }

    const likePattern = `%${rawQ.replace(/[%_\\]/g, '\\$&')}%`;

    try {
      const syncedRes = await pool.query<{
        client_index: string;
        number: string;
        entity_no: string | null;
        display_name: string;
        cli_status_type: string | null;
        cli_type: string | null;
        partner_name: string | null;
        is_active: boolean;
        currency: string | null;
        open_tkpr_number: string | null;
        open_tkpr_name: string | null;
        cr_number: string | null;
        nationality: string | null;
        pep: string | null;
        tax1: string | null;
        org_type: string | null;
        matter_count: string;
        latest_matter_number: string | null;
        latest_matter_name: string | null;
        partner_id: string | null;
        partner_linked_user_id: string | null;
        partner_email: string | null;
        partner_title: string | null;
        partner_office: string | null;
        partner_practice: string | null;
        total_matched: string;
      }>(
        `SELECT c.client_index::text AS client_index,
                COALESCE(c.number, '') AS number,
                c.entity_no::text AS entity_no,
                c.display_name,
                c.cli_status_type,
                c.cli_type,
                c.partner_name,
                COALESCE(c.is_active, TRUE) AS is_active,
                c.raw_json->>'Currency' AS currency,
                c.raw_json->'OpenTkprRel'->>'Number' AS open_tkpr_number,
                c.raw_json->'OpenTkprRel'->>'DisplayName' AS open_tkpr_name,
                e.cr_number,
                e.nationality,
                e.pep::text AS pep,
                e.tax1,
                e.org_type,
                COALESCE(m.matter_count, 0)::text AS matter_count,
                m.latest_matter_number,
                m.latest_matter_name,
                p.id AS partner_id,
                p.linked_user_id AS partner_linked_user_id,
                p.email AS partner_email,
                p.title AS partner_title,
                p.office_code AS partner_office,
                p.practice_code AS partner_practice,
                COUNT(*) OVER()::text AS total_matched
           FROM public.elite3e_listing_clients c
           LEFT JOIN public.elite3e_listing_entities e
             ON c.entity_no IS NOT NULL AND e.ent_index::text = c.entity_no::text
           LEFT JOIN LATERAL (
             SELECT COUNT(*)::int AS matter_count,
                    (ARRAY_AGG(mi.matter_number ORDER BY mi.is_open DESC, mi.matter_number DESC))[1] AS latest_matter_number,
                    (ARRAY_AGG(mi.display_name ORDER BY mi.is_open DESC, mi.matter_number DESC))[1] AS latest_matter_name
               FROM public.elite3e_matters_index mi
              WHERE mi.client_index = c.client_index
           ) m ON TRUE
           LEFT JOIN LATERAL (
             SELECT ep.id, ep.linked_user_id, ep.email, ep.title, ep.office_code, ep.practice_code
               FROM public.elite3e_partners ep
              WHERE (c.raw_json->'OpenTkprRel'->>'Number' IS NOT NULL AND ep.timekeeper_id = c.raw_json->'OpenTkprRel'->>'Number')
                 OR (c.partner_name IS NOT NULL AND LOWER(ep.display_name) = LOWER(c.partner_name))
              ORDER BY CASE WHEN ep.timekeeper_id = c.raw_json->'OpenTkprRel'->>'Number' THEN 0 ELSE 1 END
              LIMIT 1
           ) p ON TRUE
          WHERE (c.display_name ILIKE $1 ESCAPE '\\'
                 OR COALESCE(c.number, '') ILIKE $1 ESCAPE '\\'
                 OR COALESCE(e.cr_number, '') ILIKE $1 ESCAPE '\\'
                 OR COALESCE(e.tax1, '') ILIKE $1 ESCAPE '\\'
                 OR COALESCE(c.partner_name, '') ILIKE $1 ESCAPE '\\'
                 OR COALESCE(c.raw_json->'OpenTkprRel'->>'DisplayName', '') ILIKE $1 ESCAPE '\\'
                 OR COALESCE(m.latest_matter_number, '') ILIKE $1 ESCAPE '\\')
          ORDER BY c.is_active DESC, c.display_name ASC
          LIMIT 100`,
        [likePattern]
      );
      const totalMatched = syncedRes.rows.length > 0 ? Number(syncedRes.rows[0].total_matched || syncedRes.rows.length) : 0;

      const syncedCandidates = syncedRes.rows.map((r) => {
        const rawPartnerName = r.open_tkpr_name || r.partner_name || '';
        const isSysPartner = isSystem3EAccount(rawPartnerName, r.open_tkpr_number);
        const partnerOffice = isSysPartner ? null : (r.partner_office ?? null);
        const rawPractice =
          !isSysPartner && r.partner_practice && !['General', 'Administration'].includes(r.partner_practice)
            ? r.partner_practice
            : null;
        const pepLower = (r.pep ?? '').toLowerCase();
        const isPep = pepLower === 'true' || pepLower === 't' || pepLower === 'yes' || pepLower === '1';
        const inferredCurrency =
          r.currency && VALID_CURRENCIES.has(r.currency.toUpperCase() as ProposalCurrency)
            ? (r.currency.toUpperCase() as ProposalCurrency)
            : null;
        const inferredJurisdiction = inferJurisdictionFromOfficeOrCountry({
          office: partnerOffice,
          countryCode: r.nationality,
          currency: inferredCurrency,
        });
        const activeUserMatch = !isSysPartner && r.partner_linked_user_id
          ? deps.state.personas.find((u) => u.id === r.partner_linked_user_id && u.active)
          : undefined;
        const resolvedPartnerName = isSysPartner ? '' : (rawPartnerName || activeUserMatch?.name || '');
        const matchedPartnerId = isSysPartner ? null : (activeUserMatch?.id ?? r.partner_id ?? null);

        return {
          source: 'synced_3e' as const,
          clientIndex: r.client_index,
          clientNumber: r.number,
          entityNo: r.entity_no,
          clientName: r.display_name,
          status: r.cli_status_type ?? 'Open',
          clientType: r.cli_type ?? 'Org',
          clientCategory: normalizeClientEntityCategory(r.cli_type),
          isActive: r.is_active,
          partnerName: resolvedPartnerName,
          partnerEmail: isSysPartner ? null : (activeUserMatch?.email ?? r.partner_email ?? null),
          partnerTitle: isSysPartner ? null : (activeUserMatch?.roleLabel ?? r.partner_title ?? null),
          matchedPartnerId,
          office: partnerOffice,
          practiceArea: rawPractice,
          jurisdiction: inferredJurisdiction,
          currency: inferredCurrency,
          crOrLicense: r.cr_number ?? null,
          taxId: r.tax1 ?? null,
          nationality: r.nationality ?? null,
          orgType: r.org_type ?? null,
          isPep,
          matterCount: Number(r.matter_count || 0),
          latestMatterNumber: r.latest_matter_number ?? null,
          latestMatterTitle: r.latest_matter_name ?? null,
        };
      });

      type LookupCandidate = (typeof syncedCandidates)[number] | {
        source: 'live_3e_api';
        clientIndex: string | null;
        clientNumber: string;
        entityNo: string | null;
        clientName: string;
        status: string;
        clientType: string;
        clientCategory: 'Corporate' | 'Individual';
        isActive: boolean;
        partnerName: string;
        partnerEmail: string | null;
        partnerTitle: string | null;
        matchedPartnerId: string | null;
        office: string | null;
        practiceArea: string | null;
        jurisdiction: string | null;
        currency: ProposalCurrency | null;
        crOrLicense: string | null;
        taxId: string | null;
        nationality: string | null;
        orgType: string | null;
        isPep: boolean;
        matterCount: number;
        latestMatterNumber: string | null;
        latestMatterTitle: string | null;
      };

      let liveCandidates: LookupCandidate[] = [];
      let liveRawCount = 0;
      let liveMatchedSyncedCount = 0;
      let liveApiStatus: 'ok' | 'skipped' | 'unavailable' | 'error' = 'skipped';
      let liveApiNote: string | null = null;

      const shouldCallLive =
        rawQ.length >= 2 && (liveMode === 'true' || (liveMode === 'auto' && syncedCandidates.length === 0));

      if (shouldCallLive) {
        const readiness = getElite3EPreviewReadiness();
        if (!readiness.ready) {
          liveApiStatus = 'unavailable';
          liveApiNote = readiness.reason || 'Live Elite 3E API is not currently configured.';
        } else {
          try {
            const liveRes = await searchElite3EODataPreviewClients({
              query: rawQ,
              actorName: actor.name,
              top: 50,
            });
            if (!liveRes.ok) {
              liveApiStatus = 'error';
              liveApiNote = liveRes.error || 'Live Elite 3E search returned an error.';
            } else {
              liveApiStatus = 'ok';
              liveRawCount = liveRes.candidates.length;
              const existingByNum = new Map(
                syncedCandidates
                  .filter((c) => c.clientNumber)
                  .map((c) => [c.clientNumber.toLowerCase(), c])
              );
              const existingByName = new Map(
                syncedCandidates.map((c) => [c.clientName.toLowerCase(), c])
              );

              // Load synced partners once to enrich live 3E OpenTkprRel records
              const partnerRows =
                liveRes.candidates.length > 0
                  ? (
                      await pool
                        .query<{
                          id: string;
                          timekeeper_id: string | null;
                          display_name: string;
                          email: string | null;
                          title: string | null;
                          office_code: string | null;
                          practice_code: string | null;
                          linked_user_id: string | null;
                        }>(
                          `SELECT id, timekeeper_id, display_name, email, title, office_code, practice_code, linked_user_id
                             FROM public.elite3e_partners
                            WHERE is_active = TRUE`
                        )
                        .catch(() => ({ rows: [] }))
                    ).rows
                  : [];

              const mappedLive: LookupCandidate[] = liveRes.candidates.map((c) => {
                const syncedMatch =
                  (c.clientNumber ? existingByNum.get(c.clientNumber.toLowerCase()) : undefined) ??
                  existingByName.get(c.clientName.toLowerCase());
                if (syncedMatch) liveMatchedSyncedCount += 1;

                const isSysPartner = isSystem3EAccount(c.openTkprName || '', c.openTkprNumber);
                const partnerMatch = !isSysPartner
                  ? partnerRows.find(
                      (p) =>
                        (c.openTkprNumber && p.timekeeper_id === c.openTkprNumber) ||
                        (c.openTkprName && p.display_name.toLowerCase() === c.openTkprName.toLowerCase())
                    )
                  : undefined;
                const activeUserMatch = partnerMatch?.linked_user_id
                  ? deps.state.personas.find((u) => u.id === partnerMatch.linked_user_id && u.active)
                  : undefined;
                const liveCurrency =
                  c.currency && VALID_CURRENCIES.has(c.currency as ProposalCurrency)
                    ? (c.currency as ProposalCurrency)
                    : syncedMatch?.currency ?? null;
                const liveOffice = partnerMatch?.office_code ?? syncedMatch?.office ?? null;
                const livePractice =
                  partnerMatch?.practice_code && !['General', 'Administration'].includes(partnerMatch.practice_code)
                    ? partnerMatch.practice_code
                    : syncedMatch?.practiceArea ?? null;
                const liveJurisdiction =
                  inferJurisdictionFromOfficeOrCountry({
                    office: liveOffice,
                    countryCode: c.country ?? syncedMatch?.nationality,
                    currency: liveCurrency,
                  }) ??
                  c.jurisdiction ??
                  syncedMatch?.jurisdiction ??
                  null;

                const rawType = c.clientType || syncedMatch?.clientType || 'Org';
                return {
                  source: 'live_3e_api' as const,
                  clientIndex: c.clientIndex ?? syncedMatch?.clientIndex ?? null,
                  clientNumber: c.clientNumber || syncedMatch?.clientNumber || '',
                  entityNo: c.entityNo ?? syncedMatch?.entityNo ?? null,
                  clientName: c.clientName,
                  status: c.status || syncedMatch?.status || 'Open',
                  clientType: rawType,
                  clientCategory: normalizeClientEntityCategory(rawType),
                  isActive: c.isActive,
                  partnerName: isSysPartner
                    ? syncedMatch?.partnerName ?? ''
                    : c.openTkprName || activeUserMatch?.name || syncedMatch?.partnerName || '',
                  partnerEmail: isSysPartner
                    ? syncedMatch?.partnerEmail ?? null
                    : activeUserMatch?.email ?? partnerMatch?.email ?? syncedMatch?.partnerEmail ?? null,
                  partnerTitle: isSysPartner
                    ? syncedMatch?.partnerTitle ?? null
                    : activeUserMatch?.roleLabel ?? partnerMatch?.title ?? syncedMatch?.partnerTitle ?? null,
                  matchedPartnerId: activeUserMatch?.id ?? partnerMatch?.id ?? syncedMatch?.matchedPartnerId ?? null,
                  office: liveOffice,
                  practiceArea: livePractice,
                  jurisdiction: liveJurisdiction,
                  currency: liveCurrency,
                  crOrLicense: syncedMatch?.crOrLicense ?? null,
                  taxId: c.taxId ?? syncedMatch?.taxId ?? null,
                  nationality: c.country ?? syncedMatch?.nationality ?? null,
                  orgType: syncedMatch?.orgType ?? null,
                  isPep: syncedMatch?.isPep ?? false,
                  matterCount: syncedMatch?.matterCount ?? 0,
                  latestMatterNumber: syncedMatch?.latestMatterNumber ?? null,
                  latestMatterTitle: syncedMatch?.latestMatterTitle ?? null,
                };
              });

              if (liveMode === 'true') {
                // When the user explicitly clicks "Fetch Live 3E API", show live records directly (enriched with synced data)
                liveCandidates = mappedLive;
                liveApiNote =
                  liveRawCount === 0
                    ? `Live Elite 3E API returned 0 matching clients for "${rawQ}".`
                    : `Live Elite 3E API returned ${liveRawCount} client(s)${liveMatchedSyncedCount > 0 ? ` (${liveMatchedSyncedCount} also in synced 3E tables)` : ''}.`;
              } else {
                // In auto mode, only append live records not already present in synced results
                liveCandidates = mappedLive.filter(
                  (c) =>
                    !(c.clientNumber && existingByNum.has(c.clientNumber.toLowerCase())) &&
                    !existingByName.has(c.clientName.toLowerCase())
                );
              }
            }
          } catch (err) {
            liveApiStatus = 'error';
            liveApiNote = (err as Error).message;
          }
        }
      }

      const finalCandidates: LookupCandidate[] =
        liveMode === 'true' && liveApiStatus === 'ok' && liveCandidates.length > 0
          ? [
              ...liveCandidates,
              ...syncedCandidates.filter(
                (s) =>
                  !liveCandidates.some(
                    (l) =>
                      (s.clientNumber && l.clientNumber && l.clientNumber.toLowerCase() === s.clientNumber.toLowerCase()) ||
                      l.clientName.toLowerCase() === s.clientName.toLowerCase()
                  )
              ),
            ]
          : [...syncedCandidates, ...liveCandidates];

      res.json({
        query: rawQ,
        candidates: finalCandidates,
        syncedCount: syncedCandidates.length,
        totalMatched,
        liveCount: liveCandidates.length,
        liveRawCount,
        liveMatchedSyncedCount,
        liveApiStatus,
        liveApiNote,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 1c. Fee Earner Directory (synced Elite 3E timekeepers + filters + cached 3E Std Rates)
  app.get('/api/proposals/fee-earners', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to fee earners directory.' });
    }
    const pool = requirePool(res);
    if (!pool) return;

    const officeFilter = String(req.query.office ?? '').trim().toLowerCase();
    const practiceFilter = String(req.query.practice ?? '').trim().toLowerCase();
    const gradeFilter = String(req.query.grade ?? '').trim().toLowerCase();
    const qFilter = String(req.query.q ?? '').trim().toLowerCase();
    const includeInactive = String(req.query.includeInactive ?? 'false').toLowerCase() === 'true';

    try {
      const vis = getVisibilityContext(actor);
      const canSeeRates = vis.canViewIndividualRates && vis.hasFullCalculator;

      const tkRes = await pool.query<{
        id: string;
        timekeeper_id: string | null;
        display_name: string;
        email: string | null;
        title: string | null;
        office_code: string | null;
        practice_code: string | null;
        is_active: boolean;
        source: string | null;
        linked_user_id: string | null;
        raw_json: Record<string, unknown> | null;
      }>(
        `SELECT id, timekeeper_id, display_name, email, title, office_code, practice_code,
                COALESCE(is_active, TRUE) AS is_active, source, linked_user_id, raw_json
           FROM public.elite3e_partners
          WHERE source = 'timekeeper_api'
             OR (raw_json->>'TkprIndex' IS NOT NULL)
          ORDER BY display_name ASC`
      );

      const officesSet = new Set<string>();
      const practicesSet = new Set<string>();
      const gradesSet = new Set<string>();

      const allMapped = tkRes.rows
        .filter((r) => !isSystem3EAccount(r.display_name, r.timekeeper_id))
        .map((r) => {
          const raw = (r.raw_json ?? {}) as Record<string, unknown>;
          const tkprStatus = String(raw.TkprStatus ?? '').trim();
          const isActiveTkpr = tkprStatus ? tkprStatus === '150' : Boolean(r.is_active);
          const tkprIndexRaw = raw.TkprIndex;
          const tkprIndex =
            typeof tkprIndexRaw === 'number'
              ? tkprIndexRaw
              : tkprIndexRaw !== undefined && tkprIndexRaw !== null && Number.isFinite(Number(tkprIndexRaw))
                ? Number(tkprIndexRaw)
                : null;
          const cached = (raw.cachedStdRate && typeof raw.cachedStdRate === 'object'
            ? raw.cachedStdRate
            : null) as Record<string, unknown> | null;
          const cachedRateVal =
            cached && Number.isFinite(Number(cached.rate)) && Number(cached.rate) > 0
              ? Number(cached.rate)
              : null;

          const grade = (r.title ?? '').trim() || 'Associate';
          const office = (r.office_code ?? '').trim();
          const practice = (r.practice_code ?? '').trim();

          if (office) officesSet.add(office);
          if (practice) practicesSet.add(practice);
          if (grade) gradesSet.add(grade);

          return {
            id: r.id,
            timekeeperId: r.timekeeper_id ?? '',
            tkprIndex,
            name: r.display_name,
            email: r.email ?? null,
            grade,
            office,
            practice,
            tkprStatus: tkprStatus || (isActiveTkpr ? '150' : '250'),
            isActive: isActiveTkpr,
            linkedUserId: r.linked_user_id ?? null,
            standardHourlyRate: canSeeRates ? cachedRateVal : null,
            rateCurrency: canSeeRates && cached?.currency ? String(cached.currency) : 'USD',
            rateAsOfDate: canSeeRates && cached?.workDate ? String(cached.workDate).slice(0, 10) : null,
            rateSource: canSeeRates && cachedRateVal !== null ? String(cached?.source ?? '3e_timecard') : null,
          };
        });

      const filtered = allMapped.filter((fe) => {
        if (!includeInactive && !fe.isActive) return false;
        if (officeFilter && fe.office.toLowerCase() !== officeFilter) return false;
        if (practiceFilter && fe.practice.toLowerCase() !== practiceFilter) return false;
        if (gradeFilter && fe.grade.toLowerCase() !== gradeFilter) return false;
        if (
          qFilter &&
          !fe.name.toLowerCase().includes(qFilter) &&
          !fe.timekeeperId.toLowerCase().includes(qFilter) &&
          !fe.grade.toLowerCase().includes(qFilter) &&
          !fe.office.toLowerCase().includes(qFilter) &&
          !fe.practice.toLowerCase().includes(qFilter) &&
          !(fe.email ?? '').toLowerCase().includes(qFilter)
        ) {
          return false;
        }
        return true;
      });

      res.json({
        feeEarners: filtered,
        totalCount: allMapped.length,
        filteredCount: filtered.length,
        canSeeRates,
        filters: {
          offices: Array.from(officesSet).sort(),
          practices: Array.from(practicesSet).sort(),
          grades: Array.from(gradesSet).sort(),
        },
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 1d. Fetch Real Standard Rate from Live Elite 3E OData (TimeCard StdRate) and cache on elite3e_partners
  app.get('/api/proposals/fee-earners/rate', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to fee earner rates.' });
    }
    const vis = getVisibilityContext(actor);
    if (!vis.canViewIndividualRates || !vis.hasFullCalculator) {
      return res.json({ allowed: false, standardHourlyRate: null, rateSource: 'restricted' });
    }
    const pool = requirePool(res);
    if (!pool) return;

    const partnerId = String(req.query.id ?? '').trim();
    const timekeeperId = String(req.query.timekeeperId ?? '').trim();
    const rawTkprIndex = Number(req.query.tkprIndex);
    const refresh = String(req.query.refresh ?? 'false').toLowerCase() === 'true';

    try {
      const rateCards = await loadRateCards(pool);
      const rowRes = await pool.query<{
        id: string;
        timekeeper_id: string | null;
        display_name: string;
        title: string | null;
        raw_json: Record<string, unknown> | null;
      }>(
        `SELECT id, timekeeper_id, display_name, title, raw_json
           FROM public.elite3e_partners
          WHERE ($1 <> '' AND id = $1)
             OR ($2 <> '' AND timekeeper_id = $2)
             OR ($3::int IS NOT NULL AND (raw_json->>'TkprIndex')::text = $3::text)
          LIMIT 1`,
        [partnerId, timekeeperId, Number.isFinite(rawTkprIndex) && rawTkprIndex > 0 ? Math.trunc(rawTkprIndex) : null]
      );

      const partnerRow = rowRes.rows[0] ?? null;
      const raw = (partnerRow?.raw_json ?? {}) as Record<string, unknown>;
      const resolvedTkprIndex =
        Number.isFinite(rawTkprIndex) && rawTkprIndex > 0
          ? Math.trunc(rawTkprIndex)
          : Number.isFinite(Number(raw.TkprIndex)) && Number(raw.TkprIndex) > 0
            ? Math.trunc(Number(raw.TkprIndex))
            : null;
      const grade = (partnerRow?.title ?? '').trim() || 'Associate';
      const gradeBaseline =
        rateCards.find((rc) => rc.entryKind === 'grade_default' && rc.grade.toLowerCase() === grade.toLowerCase())
          ?.standardHourlyRate ??
        rateCards.find((rc) => rc.entryKind === 'grade_default' && rc.grade === 'Associate')?.standardHourlyRate ??
        null;

      // Return cached 3E standard rate if fetched within the last 24 hours and refresh is not requested
      const cached = (raw.cachedStdRate && typeof raw.cachedStdRate === 'object'
        ? raw.cachedStdRate
        : null) as Record<string, unknown> | null;
      if (!refresh && cached && cached.fetchedAt && Number(cached.rate) > 0) {
        const ageMs = Date.now() - Date.parse(String(cached.fetchedAt));
        if (Number.isFinite(ageMs) && ageMs < 24 * 60 * 60 * 1000) {
          return res.json({
            allowed: true,
            id: partnerRow?.id ?? partnerId,
            timekeeperId: partnerRow?.timekeeper_id ?? timekeeperId,
            tkprIndex: resolvedTkprIndex,
            standardHourlyRate: Number(cached.rate),
            rateCurrency: String(cached.currency ?? 'USD'),
            rateAsOfDate: cached.workDate ? String(cached.workDate).slice(0, 10) : null,
            rateSource: '3e_timecard',
            cached: true,
            gradeBaselineRate: gradeBaseline,
          });
        }
      }

      if (!resolvedTkprIndex) {
        return res.json({
          allowed: true,
          id: partnerRow?.id ?? partnerId,
          timekeeperId: partnerRow?.timekeeper_id ?? timekeeperId,
          tkprIndex: null,
          standardHourlyRate: null,
          rateCurrency: 'USD',
          rateAsOfDate: null,
          rateSource: 'not_found_in_3e',
          message: 'No Elite 3E TkprIndex linked to this fee earner.',
          gradeBaselineRate: gradeBaseline,
        });
      }

      const readiness = getElite3EPreviewReadiness();
      if (!readiness.ready) {
        return res.json({
          allowed: true,
          id: partnerRow?.id ?? partnerId,
          timekeeperId: partnerRow?.timekeeper_id ?? timekeeperId,
          tkprIndex: resolvedTkprIndex,
          standardHourlyRate: cached && Number(cached.rate) > 0 ? Number(cached.rate) : null,
          rateCurrency: String(cached?.currency ?? 'USD'),
          rateAsOfDate: cached?.workDate ? String(cached.workDate).slice(0, 10) : null,
          rateSource: cached && Number(cached.rate) > 0 ? '3e_timecard' : 'live_3e_unavailable',
          message: readiness.reason || 'Live Elite 3E API is not currently configured.',
          gradeBaselineRate: gradeBaseline,
        });
      }

      const queryPath = (billableOnly: boolean) =>
        `TimeCard?$filter=${encodeURIComponent(
          billableOnly
            ? `Timekeeper eq ${resolvedTkprIndex} and StdRate gt 0 and IsNB eq false and IsNoCharge eq false`
            : `Timekeeper eq ${resolvedTkprIndex} and StdRate gt 0`
        )}&$orderby=${encodeURIComponent('WorkDate desc')}&$top=1&$select=Timekeeper,StdRate,StdCurrency,WorkRate,Currency,WorkDate`;

      let liveRes = await executeSafeODataPreviewGet({ urlOrPath: queryPath(true), actorName: actor.name });
      let rows = liveRes.ok && Array.isArray(liveRes.data?.value) ? (liveRes.data.value as Array<Record<string, unknown>>) : [];
      if (rows.length === 0 && liveRes.ok) {
        liveRes = await executeSafeODataPreviewGet({ urlOrPath: queryPath(false), actorName: actor.name });
        rows = liveRes.ok && Array.isArray(liveRes.data?.value) ? (liveRes.data.value as Array<Record<string, unknown>>) : [];
      }

      const topRow = rows[0];
      const stdRate = topRow ? Number(topRow.StdRate ?? topRow.WorkRate ?? 0) : 0;
      if (stdRate > 0) {
        const rateCurrency = String(topRow?.StdCurrency || topRow?.Currency || 'USD').toUpperCase();
        const workDate = topRow?.WorkDate ? String(topRow.WorkDate) : null;
        const cachedPayload = {
          rate: stdRate,
          currency: rateCurrency,
          workDate,
          source: '3e_timecard',
          fetchedAt: new Date().toISOString(),
        };
        if (partnerRow?.id) {
          await pool
            .query(
              `UPDATE public.elite3e_partners
                  SET raw_json = jsonb_set(COALESCE(raw_json, '{}'::jsonb), '{cachedStdRate}', $2::jsonb, TRUE),
                      updated_at = timezone('utc', now())
                WHERE id = $1`,
              [partnerRow.id, JSON.stringify(cachedPayload)]
            )
            .catch(() => {});
        }
        return res.json({
          allowed: true,
          id: partnerRow?.id ?? partnerId,
          timekeeperId: partnerRow?.timekeeper_id ?? timekeeperId,
          tkprIndex: resolvedTkprIndex,
          standardHourlyRate: stdRate,
          rateCurrency,
          rateAsOfDate: workDate ? workDate.slice(0, 10) : null,
          rateSource: '3e_timecard',
          cached: false,
          gradeBaselineRate: gradeBaseline,
        });
      }

      return res.json({
        allowed: true,
        id: partnerRow?.id ?? partnerId,
        timekeeperId: partnerRow?.timekeeper_id ?? timekeeperId,
        tkprIndex: resolvedTkprIndex,
        standardHourlyRate: null,
        rateCurrency: 'USD',
        rateAsOfDate: null,
        rateSource: 'not_found_in_3e',
        message: liveRes.ok
          ? 'No billable timecard standard rate found in Elite 3E for this fee earner.'
          : liveRes.error || 'Elite 3E rate lookup failed.',
        gradeBaselineRate: gradeBaseline,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 2. Quick Pricing Calculation (no persistence; enforces exact same engine & server-side visibility)
  app.post('/api/proposals/quick-calculate', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposals', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Quick Pricing.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const rateCards = await loadRateCards(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      const vis = getVisibilityContext(actor);
      const currency = (VALID_CURRENCIES.has(req.body?.currency) ? req.body.currency : 'USD') as ProposalCurrency;
      const phases = normalizePhasesInput(req.body?.phases, rateCards);
      const riskAnswers = req.body?.riskAnswers && typeof req.body.riskAnswers === 'object' ? req.body.riskAnswers : {};
      const riskBreakdown = computeRiskBreakdown(riskAnswers, riskMatrix);
      const calc = calculateProposalPricing({
        currency,
        phases,
        riskAnswers,
        riskMatrix,
        rateCards,
        isPartnerViewer: vis.isPartnerViewer,
      });
      res.json({ calculation: projectCalculationForViewer(calc, vis), riskBreakdown });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // 3. List proposals accessible to the caller
  app.get('/api/proposals', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (
      !canAccessPage(actor, 'proposals', matrix) &&
      !canAccessPage(actor, 'proposal_precedents', matrix) &&
      !canAccessPage(actor, 'pricing_committee', matrix) &&
      !canAccessPage(actor, 'proposal_admin', matrix)
    ) {
      return res.status(403).json({ error: 'Access denied to proposals.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const rateCards = await loadRateCards(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      const search = String(req.query.q ?? '').trim().toLowerCase();
      const filter = String(req.query.filter ?? 'all');
      const loaded = await loadProposalsBatch(pool, 200);
      const items = [];
      for (const full of loaded) {
        const canSee =
          filter === 'precedents'
            ? canAccessPage(actor, 'proposal_precedents', matrix)
            : canUserAccessProposal(actor, full.row, full.contributors);
        if (!canSee) continue;
        if (filter === 'committee' && String(full.row.approval_status) !== 'pending_committee') continue;
        if (search) {
          const hay = `${full.row.reference_number} ${full.row.title} ${full.row.client_name} ${full.row.practice_area}`.toLowerCase();
          if (!hay.includes(search)) continue;
        }
        items.push(serializeProposalForViewer(full, actor, rateCards, riskMatrix));
      }
      res.json({ proposals: items });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 4. Get single proposal
  app.get('/api/proposals/:id', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const full = await loadProposalFull(pool, req.params.id);
      if (!full) return res.status(404).json({ error: 'Proposal not found.' });
      if (!canUserAccessProposal(actor, full.row, full.contributors)) {
        return res.status(403).json({ error: 'You do not have access to this proposal.' });
      }
      const rateCards = await loadRateCards(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      res.json({ proposal: serializeProposalForViewer(full, actor, rateCards, riskMatrix) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 5. Create Proposal (Transactional)
  app.post('/api/proposals', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_create_edit', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to create proposals.' });
    }
    const pool = requirePool(res);
    if (!pool) return;

    const title = String(req.body?.title ?? '').trim().slice(0, 200);
    const clientName = String(req.body?.clientName ?? '').trim().slice(0, 200);
    if (!title || !clientName) {
      return res.status(400).json({ error: 'Proposal title and client name are required.' });
    }

    const currency = (VALID_CURRENCIES.has(req.body?.currency) ? req.body.currency : 'USD') as ProposalCurrency;
    const isAutosave = Boolean(req.body?.isAutosave);
    const clientType: 'existing' | 'new' = req.body?.clientType === 'existing' ? 'existing' : 'new';
    const clientDetails =
      req.body?.clientDetails && typeof req.body.clientDetails === 'object' ? req.body.clientDetails : {};
    const initialRiskEval = computeInitialRiskAssessment(req.body?.initialRisk, { clientType });
    const reqPartnerId = String(req.body?.requestingPartnerId ?? actor.id).trim();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const reqPartnerName = await resolvePartnerName(
        client,
        deps.state.personas,
        reqPartnerId,
        String(req.body?.requestingPartnerName ?? actor.name)
      );
      const rateCards = await loadRateCards(client);
      const riskMatrix = await getProposalRiskMatrix(client);
      const phases = normalizePhasesInput(req.body?.phases, rateCards);
      if (!isAutosave && phases.some((p) => !p.timeline.trim())) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Approximate timeline is required for every phase before saving manually.' });
      }
      const riskAnswers = req.body?.riskAnswers && typeof req.body.riskAnswers === 'object' ? (req.body.riskAnswers as RiskAnswerMap) : {};
      const riskBreakdown = computeRiskBreakdown(riskAnswers, riskMatrix);
      const riskAdj = riskBreakdown.cappedTotalPct;
      const calc = calculateProposalPricing({
        currency,
        phases,
        riskAnswers,
        riskMatrix,
        rateCards,
        isPartnerViewer: true, // Approval check ALWAYS uses Partner actual-cost minimum
      });
      const approvalStatus = calc.requiresPricingCommittee ? 'pending_committee' : 'not_required';
      const id = safeId('prop');
      const refNum = genProposalRef();
      const assumptions = Array.isArray(req.body?.assumptions)
        ? req.body.assumptions.map((a: unknown) => String(a).slice(0, 500)).filter(Boolean)
        : [...DEFAULT_ASSUMPTIONS_ORDERED];

      await client.query(
        `INSERT INTO public.proposals (
           id, reference_number, title, client_name, client_type, client_details_jsonb,
           client_id, three_e_client_number,
           matter_number, intake_request_id, practice_area, office, jurisdiction,
           currency, exchange_rate_to_usd, requesting_partner_id, requesting_partner_name,
           creator_user_id, creator_name, status, approval_status, executive_summary,
           assumptions_jsonb, risk_answers_jsonb, risk_adjustment_pct,
           initial_risk_jsonb, initial_risk_rating, initial_risk_score,
           pricing_version, row_version
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'draft',$20,$21,$22::jsonb,$23::jsonb,$24,$25::jsonb,$26,$27,1,1)`,
        [
          id,
          refNum,
          title,
          clientName,
          clientType,
          JSON.stringify(clientDetails),
          req.body?.clientId ? String(req.body.clientId).slice(0, 80) : null,
          req.body?.threeEClientNumber ? String(req.body.threeEClientNumber).slice(0, 80) : null,
          req.body?.matterNumber ? String(req.body.matterNumber).slice(0, 80) : null,
          req.body?.intakeRequestId ? String(req.body.intakeRequestId).slice(0, 80) : null,
          String(req.body?.practiceArea ?? 'Corporate').slice(0, 100),
          String(req.body?.office ?? 'Dubai (HP)').slice(0, 80),
          String(req.body?.jurisdiction ?? 'UAE Onshore').slice(0, 80),
          currency,
          CURRENCY_RATES_TO_USD[currency] ?? 1,
          reqPartnerId,
          reqPartnerName,
          actor.id,
          actor.name,
          approvalStatus,
          String(req.body?.executiveSummary ?? '').slice(0, 4000),
          JSON.stringify(assumptions),
          JSON.stringify(riskAnswers),
          riskAdj,
          JSON.stringify(initialRiskEval.normalizedInput),
          riskBreakdown.rating,
          Math.min(100, Math.round(riskBreakdown.cappedTotalPct * 8)),
        ]
      );

      for (const ph of phases) {
        await client.query(
          `INSERT INTO public.proposal_phases (
             id, proposal_id, phase_order, name, scope_description, assumptions, timeline,
             fee_structure, discount_pct, quoted_fee, success_fee_description, success_fee_trigger_pct
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            ph.id,
            id,
            ph.phaseOrder,
            ph.name,
            ph.scopeDescription,
            ph.assumptions,
            ph.timeline,
            ph.feeStructure,
            ph.discountPct,
            ph.quotedFee,
            ph.successFeeDescription ?? '',
            ph.successFeeTriggerPct ?? 0,
          ]
        );
        for (const al of ph.allocations) {
          await client.query(
            `INSERT INTO public.proposal_allocations (
               id, proposal_id, phase_id, user_id, timekeeper_name, grade, hours, hourly_rate, actual_hourly_cost
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [al.id, id, ph.id, al.userId ?? null, al.timekeeperName, al.grade, al.hours, al.hourlyRate, al.actualHourlyCost ?? 0]
          );
        }
      }

      await client.query(
        `INSERT INTO public.proposal_revisions (id, proposal_id, pricing_version, change_summary, snapshot_jsonb, created_by)
         VALUES ($1,$2,1,$3,$4::jsonb,$5)`,
        [
          safeId('rev'),
          id,
          'Initial proposal created',
          JSON.stringify({ phases, riskAnswers, riskAdj, totalEffectiveFee: calc.totalEffectiveFee, currency }),
          actor.name,
        ]
      );

      await client.query('COMMIT');
      deps.recordAudit({
        actor,
        action: 'proposal_created',
        entityType: 'proposal',
        entityId: id,
        summary: `Created fee proposal ${refNum} for ${clientName} (${currency})`,
      });
      const full = await loadProposalFull(client, id);
      const riskMatrixOut = await getProposalRiskMatrix(client);
      res.status(201).json({ proposal: serializeProposalForViewer(full!, actor, rateCards, riskMatrixOut) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      res.status(500).json({ error: (err as Error).message });
    } finally {
      client.release();
    }
  });

  // 6. Update / Autosave Proposal (Transactional + automatic approval invalidation on pricing changes)
  app.put('/api/proposals/:id', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_create_edit', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to edit proposals.' });
    }
    const pool = requirePool(res);
    if (!pool) return;

    const isAutosave = Boolean(req.body?.isAutosave);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await loadProposalFull(client, req.params.id);
      if (!existing) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Proposal not found.' });
      }
      if (!canUserAccessProposal(actor, existing.row, existing.contributors)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Access denied to modify this proposal.' });
      }

      const rateCards = await loadRateCards(client);
      const existingCosts = new Map<string, number>();
      for (const ph of existing.phases) {
        for (const al of ph.allocations) {
          existingCosts.set(al.id, al.actualHourlyCost ?? 0);
        }
      }

      const currency = (VALID_CURRENCIES.has(req.body?.currency) ? req.body.currency : existing.row.currency) as ProposalCurrency;
      const phases = Array.isArray(req.body?.phases)
        ? normalizePhasesInput(req.body.phases, rateCards, existingCosts)
        : existing.phases;

      if (!isAutosave && phases.some((p) => !p.timeline.trim())) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Every phase requires an approximate timeline before manual saving.' });
      }

      const riskMatrix = await getProposalRiskMatrix(client);
      const riskAnswers = req.body?.riskAnswers && typeof req.body.riskAnswers === 'object'
        ? (req.body.riskAnswers as RiskAnswerMap)
        : (existing.row.risk_answers_jsonb as RiskAnswerMap) ?? {};
      const riskBreakdown = computeRiskBreakdown(riskAnswers, riskMatrix);
      const riskAdj = riskBreakdown.cappedTotalPct;

      const oldCalc = calculateProposalPricing({
        currency: String(existing.row.currency) as ProposalCurrency,
        phases: existing.phases,
        riskAnswers: (existing.row.risk_answers_jsonb as RiskAnswerMap) ?? {},
        riskMatrix,
        rateCards,
        isPartnerViewer: true,
      });
      const newCalc = calculateProposalPricing({
        currency,
        phases,
        riskAnswers,
        riskMatrix,
        rateCards,
        isPartnerViewer: true,
      });

      const pricingChanged =
        oldCalc.totalEffectiveFee !== newCalc.totalEffectiveFee ||
        oldCalc.totalHours !== newCalc.totalHours ||
        oldCalc.riskAdjustmentPct !== newCalc.riskAdjustmentPct ||
        String(existing.row.currency) !== currency ||
        JSON.stringify(existing.phases.map((p) => [p.feeStructure, p.discountPct, p.quotedFee])) !==
          JSON.stringify(phases.map((p) => [p.feeStructure, p.discountPct, p.quotedFee]));

      const nextPricingVersion = pricingChanged
        ? Number(existing.row.pricing_version || 1) + 1
        : Number(existing.row.pricing_version || 1);

      let nextApprovalStatus = String(existing.row.approval_status);
      if (pricingChanged) {
        const hadActiveApproval = existing.approvals.some((a) => !a.invalidated);
        if (hadActiveApproval) {
          await client.query(
            `UPDATE public.proposal_approvals
                SET invalidated = TRUE, invalidated_at = timezone('utc', now())
              WHERE proposal_id = $1 AND invalidated = FALSE`,
            [req.params.id]
          );
        }
        nextApprovalStatus = newCalc.requiresPricingCommittee
          ? 'pending_committee'
          : hadActiveApproval
            ? 'invalidated'
            : 'not_required';
      }

      const nextStatus = VALID_STATUSES.has(String(req.body?.status))
        ? String(req.body.status)
        : String(existing.row.status);
      const reqPartnerId = String(req.body?.requestingPartnerId ?? existing.row.requesting_partner_id);
      const reqPartnerName = await resolvePartnerName(
        client,
        deps.state.personas,
        reqPartnerId,
        String(req.body?.requestingPartnerName ?? existing.row.requesting_partner_name)
      );
      const clientType: 'existing' | 'new' =
        req.body?.clientType === 'existing'
          ? 'existing'
          : req.body?.clientType === 'new'
            ? 'new'
            : String(existing.row.client_type) === 'existing'
              ? 'existing'
              : 'new';
      const isSameExisting3EClient =
        clientType === 'existing' &&
        existing.row.client_type === 'existing' &&
        Boolean(existing.row.three_e_client_number) &&
        (!req.body?.threeEClientNumber ||
          String(req.body.threeEClientNumber) === String(existing.row.three_e_client_number));

      const rawIncomingDetails =
        req.body?.clientDetails && typeof req.body.clientDetails === 'object'
          ? (req.body.clientDetails as Record<string, unknown>)
          : ((existing.row.client_details_jsonb ?? {}) as Record<string, unknown>);
      const existingDetails = (existing.row.client_details_jsonb ?? {}) as Record<string, unknown>;
      const clientDetails: Record<string, unknown> = isSameExisting3EClient
        ? {
            ...rawIncomingDetails,
            ...(existingDetails.clientCategory !== undefined
              ? { clientCategory: existingDetails.clientCategory }
              : {}),
            ...(existingDetails.entityType !== undefined
              ? { entityType: existingDetails.entityType }
              : {}),
          }
        : rawIncomingDetails;

      const existingRiskAnswers = ((existing.row.risk_answers_jsonb ?? {}) as RiskAnswerMap);
      const lockedRiskAnswers: RiskAnswerMap = { ...riskAnswers };
      if (isSameExisting3EClient) {
        for (const q of riskMatrix.questions) {
          if (q.kind === 'client_type' && existingRiskAnswers[q.id] !== undefined) {
            lockedRiskAnswers[q.id] = existingRiskAnswers[q.id];
          }
        }
      }
      const finalRiskBreakdown = isSameExisting3EClient
        ? computeRiskBreakdown(lockedRiskAnswers, riskMatrix)
        : riskBreakdown;
      const finalRiskAdj = finalRiskBreakdown.cappedTotalPct;

      const initialRiskEval = computeInitialRiskAssessment(
        req.body?.initialRisk && typeof req.body.initialRisk === 'object'
          ? req.body.initialRisk
          : (existing.row.initial_risk_jsonb as InitialRiskAssessmentInput),
        { clientType }
      );
      const assumptions = Array.isArray(req.body?.assumptions)
        ? req.body.assumptions.map((a: unknown) => String(a).slice(0, 500)).filter(Boolean)
        : existing.row.assumptions_jsonb;

      await client.query(
        `UPDATE public.proposals
            SET title = $1,
                client_name = $2,
                client_type = $3,
                client_details_jsonb = $4::jsonb,
                client_id = $5,
                three_e_client_number = $6,
                matter_number = $7,
                intake_request_id = $8,
                practice_area = $9,
                office = $10,
                jurisdiction = $11,
                currency = $12,
                exchange_rate_to_usd = $13,
                requesting_partner_id = $14,
                requesting_partner_name = $15,
                status = $16,
                approval_status = $17,
                executive_summary = $18,
                assumptions_jsonb = $19::jsonb,
                risk_answers_jsonb = $20::jsonb,
                risk_adjustment_pct = $21,
                initial_risk_jsonb = $22::jsonb,
                initial_risk_rating = $23,
                initial_risk_score = $24,
                pricing_version = $25,
                row_version = row_version + 1,
                updated_at = timezone('utc', now())
          WHERE id = $26`,
        [
          String(req.body?.title ?? existing.row.title).trim().slice(0, 200),
          isSameExisting3EClient
            ? String(existing.row.client_name)
            : String(req.body?.clientName ?? existing.row.client_name).trim().slice(0, 200),
          clientType,
          JSON.stringify(clientDetails),
          req.body?.clientId !== undefined ? (req.body.clientId ? String(req.body.clientId) : null) : existing.row.client_id,
          req.body?.threeEClientNumber !== undefined ? (req.body.threeEClientNumber ? String(req.body.threeEClientNumber) : null) : existing.row.three_e_client_number,
          req.body?.matterNumber !== undefined ? (req.body.matterNumber ? String(req.body.matterNumber) : null) : existing.row.matter_number,
          req.body?.intakeRequestId !== undefined ? (req.body.intakeRequestId ? String(req.body.intakeRequestId) : null) : existing.row.intake_request_id,
          String(req.body?.practiceArea ?? existing.row.practice_area).slice(0, 100),
          String(req.body?.office ?? existing.row.office).slice(0, 80),
          String(req.body?.jurisdiction ?? existing.row.jurisdiction).slice(0, 80),
          currency,
          CURRENCY_RATES_TO_USD[currency] ?? 1,
          reqPartnerId,
          reqPartnerName,
          nextStatus,
          nextApprovalStatus,
          String(req.body?.executiveSummary ?? existing.row.executive_summary ?? '').slice(0, 4000),
          JSON.stringify(assumptions),
          JSON.stringify(lockedRiskAnswers),
          finalRiskAdj,
          JSON.stringify(initialRiskEval.normalizedInput),
          finalRiskBreakdown.rating,
          Math.min(100, Math.round(finalRiskBreakdown.cappedTotalPct * 8)),
          nextPricingVersion,
          req.params.id,
        ]
      );

      if (Array.isArray(req.body?.phases)) {
        await client.query(`DELETE FROM public.proposal_phases WHERE proposal_id = $1`, [req.params.id]);
        for (const ph of phases) {
          await client.query(
            `INSERT INTO public.proposal_phases (
               id, proposal_id, phase_order, name, scope_description, assumptions, timeline,
               fee_structure, discount_pct, quoted_fee, success_fee_description, success_fee_trigger_pct
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
              ph.id,
              req.params.id,
              ph.phaseOrder,
              ph.name,
              ph.scopeDescription,
              ph.assumptions,
              ph.timeline,
              ph.feeStructure,
              ph.discountPct,
              ph.quotedFee,
              ph.successFeeDescription ?? '',
              ph.successFeeTriggerPct ?? 0,
            ]
          );
          for (const al of ph.allocations) {
            await client.query(
              `INSERT INTO public.proposal_allocations (
                 id, proposal_id, phase_id, user_id, timekeeper_name, grade, hours, hourly_rate, actual_hourly_cost
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [al.id, req.params.id, ph.id, al.userId ?? null, al.timekeeperName, al.grade, al.hours, al.hourlyRate, al.actualHourlyCost ?? 0]
            );
          }
        }
      }

      if (!isAutosave || pricingChanged) {
        await client.query(
          `INSERT INTO public.proposal_revisions (id, proposal_id, pricing_version, change_summary, snapshot_jsonb, created_by)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
          [
            safeId('rev'),
            req.params.id,
            nextPricingVersion,
            pricingChanged ? 'Pricing/resourcing updated (affected approvals invalidated)' : 'Manual save',
            JSON.stringify({ phases, riskAnswers, riskAdj, totalEffectiveFee: newCalc.totalEffectiveFee, currency }),
            actor.name,
          ]
        );
      }

      await client.query('COMMIT');
      const updated = await loadProposalFull(client, req.params.id);
      res.json({ proposal: serializeProposalForViewer(updated!, actor, rateCards, riskMatrix), pricingChanged });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      res.status(500).json({ error: (err as Error).message });
    } finally {
      client.release();
    }
  });

  // 7. Duplicate Proposal (Transactional - preserves ALL discounts, phases, allocations & risk questionnaire!)
  app.post('/api/proposals/:id/duplicate', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_create_edit', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to duplicate proposals.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const src = await loadProposalFull(client, req.params.id);
      if (!src) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Source proposal not found.' });
      }
      if (!canUserAccessProposal(actor, src.row, src.contributors)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Access denied to duplicate this proposal.' });
      }
      const newId = safeId('prop');
      const newRef = genProposalRef();
      await client.query(
        `INSERT INTO public.proposals (
           id, reference_number, title, client_name, client_type, client_details_jsonb,
           client_id, three_e_client_number,
           matter_number, intake_request_id, practice_area, office, jurisdiction,
           currency, exchange_rate_to_usd, requesting_partner_id, requesting_partner_name,
           creator_user_id, creator_name, status, approval_status, executive_summary,
           assumptions_jsonb, risk_answers_jsonb, risk_adjustment_pct,
           initial_risk_jsonb, initial_risk_rating, initial_risk_score,
           pricing_version, row_version
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'draft','not_required',$20,$21::jsonb,$22::jsonb,$23,$24::jsonb,$25,$26,1,1)`,
        [
          newId,
          newRef,
          `${String(src.row.title)} (Copy)`.slice(0, 200),
          src.row.client_name,
          src.row.client_type ?? 'new',
          JSON.stringify(src.row.client_details_jsonb ?? {}),
          src.row.client_id,
          src.row.three_e_client_number,
          src.row.matter_number,
          src.row.intake_request_id,
          src.row.practice_area,
          src.row.office,
          src.row.jurisdiction,
          src.row.currency,
          src.row.exchange_rate_to_usd,
          src.row.requesting_partner_id,
          src.row.requesting_partner_name,
          actor.id,
          actor.name,
          src.row.executive_summary,
          JSON.stringify(src.row.assumptions_jsonb ?? []),
          JSON.stringify(src.row.risk_answers_jsonb ?? {}),
          src.row.risk_adjustment_pct,
          JSON.stringify(src.row.initial_risk_jsonb ?? {}),
          src.row.initial_risk_rating ?? 'Low',
          src.row.initial_risk_score ?? 0,
        ]
      );
      for (const ph of src.phases) {
        const newPhId = safeId('ph');
        await client.query(
          `INSERT INTO public.proposal_phases (
             id, proposal_id, phase_order, name, scope_description, assumptions, timeline,
             fee_structure, discount_pct, quoted_fee, success_fee_description, success_fee_trigger_pct
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            newPhId, newId, ph.phaseOrder, ph.name, ph.scopeDescription, ph.assumptions, ph.timeline,
            ph.feeStructure, ph.discountPct, ph.quotedFee, ph.successFeeDescription ?? '', ph.successFeeTriggerPct ?? 0,
          ]
        );
        for (const al of ph.allocations) {
          await client.query(
            `INSERT INTO public.proposal_allocations (
               id, proposal_id, phase_id, user_id, timekeeper_name, grade, hours, hourly_rate, actual_hourly_cost
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [safeId('pa'), newId, newPhId, al.userId ?? null, al.timekeeperName, al.grade, al.hours, al.hourlyRate, al.actualHourlyCost ?? 0]
          );
        }
      }
      await client.query('COMMIT');
      deps.recordAudit({
        actor,
        action: 'proposal_duplicated',
        entityType: 'proposal',
        entityId: newId,
        summary: `Duplicated ${src.row.reference_number} → ${newRef} with full pricing & discount configuration`,
      });
      const rateCards = await loadRateCards(client);
      const riskMatrix = await getProposalRiskMatrix(client);
      const created = await loadProposalFull(client, newId);
      res.status(201).json({ proposal: serializeProposalForViewer(created!, actor, rateCards, riskMatrix) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      res.status(500).json({ error: (err as Error).message });
    } finally {
      client.release();
    }
  });

  // 8. Delete Proposal (creator or Proposal Admin; preserves SharePoint files!)
  app.delete('/api/proposals/:id', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const existing = await pool.query<{ id: string; reference_number: string; creator_user_id: string }>(
        `SELECT id, reference_number, creator_user_id FROM public.proposals WHERE id = $1 LIMIT 1`,
        [req.params.id]
      );
      const row = existing.rows[0];
      if (!row) return res.status(404).json({ error: 'Proposal not found.' });
      if (!isProposalAdmin(actor) && row.creator_user_id !== actor.id) {
        return res.status(403).json({ error: 'Only the creator or an authorized Proposal Admin may delete this proposal.' });
      }
      await pool.query(`DELETE FROM public.proposals WHERE id = $1`, [req.params.id]);
      deps.recordAudit({
        actor,
        action: 'proposal_deleted',
        entityType: 'proposal',
        entityId: row.id,
        summary: `Deleted proposal ${row.reference_number} (SharePoint files preserved)`,
      });
      res.json({ ok: true, note: 'Proposal deleted. Associated SharePoint documents were preserved.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 9. Contributors (Add / Remove - contributors retain their own pricing visibility restrictions)
  app.post('/api/proposals/:id/contributors', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_collaborate_share', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to share proposals.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const full = await loadProposalFull(pool, req.params.id);
      if (!full) return res.status(404).json({ error: 'Proposal not found.' });
      if (!canUserAccessProposal(actor, full.row, full.contributors)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      const userId = String(req.body?.userId ?? '').trim();
      const targetUser = deps.state.personas.find((u) => u.id === userId && u.active && u.role !== 'none');
      if (!targetUser) return res.status(400).json({ error: 'Selected user is not active or eligible.' });
      await pool.query(
        `INSERT INTO public.proposal_contributors (proposal_id, user_id, user_name, added_by)
         VALUES ($1,$2,$3,$4) ON CONFLICT (proposal_id, user_id) DO NOTHING`,
        [req.params.id, targetUser.id, targetUser.name, actor.name]
      );
      deps.recordAudit({
        actor,
        action: 'proposal_shared',
        entityType: 'proposal',
        entityId: req.params.id,
        summary: `Added contributor ${targetUser.name} to ${full.row.reference_number}`,
      });
      const rateCards = await loadRateCards(pool);
      const updated = await loadProposalFull(pool, req.params.id);
      res.json({ proposal: serializeProposalForViewer(updated!, actor, rateCards) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/proposals/:id/contributors/:userId', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const full = await loadProposalFull(pool, req.params.id);
      if (!full) return res.status(404).json({ error: 'Proposal not found.' });
      if (!canUserAccessProposal(actor, full.row, full.contributors)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      await pool.query(
        `DELETE FROM public.proposal_contributors WHERE proposal_id = $1 AND user_id = $2`,
        [req.params.id, req.params.userId]
      );
      const rateCards = await loadRateCards(pool);
      const updated = await loadProposalFull(pool, req.params.id);
      res.json({ proposal: serializeProposalForViewer(updated!, actor, rateCards) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 10. Non-blocking Approval Sequence (Pricing Committee -> Assigned Requesting Partner)
  app.post('/api/proposals/:id/approvals', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const pool = requirePool(res);
    if (!pool) return;
    const stage = String(req.body?.stage ?? '');
    const decision = String(req.body?.decision ?? '');
    if (stage !== 'pricing_committee' && stage !== 'requesting_partner') {
      return res.status(400).json({ error: 'Invalid approval stage.' });
    }
    if (decision !== 'approved' && decision !== 'rejected' && decision !== 'returned') {
      return res.status(400).json({ error: 'Invalid decision.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const full = await loadProposalFull(client, req.params.id);
      if (!full) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Proposal not found.' });
      }

      if (stage === 'pricing_committee') {
        if (!canAccessFunction(actor, 'proposal_pricing_committee', getCachedAccessMatrix())) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only Pricing Committee members may record committee decisions.' });
        }
      } else if (String(full.row.requesting_partner_id) !== actor.id) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Only the assigned Requesting Partner may provide partner sign-off.' });
      }

      await client.query(
        `INSERT INTO public.proposal_approvals (
           id, proposal_id, stage, decision, reviewer_user_id, reviewer_name, pricing_version, comments
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          safeId('pappr'),
          req.params.id,
          stage,
          decision,
          actor.id,
          actor.name,
          Number(full.row.pricing_version || 1),
          String(req.body?.comments ?? '').slice(0, 1000),
        ]
      );

      let nextApprovalStatus = String(full.row.approval_status);
      if (decision === 'rejected') {
        nextApprovalStatus = 'rejected';
      } else if (stage === 'pricing_committee' && decision === 'approved') {
        nextApprovalStatus = 'pending_partner';
      } else if (stage === 'requesting_partner' && decision === 'approved') {
        nextApprovalStatus = 'approved';
      } else {
        nextApprovalStatus = stage === 'pricing_committee' ? 'pending_committee' : 'pending_partner';
      }

      await client.query(
        `UPDATE public.proposals SET approval_status = $1, updated_at = timezone('utc', now()) WHERE id = $2`,
        [nextApprovalStatus, req.params.id]
      );
      await client.query('COMMIT');
      deps.recordAudit({
        actor,
        action: `proposal_${stage}_${decision}`,
        entityType: 'proposal',
        entityId: req.params.id,
        summary: `${stage} ${decision} on ${full.row.reference_number} (v${full.row.pricing_version})`,
      });
      const rateCards = await loadRateCards(client);
      const updated = await loadProposalFull(client, req.params.id);
      res.json({ proposal: serializeProposalForViewer(updated!, actor, rateCards) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      res.status(500).json({ error: (err as Error).message });
    } finally {
      client.release();
    }
  });

  // 11. Export PowerPoint (Short & Mid Form; optional non-overwriting SharePoint save + download fallback)
  app.post('/api/proposals/:id/export-pptx', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_export_sharepoint', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to export proposals.' });
    }
    if (!checkSensitiveRateLimit(actor.id, 'pptx_export', 20)) {
      return res.status(429).json({ error: 'Export rate limit exceeded. Please wait a minute.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const format = String(req.body?.format ?? 'short') as ProposalPptxFormat;
      if (format === 'long') {
        return res.status(400).json({ error: 'Long form PowerPoint export is not yet finalized or approved. Use Short form or Mid form.' });
      }
      if (format !== 'short' && format !== 'mid') {
        return res.status(400).json({ error: 'Format must be short or mid.' });
      }
      const saveToSharePoint = Boolean(req.body?.saveToSharePoint);
      const full = await loadProposalFull(pool, req.params.id);
      if (!full) return res.status(404).json({ error: 'Proposal not found.' });
      if (!canUserAccessProposal(actor, full.row, full.contributors)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      if (!String(full.row.client_name ?? '').trim()) {
        return res.status(400).json({ error: 'Client name is required before exporting PowerPoint.' });
      }
      if (full.phases.length === 0) {
        return res.status(400).json({ error: 'Add at least one phase before exporting PowerPoint.' });
      }
      if (full.phases.some((p) => !p.timeline.trim())) {
        return res.status(400).json({ error: 'Every phase requires an approximate timeline before exporting.' });
      }
      for (const ph of full.phases) {
        if (ph.feeStructure === 'success_fee') {
          if (!String(ph.successFeeDescription ?? '').trim() || !(Number(ph.successFeeTriggerPct) > 0)) {
            return res.status(400).json({
              error: `Success fee phase "${ph.name}" must include percentage, defined basis, and payment trigger before exporting.`,
            });
          }
        }
      }
      const vis = getVisibilityContext(actor);
      const rateCards = await loadRateCards(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      const currency = String(full.row.currency) as ProposalCurrency;
      const calc = calculateProposalPricing({
        currency,
        phases: full.phases,
        riskAnswers: (full.row.risk_answers_jsonb as RiskAnswerMap) ?? {},
        riskMatrix,
        rateCards,
        isPartnerViewer: vis.hasFullCalculator,
      });
      if (!vis.hasFullCalculator && !calc.limitedThresholdMet) {
        return res.status(400).json({
          error:
            'Limited-view resourcing requirement not met: add at least 2 fee earners with 2+ hours each before exporting.',
        });
      }
      // Note: Partner and Pricing Committee approvals are advisory and never block export!
      const partnerUser = deps.state.personas.find((u) => u.id === String(full.row.requesting_partner_id));
      const partnerCard = rateCards.find(
        (r) => r.entryKind === 'individual' && r.userId === String(full.row.requesting_partner_id)
      );

      const existingDetails =
        full.row.client_details_jsonb && typeof full.row.client_details_jsonb === 'object'
          ? (full.row.client_details_jsonb as Record<string, unknown>)
          : {};
      const storedLab =
        existingDetails.proposalLab && typeof existingDetails.proposalLab === 'object'
          ? (existingDetails.proposalLab as Record<string, unknown>)
          : {};
      const incomingLab =
        req.body?.proposalLab && typeof req.body.proposalLab === 'object'
          ? (req.body.proposalLab as Record<string, unknown>)
          : {};
      const lab = { ...storedLab, ...incomingLab };

      const dealTitle = String(lab.dealTitle ?? '').trim().slice(0, 160);
      const proposalDateRaw = String(lab.proposalDate ?? '').trim().slice(0, 32);
      const proposalDate = proposalDateRaw || new Date().toISOString().slice(0, 10);
      const rawSlots = Array.isArray(lab.partnerSlots)
        ? lab.partnerSlots.map((s) => String(s ?? '').trim()).slice(0, 3)
        : [];
      const firstPaymentPct = Number.isFinite(Number(lab.firstPaymentPct))
        ? Math.max(0, Math.min(100, Number(lab.firstPaymentPct)))
        : 50;
      const secondPaymentWeeks = Number.isFinite(Number(lab.secondPaymentWeeks))
        ? Math.max(0, Math.min(260, Math.round(Number(lab.secondPaymentWeeks))))
        : 4;
      const includeHourlyRates = lab.includeHourlyRates !== false;
      const includeCostsAndExpenses = lab.includeCostsAndExpenses !== false;
      const includeAssumptions = lab.includeAssumptions !== false;

      // Resolve up to 3 partner contact cards from personas, synced elite3e_partners, and rate cards
      const selectedSlotIds = rawSlots.filter(Boolean);
      let e3PartnerRows: Array<{
        id: string;
        timekeeper_id: string | null;
        display_name: string;
        email: string | null;
        title: string | null;
        linked_user_id: string | null;
      }> = [];
      if (selectedSlotIds.length > 0) {
        const e3Res = await pool.query<{
          id: string;
          timekeeper_id: string | null;
          display_name: string;
          email: string | null;
          title: string | null;
          linked_user_id: string | null;
        }>(
          `SELECT id, timekeeper_id, display_name, email, title, linked_user_id
             FROM public.elite3e_partners
            WHERE id = ANY($1::text[])
               OR timekeeper_id = ANY($1::text[])
               OR linked_user_id = ANY($1::text[])
               OR LOWER(display_name) = ANY($2::text[])`,
          [selectedSlotIds, selectedSlotIds.map((s) => s.toLowerCase())]
        );
        e3PartnerRows = e3Res.rows;
      }

      const partnerContacts: Array<{
        name: string;
        title?: string;
        email?: string;
        bio?: string;
        cardImageDataUri?: string;
      }> = [];
      for (const slotId of selectedSlotIds) {
        const pUser = deps.state.personas.find((u) => u.id === slotId || u.name.toLowerCase() === slotId.toLowerCase());
        const e3Row = e3PartnerRows.find(
          (r) =>
            r.id === slotId ||
            r.timekeeper_id === slotId ||
            r.linked_user_id === slotId ||
            r.display_name.toLowerCase() === slotId.toLowerCase()
        );
        const linkedId = pUser?.id ?? e3Row?.linked_user_id ?? null;
        const indCard = linkedId
          ? rateCards.find((rc) => rc.entryKind === 'individual' && rc.userId === linkedId)
          : undefined;
        const name = pUser?.name ?? e3Row?.display_name ?? '';
        if (!name || partnerContacts.some((pc) => pc.name.toLowerCase() === name.toLowerCase())) continue;
        partnerContacts.push({
          name,
          title: e3Row?.title || pUser?.roleLabel || 'Partner',
          email: e3Row?.email || pUser?.email || undefined,
          bio: indCard?.bioSummary || undefined,
        });
      }

      // Resolve authentic partner contact card PNG/JPG images and matching PPTX template from bundled app assets first
      const embeddedCardFiles: string[] = [];
      let loadedTemplate: { buffer: Buffer; fileName: string; source: 'sharepoint' | 'local' } | null = null;
      try {
        for (const pc of partnerContacts) {
          const cardImg = await fetchPartnerContactCardDataUri(pc.name);
          if (cardImg) {
            pc.cardImageDataUri = cardImg.dataUri;
            embeddedCardFiles.push(cardImg.fileName);
          }
        }
        loadedTemplate = await fetchProposalTemplateBuffer(format);
      } catch {
        loadedTemplate = await fetchProposalTemplateBuffer(format).catch(() => null);
      }
      const midCatalog = format === 'mid' ? await getMidTemplateCatalog().catch(() => null) : null;
      const matterDescription = String(
        incomingLab.matterDescription ?? existingDetails.matterDescription ?? storedLab.matterDescription ?? ''
      )
        .trim()
        .slice(0, 180);
      const midSelections =
        lab.midSelections && typeof lab.midSelections === 'object'
          ? (lab.midSelections as Record<string, unknown>)
          : undefined;

      // Compute next sequential version (v1, v2, v3...) from existing export records for this proposal
      const verRes = await pool.query<{ file_name: string }>(
        `SELECT file_name FROM public.proposal_exports WHERE proposal_id = $1`,
        [req.params.id]
      );
      let maxExistingVer = 0;
      for (const r of verRes.rows) {
        const m = String(r.file_name || '').match(/\sv(\d+)\.pptx$/i);
        if (m) {
          maxExistingVer = Math.max(maxExistingVer, Number(m[1]) || 0);
        } else {
          maxExistingVer = Math.max(maxExistingVer, 1);
        }
      }
      const nextVersion = maxExistingVer + 1;

      // Persist latest Proposal Lab preferences on client_details_jsonb
      const updatedDetails = {
        ...existingDetails,
        matterDescription,
        proposalLab: {
          format,
          dealTitle,
          matterDescription,
          proposalDate,
          partnerSlots: [rawSlots[0] ?? '', rawSlots[1] ?? '', rawSlots[2] ?? ''],
          firstPaymentPct,
          secondPaymentWeeks,
          includeHourlyRates,
          includeCostsAndExpenses,
          includeAssumptions,
          ...(midSelections ? { midSelections } : {}),
        },
      };
      await pool.query(
        `UPDATE public.proposals SET client_details_jsonb = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(updatedDetails), req.params.id]
      );

      // Client-facing standard hourly rates schedule (never exposes staff costs)
      const hourlyRatesSchedule = rateCards
        .filter((rc) => rc.entryKind === 'grade_default' && rc.active && rc.standardHourlyRate > 0)
        .map((rc) => ({ grade: rc.grade, rate: rc.standardHourlyRate }))
        .sort((a, b) => b.rate - a.rate);

      const { buffer, fileName, templateSource, templateFileName, validation } = await generateProposalPptxBuffer({
        format,
        referenceNumber: String(full.row.reference_number),
        title: String(full.row.title),
        clientName: String(full.row.client_name),
        practiceArea: String(full.row.practice_area),
        jurisdiction: String(full.row.jurisdiction),
        office: String(full.row.office),
        currency,
        matterDescription,
        executiveSummary: String(full.row.executive_summary || ''),
        assumptions: Array.isArray(full.row.assumptions_jsonb)
          ? (full.row.assumptions_jsonb as string[])
          : [...DEFAULT_ASSUMPTIONS_ORDERED],
        requestingPartner: {
          name: String(full.row.requesting_partner_name),
          title: partnerUser?.roleLabel || 'Partner',
          email: partnerUser?.email,
          bio: partnerCard?.bioSummary || '',
        },
        phases: full.phases,
        calc,
        includePartnerBio: format === 'mid',
        dealTitle,
        proposalDate,
        partnerContacts,
        firstPaymentPct,
        secondPaymentWeeks,
        includeHourlyRates,
        includeCostsAndExpenses,
        includeAssumptions,
        hourlyRatesSchedule,
        version: nextVersion,
        templateBuffer: loadedTemplate?.buffer ?? null,
        templateFileName: loadedTemplate?.fileName,
        templateSource: loadedTemplate?.source,
        midSelections: midSelections as {
          coverSlide?: number;
          aboutUsSlides?: number[];
          practiceSlides?: number[];
          optionalServiceSlides?: number[];
          bioKeys?: string[];
          bioStyle?: 'half' | 'full';
        } | undefined,
        midCatalog,
      });

      let destination: 'sharepoint' | 'local_download' = 'local_download';
      let spResult: { itemId?: string; webUrl?: string; folderPath?: string; error?: string } | null = null;
      const rawPractice = String(full.row.practice_area || '').trim();
      const safePractice = rawPractice.replace(/[\\/:*?"<>|#%]/g, '_').trim();
      const cfg = await getProposalIntegrationConfig(pool);
      // Save directly under the corresponding practice Precedent Proposals folder (preserves '&', e.g., Corporate & Commercial)
      const targetFolder = safePractice ? `/${cfg.sharePointBaseFolder}/${safePractice}` : null;

      if (saveToSharePoint) {
        if (!safePractice) {
          spResult = { error: 'No practice area selected; downloaded locally instead of saving to SharePoint.' };
        } else if (cfg.sharePointEnabled && cfg.sharePointSaveEnabled && cfg.sharePointConfigured && targetFolder) {
          const upload = await uploadProposalFileToSharePoint({
            folderPath: targetFolder,
            fileName,
            content: buffer,
            contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            fromDriveRoot: true,
          });
          spResult = upload;
          if (upload.ok) {
            destination = 'sharepoint';
          }
        } else {
          spResult = { error: 'SharePoint proposal saving is disabled or not configured; returning local download.' };
        }
      }

      const exportId = safeId('pexp');
      await pool.query(
        `INSERT INTO public.proposal_exports (
           id, proposal_id, format, file_name, currency, pricing_version,
           destination, sharepoint_item_id, sharepoint_web_url, sharepoint_folder_path,
           validation_jsonb, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
        [
          exportId,
          req.params.id,
          format,
          fileName,
          currency,
          Number(full.row.pricing_version || 1),
          destination,
          spResult?.itemId ?? null,
          spResult?.webUrl ?? null,
          spResult?.folderPath ?? targetFolder,
          JSON.stringify({ ...validation, version: nextVersion, templateSource, templateFileName: templateFileName ?? null }),
          actor.name,
        ]
      );

      deps.recordAudit({
        actor,
        action: 'proposal_exported',
        entityType: 'proposal',
        entityId: req.params.id,
        summary: `Exported ${fileName} (v${nextVersion}, ${destination}, ${templateSource}) directly to ${targetFolder}`,
      });

      res.json({
        ok: true,
        exportId,
        version: nextVersion,
        fileName,
        destination,
        templateSource,
        templateFileName: templateFileName ?? null,
        sharepointFolderPath: spResult?.folderPath ?? targetFolder,
        sharepointWebUrl: spResult?.webUrl ?? null,
        sharepointWarning: destination === 'local_download' && spResult?.error ? spResult.error : null,
        embeddedContactCards: embeddedCardFiles,
        validation,
        base64Pptx: buffer.toString('base64'),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 11b. Delete any exported PowerPoint version (removes DB record + deletes file from SharePoint if stored there)
  app.delete('/api/proposals/:id/exports/:exportId', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_export_sharepoint', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to manage proposal exports.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const full = await loadProposalFull(pool, req.params.id);
      if (!full) return res.status(404).json({ error: 'Proposal not found.' });
      if (!canUserAccessProposal(actor, full.row, full.contributors)) {
        return res.status(403).json({ error: 'Access denied.' });
      }

      const exRes = await pool.query<Record<string, unknown>>(
        `SELECT id, file_name, destination, sharepoint_item_id, sharepoint_folder_path
           FROM public.proposal_exports
          WHERE proposal_id = $1 AND id = $2
          LIMIT 1`,
        [req.params.id, req.params.exportId]
      );
      const exRow = exRes.rows[0];
      if (!exRow) {
        return res.status(404).json({ error: 'Export version not found.' });
      }

      let sharepointDeleted = false;
      let sharepointWarning: string | null = null;
      const spItemId = exRow.sharepoint_item_id ? String(exRow.sharepoint_item_id) : '';
      if (spItemId) {
        const del = await deleteSharePointDriveItemById(spItemId);
        if (del.ok) {
          sharepointDeleted = !del.alreadyMissing;
        } else {
          sharepointWarning = del.error || 'Could not remove file from SharePoint.';
        }
      }

      await pool.query(
        `DELETE FROM public.proposal_exports WHERE proposal_id = $1 AND id = $2`,
        [req.params.id, req.params.exportId]
      );

      deps.recordAudit({
        actor,
        action: 'proposal_export_deleted',
        entityType: 'proposal',
        entityId: req.params.id,
        summary: `Deleted export version ${String(exRow.file_name)} for ${String(full.row.reference_number)}${sharepointDeleted ? ' (removed from SharePoint)' : ''}`,
      });

      res.json({
        ok: true,
        deletedId: String(exRow.id),
        fileName: String(exRow.file_name),
        sharepointDeleted,
        sharepointWarning,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 12. AI Drafting Assistant (Gemini server-side; zero staff costs sent; prompt-injection fenced)
  app.post('/api/proposal-ai/draft', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_create_edit', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to AI proposal drafting.' });
    }
    if (!checkSensitiveRateLimit(actor.id, 'ai_draft', 15)) {
      return res.status(429).json({ error: 'AI drafting rate limit reached. Please wait a minute.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const cfg = await getProposalIntegrationConfig(pool);
      if (!cfg.aiEnabled) {
        return res.status(403).json({ error: 'Proposal AI drafting is currently disabled by Admin.' });
      }
      let briefText = String(req.body?.briefText ?? '').trim();
      if (req.body?.rfpBase64 && req.body?.rfpFileName) {
        const buf = Buffer.from(String(req.body.rfpBase64), 'base64');
        if (buf.length > 8 * 1024 * 1024) {
          return res.status(400).json({ error: 'RFP file must be under 8 MB.' });
        }
        const extracted = await extractTextFromRfpBuffer(buf, String(req.body.rfpFileName));
        briefText = `${briefText}\n\n${extracted}`.trim();
      }
      if (!briefText) {
        return res.status(400).json({ error: 'Provide a brief description or upload an RFP PDF/TXT file.' });
      }

      const prac = String(req.body?.practiceArea ?? 'Corporate');
      const precRes = await pool.query<{ id: string; title: string; practice_area: string }>(
        `SELECT id, title, practice_area FROM public.proposals WHERE practice_area = $1 ORDER BY updated_at DESC LIMIT 8`,
        [prac]
      ).catch(() => ({ rows: [] }));

      const draft = await generateProposalDraftFromBrief({
        title: String(req.body?.title ?? 'Legal Proposal'),
        clientName: String(req.body?.clientName ?? 'Client'),
        practiceArea: prac,
        jurisdiction: String(req.body?.jurisdiction ?? 'UAE'),
        briefOrRfpText: briefText,
        authorizedPrecedents: precRes.rows.map((r) => ({ id: r.id, title: r.title, practiceArea: r.practice_area })),
      });
      deps.recordAudit({
        actor,
        action: 'proposal_ai_draft',
        entityType: 'proposal',
        entityId: String(req.body?.proposalId ?? 'new'),
        summary: `Generated AI proposal scope/assumptions draft for ${prac}`,
      });
      res.json({ draft });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 12b. Proposal Assets manifest (SharePoint Assets-Do Not Touch: contact cards & PPTX templates)
  app.get('/api/proposals/assets', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to proposal assets.' });
    }
    try {
      const localManifest = await listLocalProposalAssetsManifest();
      if (localManifest.ok) {
        return res.json(localManifest);
      }
      const forceRefresh = String(req.query.refresh ?? 'false').toLowerCase() === 'true';
      const manifest = await listSharePointProposalAssets({
        folderPath: DEFAULT_PROPOSAL_ASSETS_SP_FOLDER,
        forceRefresh,
      });
      res.json(manifest);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/proposals/mid-template-catalog', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to Mid form template catalog.' });
    }
    try {
      const forceRefresh = String(req.query.refresh ?? 'false').toLowerCase() === 'true';
      const catalog = await getMidTemplateCatalog(forceRefresh);
      res.json(catalog);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 13. SharePoint Precedents Browse & Search (resolved directly from Shared Documents drive root!)
  app.get('/api/proposal-sharepoint/browse', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_precedents', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Proposal Precedents.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const cfg = await getProposalIntegrationConfig(pool);
      if (!cfg.sharePointEnabled || !cfg.sharePointRetrieveEnabled) {
        return res.json({
          ok: false,
          items: [],
          baseFolder: cfg.sharePointBaseFolder,
          error: 'SharePoint precedent retrieval is disabled in Proposal Admin.',
        });
      }
      const sub = parseSharePointFolderInput(String(req.query.path ?? ''));
      const fullPath = sub ? `${cfg.sharePointBaseFolder}/${sub}` : cfg.sharePointBaseFolder;
      const result = await listSharePointFolderChildren(fullPath, { fromDriveRoot: true });
      const topFolders =
        !sub && result.ok
          ? result.items.filter((it) => it.isFolder).map((it) => it.name)
          : [];
      res.json({
        ...result,
        baseFolder: cfg.sharePointBaseFolder,
        currentSubPath: sub,
        approvedFolders: topFolders.length > 0 ? topFolders : cfg.approvedFolders,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/proposal-sharepoint/search', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_precedents', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Proposal Precedents.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const cfg = await getProposalIntegrationConfig(pool);
      if (!cfg.sharePointEnabled || !cfg.sharePointRetrieveEnabled) {
        return res.json({
          ok: false,
          items: [],
          baseFolder: cfg.sharePointBaseFolder,
          error: 'SharePoint precedent search is disabled in Proposal Admin.',
        });
      }
      const q = String(req.query.q ?? '').trim();
      const sub = parseSharePointFolderInput(String(req.query.path ?? ''));
      const scopePath = sub ? `${cfg.sharePointBaseFolder}/${sub}` : cfg.sharePointBaseFolder;
      const result = await searchSharePointFiles(q, scopePath, { fromDriveRoot: true });
      res.json({ ...result, baseFolder: cfg.sharePointBaseFolder });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 14. Experience & Credentials CRUD + AI Assist + Reviewer Approval
  app.get('/api/credentials', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_credentials', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Experience & Credentials.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const canReview = canAccessFunction(actor, 'proposal_manage_credentials', getCachedAccessMatrix());
      const rowsRes = await pool.query<Record<string, unknown>>(
        `SELECT * FROM public.experience_credentials ORDER BY updated_at DESC LIMIT 200`
      );
      const items = rowsRes.rows
        .filter((r) => canReview || String(r.status) === 'approved' || String(r.created_by_user_id) === actor.id)
        .filter((r) => {
          if (!q) return true;
          return `${r.title} ${r.practice_area} ${r.jurisdiction} ${r.content_body}`.toLowerCase().includes(q);
        })
        .map((r) => ({
          id: String(r.id),
          format: String(r.format),
          title: String(r.title),
          clientName: String(r.format).startsWith('named') ? (r.client_name ? String(r.client_name) : null) : null,
          clientDisclosureConfirmed: Boolean(r.client_disclosure_confirmed),
          practiceArea: String(r.practice_area),
          jurisdiction: String(r.jurisdiction),
          matterValue: r.matter_value ? String(r.matter_value) : null,
          yearCompleted: r.year_completed ? Number(r.year_completed) : null,
          contentBody: String(r.content_body),
          internalTeamNotes: canReview || String(r.created_by_user_id) === actor.id ? String(r.internal_team_notes || '') : '',
          status: String(r.status),
          aiAssisted: Boolean(r.ai_assisted),
          createdByName: String(r.created_by_name),
          approvedByName: r.approved_by_name ? String(r.approved_by_name) : null,
          approvedAt: r.approved_at ? new Date(String(r.approved_at)).toISOString() : null,
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        }));
      res.json({ credentials: items, canReview });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/credentials', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_credentials', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const format = String(req.body?.format ?? 'anonymized_case_study');
      const validFormats = new Set(['named_case_study', 'anonymized_case_study', 'named_short_form', 'anonymized_short_form']);
      if (!validFormats.has(format)) return res.status(400).json({ error: 'Invalid credential format.' });
      const title = String(req.body?.title ?? '').trim().slice(0, 180);
      const contentBody = String(req.body?.contentBody ?? '').trim().slice(0, 3000);
      if (!title || !contentBody) return res.status(400).json({ error: 'Title and content are required.' });
      const isNamed = format.startsWith('named');
      const id = safeId('cred');
      await pool.query(
        `INSERT INTO public.experience_credentials (
           id, format, title, client_name, client_disclosure_confirmed, practice_area,
           jurisdiction, matter_value, year_completed, content_body, internal_team_notes,
           status, ai_assisted, created_by_user_id, created_by_name
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          id,
          format,
          title,
          isNamed && req.body?.clientName ? String(req.body.clientName).slice(0, 160) : null,
          Boolean(isNamed && req.body?.clientDisclosureConfirmed),
          String(req.body?.practiceArea ?? 'Corporate').slice(0, 100),
          String(req.body?.jurisdiction ?? 'UAE').slice(0, 80),
          req.body?.matterValue ? String(req.body.matterValue).slice(0, 60) : null,
          req.body?.yearCompleted ? Number(req.body.yearCompleted) : new Date().getUTCFullYear(),
          contentBody,
          String(req.body?.internalTeamNotes ?? '').slice(0, 1000),
          req.body?.submitForReview ? 'pending_review' : 'draft',
          Boolean(req.body?.aiAssisted),
          actor.id,
          actor.name,
        ]
      );
      res.status(201).json({ id, ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/credentials/ai-draft', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_credentials', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (!checkSensitiveRateLimit(actor.id, 'cred_ai', 15)) {
      return res.status(429).json({ error: 'AI rate limit reached.' });
    }
    try {
      const draft = await draftExperienceCredentialContent({
        format: req.body?.format || 'anonymized_case_study',
        practiceArea: String(req.body?.practiceArea ?? 'Corporate'),
        jurisdiction: String(req.body?.jurisdiction ?? 'UAE'),
        clientName: req.body?.clientName,
        matterSummary: String(req.body?.matterSummary ?? ''),
      });
      res.json({ draft });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/credentials/:id/review', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_manage_credentials', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Only authorized reviewers may approve or return credentials.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    const decision = req.body?.decision === 'approved' ? 'approved' : req.body?.decision === 'returned' ? 'returned' : null;
    if (!decision) return res.status(400).json({ error: 'Decision must be approved or returned.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.experience_credentials WHERE id = $1 LIMIT 1`,
        [req.params.id]
      );
      if (!cur.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Credential not found.' });
      }
      if (decision === 'approved' && String(cur.rows[0].format).startsWith('named') && !cur.rows[0].client_disclosure_confirmed) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Named credentials require confirmed client disclosure consent before approval.' });
      }
      await client.query(
        `INSERT INTO public.experience_credential_reviews (
           id, credential_id, decision, reviewer_user_id, reviewer_name, comments, snapshot_jsonb
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [safeId('crev'), req.params.id, decision, actor.id, actor.name, String(req.body?.comments ?? '').slice(0, 800), JSON.stringify(cur.rows[0])]
      );
      await client.query(
        `UPDATE public.experience_credentials
            SET status = $1,
                approved_by_user_id = CASE WHEN $1 = 'approved' THEN $2 ELSE approved_by_user_id END,
                approved_by_name = CASE WHEN $1 = 'approved' THEN $3 ELSE approved_by_name END,
                approved_at = CASE WHEN $1 = 'approved' THEN timezone('utc', now()) ELSE approved_at END,
                updated_at = timezone('utc', now())
          WHERE id = $4`,
        [decision, actor.id, actor.name, req.params.id]
      );
      await client.query('COMMIT');
      res.json({ ok: true, status: decision });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      res.status(500).json({ error: (err as Error).message });
    } finally {
      client.release();
    }
  });

  // 15. Proposal Admin: Analytics, Individual Rates (cost-masked!), SharePoint & AI Settings
  app.get('/api/proposal-admin/overview', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_admin', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Proposal Administration.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const vis = getVisibilityContext(actor);
      const rateCards = await loadRateCards(pool);
      const propsRes = await pool.query<{ status: string; approval_status: string; practice_area: string; currency: string; id: string }>(
        `SELECT id, status, approval_status, practice_area, currency FROM public.proposals ORDER BY updated_at DESC`
      );
      const cfg = await getProposalIntegrationConfig(pool);
      const riskMatrix = await getProposalRiskMatrix(pool);
      const byStatus: Record<string, number> = { draft: 0, sent: 0, won: 0, lost: 0 };
      const byApproval: Record<string, number> = {};
      const byPractice: Record<string, number> = {};
      for (const r of propsRes.rows) {
        byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
        byApproval[r.approval_status] = (byApproval[r.approval_status] ?? 0) + 1;
        byPractice[r.practice_area] = (byPractice[r.practice_area] ?? 0) + 1;
      }

      const safeRates = rateCards.map((rc) => ({
        id: rc.id,
        entryKind: rc.entryKind,
        userId: rc.userId,
        displayName: rc.displayName,
        grade: rc.grade,
        office: rc.office,
        currency: rc.currency,
        standardHourlyRate: vis.canViewIndividualRates ? rc.standardHourlyRate : null,
        bioSummary: rc.bioSummary ?? '',
        isBaselinePlaceholder: rc.isBaselinePlaceholder,
        // NEVER expose cost columns unless explicit opt-in permission is held
        ...(vis.canViewStaffCosts
          ? { gradeAvgHourlyCost: rc.gradeAvgHourlyCost, actualHourlyCost: rc.actualHourlyCost }
          : {}),
      }));

      res.json({
        summary: { totalProposals: propsRes.rows.length, byStatus, byApproval, byPractice },
        rateCards: safeRates,
        integrationConfig: cfg,
        riskMatrix,
        canViewStaffCosts: vis.canViewStaffCosts,
        canManageRates: canAccessFunction(actor, 'proposal_manage_rates', getCachedAccessMatrix()),
        canManageRiskMatrix: canAccessFunction(actor, 'proposal_manage_risk_matrix', getCachedAccessMatrix()),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/proposal-admin/rates', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_manage_rates', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to manage Individual Rates.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const vis = getVisibilityContext(actor);
      const id = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : safeId('rc');
      const entryKind = req.body?.entryKind === 'individual' ? 'individual' : 'grade_default';
      const displayName = String(req.body?.displayName ?? '').trim().slice(0, 140);
      const grade = String(req.body?.grade ?? 'Associate').trim().slice(0, 60);
      if (!displayName || !grade) return res.status(400).json({ error: 'Display name and grade are required.' });

      const existing = await pool.query<{ grade_avg_hourly_cost: string; actual_hourly_cost: string }>(
        `SELECT grade_avg_hourly_cost, actual_hourly_cost FROM public.proposal_rate_cards WHERE id = $1 LIMIT 1`,
        [id]
      );
      // Only users with explicit staff-cost visibility may edit cost columns; otherwise preserve existing values
      const gradeAvgCost = vis.canViewStaffCosts
        ? Math.max(0, Number(req.body?.gradeAvgHourlyCost ?? existing.rows[0]?.grade_avg_hourly_cost ?? 0))
        : Number(existing.rows[0]?.grade_avg_hourly_cost ?? 0);
      const actualCost = vis.canViewStaffCosts
        ? Math.max(0, Number(req.body?.actualHourlyCost ?? existing.rows[0]?.actual_hourly_cost ?? 0))
        : Number(existing.rows[0]?.actual_hourly_cost ?? 0);

      await pool.query(
        `INSERT INTO public.proposal_rate_cards (
           id, entry_kind, user_id, display_name, grade, office, currency,
           standard_hourly_rate, grade_avg_hourly_cost, actual_hourly_cost, bio_summary,
           active, is_baseline_placeholder, updated_by, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,FALSE,$12,timezone('utc', now()))
         ON CONFLICT (id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           grade = EXCLUDED.grade,
           office = EXCLUDED.office,
           currency = EXCLUDED.currency,
           standard_hourly_rate = EXCLUDED.standard_hourly_rate,
           grade_avg_hourly_cost = EXCLUDED.grade_avg_hourly_cost,
           actual_hourly_cost = EXCLUDED.actual_hourly_cost,
           bio_summary = EXCLUDED.bio_summary,
           is_baseline_placeholder = FALSE,
           updated_by = EXCLUDED.updated_by,
           updated_at = timezone('utc', now())`,
        [
          id,
          entryKind,
          req.body?.userId ? String(req.body.userId) : null,
          displayName,
          grade,
          String(req.body?.office ?? 'All').slice(0, 60),
          VALID_CURRENCIES.has(req.body?.currency) ? req.body.currency : 'USD',
          Math.max(0, Number(req.body?.standardHourlyRate ?? 0)),
          gradeAvgCost,
          actualCost,
          String(req.body?.bioSummary ?? '').slice(0, 1200),
          actor.name,
        ]
      );
      deps.recordAudit({
        actor,
        action: 'proposal_rate_updated',
        entityType: 'proposal_rate_card',
        entityId: id,
        summary: `Updated rate card for ${displayName} (${grade})`,
      });
      res.json({ ok: true, id });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/proposal-admin/integrations', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessPage(actor, 'proposal_admin', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to Proposal Admin settings.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const baseFolder =
        parseSharePointFolderInput(String(req.body?.sharePointBaseFolder ?? DEFAULT_PROPOSAL_SP_FOLDER)).slice(0, 240) ||
        DEFAULT_PROPOSAL_SP_FOLDER;
      const approvedFolders = Array.isArray(req.body?.approvedFolders)
        ? req.body.approvedFolders.map((f: unknown) => String(f).replace(/[\\/:*?"<>|#%]/g, '_').trim()).filter(Boolean).slice(0, 40)
        : ['Corporate', 'Disputes', 'Banking & Finance', 'Real Estate', 'Regulatory', 'Employment', 'Tax'];

      await pool.query(
        `UPDATE public.integration_settings
            SET proposal_sharepoint_enabled = $1,
                proposal_sharepoint_retrieve_enabled = $2,
                proposal_sharepoint_save_enabled = $3,
                proposal_sharepoint_base_folder = $4,
                proposal_sharepoint_approved_folders_jsonb = $5::jsonb,
                proposal_ai_enabled = $6,
                updated_by = $7,
                updated_at = timezone('utc', now())
          WHERE id = 'default'`,
        [
          Boolean(req.body?.sharePointEnabled),
          Boolean(req.body?.sharePointRetrieveEnabled),
          Boolean(req.body?.sharePointSaveEnabled),
          baseFolder,
          JSON.stringify(approvedFolders),
          Boolean(req.body?.aiEnabled),
          actor.name,
        ]
      );
      deps.recordAudit({
        actor,
        action: 'proposal_integrations_updated',
        entityType: 'integration_settings',
        entityId: 'default',
        summary: `Updated Proposal SharePoint/AI integration settings (base folder: ${baseFolder})`,
      });
      res.json({ ok: true, integrationConfig: await getProposalIntegrationConfig(pool) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // 16. Proposal Admin: Configurable Risk Assessment Matrix (questions, options, % weights & cap)
  app.get('/api/proposal-admin/risk-matrix', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    const matrix = getCachedAccessMatrix();
    if (!canAccessPage(actor, 'proposals', matrix) && !canAccessPage(actor, 'proposal_admin', matrix)) {
      return res.status(403).json({ error: 'Access denied to Proposal Risk Matrix.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      res.json({
        riskMatrix: await getProposalRiskMatrix(pool),
        canManageRiskMatrix: canAccessFunction(actor, 'proposal_manage_risk_matrix', matrix),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/proposal-admin/risk-matrix', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!canAccessFunction(actor, 'proposal_manage_risk_matrix', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied to modify the Proposal Risk Matrix.' });
    }
    const pool = requirePool(res);
    if (!pool) return;
    try {
      const sanitized = sanitizeProposalRiskMatrix(req.body?.riskMatrix ?? req.body);
      const saved: ProposalRiskMatrixConfig = {
        ...sanitized,
        updatedAt: new Date().toISOString(),
        updatedBy: actor.name,
      };
      await pool.query(
        `UPDATE public.integration_settings
            SET proposal_risk_matrix_jsonb = $1::jsonb,
                updated_by = $2,
                updated_at = timezone('utc', now())
          WHERE id = 'default'`,
        [JSON.stringify(saved), actor.name]
      );
      deps.recordAudit({
        actor,
        action: 'proposal_risk_matrix_updated',
        entityType: 'integration_settings',
        entityId: 'default',
        summary: `Updated Proposal Risk Matrix (${saved.questions.filter((q) => q.active).length} active questions, cap ${saved.maxCapPct}%)`,
      });
      res.json({ ok: true, riskMatrix: saved });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });
}
