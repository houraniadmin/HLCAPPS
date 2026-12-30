import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { XMLParser } from 'fast-xml-parser';
import {
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import type { BridgerHitDossier } from '../types/domain.ts';

export const BRIDGER_API_VERSION = '12.1';
export const BRIDGER_PROTOCOL = 'SOAP 1.1';
export const BRIDGER_NS =
  'https://bridgerinsight.lexisnexis.com/BridgerInsight.Web.Services.Interfaces.12.1';

export const BRIDGER_ENDPOINTS = {
  account: `/LN.WebServices/${BRIDGER_API_VERSION}/XGServices.svc/Account`,
  search: `/LN.WebServices/${BRIDGER_API_VERSION}/XGServices.svc/Search`,
  results: `/LN.WebServices/${BRIDGER_API_VERSION}/XGServices.svc/Results`,
  listMaintenance: `/LN.WebServices/${BRIDGER_API_VERSION}/XGServices.svc/ListMaintenance`,
} as const;

export const BRIDGER_SOAP_ACTIONS = {
  getDaysUntilPasswordExpires: `${BRIDGER_NS}/IAccount/GetDaysUntilPasswordExpires`,
  getDataFileList: `${BRIDGER_NS}/ISearch/GetDataFileList`,
  search: `${BRIDGER_NS}/ISearch/Search`,
  searchResultRecords: `${BRIDGER_NS}/IResults/SearchResultRecords`,
  getResultRecords: `${BRIDGER_NS}/IResults/GetResultRecords`,
} as const;

export interface BridgerRateLimitTelemetry {
  environment: BridgerEnvironment;
  limit: number | null;
  remaining: number | null;
  reset: string | null;
  retryAfter: string | null;
  xg5Version: string | null;
  observedAtUtc: string | null;
}

const lastRateLimitByEnv: Record<BridgerEnvironment, BridgerRateLimitTelemetry> = {
  test: { environment: 'test', limit: null, remaining: null, reset: null, retryAfter: null, xg5Version: null, observedAtUtc: null },
  production: { environment: 'production', limit: null, remaining: null, reset: null, retryAfter: null, xg5Version: null, observedAtUtc: null },
};

function parseNullableInt(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function captureBridgerHeaders(resp: Response, environment: BridgerEnvironment): BridgerRateLimitTelemetry {
  const limit = parseNullableInt(resp.headers.get('x-ratelimit-limit'));
  const remaining = parseNullableInt(resp.headers.get('x-ratelimit-remaining'));
  const reset = resp.headers.get('x-ratelimit-reset')?.trim() || null;
  const retryAfter = resp.headers.get('retry-after')?.trim() || null;
  const xg5Version = resp.headers.get('x-xg5-version')?.trim() || null;
  const prev = lastRateLimitByEnv[environment];
  const next: BridgerRateLimitTelemetry = {
    environment,
    limit: limit !== null ? limit : prev.limit,
    remaining: remaining !== null ? remaining : prev.remaining,
    reset: reset ?? prev.reset,
    retryAfter: retryAfter ?? prev.retryAfter,
    xg5Version: xg5Version ?? prev.xg5Version,
    observedAtUtc: new Date().toISOString(),
  };
  if (limit !== null || remaining !== null || reset !== null || retryAfter !== null || xg5Version !== null) {
    lastRateLimitByEnv[environment] = next;
  }
  return {
    environment,
    limit,
    remaining,
    reset,
    retryAfter,
    xg5Version,
    observedAtUtc: next.observedAtUtc,
  };
}

export function getLastBridgerRateLimitInfo(environment: BridgerEnvironment): BridgerRateLimitTelemetry {
  return { ...lastRateLimitByEnv[environment] };
}

function isCleanSoapActionUri(action: string): boolean {
  const trimmed = String(action ?? '').trim();
  if (!trimmed || /[<>"'\s]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' && u.pathname.includes('/BridgerInsight.Web.Services.Interfaces.12.1/');
  } catch {
    return false;
  }
}

const BRIDGER_AUDIT_DIR = path.join(resolvePrivateStorageRoot(), 'bridger-audit');
const DEFAULT_TIMEOUT_MS = 15000;
const SEARCH_TIMEOUT_MS = 30000;

export type BridgerEnvironment = 'production' | 'test';

export const BRIDGER_TEST_DEFAULTS = {
  baseUrl: 'https://staging.bridger.lexisnexis.eu',
  clientId: 'HouraniPartAETEST',
  userId: 'ItService24',
  searchName: 'List Screening',
} as const;

export interface BridgerSoapConfigStatus {
  environment: BridgerEnvironment;
  configured: boolean;
  authConfigured: boolean;
  screeningConfigured: boolean;
  baseHost: string | null;
  clientId: string;
  userId: string;
  searchName: string;
  hasBaseUrl: boolean;
  hasClientId: boolean;
  hasUserId: boolean;
  hasPassword: boolean;
  passwordSource: 'BRIDGER_PASSWORD_B64_V2' | 'BRIDGER_TEST_PASSWORD_B64' | 'missing';
  passwordEnvKey: 'BRIDGER_PASSWORD_B64_V2' | 'BRIDGER_TEST_PASSWORD_B64';
  envKeysMap: {
    baseUrl: string;
    clientId: string;
    userId: string;
    password: string;
    searchName: string;
  };
  hasSearchName: boolean;
  usingLegacyUsernameFallback: boolean;
  urlValidationError?: string;
  missingForAuth: string[];
  missingForScreening: string[];
  detectedKeys: string[];
}

export interface BridgerConnectionTestResult {
  connected: boolean;
  environment?: BridgerEnvironment;
  service: 'Bridger Insight XG';
  protocol: 'SOAP 1.1';
  apiVersion: '12.1';
  authentication: 'Verified' | 'Failed' | 'Not Configured';
  passwordExpiresInDays?: number;
  errorCode?: string;
  error?: string;
  diagnostics?: {
    clientIdLength: number;
    userIdLength: number;
    passwordLength: number;
    passwordRawLength: number;
    passwordSource: 'BRIDGER_PASSWORD_B64_V2' | 'BRIDGER_TEST_PASSWORD_B64' | 'missing';
    hasXmlEntitySequence: boolean;
    hasRawXmlSpecialChar: boolean;
    wasWrappedInQuotes: boolean;
    hasLeadingOrTrailingWhitespace: boolean;
    userSource: 'BRIDGER_USER_ID' | 'BRIDGER_USERNAME' | 'BRIDGER_TEST_USER_ID' | 'default' | 'missing';
    hasLegacyUsernameEnv: boolean;
    envKeys: string[];
  };
  checkedAtUtc: string;
}

export interface BridgerDataFileItem {
  id: string;
  name: string;
  type: string;
  description: string;
  custom: boolean;
  fileDate?: string;
  publishedDate?: string;
}

export interface BridgerDataFileListResult {
  ok: boolean;
  apiVersion: '12.1';
  protocol: 'SOAP 1.1';
  files: BridgerDataFileItem[];
  errorCode?: string;
  error?: string;
  checkedAtUtc: string;
}

export type BridgerEntityRole =
  | 'individual'
  | 'company'
  | 'client'
  | 'joint_client'
  | 'related'
  | 'shareholder'
  | 'director'
  | 'ubo'
  | 'adverse';

export interface BridgerSearchEntityInput {
  partyId: string;
  recordId?: number;
  name: string;
  entityType: 'Individual' | 'Business';
  role: BridgerEntityRole;
  firstName?: string;
  lastName?: string;
  country?: string;
  city?: string;
  fullAddress?: string;
  idNumber?: string;
  idType?: 'Passport' | 'National' | 'BusinessRegistrationNumber' | 'TaxID' | 'Other';
  dateOfBirth?: string;
  nationality?: string;
}

export interface BridgerNormalizedMatch {
  resultId?: string;
  runId?: string;
  recordId?: string;
  subjectPartyId: string;
  subjectName: string;
  subjectEntityType: 'Individual' | 'Business';
  listName: string;
  listSource:
    | 'UAE Local Terrorist List'
    | 'UN Consolidated List'
    | 'OFAC SDN List'
    | 'PEP Watchlist'
    | 'Adverse Media';
  matchedName: string;
  entityUniqueId?: string;
  matchScore: number;
  autoFalsePositive: boolean;
  reasonListed?: string;
  country?: string;
  identifiers: string[];
  categories: string[];
  suggestedDisposition: 'false_positive' | 'true_match' | 'unresolved';
  disposition: 'unresolved';
  evidenceSummary: string;
  bestNameScore?: number;
  entityType?: string;
  listPublishedDate?: string;
  aliases?: string[];
  addresses?: string[];
  datesOfBirth?: string[];
  sanctionsPrograms?: string[];
  pepPositions?: string[];
  adverseMediaItems?: string[];
  enforcementItems?: string[];
  comments?: string;
  additionalFields?: Array<{ label: string; value: string }>;
  dossier?: BridgerHitDossier;
}

export interface BridgerLiveSearchResult {
  ok: boolean;
  failClosedHold: boolean;
  protocol: 'SOAP 1.1';
  apiVersion: '12.1';
  correlationId: string;
  blockId?: string;
  searchEngineVersion?: string;
  searchNameUsed: string;
  writeResultsToDatabase: boolean;
  screenedAt: string;
  recordsProcessed: number;
  matches: BridgerNormalizedMatch[];
  recordStatuses: Array<{
    recordId?: string;
    resultId?: string;
    runId?: string;
    subjectPartyId: string;
    subjectName: string;
    status: string;
    recordStatus?: string;
    hasScreeningListMatches: boolean;
    matchCount: number;
  }>;
  auditStoredRef?: string;
  rateLimit?: BridgerRateLimitTelemetry;
  errorCode?: string;
  error?: string;
}

function cleanEnv(val?: string): string {
  const trimmed = (val ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isDisallowedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().trim().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '::1' ||
    h === '::' ||
    h === '0.0.0.0' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80:') ||
    h.startsWith('::ffff:')
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

function validateBaseOrigin(rawUrl: string): {
  ok: boolean;
  origin?: string;
  hostname?: string;
  error?: string;
} {
  if (!rawUrl) return { ok: false, error: 'BRIDGER_BASE_URL is not configured.' };
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'BRIDGER_BASE_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'BRIDGER_BASE_URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not embed credentials in BRIDGER_BASE_URL.' };
  }
  if (isDisallowedPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, or metadata hosts are not permitted.' };
  }
  return { ok: true, origin: parsed.origin, hostname: parsed.hostname };
}

function readEnvVarFlexible(targetKey: string): string {
  const exact = cleanEnv(process.env[targetKey]);
  if (exact) return exact;
  const normalizedTarget = targetKey.trim().toUpperCase();
  for (const [key, val] of Object.entries(process.env)) {
    if (key.trim().toUpperCase() === normalizedTarget) {
      const cleaned = cleanEnv(val);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function getSafeBridgerKeyNames(): string[] {
  return Object.keys(process.env)
    .filter((k) => /bridger/i.test(k))
    .map((k) => k.trim())
    .sort();
}

function decodeBase64Password(rawB64: string): string {
  const compact = rawB64.replace(/\s+/g, '');
  if (!compact) return '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return '';
  try {
    return Buffer.from(compact, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function getBridgerEnvKeyMap(environment: BridgerEnvironment) {
  if (environment === 'test') {
    return {
      baseUrl: 'BRIDGER_TEST_BASE_URL',
      clientId: 'BRIDGER_TEST_CLIENT_ID',
      userId: 'BRIDGER_TEST_USER_ID',
      password: 'BRIDGER_TEST_PASSWORD_B64' as const,
      searchName: 'BRIDGER_TEST_SEARCH_NAME',
    };
  }
  return {
    baseUrl: 'BRIDGER_BASE_URL',
    clientId: 'BRIDGER_CLIENT_ID',
    userId: 'BRIDGER_USER_ID',
    password: 'BRIDGER_PASSWORD_B64_V2' as const,
    searchName: 'BRIDGER_SEARCH_NAME_V2',
  };
}

function readBridgerEnvCredentials(environment: BridgerEnvironment = 'production') {
  const keys = getBridgerEnvKeyMap(environment);
  if (environment === 'test') {
    const baseUrl = readEnvVarFlexible(keys.baseUrl) || BRIDGER_TEST_DEFAULTS.baseUrl;
    const clientId = readEnvVarFlexible(keys.clientId) || BRIDGER_TEST_DEFAULTS.clientId;
    const explicitUserId = readEnvVarFlexible(keys.userId);
    const userId = explicitUserId || BRIDGER_TEST_DEFAULTS.userId;
    const rawPasswordB64 = readEnvVarFlexible(keys.password);
    const password = rawPasswordB64 ? decodeBase64Password(rawPasswordB64) : '';
    const passwordSource: 'BRIDGER_TEST_PASSWORD_B64' | 'missing' = password
      ? 'BRIDGER_TEST_PASSWORD_B64'
      : 'missing';
    const searchName = readEnvVarFlexible(keys.searchName) || BRIDGER_TEST_DEFAULTS.searchName;
    return {
      environment,
      keys,
      baseUrl,
      clientId,
      userId,
      userSource: (explicitUserId ? 'BRIDGER_TEST_USER_ID' : 'default') as 'BRIDGER_TEST_USER_ID' | 'default',
      password,
      rawPasswordB64,
      passwordSource,
      searchName,
      usingLegacyUsernameFallback: false,
      detectedKeys: getSafeBridgerKeyNames(),
    };
  }

  const baseUrl = readEnvVarFlexible(keys.baseUrl);
  const clientId = readEnvVarFlexible(keys.clientId);
  const explicitUserId = readEnvVarFlexible(keys.userId);
  const legacyUsername = readEnvVarFlexible('BRIDGER_USERNAME');
  const userId = explicitUserId || legacyUsername;

  const rawPasswordB64 = readEnvVarFlexible(keys.password);
  const password = rawPasswordB64 ? decodeBase64Password(rawPasswordB64) : '';
  const passwordSource: 'BRIDGER_PASSWORD_B64_V2' | 'missing' = password
    ? 'BRIDGER_PASSWORD_B64_V2'
    : 'missing';

  const searchName =
    readEnvVarFlexible('BRIDGER_SEARCH_NAME_V2') ||
    readEnvVarFlexible(keys.searchName) ||
    'List Screening';
  return {
    environment,
    keys,
    baseUrl,
    clientId,
    userId,
    userSource: (explicitUserId
      ? 'BRIDGER_USER_ID'
      : legacyUsername
        ? 'BRIDGER_USERNAME'
        : 'missing') as 'BRIDGER_USER_ID' | 'BRIDGER_USERNAME' | 'missing',
    password,
    rawPasswordB64,
    passwordSource,
    searchName,
    usingLegacyUsernameFallback: !explicitUserId && Boolean(legacyUsername),
    detectedKeys: getSafeBridgerKeyNames(),
  };
}

export function getBridgerSoapConfigStatus(
  environment: BridgerEnvironment = 'production'
): BridgerSoapConfigStatus {
  const env = readBridgerEnvCredentials(environment);
  const baseCheck = env.baseUrl ? validateBaseOrigin(env.baseUrl) : null;

  const missingForAuth: string[] = [];
  if (!env.baseUrl) missingForAuth.push(env.keys.baseUrl);
  else if (!baseCheck?.ok) missingForAuth.push(`${env.keys.baseUrl} (${baseCheck?.error || 'invalid'})`);
  if (!env.clientId) missingForAuth.push(env.keys.clientId);
  if (!env.userId) missingForAuth.push(env.keys.userId);
  if (!env.password) {
    missingForAuth.push(
      env.rawPasswordB64
        ? `${env.keys.password} (invalid Base64, len=${env.rawPasswordB64.length})`
        : env.keys.password
    );
  }

  const missingForScreening = [...missingForAuth];
  if (!env.searchName) missingForScreening.push(env.keys.searchName);

  const authConfigured = missingForAuth.length === 0;
  const screeningConfigured = missingForScreening.length === 0;

  return {
    environment,
    configured: screeningConfigured,
    authConfigured,
    screeningConfigured,
    baseHost: baseCheck?.ok ? baseCheck.hostname ?? null : null,
    clientId: env.clientId || (environment === 'test' ? BRIDGER_TEST_DEFAULTS.clientId : 'HouraniPartAE'),
    userId: env.userId || '',
    searchName: env.searchName || '',
    hasBaseUrl: Boolean(baseCheck?.ok),
    hasClientId: Boolean(env.clientId),
    hasUserId: Boolean(env.userId),
    hasPassword: Boolean(env.password),
    passwordSource: env.passwordSource,
    passwordEnvKey: env.keys.password,
    envKeysMap: env.keys,
    hasSearchName: Boolean(env.searchName),
    usingLegacyUsernameFallback: env.usingLegacyUsernameFallback,
    urlValidationError: baseCheck && !baseCheck.ok ? baseCheck.error : undefined,
    missingForAuth,
    missingForScreening,
    detectedKeys: env.detectedKeys,
  };
}

/**
 * Escapes XML special characters and strips invalid XML 1.0 control characters.
 */
function escapeXml(value: string): string {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildClientContextXml(clientId: string, password: string, userId: string): string {
  return `<svc:context>
    <svc:ClientID>${escapeXml(clientId)}</svc:ClientID>
    <svc:Password>${escapeXml(password)}</svc:Password>
    <svc:UserID>${escapeXml(userId)}</svc:UserID>
   </svc:context>`;
}

function buildSoapEnvelope(innerBodyXml: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:svc="${BRIDGER_NS}">
 <soapenv:Header/>
 <soapenv:Body>
  ${innerBodyXml}
 </soapenv:Body>
</soapenv:Envelope>`;
}

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  processEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (tagName) =>
    ARRAY_XML_TAGS.has(tagName),
});

const ARRAY_XML_TAGS = new Set([
  'ResultRecord',
  'WLMatch',
  'DataFileInfo',
  'Sanction',
  'PEP',
  'AdverseMedia',
  'Enforcement',
  'SOE',
  'WLIDMatch',
  'WLDOBMatch',
  'WLAddressMatch',
  'WLCitizenshipMatch',
  'long',
  'AuditItem',
]);

/**
 * Safely parses a SOAP XML payload while blocking DTD / external entity constructs (XXE defense).
 */
function safeParseSoapXml(rawXml: string): { ok: true; data: Record<string, any> } | { ok: false; error: string } {
  if (!rawXml || !rawXml.trim()) {
    return { ok: false, error: 'Empty XML response from Bridger Insight XG.' };
  }
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(rawXml)) {
    return { ok: false, error: 'Rejected unsafe XML response containing DTD/ENTITY declaration.' };
  }
  try {
    const parsed = xmlParser.parse(rawXml) as Record<string, any>;
    if (!parsed || typeof parsed !== 'object' || !parsed.Envelope) {
      return { ok: false, error: 'Malformed SOAP response envelope from Bridger Insight XG.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: 'Malformed XML response from Bridger Insight XG.' };
  }
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractSoapFault(envelope: Record<string, any>): { code: string; message: string } | null {
  const fault = envelope?.Body?.Fault;
  if (!fault || typeof fault !== 'object') return null;

  const serviceFault = fault?.detail?.ServiceFault;
  const faultType = typeof serviceFault?.Type === 'string' ? serviceFault.Type.trim() : '';

  const mappedMessages: Record<string, string> = {
    InvalidCredentials: 'Bridger rejected the configured ClientID, UserID, or Password.',
    AccessDenied: 'Bridger account does not have permission for this operation.',
    UserLocked: 'Bridger service account is locked. Contact your Bridger administrator.',
    UserDisabled: 'Bridger service account is disabled.',
    PasswordExpired: 'Bridger service account password has expired.',
    MustChangePassword: 'Bridger requires a password change before API access can continue.',
    UnsupportedVersion: 'Bridger API version 12.1 is not enabled for this tenant.',
    WatchlistsExpired: 'Bridger watchlist subscription has expired.',
    FreeTrialLapsed: 'Bridger trial access has lapsed.',
  };

  const rawDetail =
    typeof serviceFault?.Message === 'string' && serviceFault.Message.trim()
      ? serviceFault.Message
      : typeof fault?.faultstring === 'string' && fault.faultstring.trim()
        ? fault.faultstring
        : '';
  const sanitizedDetail = rawDetail
    .replace(/&#x0?d;|&#x0?a;|&#13;|&#10;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(at\s+[A-Za-z0-9_.]+\s*\(|---\s*End of)[\s\S]*$/i, '')
    .replace(/(password|secret|token)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .trim()
    .slice(0, 240);

  if (faultType && mappedMessages[faultType]) {
    return { code: faultType, message: mappedMessages[faultType] };
  }

  return {
    code: faultType || 'SoapFault',
    message:
      faultType === 'Error'
        ? sanitizedDetail
          ? `Bridger service fault: ${sanitizedDetail}`
          : 'Bridger returned a service fault while processing the request.'
        : sanitizedDetail
          ? `Bridger SOAP fault: ${sanitizedDetail}`
          : 'Bridger returned a SOAP fault. Verify account permissions and search configuration.',
  };
}

async function postBridgerSoap(params: {
  origin: string;
  endpointPath: string;
  soapAction: string;
  envelopeXml: string;
  timeoutMs?: number;
  secretsToRedact: string[];
  environment?: BridgerEnvironment;
}): Promise<
  | { ok: true; status: number; rawXml: string; envelope: Record<string, any>; rateLimit: BridgerRateLimitTelemetry }
  | { ok: false; status: number | null; code: string; message: string; rawXml?: string; rateLimit?: BridgerRateLimitTelemetry }
> {
  const envName: BridgerEnvironment = params.environment ?? 'production';
  if (!isCleanSoapActionUri(params.soapAction)) {
    return {
      ok: false,
      status: null,
      code: 'InvalidSoapAction',
      message: 'Blocked invalid or contaminated SOAPAction header before sending.',
    };
  }
  const url = `${params.origin}${params.endpointPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: `"${params.soapAction}"`,
        Accept: 'text/xml',
      },
      body: params.envelopeXml,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    const isAbort = (err as Error).name === 'AbortError';
    return {
      ok: false,
      status: null,
      code: isAbort ? 'Timeout' : 'NetworkError',
      message: isAbort
        ? 'Connection to Bridger Insight XG timed out.'
        : 'Could not reach Bridger Insight XG over HTTPS.',
    };
  } finally {
    clearTimeout(timer);
  }

  const rateLimit = captureBridgerHeaders(res, envName);
  const rawXml = await res.text().catch(() => '');

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      code: res.status === 401 ? 'Unauthorized' : 'AccessDenied',
      rateLimit,
      message:
        res.status === 401
          ? 'Unauthorized access to Bridger Insight XG (HTTP 401). Did not retry to prevent lockout.'
          : 'Access denied by Bridger Insight XG (HTTP 403). Verify account permissions.',
    };
  }

  if (res.status === 429) {
    return {
      ok: false,
      status: 429,
      code: 'RateLimited',
      rateLimit,
      message: `Bridger Insight XG rate limit exceeded (HTTP 429)${rateLimit.retryAfter ? ` - retry after ${rateLimit.retryAfter}s` : ''}. Request held (fail-closed).`,
    };
  }

  if (res.status === 404) {
    return {
      ok: false,
      status: 404,
      code: 'NotFound',
      rateLimit,
      message: `Bridger SOAP endpoint not found (HTTP 404): ${params.endpointPath}.`,
    };
  }

  // Try parsing SOAP XML even on HTTP 500 because WCF returns SOAP Faults with HTTP 500
  const parsed = safeParseSoapXml(rawXml);
  if (!parsed.ok) {
    return {
      ok: false,
      status: res.status,
      code: res.status >= 500 ? `HTTP_${res.status}` : 'MalformedXml',
      rateLimit,
      message:
        res.status >= 500
          ? `Bridger Insight XG returned HTTP ${res.status} without a readable SOAP fault.`
          : parsed.error,
    };
  }

  const fault = extractSoapFault(parsed.data.Envelope);
  if (fault) {
    return {
      ok: false,
      status: res.status,
      code: fault.code,
      rateLimit,
      message: redactAllSecrets(fault.message, params.secretsToRedact),
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      code: `HTTP_${res.status}`,
      rateLimit,
      message: `Bridger Insight XG returned HTTP ${res.status}.`,
    };
  }

  return { ok: true, status: res.status, rawXml, envelope: parsed.data.Envelope, rateLimit };
}

/**
 * Verified read-only SOAP 1.1 Account authentication check.
 * Executes IAccount/GetDaysUntilPasswordExpires and parses GetDaysUntilPasswordExpiresResult.
 * Never logs credentials or populated SOAP XML, and never retries on auth failures.
 */
export async function testBridgerConnection(
  environment: BridgerEnvironment = 'production'
): Promise<BridgerConnectionTestResult> {
  const checkedAtUtc = new Date().toISOString();
  const status = getBridgerSoapConfigStatus(environment);
  const env = readBridgerEnvCredentials(environment);

  if (!status.authConfigured) {
    const keyInfo =
      status.detectedKeys.length > 0
        ? ` Detected BRIDGER keys: ${status.detectedKeys.join(', ')}.`
        : ' No BRIDGER_* environment keys detected.';
    return {
      connected: false,
      environment,
      service: 'Bridger Insight XG',
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      authentication: 'Not Configured',
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s): ${status.missingForAuth.join(', ')}.${keyInfo}`,
      checkedAtUtc,
    };
  }

  const baseCheck = validateBaseOrigin(env.baseUrl);
  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      connected: false,
      environment,
      service: 'Bridger Insight XG',
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      authentication: 'Not Configured',
      errorCode: 'InvalidBaseUrl',
      error: baseCheck.error || `${env.keys.baseUrl} is invalid.`,
      checkedAtUtc,
    };
  }

  const envelopeXml = buildSoapEnvelope(
    `<svc:GetDaysUntilPasswordExpires>
   ${buildClientContextXml(env.clientId, env.password, env.userId)}
  </svc:GetDaysUntilPasswordExpires>`
  );

  const soapRes = await postBridgerSoap({
    origin: baseCheck.origin,
    endpointPath: BRIDGER_ENDPOINTS.account,
    soapAction: BRIDGER_SOAP_ACTIONS.getDaysUntilPasswordExpires,
    envelopeXml,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    secretsToRedact: [env.password, env.rawPasswordB64].filter(Boolean),
    environment,
  });

  if (!soapRes.ok) {
    const rawPw = process.env[env.keys.password] ?? '';
    const trimmedPw = rawPw.trim();
    const wasWrappedInQuotes =
      trimmedPw.length >= 2 &&
      ((trimmedPw.startsWith('"') && trimmedPw.endsWith('"')) ||
        (trimmedPw.startsWith("'") && trimmedPw.endsWith("'")));
    return {
      connected: false,
      environment,
      service: 'Bridger Insight XG',
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      authentication: 'Failed',
      errorCode: soapRes.code,
      error: soapRes.message,
      diagnostics:
        soapRes.code === 'InvalidCredentials' || soapRes.code === 'Unauthorized'
          ? {
              clientIdLength: env.clientId.length,
              userIdLength: env.userId.length,
              passwordLength: env.password.length,
              passwordRawLength: rawPw.length,
              passwordSource: env.passwordSource,
              hasXmlEntitySequence: /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/i.test(rawPw),
              hasRawXmlSpecialChar: /[&<>"']/.test(env.password),
              wasWrappedInQuotes,
              hasLeadingOrTrailingWhitespace: rawPw !== trimmedPw,
              userSource: env.userSource,
              hasLegacyUsernameEnv: environment === 'production' && Boolean(process.env.BRIDGER_USERNAME),
              envKeys: env.detectedKeys,
            }
          : undefined,
      checkedAtUtc,
    };
  }

  const rawResult =
    soapRes.envelope?.Body?.GetDaysUntilPasswordExpiresResponse?.GetDaysUntilPasswordExpiresResult;
  if (rawResult === undefined || rawResult === null || String(rawResult).trim() === '') {
    return {
      connected: false,
      environment,
      service: 'Bridger Insight XG',
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      authentication: 'Failed',
      errorCode: 'MalformedResponse',
      error: 'Bridger response did not include GetDaysUntilPasswordExpiresResult.',
      checkedAtUtc,
    };
  }

  const expiryDays = Number.parseInt(String(rawResult).trim(), 10);
  if (!Number.isFinite(expiryDays)) {
    return {
      connected: false,
      environment,
      service: 'Bridger Insight XG',
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      authentication: 'Failed',
      errorCode: 'MalformedResponse',
      error: 'GetDaysUntilPasswordExpiresResult was not a valid integer.',
      checkedAtUtc,
    };
  }

  return {
    connected: true,
    environment,
    service: 'Bridger Insight XG',
    protocol: 'SOAP 1.1',
    apiVersion: '12.1',
    authentication: 'Verified',
    passwordExpiresInDays: expiryDays,
    checkedAtUtc,
  };
}

/**
 * Read-only ISearch/GetDataFileList call to verify ISearch permissions and available watchlists
 * without running a billable screening search.
 */
export async function getBridgerDataFileList(
  environment: BridgerEnvironment = 'production'
): Promise<BridgerDataFileListResult> {
  const checkedAtUtc = new Date().toISOString();
  const status = getBridgerSoapConfigStatus(environment);
  const env = readBridgerEnvCredentials(environment);

  if (!status.authConfigured) {
    return {
      ok: false,
      apiVersion: '12.1',
      protocol: 'SOAP 1.1',
      files: [],
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s): ${status.missingForAuth.join(', ')}.`,
      checkedAtUtc,
    };
  }

  const baseCheck = validateBaseOrigin(env.baseUrl);
  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      ok: false,
      apiVersion: '12.1',
      protocol: 'SOAP 1.1',
      files: [],
      errorCode: 'InvalidBaseUrl',
      error: baseCheck.error || `${env.keys.baseUrl} is invalid.`,
      checkedAtUtc,
    };
  }

  const envelopeXml = buildSoapEnvelope(
    `<svc:GetDataFileList>
   ${buildClientContextXml(env.clientId, env.password, env.userId)}
  </svc:GetDataFileList>`
  );

  const soapRes = await postBridgerSoap({
    origin: baseCheck.origin,
    endpointPath: BRIDGER_ENDPOINTS.search,
    soapAction: BRIDGER_SOAP_ACTIONS.getDataFileList,
    envelopeXml,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    secretsToRedact: [env.password],
    environment,
  });

  if (!soapRes.ok) {
    return {
      ok: false,
      apiVersion: '12.1',
      protocol: 'SOAP 1.1',
      files: [],
      errorCode: soapRes.code,
      error: soapRes.message,
      checkedAtUtc,
    };
  }

  const rawFiles = asArray<Record<string, any>>(
    soapRes.envelope?.Body?.GetDataFileListResponse?.GetDataFileListResult?.DataFileInfo
  );

  const files: BridgerDataFileItem[] = rawFiles.map((f) => ({
    id: String(f.ID ?? ''),
    name: String(f.Name ?? ''),
    type: String(f.Type ?? ''),
    description: String(f.Description ?? ''),
    custom: String(f.Custom).toLowerCase() === 'true',
    fileDate: typeof f.FileDate === 'string' ? f.FileDate : undefined,
    publishedDate: typeof f.PublishedDate === 'string' ? f.PublishedDate : undefined,
  }));

  return {
    ok: true,
    apiVersion: '12.1',
    protocol: 'SOAP 1.1',
    files,
    checkedAtUtc,
  };
}

function classifyListSource(fileName: string, categories: string[]): BridgerNormalizedMatch['listSource'] {
  const hay = `${fileName} ${categories.join(' ')}`.toLowerCase();
  if (hay.includes('uae') || hay.includes('eocn') || hay.includes('terrorist')) {
    return 'UAE Local Terrorist List';
  }
  if (hay.includes('ofac') || hay.includes('sdn')) {
    return 'OFAC SDN List';
  }
  if (hay.includes('un ') || hay.includes('united nations') || hay.includes('unsc')) {
    return 'UN Consolidated List';
  }
  if (hay.includes('pep') || hay.includes('soe') || hay.includes('politically')) {
    return 'PEP Watchlist';
  }
  if (hay.includes('adverse') || hay.includes('media') || hay.includes('news')) {
    return 'Adverse Media';
  }
  return 'UN Consolidated List';
}

function saveEncryptedBridgerAuditResponse(correlationId: string, payload: {
  correlationId: string;
  screenedAt: string;
  searchName: string;
  blockId?: string;
  searchEngineVersion?: string;
  recordCount: number;
  rawResponseXml: string;
  secretsToRedact: string[];
}): string | undefined {
  try {
    const safeId = correlationId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || `scr-${Date.now()}`;
    fs.mkdirSync(BRIDGER_AUDIT_DIR, { recursive: true, mode: 0o700 });
    const filePath = path.resolve(BRIDGER_AUDIT_DIR, `${safeId}.json`);
    if (!filePath.startsWith(BRIDGER_AUDIT_DIR + path.sep)) return undefined;
    // Never store outbound SOAP request XML (which contains credentials); store sanitized response only.
    const sanitizedXml = redactAllSecrets(payload.rawResponseXml, payload.secretsToRedact);
    writeEncryptedTextFileAtomic(
      filePath,
      JSON.stringify({
        correlationId: payload.correlationId,
        screenedAt: payload.screenedAt,
        searchName: payload.searchName,
        blockId: payload.blockId,
        searchEngineVersion: payload.searchEngineVersion,
        recordCount: payload.recordCount,
        responseXml: sanitizedXml,
      })
    );
    return safeId;
  } catch {
    return undefined;
  }
}

/**
 * Executes verified Bridger Insight XG 12.1 ISearch/Search over SOAP 1.1.
 * Uses BRIDGER_SEARCH_NAME as PredefinedSearchName and supports Individuals & Businesses.
 * Potential matches are NEVER auto-cleared (disposition is always 'unresolved').
 */
export async function screenEntitiesViaBridgerSoap(params: {
  entities: BridgerSearchEntityInput[];
  correlationId?: string;
  clientReference?: string;
  writeResultsToDatabase?: boolean;
  environment?: BridgerEnvironment;
  searchNameOverride?: string;
}): Promise<BridgerLiveSearchResult> {
  const environment: BridgerEnvironment = params.environment ?? 'production';
  const screenedAt = new Date().toISOString();
  const correlationId = params.correlationId || `corr-brg-${crypto.randomUUID().slice(0, 8)}`;
  const status = getBridgerSoapConfigStatus(environment);
  const env = readBridgerEnvCredentials(environment);
  const effectiveSearchName = (params.searchNameOverride ?? '').trim() || env.searchName;
  const writeResultsToDatabase = Boolean(params.writeResultsToDatabase);

  if (!status.screeningConfigured && !effectiveSearchName) {
    return {
      ok: false,
      failClosedHold: true,
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      correlationId,
      searchNameUsed: effectiveSearchName || '',
      writeResultsToDatabase,
      screenedAt,
      recordsProcessed: 0,
      matches: [],
      recordStatuses: [],
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s) for Bridger screening: ${status.missingForScreening.join(', ')}.`,
    };
  }
  if (!status.configured) {
    return {
      ok: false,
      failClosedHold: true,
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      correlationId,
      searchNameUsed: effectiveSearchName || '',
      writeResultsToDatabase,
      screenedAt,
      recordsProcessed: 0,
      matches: [],
      recordStatuses: [],
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s) for Bridger authentication: ${status.missingForAuth.join(', ')}.`,
    };
  }

  const cleanEntities = params.entities.filter((e) => e.name && e.name.trim().length > 0);
  if (cleanEntities.length === 0) {
    return {
      ok: false,
      failClosedHold: false,
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      correlationId,
      searchNameUsed: effectiveSearchName,
      writeResultsToDatabase,
      screenedAt,
      recordsProcessed: 0,
      matches: [],
      recordStatuses: [],
      errorCode: 'EmptyInput',
      error: 'At least one entity name is required for Bridger screening.',
    };
  }

  const baseCheck = validateBaseOrigin(env.baseUrl);
  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      ok: false,
      failClosedHold: true,
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      correlationId,
      searchNameUsed: effectiveSearchName,
      writeResultsToDatabase,
      screenedAt,
      recordsProcessed: 0,
      matches: [],
      recordStatuses: [],
      errorCode: 'InvalidBaseUrl',
      error: baseCheck.error || 'BRIDGER_BASE_URL is invalid.',
    };
  }

  const recordMap = new Map<string, BridgerSearchEntityInput>();
  const recordsXml = cleanEntities
    .map((entity, idx) => {
      const recordId = entity.recordId ?? idx + 1;
      recordMap.set(String(recordId), entity);

      const nameParts: string[] = [];
      if (entity.entityType === 'Individual' && entity.firstName) {
        nameParts.push(`<svc:First>${escapeXml(entity.firstName)}</svc:First>`);
      }
      nameParts.push(`<svc:Full>${escapeXml(entity.name.trim())}</svc:Full>`);
      if (entity.entityType === 'Individual' && entity.lastName) {
        nameParts.push(`<svc:Last>${escapeXml(entity.lastName)}</svc:Last>`);
      }

      const addressXml =
        entity.fullAddress || entity.city || entity.country
          ? `<svc:Addresses>
      <svc:InputAddress>
       ${entity.city ? `<svc:City>${escapeXml(entity.city)}</svc:City>` : ''}
       ${entity.country ? `<svc:Country>${escapeXml(entity.country)}</svc:Country>` : ''}
       ${entity.fullAddress ? `<svc:FullAddress>${escapeXml(entity.fullAddress)}</svc:FullAddress>` : ''}
       <svc:Type>Current</svc:Type>
      </svc:InputAddress>
     </svc:Addresses>`
          : '';

      const idsXml = entity.idNumber
        ? `<svc:IDs>
      <svc:InputID>
       <svc:Number>${escapeXml(entity.idNumber)}</svc:Number>
       <svc:Type>${escapeXml(entity.idType || 'Other')}</svc:Type>
      </svc:InputID>
     </svc:IDs>`
        : '';

      const infoItems: string[] = [];
      if (entity.dateOfBirth) {
        infoItems.push(
          `<svc:InputAdditionalInfo><svc:Type>DOB</svc:Type><svc:Value>${escapeXml(entity.dateOfBirth)}</svc:Value></svc:InputAdditionalInfo>`
        );
      }
      if (entity.nationality) {
        infoItems.push(
          `<svc:InputAdditionalInfo><svc:Type>Nationality</svc:Type><svc:Value>${escapeXml(entity.nationality)}</svc:Value></svc:InputAdditionalInfo>`
        );
      }
      const addInfoXml =
        infoItems.length > 0 ? `<svc:AdditionalInfo>${infoItems.join('')}</svc:AdditionalInfo>` : '';

      return `<svc:InputRecord>
     <svc:Entity>
      ${addInfoXml}
      ${addressXml}
      <svc:EntityType>${entity.entityType}</svc:EntityType>
      ${idsXml}
      <svc:Name>
       ${nameParts.join('\n       ')}
      </svc:Name>
     </svc:Entity>
     <svc:RecordID>${recordId}</svc:RecordID>
    </svc:InputRecord>`;
    })
    .join('\n    ');

  const safeClientRef = (params.clientReference || correlationId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);

  const envelopeXml = buildSoapEnvelope(
    `<svc:Search>
   <svc:context>
    <svc:ClientID>${escapeXml(env.clientId)}</svc:ClientID>
    <svc:ClientReference>${escapeXml(safeClientRef)}</svc:ClientReference>
    <svc:Password>${escapeXml(env.password)}</svc:Password>
    <svc:UserID>${escapeXml(env.userId)}</svc:UserID>
   </svc:context>
   <svc:config>
    <svc:PredefinedSearchName>${escapeXml(effectiveSearchName)}</svc:PredefinedSearchName>
    <svc:WriteResultsToDatabase>${writeResultsToDatabase ? 'true' : 'false'}</svc:WriteResultsToDatabase>
   </svc:config>
   <svc:input>
    <svc:BlockID>${escapeXml(correlationId)}</svc:BlockID>
    <svc:Records>
     ${recordsXml}
    </svc:Records>
   </svc:input>
  </svc:Search>`
  );

  const soapRes = await postBridgerSoap({
    origin: baseCheck.origin,
    endpointPath: BRIDGER_ENDPOINTS.search,
    soapAction: BRIDGER_SOAP_ACTIONS.search,
    envelopeXml,
    timeoutMs: SEARCH_TIMEOUT_MS,
    secretsToRedact: [env.password],
    environment,
  });

  if (!soapRes.ok) {
    return {
      ok: false,
      failClosedHold: true,
      protocol: 'SOAP 1.1',
      apiVersion: '12.1',
      correlationId,
      searchNameUsed: effectiveSearchName,
      writeResultsToDatabase,
      screenedAt,
      recordsProcessed: 0,
      matches: [],
      recordStatuses: [],
      errorCode: soapRes.code,
      error: soapRes.message,
    };
  }

  const searchResult = soapRes.envelope?.Body?.SearchResponse?.SearchResult;
  const blockId = typeof searchResult?.BlockID === 'string' ? searchResult.BlockID : undefined;
  const searchEngineVersion =
    typeof searchResult?.SearchEngineVersion === 'string' ? searchResult.SearchEngineVersion : undefined;
  const resultRecords = asArray<Record<string, any>>(searchResult?.Records?.ResultRecord);

  const auditStoredRef = saveEncryptedBridgerAuditResponse(correlationId, {
    correlationId,
    screenedAt,
    searchName: effectiveSearchName,
    blockId,
    searchEngineVersion,
    recordCount: resultRecords.length,
    rawResponseXml: soapRes.rawXml,
    secretsToRedact: [env.password],
  });

  const matches: BridgerNormalizedMatch[] = [];
  const recordStatuses: BridgerLiveSearchResult['recordStatuses'] = [];

  for (let idx = 0; idx < resultRecords.length; idx += 1) {
    const rec = resultRecords[idx];
    const recIdStr = rec.Record !== undefined ? String(rec.Record) : String(idx + 1);
    const inputEntity = recordMap.get(recIdStr) ?? cleanEntities[idx] ?? cleanEntities[0];
    const resultId = rec.ResultID !== undefined ? String(rec.ResultID) : undefined;
    const runId = rec.RunID !== undefined ? String(rec.RunID) : undefined;
    const wlStatus = String(rec.Watchlist?.Status ?? 'NotSearched');
    const wlMatches = asArray<Record<string, any>>(rec.Watchlist?.Matches?.WLMatch);

    recordStatuses.push({
      recordId: recIdStr,
      resultId,
      runId,
      subjectPartyId: inputEntity.partyId,
      subjectName: inputEntity.name,
      status: wlStatus,
      recordStatus: typeof rec.RecordStatus === 'string' ? rec.RecordStatus : undefined,
      hasScreeningListMatches: String(rec.HasScreeningListMatches).toLowerCase() === 'true',
      matchCount: wlMatches.length,
    });

    const extractText = (val: unknown): string => {
      if (val === undefined || val === null) return '';
      if (typeof val === 'string') return val.trim();
      if (typeof val === 'number' || typeof val === 'boolean') return String(val);
      if (typeof val === 'object' && '#text' in (val as Record<string, unknown>)) {
        return String((val as Record<string, unknown>)['#text'] ?? '').trim();
      }
      return '';
    };
    const uniqLimit = (items: string[], max = 25): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const raw of items) {
        const s = raw.replace(/\s+/g, ' ').trim();
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        out.push(s);
        if (out.length >= max) break;
      }
      return out;
    };

    const formatEntityName = (nameObj: unknown): string => {
      if (!nameObj) return '';
      if (typeof nameObj === 'string') return nameObj.trim();
      if (typeof nameObj === 'object') {
        const n = nameObj as Record<string, unknown>;
        const full = extractText(n.Full);
        if (full) return full;
        return [extractText(n.Title), extractText(n.First), extractText(n.Middle), extractText(n.Last), extractText(n.Generation)]
          .filter(Boolean)
          .join(' ')
          .trim();
      }
      return '';
    };
    const isSafeHttpUrl = (val: string): boolean => /^https?:\/\//i.test(val.trim());
    const decodeXmlEntities = (val: string): string =>
      val
        .replace(/(?:&#x0?d;|&#13;|\r)(?:&#x0?a;|&#10;|\n)/gi, '\n')
        .replace(/&#x0?d;|&#x0?a;|&#13;|&#10;|\r/gi, '\n')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/\n{3,}/g, '\n\n');
    const shortDate = (val?: string): string | undefined => {
      if (!val) return undefined;
      const trimmed = val.trim();
      if (!trimmed) return undefined;
      const mDate = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (mDate) return `${mDate[2]}/${mDate[3]}/${mDate[1]}`;
      return trimmed;
    };

    for (const m of wlMatches) {
      const ed = (m.EntityDetails && typeof m.EntityDetails === 'object' ? m.EntityDetails : {}) as Record<string, any>;
      const fileObj = (m.File && typeof m.File === 'object' ? m.File : {}) as Record<string, any>;
      const listName = extractText(fileObj.Name) || 'Bridger Watchlist';
      const fileBuildRaw = extractText(fileObj.Build) || undefined;
      const listPublishedDate = extractText(fileObj.Published) || extractText(fileObj.PublishedDate) || undefined;

      const sanctionsRaw = asArray<Record<string, any>>(m.Sanctions?.Sanction);
      const pepsRaw = asArray<Record<string, any>>(m.PEPs?.PEP);
      const adverseRaw = asArray<Record<string, any>>(m.AdverseMedias?.AdverseMedia);
      const enforcementRaw = asArray<Record<string, any>>(m.Enforcements?.Enforcement);
      const soeRaw = asArray<Record<string, any>>(m.SOEs?.SOE);
      const otherSegRaw = asArray<Record<string, any>>(m.OtherSegments?.OtherSegment);
      const relationshipsRaw = asArray<Record<string, any>>(m.Relationships?.Relationship);
      const sourceItemsRaw = asArray<Record<string, any>>(m.SourceItems?.SourceItem);

      const categories: string[] = [];
      if (sanctionsRaw.length > 0) categories.push('Sanctions');
      if (pepsRaw.length > 0) categories.push('PEP');
      if (adverseRaw.length > 0) categories.push('Adverse Media');
      if (enforcementRaw.length > 0) categories.push('Enforcement');
      if (soeRaw.length > 0) categories.push('SOE');
      if (otherSegRaw.length > 0) categories.push('Other');

      const entityScore = Number.parseInt(String(m.EntityScore ?? m.BestNameScore ?? 0), 10) || 0;
      const bestNameScoreParsed = Number.parseInt(String(m.BestNameScore ?? ''), 10);
      const bestNameScore = Number.isFinite(bestNameScoreParsed) ? bestNameScoreParsed : undefined;
      const autoFalsePositive = String(m.AutoFalsePositive).toLowerCase() === 'true';

      // Match-level IDs (WLIDMatch: Type, InputValue, ListValue, Score)
      const wlIdMatches = asArray<Record<string, any>>(m.IDs?.WLIDMatch);
      // Full entity profile IDs (EntityDetails.IDs.EntityID: Number, Label, Type, Issuer)
      const entityIdsRaw = asArray<Record<string, any>>(ed.IDs?.EntityID);
      const dossierIds: NonNullable<BridgerHitDossier['ids']> = [];
      const seenIdKeys = new Set<string>();
      for (const i of entityIdsRaw) {
        const num = extractText(i.Number);
        if (!num) continue;
        const type = extractText(i.Label) || extractText(i.Type) || undefined;
        const k = `${num}|${type ?? ''}`.toLowerCase();
        if (seenIdKeys.has(k)) continue;
        seenIdKeys.add(k);
        const matchRow = wlIdMatches.find((w) => extractText(w.ListValue) === num);
        dossierIds.push({
          number: num,
          label: extractText(i.Label) || undefined,
          type: extractText(i.Type) || undefined,
          issuer: extractText(i.Issuer) || undefined,
          score: matchRow && matchRow.Score !== undefined ? Number(matchRow.Score) : undefined,
          inputValue: matchRow ? extractText(matchRow.InputValue) || undefined : undefined,
        });
      }
      for (const w of wlIdMatches) {
        const val = extractText(w.ListValue) || extractText(w.Number);
        if (!val) continue;
        const type = extractText(w.Type) || undefined;
        const k = `${val}|${type ?? ''}`.toLowerCase();
        if (seenIdKeys.has(k)) continue;
        seenIdKeys.add(k);
        dossierIds.push({
          number: val,
          type,
          score: w.Score !== undefined ? Number(w.Score) : undefined,
          inputValue: extractText(w.InputValue) || undefined,
        });
      }
      const ids = uniqLimit(
        dossierIds.map((i) => `${i.number}${i.label || i.type ? ` (${i.label || i.type})` : ''}`)
      );

      // AKAs (EntityDetails.AKAs.EntityAKA: Name, Type, Category, ScriptType)
      const akaNames: NonNullable<BridgerHitDossier['akaNames']> = [];
      const seenAkas = new Set<string>();
      for (const a of asArray<Record<string, any>>(ed.AKAs?.EntityAKA)) {
        const name = formatEntityName(a.Name) || extractText(a);
        if (!name) continue;
        const type = extractText(a.Type) || undefined;
        const category = extractText(a.Category) || undefined;
        const scriptType = extractText(a.ScriptType) || undefined;
        const key = `${name}|${type ?? ''}|${scriptType ?? ''}`.toLowerCase();
        if (seenAkas.has(key)) continue;
        seenAkas.add(key);
        akaNames.push({ name, type, category, scriptType });
        if (akaNames.length >= 40) break;
      }
      const aliases = uniqLimit(akaNames.map((a) => a.name), 30);

      // Addresses (EntityDetails.Addresses.EntityAddress + WLAddressMatch)
      const wlAddrMatches = asArray<Record<string, any>>(m.Addresses?.WLAddressMatch);
      const dossierAddresses: NonNullable<BridgerHitDossier['addresses']> = [];
      const seenAddrs = new Set<string>();
      for (const a of asArray<Record<string, any>>(ed.Addresses?.EntityAddress)) {
        const formatted = [
          extractText(a.Street1),
          extractText(a.Street2),
          extractText(a.City),
          extractText(a.StateProvinceDistrict),
          extractText(a.PostalCode),
          extractText(a.Country),
        ]
          .filter(Boolean)
          .join(', ');
        if (!formatted) continue;
        const type = extractText(a.Type) || undefined;
        const category = extractText(a.Category) || undefined;
        const key = `${formatted}|${type ?? ''}`.toLowerCase();
        if (seenAddrs.has(key)) continue;
        seenAddrs.add(key);
        dossierAddresses.push({ formatted, type, category });
        if (dossierAddresses.length >= 25) break;
      }
      for (const w of wlAddrMatches) {
        const val = extractText(w.ListValue);
        if (!val) continue;
        const type = extractText(w.Type) || undefined;
        const key = `${val}|${type ?? ''}`.toLowerCase();
        if (seenAddrs.has(key)) continue;
        seenAddrs.add(key);
        dossierAddresses.push({
          formatted: val,
          type,
          score: w.Score !== undefined ? Number(w.Score) : undefined,
        });
      }
      const addresses = uniqLimit(
        dossierAddresses.map((a) => `${a.formatted}${a.type ? ` (${a.type})` : ''}`)
      );

      // Citizenships / Nationalities + AdditionalInfo
      const addInfoRaw = asArray<Record<string, any>>(ed.AdditionalInfo?.EntityAdditionalInfo);
      const nationalities: NonNullable<BridgerHitDossier['nationalities']> = [];
      const seenNat = new Set<string>();
      for (const c of asArray<Record<string, any>>(m.Citizenships?.WLCitizenshipMatch)) {
        const val = extractText(c.ListValue) || extractText(c);
        if (!val || seenNat.has(val.toLowerCase())) continue;
        seenNat.add(val.toLowerCase());
        nationalities.push({
          value: val,
          type: 'Nationality',
          score: c.Score !== undefined ? Number(c.Score) : undefined,
        });
      }
      for (const info of addInfoRaw) {
        const t = extractText(info.Type);
        const v = extractText(info.Value);
        if (!v) continue;
        if (/nationality|citizenship/i.test(t) && !seenNat.has(v.toLowerCase())) {
          seenNat.add(v.toLowerCase());
          nationalities.push({ value: v, type: t || 'Nationality' });
        }
      }
      for (const ca of asArray<Record<string, any>>(m.CountryAssociations?.CountryAssociation)) {
        const cName = extractText(ca.Country);
        const cType = extractText(ca.Type);
        if (cName && /nationality|citizenship/i.test(cType) && !seenNat.has(cName.toLowerCase())) {
          seenNat.add(cName.toLowerCase());
          nationalities.push({ value: cName, type: cType });
        }
      }

      // DOBs (WLDOBMatch + AdditionalInfo)
      const dobs: NonNullable<BridgerHitDossier['dobs']> = [];
      const seenDob = new Set<string>();
      for (const d of asArray<Record<string, any>>(m.DOBs?.WLDOBMatch)) {
        const val = extractText(d.ListValue) || extractText(d.Date) || extractText(d);
        if (!val || seenDob.has(val.toLowerCase())) continue;
        seenDob.add(val.toLowerCase());
        dobs.push({ value: val, score: d.Score !== undefined ? Number(d.Score) : undefined });
      }
      for (const info of addInfoRaw) {
        const t = extractText(info.Type);
        const v = extractText(info.Value);
        if (v && /dob|birth/i.test(t) && !seenDob.has(v.toLowerCase())) {
          seenDob.add(v.toLowerCase());
          dobs.push({ value: v });
        }
      }
      const datesOfBirth = uniqLimit(dobs.map((d) => d.value));

      // Phones (EntityDetails.Phones.EntityPhone + WLPhoneMatch)
      const phones: NonNullable<BridgerHitDossier['phones']> = [];
      const seenPhones = new Set<string>();
      for (const p of asArray<Record<string, any>>(ed.Phones?.EntityPhone)) {
        const num = extractText(p.Number);
        if (!num || seenPhones.has(num)) continue;
        seenPhones.add(num);
        phones.push({ number: num, type: extractText(p.Type) || undefined });
      }
      for (const p of asArray<Record<string, any>>(m.Phones?.WLPhoneMatch)) {
        const num = extractText(p.ListValue);
        if (!num || seenPhones.has(num)) continue;
        seenPhones.add(num);
        phones.push({ number: num, type: extractText(p.Type) || undefined });
      }

      // Segments (exact match for Bridger portal Segments table)
      const segments: NonNullable<BridgerHitDossier['segments']> = [];
      for (const s of sanctionsRaw) {
        const subCats = uniqLimit(asArray<unknown>(s.SubCategories?.string).map(extractText));
        segments.push({
          segment: 'Sanctions',
          country: extractText(s.Country) || undefined,
          source: extractText(s.Source) || undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(s.DateModified)),
        });
      }
      for (const p of pepsRaw) {
        const subCats = uniqLimit(asArray<unknown>(p.SubCategories?.string).map(extractText));
        const roleDetail = [extractText(p.GoverningRole), extractText(p.GoverningInstitution), extractText(p.Status)]
          .filter(Boolean)
          .join(' - ');
        segments.push({
          segment: 'PEP',
          country: extractText(p.Country) || undefined,
          source: extractText(p.Source) || undefined,
          detail: roleDetail || undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(p.DateModified)),
        });
      }
      for (const e of enforcementRaw) {
        const subCats = uniqLimit(asArray<unknown>(e.SubCategories?.string).map(extractText));
        segments.push({
          segment: 'Enforcement',
          country: extractText(e.Country) || undefined,
          source: extractText(e.Source) || undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(e.DateModified)),
        });
      }
      for (const a of adverseRaw) {
        const subCats = uniqLimit(asArray<unknown>(a.SubCategories?.string).map(extractText));
        segments.push({
          segment: 'Adverse Media',
          source: extractText(a.Source) || undefined,
          detail: extractText(a.Description) || undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(a.DateModified)),
        });
      }
      for (const soe of soeRaw) {
        const subCats = uniqLimit(asArray<unknown>(soe.SubCategories?.string).map(extractText));
        const domains = uniqLimit(asArray<unknown>(soe.Domain?.string).map(extractText));
        segments.push({
          segment: 'SOE',
          source: extractText(soe.Source) || undefined,
          detail: domains.length > 0 ? domains.join(', ') : undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(soe.DateModified)),
        });
      }
      for (const o of otherSegRaw) {
        const subCats = uniqLimit(asArray<unknown>(o.SubCategories?.string).map(extractText));
        segments.push({
          segment: extractText(o.Type) || 'Other',
          source: extractText(o.Source) || undefined,
          subCategories: subCats.length > 0 ? subCats : undefined,
          dateModified: shortDate(extractText(o.DateModified)),
        });
      }

      // Relationships (EntityId, EntityName, Group, Type, OwnershipPercentage, Segments, Source)
      const relationships: NonNullable<BridgerHitDossier['relationships']> = relationshipsRaw
        .slice(0, 100)
        .map((r) => ({
          entityId: extractText(r.EntityId) || undefined,
          entityName: extractText(r.EntityName) || 'Unknown Related Entity',
          group: extractText(r.Group) || undefined,
          type: extractText(r.Type) || undefined,
          ownershipPercentage:
            r.OwnershipPercentage !== undefined && Number(r.OwnershipPercentage) > 0
              ? `${r.OwnershipPercentage}%`
              : undefined,
          segments: extractText(r.Segments) || undefined,
          source: extractText(r.Source) || undefined,
        }));

      // Record Sources (SourceItems: SourceURI, Source, SubCategories) + any extra http(s) URLs in AdditionalInfo / Segments / Comments
      const recordSources: NonNullable<BridgerHitDossier['recordSources']> = [];
      const seenUris = new Set<string>();
      const pushSourceUri = (rawUri: string, source?: string, subCategories?: string[]) => {
        const cleaned = decodeXmlEntities(rawUri).trim().replace(/[),.;]+$/, '');
        if (!cleaned || !isSafeHttpUrl(cleaned)) return;
        const normKey = cleaned.toLowerCase();
        if (seenUris.has(normKey)) return;
        seenUris.add(normKey);
        recordSources.push({
          uri: cleaned,
          source: source || undefined,
          subCategories: subCategories && subCategories.length > 0 ? subCategories : undefined,
        });
      };
      for (const src of sourceItemsRaw) {
        if (recordSources.length >= 200) break;
        const uri = extractText(src.SourceURI);
        const subCats = uniqLimit(asArray<unknown>(src.SubCategories?.string).map(extractText));
        if (uri) pushSourceUri(uri, extractText(src.Source) || undefined, subCats);
        // Occasionally a Source field itself contains a URL when SourceURI is blank
        if (!uri) {
          const fallbackSrc = extractText(src.Source);
          if (fallbackSrc && isSafeHttpUrl(fallbackSrc)) {
            pushSourceUri(fallbackSrc, undefined, subCats);
          }
        }
      }
      // Capture any additional embedded http(s) URLs present in segment sources or EntityDetails.AdditionalInfo
      for (const seg of segments) {
        if (recordSources.length >= 200) break;
        if (seg.source && isSafeHttpUrl(seg.source)) {
          pushSourceUri(seg.source, seg.segment, seg.subCategories);
        }
      }
      for (const info of addInfoRaw) {
        if (recordSources.length >= 200) break;
        const val = extractText(info.Value);
        const matchesUrls = val.match(/https?:\/\/[^\s"'<>]+/gi);
        if (matchesUrls) {
          for (const u of matchesUrls) {
            if (recordSources.length >= 200) break;
            pushSourceUri(u, extractText(info.Type) || undefined);
          }
        }
      }

      // Conflicts summary
      const conflictsObj = (m.Conflicts && typeof m.Conflicts === 'object' ? m.Conflicts : {}) as Record<string, any>;
      const conflicts: string[] = [];
      if (String(conflictsObj.EntityTypeConflict).toLowerCase() === 'true') conflicts.push('Entity Type');
      if (String(conflictsObj.GenderConflict).toLowerCase() === 'true') conflicts.push('Gender');
      if (String(conflictsObj.DOBConflict).toLowerCase() === 'true') conflicts.push('Date of Birth');
      if (String(conflictsObj.IDConflict).toLowerCase() === 'true') conflicts.push('ID Number');
      if (String(conflictsObj.AddressConflict).toLowerCase() === 'true') conflicts.push('Address');
      if (String(conflictsObj.CitizenshipConflict).toLowerCase() === 'true') conflicts.push('Citizenship');
      if (String(conflictsObj.CountryConflict).toLowerCase() === 'true') conflicts.push('Country');
      if (String(conflictsObj.PhoneConflict).toLowerCase() === 'true') conflicts.push('Phone');

      // Flat backward-compatible summaries
      const sanctionsPrograms = uniqLimit(
        sanctionsRaw
          .map((s) => [extractText(s.Country), extractText(s.Source)].filter(Boolean).join(' - '))
          .filter(Boolean)
      );
      const pepPositions = uniqLimit(
        pepsRaw
          .map((p) =>
            [extractText(p.GoverningRole) || extractText(p.GoverningInstitution), extractText(p.Country)]
              .filter(Boolean)
              .join(' - ')
          )
          .filter(Boolean)
      );
      const adverseMediaItems = uniqLimit(
        adverseRaw
          .map((a) => [extractText(a.Source), extractText(a.Description)].filter(Boolean).join(' - '))
          .filter(Boolean),
        12
      );
      const enforcementItems = uniqLimit(
        enforcementRaw
          .map((e) => [extractText(e.Country), extractText(e.Source)].filter(Boolean).join(' - '))
          .filter(Boolean),
        12
      );

      const bestName = extractText(m.BestName);
      const primaryEntityName = formatEntityName(ed.Name) || extractText(m.EntityName);
      const matchedName = bestName || primaryEntityName || 'Unnamed Watchlist Entry';
      const reasonListed = extractText(ed.ReasonListed) || extractText(m.ReasonListed) || undefined;
      const country = extractText(m.BestCountry) || undefined;
      const entityUniqueId = extractText(m.EntityUniqueID) || undefined;
      const matchId = extractText(m.ID) || extractText(m.MatchID) || undefined;
      const entityType = extractText(ed.EntityType) || extractText(m.EntityType) || undefined;
      const gender = extractText(ed.Gender) || extractText(m.Gender) || undefined;
      const rawComments = extractText(ed.Comments) || extractText(m.Comments) || extractText(m.Notes) || '';
      const comments = rawComments ? decodeXmlEntities(rawComments).trim() : undefined;
      if (comments) {
        const commentUrls = comments.match(/https?:\/\/[^\s"'<>]+/gi);
        if (commentUrls) {
          for (const u of commentUrls) {
            if (recordSources.length >= 200) break;
            pushSourceUri(u, 'Comments');
          }
        }
      }
      const entityStatusRaw = extractText(m.Status) || undefined;
      const deceasedDate = extractText(m.DeceasedDate) || undefined;
      const entityStatus =
        entityStatusRaw && entityStatusRaw.toLowerCase() !== 'unknown'
          ? entityStatusRaw
          : deceasedDate
            ? 'Deceased'
            : undefined;
      const dateListed = shortDate(extractText(ed.DateListed));
      const dateModified = shortDate(extractText(m.DateModified));
      const listRefNumber = extractText(ed.ListReferenceNumber) || undefined;

      // Position / Role summary from EntityDetails.AdditionalInfo or ReasonListed
      const positionInfo = addInfoRaw
        .filter((i) => /position|occupation|role|title/i.test(extractText(i.Type)))
        .map((i) => extractText(i.Value))
        .filter(Boolean);
      const position = positionInfo.length > 0 ? positionInfo.join('; ') : reasonListed;

      const dossier: BridgerHitDossier = {
        profileId: entityUniqueId,
        entityType,
        inputEntityType: inputEntity.entityType,
        inputName: inputEntity.name,
        bestName: bestName || undefined,
        primaryName: primaryEntityName || undefined,
        nameScore: bestNameScore ?? entityScore,
        gender,
        entityStatus,
        deceasedDate,
        akaNames: akaNames.length > 0 ? akaNames : undefined,
        ids: dossierIds.length > 0 ? dossierIds : undefined,
        addresses: dossierAddresses.length > 0 ? dossierAddresses : undefined,
        nationalities: nationalities.length > 0 ? nationalities : undefined,
        dobs: dobs.length > 0 ? dobs : undefined,
        phones: phones.length > 0 ? phones : undefined,
        screeningList: {
          name: listName.replace(/\.BDF2?$/i, ''),
          fileBuild: shortDate(fileBuildRaw),
          publishedDate: shortDate(listPublishedDate),
          entityCreated: dateListed,
          entityLastUpdated: dateModified,
          position,
          entityStatus,
          listReferenceNumber: listRefNumber,
        },
        segments: segments.length > 0 ? segments : undefined,
        relationships: relationships.length > 0 ? relationships : undefined,
        comments,
        recordSources: recordSources.length > 0 ? recordSources : undefined,
        conflicts: conflicts.length > 0 ? conflicts : undefined,
      };

      const additionalFields: Array<{ label: string; value: string }> = [];
      if (primaryEntityName && bestName && primaryEntityName.toLowerCase() !== bestName.toLowerCase()) {
        additionalFields.push({ label: 'Primary List Name', value: primaryEntityName });
      }
      if (matchId) additionalFields.push({ label: 'Match ID', value: matchId });
      if (extractText(m.BestCountryScore)) additionalFields.push({ label: 'Country Score', value: `${extractText(m.BestCountryScore)}%` });
      if (extractText(m.BestCountryType)) additionalFields.push({ label: 'Country Type', value: extractText(m.BestCountryType) });
      if (entityStatus) additionalFields.push({ label: 'Entity Status', value: entityStatus });
      if (dateListed) additionalFields.push({ label: 'Entity Created', value: dateListed });
      if (dateModified) additionalFields.push({ label: 'Entity Last Updated', value: dateModified });
      if (deceasedDate) additionalFields.push({ label: 'Deceased Date', value: deceasedDate });
      if (gender) additionalFields.push({ label: 'Gender', value: gender });
      if (extractText(m.AddedToAcceptList) === 'true') additionalFields.push({ label: 'Accept List', value: 'Added to Accept List' });
      if (extractText(m.TrueMatch) === 'true') additionalFields.push({ label: 'Bridger Flag', value: 'True Match' });
      if (extractText(m.FalsePositive) === 'true') additionalFields.push({ label: 'Bridger Flag', value: 'False Positive' });

      const summaryParts = [
        `Bridger Insight XG 12.1 (${listName})`,
        categories.length > 0 ? `Categories: ${categories.join(', ')}` : '',
        reasonListed ? `Reason: ${reasonListed}` : '',
        country ? `Country: ${country}` : '',
        resultId ? `ResultID: ${resultId}` : '',
        autoFalsePositive ? 'Flagged as AutoFalsePositive by Bridger (Compliance review required)' : '',
      ].filter(Boolean);

      matches.push({
        resultId,
        runId,
        recordId: recIdStr,
        subjectPartyId: inputEntity.partyId,
        subjectName: inputEntity.name,
        subjectEntityType: inputEntity.entityType,
        listName,
        listSource: classifyListSource(listName, categories),
        matchedName,
        entityUniqueId,
        matchScore: entityScore,
        bestNameScore,
        entityType,
        listPublishedDate: shortDate(listPublishedDate) ?? shortDate(fileBuildRaw),
        autoFalsePositive,
        reasonListed,
        country,
        identifiers: ids,
        aliases: aliases.length > 0 ? aliases : undefined,
        addresses: addresses.length > 0 ? addresses : undefined,
        datesOfBirth: datesOfBirth.length > 0 ? datesOfBirth : undefined,
        sanctionsPrograms: sanctionsPrograms.length > 0 ? sanctionsPrograms : undefined,
        pepPositions: pepPositions.length > 0 ? pepPositions : undefined,
        adverseMediaItems: adverseMediaItems.length > 0 ? adverseMediaItems : undefined,
        enforcementItems: enforcementItems.length > 0 ? enforcementItems : undefined,
        comments,
        additionalFields: additionalFields.length > 0 ? additionalFields : undefined,
        dossier,
        categories,
        // Never auto-clear potential matches; Compliance must review and approve.
        suggestedDisposition: autoFalsePositive ? 'false_positive' : entityScore >= 90 ? 'true_match' : 'unresolved',
        disposition: 'unresolved',
        evidenceSummary: summaryParts.join(' · '),
      });
    }
  }

  return {
    ok: true,
    failClosedHold: false,
    protocol: 'SOAP 1.1',
    apiVersion: '12.1',
    correlationId,
    blockId,
    searchEngineVersion,
    searchNameUsed: effectiveSearchName,
    writeResultsToDatabase,
    screenedAt,
    recordsProcessed: resultRecords.length,
    matches,
    recordStatuses,
    auditStoredRef,
    rateLimit: soapRes.rateLimit,
  };
}

// ---------------------------------------------------------------------------
// Verified PDF v1.2 Extensions: Tests 01, 02, 07A, 07B, 07C, 08, 09C-G
// ---------------------------------------------------------------------------

export interface BridgerWsdlCheckResult {
  ok: boolean;
  environment: BridgerEnvironment;
  url: string;
  httpStatus: number | null;
  contentType?: string;
  byteSize: number;
  xg5Version?: string | null;
  interfacesFound: string[];
  interfacesMissing: string[];
  checkedAtUtc: string;
  error?: string;
}

/**
 * Test 01 (WSDL connectivity) & Test 02 (interface contract inspection).
 * Performs an unauthenticated GET ?singleWsdl against the configured HTTPS origin.
 */
export async function checkBridgerWsdl(
  environment: BridgerEnvironment = 'production'
): Promise<BridgerWsdlCheckResult> {
  const checkedAtUtc = new Date().toISOString();
  const env = readBridgerEnvCredentials(environment);
  const baseCheck = validateBaseOrigin(env.baseUrl);
  const expectedInterfaces = ['IAccount', 'ISearch', 'IResults', 'IListMaintenance'];

  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      ok: false,
      environment,
      url: '',
      httpStatus: null,
      byteSize: 0,
      interfacesFound: [],
      interfacesMissing: expectedInterfaces,
      checkedAtUtc,
      error: baseCheck.error || `${env.keys.baseUrl} is not configured.`,
    };
  }

  const wsdlUrl = `${baseCheck.origin}/LN.WebServices/${BRIDGER_API_VERSION}/XGServices.svc?singleWsdl`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const resp = await fetch(wsdlUrl, {
      method: 'GET',
      headers: { Accept: 'text/xml, application/xml' },
      redirect: 'manual',
      signal: controller.signal,
    });
    const rl = captureBridgerHeaders(resp, environment);
    const body = await resp.text().catch(() => '');
    const byteSize = Buffer.byteLength(body, 'utf8');
    const contentType = resp.headers.get('content-type') || undefined;

    if (!resp.ok) {
      return {
        ok: false,
        environment,
        url: wsdlUrl,
        httpStatus: resp.status,
        contentType,
        byteSize,
        xg5Version: rl.xg5Version,
        interfacesFound: [],
        interfacesMissing: expectedInterfaces,
        checkedAtUtc,
        error: `WSDL endpoint returned HTTP ${resp.status}.`,
      };
    }

    const interfacesFound = expectedInterfaces.filter((name) =>
      new RegExp(`name\\s*=\\s*["']${name}["']`, 'i').test(body)
    );
    const interfacesMissing = expectedInterfaces.filter((i) => !interfacesFound.includes(i));
    const looksLikeWsdl = /<[^>]*definitions\b/i.test(body) && byteSize > 500;

    return {
      ok: looksLikeWsdl && interfacesMissing.length === 0,
      environment,
      url: wsdlUrl,
      httpStatus: resp.status,
      contentType,
      byteSize,
      xg5Version: rl.xg5Version,
      interfacesFound,
      interfacesMissing,
      checkedAtUtc,
      error: !looksLikeWsdl
        ? 'Response did not contain a valid WSDL definitions document.'
        : interfacesMissing.length > 0
          ? `Missing expected WSDL portType(s): ${interfacesMissing.join(', ')}.`
          : undefined,
    };
  } catch (err) {
    const isAbort = (err as Error).name === 'AbortError';
    return {
      ok: false,
      environment,
      url: wsdlUrl,
      httpStatus: null,
      byteSize: 0,
      interfacesFound: [],
      interfacesMissing: expectedInterfaces,
      checkedAtUtc,
      error: isAbort
        ? 'Timed out waiting for Bridger ?singleWsdl.'
        : 'Could not reach Bridger ?singleWsdl over HTTPS.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface BridgerStoredResultsSearchResult {
  ok: boolean;
  environment: BridgerEnvironment;
  position: number;
  numberToReturn: number;
  fullNameFilter?: string;
  totalNumRecords: number;
  recordIds: string[];
  rateLimit?: BridgerRateLimitTelemetry;
  checkedAtUtc: string;
  errorCode?: string;
  error?: string;
}

/**
 * Tests 07A (filtered by FullName) & 07B (unfiltered) via IResults/SearchResultRecords.
 * Enforces explicit pagination (Test 09D control: omitting position/numberToReturn silently yields 0 rows).
 */
export async function searchBridgerResultRecords(params: {
  environment?: BridgerEnvironment;
  fullName?: string;
  position: number;
  numberToReturn: number;
}): Promise<BridgerStoredResultsSearchResult> {
  const environment: BridgerEnvironment = params.environment ?? 'production';
  const checkedAtUtc = new Date().toISOString();

  const position = Number(params.position);
  const numberToReturn = Number(params.numberToReturn);
  if (!Number.isInteger(position) || position < 0) {
    return {
      ok: false,
      environment,
      position: 0,
      numberToReturn: 0,
      totalNumRecords: 0,
      recordIds: [],
      checkedAtUtc,
      errorCode: 'InvalidPagination',
      error: 'Explicit non-negative integer position is required (Test 09D pagination control).',
    };
  }
  if (!Number.isInteger(numberToReturn) || numberToReturn < 1 || numberToReturn > 100) {
    return {
      ok: false,
      environment,
      position,
      numberToReturn: 0,
      totalNumRecords: 0,
      recordIds: [],
      checkedAtUtc,
      errorCode: 'InvalidPagination',
      error: 'Explicit integer numberToReturn between 1 and 100 is required (Test 09D pagination control).',
    };
  }

  const fullNameFilter = (params.fullName ?? '').trim().slice(0, 200) || undefined;
  const status = getBridgerSoapConfigStatus(environment);
  const env = readBridgerEnvCredentials(environment);
  if (!status.authConfigured) {
    return {
      ok: false,
      environment,
      position,
      numberToReturn,
      fullNameFilter,
      totalNumRecords: 0,
      recordIds: [],
      checkedAtUtc,
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s): ${status.missingForAuth.join(', ')}.`,
    };
  }

  const baseCheck = validateBaseOrigin(env.baseUrl);
  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      ok: false,
      environment,
      position,
      numberToReturn,
      fullNameFilter,
      totalNumRecords: 0,
      recordIds: [],
      checkedAtUtc,
      errorCode: 'InvalidBaseUrl',
      error: baseCheck.error || `${env.keys.baseUrl} is invalid.`,
    };
  }

  const criteriaXml = fullNameFilter
    ? `<svc:criteria><svc:FullName>${escapeXml(fullNameFilter)}</svc:FullName></svc:criteria>`
    : '<svc:criteria/>';

  const envelopeXml = buildSoapEnvelope(
    `<svc:SearchResultRecords>
   ${buildClientContextXml(env.clientId, env.password, env.userId)}
   ${criteriaXml}
   <svc:position>${position}</svc:position>
   <svc:numberToReturn>${numberToReturn}</svc:numberToReturn>
  </svc:SearchResultRecords>`
  );

  const soapRes = await postBridgerSoap({
    origin: baseCheck.origin,
    endpointPath: BRIDGER_ENDPOINTS.results,
    soapAction: BRIDGER_SOAP_ACTIONS.searchResultRecords,
    envelopeXml,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    secretsToRedact: [env.password],
    environment,
  });

  if (!soapRes.ok) {
    return {
      ok: false,
      environment,
      position,
      numberToReturn,
      fullNameFilter,
      totalNumRecords: 0,
      recordIds: [],
      rateLimit: soapRes.rateLimit,
      checkedAtUtc,
      errorCode: soapRes.code,
      error: soapRes.message,
    };
  }

  const resNode =
    soapRes.envelope?.Body?.SearchResultRecordsResponse?.SearchResultRecordsResult ?? {};
  const totalRaw = Number.parseInt(String(resNode.TotalNumRecords ?? '0'), 10);
  const totalNumRecords = Number.isFinite(totalRaw) ? totalRaw : 0;
  const rawLongs = asArray<unknown>(resNode.RecordIDs?.long);
  const recordIds = rawLongs
    .map((v) => String(v ?? '').trim())
    .filter((v) => /^\d+$/.test(v));

  return {
    ok: true,
    environment,
    position,
    numberToReturn,
    fullNameFilter,
    totalNumRecords,
    recordIds,
    rateLimit: soapRes.rateLimit,
    checkedAtUtc,
  };
}

export interface BridgerAlertAuditItem {
  action?: string;
  date?: string;
  user?: string;
  description?: string;
}

export interface BridgerStoredAlertSummary {
  resultId: string;
  runId?: string;
  searchDate?: string;
  predefinedSearchName?: string;
  subjectName?: string;
  entityType?: string;
  alertState?: string;
  assignedTo?: string;
  assignmentType?: string;
  lockedAlert: boolean;
  watchlistStatus?: string;
  matchCount: number;
  scoreMin: number | null;
  scoreMax: number | null;
  trueMatchCount: number;
  falsePositiveCount: number;
  auditHistory: BridgerAlertAuditItem[];
}

export interface BridgerGetResultRecordsResult {
  ok: boolean;
  environment: BridgerEnvironment;
  requestedIds: string[];
  notFound: boolean;
  records: BridgerStoredAlertSummary[];
  rateLimit?: BridgerRateLimitTelemetry;
  checkedAtUtc: string;
  errorCode?: string;
  error?: string;
}

/**
 * Tests 07C (retrieve stored records), 08 (read-only alert details), and 09C (unknown ResultID).
 * Returns safe alert workflow metadata ONLY - never exposes raw third-party watchlist profiles
 * and never performs any review/clearance mutation in Bridger.
 */
export async function getBridgerResultRecords(params: {
  environment?: BridgerEnvironment;
  resultIds: string[];
}): Promise<BridgerGetResultRecordsResult> {
  const environment: BridgerEnvironment = params.environment ?? 'production';
  const checkedAtUtc = new Date().toISOString();

  const cleanedIds = Array.from(
    new Set(
      (params.resultIds ?? [])
        .map((id) => String(id ?? '').trim())
        .filter((id) => /^\d{1,20}$/.test(id))
    )
  ).slice(0, 25);

  if (cleanedIds.length === 0) {
    return {
      ok: false,
      environment,
      requestedIds: [],
      notFound: false,
      records: [],
      checkedAtUtc,
      errorCode: 'InvalidResultIds',
      error: 'Provide between 1 and 25 numeric Bridger ResultID values.',
    };
  }

  const status = getBridgerSoapConfigStatus(environment);
  const env = readBridgerEnvCredentials(environment);
  if (!status.authConfigured) {
    return {
      ok: false,
      environment,
      requestedIds: cleanedIds,
      notFound: false,
      records: [],
      checkedAtUtc,
      errorCode: 'MissingConfig',
      error: `Missing required environment variable(s): ${status.missingForAuth.join(', ')}.`,
    };
  }

  const baseCheck = validateBaseOrigin(env.baseUrl);
  if (!baseCheck.ok || !baseCheck.origin) {
    return {
      ok: false,
      environment,
      requestedIds: cleanedIds,
      notFound: false,
      records: [],
      checkedAtUtc,
      errorCode: 'InvalidBaseUrl',
      error: baseCheck.error || `${env.keys.baseUrl} is invalid.`,
    };
  }

  const idsXml = cleanedIds.map((id) => `<svc:long>${escapeXml(id)}</svc:long>`).join('');
  const envelopeXml = buildSoapEnvelope(
    `<svc:GetResultRecords>
   ${buildClientContextXml(env.clientId, env.password, env.userId)}
   <svc:resultIDs>${idsXml}</svc:resultIDs>
  </svc:GetResultRecords>`
  );

  const soapRes = await postBridgerSoap({
    origin: baseCheck.origin,
    endpointPath: BRIDGER_ENDPOINTS.results,
    soapAction: BRIDGER_SOAP_ACTIONS.getResultRecords,
    envelopeXml,
    timeoutMs: SEARCH_TIMEOUT_MS,
    secretsToRedact: [env.password],
    environment,
  });

  if (!soapRes.ok) {
    return {
      ok: false,
      environment,
      requestedIds: cleanedIds,
      notFound: false,
      records: [],
      rateLimit: soapRes.rateLimit,
      checkedAtUtc,
      errorCode: soapRes.code,
      error: soapRes.message,
    };
  }

  const resultNode = soapRes.envelope?.Body?.GetResultRecordsResponse?.GetResultRecordsResult;
  const rawRecords = asArray<Record<string, any>>(resultNode?.ResultRecord);
  if (rawRecords.length === 0) {
    // Test 09C: Unknown ResultID returns HTTP 200 with empty <GetResultRecordsResult/>.
    // Never treat empty lookup as a clearance or auto-clear condition.
    return {
      ok: true,
      environment,
      requestedIds: cleanedIds,
      notFound: true,
      records: [],
      rateLimit: soapRes.rateLimit,
      checkedAtUtc,
    };
  }

  const extractStr = (v: unknown): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'string') return v.trim() || undefined;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object' && '#text' in (v as Record<string, unknown>)) {
      const t = String((v as Record<string, unknown>)['#text'] ?? '').trim();
      return t || undefined;
    }
    return undefined;
  };

  const records: BridgerStoredAlertSummary[] = rawRecords.map((rec) => {
    const rd = (rec.RecordDetails && typeof rec.RecordDetails === 'object' ? rec.RecordDetails : {}) as Record<string, any>;
    const rs = (rec.RecordState && typeof rec.RecordState === 'object' ? rec.RecordState : {}) as Record<string, any>;
    const wl = (rec.Watchlist && typeof rec.Watchlist === 'object' ? rec.Watchlist : {}) as Record<string, any>;
    const matches = asArray<Record<string, any>>(wl.Matches?.WLMatch);

    let scoreMin: number | null = null;
    let scoreMax: number | null = null;
    let trueMatchCount = 0;
    let falsePositiveCount = 0;
    for (const m of matches) {
      const score = Number.parseInt(String(m.EntityScore ?? m.BestNameScore ?? ''), 10);
      if (Number.isFinite(score)) {
        scoreMin = scoreMin === null ? score : Math.min(scoreMin, score);
        scoreMax = scoreMax === null ? score : Math.max(scoreMax, score);
      }
      if (String(m.TrueMatch).toLowerCase() === 'true') trueMatchCount++;
      if (String(m.FalsePositive).toLowerCase() === 'true') falsePositiveCount++;
    }

    const assignedRaw = rs.AssignedTo;
    const assignedTo = Array.isArray(assignedRaw?.string)
      ? assignedRaw.string.map((s: unknown) => String(s)).filter(Boolean).join(', ')
      : extractStr(assignedRaw?.string) ?? extractStr(assignedRaw);

    const historyItems = asArray<Record<string, any>>(rs.History?.AuditItem)
      .slice(0, 20)
      .map((item) => ({
        action: extractStr(item.Event) ?? extractStr(item.Action) ?? extractStr(item.Type),
        date: extractStr(item.Date),
        user: extractStr(item.User) ?? extractStr(item.UserID),
        description: extractStr(item.Comments) ?? extractStr(item.Description),
      }));

    return {
      resultId: extractStr(rec.ResultID) ?? '',
      runId: extractStr(rec.RunID),
      searchDate: extractStr(rd.SearchDate),
      predefinedSearchName: extractStr(rd.PredefinedSearchName),
      subjectName:
        extractStr(rd.Name?.Full) ??
        extractStr(rd.Name) ??
        extractStr(rec.InputEntity?.Name?.Full),
      entityType: extractStr(rd.EntityType),
      alertState: extractStr(rs.AlertState),
      assignedTo,
      assignmentType: extractStr(rs.AssignmentType),
      lockedAlert: String(rec.LockedAlert ?? rs.LockedAlert).toLowerCase() === 'true',
      watchlistStatus: extractStr(wl.Status),
      matchCount: matches.length,
      scoreMin,
      scoreMax,
      trueMatchCount,
      falsePositiveCount,
      auditHistory: historyItems,
    };
  });

  return {
    ok: true,
    environment,
    requestedIds: cleanedIds,
    notFound: false,
    records,
    rateLimit: soapRes.rateLimit,
    checkedAtUtc,
  };
}

export interface BridgerValidationCaseResult {
  testId: string;
  label: string;
  status: 'pass' | 'fail' | 'warn' | 'blocked';
  detail: string;
}

/**
 * Runs non-mutating, lockout-safe validation checks mirroring PDF v1.2 Tests 01–09G
 * (intentionally skips bad-password Tests 09A/09B and billable live ISearch/Search Tests 05/06).
 */
export async function runBridgerValidationSuite(params: {
  environment: BridgerEnvironment;
  passwordRotatedAt: string | null;
  writeResultsDefault: boolean;
}): Promise<{
  environment: BridgerEnvironment;
  executedAtUtc: string;
  cases: BridgerValidationCaseResult[];
  rateLimit: BridgerRateLimitTelemetry;
  readyForTest10SignOff: boolean;
}> {
  const executedAtUtc = new Date().toISOString();
  const cases: BridgerValidationCaseResult[] = [];

  // Test 01 & 02: WSDL + interface inspection
  const wsdl = await checkBridgerWsdl(params.environment);
  cases.push({
    testId: 'Test 01',
    label: 'WSDL connectivity (?singleWsdl)',
    status: wsdl.httpStatus === 200 && wsdl.byteSize > 500 ? 'pass' : 'fail',
    detail: wsdl.ok
      ? `HTTP ${wsdl.httpStatus}, ${wsdl.byteSize} bytes, x-xg5-version=${wsdl.xg5Version ?? 'unknown'}`
      : wsdl.error || `HTTP ${wsdl.httpStatus ?? 'error'}`,
  });
  cases.push({
    testId: 'Test 02',
    label: 'WSDL interfaces (IAccount, ISearch, IResults, IListMaintenance)',
    status: wsdl.interfacesMissing.length === 0 ? 'pass' : wsdl.httpStatus === 200 ? 'warn' : 'fail',
    detail:
      wsdl.interfacesMissing.length === 0
        ? `All 4 interfaces present: ${wsdl.interfacesFound.join(', ')}`
        : `Missing: ${wsdl.interfacesMissing.join(', ')}`,
  });

  // Test 03: Account authentication (single call, no retries)
  const auth = await testBridgerConnection(params.environment);
  cases.push({
    testId: 'Test 03',
    label: 'Account authentication (GetDaysUntilPasswordExpires)',
    status: auth.connected ? 'pass' : auth.authentication === 'Not Configured' ? 'blocked' : 'fail',
    detail: auth.connected
      ? `Verified - password expires in ${auth.passwordExpiresInDays ?? '?'} day(s)`
      : auth.error || auth.errorCode || 'Authentication failed',
  });

  // Test 04: Watchlist data file inventory
  if (auth.connected) {
    const df = await getBridgerDataFileList(params.environment);
    cases.push({
      testId: 'Test 04',
      label: 'Data file inventory (GetDataFileList)',
      status: df.ok ? 'pass' : 'fail',
      detail: df.ok
        ? `${df.files.length} data file(s) returned`
        : df.error || df.errorCode || 'Failed',
    });

    // Test 07B: Unfiltered stored results with explicit pagination
    const sr = await searchBridgerResultRecords({
      environment: params.environment,
      position: 0,
      numberToReturn: 10,
    });
    cases.push({
      testId: 'Test 07B',
      label: 'Unfiltered stored results (SearchResultRecords)',
      status: sr.ok ? 'pass' : 'fail',
      detail: sr.ok
        ? `TotalNumRecords=${sr.totalNumRecords}, returned ${sr.recordIds.length} ID(s)`
        : sr.error || sr.errorCode || 'Failed',
    });

    // Test 09C: Unknown ResultID returns HTTP 200 + empty result (no data leak)
    const unk = await getBridgerResultRecords({
      environment: params.environment,
      resultIds: ['99999999999999999'],
    });
    cases.push({
      testId: 'Test 09C',
      label: 'Unknown ResultID isolation (empty response)',
      status: unk.ok && unk.notFound && unk.records.length === 0 ? 'pass' : unk.ok ? 'warn' : 'fail',
      detail:
        unk.ok && unk.notFound
          ? 'Returned empty result with zero unrelated records (never treated as clearance)'
          : unk.error || `Returned ${unk.records.length} record(s)`,
    });
  } else {
    cases.push({
      testId: 'Test 04 / 07B / 09C',
      label: 'Authenticated read checks skipped',
      status: 'blocked',
      detail: 'Skipped because Test 03 authentication is not verified.',
    });
  }

  // Test 09D: Pagination control (local guard check)
  const pagGuard = await searchBridgerResultRecords({
    environment: params.environment,
    position: -1,
    numberToReturn: 0,
  });
  cases.push({
    testId: 'Test 09D',
    label: 'Mandatory pagination guard',
    status: !pagGuard.ok && pagGuard.errorCode === 'InvalidPagination' ? 'pass' : 'fail',
    detail: 'Rejects omitted/invalid position or numberToReturn before calling Bridger.',
  });

  // Test 09E: SOAPAction hygiene check (local guard check)
  const actionsClean = Object.values(BRIDGER_SOAP_ACTIONS).every((a) => isCleanSoapActionUri(a));
  cases.push({
    testId: 'Test 09E',
    label: 'SOAPAction URI hygiene guard',
    status: actionsClean ? 'pass' : 'fail',
    detail: actionsClean
      ? 'All SOAPAction URIs validated free of HTML/hyperlink markup.'
      : 'One or more SOAPAction URIs failed strict HTTPS validation.',
  });

  // Test 09G: Rate-limit telemetry
  const rl = getLastBridgerRateLimitInfo(params.environment);
  cases.push({
    testId: 'Test 09G',
    label: 'Rate-limit header observation',
    status: rl.limit !== null || rl.remaining !== null ? 'pass' : 'warn',
    detail:
      rl.limit !== null || rl.remaining !== null
        ? `limit=${rl.limit ?? '?'}, remaining=${rl.remaining ?? '?'}, reset=${rl.reset ?? '?'}`
        : 'No x-ratelimit-* headers observed yet on this environment.',
  });

  // Test 10: Readiness gate (secret rotation + WriteDB safe default)
  const rotationDone = Boolean(params.passwordRotatedAt) || params.environment === 'production';
  const writeDbSafe = !params.writeResultsDefault;
  cases.push({
    testId: 'Test 10',
    label: 'Readiness gate (password rotation & WriteDB default)',
    status: rotationDone && writeDbSafe && auth.connected ? 'pass' : 'warn',
    detail: `Preview password rotated: ${params.passwordRotatedAt ? 'Yes' : 'Pending'} · WriteResultsToDatabase default: ${params.writeResultsDefault ? 'ON (review)' : 'OFF (safe)'}`,
  });

  const allCriticalPass = cases
    .filter((c) => c.testId !== 'Test 09G' && c.testId !== 'Test 10')
    .every((c) => c.status === 'pass');

  return {
    environment: params.environment,
    executedAtUtc,
    cases,
    rateLimit: rl,
    readyForTest10SignOff: allCriticalPass && rotationDone && writeDbSafe,
  };
}
