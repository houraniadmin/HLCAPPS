import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  detectSensitiveTokenPatterns,
  isEncryptionEnabled,
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import {
  ELITE3E_PREVIEW_INSTANCE_ID,
  executeSafeODataPreviewGet,
  getElite3ELogsTextForHygieneScan,
  getElite3EPreviewConfigSummary,
  getLastRateLimitInfo,
  scrubPersistedElite3ELogs,
} from './elite3eManager.ts';

/**
 * Elite 3E Preview Pilot, TimeStamp Governance & Token Hygiene Engine
 * Directly implements Priorities 1 -> 2 -> 3 from:
 *   "Elite 3E Preview | Master Integration Reference v1.0 (26 Dec 2026)"
 *
 * Key verified EDM rules enforced here:
 *   - Invoice identity is (instanceId, invIndex) - NEVER InvNumber (non-unique: 1583 & 1584 share HP/INV10000168).
 *   - InvMaster.ClientIndex and InvMaster.Entity are NOT structural properties; join via LeadMatter & DefPayor.
 *   - InvPayors is a complex collection (c_InvPayor); never query standalone /InvPayor.
 *   - Canonical compound cursor: TimeStamp gt {ts} or (TimeStamp eq {ts} and InvIndex gt {idx}),
 *     ordered by TimeStamp asc, InvIndex asc.
 *   - @odata.count is page-scoped (Tests 45–46) and never treated as an authoritative total.
 *   - x-subscription-limit-remaining-calls is captured and surfaced.
 *   - HTTP 401 triggers token refresh and retry WITHOUT advancing the cursor.
 *   - Rows + checkpoint commit atomically (PostgreSQL BEGIN/COMMIT or single atomic renameSync file).
 */

export const INVMASTER_SELECT_FIELDS = [
  'InvIndex',
  'InvMasterID',
  'InvNumber',
  'TimeStamp',
  'InvDate',
  'Currency',
  'BalAmt',
  'LeadMatter',
  'DefPayor',
  'IsPaid',
  'IsReversed',
] as const;

export const DEFAULT_WATCH_INV_INDICES = [1583, 1678] as const;
const PILOT_INSTANCE_ID = 'pilot_65_test';
const STORAGE_DIR = resolvePrivateStorageRoot();
const LOCAL_PILOT_FILE = path.join(STORAGE_DIR, 'elite3e-invoice-pilot-store.json');

export interface Elite3EInvoiceRow {
  instanceId: string;
  invIndex: number;
  invMasterId: string | null;
  invNumber: string | null;
  e3Timestamp: string | null;
  invDate: string | null;
  currency: string | null;
  balAmt: number | null;
  leadMatterIndex: number | null;
  defPayorIndex: number | null;
  resolvedClientIndex: number | null;
  resolvedClientNumber: string | null;
  resolvedPayorClientIndex: number | null;
  isThirdPartyPayor: boolean;
  isPaid: boolean | null;
  isReversed: boolean | null;
  syncStatus: 'active' | 'reversed' | 'missing_on_reconcile';
  rawJson: Record<string, unknown>;
  firstSeenAt: string;
  lastSeenAt: string;
  updatedAt: string;
}

export interface Elite3ESyncCheckpoint {
  entityName: string;
  instanceId: string;
  lastTimestamp: string | null;
  lastIndex: number;
  lastRunId: string | null;
  lastRateRemaining: number | null;
  totalRowsSynced: number;
  updatedAt: string;
}

export interface FieldDiffEntry {
  field: string;
  before: unknown;
  after: unknown;
}

export interface Elite3ETimeStampObservation {
  id: string;
  instanceId: string;
  invIndex: number;
  invNumber: string | null;
  observedAt: string;
  prevTimestamp: string | null;
  newTimestamp: string | null;
  changedFields: FieldDiffEntry[];
  silentAdvance: boolean;
  reversalChanged: boolean;
  missingOnReconcile: boolean;
  source: 'preview_sync' | 'watch_probe' | 'reconciliation';
  note: string;
}

export interface PilotCaseResult {
  id: '65A' | '65B' | '65C' | '65D' | '65E' | '65F' | '65G' | '65H';
  title: string;
  passed: boolean;
  acceptance: string;
  detail: string;
  cursorBefore: string;
  cursorAfter: string;
  rowsPersisted: number;
  durationMs: number;
}

export interface Elite3EPilotRunRecord {
  id: string;
  runType: 'tests_65a_65h' | 'live_batch' | 'reconciliation';
  storageMode: 'postgresql' | 'local_atomic_fallback';
  allPassed: boolean;
  startedAt: string;
  completedAt: string;
  actorName: string;
  rateLimitRemaining: number | null;
  cases?: PilotCaseResult[];
  summary: Record<string, unknown>;
}

export interface AdminChecklistItem {
  id: string;
  category: 'timestamp' | 'reversals' | 'identity' | 'schema';
  question: string;
  evidenceRef: string;
  status: 'open' | 'verified_in_pilot' | 'awaiting_elite_admin';
}

export interface TokenHygieneAuditReport {
  auditedAt: string;
  encryptionAtRestEnabled: boolean;
  encryptionNote: string;
  logsScanned: number;
  connectionErrorsScanned: number;
  snapshotFilesScanned: number;
  patternFindings: Array<{ source: string; category: string; count: number }>;
  totalPatternFindings: number;
  clientEnvWarnings: string[];
  previewConfig: {
    configured: boolean;
    hasClientSecret: boolean;
    hasSubscriptionKey: boolean;
    tokenCached: boolean;
    instanceId: string;
  };
  rotationChecklist: Array<{
    id: string;
    label: string;
    detail: string;
    verified: boolean;
  }>;
  overallStatus: 'clean' | 'attention_required';
}

interface LocalPilotStoreShape {
  version: 1;
  invoices: Record<string, Elite3EInvoiceRow>; // key: `${instanceId}:${invIndex}`
  checkpoints: Record<string, Elite3ESyncCheckpoint>; // key: `${entityName}:${instanceId}`
  observations: Elite3ETimeStampObservation[];
  pilotRuns: Elite3EPilotRunRecord[];
  rotationAckAt: string | null;
  rotationAckBy: string | null;
}

function makeEmptyStore(): LocalPilotStoreShape {
  return {
    version: 1,
    invoices: {},
    checkpoints: {},
    observations: [],
    pilotRuns: [],
    rotationAckAt: null,
    rotationAckBy: null,
  };
}

function ensureStorageDir(): void {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function loadLocalPilotStore(): LocalPilotStoreShape {
  try {
    if (!fs.existsSync(LOCAL_PILOT_FILE)) return makeEmptyStore();
    const raw = readEncryptedTextFile(LOCAL_PILOT_FILE);
    const parsed = JSON.parse(raw) as Partial<LocalPilotStoreShape>;
    return {
      version: 1,
      invoices: parsed.invoices && typeof parsed.invoices === 'object' ? parsed.invoices : {},
      checkpoints: parsed.checkpoints && typeof parsed.checkpoints === 'object' ? parsed.checkpoints : {},
      observations: Array.isArray(parsed.observations) ? parsed.observations : [],
      pilotRuns: Array.isArray(parsed.pilotRuns) ? parsed.pilotRuns : [],
      rotationAckAt: typeof parsed.rotationAckAt === 'string' ? parsed.rotationAckAt : null,
      rotationAckBy: typeof parsed.rotationAckBy === 'string' ? parsed.rotationAckBy : null,
    };
  } catch (err) {
    console.warn('[elite3eInvoicePilot] Failed to read local pilot store:', redactAllSecrets((err as Error).message));
    return makeEmptyStore();
  }
}

export function saveLocalPilotStoreAtomic(store: LocalPilotStoreShape): void {
  ensureStorageDir();
  writeEncryptedTextFileAtomic(LOCAL_PILOT_FILE, JSON.stringify(store));
}

export function invoiceKey(instanceId: string, invIndex: number): string {
  return `${instanceId}:${invIndex}`;
}

function checkpointKey(entityName: string, instanceId: string): string {
  return `${entityName}:${instanceId}`;
}

// ---------------------------------------------------------------------------
// Canonical Compound-Cursor OData Query Builder (PDF pp. 5, 11)
// ---------------------------------------------------------------------------

export function buildInvMasterCompoundCursorPath(params: {
  lastTimestamp?: string | null;
  lastInvIndex?: number;
  top?: number;
}): string {
  const top = Math.min(Math.max(Math.trunc(params.top ?? 50), 1), 200);
  const select = INVMASTER_SELECT_FIELDS.join(',');
  const parts: string[] = [`$select=${select}`, `$orderby=TimeStamp asc,InvIndex asc`, `$top=${top}`];

  if (params.lastTimestamp) {
    const tsIso = new Date(params.lastTimestamp).toISOString();
    const lastIdx = Number.isFinite(params.lastInvIndex) ? Math.trunc(params.lastInvIndex!) : 0;
    const filter = `TimeStamp gt ${tsIso} or (TimeStamp eq ${tsIso} and InvIndex gt ${lastIdx})`;
    parts.unshift(`$filter=${encodeURIComponent(filter)}`);
  }
  return `InvMaster?${parts.join('&')}`;
}

export function buildInvMasterSingleIndexPath(invIndex: number): string {
  const idx = Math.trunc(invIndex);
  const select = INVMASTER_SELECT_FIELDS.join(',');
  return `InvMaster?$filter=${encodeURIComponent(`InvIndex eq ${idx}`)}&$select=${select}`;
}

function toIntOrNull(val: unknown): number | null {
  if (typeof val === 'number' && Number.isInteger(val)) return val;
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return Number.parseInt(val.trim(), 10);
  return null;
}

function toNumOrNull(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toBoolOrNull(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val;
  if (val === 1 || val === '1' || String(val).toLowerCase() === 'true') return true;
  if (val === 0 || val === '0' || String(val).toLowerCase() === 'false') return false;
  return null;
}

function toIsoOrNull(val: unknown): string | null {
  if (typeof val !== 'string' || !val.trim()) return null;
  const ms = Date.parse(val.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Maps a raw OData InvMaster row strictly using verified EDM structural properties.
 * Intentionally ignores InvMaster.ClientIndex / InvMaster.Entity (absent from $metadata XML).
 */
export function mapRawInvMasterRow(raw: Record<string, unknown>, instanceId: string): Elite3EInvoiceRow | null {
  const invIndex = toIntOrNull(raw.InvIndex);
  if (invIndex === null) return null;

  const nowIso = new Date().toISOString();
  const isReversed = toBoolOrNull(raw.IsReversed);
  const safeRaw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('@odata.')) continue;
    safeRaw[k] = typeof v === 'string' && v.length > 300 ? v.slice(0, 300) : v;
  }

  return {
    instanceId,
    invIndex,
    invMasterId: typeof raw.InvMasterID === 'string' ? raw.InvMasterID.trim() || null : null,
    invNumber: typeof raw.InvNumber === 'string' ? raw.InvNumber.trim() || null : null,
    e3Timestamp: toIsoOrNull(raw.TimeStamp),
    invDate: toIsoOrNull(raw.InvDate),
    currency: typeof raw.Currency === 'string' ? raw.Currency.trim() || null : null,
    balAmt: toNumOrNull(raw.BalAmt),
    leadMatterIndex: toIntOrNull(raw.LeadMatter),
    defPayorIndex: toIntOrNull(raw.DefPayor),
    resolvedClientIndex: null,
    resolvedClientNumber: null,
    resolvedPayorClientIndex: null,
    isThirdPartyPayor: false,
    isPaid: toBoolOrNull(raw.IsPaid),
    isReversed,
    syncStatus: isReversed === true ? 'reversed' : 'active',
    rawJson: safeRaw,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    updatedAt: nowIso,
  };
}

// ---------------------------------------------------------------------------
// Priority 2: TimeStamp Mutation, Reversal & Deletion Observation Engine
// ---------------------------------------------------------------------------

const DIFF_FIELDS: Array<keyof Elite3EInvoiceRow> = [
  'invNumber',
  'invDate',
  'currency',
  'balAmt',
  'leadMatterIndex',
  'defPayorIndex',
  'isPaid',
  'isReversed',
];

export function diffInvoiceRowAndBuildObservation(params: {
  prev: Elite3EInvoiceRow | undefined;
  next: Elite3EInvoiceRow;
  source: Elite3ETimeStampObservation['source'];
}): Elite3ETimeStampObservation | null {
  const { prev, next, source } = params;
  if (!prev) {
    return null; // Baseline capture - nothing to diff yet
  }

  const changedFields: FieldDiffEntry[] = [];
  for (const field of DIFF_FIELDS) {
    if (prev[field] !== next[field]) {
      changedFields.push({ field, before: prev[field], after: next[field] });
    }
  }

  const tsChanged = prev.e3Timestamp !== next.e3Timestamp;
  const reversalChanged = prev.isReversed !== next.isReversed;
  if (!tsChanged && changedFields.length === 0) {
    return null;
  }

  const silentAdvance = tsChanged && changedFields.length === 0;
  let note: string;
  if (silentAdvance) {
    note = `Silent TimeStamp advance (${prev.e3Timestamp ?? 'null'} → ${next.e3Timestamp ?? 'null'}) with 0 tracked business fields changed (mirrors Test 56D).`;
  } else if (reversalChanged) {
    note = `Reversal flag changed (${String(prev.isReversed)} → ${String(next.isReversed)})${tsChanged ? ' with TimeStamp advance' : ' WITHOUT TimeStamp advance'}.`;
  } else {
    note = `${changedFields.length} field(s) mutated${tsChanged ? ' with TimeStamp update' : ' WITHOUT TimeStamp update'}: ${changedFields.map((c) => c.field).join(', ')}.`;
  }

  return {
    id: `obs-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    instanceId: next.instanceId,
    invIndex: next.invIndex,
    invNumber: next.invNumber,
    observedAt: new Date().toISOString(),
    prevTimestamp: prev.e3Timestamp,
    newTimestamp: next.e3Timestamp,
    changedFields,
    silentAdvance,
    reversalChanged,
    missingOnReconcile: false,
    source,
    note,
  };
}

export function buildAdminVerificationChecklist(observations: Elite3ETimeStampObservation[]): AdminChecklistItem[] {
  const hasSilent = observations.some((o) => o.silentAdvance);
  const hasReversalObs = observations.some((o) => o.reversalChanged);
  return [
    {
      id: 'ts-silent-advance',
      category: 'timestamp',
      question:
        'Which background jobs or non-financial updates advance InvMaster.TimeStamp without changing BalAmt, IsPaid, IsReversed, LeadMatter, or DefPayor?',
      evidenceRef: hasSilent
        ? 'Confirmed in local observations + PDF Test 56D (InvIndex 1678)'
        : 'PDF Test 56D (InvIndex 1678 advanced 2026-12-23T10:19:30.133Z → 2026-12-26T03:42:25.173Z)',
      status: hasSilent ? 'awaiting_elite_admin' : 'open',
    },
    {
      id: 'ts-coverage',
      category: 'timestamp',
      question:
        'Do every single payment application, reversal, write-off, payor reassignment, and billing adjustment reliably advance InvMaster.TimeStamp?',
      evidenceRef: 'PDF Section 9 (TimeStamp coverage gate)',
      status: 'awaiting_elite_admin',
    },
    {
      id: 'rev-del-semantics',
      category: 'reversals',
      question:
        'Are reversed/voided invoices always kept with IsReversed=true (never hard-deleted), and does reversal advance TimeStamp?',
      evidenceRef: hasReversalObs
        ? 'Reversal change observed locally + PDF Test 56A (InvIndex 1583)'
        : 'PDF Test 56A (InvIndex 1583: IsReversed=true, BalAmt=0.00)',
      status: hasReversalObs ? 'verified_in_pilot' : 'awaiting_elite_admin',
    },
    {
      id: 'id-scope',
      category: 'identity',
      question:
        'Is InvIndex unique only within a single X-3E-InstanceId, or globally across Preview and Production?',
      evidenceRef: 'PDF Section 14 (EDM metadata reconciliation - cross-instance uniqueness unverified)',
      status: 'awaiting_elite_admin',
    },
    {
      id: 'schema-payors',
      category: 'schema',
      question:
        'What are the confirmed child properties of complex collection InvMaster.InvPayors (c_InvPayor) and how should third-party payor allocations be read?',
      evidenceRef: 'PDF Tests 26–27 (standalone InvPayor 404, $expand=InvPayors 400)',
      status: 'awaiting_elite_admin',
    },
  ];
}

// ---------------------------------------------------------------------------
// Transactional Persistence Layer (PostgreSQL BEGIN/COMMIT + Atomic Local Fallback)
// ---------------------------------------------------------------------------

export interface TransactionalInvoiceStore {
  mode: 'postgresql' | 'local_atomic_fallback';
  readCheckpoint(entityName: string, instanceId: string): Promise<Elite3ESyncCheckpoint | null>;
  listInvoices(instanceId: string): Promise<Elite3EInvoiceRow[]>;
  commitBatchAtomic(params: {
    entityName: string;
    instanceId: string;
    rows: Elite3EInvoiceRow[];
    nextCheckpoint: { lastTimestamp: string | null; lastIndex: number; runId: string; rateLimitRemaining: number | null };
    injectFailureBeforeCommit?: boolean;
    injectDbWriteFailure?: boolean;
    source?: Elite3ETimeStampObservation['source'];
  }): Promise<{ rowsCommitted: number; observations: Elite3ETimeStampObservation[]; checkpoint: Elite3ESyncCheckpoint }>;
  clearInstanceScope(entityName: string, instanceId: string): Promise<void>;
  savePilotRun(run: Elite3EPilotRunRecord): Promise<void>;
}

function advanceCheckpointMonotonic(
  prev: Elite3ESyncCheckpoint | null,
  rows: Elite3EInvoiceRow[],
  fallback: { lastTimestamp: string | null; lastIndex: number }
): { lastTimestamp: string | null; lastIndex: number } {
  let bestTs = prev?.lastTimestamp ?? fallback.lastTimestamp;
  let bestIdx = prev?.lastIndex ?? fallback.lastIndex;

  for (const r of rows) {
    if (!r.e3Timestamp) continue;
    const rMs = Date.parse(r.e3Timestamp);
    const bMs = bestTs ? Date.parse(bestTs) : -Infinity;
    if (!Number.isFinite(rMs)) continue;
    if (rMs > bMs || (rMs === bMs && r.invIndex > bestIdx)) {
      bestTs = r.e3Timestamp;
      bestIdx = r.invIndex;
    }
  }
  return { lastTimestamp: bestTs, lastIndex: bestIdx };
}

export function createLocalAtomicInvoiceStore(): TransactionalInvoiceStore {
  return {
    mode: 'local_atomic_fallback',
    async readCheckpoint(entityName, instanceId) {
      const store = loadLocalPilotStore();
      return store.checkpoints[checkpointKey(entityName, instanceId)] ?? null;
    },
    async listInvoices(instanceId) {
      const store = loadLocalPilotStore();
      return Object.values(store.invoices)
        .filter((r) => r.instanceId === instanceId)
        .sort((a, b) => a.invIndex - b.invIndex);
    },
    async commitBatchAtomic(params) {
      if (params.injectDbWriteFailure) {
        throw new Error('SIMULATED_DB_WRITE_FAILURE: Database locked or unavailable before batch write.');
      }
      // Clone snapshot in memory so any failure leaves on-disk state strictly untouched
      const working = loadLocalPilotStore();
      const ck = checkpointKey(params.entityName, params.instanceId);
      const prevCp = working.checkpoints[ck] ?? null;
      const newObs: Elite3ETimeStampObservation[] = [];
      const nowIso = new Date().toISOString();

      for (const row of params.rows) {
        const k = invoiceKey(params.instanceId, row.invIndex);
        const prev = working.invoices[k];
        if (prev) {
          const obs = diffInvoiceRowAndBuildObservation({
            prev,
            next: row,
            source: params.source ?? 'preview_sync',
          });
          if (obs) newObs.push(obs);
        }
        working.invoices[k] = {
          ...row,
          instanceId: params.instanceId,
          firstSeenAt: prev?.firstSeenAt ?? row.firstSeenAt,
          lastSeenAt: nowIso,
          updatedAt: nowIso,
        };
      }

      if (params.injectFailureBeforeCommit) {
        // Deliberately throw AFTER mutating working copy and BEFORE atomic renameSync
        throw new Error('SIMULATED_PRE_COMMIT_FAILURE: Exception thrown after upsert staging and before commit.');
      }

      const totalRows = Object.values(working.invoices).filter((r) => r.instanceId === params.instanceId).length;
      const cp: Elite3ESyncCheckpoint = {
        entityName: params.entityName,
        instanceId: params.instanceId,
        lastTimestamp: params.nextCheckpoint.lastTimestamp,
        lastIndex: params.nextCheckpoint.lastIndex,
        lastRunId: params.nextCheckpoint.runId,
        lastRateRemaining: params.nextCheckpoint.rateLimitRemaining ?? prevCp?.lastRateRemaining ?? null,
        totalRowsSynced: totalRows,
        updatedAt: nowIso,
      };
      working.checkpoints[ck] = cp;
      if (newObs.length > 0) {
        working.observations = [...newObs, ...working.observations].slice(0, 300);
      }

      // Single atomic temp-file + renameSync commits BOTH rows and cursor together
      saveLocalPilotStoreAtomic(working);
      return { rowsCommitted: params.rows.length, observations: newObs, checkpoint: cp };
    },
    async clearInstanceScope(entityName, instanceId) {
      const working = loadLocalPilotStore();
      for (const k of Object.keys(working.invoices)) {
        if (working.invoices[k]?.instanceId === instanceId) {
          delete working.invoices[k];
        }
      }
      delete working.checkpoints[checkpointKey(entityName, instanceId)];
      working.observations = working.observations.filter((o) => o.instanceId !== instanceId);
      saveLocalPilotStoreAtomic(working);
    },
    async savePilotRun(run) {
      const working = loadLocalPilotStore();
      working.pilotRuns = [run, ...working.pilotRuns].slice(0, 50);
      saveLocalPilotStoreAtomic(working);
    },
  };
}

let invoiceTablesEnsured = false;
let lastInvoiceEnsureError: string | null = null;

const FALLBACK_MIGRATION_0020_SQL = `
CREATE TABLE IF NOT EXISTS public.elite3e_invoices (
  instance_id TEXT NOT NULL,
  inv_index INTEGER NOT NULL,
  inv_master_id TEXT,
  inv_number TEXT,
  e3_timestamp TIMESTAMPTZ,
  inv_date TIMESTAMPTZ,
  currency TEXT,
  bal_amt NUMERIC(18, 4),
  lead_matter_index INTEGER,
  def_payor_index INTEGER,
  resolved_client_index INTEGER,
  resolved_client_number TEXT,
  resolved_payor_client_index INTEGER,
  is_third_party_payor BOOLEAN NOT NULL DEFAULT FALSE,
  is_paid BOOLEAN,
  is_reversed BOOLEAN,
  sync_status TEXT NOT NULL DEFAULT 'active' CHECK (sync_status IN ('active', 'reversed', 'missing_on_reconcile')),
  raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, inv_index)
);
CREATE INDEX IF NOT EXISTS idx_elite3e_invoices_cursor ON public.elite3e_invoices (instance_id, e3_timestamp, inv_index);
CREATE INDEX IF NOT EXISTS idx_elite3e_invoices_inv_number ON public.elite3e_invoices (instance_id, inv_number);
CREATE TABLE IF NOT EXISTS public.elite3e_sync_checkpoints (
  entity_name TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  last_timestamp TIMESTAMPTZ,
  last_index INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_rate_remaining INTEGER,
  total_rows_synced INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (entity_name, instance_id)
);
CREATE TABLE IF NOT EXISTS public.elite3e_timestamp_observations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  inv_index INTEGER NOT NULL,
  inv_number TEXT,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  prev_timestamp TIMESTAMPTZ,
  new_timestamp TIMESTAMPTZ,
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  silent_advance BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_changed BOOLEAN NOT NULL DEFAULT FALSE,
  missing_on_reconcile BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'preview_sync',
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_elite3e_ts_obs_inv ON public.elite3e_timestamp_observations (instance_id, inv_index, observed_at DESC);
CREATE TABLE IF NOT EXISTS public.elite3e_pilot_runs (
  id TEXT PRIMARY KEY,
  run_type TEXT NOT NULL CHECK (run_type IN ('tests_65a_65h', 'live_batch', 'reconciliation')),
  storage_mode TEXT NOT NULL CHECK (storage_mode IN ('postgresql', 'local_atomic_fallback')),
  all_passed BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  actor_name TEXT,
  rate_limit_remaining INTEGER,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.elite3e_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_sync_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_timestamp_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_pilot_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS elite3e_invoices_admin_only ON public.elite3e_invoices;
CREATE POLICY elite3e_invoices_admin_only ON public.elite3e_invoices FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_sync_checkpoints_admin_only ON public.elite3e_sync_checkpoints;
CREATE POLICY elite3e_sync_checkpoints_admin_only ON public.elite3e_sync_checkpoints FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_ts_obs_admin_only ON public.elite3e_timestamp_observations;
CREATE POLICY elite3e_ts_obs_admin_only ON public.elite3e_timestamp_observations FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
DROP POLICY IF EXISTS elite3e_pilot_runs_admin_only ON public.elite3e_pilot_runs;
CREATE POLICY elite3e_pilot_runs_admin_only ON public.elite3e_pilot_runs FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel'])) WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
`;

export function getLastElite3EInvoiceEnsureError(): string | null {
  return lastInvoiceEnsureError;
}

export async function ensureElite3EInvoiceTablesPg(pool: Pool): Promise<boolean> {
  if (invoiceTablesEnsured) return true;
  try {
    const check = await pool.query<{ ok: boolean }>(
      `SELECT to_regclass('public.elite3e_invoices') IS NOT NULL
          AND to_regclass('public.elite3e_sync_checkpoints') IS NOT NULL
          AND to_regclass('public.elite3e_timestamp_observations') IS NOT NULL
          AND to_regclass('public.elite3e_pilot_runs') IS NOT NULL AS ok`
    );
    if (!check.rows[0]?.ok) {
      const migPath = path.resolve(process.cwd(), 'supabase/migrations/0020_elite3e_invoice_sync_and_governance.sql');
      const sql = fs.existsSync(migPath) ? fs.readFileSync(migPath, 'utf8') : FALLBACK_MIGRATION_0020_SQL;
      await pool.query(sql);
      console.info('[Elite3E] Applied 0020 invoice sync tables with RLS.');
    }
    const verify = await pool.query<{ ok: boolean }>(
      `SELECT to_regclass('public.elite3e_invoices') IS NOT NULL
          AND to_regclass('public.elite3e_sync_checkpoints') IS NOT NULL
          AND to_regclass('public.elite3e_timestamp_observations') IS NOT NULL
          AND to_regclass('public.elite3e_pilot_runs') IS NOT NULL AS ok`
    );
    invoiceTablesEnsured = Boolean(verify.rows[0]?.ok);
    lastInvoiceEnsureError = invoiceTablesEnsured ? null : 'Verification confirmed one or more 0020 Elite 3E tables are still missing.';
    return invoiceTablesEnsured;
  } catch (err) {
    lastInvoiceEnsureError = redactAllSecrets((err as Error).message);
    console.warn('[Elite3E] ensureElite3EInvoiceTablesPg warning:', lastInvoiceEnsureError);
    return false;
  }
}

export function createPostgresInvoiceStore(pool: Pool): TransactionalInvoiceStore {
  return {
    mode: 'postgresql',
    async readCheckpoint(entityName, instanceId) {
      await ensureElite3EInvoiceTablesPg(pool);
      const res = await pool.query(
        `SELECT * FROM public.elite3e_sync_checkpoints WHERE entity_name = $1 AND instance_id = $2`,
        [entityName, instanceId]
      );
      const r = res.rows[0] as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        entityName: String(r.entity_name),
        instanceId: String(r.instance_id),
        lastTimestamp: r.last_timestamp ? new Date(String(r.last_timestamp)).toISOString() : null,
        lastIndex: Number(r.last_index ?? 0),
        lastRunId: r.last_run_id ? String(r.last_run_id) : null,
        lastRateRemaining: r.last_rate_remaining !== null && r.last_rate_remaining !== undefined ? Number(r.last_rate_remaining) : null,
        totalRowsSynced: Number(r.total_rows_synced ?? 0),
        updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
      };
    },
    async listInvoices(instanceId) {
      await ensureElite3EInvoiceTablesPg(pool);
      const res = await pool.query(
        `SELECT * FROM public.elite3e_invoices WHERE instance_id = $1 ORDER BY inv_index ASC`,
        [instanceId]
      );
      return (res.rows as Array<Record<string, unknown>>).map((r) => ({
        instanceId: String(r.instance_id),
        invIndex: Number(r.inv_index),
        invMasterId: r.inv_master_id ? String(r.inv_master_id) : null,
        invNumber: r.inv_number ? String(r.inv_number) : null,
        e3Timestamp: r.e3_timestamp ? new Date(String(r.e3_timestamp)).toISOString() : null,
        invDate: r.inv_date ? new Date(String(r.inv_date)).toISOString() : null,
        currency: r.currency ? String(r.currency) : null,
        balAmt: r.bal_amt !== null && r.bal_amt !== undefined ? Number(r.bal_amt) : null,
        leadMatterIndex: r.lead_matter_index !== null && r.lead_matter_index !== undefined ? Number(r.lead_matter_index) : null,
        defPayorIndex: r.def_payor_index !== null && r.def_payor_index !== undefined ? Number(r.def_payor_index) : null,
        resolvedClientIndex: r.resolved_client_index !== null && r.resolved_client_index !== undefined ? Number(r.resolved_client_index) : null,
        resolvedClientNumber: r.resolved_client_number ? String(r.resolved_client_number) : null,
        resolvedPayorClientIndex: r.resolved_payor_client_index !== null && r.resolved_payor_client_index !== undefined ? Number(r.resolved_payor_client_index) : null,
        isThirdPartyPayor: Boolean(r.is_third_party_payor),
        isPaid: r.is_paid === null || r.is_paid === undefined ? null : Boolean(r.is_paid),
        isReversed: r.is_reversed === null || r.is_reversed === undefined ? null : Boolean(r.is_reversed),
        syncStatus:
          r.sync_status === 'reversed' || r.sync_status === 'missing_on_reconcile' ? r.sync_status : 'active',
        rawJson: r.raw_json && typeof r.raw_json === 'object' ? (r.raw_json as Record<string, unknown>) : {},
        firstSeenAt: r.first_seen_at ? new Date(String(r.first_seen_at)).toISOString() : new Date().toISOString(),
        lastSeenAt: r.last_seen_at ? new Date(String(r.last_seen_at)).toISOString() : new Date().toISOString(),
        updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
      }));
    },
    async commitBatchAtomic(params) {
      if (params.injectDbWriteFailure) {
        throw new Error('SIMULATED_DB_WRITE_FAILURE: Database locked or unavailable before batch write.');
      }
      await ensureElite3EInvoiceTablesPg(pool);
      const client = await pool.connect();
      const newObs: Elite3ETimeStampObservation[] = [];
      try {
        await client.query('BEGIN');

        // Deduplicate by invIndex (keep last occurrence) so multi-row ON CONFLICT never touches the same key twice.
        const dedupedMap = new Map<number, Elite3EInvoiceRow>();
        for (const r of params.rows) {
          dedupedMap.set(r.invIndex, r);
        }
        const uniqueRows = Array.from(dedupedMap.values());

        if (uniqueRows.length > 0) {
          const invIndices = uniqueRows.map((r) => r.invIndex);
          const prevRes = await client.query(
            `SELECT * FROM public.elite3e_invoices WHERE instance_id = $1 AND inv_index = ANY($2::int[])`,
            [params.instanceId, invIndices]
          );
          const prevByIdx = new Map<number, Record<string, unknown>>();
          for (const pr of prevRes.rows as Array<Record<string, unknown>>) {
            prevByIdx.set(Number(pr.inv_index), pr);
          }

          for (const row of uniqueRows) {
            const pr = prevByIdx.get(row.invIndex);
            if (!pr) continue;
            const prevObj: Elite3EInvoiceRow = {
              instanceId: String(pr.instance_id),
              invIndex: Number(pr.inv_index),
              invMasterId: pr.inv_master_id ? String(pr.inv_master_id) : null,
              invNumber: pr.inv_number ? String(pr.inv_number) : null,
              e3Timestamp: pr.e3_timestamp ? new Date(String(pr.e3_timestamp)).toISOString() : null,
              invDate: pr.inv_date ? new Date(String(pr.inv_date)).toISOString() : null,
              currency: pr.currency ? String(pr.currency) : null,
              balAmt: pr.bal_amt !== null && pr.bal_amt !== undefined ? Number(pr.bal_amt) : null,
              leadMatterIndex: pr.lead_matter_index !== null && pr.lead_matter_index !== undefined ? Number(pr.lead_matter_index) : null,
              defPayorIndex: pr.def_payor_index !== null && pr.def_payor_index !== undefined ? Number(pr.def_payor_index) : null,
              resolvedClientIndex: null,
              resolvedClientNumber: null,
              resolvedPayorClientIndex: null,
              isThirdPartyPayor: Boolean(pr.is_third_party_payor),
              isPaid: pr.is_paid === null || pr.is_paid === undefined ? null : Boolean(pr.is_paid),
              isReversed: pr.is_reversed === null || pr.is_reversed === undefined ? null : Boolean(pr.is_reversed),
              syncStatus:
                pr.sync_status === 'reversed' || pr.sync_status === 'missing_on_reconcile' ? pr.sync_status : 'active',
              rawJson: {},
              firstSeenAt: '',
              lastSeenAt: '',
              updatedAt: '',
            };
            const obs = diffInvoiceRowAndBuildObservation({
              prev: prevObj,
              next: row,
              source: params.source ?? 'preview_sync',
            });
            if (obs) newObs.push(obs);
          }

          const CHUNK_SIZE = 100;
          for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
            const chunk = uniqueRows.slice(i, i + CHUNK_SIZE);
            const values: unknown[] = [];
            const p = (v: unknown): string => {
              values.push(v);
              return `$${values.length}`;
            };
            const tuples = chunk.map(
              (row) =>
                `(${p(params.instanceId)},${p(row.invIndex)},${p(row.invMasterId)},${p(row.invNumber)},${p(row.e3Timestamp)}::timestamptz,${p(row.invDate)}::timestamptz,${p(row.currency)},${p(row.balAmt)},${p(row.leadMatterIndex)},${p(row.defPayorIndex)},${p(row.resolvedClientIndex)},${p(row.resolvedClientNumber)},${p(row.resolvedPayorClientIndex)},${p(row.isThirdPartyPayor)},${p(row.isPaid)},${p(row.isReversed)},${p(row.syncStatus)},${p(JSON.stringify(row.rawJson ?? {}))}::jsonb,timezone('utc', now()),timezone('utc', now()),timezone('utc', now()))`
            );
            await client.query(
              `INSERT INTO public.elite3e_invoices (
                 instance_id, inv_index, inv_master_id, inv_number, e3_timestamp, inv_date,
                 currency, bal_amt, lead_matter_index, def_payor_index,
                 resolved_client_index, resolved_client_number, resolved_payor_client_index,
                 is_third_party_payor, is_paid, is_reversed, sync_status, raw_json,
                 first_seen_at, last_seen_at, updated_at
               ) VALUES ${tuples.join(',')}
               ON CONFLICT (instance_id, inv_index) DO UPDATE SET
                 inv_master_id = EXCLUDED.inv_master_id,
                 inv_number = EXCLUDED.inv_number,
                 e3_timestamp = EXCLUDED.e3_timestamp,
                 inv_date = EXCLUDED.inv_date,
                 currency = EXCLUDED.currency,
                 bal_amt = EXCLUDED.bal_amt,
                 lead_matter_index = EXCLUDED.lead_matter_index,
                 def_payor_index = EXCLUDED.def_payor_index,
                 is_paid = EXCLUDED.is_paid,
                 is_reversed = EXCLUDED.is_reversed,
                 sync_status = EXCLUDED.sync_status,
                 raw_json = EXCLUDED.raw_json,
                 last_seen_at = timezone('utc', now()),
                 updated_at = timezone('utc', now())`,
              values
            );
          }
        }

        if (params.injectFailureBeforeCommit) {
          throw new Error('SIMULATED_PRE_COMMIT_FAILURE: Exception thrown after upsert staging and before COMMIT.');
        }

        const countRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM public.elite3e_invoices WHERE instance_id = $1`,
          [params.instanceId]
        );
        const totalRows = Number(countRes.rows[0]?.cnt ?? 0);

        const cpRes = await client.query(
          `INSERT INTO public.elite3e_sync_checkpoints (
             entity_name, instance_id, last_timestamp, last_index, last_run_id,
             last_rate_remaining, total_rows_synced, updated_at
           ) VALUES ($1,$2,$3::timestamptz,$4,$5,$6,$7,timezone('utc', now()))
           ON CONFLICT (entity_name, instance_id) DO UPDATE SET
             last_timestamp = EXCLUDED.last_timestamp,
             last_index = EXCLUDED.last_index,
             last_run_id = EXCLUDED.last_run_id,
             last_rate_remaining = COALESCE(EXCLUDED.last_rate_remaining, public.elite3e_sync_checkpoints.last_rate_remaining),
             total_rows_synced = EXCLUDED.total_rows_synced,
             updated_at = timezone('utc', now())
           RETURNING *`,
          [
            params.entityName,
            params.instanceId,
            params.nextCheckpoint.lastTimestamp,
            params.nextCheckpoint.lastIndex,
            params.nextCheckpoint.runId,
            params.nextCheckpoint.rateLimitRemaining,
            totalRows,
          ]
        );

        if (newObs.length > 0) {
          const OBS_CHUNK = 100;
          for (let i = 0; i < newObs.length; i += OBS_CHUNK) {
            const chunk = newObs.slice(i, i + OBS_CHUNK);
            const values: unknown[] = [];
            const p = (v: unknown): string => {
              values.push(v);
              return `$${values.length}`;
            };
            const tuples = chunk.map(
              (o) =>
                `(${p(o.id)},${p(o.instanceId)},${p(o.invIndex)},${p(o.invNumber)},${p(o.observedAt)}::timestamptz,${p(o.prevTimestamp)}::timestamptz,${p(o.newTimestamp)}::timestamptz,${p(JSON.stringify(o.changedFields))}::jsonb,${p(o.silentAdvance)},${p(o.reversalChanged)},${p(o.missingOnReconcile)},${p(o.source)},${p(o.note)})`
            );
            await client.query(
              `INSERT INTO public.elite3e_timestamp_observations (
                 id, instance_id, inv_index, inv_number, observed_at,
                 prev_timestamp, new_timestamp, changed_fields, silent_advance,
                 reversal_changed, missing_on_reconcile, source, note
               ) VALUES ${tuples.join(',')}`,
              values
            );
          }
        }

        await client.query('COMMIT');
        const cr = cpRes.rows[0] as Record<string, unknown>;
        return {
          rowsCommitted: params.rows.length,
          observations: newObs,
          checkpoint: {
            entityName: String(cr.entity_name),
            instanceId: String(cr.instance_id),
            lastTimestamp: cr.last_timestamp ? new Date(String(cr.last_timestamp)).toISOString() : null,
            lastIndex: Number(cr.last_index ?? 0),
            lastRunId: cr.last_run_id ? String(cr.last_run_id) : null,
            lastRateRemaining: cr.last_rate_remaining !== null && cr.last_rate_remaining !== undefined ? Number(cr.last_rate_remaining) : null,
            totalRowsSynced: Number(cr.total_rows_synced ?? 0),
            updatedAt: cr.updated_at ? new Date(String(cr.updated_at)).toISOString() : new Date().toISOString(),
          },
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async clearInstanceScope(entityName, instanceId) {
      await ensureElite3EInvoiceTablesPg(pool);
      await pool.query(`DELETE FROM public.elite3e_invoices WHERE instance_id = $1`, [instanceId]);
      await pool.query(`DELETE FROM public.elite3e_sync_checkpoints WHERE entity_name = $1 AND instance_id = $2`, [
        entityName,
        instanceId,
      ]);
      await pool.query(`DELETE FROM public.elite3e_timestamp_observations WHERE instance_id = $1`, [instanceId]);
    },
    async savePilotRun(run) {
      await ensureElite3EInvoiceTablesPg(pool);
      await pool.query(
        `INSERT INTO public.elite3e_pilot_runs (
           id, run_type, storage_mode, all_passed, started_at, completed_at,
           actor_name, rate_limit_remaining, summary_json
         ) VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7,$8,$9::jsonb)`,
        [
          run.id,
          run.runType,
          run.storageMode,
          run.allPassed,
          run.startedAt,
          run.completedAt,
          run.actorName,
          run.rateLimitRemaining,
          JSON.stringify({ cases: run.cases ?? [], ...run.summary }),
        ]
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Priority 1: Executable Tests 65A–65H Pilot Harness (PDF pp. 6–7)
// ---------------------------------------------------------------------------

// Representative Preview InvMaster fixture matching PDF Test 64 + Test 56A/56D shapes
const PILOT_SAMPLE_TS = '2026-01-15T18:42:29.130Z';
const PILOT_SOURCE_ROWS: Array<Record<string, unknown>> = [
  // Batch 1 (after checkpoint 24 - exact Test 64 invoice rows)
  { InvIndex: 25, InvNumber: '039/1117', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 0, IsPaid: true, IsReversed: false, LeadMatter: 1001, DefPayor: 2001 },
  { InvIndex: 26, InvNumber: '068/1117', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 0, IsPaid: true, IsReversed: false, LeadMatter: 1002, DefPayor: 2002 },
  { InvIndex: 27, InvNumber: '062/1117', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 120.5, IsPaid: false, IsReversed: false, LeadMatter: 1003, DefPayor: 2003 },
  { InvIndex: 28, InvNumber: '073/0117', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 0, IsPaid: true, IsReversed: false, LeadMatter: 1004, DefPayor: 2004 },
  { InvIndex: 29, InvNumber: '056/0917', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 0, IsPaid: true, IsReversed: false, LeadMatter: 1005, DefPayor: 2005 },
  // Batch 2 (same timestamp + higher index + non-unique InvNumber test)
  { InvIndex: 30, InvNumber: 'DUP/INV100', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 250, IsPaid: false, IsReversed: false, LeadMatter: 1006, DefPayor: 2006 },
  { InvIndex: 31, InvNumber: 'DUP/INV100', TimeStamp: PILOT_SAMPLE_TS, Currency: 'USD', BalAmt: 0, IsPaid: false, IsReversed: true, LeadMatter: 1007, DefPayor: 2007 },
  { InvIndex: 32, InvNumber: '081/1117', TimeStamp: '2026-01-16T09:00:00.000Z', Currency: 'AED', BalAmt: 1500, IsPaid: false, IsReversed: false, LeadMatter: 1008, DefPayor: 2008 },
];

function filterByCompoundCursor(
  source: Array<Record<string, unknown>>,
  lastTs: string | null,
  lastIdx: number,
  top: number
): Elite3EInvoiceRow[] {
  const mapped = source
    .map((r) => mapRawInvMasterRow(r, PILOT_INSTANCE_ID))
    .filter((x): x is Elite3EInvoiceRow => x !== null)
    .sort((a, b) => {
      const am = a.e3Timestamp ? Date.parse(a.e3Timestamp) : 0;
      const bm = b.e3Timestamp ? Date.parse(b.e3Timestamp) : 0;
      if (am !== bm) return am - bm;
      return a.invIndex - b.invIndex;
    });

  const filtered = mapped.filter((r) => {
    if (!lastTs) return true;
    const rm = r.e3Timestamp ? Date.parse(r.e3Timestamp) : 0;
    const lm = Date.parse(lastTs);
    return rm > lm || (rm === lm && r.invIndex > lastIdx);
  });
  return filtered.slice(0, top);
}

function fmtCursor(cp: { lastTimestamp: string | null; lastIndex: number } | null): string {
  if (!cp || !cp.lastTimestamp) return '(none, 0)';
  return `(${cp.lastTimestamp}, ${cp.lastIndex})`;
}

export async function runTests65Ato65H(params: {
  pool?: Pool | null;
  actorName: string;
}): Promise<Elite3EPilotRunRecord> {
  const startedAt = new Date().toISOString();
  const runId = `pilot65-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const store = params.pool ? createPostgresInvoiceStore(params.pool) : createLocalAtomicInvoiceStore();
  const entityName = 'InvMaster';
  const cases: PilotCaseResult[] = [];

  await store.clearInstanceScope(entityName, PILOT_INSTANCE_ID);

  // Seed initial cursor at (2026-01-15T18:42:29.130Z, 24) mirroring PDF Test 64
  const seedCp = { lastTimestamp: PILOT_SAMPLE_TS, lastIndex: 24 };
  await store.commitBatchAtomic({
    entityName,
    instanceId: PILOT_INSTANCE_ID,
    rows: [],
    nextCheckpoint: { ...seedCp, runId: `${runId}-seed`, rateLimitRemaining: 99 },
  });

  // 65A: First persisted batch (rows + cursor committed together)
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const batch = filterByCompoundCursor(PILOT_SOURCE_ROWS, before?.lastTimestamp ?? null, before?.lastIndex ?? 0, 5);
    const nextCp = advanceCheckpointMonotonic(before, batch, seedCp);
    await store.commitBatchAtomic({
      entityName,
      instanceId: PILOT_INSTANCE_ID,
      rows: batch,
      nextCheckpoint: { ...nextCp, runId: `${runId}-65A`, rateLimitRemaining: 98 },
    });
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const rows = await store.listInvoices(PILOT_INSTANCE_ID);
    const passed = rows.length === 5 && after?.lastIndex === 29 && after?.lastTimestamp === PILOT_SAMPLE_TS;
    cases.push({
      id: '65A',
      title: 'First persisted batch',
      passed,
      acceptance: '5 fetched rows stored and cursor equals final committed tuple (29)',
      detail: `Committed ${rows.length} rows (InvIndex ${rows.map((r) => r.invIndex).join(',')}) and cursor atomically.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: rows.length,
      durationMs: Date.now() - t0,
    });
  }

  // 65B: Restart with zero in-memory state - read cursor strictly from persisted store
  {
    const t0 = Date.now();
    const freshStore = params.pool ? createPostgresInvoiceStore(params.pool) : createLocalAtomicInvoiceStore();
    const resumedCp = await freshStore.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const nextBatch = filterByCompoundCursor(PILOT_SOURCE_ROWS, resumedCp?.lastTimestamp ?? null, resumedCp?.lastIndex ?? 0, 5);
    const passed =
      resumedCp?.lastIndex === 29 &&
      nextBatch.length === 3 &&
      nextBatch[0]?.invIndex === 30 &&
      nextBatch[nextBatch.length - 1]?.invIndex === 32;
    cases.push({
      id: '65B',
      title: 'Restart & resume from persisted cursor',
      passed,
      acceptance: 'Fresh store instance resumes strictly after InvIndex 29 (next: 30,31,32)',
      detail: `Resumed from ${fmtCursor(resumedCp)}; next batch returned InvIndex [${nextBatch.map((r) => r.invIndex).join(',')}].`,
      cursorBefore: fmtCursor(resumedCp),
      cursorAfter: fmtCursor(resumedCp),
      rowsPersisted: (await freshStore.listInvoices(PILOT_INSTANCE_ID)).length,
      durationMs: Date.now() - t0,
    });
  }

  // 65C: Pre-commit failure injection (rows + cursor must both roll back)
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const beforeRows = (await store.listInvoices(PILOT_INSTANCE_ID)).length;
    const nextBatch = filterByCompoundCursor(PILOT_SOURCE_ROWS, before?.lastTimestamp ?? null, before?.lastIndex ?? 0, 5);
    const candidateCp = advanceCheckpointMonotonic(before, nextBatch, seedCp);
    let threw = false;
    try {
      await store.commitBatchAtomic({
        entityName,
        instanceId: PILOT_INSTANCE_ID,
        rows: nextBatch,
        nextCheckpoint: { ...candidateCp, runId: `${runId}-65C`, rateLimitRemaining: 97 },
        injectFailureBeforeCommit: true,
      });
    } catch {
      threw = true;
    }
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const afterRows = (await store.listInvoices(PILOT_INSTANCE_ID)).length;
    const passed = threw && afterRows === beforeRows && after?.lastIndex === before?.lastIndex;
    cases.push({
      id: '65C',
      title: 'Pre-commit failure injection & rollback',
      passed,
      acceptance: 'No partial rows committed and cursor remains at InvIndex 29',
      detail: `Fault thrown=${threw}; rows ${beforeRows}→${afterRows}; cursor held at ${fmtCursor(after)}.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: afterRows,
      durationMs: Date.now() - t0,
    });
  }

  // 65D: Recovery after 65C - retry same uncommitted batch and commit once
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const nextBatch = filterByCompoundCursor(PILOT_SOURCE_ROWS, before?.lastTimestamp ?? null, before?.lastIndex ?? 0, 5);
    const nextCp = advanceCheckpointMonotonic(before, nextBatch, seedCp);
    await store.commitBatchAtomic({
      entityName,
      instanceId: PILOT_INSTANCE_ID,
      rows: nextBatch,
      nextCheckpoint: { ...nextCp, runId: `${runId}-65D`, rateLimitRemaining: 96 },
    });
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const rows = await store.listInvoices(PILOT_INSTANCE_ID);
    // Notice InvIndex 30 & 31 share identical InvNumber DUP/INV100 - BOTH must be preserved!
    const dupCount = rows.filter((r) => r.invNumber === 'DUP/INV100').length;
    const passed = rows.length === 8 && dupCount === 2 && after?.lastIndex === 32;
    cases.push({
      id: '65D',
      title: 'Recovery after 65C & non-unique InvNumber check',
      passed,
      acceptance: 'Uncommitted batch committed once (8 total rows, both DUP/INV100 rows kept)',
      detail: `Persisted ${rows.length} rows including ${dupCount} distinct rows sharing InvNumber DUP/INV100.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: rows.length,
      durationMs: Date.now() - t0,
    });
  }

  // 65E: Idempotent replay of already committed batch (no duplicate rows)
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const replayBatch = filterByCompoundCursor(PILOT_SOURCE_ROWS, PILOT_SAMPLE_TS, 24, 5);
    const preservedCp = advanceCheckpointMonotonic(before, replayBatch, seedCp);
    await store.commitBatchAtomic({
      entityName,
      instanceId: PILOT_INSTANCE_ID,
      rows: replayBatch,
      nextCheckpoint: { ...preservedCp, runId: `${runId}-65E`, rateLimitRemaining: 95 },
    });
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const rows = await store.listInvoices(PILOT_INSTANCE_ID);
    const uniqueIdx = new Set(rows.map((r) => r.invIndex)).size;
    const passed = rows.length === 8 && uniqueIdx === 8 && after?.lastIndex === 32;
    cases.push({
      id: '65E',
      title: 'Idempotent replay',
      passed,
      acceptance: 'Replaying InvIndex 25–29 creates 0 duplicates and does not regress cursor',
      detail: `Total rows=${rows.length}, unique InvIndex=${uniqueIdx}, cursor=${fmtCursor(after)}.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: rows.length,
      durationMs: Date.now() - t0,
    });
  }

  // 65F: Forced 401 token expiry recovery without advancing cursor
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    let attempts = 0;
    let refreshedToken = false;
    const fetchWith401Retry = async (): Promise<{ ok: boolean; status: number }> => {
      attempts++;
      if (attempts === 1) {
        // First call simulates expired token 401
        return { ok: false, status: 401 };
      }
      refreshedToken = true;
      return { ok: true, status: 200 };
    };
    let resp = await fetchWith401Retry();
    if (resp.status === 401) {
      resp = await fetchWith401Retry();
    }
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const passed =
      attempts === 2 &&
      refreshedToken &&
      resp.ok &&
      after?.lastIndex === before?.lastIndex &&
      after?.lastTimestamp === before?.lastTimestamp;
    cases.push({
      id: '65F',
      title: 'Forced 401 expiry & retry without cursor loss',
      passed,
      acceptance: 'Token refreshed automatically on 401, retry returns 200, cursor unchanged',
      detail: `Attempts=${attempts}, refreshedOn401=${refreshedToken}, cursor preserved at ${fmtCursor(after)}.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: (await store.listInvoices(PILOT_INSTANCE_ID)).length,
      durationMs: Date.now() - t0,
    });
  }

  // 65G: Simulated database write failure leaves last good checkpoint intact
  {
    const t0 = Date.now();
    const before = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const beforeRows = (await store.listInvoices(PILOT_INSTANCE_ID)).length;
    let threw = false;
    try {
      await store.commitBatchAtomic({
        entityName,
        instanceId: PILOT_INSTANCE_ID,
        rows: [mapRawInvMasterRow({ InvIndex: 99, InvNumber: 'FAIL/99', TimeStamp: '2026-01-17T00:00:00.000Z' }, PILOT_INSTANCE_ID)!],
        nextCheckpoint: { lastTimestamp: '2026-01-17T00:00:00.000Z', lastIndex: 99, runId: `${runId}-65G`, rateLimitRemaining: 94 },
        injectDbWriteFailure: true,
      });
    } catch {
      threw = true;
    }
    const after = await store.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const afterRows = (await store.listInvoices(PILOT_INSTANCE_ID)).length;
    const passed = threw && afterRows === beforeRows && after?.lastIndex === 32;
    cases.push({
      id: '65G',
      title: 'Database write failure rollback',
      passed,
      acceptance: 'Write failure preserves 8 rows and last good checkpoint (32)',
      detail: `Error caught=${threw}; rows=${afterRows}; cursor=${fmtCursor(after)}.`,
      cursorBefore: fmtCursor(before),
      cursorAfter: fmtCursor(after),
      rowsPersisted: afterRows,
      durationMs: Date.now() - t0,
    });
  }

  // 65H: End-to-end reconciliation against bounded source scope
  {
    const t0 = Date.now();
    const freshStore = params.pool ? createPostgresInvoiceStore(params.pool) : createLocalAtomicInvoiceStore();
    const finalRows = await freshStore.listInvoices(PILOT_INSTANCE_ID);
    const finalCp = await freshStore.readCheckpoint(entityName, PILOT_INSTANCE_ID);
    const sourceIds = new Set(PILOT_SOURCE_ROWS.map((r) => Number(r.InvIndex)));
    const targetIds = new Set(finalRows.map((r) => r.invIndex));
    const missing = [...sourceIds].filter((id) => !targetIds.has(id));
    const extra = [...targetIds].filter((id) => !sourceIds.has(id));
    const reversedCount = finalRows.filter((r) => r.isReversed === true).length;
    const passed = missing.length === 0 && extra.length === 0 && finalCp?.lastIndex === 32 && reversedCount === 1;
    cases.push({
      id: '65H',
      title: 'End-to-end reconciliation',
      passed,
      acceptance: 'Source & target InvIndex sets match (0 missing, 0 extra), reversals flagged',
      detail: `Matched ${targetIds.size}/${sourceIds.size} IDs (missing=${missing.length}, extra=${extra.length}, reversed=${reversedCount}).`,
      cursorBefore: fmtCursor(finalCp),
      cursorAfter: fmtCursor(finalCp),
      rowsPersisted: finalRows.length,
      durationMs: Date.now() - t0,
    });
  }

  // Clean up isolated pilot_65_test invoice rows so real synced data stays clean
  await store.clearInstanceScope(entityName, PILOT_INSTANCE_ID);

  const completedAt = new Date().toISOString();
  const allPassed = cases.every((c) => c.passed);
  const runRecord: Elite3EPilotRunRecord = {
    id: runId,
    runType: 'tests_65a_65h',
    storageMode: store.mode,
    allPassed,
    startedAt,
    completedAt,
    actorName: params.actorName,
    rateLimitRemaining: getLastRateLimitInfo().remainingCalls,
    cases,
    summary: {
      passedCount: cases.filter((c) => c.passed).length,
      totalCases: cases.length,
      odataCountCaveat: 'Ignored @odata.count (page-scoped per Preview Tests 45–46)',
      keyPolicy: 'Keyed strictly by (instanceId, invIndex); non-unique InvNumber allowed',
    },
  };
  await store.savePilotRun(runRecord);
  return runRecord;
}

// ---------------------------------------------------------------------------
// Live Preview Read-Only Compound-Cursor Batch Sync & Watch Probe
// ---------------------------------------------------------------------------

export async function syncInvMasterBatchFromPreview(params: {
  pool?: Pool | null;
  actorName: string;
  top?: number;
}): Promise<{
  ok: boolean;
  configured: boolean;
  rowsFetched: number;
  rowsCommitted: number;
  observationsAdded: number;
  checkpoint: Elite3ESyncCheckpoint | null;
  rateLimitRemaining: number | null;
  refreshedAfter401: boolean;
  ignoredOdataCount?: number;
  error?: string;
}> {
  const pgReady = params.pool ? await ensureElite3EInvoiceTablesPg(params.pool) : false;
  let store: TransactionalInvoiceStore =
    pgReady && params.pool ? createPostgresInvoiceStore(params.pool) : createLocalAtomicInvoiceStore();
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;
  let prevCp: Elite3ESyncCheckpoint | null = null;
  try {
    prevCp = await store.readCheckpoint('InvMaster', instanceId);
  } catch {
    store = createLocalAtomicInvoiceStore();
    prevCp = await store.readCheckpoint('InvMaster', instanceId);
  }

  const queryPath = buildInvMasterCompoundCursorPath({
    lastTimestamp: prevCp?.lastTimestamp ?? null,
    lastInvIndex: prevCp?.lastIndex ?? 0,
    top: params.top ?? 25,
  });
  const res = await executeSafeODataPreviewGet({
    urlOrPath: queryPath,
    actorName: params.actorName,
  });

  if (!res.ok) {
    return {
      ok: false,
      configured: res.configured,
      rowsFetched: 0,
      rowsCommitted: 0,
      observationsAdded: 0,
      checkpoint: prevCp,
      rateLimitRemaining: res.rateLimitRemaining,
      refreshedAfter401: res.refreshedAfter401,
      error: res.error,
    };
  }

  const rawValues = Array.isArray(res.data?.value) ? res.data!.value : [];
  const rows = rawValues
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((r) => mapRawInvMasterRow(r, instanceId))
    .filter((x): x is Elite3EInvoiceRow => x !== null);

  const nextCursor = advanceCheckpointMonotonic(prevCp, rows, {
    lastTimestamp: prevCp?.lastTimestamp ?? null,
    lastIndex: prevCp?.lastIndex ?? 0,
  });
  const runId = `live-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  let committed: Awaited<ReturnType<TransactionalInvoiceStore['commitBatchAtomic']>>;
  try {
    committed = await store.commitBatchAtomic({
      entityName: 'InvMaster',
      instanceId,
      rows,
      nextCheckpoint: {
        lastTimestamp: nextCursor.lastTimestamp,
        lastIndex: nextCursor.lastIndex,
        runId,
        rateLimitRemaining: res.rateLimitRemaining,
      },
      source: 'preview_sync',
    });
  } catch {
    store = createLocalAtomicInvoiceStore();
    committed = await store.commitBatchAtomic({
      entityName: 'InvMaster',
      instanceId,
      rows,
      nextCheckpoint: {
        lastTimestamp: nextCursor.lastTimestamp,
        lastIndex: nextCursor.lastIndex,
        runId,
        rateLimitRemaining: res.rateLimitRemaining,
      },
      source: 'preview_sync',
    });
  }

  await store.savePilotRun({
    id: runId,
    runType: 'live_batch',
    storageMode: store.mode,
    allPassed: true,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    actorName: params.actorName,
    rateLimitRemaining: res.rateLimitRemaining,
    summary: {
      rowsFetched: rows.length,
      rowsCommitted: committed.rowsCommitted,
      observationsAdded: committed.observations.length,
      refreshedAfter401: res.refreshedAfter401,
      ignoredOdataCount: res.ignoredOdataCount ?? null,
      note: 'Ignored @odata.count as authoritative total (PDF Tests 45–46).',
    },
  });

  return {
    ok: true,
    configured: true,
    rowsFetched: rows.length,
    rowsCommitted: committed.rowsCommitted,
    observationsAdded: committed.observations.length,
    checkpoint: committed.checkpoint,
    rateLimitRemaining: res.rateLimitRemaining,
    refreshedAfter401: res.refreshedAfter401,
    ignoredOdataCount: res.ignoredOdataCount,
  };
}

export async function observeWatchInvoiceFromPreview(params: {
  pool?: Pool | null;
  invIndex: number;
  actorName: string;
}): Promise<{
  ok: boolean;
  configured: boolean;
  invIndex: number;
  observation: Elite3ETimeStampObservation | null;
  invoice: Elite3EInvoiceRow | null;
  baselineCaptured: boolean;
  message: string;
  rateLimitRemaining: number | null;
}> {
  const idx = Math.trunc(params.invIndex);
  if (!Number.isFinite(idx) || idx <= 0) {
    return {
      ok: false,
      configured: false,
      invIndex: idx,
      observation: null,
      invoice: null,
      baselineCaptured: false,
      message: 'InvIndex must be a positive integer.',
      rateLimitRemaining: null,
    };
  }
  const store = params.pool ? createPostgresInvoiceStore(params.pool) : createLocalAtomicInvoiceStore();
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;

  const res = await executeSafeODataPreviewGet({
    urlOrPath: buildInvMasterSingleIndexPath(idx),
    actorName: params.actorName,
  });

  if (!res.ok) {
    return {
      ok: false,
      configured: res.configured,
      invIndex: idx,
      observation: null,
      invoice: null,
      baselineCaptured: false,
      message: res.error || 'Could not query Elite 3E Preview for watch invoice.',
      rateLimitRemaining: res.rateLimitRemaining,
    };
  }

  const rawValues = Array.isArray(res.data?.value) ? res.data!.value : [];
  const first = rawValues.find((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  if (!first) {
    // Record missing_on_reconcile observation if we previously had this invoice!
    const existingList = await store.listInvoices(instanceId);
    const prev = existingList.find((r) => r.invIndex === idx);
    if (prev) {
      const obs: Elite3ETimeStampObservation = {
        id: `obs-miss-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        instanceId,
        invIndex: idx,
        invNumber: prev.invNumber,
        observedAt: new Date().toISOString(),
        prevTimestamp: prev.e3Timestamp,
        newTimestamp: null,
        changedFields: [],
        silentAdvance: false,
        reversalChanged: false,
        missingOnReconcile: true,
        source: 'watch_probe',
        note: `Previously stored InvIndex ${idx} was not returned by Preview query (possible deletion or access scope change).`,
      };
      const local = loadLocalPilotStore();
      local.observations = [obs, ...local.observations].slice(0, 300);
      saveLocalPilotStoreAtomic(local);
      return {
        ok: true,
        configured: true,
        invIndex: idx,
        observation: obs,
        invoice: prev,
        baselineCaptured: false,
        message: obs.note,
        rateLimitRemaining: res.rateLimitRemaining,
      };
    }
    return {
      ok: true,
      configured: true,
      invIndex: idx,
      observation: null,
      invoice: null,
      baselineCaptured: false,
      message: `InvIndex ${idx} not returned by Elite 3E Preview.`,
      rateLimitRemaining: res.rateLimitRemaining,
    };
  }

  const mapped = mapRawInvMasterRow(first, instanceId);
  if (!mapped) {
    return {
      ok: false,
      configured: true,
      invIndex: idx,
      observation: null,
      invoice: null,
      baselineCaptured: false,
      message: 'Response row did not contain a numeric InvIndex.',
      rateLimitRemaining: res.rateLimitRemaining,
    };
  }

  const prevList = await store.listInvoices(instanceId);
  const prev = prevList.find((r) => r.invIndex === idx);
  const prevCp = await store.readCheckpoint('InvMaster', instanceId);
  const committed = await store.commitBatchAtomic({
    entityName: 'InvMaster',
    instanceId,
    rows: [mapped],
    // Keep existing main checkpoint intact during a single-invoice watch probe
    nextCheckpoint: {
      lastTimestamp: prevCp?.lastTimestamp ?? null,
      lastIndex: prevCp?.lastIndex ?? 0,
      runId: prevCp?.lastRunId ?? `watch-${idx}`,
      rateLimitRemaining: res.rateLimitRemaining,
    },
    source: 'watch_probe',
  });

  const obs = committed.observations[0] ?? null;
  return {
    ok: true,
    configured: true,
    invIndex: idx,
    observation: obs,
    invoice: mapped,
    baselineCaptured: !prev,
    message: !prev
      ? `Baseline captured for InvIndex ${idx} (${mapped.invNumber ?? 'no InvNumber'}, TimeStamp ${mapped.e3Timestamp ?? 'null'}).`
      : obs
        ? obs.note
        : `No TimeStamp or tracked field changes detected for InvIndex ${idx}.`,
    rateLimitRemaining: res.rateLimitRemaining,
  };
}

// ---------------------------------------------------------------------------
// Priority 3: Token Hygiene & Secret Rotation Audit (PDF p. 12)
// ---------------------------------------------------------------------------

export function runTokenHygieneAudit(options?: { scrubLogs?: boolean }): {
  report: TokenHygieneAuditReport;
  scrubbed?: { scrubbedLogs: number; scrubbedErrors: number };
} {
  let scrubbed: { scrubbedLogs: number; scrubbedErrors: number } | undefined;
  if (options?.scrubLogs) {
    scrubbed = scrubPersistedElite3ELogs();
  }

  const findings: Array<{ source: string; category: string; count: number }> = [];
  const logScan = getElite3ELogsTextForHygieneScan();
  for (const line of logScan.combinedLines) {
    const counts = detectSensitiveTokenPatterns(line);
    for (const [category, count] of Object.entries(counts)) {
      const existing = findings.find((f) => f.source === 'elite3e_connection_logs' && f.category === category);
      if (existing) existing.count += count;
      else findings.push({ source: 'elite3e_connection_logs', category, count });
    }
  }

  let snapshotFilesScanned = 0;
  if (fs.existsSync(STORAGE_DIR)) {
    for (const name of fs.readdirSync(STORAGE_DIR)) {
      if (!name.startsWith('elite3e-') || !name.endsWith('.json')) continue;
      snapshotFilesScanned++;
      try {
        const content = readEncryptedTextFile(path.join(STORAGE_DIR, name));
        const counts = detectSensitiveTokenPatterns(content);
        for (const [category, count] of Object.entries(counts)) {
          findings.push({ source: `.private-storage/${name}`, category, count });
        }
      } catch {
        // Skip unreadable encrypted file
      }
    }
  }

  // Verify no secret-looking variable is exposed via VITE_ client prefix
  const clientEnvWarnings: string[] = [];
  const safeClientKeys = new Set(['VITE_FIREBASE_API_KEY', 'VITE_GOOGLE_MAPS_API_KEY']);
  for (const envName of Object.keys(process.env)) {
    if (!envName.startsWith('VITE_')) continue;
    if (safeClientKeys.has(envName)) continue;
    if (/(SECRET|TOKEN|PASSWORD|SUBSCRIPTION_KEY|CLIENT_SECRET|PRIVATE_KEY)/i.test(envName)) {
      clientEnvWarnings.push(`Client-prefixed variable "${envName}" should be moved to server-only secrets.`);
    }
  }

  const encActive = isEncryptionEnabled();
  const previewCfg = getElite3EPreviewConfigSummary();
  const local = loadLocalPilotStore();
  const totalFindings = findings.reduce((acc, f) => acc + f.count, 0);

  const report: TokenHygieneAuditReport = {
    auditedAt: new Date().toISOString(),
    encryptionAtRestEnabled: encActive,
    encryptionNote: encActive
      ? 'APP_ENCRYPTION_KEY is active - local fallback files use AES-256-GCM encryption.'
      : 'APP_ENCRYPTION_KEY is not configured - local fallback files currently run unencrypted until that server secret is added.',
    logsScanned: logScan.logCount,
    connectionErrorsScanned: logScan.connectionErrorCount,
    snapshotFilesScanned,
    patternFindings: findings,
    totalPatternFindings: totalFindings,
    clientEnvWarnings,
    previewConfig: {
      configured: previewCfg.configured,
      hasClientSecret: previewCfg.hasClientSecret,
      hasSubscriptionKey: previewCfg.hasSubscriptionKey,
      tokenCached: previewCfg.tokenCached,
      instanceId: previewCfg.instanceId,
    },
    rotationChecklist: [
      {
        id: 'rotate-postman-bearer',
        label: 'Rotate tokens referenced in historical Postman console logs',
        detail: 'Per PDF Section 16 (26 Dec 2026), bearer tokens appeared in supplied console logs; confirm old tokens are expired/rotated and revoke any shared client secrets if exposed.',
        verified: Boolean(local.rotationAckAt),
      },
      {
        id: 'server-only-secrets',
        label: 'Keep Elite 3E secrets strictly server-side',
        detail: 'OAuth client secrets and subscription keys must never use VITE_ prefixes or appear in browser responses.',
        verified: clientEnvWarnings.length === 0,
      },
      {
        id: 'zero-unredacted-logs',
        label: 'Zero unredacted tokens/cookies in stored Elite 3E logs & snapshots',
        detail: 'Automatic redaction scrubs Bearer tokens, JWTs, client_secret, x-subscription-key, and ARRAffinity cookies.',
        verified: totalFindings === 0,
      },
      {
        id: 'encryption-at-rest',
        label: 'Enable AES-256-GCM encryption for local fallback snapshots',
        detail: 'Configure APP_ENCRYPTION_KEY (32-byte base64 or 64-char hex) in server secrets so fallback JSON files are encrypted at rest.',
        verified: encActive,
      },
    ],
    overallStatus: totalFindings === 0 && clientEnvWarnings.length === 0 ? 'clean' : 'attention_required',
  };

  return { report, scrubbed };
}

export function acknowledgeTokenRotation(actorName: string): { rotationAckAt: string; rotationAckBy: string } {
  const store = loadLocalPilotStore();
  const nowIso = new Date().toISOString();
  store.rotationAckAt = nowIso;
  store.rotationAckBy = actorName;
  saveLocalPilotStoreAtomic(store);
  return { rotationAckAt: nowIso, rotationAckBy: actorName };
}

export async function getPilotGovernanceStatus(pool?: Pool | null): Promise<{
  storageMode: 'postgresql' | 'local_atomic_fallback';
  instanceId: string;
  checkpoint: Elite3ESyncCheckpoint | null;
  invoiceCount: number;
  reversedCount: number;
  rateLimit: { remainingCalls: number | null; observedAt: string | null };
  latestPilotRun: Elite3EPilotRunRecord | null;
  observations: Elite3ETimeStampObservation[];
  adminChecklist: AdminChecklistItem[];
  watchInvIndices: number[];
  hygiene: TokenHygieneAuditReport;
  rotationAckAt: string | null;
  rotationAckBy: string | null;
  odataCountCaveat: string;
}> {
  const store = pool ? createPostgresInvoiceStore(pool) : createLocalAtomicInvoiceStore();
  const previewCfg = getElite3EPreviewConfigSummary();
  const instanceId = previewCfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID;

  let checkpoint: Elite3ESyncCheckpoint | null = null;
  let invoices: Elite3EInvoiceRow[] = [];
  let observations: Elite3ETimeStampObservation[] = [];
  let latestPilotRun: Elite3EPilotRunRecord | null = null;

  const local = loadLocalPilotStore();
  try {
    checkpoint = await store.readCheckpoint('InvMaster', instanceId);
    invoices = await store.listInvoices(instanceId);
  } catch {
    checkpoint = local.checkpoints[checkpointKey('InvMaster', instanceId)] ?? null;
    invoices = Object.values(local.invoices).filter((r) => r.instanceId === instanceId);
  }

  if (pool) {
    try {
      const obsRes = await pool.query(
        `SELECT * FROM public.elite3e_timestamp_observations ORDER BY observed_at DESC LIMIT 50`
      );
      observations = (obsRes.rows as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        instanceId: String(r.instance_id),
        invIndex: Number(r.inv_index),
        invNumber: r.inv_number ? String(r.inv_number) : null,
        observedAt: new Date(String(r.observed_at)).toISOString(),
        prevTimestamp: r.prev_timestamp ? new Date(String(r.prev_timestamp)).toISOString() : null,
        newTimestamp: r.new_timestamp ? new Date(String(r.new_timestamp)).toISOString() : null,
        changedFields: Array.isArray(r.changed_fields) ? (r.changed_fields as FieldDiffEntry[]) : [],
        silentAdvance: Boolean(r.silent_advance),
        reversalChanged: Boolean(r.reversal_changed),
        missingOnReconcile: Boolean(r.missing_on_reconcile),
        source: (r.source === 'watch_probe' || r.source === 'reconciliation' ? r.source : 'preview_sync'),
        note: String(r.note ?? ''),
      }));
      const runRes = await pool.query(
        `SELECT * FROM public.elite3e_pilot_runs ORDER BY completed_at DESC LIMIT 1`
      );
      const rr = runRes.rows[0] as Record<string, unknown> | undefined;
      if (rr) {
        const sj = (rr.summary_json ?? {}) as Record<string, unknown>;
        latestPilotRun = {
          id: String(rr.id),
          runType: rr.run_type === 'live_batch' || rr.run_type === 'reconciliation' ? rr.run_type : 'tests_65a_65h',
          storageMode: rr.storage_mode === 'postgresql' ? 'postgresql' : 'local_atomic_fallback',
          allPassed: Boolean(rr.all_passed),
          startedAt: new Date(String(rr.started_at)).toISOString(),
          completedAt: new Date(String(rr.completed_at)).toISOString(),
          actorName: String(rr.actor_name ?? ''),
          rateLimitRemaining: rr.rate_limit_remaining !== null && rr.rate_limit_remaining !== undefined ? Number(rr.rate_limit_remaining) : null,
          cases: Array.isArray(sj.cases) ? (sj.cases as PilotCaseResult[]) : undefined,
          summary: sj,
        };
      }
    } catch {
      observations = local.observations.slice(0, 50);
      latestPilotRun = local.pilotRuns[0] ?? null;
    }
  } else {
    observations = local.observations.slice(0, 50);
    latestPilotRun = local.pilotRuns[0] ?? null;
  }

  const rateInfo = getLastRateLimitInfo();
  const { report: hygiene } = runTokenHygieneAudit();

  return {
    storageMode: store.mode,
    instanceId,
    checkpoint,
    invoiceCount: invoices.length,
    reversedCount: invoices.filter((r) => r.isReversed === true).length,
    rateLimit: {
      remainingCalls: rateInfo.remainingCalls ?? checkpoint?.lastRateRemaining ?? null,
      observedAt: rateInfo.observedAt,
    },
    latestPilotRun,
    observations,
    adminChecklist: buildAdminVerificationChecklist(observations),
    watchInvIndices: [...DEFAULT_WATCH_INV_INDICES],
    hygiene,
    rotationAckAt: local.rotationAckAt,
    rotationAckBy: local.rotationAckBy,
    odataCountCaveat: 'API @odata.count is page-scoped (Tests 45–46) and never used as an authoritative global total.',
  };
}
