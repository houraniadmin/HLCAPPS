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
import { getActiveDbPool, isPostgresOnlyMode } from './db.ts';
import {
  countNexlWhoKnowsPg,
  ensureNexlTablesPg,
  loadNexlTablesFromDb,
  saveNexlDetailEnrichmentPg,
  upsertNexlActivitiesBatchPg,
  upsertNexlCheckpointFullPg,
  upsertNexlCompaniesBatchPg,
  upsertNexlContactsBatchPg,
  upsertNexlEmployeesBatchPg,
  upsertNexlMeetingsBatchPg,
  upsertNexlOpportunitiesBatchPg,
  upsertNexlProjectsBatchPg,
  upsertNexlRelationshipPartnersBatchPg,
  type NexlDetailEntityType,
} from './nexlPgSync.ts';
import {
  fetchNexlActivitiesPage,
  fetchNexlContactsPage,
  fetchNexlMeetingsPage,
  fetchNexlOpportunitiesPage,
  fetchNexlProjectsPage,
  fetchNexlRelationshipPartnersPage,
  getCachedContactTypeFields,
  getNexlConfigStatus,
  probeNexlRelationshipPartners,
  probeNexlWhoKnows,
  probeNexlWhoKnowsWithEmail,
} from './nexlConnector.ts';

/**
 * NEXL CRM & BD Intelligence Store (Dual-Mode: PostgreSQL + AES-256-GCM Local Tables)
 *
 * Key invariants:
 *  - All IDs & trackingNumber values preserved as opaque strings (e.g. "0993").
 *  - Money.cents stored as BigInt string + currency isoCode + exponent (never mixed across FX).
 *  - Source timestamps preserved in UTC ISO strings (converted to GST in UI only).
 *  - Null primaryOwner preserved strictly as null (never invented).
 *  - sourceEventReference protected via hash/encryption and never leaked to standard UI/exports.
 *  - whoKnows (requires filter.connectionCategory) and companyRelationshipPartners are active and ready;
 *    and derived meeting/activity/opportunity relationships provide verified alternatives.
 */

export type NexlCollectionName =
  | 'opportunities'
  | 'projects'
  | 'activities'
  | 'companies'
  | 'contacts'
  | 'meetings'
  | 'relationshipPartners';

export interface NexlCompanyRecord {
  id: string;
  name: string;
  domain: string | null;
  openOpportunityCount: number | null;
  website: string | null;
  description: string | null;
  numberOfEmployees: number | null;
  linkedinUrl: string | null;
  lastSeenAt: string;
}

export interface NexlEmployeeRecord {
  id: string;
  email: string | null;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  departmentName: string | null;
  officeName: string | null;
  lastSeenAt: string;
}

export interface NexlContactRecord {
  id: string;
  personId: string | null;
  primaryEmail: string | null;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  department: string | null;
  office: string | null;
  linkedinUrl: string | null;
  isArchived: boolean;
  isKeyContact: boolean;
  companyIds: string[];
  companyNames: string[];
  contactTypes?: string[];
  sourceCreatedAt: string | null;
  lastSeenAt: string;
}

export interface NexlOpportunityRecord {
  id: string;
  trackingNumber: string | null;
  title: string | null;
  date: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  companyId: string | null;
  companyName: string | null;
  companyDomain: string | null;
  assignedToId: string | null;
  assignedToName: string | null;
  assignedToEmail: string | null;
  assignedToTitle: string | null;
  proposedFeeCents: string | null;
  proposedFeeFormatted: string | null;
  currencyCode: string | null;
  currencyName: string | null;
  currencySymbol: string | null;
  currencyExponent: number | null;
  statusId: string | null;
  statusName: string | null;
  statusOutcome: string | null;
  statusPosition: number | null;
  statusStarting: boolean | null;
  lastSeenAt: string;
}

export interface NexlActivityRecord {
  id: string;
  activityTitle: string | null;
  category: string | null;
  description: string | null;
  interactionOn: string | null;
  contactsInvolvedCount: number;
  contactsInvolvedNames: string[];
  involvedCompanyIds: string[];
  involvedCompanyNames: string[];
  staffInvolvedNames: string[];
  dataQualityFlags: string[];
  lastSeenAt: string;
}

export interface NexlProjectRecord {
  id: string;
  title: string;
  workspaceTypeLabel: string | null;
  teamMembersCount: number | null;
  namedMemberCount: number | null;
  firmWide: boolean | null;
  apiEnabled: boolean | null;
  readOnly: boolean | null;
  nexlApps: boolean | null;
  primaryOwnerId: string | null;
  primaryOwnerName: string | null;
  createdById: string | null;
  createdByEmail: string | null;
  createdByName: string | null;
  createdByTitle: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  lastSeenAt: string;
}

export interface NexlMeetingRecord {
  id: string;
  title: string | null;
  displayTitle: string | null;
  startTime: string | null;
  endTime: string | null;
  isCancelled: boolean;
  sourceEventRefHash: string | null; // never expose raw sourceEventReference in standard UI
  organizerId: string | null;
  organizerEmail: string | null;
  organizerName: string | null;
  organizerTitle: string | null;
  associatedContactsCount: number;
  associatedContactNames: string[];
  associatedCompanyIds: string[];
  associatedCompanyNames: string[];
  lastSeenAt: string;
}

export interface NexlSyncCheckpoint {
  entityName: NexlCollectionName;
  status: 'idle' | 'syncing' | 'completed' | 'partial' | 'error';
  lastSyncedMode?: 'full' | 'delta';
  lastPageSynced: number;
  perPage?: number;
  totalPages: number | null;
  totalEntries: number | null;
  lastTotalEntries?: number | null;
  highWatermarkAt?: string | null;
  lastDeltaNewOrUpdated?: number | null;
  lastDeltaRunAt?: string | null;
  rowsStored: number;
  lastRequestId: string | null;
  lastError: string | null;
  lastSyncedAt: string | null;
}

export interface NexlRelationshipPartnerRecord {
  id: string;
  companyId: string | null;
  companyName: string | null;
  companyDomain: string | null;
  employeeId: string | null;
  employeeName: string | null;
  employeeEmail: string | null;
  employeeTitle: string | null;
  interactionsTotal: number | null;
  lastInteractionAt: string | null;
  discardedAt: string | null;
  lastSeenAt: string;
}

export interface NexlDiagnosticProbeResult {
  probeId: 'whoknows_baseline' | 'whoknows_email_filter' | 'company_relationship_partners';
  label: string;
  ok: boolean;
  httpStatus: number;
  requestId: string | null;
  timestampUtc: string;
  sampleCount: number | null;
  totalEntries: number | null;
  errorMessage: string | null;
  testedInput?: string | null;
}

export interface NexlWhoKnowsState {
  status: 'blocked' | 'available' | 'error';
  relationshipPartnersStatus: 'unknown' | 'available' | 'error';
  lastCheckedAt: string | null;
  lastHttpStatus: number | null;
  lastRequestId: string | null;
  lastError: string | null;
  knownVendorRefs: Array<{ testId: string; timestampUtc: string; requestId: string; error: string }>;
  diagnostics: NexlDiagnosticProbeResult[];
}

export interface NexlRuntimeSyncStatus {
  running: boolean;
  cancelRequested: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  activeCollection: NexlCollectionName | null;
  activePage: number;
  activeTotalPages: number | null;
  triggeredBy: string | null;
  warnings: string[];
}

const TABLES_DIR = path.join(resolvePrivateStorageRoot(), 'tables');
const FILE_MAP = {
  companies: path.join(TABLES_DIR, 'nexl_companies.json'),
  employees: path.join(TABLES_DIR, 'nexl_employees.json'),
  contacts: path.join(TABLES_DIR, 'nexl_contacts.json'),
  opportunities: path.join(TABLES_DIR, 'nexl_opportunities.json'),
  activities: path.join(TABLES_DIR, 'nexl_activities.json'),
  projects: path.join(TABLES_DIR, 'nexl_projects.json'),
  meetings: path.join(TABLES_DIR, 'nexl_meetings.json'),
  relationshipPartners: path.join(TABLES_DIR, 'nexl_relationship_partners.json'),
  checkpoints: path.join(TABLES_DIR, 'nexl_sync_checkpoints.json'),
  whoKnows: path.join(TABLES_DIR, 'nexl_whoknows_status.json'),
} as const;

const KNOWN_WHO_KNOWS_REFS = [
  {
    testId: 'Test 52',
    timestampUtc: '2026-12-26T00:51:49Z',
    requestId: 'd481ee99-5a53-4d45-808c-4ec259cf09b3',
    error: 'HTTP 500 - Something has gone wrong (unfiltered baseline)',
  },
  {
    testId: 'Test 53',
    timestampUtc: '2026-12-26T00:52:47Z',
    requestId: 'c5e47812-3794-4d15-8a2b-dcc017d420b1',
    error: 'HTTP 500 - Something has gone wrong (minimal _typename)',
  },
];

function defaultCheckpoints(): Record<NexlCollectionName, NexlSyncCheckpoint> {
  const mk = (entityName: NexlCollectionName): NexlSyncCheckpoint => ({
    entityName,
    status: 'idle',
    lastPageSynced: 0,
    totalPages: null,
    totalEntries: null,
    rowsStored: 0,
    lastRequestId: null,
    lastError: null,
    lastSyncedAt: null,
  });
  return {
    opportunities: mk('opportunities'),
    projects: mk('projects'),
    activities: mk('activities'),
    companies: mk('companies'),
    contacts: mk('contacts'),
    meetings: mk('meetings'),
    relationshipPartners: mk('relationshipPartners'),
  };
}

function defaultWhoKnows(): NexlWhoKnowsState {
  return {
    status: 'available',
    relationshipPartnersStatus: 'available',
    lastCheckedAt: null,
    lastHttpStatus: null,
    lastRequestId: null,
    lastError: null,
    knownVendorRefs: [],
    diagnostics: [],
  };
}

// In-memory hydrated cache (persisted encrypted on disk & synced to PostgreSQL when available)
const mem = {
  loaded: false,
  companies: new Map<string, NexlCompanyRecord>(),
  employees: new Map<string, NexlEmployeeRecord>(),
  contacts: new Map<string, NexlContactRecord>(),
  opportunities: new Map<string, NexlOpportunityRecord>(),
  activities: new Map<string, NexlActivityRecord>(),
  projects: new Map<string, NexlProjectRecord>(),
  meetings: new Map<string, NexlMeetingRecord>(),
  relationshipPartners: new Map<string, NexlRelationshipPartnerRecord>(),
  checkpoints: defaultCheckpoints(),
  whoKnows: defaultWhoKnows(),
  whoKnowsRowCount: 0,
};

const syncStatus: NexlRuntimeSyncStatus = {
  running: false,
  cancelRequested: false,
  startedAt: null,
  finishedAt: null,
  activeCollection: null,
  activePage: 0,
  activeTotalPages: null,
  triggeredBy: null,
  warnings: [],
};

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (isPostgresOnlyMode()) return fallback;
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = readEncryptedTextFile(filePath);
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[nexlStore] Read failed (${path.basename(filePath)}):`, redactAllSecrets((err as Error).message));
    return fallback;
  }
}

function writeJsonFile(filePath: string, payload: unknown): void {
  if (isPostgresOnlyMode()) return;
  try {
    fs.mkdirSync(TABLES_DIR, { recursive: true, mode: 0o700 });
    writeEncryptedTextFileAtomic(filePath, JSON.stringify(payload));
  } catch (err) {
    console.warn(`[nexlStore] Save failed (${path.basename(filePath)}):`, redactAllSecrets((err as Error).message));
  }
}

export function ensureNexlStoreLoaded(): void {
  if (mem.loaded) return;
  mem.loaded = true;
  if (isPostgresOnlyMode()) {
    refreshCompanyCounts();
    return;
  }
  for (const r of readJsonFile<NexlCompanyRecord[]>(FILE_MAP.companies, [])) mem.companies.set(r.id, r);
  for (const r of readJsonFile<NexlEmployeeRecord[]>(FILE_MAP.employees, [])) mem.employees.set(r.id, r);
  for (const r of readJsonFile<NexlContactRecord[]>(FILE_MAP.contacts, [])) mem.contacts.set(r.id, r);
  for (const r of readJsonFile<NexlOpportunityRecord[]>(FILE_MAP.opportunities, [])) mem.opportunities.set(r.id, r);
  for (const r of readJsonFile<NexlActivityRecord[]>(FILE_MAP.activities, [])) mem.activities.set(r.id, r);
  for (const r of readJsonFile<NexlProjectRecord[]>(FILE_MAP.projects, [])) mem.projects.set(r.id, r);
  for (const r of readJsonFile<NexlMeetingRecord[]>(FILE_MAP.meetings, [])) mem.meetings.set(r.id, r);
  for (const r of readJsonFile<NexlRelationshipPartnerRecord[]>(FILE_MAP.relationshipPartners, [])) mem.relationshipPartners.set(r.id, r);
  const cp = readJsonFile<Partial<Record<NexlCollectionName, NexlSyncCheckpoint>>>(FILE_MAP.checkpoints, {});
  const defaults = defaultCheckpoints();
  for (const k of Object.keys(defaults) as NexlCollectionName[]) {
    if (cp[k]) mem.checkpoints[k] = { ...defaults[k], ...cp[k] };
  }
  const wk = readJsonFile<Partial<NexlWhoKnowsState> | null>(FILE_MAP.whoKnows, null);
  if (wk) {
    const isStalePreFix =
      wk.lastHttpStatus === 500 && (!wk.lastCheckedAt || wk.lastCheckedAt < '2026-12-27T00:00:00Z');
    mem.whoKnows = isStalePreFix
      ? {
          ...defaultWhoKnows(),
          diagnostics: Array.isArray(wk.diagnostics) ? wk.diagnostics : [],
        }
      : {
          ...defaultWhoKnows(),
          ...wk,
          knownVendorRefs: [],
          diagnostics: Array.isArray(wk.diagnostics) ? wk.diagnostics : [],
        };
  }
  refreshCompanyCounts();
}

function refreshCompanyCounts(): void {
  mem.checkpoints.companies.rowsStored = mem.companies.size;
  mem.checkpoints.opportunities.rowsStored = mem.opportunities.size;
  mem.checkpoints.projects.rowsStored = mem.projects.size;
  mem.checkpoints.activities.rowsStored = mem.activities.size;
  mem.checkpoints.contacts.rowsStored = mem.contacts.size;
  mem.checkpoints.meetings.rowsStored = mem.meetings.size;
  mem.checkpoints.relationshipPartners.rowsStored = mem.relationshipPartners.size;
}

let nexlSnapshotTableEnsured = false;

async function ensureNexlSnapshotTablePg(pool: Pool): Promise<boolean> {
  if (nexlSnapshotTableEnsured) return true;
  try {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS public.app_nexl_snapshots (
        collection_name TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      )`
    );
    nexlSnapshotTableEnsured = true;
    return true;
  } catch (err) {
    console.warn(
      '[nexlStore] Could not ensure PostgreSQL snapshot table:',
      redactAllSecrets((err as Error).message)
    );
    return false;
  }
}

async function persistNexlSnapshotPg(
  name: keyof typeof FILE_MAP,
  payload: unknown,
  rowCount: number
): Promise<void> {
  const pool = getActiveDbPool();
  if (!pool) return;
  try {
    const ready = await ensureNexlSnapshotTablePg(pool);
    if (!ready) return;
    await pool.query(
      `INSERT INTO public.app_nexl_snapshots (collection_name, payload, row_count, updated_at)
       VALUES ($1, $2::jsonb, $3, timezone('utc', now()))
       ON CONFLICT (collection_name) DO UPDATE SET
         payload = EXCLUDED.payload,
         row_count = EXCLUDED.row_count,
         updated_at = EXCLUDED.updated_at`,
      [name, JSON.stringify(payload), rowCount]
    );
  } catch (err) {
    console.warn(
      `[nexlStore] PostgreSQL snapshot save failed (${name}):`,
      redactAllSecrets((err as Error).message)
    );
  }
}

export async function hydrateNexlStoreFromDb(pool: Pool | null): Promise<{
  restored: string[];
  totalRows: number;
}> {
  ensureNexlStoreLoaded();
  if (!pool) return { restored: [], totalRows: 0 };
  const restored: string[] = [];
  let totalRows = 0;
  try {
    // 1. Primary source of truth: normalized public.nexl_* PostgreSQL tables with RLS
    const dbTables = await loadNexlTablesFromDb(pool);
    const loadMap = <T extends { id: string }>(
      name: keyof typeof FILE_MAP & ('companies' | 'employees' | 'contacts' | 'opportunities' | 'activities' | 'projects' | 'meetings' | 'relationshipPartners'),
      rows: T[]
    ) => {
      if (rows.length === 0) return;
      const target = mem[name] as unknown as Map<string, T>;
      for (const r of rows) target.set(r.id, r);
      writeJsonFile(FILE_MAP[name], Array.from(target.values()));
      restored.push(name);
      totalRows += rows.length;
    };
    loadMap('companies', dbTables.companies);
    loadMap('employees', dbTables.employees);
    loadMap('contacts', dbTables.contacts);
    loadMap('opportunities', dbTables.opportunities);
    loadMap('activities', dbTables.activities);
    loadMap('projects', dbTables.projects);
    loadMap('meetings', dbTables.meetings);
    loadMap('relationshipPartners', dbTables.relationshipPartners);

    const defaults = defaultCheckpoints();
    let cpRestored = false;
    for (const k of Object.keys(defaults) as NexlCollectionName[]) {
      const incoming = dbTables.checkpoints[k];
      if (!incoming) continue;
      const hasInfo = incoming.status !== 'idle' || incoming.rowsStored > 0 || Boolean(incoming.lastSyncedAt) || Boolean(incoming.highWatermarkAt);
      if (!hasInfo) continue;
      mem.checkpoints[k] = { ...defaults[k], ...incoming };
      cpRestored = true;
    }
    if (cpRestored) restored.push('checkpoints');
    try {
      mem.whoKnowsRowCount = await countNexlWhoKnowsPg(pool);
    } catch {
      // ignore if table not ready
    }

    // 2. One-time fallback/migration from legacy app_nexl_snapshots if normalized tables were empty
    const ready = await ensureNexlSnapshotTablePg(pool);
    if (!ready) {
      refreshCompanyCounts();
      if (restored.length > 0) {
        console.info(`[NEXL] Hydrated ${totalRows} record(s) across ${restored.length} PostgreSQL table(s) (${restored.join(', ')}).`);
      }
      return { restored, totalRows };
    }
    const res = await pool.query<{ collection_name: string; payload: unknown; row_count: number }>(
      `SELECT collection_name, payload, row_count FROM public.app_nexl_snapshots`
    );
    const dbNames = new Set(res.rows.map((r) => r.collection_name));
    for (const row of res.rows) {
      const name = row.collection_name as keyof typeof FILE_MAP;
      if (!(name in FILE_MAP)) continue;
      if (name === 'checkpoints') {
        const cp = row.payload as Partial<Record<NexlCollectionName, NexlSyncCheckpoint>>;
        if (cp && typeof cp === 'object') {
          const defaults = defaultCheckpoints();
          let changed = false;
          for (const k of Object.keys(defaults) as NexlCollectionName[]) {
            const incoming = cp[k];
            if (!incoming) continue;
            const incomingHasData =
              incoming.status !== 'idle' ||
              (incoming.rowsStored ?? 0) > 0 ||
              Boolean(incoming.lastSyncedAt);
            if (!incomingHasData) continue;
            const localIsIdle = mem.checkpoints[k].status === 'idle' && (mem.checkpoints[k].rowsStored ?? 0) === 0;
            const incomingIsNewer = Boolean(
              incoming.lastSyncedAt &&
                (!mem.checkpoints[k].lastSyncedAt || incoming.lastSyncedAt > mem.checkpoints[k].lastSyncedAt!)
            );
            if (localIsIdle || incomingIsNewer) {
              mem.checkpoints[k] = { ...defaults[k], ...incoming };
              changed = true;
            }
          }
          if (changed) {
            writeJsonFile(FILE_MAP.checkpoints, mem.checkpoints);
            restored.push('checkpoints');
          }
        }
        continue;
      }
      if (name === 'whoKnows') {
        const wk = row.payload as Partial<NexlWhoKnowsState>;
        if (wk && typeof wk === 'object') {
          const isStalePreFix =
            wk.lastHttpStatus === 500 && (!wk.lastCheckedAt || wk.lastCheckedAt < '2026-12-27T00:00:00Z');
          const hasDiagnostics = Array.isArray(wk.diagnostics) && wk.diagnostics.length > 0;
          const isNewer = Boolean(wk.lastCheckedAt && wk.lastCheckedAt > (mem.whoKnows.lastCheckedAt ?? ''));
          if (!isStalePreFix && ((mem.whoKnows.diagnostics.length === 0 && hasDiagnostics) || isNewer)) {
            mem.whoKnows = {
              ...defaultWhoKnows(),
              ...wk,
              knownVendorRefs: [],
              diagnostics: Array.isArray(wk.diagnostics) ? wk.diagnostics : [],
            };
            writeJsonFile(FILE_MAP.whoKnows, mem.whoKnows);
            restored.push('whoKnows');
          }
        }
        continue;
      }
      const targetMap = mem[name] as Map<string, { id?: string }>;
      if (Array.isArray(row.payload) && row.payload.length > 0 && targetMap.size === 0) {
        for (const item of row.payload as Array<{ id?: string }>) {
          if (item && typeof item === 'object' && typeof item.id === 'string') {
            targetMap.set(item.id, item);
          }
        }
        writeJsonFile(FILE_MAP[name], Array.from(targetMap.values()));
        restored.push(name);
        totalRows += targetMap.size;
      }
    }

    // 3. Ensure any records restored from legacy snapshots or local dev cache are backfilled into real PostgreSQL tables
    const allKeys = Object.keys(FILE_MAP) as Array<keyof typeof FILE_MAP>;
    for (const k of allKeys) {
      if (k === 'checkpoints' && dbTables.checkpoints && Object.keys(dbTables.checkpoints).length === 0) {
        for (const cp of Object.values(mem.checkpoints)) {
          if (cp.status !== 'idle' || cp.rowsStored > 0 || cp.lastSyncedAt) {
            await upsertNexlCheckpointFullPg(pool, cp).catch(() => {});
          }
        }
      } else if (k === 'companies' && dbTables.companies.length === 0 && mem.companies.size > 0) {
        await upsertNexlCompaniesBatchPg(pool, Array.from(mem.companies.values())).catch(() => {});
      } else if (k === 'employees' && dbTables.employees.length === 0 && mem.employees.size > 0) {
        await upsertNexlEmployeesBatchPg(pool, Array.from(mem.employees.values())).catch(() => {});
      } else if (k === 'contacts' && dbTables.contacts.length === 0 && mem.contacts.size > 0) {
        await upsertNexlContactsBatchPg(pool, Array.from(mem.contacts.values())).catch(() => {});
      } else if (k === 'opportunities' && dbTables.opportunities.length === 0 && mem.opportunities.size > 0) {
        await upsertNexlOpportunitiesBatchPg(pool, Array.from(mem.opportunities.values())).catch(() => {});
      } else if (k === 'activities' && dbTables.activities.length === 0 && mem.activities.size > 0) {
        await upsertNexlActivitiesBatchPg(pool, Array.from(mem.activities.values())).catch(() => {});
      } else if (k === 'projects' && dbTables.projects.length === 0 && mem.projects.size > 0) {
        await upsertNexlProjectsBatchPg(pool, Array.from(mem.projects.values())).catch(() => {});
      } else if (k === 'meetings' && dbTables.meetings.length === 0 && mem.meetings.size > 0) {
        await upsertNexlMeetingsBatchPg(pool, Array.from(mem.meetings.values())).catch(() => {});
      } else if (k === 'relationshipPartners' && dbTables.relationshipPartners.length === 0 && mem.relationshipPartners.size > 0) {
        await upsertNexlRelationshipPartnersBatchPg(pool, Array.from(mem.relationshipPartners.values())).catch(() => {});
      }
      if (!isPostgresOnlyMode() && !dbNames.has(k)) {
        if (k === 'checkpoints') {
          const hasAny = Object.values(mem.checkpoints).some((c) => c.rowsStored > 0 || c.status !== 'idle');
          if (hasAny) void persistNexlSnapshotPg('checkpoints', mem.checkpoints, 0);
        } else if (k === 'whoKnows') {
          if (mem.whoKnows.diagnostics.length > 0) void persistNexlSnapshotPg('whoKnows', mem.whoKnows, mem.whoKnows.diagnostics.length);
        }
      }
    }

    if (restored.length > 0) {
      refreshCompanyCounts();
      writeJsonFile(FILE_MAP.checkpoints, mem.checkpoints);
      console.info(
        `[NEXL] Hydrated ${totalRows} record(s) across ${restored.length} PostgreSQL table(s) (${restored.join(', ')}).`
      );
    }
  } catch (err) {
    console.warn(
      '[nexlStore] hydrateNexlStoreFromDb warning:',
      redactAllSecrets((err as Error).message)
    );
  }
  return { restored, totalRows };
}

function saveCollection(name: keyof typeof FILE_MAP): void {
  if (name === 'checkpoints') {
    refreshCompanyCounts();
    writeJsonFile(FILE_MAP.checkpoints, mem.checkpoints);
    return;
  }
  if (name === 'whoKnows') {
    writeJsonFile(FILE_MAP.whoKnows, mem.whoKnows);
    void persistNexlSnapshotPg('whoKnows', mem.whoKnows, mem.whoKnows.diagnostics.length);
    return;
  }
  const rows = Array.from((mem[name] as Map<string, unknown>).values());
  writeJsonFile(FILE_MAP[name], rows);
}

function asStr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
}

function asInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return null;
}

function asBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  return null;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asIso(v: unknown): string | null {
  const s = asStr(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

function hashProtectedRef(raw: string | null): string | null {
  if (!raw) return null;
  return `sha256:${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)}`;
}

/**
 * Exact BigInt integer-cents conversion to decimal numeric string (zero float precision loss).
 */
export function centsToDecimalString(centsStr: string | null, exponent: number | null): string | null {
  if (!centsStr || !/^-?\d+$/.test(centsStr.trim())) return null;
  const exp = typeof exponent === 'number' && exponent >= 0 && exponent <= 6 ? exponent : 2;
  const raw = BigInt(centsStr.trim());
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const divisor = 10n ** BigInt(exp);
  const whole = abs / divisor;
  const frac = abs % divisor;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fracStr = exp > 0 ? `.${frac.toString().padStart(exp, '0')}` : '';
  return `${negative ? '-' : ''}${wholeStr}${fracStr}`;
}

export function sumCentsByCurrency(opps: NexlOpportunityRecord[]): Array<{
  currencyCode: string;
  currencySymbol: string | null;
  exponent: number;
  totalCents: string;
  formattedTotal: string;
  count: number;
}> {
  const buckets = new Map<
    string,
    { currencyCode: string; currencySymbol: string | null; exponent: number; total: bigint; count: number }
  >();
  for (const o of opps) {
    const code = o.currencyCode?.trim() ? o.currencyCode.trim().toUpperCase() : 'No Currency';
    const exp = typeof o.currencyExponent === 'number' && o.currencyExponent >= 0 && o.currencyExponent <= 6 ? o.currencyExponent : 2;
    const b = buckets.get(code) ?? {
      currencyCode: code,
      currencySymbol: o.currencySymbol,
      exponent: exp,
      total: 0n,
      count: 0,
    };
    b.count += 1;
    if (o.proposedFeeCents && /^-?\d+$/.test(o.proposedFeeCents.trim())) {
      b.total += BigInt(o.proposedFeeCents.trim());
    }
    buckets.set(code, b);
  }
  return Array.from(buckets.values())
    .sort((a, b) => b.count - a.count || a.currencyCode.localeCompare(b.currencyCode))
    .map((b) => ({
      currencyCode: b.currencyCode,
      currencySymbol: b.currencySymbol,
      exponent: b.exponent,
      totalCents: b.total.toString(),
      formattedTotal: `${b.currencyCode} ${centsToDecimalString(b.total.toString(), b.exponent) ?? '0.00'}`,
      count: b.count,
    }));
}

function detectActivityDateAnomaly(title: string | null, description: string | null, interactionOn: string | null): string[] {
  const flags: string[] = [];
  if (!interactionOn) return flags;
  const dt = new Date(interactionOn);
  if (Number.isNaN(dt.getTime())) return flags;
  const eventYear = dt.getUTCFullYear();
  const text = `${title ?? ''} ${description ?? ''}`;
  const matches = text.match(/\b(202[0-9]|203[0-5])\b/g);
  if (matches && matches.some((m) => Number.parseInt(m, 10) !== eventYear)) {
    const mentioned = Array.from(new Set(matches)).join('/');
    flags.push(`YEAR_MISMATCH:timestamp=${eventYear},label=${mentioned}`);
  }
  return flags;
}

function upsertCompanyFromPartial(input: {
  id?: string | null;
  name?: string | null;
  domain?: string | null;
  openOpportunityCount?: number | null;
  website?: string | null;
  description?: string | null;
  numberOfEmployees?: number | null;
  linkedinUrl?: string | null;
  now: string;
}): void {
  if (!input.id) return;
  const existing = mem.companies.get(input.id);
  const name = input.name || existing?.name || input.domain || input.id;
  mem.companies.set(input.id, {
    id: input.id,
    name,
    domain: input.domain ?? existing?.domain ?? null,
    openOpportunityCount: input.openOpportunityCount ?? existing?.openOpportunityCount ?? null,
    website: input.website ?? existing?.website ?? null,
    description: input.description ?? existing?.description ?? null,
    numberOfEmployees: input.numberOfEmployees ?? existing?.numberOfEmployees ?? null,
    linkedinUrl: input.linkedinUrl ?? existing?.linkedinUrl ?? null,
    lastSeenAt: input.now,
  });
}

async function upsertOpportunityPg(pool: Pool, r: NexlOpportunityRecord): Promise<void> {
  const exp = typeof r.currencyExponent === 'number' && r.currencyExponent >= 0 && r.currencyExponent <= 6 ? r.currencyExponent : 2;
  const dec = centsToDecimalString(r.proposedFeeCents, exp);
  const numVal = dec ? dec.replace(/,/g, '') : null;
  await pool.query(
    `INSERT INTO public.nexl_opportunities (
      id, tracking_number, title, opp_date, source_created_at, source_updated_at,
      company_id, company_name, company_domain, assigned_to_id, assigned_to_name, assigned_to_email,
      proposed_fee_cents, proposed_fee_formatted, currency_code, currency_name, currency_symbol, currency_exponent,
      proposed_fee_amount, status_id, status_name, status_outcome, status_position, status_starting, last_seen_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25
    ) ON CONFLICT (id) DO UPDATE SET
      tracking_number = EXCLUDED.tracking_number,
      title = EXCLUDED.title,
      opp_date = EXCLUDED.opp_date,
      source_updated_at = EXCLUDED.source_updated_at,
      company_id = EXCLUDED.company_id,
      company_name = EXCLUDED.company_name,
      company_domain = EXCLUDED.company_domain,
      assigned_to_id = EXCLUDED.assigned_to_id,
      assigned_to_name = EXCLUDED.assigned_to_name,
      assigned_to_email = EXCLUDED.assigned_to_email,
      proposed_fee_cents = EXCLUDED.proposed_fee_cents,
      proposed_fee_formatted = EXCLUDED.proposed_fee_formatted,
      currency_code = EXCLUDED.currency_code,
      currency_name = EXCLUDED.currency_name,
      currency_symbol = EXCLUDED.currency_symbol,
      currency_exponent = EXCLUDED.currency_exponent,
      proposed_fee_amount = EXCLUDED.proposed_fee_amount,
      status_id = EXCLUDED.status_id,
      status_name = EXCLUDED.status_name,
      status_outcome = EXCLUDED.status_outcome,
      status_position = EXCLUDED.status_position,
      status_starting = EXCLUDED.status_starting,
      last_seen_at = EXCLUDED.last_seen_at,
      updated_at = EXCLUDED.updated_at`,
    [
      r.id, r.trackingNumber, r.title, r.date, r.createdAt, r.updatedAt,
      r.companyId, r.companyName, r.companyDomain, r.assignedToId, r.assignedToName, r.assignedToEmail,
      r.proposedFeeCents, r.proposedFeeFormatted, r.currencyCode, r.currencyName, r.currencySymbol, r.currencyExponent,
      numVal, r.statusId, r.statusName, r.statusOutcome, r.statusPosition, r.statusStarting, r.lastSeenAt,
    ]
  );
}

async function persistCheckpointPg(pool: Pool, cp: NexlSyncCheckpoint): Promise<void> {
  await upsertNexlCheckpointFullPg(pool, cp);
}

export function setNexlWhoKnowsRowCount(count: number): void {
  mem.whoKnowsRowCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
}

export function getNexlSyncSnapshot() {
  ensureNexlStoreLoaded();
  return {
    config: getNexlConfigStatus(),
    syncStatus: { ...syncStatus },
    checkpoints: Object.values(mem.checkpoints),
    whoKnows: mem.whoKnows,
    counts: {
      companies: mem.companies.size,
      employees: mem.employees.size,
      contacts: mem.contacts.size,
      opportunities: mem.opportunities.size,
      activities: mem.activities.size,
      projects: mem.projects.size,
      meetings: mem.meetings.size,
      relationshipPartners: mem.relationshipPartners.size,
      whoKnows: mem.whoKnowsRowCount,
    },
  };
}

export function getNexlCollectionArrays() {
  ensureNexlStoreLoaded();
  return {
    companies: Array.from(mem.companies.values()),
    employees: Array.from(mem.employees.values()),
    contacts: Array.from(mem.contacts.values()),
    opportunities: Array.from(mem.opportunities.values()),
    activities: Array.from(mem.activities.values()),
    projects: Array.from(mem.projects.values()),
    meetings: Array.from(mem.meetings.values()),
    relationshipPartners: Array.from(mem.relationshipPartners.values()),
  };
}

function strOrNull(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s || null;
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export async function persistNexlEntityDetailUpdate(
  pool: Pool | null,
  entity: NexlDetailEntityType,
  id: string,
  fields: Record<string, unknown>,
  sourceQuery: string | null,
  enrichedAt: string
): Promise<{ savedToPg: boolean }> {
  ensureNexlStoreLoaded();
  if (entity === 'company') {
    const rec = mem.companies.get(id);
    if (rec) {
      rec.name = strOrNull(fields['info.name'] ?? fields.name) ?? rec.name;
      rec.domain = strOrNull(fields.domain) ?? rec.domain;
      rec.website = strOrNull(fields['info.website'] ?? fields.website) ?? rec.website;
      rec.description = strOrNull(fields['info.description'] ?? fields.description) ?? rec.description;
      rec.numberOfEmployees =
        numOrNull(fields['info.numberOfEmployees'] ?? fields.numberOfEmployees) ?? rec.numberOfEmployees;
      rec.linkedinUrl = strOrNull(fields['info.linkedinUrl'] ?? fields.linkedinUrl) ?? rec.linkedinUrl;
      rec.openOpportunityCount =
        numOrNull(fields.openOpportunityCount) ?? rec.openOpportunityCount;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlCompaniesBatchPg(pool, [rec]);
    }
  } else if (entity === 'contact') {
    const rec = mem.contacts.get(id);
    if (rec) {
      rec.displayName = strOrNull(fields['info.displayName'] ?? fields.displayName) ?? rec.displayName;
      rec.firstName = strOrNull(fields['info.firstName'] ?? fields.firstName) ?? rec.firstName;
      rec.lastName = strOrNull(fields['info.lastName'] ?? fields.lastName) ?? rec.lastName;
      rec.jobTitle = strOrNull(fields['info.jobTitle'] ?? fields.jobTitle) ?? rec.jobTitle;
      rec.department = strOrNull(fields['info.department'] ?? fields.department) ?? rec.department;
      rec.office = strOrNull(fields['info.office'] ?? fields.office) ?? rec.office;
      rec.linkedinUrl = strOrNull(fields['info.linkedinUrl'] ?? fields.linkedinUrl) ?? rec.linkedinUrl;
      rec.primaryEmail = strOrNull(fields.primaryEmail) ?? rec.primaryEmail;
      if (typeof fields.isKeyContact === 'boolean') rec.isKeyContact = fields.isKeyContact;
      if (typeof fields.isArchived === 'boolean') rec.isArchived = fields.isArchived;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlContactsBatchPg(pool, [rec]);
    }
  } else if (entity === 'opportunity') {
    const rec = mem.opportunities.get(id);
    if (rec) {
      rec.title = strOrNull(fields.title) ?? rec.title;
      rec.trackingNumber = strOrNull(fields.trackingNumber) ?? rec.trackingNumber;
      rec.updatedAt = strOrNull(fields.updatedAt) ?? rec.updatedAt;
      rec.assignedToTitle = strOrNull(fields['assignedTo.jobTitle']) ?? rec.assignedToTitle;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlOpportunitiesBatchPg(pool, [rec]);
    }
  } else if (entity === 'project') {
    const rec = mem.projects.get(id);
    if (rec) {
      rec.title = strOrNull(fields.title) ?? rec.title;
      rec.workspaceTypeLabel = strOrNull(fields.workspaceTypeLabel) ?? rec.workspaceTypeLabel;
      rec.teamMembersCount = numOrNull(fields.teamMembersCount) ?? rec.teamMembersCount;
      rec.namedMemberCount = numOrNull(fields.namedMemberCount) ?? rec.namedMemberCount;
      if (typeof fields.firmWide === 'boolean') rec.firmWide = fields.firmWide;
      if (typeof fields.apiEnabled === 'boolean') rec.apiEnabled = fields.apiEnabled;
      if (typeof fields.readOnly === 'boolean') rec.readOnly = fields.readOnly;
      rec.updatedAt = strOrNull(fields.updatedAt) ?? rec.updatedAt;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlProjectsBatchPg(pool, [rec]);
    }
  } else if (entity === 'activity') {
    const rec = mem.activities.get(id);
    if (rec) {
      rec.activityTitle = strOrNull(fields.activityTitle) ?? rec.activityTitle;
      rec.category = strOrNull(fields.category) ?? rec.category;
      rec.description = strOrNull(fields.description) ?? rec.description;
      rec.interactionOn = strOrNull(fields.interactionOn) ?? rec.interactionOn;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlActivitiesBatchPg(pool, [rec]);
    }
  } else if (entity === 'meeting') {
    const rec = mem.meetings.get(id);
    if (rec) {
      rec.title = strOrNull(fields.title) ?? rec.title;
      rec.displayTitle = strOrNull(fields.displayTitle) ?? rec.displayTitle;
      rec.startTime = strOrNull(fields.startTime) ?? rec.startTime;
      rec.endTime = strOrNull(fields.endTime) ?? rec.endTime;
      if (typeof fields.isCancelled === 'boolean') rec.isCancelled = fields.isCancelled;
      rec.lastSeenAt = enrichedAt;
      if (pool) await upsertNexlMeetingsBatchPg(pool, [rec]);
    }
  }

  let savedToPg = false;
  if (pool) {
    savedToPg = await saveNexlDetailEnrichmentPg(pool, entity, id, {
      enrichedAt,
      sourceQuery,
      fields,
    });
  }
  return { savedToPg };
}

export function requestCancelNexlSync(): boolean {
  if (!syncStatus.running) return false;
  syncStatus.cancelRequested = true;
  return true;
}

export async function runNexlWhoKnowsProbe(sampleContactEmail?: string): Promise<NexlWhoKnowsState> {
  ensureNexlStoreLoaded();
  const diagnostics: NexlDiagnosticProbeResult[] = [];

  // Probe 1: whoKnows baseline with required connectionCategory: EMPLOYEES
  const baseRes = await probeNexlWhoKnows('EMPLOYEES');
  diagnostics.push({
    probeId: 'whoknows_baseline',
    label: 'whoKnows(filter: { connectionCategory: EMPLOYEES })',
    ok: baseRes.ok,
    httpStatus: baseRes.httpStatus,
    requestId: baseRes.requestId,
    timestampUtc: baseRes.timestampUtc,
    sampleCount: null,
    totalEntries: baseRes.data?.whoKnows?.pageInfo?.totalEntries ?? null,
    errorMessage: baseRes.ok ? null : baseRes.errorMessage ?? 'Probe failed',
  });

  // Probe 2: whoKnows with contact email + required connectionCategory: EMPLOYEES
  const fallbackEmail = Array.from(mem.contacts.values()).find((c) => c.primaryEmail && c.primaryEmail.includes('@'))?.primaryEmail ?? '';
  const targetEmail = (sampleContactEmail ?? '').trim() || fallbackEmail;
  let emailRes: Awaited<ReturnType<typeof probeNexlWhoKnowsWithEmail>> | null = null;
  if (targetEmail && targetEmail.includes('@')) {
    emailRes = await probeNexlWhoKnowsWithEmail(targetEmail, 'EMPLOYEES');
    const maskedEmail = targetEmail.replace(/(^[^@]{2})[^@]*(@.*)$/, '$1***$2');
    diagnostics.push({
      probeId: 'whoknows_email_filter',
      label: 'whoKnows(contactUid: email, filter: { connectionCategory: EMPLOYEES })',
      ok: emailRes.ok,
      httpStatus: emailRes.httpStatus,
      requestId: emailRes.requestId,
      timestampUtc: emailRes.timestampUtc,
      sampleCount: Array.isArray(emailRes.data?.whoKnows?.entries) ? emailRes.data.whoKnows.entries.length : null,
      totalEntries: emailRes.data?.whoKnows?.pageInfo?.totalEntries ?? null,
      errorMessage: emailRes.ok ? null : emailRes.errorMessage ?? 'Probe failed',
      testedInput: maskedEmail,
    });
  } else {
    diagnostics.push({
      probeId: 'whoknows_email_filter',
      label: 'whoKnows(contactUid: email, filter: { connectionCategory: EMPLOYEES })',
      ok: false,
      httpStatus: 0,
      requestId: null,
      timestampUtc: new Date().toISOString(),
      sampleCount: null,
      totalEntries: null,
      errorMessage: 'Provide a sample contact email (or sync contacts first) to test email-based whoKnows lookup.',
    });
  }

  // Probe 3: companyRelationshipPartners (firm-wide partner relationships)
  const relRes = await probeNexlRelationshipPartners();
  diagnostics.push({
    probeId: 'company_relationship_partners',
    label: 'companyRelationshipPartners (firm-wide)',
    ok: relRes.ok,
    httpStatus: relRes.httpStatus,
    requestId: relRes.requestId,
    timestampUtc: relRes.timestampUtc,
    sampleCount: Array.isArray(relRes.data?.companyRelationshipPartners?.entries)
      ? relRes.data.companyRelationshipPartners.entries.length
      : null,
    totalEntries: relRes.data?.companyRelationshipPartners?.pageInfo?.totalEntries ?? null,
    errorMessage: relRes.ok ? null : relRes.errorMessage ?? 'Probe failed',
  });

  const bestWkOk = baseRes.ok || Boolean(emailRes?.ok);
  const chosenWk = emailRes?.ok ? emailRes : baseRes;
  const wkBlocked =
    !bestWkOk &&
    (chosenWk.httpStatus === 500 ||
      Boolean(chosenWk.errorMessage && /something has gone wrong/i.test(chosenWk.errorMessage)));

  mem.whoKnows = {
    status: bestWkOk ? 'available' : wkBlocked ? 'blocked' : 'error',
    relationshipPartnersStatus: relRes.ok ? 'available' : 'error',
    lastCheckedAt: relRes.timestampUtc,
    lastHttpStatus: chosenWk.httpStatus,
    lastRequestId: chosenWk.requestId,
    lastError: bestWkOk ? null : chosenWk.errorMessage ?? 'Probe failed',
    knownVendorRefs: [],
    diagnostics,
  };
  saveCollection('whoKnows');
  return mem.whoKnows;
}

function extractRowSourceTs(
  collection: Exclude<NexlCollectionName, 'companies'>,
  row: Record<string, unknown>
): string | null {
  if (collection === 'opportunities') return asIso(row.updatedAt) || asIso(row.date) || asIso(row.createdAt);
  if (collection === 'projects') return asIso(row.updatedAt) || asIso(row.createdAt);
  if (collection === 'activities') return asIso(row.interactionOn);
  if (collection === 'contacts') return asIso(row.createdAt);
  if (collection === 'relationshipPartners') return asIso(row.discardedAt);
  return asIso(row.startTime) || asIso(row.endTime);
}

function getExistingSourceTs(
  collection: Exclude<NexlCollectionName, 'companies'>,
  id: string
): string | null {
  if (collection === 'opportunities') {
    const r = mem.opportunities.get(id);
    return r ? r.updatedAt || r.date || r.createdAt : null;
  }
  if (collection === 'projects') {
    const r = mem.projects.get(id);
    return r ? r.updatedAt || r.createdAt : null;
  }
  if (collection === 'activities') return mem.activities.get(id)?.interactionOn ?? null;
  if (collection === 'contacts') return mem.contacts.get(id)?.sourceCreatedAt ?? null;
  if (collection === 'relationshipPartners') return mem.relationshipPartners.get(id)?.discardedAt ?? null;
  const m = mem.meetings.get(id);
  return m ? m.startTime || m.endTime : null;
}

function collectionHasId(collection: Exclude<NexlCollectionName, 'companies'>, id: string): boolean {
  return (mem[collection] as Map<string, unknown>).has(id);
}

const DELTA_OVERLAP_MS = 24 * 60 * 60 * 1000; // 24h overlap buffer for clock skew / same-day edits

async function syncOneCollection(params: {
  collection: Exclude<NexlCollectionName, 'companies'>;
  pool: Pool | null;
  resume: boolean;
  forceFull: boolean;
  onWarning: (w: string) => void;
}): Promise<void> {
  const { collection, resume, forceFull, onWarning } = params;
  const pool = params.pool ?? getActiveDbPool();
  if (pool) {
    await ensureNexlTablesPg(pool).catch(() => false);
  }
  const cp = mem.checkpoints[collection];
  const hasCompletedLocal =
    !forceFull &&
    (cp.status === 'completed' || Boolean(cp.highWatermarkAt)) &&
    (mem[collection] as Map<string, unknown>).size > 0;
  const isDeltaRun = hasCompletedLocal;
  const defaultPerPage = collection === 'contacts' || collection === 'meetings' ? 100 : 50;
  let page = !isDeltaRun && resume && cp.status === 'partial' && cp.lastPageSynced > 0 ? cp.lastPageSynced + 1 : 1;
  let perPage =
    !isDeltaRun && resume && cp.status === 'partial' && cp.perPage && cp.perPage >= 10 ? cp.perPage : defaultPerPage;
  let totalPages: number | null = cp.totalPages;
  const prevTotalEntries = cp.lastTotalEntries ?? cp.totalEntries;
  const prevWatermarkIso = cp.highWatermarkAt ?? null;
  const watermarkCutoffMs = prevWatermarkIso ? Date.parse(prevWatermarkIso) - DELTA_OVERLAP_MS : null;
  let maxWatermarkSeen: string | null = prevWatermarkIso;
  let deltaChangedTotal = 0;

  cp.perPage = perPage;
  cp.lastSyncedMode = isDeltaRun ? 'delta' : 'full';
  cp.status = 'syncing';
  cp.lastError = null;
  saveCollection('checkpoints');
  if (pool) await persistCheckpointPg(pool, cp).catch(() => {});

  let pagesDoneThisRun = 0;
  const MAX_PAGES_SAFETY = 5000;

  while (pagesDoneThisRun < MAX_PAGES_SAFETY) {
    if (syncStatus.cancelRequested) {
      cp.status = isDeltaRun ? 'completed' : 'partial';
      cp.lastError = isDeltaRun ? null : 'Sync paused by user; resume to continue.';
      saveCollection(collection);
      saveCollection('companies');
      saveCollection('employees');
      saveCollection('checkpoints');
      if (pool) await persistCheckpointPg(pool, cp).catch(() => {});
      return;
    }

    syncStatus.activeCollection = collection;
    syncStatus.activePage = page;
    syncStatus.activeTotalPages = totalPages;

    let pageChangedCount = 0;
    let pageAllOlderThanCutoff = true;
    const dirtyRowIds = new Set<string>();
    const dirtyCompanyIds = new Set<string>();
    const dirtyEmployeeIds = new Set<string>();
    const now = new Date().toISOString();
    let res;
    if (collection === 'opportunities') res = await fetchNexlOpportunitiesPage(page, perPage);
    else if (collection === 'projects') res = await fetchNexlProjectsPage(page, perPage);
    else if (collection === 'activities') res = await fetchNexlActivitiesPage(page, perPage);
    else if (collection === 'contacts') res = await fetchNexlContactsPage(page, perPage);
    else if (collection === 'relationshipPartners') res = await fetchNexlRelationshipPartnersPage(page, perPage);
    else res = await fetchNexlMeetingsPage(page, perPage);

    // Check pause IMMEDIATELY after network fetch returns so user never waits for another page
    if (syncStatus.cancelRequested) {
      cp.status = isDeltaRun ? 'completed' : 'partial';
      cp.lastError = isDeltaRun ? null : 'Sync paused by user; resume to continue.';
      saveCollection(collection);
      saveCollection('companies');
      saveCollection('employees');
      saveCollection('checkpoints');
      if (pool) await persistCheckpointPg(pool, cp).catch(() => {});
      return;
    }

    if (!res.ok) {
      const isSchemaError = /field .* doesn't exist|cannot query field|unknown argument/i.test(res.errorMessage ?? '');
      // Auto-step down page size once on page 1 if server dislikes large page (never on GraphQL schema errors)
      if (!isSchemaError && page === 1 && perPage > 25 && (res.httpStatus === 400 || res.httpStatus === 413 || res.httpStatus === 500)) {
        perPage = perPage === 100 ? 50 : 25;
        cp.perPage = perPage;
        onWarning(`${collection}: stepped down perPage to ${perPage} after HTTP ${res.httpStatus}.`);
        continue;
      }
      cp.status = isDeltaRun || cp.lastPageSynced > 0 ? (isDeltaRun ? 'completed' : 'partial') : 'error';
      cp.lastError = res.errorMessage ?? `HTTP ${res.httpStatus}`;
      cp.lastRequestId = res.requestId;
      saveCollection(collection);
      saveCollection('companies');
      saveCollection('checkpoints');
      if (pool) await persistCheckpointPg(pool, cp).catch(() => {});
      onWarning(`${collection} page ${page}: ${cp.lastError}`);
      return;
    }

    cp.lastRequestId = res.requestId;
    const rawData = res.data as Record<string, { entries?: Array<Record<string, unknown>>; pageInfo?: { totalEntries?: number; totalPages?: number } }>;
    const bucketKey =
      collection === 'opportunities' ? 'opportunitiesForGrid' :
      collection === 'activities' ? 'keyActivities' :
      collection === 'relationshipPartners' ? 'companyRelationshipPartners' : collection;
    const listObj = rawData?.[bucketKey];
    const entries = Array.isArray(listObj?.entries) ? listObj.entries : [];
    const pageInfo = listObj?.pageInfo;
    if (typeof pageInfo?.totalEntries === 'number') cp.totalEntries = pageInfo.totalEntries;
    if (typeof pageInfo?.totalPages === 'number') {
      cp.totalPages = pageInfo.totalPages;
      totalPages = pageInfo.totalPages;
    }

    for (const row of entries) {
      const id = asStr(row.id);
      if (!id) continue;

      const srcTs = extractRowSourceTs(collection, row);
      const existed = collectionHasId(collection, id);
      const prevTs = existed ? getExistingSourceTs(collection, id) : null;
      const isChanged = !existed || (srcTs && (!prevTs || srcTs > prevTs));
      if (isChanged) {
        pageChangedCount += 1;
        deltaChangedTotal += 1;
        dirtyRowIds.add(id);
      }
      if (srcTs && (!maxWatermarkSeen || srcTs > maxWatermarkSeen)) {
        maxWatermarkSeen = srcTs;
      }
      if (watermarkCutoffMs !== null && srcTs) {
        const ms = Date.parse(srcTs);
        if (Number.isFinite(ms) && ms > watermarkCutoffMs) {
          pageAllOlderThanCutoff = false;
        }
      } else {
        pageAllOlderThanCutoff = false;
      }

      if (collection === 'opportunities') {
        const company = asObj(row.company);
        const assignee = asObj(row.assignedTo);
        const fee = asObj(row.proposedFeeAmount);
        const curr = asObj(fee?.currency);
        const status = asObj(row.customStatus);
        const assigneeName = [asStr(assignee?.firstName), asStr(assignee?.lastName)].filter(Boolean).join(' ') || null;
        const companyId = asStr(company?.id);
        const companyName = asStr(company?.name);
        const companyDomain = asStr(company?.domain);
        upsertCompanyFromPartial({ id: companyId, name: companyName, domain: companyDomain, now });
        if (companyId && (isChanged || !isDeltaRun)) dirtyCompanyIds.add(companyId);
        const assigneeId = asStr(assignee?.id);
        if (assigneeId) {
          mem.employees.set(assigneeId, {
            id: assigneeId,
            email: asStr(assignee?.email),
            displayName: assigneeName,
            firstName: asStr(assignee?.firstName),
            lastName: asStr(assignee?.lastName),
            jobTitle: asStr(assignee?.jobTitle),
            departmentName: asStr(assignee?.departmentName),
            officeName: asStr(assignee?.officeName),
            lastSeenAt: now,
          });
          if (isChanged || !isDeltaRun) dirtyEmployeeIds.add(assigneeId);
        }
        const rec: NexlOpportunityRecord = {
          id,
          trackingNumber: asStr(row.trackingNumber), // preserves leading zeroes (e.g. "0993")
          title: asStr(row.title),
          date: asIso(row.date),
          createdAt: asIso(row.createdAt),
          updatedAt: asIso(row.updatedAt),
          companyId,
          companyName,
          companyDomain,
          assignedToId: asStr(assignee?.id),
          assignedToName: assigneeName,
          assignedToEmail: asStr(assignee?.email),
          assignedToTitle: asStr(assignee?.jobTitle),
          proposedFeeCents: asStr(fee?.cents),
          proposedFeeFormatted: asStr(fee?.format),
          currencyCode: asStr(curr?.isoCode),
          currencyName: asStr(curr?.name),
          currencySymbol: asStr(curr?.symbol),
          currencyExponent: asInt(curr?.exponent),
          statusId: asStr(status?.id),
          statusName: asStr(status?.name),
          statusOutcome: asStr(status?.outcome),
          statusPosition: asInt(status?.position),
          statusStarting: asBool(status?.startingStatus),
          lastSeenAt: now,
        };
        mem.opportunities.set(id, rec);
      } else if (collection === 'projects') {
        const owner = asObj(row.primaryOwner);
        const ownerInfo = asObj(owner?.info);
        const creator = asObj(row.createdBy);
        const creatorInfo = asObj(creator?.info);
        mem.projects.set(id, {
          id,
          title: asStr(row.title) || id,
          workspaceTypeLabel: asStr(row.workspaceTypeLabel),
          teamMembersCount: asInt(row.teamMembersCount),
          namedMemberCount: asInt(row.namedMemberCount),
          firmWide: asBool(row.firmWide),
          apiEnabled: asBool(row.apiEnabled),
          readOnly: asBool(row.readOnly),
          nexlApps: asBool(row.nexlApps),
          primaryOwnerId: asStr(owner?.id),
          primaryOwnerName: asStr(ownerInfo?.displayName), // null preserved cleanly
          createdById: asStr(creator?.id),
          createdByEmail: asStr(creator?.email),
          createdByName: asStr(creatorInfo?.displayName),
          createdByTitle: asStr(creatorInfo?.jobTitle),
          createdAt: asIso(row.createdAt),
          updatedAt: asIso(row.updatedAt),
          lastSeenAt: now,
        });
      } else if (collection === 'activities') {
        const title = asStr(row.activityTitle);
        const description = asStr(row.description);
        const interactionOn = asIso(row.interactionOn);
        const contactsArr = Array.isArray(row.contactsInvolved) ? row.contactsInvolved : [];
        const compsArr = Array.isArray(row.involvedCompanies) ? row.involvedCompanies : [];
        const staffArr = Array.isArray(row.staffInvolved) ? row.staffInvolved : [];
        const involvedCompanyIds: string[] = [];
        const involvedCompanyNames: string[] = [];
        for (const cRaw of compsArr) {
          const c = asObj(cRaw);
          const ci = asObj(c?.info);
          const cid = asStr(c?.id);
          const cname = asStr(ci?.name);
          if (cid) {
            involvedCompanyIds.push(cid);
            if (cname) involvedCompanyNames.push(cname);
            upsertCompanyFromPartial({ id: cid, name: cname, domain: asStr(c?.domain), now });
            if (isChanged || !isDeltaRun) dirtyCompanyIds.add(cid);
          }
        }
        mem.activities.set(id, {
          id,
          activityTitle: title,
          category: asStr(row.category),
          description,
          interactionOn,
          contactsInvolvedCount: contactsArr.length,
          contactsInvolvedNames: contactsArr
            .map((x) => {
              const o = asObj(x);
              const i = asObj(o?.info);
              return asStr(i?.displayName) || asStr(o?.primaryEmail);
            })
            .filter((x): x is string => Boolean(x))
            .slice(0, 10),
          involvedCompanyIds,
          involvedCompanyNames,
          staffInvolvedNames: staffArr
            .map((x) => {
              const o = asObj(x);
              const i = asObj(o?.info);
              return asStr(i?.displayName) || asStr(o?.email);
            })
            .filter((x): x is string => Boolean(x))
            .slice(0, 10),
          dataQualityFlags: detectActivityDateAnomaly(title, description, interactionOn),
          lastSeenAt: now,
        });
      } else if (collection === 'contacts') {
        const info = asObj(row.info);
        const compsArr = Array.isArray(row.companies)
          ? row.companies
          : row.company && typeof row.company === 'object'
            ? [row.company]
            : [];
        const companyIds: string[] = [];
        const companyNames: string[] = [];
        for (const cRaw of compsArr) {
          const c = asObj(cRaw);
          const ci = asObj(c?.info);
          const cid = asStr(c?.id);
          const cname = asStr(ci?.name);
          if (cid) {
            companyIds.push(cid);
            if (cname) companyNames.push(cname);
            upsertCompanyFromPartial({
              id: cid,
              name: cname,
              domain: asStr(c?.domain),
              openOpportunityCount: asInt(c?.openOpportunityCount),
              website: asStr(ci?.website),
              description: asStr(ci?.description),
              numberOfEmployees: asInt(ci?.numberOfEmployees),
              linkedinUrl: asStr(ci?.linkedinUrl),
              now,
            });
            if (isChanged || !isDeltaRun) dirtyCompanyIds.add(cid);
          }
        }
        const typeLabels = new Set<string>();
        const pushLabel = (val: unknown) => {
          if (typeof val === 'string') {
            const s = val.trim();
            if (
              s &&
              s.length <= 80 &&
              !/^https?:\/\//i.test(s) &&
              !/^\d{4}-\d{2}-\d{2}/.test(s) &&
              !(/^[A-Za-z0-9_-]{16,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s))
            ) {
              typeLabels.add(s);
            }
          } else if (Array.isArray(val)) {
            for (const item of val) pushLabel(item);
          } else if (val && typeof val === 'object') {
            const o = val as Record<string, unknown>;
            pushLabel(o.name ?? o.label ?? o.title ?? o.displayName ?? o.value ?? o.category ?? o.type ?? o.slug);
          }
        };
        const candidateKeys = new Set<string>([
          ...getCachedContactTypeFields(),
          'contactType',
          'contactTypes',
          'type',
          'types',
          'category',
          'categories',
          'tag',
          'tags',
          'list',
          'lists',
          'contactList',
          'contactLists',
          'segment',
          'segments',
          'label',
          'labels',
          'group',
          'groups',
          'classification',
          'relationshipType',
          'relationshipTypes',
        ]);
        for (const k of candidateKeys) {
          if (row[k] !== undefined && row[k] !== null) pushLabel(row[k]);
        }
        mem.contacts.set(id, {
          id,
          personId: asStr(row.personId),
          primaryEmail: asStr(row.primaryEmail),
          displayName: asStr(info?.displayName),
          firstName: asStr(info?.firstName),
          lastName: asStr(info?.lastName),
          jobTitle: asStr(info?.jobTitle),
          department: asStr(info?.department),
          office: asStr(info?.office),
          linkedinUrl: asStr(info?.linkedinUrl),
          isArchived: row.isArchived === true,
          isKeyContact: row.isKeyContact === true,
          companyIds,
          companyNames,
          contactTypes: Array.from(typeLabels).sort((a, b) => a.localeCompare(b)),
          sourceCreatedAt: asIso(row.createdAt),
          lastSeenAt: now,
        });
      } else if (collection === 'relationshipPartners') {
        const comp = asObj(row.company);
        const compInfo = asObj(comp?.info);
        const emp = asObj(row.employee);
        const empInfo = asObj(emp?.info);
        const cid = asStr(comp?.id);
        const cdomain = asStr(comp?.domain);
        const cname = asStr(compInfo?.name) ?? asStr(comp?.name) ?? cdomain;
        if (cid) {
          upsertCompanyFromPartial({ id: cid, name: cname, domain: cdomain, now });
          if (isChanged || !isDeltaRun) dirtyCompanyIds.add(cid);
        }
        const totalsObj = asObj(row.interactionsTotal);
        let apiTotal: number | null = null;
        if (totalsObj) {
          const vals = Object.values(totalsObj).map((v) => asInt(v)).filter((v): v is number => v !== null && v >= 0);
          if (vals.length > 0) apiTotal = vals.reduce((a, b) => a + b, 0);
        }
        const lastObj = asObj(row.interactionsLast);
        let lastIso: string | null = null;
        if (lastObj) {
          const dates = Object.values(lastObj).map((v) => asIso(v)).filter((v): v is string => Boolean(v)).sort();
          if (dates.length > 0) lastIso = dates[dates.length - 1];
        }
        mem.relationshipPartners.set(id, {
          id,
          companyId: cid,
          companyName: cname,
          companyDomain: cdomain,
          employeeId: asStr(emp?.id),
          employeeName: asStr(empInfo?.displayName) || asStr(emp?.email),
          employeeEmail: asStr(emp?.email),
          employeeTitle: asStr(empInfo?.jobTitle),
          interactionsTotal: apiTotal,
          lastInteractionAt: lastIso,
          discardedAt: asIso(row.discardedAt),
          lastSeenAt: now,
        });
      } else {
        // meetings
        const org = asObj(row.meetingOrganizer);
        const orgInfo = asObj(org?.info);
        const contactsArr = Array.isArray(row.contacts) ? row.contacts : [];
        const compsArr = Array.isArray(row.companies) ? row.companies : [];
        const associatedCompanyIds: string[] = [];
        const associatedCompanyNames: string[] = [];
        for (const cRaw of compsArr) {
          const c = asObj(cRaw);
          const ci = asObj(c?.info);
          const cid = asStr(c?.id);
          const cname = asStr(ci?.name);
          if (cid) {
            associatedCompanyIds.push(cid);
            if (cname) associatedCompanyNames.push(cname);
            upsertCompanyFromPartial({ id: cid, name: cname, domain: asStr(c?.domain), now });
            if (isChanged || !isDeltaRun) dirtyCompanyIds.add(cid);
          }
        }
        mem.meetings.set(id, {
          id,
          title: asStr(row.title),
          displayTitle: asStr(row.displayTitle),
          startTime: asIso(row.startTime),
          endTime: asIso(row.endTime),
          isCancelled: row.isCancelled === true,
          sourceEventRefHash: hashProtectedRef(asStr(row.sourceEventReference)),
          organizerId: asStr(org?.id),
          organizerEmail: asStr(org?.primaryEmail),
          organizerName: asStr(orgInfo?.displayName),
          organizerTitle: asStr(orgInfo?.jobTitle),
          associatedContactsCount: contactsArr.length,
          associatedContactNames: contactsArr
            .map((x) => {
              const o = asObj(x);
              const i = asObj(o?.info);
              return asStr(i?.displayName) || asStr(o?.primaryEmail);
            })
            .filter((x): x is string => Boolean(x))
            .slice(0, 10),
          associatedCompanyIds,
          associatedCompanyNames,
          lastSeenAt: now,
        });
      }
    }

    cp.lastPageSynced = page;
    cp.lastSyncedAt = now;
    refreshCompanyCounts();
    pagesDoneThisRun += 1;

    // Persist ONLY new/modified delta rows immediately into normalized PostgreSQL tables (survives pause/restart)
    if (pool && dirtyRowIds.size > 0) {
      try {
        if (dirtyCompanyIds.size > 0) {
          const compRows = Array.from(dirtyCompanyIds)
            .map((cid) => mem.companies.get(cid))
            .filter((x): x is NexlCompanyRecord => Boolean(x));
          await upsertNexlCompaniesBatchPg(pool, compRows);
        }
        if (dirtyEmployeeIds.size > 0) {
          const empRows = Array.from(dirtyEmployeeIds)
            .map((eid) => mem.employees.get(eid))
            .filter((x): x is NexlEmployeeRecord => Boolean(x));
          await upsertNexlEmployeesBatchPg(pool, empRows);
        }
        const ids = Array.from(dirtyRowIds);
        if (collection === 'opportunities') {
          await upsertNexlOpportunitiesBatchPg(pool, ids.map((i) => mem.opportunities.get(i)!).filter(Boolean));
        } else if (collection === 'projects') {
          await upsertNexlProjectsBatchPg(pool, ids.map((i) => mem.projects.get(i)!).filter(Boolean));
        } else if (collection === 'activities') {
          await upsertNexlActivitiesBatchPg(pool, ids.map((i) => mem.activities.get(i)!).filter(Boolean));
        } else if (collection === 'contacts') {
          await upsertNexlContactsBatchPg(pool, ids.map((i) => mem.contacts.get(i)!).filter(Boolean));
        } else if (collection === 'meetings') {
          await upsertNexlMeetingsBatchPg(pool, ids.map((i) => mem.meetings.get(i)!).filter(Boolean));
        } else if (collection === 'relationshipPartners') {
          await upsertNexlRelationshipPartnersBatchPg(pool, ids.map((i) => mem.relationshipPartners.get(i)!).filter(Boolean));
        }
        await persistCheckpointPg(pool, cp);
      } catch (err) {
        const msg = redactAllSecrets((err as Error).message);
        console.warn(`[nexlStore] PostgreSQL batch upsert failed (${collection} p${page}):`, msg);
        onWarning(`${collection} p${page} PostgreSQL save error: ${msg}`);
      }
    }

    // Persist local encrypted cache periodically (no-op in PostgreSQL-only mode)
    if (pagesDoneThisRun % 10 === 0) {
      saveCollection(collection);
      saveCollection('companies');
      saveCollection('employees');
      saveCollection('checkpoints');
    }

    // Stop cleanly right after saving this page if Pause Sync was clicked mid-flight
    if (syncStatus.cancelRequested) {
      cp.status = isDeltaRun ? 'completed' : 'partial';
      cp.lastError = isDeltaRun ? null : 'Sync paused by user; resume to continue.';
      saveCollection(collection);
      saveCollection('companies');
      saveCollection('employees');
      saveCollection('checkpoints');
      if (pool) await persistCheckpointPg(pool, cp).catch(() => {});
      return;
    }

    // Automatic Delta short-circuits once a full local snapshot exists:
    // 1) If page 1 shows identical API totalEntries and zero new/updated rows -> done in 1 call!
    // 2) If all rows on this page are known, unchanged, and older than (watermark - 24h) -> done!
    if (isDeltaRun) {
      const sameTotalOnPage1 =
        page === 1 &&
        prevTotalEntries !== null &&
        cp.totalEntries !== null &&
        prevTotalEntries === cp.totalEntries;
      if (sameTotalOnPage1 && pageChangedCount === 0 && prevWatermarkIso !== null) {
        cp.status = 'completed';
        break;
      }
      if (pageChangedCount === 0 && pageAllOlderThanCutoff) {
        cp.status = 'completed';
        break;
      }
    }

    if (entries.length === 0 || (totalPages !== null ? page >= totalPages : entries.length < perPage)) {
      cp.status = 'completed';
      break;
    }
    page += 1;
  }

  cp.highWatermarkAt = maxWatermarkSeen;
  if (cp.totalEntries !== null) cp.lastTotalEntries = cp.totalEntries;
  if (isDeltaRun) {
    cp.lastDeltaNewOrUpdated = deltaChangedTotal;
    cp.lastDeltaRunAt = new Date().toISOString();
  }

  saveCollection(collection);
  saveCollection('companies');
  saveCollection('employees');
  saveCollection('checkpoints');
  if (pool) await persistCheckpointPg(pool, cp).catch(() => {});
}

export function startNexlFullSync(params: {
  pool: Pool | null;
  actorName: string;
  collections?: NexlCollectionName[];
  resume?: boolean;
  mode?: 'auto' | 'delta' | 'full';
  onComplete?: (summary: { ok: boolean; warnings: string[]; counts: Record<string, number> }) => void;
}): { started: boolean; reason?: string; effectiveMode?: 'full' | 'delta' } {
  ensureNexlStoreLoaded();
  if (syncStatus.running) {
    return { started: false, reason: 'A NEXL sync is already running.' };
  }
  const cfg = getNexlConfigStatus();
  if (!cfg.configured) {
    return { started: false, reason: 'NEXL_API_KEY is not configured in server secrets yet.' };
  }

  const defaultOrder: Array<Exclude<NexlCollectionName, 'companies'>> = [
    'projects',
    'opportunities',
    'activities',
    'contacts',
    'meetings',
    'relationshipPartners',
  ];

  const order: Array<Exclude<NexlCollectionName, 'companies'>> =
    params.collections && params.collections.length > 0
      ? params.collections.filter((c): c is Exclude<NexlCollectionName, 'companies'> => c !== 'companies')
      : defaultOrder;

  const forceFull = params.mode === 'full';
  const willUseDelta =
    !forceFull &&
    order.some((c) => mem.checkpoints[c].status === 'completed' && (mem[c] as Map<string, unknown>).size > 0);

  syncStatus.running = true;
  syncStatus.cancelRequested = false;
  syncStatus.startedAt = new Date().toISOString();
  syncStatus.finishedAt = null;
  syncStatus.activeCollection = order[0] ?? null;
  syncStatus.activePage = 0;
  syncStatus.activeTotalPages = null;
  syncStatus.triggeredBy = params.actorName;
  syncStatus.warnings = [];

  // Fire-and-forget async loop so HTTP returns immediately without timeouts
  void (async () => {
    try {
      for (const col of order) {
        if (syncStatus.cancelRequested) break;
        await syncOneCollection({
          collection: col,
          pool: params.pool,
          resume: Boolean(params.resume),
          forceFull,
          onWarning: (w) => syncStatus.warnings.push(w),
        });
      }
      mem.checkpoints.companies.status =
        mem.companies.size > 0 ? 'completed' : mem.checkpoints.companies.status;
      mem.checkpoints.companies.lastSyncedAt = new Date().toISOString();
      mem.checkpoints.companies.rowsStored = mem.companies.size;
      saveCollection('companies');
      saveCollection('checkpoints');
      const finishPool = params.pool ?? getActiveDbPool();
      if (finishPool) {
        await upsertNexlCheckpointFullPg(finishPool, mem.checkpoints.companies).catch(() => {});
      }
    } catch (err) {
      syncStatus.warnings.push(redactAllSecrets((err as Error).message));
    } finally {
      syncStatus.running = false;
      syncStatus.cancelRequested = false;
      syncStatus.activeCollection = null;
      syncStatus.finishedAt = new Date().toISOString();
      params.onComplete?.({
        ok: syncStatus.warnings.length === 0,
        warnings: [...syncStatus.warnings],
        counts: {
          companies: mem.companies.size,
          opportunities: mem.opportunities.size,
          projects: mem.projects.size,
          activities: mem.activities.size,
          contacts: mem.contacts.size,
          meetings: mem.meetings.size,
          relationshipPartners: mem.relationshipPartners.size,
        },
      });
    }
  })();

  return { started: true, effectiveMode: willUseDelta ? 'delta' : 'full' };
}

export interface NexlDerivedRelationshipRow {
  key: string;
  companyId: string | null;
  companyName: string;
  companyDomain: string | null;
  employeeName: string;
  employeeEmail: string | null;
  employeeTitle: string | null;
  meetingsCount: number;
  activitiesCount: number;
  opportunitiesCount: number;
  apiInteractionsTotal: number | null;
  totalTouchpoints: number;
  lastInteractionAt: string | null;
  source: 'nexl_relationship_partners' | 'derived_interactions' | 'combined';
}

/**
 * Computes a real, non-fabricated Relationship Intelligence index by combining:
 *  - Verified `companyRelationshipPartners` API records (when synced)
 *  - Derived touchpoints from non-cancelled meetings, keyActivities, and opportunities
 * Uses verified `companyRelationshipPartners` records alongside meetings, keyActivities, and opportunities.
 * Email-only connection traffic is fetched on demand via `whoKnows` (persisted in `public.nexl_who_knows`).
 */
export function buildNexlRelationshipIndex(): NexlDerivedRelationshipRow[] {
  ensureNexlStoreLoaded();
  const domainByCompanyId = new Map<string, string | null>();
  for (const c of mem.companies.values()) {
    domainByCompanyId.set(c.id, c.domain);
  }
  const map = new Map<string, NexlDerivedRelationshipRow>();

  const bump = (args: {
    companyId: string | null;
    companyName: string | null;
    companyDomain: string | null;
    employeeName: string | null;
    employeeEmail: string | null;
    employeeTitle: string | null;
    timestamp: string | null;
    kind: 'meeting' | 'activity' | 'opportunity' | 'api_partner';
    apiTotal?: number | null;
  }) => {
    const compName = (args.companyName || '').trim();
    const empName = (args.employeeName || args.employeeEmail || '').trim();
    if (!compName || !empName) return;
    const key = `${(args.companyId || compName).toLowerCase()}::${(args.employeeEmail || empName).toLowerCase()}`;
    const existing = map.get(key);
    const domain = args.companyDomain || (args.companyId ? domainByCompanyId.get(args.companyId) ?? null : null);
    if (!existing) {
      map.set(key, {
        key,
        companyId: args.companyId,
        companyName: compName,
        companyDomain: domain,
        employeeName: empName,
        employeeEmail: args.employeeEmail,
        employeeTitle: args.employeeTitle,
        meetingsCount: args.kind === 'meeting' ? 1 : 0,
        activitiesCount: args.kind === 'activity' ? 1 : 0,
        opportunitiesCount: args.kind === 'opportunity' ? 1 : 0,
        apiInteractionsTotal: args.kind === 'api_partner' ? (args.apiTotal ?? 0) : null,
        totalTouchpoints: args.kind === 'api_partner' ? (args.apiTotal ?? 0) : 1,
        lastInteractionAt: args.timestamp,
        source: args.kind === 'api_partner' ? 'nexl_relationship_partners' : 'derived_interactions',
      });
      return;
    }
    if (args.kind === 'meeting') existing.meetingsCount += 1;
    else if (args.kind === 'activity') existing.activitiesCount += 1;
    else if (args.kind === 'opportunity') existing.opportunitiesCount += 1;
    else if (args.kind === 'api_partner') {
      existing.apiInteractionsTotal = Math.max(existing.apiInteractionsTotal ?? 0, args.apiTotal ?? 0);
      existing.source =
        existing.meetingsCount + existing.activitiesCount + existing.opportunitiesCount > 0
          ? 'combined'
          : 'nexl_relationship_partners';
    }
    if (args.kind !== 'api_partner' && existing.source === 'nexl_relationship_partners') {
      existing.source = 'combined';
    }
    if (!existing.companyDomain && domain) existing.companyDomain = domain;
    if (!existing.employeeEmail && args.employeeEmail) existing.employeeEmail = args.employeeEmail;
    if (!existing.employeeTitle && args.employeeTitle) existing.employeeTitle = args.employeeTitle;
    if (args.timestamp && (!existing.lastInteractionAt || args.timestamp > existing.lastInteractionAt)) {
      existing.lastInteractionAt = args.timestamp;
    }
    const derivedSum = existing.meetingsCount + existing.activitiesCount + existing.opportunitiesCount;
    existing.totalTouchpoints = Math.max(derivedSum, existing.apiInteractionsTotal ?? 0);
  };

  for (const rp of mem.relationshipPartners.values()) {
    if (rp.discardedAt) continue;
    bump({
      companyId: rp.companyId,
      companyName: rp.companyName || rp.companyDomain,
      companyDomain: rp.companyDomain,
      employeeName: rp.employeeName,
      employeeEmail: rp.employeeEmail,
      employeeTitle: rp.employeeTitle,
      timestamp: rp.lastInteractionAt,
      kind: 'api_partner',
      apiTotal: rp.interactionsTotal,
    });
  }

  for (const m of mem.meetings.values()) {
    if (m.isCancelled) continue;
    const empName = m.organizerName || m.organizerEmail;
    if (!empName) continue;
    for (let i = 0; i < m.associatedCompanyNames.length; i++) {
      bump({
        companyId: m.associatedCompanyIds[i] ?? null,
        companyName: m.associatedCompanyNames[i] ?? null,
        companyDomain: null,
        employeeName: empName,
        employeeEmail: m.organizerEmail,
        employeeTitle: m.organizerTitle,
        timestamp: m.startTime,
        kind: 'meeting',
      });
    }
  }

  for (const a of mem.activities.values()) {
    for (const staff of a.staffInvolvedNames) {
      for (let i = 0; i < a.involvedCompanyNames.length; i++) {
        bump({
          companyId: a.involvedCompanyIds[i] ?? null,
          companyName: a.involvedCompanyNames[i] ?? null,
          companyDomain: null,
          employeeName: staff,
          employeeEmail: staff.includes('@') ? staff : null,
          employeeTitle: null,
          timestamp: a.interactionOn,
          kind: 'activity',
        });
      }
    }
  }

  for (const o of mem.opportunities.values()) {
    bump({
      companyId: o.companyId,
      companyName: o.companyName,
      companyDomain: o.companyDomain,
      employeeName: o.assignedToName,
      employeeEmail: o.assignedToEmail,
      employeeTitle: o.assignedToTitle,
      timestamp: o.updatedAt || o.date,
      kind: 'opportunity',
    });
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      b.totalTouchpoints - a.totalTouchpoints ||
      (b.lastInteractionAt || '').localeCompare(a.lastInteractionAt || '')
  );
}
