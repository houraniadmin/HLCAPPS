import fs from 'fs';
import path from 'path';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';

export type Elite3EEntityKind = 'Person' | 'Organization';
export type DubaiExpiryStatus =
  | 'expired'
  | 'this_month'
  | 'next_month'
  | 'valid'
  | 'no_expiry';

export interface Elite3EListingClientRow {
  client_index: number;
  number: string;
  entity_no: number | null;
  display_name: string;
  open_date: string | null; // YYYY-MM-DD
  cli_status_type: string;
  cli_type: string;
  partner_name: string;
  is_active: boolean; // CliStatusType1.IsClosed = 0
  e3_changed_at: string | null; // ISO UTC timestamp from 3E TimeStamp
  raw_json: Record<string, unknown>;
}

export interface Elite3EListingEntityRow {
  ent_index: number;
  kind: Elite3EEntityKind;
  display_name: string;
  expiry_date: string | null; // YYYY-MM-DD
  ss_number: string | null;
  cr_number: string | null;
  nationality: string | null;
  pep: 'Yes' | 'No' | 'Unknown';
  place_of_birth: string | null;
  org_type: string | null;
  tax1: string | null;
  e3_changed_at: string | null;
  raw_json: Record<string, unknown>;
}

export interface Elite3EJoinedListingRow {
  client_index: number;
  number: string;
  entity_no: number | null;
  display_name: string;
  open_date: string;
  cli_status_type: string;
  cli_type: string;
  partner_name: string;
  is_active: boolean;
  client_type: Elite3EEntityKind;
  expiry_date: string;
  doc_number: string;
  ss_number: string;
  cr_number: string;
  nationality: string;
  pep: 'Yes' | 'No' | 'Unknown';
  place_of_birth: string;
  org_type: string;
  tax1: string;
  e3_changed_at: string;
  expiry_status: DubaiExpiryStatus;
  days_until_expiry: number | null;
}

export interface Elite3EListingMeta {
  hasData: boolean;
  lastFullSyncAt: string | null;
  lastDeltaSyncAt: string | null;
  lastProtocolUsed: 'rest' | 'odata' | null;
  clientsCount: number;
  personsCount: number;
  organizationsCount: number;
  clientsWatermark: string | null;
  personsWatermark: string | null;
  organizationsWatermark: string | null;
}

interface StoredListingFile {
  version: 1;
  lastFullSyncAt: string | null;
  lastDeltaSyncAt: string | null;
  lastProtocolUsed: 'rest' | 'odata' | null;
  clients: Elite3EListingClientRow[];
  entities: Elite3EListingEntityRow[];
}

const STORAGE_DIR = resolvePrivateStorageRoot();
const LISTING_FILE = path.join(STORAGE_DIR, 'elite3e-listing-store.json');

let memoryStore: StoredListingFile | null = null;
let loadedFromDisk = false;

function ensureDir() {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadStore(): StoredListingFile | null {
  if (loadedFromDisk) return memoryStore;
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(LISTING_FILE)) {
      memoryStore = null;
      return null;
    }
    const raw = readEncryptedTextFile(LISTING_FILE);
    const parsed = JSON.parse(raw) as Partial<StoredListingFile>;
    if (!parsed || typeof parsed !== 'object') {
      memoryStore = null;
      return null;
    }
    memoryStore = {
      version: 1,
      lastFullSyncAt: typeof parsed.lastFullSyncAt === 'string' ? parsed.lastFullSyncAt : null,
      lastDeltaSyncAt: typeof parsed.lastDeltaSyncAt === 'string' ? parsed.lastDeltaSyncAt : null,
      lastProtocolUsed:
        parsed.lastProtocolUsed === 'rest' || parsed.lastProtocolUsed === 'odata'
          ? parsed.lastProtocolUsed
          : null,
      clients: Array.isArray(parsed.clients) ? parsed.clients : [],
      entities: Array.isArray(parsed.entities) ? parsed.entities : [],
    };
    return memoryStore;
  } catch (err) {
    console.warn('[elite3eListingStore] Failed to load local listing file:', (err as Error).message);
    memoryStore = null;
    return null;
  }
}

function saveStoreToDisk(store: StoredListingFile) {
  ensureDir();
  writeEncryptedTextFileAtomic(LISTING_FILE, JSON.stringify(store));
}

function getPropCI(obj: Record<string, unknown> | null | undefined, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  if (key in obj) return obj[key];
  const lower = key.toLowerCase();
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === lower) return obj[k];
  }
  return undefined;
}

function toStrictNumericId(val: unknown): number | null {
  if (typeof val === 'number' && Number.isInteger(val) && val >= 0) return val;
  if (typeof val === 'string') {
    const t = val.trim();
    if (/^\d+$/.test(t)) {
      const n = Number(t);
      if (Number.isSafeInteger(n)) return n;
    }
  }
  return null;
}

function toCleanStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  return '';
}

function toCleanNullableStr(val: unknown): string | null {
  const s = toCleanStr(val);
  return s || null;
}

const SENTINEL_DATES = new Set(['0001-01-01', '1753-01-01', '1900-01-01', '9999-12-31']);

export function normalizeListingDate(val: unknown): string | null {
  const s = toCleanStr(val);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) {
    const iso = m[1];
    if (SENTINEL_DATES.has(iso)) return null;
    const ms = Date.parse(`${iso}T00:00:00Z`);
    return Number.isFinite(ms) ? iso : null;
  }
  // Handle ISO/other valid parseable strings cleanly
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) return null;
  const iso = new Date(parsed).toISOString().slice(0, 10);
  if (SENTINEL_DATES.has(iso)) return null;
  return iso;
}

function normalizeTimestampIso(val: unknown): string | null {
  const s = toCleanStr(val);
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function sanitizeRawJson(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('@odata.')) continue;
    if (typeof v === 'string' && v.length > 500) {
      out[k] = v.slice(0, 500);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Exact Dubai (`Asia/Dubai`, UTC+4) calendar-month expiry classification:
 *  - Expired: before today in Dubai
 *  - This Month: today through end of current Dubai calendar month
 *  - Next Month: within next Dubai calendar month (handles Dec -> Jan rollover)
 *  - Valid: later than next month
 *  - No expiry date: blank or invalid
 */
export function classifyDubaiExpiry(
  expiryDate?: string | null,
  refNow: Date = new Date()
): { status: DubaiExpiryStatus; daysUntilExpiry: number | null } {
  const norm = normalizeListingDate(expiryDate);
  if (!norm) return { status: 'no_expiry', daysUntilExpiry: null };

  const dubaiParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dubai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(refNow);
  const partMap = Object.fromEntries(dubaiParts.map((p) => [p.type, p.value]));
  const curYear = Number(partMap.year);
  const curMonth = Number(partMap.month); // 1..12
  const curDay = Number(partMap.day);

  const [expYear, expMonth, expDay] = norm.split('-').map(Number);
  const todayMs = Date.UTC(curYear, curMonth - 1, curDay);
  const expMs = Date.UTC(expYear, expMonth - 1, expDay);
  const daysUntilExpiry = Math.round((expMs - todayMs) / 86_400_000);

  if (expMs < todayMs) return { status: 'expired', daysUntilExpiry };
  if (expYear === curYear && expMonth === curMonth) return { status: 'this_month', daysUntilExpiry };

  const nextYear = curMonth === 12 ? curYear + 1 : curYear;
  const nextMonth = curMonth === 12 ? 1 : curMonth + 1;
  if (expYear === nextYear && expMonth === nextMonth) {
    return { status: 'next_month', daysUntilExpiry };
  }
  return { status: 'valid', daysUntilExpiry };
}

export function resolveClientStatusLabel(
  raw: Record<string, unknown> | null | undefined,
  storedStatus: string | null | undefined,
  isActive: boolean
): string {
  const cliStatusType1 = raw ? getPropCI(raw, 'CliStatusType1') : undefined;
  const fromExpanded =
    cliStatusType1 && typeof cliStatusType1 === 'object'
      ? toCleanStr(
          getPropCI(cliStatusType1 as Record<string, unknown>, 'Description') ??
            getPropCI(cliStatusType1 as Record<string, unknown>, 'Name') ??
            getPropCI(cliStatusType1 as Record<string, unknown>, 'DisplayName') ??
            getPropCI(cliStatusType1 as Record<string, unknown>, 'Status') ??
            getPropCI(cliStatusType1 as Record<string, unknown>, 'Code')
        )
      : '';
  if (fromExpanded && !/^\d+$/.test(fromExpanded)) return fromExpanded;

  const fromFlat = raw
    ? toCleanStr(
        getPropCI(raw, 'CliStatusType1.Description') ??
          getPropCI(raw, 'CliStatusType1_Description') ??
          getPropCI(raw, 'CliStatusDescription') ??
          getPropCI(raw, 'StatusDescription') ??
          getPropCI(raw, 'ClientStatus') ??
          getPropCI(raw, 'StatusName')
      )
    : '';
  if (fromFlat && !/^\d+$/.test(fromFlat)) return fromFlat;

  const cleanStored = toCleanStr(storedStatus);
  if (cleanStored && !/^\d+$/.test(cleanStored)) return cleanStored;

  return isActive ? 'Open' : 'Closed';
}

export function mapRawClientToListingRow(
  raw: Record<string, unknown>
): Elite3EListingClientRow | null {
  const clientIndex = toStrictNumericId(getPropCI(raw, 'ClientIndex'));
  if (clientIndex === null) return null;

  const entityNo = toStrictNumericId(getPropCI(raw, 'Entity'));
  const openTkprRel = getPropCI(raw, 'OpenTkprRel');
  const partnerName =
    (openTkprRel && typeof openTkprRel === 'object'
      ? toCleanStr(getPropCI(openTkprRel as Record<string, unknown>, 'DisplayName'))
      : '') ||
    toCleanStr(getPropCI(raw, 'OpenTkprRel.DisplayName')) ||
    toCleanStr(getPropCI(raw, 'OpenTkprRel_DisplayName')) ||
    toCleanStr(getPropCI(raw, 'OpenTkprDisplayName')) ||
    toCleanStr(getPropCI(raw, 'RspTkprName')) ||
    toCleanStr(getPropCI(raw, 'OpenTkpr'));

  const cliStatusType1 = getPropCI(raw, 'CliStatusType1');
  const rawIsClosed =
    (cliStatusType1 && typeof cliStatusType1 === 'object'
      ? getPropCI(cliStatusType1 as Record<string, unknown>, 'IsClosed')
      : undefined) ??
    getPropCI(raw, 'CliStatusType1.IsClosed') ??
    getPropCI(raw, 'CliStatusType1_IsClosed') ??
    getPropCI(raw, 'IsClosed');

  const rawCliStatusType = toCleanStr(getPropCI(raw, 'CliStatusType'));
  let isActive = true;
  if (rawIsClosed !== undefined && rawIsClosed !== null && rawIsClosed !== '') {
    isActive = rawIsClosed === 0 || rawIsClosed === '0' || rawIsClosed === false;
  } else if (/clos|inact/i.test(rawCliStatusType)) {
    isActive = false;
  }

  const resolvedStatus = resolveClientStatusLabel(raw, rawCliStatusType, isActive);

  return {
    client_index: clientIndex,
    number: toCleanStr(getPropCI(raw, 'Number')),
    entity_no: entityNo,
    display_name: toCleanStr(getPropCI(raw, 'DisplayName')) || toCleanStr(getPropCI(raw, 'Number')) || `Client ${clientIndex}`,
    open_date: normalizeListingDate(getPropCI(raw, 'OpenDate')),
    cli_status_type: resolvedStatus,
    cli_type: toCleanStr(getPropCI(raw, 'CliType')),
    partner_name: partnerName || 'Unassigned',
    is_active: isActive,
    e3_changed_at: normalizeTimestampIso(getPropCI(raw, 'TimeStamp')),
    raw_json: sanitizeRawJson(raw),
  };
}

const PERSON_EXPIRY_KEYS = [
  'ID_PassportExpDt_ccc',
  'PassportExpDate',
  'PassportExpiryDate',
  'IdExpiryDate',
  'IDExpiryDate',
  'EidExpiryDate',
  'EIDExpiryDate',
  'EmiratesIDExpiryDate',
  'DocExpiryDate',
  'DocumentExpiryDate',
  'ExpiryDate',
  'ExpirationDate',
  'ExpDate',
] as const;

const ORG_EXPIRY_KEYS = [
  'TradeLicCRExpDt_ccc',
  'TradeLicenseExpDate',
  'TradeLicenseExpiryDate',
  'TradeLicExpDt',
  'LicenseExpiryDate',
  'LicenceExpiryDate',
  'CRExpiryDate',
  'RegExpiryDate',
  'RegistrationExpiryDate',
  'DocExpiryDate',
  'DocumentExpiryDate',
  'ExpiryDate',
  'ExpirationDate',
  'ExpDate',
] as const;

export function resolveExpiryDateFromRaw(
  raw: Record<string, unknown> | null | undefined,
  kind: Elite3EEntityKind
): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const keys = kind === 'Person' ? PERSON_EXPIRY_KEYS : ORG_EXPIRY_KEYS;
  for (const k of keys) {
    const parsed = normalizeListingDate(getPropCI(raw, k));
    if (parsed) return parsed;
  }
  return null;
}

export function resolveEntityExpiryDate(
  entity: Pick<Elite3EListingEntityRow, 'kind' | 'expiry_date' | 'raw_json'> | null | undefined
): string | null {
  if (!entity) return null;
  const direct = normalizeListingDate(entity.expiry_date);
  if (direct) return direct;
  return resolveExpiryDateFromRaw(entity.raw_json, entity.kind);
}

export function mapRawEntityToListingRow(
  raw: Record<string, unknown>,
  kind: Elite3EEntityKind
): Elite3EListingEntityRow | null {
  const entIndex = toStrictNumericId(getPropCI(raw, 'EntIndex'));
  if (entIndex === null) return null;

  const isPerson = kind === 'Person';
  const rawPep = isPerson ? getPropCI(raw, 'ClientPEP_ccc') : undefined;
  let pep: 'Yes' | 'No' | 'Unknown' = 'Unknown';
  if (isPerson) {
    if (rawPep === 1 || rawPep === '1' || rawPep === true) pep = 'Yes';
    else if (rawPep === 0 || rawPep === '0' || rawPep === false) pep = 'No';
  }

  const displayName =
    toCleanStr(getPropCI(raw, 'DisplayName')) ||
    [toCleanStr(getPropCI(raw, 'FirstName')), toCleanStr(getPropCI(raw, 'LastName'))]
      .filter(Boolean)
      .join(' ') ||
    toCleanStr(getPropCI(raw, 'OrgName')) ||
    '';

  return {
    ent_index: entIndex,
    kind,
    display_name: displayName,
    expiry_date: resolveExpiryDateFromRaw(raw, kind),
    ss_number: isPerson ? toCleanNullableStr(getPropCI(raw, 'SSNumber')) : null,
    cr_number: isPerson ? null : toCleanNullableStr(getPropCI(raw, 'DunBNumber')),
    nationality: isPerson ? toCleanNullableStr(getPropCI(raw, 'Nationality_ccc')) : null,
    pep,
    place_of_birth: isPerson ? toCleanNullableStr(getPropCI(raw, 'PlaceOfBirth_ccc')) : null,
    org_type: isPerson ? null : toCleanNullableStr(getPropCI(raw, 'OrganizationType')),
    tax1: toCleanNullableStr(getPropCI(raw, 'TaxID')),
    e3_changed_at: normalizeTimestampIso(getPropCI(raw, 'TimeStamp')),
    raw_json: sanitizeRawJson(raw),
  };
}

/**
 * Exact join rule:
 *  1. Match Client.Entity = Entity.EntIndex.
 *  2. If no entity found, fall back to client CliType containing "org" or "per".
 *  3. If neither matches, leave the client out.
 */
export function joinElite3EListing(
  clients: Elite3EListingClientRow[],
  entities: Elite3EListingEntityRow[],
  refNow: Date = new Date()
): Elite3EJoinedListingRow[] {
  const entityByIndex = new Map<number, Elite3EListingEntityRow>();
  for (const e of entities) {
    entityByIndex.set(e.ent_index, e);
  }

  const out: Elite3EJoinedListingRow[] = [];
  for (const c of clients) {
    const entity = c.entity_no !== null ? entityByIndex.get(c.entity_no) : undefined;
    let clientType: Elite3EEntityKind | null = entity?.kind ?? null;
    if (!clientType) {
      const ct = (c.cli_type || '').toLowerCase();
      if (ct.includes('org')) clientType = 'Organization';
      else if (ct.includes('per')) clientType = 'Person';
    }
    if (!clientType) continue;

    const expiryDate = entity?.expiry_date ?? '';
    const exp = classifyDubaiExpiry(expiryDate || null, refNow);
    const ssNumber = entity?.ss_number ?? '';
    const crNumber = entity?.cr_number ?? '';
    const docNumber = clientType === 'Person' ? ssNumber : crNumber;

    out.push({
      client_index: c.client_index,
      number: c.number,
      entity_no: c.entity_no ?? entity?.ent_index ?? null,
      display_name: c.display_name,
      open_date: c.open_date ?? '',
      cli_status_type: resolveClientStatusLabel(c.raw_json, c.cli_status_type, c.is_active),
      cli_type: c.cli_type,
      partner_name: c.partner_name || 'Unassigned',
      is_active: c.is_active,
      client_type: clientType,
      expiry_date: expiryDate,
      doc_number: docNumber,
      ss_number: ssNumber,
      cr_number: crNumber,
      nationality: entity?.nationality ?? '',
      pep: entity?.pep ?? 'Unknown',
      place_of_birth: entity?.place_of_birth ?? '',
      org_type: entity?.org_type ?? '',
      tax1: entity?.tax1 ?? '',
      e3_changed_at: entity?.e3_changed_at ?? c.e3_changed_at ?? '',
      expiry_status: exp.status,
      days_until_expiry: exp.daysUntilExpiry,
    });
  }
  return out;
}

function maxTimestamp(values: Array<string | null | undefined>): string | null {
  let maxMs = -Infinity;
  let maxIso: string | null = null;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
      maxIso = new Date(ms).toISOString();
    }
  }
  return maxIso;
}

export function getListingMeta(): Elite3EListingMeta {
  const store = loadStore();
  if (!store) {
    return {
      hasData: false,
      lastFullSyncAt: null,
      lastDeltaSyncAt: null,
      lastProtocolUsed: null,
      clientsCount: 0,
      personsCount: 0,
      organizationsCount: 0,
      clientsWatermark: null,
      personsWatermark: null,
      organizationsWatermark: null,
    };
  }
  const persons = store.entities.filter((e) => e.kind === 'Person');
  const orgs = store.entities.filter((e) => e.kind === 'Organization');
  return {
    hasData: store.clients.length > 0 || store.entities.length > 0,
    lastFullSyncAt: store.lastFullSyncAt,
    lastDeltaSyncAt: store.lastDeltaSyncAt,
    lastProtocolUsed: store.lastProtocolUsed,
    clientsCount: store.clients.length,
    personsCount: persons.length,
    organizationsCount: orgs.length,
    clientsWatermark: maxTimestamp(store.clients.map((c) => c.e3_changed_at)),
    personsWatermark: maxTimestamp(persons.map((p) => p.e3_changed_at)),
    organizationsWatermark: maxTimestamp(orgs.map((o) => o.e3_changed_at)),
  };
}

export function getListingStoreSnapshot(): {
  clients: Elite3EListingClientRow[];
  entities: Elite3EListingEntityRow[];
  meta: Elite3EListingMeta;
} {
  const store = loadStore();
  return {
    clients: store?.clients ?? [],
    entities: store?.entities ?? [],
    meta: getListingMeta(),
  };
}

export function applyAndSaveListingSync(params: {
  mode: 'full' | 'delta';
  protocolUsed: 'rest' | 'odata';
  clients: Elite3EListingClientRow[];
  persons: Elite3EListingEntityRow[];
  organizations: Elite3EListingEntityRow[];
}): {
  clients: Elite3EListingClientRow[];
  entities: Elite3EListingEntityRow[];
  meta: Elite3EListingMeta;
  deletedClients: number;
  deletedEntities: number;
} {
  const prev = loadStore();
  const nowIso = new Date().toISOString();

  let nextClients: Elite3EListingClientRow[];
  let nextEntities: Elite3EListingEntityRow[];
  let deletedClients = 0;
  let deletedEntities = 0;

  if (params.mode === 'full') {
    const incomingClientMap = new Map<number, Elite3EListingClientRow>();
    for (const c of params.clients) incomingClientMap.set(c.client_index, c);
    if (prev) {
      for (const old of prev.clients) {
        if (!incomingClientMap.has(old.client_index)) deletedClients++;
      }
    }
    nextClients = Array.from(incomingClientMap.values());

    const incomingEntityMap = new Map<number, Elite3EListingEntityRow>();
    for (const p of params.persons) incomingEntityMap.set(p.ent_index, p);
    for (const o of params.organizations) incomingEntityMap.set(o.ent_index, o);
    if (prev) {
      for (const old of prev.entities) {
        if (!incomingEntityMap.has(old.ent_index)) deletedEntities++;
      }
    }
    nextEntities = Array.from(incomingEntityMap.values());
  } else {
    const clientMap = new Map<number, Elite3EListingClientRow>();
    for (const c of prev?.clients ?? []) clientMap.set(c.client_index, c);
    for (const c of params.clients) clientMap.set(c.client_index, c);
    nextClients = Array.from(clientMap.values());

    const entityMap = new Map<number, Elite3EListingEntityRow>();
    for (const e of prev?.entities ?? []) entityMap.set(e.ent_index, e);
    for (const p of params.persons) entityMap.set(p.ent_index, p);
    for (const o of params.organizations) entityMap.set(o.ent_index, o);
    nextEntities = Array.from(entityMap.values());
  }

  const nextStore: StoredListingFile = {
    version: 1,
    lastFullSyncAt: params.mode === 'full' ? nowIso : prev?.lastFullSyncAt ?? nowIso,
    lastDeltaSyncAt: params.mode === 'delta' ? nowIso : prev?.lastDeltaSyncAt ?? null,
    lastProtocolUsed: params.protocolUsed,
    clients: nextClients,
    entities: nextEntities,
  };
  memoryStore = nextStore;
  loadedFromDisk = true;
  saveStoreToDisk(nextStore);

  return {
    clients: nextClients,
    entities: nextEntities,
    meta: getListingMeta(),
    deletedClients,
    deletedEntities,
  };
}

interface DbQueryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

async function ensureListingTables(pool: DbQueryable): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.elite3e_listing_clients (
      client_index BIGINT PRIMARY KEY,
      number TEXT,
      entity_no BIGINT,
      display_name TEXT NOT NULL,
      open_date DATE,
      cli_status_type TEXT,
      cli_type TEXT,
      partner_name TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      e3_changed_at TIMESTAMPTZ,
      raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
    CREATE TABLE IF NOT EXISTS public.elite3e_listing_entities (
      ent_index BIGINT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('Person', 'Organization')),
      display_name TEXT,
      expiry_date DATE,
      ss_number TEXT,
      cr_number TEXT,
      nationality TEXT,
      pep TEXT NOT NULL DEFAULT 'Unknown',
      place_of_birth TEXT,
      org_type TEXT,
      tax1 TEXT,
      e3_changed_at TIMESTAMPTZ,
      raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
  `);
}

export async function saveListingToDb(
  pool: DbQueryable | null | undefined,
  params: {
    mode: 'full' | 'delta';
    clients: Elite3EListingClientRow[];
    entities: Elite3EListingEntityRow[];
  }
): Promise<boolean> {
  if (!pool) return false;
  try {
    await ensureListingTables(pool);
    const BATCH = 200;

    for (let i = 0; i < params.clients.length; i += BATCH) {
      const slice = params.clients.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((c, idx) => {
        const base = idx * 11;
        values.push(
          c.client_index,
          c.number,
          c.entity_no,
          c.display_name,
          c.open_date,
          c.cli_status_type,
          c.cli_type,
          c.partner_name,
          c.is_active,
          c.e3_changed_at,
          JSON.stringify(c.raw_json)
        );
        return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5}::date,$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10}::timestamptz,$${base + 11}::jsonb,timezone('utc', now()))`;
      });
      await pool.query(
        `INSERT INTO public.elite3e_listing_clients
          (client_index, number, entity_no, display_name, open_date, cli_status_type, cli_type, partner_name, is_active, e3_changed_at, raw_json, synced_at)
         VALUES ${tuples.join(',')}
         ON CONFLICT (client_index) DO UPDATE SET
           number = EXCLUDED.number,
           entity_no = EXCLUDED.entity_no,
           display_name = EXCLUDED.display_name,
           open_date = EXCLUDED.open_date,
           cli_status_type = EXCLUDED.cli_status_type,
           cli_type = EXCLUDED.cli_type,
           partner_name = EXCLUDED.partner_name,
           is_active = EXCLUDED.is_active,
           e3_changed_at = EXCLUDED.e3_changed_at,
           raw_json = EXCLUDED.raw_json,
           synced_at = EXCLUDED.synced_at`,
        values
      );
    }

    for (let i = 0; i < params.entities.length; i += BATCH) {
      const slice = params.entities.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((e, idx) => {
        const base = idx * 13;
        values.push(
          e.ent_index,
          e.kind,
          e.display_name,
          e.expiry_date,
          e.ss_number,
          e.cr_number,
          e.nationality,
          e.pep,
          e.place_of_birth,
          e.org_type,
          e.tax1,
          e.e3_changed_at,
          JSON.stringify(e.raw_json)
        );
        return `($${base + 1},$${base + 2},$${base + 3},$${base + 4}::date,$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12}::timestamptz,$${base + 13}::jsonb,timezone('utc', now()))`;
      });
      await pool.query(
        `INSERT INTO public.elite3e_listing_entities
          (ent_index, kind, display_name, expiry_date, ss_number, cr_number, nationality, pep, place_of_birth, org_type, tax1, e3_changed_at, raw_json, synced_at)
         VALUES ${tuples.join(',')}
         ON CONFLICT (ent_index) DO UPDATE SET
           kind = EXCLUDED.kind,
           display_name = EXCLUDED.display_name,
           expiry_date = EXCLUDED.expiry_date,
           ss_number = EXCLUDED.ss_number,
           cr_number = EXCLUDED.cr_number,
           nationality = EXCLUDED.nationality,
           pep = EXCLUDED.pep,
           place_of_birth = EXCLUDED.place_of_birth,
           org_type = EXCLUDED.org_type,
           tax1 = EXCLUDED.tax1,
           e3_changed_at = EXCLUDED.e3_changed_at,
           raw_json = EXCLUDED.raw_json,
           synced_at = EXCLUDED.synced_at`,
        values
      );
    }

    if (params.mode === 'full') {
      const keepClients = params.clients.map((c) => c.client_index);
      if (keepClients.length > 0) {
        await pool.query(
          `DELETE FROM public.elite3e_listing_clients WHERE NOT (client_index = ANY($1::bigint[]))`,
          [keepClients]
        );
      }
      const keepEntities = params.entities.map((e) => e.ent_index);
      if (keepEntities.length > 0) {
        await pool.query(
          `DELETE FROM public.elite3e_listing_entities WHERE NOT (ent_index = ANY($1::bigint[]))`,
          [keepEntities]
        );
      }
    }
    return true;
  } catch (err) {
    console.warn('[elite3eListingStore] Failed to save listing tables to PostgreSQL:', (err as Error).message);
    return false;
  }
}

export async function loadListingFromDb(
  pool: DbQueryable | null | undefined
): Promise<{ clients: Elite3EListingClientRow[]; entities: Elite3EListingEntityRow[] } | null> {
  if (!pool) return null;
  try {
    await ensureListingTables(pool);
    const [cRes, eRes] = await Promise.all([
      pool.query(`SELECT * FROM public.elite3e_listing_clients ORDER BY client_index ASC`),
      pool.query(`SELECT * FROM public.elite3e_listing_entities ORDER BY ent_index ASC`),
    ]);
    const clients: Elite3EListingClientRow[] = cRes.rows.map((r) => ({
      client_index: Number(r.client_index),
      number: String(r.number ?? ''),
      entity_no: r.entity_no !== null && r.entity_no !== undefined ? Number(r.entity_no) : null,
      display_name: String(r.display_name ?? ''),
      open_date: normalizeListingDate(r.open_date),
      cli_status_type: String(r.cli_status_type ?? ''),
      cli_type: String(r.cli_type ?? ''),
      partner_name: String(r.partner_name ?? 'Unassigned'),
      is_active: Boolean(r.is_active),
      e3_changed_at: r.e3_changed_at ? new Date(String(r.e3_changed_at)).toISOString() : null,
      raw_json: r.raw_json && typeof r.raw_json === 'object' ? (r.raw_json as Record<string, unknown>) : {},
    }));
    const entities: Elite3EListingEntityRow[] = eRes.rows.map((r) => ({
      ent_index: Number(r.ent_index),
      kind: r.kind === 'Person' ? 'Person' : 'Organization',
      display_name: String(r.display_name ?? ''),
      expiry_date: normalizeListingDate(r.expiry_date),
      ss_number: r.ss_number ? String(r.ss_number) : null,
      cr_number: r.cr_number ? String(r.cr_number) : null,
      nationality: r.nationality ? String(r.nationality) : null,
      pep: r.pep === 'Yes' || r.pep === 'No' ? r.pep : 'Unknown',
      place_of_birth: r.place_of_birth ? String(r.place_of_birth) : null,
      org_type: r.org_type ? String(r.org_type) : null,
      tax1: r.tax1 ? String(r.tax1) : null,
      e3_changed_at: r.e3_changed_at ? new Date(String(r.e3_changed_at)).toISOString() : null,
      raw_json: r.raw_json && typeof r.raw_json === 'object' ? (r.raw_json as Record<string, unknown>) : {},
    }));

    if (clients.length === 0 && entities.length === 0) return null;

    const nextStore: StoredListingFile = {
      version: 1,
      lastFullSyncAt: new Date().toISOString(),
      lastDeltaSyncAt: null,
      lastProtocolUsed: null,
      clients,
      entities,
    };
    memoryStore = nextStore;
    loadedFromDisk = true;
    saveStoreToDisk(nextStore);
    return { clients, entities };
  } catch (err) {
    console.warn('[elite3eListingStore] Failed to load listing tables from PostgreSQL:', (err as Error).message);
    return null;
  }
}

export interface InspectedColumnMeta {
  columnName: string;
  dataType: 'date' | 'number' | 'boolean' | 'object' | 'string' | 'empty';
  populatedCount: number;
  totalRows: number;
  sampleValues: string[];
  mappedTo: string | null;
  looksLikeExpiryOrDate: boolean;
}

const KNOWN_COLUMN_MAP: Record<string, Record<string, string>> = {
  clients: {
    clientindex: 'client_index',
    number: 'number',
    entity: 'entity_no',
    displayname: 'display_name',
    opendate: 'open_date (creation date)',
    clistatustype: 'cli_status_type (status)',
    clitype: 'cli_type (fallback type)',
    opentkprrel: 'partner_name (OpenTkprRel.DisplayName)',
    'opentkprrel.displayname': 'partner_name',
    clistatustype1: 'is_active (IsClosed = 0)',
    'clistatustype1.isclosed': 'is_active',
    timestamp: 'e3_changed_at',
  },
  persons: {
    entindex: 'entity_no',
    displayname: 'display_name',
    id_passportexpdt_ccc: 'expiry_date',
    ssnumber: 'ss_number (Doc / ID)',
    nationality_ccc: 'nationality',
    clientpep_ccc: 'pep (1=Yes, 0=No)',
    placeofbirth_ccc: 'place_of_birth',
    taxid: 'tax1',
    timestamp: 'e3_changed_at',
  },
  organizations: {
    entindex: 'entity_no',
    displayname: 'display_name',
    tradeliccrexpdt_ccc: 'expiry_date',
    dunbnumber: 'cr_number (Doc / CR)',
    organizationtype: 'org_type',
    taxid: 'tax1',
    timestamp: 'e3_changed_at',
  },
};

export function inspectListingTable(params: {
  table: 'clients' | 'persons' | 'organizations';
  q?: string;
  page?: number;
  pageSize?: number;
}): {
  table: 'clients' | 'persons' | 'organizations';
  totalRows: number;
  filteredRows: number;
  page: number;
  pageSize: number;
  columns: InspectedColumnMeta[];
  allColumnNames: string[];
  rows: Record<string, unknown>[];
  meta: Elite3EListingMeta;
} {
  const snap = getListingStoreSnapshot();
  let sourceRawRows: Record<string, unknown>[] = [];
  if (params.table === 'clients') {
    sourceRawRows = snap.clients.map((c) => ({
      ClientIndex: c.client_index,
      Number: c.number,
      Entity: c.entity_no,
      DisplayName: c.display_name,
      OpenDate: c.open_date,
      CliStatusType: c.cli_status_type,
      CliType: c.cli_type,
      'OpenTkprRel.DisplayName': c.partner_name,
      'CliStatusType1.IsClosed': c.is_active ? 0 : 1,
      TimeStamp: c.e3_changed_at,
      ...c.raw_json,
    }));
  } else if (params.table === 'persons') {
    sourceRawRows = snap.entities
      .filter((e) => e.kind === 'Person')
      .map((e) => ({
        EntIndex: e.ent_index,
        DisplayName: e.display_name,
        ID_PassportExpDt_ccc: e.expiry_date,
        SSNumber: e.ss_number,
        Nationality_ccc: e.nationality,
        ClientPEP_ccc: e.pep,
        PlaceOfBirth_ccc: e.place_of_birth,
        TaxID: e.tax1,
        TimeStamp: e.e3_changed_at,
        ...e.raw_json,
      }));
  } else {
    sourceRawRows = snap.entities
      .filter((e) => e.kind === 'Organization')
      .map((e) => ({
        EntIndex: e.ent_index,
        DisplayName: e.display_name,
        TradeLicCRExpDt_ccc: e.expiry_date,
        DunBNumber: e.cr_number,
        OrganizationType: e.org_type,
        TaxID: e.tax1,
        TimeStamp: e.e3_changed_at,
        ...e.raw_json,
      }));
  }

  const colMap = new Map<
    string,
    { populated: number; types: Set<string>; samples: Set<string> }
  >();
  for (const r of sourceRawRows) {
    for (const [k, v] of Object.entries(r)) {
      let entry = colMap.get(k);
      if (!entry) {
        entry = { populated: 0, types: new Set(), samples: new Set() };
        colMap.set(k, entry);
      }
      if (v === null || v === undefined || v === '') continue;
      entry.populated++;
      if (typeof v === 'number') entry.types.add('number');
      else if (typeof v === 'boolean') entry.types.add('boolean');
      else if (typeof v === 'object') entry.types.add('object');
      else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) entry.types.add('date');
      else entry.types.add('string');

      if (entry.samples.size < 3) {
        const preview =
          typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80);
        entry.samples.add(preview);
      }
    }
  }

  const knownMap = KNOWN_COLUMN_MAP[params.table] ?? {};
  const columns: InspectedColumnMeta[] = Array.from(colMap.entries())
    .map(([columnName, stat]) => {
      const dataType: InspectedColumnMeta['dataType'] = stat.types.has('date')
        ? 'date'
        : stat.types.has('object')
          ? 'object'
          : stat.types.has('number')
            ? 'number'
            : stat.types.has('boolean')
              ? 'boolean'
              : stat.types.has('string')
                ? 'string'
                : 'empty';
      const kl = columnName.toLowerCase();
      return {
        columnName,
        dataType,
        populatedCount: stat.populated,
        totalRows: sourceRawRows.length,
        sampleValues: Array.from(stat.samples),
        mappedTo: knownMap[kl] ?? null,
        looksLikeExpiryOrDate:
          dataType === 'date' ||
          kl.includes('exp') ||
          kl.includes('date') ||
          kl.includes('valid') ||
          kl.includes('ccc'),
      };
    })
    .sort((a, b) => {
      // Mapped columns first, then expiry/date candidates, then alphabetical
      if (Boolean(a.mappedTo) !== Boolean(b.mappedTo)) return a.mappedTo ? -1 : 1;
      if (a.looksLikeExpiryOrDate !== b.looksLikeExpiryOrDate) return a.looksLikeExpiryOrDate ? -1 : 1;
      return a.columnName.localeCompare(b.columnName);
    });

  const q = (params.q ?? '').trim().toLowerCase();
  const filtered = q
    ? sourceRawRows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
    : sourceRawRows;

  const pageSize = Math.min(100, Math.max(10, Math.round(params.pageSize ?? 25)));
  const page = Math.max(1, Math.round(params.page ?? 1));
  const start = (page - 1) * pageSize;

  return {
    table: params.table,
    totalRows: sourceRawRows.length,
    filteredRows: filtered.length,
    page,
    pageSize,
    columns,
    allColumnNames: columns.map((c) => c.columnName),
    rows: filtered.slice(start, start + pageSize),
    meta: snap.meta,
  };
}
