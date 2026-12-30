import fs from 'fs';
import path from 'path';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import type {
  ThreeEARBillingRecord,
  ThreeEClientRecord,
  ThreeEMatterRecord,
  ThreeEOfficeRecord,
  ThreeEPartyRecord,
  ThreeEPracticeRecord,
  ThreeESyncResponse,
  ThreeETimekeeperRecord,
} from '../../supabase/functions/integration-3e-sync/index.ts';

export type Elite3EDomainKey =
  | 'clients'
  | 'matters'
  | 'parties'
  | 'timekeepers'
  | 'offices'
  | 'practices'
  | 'arBilling';

export type Elite3EDomainMap<T> = Partial<Record<Elite3EDomainKey, T>>;

export interface Elite3EIndexMaps {
  /** Maps lowercased MattIndex / MatterNumber / ID -> [matterNumber, clientNumber] */
  matters?: Record<string, [string, string]>;
  /** Maps lowercased ClientIndex / Number / ID -> clientNumber */
  clients?: Record<string, string>;
  /** Maps lowercased TkprIndex / Number / ID -> formatted display label */
  timekeepers?: Record<string, string>;
}

export interface Elite3ELocalSyncMeta {
  hasLocalSnapshot: boolean;
  lastFullSyncAt?: string;
  lastDeltaSyncAt?: string;
  lastSyncType?: 'full' | 'delta';
  odataHost?: string;
  correlationId?: string;
  syncedAtUtc?: string;
  deltaFields: Elite3EDomainMap<string>;
  watermarks: Elite3EDomainMap<string>;
  discoveredEntitySets: string[];
  counts: {
    clients: number;
    matters: number;
    parties: number;
    timekeepers: number;
    offices: number;
    practices: number;
    arBilling: number;
  };
  totalRecords: number;
}

interface StoredLocalCatalogFile {
  version: 1;
  savedAtUtc: string;
  lastFullSyncAt?: string;
  lastDeltaSyncAt?: string;
  lastSyncType?: 'full' | 'delta';
  odataHost?: string;
  correlationId?: string;
  idempotencyKey?: string;
  syncedAtUtc?: string;
  environment?: 'preview' | 'production';
  deltaFields: Elite3EDomainMap<string>;
  watermarks: Elite3EDomainMap<string>;
  indexMaps?: Elite3EIndexMaps;
  discoveredEntitySets: string[];
  clients: ThreeEClientRecord[];
  matters: ThreeEMatterRecord[];
  parties: ThreeEPartyRecord[];
  timekeepers: ThreeETimekeeperRecord[];
  offices: ThreeEOfficeRecord[];
  practices: ThreeEPracticeRecord[];
  arBilling: ThreeEARBillingRecord[];
}

const STORAGE_DIR = resolvePrivateStorageRoot();
const CATALOG_FILE = path.join(STORAGE_DIR, 'elite3e-catalog.json');

let memoryStore: StoredLocalCatalogFile | null = null;
let loadedFromDisk = false;

function ensureDir() {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadStore(): StoredLocalCatalogFile | null {
  if (loadedFromDisk) return memoryStore;
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(CATALOG_FILE)) {
      memoryStore = null;
      return null;
    }
    const raw = readEncryptedTextFile(CATALOG_FILE);
    const parsed = JSON.parse(raw) as Partial<StoredLocalCatalogFile>;
    if (!parsed || typeof parsed !== 'object') {
      memoryStore = null;
      return null;
    }
    memoryStore = {
      version: 1,
      savedAtUtc: typeof parsed.savedAtUtc === 'string' ? parsed.savedAtUtc : new Date().toISOString(),
      lastFullSyncAt: typeof parsed.lastFullSyncAt === 'string' ? parsed.lastFullSyncAt : undefined,
      lastDeltaSyncAt: typeof parsed.lastDeltaSyncAt === 'string' ? parsed.lastDeltaSyncAt : undefined,
      lastSyncType: parsed.lastSyncType === 'delta' || parsed.lastSyncType === 'full' ? parsed.lastSyncType : undefined,
      odataHost: typeof parsed.odataHost === 'string' ? parsed.odataHost : undefined,
      correlationId: typeof parsed.correlationId === 'string' ? parsed.correlationId : undefined,
      idempotencyKey: typeof parsed.idempotencyKey === 'string' ? parsed.idempotencyKey : undefined,
      syncedAtUtc: typeof parsed.syncedAtUtc === 'string' ? parsed.syncedAtUtc : undefined,
      environment: parsed.environment === 'production' ? 'production' : 'preview',
      deltaFields: parsed.deltaFields && typeof parsed.deltaFields === 'object' ? parsed.deltaFields : {},
      watermarks: parsed.watermarks && typeof parsed.watermarks === 'object' ? parsed.watermarks : {},
      indexMaps: parsed.indexMaps && typeof parsed.indexMaps === 'object' ? parsed.indexMaps : undefined,
      discoveredEntitySets: Array.isArray(parsed.discoveredEntitySets) ? parsed.discoveredEntitySets : [],
      clients: Array.isArray(parsed.clients) ? parsed.clients : [],
      matters: Array.isArray(parsed.matters) ? parsed.matters : [],
      parties: Array.isArray(parsed.parties) ? parsed.parties : [],
      timekeepers: Array.isArray(parsed.timekeepers) ? parsed.timekeepers : [],
      offices: Array.isArray(parsed.offices) ? parsed.offices : [],
      practices: Array.isArray(parsed.practices) ? parsed.practices : [],
      arBilling: Array.isArray(parsed.arBilling) ? parsed.arBilling : [],
    };
    return memoryStore;
  } catch (err) {
    console.error('[elite3eLocalStore] Failed to load local catalog snapshot:', (err as Error).message);
    memoryStore = null;
    return null;
  }
}

function writeStoreAtomic(store: StoredLocalCatalogFile) {
  ensureDir();
  writeEncryptedTextFileAtomic(CATALOG_FILE, JSON.stringify(store));
}

function toMeta(store: StoredLocalCatalogFile | null): Elite3ELocalSyncMeta {
  if (!store) {
    return {
      hasLocalSnapshot: false,
      deltaFields: {},
      watermarks: {},
      discoveredEntitySets: [],
      counts: {
        clients: 0,
        matters: 0,
        parties: 0,
        timekeepers: 0,
        offices: 0,
        practices: 0,
        arBilling: 0,
      },
      totalRecords: 0,
    };
  }
  const counts = {
    clients: store.clients.length,
    matters: store.matters.length,
    parties: store.parties.length,
    timekeepers: store.timekeepers.length,
    offices: store.offices.length,
    practices: store.practices.length,
    arBilling: store.arBilling.length,
  };
  return {
    hasLocalSnapshot: true,
    lastFullSyncAt: store.lastFullSyncAt,
    lastDeltaSyncAt: store.lastDeltaSyncAt,
    lastSyncType: store.lastSyncType,
    odataHost: store.odataHost,
    correlationId: store.correlationId,
    syncedAtUtc: store.syncedAtUtc,
    deltaFields: { ...store.deltaFields },
    watermarks: { ...store.watermarks },
    discoveredEntitySets: [...store.discoveredEntitySets],
    counts,
    totalRecords:
      counts.clients +
      counts.matters +
      counts.parties +
      counts.timekeepers +
      counts.offices +
      counts.practices +
      counts.arBilling,
  };
}

function toCatalogResponse(
  store: StoredLocalCatalogFile,
  warnings?: string[]
): ThreeESyncResponse & { discoveredEntitySets?: string[] } {
  return {
    ok: true,
    mode: 'live_odata',
    environment: store.environment ?? 'preview',
    odataHost: store.odataHost,
    correlationId: store.correlationId ?? 'local-snapshot',
    idempotencyKey: store.idempotencyKey ?? 'local-snapshot',
    syncedAtUtc: store.syncedAtUtc ?? store.savedAtUtc,
    warnings: warnings && warnings.length > 0 ? warnings : undefined,
    discoveredEntitySets: store.discoveredEntitySets,
    clients: store.clients,
    matters: store.matters,
    parties: store.parties,
    timekeepers: store.timekeepers,
    offices: store.offices,
    practices: store.practices,
    arBilling: store.arBilling,
  };
}

function mergeByKey<T>(existing: T[], incoming: T[], keyFn: (item: T) => string): { merged: T[]; upserted: number; inserted: number } {
  const map = new Map<string, T>();
  for (const item of existing) {
    const k = keyFn(item).toLowerCase();
    if (k) map.set(k, item);
  }
  let inserted = 0;
  for (const item of incoming) {
    const k = keyFn(item).toLowerCase();
    if (!k) continue;
    if (!map.has(k)) inserted++;
    map.set(k, item);
  }
  return { merged: Array.from(map.values()), upserted: incoming.length, inserted };
}

function pickNewerIso(prev?: string, next?: string): string | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const pMs = Date.parse(prev);
  const nMs = Date.parse(next);
  if (Number.isFinite(pMs) && Number.isFinite(nMs)) {
    return nMs > pMs ? next : prev;
  }
  return next > prev ? next : prev;
}

export function getLocalElite3ESyncMeta(): Elite3ELocalSyncMeta {
  return toMeta(loadStore());
}

export function loadLocalElite3ECatalog(): {
  catalog: ThreeESyncResponse & { discoveredEntitySets?: string[] };
  meta: Elite3ELocalSyncMeta;
  indexMaps?: Elite3EIndexMaps;
} | null {
  const store = loadStore();
  if (!store) return null;
  return { catalog: toCatalogResponse(store), meta: toMeta(store), indexMaps: store.indexMaps };
}

export function mergeAndSaveElite3ECatalog(params: {
  syncType: 'full' | 'delta';
  incoming: ThreeESyncResponse & { discoveredEntitySets?: string[] };
  detectedDeltaFields?: Elite3EDomainMap<string>;
  newWatermarks?: Elite3EDomainMap<string>;
  indexMaps?: Elite3EIndexMaps;
}): {
  mergedCatalog: ThreeESyncResponse & { discoveredEntitySets?: string[] };
  meta: Elite3ELocalSyncMeta;
  stats: {
    clientsInserted: number;
    clientsUpdated: number;
    mattersInserted: number;
    mattersUpdated: number;
    partiesInserted: number;
    partiesUpdated: number;
    timekeepersInserted: number;
    arInserted: number;
  };
} {
  const prev = loadStore();
  const usePrev = prev && params.syncType === 'delta' ? prev : null;

  const cMerge = mergeByKey(usePrev?.clients ?? [], params.incoming.clients, (x) => x.clientNumber);
  const mMerge = mergeByKey(usePrev?.matters ?? [], params.incoming.matters, (x) => x.matterNumber);
  const pMerge = mergeByKey(usePrev?.parties ?? [], params.incoming.parties, (x) => x.threeEPartyId);
  const tMerge = mergeByKey(usePrev?.timekeepers ?? [], params.incoming.timekeepers, (x) => x.timekeeperId);
  const oMerge = mergeByKey(usePrev?.offices ?? [], params.incoming.offices, (x) => x.officeCode);
  const prMerge = mergeByKey(usePrev?.practices ?? [], params.incoming.practices, (x) => x.practiceCode);
  const arMerge = mergeByKey(
    usePrev?.arBilling ?? [],
    params.incoming.arBilling,
    (x) =>
      x.clientNumber === 'UNKNOWN' && x.matterNumber === 'UNKNOWN'
        ? `${x.clientNumber}::${x.matterNumber}::${x.arBalanceAed}::${x.unbilledWipAed}::${x.overdueDays}::${x.creditHold ? 1 : 0}`
        : `${x.clientNumber}::${x.matterNumber}`
  );

  // On delta sync, keep prior records if an EntitySet had 0 modified records - never wipe local data
  const deltaFields: Elite3EDomainMap<string> = { ...(prev?.deltaFields ?? {}), ...(params.detectedDeltaFields ?? {}) };
  const watermarks: Elite3EDomainMap<string> = { ...(prev?.watermarks ?? {}) };
  if (params.newWatermarks) {
    for (const k of Object.keys(params.newWatermarks) as Elite3EDomainKey[]) {
      const candidate = params.newWatermarks[k];
      if (candidate) {
        watermarks[k] = params.syncType === 'full' ? candidate : pickNewerIso(watermarks[k], candidate);
      }
    }
  }

  const nowIso = params.incoming.syncedAtUtc || new Date().toISOString();
  const nextStore: StoredLocalCatalogFile = {
    version: 1,
    savedAtUtc: new Date().toISOString(),
    lastFullSyncAt: params.syncType === 'full' ? nowIso : prev?.lastFullSyncAt ?? nowIso,
    lastDeltaSyncAt: params.syncType === 'delta' ? nowIso : prev?.lastDeltaSyncAt,
    lastSyncType: params.syncType,
    odataHost: params.incoming.odataHost ?? prev?.odataHost,
    correlationId: params.incoming.correlationId,
    idempotencyKey: params.incoming.idempotencyKey,
    syncedAtUtc: nowIso,
    environment: params.incoming.environment ?? prev?.environment ?? 'preview',
    deltaFields,
    watermarks,
    indexMaps: params.indexMaps
      ? {
          matters: {
            ...(prev?.indexMaps?.matters ?? {}),
            ...(params.indexMaps.matters ?? {}),
          },
          clients: {
            ...(prev?.indexMaps?.clients ?? {}),
            ...(params.indexMaps.clients ?? {}),
          },
          timekeepers: {
            ...(prev?.indexMaps?.timekeepers ?? {}),
            ...(params.indexMaps.timekeepers ?? {}),
          },
        }
      : prev?.indexMaps,
    discoveredEntitySets:
      params.incoming.discoveredEntitySets && params.incoming.discoveredEntitySets.length > 0
        ? params.incoming.discoveredEntitySets
        : prev?.discoveredEntitySets ?? [],
    clients: cMerge.merged,
    matters: mMerge.merged,
    parties: pMerge.merged,
    timekeepers: tMerge.merged,
    offices: oMerge.merged,
    practices: prMerge.merged,
    arBilling: arMerge.merged,
  };

  memoryStore = nextStore;
  loadedFromDisk = true;
  writeStoreAtomic(nextStore);

  return {
    mergedCatalog: toCatalogResponse(nextStore, params.incoming.warnings),
    meta: toMeta(nextStore),
    stats: {
      clientsInserted: cMerge.inserted,
      clientsUpdated: Math.max(0, cMerge.upserted - cMerge.inserted),
      mattersInserted: mMerge.inserted,
      mattersUpdated: Math.max(0, mMerge.upserted - mMerge.inserted),
      partiesInserted: pMerge.inserted,
      partiesUpdated: Math.max(0, pMerge.upserted - pMerge.inserted),
      timekeepersInserted: tMerge.inserted,
      arInserted: arMerge.inserted,
    },
  };
}

interface DbQueryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

async function ensureSnapshotTable(pool: DbQueryable): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.three_e_catalog_snapshot (
      id TEXT PRIMARY KEY DEFAULT 'primary',
      catalog_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
      meta_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
      index_maps_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_by TEXT NOT NULL DEFAULT 'System',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
  `);
}

export async function saveElite3ECatalogSnapshotToDb(
  pool: DbQueryable | null | undefined,
  params: {
    catalog: ThreeESyncResponse & { discoveredEntitySets?: string[] };
    meta: Elite3ELocalSyncMeta;
    indexMaps?: Elite3EIndexMaps;
    updatedBy: string;
  }
): Promise<boolean> {
  if (!pool) return false;
  try {
    await ensureSnapshotTable(pool);
    await pool.query(
      `INSERT INTO public.three_e_catalog_snapshot (id, catalog_jsonb, meta_jsonb, index_maps_jsonb, updated_by, updated_at)
       VALUES ('primary', $1::jsonb, $2::jsonb, $3::jsonb, $4, timezone('utc', now()))
       ON CONFLICT (id) DO UPDATE SET
         catalog_jsonb = EXCLUDED.catalog_jsonb,
         meta_jsonb = EXCLUDED.meta_jsonb,
         index_maps_jsonb = EXCLUDED.index_maps_jsonb,
         updated_by = EXCLUDED.updated_by,
         updated_at = timezone('utc', now())`,
      [
        JSON.stringify(params.catalog),
        JSON.stringify(params.meta),
        JSON.stringify(params.indexMaps ?? {}),
        params.updatedBy || 'System',
      ]
    );
    return true;
  } catch (err) {
    console.warn('[elite3eLocalStore] Failed to persist 3E snapshot to PostgreSQL:', (err as Error).message);
    return false;
  }
}

export async function loadElite3ECatalogSnapshotFromDb(
  pool: DbQueryable | null | undefined
): Promise<{
  catalog: ThreeESyncResponse & { discoveredEntitySets?: string[] };
  meta: Elite3ELocalSyncMeta;
  indexMaps?: Elite3EIndexMaps;
  source: 'snapshot_table' | 'sync_runs_fallback';
} | null> {
  if (!pool) return null;
  try {
    await ensureSnapshotTable(pool);
    const snapRes = await pool.query(
      `SELECT catalog_jsonb, meta_jsonb, index_maps_jsonb
       FROM public.three_e_catalog_snapshot
       WHERE id = 'primary'
       LIMIT 1`
    );
    const row = snapRes.rows[0];
    if (row && row.catalog_jsonb && typeof row.catalog_jsonb === 'object') {
      const cat = row.catalog_jsonb as Partial<ThreeESyncResponse & { discoveredEntitySets?: string[] }>;
      const metaRaw = (row.meta_jsonb ?? {}) as Partial<Elite3ELocalSyncMeta>;
      const indexMaps =
        row.index_maps_jsonb && typeof row.index_maps_jsonb === 'object'
          ? (row.index_maps_jsonb as Elite3EIndexMaps)
          : undefined;
      if (Array.isArray(cat.clients) && cat.clients.length > 0) {
        const hydratedCatalog: ThreeESyncResponse & { discoveredEntitySets?: string[] } = {
          ok: true,
          mode: 'live_odata',
          environment: cat.environment === 'production' ? 'production' : 'preview',
          odataHost: cat.odataHost ?? metaRaw.odataHost,
          correlationId: cat.correlationId ?? metaRaw.correlationId ?? 'db-snapshot',
          idempotencyKey: cat.idempotencyKey ?? 'db-snapshot',
          syncedAtUtc: cat.syncedAtUtc ?? metaRaw.syncedAtUtc ?? new Date().toISOString(),
          discoveredEntitySets: Array.isArray(cat.discoveredEntitySets)
            ? cat.discoveredEntitySets
            : Array.isArray(metaRaw.discoveredEntitySets)
              ? metaRaw.discoveredEntitySets
              : [],
          clients: cat.clients,
          matters: Array.isArray(cat.matters) ? cat.matters : [],
          parties: Array.isArray(cat.parties) ? cat.parties : [],
          timekeepers: Array.isArray(cat.timekeepers) ? cat.timekeepers : [],
          offices: Array.isArray(cat.offices) ? cat.offices : [],
          practices: Array.isArray(cat.practices) ? cat.practices : [],
          arBilling: Array.isArray(cat.arBilling) ? cat.arBilling : [],
        };
        const merged = mergeAndSaveElite3ECatalog({
          syncType: 'full',
          incoming: hydratedCatalog,
          detectedDeltaFields: metaRaw.deltaFields,
          newWatermarks: metaRaw.watermarks,
          indexMaps,
        });
        return {
          catalog: merged.mergedCatalog,
          meta: merged.meta,
          indexMaps,
          source: 'snapshot_table',
        };
      }
    }
  } catch (err) {
    console.warn('[elite3eLocalStore] Could not read three_e_catalog_snapshot:', (err as Error).message);
  }

  // Fallback recovery: inspect latest completed three_e_sync_runs row with embedded clients array
  try {
    const runRes = await pool.query(
      `SELECT payload_jsonb, created_at
       FROM public.three_e_sync_runs
       WHERE status = 'completed'
         AND jsonb_typeof(payload_jsonb->'clients') = 'array'
         AND jsonb_array_length(payload_jsonb->'clients') > 0
       ORDER BY created_at DESC
       LIMIT 1`
    );
    const runRow = runRes.rows[0];
    if (runRow && runRow.payload_jsonb && typeof runRow.payload_jsonb === 'object') {
      const cat = runRow.payload_jsonb as Partial<ThreeESyncResponse & { discoveredEntitySets?: string[] }>;
      if (Array.isArray(cat.clients) && cat.clients.length > 0) {
        const hydratedCatalog: ThreeESyncResponse & { discoveredEntitySets?: string[] } = {
          ok: true,
          mode: 'live_odata',
          environment: cat.environment === 'production' ? 'production' : 'preview',
          odataHost: cat.odataHost,
          correlationId: cat.correlationId ?? 'sync-runs-recovery',
          idempotencyKey: cat.idempotencyKey ?? 'sync-runs-recovery',
          syncedAtUtc: cat.syncedAtUtc ?? String(runRow.created_at ?? new Date().toISOString()),
          discoveredEntitySets: Array.isArray(cat.discoveredEntitySets) ? cat.discoveredEntitySets : [],
          clients: cat.clients,
          matters: Array.isArray(cat.matters) ? cat.matters : [],
          parties: Array.isArray(cat.parties) ? cat.parties : [],
          timekeepers: Array.isArray(cat.timekeepers) ? cat.timekeepers : [],
          offices: Array.isArray(cat.offices) ? cat.offices : [],
          practices: Array.isArray(cat.practices) ? cat.practices : [],
          arBilling: Array.isArray(cat.arBilling) ? cat.arBilling : [],
        };
        const merged = mergeAndSaveElite3ECatalog({
          syncType: 'full',
          incoming: hydratedCatalog,
        });
        return {
          catalog: merged.mergedCatalog,
          meta: merged.meta,
          source: 'sync_runs_fallback',
        };
      }
    }
  } catch (err) {
    console.warn('[elite3eLocalStore] Could not inspect three_e_sync_runs fallback:', (err as Error).message);
  }
  return null;
}

