import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  Globe,
  Lock,
  Play,
  RefreshCw,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest, formatGstDateTime } from '../lib/api';

type ConnectionId = 'odata_preview' | 'rest_preview' | 'odata_production' | 'rest_production';
type ConnectionStatus =
  | 'Not Configured'
  | 'Configuration Incomplete'
  | 'Authenticating'
  | 'Authentication Successful'
  | 'Connected'
  | 'Connection Failed';

type DiagnosticStage =
  | 'configuration_validation'
  | 'oauth_authentication'
  | 'api_authorization'
  | 'api_connectivity'
  | 'data_retrieval';

interface AppRegistrationOption {
  id: 'app_reg_1' | 'app_reg_2';
  label: string;
  clientId: string;
  objectId: string;
}

interface StageResult {
  stage: DiagnosticStage;
  ok: boolean;
  httpStatus?: number;
  summary: string;
  detail?: string;
}

interface LogEntry {
  id: string;
  connectionId: ConnectionId;
  timestamp: string;
  actor: string;
  action: string;
  stage: DiagnosticStage;
  ok: boolean;
  httpStatus?: number;
  message: string;
  durationMs?: number;
}

interface ConnectionView {
  id: ConnectionId;
  name: string;
  protocol: 'odata' | 'rest';
  environment: 'preview' | 'production';
  enabled: boolean;
  isPlaceholder: boolean;
  authMethod: string;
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
  authStatus: ConnectionStatus;
  apiStatus: ConnectionStatus;
  tokenCached: boolean;
  tokenExpiresAt?: string;
  lastTestedAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  lastStages: StageResult[];
  missingFields: string[];
  updatedBy?: string;
  updatedAt?: string;
}

interface OverviewResponse {
  tenantId: string;
  defaultTokenUrl: string;
  appRegistrations: AppRegistrationOption[];
  connections: ConnectionView[];
}

interface Elite3EIntegrationManagementProps {
  activeUserId: string;
  activeUserRole: string;
}

const STAGE_LABELS: Record<DiagnosticStage, string> = {
  configuration_validation: '1. Configuration Validation',
  oauth_authentication: '2. OAuth 2.0 Authentication',
  api_authorization: '3. API Authorization',
  api_connectivity: '4. API Endpoint Connectivity',
  data_retrieval: '5. Read-Only Data Retrieval',
};

function statusTone(status: ConnectionStatus): string {
  switch (status) {
    case 'Connected':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Authentication Successful':
      return 'text-sky-700 dark:text-sky-400';
    case 'Authenticating':
      return 'text-indigo-700 dark:text-indigo-400';
    case 'Connection Failed':
      return 'text-red-700 dark:text-red-400';
    case 'Configuration Incomplete':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

export function Elite3EIntegrationManagement({
  activeUserId,
  activeUserRole,
}: Elite3EIntegrationManagementProps) {
  const canEdit = ['it_admin', 'compliance_mlro', 'general_counsel'].includes(activeUserRole);
  const canView = canEdit || activeUserRole === 'read_only_auditor';

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [testingId, setTestingId] = useState<ConnectionId | null>(null);

  // Configure modal state
  const [editing, setEditing] = useState<ConnectionView | null>(null);
  const [saving, setSaving] = useState(false);
  const [formAssigned, setFormAssigned] = useState<'unassigned' | 'app_reg_1' | 'app_reg_2' | 'custom'>('unassigned');
  const [formClientId, setFormClientId] = useState('');
  const [formTenantId, setFormTenantId] = useState('');
  const [formTokenUrl, setFormTokenUrl] = useState('');
  const [formAudience, setFormAudience] = useState('');
  const [formScope, setFormScope] = useState('');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formIntegrationUrl, setFormIntegrationUrl] = useState('');
  const [formInstanceId, setFormInstanceId] = useState('');
  const [formRestTestPath, setFormRestTestPath] = useState('');
  const [formTimeoutMs, setFormTimeoutMs] = useState(20000);
  const [formError, setFormError] = useState<string | null>(null);

  // Logs modal state
  const [logsConn, setLogsConn] = useState<ConnectionView | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // Read-only OData Preview query tester
  const [queryOpen, setQueryOpen] = useState(false);
  const [qEntitySet, setQEntitySet] = useState('');
  const [qFilter, setQFilter] = useState('');
  const [qSelect, setQSelect] = useState('');
  const [qTop, setQTop] = useState(10);
  const [qSkip, setQSkip] = useState(0);
  const [qBusy, setQBusy] = useState(false);
  const [qResult, setQResult] = useState<{
    ok: boolean;
    status: number;
    diagnostic: string;
    url?: string;
    data?: unknown;
    error?: string;
  } | null>(null);

  // Full linked person/timekeeper lookup (Entity -> Timekeeper -> TkprDate -> Site -> Address)
  const [profileQuery, setProfileQuery] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileCopied, setProfileCopied] = useState(false);
  const [profileResult, setProfileResult] = useState<{
    ok: boolean;
    status: number;
    error?: string;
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
    steps: Array<{ entitySet: string; filter: string; status: number; rows: number; error?: string }>;
  } | null>(null);

  // Live $metadata EntitySet discovery state
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoveredSets, setDiscoveredSets] = useState<string[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoverMeta, setDiscoverMeta] = useState<{ urlUsed?: string; rawBytes?: number } | null>(null);

  const loadOverview = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<OverviewResponse>('/api/admin/elite3e/connections', activeUserId);
      setOverview(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeUserId, canView]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  function openConfigure(conn: ConnectionView) {
    setEditing(conn);
    setFormAssigned(conn.assignedAppReg);
    setFormClientId(conn.clientId);
    setFormTenantId(conn.tenantId);
    setFormTokenUrl(conn.tokenUrl);
    setFormAudience(conn.apiResourceAudience);
    setFormScope(conn.scope);
    setFormBaseUrl(conn.baseUrl);
    setFormIntegrationUrl(conn.integrationApiUrl ?? '');
    setFormInstanceId(conn.instanceId);
    setFormRestTestPath(conn.restTestPath ?? '');
    setFormTimeoutMs(conn.timeoutMs);
    setFormError(null);
  }

  function handleAppRegSelect(val: 'unassigned' | 'app_reg_1' | 'app_reg_2' | 'custom') {
    setFormAssigned(val);
    if (val === 'unassigned') {
      setFormClientId('');
    } else if (val === 'app_reg_1' && overview) {
      setFormClientId(overview.appRegistrations[0]?.clientId ?? '');
    } else if (val === 'app_reg_2' && overview) {
      setFormClientId(overview.appRegistrations[1]?.clientId ?? '');
    }
  }

  async function saveConfig() {
    if (!editing) return;
    setSaving(true);
    setFormError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ connection: ConnectionView; overview: OverviewResponse }>(
        `/api/admin/elite3e/connections/${editing.id}`,
        activeUserId,
        {
          method: 'PUT',
          body: JSON.stringify({
            assignedAppReg: formAssigned,
            clientId: formClientId,
            tenantId: formTenantId,
            tokenUrl: formTokenUrl,
            apiResourceAudience: formAudience,
            scope: formScope,
            baseUrl: formBaseUrl,
            integrationApiUrl: editing.protocol === 'rest' ? formIntegrationUrl : undefined,
            instanceId: formInstanceId,
            restTestPath: editing.protocol === 'rest' ? formRestTestPath : undefined,
            timeoutMs: formTimeoutMs,
          }),
        }
      );
      setOverview(res.overview);
      setEditing(null);
      setNotice({
        type: 'success',
        text: `Saved ${res.connection.name} configuration. Cached OAuth token (if any) was cleared so the next test re-authenticates cleanly.`,
      });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function runTest(conn: ConnectionView) {
    if (conn.isPlaceholder || !conn.enabled) return;
    setTestingId(conn.id);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        connection: ConnectionView;
        stages: StageResult[];
        overview: OverviewResponse;
      }>(`/api/admin/elite3e/connections/${conn.id}/test`, activeUserId, {
        method: 'POST',
      });
      setOverview(res.overview);
      if (res.ok) {
        setNotice({
          type: 'success',
          text: `${conn.name}: Connected cleanly after read-only authenticated verification.`,
        });
      } else if (res.connection.apiStatus === 'Authentication Successful') {
        setNotice({
          type: 'info',
          text: `${conn.name}: OAuth token acquired, awaiting a confirmed documented REST GET endpoint path before marking API Connected.`,
        });
      } else {
        setNotice({
          type: 'error',
          text: `${conn.name}: ${res.connection.apiStatus} — ${res.connection.lastError ?? 'Review diagnostic logs.'}`,
        });
      }
    } catch (err) {
      setNotice({ type: 'error', text: (err as Error).message });
    } finally {
      setTestingId(null);
    }
  }

  async function openLogs(conn: ConnectionView) {
    setLogsConn(conn);
    setLogs([]);
    setLogsLoading(true);
    try {
      const res = await apiRequest<{ connectionId: ConnectionId; logs: LogEntry[] }>(
        `/api/admin/elite3e/connections/${conn.id}/logs`,
        activeUserId
      );
      setLogs(res.logs);
    } catch (err) {
      setNotice({ type: 'error', text: (err as Error).message });
    } finally {
      setLogsLoading(false);
    }
  }

  async function runODataQuery() {
    setQBusy(true);
    setQResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        status: number;
        diagnostic: string;
        url?: string;
        data?: unknown;
        error?: string;
      }>('/api/admin/elite3e/connections/odata_preview/query', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          entitySet: qEntitySet,
          filter: qFilter || undefined,
          select: qSelect || undefined,
          top: qTop,
          skip: qSkip,
        }),
      });
      setQResult(res);
    } catch (err) {
      setQResult({
        ok: false,
        status: 400,
        diagnostic: 'Query failed',
        error: (err as Error).message,
      });
    } finally {
      setQBusy(false);
    }
  }

  async function runFullProfileLookup() {
    if (!profileQuery.trim()) return;
    setProfileBusy(true);
    setProfileCopied(false);
    setProfileResult(null);
    try {
      const res = await apiRequest<NonNullable<typeof profileResult>>(
        '/api/admin/elite3e/connections/odata_preview/person-profile',
        activeUserId,
        {
          method: 'POST',
          body: JSON.stringify({ query: profileQuery.trim() }),
        }
      );
      setProfileResult(res);
    } catch (err) {
      setProfileResult({
        ok: false,
        status: 400,
        error: (err as Error).message,
        summary: null,
        entity: null,
        timekeeper: null,
        tkprDate: null,
        titleLookup: null,
        sites: [],
        addresses: [],
        steps: [],
      });
    } finally {
      setProfileBusy(false);
    }
  }

  async function handleDiscoverEntitySets() {
    setDiscoverBusy(true);
    setDiscoverError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        httpStatus?: number;
        entitySets: string[];
        rawBytes: number;
        urlUsed?: string;
        error?: string;
      }>('/api/admin/elite3e/connections/odata_preview/metadata-sets', activeUserId);
      setDiscoveredSets(res.entitySets ?? []);
      setDiscoverMeta({ urlUsed: res.urlUsed, rawBytes: res.rawBytes });
      if (res.ok) {
        if (canEdit) setQueryOpen(true);
        setNotice({
          type: 'success',
          text: `Discovered ${res.entitySets.length} OData EntitySet(s) from ${res.urlUsed ?? '$metadata'}. Click any chip below to query it read-only.`,
        });
      } else {
        setDiscoverError(res.error ?? 'Unable to discover EntitySets from $metadata.');
      }
    } catch (err) {
      const msg = (err as Error).message;
      setDiscoverError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setDiscoverBusy(false);
    }
  }

  function applyAdminConfigPreset() {
    const odataBase = (
      overview?.connections.find((c) => c.id === 'odata_preview')?.baseUrl ||
      'https://api.elite.com/preview/3e/odata'
    ).replace(/\/+$/, '');
    const clientIdVal = (formClientId.trim() || editing?.clientId || '').trim();
    setFormBaseUrl(`${odataBase}/admin/v1`);
    setFormRestTestPath(clientIdVal ? `/Config?ClientID=${clientIdVal}` : '/Config?ClientID=<ClientID>');
    setFormError(null);
  }

  function renderAppRegLabel(conn: ConnectionView): string {
    if (conn.assignedAppReg === 'app_reg_1') return 'Application Registration 1';
    if (conn.assignedAppReg === 'app_reg_2') return 'Application Registration 2';
    if (conn.assignedAppReg === 'custom') return 'Custom Client ID';
    return 'Unassigned';
  }

  if (!canView) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-sm text-slate-600 dark:text-slate-300">
        Elite 3E Integration Management is restricted to IT Admin, Compliance/MLRO, General Counsel, and Read-Only Auditor roles.
      </div>
    );
  }

  const odataPreview = overview?.connections.find((c) => c.id === 'odata_preview');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Elite 3E Integration Management
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Four isolated Microsoft Entra ID OAuth 2.0 (<span className="font-mono">client_credentials</span>) configurations — separate token caches per protocol and environment. Read-only operations only; client secrets stay strictly in server-side environment secrets and are never entered or stored in the browser.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Status</span>
          </button>
        </div>

        {overview && (
          <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <div className="text-slate-500">Microsoft Entra ID Tenant</div>
              <div className="font-mono text-slate-900 dark:text-slate-100">{overview.tenantId}</div>
            </div>
            <div className="space-y-1">
              <div className="text-slate-500">Available Application Registrations (assign Client ID, never Object ID)</div>
              <div className="space-y-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                {overview.appRegistrations.map((a) => (
                  <div key={a.id}>
                    {a.label}: Client <span className="text-slate-900 dark:text-slate-100 font-semibold">{a.clientId}</span> · Object {a.objectId}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          className={`p-3 border rounded-md text-xs flex items-center justify-between gap-3 ${
            notice.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
              : notice.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900 text-sky-800 dark:text-sky-300'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Four Independent Connection Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {overview?.connections.map((conn) => {
          const isTesting = testingId === conn.id;
          return (
            <div
              key={conn.id}
              className={`rounded-lg border p-5 space-y-4 ${
                conn.isPlaceholder
                  ? 'bg-slate-50/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              {/* Card Header */}
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {conn.protocol === 'odata' ? (
                      <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400 shrink-0" />
                    ) : (
                      <Globe className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400 shrink-0" />
                    )}
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {conn.name}
                    </h3>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 uppercase flex items-center gap-2">
                    <span>{conn.environment}</span>
                    <span>·</span>
                    <span>{conn.protocol}</span>
                    <span>·</span>
                    <span>Read-Only</span>
                    {conn.isPlaceholder && (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 font-semibold">
                          <Lock className="w-3 h-3" />
                          Disabled Placeholder
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[10px] uppercase text-slate-400">API Status</div>
                  <div className={`text-xs font-mono font-semibold ${statusTone(conn.apiStatus)}`}>
                    {isTesting ? 'Authenticating' : conn.apiStatus}
                  </div>
                </div>
              </div>

              {/* Status Grid */}
              <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-slate-500 text-[11px]">Authentication Status</div>
                  <div className={`font-mono font-medium mt-0.5 ${statusTone(conn.authStatus)}`}>
                    {isTesting ? 'Authenticating' : conn.authStatus}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[11px]">Assigned App Registration</div>
                  <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                    {conn.isPlaceholder ? 'Pending' : renderAppRegLabel(conn)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[11px]">Client ID</div>
                  <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mt-0.5 truncate">
                    {conn.isPlaceholder ? 'Pending' : conn.clientId || 'Not assigned'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[11px]">Server Secret ({conn.secretEnvVar})</div>
                  <div
                    className={`font-mono text-[11px] font-medium mt-0.5 ${
                      conn.isPlaceholder
                        ? 'text-slate-500'
                        : conn.hasClientSecret
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {conn.isPlaceholder
                      ? 'Pending'
                      : conn.hasClientSecret
                        ? 'Configured (Server)'
                        : 'Missing in Server Secrets'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-slate-500 text-[11px]">
                    {conn.protocol === 'odata' ? 'OData Base URL' : 'REST API Base URL'}
                  </div>
                  <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mt-0.5 break-all">
                    {conn.isPlaceholder ? 'Pending' : conn.baseUrl || 'Not configured'}
                  </div>
                </div>
                {conn.protocol === 'rest' && !conn.isPlaceholder && (
                  <div className="col-span-2">
                    <div className="text-slate-500 text-[11px]">Confirmed REST GET Test Path</div>
                    <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mt-0.5">
                      {conn.restTestPath || 'Not configured (required before marking API Connected)'}
                    </div>
                  </div>
                )}
                <div>
                  <div className="text-slate-500 text-[11px]">Last Successful Test</div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {conn.lastSuccessAt ? formatGstDateTime(conn.lastSuccessAt) : 'None yet'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[11px]">Isolated Token Cache</div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {conn.isPlaceholder
                      ? 'Disabled'
                      : conn.tokenCached && conn.tokenExpiresAt
                        ? `Active (exp ${formatGstDateTime(conn.tokenExpiresAt)})`
                        : 'No active token'}
                  </div>
                </div>
              </div>

              {/* Missing fields or last error */}
              {!conn.isPlaceholder && conn.missingFields.length > 0 && (
                <div className="p-2.5 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 rounded text-[11px] text-amber-900 dark:text-amber-300 space-y-0.5">
                  <div className="font-semibold">Missing Configuration:</div>
                  {conn.missingFields.map((m) => (
                    <div key={m} className="font-mono">
                      • {m}
                    </div>
                  ))}
                </div>
              )}

              {conn.lastError && !conn.isPlaceholder && (
                <div className="p-2.5 bg-red-50/70 dark:bg-red-950/20 border border-red-200 dark:border-red-900/60 rounded text-[11px] text-red-800 dark:text-red-300 break-words">
                  <span className="font-semibold">Last Error: </span>
                  <span className="font-mono">{conn.lastError}</span>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={conn.isPlaceholder || !canEdit}
                  onClick={() => openConfigure(conn)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>Configure</span>
                </button>
                <button
                  type="button"
                  disabled={conn.isPlaceholder || !conn.enabled || !canEdit || isTesting}
                  onClick={() => void runTest(conn)}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{isTesting ? 'Testing…' : 'Test Connection'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void openLogs(conn)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>View Logs</span>
                </button>
                {conn.id === 'odata_preview' && !conn.isPlaceholder && (
                  <button
                    type="button"
                    disabled={discoverBusy || !conn.hasClientSecret}
                    onClick={() => void handleDiscoverEntitySets()}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>{discoverBusy ? 'Discovering…' : 'Discover EntitySets ($metadata)'}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Discovered EntitySets error notice (if any) */}
      {discoverError && (
        <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-md text-xs text-amber-900 dark:text-amber-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="font-mono break-words">{discoverError}</span>
        </div>
      )}

      {/* Read-only EntitySet chips for auditors/non-edit roles */}
      {!canEdit && discoveredSets.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Discovered OData Preview EntitySets ({discoveredSets.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {discoveredSets.map((es) => (
              <span
                key={es}
                className="px-2 py-1 text-[11px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
              >
                {es}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible Read-Only OData Preview Query Tester (when Connected or EntitySets discovered) */}
      {(odataPreview?.apiStatus === 'Connected' || discoveredSets.length > 0) && canEdit && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <button
            type="button"
            onClick={() => setQueryOpen((o) => !o)}
            className="w-full flex items-center justify-between text-left"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>Read-Only OData Preview Query Console</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Supports GET with $filter, $select, $top (max 50), and $skip. Write operations are disabled.
              </p>
            </div>
            {queryOpen ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
          </button>

          {queryOpen && (
            <div className="space-y-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-2.5">
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-100">
                    Full Person / Timekeeper Profile Lookup
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Chains Entity → Timekeeper → TkprDate (+ Title) → Site → Address (email) in one read-only lookup.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={profileQuery}
                    onChange={(e) => setProfileQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && profileQuery.trim() && !profileBusy) {
                        void runFullProfileLookup();
                      }
                    }}
                    placeholder="Name, EntIndex, or Tkpr # (e.g. Chadi Hourani, 0009, 17)"
                    className="flex-1 min-w-[240px] px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                  <button
                    type="button"
                    disabled={!profileQuery.trim() || profileBusy}
                    onClick={() => void runFullProfileLookup()}
                    className="px-3.5 py-1.5 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-50"
                  >
                    {profileBusy ? 'Fetching Profile…' : 'Fetch Full Profile'}
                  </button>
                </div>
                {profileResult && (
                  <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {profileResult.error && (
                      <div className="text-red-700 dark:text-red-400 font-mono text-[11px]">{profileResult.error}</div>
                    )}
                    {profileResult.summary && (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Display Name</div>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{profileResult.summary.displayName ?? '—'}</div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Email (Address)</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100 break-all">{profileResult.summary.email ?? '—'}</div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Title (raw / resolved)</div>
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {profileResult.summary.resolvedTitle ?? '—'}
                            {profileResult.summary.rawTitle &&
                              profileResult.summary.rawTitle !== profileResult.summary.resolvedTitle && (
                                <span className="ml-1 font-mono font-normal text-slate-500">({profileResult.summary.rawTitle})</span>
                              )}
                          </div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Office / Department</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {profileResult.summary.office ?? '—'} · {profileResult.summary.department ?? profileResult.summary.practiceGroup ?? '—'}
                          </div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">EntIndex / EntityType</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {profileResult.summary.entIndex ?? '—'} · {profileResult.summary.entityType ?? '—'}
                          </div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">TkprIndex / Number</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {profileResult.summary.tkprIndex ?? '—'} · {profileResult.summary.timekeeperNumber ?? profileResult.summary.loadNumber ?? '—'}
                          </div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Section / Practice</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {profileResult.summary.section ?? '—'} · {profileResult.summary.practiceGroup ?? '—'}
                          </div>
                        </div>
                        <div className="p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                          <div className="text-slate-400">Timekeeper Status</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">{profileResult.summary.status ?? '—'}</div>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-1.5 font-mono text-[10px] text-slate-500">
                        {profileResult.steps.map((st, idx) => (
                          <span
                            key={`${st.entitySet}-${idx}`}
                            className={`px-1.5 py-0.5 rounded border ${
                              st.status >= 200 && st.status < 300
                                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {st.entitySet}: HTTP {st.status} ({st.rows} row{st.rows === 1 ? '' : 's'})
                          </span>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(JSON.stringify(profileResult, null, 2));
                          setProfileCopied(true);
                          window.setTimeout(() => setProfileCopied(false), 2000);
                        }}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                      >
                        {profileCopied ? 'Copied JSON' : 'Copy Full JSON'}
                      </button>
                    </div>
                    <pre className="text-[11px] font-mono overflow-x-auto max-h-72 whitespace-pre-wrap break-words p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300">
                      {JSON.stringify(profileResult, null, 2)}
                    </pre>
                  </div>
                )}
              </div>

              {discoveredSets.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-500">
                    Discovered EntitySets ({discoveredSets.length}
                    {discoverMeta?.urlUsed ? ` · ${discoverMeta.urlUsed}` : ''}) — click to populate:
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                    {discoveredSets.map((es) => (
                      <button
                        key={es}
                        type="button"
                        onClick={() => setQEntitySet(es)}
                        className={`px-2 py-1 text-[11px] font-mono border rounded transition-colors ${
                          qEntitySet === es
                            ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-[#1E3A5F]'
                        }`}
                      >
                        {es}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  type="text"
                  value={qEntitySet}
                  onChange={(e) => setQEntitySet(e.target.value)}
                  placeholder="EntitySet name"
                  className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
                <input
                  type="text"
                  value={qSelect}
                  onChange={(e) => setQSelect(e.target.value)}
                  placeholder="$select fields (optional)"
                  className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
                <input
                  type="text"
                  value={qFilter}
                  onChange={(e) => setQFilter(e.target.value)}
                  placeholder="$filter expression (optional)"
                  className="md:col-span-2 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <span>$top</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={qTop}
                    onChange={(e) => setQTop(Number(e.target.value))}
                    className="w-16 px-2 py-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <span>$skip</span>
                  <input
                    type="number"
                    min={0}
                    value={qSkip}
                    onChange={(e) => setQSkip(Number(e.target.value))}
                    className="w-20 px-2 py-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </label>
                <button
                  type="button"
                  disabled={!qEntitySet.trim() || qBusy}
                  onClick={() => void runODataQuery()}
                  className="px-3.5 py-1.5 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-50"
                >
                  {qBusy ? 'Running GET…' : 'Execute Read-Only GET'}
                </button>
              </div>
              {qResult && (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-1.5">
                  <div className="font-mono font-medium">
                    HTTP {qResult.status} — {qResult.diagnostic}
                  </div>
                  {qResult.error && (
                    <div className="text-red-700 dark:text-red-400 font-mono text-[11px]">{qResult.error}</div>
                  )}
                  {qResult.data !== undefined && (
                    <pre className="text-[11px] font-mono overflow-x-auto max-h-64 whitespace-pre-wrap break-words text-slate-700 dark:text-slate-300">
                      {typeof qResult.data === 'string' ? qResult.data : JSON.stringify(qResult.data, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Configure Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Configure {editing.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  OAuth 2.0 Client Credentials · Read-only · Environment: {editing.environment.toUpperCase()}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} aria-label="Close">
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1">
              <div className="font-semibold text-slate-700 dark:text-slate-200">
                Server-Side Client Secret Required (No Browser Input)
              </div>
              <div className="text-slate-600 dark:text-slate-400">
                Set <span className="font-mono font-semibold">{editing.secretEnvVar}</span> in AI Studio / server environment secrets. Status:{' '}
                <span className={`font-mono font-semibold ${editing.hasClientSecret ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                  {editing.hasClientSecret ? 'Configured' : 'Missing'}
                </span>
              </div>
            </div>

            {formError && (
              <div className="p-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded text-xs text-red-700 dark:text-red-300">
                {formError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">Assign Application Registration</label>
                  <select
                    value={formAssigned}
                    onChange={(e) =>
                      handleAppRegSelect(e.target.value as 'unassigned' | 'app_reg_1' | 'app_reg_2' | 'custom')
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  >
                    <option value="unassigned">Unassigned</option>
                    {overview?.appRegistrations.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label} ({a.clientId.slice(0, 8)}…)
                      </option>
                    ))}
                    <option value="custom">Custom Client ID</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Application (Client) ID (not Object ID)
                  </label>
                  <input
                    type="text"
                    value={formClientId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFormClientId(next);
                      const trimmed = next.trim().toLowerCase();
                      const match = overview?.appRegistrations.find((a) => a.clientId.toLowerCase() === trimmed);
                      if (match) {
                        setFormAssigned(match.id);
                      } else if (trimmed) {
                        setFormAssigned('custom');
                      } else {
                        setFormAssigned('unassigned');
                      }
                    }}
                    placeholder="Select registration or paste Client ID GUID"
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">Tenant ID</label>
                  <input
                    type="text"
                    value={formTenantId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFormTenantId(next);
                      const trimmed = next.trim();
                      if (
                        trimmed &&
                        /^https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0\/token$/i.test(formTokenUrl.trim())
                      ) {
                        setFormTokenUrl(`https://login.microsoftonline.com/${trimmed}/oauth2/v2.0/token`);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">Instance ID</label>
                  <input
                    type="text"
                    value={formInstanceId}
                    onChange={(e) => setFormInstanceId(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1">OAuth 2.0 Token URL</label>
                <input
                  type="url"
                  value={formTokenUrl}
                  onChange={(e) => setFormTokenUrl(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">API Resource / Audience</label>
                  <input
                    type="text"
                    value={formAudience}
                    onChange={(e) => setFormAudience(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">OAuth Scope</label>
                  <input
                    type="text"
                    value={formScope}
                    onChange={(e) => setFormScope(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block text-slate-600 dark:text-slate-300">
                    {editing.protocol === 'odata' ? 'OData Base URL' : 'REST API Base URL'}
                  </label>
                  {editing.protocol === 'rest' && !editing.isPlaceholder && (
                    <button
                      type="button"
                      onClick={applyAdminConfigPreset}
                      className="text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline"
                    >
                      Use Admin /Config preset
                    </button>
                  )}
                </div>
                <input
                  type="url"
                  value={formBaseUrl}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
                {editing.protocol === 'rest' && !editing.isPlaceholder && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Preset sets Base URL to <span className="font-mono">&lt;ODataBase&gt;/admin/v1</span> and GET test path to{' '}
                    <span className="font-mono">/Config?ClientID=&lt;ClientID&gt;</span>. Review before clicking Save Configuration.
                  </p>
                )}
              </div>

              {editing.protocol === 'rest' && (
                <>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Integration API URL (optional reference)
                    </label>
                    <input
                      type="url"
                      value={formIntegrationUrl}
                      onChange={(e) => setFormIntegrationUrl(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Confirmed Documented REST GET Test Path
                    </label>
                    <input
                      type="text"
                      value={formRestTestPath}
                      onChange={(e) => setFormRestTestPath(e.target.value)}
                      placeholder="Enter only a documented Elite 3E GET endpoint path (leave blank until confirmed)"
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1">Connection Timeout (ms)</label>
                <input
                  type="number"
                  min={3000}
                  max={60000}
                  step={1000}
                  value={formTimeoutMs}
                  onChange={(e) => setFormTimeoutMs(Number(e.target.value))}
                  className="w-40 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-3.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveConfig()}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save Configuration'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diagnostics & Logs Modal */}
      {logsConn && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Diagnostics & Redacted Logs — {logsConn.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  All client secrets, bearer tokens, and JWT values are automatically scrubbed before display or storage.
                </p>
              </div>
              <button type="button" onClick={() => setLogsConn(null)} aria-label="Close">
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            {/* 5-Stage Diagnostic Breakdown */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Latest Connection Test Stages
              </h4>
              {logsConn.lastStages.length === 0 ? (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs text-slate-500">
                  {logsConn.isPlaceholder
                    ? 'Production placeholder is disabled — no authentication or API calls have been attempted.'
                    : 'No connection test has been run yet.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {logsConn.lastStages.map((st, idx) => (
                    <div
                      key={`${st.stage}-${idx}`}
                      className={`p-3 rounded border text-xs ${
                        st.ok
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/60'
                          : 'bg-red-50/50 dark:bg-red-950/20 border-red-200 dark:border-red-900/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          {st.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          )}
                          <span>{STAGE_LABELS[st.stage] ?? st.stage}</span>
                        </div>
                        {st.httpStatus !== undefined && (
                          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            HTTP {st.httpStatus}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-700 dark:text-slate-300 mt-1">{st.summary}</div>
                      {st.detail && (
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                          {st.detail}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Redacted Event History */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Chronological Activity Log
              </h4>
              {logsLoading ? (
                <div className="text-xs text-slate-500">Loading logs…</div>
              ) : logs.length === 0 ? (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs text-slate-500">
                  No log entries recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded max-h-72 overflow-y-auto text-xs">
                  {logs.map((l) => (
                    <div key={l.id} className="p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                        <span className={l.ok ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-red-700 dark:text-red-400 font-semibold'}>
                          {l.action.toUpperCase()} · {l.stage}
                          {l.httpStatus !== undefined ? ` · HTTP ${l.httpStatus}` : ''}
                          {l.durationMs !== undefined ? ` · ${l.durationMs}ms` : ''}
                        </span>
                        <span className="text-slate-500">{formatGstDateTime(l.timestamp)}</span>
                      </div>
                      <div className="text-slate-700 dark:text-slate-300 break-words font-mono text-[11px]">
                        {l.message}
                      </div>
                      <div className="text-[10px] text-slate-400">Actor: {l.actor}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
