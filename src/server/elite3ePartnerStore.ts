import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import type { Elite3EPartnerRecord, PartnerEaMapping, Role, UserPersona } from '../types/domain.ts';
import type { Elite3EListingClientRow } from './elite3eListingStore.ts';
import type { ThreeETimekeeperRecord } from '../../supabase/functions/integration-3e-sync/index.ts';

const STORAGE_DIR = resolvePrivateStorageRoot();
const PARTNERS_FILE = path.join(STORAGE_DIR, 'elite3e-partners-store.json');
const MAPPINGS_FILE = path.join(STORAGE_DIR, 'partner-ea-mappings-snapshot.json');

interface StoredPartnersSnapshot {
  version: 1;
  lastSyncedAt: string | null;
  lastProtocolUsed: 'odata' | 'rest' | 'clients_only' | null;
  partners: Elite3EPartnerRecord[];
}

export interface IncomingTimekeeperRow {
  timekeeperId: string;
  displayName: string;
  email?: string | null;
  title?: string | null;
  officeCode?: string | null;
  practiceCode?: string | null;
  isActive?: boolean;
  e3ChangedAt?: string | null;
  rawJson?: Record<string, unknown>;
}

function ensureStorageDir(): void {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function normalizeEmail(raw?: string | null): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function normalizeName(raw?: string | null): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

export function buildPartnerRecordId(timekeeperId?: string | null, displayName?: string | null): string {
  const tk = (timekeeperId ?? '').trim().toLowerCase();
  if (tk) {
    const clean = tk.replace(/[^a-z0-9_-]/g, '-').slice(0, 48);
    return `e3p-tk-${clean}`;
  }
  const hash = crypto
    .createHash('sha256')
    .update(normalizeName(displayName) || 'unknown')
    .digest('hex')
    .slice(0, 12);
  return `e3p-nm-${hash}`;
}

function cleanStr(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).trim();
  return '';
}

function pickPropCI(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (key in obj) return obj[key];
    const lower = key.toLowerCase();
    for (const k of Object.keys(obj)) {
      if (k.toLowerCase() === lower) return obj[k];
    }
  }
  return undefined;
}

export function mapRawTimekeeperToIncoming(raw: Record<string, unknown>): IncomingTimekeeperRow | null {
  const timekeeperId = cleanStr(
    pickPropCI(raw, ['Number', 'TkprIndex', 'TimekeeperIndex', 'TimekeeperID', 'TimekeeperId', 'ID', 'Id'])
  );
  const displayName =
    cleanStr(pickPropCI(raw, ['DisplayName', 'Name', 'FullName', 'TkprName'])) ||
    [cleanStr(pickPropCI(raw, ['FirstName'])), cleanStr(pickPropCI(raw, ['LastName']))]
      .filter(Boolean)
      .join(' ');
  if (!timekeeperId && !displayName) return null;

  const emailRaw = pickPropCI(raw, [
    'Email',
    'EmailAddress',
    'EMail',
    'WorkEmail',
    'Mail',
    'SMTPAddress',
    'UserEmail',
  ]);
  const titleRaw = pickPropCI(raw, [
    'Title',
    'TkprTitle',
    'TitleDesc',
    'TitleDescription',
    'TimekeeperTitle',
    'Position',
    'JobTitle',
    'Category',
    'TkprCategory',
    'TkprCategoryDesc',
    'CategoryDesc',
    'TkprType',
    'TkprTypeDesc',
    'TimekeeperType',
    'Rank',
    'Designation',
  ]);
  const officeRaw = pickPropCI(raw, ['Office', 'OfficeCode', 'PrimaryOffice', 'NxOffice']);
  const practiceRaw = pickPropCI(raw, ['Practice', 'PracticeGroup', 'Department', 'Section']);
  const activeRaw = pickPropCI(raw, ['IsActive', 'Active']);
  const statusRaw = cleanStr(pickPropCI(raw, ['TkprStatus', 'Status']));
  const isActive =
    activeRaw === undefined || activeRaw === null || activeRaw === ''
      ? !/inact|term|clos|resign/i.test(statusRaw)
      : activeRaw === true || activeRaw === 1 || activeRaw === '1' || String(activeRaw).toLowerCase() === 'true';

  const tsRaw = cleanStr(pickPropCI(raw, ['TimeStamp', 'ModifiedDate', 'LastChanged']));
  const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;

  const safeRaw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('@odata.')) continue;
    safeRaw[k] = typeof v === 'string' && v.length > 300 ? v.slice(0, 300) : v;
  }

  return {
    timekeeperId: timekeeperId || '',
    displayName: displayName || timekeeperId,
    email: normalizeEmail(cleanStr(emailRaw)) || null,
    title: cleanStr(titleRaw) || null,
    officeCode: cleanStr(officeRaw) || null,
    practiceCode: cleanStr(practiceRaw) || null,
    isActive,
    e3ChangedAt: Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : null,
    rawJson: safeRaw,
  };
}

// ---------------------------------------------------------------------------
// Encrypted Local Fallback Snapshots
// ---------------------------------------------------------------------------

export function loadLocalElite3EPartnersSnapshot(): StoredPartnersSnapshot {
  try {
    if (!fs.existsSync(PARTNERS_FILE)) {
      return { version: 1, lastSyncedAt: null, lastProtocolUsed: null, partners: [] };
    }
    const raw = readEncryptedTextFile(PARTNERS_FILE);
    const parsed = JSON.parse(raw) as Partial<StoredPartnersSnapshot>;
    return {
      version: 1,
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      lastProtocolUsed:
        parsed.lastProtocolUsed === 'odata' ||
        parsed.lastProtocolUsed === 'rest' ||
        parsed.lastProtocolUsed === 'clients_only'
          ? parsed.lastProtocolUsed
          : null,
      partners: Array.isArray(parsed.partners) ? parsed.partners : [],
    };
  } catch (err) {
    console.warn('[elite3ePartnerStore] Failed to read local partners snapshot:', (err as Error).message);
    return { version: 1, lastSyncedAt: null, lastProtocolUsed: null, partners: [] };
  }
}

export function saveLocalElite3EPartnersSnapshot(snapshot: {
  lastSyncedAt: string | null;
  lastProtocolUsed: 'odata' | 'rest' | 'clients_only' | null;
  partners: Elite3EPartnerRecord[];
}): void {
  ensureStorageDir();
  const payload: StoredPartnersSnapshot = {
    version: 1,
    lastSyncedAt: snapshot.lastSyncedAt,
    lastProtocolUsed: snapshot.lastProtocolUsed,
    partners: snapshot.partners,
  };
  writeEncryptedTextFileAtomic(PARTNERS_FILE, JSON.stringify(payload));
}

export function loadLocalPartnerEaMappingsSnapshot(): PartnerEaMapping[] | null {
  try {
    if (!fs.existsSync(MAPPINGS_FILE)) return null;
    const raw = readEncryptedTextFile(MAPPINGS_FILE);
    const parsed = JSON.parse(raw) as { mappings?: PartnerEaMapping[] } | PartnerEaMapping[];
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.mappings)) return parsed.mappings;
    return null;
  } catch (err) {
    console.warn('[elite3ePartnerStore] Failed to read local mappings snapshot:', (err as Error).message);
    return null;
  }
}

export function saveLocalPartnerEaMappingsSnapshot(mappings: PartnerEaMapping[]): void {
  ensureStorageDir();
  writeEncryptedTextFileAtomic(
    MAPPINGS_FILE,
    JSON.stringify({ version: 1, savedAt: new Date().toISOString(), mappings })
  );
}

// ---------------------------------------------------------------------------
// Merge Timekeepers API + Synced 3E Clients into Unified Partner Records
// ---------------------------------------------------------------------------

export function merge3EPartnersFromSources(params: {
  existing: Elite3EPartnerRecord[];
  apiTimekeepers: IncomingTimekeeperRow[];
  catalogTimekeepers?: ThreeETimekeeperRecord[];
  listingClients: Elite3EListingClientRow[];
  catalogClientPartners?: Array<{ partnerName?: string | null; timekeeperId?: string | null }>;
}): {
  partners: Elite3EPartnerRecord[];
  addedCount: number;
  updatedCount: number;
} {
  const nowIso = new Date().toISOString();
  const byId = new Map<string, Elite3EPartnerRecord>();
  const idByTk = new Map<string, string>();
  const idByName = new Map<string, string>();

  const register = (rec: Elite3EPartnerRecord) => {
    byId.set(rec.id, rec);
    const tk = (rec.timekeeperId ?? '').trim().toLowerCase();
    if (tk) idByTk.set(tk, rec.id);
    const nm = normalizeName(rec.displayName);
    if (nm) idByName.set(nm, rec.id);
  };

  for (const ex of params.existing) {
    register({ ...ex });
  }

  let addedCount = 0;
  let updatedCount = 0;

  const upsertIncoming = (
    incoming: IncomingTimekeeperRow,
    origin: 'timekeeper_api' | 'synced_clients'
  ) => {
    const tkKey = incoming.timekeeperId.trim().toLowerCase();
    const nmKey = normalizeName(incoming.displayName);
    if (!tkKey && !nmKey) return;
    if (nmKey === 'unassigned' || nmKey === 'unknown') return;

    const existingId = (tkKey && idByTk.get(tkKey)) || (nmKey && idByName.get(nmKey)) || '';
    if (existingId) {
      const prev = byId.get(existingId)!;
      const mergedSource: Elite3EPartnerRecord['source'] =
        prev.source === origin || prev.source === 'both' ? prev.source : 'both';
      const cleanIncomingTitle = (incoming.title ?? '').trim();
      const cleanPrevTitle = (prev.title ?? '').trim();
      const nextTitle =
        cleanIncomingTitle && !(cleanIncomingTitle.toLowerCase() === 'lawyer' && cleanPrevTitle && cleanPrevTitle.toLowerCase() !== 'lawyer')
          ? cleanIncomingTitle
          : origin === 'timekeeper_api' && cleanPrevTitle.toLowerCase() === 'lawyer'
          ? null
          : cleanPrevTitle || null;
      const next: Elite3EPartnerRecord = {
        ...prev,
        timekeeperId: prev.timekeeperId || incoming.timekeeperId || null,
        displayName: incoming.displayName || prev.displayName,
        email: prev.manuallyLinked ? prev.email : incoming.email || prev.email || null,
        title: nextTitle,
        officeCode: incoming.officeCode || prev.officeCode || null,
        practiceCode: incoming.practiceCode || prev.practiceCode || null,
        isActive: origin === 'timekeeper_api' ? incoming.isActive ?? prev.isActive : prev.isActive,
        source: mergedSource,
        e3ChangedAt: incoming.e3ChangedAt || prev.e3ChangedAt || null,
        rawJson: incoming.rawJson ? { ...(prev.rawJson ?? {}), ...incoming.rawJson } : prev.rawJson,
        syncedAt: nowIso,
        updatedAt: nowIso,
      };
      register(next);
      updatedCount++;
      return;
    }

    const id = buildPartnerRecordId(incoming.timekeeperId, incoming.displayName);
    const fresh: Elite3EPartnerRecord = {
      id,
      timekeeperId: incoming.timekeeperId || null,
      displayName: incoming.displayName,
      email: incoming.email || null,
      title: incoming.title || null,
      officeCode: incoming.officeCode || null,
      practiceCode: incoming.practiceCode || null,
      isActive: incoming.isActive ?? true,
      source: origin,
      linkedUserId: null,
      linkMethod: 'unlinked',
      manuallyLinked: false,
      e3ChangedAt: incoming.e3ChangedAt || null,
      rawJson: incoming.rawJson ?? {},
      syncedAt: nowIso,
      updatedAt: nowIso,
    };
    register(fresh);
    addedCount++;
  };

  // Process cached catalog timekeepers first so fresh live API timekeepers always take precedence
  for (const ct of params.catalogTimekeepers ?? []) {
    const rawTitle = (ct.title ?? '').trim();
    upsertIncoming(
      {
        timekeeperId: ct.timekeeperId,
        displayName: ct.displayName || ct.timekeeperId,
        title: rawTitle && rawTitle.toLowerCase() !== 'lawyer' ? rawTitle : null,
        officeCode: ct.officeCode || null,
        practiceCode: ct.practiceCode || null,
        isActive: ct.active !== false,
      },
      'timekeeper_api'
    );
  }
  for (const tk of params.apiTimekeepers) {
    upsertIncoming(tk, 'timekeeper_api');
  }
  for (const c of params.listingClients) {
    const pName = (c.partner_name ?? '').trim();
    if (!pName || pName.toLowerCase() === 'unassigned') continue;
    upsertIncoming(
      {
        timekeeperId: '',
        displayName: pName,
        isActive: true,
      },
      'synced_clients'
    );
  }
  for (const cp of params.catalogClientPartners ?? []) {
    const pName = (cp.partnerName ?? '').trim();
    const tkId = (cp.timekeeperId ?? '').trim();
    if ((!pName || pName.toLowerCase() === 'unassigned') && !tkId) continue;
    upsertIncoming(
      {
        timekeeperId: tkId,
        displayName: pName || tkId,
        isActive: true,
      },
      'synced_clients'
    );
  }

  const partners = Array.from(byId.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName)
  );
  return { partners, addedCount, updatedCount };
}

// ---------------------------------------------------------------------------
// Email-Based Auto-Match + responsible_partner RBAC Auto-Assignment
// ---------------------------------------------------------------------------

export function ensureResponsiblePartnerRoleOnUser(user: UserPersona): {
  changed: boolean;
  previousRole: Role;
  skippedDueToOverride: boolean;
} {
  const existingRoles: Role[] =
    Array.isArray(user.roles) && user.roles.length > 0 ? [...user.roles] : [user.role];
  if (existingRoles.includes('responsible_partner') || user.role === 'responsible_partner') {
    return { changed: false, previousRole: user.role, skippedDueToOverride: false };
  }
  if (user.roleManuallyOverridden) {
    return { changed: false, previousRole: user.role, skippedDueToOverride: true };
  }
  const nextRoles: Role[] = [...existingRoles, 'responsible_partner'];
  user.roles = nextRoles;
  return { changed: true, previousRole: user.role, skippedDueToOverride: false };
}

export function promoteMappingsForLinkedPartner(params: {
  mappings: PartnerEaMapping[];
  elite3ePartnerId: string;
  linkedUserId: string;
  actorName: string;
}): PartnerEaMapping[] {
  const nowIso = new Date().toISOString();
  const promoted: PartnerEaMapping[] = [];

  for (const m of params.mappings) {
    if (m.elite3ePartnerId !== params.elite3ePartnerId) continue;
    if (m.partnerUserId === params.linkedUserId) continue;
    // Skip promoting if an active duplicate pair already exists for this user + EA
    if (
      m.status === 'active' &&
      params.mappings.some(
        (other) =>
          other.id !== m.id &&
          other.status === 'active' &&
          other.partnerUserId === params.linkedUserId &&
          other.eaUserId === m.eaUserId
      )
    ) {
      continue;
    }
    // Avoid creating two active primaries for the same linked user
    if (
      m.status === 'active' &&
      m.isPrimary &&
      params.mappings.some(
        (other) =>
          other.id !== m.id &&
          other.status === 'active' &&
          other.partnerUserId === params.linkedUserId &&
          other.isPrimary
      )
    ) {
      m.isPrimary = false;
    }
    m.partnerUserId = params.linkedUserId;
    m.updatedBy = params.actorName;
    m.updatedAt = nowIso;
    promoted.push(m);
  }
  return promoted;
}

const PARTNER_TITLE_FIELD_KEYS = new Set([
  'title',
  'tkprtitle',
  'tkprdatetitle',
  'titledesc',
  'titledescription',
  'timekeepertitle',
  'position',
  'jobtitle',
  'category',
  'tkprcategory',
  'tkprcategorydesc',
  'categorydesc',
  'tkprtype',
  'tkprtypedesc',
  'timekeepertype',
  'rank',
  'designation',
]);

/**
 * Reads explicit Elite 3E Timekeepers.IsPartner indicator from rawJson (case-insensitive).
 * Returns null when no explicit flag is present on the record.
 */
export function isTimekeeperPartnerFlag(raw?: Record<string, unknown> | null): boolean | null {
  if (!raw || typeof raw !== 'object') return null;
  const flagKeys = new Set(['ispartner', 'is_partner', 'partnerflag', 'isequitypartner']);
  for (const [k, v] of Object.entries(raw)) {
    if (!flagKeys.has(k.toLowerCase())) continue;
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    const s = String(v).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'y') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === 'n') return false;
  }
  return null;
}

/**
 * Returns true only when an Elite 3E timekeeper/partner record has IsPartner=true
 * or (when no explicit boolean flag exists) carries a title/category indicating Partner
 * (excluding support roles such as "Assistant to Partner").
 */
export function isPartnerTitleOrCategory(
  partner: Pick<Elite3EPartnerRecord, 'title' | 'rawJson'>
): boolean {
  const explicitFlag = isTimekeeperPartnerFlag(partner.rawJson);
  if (explicitFlag !== null) return explicitFlag;
  const candidates: string[] = [];
  if (typeof partner.title === 'string' && partner.title.trim()) {
    candidates.push(partner.title.trim());
  }
  const raw = partner.rawJson ?? {};
  for (const [key, val] of Object.entries(raw)) {
    if (!PARTNER_TITLE_FIELD_KEYS.has(key.toLowerCase())) continue;
    if (typeof val === 'string' && val.trim()) {
      candidates.push(val.trim());
    }
  }
  if (candidates.length === 0) return false;
  return candidates.some((text) => {
    const lower = text.toLowerCase();
    if (/\b(assistant|ea|secretary|paralegal|coordinator|intern|trainee|clerk)\b/.test(lower)) {
      return false;
    }
    if (/\bpartners?\b/.test(lower)) return true;
    if (/^(ptr|ptnr|part|ptnrship)$/.test(lower)) return true;
    return false;
  });
}

export function summarizeElite3EPartnerTitles(
  partners: Array<Pick<Elite3EPartnerRecord, 'title' | 'rawJson' | 'source'>>
): {
  titleBreakdown: Array<{ label: string; count: number }>;
  detectedRawFields: string[];
} {
  const counts = new Map<string, number>();
  const rawKeySet = new Set<string>();
  for (const p of partners) {
    const raw = p.rawJson ?? {};
    for (const k of Object.keys(raw)) {
      if (k === 'emailSource') continue;
      if (rawKeySet.size < 40) rawKeySet.add(k);
    }
    let label = (p.title ?? '').trim();
    if (!label) {
      for (const [k, v] of Object.entries(raw)) {
        if (PARTNER_TITLE_FIELD_KEYS.has(k.toLowerCase()) && typeof v === 'string' && v.trim()) {
          label = v.trim();
          break;
        }
      }
    }
    const key = label || '(blank)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const titleBreakdown = Array.from(counts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  return {
    titleBreakdown,
    detectedRawFields: Array.from(rawKeySet).sort(),
  };
}

export function matchPartnersToUsersByEmail(params: {
  partners: Elite3EPartnerRecord[];
  users: UserPersona[];
  mappings: PartnerEaMapping[];
  actorName: string;
}): {
  matchedPartners: Elite3EPartnerRecord[];
  roleAssignedUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord; previousRole: Role }>;
  skippedOverrideUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord }>;
  skippedNonPartnerUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord }>;
  promotedMappings: PartnerEaMapping[];
} {
  const userByEmail = new Map<string, UserPersona>();
  for (const u of params.users) {
    const em = normalizeEmail(u.email);
    if (em && !userByEmail.has(em)) {
      userByEmail.set(em, u);
    }
  }

  const nowIso = new Date().toISOString();
  const matchedPartners: Elite3EPartnerRecord[] = [];
  const roleAssignedUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord; previousRole: Role }> = [];
  const skippedOverrideUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord }> = [];
  const skippedNonPartnerUsers: Array<{ user: UserPersona; partner: Elite3EPartnerRecord }> = [];
  const promotedMappings: PartnerEaMapping[] = [];

  for (const p of params.partners) {
    if (p.manuallyLinked && p.linkedUserId) {
      // Preserve manual admin link and ensure any unlinked mappings carry over
      const moved = promoteMappingsForLinkedPartner({
        mappings: params.mappings,
        elite3ePartnerId: p.id,
        linkedUserId: p.linkedUserId,
        actorName: params.actorName,
      });
      promotedMappings.push(...moved);
      continue;
    }

    const emailKey = normalizeEmail(p.email);
    if (!emailKey) continue;
    const matchedUser = userByEmail.get(emailKey);
    if (!matchedUser) continue;

    const wasLinkedToSame = p.linkedUserId === matchedUser.id && p.linkMethod === 'auto_email';
    p.linkedUserId = matchedUser.id;
    p.linkMethod = 'auto_email';
    p.updatedAt = nowIso;
    if (!wasLinkedToSame) matchedPartners.push(p);

    if (isPartnerTitleOrCategory(p)) {
      const roleRes = ensureResponsiblePartnerRoleOnUser(matchedUser);
      if (roleRes.changed) {
        roleAssignedUsers.push({
          user: matchedUser,
          partner: p,
          previousRole: roleRes.previousRole,
        });
      } else if (roleRes.skippedDueToOverride) {
        skippedOverrideUsers.push({ user: matchedUser, partner: p });
      }
    } else {
      skippedNonPartnerUsers.push({ user: matchedUser, partner: p });
    }

    const moved = promoteMappingsForLinkedPartner({
      mappings: params.mappings,
      elite3ePartnerId: p.id,
      linkedUserId: matchedUser.id,
      actorName: params.actorName,
    });
    promotedMappings.push(...moved);
  }

  return {
    matchedPartners,
    roleAssignedUsers,
    skippedOverrideUsers,
    skippedNonPartnerUsers,
    promotedMappings,
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL Persistence (Parameterized Queries)
// ---------------------------------------------------------------------------

async function ensureElite3EPartnersTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.elite3e_partners (
      id TEXT PRIMARY KEY,
      timekeeper_id TEXT,
      display_name TEXT NOT NULL,
      email TEXT,
      title TEXT,
      office_code TEXT,
      practice_code TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      source TEXT NOT NULL DEFAULT 'timekeeper_api',
      linked_user_id TEXT REFERENCES public.users(id),
      link_method TEXT NOT NULL DEFAULT 'unlinked',
      manually_linked BOOLEAN NOT NULL DEFAULT FALSE,
      e3_changed_at TIMESTAMPTZ,
      raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
    );
  `);
}

function mapPartnerDbRow(r: Record<string, unknown>): Elite3EPartnerRecord {
  const sourceRaw = String(r.source ?? 'timekeeper_api');
  const source: Elite3EPartnerRecord['source'] =
    sourceRaw === 'synced_clients' || sourceRaw === 'both' ? sourceRaw : 'timekeeper_api';
  const methodRaw = String(r.link_method ?? 'unlinked');
  const linkMethod: Elite3EPartnerRecord['linkMethod'] =
    methodRaw === 'auto_email' || methodRaw === 'manual_admin' ? methodRaw : 'unlinked';
  return {
    id: String(r.id),
    timekeeperId: r.timekeeper_id ? String(r.timekeeper_id) : null,
    displayName: String(r.display_name ?? ''),
    email: r.email ? String(r.email) : null,
    title: r.title ? String(r.title) : null,
    officeCode: r.office_code ? String(r.office_code) : null,
    practiceCode: r.practice_code ? String(r.practice_code) : null,
    isActive: r.is_active !== false,
    source,
    linkedUserId: r.linked_user_id ? String(r.linked_user_id) : null,
    linkMethod,
    manuallyLinked: Boolean(r.manually_linked),
    e3ChangedAt: r.e3_changed_at ? new Date(String(r.e3_changed_at)).toISOString() : null,
    rawJson: r.raw_json && typeof r.raw_json === 'object' ? (r.raw_json as Record<string, unknown>) : {},
    syncedAt: r.synced_at ? new Date(String(r.synced_at)).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : undefined,
  };
}

export async function loadElite3EPartnersDb(pool: Pool): Promise<Elite3EPartnerRecord[]> {
  await ensureElite3EPartnersTable(pool);
  const res = await pool.query(`SELECT * FROM public.elite3e_partners ORDER BY display_name ASC`);
  return (res.rows as Array<Record<string, unknown>>).map(mapPartnerDbRow);
}

export async function upsertElite3EPartnerDb(pool: Pool, p: Elite3EPartnerRecord): Promise<void> {
  await ensureElite3EPartnersTable(pool);
  await pool.query(
    `INSERT INTO public.elite3e_partners (
       id, timekeeper_id, display_name, email, title, office_code, practice_code,
       is_active, source, linked_user_id, link_method, manually_linked,
       e3_changed_at, raw_json, synced_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz,$14::jsonb,$15::timestamptz, timezone('utc', now()))
     ON CONFLICT (id) DO UPDATE SET
       timekeeper_id = EXCLUDED.timekeeper_id,
       display_name = EXCLUDED.display_name,
       email = EXCLUDED.email,
       title = EXCLUDED.title,
       office_code = EXCLUDED.office_code,
       practice_code = EXCLUDED.practice_code,
       is_active = EXCLUDED.is_active,
       source = EXCLUDED.source,
       linked_user_id = EXCLUDED.linked_user_id,
       link_method = EXCLUDED.link_method,
       manually_linked = EXCLUDED.manually_linked,
       e3_changed_at = EXCLUDED.e3_changed_at,
       raw_json = EXCLUDED.raw_json,
       synced_at = EXCLUDED.synced_at,
       updated_at = timezone('utc', now())`,
    [
      p.id,
      p.timekeeperId ?? null,
      p.displayName,
      p.email ?? null,
      p.title ?? null,
      p.officeCode ?? null,
      p.practiceCode ?? null,
      p.isActive,
      p.source,
      p.linkedUserId ?? null,
      p.linkMethod,
      p.manuallyLinked,
      p.e3ChangedAt ?? null,
      JSON.stringify(p.rawJson ?? {}),
      p.syncedAt,
    ]
  );
}

export async function saveElite3EPartnersDb(
  pool: Pool | null | undefined,
  partners: Elite3EPartnerRecord[]
): Promise<boolean> {
  if (!pool) return false;
  try {
    await ensureElite3EPartnersTable(pool);
    const BATCH = 100;
    for (let i = 0; i < partners.length; i += BATCH) {
      const slice = partners.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((p, idx) => {
        const b = idx * 15;
        values.push(
          p.id,
          p.timekeeperId ?? null,
          p.displayName,
          p.email ?? null,
          p.title ?? null,
          p.officeCode ?? null,
          p.practiceCode ?? null,
          p.isActive,
          p.source,
          p.linkedUserId ?? null,
          p.linkMethod,
          p.manuallyLinked,
          p.e3ChangedAt ?? null,
          JSON.stringify(p.rawJson ?? {}),
          p.syncedAt
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13}::timestamptz,$${b + 14}::jsonb,$${b + 15}::timestamptz,timezone('utc', now()))`;
      });
      await pool.query(
        `INSERT INTO public.elite3e_partners (
           id, timekeeper_id, display_name, email, title, office_code, practice_code,
           is_active, source, linked_user_id, link_method, manually_linked,
           e3_changed_at, raw_json, synced_at, updated_at
         ) VALUES ${tuples.join(',')}
         ON CONFLICT (id) DO UPDATE SET
           timekeeper_id = EXCLUDED.timekeeper_id,
           display_name = EXCLUDED.display_name,
           email = EXCLUDED.email,
           title = EXCLUDED.title,
           office_code = EXCLUDED.office_code,
           practice_code = EXCLUDED.practice_code,
           is_active = EXCLUDED.is_active,
           source = EXCLUDED.source,
           linked_user_id = EXCLUDED.linked_user_id,
           link_method = EXCLUDED.link_method,
           manually_linked = EXCLUDED.manually_linked,
           e3_changed_at = EXCLUDED.e3_changed_at,
           raw_json = EXCLUDED.raw_json,
           synced_at = EXCLUDED.synced_at,
           updated_at = timezone('utc', now())`,
        values
      );
    }
    return true;
  } catch (err) {
    console.warn('[elite3ePartnerStore] Failed to save elite3e_partners to PostgreSQL:', (err as Error).message);
    return false;
  }
}
