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
  matterNumber: string | null; // String — preserves leading zeroes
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
  leadClientIndex: number;
  leadClientNumber: string | null;
  leadClientName: string | null;
  payorClientIndex: number;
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
    lastWorkDate: string | null;
    activeMattersCount: number;
    entryCount: number;
    totalHrs: number;
  }>;
  odataCountNote: string;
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
    const payorClientIdx = payor?.clientIndex ?? inv.resolvedPayorClientIndex ?? null;
    const leadClient = leadClientIdx !== null ? params.clientByIndex.get(leadClientIdx) : undefined;
    const payorClient = payorClientIdx !== null ? params.clientByIndex.get(payorClientIdx) : undefined;

    const isThirdPartyPayor =
      leadClientIdx !== null && payorClientIdx !== null && leadClientIdx !== payorClientIdx;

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
        payorName: payor?.displayName ?? payorClient?.name ?? null,
        currency: inv.currency,
        balAmt: inv.balAmt,
        isPaid: inv.isPaid,
        invDate: inv.invDate,
        reason: `Billing payor client #${payorClient?.clientNumber ?? payorClientIdx} differs from lead matter client #${leadClient?.clientNumber ?? leadClientIdx} (UAE AML third-party payor flag).`,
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

  // 1. InvMaster (compound cursor, 401 refresh, atomic commit)
  let invoicesCommitted = 0;
  const invRes = await syncInvMasterBatchFromPreview({
    pool: params.pool,
    actorName: params.actorName,
    top: 100,
  });
  if (invRes.ok) {
    invoicesCommitted = invRes.rowsCommitted;
    if (invRes.rateLimitRemaining !== null) lastRate = invRes.rateLimitRemaining;
  } else if (invRes.error) {
    warnings.push(`InvMaster: ${invRes.error}`);
  }

  const extractRows = (data?: Record<string, unknown>): Record<string, unknown>[] => {
    const val = data?.value;
    if (!Array.isArray(val)) return [];
    return val.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  };

  // 2. Matter
  const matterRes = await executeSafeODataPreviewGet({
    urlOrPath: 'Matter?$select=MattIndex,MatterID,Number,Client,DisplayName,TimeStamp&$top=500',
    actorName: params.actorName,
  });
  if (matterRes.ok) {
    if (matterRes.rateLimitRemaining !== null) lastRate = matterRes.rateLimitRemaining;
    const rows: ThreeEMatterIndexRow[] = [];
    for (const r of extractRows(matterRes.data)) {
      const mattIndex = toInt(r.MattIndex);
      if (mattIndex === null) continue;
      rows.push({
        instanceId,
        mattIndex,
        matterId: toStr(r.MatterID),
        matterNumber: toStr(r.Number), // preserve leading zeroes!
        clientIndex: toInt(r.Client),
        displayName: toStr(r.DisplayName),
        isOpen: true,
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) snap.matters = rows;
  } else if (matterRes.error) {
    warnings.push(`Matter: ${matterRes.error}`);
  }

  // 3. Payor
  const payorRes = await executeSafeODataPreviewGet({
    urlOrPath: 'Payor?$select=PayorIndex,Client,Entity,Site,DisplayName,TimeStamp&$top=500',
    actorName: params.actorName,
  });
  if (payorRes.ok) {
    if (payorRes.rateLimitRemaining !== null) lastRate = payorRes.rateLimitRemaining;
    const rows: ThreeEPayorRow[] = [];
    for (const r of extractRows(payorRes.data)) {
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
    if (rows.length > 0) snap.payors = rows;
  } else if (payorRes.error) {
    warnings.push(`Payor: ${payorRes.error}`);
  }

  // 4. Site
  const siteRes = await executeSafeODataPreviewGet({
    urlOrPath: 'Site?$select=SiteIndex,Entity,Address,Description,IsDefault,TimeStamp&$top=500',
    actorName: params.actorName,
  });
  if (siteRes.ok) {
    if (siteRes.rateLimitRemaining !== null) lastRate = siteRes.rateLimitRemaining;
    const rows: ThreeESiteRow[] = [];
    for (const r of extractRows(siteRes.data)) {
      const siteIndex = toInt(r.SiteIndex);
      if (siteIndex === null) continue;
      rows.push({
        instanceId,
        siteIndex,
        entityIndex: toInt(r.Entity),
        addressIndex: toInt(r.Address),
        description: toStr(r.Description),
        isDefault: r.IsDefault === true || r.IsDefault === 1 || String(r.IsDefault).toLowerCase() === 'true',
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) snap.sites = rows;
  } else if (siteRes.error) {
    warnings.push(`Site: ${siteRes.error}`);
  }

  // 5. Address
  const addrRes = await executeSafeODataPreviewGet({
    urlOrPath: 'Address?$select=AddrIndex,Street,City,State,ZipCode,Country,Email,TimeStamp&$top=500',
    actorName: params.actorName,
  });
  if (addrRes.ok) {
    if (addrRes.rateLimitRemaining !== null) lastRate = addrRes.rateLimitRemaining;
    const rows: ThreeEAddressRow[] = [];
    for (const r of extractRows(addrRes.data)) {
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
        email: toStr(r.Email),
        formatted: formatAddress(parts),
        e3ChangedAt: toIso(r.TimeStamp),
      });
    }
    if (rows.length > 0) snap.addresses = rows;
  } else if (addrRes.error) {
    warnings.push(`Address: ${addrRes.error}`);
  }

  // 6. RcptMaster
  const rcptRes = await executeSafeODataPreviewGet({
    urlOrPath: 'RcptMaster?$select=RcptIndex,RcptDate,RcptAmt,Currency,TimeStamp&$orderby=RcptIndex desc&$top=200',
    actorName: params.actorName,
  });
  if (rcptRes.ok) {
    if (rcptRes.rateLimitRemaining !== null) lastRate = rcptRes.rateLimitRemaining;
    const rows: ThreeEReceiptRow[] = [];
    for (const r of extractRows(rcptRes.data)) {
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
    if (rows.length > 0) snap.receipts = rows;
  } else if (rcptRes.error) {
    warnings.push(`RcptMaster: ${rcptRes.error}`);
  }

  // 7. TimeCard / Timecard (PDF p.10 casing caveat — probe both!)
  let timecardEntityUsed: 'TimeCard' | 'Timecard' | null = snap.timecardEntityUsed;
  for (const entitySet of ['TimeCard', 'Timecard'] as const) {
    const tcRes = await executeSafeODataPreviewGet({
      urlOrPath: `${entitySet}?$select=TimeIndex,Matter,Timekeeper,WorkDate,WorkHrs,TimeStamp&$orderby=TimeIndex desc&$top=500`,
      actorName: params.actorName,
    });
    if (tcRes.ok) {
      if (tcRes.rateLimitRemaining !== null) lastRate = tcRes.rateLimitRemaining;
      timecardEntityUsed = entitySet;
      const rows: ThreeETimecardRow[] = [];
      for (const r of extractRows(tcRes.data)) {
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
      if (rows.length > 0) snap.timecards = rows;
      break;
    } else if (entitySet === 'Timecard' && tcRes.error) {
      warnings.push(`TimeCard/Timecard: ${tcRes.error}`);
    }
  }
  snap.timecardEntityUsed = timecardEntityUsed;
  snap.lastSyncedAt = new Date().toISOString();
  saveLocalBusinessIntelAtomic(snap);

  // Enrich locally persisted invoices with LeadMatter -> Client & DefPayor -> Payor -> Client third-party flags
  const { byIndex } = buildListingClientMaps();
  const localPilot = loadLocalPilotStore();
  const invKeys = Object.keys(localPilot.invoices).filter((k) => localPilot.invoices[k]?.instanceId === instanceId);
  if (invKeys.length > 0) {
    const enriched = enrichInvoicesWithRelationships({
      invoices: invKeys.map((k) => localPilot.invoices[k]!),
      matters: snap.matters,
      payors: snap.payors,
      clientByIndex: byIndex,
    });
    for (const inv of enriched.enrichedInvoices) {
      localPilot.invoices[`${inv.instanceId}:${inv.invIndex}`] = inv;
    }
    saveLocalPilotStoreAtomic(localPilot);
  }

  // Persist enriched lookup tables to PostgreSQL when available (parameterized)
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

async function persistBusinessIntelToDb(pool: Pool, snap: BusinessIntelSnapshot): Promise<void> {
  for (const m of snap.matters.slice(0, 500)) {
    await pool.query(
      `INSERT INTO public.elite3e_matters_index (instance_id, matt_index, matter_id, matter_number, client_index, display_name, is_open, e3_changed_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, matt_index) DO UPDATE SET
         matter_id = EXCLUDED.matter_id, matter_number = EXCLUDED.matter_number,
         client_index = EXCLUDED.client_index, display_name = EXCLUDED.display_name,
         e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [m.instanceId, m.mattIndex, m.matterId, m.matterNumber, m.clientIndex, m.displayName, m.isOpen, m.e3ChangedAt]
    );
  }
  for (const p of snap.payors.slice(0, 500)) {
    await pool.query(
      `INSERT INTO public.elite3e_payors (instance_id, payor_index, client_index, entity_index, site_index, display_name, e3_changed_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, payor_index) DO UPDATE SET
         client_index = EXCLUDED.client_index, entity_index = EXCLUDED.entity_index,
         site_index = EXCLUDED.site_index, display_name = EXCLUDED.display_name,
         e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [p.instanceId, p.payorIndex, p.clientIndex, p.entityIndex, p.siteIndex, p.displayName, p.e3ChangedAt]
    );
  }
  for (const a of snap.addresses.slice(0, 500)) {
    await pool.query(
      `INSERT INTO public.elite3e_addresses (instance_id, addr_index, street, city, state, zip_code, country, email, formatted, e3_changed_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, addr_index) DO UPDATE SET
         street = EXCLUDED.street, city = EXCLUDED.city, state = EXCLUDED.state,
         zip_code = EXCLUDED.zip_code, country = EXCLUDED.country, email = EXCLUDED.email,
         formatted = EXCLUDED.formatted, e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [a.instanceId, a.addrIndex, a.street, a.city, a.state, a.zipCode, a.country, a.email, a.formatted, a.e3ChangedAt]
    );
  }
  for (const s of snap.sites.slice(0, 500)) {
    await pool.query(
      `INSERT INTO public.elite3e_sites (instance_id, site_index, entity_index, address_index, description, is_default, e3_changed_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, site_index) DO UPDATE SET
         entity_index = EXCLUDED.entity_index, address_index = EXCLUDED.address_index,
         description = EXCLUDED.description, is_default = EXCLUDED.is_default,
         e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [s.instanceId, s.siteIndex, s.entityIndex, s.addressIndex, s.description, s.isDefault, s.e3ChangedAt]
    );
  }
  for (const r of snap.receipts.slice(0, 200)) {
    await pool.query(
      `INSERT INTO public.elite3e_receipts (instance_id, rcpt_index, rcpt_date, rcpt_amt, currency, e3_changed_at, synced_at)
       VALUES ($1,$2,$3::timestamptz,$4,$5,$6::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, rcpt_index) DO UPDATE SET
         rcpt_date = EXCLUDED.rcpt_date, rcpt_amt = EXCLUDED.rcpt_amt,
         currency = EXCLUDED.currency, e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [r.instanceId, r.rcptIndex, r.rcptDate, r.rcptAmt, r.currency, r.e3ChangedAt]
    );
  }
  for (const t of snap.timecards.slice(0, 500)) {
    await pool.query(
      `INSERT INTO public.elite3e_timecards (instance_id, time_index, matter_index, timekeeper_index, work_date, work_hrs, e3_changed_at, synced_at)
       VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7::timestamptz,timezone('utc', now()))
       ON CONFLICT (instance_id, time_index) DO UPDATE SET
         matter_index = EXCLUDED.matter_index, timekeeper_index = EXCLUDED.timekeeper_index,
         work_date = EXCLUDED.work_date, work_hrs = EXCLUDED.work_hrs,
         e3_changed_at = EXCLUDED.e3_changed_at, synced_at = timezone('utc', now())`,
      [t.instanceId, t.timeIndex, t.matterIndex, t.timekeeperIndex, t.workDate, t.workHrs, t.e3ChangedAt]
    );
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
    const currency = (inv.currency || 'UNKNOWN').toUpperCase();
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
    const c = (r.currency || 'UNKNOWN').toUpperCase();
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
  const { byIndex } = buildListingClientMaps();

  const invoices = await loadInvoicesForInstance(pool, instanceId);
  const { enrichedInvoices, thirdPartyPayors } = enrichInvoicesWithRelationships({
    invoices,
    matters: snap.matters,
    payors: snap.payors,
    clientByIndex: byIndex,
  });
  const unpaid = summarizeUnpaidByCurrency(enrichedInvoices);
  const activity = computeMatterActivity(snap.matters, snap.timecards);

  return {
    instanceId,
    hasData:
      invoices.length > 0 ||
      snap.matters.length > 0 ||
      snap.payors.length > 0 ||
      snap.addresses.length > 0 ||
      snap.receipts.length > 0 ||
      snap.timecards.length > 0,
    lastSyncedAt: snap.lastSyncedAt,
    timecardEntityUsed: snap.timecardEntityUsed,
    counts: {
      invoices: invoices.length,
      reversedExcluded: unpaid.reversedExcluded,
      thirdPartyPayorFlags: thirdPartyPayors.length,
      matters: snap.matters.length,
      dormantMatters: activity.dormantCount,
      payors: snap.payors.length,
      sites: snap.sites.length,
      addresses: snap.addresses.length,
      receipts: snap.receipts.length,
      timecards: snap.timecards.length,
    },
    unpaidByCurrency: unpaid.byCurrency,
    receiptsByCurrency: summarizeReceiptsByCurrency(snap.receipts),
    thirdPartyPayors: thirdPartyPayors.slice(0, 25),
    dormantMattersSample: activity.items.filter((i) => i.isDormant).slice(0, 15),
    activeTimekeepersByIndex: activity.byTimekeeper.slice(0, 50),
    odataCountNote: 'Counts are computed locally from synced rows (API @odata.count is page-scoped and ignored).',
  };
}
