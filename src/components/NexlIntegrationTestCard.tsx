import { Network, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';

interface NexlDiagnosticProbe {
  probeId: string;
  label: string;
  ok: boolean;
  httpStatus: number;
  requestId: string | null;
  timestampUtc: string;
  sampleCount: number | null;
  totalEntries: number | null;
  errorMessage: string | null;
  testedInput?: string | null;
}

interface NexlStatusResponse {
  config: {
    configured: boolean;
    baseUrl: string;
    hasApiKey: boolean;
    hostAllowed: boolean;
    regionNote: string;
  };
  syncStatus: {
    running: boolean;
    activeCollection: string | null;
  };
  whoKnows: {
    status: 'blocked' | 'available' | 'error';
    relationshipPartnersStatus?: 'unknown' | 'available' | 'error';
    lastCheckedAt: string | null;
    lastHttpStatus: number | null;
    lastRequestId: string | null;
    lastError: string | null;
    diagnostics?: NexlDiagnosticProbe[];
  };
  counts: Record<string, number>;
  permissions: {
    canRunSync: boolean;
  };
}

interface NexlConnTestResponse {
  ok: boolean;
  httpStatus: number;
  requestId: string | null;
  executionTimeSec: number | null;
  timestampUtc: string;
  errorMessage?: string;
}

export function NexlIntegrationTestCard({ activeUserId }: { activeUserId: string }) {
  const [status, setStatus] = useState<NexlStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [connBusy, setConnBusy] = useState(false);
  const [connResult, setConnResult] = useState<NexlConnTestResponse | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeEmail, setProbeEmail] = useState('');
  const [probeResult, setProbeResult] = useState<NexlStatusResponse['whoKnows'] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setAccessError(null);
    try {
      const res = await apiRequest<NexlStatusResponse>('/api/nexl/status', activeUserId);
      setStatus(res);
      setProbeResult(res.whoKnows);
    } catch (err) {
      setAccessError((err as Error).message || 'Could not load NEXL status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [activeUserId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleTestConnection = async () => {
    setConnBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<NexlConnTestResponse>('/api/nexl/test-connection', activeUserId, {
        method: 'POST',
      });
      setConnResult(res);
      void loadStatus();
    } catch (err) {
      setErrorMsg((err as Error).message || 'NEXL connection test failed.');
    } finally {
      setConnBusy(false);
    }
  };

  const handleRunWhoKnowsProbes = async () => {
    setProbeBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<NexlStatusResponse['whoKnows']>('/api/nexl/who-knows/probe', activeUserId, {
        method: 'POST',
        body: JSON.stringify(probeEmail.trim() ? { contactEmail: probeEmail.trim() } : {}),
      });
      setProbeResult(res);
      void loadStatus();
    } catch (err) {
      setErrorMsg((err as Error).message || 'NEXL relationship probe failed.');
    } finally {
      setProbeBusy(false);
    }
  };

  let endpointHost = 'eu.nexl.cloud';
  if (status?.config.baseUrl) {
    try {
      endpointHost = new URL(status.config.baseUrl).hostname;
    } catch {
      endpointHost = status.config.baseUrl;
    }
  }

  const totalSyncedRows = status
    ? (status.counts.companies ?? 0) +
      (status.counts.contacts ?? 0) +
      (status.counts.opportunities ?? 0) +
      (status.counts.projects ?? 0) +
      (status.counts.activities ?? 0) +
      (status.counts.meetings ?? 0)
    : 0;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              NEXL CRM &amp; BD Intelligence (GraphQL · Read-Only)
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Validates live read-only GraphQL connectivity, <span className="font-mono">whoKnows</span> (with required{' '}
            <span className="font-mono">connectionCategory</span>), and <span className="font-mono">companyRelationshipPartners</span>.
            All credentials remain server-side in Secrets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loadingStatus || connBusy || probeBusy}
            onClick={() => void loadStatus()}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={connBusy || !status?.permissions.canRunSync || !status?.config.configured}
            onClick={() => void handleTestConnection()}
            className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${connBusy ? 'animate-spin' : ''}`} />
            <span>{connBusy ? 'Testing…' : 'Test Connection'}</span>
          </button>
        </div>
      </div>

      {accessError ? (
        <div className="p-3 rounded border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
          {accessError}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
            <div>
              <div className="text-slate-500">Active Mode</div>
              <div
                className={`mt-0.5 font-mono font-semibold ${
                  status?.config.configured
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {loadingStatus ? 'LOADING…' : status?.config.configured ? 'GRAPHQL READY' : 'PENDING CONFIG'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">NEXL Endpoint</div>
              <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                {endpointHost}
              </div>
            </div>
            <div>
              <div className="text-slate-500">API Key Secret</div>
              <div
                className={`mt-0.5 font-mono ${
                  status?.config.hasApiKey ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'
                }`}
              >
                {status?.config.hasApiKey ? 'NEXL_API_KEY Set' : 'Missing (Secrets)'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Stored Rows / Relationships</div>
              <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                {totalSyncedRows.toLocaleString()} ·{' '}
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  {probeResult?.status === 'error' ? 'Error' : 'Ready'}
                </span>
              </div>
            </div>
          </div>

          {status && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-[11px] font-mono">
              {[
                ['Companies', status.counts.companies ?? 0],
                ['Contacts', status.counts.contacts ?? 0],
                ['Opportunities', status.counts.opportunities ?? 0],
                ['Projects', status.counts.projects ?? 0],
                ['Activities', status.counts.activities ?? 0],
                ['Meetings', status.counts.meetings ?? 0],
                ['Rel. Partners', status.counts.relationshipPartners ?? 0],
                ['Who Knows', status.counts.whoKnows ?? 0],
              ].map(([label, count]) => (
                <div
                  key={String(label)}
                  className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                >
                  <div className="text-[10px] text-slate-500">{label}</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {Number(count).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-900 dark:text-red-200">
              {errorMsg}
            </div>
          )}

          {connResult && (
            <div
              className={`p-3 rounded border text-xs space-y-1 ${
                connResult.ok
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                  : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
              }`}
            >
              <div className="font-mono">
                GraphQL: {connResult.ok ? 'OK' : 'Failed'} · HTTP: {connResult.httpStatus || '—'} · Request ID:{' '}
                {connResult.requestId || '—'} · Checked: {formatGstDateTime(connResult.timestampUtc)}
              </div>
              {connResult.errorMessage && (
                <div className="font-mono text-[11px] break-words">{connResult.errorMessage}</div>
              )}
            </div>
          )}

          {/* Relationship Probes (whoKnows + companyRelationshipPartners) */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
                <span>Relationship API Probes (whoKnows &amp; companyRelationshipPartners)</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  value={probeEmail}
                  onChange={(e) => setProbeEmail(e.target.value)}
                  placeholder="Optional sample contact email"
                  className="px-2.5 py-1 text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded w-[210px]"
                />
                <button
                  type="button"
                  disabled={probeBusy || !status?.permissions.canRunSync || !status?.config.configured}
                  onClick={() => void handleRunWhoKnowsProbes()}
                  className="px-2.5 py-1 text-[11px] font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-300 rounded hover:bg-sky-50 dark:hover:bg-sky-950/40 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3 h-3 ${probeBusy ? 'animate-spin' : ''}`} />
                  <span>{probeBusy ? 'Probing…' : 'Run All 3 Probes'}</span>
                </button>
              </div>
            </div>

            {probeResult?.diagnostics && probeResult.diagnostics.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-[11px] border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                      <th className="py-1.5 px-2">Probe</th>
                      <th className="py-1.5 px-2">Result</th>
                      <th className="py-1.5 px-2">HTTP</th>
                      <th className="py-1.5 px-2 text-right">Total</th>
                      <th className="py-1.5 px-2">Details</th>
                      <th className="py-1.5 px-2">Checked (GST)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {probeResult.diagnostics.map((d) => (
                      <tr key={d.probeId}>
                        <td className="py-1.5 px-2 font-medium">
                          {d.label}
                          {d.testedInput && (
                            <span className="ml-1 font-mono text-[10px] text-slate-400">({d.testedInput})</span>
                          )}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-mono uppercase text-[10px] font-semibold ${
                            d.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {d.ok ? 'pass' : 'fail'}
                        </td>
                        <td className="py-1.5 px-2 font-mono">{d.httpStatus || '—'}</td>
                        <td className="py-1.5 px-2 text-right font-mono">
                          {d.totalEntries !== null ? d.totalEntries.toLocaleString() : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-slate-500 max-w-[240px] truncate">
                          {d.errorMessage || (d.sampleCount !== null ? `${d.sampleCount} sample row(s)` : 'OK')}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-[10px] whitespace-nowrap">
                          {formatGstDateTime(d.timestampUtc)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="text-[11px] text-slate-500">
              Excluded per NEXL team: <span className="font-mono">portfolioDetailsColleagues</span> (Portfolio disabled on tenant) and{' '}
              <span className="font-mono">myContacts</span> (returns 0 for integration accounts).
              {status && !status.permissions.canRunSync && (
                <span className="ml-1 text-amber-700 dark:text-amber-400">
                  Live probes require IT Admin, Compliance MLRO, or General Counsel.
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
