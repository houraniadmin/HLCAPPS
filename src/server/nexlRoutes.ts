import type { Express, Request, Response } from 'express';
import * as XLSX from 'xlsx';
import { getUserRoles, userHasAnyRole } from '../lib/roles.ts';
import type {
  BreakGlassRequest,
  EthicalWall,
  IntakeRequest,
  PartyRecord,
  Role,
  UserPersona,
} from '../types/domain.ts';
import { getActiveDbPool } from './db.ts';
import { getListingStoreSnapshot } from './elite3eListingStore.ts';
import { isUserWalledOut } from './engine.ts';
import { testNexlConnection } from './nexlConnector.ts';
import {
  buildNexlRelationshipIndex,
  centsToDecimalString,
  getNexlCollectionArrays,
  getNexlSyncSnapshot,
  requestCancelNexlSync,
  runNexlWhoKnowsProbe,
  startNexlFullSync,
  sumCentsByCurrency,
  type NexlCollectionName,
} from './nexlStore.ts';

interface NexlRouteDeps {
  state: {
    requests: IntakeRequest[];
    parties: PartyRecord[];
    ethicalWalls: EthicalWall[];
    breakGlassRequests: BreakGlassRequest[];
  };
  getActiveUser: (req: Request) => UserPersona;
  recordAudit: (
    req: Request | null,
    actor: UserPersona,
    params: {
      action: string;
      objectType: string;
      objectId: string;
      beforeValue?: string;
      afterValue?: string;
      reason?: string;
      correlationId?: string;
      restrictedStore?: boolean;
      delegateForUserId?: string;
    }
  ) => Promise<unknown>;
}

const NEXL_ANY_ACCESS_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'conflicts_analyst',
  'conflicts_counsel',
  'it_admin',
  'read_only_auditor',
];

const NEXL_OVERVIEW_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'it_admin',
  'read_only_auditor',
];

const NEXL_FEE_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'read_only_auditor',
];

const NEXL_OPP_LIST_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'conflicts_analyst',
  'conflicts_counsel',
  'read_only_auditor',
];

const NEXL_COMPANY_CONTACT_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'conflicts_analyst',
  'conflicts_counsel',
  'read_only_auditor',
];

const NEXL_EMAIL_VISIBLE_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'compliance_mlro',
];

const NEXL_ACTIVITY_MEETING_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'compliance_mlro',
  'conflicts_analyst',
  'conflicts_counsel',
  'read_only_auditor',
];

const NEXL_PROJECT_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'it_admin',
  'read_only_auditor',
];

const NEXL_SYNC_VIEW_ROLES: Role[] = [
  'it_admin',
  'compliance_mlro',
  'general_counsel',
  'management_committee',
  'read_only_auditor',
];

const NEXL_SYNC_EXEC_ROLES: Role[] = [
  'it_admin',
  'compliance_mlro',
  'general_counsel',
];

const NEXL_EXPORT_ROLES: Role[] = [
  'management_committee',
  'general_counsel',
  'responsible_partner',
  'finance',
  'compliance_mlro',
  'it_admin',
];

function safeSpreadsheetCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function normName(raw?: string | null): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(llc|ltd|limited|pjsc|psc|fze|fzc|fzco|inc|corp|group|holdings|co)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normDomain(raw?: string | null): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim();
}

function buildWalledMatcher(user: UserPersona, state: NexlRouteDeps['state']) {
  const walledNames = new Set<string>();
  const walledDomains = new Set<string>();
  const walledClientNumbers = new Set<string>();

  for (const r of state.requests) {
    if (!isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)) continue;
    if (r.threeEClientNumber) walledClientNumbers.add(r.threeEClientNumber.toLowerCase());
    if (r.title) {
      const n = normName(r.title);
      if (n.length >= 4) walledNames.add(n);
    }
    for (const kyc of r.kycRecords ?? []) {
      const n = normName(kyc.clientName);
      if (n.length >= 4) walledNames.add(n);
    }
    for (const link of r.parties ?? []) {
      const p = state.parties.find((pt) => pt.id === link.partyId);
      if (!p) continue;
      for (const variant of [
        p.nameEn,
        p.nameAr,
        ...(p.aliases ?? []),
        ...(p.formerNames ?? []),
        ...(p.tradingNames ?? []),
        ...(p.transliterationVariants ?? []),
      ]) {
        const nv = normName(variant);
        if (nv.length >= 4) walledNames.add(nv);
      }
    }
  }

  return function isCompanyWalled(companyName?: string | null, domain?: string | null): boolean {
    const d = normDomain(domain);
    if (d && walledDomains.has(d)) return true;
    const n = normName(companyName);
    if (n.length >= 4) {
      if (walledNames.has(n)) return true;
      for (const wn of walledNames) {
        if (wn.length >= 6 && (n.includes(wn) || wn.includes(n))) return true;
      }
    }
    return false;
  };
}

function buildCrossSystemIndex(state: NexlRouteDeps['state']) {
  const partyByNormName = new Map<string, { id: string; nameEn: string }>();
  const partyByDomain = new Map<string, { id: string; nameEn: string }>();
  for (const p of state.parties) {
    for (const variant of [
      p.nameEn,
      ...(p.aliases ?? []),
      ...(p.formerNames ?? []),
      ...(p.tradingNames ?? []),
    ]) {
      const n = normName(variant);
      if (n.length >= 4 && !partyByNormName.has(n)) partyByNormName.set(n, { id: p.id, nameEn: p.nameEn });
    }
  }
  const clientByNormName = new Map<string, { clientNumber: string; displayName: string }>();
  try {
    const listing = getListingStoreSnapshot();
    for (const c of listing.clients ?? []) {
      const n = normName(c.display_name);
      if (n.length >= 4 && !clientByNormName.has(n)) {
        clientByNormName.set(n, { clientNumber: String(c.number ?? ''), displayName: c.display_name || String(c.number ?? '') });
      }
    }
  } catch {
    // Listing snapshot unavailable/encrypted in non-server shell
  }
  return { partyByNormName, partyByDomain, clientByNormName };
}

function parsePaging(req: Request): { page: number; pageSize: number } {
  const p = Number.parseInt(String(req.query.page ?? '1'), 10);
  const ps = Number.parseInt(String(req.query.pageSize ?? '25'), 10);
  return {
    page: Number.isFinite(p) && p >= 1 ? p : 1,
    pageSize: Number.isFinite(ps) && ps >= 5 && ps <= 100 ? ps : 25,
  };
}

export function registerNexlRoutes(app: Express, deps: NexlRouteDeps): void {
  const { state, getActiveUser, recordAudit } = deps;

  app.get('/api/nexl/status', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_ANY_ACCESS_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL CRM & BD Intelligence.' });
    }
    const snap = getNexlSyncSnapshot();
    const roles = getUserRoles(user);
    res.json({
      ...snap,
      permissions: {
        canViewOverview: userHasAnyRole(user, NEXL_OVERVIEW_ROLES),
        canViewOpportunities: userHasAnyRole(user, NEXL_OPP_LIST_ROLES),
        canViewFees: userHasAnyRole(user, NEXL_FEE_ROLES),
        canViewCompaniesContacts: userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES),
        canViewEmails: userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES),
        canViewActivitiesMeetings: userHasAnyRole(user, NEXL_ACTIVITY_MEETING_ROLES),
        canViewProjects: userHasAnyRole(user, NEXL_PROJECT_ROLES),
        canViewSync: userHasAnyRole(user, NEXL_SYNC_VIEW_ROLES),
        canRunSync: userHasAnyRole(user, NEXL_SYNC_EXEC_ROLES),
        canExport: userHasAnyRole(user, NEXL_EXPORT_ROLES),
        roles,
      },
    });
  });

  app.post('/api/nexl/test-connection', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_SYNC_EXEC_ROLES)) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'NexlIntegration',
        objectId: 'test-connection',
        reason: 'Restricted to IT Admin, Compliance MLRO, or General Counsel.',
      });
      return res.status(403).json({ error: 'Access denied.' });
    }
    const result = await testNexlConnection();
    await recordAudit(req, user, {
      action: 'NEXL_CONNECTION_TESTED',
      objectType: 'NexlIntegration',
      objectId: 'eu.nexl.cloud',
      afterValue: `ok=${result.ok} status=${result.httpStatus} reqId=${result.requestId ?? 'none'}`,
      reason: result.ok ? 'Verified NEXL GraphQL read-only connectivity.' : result.errorMessage,
    });
    res.json(result);
  });

  app.post('/api/nexl/who-knows/probe', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_SYNC_EXEC_ROLES)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const rawEmail = typeof req.body?.contactEmail === 'string' ? req.body.contactEmail.trim() : '';
    const sampleEmail = rawEmail && rawEmail.includes('@') && rawEmail.length <= 180 ? rawEmail : undefined;
    const wk = await runNexlWhoKnowsProbe(sampleEmail);
    await recordAudit(req, user, {
      action: 'NEXL_RELATIONSHIP_DIAGNOSTICS_RUN',
      objectType: 'NexlIntegration',
      objectId: 'relationship-probes',
      afterValue: `whoKnows=${wk.status} relPartners=${wk.relationshipPartnersStatus} probes=${wk.diagnostics.length} http=${wk.lastHttpStatus ?? 0} reqId=${wk.lastRequestId ?? 'none'}`,
      reason: wk.lastError ?? 'whoKnows endpoint now responding.',
    });
    res.json(wk);
  });

  app.post('/api/nexl/sync/start', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_SYNC_EXEC_ROLES)) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'NexlIntegration',
        objectId: 'sync',
        reason: 'Restricted to IT Admin, Compliance MLRO, or General Counsel.',
      });
      return res.status(403).json({ error: 'Access denied.' });
    }
    const allowedCols = new Set<NexlCollectionName>([
      'opportunities',
      'projects',
      'activities',
      'contacts',
      'meetings',
      'relationshipPartners',
    ]);
    const rawCols = Array.isArray(req.body?.collections) ? (req.body.collections as unknown[]) : undefined;
    const collections = rawCols
      ? rawCols.map(String).filter((c): c is NexlCollectionName => allowedCols.has(c as NexlCollectionName))
      : undefined;
    const resume = Boolean(req.body?.resume);
    const rawMode = String(req.body?.mode ?? 'auto').toLowerCase();
    const mode: 'auto' | 'delta' | 'full' = rawMode === 'full' ? 'full' : rawMode === 'delta' ? 'delta' : 'auto';

    const out = startNexlFullSync({
      pool: getActiveDbPool(),
      actorName: user.name,
      collections: collections && collections.length > 0 ? collections : undefined,
      resume,
      mode,
      onComplete: (summary) => {
        void recordAudit(null, user, {
          action: 'NEXL_SYNC_COMPLETED',
          objectType: 'NexlIntegration',
          objectId: 'sync',
          afterValue: `ok=${summary.ok} mode=${out.effectiveMode ?? mode} opps=${summary.counts.opportunities} contacts=${summary.counts.contacts} companies=${summary.counts.companies} acts=${summary.counts.activities} mtgs=${summary.counts.meetings} proj=${summary.counts.projects} relPartners=${summary.counts.relationshipPartners ?? 0} warnings=${summary.warnings.length}`,
        });
      },
    });
    if (!out.started) {
      return res.status(409).json({ error: out.reason || 'Could not start NEXL sync.' });
    }
    await recordAudit(req, user, {
      action: 'NEXL_SYNC_STARTED',
      objectType: 'NexlIntegration',
      objectId: 'sync',
      afterValue: `mode=${out.effectiveMode ?? mode} resume=${resume} collections=${collections?.join(',') || 'all'}`,
    });
    res.json({ started: true, effectiveMode: out.effectiveMode, status: getNexlSyncSnapshot() });
  });

  app.post('/api/nexl/sync/cancel', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_SYNC_EXEC_ROLES)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const cancelled = requestCancelNexlSync();
    await recordAudit(req, user, {
      action: 'NEXL_SYNC_CANCEL_REQUESTED',
      objectType: 'NexlIntegration',
      objectId: 'full-sync',
      afterValue: `cancelled=${cancelled}`,
    });
    res.json({ cancelled });
  });

  app.get('/api/nexl/overview', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_OVERVIEW_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL overview.' });
    }
    const canViewFees = userHasAnyRole(user, NEXL_FEE_ROLES);
    const isWalled = buildWalledMatcher(user, state);
    const arrays = getNexlCollectionArrays();
    const snap = getNexlSyncSnapshot();

    const visibleOpps = arrays.opportunities.filter((o) => !isWalled(o.companyName, o.companyDomain));
    const maskedOppsCount = arrays.opportunities.length - visibleOpps.length;

    const statusBuckets = new Map<string, { statusName: string; outcome: string; count: number }>();
    const currStatusBuckets = new Map<
      string,
      {
        currencyCode: string;
        exponent: number;
        statusName: string;
        outcome: string;
        count: number;
        totalCents: bigint;
      }
    >();
    const monthBuckets = new Map<
      string,
      { month: string; meetings: number; activities: number; opportunities: number; anomalyCount: number }
    >();
    const bumpMonth = (iso: string | null | undefined, kind: 'meetings' | 'activities' | 'opportunities', isAnomaly = false) => {
      if (!iso || iso.length < 7) return;
      const ym = iso.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(ym)) return;
      const m = monthBuckets.get(ym) ?? { month: ym, meetings: 0, activities: 0, opportunities: 0, anomalyCount: 0 };
      m[kind] += 1;
      if (isAnomaly) m.anomalyCount += 1;
      monthBuckets.set(ym, m);
    };

    for (const o of visibleOpps) {
      const sName = o.statusName || 'Unspecified';
      const outcome = o.statusOutcome || 'unspecified';
      const key = `${sName}|${outcome}`;
      const b = statusBuckets.get(key) ?? { statusName: sName, outcome, count: 0 };
      b.count += 1;
      statusBuckets.set(key, b);

      const code = (o.currencyCode || 'UNKNOWN').toUpperCase();
      const exp = typeof o.currencyExponent === 'number' && o.currencyExponent >= 0 && o.currencyExponent <= 6 ? o.currencyExponent : 2;
      const csKey = `${code}|${sName}|${outcome}`;
      const cs = currStatusBuckets.get(csKey) ?? {
        currencyCode: code,
        exponent: exp,
        statusName: sName,
        outcome,
        count: 0,
        totalCents: 0n,
      };
      cs.count += 1;
      if (o.proposedFeeCents && /^-?\d+$/.test(o.proposedFeeCents.trim())) {
        cs.totalCents += BigInt(o.proposedFeeCents.trim());
      }
      currStatusBuckets.set(csKey, cs);
      bumpMonth(o.date || o.createdAt || o.updatedAt, 'opportunities');
    }

    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));
    for (const a of arrays.activities) {
      const walled =
        a.involvedCompanyNames.some((cn) => isWalled(cn, null)) ||
        a.involvedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));
      if (!walled) bumpMonth(a.interactionOn, 'activities', a.dataQualityFlags.length > 0);
    }
    for (const m of arrays.meetings) {
      if (m.isCancelled) continue;
      const walled =
        m.associatedCompanyNames.some((cn) => isWalled(cn, null)) ||
        m.associatedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));
      if (!walled) bumpMonth(m.startTime, 'meetings');
    }

    const pipelineByCurrencyAndStatus = Array.from(currStatusBuckets.values())
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode) || b.count - a.count)
      .map((cs) => ({
        currencyCode: cs.currencyCode,
        exponent: cs.exponent,
        statusName: cs.statusName,
        outcome: cs.outcome,
        count: cs.count,
        totalCents: canViewFees ? cs.totalCents.toString() : null,
        formattedTotal: canViewFees
          ? `${cs.currencyCode} ${centsToDecimalString(cs.totalCents.toString(), cs.exponent) ?? '0.00'}`
          : null,
      }));

    const monthlyTimeline = Array.from(monthBuckets.values())
      .sort((a, b) => a.month.localeCompare(b.month));

    const activityDateAnomaliesCount = arrays.activities.filter((a) => a.dataQualityFlags.length > 0).length;
    const cancelledMeetingsCount = arrays.meetings.filter((m) => m.isCancelled).length;
    const keyContactsCount = arrays.contacts.filter((c) => c.isKeyContact).length;

    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const allRel = buildNexlRelationshipIndex().filter((r) => !isWalled(r.companyName, r.companyDomain));
    const topRelationships = allRel.slice(0, 8).map((r) => ({
      ...r,
      employeeEmail: canViewEmails ? r.employeeEmail : null,
    }));

    res.json({
      config: snap.config,
      syncStatus: snap.syncStatus,
      whoKnows: snap.whoKnows,
      counts: {
        contacts: arrays.contacts.length,
        keyContacts: keyContactsCount,
        companies: arrays.companies.length,
        opportunities: arrays.opportunities.length,
        maskedOpportunities: maskedOppsCount,
        activities: arrays.activities.length,
        activityDateAnomalies: activityDateAnomaliesCount,
        projects: arrays.projects.length,
        projectsNullOwner: arrays.projects.filter((p) => !p.primaryOwnerId).length,
        meetings: arrays.meetings.length,
        cancelledMeetings: cancelledMeetingsCount,
        relationshipPartners: arrays.relationshipPartners.length,
      },
      relationshipsSummary: {
        totalConnections: allRel.length,
        apiRecordsCount: arrays.relationshipPartners.length,
        top: topRelationships,
        disclaimer:
          arrays.relationshipPartners.length > 0
            ? 'Combines verified NEXL companyRelationshipPartners API data with meetings, activities, and opportunities.'
            : 'Derived from NEXL Meetings, Activities & Opportunities — excludes email-only traffic until NEXL enables whoKnows or companyRelationshipPartners.',
      },
      pipelineByCurrency: canViewFees ? sumCentsByCurrency(visibleOpps) : [],
      pipelineByCurrencyAndStatus,
      monthlyTimeline,
      canViewFees,
      statusDistribution: Array.from(statusBuckets.values()).sort((a, b) => b.count - a.count).slice(0, 12),
      checkpoints: snap.checkpoints,
      dataNotes: [
        'All currency totals are computed strictly per ISO currency code (BigInt integer cents; no mixed FX summing).',
        'After a collection completes its initial sync locally, subsequent syncs automatically fetch delta changes only (24h overlap watermark).',
        'Meeting linked contacts represent calendar associations only — never confirmed attendance.',
        'Null project primaryOwner values are preserved as unspecified (not inferred as unowned).',
      ],
    });
  });

  app.get('/api/nexl/relationships', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL relationship intelligence.' });
    }
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const isWalled = buildWalledMatcher(user, state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const sourceFilter = String(req.query.source ?? 'all').toLowerCase();
    const { page, pageSize } = parsePaging(req);

    const all = buildNexlRelationshipIndex().filter((r) => {
      if (isWalled(r.companyName, r.companyDomain)) return false; // Never leak or search-probe walled relationships
      if (sourceFilter === 'api' && r.source === 'derived_interactions') return false;
      if (sourceFilter === 'derived' && r.source === 'nexl_relationship_partners') return false;
      if (!q) return true;
      return [r.companyName, r.companyDomain, r.employeeName, r.employeeTitle]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(q));
    });

    const cross = buildCrossSystemIndex(state);
    const total = all.length;
    const items = all.slice((page - 1) * pageSize, page * pageSize).map((r) => {
      const n = normName(r.companyName);
      const partyMatch = n ? cross.partyByNormName.get(n) ?? null : null;
      const clientMatch = n ? cross.clientByNormName.get(n) ?? null : null;
      return {
        ...r,
        employeeEmail: canViewEmails ? r.employeeEmail : null,
        suggestedPartyLink: partyMatch ? { id: partyMatch.id, name: partyMatch.nameEn } : null,
        suggestedThreeEClient: clientMatch
          ? { clientNumber: clientMatch.clientNumber, name: clientMatch.displayName }
          : null,
      };
    });

    res.json({
      items,
      total,
      page,
      pageSize,
      emailsVisible: canViewEmails,
      disclaimer:
        'Excludes email-only traffic until NEXL resolves whoKnows HTTP 500 or companyRelationshipPartners is synced.',
    });
  });

  app.get('/api/nexl/opportunities', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_OPP_LIST_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL opportunities.' });
    }
    const canViewFees = userHasAnyRole(user, NEXL_FEE_ROLES);
    const isWalled = buildWalledMatcher(user, state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const currencyFilter = String(req.query.currency ?? '').trim().toUpperCase();
    const statusFilter = String(req.query.status ?? '').trim().toLowerCase();
    const outcomeFilter = String(req.query.outcome ?? '').trim().toLowerCase();
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const allCurrencies = Array.from(
      new Set(arrays.opportunities.map((o) => (o.currencyCode || 'UNKNOWN').toUpperCase()))
    ).sort();
    const allStatuses = Array.from(
      new Set(arrays.opportunities.map((o) => o.statusName || 'Unspecified'))
    ).sort();
    const allOutcomes = Array.from(
      new Set(arrays.opportunities.map((o) => o.statusOutcome || 'unspecified'))
    ).sort();

    const filtered = arrays.opportunities
      .filter((o) => {
        const walled = isWalled(o.companyName, o.companyDomain);
        if (walled && q) return false; // Never let search probe masked walled records
        if (currencyFilter && (o.currencyCode || 'UNKNOWN').toUpperCase() !== currencyFilter) return false;
        if (statusFilter && (o.statusName || 'Unspecified').toLowerCase() !== statusFilter) return false;
        if (outcomeFilter && (o.statusOutcome || 'unspecified').toLowerCase() !== outcomeFilter) return false;
        if (!q) return true;
        return [o.trackingNumber, o.title, o.companyName, o.assignedToName, o.statusName]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(q));
      })
      .sort((a, b) => (b.updatedAt || b.date || '').localeCompare(a.updatedAt || a.date || ''));

    const total = filtered.length;
    const slice = filtered.slice((page - 1) * pageSize, page * pageSize).map((o) => {
      const walled = isWalled(o.companyName, o.companyDomain);
      if (walled) {
        return {
          id: o.id,
          masked: true,
          trackingNumber: null,
          title: '[Restricted Walled Record]',
          companyName: 'Active Ethical Wall — Contact Conflicts Counsel',
          companyDomain: null,
          assignedToName: 'Conflicts Counsel',
          currencyCode: null,
          proposedFeeDisplay: 'Masked',
          statusName: 'Restricted',
          statusOutcome: null,
          updatedAt: null,
        };
      }
      const exp = typeof o.currencyExponent === 'number' ? o.currencyExponent : 2;
      const dec = centsToDecimalString(o.proposedFeeCents, exp);
      return {
        id: o.id,
        masked: false,
        trackingNumber: o.trackingNumber,
        title: o.title,
        companyName: o.companyName,
        companyDomain: o.companyDomain,
        assignedToName: o.assignedToName,
        assignedToTitle: o.assignedToTitle,
        currencyCode: o.currencyCode,
        proposedFeeDisplay: canViewFees
          ? dec && o.currencyCode
            ? `${o.currencyCode} ${dec}`
            : o.proposedFeeFormatted || '—'
          : 'Restricted',
        statusName: o.statusName,
        statusOutcome: o.statusOutcome,
        updatedAt: o.updatedAt || o.date,
      };
    });

    res.json({
      items: slice,
      total,
      page,
      pageSize,
      facets: { currencies: allCurrencies, statuses: allStatuses, outcomes: allOutcomes },
      currencyTotals: canViewFees
        ? sumCentsByCurrency(filtered.filter((o) => !isWalled(o.companyName, o.companyDomain)))
        : [],
    });
  });

  app.get('/api/nexl/companies', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL companies.' });
    }
    const isWalled = buildWalledMatcher(user, state);
    const cross = buildCrossSystemIndex(state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const filtered = arrays.companies
      .filter((c) => {
        const walled = isWalled(c.name, c.domain);
        if (walled && q) return false;
        if (!q) return true;
        return [c.name, c.domain, c.description].filter(Boolean).some((f) => String(f).toLowerCase().includes(q));
      })
      .sort((a, b) => (b.openOpportunityCount ?? 0) - (a.openOpportunityCount ?? 0) || a.name.localeCompare(b.name));

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((c) => {
      if (isWalled(c.name, c.domain)) {
        return {
          id: c.id,
          masked: true,
          name: '[Restricted Walled Company]',
          domain: null,
          openOpportunityCount: null,
          numberOfEmployees: null,
          website: null,
          suggestedPartyLink: null,
          suggestedThreeEClient: null,
        };
      }
      const d = normDomain(c.domain || c.website);
      const n = normName(c.name);
      const partyMatch = (d ? cross.partyByDomain.get(d) : undefined) ?? (n ? cross.partyByNormName.get(n) : undefined) ?? null;
      const clientMatch = n ? cross.clientByNormName.get(n) ?? null : null;
      return {
        id: c.id,
        masked: false,
        name: c.name,
        domain: c.domain,
        openOpportunityCount: c.openOpportunityCount,
        numberOfEmployees: c.numberOfEmployees,
        website: c.website,
        description: c.description,
        suggestedPartyLink: partyMatch ? { id: partyMatch.id, name: partyMatch.nameEn } : null,
        suggestedThreeEClient: clientMatch ? { clientNumber: clientMatch.clientNumber, name: clientMatch.displayName } : null,
      };
    });

    res.json({ items, total, page, pageSize });
  });

  app.get('/api/nexl/contacts', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL contacts.' });
    }
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const isWalled = buildWalledMatcher(user, state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const keyOnly = String(req.query.keyOnly ?? '') === '1';
    const includeArchived = String(req.query.includeArchived ?? '1') === '1';
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));
    const isContactWalled = (c: (typeof arrays.contacts)[number]) =>
      c.companyNames.some((cn) => isWalled(cn, null)) ||
      c.companyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));
    const filtered = arrays.contacts.filter((c) => {
      const walled = isContactWalled(c);
      if (walled && q) return false;
      if (keyOnly && !c.isKeyContact) return false;
      if (!includeArchived && c.isArchived) return false;
      if (!q) return true;
      return [
        c.displayName,
        c.firstName,
        c.lastName,
        c.jobTitle,
        c.department,
        c.office,
        canViewEmails ? c.primaryEmail : null,
        ...c.companyNames,
      ]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(q));
    });

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((c) => {
      const walled = isContactWalled(c);
      if (walled) {
        return {
          id: c.id,
          masked: true,
          displayName: '[Restricted Walled Contact]',
          primaryEmail: null,
          jobTitle: null,
          department: null,
          office: null,
          companyNames: ['Restricted — Contact Conflicts Counsel'],
          isKeyContact: false,
          isArchived: c.isArchived,
        };
      }
      return {
        id: c.id,
        masked: false,
        displayName: c.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed Contact',
        primaryEmail: canViewEmails ? c.primaryEmail : null,
        jobTitle: c.jobTitle,
        department: c.department,
        office: c.office,
        companyNames: c.companyNames,
        isKeyContact: c.isKeyContact,
        isArchived: c.isArchived,
        createdAt: c.sourceCreatedAt,
      };
    });

    res.json({ items, total, page, pageSize, emailsVisible: canViewEmails });
  });

  app.get('/api/nexl/activities', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_ACTIVITY_MEETING_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL activities.' });
    }
    const isWalled = buildWalledMatcher(user, state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const anomaliesOnly = String(req.query.anomaliesOnly ?? '') === '1';
    const monthFilter = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : '';
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));
    const isActivityWalled = (a: (typeof arrays.activities)[number]) =>
      a.involvedCompanyNames.some((cn) => isWalled(cn, null)) ||
      a.involvedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));
    const filtered = arrays.activities
      .filter((a) => {
        const walled = isActivityWalled(a);
        if (walled && (q || monthFilter)) return false;
        if (monthFilter && (!a.interactionOn || !a.interactionOn.startsWith(monthFilter))) return false;
        if (anomaliesOnly && a.dataQualityFlags.length === 0) return false;
        if (!q) return true;
        return [a.activityTitle, a.category, a.description, ...a.involvedCompanyNames]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(q));
      })
      .sort((a, b) => (b.interactionOn || '').localeCompare(a.interactionOn || ''));

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((a) => {
      if (isActivityWalled(a)) {
        return {
          id: a.id,
          masked: true,
          activityTitle: '[Restricted Walled Activity]',
          category: 'Restricted',
          description: null,
          interactionOn: a.interactionOn,
          contactsInvolvedCount: 0,
          involvedCompanyNames: ['Restricted — Contact Conflicts Counsel'],
          staffInvolvedNames: [],
          dataQualityFlags: [],
        };
      }
      return {
        id: a.id,
        masked: false,
        activityTitle: a.activityTitle,
        category: a.category,
        description: a.description,
        interactionOn: a.interactionOn,
        contactsInvolvedCount: a.contactsInvolvedCount,
        involvedCompanyNames: a.involvedCompanyNames,
        staffInvolvedNames: a.staffInvolvedNames,
        dataQualityFlags: a.dataQualityFlags,
      };
    });

    res.json({ items, total, page, pageSize });
  });

  app.get('/api/nexl/meetings', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_ACTIVITY_MEETING_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL meetings.' });
    }
    const isWalled = buildWalledMatcher(user, state);
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const timeScope = String(req.query.timeScope ?? 'ALL').toUpperCase();
    const hideCancelled = String(req.query.hideCancelled ?? '') === '1';
    const monthFilter = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : '';
    const nowIso = new Date().toISOString();
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));
    const isMeetingWalled = (m: (typeof arrays.meetings)[number]) =>
      m.associatedCompanyNames.some((cn) => isWalled(cn, null)) ||
      m.associatedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));
    const filtered = arrays.meetings
      .filter((m) => {
        const walled = isMeetingWalled(m);
        if (walled && (q || monthFilter)) return false;
        if (monthFilter && (!m.startTime || !m.startTime.startsWith(monthFilter))) return false;
        if (hideCancelled && m.isCancelled) return false;
        if (timeScope === 'FUTURE' && m.startTime && m.startTime < nowIso) return false;
        if (timeScope === 'PAST' && m.startTime && m.startTime >= nowIso) return false;
        if (!q) return true;
        return [m.displayTitle, m.title, m.organizerName, ...m.associatedCompanyNames]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(q));
      })
      .sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''));

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((m) => {
      if (isMeetingWalled(m)) {
        return {
          id: m.id,
          masked: true,
          title: '[Restricted Walled Meeting]',
          startTime: m.startTime,
          endTime: m.endTime,
          isCancelled: m.isCancelled,
          organizerName: 'Conflicts Counsel',
          associatedContactsCount: 0,
          associatedCompanyNames: ['Restricted — Contact Conflicts Counsel'],
        };
      }
      // sourceEventReference is NEVER exposed in standard meeting responses
      return {
        id: m.id,
        masked: false,
        title: m.displayTitle || m.title || 'Untitled Meeting',
        startTime: m.startTime,
        endTime: m.endTime,
        isCancelled: m.isCancelled,
        organizerName: m.organizerName || m.organizerEmail || '—',
        organizerTitle: m.organizerTitle,
        associatedContactsCount: m.associatedContactsCount,
        associatedCompanyNames: m.associatedCompanyNames,
      };
    });

    res.json({
      items,
      total,
      page,
      pageSize,
      disclaimer: 'Listed contacts are NEXL calendar associations only and must NOT be treated as confirmed attendees.',
    });
  });

  app.get('/api/nexl/projects', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_PROJECT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL projects.' });
    }
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const arrays = getNexlCollectionArrays();
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const items = arrays.projects
      .filter((p) => !q || p.title.toLowerCase().includes(q) || (p.workspaceTypeLabel ?? '').toLowerCase().includes(q))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .map((p) => ({
        ...p,
        createdByEmail: canViewEmails ? p.createdByEmail : null,
      }));

    res.json({
      items,
      total: items.length,
      emailsVisible: canViewEmails,
      note: 'A null primaryOwner does not indicate the project is unowned; createdBy is preserved separately.',
    });
  });

  app.get('/api/nexl/export', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, NEXL_EXPORT_ROLES)) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'NexlExport',
        objectId: String(req.query.dataset ?? 'unknown'),
        reason: 'Role not permitted to export NEXL datasets.',
      });
      return res.status(403).json({ error: 'Export not permitted for your role.' });
    }
    const dataset = String(req.query.dataset ?? 'opportunities').toLowerCase();
    const isWalled = buildWalledMatcher(user, state);
    const canViewFees = userHasAnyRole(user, NEXL_FEE_ROLES);
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const arrays = getNexlCollectionArrays();
    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));

    let rows: Array<Record<string, unknown>> = [];
    if (dataset === 'opportunities') {
      rows = arrays.opportunities
        .filter((o) => !isWalled(o.companyName, o.companyDomain))
        .map((o) => ({
          TrackingNumber: safeSpreadsheetCell(o.trackingNumber),
          Title: safeSpreadsheetCell(o.title),
          Company: safeSpreadsheetCell(o.companyName),
          Currency: safeSpreadsheetCell(o.currencyCode),
          ProposedFee: canViewFees
            ? safeSpreadsheetCell(centsToDecimalString(o.proposedFeeCents, o.currencyExponent ?? 2) ?? '')
            : 'Restricted',
          Status: safeSpreadsheetCell(o.statusName),
          Outcome: safeSpreadsheetCell(o.statusOutcome),
          AssignedTo: safeSpreadsheetCell(o.assignedToName),
          UpdatedAtUTC: safeSpreadsheetCell(o.updatedAt),
        }));
    } else if (dataset === 'companies') {
      rows = arrays.companies
        .filter((c) => !isWalled(c.name, c.domain))
        .map((c) => ({
          Name: safeSpreadsheetCell(c.name),
          Domain: safeSpreadsheetCell(c.domain),
          OpenOpportunities: c.openOpportunityCount ?? '',
          Employees: c.numberOfEmployees ?? '',
          Website: safeSpreadsheetCell(c.website),
        }));
    } else if (dataset === 'contacts') {
      rows = arrays.contacts
        .filter((c) => !c.companyNames.some((cn) => isWalled(cn, null)) && !c.companyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null)))
        .map((c) => ({
          DisplayName: safeSpreadsheetCell(c.displayName),
          Email: canViewEmails ? safeSpreadsheetCell(c.primaryEmail) : 'Restricted',
          JobTitle: safeSpreadsheetCell(c.jobTitle),
          Department: safeSpreadsheetCell(c.department),
          Office: safeSpreadsheetCell(c.office),
          KeyContact: c.isKeyContact ? 'Yes' : 'No',
          Archived: c.isArchived ? 'Yes' : 'No',
          Companies: safeSpreadsheetCell(c.companyNames.join('; ')),
        }));
    } else if (dataset === 'activities') {
      rows = arrays.activities
        .filter((a) => !a.involvedCompanyNames.some((cn) => isWalled(cn, null)) && !a.involvedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null)))
        .map((a) => ({
          Title: safeSpreadsheetCell(a.activityTitle),
          Category: safeSpreadsheetCell(a.category),
          InteractionOnUTC: safeSpreadsheetCell(a.interactionOn),
          Companies: safeSpreadsheetCell(a.involvedCompanyNames.join('; ')),
          ContactsCount: a.contactsInvolvedCount,
          DataQualityFlags: safeSpreadsheetCell(a.dataQualityFlags.join('; ')),
        }));
    } else if (dataset === 'meetings') {
      rows = arrays.meetings
        .filter((m) => !m.associatedCompanyNames.some((cn) => isWalled(cn, null)) && !m.associatedCompanyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null)))
        .map((m) => ({
          Title: safeSpreadsheetCell(m.displayTitle || m.title),
          StartTimeUTC: safeSpreadsheetCell(m.startTime),
          EndTimeUTC: safeSpreadsheetCell(m.endTime),
          Cancelled: m.isCancelled ? 'Yes' : 'No',
          Organizer: safeSpreadsheetCell(m.organizerName),
          AssociatedContactsCount_NotAttendees: m.associatedContactsCount,
          AssociatedCompanies: safeSpreadsheetCell(m.associatedCompanyNames.join('; ')),
        }));
    } else if (dataset === 'projects') {
      rows = arrays.projects.map((p) => ({
        Title: safeSpreadsheetCell(p.title),
        WorkspaceType: safeSpreadsheetCell(p.workspaceTypeLabel),
        PrimaryOwner: safeSpreadsheetCell(p.primaryOwnerName ?? 'Not set in API'),
        CreatedBy: safeSpreadsheetCell(p.createdByName),
        TeamMembersCount: p.teamMembersCount ?? '',
        FirmWide: p.firmWide ? 'Yes' : 'No',
        ApiEnabled: p.apiEnabled ? 'Yes' : 'No',
      }));
    } else {
      return res.status(400).json({ error: 'Invalid export dataset.' });
    }

    await recordAudit(req, user, {
      action: 'NEXL_DATASET_EXPORTED',
      objectType: 'NexlExport',
      objectId: dataset,
      afterValue: `rows=${rows.length} wallFiltered=true`,
      reason: 'Controlled Ethical Wall-filtered NEXL XLSX export.',
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, dataset.slice(0, 31));
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="nexl-${dataset}-${stamp}.xlsx"`);
    res.send(buf);
  });
}
