import fs from 'fs';
import path from 'path';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { getDbPool } from './db.ts';
import type { VendorStatusState } from './integrations.ts';

export type BridgerEnv = 'test' | 'production';

export interface PersistedIntegrationSettings {
  bridgerEnvironment: BridgerEnv | null;
  vendorStatus: Partial<VendorStatusState>;
  bridgerTestSearchNameOverride: string;
  bridgerProdSearchNameOverride: string;
  bridgerWriteResultsDefault: boolean;
  bridgerPreviewPasswordRotatedAt: string | null;
  bridgerPreviewPasswordRotatedBy: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface BridgerScreeningRunRecord {
  id: string;
  correlationId: string;
  environment: BridgerEnv;
  operation: string;
  requestId?: string;
  searchName?: string;
  writeResultsToDb: boolean;
  recordsProcessed: number;
  matchCount: number;
  resultIds: string[];
  runIds: string[];
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
  rateLimitReset: string | null;
  ok: boolean;
  errorCode?: string;
  createdBy: string;
  createdAt: string;
}

const STORAGE_DIR = path.join(resolvePrivateStorageRoot(), 'integration-settings');
const SETTINGS_FILE = path.join(STORAGE_DIR, 'state.json');
const RUNS_FILE = path.join(STORAGE_DIR, 'bridger-runs.json');
const MAX_LOCAL_RUNS = 200;

function defaultSettings(): PersistedIntegrationSettings {
  return {
    bridgerEnvironment: null,
    vendorStatus: {},
    bridgerTestSearchNameOverride: '',
    bridgerProdSearchNameOverride: '',
    bridgerWriteResultsDefault: false,
    bridgerPreviewPasswordRotatedAt: null,
    bridgerPreviewPasswordRotatedBy: null,
    updatedBy: 'system',
    updatedAt: new Date().toISOString(),
  };
}

let cachedSettings: PersistedIntegrationSettings = loadSettingsFromLocalFile();
let cachedRuns: BridgerScreeningRunRecord[] = loadRunsFromLocalFile();

function sanitizeSearchName(raw?: string | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  return /^[A-Za-z0-9 _().-]{1,100}$/.test(s) ? s : '';
}

function sanitizeVendorStatus(input: unknown): Partial<VendorStatusState> {
  if (!input || typeof input !== 'object') return {};
  const obj = input as Record<string, unknown>;
  const out: Partial<VendorStatusState> = {};
  const keys: Array<keyof VendorStatusState> = [
    'threeEAvailable',
    'bridgerAvailable',
    'sharePointAvailable',
    'iManageAvailable',
    'entraIdAvailable',
  ];
  for (const k of keys) {
    if (typeof obj[k] === 'boolean') out[k] = obj[k] as boolean;
  }
  return out;
}

function loadSettingsFromLocalFile(): PersistedIntegrationSettings {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return defaultSettings();
    const raw = readEncryptedTextFile(SETTINGS_FILE);
    const parsed = JSON.parse(raw) as Partial<PersistedIntegrationSettings>;
    return {
      bridgerEnvironment:
        parsed.bridgerEnvironment === 'test' || parsed.bridgerEnvironment === 'production'
          ? parsed.bridgerEnvironment
          : null,
      vendorStatus: sanitizeVendorStatus(parsed.vendorStatus),
      bridgerTestSearchNameOverride: sanitizeSearchName(parsed.bridgerTestSearchNameOverride),
      bridgerProdSearchNameOverride: sanitizeSearchName(parsed.bridgerProdSearchNameOverride),
      bridgerWriteResultsDefault: Boolean(parsed.bridgerWriteResultsDefault),
      bridgerPreviewPasswordRotatedAt:
        typeof parsed.bridgerPreviewPasswordRotatedAt === 'string'
          ? parsed.bridgerPreviewPasswordRotatedAt
          : null,
      bridgerPreviewPasswordRotatedBy:
        typeof parsed.bridgerPreviewPasswordRotatedBy === 'string'
          ? parsed.bridgerPreviewPasswordRotatedBy
          : null,
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : 'system',
      updatedAt:
        typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return defaultSettings();
  }
}

function saveSettingsToLocalFile(settings: PersistedIntegrationSettings): void {
  try {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
    writeEncryptedTextFileAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch (err) {
    console.warn('[integrationSettingsStore] Failed to write local encrypted settings:', (err as Error).message);
  }
}

function loadRunsFromLocalFile(): BridgerScreeningRunRecord[] {
  try {
    if (!fs.existsSync(RUNS_FILE)) return [];
    const raw = readEncryptedTextFile(RUNS_FILE);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BridgerScreeningRunRecord[]).slice(0, MAX_LOCAL_RUNS) : [];
  } catch {
    return [];
  }
}

function saveRunsToLocalFile(runs: BridgerScreeningRunRecord[]): void {
  try {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
    writeEncryptedTextFileAtomic(RUNS_FILE, JSON.stringify(runs.slice(0, MAX_LOCAL_RUNS), null, 2));
  } catch (err) {
    console.warn('[integrationSettingsStore] Failed to write local encrypted Bridger runs:', (err as Error).message);
  }
}

export function getCachedIntegrationSettings(): PersistedIntegrationSettings {
  return { ...cachedSettings, vendorStatus: { ...cachedSettings.vendorStatus } };
}

export function getCachedBridgerSearchOverride(env: BridgerEnv): string {
  return env === 'test'
    ? cachedSettings.bridgerTestSearchNameOverride
    : cachedSettings.bridgerProdSearchNameOverride;
}

export function getRecentBridgerRuns(limit = 25, requestId?: string): BridgerScreeningRunRecord[] {
  const filtered = requestId
    ? cachedRuns.filter((r) => r.requestId === requestId)
    : cachedRuns;
  return filtered.slice(0, Math.max(1, Math.min(100, limit)));
}

export async function initIntegrationSettingsStore(): Promise<void> {
  const pool = getDbPool();
  if (!pool) return;
  try {
    const migPath = path.resolve(
      process.cwd(),
      'supabase/migrations/0022_integration_settings_and_bridger_controls.sql'
    );
    if (fs.existsSync(migPath)) {
      await pool.query(fs.readFileSync(migPath, 'utf8'));
    }

    const res = await pool.query<{
      bridger_environment: string;
      vendor_status_jsonb: Record<string, unknown>;
      bridger_test_search_name_override: string | null;
      bridger_prod_search_name_override: string | null;
      bridger_write_results_default: boolean;
      bridger_preview_password_rotated_at: Date | null;
      bridger_preview_password_rotated_by: string | null;
      updated_by: string;
      updated_at: Date;
    }>('SELECT * FROM public.integration_settings WHERE id = $1', ['default']);

    if (res.rows[0]) {
      const row = res.rows[0];
      cachedSettings = {
        bridgerEnvironment:
          row.bridger_environment === 'production' ? 'production' : 'test',
        vendorStatus: sanitizeVendorStatus(row.vendor_status_jsonb),
        bridgerTestSearchNameOverride: sanitizeSearchName(row.bridger_test_search_name_override),
        bridgerProdSearchNameOverride: sanitizeSearchName(row.bridger_prod_search_name_override),
        bridgerWriteResultsDefault: Boolean(row.bridger_write_results_default),
        bridgerPreviewPasswordRotatedAt: row.bridger_preview_password_rotated_at
          ? new Date(row.bridger_preview_password_rotated_at).toISOString()
          : null,
        bridgerPreviewPasswordRotatedBy: row.bridger_preview_password_rotated_by ?? null,
        updatedBy: row.updated_by || 'system',
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
      };
      saveSettingsToLocalFile(cachedSettings);
    }

    const runsRes = await pool.query<{
      id: string;
      correlation_id: string;
      environment: BridgerEnv;
      operation: string;
      request_id: string | null;
      search_name: string | null;
      write_results_to_db: boolean;
      records_processed: number;
      match_count: number;
      result_ids_jsonb: string[];
      run_ids_jsonb: string[];
      rate_limit_limit: number | null;
      rate_limit_remaining: number | null;
      rate_limit_reset: string | null;
      ok: boolean;
      error_code: string | null;
      created_by: string;
      created_at: Date;
    }>(
      'SELECT * FROM public.bridger_screening_runs ORDER BY created_at DESC LIMIT $1',
      [MAX_LOCAL_RUNS]
    );
    if (runsRes.rows.length > 0) {
      cachedRuns = runsRes.rows.map((r) => ({
        id: r.id,
        correlationId: r.correlation_id,
        environment: r.environment,
        operation: r.operation,
        requestId: r.request_id ?? undefined,
        searchName: r.search_name ?? undefined,
        writeResultsToDb: Boolean(r.write_results_to_db),
        recordsProcessed: Number(r.records_processed ?? 0),
        matchCount: Number(r.match_count ?? 0),
        resultIds: Array.isArray(r.result_ids_jsonb) ? r.result_ids_jsonb : [],
        runIds: Array.isArray(r.run_ids_jsonb) ? r.run_ids_jsonb : [],
        rateLimitLimit: r.rate_limit_limit,
        rateLimitRemaining: r.rate_limit_remaining,
        rateLimitReset: r.rate_limit_reset,
        ok: Boolean(r.ok),
        errorCode: r.error_code ?? undefined,
        createdBy: r.created_by,
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      }));
      saveRunsToLocalFile(cachedRuns);
    }
  } catch (err) {
    console.warn('[integrationSettingsStore] DB init warning (using local encrypted fallback):', (err as Error).message);
  }
}

export async function updatePersistedIntegrationSettings(
  patch: Partial<{
    bridgerEnvironment: BridgerEnv;
    vendorStatus: Partial<VendorStatusState>;
    bridgerTestSearchNameOverride: string;
    bridgerProdSearchNameOverride: string;
    bridgerWriteResultsDefault: boolean;
    bridgerPreviewPasswordRotatedAt: string | null;
    bridgerPreviewPasswordRotatedBy: string | null;
  }>,
  actorName: string
): Promise<PersistedIntegrationSettings> {
  const next: PersistedIntegrationSettings = {
    ...cachedSettings,
    bridgerEnvironment:
      patch.bridgerEnvironment === 'test' || patch.bridgerEnvironment === 'production'
        ? patch.bridgerEnvironment
        : cachedSettings.bridgerEnvironment,
    vendorStatus: patch.vendorStatus
      ? { ...cachedSettings.vendorStatus, ...sanitizeVendorStatus(patch.vendorStatus) }
      : cachedSettings.vendorStatus,
    bridgerTestSearchNameOverride:
      patch.bridgerTestSearchNameOverride !== undefined
        ? sanitizeSearchName(patch.bridgerTestSearchNameOverride)
        : cachedSettings.bridgerTestSearchNameOverride,
    bridgerProdSearchNameOverride:
      patch.bridgerProdSearchNameOverride !== undefined
        ? sanitizeSearchName(patch.bridgerProdSearchNameOverride)
        : cachedSettings.bridgerProdSearchNameOverride,
    bridgerWriteResultsDefault:
      patch.bridgerWriteResultsDefault !== undefined
        ? Boolean(patch.bridgerWriteResultsDefault)
        : cachedSettings.bridgerWriteResultsDefault,
    bridgerPreviewPasswordRotatedAt:
      patch.bridgerPreviewPasswordRotatedAt !== undefined
        ? patch.bridgerPreviewPasswordRotatedAt
        : cachedSettings.bridgerPreviewPasswordRotatedAt,
    bridgerPreviewPasswordRotatedBy:
      patch.bridgerPreviewPasswordRotatedBy !== undefined
        ? patch.bridgerPreviewPasswordRotatedBy
        : cachedSettings.bridgerPreviewPasswordRotatedBy,
    updatedBy: actorName || 'system',
    updatedAt: new Date().toISOString(),
  };

  cachedSettings = next;
  saveSettingsToLocalFile(next);

  const pool = getDbPool();
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO public.integration_settings (
           id, bridger_environment, vendor_status_jsonb,
           bridger_test_search_name_override, bridger_prod_search_name_override,
           bridger_write_results_default,
           bridger_preview_password_rotated_at, bridger_preview_password_rotated_by,
           updated_by, updated_at
         )
         VALUES ('default', $1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET
           bridger_environment = EXCLUDED.bridger_environment,
           vendor_status_jsonb = EXCLUDED.vendor_status_jsonb,
           bridger_test_search_name_override = EXCLUDED.bridger_test_search_name_override,
           bridger_prod_search_name_override = EXCLUDED.bridger_prod_search_name_override,
           bridger_write_results_default = EXCLUDED.bridger_write_results_default,
           bridger_preview_password_rotated_at = EXCLUDED.bridger_preview_password_rotated_at,
           bridger_preview_password_rotated_by = EXCLUDED.bridger_preview_password_rotated_by,
           updated_by = EXCLUDED.updated_by,
           updated_at = EXCLUDED.updated_at`,
        [
          next.bridgerEnvironment ?? 'test',
          JSON.stringify(next.vendorStatus),
          next.bridgerTestSearchNameOverride || null,
          next.bridgerProdSearchNameOverride || null,
          next.bridgerWriteResultsDefault,
          next.bridgerPreviewPasswordRotatedAt,
          next.bridgerPreviewPasswordRotatedBy,
          next.updatedBy,
          next.updatedAt,
        ]
      );
    } catch (err) {
      console.warn('[integrationSettingsStore] DB save warning (local fallback updated):', (err as Error).message);
    }
  }

  return getCachedIntegrationSettings();
}

export async function recordBridgerScreeningRun(
  run: Omit<BridgerScreeningRunRecord, 'id' | 'createdAt'>
): Promise<BridgerScreeningRunRecord> {
  const entry: BridgerScreeningRunRecord = {
    ...run,
    id: `brun-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    resultIds: run.resultIds.filter(Boolean).slice(0, 50),
    runIds: run.runIds.filter(Boolean).slice(0, 50),
    createdAt: new Date().toISOString(),
  };
  cachedRuns.unshift(entry);
  if (cachedRuns.length > MAX_LOCAL_RUNS) cachedRuns = cachedRuns.slice(0, MAX_LOCAL_RUNS);
  saveRunsToLocalFile(cachedRuns);

  const pool = getDbPool();
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO public.bridger_screening_runs (
           id, correlation_id, environment, operation, request_id, search_name,
           write_results_to_db, records_processed, match_count,
           result_ids_jsonb, run_ids_jsonb,
           rate_limit_limit, rate_limit_remaining, rate_limit_reset,
           ok, error_code, created_by, created_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17,$18)`,
        [
          entry.id,
          entry.correlationId,
          entry.environment,
          entry.operation,
          entry.requestId ?? null,
          entry.searchName ?? null,
          entry.writeResultsToDb,
          entry.recordsProcessed,
          entry.matchCount,
          JSON.stringify(entry.resultIds),
          JSON.stringify(entry.runIds),
          entry.rateLimitLimit,
          entry.rateLimitRemaining,
          entry.rateLimitReset,
          entry.ok,
          entry.errorCode ?? null,
          entry.createdBy,
          entry.createdAt,
        ]
      );
    } catch (err) {
      console.warn('[integrationSettingsStore] Run metadata DB insert warning:', (err as Error).message);
    }
  }
  return entry;
}
