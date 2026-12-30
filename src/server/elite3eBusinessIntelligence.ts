import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import {
  ELITE3E_PREVIEW_INSTANCE_ID,
  executeSafeODataPreviewGet,
  getElite3EPreviewConfigSummary,
} from './elite3eManager.ts';
import {
  createLocalAtomicInvoiceStore,
  createPostgresInvoiceStore,
  loadLocalPilotStore,
  saveLocalPilotStoreAtomic,
  syncInvMasterBatchFromPreview,
  type Elite3EInvoiceRow,
} from './elite3eInvoicePilot.ts';
import { getListingStoreSnapshot } from './elite3eListingStore.ts';
import { loadLocalElite3ECatalog } from './elite3eLocalStore.ts';
import { loadLocalElite3EPartnersSnapshot } from './elite3ePartnerStore.ts';

/**
 * Elite 3E Verified Business Intelligence Engine
 * Applies verified OData V4 EDM relationships from:
 *   "Elite 3E Preview | Master Integration Reference v1.0 (26 Dec 2026)"
 *
 * Verified Join Paths (zero assumptions of InvMaster.ClientIndex or standalone /InvPayor):
 *   1. Lead Client:    InvMaster.LeadMatter -> Matter.MattIndex -> Matter.Client -> Client.ClientIndex -> Client.Entity
 *   2. Default Payor:  InvMaster.DefPayor   -> Payor.PayorIndex -> Payor.Client  -> Client.ClientIndex
 *   3. Payor Address:  Payor.Site           -> Site.SiteIndex   -> Site.Address  -> Address.AddrIndex
 *   4. Entity Address: Entity.EntIndex      <- Site.Entity      -> Site.Address  -> Address.AddrIndex
 *   5. Matter Effort:  TimeCard/Timecard    (Matter -> Matter.MattIndex, Timekeeper -> Timekeeper.TkprIndex)
 *   6. Receipts:       RcptMaster           (RcptIndex, RcptDate, RcptAmt, Currency)
 */

const STORAGE_DIR = resolvePrivateStorageRoot();
const INTEL_FILE = path.join(STORAGE_DIR, 'elite3e-business-intel.json');

export interface ThreeEMatterIndexRow {
  instanceId: string;
  mattIndex: number;
  matterId: string | null;
  matterNumber: string | null; // String - preserves leading zeroes
  clientIndex: number | null;
  displayName: string | null;
  isOpen: boolean | null;
  e3ChangedAt: string | null;
}

export interface ThreeEPayorRow {
  instanceId: string;
  payorIndex: number;
  clientIndex: number | null;
  entityIndex: number | null;
  siteIndex: number | null;
  displayName: string | null;
  e3ChangedAt: string | null;
}

export interface ThreeEAddressRow {
  instanceId: string;
  addrIndex: number;
  street: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  country: string | null;
  email: string | null;
  formatted: string;
  e3ChangedAt: string | null;
}

export interface ThreeESiteRow {
  instanceId: string;
  siteIndex: number;
  entityIndex: number | null;
  addressIndex: number | null;
  description: string | null;
  isDefault: boolean;
  e3ChangedAt: string | null;
}

export interface ThreeEReceiptRow {
  instanceId: string;
  rcptIndex: number;
  rcptDate: string | null;
  rcptAmt: number | null;
  currency: string | null;
  e3ChangedAt: string | null;
}

export interface ThreeETimecardRow {
  instanceId: string;
  timeIndex: number;
  matterIndex: number | null;
  timekeeperIndex: number | null;
  workDate: string | null;
  workHrs: number | null;
  e3ChangedAt: string | null;
}

export interface BusinessIntelSnapshot {
  version: 1;
  instanceId: string;
  lastSyncedAt: string | null;
  timecardEntityUsed: 'TimeCard' | 'Timecard' | null;
  matters: ThreeEMatterIndexRow[];
  payors: ThreeEPayorRow[];
  addresses: ThreeEAddressRow[];
  sites: ThreeESiteRow[];
  receipts: ThreeEReceiptRow[];
  timecards: ThreeETimecardRow[];
  timekeeperNames?: Record<string, { displayName: string; number: string | null }>;
}

export interface CurrencyAmountSummary {
  currency: string;
  unpaidAmount: number;
  invoiceCount: number;
  oldestInvDate: string | null;
  maxAgingDays: number;
}

export interface ThirdPartyPayorSignal {
  instanceId: string;
  invIndex: number;
  invNumber: string | null;
  leadMatterNumber: string | null;
  leadClientIndex: number | null;
  leadClientNumber: string | null;
  leadClientName: string | null;
  payorClientIndex: number | null;
  payorClientNumber: string | null;
  payorName: string | null;
  currency: string | null;
  balAmt: number | null;
  isPaid: boolean | null;
  invDate: string | null;
  reason: string;
}

export interface ClientCreditAndDossierIntel {
  hasVerifiedData: boolean;
  clientIndex: number | null;
  clientNumber: string | null;
  entityNo: number | null;
  unpaidByCurrency: CurrencyAmountSummary[];
  reversedInvoicesExcluded: number;
  maxAgingDays: number;
  creditHoldRecommended: boolean;
  thirdPartyPayorCount: number;
  thirdPartyPayors: ThirdPartyPayorSignal[];
  verifiedAddresses: Array<{
    addrIndex: number;
    description: string | null;
    formatted: string;
    country: string | null;
    email: string | null;
    isDefault: boolean;
  }>;
  activeWorkingTimekeepers: Array<{
    timekeeperIndex: number;
    lastWorkDate: string | null;
    entryCount: number;
    totalHrs: number;
  }>;
  dormantMattersCount: number;
  recentReceiptsByCurrency: Array<{ currency: string; totalAmt: number; count: number }>;
  note: string;
}

export interface AffiliationSignal {
  kind: 'shared_address' | 'shared_payor';
  masked: boolean;
  matchKey: string;
  matchedClientNumber: string | null;
  matchedClientName: string | null;
  matchedEntityNo: number | null;
  detail: string;
  conflictsContact?: string;
}

export interface MatterActivityItem {
  mattIndex: number;
  matterNumber: string | null;
  clientIndex: number | null;
  clientNumber?: string | null;
  clientName?: string | null;
  displayName: string | null;
  lastWorkDate: string | null;
  daysSinceLastWork: number | null;
  activeTimekeeperIndices: number[];
  entryCount: number;
  isDormant: boolean;
}

export interface BusinessIntelOverview {
  instanceId: string;
  hasData: boolean;
  lastSyncedAt: string | null;
  timecardEntityUsed: 'TimeCard' | 'Timecard' | null;
  counts: {
    invoices: number;
    reversedExcluded: number;
    thirdPartyPayorFlags: number;
    matters: number;
    dormantMatters: number;
    payors: number;
    sites: number;
    addresses: number;
    receipts: number;
    timecards: number;
  };
  unpaidByCurrency: CurrencyAmountSummary[];
  receiptsByCurrency: Array<{ currency: string; totalAmt: number; count: number }>;
  thirdPartyPayors: ThirdPartyPayorSignal[];
  dormantMattersSample: MatterActivityItem[];
  activeTimekeepersByIndex: Array<{
    timekeeperIndex: number;
    timekeeperNumber?: string | null;
    displayName?: string | null;
    lastWorkDate: string | null;
    activeMattersCount: number;
    entryCount: number;
    totalHrs: number;
  }>;
  odataCountNote: string;
  invoiceSource?: 'invmaster' | 'master_ar_billing' | 'none';
  mattersSource?: 'bi_sync' | 'master_catalog' | 'none';
  masterCatalogSyncedAt?: string | null;
}

function emptyIntelSnapshot(instanceId = ELITE3E_PREVIEW_INSTANCE_ID): BusinessIntelSnapshot {
  return {
    version: 1,
    instanceId,
    lastSyncedAt: null,
    timecardEntityUsed: null,
    matters: [],
    payors: [],
    addresses: [],
    sites: [],
    receipts: [],
    timecards: [],
  };
}

function ensureStorageDir(): void {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function loadLocalBusinessIntel(): BusinessIntelSnapshot {
  try {
    if (!fs.existsSync(INTEL_FILE)) return emptyIntelSnapshot();
    const raw = readEncryptedTextFile(INTEL_FILE);
    const parsed = JSON.parse(raw) as Partial<BusinessIntelSnapshot>;
    return {
      version: 1,
      instanceId: typeof parsed.instanceId === 'string' ? parsed.instanceId : ELITE3E_PREVIEW_INSTANCE_ID,
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      timecardEntityUsed:
        parsed.timecardEntityUsed === 'TimeCard' || parsed.timecardEntityUsed === 'Timecard'
          ? parsed.timecardEntityUsed
          : null,
      matters: Array.isArray(parsed.matters) ? parsed.matters : [],
      payors: Array.isArray(parsed.payors) ? parsed.payors : [],
      addresses: Array.isArray(parsed.addresses) ? parsed.addresses : [],
      sites: Array.isArray(parsed.sites) ? parsed.sites : [],
      receipts: Array.isArray(parsed.receipts) ? parsed.receipts : [],
      timecards: Array.isArray(parsed.timecards) ? parsed.timecards : [],
    };
  } catch (err) {
    console.warn('[elite3eBusinessIntel] Read failed:', redactAllSecrets((err as Error).message));
    return emptyIntelSnapshot();
  }
}

export function saveLocalBusinessIntelAtomic(snap: BusinessIntelSnapshot): void {
  ensureStorageDir();
  writeEncryptedTextFileAtomic(INTEL_FILE, JSON.stringify(snap));
}

function toInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return null;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toStr(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t || null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function toIso(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const ms = Date.parse(v.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function formatAddress(parts: {
  street: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  country: string | null;
}): string {
  return [parts.street, parts.city, parts.state, parts.zipCode, parts.country]
    .filter((p): p is string => Boolean(p && p.trim()))
    .join(', ');
}

function computeAgingDays(invDateIso: string | null, nowMs = Date.now()): number {
  if (!invDateIso) return 0;
  const ms = Date.parse(invDateIso);
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
}

// ---------------------------------------------------------------------------
// Verified Join Enrichment (InvMaster -> LeadMatter -> Client vs. DefPayor -> Payor -> Client)
// ---------------------------------------------------------------------------

export function enrichInvoicesWithRelationships(params: {
  invoices: Elite3EInvoiceRow[];
  matters: ThreeEMatterIndexRow[];
  payors: ThreeEPayorRow[];
  clientByIndex: Map<number, { clientNumber: string; name: string; entityNo: number | null }>;
  clientByEntityNo?: Map<number, { clientIndex: number; clientNumber: string; name: string; entityNo: number | null }>;
}): {
  enrichedInvoices: Elite3EInvoiceRow[];
  thirdPartyPayors: ThirdPartyPayorSignal[];
} {
  const matterByIndex = new Map<number, ThreeEMatterIndexRow>();
  for (const m of params.matters) matterByIndex.set(m.mattIndex, m);

  const payorByIndex = new Map<number, ThreeEPayorRow>();
  for (const p of params.payors) payorByIndex.set(p.payorIndex, p);

  const thirdPartyPayors: ThirdPartyPayorSignal[] = [];

  const enrichedInvoices = params.invoices.map((inv) => {
    const matter = inv.leadMatterIndex !== null ? matterByIndex.get(inv.leadMatterIndex) : undefined;
    const payor = inv.defPayorIndex !== null ? payorByIndex.get(inv.defPayorIndex) : undefined;
    const leadClientIdx = matter?.clientIndex ?? inv.resolvedClientIndex ?? null;
    const leadClient = leadClientIdx !== null ? params.clientByIndex.get(leadClientIdx) : undefined;

    const payorClientFromEntity =
      payor?.clientIndex === null && payor?.entityIndex !== null && payor?.entityIndex !== undefined
        ? params.clientByEntityNo?.get(payor.entityIndex)
        : undefined;
    const payorClientIdx =
      payor?.clientIndex ?? payorClientFromEntity?.clientIndex ?? inv.resolvedPayorClientIndex ?? null;
    const payorClient = payorClientIdx !== null ? params.clientByIndex.get(payorClientIdx) : undefined;

    const isCrossClientPayor =
      leadClientIdx !== null && payorClientIdx !== null && leadClientIdx !== payorClientIdx;
    const isExternalEntityPayor =
      !isCrossClientPayor &&
      leadClient?.entityNo !== null &&
      leadClient?.entityNo !== undefined &&
      payor?.entityIndex !== null &&
      payor?.entityIndex !== undefined &&
      payorClientIdx === null &&
      payor.entityIndex !== leadClient.entityNo;

    const isThirdPartyPayor = isCrossClientPayor || isExternalEntityPayor;

    if (isThirdPartyPayor && inv.isReversed !== true) {
      thirdPartyPayors.push({
        instanceId: inv.instanceId,
        invIndex: inv.invIndex,
        invNumber: inv.invNumber,
        leadMatterNumber: matter?.matterNumber ?? null,
        leadClientIndex: leadClientIdx,
        leadClientNumber: leadClient?.clientNumber ?? null,
        leadClientName: leadClient?.name ?? null,
        payorClientIndex: payorClientIdx,
        payorClientNumber: payorClient?.clientNumber ?? null,
        payorName: payor?.displayName ?? payorClient?.name ?? (payor?.entityIndex !== null && payor?.entityIndex !== undefined ? `Entity #${payor.entityIndex}` : null),
        currency: inv.currency,
        balAmt: inv.balAmt,
        isPaid: inv.isPaid,
        invDate: inv.invDate,
        reason: isExternalEntityPayor
          ? `External billing payor entity #${payor?.entityIndex} differs from lead matter client entity #${leadClient?.entityNo} (UAE AML third-party payor flag).`
          : `Billing payor client #${payorClient?.clientNumber ?? payorClientIdx} differs from lead matter client #${leadClient?.clientNumber ?? leadClientIdx} (UAE AML third-party payor flag).`,
      });
    }

    return {
      ...inv,
      resolvedClientIndex: leadClientIdx,
      resolvedClientNumber: leadClient?.clientNumber ?? inv.resolvedClientNumber ?? null,
      resolvedPayorClientIndex: payorClientIdx,
      isThirdPartyPayor,
    };
  });

  return { enrichedInvoices, thirdPartyPayors };
}

function buildListingClientMaps(): {
  byIndex: Map<number, { clientNumber: string; name: string; entityNo: number | null }>;
  byNumber: Map<string, { clientIndex: number; clientNumber: string; name: string; entityNo: number | null }>;
  byEntityNo: Map<number, { clientIndex: number; clientNumber: string; name: string; entityNo: number | null }>;
} {
  const byIndex = new Map<number, { clientNumber: string; name: string; entityNo: number | null }>();
  const byNumber = new Map<string, { clientIndex: number; clientNumber: string; name: string; entityNo: number | null }>();
  const byEntityNo = new Map<number, { clientIndex: number; clientNumber: string; name: string; entityNo: number | null }>();

  const listing = getListingStoreSnapshot();
  for (const c of listing.clients ?? []) {
    const rec = {
      clientIndex: c.client_index,
      clientNumber: String(c.number ?? ''), // preserve leading zeroes!
      name: c.display_name || String(c.number ?? ''),
      entityNo: typeof c.entity_no === 'number' ? c.entity_no : null,
    };
    byIndex.set(c.client_index, {
      clientNumber: rec.clientNumber,
      name: rec.name,
      entityNo: rec.entityNo,
    });
    if (rec.clientNumber) byNumber.set(rec.clientNumber.toLowerCase(), rec);
    if (rec.entityNo !== null) byEntityNo.set(rec.entityNo, rec);
  }
  return { byIndex, byNumber, byEntityNo };
}

async function loadInvoicesForInstance(pool: Pool | null | undefined, instanceId: string): Promise<Elite3EInvoiceRow[]> {
  if (pool) {
    try {
      const store = createPostgresInvoiceStore(pool);
      return await store.listInvoices(instanceId);
    } catch {
      // Fallback to local atomic snapshot
    }
  }
  return createLocalAtomicInvoiceStore().listInvoices(instanceId);
}

// ---------------------------------------------------------------------------
// Sync All Verified Business Intelligence Entities from Preview OData
// ---------------------------------------------------------------------------

export async function syncVerifiedBusinessIntelligenceFromPreview(params: {
  pool?: Pool | null;
  actorName: string;
  mode?: 'full' | 'delta';
}): Promise<{
  ok: boolean;
  configured: boolean;
  warnings: string[];
  counts: {
    invoicesCommitted: number;
    matters: number;
    payors: number;
    sites: number;
    addresses: number;
    receipts: number;
    timecards: number;
  };
  timecardEntityUsed: 'TimeCard' | 'Timecard' | null;
  rateLimitRemaining: number | null;
  lastSyncedAt: string;
}> {
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;
  const warnings: string[] = [];
  let lastRate: number | null = null;

  if (!previewCfg.configured) {
    return {
      ok: false,
      configured: false,
      warnings: ['Elite 3E Preview OAuth credentials are not configured in server secrets.'],
      counts: { invoicesCommitted: 0, matters: 0, payors: 0, sites: 0, addresses: 0, receipts: 0, timecards: 0 },
      timecardEntityUsed: null,
      rateLimitRemaining: null,
      lastSyncedAt: new Date().toISOString(),
    };
  }

  const snap = loadLocalBusinessIntel();
  snap.instanceId = instanceId;

  const extractRows = (data?: Record<string, unknown>): Record<string, unknown>[] => {
    const val = data?.value;
    if (!Array.isArray(val)) return [];
    return val.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  };

  const trackRate = (val: number | null | undefined) => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      lastRate = lastRate === null ? val : Math.min(lastRate, val);
    }
  };

  const effectiveMode: 'full' | 'delta' =
    params.mode === 'delta' && snap.lastSyncedAt ? 'delta' : 'full';
  const deltaFilter =
    effectiveMode === 'delta' && snap.lastSyncedAt
      ? `TimeStamp gt ${snap.lastSyncedAt}`
      : null;

  const fetchODataEntityPages = async (opts: {
    entitySet: string;
    selectFields: string[];
    orderBy?: string;
    filter?: string;
    pageSize?: number;
    maxPages?: number;
    idField: string;
  }): Promise<{
    ok: boolean;
    rows: Record<string, unknown>[];
    rateLimitRemaining: number | null;
    error: string | null;
  }> => {
    const pageSize = opts.pageSize ?? 500;
    const maxPages = opts.maxPages ?? 10; // up to 5,000 rows per entity per sync
    let activeFields = [...opts.selectFields];
    let activeFilter = opts.filter ?? null;
    const allRows: Record<string, unknown>[] = [];
    const seenIds = new Set<string>();
    let nextLink: string | null = null;
    let skip = 0;
    let localRate: number | null = null;
    let attrRetries = 0;
    let filterRetried = false;

    for (let page = 0; page < maxPages; page++) {
      let urlOrPath: string;
      if (nextLink) {
        urlOrPath = nextLink;
      } else {
        const qs: string[] = [];
        if (activeFields.length > 0) qs.push(`$select=${activeFields.join(',')}`);
        if (activeFilter) qs.push(`$filter=${encodeURIComponent(activeFilter)}`);
        if (opts.orderBy) qs.push(`$orderby=${opts.orderBy}`);
        qs.push(`$top=${pageSize}`);
        if (skip > 0) qs.push(`$skip=${skip}`);
        urlOrPath = `${opts.entitySet}?${qs.join('&')}`;
      }

      let res: Awaited<ReturnType<typeof executeSafeODataPreviewGet>>;
      try {
        res = await executeSafeODataPreviewGet({
          urlOrPath,
          actorName: params.actorName,
        });
      } catch (err) {
        return {
          ok: allRows.length > 0,
          rows: allRows,
          rateLimitRemaining: localRate,
          error: redactAllSecrets((err as Error).message),
        };
      }

      if (res.rateLimitRemaining !== null && Number.isFinite(res.rateLimitRemaining)) {
        localRate = localRate === null ? res.rateLimitRemaining : Math.min(localRate, res.rateLimitRemaining);
      }

      if (!res.ok) {
        const errMsg = res.error ?? 'Unknown OData error';
        // Automatically strip an optional/absent attribute reported by Elite 3E EDM and retry cleanly.
        const attrMatch = errMsg.match(/does not contain attribute '([^']+)'/i);
        if (attrMatch && attrRetries < 4 && activeFields.length > 1) {
          const badAttr = attrMatch[1];
          const filtered = activeFields.filter((f) => f.toLowerCase() !== badAttr.toLowerCase());
          if (filtered.length < activeFields.length) {
            activeFields = filtered;
            attrRetries++;
            page--; // retry the same page
            continue;
          }
        }
        // Automatically fall back to unfiltered read if Elite 3E rejects the delta $filter syntax on TimeStamp.
        if (activeFilter && !filterRetried && page === 0) {
          activeFilter = null;
          filterRetried = true;
          page--;
          continue;
        }
        return {
          ok: allRows.length > 0,
          rows: allRows,
          rateLimitRemaining: localRate,
          error: errMsg,
        };
      }

      const batch = extractRows(res.data);
      let newCount = 0;
      for (const row of batch) {
        const rawId = row[opts.idField];
        const key = rawId !== null && rawId !== undefined ? String(rawId) : null;
        if (key !== null) {
          if (seenIds.has(key)) continue;
          seenIds.add(key);
        }
        allRows.push(row);
        newCount++;
      }

      if (batch.length === 0 || newCount === 0) break;

      const rawNext =
        typeof res.data?.['@odata.nextLink'] === 'string'
          ? (res.data['@odata.nextLink'] as string).trim()
          : typeof res.data?.['odata.nextLink'] === 'string'
            ? (res.data['odata.nextLink'] as string).trim()
            : '';

      if (rawNext) {
        nextLink = rawNext;
      } else if (batch.length >= pageSize) {
        nextLink = null;
        skip += batch.length;
      } else {
        break;
      }
    }

    return { ok: true, rows: allRows, rateLimitRemaining: localRate, error: null };
  };

  // Run all independent OData entity syncs concurrently (paginated up to 5,000 rows each;
  // InvMaster loops up to 4×250 = 1,000 invoices advancing its compound cursor).
  const [invOutcome, matterRes, payorRes, siteRes, relateRes, addrRes, rcptRes, tcOutcome, tkRes] = await Promise.all([
    // 1. InvMaster (compound cursor, 401 refresh, atomic commit, multi-batch loop)
    (async (): Promise<{
      ok: boolean;
      rowsCommitted: number;
      rateLimitRemaining: number | null;
      error: string | null;
    }> => {
      const batchTop = 250;
      const maxBatches = 4;
      let totalCommitted = 0;
      let localRate: number | null = null;
      let lastCpKey = '';
      for (let i = 0; i < maxBatches; i++) {
        try {
          const r = await syncInvMasterBatchFromPreview({
            pool: params.pool,
            actorName: params.actorName,
            top: batchTop,
          });
          if (r.rateLimitRemaining !== null && Number.isFinite(r.rateLimitRemaining)) {
            localRate = localRate === null ? r.rateLimitRemaining : Math.min(localRate, r.rateLimitRemaining);
          }
          if (!r.ok) {
            return {
              ok: totalCommitted > 0,
              rowsCommitted: totalCommitted,
              rateLimitRemaining: localRate,
              error: r.error ?? null,
            };
          }
          totalCommitted += r.rowsCommitted;
          const cpKey = `${r.checkpoint?.lastTimestamp ?? ''}:${r.checkpoint?.lastIndex ?? 0}`;
          if (r.rowsFetched < batchTop || cpKey === lastCpKey) break;
          lastCpKey = cpKey;
        } catch (err) {
          return {
            ok: totalCommitted > 0,
            rowsCommitted: totalCommitted,
            rateLimitRemaining: localRate,
            error: redactAllSecrets((err as Error).message),
          };
        }
      }
      return { ok: true, rowsCommitted: totalCommitted, rateLimitRemaining: localRate, error: null };
    })(),
    // 2. Matter (optional MattStatus / CloseDate auto-strip if absent on instance)
    fetchODataEntityPages({
      entitySet: 'Matter',
      selectFields: ['MattIndex', 'MatterID', 'Number', 'Client', 'DisplayName', 'MattStatus', 'CloseDate', 'OpenDate', 'TimeStamp'],
      orderBy: 'MattIndex asc',
      filter: deltaFilter ?? undefined,
      idField: 'MattIndex',
    }),
    // 3. Payor
    fetchODataEntityPages({
      entitySet: 'Payor',
      selectFields: ['PayorIndex', 'Client', 'Entity', 'Site', 'DisplayName', 'TimeStamp'],
      orderBy: 'PayorIndex asc',
      filter: deltaFilter ?? undefined,
      idField: 'PayorIndex',
    }),
    // 4. Site (no 'Entity' column on E3E.OData.AllTypes.Site; 'Relate' & 'Email' auto-strip if absent)
    fetchODataEntityPages({
      entitySet: 'Site',
      selectFields: ['SiteIndex', 'Relate', 'Address', 'Description', 'IsDefault', 'Email', 'TimeStamp'],
      orderBy: 'SiteIndex asc',
      filter: deltaFilter ?? undefined,
      idField: 'SiteIndex',
    }),
    // 4b. Relate (optional lookup mapping Site.Relate -> Relate.EntIndex for Entity->Site->Address joins)
    fetchODataEntityPages({
      entitySet: 'Relate',
      selectFields: ['RelIndex', 'EntIndex'],
      orderBy: 'RelIndex asc',
      idField: 'RelIndex',
    }),
    // 5. Address (no 'Email' column on E3E.OData.AllTypes.Address)
    fetchODataEntityPages({
      entitySet: 'Address',
      selectFields: ['AddrIndex', 'Street', 'City', 'State', 'ZipCode', 'Country', 'TimeStamp'],
      orderBy: 'AddrIndex asc',
      filter: deltaFilter ?? undefined,
      idField: 'AddrIndex',
    }),
    // 6. RcptMaster
    fetchODataEntityPages({
      entitySet: 'RcptMaster',
      selectFields: ['RcptIndex', 'RcptDate', 'RcptAmt', 'Currency', 'TimeStamp'],
      orderBy: 'RcptIndex desc',
      filter: deltaFilter ?? undefined,
      idField: 'RcptIndex',
    }),
    // 7. TimeCard / Timecard (PDF p.10 casing caveat - probe cached entity first, then fallback)
    (async (): Promise<{
      entityUsed: 'TimeCard' | 'Timecard' | null;
      rows: ThreeETimecardRow[] | null;
      rateLimitRemaining: number | null;
      error: string | null;
    }> => {
      const order: ReadonlyArray<'TimeCard' | 'Timecard'> =
        snap.timecardEntityUsed === 'Timecard' ? ['Timecard', 'TimeCard'] : ['TimeCard', 'Timecard'];
      let lastErr: string | null = null;
      for (const entitySet of order) {
        const tcRes = await fetchODataEntityPages({
          entitySet,
          selectFields: ['TimeIndex', 'Matter', 'Timekeeper', 'WorkDate', 'WorkHrs', 'TimeStamp'],
          orderBy: 'TimeIndex desc',
          filter: deltaFilter ?? undefined,
          idField: 'TimeIndex',
        });
        if (tcRes.ok) {
          const rows: ThreeETimecardRow[] = [];
          for (const r of tcRes.rows) {
            const timeIndex = toInt(r.TimeIndex);
            if (timeIndex === null) continue;
            rows.push({
              instanceId,
              timeIndex,
              matterIndex: toInt(r.Matter),
              timekeeperIndex: toInt(r.Timekeeper),
              workDate: toIso(r.WorkDate),
              workHrs: toNum(r.WorkHrs),
              e3ChangedAt: toIso(r.TimeStamp),
            });
          }
          return { entityUsed: entitySet, rows, rateLimitRemaining: tcRes.rateLimitRemaining, error: null };
        }
        lastErr = tcRes.error;
      }
      return { entityUsed: snap.timecardEntityUsed, rows: null, rateLimitRemaining: null, error: lastErr };
    })(),

    // 8. Timekeeper directory (TkprIndex -> Number & DisplayName for Active Fee-Earners)
    fetchODataEntityPages({
      entitySet: 'Timekeeper',
      selectFields: ['TkprIndex', 'Number', 'DisplayName'],
      orderBy: 'TkprIndex asc',
      idField: 'TkprIndex',
      maxPages: 4,
    }),
  ]);

  let invoicesCommitted = 0;
  if (invOutcome.ok) {
    invoicesCommitted = invOutcome.rowsCommitted;
    trackRate(invOutcome.rateLimitRemaining);
  } else if (invOutcome.error) {
    warnings.push(`InvMaster: ${invOutcome.error}`);
  }

  if (matterRes.ok) {
    trackRate(matterRes.rateLimitRemaining);
    const rows: ThreeEMatterIndexRow[] = [];
    for (const r of matterRes.rows) {
      const mattIndex = toInt(r.MattIndex);
      if (mattIndex === null) continue;
      const closeDateStr = toStr(r.CloseDate);
      const hasValidCloseDate = Boolean(
        closeDateStr && !/^(0001|1753|1900)-01-01/.test(closeDateStr) && !/^9999-12-31/.test(closeDateStr)
      );
      const mattStatusStr = toStr(r.MattStatus) ?? '';
      const isClosedByStatus = /clos|inact|term|arch/i.test(mattStatusStr);
      const isOpen = hasValidCloseDate || isClosedByStatus ? false : true;
      rows.push({
        instanceId,
        mattIndex,
        matterId: toStr(r.MatterID),
        matterNumber: toStr(r.Number), // preserve leading zeroes!
        clientIndex: toInt(r.Client),
        displayName: toStr(r.DisplayName),
        isOpen,
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) {
      snap.matters = dedupeByKey([...snap.matters, ...rows], (m) => `${m.instanceId}:${m.mattIndex}`);
    }
  } else if (matterRes.error) {
    warnings.push(`Matter: ${matterRes.error}`);
  }

  if (payorRes.ok) {
    trackRate(payorRes.rateLimitRemaining);
    const rows: ThreeEPayorRow[] = [];
    for (const r of payorRes.rows) {
      const payorIndex = toInt(r.PayorIndex);
      if (payorIndex === null) continue;
      rows.push({
        instanceId,
        payorIndex,
        clientIndex: toInt(r.Client),
        entityIndex: toInt(r.Entity),
        siteIndex: toInt(r.Site),
        displayName: toStr(r.DisplayName),
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) {
      snap.payors = dedupeByKey([...snap.payors, ...rows], (p) => `${p.instanceId}:${p.payorIndex}`);
    }
  } else if (payorRes.error) {
    warnings.push(`Payor: ${payorRes.error}`);
  }

  // Optional Relate -> EntIndex lookup map for populating Site.entityIndex
  const entityByRelate = new Map<number, number>();
  if (relateRes.ok) {
    trackRate(relateRes.rateLimitRemaining);
    for (const r of relateRes.rows) {
      const relIdx = toInt(r.RelIndex);
      const entIdx = toInt(r.EntIndex);
      if (relIdx !== null && entIdx !== null) entityByRelate.set(relIdx, entIdx);
    }
  }

  // Capture any email exposed on Site so we can enrich linked Address rows
  const emailByAddrIndex = new Map<number, string>();
  if (siteRes.ok) {
    trackRate(siteRes.rateLimitRemaining);
    const rows: ThreeESiteRow[] = [];
    for (const r of siteRes.rows) {
      const siteIndex = toInt(r.SiteIndex);
      if (siteIndex === null) continue;
      const addrIndex = toInt(r.Address);
      const relIndex = toInt(r.Relate);
      const siteEmail = toStr(r.Email);
      if (addrIndex !== null && siteEmail && !emailByAddrIndex.has(addrIndex)) {
        emailByAddrIndex.set(addrIndex, siteEmail);
      }
      rows.push({
        instanceId,
        siteIndex,
        entityIndex: toInt(r.Entity) ?? (relIndex !== null ? entityByRelate.get(relIndex) ?? null : null),
        addressIndex: addrIndex,
        description: toStr(r.Description),
        isDefault: r.IsDefault === true || r.IsDefault === 1 || String(r.IsDefault).toLowerCase() === 'true',
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) {
      snap.sites = dedupeByKey([...snap.sites, ...rows], (s) => `${s.instanceId}:${s.siteIndex}`);
    }
  } else if (siteRes.error) {
    warnings.push(`Site: ${siteRes.error}`);
  }

  if (addrRes.ok) {
    trackRate(addrRes.rateLimitRemaining);
    const rows: ThreeEAddressRow[] = [];
    for (const r of addrRes.rows) {
      const addrIndex = toInt(r.AddrIndex);
      if (addrIndex === null) continue;
      const parts = {
        street: toStr(r.Street),
        city: toStr(r.City),
        state: toStr(r.State),
        zipCode: toStr(r.ZipCode),
        country: toStr(r.Country),
      };
      rows.push({
        instanceId,
        addrIndex,
        ...parts,
        email: toStr(r.Email) ?? emailByAddrIndex.get(addrIndex) ?? null,
        formatted: formatAddress(parts),
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) {
      snap.addresses = dedupeByKey([...snap.addresses, ...rows], (a) => `${a.instanceId}:${a.addrIndex}`);
    }
  } else if (addrRes.error) {
    warnings.push(`Address: ${addrRes.error}`);
  }

  if (rcptRes.ok) {
    trackRate(rcptRes.rateLimitRemaining);
    const rows: ThreeEReceiptRow[] = [];
    for (const r of rcptRes.rows) {
      const rcptIndex = toInt(r.RcptIndex);
      if (rcptIndex === null) continue;
      rows.push({
        instanceId,
        rcptIndex,
        rcptDate: toIso(r.RcptDate),
        rcptAmt: toNum(r.RcptAmt),
        currency: toStr(r.Currency),
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) {
      snap.receipts = dedupeByKey([...snap.receipts, ...rows], (r) => `${r.instanceId}:${r.rcptIndex}`);
    }
  } else if (rcptRes.error) {
    warnings.push(`RcptMaster: ${rcptRes.error}`);
  }

  if (tcOutcome.rows) {
    trackRate(tcOutcome.rateLimitRemaining);
    if (tcOutcome.rows.length > 0) {
      snap.timecards = dedupeByKey([...snap.timecards, ...tcOutcome.rows], (t) => `${t.instanceId}:${t.timeIndex}`);
    }
  } else if (tcOutcome.error) {
    warnings.push(`TimeCard/Timecard: ${tcOutcome.error}`);
  }
  if (tkRes.ok) {
    trackRate(tkRes.rateLimitRemaining);
    const nextTkNames: Record<string, { displayName: string; number: string | null }> = {
      ...(snap.timekeeperNames ?? {}),
    };
    for (const r of tkRes.rows) {
      const idx = toInt(r.TkprIndex);
      const name = toStr(r.DisplayName);
      if (idx === null || !name) continue;
      nextTkNames[String(idx)] = { displayName: name, number: toStr(r.Number) };
    }
    snap.timekeeperNames = nextTkNames;
  }
  snap.timecardEntityUsed = tcOutcome.entityUsed;
  snap.lastSyncedAt = new Date().toISOString();
  try {
    saveLocalBusinessIntelAtomic(snap);
  } catch (err) {
    warnings.push(`Local snapshot cache: ${redactAllSecrets((err as Error).message)}`);
  }

  // Enrich locally persisted invoices with LeadMatter -> Client & DefPayor -> Payor -> Client third-party flags
  try {
    const { byIndex, byEntityNo } = buildListingClientMaps();
    const localPilot = loadLocalPilotStore();
    const invKeys = Object.keys(localPilot.invoices).filter((k) => localPilot.invoices[k]?.instanceId === instanceId);
    if (invKeys.length > 0) {
      const enriched = enrichInvoicesWithRelationships({
        invoices: invKeys.map((k) => localPilot.invoices[k]!),
        matters: snap.matters,
        payors: snap.payors,
        clientByIndex: byIndex,
        clientByEntityNo: byEntityNo,
      });
      for (const inv of enriched.enrichedInvoices) {
        localPilot.invoices[`${inv.instanceId}:${inv.invIndex}`] = inv;
      }
      saveLocalPilotStoreAtomic(localPilot);
    }
  } catch (err) {
    warnings.push(`Local invoice enrichment: ${redactAllSecrets((err as Error).message)}`);
  }

  // Persist enriched lookup tables to PostgreSQL when available (batched & parameterized)
  if (params.pool) {
    await persistBusinessIntelToDb(params.pool, snap).catch((err) => {
      warnings.push(`PostgreSQL persistence: ${redactAllSecrets((err as Error).message)}`);
    });
  }

  return {
    ok: warnings.length === 0 || invoicesCommitted > 0 || snap.matters.length > 0,
    configured: true,
    warnings,
    counts: {
      invoicesCommitted,
      matters: snap.matters.length,
      payors: snap.payors.length,
      sites: snap.sites.length,
      addresses: snap.addresses.length,
      receipts: snap.receipts.length,
      timecards: snap.timecards.length,
    },
    timecardEntityUsed: snap.timecardEntityUsed,
    rateLimitRemaining: lastRate,
    lastSyncedAt: snap.lastSyncedAt,
  };
}

function dedupeByKey<T>(rows: T[], keyFn: (r: T) => string): T[] {
  const map = new Map<string, T>();
  for (const r of rows) {
    map.set(keyFn(r), r);
  }
  return Array.from(map.values());
}

async function execBatchedUpsert<T>(params: {
  client: { query: (text: string, values?: unknown[]) => Promise<unknown> };
  rows: T[];
  chunkSize?: number;
  buildRow: (row: T, addParam: (val: unknown) => string) => string;
  sqlPrefix: string;
  sqlSuffix: string;
}): Promise<void> {
  const chunkSize = params.chunkSize ?? 100;
  for (let i = 0; i < params.rows.length; i += chunkSize) {
    const chunk = params.rows.slice(i, i + chunkSize);
    const values: unknown[] = [];
    const addParam = (val: unknown): string => {
      values.push(val);
      return `$${values.length}`;
    };
    const tuples = chunk.map((row) => `(${params.buildRow(row, addParam)})`);
    await params.client.query(`${params.sqlPrefix} ${tuples.join(',')} ${params.sqlSuffix}`, values);
  }
}

let biTablesEnsured = false;

const FALLBACK_MIGRATION_0021_SQL = `
CREATE TABLE IF NOT EXISTS public.elite3e_matters_index (
  instance_id TEXT NOT NULL,
  matt_index INTEGER NOT NULL,
  matter_id TEXT,
  matter_number TEXT,
  client_index INTEGER,
  display_name TEXT,
  is_open BOOLEAN,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, matt_index)
);
CREATE INDEX IF NOT EXISTS idx_elite3e_matters_client ON public.elite3e_matters_index (instance_id, client_index);
CREATE TABLE IF NOT EXISTS public.elite3e_payors (
  instance_id TEXT NOT NULL,
  payor_index INTEGER NOT NULL,
  client_index INTEGER,
  entity_index INTEGER,
  site_index INTEGER,
  display_name TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, payor_index)
);
CREATE INDEX IF NOT EXISTS idx_elite3e_payors_client ON public.elite3e_payors (instance_id, client_index);
CREATE TABLE IF NOT EXISTS public.elite3e_addresses (
  instance_id TEXT NOT NULL,
  addr_index INTEGER NOT NULL,
  street TEXT,
  city TEXT,
  state TEXT,
  zip_code TEXT,
  country TEXT,
  email TEXT,
  formatted TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, addr_index)
);
CREATE TABLE IF NOT EXISTS public.elite3e_sites (
  instance_id TEXT NOT NULL,
  site_index INTEGER NOT NULL,
  entity_index INTEGER,
  address_index INTEGER,
  description TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, site_index)
);
CREATE INDEX IF NOT EXISTS idx_elite3e_sites_entity ON public.elite3e_sites (instance_id, entity_index);
CREATE INDEX IF NOT EXISTS idx_elite3e_sites_address ON public.elite3e_sites (instance_id, address_index);
CREATE TABLE IF NOT EXISTS public.elite3e_receipts (
  instance_id TEXT NOT NULL,
  rcpt_index INTEGER NOT NULL,
  rcpt_date TIMESTAMPTZ,
  rcpt_amt NUMERIC(18, 4),
  currency TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, rcpt_index)
);
CREATE TABLE IF NOT EXISTS public.elite3e_timecards (
  instance_id TEXT NOT NULL,
  time_index INTEGER NOT NULL,
  matter_index INTEGER,
  timekeeper_index INTEGER,
  work_date TIMESTAMPTZ,
  work_hrs NUMERIC(10, 2),
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, time_index)
);
CREATE INDEX IF NOT EXISTS idx_elite3e_timecards_matter ON public.elite3e_timecards (instance_id, matter_index);
CREATE INDEX IF NOT EXISTS idx_elite3e_timecards_tkpr ON public.elite3e_timecards (instance_id, timekeeper_index);
ALTER TABLE public.elite3e_matters_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_payors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_timecards ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS elite3e_matters_read ON public.elite3e_matters_index;
CREATE POLICY elite3e_matters_read ON public.elite3e_matters_index FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_matters_write ON public.elite3e_matters_index;
CREATE POLICY elite3e_matters_write ON public.elite3e_matters_index FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_payors_read ON public.elite3e_payors;
CREATE POLICY elite3e_payors_read ON public.elite3e_payors FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel', 'finance', 'conflicts_analyst', 'conflicts_counsel']));
DROP POLICY IF EXISTS elite3e_payors_write ON public.elite3e_payors;
CREATE POLICY elite3e_payors_write ON public.elite3e_payors FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_addresses_read ON public.elite3e_addresses;
CREATE POLICY elite3e_addresses_read ON public.elite3e_addresses FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_addresses_write ON public.elite3e_addresses;
CREATE POLICY elite3e_addresses_write ON public.elite3e_addresses FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_sites_read ON public.elite3e_sites;
CREATE POLICY elite3e_sites_read ON public.elite3e_sites FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_sites_write ON public.elite3e_sites;
CREATE POLICY elite3e_sites_write ON public.elite3e_sites FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_receipts_read ON public.elite3e_receipts;
CREATE POLICY elite3e_receipts_read ON public.elite3e_receipts FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel', 'finance']));
DROP POLICY IF EXISTS elite3e_receipts_write ON public.elite3e_receipts;
CREATE POLICY elite3e_receipts_write ON public.elite3e_receipts FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_timecards_read ON public.elite3e_timecards;
CREATE POLICY elite3e_timecards_read ON public.elite3e_timecards FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_timecards_write ON public.elite3e_timecards;
CREATE POLICY elite3e_timecards_write ON public.elite3e_timecards FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
`;

export async function ensureElite3EBusinessIntelTablesPg(pool: Pool): Promise<boolean> {
  if (biTablesEnsured) return true;
  try {
    const check = await pool.query<{ ok: boolean }>(
      `SELECT to_regclass('public.elite3e_matters_index') IS NOT NULL
          AND to_regclass('public.elite3e_payors') IS NOT NULL
          AND to_regclass('public.elite3e_addresses') IS NOT NULL
          AND to_regclass('public.elite3e_sites') IS NOT NULL
          AND to_regclass('public.elite3e_receipts') IS NOT NULL
          AND to_regclass('public.elite3e_timecards') IS NOT NULL AS ok`
    );
    if (!check.rows[0]?.ok) {
      const migPath = path.resolve(process.cwd(), 'supabase/migrations/0021_elite3e_business_intelligence.sql');
      const sql = fs.existsSync(migPath) ? fs.readFileSync(migPath, 'utf8') : FALLBACK_MIGRATION_0021_SQL;
      await pool.query(sql);
      console.info('[Elite3E] Applied 0021 business intelligence tables with RLS.');
    }
    const verify = await pool.query<{ ok: boolean }>(
      `SELECT to_regclass('public.elite3e_matters_index') IS NOT NULL
          AND to_regclass('public.elite3e_payors') IS NOT NULL
          AND to_regclass('public.elite3e_addresses') IS NOT NULL
          AND to_regclass('public.elite3e_sites') IS NOT NULL
          AND to_regclass('public.elite3e_receipts') IS NOT NULL
          AND to_regclass('public.elite3e_timecards') IS NOT NULL AS ok`
    );
    biTablesEnsured = Boolean(verify.rows[0]?.ok);
    return biTablesEnsured;
  } catch (err) {
    console.warn('[Elite3E] ensureElite3EBusinessIntelTablesPg warning:', redactAllSecrets((err as Error).message));
    return false;
  }
}

async function persistBusinessIntelToDb(pool: Pool, snap: BusinessIntelSnapshot): Promise<void> {
  await ensureElite3EBusinessIntelTablesPg(pool);
  const matters = dedupeByKey(snap.matters, (m) => `${m.instanceId}:${m.mattIndex}`);
  const payors = dedupeByKey(snap.payors, (p) => `${p.instanceId}:${p.payorIndex}`);
  const addresses = dedupeByKey(snap.addresses, (a) => `${a.instanceId}:${a.addrIndex}`);
  const sites = dedupeByKey(snap.sites, (s) => `${s.instanceId}:${s.siteIndex}`);
  const receipts = dedupeByKey(snap.receipts, (r) => `${r.instanceId}:${r.rcptIndex}`);
  const timecards = dedupeByKey(snap.timecards, (t) => `${t.instanceId}:${t.timeIndex}`);

  if (
    matters.length === 0 &&
    payors.length === 0 &&
    addresses.length === 0 &&
    sites.length === 0 &&
    receipts.length === 0 &&
    timecards.length === 0
  ) {
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await execBatchedUpsert({
      client,
      rows: matters,
      sqlPrefix: `INSERT INTO public.elite3e_matters_index (instance_id, matt_index, matter_id, matter_number, client_index, display_name, is_open, e3_changed_at, synced_at) VALUES`,
      buildRow: (m, p) =>
        `${p(m.instanceId)},${p(m.mattIndex)},${p(m.matterId)},${p(m.matterNumber)},${p(m.clientIndex)},${p(m.displayName)},${p(m.isOpen)},${p(m.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, matt_index) DO UPDATE SET
        matter_id = EXCLUDED.matter_id, matter_number = EXCLUDED.matter_number,
        client_index = EXCLUDED.client_index, display_name = EXCLUDED.display_name,
        e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await execBatchedUpsert({
      client,
      rows: payors,
      sqlPrefix: `INSERT INTO public.elite3e_payors (instance_id, payor_index, client_index, entity_index, site_index, display_name, e3_changed_at, synced_at) VALUES`,
      buildRow: (x, p) =>
        `${p(x.instanceId)},${p(x.payorIndex)},${p(x.clientIndex)},${p(x.entityIndex)},${p(x.siteIndex)},${p(x.displayName)},${p(x.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, payor_index) DO UPDATE SET
        client_index = EXCLUDED.client_index, entity_index = EXCLUDED.entity_index,
        site_index = EXCLUDED.site_index, display_name = EXCLUDED.display_name,
        e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await execBatchedUpsert({
      client,
      rows: addresses,
      sqlPrefix: `INSERT INTO public.elite3e_addresses (instance_id, addr_index, street, city, state, zip_code, country, email, formatted, e3_changed_at, synced_at) VALUES`,
      buildRow: (a, p) =>
        `${p(a.instanceId)},${p(a.addrIndex)},${p(a.street)},${p(a.city)},${p(a.state)},${p(a.zipCode)},${p(a.country)},${p(a.email)},${p(a.formatted)},${p(a.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, addr_index) DO UPDATE SET
        street = EXCLUDED.street, city = EXCLUDED.city, state = EXCLUDED.state,
        zip_code = EXCLUDED.zip_code, country = EXCLUDED.country, email = EXCLUDED.email,
        formatted = EXCLUDED.formatted, e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await execBatchedUpsert({
      client,
      rows: sites,
      sqlPrefix: `INSERT INTO public.elite3e_sites (instance_id, site_index, entity_index, address_index, description, is_default, e3_changed_at, synced_at) VALUES`,
      buildRow: (s, p) =>
        `${p(s.instanceId)},${p(s.siteIndex)},${p(s.entityIndex)},${p(s.addressIndex)},${p(s.description)},${p(s.isDefault)},${p(s.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, site_index) DO UPDATE SET
        entity_index = EXCLUDED.entity_index, address_index = EXCLUDED.address_index,
        description = EXCLUDED.description, is_default = EXCLUDED.is_default,
        e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await execBatchedUpsert({
      client,
      rows: receipts,
      sqlPrefix: `INSERT INTO public.elite3e_receipts (instance_id, rcpt_index, rcpt_date, rcpt_amt, currency, e3_changed_at, synced_at) VALUES`,
      buildRow: (r, p) =>
        `${p(r.instanceId)},${p(r.rcptIndex)},${p(r.rcptDate)}::timestamptz,${p(r.rcptAmt)},${p(r.currency)},${p(r.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, rcpt_index) DO UPDATE SET
        rcpt_date = EXCLUDED.rcpt_date, rcpt_amt = EXCLUDED.rcpt_amt,
        currency = EXCLUDED.currency, e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await execBatchedUpsert({
      client,
      rows: timecards,
      sqlPrefix: `INSERT INTO public.elite3e_timecards (instance_id, time_index, matter_index, timekeeper_index, work_date, work_hrs, e3_changed_at, synced_at) VALUES`,
      buildRow: (t, p) =>
        `${p(t.instanceId)},${p(t.timeIndex)},${p(t.matterIndex)},${p(t.timekeeperIndex)},${p(t.workDate)}::timestamptz,${p(t.workHrs)},${p(t.e3ChangedAt)}::timestamptz,timezone('utc', now())`,
      sqlSuffix: `ON CONFLICT (instance_id, time_index) DO UPDATE SET
        matter_index = EXCLUDED.matter_index, timekeeper_index = EXCLUDED.timekeeper_index,
        work_date = EXCLUDED.work_date, work_hrs = EXCLUDED.work_hrs,
        e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
    });

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Query Helpers for Intake, Dossiers, Conflicts, Partner-EA & Monitoring
// ---------------------------------------------------------------------------

function summarizeUnpaidByCurrency(invoices: Elite3EInvoiceRow[]): {
  byCurrency: CurrencyAmountSummary[];
  reversedExcluded: number;
  maxAgingDays: number;
} {
  const byCurr = new Map<string, CurrencyAmountSummary>();
  let reversedExcluded = 0;
  let maxAgingDays = 0;
  const nowMs = Date.now();

  for (const inv of invoices) {
    if (inv.isReversed === true) {
      reversedExcluded++;
      continue;
    }
    const bal = inv.balAmt ?? 0;
    if (inv.isPaid === true || bal <= 0) continue;
    const currency = inv.currency?.trim() ? inv.currency.trim().toUpperCase() : 'No Currency';
    const age = computeAgingDays(inv.invDate, nowMs);
    if (age > maxAgingDays) maxAgingDays = age;
    const existing = byCurr.get(currency) ?? {
      currency,
      unpaidAmount: 0,
      invoiceCount: 0,
      oldestInvDate: null,
      maxAgingDays: 0,
    };
    existing.unpaidAmount = Math.round((existing.unpaidAmount + bal) * 100) / 100;
    existing.invoiceCount++;
    if (age > existing.maxAgingDays) existing.maxAgingDays = age;
    if (inv.invDate && (!existing.oldestInvDate || inv.invDate < existing.oldestInvDate)) {
      existing.oldestInvDate = inv.invDate;
    }
    byCurr.set(currency, existing);
  }

  return {
    byCurrency: Array.from(byCurr.values()).sort((a, b) => b.unpaidAmount - a.unpaidAmount),
    reversedExcluded,
    maxAgingDays,
  };
}

function summarizeReceiptsByCurrency(receipts: ThreeEReceiptRow[]): Array<{ currency: string; totalAmt: number; count: number }> {
  const m = new Map<string, { currency: string; totalAmt: number; count: number }>();
  for (const r of receipts) {
    if (r.rcptAmt === null || !Number.isFinite(r.rcptAmt)) continue;
    const c = r.currency?.trim() ? r.currency.trim().toUpperCase() : 'No Currency';
    const e = m.get(c) ?? { currency: c, totalAmt: 0, count: 0 };
    e.totalAmt = Math.round((e.totalAmt + r.rcptAmt) * 100) / 100;
    e.count++;
    m.set(c, e);
  }
  return Array.from(m.values()).sort((a, b) => b.totalAmt - a.totalAmt);
}

export function computeMatterActivity(
  matters: ThreeEMatterIndexRow[],
  timecards: ThreeETimecardRow[],
  dormancyDays = 365
): {
  items: MatterActivityItem[];
  dormantCount: number;
  byTimekeeper: Array<{
    timekeeperIndex: number;
    lastWorkDate: string | null;
    activeMattersCount: number;
    entryCount: number;
    totalHrs: number;
  }>;
} {
  const tcByMatter = new Map<number, ThreeETimecardRow[]>();
  const tkStats = new Map<
    number,
    { lastWorkDate: string | null; matters: Set<number>; entryCount: number; totalHrs: number }
  >();

  for (const tc of timecards) {
    if (tc.matterIndex !== null) {
      const arr = tcByMatter.get(tc.matterIndex) ?? [];
      arr.push(tc);
      tcByMatter.set(tc.matterIndex, arr);
    }
    if (tc.timekeeperIndex !== null) {
      const s = tkStats.get(tc.timekeeperIndex) ?? {
        lastWorkDate: null,
        matters: new Set<number>(),
        entryCount: 0,
        totalHrs: 0,
      };
      s.entryCount++;
      s.totalHrs = Math.round((s.totalHrs + (tc.workHrs ?? 0)) * 100) / 100;
      if (tc.matterIndex !== null) s.matters.add(tc.matterIndex);
      if (tc.workDate && (!s.lastWorkDate || tc.workDate > s.lastWorkDate)) s.lastWorkDate = tc.workDate;
      tkStats.set(tc.timekeeperIndex, s);
    }
  }

  const nowMs = Date.now();
  const items: MatterActivityItem[] = matters.map((m) => {
    const tcs = tcByMatter.get(m.mattIndex) ?? [];
    let lastWorkDate: string | null = null;
    const tkSet = new Set<number>();
    for (const t of tcs) {
      if (t.timekeeperIndex !== null) tkSet.add(t.timekeeperIndex);
      if (t.workDate && (!lastWorkDate || t.workDate > lastWorkDate)) lastWorkDate = t.workDate;
    }
    const daysSinceLastWork = lastWorkDate ? computeAgingDays(lastWorkDate, nowMs) : null;
    const isDormant = timecards.length > 0 && (daysSinceLastWork === null || daysSinceLastWork >= dormancyDays);
    return {
      mattIndex: m.mattIndex,
      matterNumber: m.matterNumber,
      clientIndex: m.clientIndex,
      displayName: m.displayName,
      lastWorkDate,
      daysSinceLastWork,
      activeTimekeeperIndices: Array.from(tkSet).sort((a, b) => a - b),
      entryCount: tcs.length,
      isDormant,
    };
  });

  const byTimekeeper = Array.from(tkStats.entries())
    .map(([timekeeperIndex, s]) => ({
      timekeeperIndex,
      lastWorkDate: s.lastWorkDate,
      activeMattersCount: s.matters.size,
      entryCount: s.entryCount,
      totalHrs: s.totalHrs,
    }))
    .sort((a, b) => (b.lastWorkDate ?? '').localeCompare(a.lastWorkDate ?? ''));

  return {
    items,
    dormantCount: items.filter((i) => i.isDormant).length,
    byTimekeeper,
  };
}

export async function getClientBusinessIntelSummary(params: {
  pool?: Pool | null;
  clientNumber?: string | null;
  entityNo?: number | null;
  clientIndex?: number | null;
}): Promise<ClientCreditAndDossierIntel> {
  const snap = loadLocalBusinessIntel();
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = snap.instanceId || previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;
  const { byIndex, byNumber, byEntityNo } = buildListingClientMaps();

  let clientIndex: number | null = params.clientIndex ?? null;
  let clientNumber: string | null = params.clientNumber?.trim() || null;
  let entityNo: number | null = params.entityNo ?? null;

  if (clientIndex === null && clientNumber) {
    const found = byNumber.get(clientNumber.toLowerCase());
    if (found) {
      clientIndex = found.clientIndex;
      if (entityNo === null) entityNo = found.entityNo;
    }
  }
  if (clientIndex === null && entityNo !== null) {
    const found = byEntityNo.get(entityNo);
    if (found) {
      clientIndex = found.clientIndex;
      if (!clientNumber) clientNumber = found.clientNumber;
    }
  }

  const allInvoices = await loadInvoicesForInstance(params.pool, instanceId);
  const { enrichedInvoices, thirdPartyPayors } = enrichInvoicesWithRelationships({
    invoices: allInvoices,
    matters: snap.matters,
    payors: snap.payors,
    clientByIndex: byIndex,
  });

  const clientInvoices =
    clientIndex !== null
      ? enrichedInvoices.filter((inv) => inv.resolvedClientIndex === clientIndex)
      : [];
  const unpaid = summarizeUnpaidByCurrency(clientInvoices);
  const clientTpp =
    clientIndex !== null
      ? thirdPartyPayors.filter((t) => t.leadClientIndex === clientIndex)
      : [];

  // Verified Site -> Address enrichment
  const addrMap = new Map<number, ThreeEAddressRow>();
  for (const a of snap.addresses) addrMap.set(a.addrIndex, a);

  const entitySites =
    entityNo !== null ? snap.sites.filter((s) => s.entityIndex === entityNo && s.addressIndex !== null) : [];
  const verifiedAddresses = entitySites
    .map((s) => {
      const a = addrMap.get(s.addressIndex!);
      if (!a || (!a.formatted && !a.email)) return null;
      return {
        addrIndex: a.addrIndex,
        description: s.description,
        formatted: a.formatted,
        country: a.country,
        email: a.email,
        isDefault: s.isDefault,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));

  // Matter activity & active working fee-earners for this client
  const clientMatters =
    clientIndex !== null ? snap.matters.filter((m) => m.clientIndex === clientIndex) : [];
  const clientMatterIds = new Set(clientMatters.map((m) => m.mattIndex));
  const clientTcs = snap.timecards.filter((t) => t.matterIndex !== null && clientMatterIds.has(t.matterIndex));
  const activity = computeMatterActivity(clientMatters, clientTcs);

  const hasVerifiedData =
    clientInvoices.length > 0 || verifiedAddresses.length > 0 || clientMatters.length > 0;

  return {
    hasVerifiedData,
    clientIndex,
    clientNumber,
    entityNo,
    unpaidByCurrency: unpaid.byCurrency,
    reversedInvoicesExcluded: unpaid.reversedExcluded,
    maxAgingDays: unpaid.maxAgingDays,
    creditHoldRecommended: unpaid.maxAgingDays > 90 && unpaid.byCurrency.length > 0,
    thirdPartyPayorCount: clientTpp.length,
    thirdPartyPayors: clientTpp.slice(0, 10),
    verifiedAddresses,
    activeWorkingTimekeepers: activity.byTimekeeper.slice(0, 10).map((t) => ({
      timekeeperIndex: t.timekeeperIndex,
      lastWorkDate: t.lastWorkDate,
      entryCount: t.entryCount,
      totalHrs: t.totalHrs,
    })),
    dormantMattersCount: activity.dormantCount,
    recentReceiptsByCurrency: summarizeReceiptsByCurrency(snap.receipts),
    note: hasVerifiedData
      ? 'Derived from verified InvMaster (IsReversed excluded), Matter/Payor joins, Site→Address, and TimeCard data.'
      : 'No synced InvMaster/Site/Address records matched this client yet. Sync from IT → 3E Pilot & Readiness.',
  };
}

export interface AffiliationLookupResult {
  status: 'ok' | 'not_synced' | 'missing_identifier' | 'unmatched_client';
  message: string;
  intelStats: {
    lastSyncedAt: string | null;
    sites: number;
    addresses: number;
    payors: number;
    clientsInListing: number;
  };
  resolvedClient: {
    clientIndex: number | null;
    clientNumber: string | null;
    entityNo: number | null;
    name: string | null;
  } | null;
  signals: AffiliationSignal[];
}

function normalizeClientNumberKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/^0+(?=\d)/, '');
}

function maskedMatchKey(raw: string): string {
  return `masked:${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12)}`;
}

/**
 * Finds shared Site -> Address and shared Payor billing affiliations across clients.
 * Strictly Ethical Wall-safe: any counterparty that matches a walled entity/client is masked
 * and NEVER leaks names, numbers, or address details.
 * Returns structured status so callers never mistake unsynced data or missing IDs for "clear".
 */
export function findSharedAffiliationSignalsWithStatus(params: {
  clientNumber?: string | null;
  entityNo?: number | null;
  walledClientNumbers: Set<string>;
  walledEntityNumbers: Set<number>;
}): AffiliationLookupResult {
  const snap = loadLocalBusinessIntel();
  const { byIndex, byNumber, byEntityNo } = buildListingClientMaps();

  const intelStats = {
    lastSyncedAt: snap.lastSyncedAt,
    sites: snap.sites.length,
    addresses: snap.addresses.length,
    payors: snap.payors.length,
    clientsInListing: byIndex.size,
  };

  if (snap.sites.length === 0 && snap.addresses.length === 0 && snap.payors.length === 0) {
    return {
      status: 'not_synced',
      message:
        'Verified Elite 3E Business Intelligence data (Site, Address, Payor) has not been synced yet. Run "Sync Verified 3E Entities" under Audit, Security & Monitoring → 3E Pilot & Readiness (or directly below if authorized).',
      intelStats,
      resolvedClient: null,
      signals: [],
    };
  }

  const rawClientNumber = params.clientNumber?.trim() || '';
  const hasIdentifier = Boolean(rawClientNumber) || (params.entityNo !== null && params.entityNo !== undefined);
  if (!hasIdentifier) {
    return {
      status: 'missing_identifier',
      message:
        'No Elite 3E Client # or numeric Party Entity ID is linked on this request yet. Link a 3E client/party record first, then re-run this check.',
      intelStats,
      resolvedClient: null,
      signals: [],
    };
  }

  let targetClientIndex: number | null = null;
  let targetEntityNo: number | null = params.entityNo ?? null;
  let resolvedClient: AffiliationLookupResult['resolvedClient'] = null;

  if (rawClientNumber) {
    let c = byNumber.get(rawClientNumber.toLowerCase());
    if (!c) {
      const normKey = normalizeClientNumberKey(rawClientNumber);
      if (normKey) {
        const matches: Array<{ clientIndex: number; clientNumber: string; name: string; entityNo: number | null }> = [];
        for (const rec of byNumber.values()) {
          if (normalizeClientNumberKey(rec.clientNumber) === normKey) matches.push(rec);
        }
        if (matches.length === 1) c = matches[0];
      }
    }
    if (c) {
      targetClientIndex = c.clientIndex;
      if (targetEntityNo === null) targetEntityNo = c.entityNo;
      resolvedClient = {
        clientIndex: c.clientIndex,
        clientNumber: c.clientNumber,
        entityNo: c.entityNo,
        name: c.name,
      };
    }
  }
  if (targetClientIndex === null && targetEntityNo !== null) {
    const c = byEntityNo.get(targetEntityNo);
    if (c) {
      targetClientIndex = c.clientIndex;
      resolvedClient = {
        clientIndex: c.clientIndex,
        clientNumber: c.clientNumber,
        entityNo: c.entityNo,
        name: c.name,
      };
    }
  }

  const hasDirectSiteOrPayor =
    (targetEntityNo !== null &&
      (snap.sites.some((s) => s.entityIndex === targetEntityNo) ||
        snap.payors.some((p) => p.entityIndex === targetEntityNo))) ||
    (targetClientIndex !== null && snap.payors.some((p) => p.clientIndex === targetClientIndex));

  if (!resolvedClient && !hasDirectSiteOrPayor) {
    return {
      status: 'unmatched_client',
      message: `No synced 3E client, Site, or Payor record matched "${rawClientNumber || `Entity #${targetEntityNo}`}". Confirm the 3E Client # or refresh the 3E Listing & Business Intelligence syncs.`,
      intelStats,
      resolvedClient: null,
      signals: [],
    };
  }

  const signals: AffiliationSignal[] = [];
  const addrMap = new Map<number, ThreeEAddressRow>();
  for (const a of snap.addresses) addrMap.set(a.addrIndex, a);

  // 1. Shared Site -> Address across entities
  if (targetEntityNo !== null) {
    const targetAddrIds = new Set(
      snap.sites
        .filter((s) => s.entityIndex === targetEntityNo && s.addressIndex !== null)
        .map((s) => s.addressIndex!)
    );
    for (const s of snap.sites) {
      if (s.entityIndex === null || s.entityIndex === targetEntityNo || s.addressIndex === null) continue;
      if (!targetAddrIds.has(s.addressIndex)) continue;
      const otherClient = byEntityNo.get(s.entityIndex);
      const isWalled =
        params.walledEntityNumbers.has(s.entityIndex) ||
        Boolean(otherClient && params.walledClientNumbers.has(otherClient.clientNumber.toLowerCase()));
      const addr = addrMap.get(s.addressIndex);
      const rawAddrKey = `addr:${s.addressIndex}:${s.entityIndex}`;
      signals.push({
        kind: 'shared_address',
        masked: isWalled,
        matchKey: isWalled ? maskedMatchKey(rawAddrKey) : rawAddrKey,
        matchedClientNumber: isWalled ? null : otherClient?.clientNumber ?? null,
        matchedClientName: isWalled ? null : otherClient?.name ?? null,
        matchedEntityNo: isWalled ? null : s.entityIndex,
        detail: isWalled
          ? 'Restricted walled record shares a verified registered/billing address. Contact Conflicts Counsel.'
          : `Shares verified 3E Address #${s.addressIndex}${addr?.formatted ? ` (${addr.formatted})` : ''}.`,
        conflictsContact: isWalled ? 'Conflicts Counsel (walled record)' : undefined,
      });
    }
  }

  // 2. Shared Payor billing site or shared Payor entity across clients
  if (targetClientIndex !== null || targetEntityNo !== null) {
    const targetPayorSites = new Set(
      targetClientIndex !== null
        ? snap.payors
            .filter((p) => p.clientIndex === targetClientIndex && p.siteIndex !== null)
            .map((p) => p.siteIndex!)
        : []
    );
    const targetPayorEntities = new Set<number>();
    if (targetEntityNo !== null) targetPayorEntities.add(targetEntityNo);
    if (targetClientIndex !== null) {
      for (const p of snap.payors) {
        if (p.clientIndex === targetClientIndex && p.entityIndex !== null) {
          targetPayorEntities.add(p.entityIndex);
        }
      }
    }

    for (const p of snap.payors) {
      if (targetClientIndex !== null && (p.clientIndex === null || p.clientIndex === targetClientIndex)) continue;
      const siteShared = p.siteIndex !== null && targetPayorSites.has(p.siteIndex);
      const entityShared = p.entityIndex !== null && targetPayorEntities.has(p.entityIndex);
      if (!siteShared && !entityShared) continue;
      if (targetClientIndex === null && p.clientIndex === null) continue;
      const otherClient = p.clientIndex !== null ? byIndex.get(p.clientIndex) : undefined;
      const isWalled = Boolean(
        (otherClient && params.walledClientNumbers.has(otherClient.clientNumber.toLowerCase())) ||
          (otherClient?.entityNo !== null &&
            otherClient?.entityNo !== undefined &&
            params.walledEntityNumbers.has(otherClient.entityNo)) ||
          (p.entityIndex !== null && params.walledEntityNumbers.has(p.entityIndex))
      );
      const rawPayorKey = siteShared
        ? `payor-site:${p.siteIndex}:${p.clientIndex}`
        : `payor-entity:${p.entityIndex}:${p.clientIndex}`;
      signals.push({
        kind: 'shared_payor',
        masked: isWalled,
        matchKey: isWalled ? maskedMatchKey(rawPayorKey) : rawPayorKey,
        matchedClientNumber: isWalled ? null : otherClient?.clientNumber ?? null,
        matchedClientName: isWalled ? null : otherClient?.name ?? null,
        matchedEntityNo: isWalled ? null : otherClient?.entityNo ?? p.entityIndex ?? null,
        detail: isWalled
          ? 'Restricted walled billing payor relationship detected. Contact Conflicts Counsel.'
          : siteShared
            ? `Shares billing payor site #${p.siteIndex} (${p.displayName ?? `Payor #${p.payorIndex}`}).`
            : `Shares billing payor entity #${p.entityIndex} (${p.displayName ?? `Payor #${p.payorIndex}`}).`,
        conflictsContact: isWalled ? 'Conflicts Counsel (walled record)' : undefined,
      });
    }
  }

  // Deduplicate by matchKey
  const seen = new Set<string>();
  const deduped = signals.filter((sig) => {
    if (seen.has(sig.matchKey)) return false;
    seen.add(sig.matchKey);
    return true;
  });

  return {
    status: 'ok',
    message:
      deduped.length > 0
        ? `Found ${deduped.length} shared 3E affiliation signal${deduped.length === 1 ? '' : 's'} (${deduped.filter((s) => s.masked).length} masked by Ethical Wall).`
        : 'No shared 3E address or billing payor links found across currently synced records.',
    intelStats,
    resolvedClient,
    signals: deduped,
  };
}

export function findSharedAffiliationSignals(params: {
  clientNumber?: string | null;
  entityNo?: number | null;
  walledClientNumbers: Set<string>;
  walledEntityNumbers: Set<number>;
}): AffiliationSignal[] {
  return findSharedAffiliationSignalsWithStatus(params).signals;
}

export async function getBusinessIntelligenceOverview(pool?: Pool | null): Promise<BusinessIntelOverview> {
  const snap = loadLocalBusinessIntel();
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = snap.instanceId || previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;
  const { byIndex, byNumber, byEntityNo } = buildListingClientMaps();

  let cat: ReturnType<typeof loadLocalElite3ECatalog> | null = null;
  try {
    cat = loadLocalElite3ECatalog();
  } catch {
    cat = null;
  }

  const invoices = await loadInvoicesForInstance(pool, instanceId);
  const { enrichedInvoices, thirdPartyPayors } = enrichInvoicesWithRelationships({
    invoices,
    matters: snap.matters,
    payors: snap.payors,
    clientByIndex: byIndex,
    clientByEntityNo: byEntityNo,
  });

  // Reuse Master 3E Sync's already-synced arBilling rows automatically when InvMaster hasn't synced yet.
  const masterArRows = cat?.catalog?.arBilling ?? [];
  const masterArUnpaid = masterArRows.filter((r) => Number.isFinite(r.arBalanceAed) && r.arBalanceAed > 0);
  let unpaidByCurrency: CurrencyAmountSummary[] = [];
  let invoiceSource: 'invmaster' | 'master_ar_billing' | 'none' = 'none';
  let effectiveInvoiceCount = invoices.length;
  let reversedExcluded = 0;

  if (invoices.length > 0) {
    const unpaid = summarizeUnpaidByCurrency(enrichedInvoices);
    unpaidByCurrency = unpaid.byCurrency;
    reversedExcluded = unpaid.reversedExcluded;
    invoiceSource = 'invmaster';
  } else if (masterArUnpaid.length > 0) {
    const totalAmt = Math.round(masterArUnpaid.reduce((s, r) => s + r.arBalanceAed, 0) * 100) / 100;
    const maxAging = masterArUnpaid.reduce((m, r) => Math.max(m, Number.isFinite(r.overdueDays) ? r.overdueDays : 0), 0);
    unpaidByCurrency = [
      {
        currency: 'AED',
        unpaidAmount: totalAmt,
        invoiceCount: masterArUnpaid.length,
        oldestInvDate: null,
        maxAgingDays: maxAging,
      },
    ];
    effectiveInvoiceCount = masterArRows.length;
    invoiceSource = 'master_ar_billing';
  }

  // Reuse Master 3E Sync's matters automatically when BI matters haven't been synced yet.
  const masterMatters = cat?.catalog?.matters ?? [];
  const effectiveMatters: ThreeEMatterIndexRow[] =
    snap.matters.length > 0
      ? snap.matters
      : masterMatters.map((m, idx) => ({
          instanceId,
          mattIndex: idx + 1,
          matterId: m.matterNumber || null,
          matterNumber: m.matterNumber || null,
          clientIndex: null,
          displayName: m.title || m.matterNumber || null,
          isOpen: m.status === 'Open' ? true : m.status === 'Closed' ? false : null,
          e3ChangedAt: m.openDate ? String(m.openDate) : null,
        }));
  const mattersSource: 'bi_sync' | 'master_catalog' | 'none' =
    snap.matters.length > 0 ? 'bi_sync' : masterMatters.length > 0 ? 'master_catalog' : 'none';

  const activity = computeMatterActivity(effectiveMatters, snap.timecards);

  const tkLookup = new Map<string, { displayName: string; number: string | null }>();
  if (snap.timekeeperNames) {
    for (const [k, v] of Object.entries(snap.timekeeperNames)) {
      if (v?.displayName) tkLookup.set(k, v);
    }
  }
  try {
    const partnersSnap = loadLocalElite3EPartnersSnapshot();
    for (const p of partnersSnap.partners) {
      if (!p.displayName) continue;
      const rawIdx = p.rawJson?.TkprIndex ?? p.rawJson?.TimekeeperIndex;
      if (rawIdx !== undefined && rawIdx !== null && String(rawIdx).trim()) {
        const key = String(rawIdx).trim();
        if (!tkLookup.has(key)) tkLookup.set(key, { displayName: p.displayName, number: p.timekeeperId || null });
      }
      if (p.timekeeperId) {
        const numKey = p.timekeeperId.trim();
        if (!tkLookup.has(numKey)) tkLookup.set(numKey, { displayName: p.displayName, number: numKey });
        const stripped = numKey.replace(/^0+/, '');
        if (stripped && !tkLookup.has(stripped)) tkLookup.set(stripped, { displayName: p.displayName, number: numKey });
      }
    }
  } catch {
    // non-fatal partner lookup fallback
  }
  try {
    const indexNames = cat?.indexMaps?.timekeepers ?? {};
    for (const [idxKey, displayName] of Object.entries(indexNames)) {
      if (displayName && !tkLookup.has(idxKey)) {
        tkLookup.set(idxKey, { displayName, number: null });
      }
    }
    for (const t of cat?.catalog?.timekeepers ?? []) {
      if (!t.displayName) continue;
      if (t.timekeeperId && !tkLookup.has(t.timekeeperId)) {
        tkLookup.set(t.timekeeperId, { displayName: t.displayName, number: t.timekeeperId });
      }
      const stripped = t.timekeeperId ? t.timekeeperId.replace(/^0+/, '') : '';
      if (stripped && !tkLookup.has(stripped)) {
        tkLookup.set(stripped, { displayName: t.displayName, number: t.timekeeperId });
      }
    }
  } catch {
    // non-fatal catalog lookup fallback
  }

  const masterCatalogSyncedAt =
    cat?.meta?.syncedAtUtc ?? cat?.meta?.lastFullSyncAt ?? cat?.meta?.lastDeltaSyncAt ?? null;

  const masterMatterClientNumByNo = new Map<string, string>();
  const masterClientNameByNum = new Map<string, string>();
  for (const cm of cat?.catalog?.matters ?? []) {
    if (cm.matterNumber && cm.clientNumber) {
      masterMatterClientNumByNo.set(cm.matterNumber.trim().toLowerCase(), cm.clientNumber.trim());
    }
  }
  for (const cc of cat?.catalog?.clients ?? []) {
    if (cc.clientNumber && cc.nameEn) {
      masterClientNameByNum.set(cc.clientNumber.trim().toLowerCase(), cc.nameEn.trim());
    }
  }

  const enrichedDormant = activity.items
    .filter((i) => i.isDormant)
    .map((item) => {
      const fromIdx = item.clientIndex !== null ? byIndex.get(item.clientIndex) : undefined;
      const fallbackCliNum = item.matterNumber
        ? masterMatterClientNumByNo.get(item.matterNumber.trim().toLowerCase()) ?? null
        : null;
      const cliNum = fromIdx?.clientNumber ?? fallbackCliNum;
      const cliNumKey = cliNum ? cliNum.trim().toLowerCase() : '';
      const fromNum = cliNumKey ? byNumber.get(cliNumKey) : undefined;
      const cliName = fromIdx?.name ?? fromNum?.name ?? (cliNumKey ? masterClientNameByNum.get(cliNumKey) ?? null : null);
      return {
        ...item,
        clientNumber: cliNum ?? null,
        clientName: cliName ?? null,
      };
    })
    .sort((a, b) => {
      // Surface dormant matters with a real TimeCard lastWorkDate first (oldest/most inactive at top),
      // followed by matters with no synced TimeCard entries.
      const aHas = a.lastWorkDate !== null;
      const bHas = b.lastWorkDate !== null;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas) return (b.daysSinceLastWork ?? 0) - (a.daysSinceLastWork ?? 0);
      return (a.matterNumber ?? '').localeCompare(b.matterNumber ?? '');
    })
    .slice(0, 50);

  return {
    instanceId,
    hasData:
      effectiveInvoiceCount > 0 ||
      effectiveMatters.length > 0 ||
      snap.payors.length > 0 ||
      snap.addresses.length > 0 ||
      snap.receipts.length > 0 ||
      snap.timecards.length > 0,
    lastSyncedAt: snap.lastSyncedAt ?? masterCatalogSyncedAt,
    timecardEntityUsed: snap.timecardEntityUsed,
    invoiceSource,
    mattersSource,
    masterCatalogSyncedAt,
    counts: {
      invoices: effectiveInvoiceCount,
      reversedExcluded,
      thirdPartyPayorFlags: thirdPartyPayors.length,
      matters: effectiveMatters.length,
      dormantMatters: activity.dormantCount,
      payors: snap.payors.length,
      sites: snap.sites.length,
      addresses: snap.addresses.length,
      receipts: snap.receipts.length,
      timecards: snap.timecards.length,
    },
    unpaidByCurrency,
    receiptsByCurrency: summarizeReceiptsByCurrency(snap.receipts),
    thirdPartyPayors: thirdPartyPayors.slice(0, 25),
    dormantMattersSample: enrichedDormant,
    activeTimekeepersByIndex: activity.byTimekeeper.slice(0, 50).map((tk) => {
      const hit = tkLookup.get(String(tk.timekeeperIndex));
      return {
        ...tk,
        timekeeperNumber: hit?.number ?? null,
        displayName: hit?.displayName ?? null,
      };
    }),
    odataCountNote: 'Counts are computed locally from synced rows (API @odata.count is page-scoped and ignored).',
  };
}
