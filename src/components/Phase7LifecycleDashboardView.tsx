import { Activity, AlertCircle, CheckCircle2, Play, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import type { AcceptanceTestResult, OcgObligation, PeriodicReviewItem } from '../types/domain';

interface OverviewPayload {
  generatedAt?: string;
  riskDistribution: { Low: number; Medium: number; High: number; Unrated: number };
  jurisdictionHeatmap: Array<{ jurisdiction: string; count: number; highRisk: number }>;
  slaBreachedCount: number;
  openAlertsCount: number;
  expiringKycCount: number;
  dlqCount: number;
  totalJobs: number;
  periodicReviews: PeriodicReviewItem[];
  ocgObligations: OcgObligation[];
}

export function Phase7LifecycleDashboardView({ data, onRefresh }: { data: BootstrapPayload; onRefresh: () => void }) {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [matterActivity, setMatterActivity] = useState<{
    hasData: boolean;
    timecardEntityUsed?: string | null;
    dormantMattersCount: number;
    dormantMattersSample: Array<{ matterNumber?: string; matterIndex?: number; lastWorkDate?: string | null; daysSinceLastWork?: number }>;
    activeTimekeepersByIndex: number | Record<string, unknown>;
  } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [suite, setSuite] = useState<{
    executedAt: string;
    allPassed: boolean;
    passedCount: number;
    totalCount: number;
    results: AcceptanceTestResult[];
  } | null>(null);
  const [closeReqId, setCloseReqId] = useState(data.requests[0]?.id ?? '');
  const [billingSettled, setBillingSettled] = useState(false);
  const [legalHold, setLegalHold] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const loadOverview = useCallback(async (manual = false) => {
    setRefreshing(true);
    if (manual) setFeedback(null);
    try {
      const [res, act] = await Promise.all([
        apiRequest<OverviewPayload>('/api/lifecycle/overview', data.activeUser.id, { cache: 'no-store' }),
        apiRequest<{
          hasData: boolean;
          timecardEntityUsed?: string | null;
          dormantMattersCount: number;
          dormantMattersSample: Array<{ matterNumber?: string; matterIndex?: number; lastWorkDate?: string | null; daysSinceLastWork?: number }>;
          activeTimekeepersByIndex: number | Record<string, unknown>;
        }>('/api/elite3e/intelligence/matter-activity', data.activeUser.id, { cache: 'no-store' }).catch(() => null),
      ]);
      setOverview(res);
      if (act) setMatterActivity(act);
      const stamp = res?.generatedAt || new Date().toISOString();
      setLastRefreshedAt(stamp);
      if (manual) {
        onRefreshRef.current();
        setFeedback({ type: 'ok', msg: `Live metrics refreshed at ${formatGstDateTime(stamp)}.` });
      }
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message || 'Could not load lifecycle metrics.' });
    } finally {
      setRefreshing(false);
    }
  }, [data.activeUser.id]);

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview, data.requests.length]);

  async function run(fn: () => Promise<unknown>, okMsg: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await fn();
      setFeedback({ type: 'ok', msg: okMsg });
      await loadOverview(false);
      onRefresh();
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Firm-Wide AML Dashboard, Post-Opening Lifecycle (G8) & Acceptance Tests
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Live risk distribution, jurisdiction heatmaps, periodic KYC reviews (12m/24m/36m), OCG obligations, matter closure, and 6-test verification suite.
            {lastRefreshedAt ? ` · Updated ${formatGstDateTime(lastRefreshedAt)}` : ''}
          </p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void loadOverview(true)}
          className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Refreshing…' : 'Refresh Live Metrics'}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded border text-xs ${
            feedback.type === 'err'
              ? 'border-red-300 bg-red-50 text-red-800 dark:bg-red-950/30 dark:text-red-300'
              : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Firm-Wide AML Risk Dashboard KPIs */}
      {overview && (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">High Risk</div>
            <div className="text-2xl font-mono font-semibold text-red-600">{overview.riskDistribution?.High ?? 0}</div>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">Medium Risk</div>
            <div className="text-2xl font-mono font-semibold text-amber-600">{overview.riskDistribution?.Medium ?? 0}</div>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">Low Risk</div>
            <div className="text-2xl font-mono font-semibold text-emerald-600">{overview.riskDistribution?.Low ?? 0}</div>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">SLA Breaches</div>
            <div className="text-2xl font-mono font-semibold">{overview.slaBreachedCount ?? 0}</div>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">Expiring KYC (&le;30d)</div>
            <div className="text-2xl font-mono font-semibold text-amber-600">{overview.expiringKycCount ?? 0}</div>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <div className="text-slate-500">Integration DLQ</div>
            <div className="text-2xl font-mono font-semibold">{overview.dlqCount ?? 0} / {overview.totalJobs ?? 0}</div>
          </div>
        </div>
      )}

      {matterActivity && matterActivity.hasData && (
        <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Verified Elite 3E Matter &amp; TimeCard Activity (Live Preview Intel)
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Source: <span className="font-mono">{matterActivity.timecardEntityUsed || 'TimeCard'}</span> · Dormant matters (&ge;365d inactive): <strong className="font-mono text-amber-600">{matterActivity.dormantMattersCount}</strong> · Active fee-earners tracked: <strong className="font-mono">{typeof matterActivity.activeTimekeepersByIndex === 'number' ? matterActivity.activeTimekeepersByIndex : Object.keys(matterActivity.activeTimekeepersByIndex ?? {}).length}</strong>
            </div>
          </div>
          {matterActivity.dormantMattersSample?.length > 0 && (
            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
              Sample: {matterActivity.dormantMattersSample.slice(0, 3).map((m) => m.matterNumber || `#${m.matterIndex}`).join(', ')}
            </div>
          )}
        </div>
      )}

      {/* Geographic Risk Heatmap + Periodic KYC Reviews */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <h2 className="text-sm font-semibold flex items-center gap-1.5">
            <Activity className="w-4 h-4" />
            <span>Geographic & Jurisdiction Risk Heatmap</span>
          </h2>
          <div className="space-y-2">
            {(overview?.jurisdictionHeatmap ?? []).map((j) => {
              const pct = j.count > 0 ? Math.round((j.highRisk / j.count) * 100) : 0;
              return (
                <div key={j.jurisdiction} className="space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium">{j.jurisdiction}</span>
                    <span className="font-mono text-slate-500">{j.highRisk}/{j.count} High Risk ({pct}%)</span>
                  </div>
                  <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                    <div className="h-full bg-[#1E3A5F]" style={{ width: `${Math.max(8, pct)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(
                  () =>
                    apiRequest('/api/monitoring/simulate-alert', data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({ requestId: data.requests[0]?.id, alertType: 'ownership_change', severity: 'high' }),
                    }),
                  'Simulated Bridger/registry ownership change alert ingested.'
                )
              }
              className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded font-medium flex items-center gap-1.5"
            >
              <AlertCircle className="w-3.5 h-3.5" />
              <span>Simulate Registry Alert</span>
            </button>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Periodic KYC Reviews (High 12m · Med 24m · Low 36m)</h2>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(
                  () =>
                    apiRequest('/api/lifecycle/periodic-reviews/schedule', data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({ highMonths: 12, mediumMonths: 24, lowMonths: 36 }),
                    }),
                  'Periodic KYC reviews auto-scheduled based on risk rating.'
                )
              }
              className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded font-medium"
            >
              Auto-Schedule
            </button>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-64 overflow-auto">
            {(overview?.periodicReviews ?? []).length === 0 ? (
              <div className="py-6 text-slate-500 text-center">No periodic reviews scheduled yet. Click Auto-Schedule.</div>
            ) : (
              overview!.periodicReviews.map((pr) => (
                <div key={pr.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">{pr.referenceNumber} · {pr.clientName}</div>
                    <div className="text-[11px] text-slate-500">{pr.riskBand} ({pr.cadenceMonths}m) · Due {pr.nextDueDate}</div>
                  </div>
                  {pr.status === 'completed' ? (
                    <span className="font-mono uppercase text-emerald-700">{pr.outcome}</span>
                  ) : (
                    <div className="flex gap-1">
                      {(['re_accept', 'restrict', 'exit'] as const).map((out) => (
                        <button
                          key={out}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () => apiRequest(`/api/lifecycle/periodic-reviews/${pr.id}/complete`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ outcome: out }) }),
                              `Review ${pr.referenceNumber} marked ${out}.`
                            )
                          }
                          className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded text-[11px]"
                        >
                          {out.replace('_', ' ')}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* OCG Obligations & Matter Closure */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <h2 className="text-sm font-semibold">Client Terms / OCG Obligations Tracker</h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-52 overflow-auto">
            {(overview?.ocgObligations ?? []).length === 0 ? (
              <div className="py-4 text-slate-500">Save OCG billing rules on any request (G6) to track renewals here.</div>
            ) : (
              overview!.ocgObligations.map((o) => (
                <div key={o.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">{o.referenceNumber} — {o.obligation}</div>
                    <div className="text-[11px] text-slate-500">Due {o.dueDate} · Status: {o.status}</div>
                  </div>
                  {o.status !== 'completed' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        run(
                          () => apiRequest(`/api/lifecycle/ocg/${o.id}/status`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ status: 'renewed' }) }),
                          `OCG obligation ${o.id} renewed.`
                        )
                      }
                      className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded text-[11px]"
                    >
                      Mark Renewed
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <h2 className="text-sm font-semibold">Matter Closure & 5-Year Retention Anchor</h2>
          <select value={closeReqId} onChange={(e) => setCloseReqId(e.target.value)} className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950">
            {data.requests.map((r) => (
              <option key={r.id} value={r.id}>{r.referenceNumber} — {r.title}</option>
            ))}
          </select>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={billingSettled} onChange={(e) => setBillingSettled(e.target.checked)} className="accent-[#1E3A5F]" />
              <span>Finance confirmed billing & client money settled</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={legalHold} onChange={(e) => setLegalHold(e.target.checked)} className="accent-[#1E3A5F]" />
              <span>Apply Legal Hold (pause retention destruction)</span>
            </label>
          </div>
          <button
            type="button"
            disabled={busy || !closeReqId}
            onClick={() =>
              run(
                () => apiRequest(`/api/lifecycle/matter-closure/${closeReqId}`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ billingSettled, legalHold }) }),
                'Matter closed cleanly with retention anchor recorded.'
              )
            }
            className="px-3.5 py-1.5 bg-slate-900 text-white rounded font-medium"
          >
            Close Matter & Start Retention Clock
          </button>
        </div>
      </div>

      {/* 6-Test Built-In Compliance Verification & Acceptance Suite */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#1E3A5F]" />
              <span>Built-In Compliance Verification & Acceptance Suite (6 Mandatory Tests)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Verifies Wall Isolation, Segregation of Duties, Bridger Fail-Closed, 3E Idempotency, Audit Tamper Detection, and EN/AR Conflicts Recall.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const res = await apiRequest<NonNullable<typeof suite>>('/api/compliance/acceptance-tests/run', data.activeUser.id, { method: 'POST' });
                setSuite(res);
              }, 'Acceptance test suite completed.')
            }
            className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Run All 6 Acceptance Tests</span>
          </button>
        </div>

        {suite && (
          <div className="space-y-3 text-xs">
            <div className={`p-3 rounded border font-semibold ${suite.allPassed ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-red-300 bg-red-50 text-red-900'}`}>
              {suite.passedCount}/{suite.totalCount} Tests Passed · Executed {new Date(suite.executedAt).toLocaleString()}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {suite.results.map((t) => (
                <div key={t.id} className={`p-3 rounded border ${t.passed ? 'border-emerald-200 dark:border-emerald-900' : 'border-red-300 dark:border-red-800'}`}>
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="flex items-center gap-1.5">
                      {t.passed ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <XCircle className="w-4 h-4 text-red-600" />}
                      <span>{t.id}: {t.name}</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">{t.durationMs}ms</span>
                  </div>
                  <div className="mt-1 text-slate-700 dark:text-slate-200">{t.summary}</div>
                  <div className="mt-1 text-[11px] text-slate-500">{t.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
