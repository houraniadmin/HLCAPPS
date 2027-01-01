import type { Express, Request, Response } from 'express';
import { ISO_COUNTRIES, normalizeIsoCountry } from '../lib/isoCountries.ts';
import type { UserPersona } from '../types/domain.ts';
import { getActiveDbPool } from './db.ts';
import { loadLocalElite3ECatalog } from './elite3eLocalStore.ts';
import {
  discoverODataPreviewEntitySets,
  executeODataPreviewGet,
  getElite3EPreviewReadiness,
} from './elite3eManager.ts';

export interface ThreeECountryOption {
  value: string;
  label: string;
  source: '3e_live' | '3e_synced' | 'iso_standard';
  in3eClients?: boolean;
}

export interface Elite3ECountryRouteDeps {
  state: {
    parties?: Array<{ country?: string | null }>;
    threeECatalog?: {
      clients?: Array<{ country?: string | null; jurisdiction?: string | null }>;
      parties?: Array<{ country?: string | null; jurisdiction?: string | null }>;
    } | null;
  };
  getActiveUser: (req: Request) => UserPersona;
}

const CACHE_TTL_MS = 10 * 60_000;

const COUNTRY_ENTITY_SET_CANDIDATES = [
  'Country',
  'Countries',
  'NxCountry',
  'CountryList',
];

interface CachedCountriesState {
  fetchedAtMs: number;
  entitySetUsed?: string;
  warning?: string;
  liveCountries: ThreeECountryOption[];
  syncedDbCodes: Set<string>;
}

let cachedCountries: CachedCountriesState | null = null;

function sanitizeCountryText(raw: unknown, maxLen = 80): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function extractRowsFromODataPayload(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.value)) {
    return obj.value.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
  }
  const d = obj.d;
  if (d && typeof d === 'object') {
    const dObj = d as Record<string, unknown>;
    if (Array.isArray(dObj.results)) {
      return dObj.results.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    }
    if (Array.isArray(dObj)) {
      return dObj.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    }
  }
  if (Array.isArray(payload)) {
    return payload.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
  }
  return [];
}

function pickStr(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const v = row[key];
    if (typeof v === 'string' || typeof v === 'number') {
      const cleaned = sanitizeCountryText(v, 100);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

export function extractCountriesFromRows(
  rows: Array<Record<string, unknown>>,
  source: ThreeECountryOption['source'] = '3e_live'
): ThreeECountryOption[] {
  const out: ThreeECountryOption[] = [];
  for (const row of rows) {
    if (row.IsActive === false || row.Active === false) continue;
    const rawCode = pickStr(row, ['Code', 'CountryCode', 'ISOCode', 'IsoCode', 'CountryID', 'ID', 'Id']);
    const rawName = pickStr(row, ['Description', 'Name', 'DisplayName', 'CountryName', 'Label']);
    const matched = normalizeIsoCountry(rawCode) ?? normalizeIsoCountry(rawName);
    if (!matched) continue;
    out.push({
      value: matched.code,
      label: matched.name,
      source,
    });
  }
  return out;
}

export function collectCountriesFromLocalSources(state: Elite3ECountryRouteDeps['state']): ThreeECountryOption[] {
  const items: ThreeECountryOption[] = [];
  const pushRaw = (raw: string | null | undefined) => {
    const matched = normalizeIsoCountry(raw);
    if (!matched) return;
    items.push({
      value: matched.code,
      label: matched.name,
      source: '3e_synced',
      in3eClients: true,
    });
  };

  for (const c of state.threeECatalog?.clients ?? []) pushRaw(c.country);
  for (const p of state.threeECatalog?.parties ?? []) pushRaw(p.country);
  for (const p of state.parties ?? []) pushRaw(p.country);

  try {
    const localSnap = loadLocalElite3ECatalog();
    const cat = localSnap?.catalog as
      | {
          clients?: Array<{ country?: string | null }>;
          parties?: Array<{ country?: string | null }>;
        }
      | undefined;
    for (const c of cat?.clients ?? []) pushRaw(c.country);
    for (const p of cat?.parties ?? []) pushRaw(p.country);
  } catch {
    // Non-fatal when local snapshot is absent
  }

  return items;
}

/**
 * Always returns a complete, valid ISO 3166-1 country list (249 entries),
 * tagging countries that appear in live 3E or synced 3E client records.
 */
export function mergeCountryOptions(params: {
  liveCountries?: ThreeECountryOption[];
  syncedDbCodes?: Set<string>;
  localCountries?: ThreeECountryOption[];
}): {
  source: '3e_live' | '3e_synced' | 'iso_standard';
  countries: ThreeECountryOption[];
  liveCount: number;
  syncedClientCountryCount: number;
} {
  const live = params.liveCountries ?? [];
  const local = params.localCountries ?? [];
  const dbCodes = params.syncedDbCodes ?? new Set<string>();

  const liveByCode = new Map<string, ThreeECountryOption>();
  for (const c of live) {
    const norm = normalizeIsoCountry(c.value) ?? normalizeIsoCountry(c.label);
    if (!norm) continue;
    if (!liveByCode.has(norm.code)) {
      liveByCode.set(norm.code, { value: norm.code, label: norm.name, source: '3e_live' });
    }
  }

  const usedInClients = new Set<string>(dbCodes);
  for (const c of local) {
    const norm = normalizeIsoCountry(c.value) ?? normalizeIsoCountry(c.label);
    if (norm) usedInClients.add(norm.code);
  }

  const countries: ThreeECountryOption[] = ISO_COUNTRIES.map((iso) => {
    const isLive = liveByCode.has(iso.code);
    const inClients = usedInClients.has(iso.code);
    const source: ThreeECountryOption['source'] = isLive
      ? '3e_live'
      : inClients
        ? '3e_synced'
        : 'iso_standard';
    return {
      value: iso.code,
      label: iso.name,
      source,
      ...(inClients ? { in3eClients: true } : {}),
    };
  }).sort((a, b) => a.label.localeCompare(b.label));

  const source: '3e_live' | '3e_synced' | 'iso_standard' =
    liveByCode.size > 0
      ? '3e_live'
      : usedInClients.size > 0
        ? '3e_synced'
        : 'iso_standard';

  return {
    source,
    countries,
    liveCount: liveByCode.size,
    syncedClientCountryCount: usedInClients.size,
  };
}

export function getCachedThreeECountries(state: Elite3ECountryRouteDeps['state']): {
  source: '3e_live' | '3e_synced' | 'iso_standard';
  entitySetUsed?: string;
  warning?: string;
  countries: ThreeECountryOption[];
  liveCount: number;
  syncedClientCountryCount: number;
} {
  const localCountries = collectCountriesFromLocalSources(state);
  const isFresh = cachedCountries && Date.now() - cachedCountries.fetchedAtMs < CACHE_TTL_MS;
  const merged = mergeCountryOptions({
    liveCountries: isFresh ? cachedCountries?.liveCountries : [],
    syncedDbCodes: isFresh ? cachedCountries?.syncedDbCodes : new Set<string>(),
    localCountries,
  });
  return {
    source: merged.source,
    entitySetUsed: isFresh ? cachedCountries?.entitySetUsed : undefined,
    warning: isFresh ? cachedCountries?.warning : undefined,
    countries: merged.countries,
    liveCount: merged.liveCount,
    syncedClientCountryCount: merged.syncedClientCountryCount,
  };
}

async function querySyncedAddressCountryCodes(): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const pool = getActiveDbPool();
    if (!pool) return out;
    const res = await pool.query<{ country: string }>(
      `SELECT DISTINCT TRIM(country) AS country
       FROM public.elite3e_addresses
       WHERE country IS NOT NULL AND TRIM(country) <> ''
       ORDER BY 1 ASC
       LIMIT 400`
    );
    for (const row of res.rows) {
      const matched = normalizeIsoCountry(row.country);
      if (matched) out.add(matched.code);
    }
  } catch {
    // Non-fatal if DB table isn't populated yet
  }
  return out;
}

export async function refreshThreeECountriesCache(params: {
  actorName: string;
  state: Elite3ECountryRouteDeps['state'];
  force?: boolean;
}): Promise<{
  ok: boolean;
  source: '3e_live' | '3e_synced' | 'iso_standard';
  entitySetUsed?: string;
  warning?: string;
  countries: ThreeECountryOption[];
  liveCount: number;
  syncedClientCountryCount: number;
}> {
  const localCountries = collectCountriesFromLocalSources(params.state);

  if (!params.force && cachedCountries && Date.now() - cachedCountries.fetchedAtMs < CACHE_TTL_MS) {
    const merged = mergeCountryOptions({
      liveCountries: cachedCountries.liveCountries,
      syncedDbCodes: cachedCountries.syncedDbCodes,
      localCountries,
    });
    return {
      ok: true,
      source: merged.source,
      entitySetUsed: cachedCountries.entitySetUsed,
      warning: cachedCountries.warning,
      countries: merged.countries,
      liveCount: merged.liveCount,
      syncedClientCountryCount: merged.syncedClientCountryCount,
    };
  }

  const syncedDbCodes = await querySyncedAddressCountryCodes();
  let liveCountries: ThreeECountryOption[] = [];
  let entitySetUsed: string | undefined;
  let warning: string | undefined;

  const readiness = getElite3EPreviewReadiness();
  if (readiness.ready) {
    const disc = await discoverODataPreviewEntitySets(params.actorName);
    const discovered = disc.ok ? disc.entitySets : [];
    const byLower = new Map(discovered.map((s) => [s.toLowerCase(), s]));
    const candidateSet =
      COUNTRY_ENTITY_SET_CANDIDATES.map((c) => byLower.get(c.toLowerCase())).find(Boolean) ??
      discovered.find((s) => /^nx?countr(y|ies)/i.test(s)) ??
      COUNTRY_ENTITY_SET_CANDIDATES[0];

    const allLiveRows: Array<Record<string, unknown>> = [];
    let lastStatus = 0;
    for (let page = 0; page < 8; page += 1) {
      const res = await executeODataPreviewGet({
        entitySet: candidateSet,
        top: 50,
        skip: page * 50,
        actorName: params.actorName,
      });
      lastStatus = res.status;
      if (!res.ok) break;
      const rows = extractRowsFromODataPayload(res.data);
      allLiveRows.push(...rows);
      if (rows.length < 50) break;
    }
    if (allLiveRows.length > 0) {
      const extracted = extractCountriesFromRows(allLiveRows, '3e_live');
      if (extracted.length > 0) {
        liveCountries = extracted;
        entitySetUsed = candidateSet;
      }
    } else if (lastStatus && lastStatus >= 400) {
      warning = `Live 3E country lookup (${candidateSet}: HTTP ${lastStatus}) unavailable; showing complete ISO 3166-1 list with synced client countries.`;
    }
  }

  cachedCountries = {
    fetchedAtMs: Date.now(),
    entitySetUsed,
    warning,
    liveCountries,
    syncedDbCodes,
  };

  const merged = mergeCountryOptions({
    liveCountries,
    syncedDbCodes,
    localCountries,
  });

  return {
    ok: true,
    source: merged.source,
    entitySetUsed,
    warning,
    countries: merged.countries,
    liveCount: merged.liveCount,
    syncedClientCountryCount: merged.syncedClientCountryCount,
  };
}

export function registerElite3ECountryRoutes(
  app: Express,
  deps: Elite3ECountryRouteDeps
): void {
  app.get('/api/3e/countries', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const result = await refreshThreeECountriesCache({
        actorName: actor.name,
        state: deps.state,
        force,
      });
      res.json(result);
    } catch (err) {
      const merged = mergeCountryOptions({
        localCountries: collectCountriesFromLocalSources(deps.state),
      });
      res.json({
        ok: true,
        source: merged.source,
        warning: (err as Error)?.message || 'Live 3E country lookup unavailable.',
        countries: merged.countries,
        liveCount: merged.liveCount,
        syncedClientCountryCount: merged.syncedClientCountryCount,
      });
    }
  });
}
