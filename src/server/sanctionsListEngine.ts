import crypto from 'crypto';
import dns from 'dns/promises';
import { XMLParser } from 'fast-xml-parser';
import fs from 'fs';
import https from 'https';
import net from 'net';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { getDocumentProxy } from 'unpdf';
import * as XLSX from 'xlsx';
import type {
  ComplianceSettings,
  SanctionsFeedUrlField,
  SanctionsFeedUrlKey,
  SanctionsListKey,
  SanctionsOverviewPayload,
  SanctionsSearchHit,
  SanctionsSourceSummary,
  SanctionsSyncRunRecord,
  ScreeningExecutionMode,
} from '../types/domain.ts';
import { getActiveDbPool } from './db.ts';

export const UN_CONSOLIDATED_XML_URL =
  'https://scsanctions.un.org/resources/xml/en/consolidated.xml';
export const UAE_EOCN_PDF_URL =
  'https://www.uaeiec.gov.ae/API/Upload/DownloadFile?FileID=b60dd6ac-8ac3-4d0b-806a-377a571130e7';
export const UAE_EOCN_PORTAL_URL = 'https://www.uaeiec.gov.ae/en-us/un-page';
export const OFAC_SDN_CSV_URL =
  'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.CSV';
export const OFAC_ALT_CSV_URL =
  'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/ALT.CSV';
export const OFAC_ADD_CSV_URL =
  'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/ADD.CSV';
export const OFAC_INFO_URL =
  'https://ofac.treasury.gov/specially-designated-nationals-and-blocked-persons-list-sdn-human-readable-lists';

const SNAPSHOT_PATH = path.join(
  resolvePrivateStorageRoot(),
  'sanctions-lists-snapshot.json'
);
const OFAC_SNAPSHOT_PATH = path.join(
  resolvePrivateStorageRoot(),
  'ofac-sdn-snapshot.json'
);
const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase',
  'migrations',
  '0013_sanctions_lists_rls.sql'
);
const MIGRATION_OFAC_PATH = path.resolve(
  process.cwd(),
  'supabase',
  'migrations',
  '0014_ofac_sdn_source.sql'
);

interface StoredSanctionsEntry {
  id: string;
  source: SanctionsListKey;
  externalId: string;
  entityType: 'individual' | 'entity';
  primaryNameEn: string;
  primaryNameAr?: string;
  referenceNumber?: string;
  listType?: string;
  listedOn?: string;
  nationality?: string;
  dobOrIncorporation?: string;
  idNumbers: string[];
  addresses?: string[];
  aliases: Array<{ name: string; normalized: string; script: 'latin' | 'arabic'; quality?: string }>;
  contentHash: string;
  isActive: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  delistedAt?: string;
}

interface ParsedSanctionsCandidate {
  externalId: string;
  entityType: 'individual' | 'entity';
  primaryNameEn: string;
  primaryNameAr?: string;
  referenceNumber?: string;
  listType?: string;
  listedOn?: string;
  nationality?: string;
  dobOrIncorporation?: string;
  idNumbers: string[];
  addresses?: string[];
  aliases: Array<{ name: string; script: 'latin' | 'arabic'; quality?: string }>;
}

interface SanctionsSnapshotState {
  entries: StoredSanctionsEntry[];
  runs: SanctionsSyncRunRecord[];
}

const entriesById = new Map<string, StoredSanctionsEntry>();
let syncRuns: SanctionsSyncRunRecord[] = [];
let schemaEnsured = false;
let dbHydrated = false;
let snapshotLoaded = false;

function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export function normalizeSanctionsName(input: string): string {
  if (!input) return '';
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip Latin diacritics
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // strip Arabic tashkeel & tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDocNumber(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function cleanStr(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'object') return '';
  return String(val).replace(/\s+/g, ' ').trim();
}

function parseSourceKey(val: unknown): SanctionsListKey {
  if (val === 'uae_local') return 'uae_local';
  if (val === 'ofac_sdn') return 'ofac_sdn';
  return 'un_consolidated';
}

function ensureLocalSnapshotLoaded(): void {
  if (snapshotLoaded) return;
  snapshotLoaded = true;
  try {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      const raw = readEncryptedTextFile(SNAPSHOT_PATH);
      const parsed = JSON.parse(raw) as Partial<SanctionsSnapshotState>;
      if (Array.isArray(parsed.entries)) {
        for (const e of parsed.entries) {
          if (e && typeof e.id === 'string') {
            entriesById.set(e.id, e);
          }
        }
      }
      if (Array.isArray(parsed.runs)) {
        syncRuns = parsed.runs.slice(0, 80);
      }
    }
    if (fs.existsSync(OFAC_SNAPSHOT_PATH)) {
      const rawOfac = readEncryptedTextFile(OFAC_SNAPSHOT_PATH);
      const parsedOfac = JSON.parse(rawOfac) as StoredSanctionsEntry[];
      if (Array.isArray(parsedOfac)) {
        for (const e of parsedOfac) {
          if (e && typeof e.id === 'string') {
            entriesById.set(e.id, e);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[Sanctions] Failed to load local snapshot:', redactAllSecrets((err as Error).message));
  }
}

function saveLocalSnapshot(touchedSource?: SanctionsListKey): void {
  try {
    const coreEntries = [...entriesById.values()].filter((e) => e.source !== 'ofac_sdn');
    const payload: SanctionsSnapshotState = {
      entries: coreEntries,
      runs: syncRuns.slice(0, 80),
    };
    writeEncryptedTextFileAtomic(SNAPSHOT_PATH, JSON.stringify(payload));
    // Only rewrite the larger OFAC snapshot when OFAC itself changed
    if (!touchedSource || touchedSource === 'ofac_sdn') {
      const ofacEntries = [...entriesById.values()].filter((e) => e.source === 'ofac_sdn');
      if (ofacEntries.length > 0) {
        writeEncryptedTextFileAtomic(OFAC_SNAPSHOT_PATH, JSON.stringify(ofacEntries));
      }
    }
  } catch (err) {
    console.warn('[Sanctions] Failed to save local snapshot:', redactAllSecrets((err as Error).message));
  }
}

async function ensureSanctionsTables(pool: Pool): Promise<boolean> {
  if (schemaEnsured) return true;
  try {
    const check = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.sanctions_entries') IS NOT NULL AS exists`
    );
    if (!check.rows[0]?.exists && fs.existsSync(MIGRATION_PATH)) {
      const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
      await pool.query(sql);
      console.info('[DB] Applied 0013_sanctions_lists_rls.sql.');
    }
    // Ensure OFAC migration (0014) is also applied idempotently
    const addrCheck = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'sanctions_entries' AND column_name = 'addresses'
       ) AS exists`
    );
    if (!addrCheck.rows[0]?.exists && fs.existsSync(MIGRATION_OFAC_PATH)) {
      const sql14 = fs.readFileSync(MIGRATION_OFAC_PATH, 'utf8');
      await pool.query(sql14);
      console.info('[DB] Applied 0014_ofac_sdn_source.sql.');
    }
    schemaEnsured = true;
    return true;
  } catch (err) {
    console.warn('[Sanctions DB] Schema check failed (using local snapshot fallback):', (err as Error).message);
    return false;
  }
}

export async function hydrateSanctionsFromDb(): Promise<void> {
  ensureLocalSnapshotLoaded();
  const pool = getActiveDbPool();
  if (!pool || dbHydrated) return;
  const ready = await ensureSanctionsTables(pool);
  if (!ready) return;
  try {
    const [entriesRes, aliasesRes, runsRes] = await Promise.all([
      pool.query<Record<string, unknown>>(
        `SELECT id, source, external_id, entity_type, primary_name_en, primary_name_ar,
                reference_number, list_type, listed_on, nationality, dob_or_incorporation,
                id_numbers, addresses, is_active, first_seen_at, last_seen_at, delisted_at
           FROM public.sanctions_entries`
      ),
      pool.query<Record<string, unknown>>(
        `SELECT entry_id, alias_name, alias_name_normalized, script, quality
           FROM public.sanctions_aliases`
      ),
      pool.query<Record<string, unknown>>(
        `SELECT id, source, source_url, file_name, sha256_hash, status,
                added_count, updated_count, removed_count, active_total,
                error_message, trigger_mode, triggered_by, started_at, completed_at
           FROM public.sanctions_sync_runs
          ORDER BY completed_at DESC
          LIMIT 60`
      ),
    ]);

    const aliasMap = new Map<string, StoredSanctionsEntry['aliases']>();
    for (const a of aliasesRes.rows) {
      const entryId = String(a.entry_id);
      const list = aliasMap.get(entryId) ?? [];
      list.push({
        name: String(a.alias_name ?? ''),
        normalized: String(a.alias_name_normalized ?? ''),
        script: a.script === 'arabic' ? 'arabic' : 'latin',
        quality: a.quality ? String(a.quality) : undefined,
      });
      aliasMap.set(entryId, list);
    }

    if (entriesRes.rows.length > 0) {
      entriesById.clear();
      for (const r of entriesRes.rows) {
        const id = String(r.id);
        const primaryNameEn = String(r.primary_name_en ?? '');
        const primaryNameAr = r.primary_name_ar ? String(r.primary_name_ar) : undefined;
        const entry: StoredSanctionsEntry = {
          id,
          source: parseSourceKey(r.source),
          externalId: String(r.external_id ?? ''),
          entityType: r.entity_type === 'entity' ? 'entity' : 'individual',
          primaryNameEn,
          primaryNameAr,
          referenceNumber: r.reference_number ? String(r.reference_number) : undefined,
          listType: r.list_type ? String(r.list_type) : undefined,
          listedOn: r.listed_on ? String(r.listed_on) : undefined,
          nationality: r.nationality ? String(r.nationality) : undefined,
          dobOrIncorporation: r.dob_or_incorporation ? String(r.dob_or_incorporation) : undefined,
          idNumbers: Array.isArray(r.id_numbers) ? r.id_numbers.map((x) => String(x)) : [],
          addresses: Array.isArray(r.addresses) ? r.addresses.map((x) => String(x)) : [],
          aliases: aliasMap.get(id) ?? [],
          contentHash: '',
          isActive: Boolean(r.is_active),
          firstSeenAt: r.first_seen_at instanceof Date ? r.first_seen_at.toISOString() : String(r.first_seen_at ?? ''),
          lastSeenAt: r.last_seen_at instanceof Date ? r.last_seen_at.toISOString() : String(r.last_seen_at ?? ''),
          delistedAt: r.delisted_at instanceof Date ? r.delisted_at.toISOString() : r.delisted_at ? String(r.delisted_at) : undefined,
        };
        entry.contentHash = computeEntryHash({
          externalId: entry.externalId,
          entityType: entry.entityType,
          primaryNameEn: entry.primaryNameEn,
          primaryNameAr: entry.primaryNameAr,
          referenceNumber: entry.referenceNumber,
          listType: entry.listType,
          listedOn: entry.listedOn,
          nationality: entry.nationality,
          dobOrIncorporation: entry.dobOrIncorporation,
          idNumbers: entry.idNumbers,
          addresses: entry.addresses,
          aliases: entry.aliases.map((al) => ({ name: al.name, script: al.script, quality: al.quality })),
        });
        entriesById.set(id, entry);
      }
    }

    if (runsRes.rows.length > 0) {
      syncRuns = runsRes.rows.map((r) => ({
        id: String(r.id),
        source: parseSourceKey(r.source),
        sourceUrl: r.source_url ? String(r.source_url) : undefined,
        fileName: r.file_name ? String(r.file_name) : undefined,
        sha256Hash: r.sha256_hash ? String(r.sha256_hash) : undefined,
        status: r.status === 'failed' ? 'failed' : r.status === 'no_change' ? 'no_change' : 'success',
        addedCount: Number(r.added_count ?? 0),
        updatedCount: Number(r.updated_count ?? 0),
        removedCount: Number(r.removed_count ?? 0),
        activeTotal: Number(r.active_total ?? 0),
        errorMessage: r.error_message ? String(r.error_message) : undefined,
        triggerMode: r.trigger_mode === 'nightly' ? 'nightly' : r.trigger_mode === 'upload' ? 'upload' : 'manual',
        triggeredBy: String(r.triggered_by ?? 'System'),
        startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at ?? ''),
        completedAt: r.completed_at instanceof Date ? r.completed_at.toISOString() : String(r.completed_at ?? ''),
      }));
    }

    dbHydrated = true;
    saveLocalSnapshot();
  } catch (err) {
    console.warn('[Sanctions DB] Hydration skipped:', (err as Error).message);
  }
}

function computeEntryHash(c: ParsedSanctionsCandidate): string {
  const sig = JSON.stringify({
    e: c.entityType,
    n: c.primaryNameEn,
    a: c.primaryNameAr ?? '',
    r: c.referenceNumber ?? '',
    l: c.listType ?? '',
    d: c.listedOn ?? '',
    nat: c.nationality ?? '',
    dob: c.dobOrIncorporation ?? '',
    ids: [...c.idNumbers].sort(),
    al: c.aliases.map((x) => x.name).sort(),
  });
  return crypto.createHash('sha256').update(sig).digest('hex').slice(0, 24);
}

function buildUniqueAliases(
  primaryEn: string,
  primaryAr: string | undefined,
  extra: Array<{ name: string; script?: 'latin' | 'arabic'; quality?: string }>
): StoredSanctionsEntry['aliases'] {
  const seen = new Set<string>();
  const out: StoredSanctionsEntry['aliases'] = [];
  const push = (rawName: string, scriptHint?: 'latin' | 'arabic', quality?: string) => {
    const trimmed = rawName.replace(/\s+/g, ' ').trim();
    if (trimmed.length < 2) return;
    const normalized = normalizeSanctionsName(trimmed);
    if (!normalized || normalized.length < 2) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push({
      name: trimmed.slice(0, 220),
      normalized: normalized.slice(0, 220),
      script: scriptHint ?? (hasArabicScript(trimmed) ? 'arabic' : 'latin'),
      quality,
    });
  };
  if (primaryEn) push(primaryEn, hasArabicScript(primaryEn) ? 'arabic' : 'latin', 'primary');
  if (primaryAr) push(primaryAr, hasArabicScript(primaryAr) ? 'arabic' : 'latin', 'primary_script');
  for (const x of extra) push(x.name, x.script, x.quality);
  return out;
}

export function parseUnConsolidatedXml(xmlText: string): ParsedSanctionsCandidate[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
    isArray: (tagName) =>
      [
        'INDIVIDUAL',
        'ENTITY',
        'INDIVIDUAL_ALIAS',
        'ENTITY_ALIAS',
        'INDIVIDUAL_DATE_OF_BIRTH',
        'INDIVIDUAL_DOCUMENT',
        'VALUE',
      ].includes(tagName),
  });
  const doc = parser.parse(xmlText) as Record<string, unknown>;
  const root = (doc?.CONSOLIDATED_LIST ?? doc) as Record<string, unknown>;
  const individualsNode = (root?.INDIVIDUALS ?? {}) as Record<string, unknown>;
  const entitiesNode = (root?.ENTITIES ?? {}) as Record<string, unknown>;

  const out: ParsedSanctionsCandidate[] = [];

  for (const ind of asArray(individualsNode?.INDIVIDUAL as Array<Record<string, unknown>>)) {
    const extId = cleanStr(ind.DATAID || ind.REFERENCE_NUMBER);
    if (!extId) continue;
    const nameParts = [
      cleanStr(ind.FIRST_NAME),
      cleanStr(ind.SECOND_NAME),
      cleanStr(ind.THIRD_NAME),
      cleanStr(ind.FOURTH_NAME),
    ].filter(Boolean);
    const primaryNameEn = nameParts.join(' ');
    if (!primaryNameEn) continue;

    const origScript = cleanStr(ind.NAME_ORIGINAL_SCRIPT);
    const natNode = ind.NATIONALITY as { VALUE?: unknown } | undefined;
    const nationality = asArray(natNode?.VALUE).map(cleanStr).filter(Boolean).join(', ') || undefined;

    const dobList = asArray(ind.INDIVIDUAL_DATE_OF_BIRTH as Array<Record<string, unknown>>);
    const dob = dobList
      .map((d) => cleanStr(d.DATE || d.YEAR))
      .filter(Boolean)
      .slice(0, 2)
      .join(' / ') || undefined;

    const idNumbers = asArray(ind.INDIVIDUAL_DOCUMENT as Array<Record<string, unknown>>)
      .map((docItem) => {
        const num = cleanStr(docItem.NUMBER);
        const type = cleanStr(docItem.TYPE_OF_DOCUMENT);
        return num ? (type ? `${type}: ${num}` : num) : '';
      })
      .filter(Boolean);

    const aliases = asArray(ind.INDIVIDUAL_ALIAS as Array<Record<string, unknown>>)
      .map((al) => ({
        name: cleanStr(al.ALIAS_NAME),
        script: (hasArabicScript(cleanStr(al.ALIAS_NAME)) ? 'arabic' : 'latin') as 'latin' | 'arabic',
        quality: cleanStr(al.QUALITY) || undefined,
      }))
      .filter((al) => al.name.length >= 2);

    out.push({
      externalId: extId,
      entityType: 'individual',
      primaryNameEn,
      primaryNameAr: origScript && origScript !== primaryNameEn ? origScript : undefined,
      referenceNumber: cleanStr(ind.REFERENCE_NUMBER) || undefined,
      listType: cleanStr(ind.UN_LIST_TYPE) || 'UN Consolidated',
      listedOn: cleanStr(ind.LISTED_ON) || undefined,
      nationality,
      dobOrIncorporation: dob,
      idNumbers,
      aliases,
    });
  }

  for (const ent of asArray(entitiesNode?.ENTITY as Array<Record<string, unknown>>)) {
    const extId = cleanStr(ent.DATAID || ent.REFERENCE_NUMBER);
    if (!extId) continue;
    const primaryNameEn = cleanStr(ent.FIRST_NAME);
    if (!primaryNameEn) continue;
    const origScript = cleanStr(ent.NAME_ORIGINAL_SCRIPT);
    const aliases = asArray(ent.ENTITY_ALIAS as Array<Record<string, unknown>>)
      .map((al) => ({
        name: cleanStr(al.ALIAS_NAME),
        script: (hasArabicScript(cleanStr(al.ALIAS_NAME)) ? 'arabic' : 'latin') as 'latin' | 'arabic',
        quality: cleanStr(al.QUALITY) || undefined,
      }))
      .filter((al) => al.name.length >= 2);

    out.push({
      externalId: extId,
      entityType: 'entity',
      primaryNameEn,
      primaryNameAr: origScript && origScript !== primaryNameEn ? origScript : undefined,
      referenceNumber: cleanStr(ent.REFERENCE_NUMBER) || undefined,
      listType: cleanStr(ent.UN_LIST_TYPE) || 'UN Consolidated',
      listedOn: cleanStr(ent.LISTED_ON) || undefined,
      idNumbers: [],
      aliases,
    });
  }

  return out;
}

function findColumn(row: Record<string, unknown>, patterns: RegExp[]): string {
  for (const [key, val] of Object.entries(row)) {
    const normKey = key.trim().toLowerCase();
    if (patterns.some((rx) => rx.test(normKey))) {
      const s = cleanStr(val);
      if (s) return s;
    }
  }
  return '';
}

function parseRowsToCandidates(
  rows: Array<Record<string, unknown>>,
  source: SanctionsListKey
): ParsedSanctionsCandidate[] {
  const out: ParsedSanctionsCandidate[] = [];
  rows.forEach((row, idx) => {
    const nameEn = findColumn(row, [
      /english.*name/,
      /name.*en/,
      /full.*name/,
      /^name$/,
      /primary.*name/,
      /entity.*name/,
    ]);
    const nameAr = findColumn(row, [
      /arabic.*name/,
      /name.*ar/,
      /original.*script/,
      /الاسم/,
    ]);
    const primary = nameEn || nameAr;
    if (!primary || primary.length < 2) return;

    const rawType = findColumn(row, [/type/, /category/, /النوع/]).toLowerCase();
    const entityType: 'individual' | 'entity' =
      rawType.includes('ent') || rawType.includes('org') || rawType.includes('comp') || rawType.includes('group') || rawType.includes('كيان')
        ? 'entity'
        : 'individual';

    const refNo = findColumn(row, [/ref/, /decision/, /resolution/, /cabinet/, /قرار/, /مرجع/]);
    const rawExtId =
      findColumn(row, [/^id$/, /serial/, /dataid/, /number.*list/, /no\.?$/, /الرقم/]) ||
      `${refNo || 'row'}-${crypto.createHash('sha1').update(`${source}:${primary}:${idx}`).digest('hex').slice(0, 10)}`;

    const aliasRaw = findColumn(row, [/alias/, /aka/, /also known/, /أسماء أخرى/, /لقب/]);
    const aliases = aliasRaw
      ? aliasRaw
          .split(/[;\n|/]+/)
          .map((x) => x.trim())
          .filter((x) => x.length >= 2)
          .map((name) => ({
            name,
            script: (hasArabicScript(name) ? 'arabic' : 'latin') as 'latin' | 'arabic',
            quality: 'aka',
          }))
      : [];

    const docRaw = findColumn(row, [/passport/, /emirates id/, /national id/, /license/, /licence/, /document/, /جواز/, /هوية/]);
    const idNumbers = docRaw
      ? docRaw.split(/[;\n,]+/).map((s) => s.trim()).filter(Boolean)
      : [];

    out.push({
      externalId: rawExtId.slice(0, 120),
      entityType,
      primaryNameEn: primary,
      primaryNameAr: nameAr && nameAr !== primary ? nameAr : undefined,
      referenceNumber: refNo || undefined,
      listType: source === 'uae_local' ? 'UAE EOCN Local List' : 'UN Consolidated',
      listedOn: findColumn(row, [/listed/, /date.*design/, /issue/, /تاريخ الإدراج/]) || undefined,
      nationality: findColumn(row, [/nationality/, /country/, /citizenship/, /الجنسية/]) || undefined,
      dobOrIncorporation: findColumn(row, [/dob/, /birth/, /incorporat/, /تاريخ الميلاد/]) || undefined,
      idNumbers,
      aliases,
    });
  });
  return out;
}

function extractCabinetRef(text: string): string | undefined {
  const m = text.match(/\(?\s*(\d{1,4})\s*\)?\s*لسنة\s*(\d{4})/);
  if (m) return `Cabinet Res. ${m[1]}/${m[2]}`;
  return undefined;
}

function isPlaceholderDash(s: string): boolean {
  const t = s.trim();
  return !t || /^[-–-]+$/.test(t);
}

/**
 * Fixes common visual-order Arabic ligature inversions emitted by PDF text extractors
 * (e.g. اإل -> الإ, األ -> الأ, امل -> الم for known prefixes, السالم -> السلام, اليت -> لايت).
 */
export function fixArabicPdfLigatures(input: string): string {
  if (!input || !hasArabicScript(input)) return input;
  return input
    .replace(/\u200f|\u200e/g, '')
    .replace(/\u0627\u0625\u0644/g, '\u0627\u0644\u0625') // اإل -> الإ
    .replace(/\u0627\u0623\u0644/g, '\u0627\u0644\u0623') // األ -> الأ
    .replace(/\u0627\u0622\u0644/g, '\u0627\u0644\u0622') // اآل -> الآ
    .replace(/\u0627\u0627\u0644/g, '\u0627\u0644\u0627') // اال -> الا
    .replace(/اإلصالح/g, 'الإصلاح')
    .replace(/الإصالح/g, 'الإصلاح')
    .replace(/اإلسالمية/g, 'الإسلامية')
    .replace(/الإسالمية/g, 'الإسلامية')
    .replace(/السالم/g, 'السلام')
    .replace(/الال/g, 'لا')
    .replace(/اليت(?=\s|$)/g, 'لايت')
    .replace(/املسلمين/g, 'المسلمين')
    .replace(/امللك/g, 'الملك')
    .replace(/املجاهدين/g, 'المجاهدين')
    .replace(/املقدس/g, 'المقدس')
    .replace(/املرفوعة/g, 'المرفوعة')
    .replace(/املبخ/g, 'المبخ')
    .replace(/املدينة/g, 'المدينة')
    .replace(/امليالد/g, 'الميلاد')
    .replace(/املقر/g, 'المقر')
    .replace(/االسم/g, 'الاسم')
    .replace(/اإلدراج/g, 'الإدراج')
    .replace(/االنتهاء/g, 'الانتهاء')
    .replace(/الالتينية/g, 'اللاتينية')
    .replace(/الدر اسات/g, 'الدراسات')
    .replace(/الخبر اء/g, 'الخبراء')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLebaneseAndDocIds(text: string): string[] {
  const results: string[] = [];
  const norm = fixArabicPdfLigatures(text).replace(/\s+/g, ' ').trim();
  const patterns: Array<{ label: string; re: RegExp }> = [
    { label: 'Passport', re: /رقم\s*جواز\s*السفر[^:]*:\s*([A-Z0-9-]{4,20})/gi },
    { label: 'National ID', re: /رقم\s*الهوية[^:]*:\s*([A-Z0-9-]{4,24})/gi },
    { label: 'Unified ID', re: /الرقم\s*الموحد[^:]*:\s*([A-Z0-9-]{4,24})/gi },
    { label: 'IMO', re: /\b(IMO\s*\d{6,8})\b/gi },
  ];
  for (const p of patterns) {
    let m: RegExpExecArray | null;
    while ((m = p.re.exec(norm)) !== null) {
      const val = p.label === 'IMO' ? m[1].replace(/\s+/g, ' ').trim() : `${p.label}: ${m[1].trim()}`;
      if (!results.includes(val)) results.push(val);
    }
  }
  return results;
}

export interface ParsedUaePdfResult {
  active: ParsedSanctionsCandidate[];
  delisted: ParsedSanctionsCandidate[];
}

/**
 * Parses the official UAE EOCN Local Terrorist List PDF (Individuals, Organizations, Entities,
 * plus Delisted Individuals & Delisted Entities). Anchors rows by serial number midpoints so
 * multi-line wrapped names, Lebanese IDs/passports, and IMO numbers stay attached to the right row.
 */
export async function parseUaeEocnPdfDetailed(buffer: Buffer): Promise<ParsedUaePdfResult> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const active: ParsedSanctionsCandidate[] = [];
  const delisted: ParsedSanctionsCandidate[] = [];
  let currentSection: 'individual' | 'organization' | 'entity' = 'individual';

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const rawItems: Array<{ str: string; x: number; y: number }> = [];
    for (const it of tc.items) {
      if (it && typeof it === 'object' && 'str' in it && 'transform' in it && typeof it.str === 'string') {
        const cleaned = it.str.replace(/\u200f|\u200e/g, '').trim();
        if (cleaned.length > 0) {
          const tf = it.transform as number[];
          rawItems.push({ str: cleaned, x: tf[4] ?? 0, y: tf[5] ?? 0 });
        }
      }
    }

    const pageText = fixArabicPdfLigatures(rawItems.map((i) => i.str).join(' '));
    const isDelistedPage =
      pageText.includes('رفع الإدراج') ||
      pageText.includes('المرفوعة');

    if (pageText.includes('تنظيم إرهابي')) currentSection = 'organization';
    else if (pageText.includes('كيان إرهابي')) currentSection = 'entity';
    else if (pageText.includes('شخص إرهابي')) currentSection = 'individual';

    // Anchor rows strictly on serial numbers (# column on far right x >= 1135)
    const anchors = rawItems
      .filter((it) => it.x >= 1135 && /^\d{1,4}$/.test(it.str))
      .sort((a, b) => b.y - a.y);

    if (anchors.length === 0) continue;

    for (let i = 0; i < anchors.length; i++) {
      const anchor = anchors[i];
      const serial = anchor.str;
      const upperBound = i === 0 ? anchor.y + 16 : (anchors[i - 1].y + anchor.y) / 2;
      const lowerBound = i === anchors.length - 1 ? anchor.y - 24 : (anchor.y + anchors[i + 1].y) / 2;

      const rowItems = rawItems.filter((it) => it.y <= upperBound && it.y > lowerBound);
      const sortedDesc = [...rowItems].sort((a, b) => b.x - a.x); // RTL reading order
      const rowFullText = fixArabicPdfLigatures(sortedDesc.map((it) => it.str).join(' '));

      // Extract listing & delisting resolutions cleanly
      const allResMatches = [...rowFullText.matchAll(/\(?\s*(\d{1,4})\s*\)?\s*لسنة\s*(\d{4})/g)];
      const refNo =
        allResMatches.length > 0
          ? isDelistedPage && allResMatches.length >= 2
            ? `Listed ${allResMatches[0][1]}/${allResMatches[0][2]} · Delisted ${allResMatches[1][1]}/${allResMatches[1][2]}`
            : `Cabinet Res. ${allResMatches[0][1]}/${allResMatches[0][2]}`
          : extractCabinetRef(rowFullText);

      const joinBand = (minX: number, maxX: number, rtl = true): string => {
        const subset = rowItems.filter((it) => it.x >= minX && it.x < maxX);
        // Order multi-line cells top-to-bottom first, then horizontally
        subset.sort((a, b) => {
          if (Math.abs(a.y - b.y) > 4.5) return b.y - a.y;
          return rtl ? b.x - a.x : a.x - b.x;
        });
        return fixArabicPdfLigatures(subset.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim());
      };

      const targetList = isDelistedPage ? delisted : active;
      const extPrefix = isDelistedPage ? 'DEL-' : '';

      if (isDelistedPage && currentSection === 'individual') {
        const nationality = joinBand(1065, 1115, true);
        const nameAr = joinBand(860, 975, true);
        const nameEn = joinBand(720, 860, false);
        const dobRaw = joinBand(675, 720, false);
        const primaryEn = isPlaceholderDash(nameEn) ? nameAr : nameEn;
        if (isPlaceholderDash(primaryEn) || primaryEn.length < 2) continue;

        targetList.push({
          externalId: `${extPrefix}IND-${serial}`,
          entityType: 'individual',
          primaryNameEn: primaryEn,
          primaryNameAr: !isPlaceholderDash(nameAr) && nameAr !== primaryEn ? nameAr : undefined,
          referenceNumber: refNo,
          listType: 'UAE EOCN Local List (Delisted Individual)',
          nationality: !isPlaceholderDash(nationality) ? nationality : undefined,
          dobOrIncorporation: !isPlaceholderDash(dobRaw) ? dobRaw : undefined,
          idNumbers: [],
          aliases: [],
        });
      } else if (isDelistedPage) {
        const nameArCol = joinBand(970, 1105, true);
        const nameEn = joinBand(700, 970, false);
        const aliasAr = joinBand(600, 700, true);
        const chosenAr = !isPlaceholderDash(nameArCol) ? nameArCol : aliasAr;
        const primaryEn = isPlaceholderDash(nameEn) ? chosenAr : nameEn;
        if (isPlaceholderDash(primaryEn) || primaryEn.length < 2) continue;

        targetList.push({
          externalId: `${extPrefix}ENT-${serial}`,
          entityType: 'entity',
          primaryNameEn: primaryEn,
          primaryNameAr: !isPlaceholderDash(chosenAr) && chosenAr !== primaryEn ? chosenAr : undefined,
          referenceNumber: refNo,
          listType: 'UAE EOCN Local List (Delisted Entity)',
          idNumbers: [],
          aliases: [],
        });
      } else if (currentSection === 'individual') {
        const nationality = joinBand(1060, 1110, true);
        const nameAr = joinBand(840, 955, true);
        const nameEn = joinBand(675, 840, false);
        const dobRaw = joinBand(625, 675, false);
        const aliasBand = joinBand(480, 585, true);
        const docBandRaw = joinBand(270, 385, true);
        const docType = joinBand(325, 375, true);
        const docNo = joinBand(270, 325, false);

        const primaryEn = isPlaceholderDash(nameEn) ? nameAr : nameEn;
        if (isPlaceholderDash(primaryEn) || primaryEn.length < 2) continue;

        const aliases: ParsedSanctionsCandidate['aliases'] = [];
        if (!isPlaceholderDash(aliasBand) && aliasBand !== nameAr && aliasBand !== nameEn) {
          aliases.push({
            name: aliasBand,
            script: hasArabicScript(aliasBand) ? 'arabic' : 'latin',
            quality: 'aka',
          });
        }

        const extractedIds = extractLebaneseAndDocIds(docBandRaw);
        const idNumbers: string[] = [...extractedIds];
        if (idNumbers.length === 0 && !isPlaceholderDash(docNo)) {
          idNumbers.push(!isPlaceholderDash(docType) ? `${docType}: ${docNo}` : docNo);
        }

        targetList.push({
          externalId: `IND-${serial}`,
          entityType: 'individual',
          primaryNameEn: primaryEn,
          primaryNameAr: !isPlaceholderDash(nameAr) && nameAr !== primaryEn ? nameAr : undefined,
          referenceNumber: refNo,
          listType: 'UAE EOCN Local List (Individual)',
          nationality: !isPlaceholderDash(nationality) ? nationality : undefined,
          dobOrIncorporation: !isPlaceholderDash(dobRaw) ? dobRaw : undefined,
          idNumbers,
          aliases,
        });
      } else if (currentSection === 'organization') {
        // Multi-line Latin names stay in x: [560, 1050); Arabic sits in x: [210, 560)
        const nameEnItems = rowItems.filter((it) => it.x >= 560 && it.x < 1050 && !hasArabicScript(it.str));
        nameEnItems.sort((a, b) => {
          if (Math.abs(a.y - b.y) > 4.5) return b.y - a.y;
          return a.x - b.x;
        });
        const nameEn = nameEnItems.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
        const nameAr = joinBand(210, 560, true);
        const primaryEn = isPlaceholderDash(nameEn) ? nameAr : nameEn;
        if (isPlaceholderDash(primaryEn) || primaryEn.length < 2) continue;

        targetList.push({
          externalId: `ORG-${serial}`,
          entityType: 'entity',
          primaryNameEn: primaryEn,
          primaryNameAr: !isPlaceholderDash(nameAr) && nameAr !== primaryEn ? nameAr : undefined,
          referenceNumber: refNo,
          listType: 'UAE EOCN Local List (Organization)',
          idNumbers: [],
          aliases: [],
        });
      } else {
        // Entity
        const nameArCol = joinBand(930, 1085, true);
        const nameEn = joinBand(665, 930, false);
        const nameAliasAr = joinBand(515, 665, true);
        const licenseNo = joinBand(440, 515, false);
        const hqBand = joinBand(210, 315, false);
        const chosenAr = !isPlaceholderDash(nameArCol) ? nameArCol : nameAliasAr;
        const primaryEn = isPlaceholderDash(nameEn) ? chosenAr : nameEn;
        if (isPlaceholderDash(primaryEn) || primaryEn.length < 2) continue;

        const idNumbers: string[] = [];
        if (!isPlaceholderDash(licenseNo)) {
          idNumbers.push(`License: ${licenseNo}`);
        }
        for (const imo of extractLebaneseAndDocIds(hqBand)) {
          if (!idNumbers.includes(imo)) idNumbers.push(imo);
        }

        targetList.push({
          externalId: `ENT-${serial}`,
          entityType: 'entity',
          primaryNameEn: primaryEn,
          primaryNameAr: !isPlaceholderDash(chosenAr) && chosenAr !== primaryEn ? chosenAr : undefined,
          referenceNumber: refNo,
          listType: 'UAE EOCN Local List (Entity)',
          idNumbers,
          aliases: [],
        });
      }
    }
  }

  return { active, delisted };
}

export async function parseUaeEocnPdf(buffer: Buffer): Promise<ParsedSanctionsCandidate[]> {
  const res = await parseUaeEocnPdfDetailed(buffer);
  return res.active;
}

export async function parseSanctionsUploadBuffer(params: {
  source: SanctionsListKey;
  fileName: string;
  buffer: Buffer;
}): Promise<ParsedSanctionsCandidate[]> {
  const ext = path.extname(params.fileName || '').toLowerCase();
  const isPdfMagic = params.buffer.subarray(0, 5).toString('utf8') === '%PDF-';
  if (ext === '.pdf' || isPdfMagic) {
    return parseUaeEocnPdf(params.buffer);
  }
  if (ext === '.xml') {
    return parseUnConsolidatedXml(params.buffer.toString('utf8'));
  }
  if (ext === '.json') {
    const parsed = JSON.parse(params.buffer.toString('utf8')) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).entries)
        ? ((parsed as Record<string, unknown>).entries as unknown[])
        : [];
    return parseRowsToCandidates(arr as Array<Record<string, unknown>>, params.source);
  }
  // Excel (.xlsx, .xls) or CSV parsed via SheetJS
  const wb = XLSX.read(params.buffer, { type: 'buffer' });
  const collected: ParsedSanctionsCandidate[] = [];
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
    if (rows.length > 0) {
      collected.push(...parseRowsToCandidates(rows, params.source));
    }
  }
  return collected;
}

function cleanOfacField(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed === '-0-') return '';
  return trimmed;
}

/**
 * RFC-4180 CSV line/document parser handling quoted commas, escaped quotes (""), and CRLF/LF.
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || (row[0] && row[0].trim().length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row[0] && row[0].trim().length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

export function parseOfacCsvTrio(params: {
  sdnCsv: string;
  altCsv?: string;
  addCsv?: string;
}): ParsedSanctionsCandidate[] {
  const aliasesByEnt = new Map<string, ParsedSanctionsCandidate['aliases']>();
  if (params.altCsv) {
    for (const cols of parseCsvRows(params.altCsv)) {
      const entNum = cleanOfacField(cols[0]);
      const altType = cleanOfacField(cols[2]) || 'aka';
      const altName = cleanOfacField(cols[3]);
      if (!entNum || !altName || altName.length < 2) continue;
      const list = aliasesByEnt.get(entNum) ?? [];
      list.push({
        name: altName,
        script: hasArabicScript(altName) ? 'arabic' : 'latin',
        quality: altType,
      });
      aliasesByEnt.set(entNum, list);
    }
  }

  const addressesByEnt = new Map<string, string[]>();
  const countriesByEnt = new Map<string, Set<string>>();
  if (params.addCsv) {
    for (const cols of parseCsvRows(params.addCsv)) {
      const entNum = cleanOfacField(cols[0]);
      const street = cleanOfacField(cols[2]);
      const cityStateZip = cleanOfacField(cols[3]);
      const country = cleanOfacField(cols[4]);
      if (!entNum) continue;
      const parts = [street, cityStateZip, country].filter(Boolean);
      if (parts.length > 0) {
        const list = addressesByEnt.get(entNum) ?? [];
        if (list.length < 3) list.push(parts.join(', '));
        addressesByEnt.set(entNum, list);
      }
      if (country) {
        const cSet = countriesByEnt.get(entNum) ?? new Set<string>();
        cSet.add(country);
        countriesByEnt.set(entNum, cSet);
      }
    }
  }

  const out: ParsedSanctionsCandidate[] = [];
  for (const cols of parseCsvRows(params.sdnCsv)) {
    const entNum = cleanOfacField(cols[0]);
    const rawName = cleanOfacField(cols[1]);
    if (!entNum || !rawName || rawName.length < 2) continue;

    const rawType = cleanOfacField(cols[2]).toLowerCase();
    const entityType: 'individual' | 'entity' =
      rawType.includes('individual') ? 'individual' : 'entity';
    const program = cleanOfacField(cols[3]);
    const title = cleanOfacField(cols[4]);
    const remarks = cleanOfacField(cols[11]);

    // Extract DOB / Passport / National ID hints from remarks
    let dob: string | undefined;
    const dobMatch = remarks.match(/\bDOB\s+([^;]+)/i);
    if (dobMatch?.[1]) dob = dobMatch[1].trim().slice(0, 60);

    const idNumbers: string[] = [];
    const docMatches = remarks.match(/\b(?:Passport|National ID No\.?|Tax ID No\.?|Registration Number|Business Registration Document #|US FEIN|SSN|IMO|SWIFT\/BIC)\s+([^;]+)/gi);
    if (docMatches) {
      for (const m of docMatches.slice(0, 5)) {
        idNumbers.push(m.trim().slice(0, 80));
      }
    }

    const natMatch = remarks.match(/\bnationality\s+([^;]+)/i);
    const countries = countriesByEnt.get(entNum);
    const nationality =
      natMatch?.[1]?.trim() ||
      (countries && countries.size > 0 ? [...countries].slice(0, 3).join(', ') : undefined);

    const addresses = addressesByEnt.get(entNum) ?? [];

    out.push({
      externalId: entNum,
      entityType,
      primaryNameEn: rawName,
      referenceNumber: program ? `OFAC ${program}` : `OFAC-${entNum}`,
      listType: title ? `OFAC SDN (${title.slice(0, 40)})` : 'OFAC SDN List',
      nationality,
      dobOrIncorporation: dob,
      idNumbers,
      addresses,
      aliases: aliasesByEnt.get(entNum) ?? [],
    });
  }
  return out;
}

async function persistSyncToDb(params: {
  pool: Pool;
  run: SanctionsSyncRunRecord;
  upserted: StoredSanctionsEntry[];
  delistedIds: string[];
}): Promise<void> {
  const ready = await ensureSanctionsTables(params.pool);
  if (!ready) return;

  const client = await params.pool.connect();
  try {
    await client.query('BEGIN');

    // Batch upsert active/updated entries
    const CHUNK = 100;
    for (let i = 0; i < params.upserted.length; i += CHUNK) {
      const slice = params.upserted.slice(i, i + CHUNK);
      for (const e of slice) {
        await client.query(
          `INSERT INTO public.sanctions_entries (
             id, source, external_id, entity_type, primary_name_en, primary_name_ar,
             reference_number, list_type, listed_on, nationality, dob_or_incorporation,
             id_numbers, addresses, is_active, first_seen_at, last_seen_at, delisted_at
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17
           )
           ON CONFLICT (source, external_id) DO UPDATE SET
             entity_type = EXCLUDED.entity_type,
             primary_name_en = EXCLUDED.primary_name_en,
             primary_name_ar = EXCLUDED.primary_name_ar,
             reference_number = EXCLUDED.reference_number,
             list_type = EXCLUDED.list_type,
             listed_on = EXCLUDED.listed_on,
             nationality = EXCLUDED.nationality,
             dob_or_incorporation = EXCLUDED.dob_or_incorporation,
             id_numbers = EXCLUDED.id_numbers,
             addresses = EXCLUDED.addresses,
             is_active = true,
             last_seen_at = EXCLUDED.last_seen_at,
             delisted_at = NULL`,
          [
            e.id,
            e.source,
            e.externalId,
            e.entityType,
            e.primaryNameEn,
            e.primaryNameAr ?? null,
            e.referenceNumber ?? null,
            e.listType ?? null,
            e.listedOn ?? null,
            e.nationality ?? null,
            e.dobOrIncorporation ?? null,
            JSON.stringify(e.idNumbers),
            JSON.stringify(e.addresses ?? []),
            e.isActive,
            e.firstSeenAt,
            e.lastSeenAt,
            e.delistedAt ?? null,
          ]
        );
        await client.query(`DELETE FROM public.sanctions_aliases WHERE entry_id = $1`, [e.id]);
        for (let aIdx = 0; aIdx < e.aliases.length; aIdx++) {
          const al = e.aliases[aIdx]!;
          await client.query(
            `INSERT INTO public.sanctions_aliases (
               id, entry_id, source, alias_name, alias_name_normalized, script, quality
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (id) DO NOTHING`,
            [
              `${e.id}:al:${aIdx}`,
              e.id,
              e.source,
              al.name,
              al.normalized,
              al.script,
              al.quality ?? null,
            ]
          );
        }
      }
    }

    if (params.delistedIds.length > 0) {
      await client.query(
        `UPDATE public.sanctions_entries
            SET is_active = false, delisted_at = timezone('utc', now())
          WHERE id = ANY($1::text[])`,
        [params.delistedIds]
      );
    }

    await client.query(
      `INSERT INTO public.sanctions_sync_runs (
         id, source, source_url, file_name, sha256_hash, status,
         added_count, updated_count, removed_count, active_total,
         error_message, trigger_mode, triggered_by, started_at, completed_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        params.run.id,
        params.run.source,
        params.run.sourceUrl ?? null,
        params.run.fileName ?? null,
        params.run.sha256Hash ?? null,
        params.run.status,
        params.run.addedCount,
        params.run.updatedCount,
        params.run.removedCount,
        params.run.activeTotal,
        params.run.errorMessage ?? null,
        params.run.triggerMode,
        params.run.triggeredBy,
        params.run.startedAt,
        params.run.completedAt,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.warn('[Sanctions DB] Failed to commit sync batch (local snapshot kept):', (err as Error).message);
  } finally {
    client.release();
  }
}

async function recordFailedRun(
  source: SanctionsListKey,
  triggerMode: 'nightly' | 'manual' | 'upload',
  triggeredBy: string,
  startedAt: string,
  errorMessage: string,
  sourceUrl?: string,
  fileName?: string
): Promise<SanctionsSyncRunRecord> {
  const activeTotal = [...entriesById.values()].filter((e) => e.source === source && e.isActive).length;
  const run: SanctionsSyncRunRecord = {
    id: `srun-${crypto.randomBytes(5).toString('hex')}`,
    source,
    sourceUrl,
    fileName,
    status: 'failed',
    addedCount: 0,
    updatedCount: 0,
    removedCount: 0,
    activeTotal,
    errorMessage,
    triggerMode,
    triggeredBy,
    startedAt,
    completedAt: new Date().toISOString(),
  };
  syncRuns = [run, ...syncRuns].slice(0, 80);
  saveLocalSnapshot();
  const pool = getActiveDbPool();
  if (pool) {
    await persistSyncToDb({ pool, run, upserted: [], delistedIds: [] }).catch(() => {});
  }
  return run;
}

export async function applySanctionsCandidates(params: {
  source: SanctionsListKey;
  candidates: ParsedSanctionsCandidate[];
  delistedCandidates?: ParsedSanctionsCandidate[];
  sha256Hash: string;
  triggerMode: 'nightly' | 'manual' | 'upload';
  triggeredBy: string;
  startedAt: string;
  sourceUrl?: string;
  fileName?: string;
  skipIfHashMatches?: boolean;
  allowLargeDrop?: boolean;
}): Promise<SanctionsSyncRunRecord> {
  await hydrateSanctionsFromDb();

  // Deduplicate candidates by externalId
  const deduped = new Map<string, ParsedSanctionsCandidate>();
  for (const c of params.candidates) {
    if (!c.externalId || !c.primaryNameEn) continue;
    deduped.set(c.externalId, c);
  }

  const currentActiveForSource = [...entriesById.values()].filter(
    (e) => e.source === params.source && e.isActive
  );

  // Zero-row fail-safe
  if (deduped.size === 0) {
    return recordFailedRun(
      params.source,
      params.triggerMode,
      params.triggeredBy,
      params.startedAt,
      'Sync aborted (fail-closed): 0 valid records parsed from feed. Existing active list preserved.',
      params.sourceUrl,
      params.fileName
    );
  }

  // Unexpected drop fail-safe (>25% drop when list already populated)
  if (
    !params.allowLargeDrop &&
    currentActiveForSource.length >= 20 &&
    deduped.size < currentActiveForSource.length * 0.75
  ) {
    return recordFailedRun(
      params.source,
      params.triggerMode,
      params.triggeredBy,
      params.startedAt,
      `Sync aborted (fail-closed): incoming count (${deduped.size}) dropped >25% below current active list (${currentActiveForSource.length}).`,
      params.sourceUrl,
      params.fileName
    );
  }

  // Hash shortcut for automated/manual unchanged feed
  const lastOk = syncRuns.find(
    (r) => r.source === params.source && (r.status === 'success' || r.status === 'no_change')
  );
  if (params.skipIfHashMatches && lastOk?.sha256Hash === params.sha256Hash && currentActiveForSource.length > 0) {
    const run: SanctionsSyncRunRecord = {
      id: `srun-${crypto.randomBytes(5).toString('hex')}`,
      source: params.source,
      sourceUrl: params.sourceUrl,
      fileName: params.fileName,
      sha256Hash: params.sha256Hash,
      status: 'no_change',
      addedCount: 0,
      updatedCount: 0,
      removedCount: 0,
      activeTotal: currentActiveForSource.length,
      triggerMode: params.triggerMode,
      triggeredBy: params.triggeredBy,
      startedAt: params.startedAt,
      completedAt: new Date().toISOString(),
    };
    syncRuns = [run, ...syncRuns].slice(0, 80);
    saveLocalSnapshot();
    const pool = getActiveDbPool();
    if (pool) {
      await persistSyncToDb({ pool, run, upserted: [], delistedIds: [] }).catch(() => {});
    }
    return run;
  }

  const nowIso = new Date().toISOString();
  const seenIds = new Set<string>();
  const upserted: StoredSanctionsEntry[] = [];
  let addedCount = 0;
  let updatedCount = 0;

  for (const c of deduped.values()) {
    const id = `${params.source}:${c.externalId}`;
    seenIds.add(id);
    const contentHash = computeEntryHash(c);
    const prev = entriesById.get(id);

    if (!prev) {
      const created: StoredSanctionsEntry = {
        id,
        source: params.source,
        externalId: c.externalId,
        entityType: c.entityType,
        primaryNameEn: c.primaryNameEn,
        primaryNameAr: c.primaryNameAr,
        referenceNumber: c.referenceNumber,
        listType: c.listType,
        listedOn: c.listedOn,
        nationality: c.nationality,
        dobOrIncorporation: c.dobOrIncorporation,
        idNumbers: c.idNumbers,
        addresses: c.addresses ?? [],
        aliases: buildUniqueAliases(c.primaryNameEn, c.primaryNameAr, c.aliases),
        contentHash,
        isActive: true,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      };
      entriesById.set(id, created);
      upserted.push(created);
      addedCount++;
    } else if (!prev.isActive || prev.contentHash !== contentHash) {
      const updated: StoredSanctionsEntry = {
        ...prev,
        entityType: c.entityType,
        primaryNameEn: c.primaryNameEn,
        primaryNameAr: c.primaryNameAr,
        referenceNumber: c.referenceNumber,
        listType: c.listType,
        listedOn: c.listedOn,
        nationality: c.nationality,
        dobOrIncorporation: c.dobOrIncorporation,
        idNumbers: c.idNumbers,
        addresses: c.addresses ?? [],
        aliases: buildUniqueAliases(c.primaryNameEn, c.primaryNameAr, c.aliases),
        contentHash,
        isActive: true,
        lastSeenAt: nowIso,
        delistedAt: undefined,
      };
      entriesById.set(id, updated);
      upserted.push(updated);
      updatedCount++;
    } else {
      prev.lastSeenAt = nowIso;
    }
  }

  // Soft-delist missing entries (never truncate)
  const delistedIds: string[] = [];
  for (const existing of currentActiveForSource) {
    if (!seenIds.has(existing.id)) {
      existing.isActive = false;
      existing.delistedAt = nowIso;
      entriesById.set(existing.id, existing);
      delistedIds.push(existing.id);
    }
  }

  // Record explicitly delisted historical entries from official PDF (e.g. UAE pages 11-12) as inactive
  if (params.delistedCandidates && params.delistedCandidates.length > 0) {
    for (const d of params.delistedCandidates) {
      if (!d.externalId || !d.primaryNameEn) continue;
      const id = `${params.source}:${d.externalId}`;
      const contentHash = computeEntryHash(d);
      const prev = entriesById.get(id);
      if (!prev || prev.isActive || prev.contentHash !== contentHash) {
        const rec: StoredSanctionsEntry = {
          id,
          source: params.source,
          externalId: d.externalId,
          entityType: d.entityType,
          primaryNameEn: d.primaryNameEn,
          primaryNameAr: d.primaryNameAr,
          referenceNumber: d.referenceNumber,
          listType: d.listType,
          listedOn: d.listedOn,
          nationality: d.nationality,
          dobOrIncorporation: d.dobOrIncorporation,
          idNumbers: d.idNumbers,
          addresses: d.addresses ?? [],
          aliases: buildUniqueAliases(d.primaryNameEn, d.primaryNameAr, d.aliases),
          contentHash,
          isActive: false,
          firstSeenAt: prev?.firstSeenAt ?? nowIso,
          lastSeenAt: nowIso,
          delistedAt: prev?.delistedAt ?? nowIso,
        };
        entriesById.set(id, rec);
        upserted.push(rec);
      }
    }
  }

  const run: SanctionsSyncRunRecord = {
    id: `srun-${crypto.randomBytes(5).toString('hex')}`,
    source: params.source,
    sourceUrl: params.sourceUrl,
    fileName: params.fileName,
    sha256Hash: params.sha256Hash,
    status: addedCount === 0 && updatedCount === 0 && delistedIds.length === 0 ? 'no_change' : 'success',
    addedCount,
    updatedCount,
    removedCount: delistedIds.length,
    activeTotal: deduped.size,
    triggerMode: params.triggerMode,
    triggeredBy: params.triggeredBy,
    startedAt: params.startedAt,
    completedAt: nowIso,
  };

  syncRuns = [run, ...syncRuns].slice(0, 80);
  saveLocalSnapshot(params.source);

  const pool = getActiveDbPool();
  if (pool) {
    await persistSyncToDb({ pool, run, upserted, delistedIds });
  }
  return run;
}

function isBlockedIpAddress(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) return isBlockedIpAddress(v4);
  }
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 192 && b === 0 && parts[2] === 2) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validateSanctionsFeedUrl(
  rawUrl: string
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'URL cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS URLs are allowed for sanctions feed sources.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: 'Local or internal hostnames are not permitted.' };
  }
  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      return { ok: false, error: 'Private, loopback, or link-local IP addresses are not permitted.' };
    }
    return { ok: true, url: parsed.toString() };
  }
  const hasProxy = Boolean(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy
  );
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.some((r) => isBlockedIpAddress(r.address))) {
      return { ok: false, error: 'Hostname resolves to a restricted internal or private IP address.' };
    }
  } catch {
    // Allow hostname when running behind an outbound proxy that handles DNS remotely
    if (!hasProxy) {
      return { ok: false, error: `Could not resolve hostname "${host}". Check the URL and try again.` };
    }
  }
  return { ok: true, url: parsed.toString() };
}

function formatFetchError(err: unknown): string {
  const e = err as Error & { code?: string; cause?: { code?: string; message?: string } };
  if (e?.name === 'AbortError') {
    return 'Source request timed out before finishing download.';
  }
  const causeMsg = e?.cause?.code || e?.cause?.message;
  if (causeMsg) {
    return `${e.message || 'fetch failed'} (${causeMsg})`;
  }
  return e?.message || 'fetch failed';
}

function safeHttpsGetIPv4(
  url: string,
  options: { accept: string; timeoutMs: number; maxBytes?: number }
): Promise<Response> {
  const maxBytes = options.maxBytes ?? 40 * 1024 * 1024;
  const doHop = async (currentUrl: string, hop: number): Promise<Response> => {
    if (hop > 5) {
      throw new Error('Too many redirects while fetching sanctions feed.');
    }
    const checked = await validateSanctionsFeedUrl(currentUrl);
    if (!checked.ok) {
      throw new Error(`Blocked feed URL: ${checked.error}`);
    }
    const parsed = new URL(checked.url);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

    let pinnedIp: string | undefined;
    if (net.isIPv4(host)) {
      if (isBlockedIpAddress(host)) {
        throw new Error('Blocked feed URL: Private or restricted IPv4 address.');
      }
      pinnedIp = host;
    } else if (!net.isIP(host)) {
      const v4Records = await dns.lookup(host, { family: 4, all: true });
      if (v4Records.length === 0) {
        throw new Error(`No IPv4 address found for "${host}".`);
      }
      if (v4Records.some((r) => isBlockedIpAddress(r.address))) {
        throw new Error('Blocked feed URL: Hostname resolves to a restricted internal or private IP address.');
      }
      pinnedIp = v4Records[0].address;
    } else {
      throw new Error('IPv6 literal host is not supported in IPv4 fallback.');
    }

    return new Promise<Response>((resolve, reject) => {
      const req = https.get(
        {
          protocol: 'https:',
          hostname: host,
          port: parsed.port ? Number(parsed.port) : 443,
          path: `${parsed.pathname}${parsed.search}`,
          servername: host,
          family: 4,
          timeout: options.timeoutMs,
          lookup: (_h, _opts, cb) => {
            cb(null, pinnedIp!, 4);
          },
          headers: {
            Host: parsed.host,
            'User-Agent': 'HouraniComplianceSanctionsSync/1.0',
            Accept: options.accept,
            'Cache-Control': 'no-cache',
            Connection: 'close',
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            const loc = res.headers.location;
            res.resume();
            if (!loc) {
              reject(new Error(`Redirect (HTTP ${status}) missing Location header.`));
              return;
            }
            const nextUrl = new URL(loc, checked.url).toString();
            void doHop(nextUrl, hop + 1).then(resolve, reject);
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              req.destroy(new Error(`Feed response exceeded ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`));
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => {
            const bodyBuf = Buffer.concat(chunks);
            const headers = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') headers.set(k, v);
              else if (Array.isArray(v)) headers.set(k, v.join(', '));
            }
            resolve(new Response(bodyBuf, { status, headers }));
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error(`IPv4 HTTPS request timed out after ${Math.round(options.timeoutMs / 1000)}s.`));
      });
      req.on('error', reject);
    });
  };

  return doHop(url, 0);
}

async function safeFetchWithRetry(
  url: string,
  options: { accept: string; timeoutMs: number; retries?: number }
): Promise<Response> {
  const maxRetries = options.retries ?? 1;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      let currentUrl = url;
      for (let hop = 0; hop <= 5; hop++) {
        const checked = await validateSanctionsFeedUrl(currentUrl);
        if (!checked.ok) {
          throw new Error(`Blocked feed URL: ${checked.error}`);
        }
        const resp = await fetch(checked.url, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'HouraniComplianceSanctionsSync/1.0',
            Accept: options.accept,
            'Cache-Control': 'no-cache',
          },
        });
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get('location');
          void resp.body?.cancel().catch(() => {});
          if (!loc) {
            throw new Error(`Redirect (HTTP ${resp.status}) missing Location header.`);
          }
          currentUrl = new URL(loc, checked.url).toString();
          continue;
        }
        if (resp.status >= 500 && resp.status < 600 && attempt < maxRetries) {
          void resp.body?.cancel().catch(() => {});
          lastErr = new Error(`HTTP ${resp.status} from upstream server.`);
          break;
        }
        return resp;
      }
      if (!lastErr) {
        throw new Error('Too many redirects while fetching sanctions feed.');
      }
    } catch (err) {
      const msg = formatFetchError(err);
      if (msg.startsWith('Blocked feed URL:')) {
        throw new Error(msg);
      }
      lastErr = new Error(msg);
      const isConnectIssue =
        msg.includes('UND_ERR_CONNECT_TIMEOUT') ||
        msg.includes('ETIMEDOUT') ||
        msg.includes('ECONNRESET') ||
        msg.includes('EHOSTUNREACH') ||
        msg.includes('ENETUNREACH') ||
        msg.includes('timed out');
      if (isConnectIssue) {
        // Fallback to IPv4-pinned node:https with longer 30s connect timeout
        try {
          return await safeHttpsGetIPv4(url, {
            accept: options.accept,
            timeoutMs: Math.max(options.timeoutMs, 30_000),
          });
        } catch (fallbackErr) {
          const host = (() => {
            try {
              return new URL(url).hostname;
            } catch {
              return 'upstream server';
            }
          })();
          const fbMsg = formatFetchError(fallbackErr);
          if (attempt >= maxRetries) {
            throw new Error(
              `Connection timed out reaching ${host} (${msg}; IPv4 fallback: ${fbMsg}). The source server may be blocking this hosting region or temporarily unreachable - please use Upload File to import the latest PDF/Excel directly.`
            );
          }
          lastErr = new Error(`${msg}; IPv4 fallback: ${fbMsg}`);
        }
      } else if (attempt >= maxRetries) {
        throw new Error(msg);
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
  }

  throw lastErr instanceof Error ? lastErr : new Error(formatFetchError(lastErr));
}

export function getDefaultFeedUrls(): Record<SanctionsFeedUrlKey, string> {
  return {
    unConsolidated: (process.env.UN_CONSOLIDATED_XML_URL || UN_CONSOLIDATED_XML_URL).trim(),
    uaeLocal: (process.env.UAE_EOCN_LIST_URL || UAE_EOCN_PDF_URL).trim(),
    ofacSdn: (process.env.OFAC_SDN_CSV_URL || OFAC_SDN_CSV_URL).trim(),
    ofacAlt: (process.env.OFAC_ALT_CSV_URL || OFAC_ALT_CSV_URL).trim(),
    ofacAdd: (process.env.OFAC_ADD_CSV_URL || OFAC_ADD_CSV_URL).trim(),
  };
}

export function resolveFeedUrls(settings?: ComplianceSettings): Record<SanctionsFeedUrlKey, string> {
  const defaults = getDefaultFeedUrls();
  const custom = settings?.sanctionsFeedUrls ?? {};
  return {
    unConsolidated: (custom.unConsolidated || defaults.unConsolidated).trim(),
    uaeLocal: (custom.uaeLocal || defaults.uaeLocal).trim(),
    ofacSdn: (custom.ofacSdn || defaults.ofacSdn).trim(),
    ofacAlt: (custom.ofacAlt || defaults.ofacAlt).trim(),
    ofacAdd: (custom.ofacAdd || defaults.ofacAdd).trim(),
  };
}

export async function syncSanctionsFromUrl(params: {
  source: SanctionsListKey;
  triggerMode: 'nightly' | 'manual';
  triggeredBy: string;
  force?: boolean;
  settings?: ComplianceSettings;
}): Promise<SanctionsSyncRunRecord> {
  const startedAt = new Date().toISOString();
  const urls = resolveFeedUrls(params.settings);

  // Special lightweight CSV trio sync for U.S. Treasury OFAC SDN (~8.6 MB vs 129 MB XML)
  if (params.source === 'ofac_sdn') {
    const sdnUrl = urls.ofacSdn;
    const altUrl = urls.ofacAlt;
    const addUrl = urls.ofacAdd;
    try {
      const [sdnResp, altResp, addResp] = await Promise.all([
        safeFetchWithRetry(sdnUrl, { accept: 'text/csv,text/plain,*/*', timeoutMs: 60_000, retries: 2 }),
        safeFetchWithRetry(altUrl, { accept: 'text/csv,text/plain,*/*', timeoutMs: 60_000, retries: 2 }),
        safeFetchWithRetry(addUrl, { accept: 'text/csv,text/plain,*/*', timeoutMs: 60_000, retries: 2 }),
      ]);
      if (!sdnResp.ok) throw new Error(`HTTP ${sdnResp.status} while fetching OFAC SDN.CSV.`);
      const [sdnText, altText, addText] = await Promise.all([
        sdnResp.text(),
        altResp.ok ? altResp.text() : Promise.resolve(''),
        addResp.ok ? addResp.text() : Promise.resolve(''),
      ]);
      const sha256Hash = crypto
        .createHash('sha256')
        .update(sdnText)
        .update('|')
        .update(altText)
        .update('|')
        .update(addText)
        .digest('hex');

      const candidates = parseOfacCsvTrio({
        sdnCsv: sdnText,
        altCsv: altText,
        addCsv: addText,
      });

      return applySanctionsCandidates({
        source: 'ofac_sdn',
        candidates,
        sha256Hash,
        triggerMode: params.triggerMode,
        triggeredBy: params.triggeredBy,
        startedAt,
        sourceUrl: sdnUrl,
        fileName: 'SDN.CSV + ALT.CSV + ADD.CSV',
        skipIfHashMatches: !params.force,
      });
    } catch (err) {
      return recordFailedRun(
        'ofac_sdn',
        params.triggerMode,
        params.triggeredBy,
        startedAt,
        formatFetchError(err) || 'OFAC CSV trio download or parsing failed.',
        sdnUrl,
        'SDN.CSV + ALT.CSV + ADD.CSV'
      );
    }
  }

  const targetUrl =
    params.source === 'un_consolidated' ? urls.unConsolidated : urls.uaeLocal;

  try {
    const resp = await safeFetchWithRetry(targetUrl, {
      accept: 'application/xml,text/xml,application/pdf,application/octet-stream,*/*',
      timeoutMs: 45_000,
      retries: 2,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} while fetching ${params.source} feed.`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const sha256Hash = crypto.createHash('sha256').update(buf).digest('hex');

    const headText = buf.subarray(0, 200).toString('utf8');
    const headLower = headText.trimStart().toLowerCase();
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const isPdf =
      headText.startsWith('%PDF-') ||
      contentType.includes('pdf') ||
      (targetUrl.toLowerCase().includes('.pdf') && !contentType.includes('text/html'));
    const isXml =
      !isPdf &&
      (headText.includes('<?xml') ||
        contentType.includes('xml') ||
        (params.source === 'un_consolidated' && !contentType.includes('text/html')));

    if (!isPdf && !isXml && (contentType.includes('text/html') || headLower.startsWith('<html') || headLower.startsWith('<!doctype html'))) {
      throw new Error(
        `Upstream server returned an HTML page instead of a sanctions feed (${headLower.includes('rejected') ? 'Request Rejected by firewall' : 'unexpected response'}). Please retry or use Upload File.`
      );
    }

    const parsedPdf = isPdf ? await parseUaeEocnPdfDetailed(buf) : null;
    const candidates = parsedPdf
      ? parsedPdf.active
      : isXml
        ? parseUnConsolidatedXml(buf.toString('utf8'))
        : await parseSanctionsUploadBuffer({
            source: params.source,
            fileName: path.basename(new URL(targetUrl).pathname) || 'feed.xlsx',
            buffer: buf,
          });

    return applySanctionsCandidates({
      source: params.source,
      candidates,
      delistedCandidates: parsedPdf?.delisted,
      sha256Hash,
      triggerMode: params.triggerMode,
      triggeredBy: params.triggeredBy,
      startedAt,
      sourceUrl: targetUrl,
      skipIfHashMatches: !params.force,
    });
  } catch (err) {
    return recordFailedRun(
      params.source,
      params.triggerMode,
      params.triggeredBy,
      startedAt,
      formatFetchError(err) || 'Feed download or parsing failed.',
      targetUrl
    );
  }
}

export async function syncSanctionsFromUpload(params: {
  source: SanctionsListKey;
  fileName: string;
  contentBase64: string;
  triggeredBy: string;
  triggerMode?: 'upload' | 'nightly';
  allowLargeDrop?: boolean;
  skipIfHashMatches?: boolean;
}): Promise<SanctionsSyncRunRecord> {
  const startedAt = new Date().toISOString();
  const mode = params.triggerMode ?? 'upload';
  const safeName = path.basename(params.fileName || 'list.xlsx');
  const buf = Buffer.from(params.contentBase64 || '', 'base64');
  if (buf.length === 0 || buf.length > 12 * 1024 * 1024) {
    return recordFailedRun(
      params.source,
      mode,
      params.triggeredBy,
      startedAt,
      'Uploaded file must be between 1 byte and 12 MB.',
      undefined,
      safeName
    );
  }
  try {
    const sha256Hash = crypto.createHash('sha256').update(buf).digest('hex');
    const isPdf =
      path.extname(safeName).toLowerCase() === '.pdf' ||
      buf.subarray(0, 5).toString('utf8') === '%PDF-';
    const parsedPdf = isPdf ? await parseUaeEocnPdfDetailed(buf) : null;
    const candidates = parsedPdf
      ? parsedPdf.active
      : await parseSanctionsUploadBuffer({
          source: params.source,
          fileName: safeName,
          buffer: buf,
        });
    return applySanctionsCandidates({
      source: params.source,
      candidates,
      delistedCandidates: parsedPdf?.delisted,
      sha256Hash,
      triggerMode: mode,
      triggeredBy: params.triggeredBy,
      startedAt,
      fileName: safeName,
      skipIfHashMatches: params.skipIfHashMatches ?? false,
      allowLargeDrop: params.allowLargeDrop,
    });
  } catch (err) {
    return recordFailedRun(
      params.source,
      mode,
      params.triggeredBy,
      startedAt,
      (err as Error).message || 'Could not parse uploaded sanctions file.',
      undefined,
      safeName
    );
  }
}

function getTrigrams(s: string): Set<string> {
  const padded = `  ${s} `;
  const set = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    set.add(padded.slice(i, i + 3));
  }
  return set;
}

function scoreNameSimilarity(queryNorm: string, aliasNorm: string): { score: number; reason: string } {
  if (!queryNorm || !aliasNorm) return { score: 0, reason: '' };
  if (queryNorm === aliasNorm) return { score: 100, reason: 'Exact normalized name match' };

  const qTokens = queryNorm.split(' ').filter((t) => t.length >= 2);
  const aTokens = aliasNorm.split(' ').filter((t) => t.length >= 2);
  if (qTokens.length >= 2 && aTokens.length >= 2) {
    const aSet = new Set(aTokens);
    const overlap = qTokens.filter((t) => aSet.has(t)).length;
    const minLen = Math.min(qTokens.length, aTokens.length);
    const maxLen = Math.max(qTokens.length, aTokens.length);
    if (overlap === maxLen && overlap >= 2) {
      return { score: 97, reason: 'All name tokens matched (reordered)' };
    }
    if (overlap === minLen && overlap >= 2 && minLen / maxLen >= 0.65) {
      return { score: 90, reason: 'Strong token-set containment match' };
    }
    if (queryNorm.length >= 8 && aliasNorm.includes(queryNorm)) {
      return { score: 86, reason: 'Phrase containment match' };
    }
  }

  const qTris = getTrigrams(queryNorm);
  const aTris = getTrigrams(aliasNorm);
  let shared = 0;
  for (const tri of qTris) {
    if (aTris.has(tri)) shared++;
  }
  const dice = (2 * shared) / (qTris.size + aTris.size);
  const score = Math.round(dice * 100);
  return { score, reason: `Trigram similarity (${score}%)` };
}

export async function searchSanctionsEntries(params: {
  query: string;
  source?: SanctionsListKey;
  sources?: SanctionsListKey[];
  threshold?: number;
  ofacThreshold?: number;
  limit?: number;
  idNumbersToCheck?: string[];
}): Promise<SanctionsSearchHit[]> {
  await hydrateSanctionsFromDb();
  const queryNorm = normalizeSanctionsName(params.query || '');
  const idNorms = (params.idNumbersToCheck ?? [])
    .map(normalizeDocNumber)
    .filter((x) => x.length >= 5);

  if (queryNorm.length < 3 && idNorms.length === 0) return [];
  const defaultMinScore = Math.max(50, Math.min(100, params.threshold ?? 82));
  const ofacMinScore = Math.max(50, Math.min(100, params.ofacThreshold ?? 88));
  const limit = Math.max(1, Math.min(25, params.limit ?? 10));
  const allowedSources = params.sources ? new Set(params.sources) : null;
  const queryTokens = queryNorm.split(' ').filter((t) => t.length >= 3);
  const queryFirstChar = queryNorm[0] || '';

  const hits: SanctionsSearchHit[] = [];

  for (const entry of entriesById.values()) {
    if (!entry.isActive) continue;
    if (params.source && entry.source !== params.source) continue;
    if (allowedSources && !allowedSources.has(entry.source)) continue;

    const minScore = entry.source === 'ofac_sdn' ? ofacMinScore : defaultMinScore;
    let bestScore = 0;
    let bestAlias = entry.primaryNameEn;
    let bestReason = '';

    // Exact document/passport/ID boost
    if (idNorms.length > 0 && entry.idNumbers.length > 0) {
      for (const eDoc of entry.idNumbers) {
        const eDocNorm = normalizeDocNumber(eDoc);
        if (eDocNorm.length >= 5 && idNorms.some((qId) => eDocNorm.includes(qId) || qId.includes(eDocNorm))) {
          bestScore = 99;
          bestAlias = entry.primaryNameEn;
          bestReason = `Document number match (${eDoc})`;
          break;
        }
      }
    }

    if (bestScore < 100 && queryNorm.length >= 3) {
      for (const al of entry.aliases) {
        // Fast length guard to keep scanning snappy across 21k+ entries
        const lenDiff = Math.abs(al.normalized.length - queryNorm.length);
        if (lenDiff > Math.max(14, queryNorm.length * 0.75)) continue;
        // Fast token/char pre-filter specifically for large OFAC dataset
        if (
          entry.source === 'ofac_sdn' &&
          queryTokens.length > 0 &&
          !al.normalized.includes(queryTokens[0]!) &&
          !(queryTokens[1] && al.normalized.includes(queryTokens[1])) &&
          al.normalized[0] !== queryFirstChar
        ) {
          continue;
        }
        const { score, reason } = scoreNameSimilarity(queryNorm, al.normalized);
        if (score > bestScore) {
          bestScore = score;
          bestAlias = al.name;
          bestReason = reason;
        }
        if (bestScore === 100) break;
      }
    }

    if (bestScore >= minScore) {
      hits.push({
        entryId: entry.id,
        source: entry.source,
        sourceLabel:
          entry.source === 'uae_local'
            ? 'UAE Local Terrorist List'
            : entry.source === 'ofac_sdn'
              ? 'OFAC SDN List'
              : 'UN Consolidated List',
        externalId: entry.externalId,
        entityType: entry.entityType,
        primaryNameEn: entry.primaryNameEn,
        primaryNameAr: entry.primaryNameAr,
        matchedAlias: bestAlias,
        referenceNumber: entry.referenceNumber,
        listType: entry.listType,
        listedOn: entry.listedOn,
        nationality: entry.nationality,
        dobOrIncorporation: entry.dobOrIncorporation,
        idNumbers: entry.idNumbers,
        addresses: entry.addresses,
        score: bestScore,
        matchReason: bestReason,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export async function getSanctionsOverview(
  settings: ComplianceSettings
): Promise<SanctionsOverviewPayload> {
  await hydrateSanctionsFromDb();
  const maxStaleHours = settings.sanctionsMaxStaleHours ?? 48;
  const nowMs = Date.now();

  const defaults = getDefaultFeedUrls();
  const activeUrls = resolveFeedUrls(settings);
  const customUrls = settings.sanctionsFeedUrls ?? {};

  const makeUrlField = (key: SanctionsFeedUrlKey, label: string): SanctionsFeedUrlField => ({
    key,
    label,
    currentUrl: activeUrls[key],
    defaultUrl: defaults[key],
    isCustom: Boolean(customUrls[key] && customUrls[key]!.trim() !== defaults[key]),
  });

  const buildSummary = (source: SanctionsListKey): SanctionsSourceSummary => {
    const all = [...entriesById.values()].filter((e) => e.source === source);
    const active = all.filter((e) => e.isActive);
    const delistedCount = all.length - active.length;
    const aliasCount = active.reduce((sum, e) => sum + e.aliases.length, 0);
    const runsForSource = syncRuns.filter((r) => r.source === source);
    const latestRun = runsForSource[0];
    const lastSuccess = runsForSource.find((r) => r.status === 'success' || r.status === 'no_change');
    const lastSuccessMs = lastSuccess ? new Date(lastSuccess.completedAt).getTime() : 0;
    const isStale =
      active.length === 0 ||
      !lastSuccessMs ||
      nowMs - lastSuccessMs > maxStaleHours * 3600 * 1000;

    const feedUrls: SanctionsFeedUrlField[] =
      source === 'un_consolidated'
        ? [makeUrlField('unConsolidated', 'UN Consolidated XML URL')]
        : source === 'uae_local'
          ? [makeUrlField('uaeLocal', 'UAE EOCN List URL (PDF / Excel / CSV)')]
          : [
              makeUrlField('ofacSdn', 'OFAC SDN.CSV URL'),
              makeUrlField('ofacAlt', 'OFAC ALT.CSV (Aliases) URL'),
              makeUrlField('ofacAdd', 'OFAC ADD.CSV (Addresses) URL'),
            ];

    return {
      source,
      label:
        source === 'un_consolidated'
          ? 'UN Consolidated List (XML)'
          : source === 'uae_local'
            ? 'UAE Local Terrorist List (EOCN PDF)'
            : 'OFAC SDN List (CSV Trio)',
      officialUrl:
        source === 'un_consolidated'
          ? activeUrls.unConsolidated
          : source === 'uae_local'
            ? activeUrls.uaeLocal
            : OFAC_INFO_URL,
      isCustomUrl: feedUrls.some((f) => f.isCustom),
      feedUrls,
      formatNote:
        source === 'un_consolidated'
          ? 'Official free XML feed (auto-syncs nightly).'
          : source === 'uae_local'
            ? 'Official EOCN PDF feed (auto-syncs nightly; also accepts manual .pdf/.xlsx/.csv/.json/.xml upload).'
            : 'U.S. Treasury SDN.CSV + ALT.CSV + ADD.CSV (~8.6 MB total, auto-syncs nightly).',
      activeCount: active.length,
      aliasCount,
      delistedCount,
      lastSuccessAt: lastSuccess?.completedAt,
      lastHash: lastSuccess?.sha256Hash,
      lastStatus: latestRun?.status,
      lastError: latestRun?.status === 'failed' ? latestRun.errorMessage : undefined,
      isStale,
      autoFetchConfigured: true,
    };
  };

  return {
    screeningMode: (settings.screeningMode ?? 'hybrid') as ScreeningExecutionMode,
    matchThreshold: settings.sanctionsMatchThreshold ?? 82,
    ofacMatchThreshold: settings.ofacMatchThreshold ?? 88,
    includeOfacInLocal: settings.includeOfacInLocal ?? true,
    maxStaleHours,
    autoSyncEnabled: settings.sanctionsAutoSyncEnabled ?? true,
    autoSyncHourGst: settings.sanctionsAutoSyncHourGst ?? 2,
    pushWebhookConfigured: Boolean(process.env.SANCTIONS_PUSH_TOKEN?.trim()),
    sources: [
      buildSummary('un_consolidated'),
      buildSummary('uae_local'),
      buildSummary('ofac_sdn'),
    ],
    recentRuns: syncRuns.slice(0, 20),
  };
}

let schedulerStarted = false;
let lastAutoSyncDateGst = '';

export function startSanctionsNightlyScheduler(getSettings: () => ComplianceSettings): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = async () => {
    const settings = getSettings();
    if (settings.sanctionsAutoSyncEnabled === false) return;
    const targetHour = settings.sanctionsAutoSyncHourGst ?? 2;
    // Current GST (UTC+4)
    const gstNow = new Date(Date.now() + 4 * 3600 * 1000);
    const dateKey = gstNow.toISOString().slice(0, 10);
    const hourGst = gstNow.getUTCHours();
    if (hourGst !== targetHour || lastAutoSyncDateGst === dateKey) return;
    lastAutoSyncDateGst = dateKey;
    try {
      await syncSanctionsFromUrl({
        source: 'un_consolidated',
        triggerMode: 'nightly',
        triggeredBy: 'Overnight Scheduler (GST)',
        settings,
      });
      await syncSanctionsFromUrl({
        source: 'uae_local',
        triggerMode: 'nightly',
        triggeredBy: 'Overnight Scheduler (GST)',
        settings,
      });
      await syncSanctionsFromUrl({
        source: 'ofac_sdn',
        triggerMode: 'nightly',
        triggeredBy: 'Overnight Scheduler (GST)',
        settings,
      });
      console.info(`[Sanctions Scheduler] Overnight sync completed (UN + UAE + OFAC) for ${dateKey} at ${targetHour}:00 GST.`);
    } catch (err) {
      console.warn('[Sanctions Scheduler] Overnight sync warning:', (err as Error).message);
    }
  };
  setInterval(() => {
    void tick();
  }, 60_000).unref();
}
