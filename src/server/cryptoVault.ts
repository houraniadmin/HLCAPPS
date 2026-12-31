import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Centralized AES-256-GCM encryption-at-rest vault for `.private-storage/` files
 * and global secret redaction for server logs/errors.
 *
 * Smooth transition mode:
 * - Reads encrypted envelopes (`ENC_V1:` for UTF-8 text, `EV1\0` magic header for binary)
 *   using `APP_ENCRYPTION_KEY` (falling back to optional `APP_ENCRYPTION_KEY_PREV` for rotation).
 * - Reads legacy plaintext files seamlessly so existing snapshots never break.
 * - Encrypts all writes whenever `APP_ENCRYPTION_KEY` is configured (32-byte base64 or 64-char hex).
 * - Always enforces owner-only permissions (`0o700` directories, `0o600` files).
 */

const TEXT_PREFIX = 'ENC_V1:';
const BIN_MAGIC = Buffer.from([0x45, 0x56, 0x31, 0x00]); // "EV1\0"
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

let warnedMissingKey = false;
let warnedInvalidKey = false;

function cleanEnv(val?: string): string {
  if (!val) return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function parseKeyMaterial(raw: string): Buffer | null {
  const cleaned = cleanEnv(raw);
  if (!cleaned) return null;
  if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    return Buffer.from(cleaned, 'hex');
  }
  try {
    const b64 = Buffer.from(cleaned, 'base64');
    if (b64.length === 32) return b64;
  } catch {
    // Fall through
  }
  // If user pasted a long passphrase (>= 24 chars), derive a deterministic 32-byte key via scrypt?
  // Better: stay explicit with SHA-256 only if >= 32 bytes; otherwise warn clearly.
  if (Buffer.byteLength(cleaned, 'utf8') >= 32) {
    return crypto.createHash('sha256').update(cleaned, 'utf8').digest();
  }
  return null;
}

function getActiveKey(): Buffer | null {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw || !cleanEnv(raw)) {
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      console.warn(
        '[cryptoVault] APP_ENCRYPTION_KEY is not set - running in smooth-transition mode (reads/writes unencrypted until key is configured).'
      );
    }
    return null;
  }
  const key = parseKeyMaterial(raw);
  if (!key) {
    if (!warnedInvalidKey) {
      warnedInvalidKey = true;
      console.warn(
        '[cryptoVault] APP_ENCRYPTION_KEY could not be parsed as a 32-byte base64/hex key - running in smooth-transition mode.'
      );
    }
    return null;
  }
  return key;
}

function getPreviousKey(): Buffer | null {
  const raw = process.env.APP_ENCRYPTION_KEY_PREV;
  if (!raw || !cleanEnv(raw)) return null;
  return parseKeyMaterial(raw);
}

export function isEncryptionEnabled(): boolean {
  return getActiveKey() !== null;
}

function encryptBufferWithKey(plain: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([BIN_MAGIC, iv, tag, ciphertext]);
}

function decryptBufferWithKeys(payload: Buffer, keys: Buffer[]): Buffer {
  const minLen = BIN_MAGIC.length + IV_LENGTH + AUTH_TAG_LENGTH;
  if (payload.length < minLen) {
    throw new Error('Encrypted binary payload is truncated.');
  }
  const iv = payload.subarray(BIN_MAGIC.length, BIN_MAGIC.length + IV_LENGTH);
  const tag = payload.subarray(BIN_MAGIC.length + IV_LENGTH, minLen);
  const ciphertext = payload.subarray(minLen);

  let lastErr: unknown;
  for (const key of keys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Decryption failed.');
}

// ---------------------------------------------------------------------------
// Field-Level Encryption, Blind-Index Hashing & Role-Based Masking (PII / IDs)
// ---------------------------------------------------------------------------

export const SENSITIVE_ID_VIEW_ROLES = new Set<string>([
  'kyc_analyst',
  'compliance_mlro',
  'general_counsel',
  'conflicts_counsel',
]);

export function canRoleViewSensitiveIds(roleOrRoles: string | string[] | undefined): boolean {
  if (!roleOrRoles) return false;
  const list = Array.isArray(roleOrRoles) ? roleOrRoles : [roleOrRoles];
  return list.some((r) => SENSITIVE_ID_VIEW_ROLES.has(String(r)));
}

export function maskIdentifierValue(raw: string | null | undefined, last4Hint?: string | null): string | undefined {
  const hint = (last4Hint ?? '').trim();
  const str = (raw ?? '').trim();
  if (!str && !hint) return undefined;
  if (str.startsWith('***')) return str;
  const plain = isEncryptedText(str) ? '' : str;
  const tail = hint || (plain.length >= 4 ? plain.slice(-4) : plain);
  if (!tail) return '****';
  if (plain.length <= 4 && !hint) return '****';
  return `****-${tail}`;
}

export function extractLast4(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean || isEncryptedText(clean) || clean.startsWith('****')) return null;
  const alnum = clean.replace(/[^A-Za-z0-9]/g, '');
  if (!alnum) return null;
  return alnum.slice(-4).toUpperCase();
}

export function hashIdentifierValue(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean || isEncryptedText(clean) || clean.startsWith('****')) return null;
  const normalized = clean.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized) return null;
  const key = getActiveKey();
  if (key) {
    return crypto.createHmac('sha256', key).update(`hlc-id-v1:${normalized}`, 'utf8').digest('hex');
  }
  return crypto.createHash('sha256').update(`hlc-id-v1:${normalized}`, 'utf8').digest('hex');
}

export function encryptFieldValue(plaintext: string | null | undefined): string | null {
  const clean = (plaintext ?? '').trim();
  if (!clean) return null;
  if (isEncryptedText(clean)) return clean;
  return encryptText(clean);
}

export function decryptFieldValue(stored: string | null | undefined): string | null {
  const clean = (stored ?? '').trim();
  if (!clean) return null;
  if (!isEncryptedText(clean)) return clean;
  try {
    return decryptText(clean).plaintext;
  } catch {
    return null;
  }
}

export interface EncryptedIdEnvelope {
  enc: string | null;
  last4: string | null;
  hash: string | null;
  masked: string | null;
}

export function buildEncryptedIdEnvelope(raw: string | null | undefined): EncryptedIdEnvelope {
  const clean = (raw ?? '').trim();
  if (!clean || clean.startsWith('****')) {
    return { enc: null, last4: null, hash: null, masked: clean || null };
  }
  const plain = isEncryptedText(clean) ? decryptFieldValue(clean) : clean;
  const last4 = extractLast4(plain);
  const hash = hashIdentifierValue(plain);
  const enc = isEncryptedText(clean) ? clean : encryptFieldValue(plain);
  const masked = maskIdentifierValue(plain, last4) ?? null;
  return { enc, last4, hash, masked };
}


function isEncryptedBuffer(buf: Buffer): boolean {
  return buf.length >= BIN_MAGIC.length && buf.subarray(0, BIN_MAGIC.length).equals(BIN_MAGIC);
}

export function isEncryptedText(text: string): boolean {
  return text.startsWith(TEXT_PREFIX);
}

function getCandidateKeys(): Buffer[] {
  const keys: Buffer[] = [];
  const active = getActiveKey();
  if (active) keys.push(active);
  const prev = getPreviousKey();
  if (prev && (!active || !prev.equals(active))) keys.push(prev);
  return keys;
}

function encryptText(plaintext: string): string {
  const key = getActiveKey();
  if (!key) return plaintext;
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TEXT_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function decryptText(stored: string): { plaintext: string; wasEncrypted: boolean; usedPrevKey: boolean } {
  if (!isEncryptedText(stored)) {
    return { plaintext: stored, wasEncrypted: false, usedPrevKey: false };
  }
  const body = stored.slice(TEXT_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3) {
    throw new Error('Encrypted text envelope is malformed.');
  }
  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const ciphertext = Buffer.from(parts[2], 'base64');
  const keys = getCandidateKeys();
  if (keys.length === 0) {
    throw new Error('Cannot decrypt file: APP_ENCRYPTION_KEY is not configured.');
  }
  let lastErr: unknown;
  for (let idx = 0; idx < keys.length; idx++) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', keys[idx], iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      return { plaintext: plain, wasEncrypted: true, usedPrevKey: idx > 0 };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Decryption failed.');
}

function safeChmod(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod
  }
}

function ensurePrivateDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  safeChmod(dirPath, 0o700);
}

export function writeEncryptedTextFileAtomic(filePath: string, plaintext: string): void {
  ensurePrivateDir(path.dirname(filePath));
  const payload = encryptText(plaintext);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  safeChmod(filePath, 0o600);
}

export function readEncryptedTextFile(filePath: string): string {
  const raw = fs.readFileSync(filePath, 'utf8');
  const result = decryptText(raw);
  // Transparently upgrade legacy plaintext or PREV-key encrypted files once active key is available
  if ((!result.wasEncrypted || result.usedPrevKey) && isEncryptionEnabled()) {
    try {
      writeEncryptedTextFileAtomic(filePath, result.plaintext);
    } catch {
      // Non-fatal: return successfully decrypted/read contents
    }
  }
  return result.plaintext;
}

export function writeEncryptedBufferFileAtomic(filePath: string, plainBuffer: Buffer): void {
  ensurePrivateDir(path.dirname(filePath));
  const key = getActiveKey();
  const payload = key ? encryptBufferWithKey(plainBuffer, key) : plainBuffer;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, payload, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  safeChmod(filePath, 0o600);
}

export function readEncryptedBufferFile(filePath: string): Buffer {
  const raw = fs.readFileSync(filePath);
  if (!isEncryptedBuffer(raw)) {
    if (isEncryptionEnabled()) {
      try {
        writeEncryptedBufferFileAtomic(filePath, raw);
      } catch {
        // Non-fatal
      }
    }
    return raw;
  }
  const keys = getCandidateKeys();
  if (keys.length === 0) {
    throw new Error('Cannot decrypt binary file: APP_ENCRYPTION_KEY is not configured.');
  }
  return decryptBufferWithKeys(raw, keys);
}

let cachedStorageKey: string | null = null;
let cachedStorageRoot: string | null = null;

function tryEnsureWritableDir(dirPath: string): { ok: true } | { ok: false; error: string } {
  let probePath: string | null = null;
  try {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.W_OK);
    probePath = path.join(dirPath, `.write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probePath, 'ok', { mode: 0o600 });
    safeChmod(dirPath, 0o700);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || String(err) };
  } finally {
    if (probePath) {
      try {
        if (fs.existsSync(probePath)) fs.unlinkSync(probePath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

/**
 * Resolves the persistent root directory for encrypted runtime state.
 * Probes writability once per process and falls back safely if a candidate
 * throws EACCES/EPERM/EROFS (e.g., restricted `/home/data` on Azure App Service).
 *
 * Priority:
 *  1. Explicit `PRIVATE_STORAGE_DIR` environment variable
 *  2. Azure App Service persistent dirs outside `wwwroot`:
 *     `/home/data/.private-storage`, `/home/site/.private-storage`, `/home/.private-storage`
 *  3. Local `<cwd>/.private-storage` (AI Studio / local dev)
 *  4. OS temp dir `<tmpdir>/hlc-private-storage` (last-resort writable fallback)
 */
export function resolvePrivateStorageRoot(): string {
  const custom = cleanEnv(process.env.PRIVATE_STORAGE_DIR);
  const siteName = cleanEnv(process.env.WEBSITE_SITE_NAME);
  const instanceId = cleanEnv(process.env.WEBSITE_INSTANCE_ID);
  const cacheKey = `${custom}|${siteName}|${instanceId}|${process.cwd()}`;

  if (cachedStorageRoot && cachedStorageKey === cacheKey) {
    return cachedStorageRoot;
  }

  const candidates: string[] = [];
  const addUnique = (p: string) => {
    const resolved = path.resolve(p);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };

  if (custom) {
    addUnique(custom);
  }

  const isAzureAppService = Boolean(siteName || instanceId);
  if (isAzureAppService) {
    try {
      if (fs.existsSync('/home')) {
        addUnique(path.join('/home', 'data', '.private-storage'));
        if (fs.existsSync('/home/site')) {
          addUnique(path.join('/home', 'site', '.private-storage'));
        }
        addUnique(path.join('/home', '.private-storage'));
      }
    } catch {
      // Ignore stat errors and fall through to cwd / tmpdir
    }
  }

  addUnique(path.join(process.cwd(), '.private-storage'));
  addUnique(path.join(os.tmpdir(), 'hlc-private-storage'));

  let chosen = candidates[candidates.length - 1];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const check = tryEnsureWritableDir(candidate);
    if (check.ok) {
      chosen = candidate;
      if (i > 0) {
        console.warn(`[cryptoVault] Using fallback private storage directory: ${chosen}`);
      }
      break;
    }
    console.warn(
      `[cryptoVault] Storage directory "${candidate}" is not writable (${check.error}); trying fallback.`
    );
  }

  cachedStorageKey = cacheKey;
  cachedStorageRoot = chosen;
  return chosen;
}

/**
 * Tightens POSIX permissions on `.private-storage/` (`0o700` dirs, `0o600` files)
 * and, when `APP_ENCRYPTION_KEY` is configured, smoothly migrates existing plaintext
 * JSON snapshots and binary uploads (`portal/`, `waivers/`) to AES-256-GCM.
 */
export function hardenPrivateStorage(rootDir = resolvePrivateStorageRoot()): {
  encryptionActive: boolean;
  dirsHardened: number;
  filesHardened: number;
  filesMigrated: number;
} {
  let dirsHardened = 0;
  let filesHardened = 0;
  let filesMigrated = 0;
  const encryptionActive = isEncryptionEnabled();

  if (!fs.existsSync(rootDir)) {
    return { encryptionActive, dirsHardened, filesHardened, filesMigrated };
  }

  const walk = (dir: string) => {
    safeChmod(dir, 0o700);
    dirsHardened++;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || entry.name.endsWith('.tmp')) continue;
      safeChmod(fullPath, 0o600);
      filesHardened++;

      if (!encryptionActive) continue;
      try {
        if (entry.name.toLowerCase().endsWith('.json')) {
          const raw = fs.readFileSync(fullPath, 'utf8');
          if (!isEncryptedText(raw)) {
            writeEncryptedTextFileAtomic(fullPath, raw);
            filesMigrated++;
          } else {
            const dec = decryptText(raw);
            if (dec.usedPrevKey) {
              writeEncryptedTextFileAtomic(fullPath, dec.plaintext);
              filesMigrated++;
            }
          }
        } else {
          const raw = fs.readFileSync(fullPath);
          if (!isEncryptedBuffer(raw)) {
            writeEncryptedBufferFileAtomic(fullPath, raw);
            filesMigrated++;
          }
        }
      } catch (err) {
        console.warn(`[cryptoVault] Skipped migration for ${entry.name}:`, redactAllSecrets((err as Error).message));
      }
    }
  };

  walk(rootDir);
  return { encryptionActive, dirsHardened, filesHardened, filesMigrated };
}

const KNOWN_SECRET_ENV_VARS = [
  'APP_ENCRYPTION_KEY',
  'APP_ENCRYPTION_KEY_PREV',
  'GEMINI_API_KEY',
  'BRIDGER_PASSWORD',
  'BRIDGER_PASSWORD_B64',
  'BRIDGER_PASSWORD_B64_V2',
  'BRIDGER_TEST_PASSWORD_B64',
  'SUPABASE_SERVICE_ROLE_KEY',
  'DATABASE_URL',
  'SANCTIONS_PUSH_TOKEN',
  'ELITE3E_ODATA_PREVIEW_CLIENT_SECRET',
  'ELITE3E_REST_PREVIEW_CLIENT_SECRET',
  'ELITE3E_ODATA_PROD_CLIENT_SECRET',
  'ELITE3E_REST_PROD_CLIENT_SECRET',
  'ELITE3E_SUBSCRIPTION_KEY',
  'ELITE3E_ODATA_PREVIEW_SUBSCRIPTION_KEY',
  'ELITE3E_REST_PREVIEW_SUBSCRIPTION_KEY',
  'ELITE3E_ODATA_PROD_SUBSCRIPTION_KEY',
  'ELITE3E_REST_PROD_SUBSCRIPTION_KEY',
  'ELITE3E_PREVIEW_SUBSCRIPTION_KEY',
  'IMANAGE_CLIENT_SECRET',
  'IMANAGE_PASSWORD',
  'SHAREPOINT_CLIENT_SECRET',
  'AZURE_CLIENT_SECRET',
];

export const SENSITIVE_PATTERN_RULES: Array<{ category: string; regex: RegExp }> = [
  { category: 'bearer_token', regex: /Bearer\s+(?!\[REDACTED\])[A-Za-z0-9\-._~+/=]{12,}/gi },
  { category: 'jwt', regex: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g },
  { category: 'oauth_json_token', regex: /"(?:access_token|refresh_token|id_token|client_secret|password)"\s*:\s*"(?!\[REDACTED\])[^"]{6,}"/gi },
  { category: 'oauth_query_secret', regex: /(?:client_secret|access_token|refresh_token|id_token|password)=(?!\[REDACTED\])[^&\s]{6,}/gi },
  { category: 'subscription_key', regex: /(?:x-subscription-key|ocp-apim-subscription-key)["']?\s*[:=]\s*["']?(?!\[REDACTED\])[A-Za-z0-9_-]{12,}/gi },
  { category: 'affinity_cookie', regex: /(?:ARRAffinity|ARRAffinitySameSite)=(?!\[REDACTED\])[A-Za-z0-9._-]{8,}/gi },
  { category: 'db_uri_password', regex: /postgres(?:ql)?:\/\/[^:\s/]+:(?!\[REDACTED\])[^@\s]{4,}@/gi },
];

/**
 * Counts occurrences of potentially sensitive credential/token patterns in text
 * WITHOUT ever returning the matched values.
 */
export function detectSensitiveTokenPatterns(input: string): Record<string, number> {
  const counts: Record<string, number> = {};
  const text = String(input || '');
  if (!text) return counts;
  for (const rule of SENSITIVE_PATTERN_RULES) {
    const rx = new RegExp(rule.regex.source, rule.regex.flags);
    const matches = text.match(rx);
    if (matches && matches.length > 0) {
      counts[rule.category] = (counts[rule.category] ?? 0) + matches.length;
    }
  }
  return counts;
}

/**
 * Redacts all known server-side secrets, Bearer tokens, JWTs, OAuth fields,
 * subscription keys, affinity/session cookies, and URL-embedded credentials
 * before logging or returning error strings.
 */
export function redactAllSecrets(input: string, extraValues: string[] = []): string {
  let out = String(input || '');
  const values: string[] = [];
  for (const v of extraValues) {
    const cleaned = cleanEnv(v);
    if (cleaned.length >= 6) values.push(cleaned);
  }
  for (const envName of KNOWN_SECRET_ENV_VARS) {
    const cleaned = cleanEnv(process.env[envName]);
    if (cleaned.length >= 6) values.push(cleaned);
  }
  for (const secret of values) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out
    .replace(/Authorization["']?\s*[:=]\s*["']?Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Authorization: Bearer [REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/"(access_token|refresh_token|id_token|client_secret|password)"\s*:\s*"[^"]+"/gi, '"$1":"[REDACTED]"')
    .replace(/(client_secret|access_token|refresh_token|id_token|password)=[^&\s]+/gi, '$1=[REDACTED]')
    .replace(/(x-subscription-key|ocp-apim-subscription-key)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1$2[REDACTED]')
    .replace(/(ARRAffinity|ARRAffinitySameSite)=[^;\s"']+/gi, '$1=[REDACTED]')
    .replace(/(set-cookie|cookie)(["']?\s*[:=]\s*["']?)[^\n\r]+/gi, '$1$2[REDACTED]')
    .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]');
  return out.slice(0, 600);
}
