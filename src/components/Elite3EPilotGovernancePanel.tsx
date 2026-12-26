import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Clock,
  Activity,
} from 'lucide-react';
import { apiRequest, formatGstDateTime } from '../lib/api';

interface PilotCaseResult {
  id: string;
  title: string;
  passed: boolean;
  acceptance: string;
  detail: string;
  cursorBefore: string;
  cursorAfter: string;
  rowsPersisted: number;
  durationMs: number;
}

interface PilotStatusPayload {
  storageMode: 'postgresql' | 'local_atomic_fallback';
  instanceId: string;
  checkpoint: {
    entityName: string;
    instanceId: string;
    lastTimestamp: string | null;
    lastIndex: number;
    lastRunId: string | null;
    lastRateRemaining: number | null;
    totalRowsSynced: number;
    updatedAt: string;
  } | null;
  invoiceCount: number;
  reversedCount: number;
  rateLimit: { remainingCalls: number | null; observedAt: string | null };
  latestPilotRun: {
    id: string;
    runType: string;
    storageMode: string;
    allPassed: boolean;
    startedAt: string;
    completedAt: string;
    actorName: string;
    cases?: PilotCaseResult[];
    summary: Record<string, unknown>;
  } | null;
  observations: Array<{
    id: string;
    invIndex: number;
    invNumber: string | null;
    observedAt: string;
    prevTimestamp: string | null;
    newTimestamp: string | null;
    changedFields: Array<{ field: string; before: unknown; after: unknown }>;
    silentAdvance: boolean;
    reversalChanged: boolean;
    missingOnReconcile: boolean;
    source: string;
    note: string;
  }>;
  adminChecklist: Array<{
    id: string;
    category: string;
    question: string;
    evidenceRef: string;
    status: string;
  }>;
  watchInvIndices: number[];
  hygiene: {
    auditedAt: string;
    encryptionAtRestEnabled: boolean;
    encryptionNote: string;
    logsScanned: number;
    connectionErrorsScanned: number;
    snapshotFilesScanned: number;
    patternFindings: Array<{ source: string; category: string; count: number }>;
    totalPatternFindings: number;
    clientEnvWarnings: string[];
    previewConfig: {
      configured: boolean;
      hasClientSecret: boolean;
      hasSubscriptionKey: boolean;
      tokenCached: boolean;
      instanceId: string;
    };
    rotationChecklist: Array<{
      id: string;
      label: string;
      detail: string;
      verified: boolean;
    }>;
    overallStatus: 'clean' | 'attention_required';
  };
  rotationAckAt: string | null;
  rotationAckBy: string | null;
  odataCountCaveat: string;
}

interface Elite3EPilotGovernancePanelProps {
  activeUserId: string;
}

export function Elite3EPilotGovernancePanel({ activeUserId }: Elite3EPilotGovernancePanelProps) {
  const [status, setStatus] = useState<PilotStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [watchInput, setWatchInput] = useState('1678');
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json');
  const [intelOverview, setIntelOverview] = useState<{
    hasData: boolean;
    lastSyncedAt: string | null;
    timecardEntityUsed: string | null;
    counts: {
      invoices: number;
      reversedExcluded: number;
      thirdPartyPayorFlags: number;
      matters: number;
      dormantMatters: number;
      payors: number;
      sites: number;
      addresses: number;
      receipts: number;
      timecards: number;
    };
    unpaidByCurrency: Array<{ currency: string; unpaidAmount: number; invoiceCount: number; maxAgingDays: number }>;
    thirdPartyPayors: Array<{ invIndex: number; invNumber: string | null; leadClientName: string | null; payorName: string | null; currency: string | null; balAmt: number | null; reason: string }>;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const [res, intelRes] = await Promise.all([
        apiRequest<PilotStatusPayload>('/api/admin/elite3e/pilot/status', activeUserId),
        apiRequest<NonNullable<typeof intelOverview>>('/api/elite3e/intelligence/overview', activeUserId).catch(() => null),
      ]);
      setStatus(res);
      if (intelRes) setIntelOverview(intelRes);
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [activeUserId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function runPilotTests() {
    setBusyAction('pilot_tests');
    setFeedback(null);
    try {
      const res = await apiRequest<{
        run: NonNullable<PilotStatusPayload['latestPilotRun']>;
      }>('/api/admin/elite3e/pilot/run-tests', activeUserId, { method: 'POST' });
      const passed = res.run.cases?.filter((c) => c.passed).length ?? 0;
      const total = res.run.cases?.length ?? 8;
      setFeedback({
        type: res.run.allPassed ? 'success' : 'error',
        message: `Tests 65A–65H completed (${passed}/${total} passed) on ${res.run.storageMode === 'postgresql' ? 'PostgreSQL transaction' : 'atomic local fallback'}.`,
      });
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function syncLiveBatch() {
    setBusyAction('live_batch');
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        configured: boolean;
        rowsFetched: number;
        rowsCommitted: number;
        observationsAdded: number;
        refreshedAfter401: boolean;
        rateLimitRemaining: number | null;
        error?: string;
      }>('/api/admin/elite3e/pilot/sync-invoices', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ top: 25 }),
      });
      if (!res.ok) {
        setFeedback({
          type: 'info',
          message: res.configured
            ? `Preview sync did not complete: ${res.error || 'Unknown error'}`
            : 'Elite 3E Preview OAuth secret is not configured in this environment yet. Use Tests 65A–65H above to validate compound-cursor durability.',
        });
      } else {
        setFeedback({
          type: 'success',
          message: `Synced ${res.rowsCommitted} InvMaster row(s) (${res.observationsAdded} TimeStamp diff(s) logged)${res.refreshedAfter401 ? ' after automatic 401 token refresh' : ''}.`,
        });
      }
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function observeInvoice(invIndex: number) {
    setBusyAction(`observe_${invIndex}`);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        configured: boolean;
        message: string;
      }>('/api/admin/elite3e/pilot/observe-invoice', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ invIndex }),
      });
      setFeedback({
        type: res.ok ? 'success' : res.configured ? 'error' : 'info',
        message: res.message,
      });
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function runHygieneAudit(scrubLogs: boolean) {
    setBusyAction(scrubLogs ? 'scrub_logs' : 'hygiene_audit');
    setFeedback(null);
    try {
      const res = await apiRequest<{
        report: PilotStatusPayload['hygiene'];
        scrubbed?: { scrubbedLogs: number; scrubbedErrors: number };
      }>('/api/admin/elite3e/pilot/hygiene-audit', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ scrubLogs }),
      });
      setFeedback({
        type: res.report.overallStatus === 'clean' ? 'success' : 'error',
        message: scrubLogs
          ? `Scrubbed ${res.scrubbed?.scrubbedLogs ?? 0} log(s) and ${res.scrubbed?.scrubbedErrors ?? 0} error field(s). Findings remaining: ${res.report.totalPatternFindings}.`
          : `Token hygiene scan complete: ${res.report.totalPatternFindings} unredacted pattern finding(s), ${res.report.clientEnvWarnings.length} client env warning(s).`,
      });
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function acknowledgeRotation() {
    setBusyAction('ack_rotation');
    setFeedback(null);
    try {
      await apiRequest('/api/admin/elite3e/pilot/acknowledge-rotation', activeUserId, { method: 'POST' });
      setFeedback({
        type: 'success',
        message: 'Token rotation acknowledgment recorded and logged in the audit trail.',
      });
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function downloadEvidenceReport() {
    setBusyAction('export');
    try {
      const res = await fetch(`/api/admin/elite3e/pilot/export-report?format=${exportFormat}`, {
        headers: { 'X-Active-User': activeUserId },
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `elite3e-readiness-report-${new Date().toISOString().slice(0, 10)}.${exportFormat}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({ type: 'success', message: `Exported sanitized ${exportFormat.toUpperCase()} readiness evidence bundle.` });
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function syncBusinessIntelligence() {
    setBusyAction('intel_sync');
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        configured: boolean;
        warnings: string[];
        counts: { invoicesCommitted: number; matters: number; payors: number; sites: number; addresses: number; receipts: number; timecards: number };
        timecardEntityUsed: string | null;
      }>('/api/admin/elite3e/intelligence/sync', activeUserId, { method: 'POST' });
      if (!res.configured) {
        setFeedback({
          type: 'info',
          message: 'Elite 3E Preview OAuth secret is not configured yet. Once configured, this sync populates InvMaster, Matter, Payor, Site, Address, RcptMaster, and TimeCard.',
        });
      } else {
        setFeedback({
          type: res.ok ? 'success' : 'error',
          message: `Synced verified 3E entities: ${res.counts.invoicesCommitted} invoices, ${res.counts.matters} matters, ${res.counts.payors} payors, ${res.counts.sites} sites, ${res.counts.addresses} addresses, ${res.counts.receipts} receipts, ${res.counts.timecards} timecards${res.timecardEntityUsed ? ` (${res.timecardEntityUsed})` : ''}.`,
        });
      }
      await loadStatus();
    } catch (err) {
      setFeedback({ type: 'error', message: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && !status) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-xs text-slate-500">
        Loading Elite 3E Preview pilot & governance readiness...
      </div>
    );
  }

  const latestCases = status?.latestPilotRun?.cases ?? [];

  return (
    <div className="space-y-6">
      {/* Header Summary Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Elite 3E Preview Readiness Gate — IT Admin Only
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
            Production invoice sync stays gated behind three verified safeguards: (1) durable compound-cursor sync & Tests 65A–65H, (2) TimeStamp mutation & reversal verification, and (3) token hygiene & secret rotation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value === 'csv' ? 'csv' : 'json')}
            className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
          >
            <option value="json">JSON Evidence</option>
            <option value="csv">CSV Checklist</option>
          </select>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={downloadEvidenceReport}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Report</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={loadStatus}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : feedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : 'bg-sky-50 dark:bg-sky-950/30 border-sky-300 dark:border-sky-900 text-sky-800 dark:text-sky-300'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* KPI Strip */}
      {status && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Storage Mode</div>
            <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100">
              {status.storageMode === 'postgresql' ? 'PostgreSQL ACID' : 'Atomic Local Fallback'}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 truncate">Instance: {status.instanceId}</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Committed Cursor</div>
            <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              InvIndex {status.checkpoint?.lastIndex ?? 0}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">
              {status.checkpoint?.lastTimestamp ? formatGstDateTime(status.checkpoint.lastTimestamp) : 'Not initialized'}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Rate Limit Remaining</div>
            <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {status.rateLimit.remainingCalls !== null ? status.rateLimit.remainingCalls : '—'}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">x-subscription-limit-remaining-calls</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Token Hygiene</div>
            <div
              className={`mt-1 font-semibold ${
                status.hygiene.overallStatus === 'clean' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
              }`}
            >
              {status.hygiene.overallStatus === 'clean' ? 'Clean (0 Findings)' : `${status.hygiene.totalPatternFindings} Finding(s)`}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Encryption: {status.hygiene.encryptionAtRestEnabled ? 'AES-256-GCM Active' : 'Key Not Set'}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 1: Tests 65A–65H Pilot Harness & Compound Cursor */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>1 · Compound-Cursor Invoice Sync & Tests 65A–65H Pilot</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Uses verified <span className="font-mono">(TimeStamp, InvIndex)</span> cursor ordering, keys by <span className="font-mono">InvIndex</span> (allows duplicate <span className="font-mono">InvNumber</span>), refreshes automatically on HTTP 401 without advancing the cursor, and ignores page-scoped <span className="font-mono">@odata.count</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={runPilotTests}
              className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busyAction === 'pilot_tests' ? 'Running 65A–65H…' : 'Run Tests 65A–65H'}</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={syncLiveBatch}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'live_batch' ? 'animate-spin' : ''}`} />
              <span>Sync Preview Batch (25)</span>
            </button>
          </div>
        </div>

        {latestCases.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No Tests 65A–65H run recorded yet. Click <strong>Run Tests 65A–65H</strong> to execute the isolated rollback, restart, idempotency, 401-recovery, and reconciliation suite.
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between text-xs text-slate-500">
              <span>
                Latest Run: <strong className="font-mono text-slate-800 dark:text-slate-200">{status?.latestPilotRun?.id}</strong> ·{' '}
                {status?.latestPilotRun?.allPassed ? (
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">ALL 8 PASSED</span>
                ) : (
                  <span className="text-red-600 font-semibold">REVIEW REQUIRED</span>
                )}
              </span>
              <span className="font-mono">{status?.latestPilotRun?.completedAt ? formatGstDateTime(status.latestPilotRun.completedAt) : ''}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-3">Case</th>
                    <th className="py-2 pr-3">Test</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Evidence / Cursor Transition</th>
                    <th className="py-2 text-right">Rows</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {latestCases.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2 pr-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">{c.id}</td>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{c.title}</div>
                        <div className="text-[11px] text-slate-500">{c.acceptance}</div>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {c.passed ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> PASS
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5" /> FAIL
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        <div className="text-slate-700 dark:text-slate-300">{c.detail}</div>
                        <div className="font-mono text-[11px] text-slate-400">{c.cursorBefore} → {c.cursorAfter}</div>
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums">{c.rowsPersisted}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: TimeStamp Mutation & Reversal Observer */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>2 · TimeStamp Mutation, Reversal & Deletion Observer</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Tracks field-level diffs across repeated reads (including Test 56D baseline <span className="font-mono">InvIndex 1678</span> and reversed baseline <span className="font-mono">1583</span>) to detect silent timestamp advances, reversals, or disappeared records.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="number"
              min={1}
              value={watchInput}
              onChange={(e) => setWatchInput(e.target.value)}
              className="w-24 px-2.5 py-1.5 font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
              placeholder="InvIndex"
            />
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => observeInvoice(Number(watchInput) || 1678)}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] whitespace-nowrap"
            >
              {busyAction === `observe_${Number(watchInput) || 1678}` ? 'Probing…' : 'Probe InvIndex'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => observeInvoice(1583)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Check 1583 (Reversed)
            </button>
          </div>
        </div>

        {/* Admin Verification Checklist */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span>Open Questions for Elite 3E / Preview Administrators</span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md text-xs">
            {(status?.adminChecklist ?? []).map((item) => (
              <div key={item.id} className="p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5 max-w-2xl">
                  <div className="font-medium text-slate-900 dark:text-slate-100">{item.question}</div>
                  <div className="text-[11px] text-slate-500">Evidence: {item.evidenceRef}</div>
                </div>
                <span className="font-mono text-[11px] uppercase text-amber-700 dark:text-amber-400 whitespace-nowrap">
                  {item.status.replace(/_/g, ' ')}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Recorded Observations */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Observed TimeStamp & Field Diffs ({status?.observations.length ?? 0})
          </div>
          {(status?.observations.length ?? 0) === 0 ? (
            <div className="text-xs text-slate-500 py-2">
              No mutation diffs recorded yet. Run a Preview batch sync or probe <span className="font-mono">InvIndex 1678</span> / <span className="font-mono">1583</span> twice after a source update to log diffs.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md max-h-60 overflow-y-auto text-xs">
              {status!.observations.map((o) => (
                <div key={o.id} className="p-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      InvIndex {o.invIndex} {o.invNumber ? `· ${o.invNumber}` : ''}
                      {o.silentAdvance && <span className="ml-2 text-amber-700 dark:text-amber-400">[SILENT ADVANCE]</span>}
                      {o.reversalChanged && <span className="ml-2 text-red-600 dark:text-red-400">[REVERSAL]</span>}
                      {o.missingOnReconcile && <span className="ml-2 text-red-600 dark:text-red-400">[MISSING]</span>}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">{formatGstDateTime(o.observedAt)}</span>
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">{o.note}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* SECTION 3: Token Hygiene & Secret Rotation */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>3 · Token Hygiene, Redaction Audit & Secret Rotation</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Scans Elite 3E logs and local snapshots for unredacted Bearer tokens, JWTs, OAuth secrets, subscription keys, and affinity cookies (reports counts only — never values).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runHygieneAudit(false)}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] whitespace-nowrap"
            >
              {busyAction === 'hygiene_audit' ? 'Scanning…' : 'Run Hygiene Scan'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runHygieneAudit(true)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Scrub Legacy Logs
            </button>
          </div>
        </div>

        {status && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-slate-500">Logs & Snapshots Scanned</div>
                <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {status.hygiene.logsScanned} logs · {status.hygiene.snapshotFilesScanned} snapshot(s)
                </div>
              </div>
              <div className="p-3 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-slate-500">Sensitive Pattern Findings</div>
                <div className={`mt-1 font-mono font-semibold ${status.hygiene.totalPatternFindings === 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                  {status.hygiene.totalPatternFindings}
                </div>
              </div>
              <div className="p-3 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-slate-500">Fallback Encryption</div>
                <div className={`mt-1 font-semibold ${status.hygiene.encryptionAtRestEnabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                  {status.hygiene.encryptionAtRestEnabled ? 'Active (AES-256-GCM)' : 'APP_ENCRYPTION_KEY unset'}
                </div>
              </div>
            </div>

            {status.hygiene.patternFindings.length > 0 && (
              <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md space-y-1">
                <div className="font-semibold text-red-700 dark:text-red-300">Unredacted pattern counts detected (run Scrub Legacy Logs):</div>
                {status.hygiene.patternFindings.map((f, i) => (
                  <div key={`${f.source}-${f.category}-${i}`} className="font-mono text-[11px] text-red-700 dark:text-red-300">
                    {f.source} · {f.category}: {f.count}
                  </div>
                ))}
              </div>
            )}

            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
              {status.hygiene.rotationChecklist.map((item) => (
                <div key={item.id} className="p-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5 max-w-2xl">
                    <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      {item.verified ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <span>{item.label}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 pl-5">{item.detail}</div>
                  </div>
                  {item.id === 'rotate-postman-bearer' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={acknowledgeRotation}
                      className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      {status.rotationAckAt ? 'Update Rotation Ack' : 'Acknowledge Rotation'}
                    </button>
                  )}
                </div>
              ))}
            </div>
            {status.rotationAckAt && (
              <div className="text-[11px] text-slate-500">
                Historical token rotation acknowledged by <strong>{status.rotationAckBy}</strong> at {formatGstDateTime(status.rotationAckAt)}.
              </div>
            )}
          </div>
        )}
      </section>

      {/* SECTION 4: Verified 3E Business Intelligence Sync (Section B Rollout) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>4 · Verified 3E Business Intelligence Sync (Intake, AML, Dossiers, Conflicts &amp; Activity)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Populates <span className="font-mono">Matter</span>, <span className="font-mono">Payor</span>, <span className="font-mono">Site</span>, <span className="font-mono">Address</span>, <span className="font-mono">RcptMaster</span>, <span className="font-mono">TimeCard/Timecard</span>, and <span className="font-mono">InvMaster</span> joins for credit-hold gating, third-party payor AML flags, dossier addresses, shared-affiliation conflict checks, and active working fee-earner visibility.
            </p>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={syncBusinessIntelligence}
            className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'intel_sync' ? 'animate-spin' : ''}`} />
            <span>{busyAction === 'intel_sync' ? 'Syncing Entities…' : 'Sync Verified 3E Intelligence'}</span>
          </button>
        </div>

        {intelOverview && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
              <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-[10px] uppercase text-slate-500">InvMaster / Reversed</div>
                <div className="mt-0.5 font-mono font-semibold">{intelOverview.counts.invoices} / {intelOverview.counts.reversedExcluded} excl.</div>
              </div>
              <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-[10px] uppercase text-slate-500">3rd-Party Payor Flags</div>
                <div className="mt-0.5 font-mono font-semibold text-amber-700 dark:text-amber-400">{intelOverview.counts.thirdPartyPayorFlags}</div>
              </div>
              <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-[10px] uppercase text-slate-500">Sites / Addresses</div>
                <div className="mt-0.5 font-mono font-semibold">{intelOverview.counts.sites} / {intelOverview.counts.addresses}</div>
              </div>
              <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-[10px] uppercase text-slate-500">RcptMaster Receipts</div>
                <div className="mt-0.5 font-mono font-semibold">{intelOverview.counts.receipts}</div>
              </div>
              <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded-md">
                <div className="text-[10px] uppercase text-slate-500">TimeCard / Dormant</div>
                <div className="mt-0.5 font-mono font-semibold">{intelOverview.counts.timecards} / {intelOverview.counts.dormantMatters}</div>
              </div>
            </div>
            {intelOverview.unpaidByCurrency.length > 0 && (
              <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                Unpaid (reversals excluded):{' '}
                {intelOverview.unpaidByCurrency.map((u) => `${u.currency} ${u.unpaidAmount.toLocaleString()} (${u.invoiceCount} inv, max ${u.maxAgingDays}d)`).join(' · ')}
              </div>
            )}
            {intelOverview.thirdPartyPayors.length > 0 && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-amber-200 dark:border-amber-900 rounded-md">
                {intelOverview.thirdPartyPayors.slice(0, 5).map((tp) => (
                  <div key={tp.invIndex} className="p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
                    <strong>InvIndex {tp.invIndex}</strong> ({tp.invNumber ?? '—'}) · {tp.reason}
                  </div>
                ))}
              </div>
            )}
            <div className="text-[11px] text-slate-500">
              {intelOverview.lastSyncedAt
                ? `Last synced: ${formatGstDateTime(intelOverview.lastSyncedAt)}${intelOverview.timecardEntityUsed ? ` · Timecard entity: ${intelOverview.timecardEntityUsed}` : ''}`
                : 'No business intelligence snapshot synced yet.'}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
