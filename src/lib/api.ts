import {
  AccessRecertificationRecord,
  AuditEvent,
  BreakGlassRequest,
  ComplianceSettings,
  DelegationRule,
  DocumentRenewalRequest,
  DuplicatePartyCandidate,
  EthicalWall,
  FormConfigVersion,
  IntakeRequest,
  IntegrationJob,
  LateralHireDisclosure,
  MlroRestrictedCase,
  MonitoringAlert,
  PartnerEaMapping,
  PartyRecord,
  PartyRelationship,
  PersonalInterestDeclaration,
  ProcessTriggerRule,
  RiskModelVersion,
  SlaEscalationAlert,
  SynonymEntry,
  ThreeESyncRunRecord,
  UserPersona,
  WorkflowConfigVersion,
} from '../types/domain';
import type { ThreeESyncResponse } from '../../supabase/functions/integration-3e-sync/index.ts';
import type { AccessMatrixConfig, EffectiveAccess } from './accessControl';

export interface BootstrapPayload {
  activeUser: UserPersona;
  isNonProduction: boolean;
  ssoRequired?: boolean;
  personas: UserPersona[];
  requests: IntakeRequest[];
  totalRequestsInSystem: number;
  parties: PartyRecord[];
  partyRelationships: PartyRelationship[];
  dedupCandidates: DuplicatePartyCandidate[];
  threeESyncRuns: ThreeESyncRunRecord[];
  threeECatalog?: (ThreeESyncResponse & { discoveredEntitySets?: string[] }) | null;
  elite3ePreviewReady?: boolean;
  elite3eLocalSyncMeta?: {
    hasLocalSnapshot: boolean;
    lastFullSyncAt?: string;
    lastDeltaSyncAt?: string;
    lastSyncType?: 'full' | 'delta';
    odataHost?: string;
    correlationId?: string;
    syncedAtUtc?: string;
    deltaFields: Partial<Record<'clients' | 'matters' | 'parties' | 'timekeepers' | 'offices' | 'practices' | 'arBilling', string>>;
    watermarks: Partial<Record<'clients' | 'matters' | 'parties' | 'timekeepers' | 'offices' | 'practices' | 'arBilling', string>>;
    discoveredEntitySets: string[];
    counts: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    totalRecords: number;
  };
  formConfigs: FormConfigVersion[];
  workflowConfigs: WorkflowConfigVersion[];
  slaAlerts: SlaEscalationAlert[];
  synonyms: SynonymEntry[];
  riskModels: RiskModelVersion[];
  processRules: ProcessTriggerRule[];
  ethicalWalls: EthicalWall[];
  mlroCases: MlroRestrictedCase[];
  mlroStoreAllowed?: boolean;
  monitoringAlerts: MonitoringAlert[];
  personalInterests: PersonalInterestDeclaration[];
  lateralHires: LateralHireDisclosure[];
  delegations: DelegationRule[];
  complianceSettings: ComplianceSettings;
  accessMatrix?: AccessMatrixConfig;
  effectiveAccess?: EffectiveAccess;
  breakGlassRequests: BreakGlassRequest[];
  accessRecertifications: AccessRecertificationRecord[];
  partnerEaMappings?: PartnerEaMapping[];
  documentRenewalRequests?: DocumentRenewalRequest[];
  integrationJobs: IntegrationJob[];
  vendorStatus: {
    threeEAvailable: boolean;
    bridgerAvailable: boolean;
    sharePointAvailable: boolean;
    iManageAvailable: boolean;
    entraIdAvailable: boolean;
  };
  bridgerConfig: {
    environment: 'test' | 'production';
    protocol?: 'SOAP 1.1';
    apiVersion?: '12.1';
    clientId: string;
    username: string;
    searchName?: string;
    baseHost?: string | null;
    hasBaseUrl: boolean;
    hasUserId?: boolean;
    hasCredentials: boolean;
    passwordSource?: 'BRIDGER_PASSWORD_B64_V2' | 'BRIDGER_TEST_PASSWORD_B64' | 'missing';
    passwordEnvKey?: 'BRIDGER_PASSWORD_B64_V2' | 'BRIDGER_TEST_PASSWORD_B64';
    envKeysMap?: {
      baseUrl: string;
      clientId: string;
      userId: string;
      password: string;
      searchName: string;
    };
    hasSearchName?: boolean;
    usingLegacyUsernameFallback?: boolean;
    urlValidationError?: string;
    mode: 'test_sandbox_mock' | 'mocked_awaiting_vendor_spec' | 'ready_for_live_validation';
    missingRequirements: string[];
    detectedKeys?: string[];
    rateLimit?: {
      environment: 'test' | 'production';
      limit: number | null;
      remaining: number | null;
      reset: string | null;
      retryAfter: string | null;
      xg5Version: string | null;
      observedAtUtc: string | null;
    };
    writeResultsToDatabaseDefault?: boolean;
    savedSearchNameOverride?: string;
    previewPasswordRotatedAt?: string | null;
    previewPasswordRotatedBy?: string | null;
    settingsPersistedAt?: string;
  };
  iManageConfig?: {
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
    hasUsername?: boolean;
    hasPassword?: boolean;
    grantMode?: 'password' | 'client_credentials';
    hasScope: boolean;
    hasTemplateId: boolean;
    hasOAuthCredentials: boolean;
    mode: 'mocked_sandbox' | 'ready_for_live_api' | 'invalid_url' | 'deactivated';
    enabled?: boolean;
    urlValidationError?: string;
    missingRequirements: string[];
  };
  sharePointConfig?: {
    configured: boolean;
    hasGraphCredentials: boolean;
    siteHost: string | null;
    sitePath: string | null;
    siteIdConfigured: boolean;
    libraryName: string;
    urlValidationError: string | null;
    missingRequirements: string[];
  };
  supabaseConfig?: {
    projectUrl: string;
    hasUrl: boolean;
    hasAnonKey: boolean;
    hasServiceRoleKey: boolean;
    hasDatabaseUrl: boolean;
    dbConnected?: boolean;
    dbError?: string | null;
    postgresOnly?: boolean;
    localTableStore?: {
      active: boolean;
      dir: string;
      persistedTablesCount: number;
      loadedOnBootCount: number;
      lastPersistTimestamp: string | null;
    };
  };
  reconciliation: {
    generatedAtUtc: string;
    openMattersCount: number;
    reconciled3ECount: number;
    reconciledIManageCount: number;
    heldJobsCount: number;
    discrepancies: Array<{ referenceNumber: string; missing3E: boolean; missingIManage: boolean }>;
  };
  auditLog: AuditEvent[];
  auditVerification: {
    valid: boolean;
    checkedCount: number;
    brokenAtSequence?: number;
    source?: 'postgresql' | 'memory';
  };
}

let activeDelegateForUserId: string | undefined;
let activeAccessToken: string | undefined;
let authTokenRefresher: (() => Promise<string | null>) | undefined;

export function setActiveDelegateForUserId(delegateForId?: string) {
  activeDelegateForUserId = delegateForId || undefined;
}

export function setActiveAccessToken(token?: string) {
  activeAccessToken = token || undefined;
}

export function setAuthTokenRefresher(fn?: () => Promise<string | null>) {
  authTokenRefresher = fn;
}

export function getAuthHeaders(userId: string, delegateForUserId?: string): Record<string, string> {
  const effectiveDelegate = delegateForUserId ?? activeDelegateForUserId;
  return {
    ...(activeAccessToken
      ? { Authorization: `Bearer ${activeAccessToken}` }
      : { 'x-user-id': userId }),
    ...(effectiveDelegate ? { 'x-delegate-for': effectiveDelegate } : {}),
  };
}

export async function apiRequest<T>(
  path: string,
  userId: string,
  options?: RequestInit & { delegateForUserId?: string; retryOnHtml?: boolean }
): Promise<T> {
  // All mutating /api/* routes return JSON; a 2xx HTML body means an upstream proxy/session redirect
  // intercepted the request before it reached Express, so a single retry is safe across all methods.
  const canRetryHtml = options?.retryOnHtml !== undefined ? options.retryOnHtml : true;
  const maxAttempts = canRetryHtml ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      redirect: 'follow',
      ...options,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...getAuthHeaders(userId, options?.delegateForUserId),
        ...(options?.headers ?? {}),
      },
    });
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const data = isJson ? await res.json().catch(() => ({})) : await res.text().catch(() => '');
    if (!res.ok) {
      const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      const err = new Error(
        (typeof obj.error === 'string' && obj.error) || `Request failed (${res.status})`
      ) as Error & { status?: number; code?: string; data?: unknown };
      err.status = res.status;
      err.code = typeof obj.code === 'string' ? obj.code : undefined;
      err.data = obj;
      throw err;
    }
    if (!isJson) {
      const rawText = typeof data === 'string' ? data : '';
      const rawLower = rawText.toLowerCase();
      const looksLikeHtml = rawLower.includes('<html') || rawLower.includes('<!doctype');
      if (looksLikeHtml && attempt < maxAttempts) {
        if (authTokenRefresher) {
          try {
            const refreshed = await authTokenRefresher();
            if (refreshed) activeAccessToken = refreshed;
          } catch {
            // Best-effort token refresh before retrying
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 450));
        continue;
      }
      const looksLikeGatewayError =
        rawLower.includes('bad gateway') ||
        rawLower.includes('gateway timeout') ||
        rawLower.includes('service unavailable') ||
        rawLower.includes('502') ||
        rawLower.includes('504');
      let finalPath = '';
      try {
        finalPath = res.url ? new URL(res.url).pathname : '';
      } catch {
        finalPath = '';
      }
      const titleMatch = rawText.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
      const htmlTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
      const detail = `status=${res.status}${res.redirected ? ` redirected→${finalPath || 'other'}` : ''}${contentType ? ` type=${contentType.split(';')[0]}` : ''}${htmlTitle ? ` title="${htmlTitle}"` : ''}`;
      const err = new Error(
        looksLikeGatewayError
          ? `Gateway timeout or server error from ${path} (${detail}). Try again or check server logs.`
          : looksLikeHtml
            ? `Received an unexpected HTML response from ${path} (${detail} - session redirect, timeout, or missing route).`
            : `Unexpected non-JSON response from ${path} (${detail}).`
      ) as Error & { status?: number; code?: string };
      err.status = res.status;
      throw err;
    }
    return data as T;
  }

  throw new Error(`Unexpected request termination for ${path}.`);
}

export async function fetchApiBlob(
  path: string,
  userId: string
): Promise<{ blob: Blob; contentType: string }> {
  const res = await fetch(path, {
    method: 'GET',
    headers: {
      ...getAuthHeaders(userId),
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error((errBody as { error?: string }).error || `Failed to load document (${res.status})`);
  }
  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const blob = await res.blob();
  return { blob, contentType };
}

export function formatGstDateTime(isoUtc?: string): string {
  if (!isoUtc) return '-';
  try {
    return (
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Dubai',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(isoUtc)) + ' GST'
    );
  } catch {
    return isoUtc;
  }
}

export function formatAed(amount: number): string {
  return new Intl.NumberFormat('en-AE', {
    style: 'currency',
    currency: 'AED',
    maximumFractionDigits: 0,
  }).format(amount);
}
