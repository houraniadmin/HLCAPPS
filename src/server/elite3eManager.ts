import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';
import {
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import type {
  ThreeEARBillingRecord,
  ThreeEClientRecord,
  ThreeEMatterRecord,
  ThreeEOfficeRecord,
  ThreeEPartyRecord,
  ThreeEPracticeRecord,
  ThreeESyncResponse,
  ThreeETimekeeperRecord,
} from '../../supabase/functions/integration-3e-sync/index.ts';
import type { Elite3EDomainKey, Elite3EDomainMap, Elite3EIndexMaps } from './elite3eLocalStore.ts';
import {
  getListingStoreSnapshot,
  mapRawClientToListingRow,
  mapRawEntityToListingRow,
  resolveClientStatusLabel,
  type Elite3EListingClientRow,
  type Elite3EListingEntityRow,
  type Elite3EListingMeta,
} from './elite3eListingStore.ts';
import {
  mapRawTimekeeperToIncoming,
  type IncomingTimekeeperRow,
} from './elite3ePartnerStore.ts';

export type Elite3EConnectionId =
  | 'odata_preview'
  | 'rest_preview'
  | 'odata_production'
  | 'rest_production';

export type Elite3EProtocol = 'odata' | 'rest';
export type Elite3EEnvironment = 'preview' | 'production';

export type Elite3EConnectionStatus =
  | 'Not Configured'
  | 'Configuration Incomplete'
  | 'Authenticating'
  | 'Authentication Successful'
  | 'Connected'
  | 'Connection Failed';

export type Elite3EDiagnosticStage =
  | 'configuration_validation'
  | 'oauth_authentication'
  | 'api_authorization'
  | 'api_connectivity'
  | 'data_retrieval';

export interface Elite3EAppRegistrationOption {
  id: 'app_reg_1' | 'app_reg_2';
  label: string;
  clientId: string;
  objectId: string; // Informational only - never used for authentication
}

export const ELITE3E_TENANT_ID = '12fec9fe-650c-437f-8708-95038492c8fd';
export const ELITE3E_TOKEN_URL = `https://login.microsoftonline.com/${ELITE3E_TENANT_ID}/oauth2/v2.0/token`;
export const ELITE3E_PREVIEW_INSTANCE_ID = 'u3hytp9n2ewzpnrpgwr1ya';
export const ELITE3E_PREVIEW_ODATA_BASE_URL = 'https://api.elite.com/preview/3e/odata';
export const ELITE3E_PREVIEW_REST_BASE_URL = 'https://api.elite.com/preview/3e/v1';
export const ELITE3E_PREVIEW_INTEGRATION_URL = 'https://api.elite.com/preview/3e/integration/v1';
export const ELITE3E_PREVIEW_SCOPE = 'https://elite.com/prod/preview/3e/.default';
export const ELITE3E_PREVIEW_AUDIENCE = 'https://elite.com/prod/preview/3e';
export const ELITE3E_PREVIEW_CLIENT_ID = 'be6ca286-451a-4c39-a765-183e6a915ed0';
export const DEPRECATED_PREVIEW_CLIENT_IDS = new Set([
  '7f81e9a0-9971-40e7-847c-a03712f1934c',
  'fad1f30a-1e5d-4e17-bc55-cdac15b9d6e7',
]);

export function sanitizePreviewClientId(
  candidate: string | undefined,
  environment: 'preview' | 'production'
): string {
  const trimmed = (candidate ?? '').trim();
  if (environment === 'preview') {
    if (!trimmed || DEPRECATED_PREVIEW_CLIENT_IDS.has(trimmed.toLowerCase())) {
      return ELITE3E_PREVIEW_CLIENT_ID;
    }
  }
  return trimmed;
}

export const ELITE3E_APP_REGISTRATIONS: Elite3EAppRegistrationOption[] = [
  {
    id: 'app_reg_1',
    label: 'Application Registration 1',
    clientId: ELITE3E_PREVIEW_CLIENT_ID,
    objectId: 'd8fff83f-812c-4e93-9c31-f6212ff67d67',
  },
  {
    id: 'app_reg_2',
    label: 'Application Registration 2',
    clientId: ELITE3E_PREVIEW_CLIENT_ID,
    objectId: '35709335-a8f4-4a6d-a45c-7beeced5cdff',
  },
];

export const HTTP_STATUS_DIAGNOSTICS: Record<number, string> = {
  200: 'Request successful',
  400: 'Invalid request or authentication parameters',
  401: 'Authentication failed or token rejected',
  403: 'Insufficient permissions',
  404: 'Endpoint not found',
  429: 'Rate limit exceeded',
  500: 'Server-side error',
  502: 'Gateway or service availability issue',
  503: 'Gateway or service availability issue',
  504: 'Gateway or service availability issue',
};

export interface Elite3EStageResult {
  stage: Elite3EDiagnosticStage;
  ok: boolean;
  httpStatus?: number;
  summary: string;
  detail?: string;
}

export interface Elite3ELogEntry {
  id: string;
  connectionId: Elite3EConnectionId;
  timestamp: string;
  actor: string;
  action: 'config_updated' | 'test_connection' | 'odata_query' | 'rest_get' | 'token_renewed' | 'blocked';
  stage: Elite3EDiagnosticStage;
  ok: boolean;
  httpStatus?: number;
  message: string;
  durationMs?: number;
}

interface StoredConnectionConfig {
  id: Elite3EConnectionId;
  name: string;
  protocol: Elite3EProtocol;
  environment: Elite3EEnvironment;
  enabled: boolean; // Hard false for Production placeholders
  authMethod: 'OAuth 2.0 (Client Credentials)';
  readOnly: true;
  secretEnvVar: string;
  clientIdEnvVar: string;
  tenantId: string;
  tokenUrl: string;
  assignedAppReg: 'unassigned' | 'app_reg_1' | 'app_reg_2' | 'custom';
  clientId: string;
  apiResourceAudience: string;
  scope: string;
  baseUrl: string;
  integrationApiUrl?: string;
  instanceId: string;
  restTestPath?: string; // Confirmed documented GET endpoint ONLY - never invented
  timeoutMs: number;
  authStatus: Elite3EConnectionStatus;
  apiStatus: Elite3EConnectionStatus;
  lastTestedAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  lastStages: Elite3EStageResult[];
  updatedBy?: string;
  updatedAt?: string;
}

export interface Elite3EConnectionView {
  id: Elite3EConnectionId;
  name: string;
  protocol: Elite3EProtocol;
  environment: Elite3EEnvironment;
  enabled: boolean;
  isPlaceholder: boolean;
  authMethod: 'OAuth 2.0 (Client Credentials)';
  readOnly: true;
  secretEnvVar: string;
  clientIdEnvVar: string;
  hasClientSecret: boolean;
  tenantId: string;
  tokenUrl: string;
  assignedAppReg: 'unassigned' | 'app_reg_1' | 'app_reg_2' | 'custom';
  clientId: string;
  apiResourceAudience: string;
  scope: string;
  baseUrl: string;
  integrationApiUrl?: string;
  instanceId: string;
  restTestPath?: string;
  timeoutMs: number;
  authStatus: Elite3EConnectionStatus;
  apiStatus: Elite3EConnectionStatus;
  tokenCached: boolean;
  tokenExpiresAt?: string;
  lastTestedAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  lastStages: Elite3EStageResult[];
  missingFields: string[];
  updatedBy?: string;
  updatedAt?: string;
}

interface SnapshotData {
  configs: Partial<Record<Elite3EConnectionId, Partial<StoredConnectionConfig>>>;
  logs: Elite3ELogEntry[];
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  tokenType: string;
  scopeUsed: string;
  fingerprint: string; // Hash of clientId+tokenUrl+scope so config changes invalidate token immediately
}

const SNAPSHOT_PATH = path.join(
  resolvePrivateStorageRoot(),
  'elite3e-connections.json'
);

// STRICTLY isolated token cache per connection ID (never shared between OData & REST or Preview & Prod)
const independentTokenCache = new Map<Elite3EConnectionId, CachedToken>();

let lastRateLimitInfo: { remainingCalls: number | null; observedAt: string | null; connectionId: Elite3EConnectionId | null } = {
  remainingCalls: null,
  observedAt: null,
  connectionId: null,
};

export function captureRateLimitHeader(resp: Response, connectionId: Elite3EConnectionId): number | null {
  const raw = resp.headers.get('x-subscription-limit-remaining-calls');
  if (raw === null || raw.trim() === '') return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return null;
  lastRateLimitInfo = {
    remainingCalls: parsed,
    observedAt: new Date().toISOString(),
    connectionId,
  };
  return parsed;
}

export function getLastRateLimitInfo(): { remainingCalls: number | null; observedAt: string | null; connectionId: Elite3EConnectionId | null } {
  return { ...lastRateLimitInfo };
}

export function invalidateIndependentToken(connectionId: Elite3EConnectionId): void {
  independentTokenCache.delete(connectionId);
}

let configsMap: Map<Elite3EConnectionId, StoredConnectionConfig> | null = null;
let logsList: Elite3ELogEntry[] = [];

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function buildDefaultConfigs(): Map<Elite3EConnectionId, StoredConnectionConfig> {
  const map = new Map<Elite3EConnectionId, StoredConnectionConfig>();

  map.set('odata_preview', {
    id: 'odata_preview',
    name: 'Elite 3E OData Preview',
    protocol: 'odata',
    environment: 'preview',
    enabled: true,
    authMethod: 'OAuth 2.0 (Client Credentials)',
    readOnly: true,
    secretEnvVar: 'ELITE3E_ODATA_PREVIEW_CLIENT_SECRET',
    clientIdEnvVar: 'ELITE3E_ODATA_PREVIEW_CLIENT_ID',
    tenantId: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_TENANT_ID) || ELITE3E_TENANT_ID,
    tokenUrl: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_TOKEN_URL) || ELITE3E_TOKEN_URL,
    assignedAppReg: 'app_reg_1',
    clientId: sanitizePreviewClientId(cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_CLIENT_ID), 'preview'),
    apiResourceAudience: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_AUDIENCE) || ELITE3E_PREVIEW_AUDIENCE,
    scope: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_SCOPE) || ELITE3E_PREVIEW_SCOPE,
    baseUrl: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_BASE_URL) || ELITE3E_PREVIEW_ODATA_BASE_URL,
    instanceId: cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_INSTANCE_ID) || ELITE3E_PREVIEW_INSTANCE_ID,
    timeoutMs: 20_000,
    authStatus: 'Configuration Incomplete',
    apiStatus: 'Configuration Incomplete',
    lastStages: [],
  });

  map.set('rest_preview', {
    id: 'rest_preview',
    name: 'Elite 3E REST API Preview',
    protocol: 'rest',
    environment: 'preview',
    enabled: true,
    authMethod: 'OAuth 2.0 (Client Credentials)',
    readOnly: true,
    secretEnvVar: 'ELITE3E_REST_PREVIEW_CLIENT_SECRET',
    clientIdEnvVar: 'ELITE3E_REST_PREVIEW_CLIENT_ID',
    tenantId: cleanEnv(process.env.ELITE3E_REST_PREVIEW_TENANT_ID) || ELITE3E_TENANT_ID,
    tokenUrl: cleanEnv(process.env.ELITE3E_REST_PREVIEW_TOKEN_URL) || ELITE3E_TOKEN_URL,
    assignedAppReg: 'app_reg_2',
    clientId: sanitizePreviewClientId(cleanEnv(process.env.ELITE3E_REST_PREVIEW_CLIENT_ID), 'preview'),
    apiResourceAudience: cleanEnv(process.env.ELITE3E_REST_PREVIEW_AUDIENCE) || ELITE3E_PREVIEW_AUDIENCE,
    scope: cleanEnv(process.env.ELITE3E_REST_PREVIEW_SCOPE) || ELITE3E_PREVIEW_SCOPE,
    baseUrl: cleanEnv(process.env.ELITE3E_REST_PREVIEW_BASE_URL) || ELITE3E_PREVIEW_REST_BASE_URL,
    integrationApiUrl: cleanEnv(process.env.ELITE3E_REST_PREVIEW_INTEGRATION_URL) || ELITE3E_PREVIEW_INTEGRATION_URL,
    instanceId: cleanEnv(process.env.ELITE3E_REST_PREVIEW_INSTANCE_ID) || ELITE3E_PREVIEW_INSTANCE_ID,
    restTestPath: '',
    timeoutMs: 20_000,
    authStatus: 'Configuration Incomplete',
    apiStatus: 'Configuration Incomplete',
    lastStages: [],
  });

  map.set('odata_production', {
    id: 'odata_production',
    name: 'Elite 3E OData Production',
    protocol: 'odata',
    environment: 'production',
    enabled: false,
    authMethod: 'OAuth 2.0 (Client Credentials)',
    readOnly: true,
    secretEnvVar: 'ELITE3E_ODATA_PROD_CLIENT_SECRET',
    clientIdEnvVar: 'ELITE3E_ODATA_PROD_CLIENT_ID',
    tenantId: ELITE3E_TENANT_ID,
    tokenUrl: ELITE3E_TOKEN_URL,
    assignedAppReg: 'unassigned',
    clientId: '',
    apiResourceAudience: '',
    scope: '',
    baseUrl: '',
    instanceId: '',
    timeoutMs: 20_000,
    authStatus: 'Not Configured',
    apiStatus: 'Not Configured',
    lastStages: [],
  });

  map.set('rest_production', {
    id: 'rest_production',
    name: 'Elite 3E REST API Production',
    protocol: 'rest',
    environment: 'production',
    enabled: false,
    authMethod: 'OAuth 2.0 (Client Credentials)',
    readOnly: true,
    secretEnvVar: 'ELITE3E_REST_PROD_CLIENT_SECRET',
    clientIdEnvVar: 'ELITE3E_REST_PROD_CLIENT_ID',
    tenantId: ELITE3E_TENANT_ID,
    tokenUrl: ELITE3E_TOKEN_URL,
    assignedAppReg: 'unassigned',
    clientId: '',
    apiResourceAudience: '',
    scope: '',
    baseUrl: '',
    integrationApiUrl: '',
    instanceId: '',
    restTestPath: '',
    timeoutMs: 20_000,
    authStatus: 'Not Configured',
    apiStatus: 'Not Configured',
    lastStages: [],
  });

  return map;
}

function ensureLoaded(): Map<Elite3EConnectionId, StoredConnectionConfig> {
  if (configsMap) return configsMap;
  const map = buildDefaultConfigs();
  try {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      const parsed = JSON.parse(readEncryptedTextFile(SNAPSHOT_PATH)) as Partial<SnapshotData>;
      if (parsed.configs && typeof parsed.configs === 'object') {
        for (const [id, saved] of Object.entries(parsed.configs) as Array<
          [Elite3EConnectionId, Partial<StoredConnectionConfig> | undefined]
        >) {
          const base = map.get(id);
          if (!base || !saved) continue;
          // Production placeholders MUST stay disabled regardless of snapshot
          const lockedEnabled = base.environment === 'production' ? false : true;
          map.set(id, {
            ...base,
            tenantId: typeof saved.tenantId === 'string' && saved.tenantId.trim() ? saved.tenantId.trim() : base.tenantId,
            tokenUrl: typeof saved.tokenUrl === 'string' && saved.tokenUrl.trim() ? saved.tokenUrl.trim() : base.tokenUrl,
            assignedAppReg: (() => {
              const savedCid = (typeof saved.clientId === 'string' ? saved.clientId.trim() : '').toLowerCase();
              const isDeprecatedOrEmptyPreview =
                base.environment === 'preview' &&
                (!savedCid ||
                  savedCid === '7f81e9a0-9971-40e7-847c-a03712f1934c' ||
                  savedCid === 'fad1f30a-1e5d-4e17-bc55-cdac15b9d6e7');
              if (isDeprecatedOrEmptyPreview) return base.assignedAppReg;
              return saved.assignedAppReg === 'app_reg_1' ||
                saved.assignedAppReg === 'app_reg_2' ||
                saved.assignedAppReg === 'custom' ||
                saved.assignedAppReg === 'unassigned'
                ? saved.assignedAppReg
                : base.assignedAppReg;
            })(),
            clientId: (() => {
              const savedCid = typeof saved.clientId === 'string' ? saved.clientId.trim() : '';
              const lower = savedCid.toLowerCase();
              if (
                base.environment === 'preview' &&
                (!savedCid ||
                  lower === '7f81e9a0-9971-40e7-847c-a03712f1934c' ||
                  lower === 'fad1f30a-1e5d-4e17-bc55-cdac15b9d6e7')
              ) {
                return base.clientId;
              }
              return savedCid || base.clientId;
            })(),
            apiResourceAudience:
              typeof saved.apiResourceAudience === 'string' ? saved.apiResourceAudience.trim() : base.apiResourceAudience,
            scope: typeof saved.scope === 'string' ? saved.scope.trim() : base.scope,
            baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl.trim() : base.baseUrl,
            integrationApiUrl:
              typeof saved.integrationApiUrl === 'string'
                ? saved.integrationApiUrl.trim()
                : base.integrationApiUrl,
            instanceId: typeof saved.instanceId === 'string' ? saved.instanceId.trim() : base.instanceId,
            restTestPath: typeof saved.restTestPath === 'string' ? saved.restTestPath.trim() : base.restTestPath,
            timeoutMs:
              typeof saved.timeoutMs === 'number' && Number.isFinite(saved.timeoutMs)
                ? Math.max(3000, Math.min(60000, Math.round(saved.timeoutMs)))
                : base.timeoutMs,
            authStatus: saved.authStatus ?? base.authStatus,
            apiStatus: saved.apiStatus ?? base.apiStatus,
            lastTestedAt: saved.lastTestedAt,
            lastSuccessAt: saved.lastSuccessAt,
            lastError: saved.lastError ? redactSecrets(saved.lastError) : undefined,
            lastStages: Array.isArray(saved.lastStages) ? saved.lastStages : [],
            updatedBy: saved.updatedBy,
            updatedAt: saved.updatedAt,
            enabled: lockedEnabled,
          });
        }
      }
      if (Array.isArray(parsed.logs)) {
        logsList = parsed.logs.slice(0, 200);
      }
    }
  } catch (err) {
    console.warn('[Elite3E Manager] Snapshot load warning:', redactSecrets((err as Error).message));
  }
  configsMap = map;
  return map;
}

function saveSnapshot(): void {
  if (!configsMap) return;
  try {
    fs.mkdirSync(path.dirname(SNAPSHOT_PATH), { recursive: true });
    const configs: Partial<Record<Elite3EConnectionId, Partial<StoredConnectionConfig>>> = {};
    for (const [id, c] of configsMap.entries()) {
      // Strictly non-secret metadata only - never persist secrets or access tokens
      configs[id] = {
        tenantId: c.tenantId,
        tokenUrl: c.tokenUrl,
        assignedAppReg: c.assignedAppReg,
        clientId: c.clientId,
        apiResourceAudience: c.apiResourceAudience,
        scope: c.scope,
        baseUrl: c.baseUrl,
        integrationApiUrl: c.integrationApiUrl,
        instanceId: c.instanceId,
        restTestPath: c.restTestPath,
        timeoutMs: c.timeoutMs,
        authStatus: c.authStatus,
        apiStatus: c.apiStatus,
        lastTestedAt: c.lastTestedAt,
        lastSuccessAt: c.lastSuccessAt,
        lastError: c.lastError ? redactSecrets(c.lastError) : undefined,
        lastStages: c.lastStages,
        updatedBy: c.updatedBy,
        updatedAt: c.updatedAt,
      };
    }
    writeEncryptedTextFileAtomic(SNAPSHOT_PATH, JSON.stringify({ configs, logs: logsList.slice(0, 200) }, null, 2));
  } catch (err) {
    console.warn('[Elite3E Manager] Snapshot save warning:', redactSecrets((err as Error).message));
  }
}

export function isValidElite3EConnectionId(val: string): val is Elite3EConnectionId {
  return (
    val === 'odata_preview' ||
    val === 'rest_preview' ||
    val === 'odata_production' ||
    val === 'rest_production'
  );
}

function resolveClientSecret(cfg: StoredConnectionConfig): string {
  return cleanEnv(process.env[cfg.secretEnvVar]);
}

function resolveEffectiveClientId(cfg: StoredConnectionConfig): string {
  const fromCfg = sanitizePreviewClientId(cfg.clientId, cfg.environment);
  if (fromCfg) return fromCfg;
  const envClientId = cleanEnv(process.env[cfg.clientIdEnvVar]);
  return sanitizePreviewClientId(envClientId, cfg.environment);
}

export function redactSecrets(input: string, extraValues: string[] = []): string {
  return redactAllSecrets(input, extraValues);
}

function isBlockedIp(ip: string): boolean {
  const n = ip.trim().toLowerCase();
  if (n.startsWith('::ffff:')) {
    const v4 = n.slice(7);
    if (net.isIPv4(v4)) return isBlockedIp(v4);
  }
  if (net.isIPv4(n)) {
    const p = n.split('.').map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isFinite(x) || x < 0 || x > 255)) return true;
    const [a, b] = p;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(n)) {
    return (
      n === '::' ||
      n === '::1' ||
      n.startsWith('fe80:') ||
      n.startsWith('fc') ||
      n.startsWith('fd') ||
      n.startsWith('ff')
    );
  }
  return true;
}

export async function validateOutboundHttpsUrl(
  rawUrl: string
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: 'URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS URLs are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded URL credentials are not permitted.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: 'Local or internal hostnames are not permitted.' };
  }
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      return { ok: false, error: 'Private, loopback, or link-local IP addresses are blocked.' };
    }
    return { ok: true, url: parsed.toString() };
  }
  const hasProxy = Boolean(
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  );
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.some((r) => isBlockedIp(r.address))) {
      return { ok: false, error: 'Hostname resolves to a restricted internal IP address.' };
    }
  } catch {
    if (!hasProxy) {
      return { ok: false, error: `Could not resolve hostname "${host}".` };
    }
  }
  return { ok: true, url: parsed.toString() };
}

function getHttpDiagnostic(status: number): string {
  return HTTP_STATUS_DIAGNOSTICS[status] ?? (status >= 200 && status < 300 ? 'Request successful' : `Unexpected HTTP status ${status}`);
}

function appendLog(entry: Omit<Elite3ELogEntry, 'id' | 'timestamp'>): void {
  const rec: Elite3ELogEntry = {
    ...entry,
    id: `e3e-log-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
    message: redactSecrets(entry.message),
  };
  logsList = [rec, ...logsList].slice(0, 200);
}

function computeMissingFields(cfg: StoredConnectionConfig): string[] {
  const missing: string[] = [];
  if (!cfg.tenantId) missing.push('Tenant ID');
  if (!cfg.tokenUrl) missing.push('OAuth Token URL');
  const effClientId = resolveEffectiveClientId(cfg);
  if (!effClientId) missing.push(`Client ID (assign App Registration 1 or 2, or set ${cfg.clientIdEnvVar})`);
  if (!resolveClientSecret(cfg)) missing.push(`Client Secret (server secret ${cfg.secretEnvVar})`);
  if (!cfg.scope) missing.push('OAuth Scope (<API_RESOURCE>/.default)');
  if (!cfg.baseUrl) missing.push(cfg.protocol === 'odata' ? 'OData Base URL' : 'REST API Base URL');
  if (cfg.protocol === 'rest' && !cfg.restTestPath?.trim()) {
    missing.push('Confirmed REST GET test endpoint path (e.g. from Elite 3E API docs)');
  }
  return missing;
}

function toView(cfg: StoredConnectionConfig): Elite3EConnectionView {
  const missingFields = computeMissingFields(cfg);
  const cached = independentTokenCache.get(cfg.id);
  const tokenValid = Boolean(cached && cached.expiresAtMs > Date.now() + 5_000);
  const effClientId = resolveEffectiveClientId(cfg);
  const effectiveAuthStatus: Elite3EConnectionStatus =
    cfg.environment === 'production'
      ? 'Not Configured'
      : cfg.authStatus === 'Authentication Successful' || cfg.authStatus === 'Connected'
        ? cfg.authStatus
        : cfg.authStatus === 'Connection Failed'
          ? 'Connection Failed'
          : missingFields.filter((f) => !f.startsWith('Confirmed REST')).length > 0
            ? 'Configuration Incomplete'
            : 'Not Configured';

  const effectiveApiStatus: Elite3EConnectionStatus =
    cfg.environment === 'production'
      ? 'Not Configured'
      : cfg.apiStatus === 'Connected'
        ? 'Connected'
        : cfg.apiStatus === 'Authentication Successful'
          ? 'Authentication Successful'
          : cfg.apiStatus === 'Connection Failed'
            ? 'Connection Failed'
            : missingFields.length > 0
              ? 'Configuration Incomplete'
              : 'Not Configured';

  return {
    id: cfg.id,
    name: cfg.name,
    protocol: cfg.protocol,
    environment: cfg.environment,
    enabled: cfg.enabled,
    isPlaceholder: cfg.environment === 'production',
    authMethod: cfg.authMethod,
    readOnly: true,
    secretEnvVar: cfg.secretEnvVar,
    clientIdEnvVar: cfg.clientIdEnvVar,
    hasClientSecret: Boolean(resolveClientSecret(cfg)),
    tenantId: cfg.tenantId,
    tokenUrl: cfg.tokenUrl,
    assignedAppReg: cfg.assignedAppReg,
    clientId: effClientId,
    apiResourceAudience: cfg.apiResourceAudience,
    scope: cfg.scope,
    baseUrl: cfg.baseUrl,
    integrationApiUrl: cfg.integrationApiUrl,
    instanceId: cfg.instanceId,
    restTestPath: cfg.restTestPath,
    timeoutMs: cfg.timeoutMs,
    authStatus: effectiveAuthStatus,
    apiStatus: effectiveApiStatus,
    tokenCached: tokenValid,
    tokenExpiresAt: tokenValid && cached ? new Date(cached.expiresAtMs).toISOString() : undefined,
    lastTestedAt: cfg.lastTestedAt,
    lastSuccessAt: cfg.lastSuccessAt,
    lastError: cfg.lastError ? redactSecrets(cfg.lastError) : undefined,
    lastStages: cfg.lastStages,
    missingFields,
    updatedBy: cfg.updatedBy,
    updatedAt: cfg.updatedAt,
  };
}

export function getElite3EOverview(): {
  tenantId: string;
  defaultTokenUrl: string;
  appRegistrations: Elite3EAppRegistrationOption[];
  connections: Elite3EConnectionView[];
} {
  const map = ensureLoaded();
  return {
    tenantId: ELITE3E_TENANT_ID,
    defaultTokenUrl: ELITE3E_TOKEN_URL,
    appRegistrations: ELITE3E_APP_REGISTRATIONS,
    connections: [
      toView(map.get('odata_preview')!),
      toView(map.get('rest_preview')!),
      toView(map.get('odata_production')!),
      toView(map.get('rest_production')!),
    ],
  };
}

export function getElite3EConnectionLogs(connectionId: Elite3EConnectionId): Elite3ELogEntry[] {
  ensureLoaded();
  return logsList.filter((l) => l.connectionId === connectionId).slice(0, 60);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function updateElite3EConnectionConfig(
  connectionId: Elite3EConnectionId,
  patch: {
    assignedAppReg?: string;
    clientId?: string;
    tenantId?: string;
    tokenUrl?: string;
    apiResourceAudience?: string;
    scope?: string;
    baseUrl?: string;
    integrationApiUrl?: string;
    instanceId?: string;
    restTestPath?: string;
    timeoutMs?: number;
  },
  actorName: string
): Promise<{ ok: true; connection: Elite3EConnectionView } | { ok: false; status: number; error: string }> {
  const map = ensureLoaded();
  const cfg = map.get(connectionId);
  if (!cfg) return { ok: false, status: 404, error: 'Connection configuration not found.' };

  if (cfg.environment === 'production') {
    return {
      ok: false,
      status: 403,
      error: 'Production connections are locked placeholders and cannot be activated or edited until explicitly authorized.',
    };
  }

  let nextAssigned = cfg.assignedAppReg;
  let nextClientId = cfg.clientId;
  if (patch.assignedAppReg !== undefined) {
    const raw = String(patch.assignedAppReg);
    if (raw === 'app_reg_1') {
      nextAssigned = 'app_reg_1';
      nextClientId = ELITE3E_APP_REGISTRATIONS[0].clientId;
    } else if (raw === 'app_reg_2') {
      nextAssigned = 'app_reg_2';
      nextClientId = ELITE3E_APP_REGISTRATIONS[1].clientId;
    } else if (raw === 'unassigned') {
      nextAssigned = 'unassigned';
      nextClientId = '';
    } else if (raw === 'custom') {
      nextAssigned = 'custom';
      const customId = String(patch.clientId ?? '').trim();
      if (customId && !UUID_RE.test(customId)) {
        return { ok: false, status: 400, error: 'Client ID must be a valid Application (Client) ID GUID - never an Object ID.' };
      }
      const objMatch = ELITE3E_APP_REGISTRATIONS.find(
        (a) => customId && a.objectId.toLowerCase() === customId.toLowerCase()
      );
      if (objMatch) {
        return {
          ok: false,
          status: 400,
          error: `Value matches the Object ID of ${objMatch.label}. Use Application (Client) ID "${objMatch.clientId}" instead.`,
        };
      }
      nextClientId = customId;
    }
  } else if (patch.clientId !== undefined) {
    const customId = String(patch.clientId).trim();
    if (customId && !UUID_RE.test(customId)) {
      return { ok: false, status: 400, error: 'Client ID must be a valid Application (Client) ID GUID.' };
    }
    const objMatch = ELITE3E_APP_REGISTRATIONS.find(
      (a) => customId && a.objectId.toLowerCase() === customId.toLowerCase()
    );
    if (objMatch) {
      return {
        ok: false,
        status: 400,
        error: `Value matches the Object ID of ${objMatch.label}. Use Application (Client) ID "${objMatch.clientId}" instead.`,
      };
    }
    const matched = ELITE3E_APP_REGISTRATIONS.find((a) => a.clientId.toLowerCase() === customId.toLowerCase());
    nextAssigned = matched ? matched.id : customId ? 'custom' : 'unassigned';
    nextClientId = customId;
  }

  const nextTokenUrl = patch.tokenUrl !== undefined ? String(patch.tokenUrl).trim() : cfg.tokenUrl;
  if (nextTokenUrl) {
    const v = await validateOutboundHttpsUrl(nextTokenUrl);
    if (!v.ok) return { ok: false, status: 400, error: `OAuth Token URL: ${v.error}` };
  }

  const nextBaseUrl = patch.baseUrl !== undefined ? String(patch.baseUrl).trim().replace(/\/+$/, '') : cfg.baseUrl;
  if (nextBaseUrl) {
    const v = await validateOutboundHttpsUrl(nextBaseUrl);
    if (!v.ok) return { ok: false, status: 400, error: `Base URL: ${v.error}` };
  }

  const nextIntegrationUrl =
    patch.integrationApiUrl !== undefined
      ? String(patch.integrationApiUrl).trim().replace(/\/+$/, '')
      : cfg.integrationApiUrl;
  if (nextIntegrationUrl) {
    const v = await validateOutboundHttpsUrl(nextIntegrationUrl);
    if (!v.ok) return { ok: false, status: 400, error: `Integration API URL: ${v.error}` };
  }

  const nextRestPath =
    patch.restTestPath !== undefined ? String(patch.restTestPath).trim() : cfg.restTestPath;
  if (nextRestPath && (!/^\/?[A-Za-z0-9\-._/?=&$%]+$/.test(nextRestPath) || nextRestPath.includes('..') || nextRestPath.includes('//'))) {
    return { ok: false, status: 400, error: 'REST test path must be a safe relative GET path without traversal or scheme.' };
  }

  const nextTimeout =
    patch.timeoutMs !== undefined && Number.isFinite(Number(patch.timeoutMs))
      ? Math.max(3000, Math.min(60000, Math.round(Number(patch.timeoutMs))))
      : cfg.timeoutMs;

  const updated: StoredConnectionConfig = {
    ...cfg,
    tenantId: patch.tenantId !== undefined ? String(patch.tenantId).trim() : cfg.tenantId,
    tokenUrl: nextTokenUrl,
    assignedAppReg: nextAssigned,
    clientId: nextClientId,
    apiResourceAudience:
      patch.apiResourceAudience !== undefined
        ? String(patch.apiResourceAudience).trim()
        : cfg.apiResourceAudience,
    scope: patch.scope !== undefined ? String(patch.scope).trim() : cfg.scope,
    baseUrl: nextBaseUrl,
    integrationApiUrl: nextIntegrationUrl,
    instanceId: patch.instanceId !== undefined ? String(patch.instanceId).trim() : cfg.instanceId,
    restTestPath: nextRestPath ? (nextRestPath.startsWith('/') ? nextRestPath : `/${nextRestPath}`) : '',
    timeoutMs: nextTimeout,
    updatedBy: actorName,
    updatedAt: new Date().toISOString(),
  };

  // Invalidate ONLY this connection's cached token when config changes
  independentTokenCache.delete(connectionId);

  const missingCore = computeMissingFields(updated).filter((f) => !f.startsWith('Confirmed REST'));
  updated.authStatus = missingCore.length > 0 ? 'Configuration Incomplete' : 'Not Configured';
  updated.apiStatus = computeMissingFields(updated).length > 0 ? 'Configuration Incomplete' : 'Not Configured';

  map.set(connectionId, updated);
  appendLog({
    connectionId,
    actor: actorName,
    action: 'config_updated',
    stage: 'configuration_validation',
    ok: true,
    message: `Updated config: appReg=${updated.assignedAppReg}, clientId=${updated.clientId || '(unset)'}, scope=${updated.scope || '(unset)'}, baseUrl=${updated.baseUrl || '(unset)'}, timeout=${updated.timeoutMs}ms.`,
  });
  saveSnapshot();
  return { ok: true, connection: toView(updated) };
}

async function fetchSafe(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= 3; hop++) {
      const check = await validateOutboundHttpsUrl(current);
      if (!check.ok) throw new Error(`Blocked URL: ${check.error}`);
      const resp = await fetch(check.url, { ...init, redirect: 'manual', signal: controller.signal });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        void resp.body?.cancel().catch(() => {});
        if (!loc) throw new Error(`Redirect (HTTP ${resp.status}) missing Location header.`);
        current = new URL(loc, check.url).toString();
        continue;
      }
      return resp;
    }
    throw new Error('Too many redirects from upstream API.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Acquires an isolated OAuth 2.0 access token via Microsoft Entra ID client_credentials grant
 * for a single Elite 3E connection. Automatically renews 60s before expiration.
 */
async function acquireIndependentToken(
  cfg: StoredConnectionConfig,
  actorName: string,
  options?: { forceRefresh?: boolean }
): Promise<
  | { ok: true; accessToken: string; expiresAtIso: string; renewed: boolean; httpStatus?: number }
  | { ok: false; httpStatus?: number; summary: string; detail: string }
> {
  const clientId = resolveEffectiveClientId(cfg);
  const clientSecret = resolveClientSecret(cfg);
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${cfg.id}|${cfg.tokenUrl}|${clientId}|${cfg.scope}`)
    .digest('hex');

  const cached = independentTokenCache.get(cfg.id);
  if (
    !options?.forceRefresh &&
    cached &&
    cached.fingerprint === fingerprint &&
    cached.expiresAtMs > Date.now() + 60_000
  ) {
    return {
      ok: true,
      accessToken: cached.accessToken,
      expiresAtIso: new Date(cached.expiresAtMs).toISOString(),
      renewed: false,
    };
  }
  if (options?.forceRefresh) {
    independentTokenCache.delete(cfg.id);
  }

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: cfg.scope,
  });

  const t0 = Date.now();
  try {
    let resp = await fetchSafe(
      cfg.tokenUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
      },
      cfg.timeoutMs
    );
    let rawText = await resp.text();
    let safeText = redactSecrets(rawText, [clientSecret]);
    const encodingChecks: string[] = [`urlencoded=${resp.status}`];

    if (!resp.ok && rawText.includes('AADSTS7000215')) {
      // Check 1: RFC 3986 unreserved tilde (~) without %7E encoding
      const rawEncoded = body.toString();
      if (/%7E/i.test(rawEncoded)) {
        const tildeResp = await fetchSafe(
          cfg.tokenUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: rawEncoded.replace(/%7E/gi, '~'),
          },
          cfg.timeoutMs
        );
        const tildeText = await tildeResp.text();
        encodingChecks.push(`urlencoded(~)=${tildeResp.status}`);
        if (tildeResp.ok) {
          resp = tildeResp;
          rawText = tildeText;
          safeText = redactSecrets(rawText, [clientSecret]);
        }
      }
    }

    if (!resp.ok && rawText.includes('AADSTS7000215')) {
      // Check 2: multipart/form-data (matches Postman form-data tab)
      const fd = new FormData();
      fd.append('grant_type', 'client_credentials');
      fd.append('client_id', clientId);
      fd.append('client_secret', clientSecret);
      fd.append('scope', cfg.scope);
      const fdResp = await fetchSafe(
        cfg.tokenUrl,
        {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: fd,
        },
        cfg.timeoutMs
      );
      const fdText = await fdResp.text();
      encodingChecks.push(`form-data=${fdResp.status}`);
      if (fdResp.ok) {
        resp = fdResp;
        rawText = fdText;
        safeText = redactSecrets(rawText, [clientSecret]);
      }
    }

    if (!resp.ok) {
      let errDesc = safeText;
      try {
        const j = JSON.parse(rawText) as { error?: string; error_description?: string };
        errDesc = redactSecrets(
          [j.error, j.error_description].filter(Boolean).join(': ') || safeText,
          [clientSecret]
        );
      } catch {
        // Keep safeText
      }
      const summary = `${resp.status} - ${getHttpDiagnostic(resp.status)}`;
      let shapeHint = '';
      if (errDesc.includes('AADSTS7000215')) {
        const rawEnv = process.env[cfg.secretEnvVar] ?? '';
        const otherEnvVar =
          cfg.id === 'odata_preview'
            ? 'ELITE3E_REST_PREVIEW_CLIENT_SECRET'
            : cfg.id === 'rest_preview'
              ? 'ELITE3E_ODATA_PREVIEW_CLIENT_SECRET'
              : '';
        const otherSecret = otherEnvVar ? cleanEnv(process.env[otherEnvVar]) : '';
        const sha8 = crypto.createHash('sha256').update(clientSecret).digest('hex').slice(0, 8);
        const notes: string[] = [
          `len=${clientSecret.length}`,
          `sha8=${sha8}`,
          `checks=[${encodingChecks.join(', ')}]`,
        ];
        if (otherSecret) {
          notes.push(`sameAsOtherPreview=${otherSecret === clientSecret ? 'yes' : 'no'}`);
        }
        if (UUID_RE.test(clientSecret)) {
          notes.push('GUID shape (likely Secret ID, not Secret Value)');
        } else if (clientSecret.startsWith('eyJ') && clientSecret.split('.').length === 3) {
          notes.push('JWT shape (access token, not Client Secret Value)');
        } else if (clientSecret.includes('\\')) {
          notes.push('contains backslash');
        }
        if (rawEnv !== rawEnv.trim()) {
          notes.push('had leading/trailing whitespace');
        }
        if (encodingChecks.length > 1) {
          notes.push('all encodings rejected by Entra - stored secret value differs from working Postman secret');
        }
        shapeHint = ` [Diagnostic ${cfg.secretEnvVar}: ${notes.join('; ')}]`;
      }
      const fullErr = shapeHint ? `${shapeHint} ${errDesc}` : errDesc;
      appendLog({
        connectionId: cfg.id,
        actor: actorName,
        action: 'token_renewed',
        stage: 'oauth_authentication',
        ok: false,
        httpStatus: resp.status,
        durationMs: Date.now() - t0,
        message: `OAuth token request failed: ${summary}. ${fullErr}`,
      });
      return { ok: false, httpStatus: resp.status, summary, detail: fullErr };
    }

    const parsed = JSON.parse(rawText) as {
      access_token?: string;
      expires_in?: number;
      token_type?: string;
    };
    if (!parsed.access_token) {
      return {
        ok: false,
        httpStatus: resp.status,
        summary: 'OAuth response missing access_token',
        detail: 'Microsoft Entra ID returned 200 without an access_token field.',
      };
    }

    const ttlSec = typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : 3600;
    const expiresAtMs = Date.now() + ttlSec * 1000;
    independentTokenCache.set(cfg.id, {
      accessToken: parsed.access_token,
      expiresAtMs,
      tokenType: parsed.token_type || 'Bearer',
      scopeUsed: cfg.scope,
      fingerprint,
    });

    appendLog({
      connectionId: cfg.id,
      actor: actorName,
      action: 'token_renewed',
      stage: 'oauth_authentication',
      ok: true,
      httpStatus: 200,
      durationMs: Date.now() - t0,
      message: `Acquired isolated OAuth 2.0 token (expires in ~${ttlSec}s; scope=${cfg.scope}).`,
    });

    return {
      ok: true,
      accessToken: parsed.access_token,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
      renewed: true,
      httpStatus: 200,
    };
  } catch (err) {
    const msg = redactSecrets((err as Error).message || 'OAuth network failure', [clientSecret]);
    appendLog({
      connectionId: cfg.id,
      actor: actorName,
      action: 'token_renewed',
      stage: 'oauth_authentication',
      ok: false,
      durationMs: Date.now() - t0,
      message: `OAuth token request error: ${msg}`,
    });
    return {
      ok: false,
      summary: 'OAuth token endpoint unreachable',
      detail: msg,
    };
  }
}

export async function testElite3EConnection(
  connectionId: Elite3EConnectionId,
  actorName: string
): Promise<{
  ok: boolean;
  connection: Elite3EConnectionView;
  stages: Elite3EStageResult[];
}> {
  const map = ensureLoaded();
  const cfg = map.get(connectionId);
  if (!cfg) {
    throw new Error('Connection configuration not found.');
  }

  if (cfg.environment === 'production') {
    const stage: Elite3EStageResult = {
      stage: 'configuration_validation',
      ok: false,
      summary: 'Production integration is disabled (placeholder only).',
      detail: 'Do not authenticate or connect to Production until explicitly authorized.',
    };
    appendLog({
      connectionId,
      actor: actorName,
      action: 'blocked',
      stage: 'configuration_validation',
      ok: false,
      message: 'Blocked connection test attempt on disabled Production placeholder.',
    });
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages: [stage] };
  }

  const nowIso = new Date().toISOString();
  const stages: Elite3EStageResult[] = [];
  cfg.lastTestedAt = nowIso;

  // Stage 1: Configuration Validation
  const clientId = resolveEffectiveClientId(cfg);
  const clientSecret = resolveClientSecret(cfg);
  const coreMissing: string[] = [];
  if (!cfg.tenantId) coreMissing.push('Tenant ID');
  if (!cfg.tokenUrl) coreMissing.push('OAuth Token URL');
  if (!clientId) coreMissing.push(`Client ID (assign App Registration 1 or 2, or set ${cfg.clientIdEnvVar})`);
  if (!clientSecret) coreMissing.push(`Client Secret (set server secret ${cfg.secretEnvVar})`);
  if (!cfg.scope) coreMissing.push('OAuth Scope');
  if (!cfg.baseUrl) coreMissing.push(cfg.protocol === 'odata' ? 'OData Base URL' : 'REST API Base URL');

  if (clientId && !UUID_RE.test(clientId)) {
    coreMissing.push('Valid Application (Client) ID GUID (do not use Object ID)');
  }
  const objectIdMatch = ELITE3E_APP_REGISTRATIONS.find(
    (a) => clientId && a.objectId.toLowerCase() === clientId.toLowerCase()
  );
  if (objectIdMatch) {
    coreMissing.push(
      `Client ID matches Object ID of ${objectIdMatch.label} - use Application (Client) ID "${objectIdMatch.clientId}" instead.`
    );
  }

  if (coreMissing.length > 0) {
    const s: Elite3EStageResult = {
      stage: 'configuration_validation',
      ok: false,
      summary: 'Configuration Incomplete',
      detail: `Missing or invalid: ${coreMissing.join('; ')}.`,
    };
    stages.push(s);
    cfg.authStatus = 'Configuration Incomplete';
    cfg.apiStatus = 'Configuration Incomplete';
    cfg.lastError = s.detail;
    cfg.lastStages = stages;
    appendLog({
      connectionId,
      actor: actorName,
      action: 'test_connection',
      stage: 'configuration_validation',
      ok: false,
      message: s.detail!,
    });
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages };
  }

  const tokenUrlCheck = await validateOutboundHttpsUrl(cfg.tokenUrl);
  const baseUrlCheck = await validateOutboundHttpsUrl(cfg.baseUrl);
  if (!tokenUrlCheck.ok || !baseUrlCheck.ok) {
    const detail = [!tokenUrlCheck.ok ? `Token URL: ${tokenUrlCheck.error}` : '', !baseUrlCheck.ok ? `Base URL: ${baseUrlCheck.error}` : '']
      .filter(Boolean)
      .join(' | ');
    const s: Elite3EStageResult = {
      stage: 'configuration_validation',
      ok: false,
      summary: 'Invalid URL configuration',
      detail,
    };
    stages.push(s);
    cfg.authStatus = 'Connection Failed';
    cfg.apiStatus = 'Connection Failed';
    cfg.lastError = detail;
    cfg.lastStages = stages;
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages };
  }

  stages.push({
    stage: 'configuration_validation',
    ok: true,
    summary: 'All required OAuth & endpoint settings are present.',
  });

  // Stage 2: OAuth 2.0 Authentication (independent per connection)
  cfg.authStatus = 'Authenticating';
  const tokenRes = await acquireIndependentToken(cfg, actorName);
  if (!tokenRes.ok) {
    stages.push({
      stage: 'oauth_authentication',
      ok: false,
      httpStatus: tokenRes.httpStatus,
      summary: tokenRes.summary,
      detail: tokenRes.detail,
    });
    cfg.authStatus = 'Connection Failed';
    cfg.apiStatus = 'Connection Failed';
    cfg.lastError = `${tokenRes.summary}: ${tokenRes.detail}`;
    cfg.lastStages = stages;
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages };
  }

  cfg.authStatus = 'Authentication Successful';
  stages.push({
    stage: 'oauth_authentication',
    ok: true,
    httpStatus: tokenRes.httpStatus ?? 200,
    summary: tokenRes.renewed
      ? 'OAuth 2.0 access token acquired.'
      : 'Valid cached OAuth 2.0 access token reused.',
  });

  // Determine authenticated read-only test endpoint
  // OData: $metadata (standard OData protocol endpoint)
  // REST: ONLY use user-confirmed restTestPath - NEVER invent REST API paths!
  if (cfg.protocol === 'rest' && !cfg.restTestPath?.trim()) {
    const waitStage: Elite3EStageResult = {
      stage: 'api_connectivity',
      ok: false,
      summary: 'Awaiting confirmed REST API GET endpoint',
      detail:
        'OAuth authentication succeeded, but no documented REST GET endpoint path is configured yet. Set a confirmed endpoint path in Configure before marking API Connected.',
    };
    stages.push(waitStage);
    cfg.apiStatus = 'Authentication Successful';
    cfg.lastError = waitStage.detail;
    cfg.lastStages = stages;
    appendLog({
      connectionId,
      actor: actorName,
      action: 'test_connection',
      stage: 'api_connectivity',
      ok: false,
      message: waitStage.detail!,
    });
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages };
  }

  const cleanBase = cfg.baseUrl.replace(/\/+$/, '');
  const primaryUrl =
    cfg.protocol === 'odata'
      ? `${cleanBase}/$metadata`
      : `${cleanBase}${cfg.restTestPath!.startsWith('/') ? '' : '/'}${cfg.restTestPath}`;

  // Stage 3–5: API Connectivity, Authorization & Safe Data Retrieval
  let testUrl = primaryUrl;
  const t0 = Date.now();
  try {
    const subKey = cleanEnv(
      process.env[cfg.protocol === 'odata' ? 'ELITE3E_ODATA_PREVIEW_SUBSCRIPTION_KEY' : 'ELITE3E_REST_PREVIEW_SUBSCRIPTION_KEY']
    );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      Accept: cfg.protocol === 'odata' ? 'application/xml, text/xml, */*' : 'application/json',
    };
    if (cfg.instanceId) {
      headers['X-3E-InstanceId'] = cfg.instanceId;
    }
    if (subKey) {
      headers['Ocp-Apim-Subscription-Key'] = subKey;
      headers['x-subscription-key'] = subKey;
    }

    const candidates: Array<{ label: string; url: string; accept?: string }> = [{ label: primaryUrl, url: primaryUrl }];
    if (cfg.protocol === 'odata') {
      if (cfg.instanceId) {
        candidates.push({
          label: `${cleanBase}/$metadata?3eInstanceId=<id>`,
          url: `${cleanBase}/$metadata?3eInstanceId=${encodeURIComponent(cfg.instanceId)}`,
        });
      }
      candidates.push({
        label: cleanBase,
        url: cleanBase,
        accept: 'application/json, application/xml, */*',
      });
      if (cfg.instanceId) {
        candidates.push({
          label: `${cleanBase}?3eInstanceId=<id>`,
          url: `${cleanBase}?3eInstanceId=${encodeURIComponent(cfg.instanceId)}`,
          accept: 'application/json, application/xml, */*',
        });
      }
    }

    let resp = await fetchSafe(testUrl, { method: 'GET', headers }, cfg.timeoutMs);
    let bodyText = await resp.text();
    const probeTrace: string[] = [`${candidates[0].label} -> ${resp.status}`];

    if (resp.status === 404 && candidates.length > 1) {
      for (const cand of candidates.slice(1)) {
        const nextHeaders = cand.accept ? { ...headers, Accept: cand.accept } : headers;
        const r = await fetchSafe(cand.url, { method: 'GET', headers: nextHeaders }, cfg.timeoutMs);
        const t = await r.text();
        probeTrace.push(`${cand.label} -> ${r.status}`);
        if (r.ok) {
          testUrl = cand.url;
          resp = r;
          bodyText = t;
          break;
        }
        if (r.status !== 404) {
          testUrl = cand.url;
          resp = r;
          bodyText = t;
          break;
        }
      }
    }

    const durationMs = Date.now() - t0;
    const diagnostic = getHttpDiagnostic(resp.status);

    if (resp.status === 401 || resp.status === 403) {
      const detail = redactSecrets(bodyText.slice(0, 300), [tokenRes.accessToken, clientSecret]);
      stages.push({
        stage: 'api_authorization',
        ok: false,
        httpStatus: resp.status,
        summary: `${resp.status} - ${diagnostic}`,
        detail: detail || diagnostic,
      });
      const combinedErr = detail && detail !== diagnostic ? `${resp.status} - ${diagnostic}: ${detail}` : `${resp.status} - ${diagnostic}`;
      cfg.apiStatus = 'Connection Failed';
      cfg.lastError = combinedErr;
      cfg.lastStages = stages;
      appendLog({
        connectionId,
        actor: actorName,
        action: 'test_connection',
        stage: 'api_authorization',
        ok: false,
        httpStatus: resp.status,
        durationMs,
        message: `GET ${testUrl} rejected: ${combinedErr}`,
      });
      saveSnapshot();
      return { ok: false, connection: toView(cfg), stages };
    }

    if (!resp.ok) {
      const detail = redactSecrets(bodyText.slice(0, 260), [tokenRes.accessToken, clientSecret]);
      const traceInfo = probeTrace.length > 1 ? ` [Tried: ${probeTrace.join('; ')}]` : '';
      const combinedErr = `${resp.status} - ${diagnostic}${detail && detail !== diagnostic ? `: ${detail}` : ''}${traceInfo}`;
      stages.push({
        stage: 'api_connectivity',
        ok: false,
        httpStatus: resp.status,
        summary: `${resp.status} - ${diagnostic}`,
        detail: `${detail || diagnostic}${traceInfo}`,
      });
      cfg.apiStatus = 'Connection Failed';
      cfg.lastError = combinedErr;
      cfg.lastStages = stages;
      appendLog({
        connectionId,
        actor: actorName,
        action: 'test_connection',
        stage: 'api_connectivity',
        ok: false,
        httpStatus: resp.status,
        durationMs,
        message: `GET ${testUrl} returned ${combinedErr}`,
      });
      saveSnapshot();
      return { ok: false, connection: toView(cfg), stages };
    }

    // Do NOT return sensitive Elite 3E payload contents from connection test - metadata summary only!
    stages.push({
      stage: 'api_authorization',
      ok: true,
      httpStatus: resp.status,
      summary: 'API accepted bearer token and authorized read-only request.',
    });
    stages.push({
      stage: 'api_connectivity',
      ok: true,
      httpStatus: resp.status,
      summary: `${resp.status} - ${diagnostic} (${durationMs} ms via ${testUrl.split('?')[0]})`,
    });
    stages.push({
      stage: 'data_retrieval',
      ok: true,
      httpStatus: resp.status,
      summary:
        cfg.protocol === 'odata'
          ? `Retrieved OData metadata/service document (${bodyText.length.toLocaleString()} bytes; payload omitted from diagnostic test).`
          : `Retrieved REST response (${bodyText.length.toLocaleString()} bytes; payload omitted from diagnostic test).`,
    });

    cfg.apiStatus = 'Connected';
    cfg.lastSuccessAt = new Date().toISOString();
    cfg.lastError = undefined;
    cfg.lastStages = stages;
    appendLog({
      connectionId,
      actor: actorName,
      action: 'test_connection',
      stage: 'data_retrieval',
      ok: true,
      httpStatus: resp.status,
      durationMs,
      message: `Connected cleanly via GET ${testUrl} (${resp.status}, ${bodyText.length} bytes).`,
    });
    saveSnapshot();
    return { ok: true, connection: toView(cfg), stages };
  } catch (err) {
    const msg = redactSecrets((err as Error).message || 'API connection failed', [tokenRes.accessToken, clientSecret]);
    stages.push({
      stage: 'api_connectivity',
      ok: false,
      summary: 'API endpoint unreachable',
      detail: msg,
    });
    cfg.apiStatus = 'Connection Failed';
    cfg.lastError = msg;
    cfg.lastStages = stages;
    appendLog({
      connectionId,
      actor: actorName,
      action: 'test_connection',
      stage: 'api_connectivity',
      ok: false,
      durationMs: Date.now() - t0,
      message: `GET ${testUrl} failed: ${msg}`,
    });
    saveSnapshot();
    return { ok: false, connection: toView(cfg), stages };
  }
}

/**
 * Read-only OData Preview query helper supporting GET, $filter, $select, $top (max 50), $skip.
 * Write operations are strictly prohibited until explicitly authorized.
 */
export async function executeODataPreviewGet(params: {
  entitySet: string;
  filter?: string;
  select?: string;
  expand?: string;
  top?: number;
  skip?: number;
  actorName: string;
}): Promise<{ ok: boolean; status: number; diagnostic: string; url?: string; data?: unknown; error?: string }> {
  const map = ensureLoaded();
  const cfg = map.get('odata_preview')!;
  const entitySet = normalizeEntitySetName(params.entitySet);
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,80}$/.test(entitySet)) {
    return { ok: false, status: 400, diagnostic: 'Invalid OData entity set name.', error: 'Use alphanumeric entity set names only.' };
  }
  const cleanExpand = params.expand?.trim() ?? '';
  if (cleanExpand && !/^[A-Za-z_][A-Za-z0-9_]{0,60}(?:,[A-Za-z_][A-Za-z0-9_]{0,60}){0,4}$/.test(cleanExpand)) {
    return { ok: false, status: 400, diagnostic: 'Invalid OData $expand parameter.', error: 'Use alphanumeric navigation property names only.' };
  }
  const tokenRes = await acquireIndependentToken(cfg, params.actorName);
  if (!tokenRes.ok) {
    return {
      ok: false,
      status: tokenRes.httpStatus ?? 401,
      diagnostic: tokenRes.summary,
      error: tokenRes.detail,
    };
  }
  const qp = new URLSearchParams();
  if (params.filter?.trim()) qp.set('$filter', params.filter.trim());
  if (params.select?.trim()) qp.set('$select', params.select.trim());
  if (cleanExpand) qp.set('$expand', cleanExpand);
  const safeTop = Math.max(1, Math.min(50, Math.round(params.top ?? 10)));
  qp.set('$top', String(safeTop));
  if (params.skip && params.skip > 0) qp.set('$skip', String(Math.round(params.skip)));

  const targetUrl = `${cfg.baseUrl.replace(/\/+$/, '')}/${entitySet}?${qp.toString()}`;
  const t0 = Date.now();
  try {
    const resp = await fetchSafe(
      targetUrl,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          Accept: 'application/json',
          ...(cfg.instanceId ? { 'X-3E-InstanceId': cfg.instanceId } : {}),
        },
      },
      cfg.timeoutMs
    );
    const text = await resp.text();
    const diag = getHttpDiagnostic(resp.status);
    appendLog({
      connectionId: 'odata_preview',
      actor: params.actorName,
      action: 'odata_query',
      stage: resp.ok ? 'data_retrieval' : resp.status === 401 || resp.status === 403 ? 'api_authorization' : 'api_connectivity',
      ok: resp.ok,
      httpStatus: resp.status,
      durationMs: Date.now() - t0,
      message: `OData GET ${entitySet} ($top=${safeTop}): ${resp.status} (${diag}).`,
    });
    saveSnapshot();
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        diagnostic: diag,
        error: redactSecrets(text.slice(0, 300), [tokenRes.accessToken]),
      };
    }
    let data: unknown = text.slice(0, 4000);
    try {
      data = JSON.parse(text);
    } catch {
      // Leave bounded text slice
    }
    return { ok: true, status: resp.status, diagnostic: diag, url: targetUrl, data };
  } catch (err) {
    return { ok: false, status: 502, diagnostic: 'Gateway or service availability issue', error: redactSecrets((err as Error).message) };
  }
}

function escapeODataStringLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function toRecordArray(data: unknown): Array<Record<string, unknown>> {
  if (!data || typeof data !== 'object') return [];
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.value)) {
    return obj.value.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }
  return [];
}

function pickFieldStr(obj: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!obj) return '';
  for (const key of keys) {
    if (key in obj) {
      const v = obj[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number' && Number.isFinite(v)) return String(v).trim();
    }
    const lower = key.toLowerCase();
    for (const k of Object.keys(obj)) {
      if (k.toLowerCase() === lower) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (typeof v === 'number' && Number.isFinite(v)) return String(v).trim();
      }
    }
  }
  return '';
}

/**
 * Resolves a full read-only Elite 3E person/timekeeper profile by chaining
 * Entity -> Timekeeper -> TkprDate (+ Title lookup) -> Site -> Address.
 */
export async function lookupElite3EFullPersonProfile(params: {
  query: string;
  actorName: string;
}): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  query: string;
  summary: {
    displayName: string | null;
    entIndex: number | null;
    entityType: string | null;
    loadNumber: string | null;
    tkprIndex: number | null;
    timekeeperNumber: string | null;
    email: string | null;
    rawTitle: string | null;
    resolvedTitle: string | null;
    office: string | null;
    department: string | null;
    section: string | null;
    practiceGroup: string | null;
    status: string | null;
  } | null;
  entity: Record<string, unknown> | null;
  timekeeper: Record<string, unknown> | null;
  tkprDate: Record<string, unknown> | null;
  titleLookup: Record<string, unknown> | null;
  sites: Array<Record<string, unknown>>;
  addresses: Array<Record<string, unknown>>;
  matchesFound: number;
  steps: Array<{ entitySet: string; filter: string; status: number; rows: number; error?: string }>;
}> {
  const rawQuery = (params.query ?? '').trim().slice(0, 100);
  const steps: Array<{ entitySet: string; filter: string; status: number; rows: number; error?: string }> = [];
  if (!rawQuery) {
    return {
      ok: false,
      status: 400,
      error: 'Enter a display name, EntIndex, or Timekeeper number (e.g. Chadi Hourani, 0009, 17).',
      query: '',
      summary: null,
      entity: null,
      timekeeper: null,
      tkprDate: null,
      titleLookup: null,
      sites: [],
      addresses: [],
      matchesFound: 0,
      steps,
    };
  }

  const runStep = async (entitySet: string, filter: string, top = 10) => {
    const res = await executeODataPreviewGet({ entitySet, filter, top, actorName: params.actorName });
    const rows = res.ok ? toRecordArray(res.data) : [];
    steps.push({
      entitySet,
      filter,
      status: res.status,
      rows: rows.length,
      ...(res.ok ? {} : { error: res.error || res.diagnostic }),
    });
    return { res, rows };
  };

  const escaped = escapeODataStringLiteral(rawQuery);
  const isDigits = /^\d+$/.test(rawQuery);

  let entityRows: Array<Record<string, unknown>> = [];
  if (isDigits) {
    const r1 = await runStep('Entity', `EntIndex eq ${Number(rawQuery)}`, 5);
    entityRows = r1.rows;
    if (entityRows.length === 0) {
      const r2 = await runStep('Entity', `LoadNumber eq '${escaped}'`, 5);
      entityRows = r2.rows;
    }
  }
  if (entityRows.length === 0) {
    const r3 = await runStep('Entity', `contains(DisplayName,'${escaped}')`, 5);
    entityRows = r3.rows;
  }

  const entity =
    entityRows.find((e) => pickFieldStr(e, ['LoadSource']).toLowerCase() === 'timekeeper') ??
    entityRows[0] ??
    null;

  const entIndexRaw = entity ? pickFieldStr(entity, ['EntIndex']) : '';
  const entIndex = /^\d+$/.test(entIndexRaw) ? Number(entIndexRaw) : null;
  const loadNumber = entity ? pickFieldStr(entity, ['LoadNumber']) || null : null;

  // Step 2: Timekeeper
  let tkRows: Array<Record<string, unknown>> = [];
  if (entIndex !== null) {
    tkRows = (await runStep('Timekeeper', `Entity eq ${entIndex}`, 5)).rows;
  }
  if (tkRows.length === 0 && (loadNumber || isDigits)) {
    const tkNum = escapeODataStringLiteral(loadNumber || rawQuery);
    tkRows = (await runStep('Timekeeper', `Number eq '${tkNum}'`, 5)).rows;
  }
  if (tkRows.length === 0 && !isDigits) {
    tkRows = (await runStep('Timekeeper', `contains(DisplayName,'${escaped}')`, 5)).rows;
  }
  const timekeeper = tkRows[0] ?? null;

  const tkprIndexRaw = timekeeper ? pickFieldStr(timekeeper, ['TkprIndex', 'TimekeeperIndex']) : '';
  const tkprIndex = /^\d+$/.test(tkprIndexRaw) ? Number(tkprIndexRaw) : null;
  const timekeeperNumber = timekeeper ? pickFieldStr(timekeeper, ['Number', 'TimekeeperID']) || null : null;

  // Step 3: Effective-dated TkprDate + optional Title lookup
  let tkprDate: Record<string, unknown> | null = null;
  let titleLookup: Record<string, unknown> | null = null;
  if (tkprIndex !== null) {
    let dateRows = (await runStep('TkprDate', `TimekeeperLkUp eq ${tkprIndex}`, 20)).rows;
    if (dateRows.length === 0) {
      dateRows = (await runStep('TkprDate', `Timekeeper eq ${tkprIndex}`, 20)).rows;
    }
    if (dateRows.length > 0) {
      dateRows.sort((a, b) => {
        const am = Date.parse(pickFieldStr(a, ['EffStart'])) || 0;
        const bm = Date.parse(pickFieldStr(b, ['EffStart'])) || 0;
        return bm - am;
      });
      tkprDate = dateRows[0];
    }
  }

  const rawTitle =
    pickFieldStr(tkprDate, ['Title', 'TkprTitle', 'Position', 'Category', 'TkprCategory', 'TkprType']) ||
    pickFieldStr(timekeeper, ['Title', 'TkprTitle', 'Position', 'Category', 'TkprCategory', 'TkprType']) ||
    null;

  // Verified against E3E.OData.AllTypes.Title: Title does NOT have TitleIndex; key is string Code.
  if (rawTitle) {
    const titleEsc = escapeODataStringLiteral(rawTitle);
    let tRows = (await runStep('Title', `Code eq '${titleEsc}'`, 5)).rows;
    if (tRows.length === 0) {
      const allT = await runStep('Title', '', 50);
      tRows = allT.rows.filter(
        (r) =>
          pickFieldStr(r, ['Code', 'TitleID', 'ID', 'Id']).toLowerCase() === rawTitle.toLowerCase()
      );
    }
    if (tRows.length > 0) {
      titleLookup = tRows[0];
    }
  }

  // Resolve Office and Department code descriptions (best-effort)
  const rawOffice =
    pickFieldStr(tkprDate, ['Office', 'OfficeCode']) ||
    pickFieldStr(timekeeper, ['Office', 'OfficeCode']) ||
    null;
  const rawDept =
    pickFieldStr(tkprDate, ['Department', 'Dept']) ||
    pickFieldStr(timekeeper, ['Department']) ||
    null;
  let officeName: string | null = rawOffice;
  let deptName: string | null = rawDept;
  if (rawOffice) {
    const oRows = (await runStep('Office', `Code eq '${escapeODataStringLiteral(rawOffice)}'`, 5)).rows;
    const desc = pickFieldStr(oRows[0], ['Description', 'Name']);
    if (desc) officeName = `${desc} (${rawOffice})`;
  }
  if (rawDept) {
    const dRows = (await runStep('Department', `Code eq '${escapeODataStringLiteral(rawDept)}'`, 5)).rows;
    const desc = pickFieldStr(dRows[0], ['Description', 'Name']);
    if (desc) deptName = `${desc} (${rawDept})`;
  }

  // Step 4: Email resolution - try Timekeeper.WF_User -> NxBaseUser / NxUser first
  // (Verified: E3E.OData.AllTypes.Site does NOT have an 'Entity' attribute.)
  let wfUserEmail: string | null = null;
  const wfUserId = pickFieldStr(timekeeper, ['WF_User', 'NxUser', 'NxBaseUser']);
  const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wfUserId);
  if (wfUserId && isGuid) {
    const userCandidates: Array<{ set: string; filter: string }> = [
      { set: 'NxUser', filter: `NxUserID eq ${wfUserId}` },
      { set: 'NxBaseUser', filter: `NxBaseUserID eq ${wfUserId}` },
    ];
    for (const uc of userCandidates) {
      const uRows = (await runStep(uc.set, uc.filter, 5)).rows;
      if (uRows.length > 0) {
        const candidateEmail = pickFieldStr(uRows[0], ['EmailAddr', 'Email', 'EMail', 'EmailAddress', 'SMTPAddress', 'NetworkAlias']);
        if (candidateEmail.includes('@')) {
          wfUserEmail = candidateEmail.toLowerCase();
          break;
        }
      }
    }
  }

  // Step 5: Read Entity -> Relates (Relationship) -> Sites -> Email (OData $expand)
  let sites: Array<Record<string, unknown>> = [];
  const addresses: Array<Record<string, unknown>> = [];
  const finalEntIndex =
    entIndex ??
    (timekeeper && /^\d+$/.test(pickFieldStr(timekeeper, ['Entity']))
      ? Number(pickFieldStr(timekeeper, ['Entity']))
      : null);

  if (finalEntIndex !== null && !wfUserEmail) {
    try {
      const cfg = ensureLoaded().get('odata_preview')!;
      const tokenRes = await acquireIndependentToken(cfg, params.actorName);
      if (tokenRes.ok) {
        const base = cfg.baseUrl.replace(/\/+$/, '');
        const hdrs = buildODataPreviewHeaders(cfg, tokenRes.accessToken, 'application/json');
        const expandUrl = `${base}/Entity?$filter=${encodeURIComponent(`EntIndex eq ${finalEntIndex}`)}&$expand=Relates&$top=1`;
        const eResp = await fetchSafe(expandUrl, { method: 'GET', headers: hdrs }, cfg.timeoutMs);
        captureRateLimitHeader(eResp, cfg.id);
        let foundRows = 0;
        if (eResp.ok) {
          const eJson = (await eResp.json().catch(() => null)) as unknown;
          const eRows = extractListingArray(eJson).rows;
          const rels = Array.isArray(eRows[0]?.Relates) ? (eRows[0].Relates as Array<Record<string, unknown>>) : [];
          for (const rel of rels) {
            const sList = Array.isArray(rel?.Sites)
              ? (rel.Sites as Array<Record<string, unknown>>)
              : Array.isArray(rel?.RelateSites)
              ? (rel.RelateSites as Array<Record<string, unknown>>)
              : [];
            for (const s of sList) {
              if (s && typeof s === 'object') sites.push(s);
            }
          }
          foundRows = sites.length;
        }
        steps.push({
          entitySet: 'Entity($expand=Relates)',
          filter: `EntIndex eq ${finalEntIndex}`,
          status: eResp.status,
          rows: foundRows,
          ...(eResp.ok ? {} : { error: `HTTP ${eResp.status}` }),
        });
      }
    } catch {
      // Non-fatal
    }
  }

  const siteEmail =
    sites
      .slice()
      .sort((a, b) => Number(Boolean(b.IsDefault)) - Number(Boolean(a.IsDefault)))
      .map((s) => pickFieldStr(s, ['Email', 'EmailAddr', 'EmailAddress', 'EMail']))
      .find((e) => e.includes('@')) ||
    null;

  const resolvedTitle =
    pickFieldStr(titleLookup, ['Description', 'Name']) || rawTitle || null;
  const email =
    siteEmail ||
    wfUserEmail ||
    addresses
      .map((a) => pickFieldStr(a, ['Email', 'EmailAddress', 'EMail']))
      .find((e) => e.includes('@')) ||
    pickFieldStr(timekeeper, ['Email', 'EmailAddress']) ||
    null;

  const foundAny = Boolean(entity || timekeeper);
  return {
    ok: foundAny,
    status: foundAny ? 200 : 404,
    ...(foundAny ? {} : { error: `No Elite 3E Entity or Timekeeper matched "${rawQuery}".` }),
    query: rawQuery,
    summary: foundAny
      ? {
          displayName: pickFieldStr(entity, ['DisplayName']) || pickFieldStr(timekeeper, ['DisplayName']) || null,
          entIndex: finalEntIndex,
          entityType: pickFieldStr(entity, ['EntityType']) || null,
          loadNumber,
          tkprIndex,
          timekeeperNumber,
          email,
          rawTitle,
          resolvedTitle,
          office: officeName,
          department: deptName,
          section: pickFieldStr(tkprDate, ['Section']) || null,
          practiceGroup: pickFieldStr(tkprDate, ['PracticeGroup', 'Practice']) || pickFieldStr(timekeeper, ['PracticeGroup']) || null,
          status: pickFieldStr(timekeeper, ['TkprStatus', 'Status']) || null,
        }
      : null,
    entity,
    timekeeper,
    tkprDate,
    titleLookup,
    sites,
    addresses,
    matchesFound: Math.max(entityRows.length, tkRows.length),
    steps,
  };
}

/**
 * Read-only REST API Preview GET helper - requires an explicit documented relative path.
 * Never invents REST endpoints and never performs writes.
 */
export async function executeRestPreviewGet(params: {
  relativePath: string;
  actorName: string;
}): Promise<{ ok: boolean; status: number; diagnostic: string; data?: unknown; error?: string }> {
  const map = ensureLoaded();
  const cfg = map.get('rest_preview')!;
  const rel = params.relativePath.trim();
  if (!rel || !/^\/?[A-Za-z0-9\-._/?=&$%]+$/.test(rel) || rel.includes('..')) {
    return { ok: false, status: 400, diagnostic: 'Invalid REST endpoint path.', error: 'Provide a confirmed relative GET path.' };
  }
  const tokenRes = await acquireIndependentToken(cfg, params.actorName);
  if (!tokenRes.ok) {
    return { ok: false, status: tokenRes.httpStatus ?? 401, diagnostic: tokenRes.summary, error: tokenRes.detail };
  }
  const targetUrl = `${cfg.baseUrl.replace(/\/+$/, '')}${rel.startsWith('/') ? '' : '/'}${rel}`;
  const t0 = Date.now();
  try {
    const resp = await fetchSafe(
      targetUrl,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          Accept: 'application/json',
          ...(cfg.instanceId ? { 'X-3E-InstanceId': cfg.instanceId } : {}),
        },
      },
      cfg.timeoutMs
    );
    const text = await resp.text();
    const diag = getHttpDiagnostic(resp.status);
    appendLog({
      connectionId: 'rest_preview',
      actor: params.actorName,
      action: 'rest_get',
      stage: resp.ok ? 'data_retrieval' : resp.status === 401 || resp.status === 403 ? 'api_authorization' : 'api_connectivity',
      ok: resp.ok,
      httpStatus: resp.status,
      durationMs: Date.now() - t0,
      message: `REST GET ${rel}: ${resp.status} (${diag}).`,
    });
    saveSnapshot();
    if (!resp.ok) {
      return { ok: false, status: resp.status, diagnostic: diag, error: redactSecrets(text.slice(0, 300), [tokenRes.accessToken]) };
    }
    let data: unknown = text.slice(0, 4000);
    try {
      data = JSON.parse(text);
    } catch {
      // Leave bounded text slice
    }
    return { ok: true, status: resp.status, diagnostic: diag, data };
  } catch (err) {
    return { ok: false, status: 502, diagnostic: 'Gateway or service availability issue', error: redactSecrets((err as Error).message) };
  }
}

// ---------------------------------------------------------------------------
// Live Read-Only Wiring Helpers (Directory Sync, New Request Pre-fill, Metadata Discovery)
// Strictly uses odata_preview isolated token cache - NEVER touches Production or REST tokens.
// ---------------------------------------------------------------------------

let cachedDiscoveredEntitySets: { sets: string[]; fetchedAtMs: number; baseUrl: string } | null = null;

function buildODataPreviewHeaders(cfg: StoredConnectionConfig, accessToken: string, accept: string): Record<string, string> {
  const subKey = cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_SUBSCRIPTION_KEY);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: accept,
  };
  if (cfg.instanceId) {
    headers['X-3E-InstanceId'] = cfg.instanceId;
  }
  if (subKey) {
    headers['Ocp-Apim-Subscription-Key'] = subKey;
    headers['x-subscription-key'] = subKey;
  }
  return headers;
}

function findPropCaseInsensitive(row: Record<string, unknown>, key: string): unknown {
  if (key in row) return row[key];
  const lower = key.toLowerCase();
  for (const k of Object.keys(row)) {
    if (k.toLowerCase() === lower) return row[k];
  }
  return undefined;
}

function pickStr(row: Record<string, unknown>, keys: string[], fallback = ''): string {
  for (const k of keys) {
    const v = findPropCaseInsensitive(row, k);
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return fallback;
}

function pickRef(row: Record<string, unknown>, keys: string[], fallback = ''): string {
  for (const k of keys) {
    const v = findPropCaseInsensitive(row, k);
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const nested = pickStr(obj, [
        'Number',
        'DisplayName',
        'Name',
        'Code',
        'ClientNumber',
        'MatterNumber',
        'TkprIndex',
        'ClientIndex',
        'MattIndex',
        'MatterIndex',
        'ID',
        'Id',
      ]);
      if (nested) return nested;
    }
  }
  return fallback;
}

function pickLatestChildObject(row: Record<string, unknown>, keys: string[]): Record<string, unknown> | null {
  for (const k of keys) {
    const v = findPropCaseInsensitive(row, k);
    if (Array.isArray(v) && v.length > 0) {
      const objs = v.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
      if (objs.length === 0) continue;
      objs.sort((a, b) => pickStr(b, ['EffStart', 'StartDate', 'Date']).localeCompare(pickStr(a, ['EffStart', 'StartDate', 'Date'])));
      return objs[0];
    }
    if (v && typeof v === 'object') return v as Record<string, unknown>;
  }
  return null;
}

function pickNum(row: Record<string, unknown>, keys: string[], fallback = 0): number {
  for (const k of keys) {
    const v = findPropCaseInsensitive(row, k);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  }
  return fallback;
}

function pickBool(row: Record<string, unknown>, keys: string[], fallback = false): boolean {
  for (const k of keys) {
    const v = findPropCaseInsensitive(row, k);
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') {
      const lower = v.trim().toLowerCase();
      if (lower === 'true' || lower === 'yes' || lower === '1' || lower === 'active' || lower === 'open') return true;
      if (lower === 'false' || lower === 'no' || lower === '0' || lower === 'inactive' || lower === 'closed') return false;
    }
  }
  return fallback;
}

function matchEntitySet(available: string[], candidates: string[]): string | null {
  const lowerMap = new Map(available.map((name) => [name.toLowerCase(), name]));
  for (const c of candidates) {
    const exact = lowerMap.get(c.toLowerCase());
    if (exact) return exact;
  }
  for (const c of candidates) {
    const needle = c.toLowerCase();
    const partial = available.find((name) => {
      const nl = name.toLowerCase();
      return (
        nl === needle ||
        nl === `${needle}collection` ||
        nl.endsWith(`_${needle}`) ||
        nl.endsWith(`.${needle}`)
      );
    });
    if (partial) return partial;
  }
  return null;
}

export function getElite3EPreviewReadiness(): {
  ready: boolean;
  hasClientSecret: boolean;
  clientId: string;
  baseUrl: string;
  instanceId: string;
  reason?: string;
} {
  const map = ensureLoaded();
  const cfg = map.get('odata_preview')!;
  const clientId = resolveEffectiveClientId(cfg);
  const hasSecret = Boolean(resolveClientSecret(cfg));
  const missing: string[] = [];
  if (!cfg.tenantId) missing.push('Tenant ID');
  if (!cfg.tokenUrl) missing.push('Token URL');
  if (!clientId) missing.push('Client ID');
  if (!hasSecret) missing.push(cfg.secretEnvVar);
  if (!cfg.scope) missing.push('Scope');
  if (!cfg.baseUrl) missing.push('OData Base URL');
  return {
    ready: missing.length === 0,
    hasClientSecret: hasSecret,
    clientId,
    baseUrl: cfg.baseUrl,
    instanceId: cfg.instanceId,
    reason: missing.length > 0 ? `Missing: ${missing.join(', ')}` : undefined,
  };
}

export async function discoverODataPreviewEntitySets(actorName: string): Promise<{
  ok: boolean;
  httpStatus?: number;
  entitySets: string[];
  rawBytes: number;
  urlUsed?: string;
  error?: string;
}> {
  const map = ensureLoaded();
  const cfg = map.get('odata_preview')!;
  const readiness = getElite3EPreviewReadiness();
  if (!readiness.ready) {
    return { ok: false, entitySets: [], rawBytes: 0, error: readiness.reason };
  }
  const cleanBase = cfg.baseUrl.replace(/\/+$/, '');
  if (
    cachedDiscoveredEntitySets &&
    cachedDiscoveredEntitySets.baseUrl === cleanBase &&
    Date.now() - cachedDiscoveredEntitySets.fetchedAtMs < 10 * 60_000
  ) {
    return { ok: true, httpStatus: 200, entitySets: cachedDiscoveredEntitySets.sets, rawBytes: 0, urlUsed: `${cleanBase}/$metadata` };
  }
  const tokenRes = await acquireIndependentToken(cfg, actorName);
  if (!tokenRes.ok) {
    return { ok: false, httpStatus: tokenRes.httpStatus, entitySets: [], rawBytes: 0, error: `${tokenRes.summary}: ${tokenRes.detail}` };
  }
  const urls = [
    `${cleanBase}/$metadata`,
    ...(cfg.instanceId ? [`${cleanBase}/$metadata?3eInstanceId=${encodeURIComponent(cfg.instanceId)}`] : []),
    cleanBase,
  ];
  let lastErr = 'No OData metadata endpoint responded.';
  let lastStatus: number | undefined;
  for (const url of urls) {
    try {
      const resp = await fetchSafe(
        url,
        {
          method: 'GET',
          headers: buildODataPreviewHeaders(
            cfg,
            tokenRes.accessToken,
            url.includes('$metadata') ? 'application/xml, text/xml, */*' : 'application/json, application/xml, */*'
          ),
        },
        cfg.timeoutMs
      );
      lastStatus = resp.status;
      const body = await resp.text();
      if (!resp.ok) {
        lastErr = `${resp.status} - ${getHttpDiagnostic(resp.status)}: ${redactSecrets(body.slice(0, 240), [tokenRes.accessToken])}`;
        if (resp.status === 404) continue;
        break;
      }
      const setsSet = new Set<string>();
      for (const m of body.matchAll(/<(?:[A-Za-z0-9_]+:)?EntitySet\s+[^>]*Name=["']([^"']+)["']/gi)) {
        if (m[1]) setsSet.add(m[1]);
      }
      if (setsSet.size === 0 && body.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(body) as { value?: Array<{ name?: string; url?: string; kind?: string }> };
          if (Array.isArray(parsed.value)) {
            for (const item of parsed.value) {
              if (item && typeof item.name === 'string' && item.name.trim()) {
                setsSet.add(item.name.trim());
              }
            }
          }
        } catch {
          // Ignore non-JSON body
        }
      }
      const sets = Array.from(setsSet).sort((a, b) => a.localeCompare(b));
      // Only cache non-empty discoveries so schema/permission updates re-check immediately
      if (sets.length > 0) {
        cachedDiscoveredEntitySets = { sets, fetchedAtMs: Date.now(), baseUrl: cleanBase };
      }
      appendLog({
        connectionId: 'odata_preview',
        actor: actorName,
        action: 'odata_query',
        stage: 'data_retrieval',
        ok: true,
        httpStatus: resp.status,
        message: `Discovered ${sets.length} EntitySet(s) from ${url.split('?')[0]}.`,
      });
      saveSnapshot();
      return { ok: true, httpStatus: resp.status, entitySets: sets, rawBytes: body.length, urlUsed: url.split('?')[0] };
    } catch (err) {
      lastErr = redactSecrets((err as Error).message || 'Metadata fetch failed', [tokenRes.accessToken]);
    }
  }
  return { ok: false, httpStatus: lastStatus, entitySets: [], rawBytes: 0, error: lastErr };
}

function normalizeEntitySetName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const segs = u.pathname.split('/').filter(Boolean);
      return decodeURIComponent(segs[segs.length - 1] ?? '').trim();
    } catch {
      const noQuery = trimmed.split('?')[0].replace(/\/+$/, '');
      const segs = noQuery.split('/').filter(Boolean);
      return segs[segs.length - 1] ?? trimmed;
    }
  }
  const noQuery = trimmed.split('?')[0].replace(/^\/+|\/+$/g, '');
  if (noQuery.includes('/')) {
    const segs = noQuery.split('/').filter(Boolean);
    return segs[segs.length - 1] ?? noQuery;
  }
  return noQuery;
}

function buildODataQueryString(opts: {
  top?: number;
  skip?: number;
  filter?: string;
  select?: string;
  expand?: string;
}): string {
  const parts: string[] = [];
  if (opts.filter?.trim()) parts.push(`$filter=${encodeURIComponent(opts.filter.trim())}`);
  if (opts.select?.trim()) parts.push(`$select=${opts.select.trim()}`);
  if (opts.expand?.trim()) parts.push(`$expand=${opts.expand.trim()}`);
  if (typeof opts.top === 'number' && Number.isFinite(opts.top) && opts.top > 0) {
    parts.push(`$top=${Math.max(1, Math.min(500, Math.round(opts.top)))}`);
  }
  if (typeof opts.skip === 'number' && Number.isFinite(opts.skip) && opts.skip > 0) {
    parts.push(`$skip=${Math.round(opts.skip)}`);
  }
  return parts.join('&');
}

async function fetchODataPreviewPages(params: {
  cfg: StoredConnectionConfig;
  accessToken: string;
  entitySet: string;
  top?: number;
  maxPages?: number;
  maxRecords?: number;
  filter?: string;
  select?: string;
  expand?: string;
}): Promise<
  | { ok: true; rows: Array<Record<string, unknown>>; truncated: boolean; totalCount?: number }
  | { ok: false; status: number; error: string }
> {
  const cleanBase = params.cfg.baseUrl.replace(/\/+$/, '');
  const normalizedSet = normalizeEntitySetName(params.entitySet);
  if (!normalizedSet) {
    return { ok: false, status: 400, error: 'Empty OData EntitySet name.' };
  }
  const allowedOrigin = new URL(cleanBase).origin;
  const hasExplicitTop = typeof params.top === 'number' && Number.isFinite(params.top) && params.top > 0;
  const baseQueryOpts = {
    top: hasExplicitTop ? params.top : undefined,
    filter: params.filter,
    select: params.select,
    expand: params.expand,
  };
  const queryStr = buildODataQueryString(baseQueryOpts);
  let nextUrl: string | null = `${cleanBase}/${encodeURIComponent(normalizedSet)}${queryStr ? `?${queryStr}` : ''}`;
  const maxPages = Math.max(1, Math.min(500, params.maxPages ?? 10));
  const maxRecords = Math.max(1, Math.min(50_000, params.maxRecords ?? 1000));
  const rows: Array<Record<string, unknown>> = [];
  const seenFirstRowFingerprints = new Set<string>();
  const deadlineMs = Date.now() + 120_000;
  let totalCount: number | undefined;
  let truncated = false;
  let firstPageSize = 0;

  for (let page = 0; page < maxPages && nextUrl; page++) {
    if (page > 0 && Date.now() >= deadlineMs) {
      truncated = true;
      break;
    }
    const reqHeaders = buildODataPreviewHeaders(params.cfg, params.accessToken, 'application/json');
    if (!hasExplicitTop) {
      reqHeaders.Prefer = 'odata.maxpagesize=1000';
    }
    const resp = await fetchSafe(
      nextUrl,
      {
        method: 'GET',
        headers: reqHeaders,
      },
      params.cfg.timeoutMs
    );
    captureRateLimitHeader(resp, params.cfg.id);
    const text = await resp.text();
    if (!resp.ok) {
      // If a server rejects a $skip fallback after page 1, return the rows already gathered safely
      if (page > 0 && rows.length > 0 && resp.status === 400) {
        break;
      }
      return {
        ok: false,
        status: resp.status,
        error: `${resp.status} - ${getHttpDiagnostic(resp.status)}: ${redactSecrets(text.slice(0, 240), [params.accessToken])}`,
      };
    }
    let parsed: {
      value?: unknown;
      '@odata.nextLink'?: unknown;
      'odata.nextLink'?: unknown;
      '@odata.count'?: unknown;
      'odata.count'?: unknown;
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      return { ok: false, status: 502, error: `EntitySet "${normalizedSet}" did not return valid JSON.` };
    }
    if (totalCount === undefined) {
      const c = parsed['@odata.count'] ?? parsed['odata.count'];
      if (typeof c === 'number' && Number.isFinite(c)) totalCount = c;
    }
    const pageRows: Array<Record<string, unknown>> = [];
    if (Array.isArray(parsed.value)) {
      for (const item of parsed.value) {
        if (item && typeof item === 'object') pageRows.push(item as Record<string, unknown>);
      }
    }
    if (pageRows.length === 0) break;

    const firstRowFp = JSON.stringify(pageRows[0]).slice(0, 240);
    if (page > 0 && seenFirstRowFingerprints.has(firstRowFp)) {
      // Server ignored $skip or looped back to page 1 - stop immediately
      break;
    }
    seenFirstRowFingerprints.add(firstRowFp);
    if (page === 0) firstPageSize = pageRows.length;

    const remaining = maxRecords - rows.length;
    if (pageRows.length > remaining) {
      rows.push(...pageRows.slice(0, remaining));
      truncated = true;
      break;
    }
    rows.push(...pageRows);
    if (rows.length >= maxRecords) {
      truncated = true;
      break;
    }

    const rawNext =
      typeof parsed['@odata.nextLink'] === 'string'
        ? parsed['@odata.nextLink'].trim()
        : typeof parsed['odata.nextLink'] === 'string'
          ? parsed['odata.nextLink'].trim()
          : '';
    if (rawNext) {
      const resolved = new URL(rawNext, `${cleanBase}/`);
      // Prevent SSRF / token leakage to an untrusted host via @odata.nextLink
      if (resolved.origin !== allowedOrigin || resolved.protocol !== 'https:') {
        break;
      }
      if (page === maxPages - 1) truncated = true;
      nextUrl = resolved.toString();
    } else if (!hasExplicitTop && pageRows.length === firstPageSize && [50, 100, 200, 250, 500, 1000].includes(pageRows.length)) {
      // Some OData servers enforce a default page size without emitting @odata.nextLink - safely probe $skip
      if (page === maxPages - 1) {
        truncated = true;
        break;
      }
      const skipQs = buildODataQueryString({ ...baseQueryOpts, skip: rows.length });
      nextUrl = `${cleanBase}/${encodeURIComponent(normalizedSet)}?${skipQs}`;
    } else {
      nextUrl = null;
    }
  }

  return { ok: true, rows, truncated, totalCount };
}

const DELTA_FIELD_CANDIDATES = [
  'TimeStamp',
  'Timestamp',
  'LastModifiedDate',
  'LastModified',
  'ModifiedDate',
  'ModDate',
  'DateModified',
  'UpdatedAt',
  'UpdatedDate',
  'LoadDate',
  'EditDate',
  'ChangeDate',
  'LastUpdateDate',
];

function parseIsoTimestampMs(val: unknown): number | null {
  if (typeof val !== 'string' || val.trim().length < 8) return null;
  const ms = Date.parse(val.trim());
  if (!Number.isFinite(ms)) return null;
  // Sanity-check plausible year range (1990..2100) so stray strings never poison watermarks
  const year = new Date(ms).getUTCFullYear();
  if (year < 1990 || year > 2100) return null;
  return ms;
}

function detectDeltaFieldAndWatermark(
  rows: Array<Record<string, unknown>>,
  preferredField?: string
): { field?: string; maxWatermarkIso?: string } {
  if (rows.length === 0) return {};
  const candidates = [preferredField, ...DELTA_FIELD_CANDIDATES].filter(
    (c): c is string => Boolean(c && c.trim())
  );
  const rowKeys = Object.keys(rows[0]);
  let chosenField: string | undefined;
  for (const cand of candidates) {
    const match = rowKeys.find((k) => k.toLowerCase() === cand.toLowerCase());
    if (match && parseIsoTimestampMs(rows[0][match]) !== null) {
      chosenField = match;
      break;
    }
  }
  if (!chosenField) {
    // Check a few rows in case row[0] had a null timestamp
    for (const cand of candidates) {
      const match = rowKeys.find((k) => k.toLowerCase() === cand.toLowerCase());
      if (match && rows.slice(0, 20).some((r) => parseIsoTimestampMs(r[match]) !== null)) {
        chosenField = match;
        break;
      }
    }
  }
  if (!chosenField) return {};

  let maxMs = -Infinity;
  for (const r of rows) {
    const ms = parseIsoTimestampMs(findPropCaseInsensitive(r, chosenField));
    if (ms !== null && ms > maxMs) maxMs = ms;
  }
  if (!Number.isFinite(maxMs)) return { field: chosenField };
  return { field: chosenField, maxWatermarkIso: new Date(maxMs).toISOString() };
}

export async function syncFromElite3EODataPreview(params: {
  idempotencyKey: string;
  correlationId: string;
  actorName: string;
  maxPagesPerSet?: number;
  syncType?: 'full' | 'delta';
  sinceUtc?: string;
  existingWatermarks?: Elite3EDomainMap<string>;
  existingDeltaFields?: Elite3EDomainMap<string>;
  existingCatalog?: {
    clients?: ThreeEClientRecord[];
    matters?: ThreeEMatterRecord[];
    timekeepers?: ThreeETimekeeperRecord[];
  };
  existingIndexMaps?: Elite3EIndexMaps;
}): Promise<
  ThreeESyncResponse & {
    discoveredEntitySets?: string[];
    syncType?: 'full' | 'delta';
    detectedDeltaFields?: Elite3EDomainMap<string>;
    newWatermarks?: Elite3EDomainMap<string>;
    indexMaps?: Elite3EIndexMaps;
  }
> {
  const syncType: 'full' | 'delta' = params.syncType === 'delta' ? 'delta' : 'full';
  const map = ensureLoaded();
  const cfg = map.get('odata_preview')!;
  const syncedAtUtc = new Date().toISOString();
  const readiness = getElite3EPreviewReadiness();
  if (!readiness.ready) {
    return {
      ok: false,
      mode: 'live_odata',
      environment: 'preview',
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      syncedAtUtc,
      error: readiness.reason || 'Elite 3E OData Preview is not configured.',
      clients: [],
      matters: [],
      parties: [],
      timekeepers: [],
      offices: [],
      practices: [],
      arBilling: [],
    };
  }

  const tokenRes = await acquireIndependentToken(cfg, params.actorName);
  if (!tokenRes.ok) {
    return {
      ok: false,
      mode: 'live_odata',
      environment: 'preview',
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      syncedAtUtc,
      error: `${tokenRes.summary}: ${tokenRes.detail}`,
      clients: [],
      matters: [],
      parties: [],
      timekeepers: [],
      offices: [],
      practices: [],
      arBilling: [],
    };
  }

  const warnings: string[] = [];
  const meta = await discoverODataPreviewEntitySets(params.actorName);
  const discovered = meta.ok ? meta.entitySets : [];
  if (!meta.ok && meta.error) {
    warnings.push(`$metadata discovery unavailable (${meta.error}); falling back to standard EntitySet names.`);
  }

  const pickSet = (candidates: string[]): string | null => {
    if (discovered.length > 0) return matchEntitySet(discovered, candidates);
    return candidates[0] ?? null;
  };

  const clientCandidates = ['Clients', 'Client', 'ClientMaster', 'ClientList', 'NxClient', 'CmClient'];
  const matterCandidates = ['Matters', 'Matter', 'MatterMaster', 'MatterList', 'NxMatter', 'CmMatter'];
  const partyCandidates = [
    'Entities',
    'Entity',
    'EntityOrg',
    'EntityPerson',
    'EntityOrganization',
    'EntityIndividual',
    'Parties',
    'Party',
    'NxEntity',
  ];
  const tkprCandidates = ['Timekeepers', 'Timekeeper', 'NxTimekeeper'];
  const officeCandidates = ['Offices', 'Office', 'NxOffice'];
  const practiceCandidates = ['PracticeGroups', 'PracticeGroup', 'Practices', 'Practice', 'Department', 'Departments'];
  const arCandidates = [
    'MatterBalances',
    'ARBalances',
    'MatterBalance',
    'ClientBalance',
    'ClientBalances',
    'MatterAR',
    'ArMaster',
    'ARDetail',
    'ARSummary',
    'Invoices',
    'Bills',
  ];

  const clientSet = pickSet(clientCandidates);
  const matterSet = pickSet(matterCandidates);
  const partySet = pickSet(partyCandidates);
  const tkprSet = pickSet(tkprCandidates);
  const officeSet = pickSet(officeCandidates);
  const practiceSet = pickSet(practiceCandidates);
  const arSet = pickSet(arCandidates);

  const detectedDeltaFields: Elite3EDomainMap<string> = {};
  const newWatermarks: Elite3EDomainMap<string> = {};

  const readRows = async (
    domainKey: Elite3EDomainKey,
    setName: string | null,
    label: string,
    alternates: string[] = [],
    limits?: { maxPages?: number; maxRecords?: number }
  ): Promise<{ setName: string | null; rows: Array<Record<string, unknown>>; deltaUsed: boolean }> => {
    if (!setName) {
      warnings.push(`${label}: no matching EntitySet found in $metadata.`);
      return { setName: null, rows: [], deltaUsed: false };
    }
    const tried = new Set<string>();
    const queue = [
      setName,
      ...alternates.filter((a) => discovered.length === 0 || discovered.some((d) => d.toLowerCase() === a.toLowerCase())),
    ];
    const deltaField = params.existingDeltaFields?.[domainKey];
    const rawWatermark = params.existingWatermarks?.[domainKey] || params.sinceUtc;
    const watermarkMs = rawWatermark ? parseIsoTimestampMs(rawWatermark) : null;
    // Subtract 60-second overlap cushion so same-second edits are never skipped (upserts are idempotent)
    const cushionedIso = watermarkMs !== null ? new Date(Math.max(0, watermarkMs - 60_000)).toISOString() : undefined;
    const safeFieldOk = Boolean(deltaField && /^[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(deltaField));
    const canDelta = syncType === 'delta' && safeFieldOk && Boolean(cushionedIso);

    const filterAttempts: Array<{ filter?: string; mode: 'delta_v4' | 'delta_v3' | 'full' }> = canDelta
      ? [
          { filter: `${deltaField} gt ${cushionedIso}`, mode: 'delta_v4' },
          { filter: `${deltaField} gt datetime'${cushionedIso!.replace(/Z$/i, '')}'`, mode: 'delta_v3' },
          { filter: undefined, mode: 'full' },
        ]
      : [{ filter: undefined, mode: 'full' }];

    let lastError = '';
    for (const candidate of queue) {
      const normalized = normalizeEntitySetName(candidate);
      if (!normalized || tried.has(normalized.toLowerCase())) continue;
      tried.add(normalized.toLowerCase());

      let hit404 = false;
      for (const attempt of filterAttempts) {
        const res = await fetchODataPreviewPages({
          cfg,
          accessToken: tokenRes.accessToken,
          entitySet: normalized,
          filter: attempt.filter,
          maxPages: limits?.maxPages ?? params.maxPagesPerSet ?? 10,
          maxRecords: limits?.maxRecords ?? 1000,
        });
        if (res.ok) {
          const detected = detectDeltaFieldAndWatermark(res.rows, deltaField);
          if (detected.field) detectedDeltaFields[domainKey] = detected.field;
          if (detected.maxWatermarkIso) newWatermarks[domainKey] = detected.maxWatermarkIso;

          if (attempt.mode === 'full' && canDelta) {
            warnings.push(
              `${label} (${normalized}): delta $filter on "${deltaField}" was rejected by Elite 3E; fell back to full read.`
            );
          } else if (res.rows.length === 0 && attempt.mode === 'full') {
            warnings.push(`${label} (${normalized}): query succeeded with 0 rows.`);
          } else if (res.truncated) {
            warnings.push(
              `${label} (${normalized}): fetched ${res.rows.length.toLocaleString()} row(s) - safety limit reached; additional records exist in Elite 3E.`
            );
          }
          return { setName: normalized, rows: res.rows, deltaUsed: attempt.mode !== 'full' };
        }
        lastError = `${label} (${normalized}): ${res.error}`;
        if (res.status === 404) {
          hit404 = true;
          break;
        }
        // Only continue to next filter format on HTTP 400
        if (res.status !== 400) {
          warnings.push(lastError);
          return { setName: normalized, rows: [], deltaUsed: false };
        }
      }
      if (!hit404) break;
    }
    warnings.push(lastError || `${label} (${setName}): failed.`);
    return { setName, rows: [], deltaUsed: false };
  };

  const [clientRes, matterRes, partyRes, tkprRes, officeRes, practiceRes, arRes] = await Promise.all([
    readRows('clients', clientSet, 'Clients', clientCandidates, { maxPages: 250, maxRecords: 25_000 }),
    readRows('matters', matterSet, 'Matters', matterCandidates, { maxPages: 250, maxRecords: 25_000 }),
    readRows('parties', partySet, 'Entities', partyCandidates, { maxPages: 250, maxRecords: 25_000 }),
    readRows('timekeepers', tkprSet, 'Timekeepers', tkprCandidates, { maxPages: 50, maxRecords: 5_000 }),
    readRows('offices', officeSet, 'Offices', officeCandidates, { maxPages: 10, maxRecords: 1_000 }),
    readRows('practices', practiceSet, 'Practices', practiceCandidates, { maxPages: 10, maxRecords: 1_000 }),
    readRows('arBilling', arSet, 'AR/Billing', arCandidates, { maxPages: 250, maxRecords: 25_000 }),
  ]);

  const clientRows = clientRes.rows;
  const matterRows = matterRes.rows;
  const partyRows = partyRes.rows;
  const tkprRows = tkprRes.rows;
  const officeRows = officeRes.rows;
  const practiceRows = practiceRes.rows;
  const arRows = arRes.rows;

  const noteUnmapped = (label: string, setName: string | null, rawRows: Array<Record<string, unknown>>, mappedCount: number) => {
    if (rawRows.length > 0 && mappedCount === 0) {
      const sampleKeys = Object.keys(rawRows[0]).slice(0, 18).join(', ');
      warnings.push(`${label} (${setName ?? 'unknown'}): returned ${rawRows.length} row(s), 0 mapped - field names: [${sampleKeys}]`);
    }
  };

  // Build cross-table lookup maps so numeric 3E internal indices (TkprIndex, ClientIndex, MattIndex)
  // resolve cleanly to formatted Numbers / DisplayNames across Clients, Matters, and ARMaster.
  // Pre-seed from the saved local snapshot so delta syncs resolve against unchanged parent tables.
  const tkprLookup = new Map<string, string>();
  if (params.existingIndexMaps?.timekeepers) {
    for (const [k, v] of Object.entries(params.existingIndexMaps.timekeepers)) {
      if (k && v) tkprLookup.set(k.toLowerCase(), v);
    }
  }
  for (const t of params.existingCatalog?.timekeepers ?? []) {
    if (!t.timekeeperId) continue;
    const formatted = t.displayName && t.displayName !== t.timekeeperId ? `${t.timekeeperId} (${t.displayName})` : t.timekeeperId;
    tkprLookup.set(t.timekeeperId.toLowerCase(), formatted);
  }
  const timekeepers: ThreeETimekeeperRecord[] = tkprRows
    .map((r) => {
      const timekeeperId = pickRef(r, ['Number', 'TkprIndex', 'TimekeeperIndex', 'TimekeeperID', 'TimekeeperId', 'ID', 'Id']);
      const displayName = pickRef(r, ['DisplayName', 'Name', 'FullName', 'TkprName'], timekeeperId);
      if (!timekeeperId || !displayName) return null;
      const formatted = displayName && displayName !== timekeeperId ? `${timekeeperId} (${displayName})` : timekeeperId;
      for (const keyName of ['Number', 'TkprIndex', 'TimekeeperIndex', 'TimekeeperID', 'TimekeeperId', 'ID', 'Id']) {
        const raw = pickStr(r, [keyName]);
        if (raw) tkprLookup.set(raw.toLowerCase(), formatted);
      }
      const rawIsPartner = ['IsPartner', 'is_partner', 'PartnerFlag', 'IsEquityPartner']
        .map((k) => findPropCaseInsensitive(r, k))
        .find((v) => v !== undefined && v !== null && v !== '');
      return {
        timekeeperId,
        displayName,
        title: pickRef(r, ['Title', 'TkprTitle', 'TkprType', 'Position', 'JobTitle', 'Category', 'TkprCategory'], ''),
        officeCode: pickRef(r, ['Office', 'OfficeCode', 'OfficeID'], 'DXB-ON'),
        practiceCode: pickRef(r, ['PracticeGroup', 'Department', 'PracticeCode'], 'GENERAL'),
        active: pickBool(r, ['IsActive', 'Active', 'TkprStatus'], true),
        ...(rawIsPartner !== undefined
          ? { isPartner: pickBool(r, ['IsPartner', 'is_partner', 'PartnerFlag', 'IsEquityPartner'], false) }
          : {}),
      } satisfies ThreeETimekeeperRecord;
    })
    .filter((x): x is ThreeETimekeeperRecord => x !== null);
  noteUnmapped('Timekeepers', tkprRes.setName, tkprRows, timekeepers.length);

  const clientLookup = new Map<string, string>();
  if (params.existingIndexMaps?.clients) {
    for (const [k, v] of Object.entries(params.existingIndexMaps.clients)) {
      if (k && v) clientLookup.set(k.toLowerCase(), v);
    }
  }
  for (const c of params.existingCatalog?.clients ?? []) {
    if (c.clientNumber) clientLookup.set(c.clientNumber.toLowerCase(), c.clientNumber);
  }

  // Extract document number & expiry date from standard or custom/UDF Elite 3E OData fields
  const normalizeExpiryIso = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (!m) return undefined;
    const iso = m[1];
    // Ignore SQL Server sentinel min/max dates used by Elite 3E
    if (iso === '1753-01-01' || iso === '1900-01-01' || iso === '9999-12-31' || iso === '0001-01-01') {
      return undefined;
    }
    return iso;
  };
  const extractDocumentAndExpiry = (
    row: Record<string, unknown>,
    child?: Record<string, unknown> | null
  ): { documentNumber?: string; documentExpiry?: string; documentType?: string } => {
    const sources: Record<string, unknown>[] = child ? [row, child] : [row];
    const EXPIRY_KEYS = [
      'LicenseExpiry',
      'TradeLicenseExpiry',
      'ExpiryDate',
      'ExpirationDate',
      'DocExpiryDate',
      'DocumentExpiry',
      'DocumentExpiryDate',
      'PassportExpiry',
      'PassportExpiryDate',
      'EmiratesIdExpiry',
      'EmiratesIDExpiry',
      'IDExpiry',
      'IdExpiryDate',
      'ValidTo',
      'CRExpiry',
      'RegistrationExpiry',
    ];
    const DOC_KEYS = [
      'TradeLicense',
      'TradeLicenseNo',
      'TradeLicenseNumber',
      'LicenseNo',
      'LicenseNumber',
      'CRNumber',
      'RegistrationNumber',
      'PassportNumber',
      'PassportNo',
      'EmiratesID',
      'EmiratesId',
      'NationalID',
      'GovID',
      'IDNumber',
      'DocNumber',
      'DocumentNumber',
      'TaxNum',
    ];

    let documentExpiry: string | undefined;
    let documentNumber: string | undefined;
    let documentType: string | undefined;

    for (const src of sources) {
      if (!documentExpiry) {
        for (const k of EXPIRY_KEYS) {
          const val = pickStr(src, [k]);
          const norm = normalizeExpiryIso(val);
          if (norm) {
            documentExpiry = norm;
            if (/passport/i.test(k)) documentType = 'passport';
            else if (/emirates/i.test(k)) documentType = 'emirates_id';
            else if (/license|cr|reg/i.test(k)) documentType = 'trade_license_cr';
            break;
          }
        }
      }
      if (!documentExpiry) {
        // Fallback: detect custom/UDF fields such as zLicenseExpiry_ccc or NxDocExpDate
        for (const [k, v] of Object.entries(src)) {
          if (typeof v !== 'string' || !v.trim()) continue;
          const kl = k.toLowerCase();
          if (kl === 'modifieddate' || kl === 'timestamp' || kl === 'opendate' || kl === 'createddate' || kl === 'closedate' || kl === 'effstart') {
            continue;
          }
          if (kl.includes('expir') || kl.includes('validto') || kl.includes('valid_to') || kl.includes('docexp')) {
            const norm = normalizeExpiryIso(v);
            if (norm) {
              documentExpiry = norm;
              if (kl.includes('passport')) documentType = 'passport';
              else if (kl.includes('emirates') || kl.includes('eid')) documentType = 'emirates_id';
              else if (kl.includes('license') || kl.includes('cr') || kl.includes('reg')) documentType = 'trade_license_cr';
              break;
            }
          }
        }
      }
      if (!documentNumber) {
        for (const k of DOC_KEYS) {
          const val = pickStr(src, [k]);
          if (val) {
            documentNumber = val;
            if (!documentType) {
              if (/passport/i.test(k)) documentType = 'passport';
              else if (/emirates/i.test(k)) documentType = 'emirates_id';
              else if (/license|cr|reg/i.test(k)) documentType = 'trade_license_cr';
            }
            break;
          }
        }
      }
      if (!documentNumber) {
        for (const [k, v] of Object.entries(src)) {
          if ((typeof v !== 'string' && typeof v !== 'number') || !String(v).trim()) continue;
          const kl = k.toLowerCase();
          if (kl.includes('expir') || kl.includes('date')) continue;
          if (kl.includes('tradelic') || kl.includes('licenseno') || kl.includes('licensenum') || kl.includes('passport') || kl.includes('emiratesid') || kl.includes('crnum') || kl.includes('regnum')) {
            documentNumber = String(v).trim();
            break;
          }
        }
      }
    }
    return { documentNumber, documentExpiry, documentType };
  };

  let clientsMissingTk = 0;
  const clients: ThreeEClientRecord[] = clientRows
    .map((r) => {
      const clientNumber = pickRef(r, [
        'Number',
        'ClientNumber',
        'ClientID',
        'ClientId',
        'ClientIndex',
        'CliNum',
        'ClientCode',
        'Code',
        'ID',
        'Id',
        'RowID',
      ]);
      const nameEn = pickRef(
        r,
        ['DisplayName', 'ClientName', 'Name', 'FormattedName', 'AltName', 'EntityName', 'FullName', 'OrgName', 'Description'],
        clientNumber
      );
      if (!clientNumber || !nameEn) return null;
      for (const keyName of ['Number', 'ClientNumber', 'ClientID', 'ClientId', 'ClientIndex', 'CliIndex', 'CliNum', 'ID', 'Id']) {
        const raw = pickStr(r, [keyName]);
        if (raw) clientLookup.set(raw.toLowerCase(), clientNumber);
      }
      const cliDate = pickLatestChildObject(r, ['CliDate', 'ClientDate', 'CliDates', 'ClientDates']);
      const rawTk =
        pickRef(r, [
          'RspTkpr',
          'RspTkpr1',
          'RspTkprName',
          'RspTkprNumber',
          'RspTkprID',
          'RspTkprId',
          'RspTimekeeper',
          'ResponsibleTimekeeper',
          'ResponsibleTimekeeperId',
          'ResponsibleTimekeeperID',
          'ResponsibleTimekeeperName',
          'RespTkpr',
          'BillTkpr',
          'OpenTkpr',
          'Timekeeper',
          'TimekeeperID',
        ]) ||
        (cliDate
          ? pickRef(cliDate, ['RspTkpr', 'RspTkpr1', 'RspTkprName', 'RspTkprNumber', 'BillTkpr', 'Timekeeper'])
          : '');
      const resolvedTk = rawTk ? tkprLookup.get(rawTk.toLowerCase()) || rawTk : 'UNKNOWN';
      if (resolvedTk === 'UNKNOWN') clientsMissingTk++;

      const rawStatusStr = pickRef(r, ['CliStatusType', 'Status', 'ClientStatus', 'StatusType'], '');
      const resolvedStatusText = resolveClientStatusLabel(r, rawStatusStr || null, !/clos|inact/i.test(rawStatusStr));
      const rawStatus = `${rawStatusStr} ${resolvedStatusText}`.toLowerCase();
      const status: ThreeEClientRecord['status'] = rawStatus.includes('hold')
        ? 'OnHold'
        : rawStatus.includes('pend')
          ? 'Pending'
          : rawStatus.includes('inact') || rawStatus.includes('close')
            ? 'Inactive'
            : 'Active';
      const rawArchetype = pickRef(r, ['ClientType', 'ArchetypeCode', 'Archetype', 'EntityType', 'CliType'], '').toLowerCase();
      const clientType: ThreeEClientRecord['clientType'] = rawArchetype
        ? rawArchetype.includes('person') || rawArchetype.includes('indiv')
          ? 'Person'
          : 'Organization'
        : undefined;
      const entityNumber = pickRef(r, ['EntityNumber', 'EntityIndex', 'EntIndex', 'Entity', 'EntityID']) || undefined;
      const openDateRaw =
        pickRef(r, ['OpenDate', 'CreatedDate', 'Open_Date', 'CreateDate', 'CreationDate']) ||
        (cliDate ? pickRef(cliDate, ['EffStart', 'StartDate', 'OpenDate']) : '');
      const openDate = openDateRaw ? openDateRaw.slice(0, 10) : undefined;
      const docMeta = extractDocumentAndExpiry(r, cliDate);
      const clientCountry = pickRef(r, ['Country', 'Jurisdiction', 'Nationality', 'CountryCode']) || undefined;
      return {
        clientNumber,
        entityNumber,
        nameEn,
        nameAr: pickRef(r, ['ArabicName', 'NameAr', 'SecondaryName']) || undefined,
        clientType,
        openDate,
        documentNumber: docMeta.documentNumber,
        documentExpiry: docMeta.documentExpiry,
        documentType: docMeta.documentType,
        country: clientCountry,
        status,
        primaryOfficeCode:
          pickRef(r, ['Office', 'PrimaryOfficeCode', 'OfficeCode', 'OfficeID']) ||
          (cliDate ? pickRef(cliDate, ['Office', 'OfficeCode']) : '') ||
          'DXB-ON',
        responsibleTimekeeperId: resolvedTk,
      } satisfies ThreeEClientRecord;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null) as ThreeEClientRecord[];
  noteUnmapped('Clients', clientRes.setName, clientRows, clients.length);
  if (clients.length > 0 && clientsMissingTk > clients.length * 0.5 && clientRows[0]) {
    const sampleKeys = Object.keys(clientRows[0]).slice(0, 24).join(', ');
    warnings.push(
      `Clients (${clientRes.setName ?? 'Client'}): ${clientsMissingTk}/${clients.length} rows missing Resp. TK - field names: [${sampleKeys}]`
    );
  }

  const matterLookup = new Map<string, { matterNumber: string; clientNumber: string }>();
  if (params.existingIndexMaps?.matters) {
    for (const [k, pair] of Object.entries(params.existingIndexMaps.matters)) {
      if (k && Array.isArray(pair) && pair[0]) {
        matterLookup.set(k.toLowerCase(), { matterNumber: pair[0], clientNumber: pair[1] || 'UNKNOWN' });
      }
    }
  }
  for (const m of params.existingCatalog?.matters ?? []) {
    if (m.matterNumber) {
      matterLookup.set(m.matterNumber.toLowerCase(), {
        matterNumber: m.matterNumber,
        clientNumber: m.clientNumber || 'UNKNOWN',
      });
    }
  }
  const matters: ThreeEMatterRecord[] = matterRows
    .map((r) => {
      const matterNumber = pickRef(r, ['Number', 'MatterNumber', 'MatterID', 'MatterId', 'MatterIndex', 'MattIndex', 'MatNum', 'ID', 'Id', 'RowID']);
      if (!matterNumber) return null;
      const mattDate = pickLatestChildObject(r, ['MattDate', 'MatterDate', 'MattDates', 'MatterDates']);
      const rawClient = pickRef(r, ['ClientNumber', 'Client', 'ClientID', 'ClientId', 'ClientIndex', 'CliIndex', 'CliNum']);
      const clientNumber = rawClient ? clientLookup.get(rawClient.toLowerCase()) || rawClient : 'UNKNOWN';
      for (const keyName of ['Number', 'MatterNumber', 'MatterID', 'MatterId', 'MatterIndex', 'MattIndex', 'MatNum', 'ID', 'Id']) {
        const raw = pickStr(r, [keyName]);
        if (raw) matterLookup.set(raw.toLowerCase(), { matterNumber, clientNumber });
      }
      const rawStatus = pickRef(r, ['MattStatus', 'Status', 'MatterStatus', 'StatusType'], 'Open').toLowerCase();
      const status: ThreeEMatterRecord['status'] = rawStatus.includes('clos')
        ? 'Closed'
        : rawStatus.includes('pend')
          ? 'Pending'
          : 'Open';
      return {
        matterNumber,
        clientNumber,
        title: pickRef(r, ['DisplayName', 'MatterName', 'Name', 'Description', 'Title'], matterNumber),
        practiceCode:
          pickRef(r, ['PracticeGroup', 'PracticeCode', 'Practice', 'Department']) ||
          (mattDate ? pickRef(mattDate, ['PracticeGroup', 'Department']) : '') ||
          'GENERAL',
        officeCode:
          pickRef(r, ['Office', 'OfficeCode', 'OfficeID']) ||
          (mattDate ? pickRef(mattDate, ['Office']) : '') ||
          'DXB-ON',
        openDate: pickRef(r, ['OpenDate', 'CreatedDate', 'Open_Date'], syncedAtUtc.slice(0, 10)).slice(0, 10),
        status,
      } satisfies ThreeEMatterRecord;
    })
    .filter((x): x is ThreeEMatterRecord => x !== null);
  noteUnmapped('Matters', matterRes.setName, matterRows, matters.length);

  const parties: ThreeEPartyRecord[] = partyRows
    .map((r) => {
      const threeEPartyId = pickRef(r, [
        'EntIndex',
        'EntityIndex',
        'EntityID',
        'EntityId',
        'ID',
        'Id',
        'Number',
        'ClientNumber',
        'ThreeEPartyId',
        'RowID',
      ]);
      const combinedPerson = [pickStr(r, ['FirstName']), pickStr(r, ['LastName'])].filter(Boolean).join(' ');
      const nameEn = pickRef(
        r,
        ['DisplayName', 'EntityName', 'OrgName', 'Name', 'FormattedName', 'FullName', 'AltName', 'ClientName'],
        combinedPerson || threeEPartyId
      );
      if (!threeEPartyId || !nameEn) return null;
      const rawType = pickRef(r, ['ArchetypeCode', 'Archetype', 'EntityType', 'EntType', 'PartyType', 'Type'], 'company').toLowerCase();
      const partyType: ThreeEPartyRecord['partyType'] = rawType.includes('person') || rawType.includes('indiv')
        ? 'individual'
        : rawType.includes('gov') || rawType.includes('sov') || rawType.includes('public')
          ? 'government'
          : rawType.includes('trust') || rawType.includes('found')
            ? 'trust_foundation'
            : 'company';
      const country = pickRef(r, ['Country', 'Jurisdiction', 'Nationality'], 'UAE (Onshore)');
      const partyDateChild = pickLatestChildObject(r, ['EntityDate', 'EntDate', 'Documents', 'Identifications']);
      const docMeta = extractDocumentAndExpiry(r, partyDateChild);
      return {
        threeEPartyId,
        nameEn,
        nameAr: pickRef(r, ['ArabicName', 'NameAr']) || undefined,
        partyType,
        tradeLicenseOrPassport:
          pickRef(r, [
            'TaxNum',
            'TradeLicense',
            'TradeLicenseNo',
            'LicenseNo',
            'LicenseNumber',
            'CRNumber',
            'RegistrationNumber',
            'PassportNumber',
            'EmiratesID',
            'NationalID',
            'IDNumber',
          ]) ||
          docMeta.documentNumber ||
          undefined,
        documentExpiry: docMeta.documentExpiry,
        documentType: docMeta.documentType,
        jurisdiction: pickRef(r, ['Jurisdiction', 'State', 'Country'], country),
        country,
      } satisfies ThreeEPartyRecord;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null) as ThreeEPartyRecord[];
  noteUnmapped('Entities', partyRes.setName, partyRows, parties.length);

  const offices: ThreeEOfficeRecord[] = officeRows
    .map((r) => {
      const officeCode = pickRef(r, ['Code', 'OfficeCode', 'Number', 'OfficeID', 'ID', 'Id']);
      if (!officeCode) return null;
      return {
        officeCode,
        officeName: pickRef(r, ['Description', 'Name', 'OfficeName'], officeCode),
        jurisdiction: pickRef(r, ['Jurisdiction', 'Country', 'Region'], officeCode),
      } satisfies ThreeEOfficeRecord;
    })
    .filter((x): x is ThreeEOfficeRecord => x !== null);
  noteUnmapped('Offices', officeRes.setName, officeRows, offices.length);

  const practices: ThreeEPracticeRecord[] = practiceRows
    .map((r) => {
      const practiceCode = pickRef(r, ['Code', 'PracticeCode', 'Number', 'ID', 'Id']);
      if (!practiceCode) return null;
      return {
        practiceCode,
        practiceName: pickRef(r, ['Description', 'Name', 'PracticeName'], practiceCode),
        amlDefaultInScope: pickBool(r, ['AmlDefaultInScope', 'InAmlScope'], true),
      } satisfies ThreeEPracticeRecord;
    })
    .filter((x): x is ThreeEPracticeRecord => x !== null);
  noteUnmapped('Practices', practiceRes.setName, practiceRows, practices.length);

  // Resolve any ARMaster.Matter references (numeric MattIndex or string Matter Number) that weren't
  // in the current sync batch or cached index maps using batched OData `or` queries so even 1,000+
  // unresolved rows resolve quickly in ~20-45 HTTP calls, then cache the results locally for future deltas.
  const unresolvedMatters: string[] = [];
  const unresolvedMatterSet = new Set<string>();
  const arMatterKeys = [
    'MatterNumber',
    'MatterNum',
    'Matter',
    'MatterID',
    'MatterId',
    'MatterIndex',
    'MattIndex',
    'MattNum',
    'LeadMatter',
    'InvMatter',
    'MatNum',
  ];
  for (const r of arRows) {
    const rawM = pickRef(r, arMatterKeys);
    if (!rawM) continue;
    const key = rawM.toLowerCase();
    const hit = matterLookup.get(key);
    if ((!hit || hit.clientNumber === 'UNKNOWN') && !unresolvedMatterSet.has(key)) {
      unresolvedMatterSet.add(key);
      unresolvedMatters.push(rawM);
      if (unresolvedMatters.length >= 5_000) break;
    }
  }
  const matterResolveSet = normalizeEntitySetName(matterRes.setName || matterSet || 'Matter');
  const clientResolveSet = normalizeEntitySetName(clientRes.setName || clientSet || 'Client');
  const resolveDeadlineMs = Date.now() + 60_000;
  let lookupDiagWarning: string | undefined;

  // Pre-seed clientLookup from already-synced local listing clients (zero extra HTTP calls)
  try {
    const localListing = getListingStoreSnapshot();
    for (const lc of localListing.clients ?? []) {
      const cliNum = String(lc.number ?? '').trim();
      if (!cliNum) continue;
      clientLookup.set(String(lc.client_index).toLowerCase(), cliNum);
      clientLookup.set(cliNum.toLowerCase(), cliNum);
    }
  } catch {
    // Non-fatal
  }

  if (unresolvedMatters.length > 0 && matterResolveSet) {
    const numericMatters = unresolvedMatters.filter((x) => /^\d+$/.test(x));
    const stringMatters = unresolvedMatters.filter((x) => !/^\d+$/.test(x));
    const unresolvedClientIndices = new Set<string>();
    let resolvedMatterCount = 0;

    type FieldSpec = { field: string; isNumeric: boolean };

    const runBatchedLookup = async (
      entitySet: string,
      values: string[],
      fieldSpecs: FieldSpec[],
      batchSize: number,
      selectFields: string,
      rangeKeyField: string | null,
      onRow: (row: Record<string, unknown>) => void
    ) => {
      let chosenSpec: FieldSpec | null = null;
      let last400Error = '';

      // Strategy A: small OData `or` batches (max 8 terms) with proper numeric vs string literal quoting
      for (let i = 0; i < values.length; i += batchSize) {
        if (Date.now() >= resolveDeadlineMs) {
          lookupDiagWarning = `Batched lookup hit 60s time budget after ${i}/${values.length} ID(s).`;
          return;
        }
        const chunk = values.slice(i, i + batchSize);
        const candidates: FieldSpec[] = chosenSpec ? [chosenSpec] : fieldSpecs;
        let succeeded = false;
        for (const spec of candidates) {
          const expr = chunk
            .map((v) =>
              spec.isNumeric ? `${spec.field} eq ${v}` : `${spec.field} eq '${v.replace(/'/g, "''")}'`
            )
            .join(' or ');
          const res = await fetchODataPreviewPages({
            cfg,
            accessToken: tokenRes.accessToken,
            entitySet,
            filter: expr,
            select: selectFields,
            top: Math.max(25, chunk.length * 2),
            maxPages: 2,
            maxRecords: Math.max(50, chunk.length * 2),
          });
          if (res.ok) {
            chosenSpec = spec;
            succeeded = true;
            for (const row of res.rows) onRow(row);
            break;
          }
          if (res.status === 400) {
            last400Error = res.error;
          } else {
            lookupDiagWarning = `Lookup on ${entitySet} (${spec.field}) failed: ${res.error}`;
            return;
          }
        }
        if (!succeeded) {
          // Strategy B: if Gateway rejected `or` chain with 400, fall back to bounded ge/le numeric index ranges
          if (rangeKeyField && values.every((v) => /^\d+$/.test(v))) {
            const nums = values.map((v) => Number.parseInt(v, 10)).sort((a, b) => a - b);
            const buckets: Array<[number, number]> = [];
            const WIDTH = 250;
            for (const n of nums) {
              const last = buckets[buckets.length - 1];
              if (!last || n > last[1]) {
                buckets.push([n, n + WIDTH]);
              }
            }
            let rangeHits = 0;
            let rangeCalls = 0;
            for (const [lo, hi] of buckets) {
              if (rangeCalls >= 30 || Date.now() >= resolveDeadlineMs) break;
              rangeCalls++;
              const rangeRes = await fetchODataPreviewPages({
                cfg,
                accessToken: tokenRes.accessToken,
                entitySet,
                filter: `${rangeKeyField} ge ${lo} and ${rangeKeyField} le ${hi}`,
                select: selectFields,
                top: 300,
                maxPages: 2,
                maxRecords: 350,
              });
              if (rangeRes.ok) {
                for (const row of rangeRes.rows) {
                  onRow(row);
                  rangeHits++;
                }
              } else {
                last400Error = rangeRes.error;
                break;
              }
            }
            if (rangeHits > 0) return;
          }
          const tried = fieldSpecs.map((f) => (f.isNumeric ? f.field : `'${f.field}'`)).join(', ');
          lookupDiagWarning = `Lookup on ${entitySet} rejected filter fields [${tried}] (sample ID: "${chunk[0]}")${last400Error ? ` - ${last400Error}` : ''}.`;
          return;
        }
      }
    };

    const handleMatterRow = (mr: Record<string, unknown>) => {
      const matterNumber = pickRef(
        mr,
        ['Number', 'MatterNumber', 'MatterID', 'MatterId', 'MatterIndex', 'MattIndex', 'MatNum', 'ID', 'Id'],
        ''
      );
      if (!matterNumber) return;
      const rawClient = pickRef(mr, ['ClientNumber', 'Client', 'ClientID', 'ClientId', 'ClientIndex', 'CliIndex', 'CliNum']);
      const resolvedClient = rawClient ? clientLookup.get(rawClient.toLowerCase()) || rawClient : 'UNKNOWN';
      if (rawClient && !clientLookup.has(rawClient.toLowerCase()) && /^\d+$/.test(rawClient)) {
        unresolvedClientIndices.add(rawClient);
      }
      for (const keyName of ['Number', 'MatterNumber', 'MatterID', 'MatterId', 'MatterIndex', 'MattIndex', 'MatNum', 'ID', 'Id']) {
        const raw = pickStr(mr, [keyName]);
        if (raw) matterLookup.set(raw.toLowerCase(), { matterNumber, clientNumber: resolvedClient });
      }
      resolvedMatterCount++;
    };

    // PDF p.9 verified Matter EDM schema: MattIndex (Edm.Int32), Number (Edm.String), Client (Edm.Int32)
    if (numericMatters.length > 0) {
      await runBatchedLookup(
        matterResolveSet,
        numericMatters,
        [
          { field: 'MattIndex', isNumeric: true },
          { field: 'Number', isNumeric: false },
        ],
        8,
        'MattIndex,Number,Client',
        'MattIndex',
        handleMatterRow
      );
    }
    if (stringMatters.length > 0 && Date.now() < resolveDeadlineMs) {
      await runBatchedLookup(
        matterResolveSet,
        stringMatters,
        [{ field: 'Number', isNumeric: false }],
        8,
        'MattIndex,Number,Client',
        null,
        handleMatterRow
      );
    }

    // Also resolve any numeric client references already sitting in matterLookup
    for (const mv of matterLookup.values()) {
      if (mv.clientNumber && mv.clientNumber !== 'UNKNOWN' && /^\d+$/.test(mv.clientNumber) && !clientLookup.has(mv.clientNumber.toLowerCase())) {
        unresolvedClientIndices.add(mv.clientNumber);
      }
    }

    if (unresolvedClientIndices.size > 0 && clientResolveSet && Date.now() < resolveDeadlineMs) {
      const clientIds = Array.from(unresolvedClientIndices).slice(0, 5_000);
      // PDF p.9 verified Client EDM schema: ClientIndex (Edm.Int32), Number (Edm.String)
      await runBatchedLookup(
        clientResolveSet,
        clientIds,
        [
          { field: 'ClientIndex', isNumeric: true },
          { field: 'Number', isNumeric: false },
        ],
        8,
        'ClientIndex,Number,Entity',
        'ClientIndex',
        (cr) => {
          const cliNum = pickRef(cr, ['Number', 'ClientNumber', 'ClientID', 'ClientId', 'ClientIndex', 'ID', 'Id']);
          if (!cliNum) return;
          for (const keyName of ['ClientIndex', 'CliIndex', 'Number', 'ClientNumber', 'ClientID', 'ClientId', 'ID', 'Id']) {
            const raw = pickStr(cr, [keyName]);
            if (raw) clientLookup.set(raw.toLowerCase(), cliNum);
          }
        }
      );
      // Backfill matterLookup entries whose clientNumber held a raw numeric ClientIndex
      for (const [mk, mv] of matterLookup.entries()) {
        const resolved = mv.clientNumber && mv.clientNumber !== 'UNKNOWN' ? clientLookup.get(mv.clientNumber.toLowerCase()) : undefined;
        if (resolved && resolved !== mv.clientNumber) {
          matterLookup.set(mk, { matterNumber: mv.matterNumber, clientNumber: resolved });
        }
      }
    }

    if (resolvedMatterCount === 0 && !lookupDiagWarning) {
      lookupDiagWarning = `Looked up ${unresolvedMatters.length} unresolved ARMaster Matter reference(s) on ${matterResolveSet} (sample: "${unresolvedMatters[0]}") with 0 matches.`;
    }
    if (lookupDiagWarning) warnings.push(`AR/Billing lookup: ${lookupDiagWarning}`);
  }

  let arMissingClient = 0;
  let arMissingMatter = 0;
  const nowMs = Date.now();
  const arBilling: ThreeEARBillingRecord[] = arRows
    .map((r) => {
      const rawMatter = pickRef(r, [
        'MatterNumber',
        'MatterNum',
        'Matter',
        'MatterID',
        'MatterId',
        'MatterIndex',
        'MattIndex',
        'MattNum',
        'LeadMatter',
        'InvMatter',
        'MatNum',
      ]);
      const rawClient = pickRef(r, [
        'ClientNumber',
        'ClientNum',
        'Client',
        'ClientID',
        'ClientId',
        'ClientIndex',
        'CliIndex',
        'CliNum',
        'PayorClient',
        'Payor',
        'InvClient',
        'BillClient',
      ]);
      const matchedMatter = rawMatter ? matterLookup.get(rawMatter.toLowerCase()) : undefined;
      const matterNumber = matchedMatter?.matterNumber || rawMatter || '';
      const resolvedClient = rawClient
        ? clientLookup.get(rawClient.toLowerCase()) || rawClient
        : matchedMatter?.clientNumber && matchedMatter.clientNumber !== 'UNKNOWN'
          ? matchedMatter.clientNumber
          : '';
      const invRef = pickRef(r, ['InvNumber', 'InvoiceNumber', 'InvMaster', 'ARIndex', 'ARMasterID', 'ID', 'Id']);
      if (!resolvedClient && !matterNumber && !invRef) return null;

      const finalClient = resolvedClient || 'UNKNOWN';
      const finalMatter = matterNumber || 'UNKNOWN';
      if (finalClient === 'UNKNOWN') arMissingClient++;
      if (finalMatter === 'UNKNOWN') arMissingMatter++;

      let overdueDays = pickNum(r, ['OverdueDays', 'AgingDays', 'MaxAgingDays', 'DaysOverdue'], -1);
      if (overdueDays < 0) {
        const dueDateStr = pickStr(r, ['DueDate', 'InvDueDate', 'InvDate', 'PostDate']);
        if (dueDateStr) {
          const parsedDue = Date.parse(dueDateStr);
          overdueDays = Number.isFinite(parsedDue) ? Math.max(0, Math.floor((nowMs - parsedDue) / 86_400_000)) : 0;
        } else {
          overdueDays = 0;
        }
      }

      const arBalanceAed = pickNum(
        r,
        ['ArBalanceAed', 'ARBalance', 'TotalAR', 'BalAmt', 'OpenAmt', 'OpenBal', 'ARAmt', 'ARBal', 'Balance', 'UnpaidAmt', 'OrigAmt', 'Amount'],
        0
      );
      if (arBalanceAed <= 0) overdueDays = 0;

      return {
        clientNumber: finalClient,
        matterNumber: finalMatter,
        unbilledWipAed: pickNum(r, ['UnbilledWipAed', 'WipBalance', 'UnbilledWIP', 'WIPBal', 'WIPAmt'], 0),
        arBalanceAed,
        overdueDays,
        creditHold: pickBool(r, ['CreditHold', 'IsOnHold', 'OnCreditHold'], arBalanceAed > 0 && overdueDays > 90),
      } satisfies ThreeEARBillingRecord;
    })
    .filter((x): x is ThreeEARBillingRecord => x !== null);
  noteUnmapped('AR/Billing', arRes.setName, arRows, arBilling.length);
  if (arBilling.length > 0 && (arMissingClient > arBilling.length * 0.5 || arMissingMatter > arBilling.length * 0.5) && arRows[0]) {
    const sampleKeys = Object.keys(arRows[0]).slice(0, 24).join(', ');
    warnings.push(
      `AR/Billing (${arRes.setName ?? 'ARMaster'}): ${arMissingClient}/${arBilling.length} missing Client #, ${arMissingMatter}/${arBilling.length} missing Matter # (ARMaster exposes Matter -> MattIndex, not Client directly) - field names: [${sampleKeys}]`
    );
  }

  const totalCount =
    clients.length + matters.length + parties.length + timekeepers.length + offices.length + practices.length + arBilling.length;

  const anyDeltaUsed =
    clientRes.deltaUsed ||
    matterRes.deltaUsed ||
    partyRes.deltaUsed ||
    tkprRes.deltaUsed ||
    officeRes.deltaUsed ||
    practiceRes.deltaUsed ||
    arRes.deltaUsed;

  const ok = meta.ok || totalCount > 0 || (syncType === 'delta' && anyDeltaUsed);
  let odataHost: string | undefined;
  try {
    odataHost = new URL(cfg.baseUrl).host;
  } catch {
    // Ignore
  }

  appendLog({
    connectionId: 'odata_preview',
    actor: params.actorName,
    action: 'odata_query',
    stage: ok ? 'data_retrieval' : 'api_connectivity',
    ok,
    httpStatus: ok ? 200 : meta.httpStatus ?? 502,
    message: ok
      ? `Synced read-only catalog [${syncType}${anyDeltaUsed ? '/delta-filtered' : ''}]: ${clients.length} clients, ${matters.length} matters, ${parties.length} parties, ${timekeepers.length} timekeepers, ${arBilling.length} AR rows.`
      : `Catalog sync failed: ${warnings.join(' | ') || meta.error || 'No records retrieved.'}`,
  });
  saveSnapshot();

  const persistedIndexMaps: Elite3EIndexMaps = {
    matters: Object.fromEntries(
      Array.from(matterLookup.entries()).map(([k, v]) => [k, [v.matterNumber, v.clientNumber] as [string, string]])
    ),
    clients: Object.fromEntries(clientLookup.entries()),
    timekeepers: Object.fromEntries(tkprLookup.entries()),
  };

  return {
    ok,
    mode: 'live_odata',
    environment: 'preview',
    odataHost,
    correlationId: params.correlationId,
    idempotencyKey: params.idempotencyKey,
    syncedAtUtc,
    error: ok ? undefined : warnings[0] || meta.error || 'Unable to sync Elite 3E OData Preview catalog.',
    warnings: warnings.length > 0 ? warnings : undefined,
    discoveredEntitySets: discovered,
    syncType,
    detectedDeltaFields,
    newWatermarks,
    indexMaps: persistedIndexMaps,
    clients,
    matters,
    parties,
    timekeepers,
    offices,
    practices,
    arBilling,
  };
}

export interface Elite3ELiveClientCandidate {
  clientIndex: string | null;
  clientNumber: string;
  entityNo: string | null;
  clientName: string;
  status: string;
  clientType: string;
  isActive: boolean;
  currency: string | null;
  openTkprNumber: string | null;
  openTkprName: string | null;
  taxId: string | null;
  country: string | null;
  jurisdiction: string | null;
}

function buildCaseInsensitiveClientFilters(cleanQuery: string): string[] {
  const esc = (s: string) => s.replace(/'/g, "''");
  const lower = cleanQuery.toLowerCase();
  const title = cleanQuery
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
  const upper = cleanQuery.toUpperCase();
  const variants = Array.from(new Set([cleanQuery, title, upper].filter(Boolean)));
  const fallbackOrs = variants.map((v) => `contains(DisplayName,'${esc(v)}')`);
  fallbackOrs.push(`contains(Number,'${esc(cleanQuery)}')`);
  return [
    `contains(tolower(DisplayName),'${esc(lower)}') or contains(tolower(Number),'${esc(lower)}')`,
    fallbackOrs.join(' or '),
    `contains(DisplayName,'${esc(cleanQuery)}')`,
  ];
}

export async function searchElite3EODataPreviewClients(params: {
  query: string;
  actorName: string;
  top?: number;
}): Promise<{
  ok: boolean;
  candidates: Elite3ELiveClientCandidate[];
  entitySetUsed?: string;
  filterUsed?: string;
  error?: string;
}> {
  const cleanQuery = params.query.replace(/[\r\n\t]+/g, ' ').trim();
  if (cleanQuery.length < 2) return { ok: true, candidates: [] };

  const map = ensureLoaded();
  const cfg = map.get('odata_preview')!;
  const readiness = getElite3EPreviewReadiness();
  if (!readiness.ready) return { ok: false, candidates: [], error: readiness.reason };

  const tokenRes = await acquireIndependentToken(cfg, params.actorName);
  if (!tokenRes.ok) {
    return { ok: false, candidates: [], error: `${tokenRes.summary}: ${tokenRes.detail}` };
  }

  const meta = await discoverODataPreviewEntitySets(params.actorName);
  const discovered = meta.ok ? meta.entitySets : [];
  const entitySet =
    discovered.length > 0
      ? matchEntitySet(discovered, ['Client', 'Clients', 'NxClient'])
      : 'Client';
  if (!entitySet) {
    return { ok: false, candidates: [], error: 'No matching Client OData EntitySet discovered in $metadata.' };
  }

  const filters = buildCaseInsensitiveClientFilters(cleanQuery);
  const top = Math.max(1, Math.min(25, params.top ?? 15));
  let finalRes:
    | { ok: true; rows: Array<Record<string, unknown>>; truncated: boolean; totalCount?: number }
    | { ok: false; status: number; error: string }
    | null = null;
  let filterUsed = '';

  for (const filter of filters) {
    filterUsed = filter;
    // Prefer expanding OpenTkprRel so partner name/number come directly from live 3E
    let attempt = await fetchODataPreviewPages({
      cfg,
      accessToken: tokenRes.accessToken,
      entitySet,
      top,
      maxPages: 1,
      filter,
      expand: 'OpenTkprRel',
    });
    if (!attempt.ok && (attempt.status === 400 || attempt.status === 501)) {
      attempt = await fetchODataPreviewPages({
        cfg,
        accessToken: tokenRes.accessToken,
        entitySet,
        top,
        maxPages: 1,
        filter,
      });
    }
    finalRes = attempt;
    if (attempt.ok) break;
    // Only try the next filter syntax if the server rejected the filter syntax (400/501)
    if (attempt.status !== 400 && attempt.status !== 501) break;
  }

  if (!finalRes || !finalRes.ok) {
    return {
      ok: false,
      candidates: [],
      entitySetUsed: entitySet,
      filterUsed,
      error: finalRes && !finalRes.ok ? finalRes.error : 'Live Elite 3E client search failed.',
    };
  }

  const candidates: Elite3ELiveClientCandidate[] = finalRes.rows
    .map((r) => {
      const clientNumber = pickStr(r, ['Number', 'ClientNumber', 'AltNumber']);
      const clientName = pickStr(r, ['DisplayName', 'Name', 'ClientName', 'FormattedName'], clientNumber);
      if (!clientNumber && !clientName) return null;
      const clientIndexRaw = findPropCaseInsensitive(r, 'ClientIndex');
      const entityNoRaw = findPropCaseInsensitive(r, 'Entity');
      const openTkprRel = findPropCaseInsensitive(r, 'OpenTkprRel');
      const tkprObj = openTkprRel && typeof openTkprRel === 'object' ? (openTkprRel as Record<string, unknown>) : null;
      const statusRaw = pickStr(r, ['CliStatusType', 'Status'], 'Open');
      const cliTypeRaw = pickStr(r, ['CliType', 'Type'], 'Org');
      const currencyRaw = pickStr(r, ['Currency']).toUpperCase() || null;
      const vatRaw = pickStr(r, ['VATRegistration', 'TaxNum', 'TradeLicense', 'RegistrationNumber']) || null;
      const countryRaw = pickStr(r, ['Country', 'Nationality']) || null;
      const jurisdictionRaw = pickStr(r, ['Jurisdiction', 'State']) || null;
      const lowerStatus = statusRaw.toLowerCase();
      return {
        clientIndex: clientIndexRaw !== undefined && clientIndexRaw !== null ? String(clientIndexRaw) : null,
        clientNumber: clientNumber || (clientIndexRaw !== undefined && clientIndexRaw !== null ? String(clientIndexRaw) : ''),
        entityNo: entityNoRaw !== undefined && entityNoRaw !== null ? String(entityNoRaw) : null,
        clientName,
        status: statusRaw,
        clientType: cliTypeRaw,
        isActive: !lowerStatus.includes('close') && !lowerStatus.includes('inact'),
        currency: currencyRaw,
        openTkprNumber: tkprObj ? pickStr(tkprObj, ['Number', 'AltNumber']) || null : null,
        openTkprName: tkprObj ? pickStr(tkprObj, ['DisplayName', 'SortName', 'BillName']) || null : null,
        taxId: vatRaw,
        country: countryRaw,
        jurisdiction: jurisdictionRaw,
      } satisfies Elite3ELiveClientCandidate;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null) as Elite3ELiveClientCandidate[];

  return { ok: true, candidates, entitySetUsed: entitySet, filterUsed };
}

export async function searchElite3EODataPreviewParties(params: {
  query: string;
  actorName: string;
  top?: number;
}): Promise<{
  ok: boolean;
  candidates: ThreeEPartyRecord[];
  entitySetUsed?: string;
  error?: string;
}> {
  const res = await searchElite3EODataPreviewClients(params);
  if (!res.ok) {
    return { ok: false, candidates: [], entitySetUsed: res.entitySetUsed, error: res.error };
  }
  const candidates: ThreeEPartyRecord[] = res.candidates.map((c) => {
    const country = c.country || c.jurisdiction || 'UAE (Onshore)';
    return {
      threeEPartyId: c.clientNumber,
      nameEn: c.clientName,
      partyType: c.clientType.toLowerCase().includes('pers') || c.clientType.toLowerCase().includes('ind') ? 'individual' : 'company',
      tradeLicenseOrPassport: c.taxId || undefined,
      jurisdiction: c.jurisdiction || country,
      country,
    } satisfies ThreeEPartyRecord;
  });
  return { ok: true, candidates, entitySetUsed: res.entitySetUsed };
}

// ---------------------------------------------------------------------------
// Exact Elite 3E Listing Sync (Clients / Persons / Organizations)
// Bounded index-range reads per authoritative specification:
//   - Clients:       /client              (ClientIndex, range 300)   -> elite3e_listing_clients
//   - Persons:       /entity/person       (EntIndex,    range 5,000) -> elite3e_listing_entities (kind = Person)
//   - Organizations: /entity/organization (EntIndex,    range 500)   -> elite3e_listing_entities (kind = Organization)
// Normal refresh (delta) reads only records whose 3E TimeStamp is newer than watermark.
// Full re-check walks every range, then caller deletes local rows 3E no longer returned.
// ---------------------------------------------------------------------------

export interface Elite3EListingSyncResult {
  ok: boolean;
  mode: 'full' | 'delta';
  protocolUsed: 'odata' | 'rest' | null;
  clients: Elite3EListingClientRow[];
  persons: Elite3EListingEntityRow[];
  organizations: Elite3EListingEntityRow[];
  skippedClients: number;
  skippedPersons: number;
  skippedOrganizations: number;
  endpointsUsed: {
    clients: string | null;
    persons: string | null;
    organizations: string | null;
  };
  warnings: string[];
  error?: string;
}

function extractListingArray(payload: unknown): { rows: Record<string, unknown>[]; nextLink?: string } {
  if (Array.isArray(payload)) {
    return { rows: payload.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object')) };
  }
  if (!payload || typeof payload !== 'object') return { rows: [] };
  const obj = payload as Record<string, unknown>;
  const nextLink =
    typeof obj['@odata.nextLink'] === 'string'
      ? obj['@odata.nextLink']
      : typeof obj.nextLink === 'string'
        ? obj.nextLink
        : undefined;
  for (const key of ['value', 'items', 'data', 'rows', 'results', 'records']) {
    const candidate = obj[key];
    if (Array.isArray(candidate)) {
      return {
        rows: candidate.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object')),
        nextLink,
      };
    }
  }
  return { rows: [], nextLink };
}

function filterByWatermark(rows: Record<string, unknown>[], watermarkIso: string | null): Record<string, unknown>[] {
  if (!watermarkIso) return rows;
  const wmMs = Date.parse(watermarkIso);
  if (!Number.isFinite(wmMs)) return rows;
  return rows.filter((r) => {
    const rawTs = findPropCaseInsensitive(r, 'TimeStamp');
    if (typeof rawTs !== 'string' || !rawTs.trim()) return true;
    const ms = Date.parse(rawTs);
    return !Number.isFinite(ms) || ms > wmMs;
  });
}

async function fetchBoundedIndexSource(params: {
  protocol: 'odata' | 'rest';
  baseUrl: string;
  headers: Record<string, string>;
  timeoutMs: number;
  candidates: string[];
  indexField: 'ClientIndex' | 'EntIndex';
  rangeSize: number;
  expand?: string;
  watermarkIso: string | null;
  tokenToRedact: string;
}): Promise<{
  ok: boolean;
  endpointUsed: string | null;
  rows: Record<string, unknown>[];
  windowsFetched: number;
  error?: string;
}> {
  const base = params.baseUrl.replace(/\/+$/, '');
  const MAX_WINDOWS = 160;
  const MAX_EMPTY_AFTER_DATA = 3;
  const MAX_EMPTY_BEFORE_DATA = 2;

  let lastErr = '';
  for (const pathCandidate of params.candidates) {
    const normPath = pathCandidate.replace(/^\/+/, '');
    let useExpand = params.protocol === 'odata' && Boolean(params.expand);
    let rowsCollected: Record<string, unknown>[] = [];
    let foundAny = false;
    let consecutiveEmpty = 0;
    let windowsFetched = 0;
    let endpointBroken = false;
    let firstWindowOk = false;

    for (let win = 0; win < MAX_WINDOWS; win++) {
      const start = win * params.rangeSize;
      const end = start + params.rangeSize - 1;
      const qp = new URLSearchParams();
      if (params.protocol === 'odata') {
        const rangeFilter = `${params.indexField} ge ${start} and ${params.indexField} le ${end}`;
        const tsFilter = params.watermarkIso ? ` and TimeStamp gt ${params.watermarkIso}` : '';
        qp.set('$filter', `${rangeFilter}${tsFilter}`);
        if (useExpand && params.expand) {
          qp.set('$expand', params.expand);
        }
      } else {
        qp.set('indexField', params.indexField);
        qp.set('from', String(start));
        qp.set('to', String(end));
        if (params.watermarkIso) {
          qp.set('modifiedAfter', params.watermarkIso);
        }
      }

      let nextUrl: string | undefined = `${base}/${normPath}?${qp.toString()}`;
      let windowRows: Record<string, unknown>[] = [];
      let pageGuard = 0;
      let retryWithoutExpand = false;
      let retryWithoutTsFilter = false;

      while (nextUrl && pageGuard < 25) {
        pageGuard++;
        try {
          const resp = await fetchSafe(nextUrl, { method: 'GET', headers: params.headers }, params.timeoutMs);
          if (!resp.ok) {
            const errBody = redactSecrets((await resp.text().catch(() => '')).slice(0, 260), [params.tokenToRedact]);
            // If $expand caused HTTP 400 on first window, gracefully retry without $expand
            if (resp.status === 400 && useExpand && !retryWithoutExpand && win === 0 && pageGuard === 1) {
              useExpand = false;
              retryWithoutExpand = true;
              const qp2 = new URLSearchParams(qp);
              qp2.delete('$expand');
              nextUrl = `${base}/${normPath}?${qp2.toString()}`;
              continue;
            }
            // If OData TimeStamp filter syntax was rejected, fall back to range-only and filter client-side
            if (resp.status === 400 && params.watermarkIso && !retryWithoutTsFilter && pageGuard === 1) {
              retryWithoutTsFilter = true;
              const qp2 = new URLSearchParams(qp);
              if (params.protocol === 'odata') {
                qp2.set('$filter', `${params.indexField} ge ${start} and ${params.indexField} le ${end}`);
                if (!useExpand) qp2.delete('$expand');
              } else {
                qp2.delete('modifiedAfter');
              }
              nextUrl = `${base}/${normPath}?${qp2.toString()}`;
              continue;
            }
            // 404/405/400 on the first window means try next endpoint candidate
            if (!firstWindowOk) {
              lastErr = `HTTP ${resp.status} on ${normPath}: ${errBody || getHttpDiagnostic(resp.status)}`;
              endpointBroken = true;
              nextUrl = undefined;
              break;
            }
            // Non-first window error: stop gracefully preserving collected rows
            lastErr = `HTTP ${resp.status} on ${normPath} range [${start}-${end}]: ${errBody || getHttpDiagnostic(resp.status)}`;
            nextUrl = undefined;
            win = MAX_WINDOWS;
            break;
          }

          firstWindowOk = true;
          const json = (await resp.json().catch(() => null)) as unknown;
          const extracted = extractListingArray(json);
          windowRows.push(...extracted.rows);
          if (extracted.nextLink) {
            try {
              const resolvedNext = new URL(extracted.nextLink, nextUrl);
              const baseOrigin = new URL(base).origin;
              nextUrl = resolvedNext.origin === baseOrigin ? resolvedNext.toString() : undefined;
            } catch {
              nextUrl = undefined;
            }
          } else {
            nextUrl = undefined;
          }
        } catch (err) {
          lastErr = redactSecrets((err as Error).message, [params.tokenToRedact]);
          if (!firstWindowOk) {
            endpointBroken = true;
          } else {
            win = MAX_WINDOWS;
          }
          nextUrl = undefined;
          break;
        }
      }

      if (endpointBroken) break;

      windowsFetched++;
      const effectiveRows = retryWithoutTsFilter
        ? filterByWatermark(windowRows, params.watermarkIso)
        : windowRows;

      if (effectiveRows.length > 0) {
        foundAny = true;
        consecutiveEmpty = 0;
        rowsCollected.push(...effectiveRows);
      } else {
        // When delta mode returned 0 rows for a range, still avoid stopping prematurely on an empty first window
        consecutiveEmpty++;
        if (foundAny && consecutiveEmpty >= MAX_EMPTY_AFTER_DATA) break;
        if (!foundAny && params.watermarkIso === null && consecutiveEmpty >= MAX_EMPTY_BEFORE_DATA) break;
        if (!foundAny && params.watermarkIso !== null && consecutiveEmpty >= MAX_EMPTY_AFTER_DATA) break;
      }

      // Guard against endpoints that ignore range filtering and return the exact same small dataset repeatedly
      if (win === 0 && windowRows.length > 0) {
        const idxVals = windowRows
          .map((r) => Number(findPropCaseInsensitive(r, params.indexField)))
          .filter((n) => Number.isFinite(n));
        const hasOutOfRange = idxVals.some((n) => n > end);
        if (hasOutOfRange) {
          // Server returned full unfiltered set; do not re-fetch duplicate windows
          break;
        }
      }
    }

    if (firstWindowOk && !endpointBroken) {
      return {
        ok: true,
        endpointUsed: `/${normPath}`,
        rows: params.watermarkIso ? filterByWatermark(rowsCollected, params.watermarkIso) : rowsCollected,
        windowsFetched,
      };
    }
  }

  return {
    ok: false,
    endpointUsed: null,
    rows: [],
    windowsFetched: 0,
    error: lastErr || `No matching endpoint found among: ${params.candidates.join(', ')}`,
  };
}

export async function syncElite3EListingFromPreview(params: {
  mode: 'full' | 'delta';
  existingMeta?: Elite3EListingMeta | null;
  actorName: string;
}): Promise<Elite3EListingSyncResult> {
  const map = ensureLoaded();
  const odataCfg = map.get('odata_preview');
  const restCfg = map.get('rest_preview');
  const warnings: string[] = [];

  const protocolOrder: Array<{ protocol: 'odata' | 'rest'; cfg: StoredConnectionConfig }> = [];
  if (odataCfg && resolveClientSecret(odataCfg) && resolveEffectiveClientId(odataCfg)) {
    protocolOrder.push({ protocol: 'odata', cfg: odataCfg });
  }
  if (restCfg && resolveClientSecret(restCfg) && resolveEffectiveClientId(restCfg)) {
    protocolOrder.push({ protocol: 'rest', cfg: restCfg });
  }

  if (protocolOrder.length === 0) {
    return {
      ok: false,
      mode: params.mode,
      protocolUsed: null,
      clients: [],
      persons: [],
      organizations: [],
      skippedClients: 0,
      skippedPersons: 0,
      skippedOrganizations: 0,
      endpointsUsed: { clients: null, persons: null, organizations: null },
      warnings,
      error:
        'Elite 3E Preview OAuth credentials are not configured. Configure ELITE3E_ODATA_PREVIEW_* or ELITE3E_REST_PREVIEW_* secrets in Elite 3E Management.',
    };
  }

  const clientsWm = params.mode === 'delta' ? params.existingMeta?.clientsWatermark ?? null : null;
  const personsWm = params.mode === 'delta' ? params.existingMeta?.personsWatermark ?? null : null;
  const orgsWm = params.mode === 'delta' ? params.existingMeta?.organizationsWatermark ?? null : null;

  let lastError = '';
  for (const attempt of protocolOrder) {
    const t0 = Date.now();
    const tokenRes = await acquireIndependentToken(attempt.cfg, params.actorName);
    if (!tokenRes.ok) {
      lastError = `${attempt.protocol.toUpperCase()} auth failed: ${tokenRes.summary} (${tokenRes.detail})`;
      warnings.push(lastError);
      continue;
    }

    const headers =
      attempt.protocol === 'odata'
        ? buildODataPreviewHeaders(attempt.cfg, tokenRes.accessToken, 'application/json')
        : {
            Authorization: `Bearer ${tokenRes.accessToken}`,
            Accept: 'application/json',
            ...(attempt.cfg.instanceId ? { 'X-3E-InstanceId': attempt.cfg.instanceId } : {}),
          };

    const clientCandidates =
      attempt.protocol === 'odata'
        ? ['client', 'Client', 'Clients']
        : ['client', 'clients'];
    const personCandidates =
      attempt.protocol === 'odata'
        ? ['entity/person', 'EntityPerson', 'EntPerson', 'Persons', 'Person']
        : ['entity/person', 'entities/person'];
    const orgCandidates =
      attempt.protocol === 'odata'
        ? ['entity/organization', 'EntityOrg', 'EntityOrganization', 'EntOrg', 'Organizations', 'Organization']
        : ['entity/organization', 'entities/organization'];

    const [clientsRes, personsRes, orgsRes] = await Promise.all([
      fetchBoundedIndexSource({
        protocol: attempt.protocol,
        baseUrl: attempt.cfg.baseUrl,
        headers,
        timeoutMs: attempt.cfg.timeoutMs,
        candidates: clientCandidates,
        indexField: 'ClientIndex',
        rangeSize: 300,
        expand: 'OpenTkprRel,CliStatusType1',
        watermarkIso: clientsWm,
        tokenToRedact: tokenRes.accessToken,
      }),
      fetchBoundedIndexSource({
        protocol: attempt.protocol,
        baseUrl: attempt.cfg.baseUrl,
        headers,
        timeoutMs: attempt.cfg.timeoutMs,
        candidates: personCandidates,
        indexField: 'EntIndex',
        rangeSize: 5000,
        watermarkIso: personsWm,
        tokenToRedact: tokenRes.accessToken,
      }),
      fetchBoundedIndexSource({
        protocol: attempt.protocol,
        baseUrl: attempt.cfg.baseUrl,
        headers,
        timeoutMs: attempt.cfg.timeoutMs,
        candidates: orgCandidates,
        indexField: 'EntIndex',
        rangeSize: 500,
        watermarkIso: orgsWm,
        tokenToRedact: tokenRes.accessToken,
      }),
    ]);

    if (!clientsRes.ok && !personsRes.ok && !orgsRes.ok) {
      lastError = `${attempt.protocol.toUpperCase()} endpoints unreachable - Clients: ${clientsRes.error}; Persons: ${personsRes.error}; Orgs: ${orgsRes.error}`;
      warnings.push(lastError);
      continue;
    }

    if (!clientsRes.ok) warnings.push(`Clients read warning: ${clientsRes.error}`);
    if (!personsRes.ok) warnings.push(`Persons read warning: ${personsRes.error}`);
    if (!orgsRes.ok) warnings.push(`Organizations read warning: ${orgsRes.error}`);

    const clients: Elite3EListingClientRow[] = [];
    let skippedClients = 0;
    for (const raw of clientsRes.rows) {
      const mapped = mapRawClientToListingRow(raw);
      if (mapped) clients.push(mapped);
      else skippedClients++;
    }

    const persons: Elite3EListingEntityRow[] = [];
    let skippedPersons = 0;
    for (const raw of personsRes.rows) {
      const mapped = mapRawEntityToListingRow(raw, 'Person');
      if (mapped) persons.push(mapped);
      else skippedPersons++;
    }

    const organizations: Elite3EListingEntityRow[] = [];
    let skippedOrganizations = 0;
    for (const raw of orgsRes.rows) {
      const mapped = mapRawEntityToListingRow(raw, 'Organization');
      if (mapped) organizations.push(mapped);
      else skippedOrganizations++;
    }

    appendLog({
      connectionId: attempt.cfg.id,
      actor: params.actorName,
      action: 'odata_query',
      stage: 'data_retrieval',
      ok: true,
      httpStatus: 200,
      durationMs: Date.now() - t0,
      message: `Listing sync (${params.mode}, ${attempt.protocol}): ${clients.length} client(s), ${persons.length} person(s), ${organizations.length} organization(s). Skipped non-numeric: ${skippedClients + skippedPersons + skippedOrganizations}.`,
    });
    saveSnapshot();

    return {
      ok: true,
      mode: params.mode,
      protocolUsed: attempt.protocol,
      clients,
      persons,
      organizations,
      skippedClients,
      skippedPersons,
      skippedOrganizations,
      endpointsUsed: {
        clients: clientsRes.endpointUsed,
        persons: personsRes.endpointUsed,
        organizations: orgsRes.endpointUsed,
      },
      warnings,
    };
  }

  return {
    ok: false,
    mode: params.mode,
    protocolUsed: null,
    clients: [],
    persons: [],
    organizations: [],
    skippedClients: 0,
    skippedPersons: 0,
    skippedOrganizations: 0,
    endpointsUsed: { clients: null, persons: null, organizations: null },
    warnings,
    error: lastError || 'Failed to read Clients, Persons, and Organizations from Elite 3E Preview.',
  };
}

export async function fetchElite3ETimekeepersFromPreview(params: {
  actorName: string;
}): Promise<{
  ok: boolean;
  protocolUsed: 'odata' | 'rest' | null;
  endpointUsed: string | null;
  timekeepers: IncomingTimekeeperRow[];
  warning?: string;
}> {
  const map = ensureLoaded();
  const odataCfg = map.get('odata_preview');
  const restCfg = map.get('rest_preview');

  const attempts: Array<{ protocol: 'odata' | 'rest'; cfg: StoredConnectionConfig; candidates: string[] }> = [];
  if (odataCfg && resolveClientSecret(odataCfg) && resolveEffectiveClientId(odataCfg)) {
    attempts.push({
      protocol: 'odata',
      cfg: odataCfg,
      candidates: ['timekeeper', 'Timekeepers', 'Timekeeper', 'NxTimekeeper'],
    });
  }
  if (restCfg && resolveClientSecret(restCfg) && resolveEffectiveClientId(restCfg)) {
    attempts.push({
      protocol: 'rest',
      cfg: restCfg,
      candidates: ['timekeeper', 'timekeepers'],
    });
  }

  if (attempts.length === 0) {
    return {
      ok: false,
      protocolUsed: null,
      endpointUsed: null,
      timekeepers: [],
      warning: 'Elite 3E Preview OAuth credentials are not configured; merged partners from locally synced 3E clients only.',
    };
  }

  let lastWarning = '';
  for (const att of attempts) {
    const tokenRes = await acquireIndependentToken(att.cfg, params.actorName);
    if (!tokenRes.ok) {
      lastWarning = `${att.protocol.toUpperCase()} auth failed: ${tokenRes.summary}`;
      continue;
    }

    const headers =
      att.protocol === 'odata'
        ? buildODataPreviewHeaders(att.cfg, tokenRes.accessToken, 'application/json')
        : {
            Authorization: `Bearer ${tokenRes.accessToken}`,
            Accept: 'application/json',
            ...(att.cfg.instanceId ? { 'X-3E-InstanceId': att.cfg.instanceId } : {}),
          };

    const base = att.cfg.baseUrl.replace(/\/+$/, '');
    for (const candidate of att.candidates) {
      const normPath = candidate.replace(/^\/+/, '');
      const collected: Record<string, unknown>[] = [];
      let nextUrl: string | undefined =
        att.protocol === 'odata'
          ? `${base}/${normPath}?$top=500`
          : `${base}/${normPath}?limit=500`;
      let firstOk = false;
      let pages = 0;

      let activeAccessToken = tokenRes.accessToken;
      let didRefresh401 = false;
      while (nextUrl && pages < 20) {
        pages++;
        try {
          const reqHeaders =
            att.protocol === 'odata'
              ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
              : {
                  ...headers,
                  Authorization: `Bearer ${activeAccessToken}`,
                };
          let resp = await fetchSafe(nextUrl, { method: 'GET', headers: reqHeaders }, att.cfg.timeoutMs);
          captureRateLimitHeader(resp, att.cfg.id);
          if (resp.status === 401 && !didRefresh401) {
            didRefresh401 = true;
            const refreshed = await acquireIndependentToken(att.cfg, params.actorName, { forceRefresh: true });
            if (refreshed.ok) {
              activeAccessToken = refreshed.accessToken;
              const retryHeaders =
                att.protocol === 'odata'
                  ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
                  : {
                      ...headers,
                      Authorization: `Bearer ${activeAccessToken}`,
                    };
              resp = await fetchSafe(nextUrl, { method: 'GET', headers: retryHeaders }, att.cfg.timeoutMs);
              captureRateLimitHeader(resp, att.cfg.id);
            }
          }
          if (!resp.ok) {
            if (!firstOk) {
              lastWarning = `HTTP ${resp.status} on /${normPath}`;
            }
            break;
          }
          firstOk = true;
          const json = (await resp.json().catch(() => null)) as unknown;
          const extracted = extractListingArray(json);
          collected.push(...extracted.rows);
          if (extracted.nextLink) {
            try {
              const resolved = new URL(extracted.nextLink, nextUrl);
              nextUrl = resolved.origin === new URL(base).origin ? resolved.toString() : undefined;
            } catch {
              nextUrl = undefined;
            }
          } else {
            nextUrl = undefined;
          }
        } catch (err) {
          lastWarning = redactSecrets((err as Error).message, [activeAccessToken]);
          break;
        }
      }

      if (firstOk) {
        const mapped = collected
          .map(mapRawTimekeeperToIncoming)
          .filter((x): x is IncomingTimekeeperRow => x !== null);

        // Resolve emails in one batch via Timekeeper.WF_User -> NxBaseUser / NxUser
        // (Verified: E3E.OData.AllTypes.Site does NOT expose an 'Entity' attribute.)
        let emailsResolvedViaEntity = 0;
        if (att.protocol === 'odata') {
          const missingEmail = mapped.filter((m) => !m.email);
          if (missingEmail.length > 0) {
            try {
              const lookupHeaders = buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json');
              const emailByUserGuid = new Map<string, string>();
              for (const userSet of ['NxUser', 'NxBaseUser']) {
                try {
                  let uUrl: string | undefined = `${base}/${userSet}?$top=500`;
                  let uPages = 0;
                  while (uUrl && uPages < 4) {
                    uPages++;
                    const uResp = await fetchSafe(uUrl, { method: 'GET', headers: lookupHeaders }, att.cfg.timeoutMs);
                    captureRateLimitHeader(uResp, att.cfg.id);
                    if (!uResp.ok) break;
                    const uJson = (await uResp.json().catch(() => null)) as unknown;
                    const ext = extractListingArray(uJson);
                    for (const row of ext.rows) {
                      const mail = pickFieldStr(row, ['EmailAddr', 'Email', 'EMail', 'EmailAddress', 'SMTPAddress', 'NetworkAlias']).toLowerCase();
                      if (!mail.includes('@')) continue;
                      for (const idKey of ['NxBaseUserID', 'NxUserID', 'ID', 'Id']) {
                        const rawId = row[idKey];
                        if (typeof rawId === 'string' && rawId.trim()) {
                          emailByUserGuid.set(rawId.trim().toLowerCase(), mail);
                        }
                      }
                    }
                    if (ext.nextLink) {
                      try {
                        const resolved = new URL(ext.nextLink, uUrl);
                        uUrl = resolved.origin === new URL(base).origin ? resolved.toString() : undefined;
                      } catch {
                        uUrl = undefined;
                      }
                    } else {
                      uUrl = undefined;
                    }
                  }
                  if (emailByUserGuid.size > 0) break;
                } catch {
                  // Try next user entity set
                }
              }

              for (const m of missingEmail) {
                const wfRaw = m.rawJson?.WF_User ?? m.rawJson?.NxUser ?? m.rawJson?.NxBaseUser;
                const wfKey = typeof wfRaw === 'string' ? wfRaw.trim().toLowerCase() : '';
                if (!wfKey) continue;
                const resolvedEmail = emailByUserGuid.get(wfKey);
                if (resolvedEmail) {
                  m.email = resolvedEmail;
                  m.rawJson = { ...(m.rawJson ?? {}), emailSource: `WF_User:${wfKey}` };
                  emailsResolvedViaEntity++;
                }
              }

              // Fallback for records still missing email: Entity -> Relates -> Sites -> Email
              const stillMissing = mapped.filter((m) => !m.email);
              const missingEntIds = Array.from(
                new Set(
                  stillMissing
                    .map((m) => {
                      const ent = m.rawJson?.Entity ?? m.rawJson?.EntIndex;
                      const n =
                        typeof ent === 'number'
                          ? ent
                          : typeof ent === 'string' && /^\d+$/.test(ent.trim())
                          ? Number(ent.trim())
                          : NaN;
                      return Number.isInteger(n) && n > 0 ? n : null;
                    })
                    .filter((x): x is number => x !== null)
                )
              ).slice(0, 150);
              if (missingEntIds.length > 0) {
                const emailByEntId = new Map<number, string>();
                for (let i = 0; i < missingEntIds.length; i += 20) {
                  const slice = missingEntIds.slice(i, i + 20);
                  const filter = slice.map((id) => `EntIndex eq ${id}`).join(' or ');
                  const eUrl = `${base}/Entity?$filter=${encodeURIComponent(filter)}&$expand=Relates&$top=50`;
                  const eResp = await fetchSafe(eUrl, { method: 'GET', headers: lookupHeaders }, att.cfg.timeoutMs);
                  captureRateLimitHeader(eResp, att.cfg.id);
                  if (!eResp.ok) break;
                  const eJson = (await eResp.json().catch(() => null)) as unknown;
                  for (const er of extractListingArray(eJson).rows) {
                    const entId = Number(er.EntIndex);
                    if (!Number.isInteger(entId)) continue;
                    const rels = Array.isArray(er.Relates) ? (er.Relates as Array<Record<string, unknown>>) : [];
                    const allSites: Array<Record<string, unknown>> = [];
                    for (const rel of rels) {
                      const sList = Array.isArray(rel?.Sites) ? (rel.Sites as Array<Record<string, unknown>>) : [];
                      for (const s of sList) {
                        if (s && typeof s === 'object') allSites.push(s);
                      }
                    }
                    const foundMail = allSites
                      .slice()
                      .sort((a, b) => Number(Boolean(b.IsDefault)) - Number(Boolean(a.IsDefault)))
                      .map((s) => pickFieldStr(s, ['Email', 'EmailAddr', 'EmailAddress', 'EMail']))
                      .find((e) => e.includes('@'));
                    if (foundMail) emailByEntId.set(entId, foundMail.toLowerCase());
                  }
                }
                for (const m of stillMissing) {
                  const ent = m.rawJson?.Entity ?? m.rawJson?.EntIndex;
                  const entId =
                    typeof ent === 'number'
                      ? ent
                      : typeof ent === 'string' && /^\d+$/.test(ent.trim())
                      ? Number(ent.trim())
                      : NaN;
                  if (!Number.isInteger(entId)) continue;
                  const foundMail = emailByEntId.get(entId);
                  if (foundMail) {
                    m.email = foundMail;
                    m.rawJson = { ...(m.rawJson ?? {}), emailSource: `Entity.Relates.Sites:${entId}` };
                    emailsResolvedViaEntity++;
                  }
                }
              }
            } catch {
              // Non-fatal: continue with directly extracted emails
            }
          }
        }

        // Elite 3E stores effective-dated Title, Office, Department/PracticeGroup on TkprDate
        // rather than directly on Timekeeper. Enrich records missing a real title (best-effort).
        let titlesResolvedViaTkprDate = 0;
        if (att.protocol === 'odata') {
          const needsTitle = mapped.some((m) => !m.title || m.title.toLowerCase() === 'lawyer');
          if (needsTitle) {
            try {
              const tkprDateHeaders = buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json');
              const tkprDateRows: Array<Record<string, unknown>> = [];
              for (const setName of ['TkprDate', 'TkprDates']) {
                let dUrl: string | undefined = `${base}/${setName}?$top=500`;
                let dPages = 0;
                while (dUrl && dPages < 6) {
                  dPages++;
                  const dResp = await fetchSafe(dUrl, { method: 'GET', headers: tkprDateHeaders }, att.cfg.timeoutMs);
                  captureRateLimitHeader(dResp, att.cfg.id);
                  if (!dResp.ok) break;
                  const dJson = (await dResp.json().catch(() => null)) as unknown;
                  const ext = extractListingArray(dJson);
                  tkprDateRows.push(...ext.rows);
                  if (ext.nextLink) {
                    try {
                      const resolved = new URL(ext.nextLink, dUrl);
                      dUrl = resolved.origin === new URL(base).origin ? resolved.toString() : undefined;
                    } catch {
                      dUrl = undefined;
                    }
                  } else {
                    dUrl = undefined;
                  }
                }
                if (tkprDateRows.length > 0) break;
              }

              if (tkprDateRows.length > 0) {
                // Optional Title lookup table to translate Title codes (e.g. "PTR") -> descriptions ("Partner")
                const titleDescByKey = new Map<string, string>();
                try {
                  const tResp = await fetchSafe(
                    `${base}/Title?$top=500`,
                    { method: 'GET', headers: tkprDateHeaders },
                    att.cfg.timeoutMs
                  );
                  captureRateLimitHeader(tResp, att.cfg.id);
                  if (tResp.ok) {
                    const tJson = (await tResp.json().catch(() => null)) as unknown;
                    for (const row of extractListingArray(tJson).rows) {
                      const desc =
                        typeof row.Description === 'string' && row.Description.trim()
                          ? row.Description.trim()
                          : typeof row.Name === 'string' && row.Name.trim()
                          ? row.Name.trim()
                          : '';
                      if (!desc) continue;
                      for (const idField of ['Code', 'TitleID', 'ID', 'Id']) {
                        const rawId = row[idField];
                        if (rawId !== undefined && rawId !== null && String(rawId).trim()) {
                          titleDescByKey.set(String(rawId).trim().toLowerCase(), desc);
                        }
                      }
                    }
                  }
                } catch {
                  // Non-fatal: fall back to raw Title value
                }

                // Optional Office & Department lookups to decode codes ("20" -> "Dubai (HLC)", "00" -> "General")
                const loadCodeDescMap = async (entitySet: string): Promise<Map<string, string>> => {
                  const out = new Map<string, string>();
                  try {
                    const resp = await fetchSafe(
                      `${base}/${entitySet}?$top=500`,
                      { method: 'GET', headers: tkprDateHeaders },
                      att.cfg.timeoutMs
                    );
                    captureRateLimitHeader(resp, att.cfg.id);
                    if (!resp.ok) return out;
                    const json = (await resp.json().catch(() => null)) as unknown;
                    for (const row of extractListingArray(json).rows) {
                      const code = pickFieldStr(row, ['Code']);
                      const desc = pickFieldStr(row, ['Description', 'Name']);
                      if (code && desc) out.set(code.toLowerCase(), desc);
                    }
                  } catch {
                    // Non-fatal
                  }
                  return out;
                };
                const [officeDescByCode, deptDescByCode] = await Promise.all([
                  loadCodeDescMap('Office'),
                  loadCodeDescMap('Department'),
                ]);

                // Keep the latest effective-dated TkprDate row per timekeeper index
                const latestByTkpr = new Map<string, { effMs: number; row: Record<string, unknown> }>();
                for (const row of tkprDateRows) {
                  const rawLk = row.TimekeeperLkUp ?? row.Timekeeper ?? row.TkprIndex ?? row.TimekeeperIndex;
                  const tkKey =
                    rawLk !== undefined && rawLk !== null && String(rawLk).trim()
                      ? String(rawLk).trim().toLowerCase()
                      : '';
                  if (!tkKey) continue;
                  const effRaw = typeof row.EffStart === 'string' ? row.EffStart : '';
                  const effMs = effRaw ? Date.parse(effRaw) : 0;
                  const safeMs = Number.isFinite(effMs) ? effMs : 0;
                  const prevBest = latestByTkpr.get(tkKey);
                  if (!prevBest || safeMs >= prevBest.effMs) {
                    latestByTkpr.set(tkKey, { effMs: safeMs, row });
                  }
                }

                const pickStr = (obj: Record<string, unknown>, keys: string[]): string => {
                  for (const k of keys) {
                    const v = obj[k];
                    if (typeof v === 'string' && v.trim()) return v.trim();
                    if (typeof v === 'number' && Number.isFinite(v)) return String(v).trim();
                  }
                  return '';
                };

                for (const m of mapped) {
                  const rawIdx = m.rawJson?.TkprIndex ?? m.rawJson?.TimekeeperIndex;
                  const idxKey =
                    rawIdx !== undefined && rawIdx !== null && String(rawIdx).trim()
                      ? String(rawIdx).trim().toLowerCase()
                      : '';
                  const numKey = m.timekeeperId ? m.timekeeperId.trim().toLowerCase() : '';
                  const match = (idxKey && latestByTkpr.get(idxKey)) || (numKey && latestByTkpr.get(numKey));
                  if (!match) continue;
                  const dr = match.row;
                  const rawTitleVal = pickStr(dr, ['Title', 'Title_Desc', 'TkprTitle', 'Position', 'Category', 'TkprCategory', 'TkprType']);
                  if (rawTitleVal) {
                    const resolvedTitle = titleDescByKey.get(rawTitleVal.toLowerCase()) || rawTitleVal;
                    if (!m.title || m.title.toLowerCase() === 'lawyer') {
                      m.title = resolvedTitle;
                      titlesResolvedViaTkprDate++;
                    }
                    m.rawJson = { ...(m.rawJson ?? {}), tkprDateTitle: resolvedTitle };
                  }
                  const off = pickStr(dr, ['Office', 'OfficeCode', 'NxOffice']);
                  if (off) {
                    m.officeCode = officeDescByCode.get(off.toLowerCase()) || m.officeCode || off;
                  }
                  const dept = pickStr(dr, ['Department', 'PracticeGroup', 'Section', 'Practice']);
                  if (dept) {
                    m.practiceCode = deptDescByCode.get(dept.toLowerCase()) || m.practiceCode || dept;
                  }
                }
              }
            } catch {
              // Non-fatal: continue with direct Timekeeper fields
            }
          }
        }

        appendLog({
          connectionId: att.cfg.id,
          actor: params.actorName,
          action: 'odata_query',
          stage: 'data_retrieval',
          ok: true,
          httpStatus: 200,
          durationMs: 0,
          message: `Fetched ${mapped.length} timekeeper/partner record(s) from ${att.protocol.toUpperCase()} /${normPath}${emailsResolvedViaEntity > 0 ? ` (${emailsResolvedViaEntity} email(s) resolved via WF_User→NxBaseUser/NxUser)` : ''}${titlesResolvedViaTkprDate > 0 ? ` (${titlesResolvedViaTkprDate} title(s) resolved via TkprDate)` : ''}.`,
        });
        saveSnapshot();
        return {
          ok: true,
          protocolUsed: att.protocol,
          endpointUsed: `/${normPath}`,
          timekeepers: mapped,
        };
      }
    }
  }

  return {
    ok: false,
    protocolUsed: null,
    endpointUsed: null,
    timekeepers: [],
    warning: lastWarning || 'No timekeepers endpoint responded; merged partners from locally synced 3E clients only.',
  };
}

export interface IncomingPracticeRow {
  practiceCode: string;
  practiceName: string;
  isActive: boolean;
  sourceSet: string;
  e3ChangedAt?: string | null;
}

/**
 * Fetches available Practice Groups (falling back to Department if PracticeGroup
 * is unavailable) from Elite 3E Preview. Supports both full `force` sync and
 * watermarked `delta` sync (with automatic fallback to full read on HTTP 400).
 */
export async function fetchElite3EPracticesFromPreview(params: {
  actorName: string;
  mode?: 'force' | 'delta';
  watermarkIso?: string | null;
}): Promise<{
  ok: boolean;
  protocolUsed: 'odata' | 'rest' | null;
  endpointUsed: string | null;
  practices: IncomingPracticeRow[];
  modeUsed: 'force' | 'delta';
  deltaFallbackUsed: boolean;
  newWatermarkIso: string | null;
  warning?: string;
}> {
  const requestedMode: 'force' | 'delta' = params.mode === 'delta' ? 'delta' : 'force';
  const rawWmMs = params.watermarkIso ? Date.parse(params.watermarkIso) : NaN;
  const canDelta = requestedMode === 'delta' && Number.isFinite(rawWmMs);
  const cushionedWmIso = canDelta ? new Date(Math.max(0, rawWmMs - 60_000)).toISOString() : null;

  const map = ensureLoaded();
  const odataCfg = map.get('odata_preview');
  const restCfg = map.get('rest_preview');

  const attempts: Array<{ protocol: 'odata' | 'rest'; cfg: StoredConnectionConfig; candidates: string[] }> = [];
  if (odataCfg && resolveClientSecret(odataCfg) && resolveEffectiveClientId(odataCfg)) {
    attempts.push({
      protocol: 'odata',
      cfg: odataCfg,
      candidates: ['PracticeGroup', 'PracticeGroups', 'Practice', 'Practices', 'Department', 'Departments'],
    });
  }
  if (restCfg && resolveClientSecret(restCfg) && resolveEffectiveClientId(restCfg)) {
    attempts.push({
      protocol: 'rest',
      cfg: restCfg,
      candidates: ['practicegroups', 'practices', 'departments'],
    });
  }

  if (attempts.length === 0) {
    return {
      ok: false,
      protocolUsed: null,
      endpointUsed: null,
      practices: [],
      modeUsed: requestedMode,
      deltaFallbackUsed: false,
      newWatermarkIso: null,
      warning: 'Elite 3E Preview OAuth credentials are not configured; checking cached 3E catalog practices only.',
    };
  }

  let lastWarning = '';
  let deltaFallbackUsed = false;
  let maxWmMs = Number.isFinite(rawWmMs) ? rawWmMs : 0;

  for (const att of attempts) {
    const tokenRes = await acquireIndependentToken(att.cfg, params.actorName);
    if (!tokenRes.ok) {
      lastWarning = `${att.protocol.toUpperCase()} auth failed: ${tokenRes.summary}`;
      continue;
    }

    const base = att.cfg.baseUrl.replace(/\/+$/, '');
    const allFound: IncomingPracticeRow[] = [];
    const setsUsed: string[] = [];
    let anyEndpointOk = false;

    for (const candidate of att.candidates) {
      const normPath = candidate.replace(/^\/+/, '');
      const filterPlans: Array<{ filter?: string; isDelta: boolean }> =
        att.protocol === 'odata' && canDelta && cushionedWmIso
          ? [
              { filter: `TimeStamp gt ${cushionedWmIso}`, isDelta: true },
              { filter: undefined, isDelta: false },
            ]
          : [{ filter: undefined, isDelta: false }];

      let collected: Array<Record<string, unknown>> = [];
      let setSucceeded = false;

      for (const plan of filterPlans) {
        const qp = new URLSearchParams();
        if (att.protocol === 'odata') {
          qp.set('$top', '500');
          if (plan.filter) qp.set('$filter', plan.filter);
        } else {
          qp.set('limit', '500');
        }
        let nextUrl: string | undefined = `${base}/${normPath}?${qp.toString()}`;
        const runRows: Array<Record<string, unknown>> = [];
        let firstOk = false;
        let hit400 = false;
        let pages = 0;
        let activeAccessToken = tokenRes.accessToken;
        let didRefresh401 = false;

        while (nextUrl && pages < 10) {
          pages++;
          try {
            const reqHeaders =
              att.protocol === 'odata'
                ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
                : {
                    Authorization: `Bearer ${activeAccessToken}`,
                    Accept: 'application/json',
                    ...(att.cfg.instanceId ? { 'X-3E-InstanceId': att.cfg.instanceId } : {}),
                  };
            let resp = await fetchSafe(nextUrl, { method: 'GET', headers: reqHeaders }, att.cfg.timeoutMs);
            captureRateLimitHeader(resp, att.cfg.id);
            if (resp.status === 401 && !didRefresh401) {
              didRefresh401 = true;
              const refreshed = await acquireIndependentToken(att.cfg, params.actorName, { forceRefresh: true });
              if (refreshed.ok) {
                activeAccessToken = refreshed.accessToken;
                const retryHeaders =
                  att.protocol === 'odata'
                    ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
                    : {
                        ...reqHeaders,
                        Authorization: `Bearer ${activeAccessToken}`,
                      };
                resp = await fetchSafe(nextUrl, { method: 'GET', headers: retryHeaders }, att.cfg.timeoutMs);
                captureRateLimitHeader(resp, att.cfg.id);
              }
            }
            if (!resp.ok) {
              if (!firstOk) {
                lastWarning = `HTTP ${resp.status} on /${normPath}`;
                if (resp.status === 400 && plan.isDelta) hit400 = true;
              }
              break;
            }
            firstOk = true;
            const json = (await resp.json().catch(() => null)) as unknown;
            const extracted = extractListingArray(json);
            runRows.push(...extracted.rows);
            if (extracted.nextLink) {
              try {
                const resolved = new URL(extracted.nextLink, nextUrl);
                nextUrl = resolved.origin === new URL(base).origin ? resolved.toString() : undefined;
              } catch {
                nextUrl = undefined;
              }
            } else {
              nextUrl = undefined;
            }
          } catch (err) {
            lastWarning = redactSecrets((err as Error).message, [activeAccessToken]);
            break;
          }
        }

        if (firstOk) {
          if (!plan.isDelta && canDelta && filterPlans.length > 1) deltaFallbackUsed = true;
          collected = runRows;
          setSucceeded = true;
          break;
        }
        if (!hit400) break;
      }

      if (setSucceeded) {
        anyEndpointOk = true;
        setsUsed.push(normPath);
        for (const row of collected) {
          const code = pickFieldStr(row, ['Code', 'PracticeCode', 'PracticeGroupCode', 'DeptCode', 'SectionCode', 'ID', 'Id']);
          const name = pickFieldStr(row, ['Description', 'Name', 'PracticeName', 'PracticeGroupName', 'Title']);
          if (!code && !name) continue;
          const activeRaw = row.IsActive ?? row.Active;
          const isActive =
            activeRaw === undefined || activeRaw === null || activeRaw === ''
              ? true
              : activeRaw === true || activeRaw === 1 || activeRaw === '1' || String(activeRaw).toLowerCase() === 'true';
          const tsRaw = pickFieldStr(row, ['TimeStamp', 'ModifiedDate', 'LastChanged']);
          const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
          if (Number.isFinite(tsMs) && tsMs > maxWmMs) maxWmMs = tsMs;
          allFound.push({
            practiceCode: (code || name).trim(),
            practiceName: (name || code).trim(),
            isActive,
            sourceSet: normPath,
            e3ChangedAt: Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : null,
          });
        }
        // If a primary PracticeGroup/Practice set succeeded, don't fall back to Department
        if (/^practice/i.test(normPath) && collected.length >= 0) break;
      }
    }

    if (anyEndpointOk) {
      const deduped = new Map<string, IncomingPracticeRow>();
      for (const p of allFound) {
        const key = p.practiceName.toLowerCase();
        if (!deduped.has(key)) deduped.set(key, p);
      }
      const practices = Array.from(deduped.values()).sort((a, b) =>
        a.practiceName.localeCompare(b.practiceName)
      );
      const effectiveMode: 'force' | 'delta' = canDelta && !deltaFallbackUsed ? 'delta' : 'force';
      appendLog({
        connectionId: att.cfg.id,
        actor: params.actorName,
        action: 'odata_query',
        stage: 'data_retrieval',
        ok: true,
        httpStatus: 200,
        durationMs: 0,
        message: `Fetched ${practices.length} practice(s) (${effectiveMode}${deltaFallbackUsed ? ', delta fallback' : ''}) from ${att.protocol.toUpperCase()} /${setsUsed.join(', /')}.`,
      });
      saveSnapshot();
      return {
        ok: true,
        protocolUsed: att.protocol,
        endpointUsed: setsUsed.map((s) => `/${s}`).join(', '),
        practices,
        modeUsed: effectiveMode,
        deltaFallbackUsed,
        newWatermarkIso: maxWmMs > 0 ? new Date(maxWmMs).toISOString() : new Date().toISOString(),
        ...(deltaFallbackUsed
          ? { warning: 'Delta $filter on TimeStamp was not supported; fell back to full read.' }
          : {}),
      };
    }
  }

  return {
    ok: false,
    protocolUsed: null,
    endpointUsed: null,
    practices: [],
    modeUsed: requestedMode,
    deltaFallbackUsed,
    newWatermarkIso: null,
    warning: lastWarning || 'No PracticeGroup/Department endpoint returned rows from Elite 3E.',
  };
}

export interface IncomingOfficeRow {
  officeCode: string;
  officeName: string;
  isActive: boolean;
  sourceSet: string;
  e3ChangedAt?: string | null;
}

/**
 * Fetches Office records (falling back to NxUnit/Location when Office is unavailable)
 * from Elite 3E Preview. Supports full `force` sync and watermarked `delta` sync
 * (with automatic fallback to full read on HTTP 400).
 */
export async function fetchElite3EOfficesFromPreview(params: {
  actorName: string;
  mode?: 'force' | 'delta';
  watermarkIso?: string | null;
}): Promise<{
  ok: boolean;
  protocolUsed: 'odata' | 'rest' | null;
  endpointUsed: string | null;
  offices: IncomingOfficeRow[];
  modeUsed: 'force' | 'delta';
  deltaFallbackUsed: boolean;
  newWatermarkIso: string | null;
  warning?: string;
}> {
  const requestedMode: 'force' | 'delta' = params.mode === 'delta' ? 'delta' : 'force';
  const rawWmMs = params.watermarkIso ? Date.parse(params.watermarkIso) : NaN;
  const canDelta = requestedMode === 'delta' && Number.isFinite(rawWmMs);
  const cushionedWmIso = canDelta ? new Date(Math.max(0, rawWmMs - 60_000)).toISOString() : null;

  const map = ensureLoaded();
  const odataCfg = map.get('odata_preview');
  const restCfg = map.get('rest_preview');

  const attempts: Array<{ protocol: 'odata' | 'rest'; cfg: StoredConnectionConfig; candidates: string[] }> = [];
  if (odataCfg && resolveClientSecret(odataCfg) && resolveEffectiveClientId(odataCfg)) {
    attempts.push({
      protocol: 'odata',
      cfg: odataCfg,
      candidates: ['Office', 'Offices', 'NxUnit', 'Location'],
    });
  }
  if (restCfg && resolveClientSecret(restCfg) && resolveEffectiveClientId(restCfg)) {
    attempts.push({
      protocol: 'rest',
      cfg: restCfg,
      candidates: ['offices', 'locations'],
    });
  }

  if (attempts.length === 0) {
    return {
      ok: false,
      protocolUsed: null,
      endpointUsed: null,
      offices: [],
      modeUsed: requestedMode,
      deltaFallbackUsed: false,
      newWatermarkIso: null,
      warning: 'Elite 3E Preview OAuth credentials are not configured; checking cached 3E catalog offices only.',
    };
  }

  let lastWarning = '';
  const attemptErrors: string[] = [];
  let deltaFallbackUsed = false;
  let maxWmMs = Number.isFinite(rawWmMs) ? rawWmMs : 0;

  for (const att of attempts) {
    const tokenRes = await acquireIndependentToken(att.cfg, params.actorName);
    if (!tokenRes.ok) {
      const msg = `${att.protocol.toUpperCase()} auth failed: ${tokenRes.summary}`;
      lastWarning = msg;
      attemptErrors.push(msg);
      continue;
    }

    const base = att.cfg.baseUrl.replace(/\/+$/, '');
    const allFound: IncomingOfficeRow[] = [];
    const setsUsed: string[] = [];
    let anyEndpointOk = false;

    for (const candidate of att.candidates) {
      const normPath = candidate.replace(/^\/+/, '');
      const filterPlans: Array<{ filter?: string; top?: string; isDelta: boolean }> =
        att.protocol === 'odata'
          ? canDelta && cushionedWmIso
            ? [
                { filter: `TimeStamp gt ${cushionedWmIso}`, top: '500', isDelta: true },
                { top: '500', isDelta: false },
                { isDelta: false },
              ]
            : [{ top: '500', isDelta: false }, { isDelta: false }]
          : [{ top: '500', isDelta: false }];

      let collected: Array<Record<string, unknown>> = [];
      let setSucceeded = false;

      for (const plan of filterPlans) {
        const qp = new URLSearchParams();
        if (att.protocol === 'odata') {
          if (plan.top) qp.set('$top', plan.top);
          if (plan.filter) qp.set('$filter', plan.filter);
        } else {
          if (plan.top) qp.set('limit', plan.top);
        }
        const qs = qp.toString();
        let nextUrl: string | undefined = qs ? `${base}/${normPath}?${qs}` : `${base}/${normPath}`;
        const runRows: Array<Record<string, unknown>> = [];
        let firstOk = false;
        let hit400 = false;
        let pages = 0;
        let activeAccessToken = tokenRes.accessToken;
        let didRefresh401 = false;

        while (nextUrl && pages < 10) {
          pages++;
          try {
            const reqHeaders =
              att.protocol === 'odata'
                ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
                : {
                    Authorization: `Bearer ${activeAccessToken}`,
                    Accept: 'application/json',
                    ...(att.cfg.instanceId ? { 'X-3E-InstanceId': att.cfg.instanceId } : {}),
                  };
            let resp = await fetchSafe(nextUrl, { method: 'GET', headers: reqHeaders }, att.cfg.timeoutMs);
            captureRateLimitHeader(resp, att.cfg.id);
            if (resp.status === 401 && !didRefresh401) {
              didRefresh401 = true;
              const refreshed = await acquireIndependentToken(att.cfg, params.actorName, { forceRefresh: true });
              if (refreshed.ok) {
                activeAccessToken = refreshed.accessToken;
                const retryHeaders =
                  att.protocol === 'odata'
                    ? buildODataPreviewHeaders(att.cfg, activeAccessToken, 'application/json')
                    : {
                        ...reqHeaders,
                        Authorization: `Bearer ${activeAccessToken}`,
                      };
                resp = await fetchSafe(nextUrl, { method: 'GET', headers: retryHeaders }, att.cfg.timeoutMs);
                captureRateLimitHeader(resp, att.cfg.id);
              }
            }
            if (!resp.ok) {
              if (!firstOk) {
                const bodySnippet = redactSecrets(
                  (await resp.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 140),
                  [activeAccessToken]
                );
                const label = `${att.protocol.toUpperCase()} /${normPath}${plan.filter ? ' (delta)' : ''}${plan.top ? '' : ' (no $top)'}: HTTP ${resp.status}${bodySnippet ? ` (${bodySnippet})` : ''}`;
                lastWarning = label;
                attemptErrors.push(label);
                if (resp.status === 400) hit400 = true;
              }
              break;
            }
            firstOk = true;
            const json = (await resp.json().catch(() => null)) as unknown;
            const extracted = extractListingArray(json);
            runRows.push(...extracted.rows);
            if (extracted.nextLink) {
              try {
                const resolved = new URL(extracted.nextLink, nextUrl);
                nextUrl = resolved.origin === new URL(base).origin ? resolved.toString() : undefined;
              } catch {
                nextUrl = undefined;
              }
            } else {
              nextUrl = undefined;
            }
          } catch (err) {
            const msg = `${att.protocol.toUpperCase()} /${normPath}: ${redactSecrets((err as Error).message, [activeAccessToken])}`;
            lastWarning = msg;
            attemptErrors.push(msg);
            break;
          }
        }

        if (firstOk) {
          if (!plan.isDelta && canDelta && filterPlans.length > 1) deltaFallbackUsed = true;
          collected = runRows;
          setSucceeded = true;
          break;
        }
        if (!hit400) break;
      }

      if (setSucceeded) {
        let addedFromSet = 0;
        for (const row of collected) {
          const code = pickFieldStr(row, ['Code', 'OfficeCode', 'UnitCode', 'LocationCode', 'NxUnit', 'OfficeID', 'ID', 'Id']);
          const name = pickFieldStr(row, ['Description', 'Name', 'OfficeName', 'UnitName', 'DisplayName', 'Title', 'City']);
          if (!code && !name) continue;
          const activeRaw = row.IsActive ?? row.Active;
          const isActive =
            activeRaw === undefined || activeRaw === null || activeRaw === ''
              ? true
              : activeRaw === true || activeRaw === 1 || activeRaw === '1' || String(activeRaw).toLowerCase() === 'true';
          const tsRaw = pickFieldStr(row, ['TimeStamp', 'ModifiedDate', 'LastChanged']);
          const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
          if (Number.isFinite(tsMs) && tsMs > maxWmMs) maxWmMs = tsMs;
          allFound.push({
            officeCode: (code || name).trim(),
            officeName: (name || code).trim(),
            isActive,
            sourceSet: normPath,
            e3ChangedAt: Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : null,
          });
          addedFromSet++;
        }
        if (addedFromSet > 0) {
          anyEndpointOk = true;
          setsUsed.push(normPath);
          if (/^office/i.test(normPath)) break;
        } else if (collected.length === 0) {
          attemptErrors.push(`${att.protocol.toUpperCase()} /${normPath}: HTTP 200 (0 rows)`);
          // Remember valid empty response (e.g., delta returned no updates)
          if (canDelta && !deltaFallbackUsed && /^office/i.test(normPath)) {
            anyEndpointOk = true;
            setsUsed.push(normPath);
            break;
          }
        }
      }
    }

    if (anyEndpointOk) {
      const deduped = new Map<string, IncomingOfficeRow>();
      for (const o of allFound) {
        const key = (o.officeCode || o.officeName).toLowerCase();
        if (!deduped.has(key)) deduped.set(key, o);
      }
      const offices = Array.from(deduped.values()).sort((a, b) =>
        a.officeName.localeCompare(b.officeName)
      );
      const effectiveMode: 'force' | 'delta' = canDelta && !deltaFallbackUsed ? 'delta' : 'force';
      appendLog({
        connectionId: att.cfg.id,
        actor: params.actorName,
        action: 'odata_query',
        stage: 'data_retrieval',
        ok: true,
        httpStatus: 200,
        durationMs: 0,
        message: `Fetched ${offices.length} office(s) (${effectiveMode}${deltaFallbackUsed ? ', delta fallback' : ''}) from ${att.protocol.toUpperCase()} /${setsUsed.join(', /')}.`,
      });
      saveSnapshot();
      return {
        ok: true,
        protocolUsed: att.protocol,
        endpointUsed: setsUsed.map((s) => `/${s}`).join(', '),
        offices,
        modeUsed: effectiveMode,
        deltaFallbackUsed,
        newWatermarkIso: maxWmMs > 0 ? new Date(maxWmMs).toISOString() : new Date().toISOString(),
        ...(deltaFallbackUsed
          ? { warning: 'Delta $filter on TimeStamp was not supported; fell back to full read.' }
          : {}),
      };
    }
  }

  return {
    ok: false,
    protocolUsed: null,
    endpointUsed: null,
    offices: [],
    modeUsed: requestedMode,
    deltaFallbackUsed,
    newWatermarkIso: null,
    warning:
      attemptErrors.length > 0
        ? attemptErrors.slice(0, 6).join(' | ')
        : lastWarning || 'No Office/NxUnit endpoint returned rows from Elite 3E.',
  };
}

/**
 * Executes a single read-only OData GET against the configured Elite 3E Preview instance
 * with strict same-origin checks, `x-subscription-limit-remaining-calls` capture,
 * automatic single 401 token refresh (without advancing caller cursor), and full secret redaction.
 */
export async function executeSafeODataPreviewGet(params: {
  urlOrPath: string;
  actorName: string;
  forceRefreshFirst?: boolean;
}): Promise<{
  ok: boolean;
  status: number;
  data?: Record<string, unknown>;
  rateLimitRemaining: number | null;
  refreshedAfter401: boolean;
  ignoredOdataCount?: number;
  instanceId: string;
  configured: boolean;
  error?: string;
}> {
  const map = ensureLoaded();
  const cfg = map.get('odata_preview');
  if (!cfg || !cfg.baseUrl || !resolveEffectiveClientId(cfg) || !resolveClientSecret(cfg)) {
    return {
      ok: false,
      status: 0,
      rateLimitRemaining: null,
      refreshedAfter401: false,
      instanceId: cfg?.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
      configured: false,
      error: 'Elite 3E OData Preview OAuth credentials are not configured in server secrets.',
    };
  }

  const base = cfg.baseUrl.replace(/\/+$/, '');
  const baseOrigin = new URL(base).origin;
  let targetUrl: string;
  try {
    if (/^https?:\/\//i.test(params.urlOrPath)) {
      const parsed = new URL(params.urlOrPath);
      if (parsed.origin !== baseOrigin || parsed.protocol !== 'https:') {
        return {
          ok: false,
          status: 400,
          rateLimitRemaining: null,
          refreshedAfter401: false,
          instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
          configured: true,
          error: 'Refused to follow URL outside configured Elite 3E Preview HTTPS origin.',
        };
      }
      targetUrl = parsed.toString();
    } else {
      targetUrl = `${base}/${params.urlOrPath.replace(/^\/+/, '')}`;
    }
  } catch {
    return {
      ok: false,
      status: 400,
      rateLimitRemaining: null,
      refreshedAfter401: false,
      instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
      configured: true,
      error: 'Invalid Elite 3E OData request path.',
    };
  }

  const tokenRes = await acquireIndependentToken(cfg, params.actorName, {
    forceRefresh: params.forceRefreshFirst,
  });
  if (!tokenRes.ok) {
    return {
      ok: false,
      status: tokenRes.httpStatus ?? 401,
      rateLimitRemaining: null,
      refreshedAfter401: false,
      instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
      configured: true,
      error: redactSecrets(tokenRes.summary),
    };
  }

  let activeToken = tokenRes.accessToken;
  let refreshedAfter401 = false;
  const t0 = Date.now();
  try {
    let resp = await fetchSafe(
      targetUrl,
      { method: 'GET', headers: buildODataPreviewHeaders(cfg, activeToken, 'application/json') },
      cfg.timeoutMs
    );
    let rateRemaining = captureRateLimitHeader(resp, cfg.id);

    if (resp.status === 401) {
      refreshedAfter401 = true;
      const fresh = await acquireIndependentToken(cfg, params.actorName, { forceRefresh: true });
      if (fresh.ok) {
        activeToken = fresh.accessToken;
        resp = await fetchSafe(
          targetUrl,
          { method: 'GET', headers: buildODataPreviewHeaders(cfg, activeToken, 'application/json') },
          cfg.timeoutMs
        );
        rateRemaining = captureRateLimitHeader(resp, cfg.id);
      }
    }

    const text = await resp.text();
    if (!resp.ok) {
      const safeErr = redactSecrets(text.slice(0, 260), [activeToken]);
      appendLog({
        connectionId: cfg.id,
        actor: params.actorName,
        action: 'odata_query',
        stage: 'data_retrieval',
        ok: false,
        httpStatus: resp.status,
        durationMs: Date.now() - t0,
        message: `OData GET failed (${resp.status})${refreshedAfter401 ? ' after 401 token refresh' : ''}: ${safeErr}`,
      });
      saveSnapshot();
      return {
        ok: false,
        status: resp.status,
        rateLimitRemaining: rateRemaining,
        refreshedAfter401,
        instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
        configured: true,
        error: safeErr,
      };
    }

    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        status: 502,
        rateLimitRemaining: rateRemaining,
        refreshedAfter401,
        instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
        configured: true,
        error: 'Elite 3E OData endpoint did not return valid JSON.',
      };
    }

    const rawCount = data['@odata.count'] ?? data['odata.count'];
    const ignoredOdataCount = typeof rawCount === 'number' && Number.isFinite(rawCount) ? rawCount : undefined;
    appendLog({
      connectionId: cfg.id,
      actor: params.actorName,
      action: 'odata_query',
      stage: 'data_retrieval',
      ok: true,
      httpStatus: resp.status,
      durationMs: Date.now() - t0,
      message: `OData GET 200${refreshedAfter401 ? ' (recovered after 401 token refresh)' : ''}${rateRemaining !== null ? ` · remainingCalls=${rateRemaining}` : ''}`,
    });
    saveSnapshot();
    return {
      ok: true,
      status: resp.status,
      data,
      rateLimitRemaining: rateRemaining,
      refreshedAfter401,
      ignoredOdataCount,
      instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
      configured: true,
    };
  } catch (err) {
    const safeErr = redactSecrets((err as Error).message, [activeToken]);
    return {
      ok: false,
      status: 502,
      rateLimitRemaining: null,
      refreshedAfter401,
      instanceId: cfg.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
      configured: true,
      error: safeErr,
    };
  }
}

export function getElite3EPreviewConfigSummary(): {
  configured: boolean;
  instanceId: string;
  baseUrl: string;
  hasClientSecret: boolean;
  hasSubscriptionKey: boolean;
  tokenCached: boolean;
} {
  const map = ensureLoaded();
  const cfg = map.get('odata_preview');
  const cached = independentTokenCache.get('odata_preview');
  const hasSubKey = Boolean(
    cleanEnv(process.env.ELITE3E_ODATA_PREVIEW_SUBSCRIPTION_KEY) ||
      cleanEnv(process.env.ELITE3E_PREVIEW_SUBSCRIPTION_KEY) ||
      cleanEnv(process.env.ELITE3E_SUBSCRIPTION_KEY)
  );
  return {
    configured: Boolean(cfg && cfg.baseUrl && resolveEffectiveClientId(cfg) && resolveClientSecret(cfg)),
    instanceId: cfg?.instanceId || ELITE3E_PREVIEW_INSTANCE_ID,
    baseUrl: cfg?.baseUrl || ELITE3E_PREVIEW_ODATA_BASE_URL,
    hasClientSecret: Boolean(cfg && resolveClientSecret(cfg)),
    hasSubscriptionKey: hasSubKey,
    tokenCached: Boolean(cached && cached.expiresAtMs > Date.now()),
  };
}

export function getElite3ELogsTextForHygieneScan(): {
  logCount: number;
  connectionErrorCount: number;
  combinedLines: string[];
} {
  const map = ensureLoaded();
  const lines: string[] = [];
  for (const log of logsList) {
    lines.push(log.message || '');
  }
  let connectionErrorCount = 0;
  for (const cfg of map.values()) {
    if (cfg.lastError) {
      connectionErrorCount++;
      lines.push(cfg.lastError);
    }
    for (const s of cfg.lastStages ?? []) {
      if (s.summary) lines.push(s.summary);
      if (s.detail) lines.push(s.detail);
    }
  }
  return { logCount: logsList.length, connectionErrorCount, combinedLines: lines };
}

export function scrubPersistedElite3ELogs(): {
  scrubbedLogs: number;
  scrubbedErrors: number;
} {
  const map = ensureLoaded();
  let scrubbedLogs = 0;
  let scrubbedErrors = 0;
  logsList = logsList.map((entry) => {
    const cleaned = redactSecrets(entry.message || '');
    if (cleaned !== entry.message) scrubbedLogs++;
    return { ...entry, message: cleaned };
  });
  for (const cfg of map.values()) {
    if (cfg.lastError) {
      const cleaned = redactSecrets(cfg.lastError);
      if (cleaned !== cfg.lastError) {
        cfg.lastError = cleaned;
        scrubbedErrors++;
      }
    }
    cfg.lastStages = (cfg.lastStages ?? []).map((st) => {
      const s = redactSecrets(st.summary || '');
      const d = st.detail ? redactSecrets(st.detail) : undefined;
      if (s !== st.summary || d !== st.detail) scrubbedErrors++;
      return { ...st, summary: s, detail: d };
    });
  }
  saveSnapshot();
  return { scrubbedLogs, scrubbedErrors };
}
