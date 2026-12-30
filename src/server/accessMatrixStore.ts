import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import {
  buildDefaultAccessMatrix,
  reconcileAccessMatrixWithCatalog,
  sanitizeAccessMatrix,
  type AccessMatrixConfig,
} from '../lib/accessControl.ts';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { isPostgresOnlyMode } from './db.ts';

const LOCAL_ACCESS_MATRIX_PATH = path.join(
  resolvePrivateStorageRoot(),
  'access-matrix.json'
);

let cachedAccessMatrix: AccessMatrixConfig = buildDefaultAccessMatrix();

export function getCachedAccessMatrix(): AccessMatrixConfig {
  return cachedAccessMatrix;
}

export function loadLocalAccessMatrix(): AccessMatrixConfig | null {
  try {
    if (!fs.existsSync(LOCAL_ACCESS_MATRIX_PATH)) return null;
    const raw = readEncryptedTextFile(LOCAL_ACCESS_MATRIX_PATH);
    const parsed = JSON.parse(raw);
    return reconcileAccessMatrixWithCatalog(parsed).matrix;
  } catch (err) {
    console.warn('[accessMatrix] Local load warning:', (err as Error).message);
    return null;
  }
}

export function saveLocalAccessMatrix(matrix: AccessMatrixConfig): void {
  if (isPostgresOnlyMode()) return;
  try {
    writeEncryptedTextFileAtomic(LOCAL_ACCESS_MATRIX_PATH, JSON.stringify(matrix));
  } catch (err) {
    console.warn('[accessMatrix] Local save warning:', (err as Error).message);
  }
}

export async function hydrateAccessMatrix(pool: Pool | null): Promise<AccessMatrixConfig> {
  if (pool) {
    try {
      const res = await pool.query<{
        config_jsonb: unknown;
        updated_by: string;
        updated_at: string | Date;
      }>(`SELECT config_jsonb, updated_by, updated_at FROM public.access_matrix_config WHERE id = 'default' LIMIT 1`);
      if (res.rows[0]?.config_jsonb) {
        const rec = reconcileAccessMatrixWithCatalog(res.rows[0].config_jsonb, res.rows[0].updated_by);
        const sanitized = rec.matrix;
        sanitized.updatedAt = new Date(res.rows[0].updated_at).toISOString();
        if (rec.changed) {
          sanitized.updatedAt = new Date().toISOString();
          await pool.query(
            `UPDATE public.access_matrix_config
                SET config_jsonb = $1::jsonb,
                    updated_at = $2::timestamptz
              WHERE id = 'default'`,
            [JSON.stringify(sanitized), sanitized.updatedAt]
          );
          if (rec.addedPages.length > 0 || rec.addedFunctions.length > 0 || rec.removedStale) {
            console.info(
              `[accessMatrix] Auto-reconciled catalog (addedPages=[${rec.addedPages.join(',')}], addedFunctions=[${rec.addedFunctions.join(',')}], removedStale=${rec.removedStale}).`
            );
          }
        }
        cachedAccessMatrix = sanitized;
        saveLocalAccessMatrix(sanitized);
        return sanitized;
      }
      // First boot with table created but no row yet: seed defaults automatically
      const defaults = buildDefaultAccessMatrix();
      defaults.updatedAt = new Date().toISOString();
      await pool.query(
        `INSERT INTO public.access_matrix_config (id, config_jsonb, updated_by, updated_at)
         VALUES ('default', $1::jsonb, $2, $3::timestamptz)
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(defaults), defaults.updatedBy, defaults.updatedAt]
      );
      cachedAccessMatrix = defaults;
      saveLocalAccessMatrix(defaults);
      return defaults;
    } catch (err) {
      console.warn('[accessMatrix] PostgreSQL load warning:', (err as Error).message);
    }
  }

  if (!isPostgresOnlyMode()) {
    const local = loadLocalAccessMatrix();
    if (local) {
      cachedAccessMatrix = local;
      saveLocalAccessMatrix(local);
      return local;
    }
  }

  const defaults = buildDefaultAccessMatrix();
  cachedAccessMatrix = defaults;
  saveLocalAccessMatrix(defaults);
  return defaults;
}

export async function saveAccessMatrix(
  pool: Pool | null,
  rawMatrix: unknown,
  updatedBy: string
): Promise<{ matrix: AccessMatrixConfig; dbSaved: boolean }> {
  const sanitized = sanitizeAccessMatrix(rawMatrix, updatedBy);
  sanitized.updatedBy = updatedBy;
  sanitized.updatedAt = new Date().toISOString();

  let dbSaved = false;
  if (pool) {
    await pool.query(
      `INSERT INTO public.access_matrix_config (id, config_jsonb, updated_by, updated_at)
       VALUES ('default', $1::jsonb, $2, $3::timestamptz)
       ON CONFLICT (id) DO UPDATE
         SET config_jsonb = EXCLUDED.config_jsonb,
             updated_by = EXCLUDED.updated_by,
             updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(sanitized), sanitized.updatedBy, sanitized.updatedAt]
    );
    dbSaved = true;
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to save access matrix configuration.');
  }

  cachedAccessMatrix = sanitized;
  saveLocalAccessMatrix(sanitized);
  return { matrix: sanitized, dbSaved };
}
