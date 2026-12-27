import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';

const STORAGE_DIR = resolvePrivateStorageRoot();
const PRACTICES_FILE = path.join(STORAGE_DIR, 'elite3e-practices-store.json');

export interface SavedElite3EPracticeRecord {
  practiceCode: string;
  practiceName: string;
  sourceSet: string;
  isActive: boolean;
  e3ChangedAt: string | null;
  syncedAt: string;
  updatedAt: string;
}

export interface Elite3EPracticesSyncMeta {
  lastSyncedAt: string | null;
  lastMode: 'force' | 'delta' | null;
  watermarkIso: string | null;
  source: string | null;
  deltaFallbackUsed: boolean;
}

interface StoredPracticesSnapshot {
  version: 1;
  meta: Elite3EPracticesSyncMeta;
  practices: SavedElite3EPracticeRecord[];
}

const EMPTY_META: Elite3EPracticesSyncMeta = {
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

export function loadLocalElite3EPracticesSnapshot(): StoredPracticesSnapshot {
  try {
    if (!fs.existsSync(PRACTICES_FILE)) {
      return { version: 1, meta: { ...EMPTY_META }, practices: [] };
    }
    const raw = readEncryptedTextFile(PRACTICES_FILE);
    const parsed = JSON.parse(raw) as Partial<StoredPracticesSnapshot>;
    return {
      version: 1,
      meta: {
        lastSyncedAt: typeof parsed.meta?.lastSyncedAt === 'string' ? parsed.meta.lastSyncedAt : null,
        lastMode: parsed.meta?.lastMode === 'force' || parsed.meta?.lastMode === 'delta' ? parsed.meta.lastMode : null,
        watermarkIso: typeof parsed.meta?.watermarkIso === 'string' ? parsed.meta.watermarkIso : null,
        source: typeof parsed.meta?.source === 'string' ? parsed.meta.source : null,
        deltaFallbackUsed: Boolean(parsed.meta?.deltaFallbackUsed),
      },
      practices: Array.isArray(parsed.practices) ? parsed.practices : [],
    };
  } catch (err) {
    console.warn('[elite3ePracticeStore] Failed to read local snapshot:', (err as Error).message);
    return { version: 1, meta: { ...EMPTY_META }, practices: [] };
  }
}

export function saveLocalElite3EPracticesSnapshot(snapshot: {
  meta: Elite3EPracticesSyncMeta;
  practices: SavedElite3EPracticeRecord[];
}): void {
  ensureStorageDir();
  const payload: StoredPracticesSnapshot = {
    version: 1,
    meta: snapshot.meta,
    practices: snapshot.practices,
  };
  writeEncryptedTextFileAtomic(PRACTICES_FILE, JSON.stringify(payload));
}

async function ensureElite3EPracticesTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.elite3e_practices (
      practice_code TEXT PRIMARY KEY,
      practice_name TEXT NOT NULL,
      source_set TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      e3_changed_at TIMESTAMPTZ,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
  `);
}

function mapPracticeDbRow(r: Record<string, unknown>): SavedElite3EPracticeRecord {
  return {
    practiceCode: String(r.practice_code ?? ''),
    practiceName: String(r.practice_name ?? ''),
    sourceSet: String(r.source_set ?? 'PracticeGroup'),
    isActive: r.is_active !== false,
    e3ChangedAt: r.e3_changed_at ? new Date(String(r.e3_changed_at)).toISOString() : null,
    syncedAt: r.synced_at ? new Date(String(r.synced_at)).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function loadElite3EPracticesDb(
  pool: Pool | null | undefined
): Promise<SavedElite3EPracticeRecord[] | null> {
  if (!pool) return null;
  try {
    await ensureElite3EPracticesTable(pool);
    const res = await pool.query(
      `SELECT practice_code, practice_name, source_set, is_active, e3_changed_at, synced_at, updated_at
       FROM public.elite3e_practices
       ORDER BY practice_name ASC`
    );
    return (res.rows as Array<Record<string, unknown>>).map(mapPracticeDbRow);
  } catch (err) {
    console.warn('[elite3ePracticeStore] Failed to load elite3e_practices from PostgreSQL:', (err as Error).message);
    return null;
  }
}

export async function saveElite3EPracticesDb(
  pool: Pool | null | undefined,
  practices: SavedElite3EPracticeRecord[]
): Promise<boolean> {
  if (!pool) return false;
  try {
    await ensureElite3EPracticesTable(pool);
    const BATCH = 100;
    for (let i = 0; i < practices.length; i += BATCH) {
      const slice = practices.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((p, idx) => {
        const b = idx * 6;
        values.push(
          p.practiceCode,
          p.practiceName,
          p.sourceSet,
          p.isActive,
          p.e3ChangedAt ?? null,
          p.syncedAt
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5}::timestamptz,$${b + 6}::timestamptz,timezone('utc', now()))`;
      });
      await pool.query(
        `INSERT INTO public.elite3e_practices (
           practice_code, practice_name, source_set, is_active, e3_changed_at, synced_at, updated_at
         ) VALUES ${tuples.join(',')}
         ON CONFLICT (practice_code) DO UPDATE SET
           practice_name = EXCLUDED.practice_name,
           source_set = EXCLUDED.source_set,
           is_active = EXCLUDED.is_active,
           e3_changed_at = COALESCE(EXCLUDED.e3_changed_at, public.elite3e_practices.e3_changed_at),
           synced_at = EXCLUDED.synced_at,
           updated_at = timezone('utc', now())`,
        values
      );
    }
    return true;
  } catch (err) {
    console.warn('[elite3ePracticeStore] Failed to save elite3e_practices to PostgreSQL:', (err as Error).message);
    return false;
  }
}

export function mergePracticesRecords(
  existing: SavedElite3EPracticeRecord[],
  incoming: Array<{
    practiceCode: string;
    practiceName: string;
    sourceSet: string;
    isActive: boolean;
    e3ChangedAt?: string | null;
  }>,
  nowIso: string
): SavedElite3EPracticeRecord[] {
  const byCode = new Map<string, SavedElite3EPracticeRecord>();
  for (const row of existing) {
    if (row.practiceCode) byCode.set(row.practiceCode.toLowerCase(), { ...row });
  }
  for (const row of incoming) {
    const code = row.practiceCode.trim();
    const name = row.practiceName.trim();
    if (!code && !name) continue;
    const key = (code || name).toLowerCase();
    const prev = byCode.get(key);
    byCode.set(key, {
      practiceCode: code || prev?.practiceCode || name,
      practiceName: name || prev?.practiceName || code,
      sourceSet: row.sourceSet || prev?.sourceSet || 'PracticeGroup',
      isActive: row.isActive,
      e3ChangedAt: row.e3ChangedAt ?? prev?.e3ChangedAt ?? null,
      syncedAt: nowIso,
      updatedAt: nowIso,
    });
  }
  return Array.from(byCode.values()).sort((a, b) => a.practiceName.localeCompare(b.practiceName));
}
