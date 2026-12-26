import { CheckCircle2, FileSearch, Play, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';

interface BridgerWsdlResult {
  ok: boolean;
  environment: string;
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

interface BridgerStoredSearchResult {
  ok: boolean;
  position: number;
  numberToReturn: number;
  fullNameFilter?: string;
  totalNumRecords: number;
  recordIds: string[];
  rateLimit?: { limit: number | null; remaining: number | null; reset: string | null };
  checkedAtUtc: string;
  error?: string;
}

interface BridgerAlertSummary {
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
  auditHistory: Array<{ action?: string; date?: string; user?: string; description?: string }>;
}

interface BridgerValidationReport {
  environment: string;
  executedAtUtc: string;
  readyForTest10SignOff: boolean;
  cases: Array<{
    testId: string;
    label: string;
    status: 'pass' | 'fail' | 'warn' | 'blocked';
    detail: string;
  }>;
  rateLimit: { limit: number | null; remaining: number | null; reset: string | null };
}

interface BridgerRunMeta {
  id: string;
  correlationId: string;
  environment: string;
  operation: string;
  requestId?: string;
  searchName?: string;
  writeResultsToDb: boolean;
  recordsProcessed: number;
  matchCount: number;
  resultIds: string[];
  ok: boolean;
  errorCode?: string;
  createdBy: string;
  createdAt: string;
}

interface BridgerControlsPanelProps {
  data: BootstrapPayload;
  onRefresh: () => void;
  canManage: boolean;
}

export function BridgerControlsPanel({ data, onRefresh, canManage }: BridgerControlsPanelProps) {
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Saved controls (persisted server-side)
  const [writeDefault, setWriteDefault] = useState(Boolean(data.bridgerConfig.writeResultsToDatabaseDefault));
  const [testProfile, setTestProfile] = useState('');
  const [prodProfile, setProdProfile] = useState('');
  const [savingControls, setSavingControls] = useState(false);
  const [recentRuns, setRecentRuns] = useState<BridgerRunMeta[]>([]);

  // Test 01/02 WSDL check
  const [wsdlBusy, setWsdlBusy] = useState(false);
  const [wsdlResult, setWsdlResult] = useState<BridgerWsdlResult | null>(null);

  // Test 07A/07B Stored results search
  const [srName, setSrName] = useState('');
  const [srPosition, setSrPosition] = useState(0);
  const [srCount, setSrCount] = useState(10);
  const [srBusy, setSrBusy] = useState(false);
  const [srResult, setSrResult] = useState<BridgerStoredSearchResult | null>(null);

  // Test 07C/08 Alert details read-only lookup
  const [alertIdsInput, setAlertIdsInput] = useState('');
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertResult, setAlertResult] = useState<{
    ok: boolean;
    notFound: boolean;
    records: BridgerAlertSummary[];
    error?: string;
    checkedAtUtc: string;
  } | null>(null);

  // Tests 01–09G validation suite
  const [valBusy, setValBusy] = useState(false);
  const [valReport, setValReport] = useState<BridgerValidationReport | null>(null);

  useEffect(() => {
    setWriteDefault(Boolean(data.bridgerConfig.writeResultsToDatabaseDefault));
  }, [data.bridgerConfig.writeResultsToDatabaseDefault]);

  useEffect(() => {
    let active = true;
    apiRequest<{
      settings: {
        bridgerWriteResultsDefault: boolean;
        bridgerTestSearchNameOverride: string;
        bridgerProdSearchNameOverride: string;
      };
      recentRuns: BridgerRunMeta[];
    }>('/api/integrations/settings', data.activeUser.id)
      .then((res) => {
        if (!active) return;
        setWriteDefault(Boolean(res.settings.bridgerWriteResultsDefault));
        setTestProfile(res.settings.bridgerTestSearchNameOverride || '');
        setProdProfile(res.settings.bridgerProdSearchNameOverride || '');
        setRecentRuns(res.recentRuns || []);
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [data.activeUser.id, data.bridgerConfig.environment, data.bridgerConfig.settingsPersistedAt]);

  async function saveControls() {
    setSavingControls(true);
    setNotice(null);
    try {
      await apiRequest('/api/integrations/bridger/settings', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          writeResultsToDatabaseDefault: writeDefault,
          testSearchNameOverride: testProfile.trim(),
          prodSearchNameOverride: prodProfile.trim(),
        }),
      });
      setNotice({ type: 'success', msg: 'Bridger API controls saved persistently (survives refresh & restart).' });
      onRefresh();
    } catch (err) {
      setNotice({ type: 'error', msg: (err as Error).message });
    } finally {
      setSavingControls(false);
    }
  }

  async function ackRotation() {
    setNotice(null);
    try {
      await apiRequest('/api/integrations/bridger/ack-password-rotation', data.activeUser.id, {
        method: 'POST',
      });
      setNotice({ type: 'success', msg: 'Preview password rotation recorded for Test 10 readiness.' });
      onRefresh();
    } catch (err) {
      setNotice({ type: 'error', msg: (err as Error).message });
    }
  }

  async function runWsdlCheck() {
    setWsdlBusy(true);
    setNotice(null);
    try {
      const res = await apiRequest<BridgerWsdlResult>('/api/integrations/bridger/wsdl', data.activeUser.id);
      setWsdlResult(res);
      setNotice({
        type: res.ok ? 'success' : 'error',
        msg: res.ok
          ? `WSDL OK (${res.byteSize} bytes · x-xg5-version=${res.xg5Version ?? 'n/a'}).`
          : res.error || 'WSDL check failed.',
      });
      onRefresh();
    } catch (err) {
      const msg = (err as Error).message;
      setWsdlResult({
        ok: false,
        environment: data.bridgerConfig.environment,
        url: '',
        httpStatus: null,
        byteSize: 0,
        interfacesFound: [],
        interfacesMissing: [],
        checkedAtUtc: new Date().toISOString(),
        error: msg,
      });
      setNotice({ type: 'error', msg });
    } finally {
      setWsdlBusy(false);
    }
  }

  async function runStoredSearch() {
    setSrBusy(true);
    setNotice(null);
    try {
      const res = await apiRequest<BridgerStoredSearchResult>(
        '/api/integrations/bridger/stored-results',
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: srName.trim() || undefined,
            position: srPosition,
            numberToReturn: srCount,
          }),
        }
      );
      setSrResult(res);
      if (res.recordIds.length > 0 && !alertIdsInput.trim()) {
        setAlertIdsInput(res.recordIds.slice(0, 5).join(', '));
      }
      onRefresh();
    } catch (err) {
      setSrResult({
        ok: false,
        position: srPosition,
        numberToReturn: srCount,
        totalNumRecords: 0,
        recordIds: [],
        checkedAtUtc: new Date().toISOString(),
        error: (err as Error).message,
      });
    } finally {
      setSrBusy(false);
    }
  }

  async function fetchAlertDetails(overrideIds?: string[]) {
    const ids =
      overrideIds && overrideIds.length > 0
        ? overrideIds
        : alertIdsInput
            .split(/[,\s]+/)
            .map((x) => x.trim())
            .filter(Boolean);
    if (ids.length === 0) return;
    setAlertBusy(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        notFound: boolean;
        records: BridgerAlertSummary[];
        error?: string;
        checkedAtUtc: string;
      }>('/api/integrations/bridger/alert-details', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ resultIds: ids }),
      });
      setAlertResult(res);
      onRefresh();
    } catch (err) {
      setAlertResult({
        ok: false,
        notFound: false,
        records: [],
        error: (err as Error).message,
        checkedAtUtc: new Date().toISOString(),
      });
    } finally {
      setAlertBusy(false);
    }
  }

  async function runValidationSuite() {
    setValBusy(true);
    setNotice(null);
    try {
      const report = await apiRequest<BridgerValidationReport>(
        '/api/integrations/bridger/run-validation',
        data.activeUser.id,
        { method: 'POST' }
      );
      setValReport(report);
      const passed = report.cases.filter((c) => c.status === 'pass').length;
      setNotice({
        type: 'success',
        msg: `Bridger validation suite completed: ${passed}/${report.cases.length} passed.`,
      });
      onRefresh();
    } catch (err) {
      setNotice({ type: 'error', msg: (err as Error).message });
    } finally {
      setValBusy(false);
    }
  }

  const rl = data.bridgerConfig.rateLimit;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#1E3A5F]" />
            <span>
              Bridger Insight XG 12.1 API Controls &amp; IResults Inspector (
              {data.bridgerConfig.environment === 'test' ? 'TEST / STAGING' : 'PRODUCTION'})
            </span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Persisted settings, WSDL contract verification (Tests 01–02), read-only stored results &amp; alert inspection (Tests 07A–08), rate-limit telemetry (Test 09G), and Test 10 readiness gate.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={runWsdlCheck}
            disabled={wsdlBusy}
            className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${wsdlBusy ? 'animate-spin' : ''}`} />
            <span>Check WSDL (01/02)</span>
          </button>
          <button
            type="button"
            onClick={runValidationSuite}
            disabled={valBusy}
            className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162d4b] disabled:opacity-50 flex items-center gap-1.5"
          >
            <Play className={`w-3.5 h-3.5 ${valBusy ? 'animate-spin' : ''}`} />
            <span>{valBusy ? 'Running...' : 'Run Tests 01–09G'}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`px-3 py-2 rounded text-xs border ${
            notice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {notice.msg}
        </div>
      )}

      {/* Telemetry Strip (Test 09G + Test 10 rotation status) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
        <div>
          <div className="text-slate-500">Rate Limit (09G)</div>
          <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
            {rl && (rl.limit !== null || rl.remaining !== null)
              ? `${rl.remaining ?? '?'} / ${rl.limit ?? '?'} (reset ${rl.reset ?? '?'})`
              : 'Not observed yet'}
          </div>
        </div>
        <div>
          <div className="text-slate-500">XG5 Server Version (01)</div>
          <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
            {rl?.xg5Version || wsdlResult?.xg5Version || 'Not checked'}
          </div>
        </div>
        <div>
          <div className="text-slate-500">WriteDB Default</div>
          <div
            className={`mt-0.5 font-mono font-semibold ${
              writeDefault ? 'text-amber-600' : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {writeDefault ? 'ON (Opt-in active)' : 'OFF (Read-only safe)'}
          </div>
        </div>
        <div>
          <div className="text-slate-500">Preview Password Rotation (10)</div>
          <div className="mt-0.5 flex items-center gap-2">
            {data.bridgerConfig.previewPasswordRotatedAt ? (
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Ack&apos;d
              </span>
            ) : (
              <>
                <span className="font-mono font-semibold text-amber-600">Pending</span>
                {canManage && (
                  <button
                    type="button"
                    onClick={ackRotation}
                    className="px-2 py-0.5 text-[11px] border border-amber-300 dark:border-amber-800 rounded text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                  >
                    Mark Rotated
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Persisted Controls (per-env profile + WriteResultsToDatabase default) */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          Persisted Bridger Controls (Stored in PostgreSQL + Encrypted Fallback)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">
              Test / Staging Profile Override
            </label>
            <input
              type="text"
              value={testProfile}
              onChange={(e) => setTestProfile(e.target.value)}
              disabled={!canManage}
              placeholder="List Screening (default)"
              className="w-full px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">
              Production Profile Override
            </label>
            <input
              type="text"
              value={prodProfile}
              onChange={(e) => setProdProfile(e.target.value)}
              disabled={!canManage}
              placeholder="Uses BRIDGER_SEARCH_NAME_V2"
              className="w-full px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-60"
            />
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={writeDefault}
                disabled={!canManage}
                onChange={(e) => setWriteDefault(e.target.checked)}
                className="rounded border-slate-300"
              />
              Default WriteResultsToDatabase = true
            </label>
            {canManage && (
              <button
                type="button"
                onClick={saveControls}
                disabled={savingControls}
                className="w-fit px-3 py-1.5 bg-[#1E3A5F] text-white rounded text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingControls ? 'Saving...' : 'Save Controls'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* WSDL result */}
      {wsdlResult && (
        <div
          className={`p-3 rounded border text-xs space-y-1 ${
            wsdlResult.ok
              ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900'
              : 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900'
          }`}
        >
          <div className="font-semibold">
            Tests 01 &amp; 02 WSDL Check: {wsdlResult.ok ? 'PASS' : 'ISSUE'} · HTTP{' '}
            {wsdlResult.httpStatus ?? 'ERR'} · {wsdlResult.byteSize} bytes
            {wsdlResult.xg5Version ? ` · x-xg5-version: ${wsdlResult.xg5Version}` : ''}
          </div>
          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
            Interfaces found: {wsdlResult.interfacesFound.join(', ') || 'None'}
            {wsdlResult.interfacesMissing.length > 0
              ? ` · Missing: ${wsdlResult.interfacesMissing.join(', ')}`
              : ''}
          </div>
          {wsdlResult.error && <div className="text-red-700 dark:text-red-400">{wsdlResult.error}</div>}
        </div>
      )}

      {/* Validation Suite results */}
      {valReport && (
        <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
            <span>
              Validation Run ({valReport.environment.toUpperCase()}) ·{' '}
              {formatGstDateTime(valReport.executedAtUtc)}
            </span>
            <span
              className={`font-mono ${
                valReport.readyForTest10SignOff
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-600'
              }`}
            >
              Test 10 Ready: {valReport.readyForTest10SignOff ? 'YES' : 'PENDING'}
            </span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {valReport.cases.map((c) => (
              <div key={c.testId} className="py-1.5 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold mr-2">{c.testId}</span>
                  <span>{c.label}</span>
                  <div className="text-[11px] text-slate-500">{c.detail}</div>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold uppercase ${
                    c.status === 'pass'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : c.status === 'fail'
                        ? 'text-red-600'
                        : 'text-amber-600'
                  }`}
                >
                  {c.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tests 07A/07B: Stored Results Search (IResults/SearchResultRecords) */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
        <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
          <FileSearch className="w-3.5 h-3.5" />
          <span>Stored Results Lookup (Tests 07A / 07B — IResults/SearchResultRecords)</span>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-[11px] text-slate-500 mb-1">FullName filter (optional)</label>
            <input
              type="text"
              value={srName}
              onChange={(e) => setSrName(e.target.value)}
              placeholder="Leave blank for unfiltered Test 07B lookup..."
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
          </div>
          <div className="w-24">
            <label className="block text-[11px] text-slate-500 mb-1">position</label>
            <input
              type="number"
              min={0}
              value={srPosition}
              onChange={(e) => setSrPosition(Math.max(0, Number(e.target.value) || 0))}
              className="w-full px-2 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
          </div>
          <div className="w-24">
            <label className="block text-[11px] text-slate-500 mb-1">take (1–100)</label>
            <input
              type="number"
              min={1}
              max={100}
              value={srCount}
              onChange={(e) => setSrCount(Math.min(100, Math.max(1, Number(e.target.value) || 10)))}
              className="w-full px-2 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
          </div>
          <button
            type="button"
            onClick={runStoredSearch}
            disabled={srBusy}
            className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-50"
          >
            {srBusy ? 'Searching...' : 'Search Stored'}
          </button>
        </div>
        {srResult && (
          <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-1.5">
            {srResult.ok ? (
              <>
                <div className="font-mono text-[11px]">
                  TotalNumRecords: <strong>{srResult.totalNumRecords}</strong> · Returned IDs:{' '}
                  {srResult.recordIds.length > 0 ? srResult.recordIds.join(', ') : 'None'}
                </div>
                {srResult.recordIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const ids = srResult.recordIds.slice(0, 10);
                      setAlertIdsInput(ids.join(', '));
                      void fetchAlertDetails(ids);
                    }}
                    className="text-[11px] text-[#1E3A5F] dark:text-sky-400 underline"
                  >
                    Inspect alert details for returned ResultID(s) (Test 08 read-only)
                  </button>
                )}
              </>
            ) : (
              <div className="text-red-600 dark:text-red-400">{srResult.error}</div>
            )}
          </div>
        )}
      </div>

      {/* Tests 07C / 08 / 09C: Alert Details Read-Only Inspector */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
        <div className="font-semibold text-slate-800 dark:text-slate-200">
          Read-Only Alert Details (Tests 07C / 08 / 09C — IResults/GetResultRecords)
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={alertIdsInput}
            onChange={(e) => setAlertIdsInput(e.target.value)}
            placeholder="Comma-separated numeric ResultIDs (e.g. 5341367579)..."
            className="flex-1 min-w-[240px] px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          />
          <button
            type="button"
            onClick={() => void fetchAlertDetails()}
            disabled={alertBusy || !alertIdsInput.trim()}
            className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 font-medium disabled:opacity-50"
          >
            {alertBusy ? 'Loading...' : 'Inspect Metadata'}
          </button>
        </div>
        {alertResult && (
          <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2">
            {!alertResult.ok && <div className="text-red-600 dark:text-red-400">{alertResult.error}</div>}
            {alertResult.ok && alertResult.notFound && (
              <div className="text-amber-700 dark:text-amber-400">
                No stored record matched (Test 09C empty response). Empty lookup is never treated as clearance.
              </div>
            )}
            {alertResult.ok && alertResult.records.length > 0 && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {alertResult.records.map((rec) => (
                  <div key={rec.resultId} className="py-2 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold">
                        ResultID {rec.resultId}
                        {rec.runId ? ` · RunID ${rec.runId}` : ''}
                      </span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        State: {rec.alertState || 'n/a'} · Assigned: {rec.assignedTo || 'Unassigned'} · Locked:{' '}
                        {String(rec.lockedAlert)}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {rec.subjectName || 'Subject n/a'} ({rec.entityType || 'n/a'}) · Profile:{' '}
                      {rec.predefinedSearchName || 'n/a'} · Matches: {rec.matchCount}
                      {rec.scoreMin !== null ? ` (score ${rec.scoreMin}–${rec.scoreMax})` : ''} · TrueMatch:{' '}
                      {rec.trueMatchCount} · FalsePos: {rec.falsePositiveCount}
                    </div>
                    {rec.auditHistory.length > 0 && (
                      <div className="text-[11px] text-slate-500 font-mono">
                        History: {rec.auditHistory.slice(0, 4).map((h) => `${h.action || 'Event'}${h.user ? ` (${h.user})` : ''}`).join(' → ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Recent App Screening Runs (metadata only) */}
      {recentRuns.length > 0 && (
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
          <div className="font-semibold text-slate-800 dark:text-slate-200">
            Recent Recorded Screening Runs ({recentRuns.length})
          </div>
          <div className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 text-[11px]">
            {recentRuns.slice(0, 12).map((run) => (
              <div key={run.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold mr-2">{run.environment.toUpperCase()}</span>
                  <span>{run.operation}</span>
                  <span className="text-slate-500 ml-2">by {run.createdBy}</span>
                </div>
                <div className="font-mono text-slate-500">
                  {run.ok ? `${run.matchCount} match(es)` : `ERR:${run.errorCode || 'fail'}`} · WriteDB=
                  {String(run.writeResultsToDb)} · {formatGstDateTime(run.createdAt)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
