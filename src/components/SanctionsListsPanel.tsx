import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Terminal,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';
import type {
  SanctionsFeedUrlKey,
  SanctionsListKey,
  SanctionsOverviewPayload,
  SanctionsSearchHit,
  SanctionsSourceSummary,
  ScreeningExecutionMode,
} from '../types/domain';
import {
  ReviewableScreeningHit,
  ScreeningHitsList,
  ScreeningHitsReviewModal,
} from './ScreeningHitsReview';

interface Props {
  activeUserId: string;
  activeUserRole: string;
  onSettingsUpdated?: () => void;
}

const MODE_LABELS: Record<ScreeningExecutionMode, { title: string; desc: string }> = {
  hybrid: {
    title: 'Hybrid (Local UN/UAE/OFAC + Bridger)',
    desc: 'Recommended: screens nightly-synced UN XML, UAE EOCN PDF, and OFAC SDN CSV lists plus original Bridger Insight XG.',
  },
  bridger_only: {
    title: 'Bridger Only (Original 4 Lists)',
    desc: 'Runs the original Bridger Insight XG adapter exclusively.',
  },
  local_lists_only: {
    title: 'Local Synced Lists Only (UN + UAE + OFAC)',
    desc: 'Screens strictly against the locally synced UN Consolidated, UAE EOCN, and optional OFAC SDN database.',
  },
};

const SOURCE_LABELS: Record<SanctionsListKey, string> = {
  un_consolidated: 'UN Consolidated XML',
  uae_local: 'UAE Local EOCN PDF',
  ofac_sdn: 'OFAC SDN (CSV Trio)',
};

function isValidOverview(payload: unknown): payload is SanctionsOverviewPayload {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      Array.isArray((payload as SanctionsOverviewPayload).sources)
  );
}

function normalizeOverview(payload: SanctionsOverviewPayload): SanctionsOverviewPayload {
  return {
    ...payload,
    sources: Array.isArray(payload.sources)
      ? payload.sources.map((s) => ({
          ...s,
          officialUrl: typeof s.officialUrl === 'string' ? s.officialUrl : '',
          feedUrls: Array.isArray(s.feedUrls) ? s.feedUrls : [],
          activeCount: Number.isFinite(Number(s.activeCount)) ? Number(s.activeCount) : 0,
          aliasCount: Number.isFinite(Number(s.aliasCount)) ? Number(s.aliasCount) : 0,
          delistedCount: Number.isFinite(Number(s.delistedCount)) ? Number(s.delistedCount) : 0,
        }))
      : [],
    recentRuns: Array.isArray(payload.recentRuns) ? payload.recentRuns : [],
  };
}

export function SanctionsListsPanel({ activeUserId, activeUserRole, onSettingsUpdated }: Props) {
  const [overview, setOverview] = useState<SanctionsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingSource, setSyncingSource] = useState<SanctionsListKey | null>(null);
  const [uploadingSource, setUploadingSource] = useState<SanctionsListKey | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [showRunDetails, setShowRunDetails] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [editingUrlSource, setEditingUrlSource] = useState<SanctionsListKey | null>(null);
  const [urlDrafts, setUrlDrafts] = useState<Partial<Record<SanctionsFeedUrlKey, string>>>({});
  const [savingUrls, setSavingUrls] = useState(false);
  const [showUaeAutoSetup, setShowUaeAutoSetup] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<'ps' | 'sh' | null>(null);

  // Editable rule state
  const [modeDraft, setModeDraft] = useState<ScreeningExecutionMode>('hybrid');
  const [thresholdDraft, setThresholdDraft] = useState(82);
  const [ofacThresholdDraft, setOfacThresholdDraft] = useState(88);
  const [includeOfacDraft, setIncludeOfacDraft] = useState(true);
  const [staleDraft, setStaleDraft] = useState(48);
  const [autoSyncDraft, setAutoSyncDraft] = useState(true);
  const [syncHourDraft, setSyncHourDraft] = useState(2);

  // Search tester
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<SanctionsSearchHit[] | null>(null);
  const [hitsOverlayState, setHitsOverlayState] = useState<{ open: boolean; focusHitId?: string }>({ open: false });

  const canEditRules = ['compliance_mlro', 'general_counsel', 'it_admin'].includes(activeUserRole);
  const canSync = ['compliance_mlro', 'general_counsel', 'it_admin', 'kyc_analyst'].includes(activeUserRole);

  const applyOverview = useCallback((raw: unknown, syncDrafts = false): boolean => {
    if (!isValidOverview(raw)) return false;
    const safe = normalizeOverview(raw);
    setOverview(safe);
    if (syncDrafts) {
      if (safe.screeningMode) setModeDraft(safe.screeningMode);
      if (typeof safe.matchThreshold === 'number') setThresholdDraft(safe.matchThreshold);
      if (typeof safe.ofacMatchThreshold === 'number') setOfacThresholdDraft(safe.ofacMatchThreshold);
      if (typeof safe.includeOfacInLocal === 'boolean') setIncludeOfacDraft(safe.includeOfacInLocal);
      if (typeof safe.maxStaleHours === 'number') setStaleDraft(safe.maxStaleHours);
      if (typeof safe.autoSyncEnabled === 'boolean') setAutoSyncDraft(safe.autoSyncEnabled);
      if (typeof safe.autoSyncHourGst === 'number') setSyncHourDraft(safe.autoSyncHourGst);
    }
    return true;
  }, []);

  const loadStatus = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const res = await apiRequest<SanctionsOverviewPayload>('/api/sanctions/status', activeUserId, {
        cache: 'no-store',
      });
      if (!applyOverview(res, !opts?.silent)) {
        setFeedback({ type: 'error', msg: 'Received incomplete sanctions status from server.' });
      }
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message || 'Could not load sanctions list status.' });
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [activeUserId, applyOverview]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleSaveRule() {
    setSavingRule(true);
    setFeedback(null);
    try {
      const res = await apiRequest<SanctionsOverviewPayload>('/api/admin/sanctions/settings', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          screeningMode: modeDraft,
          matchThreshold: thresholdDraft,
          ofacMatchThreshold: ofacThresholdDraft,
          includeOfacInLocal: includeOfacDraft,
          maxStaleHours: staleDraft,
          autoSyncEnabled: autoSyncDraft,
          autoSyncHourGst: syncHourDraft,
        }),
      });
      if (!applyOverview(res, true)) {
        await loadStatus({ silent: true });
      }
      setFeedback({ type: 'success', msg: 'Screening rule & overnight sync schedule saved.' });
      onSettingsUpdated?.();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message || 'Failed to save screening rule.' });
    } finally {
      setSavingRule(false);
    }
  }

  async function handleSync(source: SanctionsListKey, force = false) {
    setSyncingSource(source);
    setShowRunDetails(true);
    setFeedback({ type: 'success', msg: `Pulling ${SOURCE_LABELS[source]} feed from server…` });
    try {
      const res = await apiRequest<{
        run?: { status?: string; addedCount?: number; updatedCount?: number; removedCount?: number; activeTotal?: number; errorMessage?: string };
        overview?: SanctionsOverviewPayload;
      }>('/api/admin/sanctions/sync', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ source, force }),
      });
      if (!applyOverview(res.overview)) {
        await loadStatus({ silent: true });
      }
      const run = res.run;
      const activeTotal = Number(run?.activeTotal ?? 0);
      if (run?.status === 'failed') {
        setFeedback({
          type: 'error',
          msg: run.errorMessage || `${SOURCE_LABELS[source]} sync failed. See Recent Sync Status below for details.`,
        });
      } else if (run?.status === 'no_change') {
        setFeedback({
          type: 'success',
          msg: `${SOURCE_LABELS[source]} checked - no changes detected (SHA-256 unchanged, ${activeTotal.toLocaleString()} active records preserved).`,
        });
      } else {
        setFeedback({
          type: 'success',
          msg: `${SOURCE_LABELS[source]} synced: ${activeTotal.toLocaleString()} active (+${Number(run?.addedCount ?? 0)} / ~${Number(run?.updatedCount ?? 0)} / -${Number(run?.removedCount ?? 0)}).`,
        });
      }
    } catch (err) {
      const errObj = err as Error & { data?: { overview?: SanctionsOverviewPayload; run?: { errorMessage?: string } } };
      if (errObj.data?.overview && applyOverview(errObj.data.overview)) {
        // Updated recentRuns directly from 502/400 response body
      } else {
        void loadStatus({ silent: true });
      }
      setFeedback({
        type: 'error',
        msg: errObj.data?.run?.errorMessage || errObj.message || `${SOURCE_LABELS[source]} sync request failed.`,
      });
    } finally {
      setSyncingSource(null);
    }
  }

  function openUrlEditor(src: SanctionsSourceSummary) {
    const nextDrafts: Partial<Record<SanctionsFeedUrlKey, string>> = {};
    for (const f of src.feedUrls ?? []) {
      nextDrafts[f.key] = f.currentUrl;
    }
    setUrlDrafts(nextDrafts);
    setEditingUrlSource(src.source);
    setFeedback(null);
  }

  async function handleSaveUrls(src: SanctionsSourceSummary, resetToDefault = false) {
    setSavingUrls(true);
    setFeedback(null);
    try {
      const urlsPayload: Record<string, string | null> = {};
      for (const f of src.feedUrls ?? []) {
        urlsPayload[f.key] = resetToDefault ? null : (urlDrafts[f.key] ?? '').trim();
      }
      const res = await apiRequest<SanctionsOverviewPayload>('/api/admin/sanctions/urls', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ urls: urlsPayload }),
      });
      if (!applyOverview(res)) {
        await loadStatus({ silent: true });
      }
      setEditingUrlSource(null);
      setFeedback({
        type: 'success',
        msg: resetToDefault
          ? `${SOURCE_LABELS[src.source]} URL reset to default official source.`
          : `${SOURCE_LABELS[src.source]} feed URL updated.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message || 'Failed to update feed URL.' });
    } finally {
      setSavingUrls(false);
    }
  }

  async function handleUpload(source: SanctionsListKey, file: File) {
    if (file.size === 0 || file.size > 12 * 1024 * 1024) {
      setFeedback({ type: 'error', msg: 'File must be between 1 byte and 12 MB.' });
      return;
    }
    setUploadingSource(source);
    setShowRunDetails(true);
    setFeedback({ type: 'success', msg: `Uploading & parsing "${file.name}"…` });
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
      }
      const res = await apiRequest<{
        run?: { status?: string; addedCount?: number; updatedCount?: number; removedCount?: number; activeTotal?: number; errorMessage?: string };
        overview?: SanctionsOverviewPayload;
      }>('/api/admin/sanctions/upload', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          source,
          fileName: file.name,
          contentBase64: btoa(chunks.join('')),
        }),
      });
      if (!applyOverview(res.overview)) {
        await loadStatus({ silent: true });
      }
      const run = res.run;
      setFeedback({
        type: run?.status === 'failed' ? 'error' : 'success',
        msg:
          run?.status === 'failed'
            ? run.errorMessage || 'Upload failed.'
            : `Uploaded "${file.name}": ${Number(run?.activeTotal ?? 0).toLocaleString()} active (+${Number(run?.addedCount ?? 0)} / ~${Number(run?.updatedCount ?? 0)} / -${Number(run?.removedCount ?? 0)}).`,
      });
    } catch (err) {
      const errObj = err as Error & { data?: { overview?: SanctionsOverviewPayload; run?: { errorMessage?: string } } };
      if (errObj.data?.overview && applyOverview(errObj.data.overview)) {
        // Updated recentRuns directly from 400 response body
      } else {
        void loadStatus({ silent: true });
      }
      setFeedback({ type: 'error', msg: errObj.data?.run?.errorMessage || errObj.message || 'Upload failed.' });
    } finally {
      setUploadingSource(null);
    }
  }

  async function handleSearch() {
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await apiRequest<{ hits: SanctionsSearchHit[] }>('/api/admin/sanctions/search', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          query: query.trim(),
          threshold: Math.min(thresholdDraft, 78),
          ofacThreshold: Math.min(ofacThresholdDraft, 82),
        }),
      });
      setHits(res.hits);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message || 'Search failed.' });
    } finally {
      setSearching(false);
    }
  }

  if (loading && !overview) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 text-xs text-slate-500 flex items-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Loading local sanctions lists status…</span>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
        <div className="text-red-700 dark:text-red-300">
          {feedback?.msg || 'Could not load local sanctions lists status.'}
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1E3A5F] text-white font-medium"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <span>Local Sanctions Lists (UN XML, UAE EOCN PDF &amp; U.S. OFAC SDN)</span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Syncs daily overnight and stores active/delisted entries (with aliases &amp; OFAC addresses) alongside or independently of Bridger Insight XG.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
          <Clock className="w-3.5 h-3.5" />
          {overview.autoSyncEnabled
            ? `Nightly Auto-Sync: ${String(overview.autoSyncHourGst).padStart(2, '0')}:00 GST`
            : 'Nightly Auto-Sync: Paused'}
        </span>
      </div>

      {feedback && (
        <div
          className={`p-2.5 rounded-md border text-xs ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Screening Engine Rule Config */}
      <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-3 text-xs">
        <div className="font-semibold text-slate-800 dark:text-slate-100">
          Default Screening Rule
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {(Object.entries(MODE_LABELS) as Array<[ScreeningExecutionMode, { title: string; desc: string }]>).map(
            ([val, meta]) => (
              <button
                key={val}
                type="button"
                disabled={!canEditRules}
                onClick={() => setModeDraft(val)}
                className={`text-left p-3 rounded-md border transition-colors ${
                  modeDraft === val
                    ? 'border-[#1E3A5F] bg-white dark:bg-slate-900 ring-1 ring-[#1E3A5F]/20'
                    : 'border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900/40 hover:bg-white dark:hover:bg-slate-900'
                } disabled:opacity-60`}
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">{meta.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{meta.desc}</div>
              </button>
            )
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4 pt-2">
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span>UN/UAE Threshold:</span>
            <input
              type="number"
              min={60}
              max={100}
              disabled={!canEditRules}
              value={thresholdDraft}
              onChange={(e) => setThresholdDraft(Number(e.target.value) || 82)}
              className="w-16 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 font-mono"
            />
            <span>%</span>
          </label>
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span>OFAC Threshold:</span>
            <input
              type="number"
              min={60}
              max={100}
              disabled={!canEditRules}
              value={ofacThresholdDraft}
              onChange={(e) => setOfacThresholdDraft(Number(e.target.value) || 88)}
              className="w-16 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 font-mono"
            />
            <span>%</span>
          </label>
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              disabled={!canEditRules}
              checked={includeOfacDraft}
              onChange={(e) => setIncludeOfacDraft(e.target.checked)}
              className="accent-[#1E3A5F]"
            />
            <span>Include OFAC SDN in Local/Hybrid</span>
          </label>
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span>Stale Alert After:</span>
            <input
              type="number"
              min={12}
              max={720}
              disabled={!canEditRules}
              value={staleDraft}
              onChange={(e) => setStaleDraft(Number(e.target.value) || 48)}
              className="w-16 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 font-mono"
            />
            <span>h</span>
          </label>
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              disabled={!canEditRules}
              checked={autoSyncDraft}
              onChange={(e) => setAutoSyncDraft(e.target.checked)}
              className="accent-[#1E3A5F]"
            />
            <span>Nightly Sync at</span>
            <input
              type="number"
              min={0}
              max={23}
              disabled={!canEditRules || !autoSyncDraft}
              value={syncHourDraft}
              onChange={(e) => setSyncHourDraft(Math.max(0, Math.min(23, Number(e.target.value) || 0)))}
              className="w-14 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 font-mono"
            />
            <span>:00 GST</span>
          </label>
          {canEditRules && (
            <button
              type="button"
              disabled={savingRule}
              onClick={() => void handleSaveRule()}
              className="ml-auto px-3 py-1.5 bg-[#1E3A5F] hover:bg-[#162d4b] text-white rounded-md font-medium disabled:opacity-50"
            >
              {savingRule ? 'Saving…' : 'Save Rule'}
            </button>
          )}
        </div>
      </div>

      {/* Source Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
        {overview.sources.map((src) => (
          <div
            key={src.source}
            className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">{src.label}</div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5">
                  {(src.officialUrl || '').startsWith('https://') && (
                    <a
                      href={src.officialUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[#1E3A5F] dark:text-sky-400 hover:underline"
                    >
                      <span>Official Source Link</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {src.isCustomUrl && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 text-[10px] font-medium">
                      Custom URL
                    </span>
                  )}
                  {canEditRules && editingUrlSource !== src.source && (
                    <button
                      type="button"
                      onClick={() => openUrlEditor(src)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-[#1E3A5F] dark:hover:text-sky-400 font-medium"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Edit URL</span>
                    </button>
                  )}
                </div>
              </div>
              {src.isStale ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 shrink-0">
                  <AlertTriangle className="w-3 h-3" />
                  {src.activeCount === 0 ? 'Not Synced' : 'Stale'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 shrink-0">
                  <CheckCircle2 className="w-3 h-3" />
                  Active
                </span>
              )}
            </div>

            {editingUrlSource === src.source && canEditRules && (
              <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 space-y-2">
                {src.feedUrls.map((f) => (
                  <label key={f.key} className="block space-y-1">
                    <span className="text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      {f.label}
                    </span>
                    <input
                      type="url"
                      value={urlDrafts[f.key] ?? ''}
                      onChange={(e) =>
                        setUrlDrafts((prev) => ({ ...prev, [f.key]: e.target.value }))
                      }
                      placeholder={f.defaultUrl}
                      className="w-full px-2 py-1 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                    />
                  </label>
                ))}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={savingUrls}
                    onClick={() => void handleSaveUrls(src, false)}
                    className="px-2.5 py-1 rounded bg-[#1E3A5F] hover:bg-[#162d4b] text-white text-[11px] font-medium disabled:opacity-50"
                  >
                    {savingUrls ? 'Saving…' : 'Save URL'}
                  </button>
                  <button
                    type="button"
                    disabled={savingUrls}
                    onClick={() => void handleSaveUrls(src, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-900 text-[11px] font-medium disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Default</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingUrls}
                    onClick={() => setEditingUrlSource(null)}
                    className="ml-auto px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  >
                    Cancel
                  </button>
                </div>
                <p className="text-[10px] text-slate-500">
                  Only public HTTPS URLs are accepted. Changes take effect immediately for manual and nightly syncs.
                </p>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[10px] uppercase text-slate-400">Active</div>
                <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                  {src.activeCount.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-400">Aliases</div>
                <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                  {src.aliasCount.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-400">Delisted</div>
                <div className="font-mono font-semibold text-sm text-slate-600 dark:text-slate-400">
                  {src.delistedCount.toLocaleString()}
                </div>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 space-y-0.5">
              <div>Last sync: {src.lastSuccessAt ? formatGstDateTime(src.lastSuccessAt) : 'Never'}</div>
              {src.lastError && <div className="text-red-600 dark:text-red-400">{src.lastError}</div>}
            </div>

            {canSync && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={syncingSource === src.source}
                  onClick={() => void handleSync(src.source)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1E3A5F] hover:bg-[#162d4b] text-white font-medium disabled:opacity-50"
                >
                  {syncingSource === src.source ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>{syncingSource === src.source ? 'Syncing…' : 'Sync Now'}</span>
                </button>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer font-medium">
                  {uploadingSource === src.source ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>Upload File</span>
                  <input
                    type="file"
                    accept=".pdf,.xlsx,.xls,.csv,.json,.xml"
                    disabled={uploadingSource === src.source}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUpload(src.source, f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {src.source === 'uae_local' && canEditRules && (
                  <button
                    type="button"
                    onClick={() => setShowUaeAutoSetup((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>{showUaeAutoSetup ? 'Hide Auto-Sync' : 'Automate Sync'}</span>
                  </button>
                )}
              </div>
            )}

            {src.source === 'uae_local' && canEditRules && showUaeAutoSetup && (() => {
              const origin = typeof window !== 'undefined' ? window.location.origin : 'https://<your-app-url>';
              const uaeFeedUrl = src.feedUrls[0]?.currentUrl || src.officialUrl;
              const pushEndpoint = `${origin}/api/integrations/sanctions/uae-push`;
              const psCmd = `$pdf="$env:TEMP\\uae-eocn.pdf"; Invoke-WebRequest -Uri "${uaeFeedUrl}" -OutFile $pdf; Invoke-RestMethod -Method Post -Uri "${pushEndpoint}" -Headers @{"X-Sanctions-Push-Token"="<YOUR_SANCTIONS_PUSH_TOKEN>";"X-File-Name"="uae-eocn-list.pdf"} -ContentType "application/pdf" -InFile $pdf`;
              const shCmd = `curl -fsSL "${uaeFeedUrl}" -o /tmp/uae-eocn.pdf && curl -fsSL -X POST "${pushEndpoint}" -H "X-Sanctions-Push-Token: <YOUR_SANCTIONS_PUSH_TOKEN>" -H "X-File-Name: uae-eocn-list.pdf" -H "Content-Type: application/pdf" --data-binary @/tmp/uae-eocn.pdf`;
              return (
                <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 space-y-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      Automated UAE Push (Scheduled Task)
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        overview.pushWebhookConfigured
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      }`}
                    >
                      {overview.pushWebhookConfigured ? 'Token Set' : 'Set SANCTIONS_PUSH_TOKEN'}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">
                    Run nightly from any UAE office PC/server (skips unchanged files automatically via SHA-256).
                    Set <span className="font-mono">SANCTIONS_PUSH_TOKEN</span> in server Secrets first.
                  </p>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      <span>Windows PowerShell (Task Scheduler)</span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(psCmd);
                          setCopiedCmd('ps');
                          setTimeout(() => setCopiedCmd(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline"
                      >
                        {copiedCmd === 'ps' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCmd === 'ps' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="p-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10px] font-mono overflow-x-auto whitespace-pre-wrap break-all text-slate-700 dark:text-slate-300">
                      {psCmd}
                    </pre>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      <span>Linux / macOS Cron</span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(shCmd);
                          setCopiedCmd('sh');
                          setTimeout(() => setCopiedCmd(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline"
                      >
                        {copiedCmd === 'sh' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCmd === 'sh' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="p-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10px] font-mono overflow-x-auto whitespace-pre-wrap break-all text-slate-700 dark:text-slate-300">
                      {shCmd}
                    </pre>
                  </div>
                </div>
              );
            })()}
          </div>
        ))}
      </div>

      {/* Live Bilingual Search Tester */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
        <div className="font-medium text-slate-800 dark:text-slate-200">
          Test Search Against Synced Lists (English or Arabic)
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch();
            }}
            placeholder="e.g. Khalifa Mohd Al Subaey or تنظيم القاعدة..."
            className="flex-1 px-3 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          />
          <button
            type="button"
            disabled={searching || !query.trim()}
            onClick={() => void handleSearch()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-50"
          >
            {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            <span>Search</span>
          </button>
        </div>
        {hits && (() => {
          const reviewHits: ReviewableScreeningHit[] = hits.map((h) => ({
            id: h.entryId,
            subjectName: query.trim() || undefined,
            matchedName: `${h.primaryNameEn}${h.primaryNameAr ? ` / ${h.primaryNameAr}` : ''}`,
            listSource: h.sourceLabel,
            score: h.score,
            evidenceSummary: `${h.matchReason}. Matched alias: "${h.matchedAlias}".${h.nationality ? ` Nationality: ${h.nationality}.` : ''}${h.listedOn ? ` Listed: ${h.listedOn}.` : ''}`,
            details: {
              entityUniqueId: h.externalId,
              listName: h.sourceLabel,
              listType: h.listType,
              listedOn: h.listedOn,
              referenceNumber: h.referenceNumber,
              entityType: h.entityType,
              primaryNameAr: h.primaryNameAr,
              matchedAlias: h.matchedAlias,
              nationality: h.nationality,
              dobOrIncorporation: h.dobOrIncorporation,
              identifiers: h.idNumbers,
              addresses: h.addresses,
              matchReason: h.matchReason,
            },
          }));
          return (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
              <ScreeningHitsList
                hits={reviewHits}
                emptyMessage="No matches found in synced UN, UAE, or OFAC SDN lists."
                onOpenOverlay={(focusHitId) => setHitsOverlayState({ open: true, focusHitId })}
              />
              <ScreeningHitsReviewModal
                open={hitsOverlayState.open}
                onClose={() => setHitsOverlayState({ open: false })}
                hits={reviewHits}
                initialExpandedHitId={hitsOverlayState.focusHitId}
                meta={{
                  title: 'Synced Sanctions Lists - Search Hits Review',
                  subtitle: `Query: ${query.trim()}`,
                  listsChecked: ['UN Consolidated XML', 'UAE Local EOCN PDF', 'OFAC SDN (CSV Trio)'],
                }}
              />
            </div>
          );
        })()}
      </div>

      {/* Recent Sync Status & Logs (always visible so manual sync feedback is never hidden) */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-slate-700 dark:text-slate-300">
            Recent Sync Status &amp; Logs ({(overview.recentRuns ?? []).length})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadStatus({ silent: true })}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh Logs</span>
            </button>
            <button
              type="button"
              onClick={() => setShowRunDetails((v) => !v)}
              title={showRunDetails ? 'Hide detailed sync logs' : 'Show detailed sync logs'}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Info className="w-3.5 h-3.5" />
              <span>{showRunDetails ? 'Hide Details' : 'Details'}</span>
            </button>
          </div>
        </div>
        {(overview.recentRuns ?? []).length === 0 ? (
          <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500">
            No sync runs recorded yet. Click <strong>Sync Now</strong> or <strong>Upload File</strong> on any list above to populate logs.
          </div>
        ) : (
          <div className="space-y-1">
            {(overview.recentRuns ?? []).slice(0, 10).map((r) => (
              <div
                key={r.id}
                className="px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`uppercase font-mono font-semibold ${
                      r.status === 'failed'
                        ? 'text-red-600 dark:text-red-400'
                        : r.status === 'no_change'
                          ? 'text-sky-700 dark:text-sky-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {r.status}
                  </span>
                  <span className="text-slate-700 dark:text-slate-200">
                    {SOURCE_LABELS[r.source] ?? r.source}
                  </span>
                </div>
                <div className="font-mono text-slate-500">
                  {formatGstDateTime(r.completedAt)}
                </div>
                {showRunDetails && (
                  <div className="w-full pt-1 text-[10px] font-mono text-slate-500 border-t border-slate-200/70 dark:border-slate-800 break-words">
                    mode={r.triggerMode} · by={r.triggeredBy} · active={Number(r.activeTotal ?? 0).toLocaleString()} (+{r.addedCount ?? 0} / ~{r.updatedCount ?? 0} / -{r.removedCount ?? 0})
                    {r.fileName ? ` · file=${r.fileName}` : ''}
                    {r.sha256Hash ? ` · sha256=${r.sha256Hash.slice(0, 12)}…` : ''}
                    {r.errorMessage ? (
                      <span className="text-red-600 dark:text-red-400"> · error={r.errorMessage}</span>
                    ) : null}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
