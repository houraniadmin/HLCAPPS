import crypto from 'crypto';
import type { IntegrationJob, IntakeRequest, PartyRecord } from '../types/domain.ts';
import {
  BRIDGER_API_VERSION,
  BRIDGER_PROTOCOL,
  getBridgerSoapConfigStatus,
  getLastBridgerRateLimitInfo,
  testBridgerConnection,
  type BridgerRateLimitTelemetry,
} from './bridgerSoapConnector.ts';
import { getCachedIntegrationSettings } from './integrationSettingsStore.ts';

export interface VendorStatusState {
  threeEAvailable: boolean;
  bridgerAvailable: boolean;
  sharePointAvailable: boolean;
  iManageAvailable: boolean;
  entraIdAvailable: boolean;
}

export interface BridgerConnectorProfile {
  environment: 'test' | 'production';
  protocol: 'SOAP 1.1';
  apiVersion: '12.1';
  clientId: string;
  username: string;
  searchName: string;
  baseHost: string | null;
  hasBaseUrl: boolean;
  hasUserId: boolean;
  hasCredentials: boolean;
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
  mode: 'test_sandbox_mock' | 'mocked_awaiting_vendor_spec' | 'ready_for_live_validation';
  missingRequirements: string[];
  detectedKeys: string[];
  rateLimit?: BridgerRateLimitTelemetry;
  writeResultsToDatabaseDefault?: boolean;
  savedSearchNameOverride?: string;
  previewPasswordRotatedAt?: string | null;
  previewPasswordRotatedBy?: string | null;
  settingsPersistedAt?: string;
}

export function detectDefaultBridgerEnv(): 'test' | 'production' {
  const explicit = cleanSecret(process.env.BRIDGER_ENV).toLowerCase();
  if (explicit === 'test' || explicit === 'sandbox' || explicit === 'uat' || explicit === 'staging') return 'test';
  if (explicit === 'production' || explicit === 'prod') return 'production';
  const soap = getBridgerSoapConfigStatus('production');
  if (soap.authConfigured || /prd|prod/i.test(soap.userId)) {
    return 'production';
  }
  return 'test';
}

export function getBridgerConnectorProfile(
  envOverride?: 'test' | 'production'
): BridgerConnectorProfile {
  const environment: 'test' | 'production' = envOverride ?? detectDefaultBridgerEnv();
  const soap = getBridgerSoapConfigStatus(environment);
  const persisted = getCachedIntegrationSettings();

  const mode: BridgerConnectorProfile['mode'] =
    environment === 'test'
      ? soap.screeningConfigured
        ? 'ready_for_live_validation'
        : 'test_sandbox_mock'
      : soap.screeningConfigured
        ? 'ready_for_live_validation'
        : 'mocked_awaiting_vendor_spec';

  return {
    environment,
    protocol: BRIDGER_PROTOCOL,
    apiVersion: BRIDGER_API_VERSION,
    clientId: soap.clientId,
    username: soap.userId,
    searchName: soap.searchName,
    baseHost: soap.baseHost,
    hasBaseUrl: soap.hasBaseUrl,
    hasUserId: soap.hasUserId,
    hasCredentials: soap.hasPassword,
    passwordSource: soap.passwordSource,
    passwordEnvKey: soap.passwordEnvKey,
    envKeysMap: soap.envKeysMap,
    hasSearchName: soap.hasSearchName,
    usingLegacyUsernameFallback: soap.usingLegacyUsernameFallback,
    urlValidationError: soap.urlValidationError,
    mode,
    missingRequirements: soap.missingForScreening,
    detectedKeys: soap.detectedKeys,
    rateLimit: getLastBridgerRateLimitInfo(environment),
    writeResultsToDatabaseDefault: persisted.bridgerWriteResultsDefault,
    savedSearchNameOverride:
      environment === 'test'
        ? persisted.bridgerTestSearchNameOverride
        : persisted.bridgerProdSearchNameOverride,
    previewPasswordRotatedAt: persisted.bridgerPreviewPasswordRotatedAt,
    previewPasswordRotatedBy: persisted.bridgerPreviewPasswordRotatedBy,
    settingsPersistedAt: persisted.updatedAt,
  };
}

export async function probeBridgerConnectivity(envOverride?: 'test' | 'production') {
  const profile = getBridgerConnectorProfile(envOverride);
  const result = await testBridgerConnection(profile.environment);
  return {
    ...result,
    ok: result.connected,
    profile,
  };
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

export function validateHttpsConnectorUrl(
  rawUrl: string,
  label = 'Connector'
): {
  ok: boolean;
  normalized?: string;
  hostname?: string;
  error?: string;
} {
  const trimmed = cleanSecret(rawUrl);
  if (!trimmed) return { ok: false, error: 'URL not configured' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `${label} endpoint URL must use HTTPS.` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not embed credentials inside the URL; use OAuth secrets.' };
  }
  if (isDisallowedPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, or metadata hostnames are not permitted.' };
  }
  parsed.search = '';
  parsed.hash = '';
  return {
    ok: true,
    normalized: parsed.toString().replace(/\/+$/, ''),
    hostname: parsed.hostname,
  };
}

export interface IManageConnectorProfile {
  baseHost: string | null;
  tokenHost: string | null;
  customerId: string | null;
  libraryId: string | null;
  hasBaseUrl: boolean;
  hasTokenUrl: boolean;
  hasCustomerId: boolean;
  hasLibraryId: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasUsername: boolean;
  hasPassword: boolean;
  grantMode: 'password' | 'client_credentials';
  hasScope: boolean;
  hasTemplateId: boolean;
  hasOAuthCredentials: boolean;
  mode: 'mocked_sandbox' | 'ready_for_live_api' | 'invalid_url' | 'deactivated';
  enabled: boolean;
  urlValidationError?: string;
  missingRequirements: string[];
}

/**
 * Central feature switch for external iManage Cloud integration.
 * Set IMANAGE_INTEGRATION_ENABLED=true in server env when iManage is ready to go live.
 * Internal PostgreSQL RLS / app-level Ethical Walls remain 100% active regardless of this switch.
 */
export function isIManageIntegrationEnabled(): boolean {
  const raw = (process.env.IMANAGE_INTEGRATION_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

function safeIManageIdentifier(raw: string | undefined): string | null {
  const v = cleanSecret(raw);
  if (!v) return null;
  return /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null;
}

export function getIManageConnectorProfile(): IManageConnectorProfile {
  const rawBaseUrl = cleanSecret(process.env.IMANAGE_BASE_URL);
  const rawTokenUrl = cleanSecret(process.env.IMANAGE_TOKEN_URL);
  const rawCustomerId = cleanSecret(process.env.IMANAGE_CUSTOMER_ID);
  const rawLibraryId = cleanSecret(process.env.IMANAGE_LIBRARY_ID);
  const customerId = safeIManageIdentifier(rawCustomerId);
  const libraryId = safeIManageIdentifier(rawLibraryId);
  const hasClientId = Boolean(cleanSecret(process.env.IMANAGE_CLIENT_ID));
  const hasClientSecret = Boolean(cleanSecret(process.env.IMANAGE_CLIENT_SECRET));
  const hasUsername = Boolean(cleanSecret(process.env.IMANAGE_USERNAME));
  const hasPassword = Boolean(cleanSecret(process.env.IMANAGE_PASSWORD));
  const grantMode: 'password' | 'client_credentials' =
    hasUsername || hasPassword ? 'password' : 'client_credentials';
  const hasScope = Boolean(cleanSecret(process.env.IMANAGE_SCOPE));
  const hasTemplateId = Boolean(safeIManageIdentifier(process.env.IMANAGE_WORKSPACE_TEMPLATE_ID));

  const baseValidation = rawBaseUrl ? validateHttpsConnectorUrl(rawBaseUrl, 'iManage Cloud') : null;
  const tokenValidation = rawTokenUrl ? validateHttpsConnectorUrl(rawTokenUrl, 'iManage OAuth') : null;

  const hasCustomerId = Boolean(customerId);
  const hasLibraryId = Boolean(libraryId);
  const hasOAuthCredentials =
    grantMode === 'password'
      ? hasClientId && hasUsername && hasPassword
      : hasClientId && hasClientSecret;

  const missingRequirements: string[] = [];
  if (!rawBaseUrl) missingRequirements.push('IMANAGE_BASE_URL (e.g. https://cloudimanage.com in AI Studio Secrets)');
  if (!rawCustomerId) {
    missingRequirements.push('IMANAGE_CUSTOMER_ID (iManage customer ID in AI Studio Secrets)');
  } else if (!customerId) {
    missingRequirements.push('Fix IMANAGE_CUSTOMER_ID (alphanumeric, dot, dash, underscore only)');
  }
  if (!rawLibraryId) {
    missingRequirements.push('IMANAGE_LIBRARY_ID (target matter library ID in AI Studio Secrets)');
  } else if (!libraryId) {
    missingRequirements.push('Fix IMANAGE_LIBRARY_ID (alphanumeric, dot, dash, underscore only)');
  }
  if (!hasClientId) missingRequirements.push('IMANAGE_CLIENT_ID (Control Center OAuth app Client ID)');
  if (grantMode === 'password') {
    if (!hasUsername) missingRequirements.push('IMANAGE_USERNAME (iManage service account username)');
    if (!hasPassword) missingRequirements.push('IMANAGE_PASSWORD (iManage service account password / auth key)');
  } else if (!hasClientSecret) {
    missingRequirements.push('IMANAGE_CLIENT_SECRET (Control Center OAuth app Client Secret)');
  }
  if (!hasUsername && !hasPassword) {
    missingRequirements.push('IMANAGE_USERNAME & IMANAGE_PASSWORD (for Service Account password grant apps)');
  }
  if (!rawTokenUrl) missingRequirements.push('IMANAGE_TOKEN_URL (optional - defaults to <IMANAGE_BASE_URL>/auth/oauth2/token)');
  if (!hasTemplateId) missingRequirements.push('IMANAGE_WORKSPACE_TEMPLATE_ID (optional - default matter workspace template ID)');

  const urlValidationError =
    (baseValidation && !baseValidation.ok ? `IMANAGE_BASE_URL: ${baseValidation.error}` : undefined) ??
    (tokenValidation && !tokenValidation.ok ? `IMANAGE_TOKEN_URL: ${tokenValidation.error}` : undefined);

  const enabled = isIManageIntegrationEnabled();
  let mode: IManageConnectorProfile['mode'] = 'mocked_sandbox';
  if (!enabled) {
    mode = 'deactivated';
  } else if (urlValidationError) {
    mode = 'invalid_url';
  } else if (baseValidation?.ok && hasCustomerId && hasLibraryId && hasOAuthCredentials) {
    mode = 'ready_for_live_api';
  }

  return {
    baseHost: baseValidation?.ok ? baseValidation.hostname ?? null : null,
    tokenHost: tokenValidation?.ok ? tokenValidation.hostname ?? null : baseValidation?.ok ? baseValidation.hostname ?? null : null,
    customerId,
    libraryId,
    hasBaseUrl: Boolean(baseValidation?.ok),
    hasTokenUrl: Boolean(tokenValidation?.ok),
    hasCustomerId,
    hasLibraryId,
    hasClientId,
    hasClientSecret,
    hasUsername,
    hasPassword,
    grantMode,
    hasScope,
    hasTemplateId,
    hasOAuthCredentials,
    mode,
    enabled,
    urlValidationError,
    missingRequirements,
  };
}

export function enqueueIntegrationJob(
  jobs: IntegrationJob[],
  params: {
    system: IntegrationJob['system'];
    operation: string;
    requestRef?: string;
    idempotencyKey: string;
    legacyIdempotencyKeys?: string[];
    payload?: Record<string, unknown>;
    vendorAvailable: boolean;
    bridgerEnv?: 'test' | 'production';
  }
): IntegrationJob {
  const keySet = new Set([params.idempotencyKey, ...(params.legacyIdempotencyKeys ?? [])]);
  const existing = jobs.find((j) => keySet.has(j.idempotencyKey) && j.status === 'completed');
  if (existing) {
    return existing;
  }

  const bridgerProfile = getBridgerConnectorProfile(params.bridgerEnv);
  const mockNote =
    params.system === 'Bridger Insight XG'
      ? `Bridger [${bridgerProfile.environment.toUpperCase()} Sandbox] · Client ID: ${bridgerProfile.clientId} · User: ${bridgerProfile.username}`
      : `Mocked ${params.system} port contract (awaiting vendor API specification/sample payload).`;

  const job: IntegrationJob = {
    id: `int-${String(jobs.length + 1).padStart(3, '0')}`,
    correlationId: `corr-${crypto.randomUUID().slice(0, 8)}`,
    idempotencyKey: params.idempotencyKey,
    system: params.system,
    operation: params.operation,
    requestRef: params.requestRef,
    status: params.vendorAvailable ? 'completed' : 'held_vendor_unavailable',
    attempts: 1,
    payload: params.payload,
    lastError: params.vendorAvailable
      ? undefined
      : `Mocked ${params.system} outage active - Fail-Closed Hold applied (never treats missing check as clear).`,
    createdAt: new Date().toISOString(),
    mockNote,
  };

  jobs.unshift(job);
  return job;
}

export function mockThreeEPrefill(
  threeEPartyIdOrQuery: string,
  parties: PartyRecord[],
  vendorAvailable: boolean
): {
  ok: boolean;
  error?: string;
  candidates: PartyRecord[];
} {
  if (!vendorAvailable) {
    return {
      ok: false,
      error: 'Elite 3E Cloud Stage adapter unavailable - prefill held; manual verification required.',
      candidates: [],
    };
  }
  const raw = threeEPartyIdOrQuery.trim();
  const q = raw.toLowerCase();
  const candidates = parties
    .filter(
      (p) =>
        p.nameEn.toLowerCase().includes(q) ||
        (p.nameAr && p.nameAr.includes(raw)) ||
        (p.aliases ?? []).some((a) => a.toLowerCase().includes(q)) ||
        (p.tradingNames ?? []).some((t) => t.toLowerCase().includes(q)) ||
        p.threeEPartyId?.toLowerCase().includes(q)
    )
    .sort((a, b) => {
      const aStarts = a.nameEn.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.nameEn.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      const aName = a.nameEn.toLowerCase().includes(q) ? 0 : 1;
      const bName = b.nameEn.toLowerCase().includes(q) ? 0 : 1;
      if (aName !== bName) return aName - bName;
      return a.nameEn.localeCompare(b.nameEn);
    });
  return { ok: true, candidates };
}

export function mockBridgerScreening(params: {
  subjectName: string;
  subjectPartyId: string;
  vendorAvailable: boolean;
}): {
  ok: boolean;
  error?: string;
  matches: Array<{
    listSource: 'UAE Local Terrorist List' | 'UN Consolidated List' | 'PEP Watchlist' | 'Adverse Media';
    matchedName: string;
    confidence: number;
    suggestedDisposition: 'false_positive' | 'true_match' | 'unresolved';
    evidenceSummary: string;
  }>;
} {
  if (!params.vendorAvailable) {
    return {
      ok: false,
      error: 'Bridger Insight XG adapter unavailable - request placed On Hold (fail-closed policy).',
      matches: [],
    };
  }

  const lower = params.subjectName.toLowerCase();
  const matches: Array<{
    listSource: 'UAE Local Terrorist List' | 'UN Consolidated List' | 'PEP Watchlist' | 'Adverse Media';
    matchedName: string;
    confidence: number;
    suggestedDisposition: 'false_positive' | 'true_match' | 'unresolved';
    evidenceSummary: string;
  }> = [];

  if (lower.includes('barakat') || lower.includes('sanction')) {
    matches.push({
      listSource: 'UAE Local Terrorist List',
      matchedName: `${params.subjectName} (Synthetic Test List Entry)`,
      confidence: 97,
      suggestedDisposition: 'true_match',
      evidenceSummary: 'Mocked Bridger UAE Local Terrorist List synthetic match - escalate to MLRO.',
    });
  } else if (lower.includes('falasi') || lower.includes('ameri') || lower.includes('minister') || lower.includes('sheikh')) {
    matches.push({
      listSource: 'PEP Watchlist',
      matchedName: `${params.subjectName} (Public Official / Board)`,
      confidence: 91,
      suggestedDisposition: 'true_match',
      evidenceSummary: 'Mocked Bridger PEP screening hit - verify domestic/foreign PEP status.',
    });
  }

  return { ok: true, matches };
}

export function buildReconciliationReport(requests: IntakeRequest[], jobs: IntegrationJob[]) {
  const iManageEnabled = isIManageIntegrationEnabled();
  return {
    generatedAtUtc: new Date().toISOString(),
    openMattersCount: requests.filter((r) => r.state === 'Open').length,
    reconciled3ECount: requests.filter((r) => r.state === 'Open' && Boolean(r.threeEMatterNumber)).length,
    reconciledIManageCount: requests.filter((r) => r.state === 'Open' && Boolean(r.imanageWorkspaceId)).length,
    heldJobsCount: jobs.filter((j) => j.status === 'held_vendor_unavailable' || j.status === 'dead_letter').length,
    discrepancies: requests
      .filter((r) => r.state === 'Open' && (!r.threeEMatterNumber || (iManageEnabled && !r.imanageWorkspaceId)))
      .map((r) => ({
        referenceNumber: r.referenceNumber,
        missing3E: !r.threeEMatterNumber,
        missingIManage: iManageEnabled ? !r.imanageWorkspaceId : false,
      })),
  };
}

export interface SupabaseConnectorProfile {
  projectUrl: string;
  hasUrl: boolean;
  hasAnonKey: boolean;
  hasServiceRoleKey: boolean;
  hasDatabaseUrl: boolean;
}

export function getSupabaseConnectorProfile(): SupabaseConnectorProfile {
  const configuredUrl = process.env.SUPABASE_URL?.trim();
  return {
    projectUrl: configuredUrl || 'https://vumfknvosxvdzzvbjwvy.supabase.co',
    hasUrl: Boolean(configuredUrl),
    hasAnonKey: Boolean(process.env.SUPABASE_ANON_KEY?.trim()),
    hasServiceRoleKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL?.trim()),
  };
}

function cleanSecret(val?: string): string {
  const trimmed = (val ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function classifyKeyFormat(key: string): string {
  if (!key) return 'missing';
  if (key.startsWith('eyJ')) return 'legacy_jwt';
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  return 'unknown_format';
}

async function probeSupabaseRest(projectUrl: string, key: string) {
  if (!key) return { ok: false, status: null, format: 'missing', detail: 'Not set' };
  const format = classifyKeyFormat(key);
  const headers: Record<string, string> = { apikey: key };
  if (format === 'legacy_jwt') {
    headers.Authorization = `Bearer ${key}`;
  }
  const res = await fetch(`${projectUrl}/rest/v1/`, { headers });
  let detail = res.ok ? 'OK' : `HTTP ${res.status}`;
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const sbErr = res.headers.get('sb-error-code');
    detail = sbErr ? `${sbErr}: ${bodyText.slice(0, 120)}` : bodyText.slice(0, 120) || detail;
  }
  return { ok: res.ok, status: res.status, format, detail };
}

export async function checkSupabaseConnectivity() {
  const profile = getSupabaseConnectorProfile();
  const anonKey = cleanSecret(process.env.SUPABASE_ANON_KEY);
  const serviceKey = cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const primaryKey = serviceKey || anonKey;

  let authHealthy = false;
  let authStatus: number | null = null;
  let authDetail = '';
  let anonCheck: Awaited<ReturnType<typeof probeSupabaseRest>> | null = null;
  let serviceRoleCheck: Awaited<ReturnType<typeof probeSupabaseRest>> | null = null;
  let error: string | undefined;

  try {
    const authRes = await fetch(`${profile.projectUrl}/auth/v1/settings`, {
      headers: anonKey ? { apikey: anonKey } : primaryKey ? { apikey: primaryKey } : undefined,
    });
    authStatus = authRes.status;
    authHealthy = authRes.ok;
    if (!authRes.ok) {
      authDetail = (await authRes.text().catch(() => '')).slice(0, 120);
    }

    anonCheck = await probeSupabaseRest(profile.projectUrl, anonKey);
    serviceRoleCheck = await probeSupabaseRest(profile.projectUrl, serviceKey);
  } catch (err) {
    error = (err as Error).message;
  }

  return {
    ...profile,
    authHealthy,
    authStatus,
    authDetail: authDetail || undefined,
    anonCheck,
    serviceRoleCheck,
    error,
  };
}

