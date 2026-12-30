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
import { loadLocalBusinessIntel } from './elite3eBusinessIntelligence.ts';
import { getListingStoreSnapshot, resolveClientStatusLabel } from './elite3eListingStore.ts';
import { loadLocalElite3ECatalog } from './elite3eLocalStore.ts';
import { isUserWalledOut } from './engine.ts';
import {
  fetchNexlEntityDetail,
  fetchNexlWhoKnows,
  getCachedContactTypeFields,
  testNexlConnection,
  type NexlWhoKnowsCategory,
} from './nexlConnector.ts';
import {
  countNexlWhoKnowsPg,
  loadNexlDetailEnrichmentPg,
  loadNexlWhoKnowsPg,
  replaceNexlWhoKnowsForTargetPg,
  type NexlDetailEntityType,
  type NexlWhoKnowsDbRow,
} from './nexlPgSync.ts';
import {
  buildNexlRelationshipIndex,
  centsToDecimalString,
  getNexlCollectionArrays,
  getNexlSyncSnapshot,
  persistNexlEntityDetailUpdate,
  requestCancelNexlSync,
  runNexlWhoKnowsProbe,
  setNexlWhoKnowsRowCount,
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

interface CrossSystemClientRecord {
  clientIndex: number | null;
  clientNumber: string;
  displayName: string;
  openDate: string | null;
  office: string | null;
  partner: string | null;
  status: string | null;
}

interface CrossSystemMatterRecord {
  matterNumber: string;
  title: string;
  practice: string | null;
  office: string | null;
  openDate: string | null;
  partner: string | null;
  status: string | null;
}

function pickRawStr(raw: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!raw) return null;
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      const nested = obj.Description ?? obj.Name ?? obj.DisplayName ?? obj.Code;
      if (typeof nested === 'string' && nested.trim()) return nested.trim();
    }
  }
  return null;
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

  const officeByCode = new Map<string, string>();
  const practiceByCode = new Map<string, string>();
  const tkById = new Map<string, string>();
  let catalogSnapshot: ReturnType<typeof loadLocalElite3ECatalog> | null = null;
  try {
    catalogSnapshot = loadLocalElite3ECatalog();
    for (const o of catalogSnapshot?.catalog?.offices ?? []) {
      if (o.officeCode && o.officeName) officeByCode.set(o.officeCode.toLowerCase(), o.officeName);
    }
    for (const pr of catalogSnapshot?.catalog?.practices ?? []) {
      if (pr.practiceCode && pr.practiceName) practiceByCode.set(pr.practiceCode.toLowerCase(), pr.practiceName);
    }
    for (const tk of catalogSnapshot?.catalog?.timekeepers ?? []) {
      if (tk.timekeeperId && tk.displayName) {
        tkById.set(tk.timekeeperId.toLowerCase(), tk.displayName);
        const stripped = tk.timekeeperId.replace(/^0+/, '').toLowerCase();
        if (stripped) tkById.set(stripped, tk.displayName);
      }
    }
  } catch {
    // Catalog snapshot unavailable
  }

  const clientByNormName = new Map<string, CrossSystemClientRecord>();
  const clientByNumber = new Map<string, CrossSystemClientRecord>();
  const registerClient = (rec: CrossSystemClientRecord) => {
    const numKey = rec.clientNumber.trim().toLowerCase();
    if (numKey) {
      const prev = clientByNumber.get(numKey);
      if (prev) {
        if (prev.clientIndex === null && rec.clientIndex !== null) prev.clientIndex = rec.clientIndex;
        if (!prev.openDate && rec.openDate) prev.openDate = rec.openDate;
        if (!prev.office && rec.office) prev.office = rec.office;
        if ((!prev.partner || prev.partner === 'Unassigned') && rec.partner && rec.partner !== 'Unassigned') {
          prev.partner = rec.partner;
        }
        if (!prev.status && rec.status) prev.status = rec.status;
      } else {
        clientByNumber.set(numKey, rec);
      }
    }
    const n = normName(rec.displayName);
    if (n.length >= 4 && !clientByNormName.has(n)) {
      clientByNormName.set(n, clientByNumber.get(numKey) ?? rec);
    }
  };

  try {
    const listing = getListingStoreSnapshot();
    for (const c of listing.clients ?? []) {
      const rawOffice = pickRawStr(c.raw_json, ['OfficeRel', 'OfficeDescription', 'OfficeName', 'Office', 'PrimaryOffice']);
      const office = rawOffice ? officeByCode.get(rawOffice.toLowerCase()) ?? rawOffice : null;
      const partner = c.partner_name && c.partner_name !== 'Unassigned' ? c.partner_name : null;
      registerClient({
        clientIndex: Number.isFinite(c.client_index) ? c.client_index : null,
        clientNumber: String(c.number ?? '').trim(),
        displayName: c.display_name || String(c.number ?? '').trim(),
        openDate: c.open_date || pickRawStr(c.raw_json, ['OpenDate', 'DateOpened', 'CDate']) || null,
        office,
        partner,
        status: resolveClientStatusLabel(c.raw_json, c.cli_status_type, c.is_active),
      });
    }
  } catch {
    // Listing snapshot unavailable/encrypted in non-server shell
  }

  for (const c of catalogSnapshot?.catalog?.clients ?? []) {
    const office = c.primaryOfficeCode
      ? officeByCode.get(c.primaryOfficeCode.toLowerCase()) ?? c.primaryOfficeCode
      : null;
    const tkKey = (c.responsibleTimekeeperId ?? '').trim().toLowerCase();
    const partner =
      (tkKey ? tkById.get(tkKey) ?? tkById.get(tkKey.replace(/^0+/, '')) : null) ||
      (c.responsibleTimekeeperId ? `#${c.responsibleTimekeeperId}` : null);
    registerClient({
      clientIndex: null,
      clientNumber: String(c.clientNumber ?? '').trim(),
      displayName: c.nameEn || String(c.clientNumber ?? '').trim(),
      openDate: c.openDate ? String(c.openDate).slice(0, 10) : null,
      office,
      partner,
      status: c.status || null,
    });
  }

  const getMattersForClient = (client: CrossSystemClientRecord | null): CrossSystemMatterRecord[] => {
    if (!client) return [];
    const out: CrossSystemMatterRecord[] = [];
    const seen = new Set<string>();
    const targetNum = client.clientNumber.trim().toLowerCase();
    const targetNumStripped = targetNum.replace(/^0+/, '');

    for (const m of catalogSnapshot?.catalog?.matters ?? []) {
      const mCli = String(m.clientNumber ?? '').trim().toLowerCase();
      if (!mCli) continue;
      const matches = mCli === targetNum || (targetNumStripped && mCli.replace(/^0+/, '') === targetNumStripped);
      if (!matches) continue;
      const key = String(m.matterNumber ?? '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        matterNumber: String(m.matterNumber ?? '').trim(),
        title: m.title || String(m.matterNumber ?? '').trim(),
        practice: m.practiceCode
          ? practiceByCode.get(m.practiceCode.toLowerCase()) ?? m.practiceCode
          : null,
        office: m.officeCode
          ? officeByCode.get(m.officeCode.toLowerCase()) ?? m.officeCode
          : client.office,
        openDate: m.openDate ? String(m.openDate).slice(0, 10) : null,
        partner: client.partner,
        status: m.status || null,
      });
    }

    if (client.clientIndex !== null) {
      try {
        const bi = loadLocalBusinessIntel();
        for (const m of bi.matters ?? []) {
          if (m.clientIndex !== client.clientIndex) continue;
          const mNo = String(m.matterNumber ?? m.mattIndex).trim();
          const key = mNo.toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({
            matterNumber: mNo,
            title: m.displayName || mNo,
            practice: null,
            office: client.office,
            openDate: m.e3ChangedAt ? String(m.e3ChangedAt).slice(0, 10) : null,
            partner: client.partner,
            status: m.isOpen === true ? 'Open' : m.isOpen === false ? 'Closed' : null,
          });
        }
      } catch {
        // Business intel snapshot unavailable
      }
    }

    return out.sort((a, b) => {
      const da = a.openDate ?? '';
      const db = b.openDate ?? '';
      if (da !== db) return db.localeCompare(da);
      return a.matterNumber.localeCompare(b.matterNumber);
    });
  };

  return { partyByNormName, partyByDomain, clientByNormName, getMattersForClient };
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

      const code = o.currencyCode?.trim() ? o.currencyCode.trim().toUpperCase() : 'No Currency';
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
        whoKnows: snap.counts.whoKnows ?? 0,
      },
      relationshipsSummary: {
        totalConnections: allRel.length,
        apiRecordsCount: arrays.relationshipPartners.length,
        top: topRelationships,
        disclaimer:
          arrays.relationshipPartners.length > 0
            ? 'Combines synced NEXL companyRelationshipPartners data with meetings, activities, and opportunities.'
            : 'Shows meetings, activities, and opportunities now. Click any company or contact for live Who Knows connections, or run Sync All Collections to populate relationship partners.',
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
        'Meeting linked contacts represent calendar associations only - never confirmed attendance.',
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
        'Use Who Knows lookup inside Company/Contact overlays for email-level relationship intelligence (connectionCategory required).',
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
      new Set(arrays.opportunities.map((o) => (o.currencyCode?.trim() ? o.currencyCode.trim().toUpperCase() : 'No Currency')))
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
        const oppCurr = o.currencyCode?.trim() ? o.currencyCode.trim().toUpperCase() : 'NO CURRENCY';
        if (currencyFilter) {
          const normFilter = currencyFilter === 'UNKNOWN' ? 'NO CURRENCY' : currencyFilter;
          if (oppCurr !== normFilter) return false;
        }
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
          companyName: 'Active Ethical Wall - Contact Conflicts Counsel',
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
        companyId: o.companyId,
        companyName: o.companyName,
        companyDomain: o.companyDomain,
        assignedToName: o.assignedToName,
        assignedToTitle: o.assignedToTitle,
        currencyCode: o.currencyCode,
        proposedFeeDisplay: canViewFees
          ? dec && o.currencyCode
            ? `${o.currencyCode} ${dec}`
            : o.proposedFeeFormatted || '-'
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
    const contactTypeFilter = String(req.query.contactType ?? '').trim();
    const contactTypeFilterLower = contactTypeFilter.toLowerCase();
    const { page, pageSize } = parsePaging(req);

    const arrays = getNexlCollectionArrays();
    const companyDomainById = new Map<string, string | null>(arrays.companies.map((co) => [co.id, co.domain]));
    const isContactWalled = (c: (typeof arrays.contacts)[number]) =>
      c.companyNames.some((cn) => isWalled(cn, null)) ||
      c.companyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null));

    const typeCountMap = new Map<string, number>();
    let untypedCount = 0;
    let archivedCount = 0;
    for (const c of arrays.contacts) {
      if (isContactWalled(c)) continue;
      if (c.isArchived) archivedCount++;
      if (!includeArchived && c.isArchived) continue;
      const types = c.contactTypes ?? [];
      if (types.length === 0) untypedCount++;
      for (const t of types) {
        typeCountMap.set(t, (typeCountMap.get(t) ?? 0) + 1);
      }
    }
    const contactTypeFacets = Array.from(typeCountMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

    const filtered = arrays.contacts.filter((c) => {
      const walled = isContactWalled(c);
      if (walled && (q || contactTypeFilter)) return false;
      if (keyOnly && !c.isKeyContact) return false;
      if (!includeArchived && c.isArchived) return false;
      const types = c.contactTypes ?? [];
      if (contactTypeFilter) {
        if (contactTypeFilter === '__untyped__') {
          if (types.length > 0) return false;
        } else if (contactTypeFilter === '__archived__') {
          if (!c.isArchived) return false;
        } else if (!types.some((t) => t.toLowerCase() === contactTypeFilterLower)) {
          return false;
        }
      }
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
        ...types,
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
          companyNames: ['Restricted - Contact Conflicts Counsel'],
          contactTypes: [],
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
        contactTypes: c.contactTypes ?? [],
        isKeyContact: c.isKeyContact,
        isArchived: c.isArchived,
        createdAt: c.sourceCreatedAt,
      };
    });

    res.json({
      items,
      total,
      page,
      pageSize,
      emailsVisible: canViewEmails,
      contactTypeFacets,
      untypedCount,
      archivedCount,
      contactTypeFields: getCachedContactTypeFields(),
    });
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
          involvedCompanyNames: ['Restricted - Contact Conflicts Counsel'],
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
          associatedCompanyNames: ['Restricted - Contact Conflicts Counsel'],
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
        organizerName: m.organizerName || m.organizerEmail || '-',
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

  // ---------------------------------------------------------------------------
  // Entity Detail Overlay Endpoints (PostgreSQL-Backed + Cross-Linked + Optional Live Refresh)
  // ---------------------------------------------------------------------------
  const DETAIL_ENTITIES: NexlDetailEntityType[] = [
    'company',
    'contact',
    'opportunity',
    'project',
    'activity',
    'meeting',
  ];

  const sanitizeEnrichedFields = (
    raw: Record<string, unknown> | null | undefined,
    canViewFees: boolean,
    canViewEmails: boolean
  ): Record<string, string | number | boolean> => {
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (/sourceeventreference|password|secret|token|apikey|authorization|privatekey/i.test(k)) continue;
      if (!canViewEmails && /email/i.test(k)) continue;
      if (!canViewFees && /fee|amount|cents|revenue|price|value/i.test(k)) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[k] = v;
      }
    }
    return out;
  };

  const resolveDetailPayload = async (
    user: UserPersona,
    entity: NexlDetailEntityType,
    rawId: string
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const roleMap: Record<NexlDetailEntityType, Role[]> = {
      company: NEXL_COMPANY_CONTACT_ROLES,
      contact: NEXL_COMPANY_CONTACT_ROLES,
      opportunity: NEXL_OPP_LIST_ROLES,
      project: NEXL_PROJECT_ROLES,
      activity: NEXL_ACTIVITY_MEETING_ROLES,
      meeting: NEXL_ACTIVITY_MEETING_ROLES,
    };
    if (!userHasAnyRole(user, roleMap[entity])) {
      return { status: 403, body: { error: `Access denied to NEXL ${entity} details.` } };
    }

    const id = decodeURIComponent(rawId).trim();
    if (!id) return { status: 400, body: { error: 'Missing record ID.' } };

    const canViewFees = userHasAnyRole(user, NEXL_FEE_ROLES);
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const canViewOpps = userHasAnyRole(user, NEXL_OPP_LIST_ROLES);
    const canViewActivitiesMeetings = userHasAnyRole(user, NEXL_ACTIVITY_MEETING_ROLES);
    const isWalled = buildWalledMatcher(user, state);
    const arrays = getNexlCollectionArrays();
    const cross = buildCrossSystemIndex(state);
    const companyById = new Map(arrays.companies.map((c) => [c.id, c]));
    const companyByNormName = new Map(
      arrays.companies.filter((c) => normName(c.name)).map((c) => [normName(c.name), c])
    );
    const employeeById = new Map(arrays.employees.map((e) => [e.id, e]));
    const employeeByEmail = new Map(
      arrays.employees.filter((e) => e.email).map((e) => [e.email!.toLowerCase(), e])
    );

    const resolveCompanyRef = (cid?: string | null, cname?: string | null) => {
      const byId = cid ? companyById.get(cid) : undefined;
      if (byId) return byId;
      const nn = normName(cname);
      return nn ? companyByNormName.get(nn) : undefined;
    };

    const matchesCompany = (
      targetId: string,
      targetNormName: string,
      ids: string[],
      names: string[]
    ): boolean => {
      if (ids.includes(targetId)) return true;
      if (targetNormName && targetNormName.length >= 3) {
        return names.some((n) => normName(n) === targetNormName);
      }
      return false;
    };

    const pool = getActiveDbPool();
    let enrichment: { enrichedAt: string | null; sourceQuery: string | null; fields: Record<string, unknown> } | null =
      null;
    if (pool) {
      try {
        enrichment = await loadNexlDetailEnrichmentPg(pool, entity, id);
      } catch {
        enrichment = null;
      }
    }

    const dbSource = pool ? 'postgresql' : 'memory';

    const formatOppSummary = (o: (typeof arrays.opportunities)[number]) => {
      const exp = typeof o.currencyExponent === 'number' ? o.currencyExponent : 2;
      const dec = centsToDecimalString(o.proposedFeeCents, exp);
      return {
        id: o.id,
        trackingNumber: o.trackingNumber,
        title: o.title || 'Untitled Opportunity',
        companyId: o.companyId,
        companyName: o.companyName,
        statusName: o.statusName,
        statusOutcome: o.statusOutcome,
        currencyCode: o.currencyCode || 'No Currency',
        proposedFeeDisplay: canViewFees
          ? dec && o.currencyCode
            ? `${o.currencyCode} ${dec}`
            : o.proposedFeeFormatted || '-'
          : 'Restricted',
        assignedToName: o.assignedToName,
        updatedAt: o.updatedAt || o.date,
      };
    };

    const formatContactSummary = (c: (typeof arrays.contacts)[number]) => ({
      id: c.id,
      displayName: c.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed Contact',
      jobTitle: c.jobTitle,
      department: c.department,
      office: c.office,
      primaryEmail: canViewEmails ? c.primaryEmail : null,
      isKeyContact: c.isKeyContact,
      isArchived: c.isArchived,
      companyNames: c.companyNames,
    });

    const formatActivitySummary = (a: (typeof arrays.activities)[number]) => ({
      id: a.id,
      activityTitle: a.activityTitle || 'Untitled Activity',
      category: a.category,
      interactionOn: a.interactionOn,
      contactsInvolvedCount: a.contactsInvolvedCount,
      dataQualityFlags: a.dataQualityFlags,
    });

    const formatMeetingSummary = (m: (typeof arrays.meetings)[number]) => ({
      id: m.id,
      title: m.displayTitle || m.title || 'Untitled Meeting',
      startTime: m.startTime,
      endTime: m.endTime,
      isCancelled: m.isCancelled,
      organizerName: m.organizerName || (canViewEmails ? m.organizerEmail : null) || '-',
      associatedContactsCount: m.associatedContactsCount,
    });

    const formatEmployee = (emp?: (typeof arrays.employees)[number] | null, fallbackName?: string | null, fallbackEmail?: string | null, fallbackTitle?: string | null) => {
      if (!emp && !fallbackName && !fallbackEmail) return null;
      return {
        id: emp?.id ?? null,
        displayName: emp?.displayName || [emp?.firstName, emp?.lastName].filter(Boolean).join(' ') || fallbackName || '-',
        email: canViewEmails ? emp?.email || fallbackEmail || null : null,
        jobTitle: emp?.jobTitle || fallbackTitle || null,
        departmentName: emp?.departmentName || null,
        officeName: emp?.officeName || null,
      };
    };

    const walledResponse = () => ({
      status: 403,
      body: {
        masked: true,
        error: 'Active Ethical Wall - Contact Conflicts Counsel to review this restricted record.',
      },
    });

    if (entity === 'company') {
      const c =
        companyById.get(id) ??
        arrays.companies.find((co) => normName(co.name) && normName(co.name) === normName(id));
      if (!c) return { status: 404, body: { error: 'Company not found in synced NEXL tables.' } };
      if (isWalled(c.name, c.domain)) return walledResponse();

      const cNorm = normName(c.name);
      const opps = canViewOpps
        ? arrays.opportunities
            .filter(
              (o) =>
                !isWalled(o.companyName, o.companyDomain) &&
                (o.companyId === c.id || (cNorm.length >= 3 && normName(o.companyName) === cNorm))
            )
            .sort((a, b) => (b.updatedAt || b.date || '').localeCompare(a.updatedAt || a.date || ''))
        : [];
      const contacts = arrays.contacts
        .filter(
          (ct) =>
            matchesCompany(c.id, cNorm, ct.companyIds, ct.companyNames) &&
            !ct.companyNames.some((cn) => isWalled(cn, null))
        )
        .sort((a, b) => Number(b.isKeyContact) - Number(a.isKeyContact) || (a.displayName || '').localeCompare(b.displayName || ''));
      const activities = canViewActivitiesMeetings
        ? arrays.activities
            .filter(
              (a) =>
                matchesCompany(c.id, cNorm, a.involvedCompanyIds, a.involvedCompanyNames) &&
                !a.involvedCompanyNames.some((cn) => isWalled(cn, null))
            )
            .sort((a, b) => (b.interactionOn || '').localeCompare(a.interactionOn || ''))
        : [];
      const meetings = canViewActivitiesMeetings
        ? arrays.meetings
            .filter(
              (m) =>
                matchesCompany(c.id, cNorm, m.associatedCompanyIds, m.associatedCompanyNames) &&
                !m.associatedCompanyNames.some((cn) => isWalled(cn, null))
            )
            .sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''))
        : [];

      const relIndex = buildNexlRelationshipIndex()
        .filter(
          (r) =>
            !isWalled(r.companyName, r.companyDomain) &&
            (r.companyId === c.id || (cNorm.length >= 3 && normName(r.companyName) === cNorm))
        )
        .slice(0, 20)
        .map((r) => ({
          ...r,
          employeeEmail: canViewEmails ? r.employeeEmail : null,
        }));

      const d = normDomain(c.domain || c.website);
      const partyMatch =
        (d ? cross.partyByDomain.get(d) : undefined) ?? (cNorm ? cross.partyByNormName.get(cNorm) : undefined) ?? null;
      const rawClientMatch = cNorm ? cross.clientByNormName.get(cNorm) ?? null : null;
      const clientIsWalled = rawClientMatch
        ? state.requests.some(
            (reqItem) =>
              reqItem.threeEClientNumber &&
              reqItem.threeEClientNumber.toLowerCase() === rawClientMatch.clientNumber.toLowerCase() &&
              isUserWalledOut(user, reqItem, state.ethicalWalls, state.breakGlassRequests)
          )
        : false;
      const clientMatch = clientIsWalled ? null : rawClientMatch;

      const relatedIntakes = state.requests
        .filter((reqItem) => {
          if (isUserWalledOut(user, reqItem, state.ethicalWalls, state.breakGlassRequests)) return false;
          if (clientMatch && reqItem.threeEClientNumber && reqItem.threeEClientNumber === clientMatch.clientNumber) {
            return true;
          }
          if (partyMatch && (reqItem.parties ?? []).some((pt) => pt.partyId === partyMatch.id)) return true;
          if (cNorm.length >= 5 && normName(reqItem.title).includes(cNorm)) return true;
          return false;
        })
        .slice(0, 10)
        .map((reqItem) => ({
          id: reqItem.id,
          referenceNumber: reqItem.referenceNumber || reqItem.id,
          title: reqItem.title,
          status: reqItem.state,
          updatedAt: reqItem.updatedAt,
        }));

      return {
        status: 200,
        body: {
          entity,
          id: c.id,
          title: c.name,
          subtitle: c.domain || c.website || 'Company',
          masked: false,
          dbSource,
          permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
          record: {
            id: c.id,
            name: c.name,
            domain: c.domain,
            website: c.website,
            description: c.description,
            numberOfEmployees: c.numberOfEmployees,
            openOpportunityCount: c.openOpportunityCount,
            linkedinUrl: c.linkedinUrl,
            lastSeenAt: c.lastSeenAt,
          },
          pipelineByCurrency: canViewFees ? sumCentsByCurrency(opps) : [],
          enriched: {
            enrichedAt: enrichment?.enrichedAt ?? null,
            sourceQuery: enrichment?.sourceQuery ?? null,
            fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
          },
          related: {
            opportunities: opps.slice(0, 25).map(formatOppSummary),
            opportunitiesTotal: opps.length,
            contacts: contacts.slice(0, 25).map(formatContactSummary),
            contactsTotal: contacts.length,
            activities: activities.slice(0, 20).map(formatActivitySummary),
            activitiesTotal: activities.length,
            meetings: meetings.slice(0, 20).map(formatMeetingSummary),
            meetingsTotal: meetings.length,
            relationships: relIndex,
            suggestedPartyLink: partyMatch,
            suggestedThreeEClient: clientMatch
              ? {
                  clientNumber: clientMatch.clientNumber,
                  name: clientMatch.displayName,
                  openDate: clientMatch.openDate,
                  office: clientMatch.office,
                  partner: clientMatch.partner,
                  status: clientMatch.status,
                }
              : null,
            suggestedThreeEMatters: clientMatch ? cross.getMattersForClient(clientMatch) : [],
            relatedIntakes,
          },
        },
      };
    }

    if (entity === 'contact') {
      const ct = arrays.contacts.find((x) => x.id === id);
      if (!ct) return { status: 404, body: { error: 'Contact not found in synced NEXL tables.' } };
      const walled =
        ct.companyNames.some((cn) => isWalled(cn, null)) ||
        ct.companyIds.some((cid) => isWalled(null, companyById.get(cid)?.domain ?? null));
      if (walled) return walledResponse();

      const linkedCompanies = Array.from(
        new Map(
          [
            ...ct.companyIds.map((cid) => companyById.get(cid)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
            ...ct.companyNames.map((cn) => resolveCompanyRef(null, cn)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
          ].map((co) => [co.id, co])
        ).values()
      )
        .filter((co) => !isWalled(co.name, co.domain))
        .map((co) => ({
          id: co.id,
          name: co.name,
          domain: co.domain,
          openOpportunityCount: co.openOpportunityCount,
        }));

      const ctNameNorm = normName(ct.displayName || `${ct.firstName ?? ''} ${ct.lastName ?? ''}`);
      const activities = canViewActivitiesMeetings
        ? arrays.activities
            .filter(
              (a) =>
                !a.involvedCompanyNames.some((cn) => isWalled(cn, null)) &&
                ((ctNameNorm.length >= 4 && a.contactsInvolvedNames.some((n) => normName(n) === ctNameNorm)) ||
                  (ct.primaryEmail && a.contactsInvolvedNames.some((n) => n.toLowerCase() === ct.primaryEmail!.toLowerCase())))
            )
            .sort((a, b) => (b.interactionOn || '').localeCompare(a.interactionOn || ''))
        : [];
      const meetings = canViewActivitiesMeetings
        ? arrays.meetings
            .filter(
              (m) =>
                !m.associatedCompanyNames.some((cn) => isWalled(cn, null)) &&
                ((ctNameNorm.length >= 4 && m.associatedContactNames.some((n) => normName(n) === ctNameNorm)) ||
                  (ct.primaryEmail && m.associatedContactNames.some((n) => n.toLowerCase() === ct.primaryEmail!.toLowerCase())))
            )
            .sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''))
        : [];

      const companyIdSet = new Set(linkedCompanies.map((lc) => lc.id));
      const companyNormSet = new Set(linkedCompanies.map((lc) => normName(lc.name)));
      const relationships = buildNexlRelationshipIndex()
        .filter(
          (r) =>
            !isWalled(r.companyName, r.companyDomain) &&
            ((r.companyId && companyIdSet.has(r.companyId)) || companyNormSet.has(normName(r.companyName)))
        )
        .slice(0, 15)
        .map((r) => ({ ...r, employeeEmail: canViewEmails ? r.employeeEmail : null }));

      const displayName = ct.displayName || [ct.firstName, ct.lastName].filter(Boolean).join(' ') || 'Unnamed Contact';
      return {
        status: 200,
        body: {
          entity,
          id: ct.id,
          title: displayName,
          subtitle: [ct.jobTitle, ct.department, ct.office].filter(Boolean).join(' · ') || 'Contact',
          masked: false,
          dbSource,
          permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
          record: {
            id: ct.id,
            personId: ct.personId,
            displayName,
            firstName: ct.firstName,
            lastName: ct.lastName,
            primaryEmail: canViewEmails ? ct.primaryEmail : null,
            jobTitle: ct.jobTitle,
            department: ct.department,
            office: ct.office,
            linkedinUrl: ct.linkedinUrl,
            isKeyContact: ct.isKeyContact,
            isArchived: ct.isArchived,
            companyNames: ct.companyNames,
            sourceCreatedAt: ct.sourceCreatedAt,
            lastSeenAt: ct.lastSeenAt,
          },
          enriched: {
            enrichedAt: enrichment?.enrichedAt ?? null,
            sourceQuery: enrichment?.sourceQuery ?? null,
            fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
          },
          related: {
            companies: linkedCompanies,
            activities: activities.slice(0, 20).map(formatActivitySummary),
            activitiesTotal: activities.length,
            meetings: meetings.slice(0, 20).map(formatMeetingSummary),
            meetingsTotal: meetings.length,
            relationships,
          },
        },
      };
    }

    if (entity === 'opportunity') {
      const o = arrays.opportunities.find((x) => x.id === id);
      if (!o) return { status: 404, body: { error: 'Opportunity not found in synced NEXL tables.' } };
      if (isWalled(o.companyName, o.companyDomain)) return walledResponse();

      const comp = resolveCompanyRef(o.companyId, o.companyName);
      const cNorm = normName(comp?.name || o.companyName);
      const emp =
        (o.assignedToId ? employeeById.get(o.assignedToId) : undefined) ??
        (o.assignedToEmail ? employeeByEmail.get(o.assignedToEmail.toLowerCase()) : undefined) ??
        null;

      const siblingOpps = comp || cNorm.length >= 3
        ? arrays.opportunities
            .filter(
              (x) =>
                x.id !== o.id &&
                !isWalled(x.companyName, x.companyDomain) &&
                ((comp && x.companyId === comp.id) || (cNorm.length >= 3 && normName(x.companyName) === cNorm))
            )
            .sort((a, b) => (b.updatedAt || b.date || '').localeCompare(a.updatedAt || a.date || ''))
        : [];
      const companyContacts = comp || cNorm.length >= 3
        ? arrays.contacts.filter(
            (ct) =>
              !ct.companyNames.some((cn) => isWalled(cn, null)) &&
              matchesCompany(comp?.id || '', cNorm, ct.companyIds, ct.companyNames)
          )
        : [];
      const companyActivities = canViewActivitiesMeetings && (comp || cNorm.length >= 3)
        ? arrays.activities
            .filter(
              (a) =>
                !a.involvedCompanyNames.some((cn) => isWalled(cn, null)) &&
                matchesCompany(comp?.id || '', cNorm, a.involvedCompanyIds, a.involvedCompanyNames)
            )
            .sort((a, b) => (b.interactionOn || '').localeCompare(a.interactionOn || ''))
        : [];
      const companyMeetings = canViewActivitiesMeetings && (comp || cNorm.length >= 3)
        ? arrays.meetings
            .filter(
              (m) =>
                !m.associatedCompanyNames.some((cn) => isWalled(cn, null)) &&
                matchesCompany(comp?.id || '', cNorm, m.associatedCompanyIds, m.associatedCompanyNames)
            )
            .sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''))
        : [];

      const exp = typeof o.currencyExponent === 'number' ? o.currencyExponent : 2;
      const dec = centsToDecimalString(o.proposedFeeCents, exp);

      return {
        status: 200,
        body: {
          entity,
          id: o.id,
          title: o.title || 'Untitled Opportunity',
          subtitle: [o.trackingNumber ? `#${o.trackingNumber}` : null, o.companyName].filter(Boolean).join(' · ') || 'Opportunity',
          masked: false,
          dbSource,
          permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
          record: {
            id: o.id,
            trackingNumber: o.trackingNumber,
            title: o.title,
            date: o.date,
            createdAt: o.createdAt,
            updatedAt: o.updatedAt,
            companyId: comp?.id ?? o.companyId,
            companyName: o.companyName,
            companyDomain: o.companyDomain,
            assignedToId: o.assignedToId,
            assignedToName: o.assignedToName,
            assignedToEmail: canViewEmails ? o.assignedToEmail : null,
            assignedToTitle: o.assignedToTitle || emp?.jobTitle || null,
            currencyCode: o.currencyCode || 'No Currency',
            currencyName: o.currencyName,
            proposedFeeDisplay: canViewFees
              ? dec && o.currencyCode
                ? `${o.currencyCode} ${dec}`
                : o.proposedFeeFormatted || '-'
              : 'Restricted',
            statusName: o.statusName || 'Unspecified',
            statusOutcome: o.statusOutcome || 'unspecified',
            statusPosition: o.statusPosition,
            statusStarting: o.statusStarting,
            lastSeenAt: o.lastSeenAt,
          },
          enriched: {
            enrichedAt: enrichment?.enrichedAt ?? null,
            sourceQuery: enrichment?.sourceQuery ?? null,
            fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
          },
          related: {
            companies: comp
              ? [{ id: comp.id, name: comp.name, domain: comp.domain, openOpportunityCount: comp.openOpportunityCount }]
              : [],
            assignedEmployee: formatEmployee(emp, o.assignedToName, o.assignedToEmail, o.assignedToTitle),
            opportunities: siblingOpps.slice(0, 15).map(formatOppSummary),
            opportunitiesTotal: siblingOpps.length,
            contacts: companyContacts.slice(0, 15).map(formatContactSummary),
            contactsTotal: companyContacts.length,
            activities: companyActivities.slice(0, 10).map(formatActivitySummary),
            activitiesTotal: companyActivities.length,
            meetings: companyMeetings.slice(0, 10).map(formatMeetingSummary),
            meetingsTotal: companyMeetings.length,
          },
        },
      };
    }

    if (entity === 'project') {
      const pr = arrays.projects.find((x) => x.id === id);
      if (!pr) return { status: 404, body: { error: 'Project not found in synced NEXL tables.' } };

      const creator =
        (pr.createdById ? employeeById.get(pr.createdById) : undefined) ??
        (pr.createdByEmail ? employeeByEmail.get(pr.createdByEmail.toLowerCase()) : undefined) ??
        null;
      const owner = pr.primaryOwnerId ? employeeById.get(pr.primaryOwnerId) : null;
      const pNorm = normName(pr.title);
      const relatedActivities = canViewActivitiesMeetings && pNorm.length >= 5
        ? arrays.activities
            .filter(
              (a) =>
                !a.involvedCompanyNames.some((cn) => isWalled(cn, null)) &&
                normName(a.activityTitle).includes(pNorm)
            )
            .slice(0, 10)
            .map(formatActivitySummary)
        : [];

      return {
        status: 200,
        body: {
          entity,
          id: pr.id,
          title: pr.title,
          subtitle: pr.workspaceTypeLabel || 'NEXL Project Workspace',
          masked: false,
          dbSource,
          note: 'A null primaryOwner in NEXL does not mean the project is unowned; createdBy is preserved separately.',
          permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
          record: {
            id: pr.id,
            title: pr.title,
            workspaceTypeLabel: pr.workspaceTypeLabel,
            teamMembersCount: pr.teamMembersCount,
            namedMemberCount: pr.namedMemberCount,
            firmWide: pr.firmWide,
            apiEnabled: pr.apiEnabled,
            readOnly: pr.readOnly,
            nexlApps: pr.nexlApps,
            primaryOwnerName: pr.primaryOwnerName, // strictly preserve null
            createdByName: pr.createdByName,
            createdByEmail: canViewEmails ? pr.createdByEmail : null,
            createdByTitle: pr.createdByTitle,
            createdAt: pr.createdAt,
            updatedAt: pr.updatedAt,
            lastSeenAt: pr.lastSeenAt,
          },
          enriched: {
            enrichedAt: enrichment?.enrichedAt ?? null,
            sourceQuery: enrichment?.sourceQuery ?? null,
            fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
          },
          related: {
            primaryOwnerEmployee: pr.primaryOwnerName
              ? formatEmployee(owner, pr.primaryOwnerName, null, null)
              : null,
            createdByEmployee: formatEmployee(creator, pr.createdByName, pr.createdByEmail, pr.createdByTitle),
            activities: relatedActivities,
            activitiesTotal: relatedActivities.length,
          },
        },
      };
    }

    if (entity === 'activity') {
      const a = arrays.activities.find((x) => x.id === id);
      if (!a) return { status: 404, body: { error: 'Activity not found in synced NEXL tables.' } };
      const walled =
        a.involvedCompanyNames.some((cn) => isWalled(cn, null)) ||
        a.involvedCompanyIds.some((cid) => isWalled(null, companyById.get(cid)?.domain ?? null));
      if (walled) return walledResponse();

      const linkedCompanies = Array.from(
        new Map(
          [
            ...a.involvedCompanyIds.map((cid) => companyById.get(cid)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
            ...a.involvedCompanyNames.map((cn) => resolveCompanyRef(null, cn)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
          ].map((co) => [co.id, co])
        ).values()
      )
        .filter((co) => !isWalled(co.name, co.domain))
        .map((co) => ({
          id: co.id,
          name: co.name,
          domain: co.domain,
          openOpportunityCount: co.openOpportunityCount,
        }));

      const contactMatches = arrays.contacts.filter((ct) => {
        if (ct.companyNames.some((cn) => isWalled(cn, null))) return false;
        const dn = normName(ct.displayName || `${ct.firstName ?? ''} ${ct.lastName ?? ''}`);
        return a.contactsInvolvedNames.some(
          (n) => (dn.length >= 4 && normName(n) === dn) || (ct.primaryEmail && n.toLowerCase() === ct.primaryEmail.toLowerCase())
        );
      });

      return {
        status: 200,
        body: {
          entity,
          id: a.id,
          title: a.activityTitle || 'Untitled Activity',
          subtitle: a.category || 'Key Activity',
          masked: false,
          dbSource,
          permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
          record: {
            id: a.id,
            activityTitle: a.activityTitle,
            category: a.category,
            description: a.description,
            interactionOn: a.interactionOn,
            contactsInvolvedCount: a.contactsInvolvedCount,
            contactsInvolvedNames: canViewEmails
              ? a.contactsInvolvedNames
              : a.contactsInvolvedNames.map((n) => (n.includes('@') ? n.split('@')[0] : n)),
            involvedCompanyNames: a.involvedCompanyNames,
            staffInvolvedNames: canViewEmails
              ? a.staffInvolvedNames
              : a.staffInvolvedNames.map((n) => (n.includes('@') ? n.split('@')[0] : n)),
            dataQualityFlags: a.dataQualityFlags,
            lastSeenAt: a.lastSeenAt,
          },
          enriched: {
            enrichedAt: enrichment?.enrichedAt ?? null,
            sourceQuery: enrichment?.sourceQuery ?? null,
            fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
          },
          related: {
            companies: linkedCompanies,
            contacts: contactMatches.slice(0, 20).map(formatContactSummary),
            contactsTotal: contactMatches.length,
          },
        },
      };
    }

    // meeting
    const m = arrays.meetings.find((x) => x.id === id);
    if (!m) return { status: 404, body: { error: 'Meeting not found in synced NEXL tables.' } };
    const walled =
      m.associatedCompanyNames.some((cn) => isWalled(cn, null)) ||
      m.associatedCompanyIds.some((cid) => isWalled(null, companyById.get(cid)?.domain ?? null));
    if (walled) return walledResponse();

    const organizer =
      (m.organizerId ? employeeById.get(m.organizerId) : undefined) ??
      (m.organizerEmail ? employeeByEmail.get(m.organizerEmail.toLowerCase()) : undefined) ??
      null;
    const linkedCompanies = Array.from(
      new Map(
        [
          ...m.associatedCompanyIds.map((cid) => companyById.get(cid)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
          ...m.associatedCompanyNames.map((cn) => resolveCompanyRef(null, cn)).filter((x): x is NonNullable<typeof x> => Boolean(x)),
        ].map((co) => [co.id, co])
      ).values()
    )
      .filter((co) => !isWalled(co.name, co.domain))
      .map((co) => ({
        id: co.id,
        name: co.name,
        domain: co.domain,
        openOpportunityCount: co.openOpportunityCount,
      }));
    const contactMatches = arrays.contacts.filter((ct) => {
      if (ct.companyNames.some((cn) => isWalled(cn, null))) return false;
      const dn = normName(ct.displayName || `${ct.firstName ?? ''} ${ct.lastName ?? ''}`);
      return m.associatedContactNames.some(
        (n) => (dn.length >= 4 && normName(n) === dn) || (ct.primaryEmail && n.toLowerCase() === ct.primaryEmail.toLowerCase())
      );
    });

    // sourceEventRefHash / raw sourceEventReference is NEVER exposed
    return {
      status: 200,
      body: {
        entity,
        id: m.id,
        title: m.displayTitle || m.title || 'Untitled Meeting',
        subtitle: m.isCancelled ? 'Cancelled Meeting' : 'Calendar Meeting',
        masked: false,
        dbSource,
        disclaimer: 'Listed contacts are NEXL calendar associations only and must NOT be treated as confirmed attendees.',
        permissions: { canViewFees, canViewEmails, canViewOpportunities: canViewOpps, canViewActivitiesMeetings },
        record: {
          id: m.id,
          title: m.displayTitle || m.title || 'Untitled Meeting',
          rawTitle: m.title,
          startTime: m.startTime,
          endTime: m.endTime,
          isCancelled: m.isCancelled,
          organizerName: m.organizerName || (canViewEmails ? m.organizerEmail : null) || '-',
          organizerEmail: canViewEmails ? m.organizerEmail : null,
          organizerTitle: m.organizerTitle,
          associatedContactsCount: m.associatedContactsCount,
          associatedContactNames: canViewEmails
            ? m.associatedContactNames
            : m.associatedContactNames.map((n) => (n.includes('@') ? n.split('@')[0] : n)),
          associatedCompanyNames: m.associatedCompanyNames,
          lastSeenAt: m.lastSeenAt,
        },
        enriched: {
          enrichedAt: enrichment?.enrichedAt ?? null,
          sourceQuery: enrichment?.sourceQuery ?? null,
          fields: sanitizeEnrichedFields(enrichment?.fields, canViewFees, canViewEmails),
        },
        related: {
          organizerEmployee: formatEmployee(organizer, m.organizerName, m.organizerEmail, m.organizerTitle),
          companies: linkedCompanies,
          contacts: contactMatches.slice(0, 20).map(formatContactSummary),
          contactsTotal: contactMatches.length,
        },
      },
    };
  };

  app.get('/api/nexl/detail/:entity/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const entity = String(req.params.entity ?? '').toLowerCase() as NexlDetailEntityType;
    if (!DETAIL_ENTITIES.includes(entity)) {
      return res.status(400).json({ error: 'Invalid NEXL entity type.' });
    }
    const result = await resolveDetailPayload(user, entity, String(req.params.id ?? ''));
    return res.status(result.status).json(result.body);
  });

  app.post('/api/nexl/detail/:entity/:id/refresh', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const entity = String(req.params.entity ?? '').toLowerCase() as NexlDetailEntityType;
    if (!DETAIL_ENTITIES.includes(entity)) {
      return res.status(400).json({ error: 'Invalid NEXL entity type.' });
    }
    const id = decodeURIComponent(String(req.params.id ?? '')).trim();
    const initialCheck = await resolveDetailPayload(user, entity, id);
    if (initialCheck.status !== 200) {
      return res.status(initialCheck.status).json(initialCheck.body);
    }

    const canonicalId = String(initialCheck.body.id ?? id);
    const fetchRes = await fetchNexlEntityDetail(entity, canonicalId);
    let savedToPg = false;
    if (fetchRes.ok && Object.keys(fetchRes.fields).length > 0) {
      try {
        const saved = await persistNexlEntityDetailUpdate(
          getActiveDbPool(),
          entity,
          canonicalId,
          fetchRes.fields,
          fetchRes.sourceQuery,
          fetchRes.timestampUtc
        );
        savedToPg = saved.savedToPg;
      } catch (err) {
        fetchRes.note = `Fetched from NEXL, but PostgreSQL save failed: ${(err as Error).message}`;
      }
    }

    await recordAudit(req, user, {
      action: 'NEXL_DETAIL_REFRESHED',
      objectType: `Nexl${entity[0].toUpperCase()}${entity.slice(1)}`,
      objectId: canonicalId,
      afterValue: `ok=${fetchRes.ok} fields=${Object.keys(fetchRes.fields).length} savedPg=${savedToPg}`,
      reason: fetchRes.note,
    });

    const refreshed = await resolveDetailPayload(user, entity, canonicalId);
    return res.status(refreshed.status).json({
      ...refreshed.body,
      refreshResult: {
        ok: fetchRes.ok,
        sourceQuery: fetchRes.sourceQuery,
        updatedFieldsCount: Object.keys(fetchRes.fields).length,
        savedToPg,
        timestampUtc: fetchRes.timestampUtc,
        note: fetchRes.note,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Live Who Knows Lookup (requires connectionCategory: EMPLOYEES | COLLEAGUES | THIRD_PARTY)
  // Always persisted in PostgreSQL public.nexl_who_knows with RLS enabled.
  // ---------------------------------------------------------------------------
  const WHO_KNOWS_CATEGORIES: NexlWhoKnowsCategory[] = ['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'];

  const isOpaqueNexlId = (val: string | null | undefined, entryId?: string | null): boolean => {
    if (!val) return false;
    const s = val.trim();
    if (!s || s.includes(' ') || s.includes('@')) return false;
    if (entryId && s === entryId && /^[A-Za-z0-9_-]{12,}$/.test(s)) return true;
    return /^[A-Za-z0-9_-]{15,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);
  };

  const buildLocalNexlIdentityLookup = () => {
    const arrays = getNexlCollectionArrays();
    const byId = new Map<string, { name: string | null; email: string | null; title: string | null; company: string | null }>();
    const byEmail = new Map<string, { name: string | null; email: string | null; title: string | null; company: string | null }>();
    const add = (
      id: string | null | undefined,
      email: string | null | undefined,
      rec: { name: string | null; email: string | null; title: string | null; company: string | null }
    ) => {
      if (!rec.name && !rec.email) return;
      if (id) byId.set(id, rec);
      if (email) byEmail.set(email.toLowerCase(), rec);
    };
    for (const e of arrays.employees) {
      const name = pickString(e.displayName, [e.firstName, e.lastName].filter(Boolean).join(' '));
      add(e.id, e.email, { name, email: e.email, title: e.jobTitle, company: null });
    }
    for (const c of arrays.contacts) {
      const name = pickString(c.displayName, [c.firstName, c.lastName].filter(Boolean).join(' '));
      const rec = { name, email: c.primaryEmail, title: c.jobTitle, company: c.companyNames?.[0] ?? null };
      add(c.id, c.primaryEmail, rec);
      if (c.personId) add(c.personId, c.primaryEmail, rec);
    }
    for (const rp of arrays.relationshipPartners) {
      const rec = { name: rp.employeeName, email: rp.employeeEmail, title: rp.employeeTitle, company: rp.companyName };
      add(rp.employeeId, rp.employeeEmail, rec);
    }
    return { byId, byEmail };
  };

  const sanitizeWhoKnowsRow = (
    row: NexlWhoKnowsDbRow,
    canViewEmails: boolean,
    lookup?: ReturnType<typeof buildLocalNexlIdentityLookup>
  ) => {
    const rawName = row.personName && !isOpaqueNexlId(row.personName, row.entryId) ? row.personName : null;
    const localHit =
      lookup?.byId.get(row.entryId) ??
      (row.personEmail ? lookup?.byEmail.get(row.personEmail.toLowerCase()) : undefined);
    const resolvedName = rawName || localHit?.name || null;
    const resolvedEmail = row.personEmail || localHit?.email || null;
    const resolvedTitle = row.personTitle || localHit?.title || null;
    const resolvedCompany = row.companyName || localHit?.company || null;
    const isUnresolvedId = !resolvedName && !resolvedEmail;
    const needsRefresh = isUnresolvedId && row.interactionsCount === null && row.lastInteractionAt === null;

    return {
      id: row.id,
      entryId: row.entryId,
      connectionCategory: row.connectionCategory,
      personName: resolvedName || (canViewEmails ? resolvedEmail : null) || 'Unresolved NEXL contact',
      personEmail: canViewEmails ? resolvedEmail : null,
      personTitle: resolvedTitle,
      companyName: resolvedCompany,
      interactionsCount: row.interactionsCount,
      lastInteractionAt: row.lastInteractionAt,
      fetchedAt: row.fetchedAt,
      isUnresolvedId,
      needsRefresh,
    };
  };

  const pickString = (...vals: unknown[]): string | null => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return null;
  };

  const pickNumber = (...vals: unknown[]): number | null => {
    for (const v of vals) {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
    }
    return null;
  };

  const asObj = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

  const mapWhoKnowsEntryToDbRow = (
    targetEntity: 'contact' | 'company',
    targetId: string,
    contactUid: string | null,
    companyUid: string | null,
    connectionCategory: NexlWhoKnowsCategory,
    entry: Record<string, unknown>,
    idx: number,
    fetchedAt: string,
    lookup?: ReturnType<typeof buildLocalNexlIdentityLookup>
  ): NexlWhoKnowsDbRow => {
    const info = asObj(entry.info);
    const emp = asObj(entry.employee);
    const empInfo = asObj(emp.info);
    const ct = asObj(entry.contact);
    const ctInfo = asObj(ct.info);
    const pers = asObj(entry.person);
    const persInfo = asObj(pers.info);
    const col = asObj(entry.colleague);
    const colInfo = asObj(col.info);
    const mem = asObj(entry.member);
    const memInfo = asObj(mem.info);
    const conn = asObj(entry.connection);
    const connInfo = asObj(conn.info);
    const tgt = asObj(entry.target);
    const tgtInfo = asObj(tgt.info);
    const usr = asObj(entry.user);
    const usrInfo = asObj(usr.info);
    const comp = asObj(entry.company);
    const compInfo = asObj(comp.info);
    const stats = asObj(entry.stats);
    const metrics = asObj(entry.metrics);
    const totals = asObj(entry.totals);
    const lastAts = asObj(entry.lastAts);
    const intTotal = asObj(entry.interactionsTotal);
    const intLast = asObj(entry.interactionsLast);
    const interObj = asObj(entry.interactions);

    const entryId =
      pickString(entry.id, entry.uid, emp.id, ct.id, pers.id, col.id, mem.id, conn.id, tgt.id, usr.id) ||
      `row-${idx + 1}`;

    const candidateEmailArr = Array.isArray(entry.emails) ? entry.emails : [];
    const firstEmailFromArr = candidateEmailArr
      .map((em) => (typeof em === 'string' ? em : pickString(asObj(em).address, asObj(em).email, asObj(em).value)))
      .find(Boolean) ?? null;

    let personEmail = pickString(
      entry.email,
      entry.primaryEmail,
      info.email,
      info.primaryEmail,
      emp.email,
      emp.primaryEmail,
      ct.primaryEmail,
      ct.email,
      pers.email,
      pers.primaryEmail,
      col.email,
      col.primaryEmail,
      mem.email,
      mem.primaryEmail,
      conn.email,
      conn.primaryEmail,
      tgt.email,
      tgt.primaryEmail,
      usr.email,
      usr.primaryEmail,
      firstEmailFromArr
    );

    let personName = pickString(
      info.displayName,
      info.fullName,
      [info.firstName, info.lastName].filter(Boolean).join(' '),
      empInfo.displayName,
      empInfo.fullName,
      [empInfo.firstName, empInfo.lastName].filter(Boolean).join(' '),
      ctInfo.displayName,
      ctInfo.fullName,
      [ctInfo.firstName, ctInfo.lastName].filter(Boolean).join(' '),
      persInfo.displayName,
      persInfo.fullName,
      [persInfo.firstName, persInfo.lastName].filter(Boolean).join(' '),
      colInfo.displayName,
      [colInfo.firstName, colInfo.lastName].filter(Boolean).join(' '),
      memInfo.displayName,
      [memInfo.firstName, memInfo.lastName].filter(Boolean).join(' '),
      connInfo.displayName,
      [connInfo.firstName, connInfo.lastName].filter(Boolean).join(' '),
      tgtInfo.displayName,
      [tgtInfo.firstName, tgtInfo.lastName].filter(Boolean).join(' '),
      usrInfo.displayName,
      [usrInfo.firstName, usrInfo.lastName].filter(Boolean).join(' '),
      entry.displayName,
      entry.fullName,
      entry.name,
      emp.displayName,
      emp.name,
      ct.displayName,
      ct.name,
      pers.displayName,
      pers.name,
      col.displayName,
      col.name,
      mem.displayName,
      mem.name,
      conn.displayName,
      conn.name,
      tgt.displayName,
      tgt.name,
      usr.displayName,
      usr.name
    );

    let personTitle = pickString(
      info.jobTitle,
      empInfo.jobTitle,
      ctInfo.jobTitle,
      persInfo.jobTitle,
      colInfo.jobTitle,
      memInfo.jobTitle,
      connInfo.jobTitle,
      tgtInfo.jobTitle,
      usrInfo.jobTitle,
      entry.jobTitle,
      entry.title
    );

    let companyName = pickString(
      compInfo.name,
      comp.name,
      entry.companyName,
      asObj(ct.company).name,
      asObj(asObj(ct.company).info).name
    );

    if (personName && isOpaqueNexlId(personName, entryId)) {
      personName = null;
    }

    if (!personName && lookup) {
      const localHit =
        lookup.byId.get(entryId) ??
        (emp.id ? lookup.byId.get(String(emp.id)) : undefined) ??
        (ct.id ? lookup.byId.get(String(ct.id)) : undefined) ??
        (pers.id ? lookup.byId.get(String(pers.id)) : undefined) ??
        (personEmail ? lookup.byEmail.get(personEmail.toLowerCase()) : undefined);
      if (localHit) {
        personName = localHit.name || personName;
        personEmail = personEmail || localHit.email;
        personTitle = personTitle || localHit.title;
        companyName = companyName || localHit.company;
      }
    }

    const interactionsCount = pickNumber(
      entry.numberOfInteractions,
      entry.interactionsCount,
      entry.totalInteractions,
      entry.count,
      intTotal.all,
      intTotal.total,
      intTotal.emails,
      totals.all,
      totals.total,
      totals.emails,
      stats.total,
      stats.count,
      stats.interactions,
      metrics.total,
      metrics.count,
      interObj.count,
      interObj.total
    );
    const rawLast = pickString(
      entry.lastInteraction,
      entry.lastInteractionAt,
      entry.lastActivityAt,
      entry.lastActivity,
      intLast.all,
      intLast.last,
      intLast.email,
      intLast.meeting,
      lastAts.all,
      lastAts.last,
      lastAts.email,
      lastAts.meeting,
      stats.lastInteractionAt,
      stats.lastActivityAt,
      metrics.lastInteractionAt,
      interObj.lastInteractionAt,
      interObj.last
    );
    const lastInteractionAt = rawLast && !Number.isNaN(Date.parse(rawLast)) ? new Date(rawLast).toISOString() : null;

    const safeRaw: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (/sourceeventreference|password|secret|token|apikey|authorization/i.test(k)) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') safeRaw[k] = v;
    }

    return {
      id: `${targetEntity}:${targetId}:${connectionCategory}:${entryId}`,
      targetEntity,
      targetId,
      contactUid,
      companyUid,
      connectionCategory,
      entryId,
      personName,
      personEmail,
      personTitle,
      companyName,
      interactionsCount: interactionsCount !== null ? Math.round(interactionsCount) : null,
      lastInteractionAt,
      rawFields: safeRaw,
      fetchedAt,
    };
  };

  app.get('/api/nexl/detail/:entity/:id/who-knows', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const entity = String(req.params.entity ?? '').toLowerCase();
    if (entity !== 'contact' && entity !== 'company') {
      return res.status(400).json({ error: 'Who Knows lookup is supported for contacts and companies only.' });
    }
    if (!userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL Who Knows data.' });
    }
    const id = decodeURIComponent(String(req.params.id ?? '')).trim();
    const initialCheck = await resolveDetailPayload(user, entity, id);
    if (initialCheck.status !== 200) {
      return res.status(initialCheck.status).json(initialCheck.body);
    }

    const canonicalId = String(initialCheck.body.id ?? id);
    const catParam = String(req.query.category ?? '').toUpperCase() as NexlWhoKnowsCategory;
    const category = WHO_KNOWS_CATEGORIES.includes(catParam) ? catParam : undefined;
    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    const pool = getActiveDbPool();
    if (!pool) {
      return res.json({ items: [], total: 0, storedInPg: false, fetchedAt: null });
    }

    try {
      const lookup = buildLocalNexlIdentityLookup();
      const rows = await loadNexlWhoKnowsPg(pool, entity, canonicalId, category);
      return res.json({
        items: rows.map((row) => sanitizeWhoKnowsRow(row, canViewEmails, lookup)),
        total: rows.length,
        storedInPg: true,
        fetchedAt: rows[0]?.fetchedAt ?? null,
      });
    } catch (err) {
      return res.status(503).json({ error: `Could not read Who Knows from PostgreSQL: ${(err as Error).message}` });
    }
  });

  app.post('/api/nexl/detail/:entity/:id/who-knows/fetch', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const entity = String(req.params.entity ?? '').toLowerCase();
    if (entity !== 'contact' && entity !== 'company') {
      return res.status(400).json({ error: 'Who Knows lookup is supported for contacts and companies only.' });
    }
    if (!userHasAnyRole(user, NEXL_COMPANY_CONTACT_ROLES)) {
      return res.status(403).json({ error: 'Access denied to NEXL Who Knows data.' });
    }

    const id = decodeURIComponent(String(req.params.id ?? '')).trim();
    const catRaw = String((req.body as Record<string, unknown> | undefined)?.category ?? 'EMPLOYEES').toUpperCase() as NexlWhoKnowsCategory;
    const category: NexlWhoKnowsCategory = WHO_KNOWS_CATEGORIES.includes(catRaw) ? catRaw : 'EMPLOYEES';

    const initialCheck = await resolveDetailPayload(user, entity, id);
    if (initialCheck.status !== 200) {
      return res.status(initialCheck.status).json(initialCheck.body);
    }

    const canonicalId = String(initialCheck.body.id ?? id);
    const arrays = getNexlCollectionArrays();
    let contactUid: string | null = null;
    let companyUid: string | null = null;
    if (entity === 'contact') {
      const ct = arrays.contacts.find((c) => c.id === canonicalId);
      contactUid = ct?.primaryEmail || canonicalId;
    } else {
      const co = arrays.companies.find((c) => c.id === canonicalId);
      companyUid = co?.domain || canonicalId;
    }

    const wkRes = await fetchNexlWhoKnows({
      contactUid,
      companyUid,
      connectionCategory: category,
      page: 1,
      perPage: 50,
    });

    if (!wkRes.ok) {
      await recordAudit(req, user, {
        action: 'NEXL_WHO_KNOWS_FETCHED',
        objectType: `Nexl${entity[0].toUpperCase()}${entity.slice(1)}`,
        objectId: canonicalId,
        afterValue: `ok=false category=${category} http=${wkRes.httpStatus}`,
        reason: wkRes.errorMessage ?? 'whoKnows lookup failed',
      });
      return res.status(502).json({
        error: wkRes.errorMessage || 'NEXL Who Knows query failed.',
        httpStatus: wkRes.httpStatus,
        requestId: wkRes.requestId,
      });
    }

    const fetchedAt = wkRes.timestampUtc || new Date().toISOString();
    const rawEntries = Array.isArray(wkRes.data?.whoKnows?.entries) ? wkRes.data!.whoKnows!.entries! : [];
    const totalEntries = wkRes.data?.whoKnows?.pageInfo?.totalEntries ?? rawEntries.length;
    const lookup = buildLocalNexlIdentityLookup();
    const dbRows = rawEntries.map((entry, idx) =>
      mapWhoKnowsEntryToDbRow(entity, canonicalId, contactUid, companyUid, category, entry, idx, fetchedAt, lookup)
    );

    const pool = getActiveDbPool();
    let storedInPg = false;
    if (pool) {
      await replaceNexlWhoKnowsForTargetPg(pool, entity, canonicalId, category, dbRows);
      storedInPg = true;
      try {
        setNexlWhoKnowsRowCount(await countNexlWhoKnowsPg(pool));
      } catch {
        // non-fatal cached counter refresh
      }
    }

    await recordAudit(req, user, {
      action: 'NEXL_WHO_KNOWS_FETCHED',
      objectType: `Nexl${entity[0].toUpperCase()}${entity.slice(1)}`,
      objectId: canonicalId,
      afterValue: `ok=true category=${category} rows=${dbRows.length} total=${totalEntries} savedPg=${storedInPg}`,
      reason: 'Fetched live NEXL whoKnows relationship intelligence and saved to PostgreSQL.',
    });

    const canViewEmails = userHasAnyRole(user, NEXL_EMAIL_VISIBLE_ROLES);
    return res.json({
      items: dbRows.map((row) => sanitizeWhoKnowsRow(row, canViewEmails, lookup)),
      total: totalEntries,
      category,
      storedInPg,
      fetchedAt,
      requestId: wkRes.requestId,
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
      const contactTypeFilter = String(req.query.contactType ?? '').trim();
      const contactTypeFilterLower = contactTypeFilter.toLowerCase();
      rows = arrays.contacts
        .filter((c) => {
          if (c.companyNames.some((cn) => isWalled(cn, null)) || c.companyIds.some((cid) => isWalled(null, companyDomainById.get(cid) ?? null))) {
            return false;
          }
          if (!contactTypeFilter) return true;
          const types = c.contactTypes ?? [];
          if (contactTypeFilter === '__untyped__') return types.length === 0;
          if (contactTypeFilter === '__archived__') return c.isArchived;
          return types.some((t) => t.toLowerCase() === contactTypeFilterLower);
        })
        .map((c) => ({
          DisplayName: safeSpreadsheetCell(c.displayName),
          Email: canViewEmails ? safeSpreadsheetCell(c.primaryEmail) : 'Restricted',
          JobTitle: safeSpreadsheetCell(c.jobTitle),
          Department: safeSpreadsheetCell(c.department),
          Office: safeSpreadsheetCell(c.office),
          ContactTypes: safeSpreadsheetCell((c.contactTypes ?? []).join('; ')),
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
