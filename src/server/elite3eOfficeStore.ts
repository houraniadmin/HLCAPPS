import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';

const STORAGE_DIR = resolvePrivateStorageRoot();
const OFFICES_FILE = path.join(STORAGE_DIR, 'elite3e-offices-store.json');

export interface SavedElite3EOfficeRecord {
  officeCode: string;
  officeName: string;
  sourceSet: string;
  isActive: boolean;
  e3ChangedAt: string | null;
  syncedAt: string;
  updatedAt: string;
}

export interface Elite3EOfficesSyncMeta {
  lastSyncedAt: string | null;
  lastMode: 'force' | 'delta' | null;
  watermarkIso: string | null;
  source: string | null;
  deltaFallbackUsed: boolean;
}

interface StoredOfficesSnapshot {
  version: 1;
  meta: Elite3EOfficesSyncMeta;
  offices: SavedElite3EOfficeRecord[];
}

const EMPTY_META: Elite3EOfficesSyncMeta = {
  lastSyncedAt: null,
  lastMode: null,
  watermarkIso: null,
  source: null,
  deltaFallbackUsed: false,
};

function ensureStorageDir(): void {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function loadLocalElite3EOfficesSnapshot(): StoredOfficesSnapshot {
  try {
    if (!fs.existsSync(OFFICES_FILE)) {
      return { version: 1, meta: { ...EMPTY_META }, offices: [] };
    }
    const raw = readEncryptedTextFile(OFFICES_FILE);
    const parsed = JSON.parse(raw) as Partial<StoredOfficesSnapshot>;
    return {
      version: 1,
      meta: {
        lastSyncedAt: typeof parsed.meta?.lastSyncedAt === 'string' ? parsed.meta.lastSyncedAt : null,
        lastMode: parsed.meta?.lastMode === 'force' || parsed.meta?.lastMode === 'delta' ? parsed.meta.lastMode : null,
        watermarkIso: typeof parsed.meta?.watermarkIso === 'string' ? parsed.meta.watermarkIso : null,
        source: typeof parsed.meta?.source === 'string' ? parsed.meta.source : null,
        deltaFallbackUsed: Boolean(parsed.meta?.deltaFallbackUsed),
      },
      offices: Array.isArray(parsed.offices) ? parsed.offices : [],
    };
  } catch (err) {
    console.warn('[elite3eOfficeStore] Failed to read local snapshot:', (err as Error).message);
    return { version: 1, meta: { ...EMPTY_META }, offices: [] };
  }
}

export function saveLocalElite3EOfficesSnapshot(snapshot: {
  meta: Elite3EOfficesSyncMeta;
  offices: SavedElite3EOfficeRecord[];
}): void {
  ensureStorageDir();
  const payload: StoredOfficesSnapshot = {
    version: 1,
    meta: snapshot.meta,
    offices: snapshot.offices,
  };
  writeEncryptedTextFileAtomic(OFFICES_FILE, JSON.stringify(payload));
}

async function ensureElite3EOfficesTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.elite3e_offices (
      office_code TEXT PRIMARY KEY,
      office_name TEXT NOT NULL,
      source_set TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      e3_changed_at TIMESTAMPTZ,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
  `);
}

function mapOfficeDbRow(r: Record<string, unknown>): SavedElite3EOfficeRecord {
  return {
    officeCode: String(r.office_code ?? ''),
    officeName: String(r.office_name ?? ''),
    sourceSet: String(r.source_set ?? 'Office'),
    isActive: r.is_active !== false,
    e3ChangedAt: r.e3_changed_at ? new Date(String(r.e3_changed_at)).toISOString() : null,
    syncedAt: r.synced_at ? new Date(String(r.synced_at)).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function loadElite3EOfficesDb(
  pool: Pool | null | undefined
): Promise<SavedElite3EOfficeRecord[] | null> {
  if (!pool) return null;
  try {
    await ensureElite3EOfficesTable(pool);
    const res = await pool.query(
      `SELECT office_code, office_name, source_set, is_active, e3_changed_at, synced_at, updated_at
       FROM public.elite3e_offices
       ORDER BY office_name ASC`
    );
    return (res.rows as Array<Record<string, unknown>>).map(mapOfficeDbRow);
  } catch (err) {
    console.warn('[elite3eOfficeStore] Failed to load elite3e_offices from PostgreSQL:', (err as Error).message);
    return null;
  }
}

export async function saveElite3EOfficesDb(
  pool: Pool | null | undefined,
  offices: SavedElite3EOfficeRecord[]
): Promise<boolean> {
  if (!pool) return false;
  try {
    await ensureElite3EOfficesTable(pool);
    const BATCH = 100;
    for (let i = 0; i < offices.length; i += BATCH) {
      const slice = offices.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((o, idx) => {
        const b = idx * 6;
        values.push(
          o.officeCode,
          o.officeName,
          o.sourceSet,
          o.isActive,
          o.e3ChangedAt ?? null,
          o.syncedAt
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5}::timestamptz,$${b + 6}::timestamptz,timezone('utc', now()))`;
      });
      await pool.query(
        `INSERT INTO public.elite3e_offices (
           office_code, office_name, source_set, is_active, e3_changed_at, synced_at, updated_at
         ) VALUES ${tuples.join(',')}
         ON CONFLICT (office_code) DO UPDATE SET
           office_name = EXCLUDED.office_name,
           source_set = EXCLUDED.source_set,
           is_active = EXCLUDED.is_active,
           e3_changed_at = COALESCE(EXCLUDED.e3_changed_at, public.elite3e_offices.e3_changed_at),
           synced_at = EXCLUDED.synced_at,
           updated_at = timezone('utc', now())`,
        values
      );
    }
    return true;
  } catch (err) {
    console.warn('[elite3eOfficeStore] Failed to save elite3e_offices to PostgreSQL:', (err as Error).message);
    return false;
  }
}

export async function replaceElite3EOfficesDb(
  pool: Pool | null | undefined,
  offices: SavedElite3EOfficeRecord[]
): Promise<{ ok: boolean; removed: number }> {
  if (!pool) return { ok: false, removed: 0 };
  try {
    await ensureElite3EOfficesTable(pool);
    const keepCodes = offices
      .map((o) => o.officeCode.trim().toLowerCase())
      .filter(Boolean);
    let removed = 0;
    if (keepCodes.length > 0) {
      const delRes = await pool.query(
        `DELETE FROM public.elite3e_offices
         WHERE NOT (LOWER(office_code) = ANY($1::text[]))`,
        [keepCodes]
      );
      removed = delRes.rowCount ?? 0;
    } else {
      const delRes = await pool.query(`DELETE FROM public.elite3e_offices`);
      removed = delRes.rowCount ?? 0;
    }
    const saved = await saveElite3EOfficesDb(pool, offices);
    return { ok: saved, removed };
  } catch (err) {
    console.warn('[elite3eOfficeStore] Failed to replace elite3e_offices in PostgreSQL:', (err as Error).message);
    return { ok: false, removed: 0 };
  }
}

export function mergeOfficesRecords(
  existing: SavedElite3EOfficeRecord[],
  incoming: Array<{
    officeCode: string;
    officeName: string;
    sourceSet: string;
    isActive: boolean;
    e3ChangedAt?: string | null;
  }>,
  nowIso: string
): SavedElite3EOfficeRecord[] {
  const byCode = new Map<string, SavedElite3EOfficeRecord>();
  for (const row of existing) {
    if (row.officeCode) byCode.set(row.officeCode.toLowerCase(), { ...row });
  }
  for (const row of incoming) {
    const code = row.officeCode.trim();
    const name = row.officeName.trim();
    if (!code && !name) continue;
    const key = (code || name).toLowerCase();
    const prev = byCode.get(key);
    byCode.set(key, {
      officeCode: code || prev?.officeCode || name,
      officeName: name || prev?.officeName || code,
      sourceSet: row.sourceSet || prev?.sourceSet || 'Office',
      isActive: row.isActive,
      e3ChangedAt: row.e3ChangedAt ?? prev?.e3ChangedAt ?? null,
      syncedAt: nowIso,
      updatedAt: nowIso,
    });
  }
  return Array.from(byCode.values()).sort((a, b) => a.officeName.localeCompare(b.officeName));
}
