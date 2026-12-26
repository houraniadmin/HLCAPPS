import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  FileSignature,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime, getAuthHeaders } from '../lib/api';
import { userHasAnyRole } from '../lib/roles';
import type {
  HitDisposition,
  HitGroup,
  IntakeRequest,
  IssueClassification,
  SearchListItem,
} from '../types/domain';

interface ConflictsWorkbenchTabProps {
  request: IntakeRequest;
  data: BootstrapPayload;
  busy: boolean;
  runAction: (fn: () => Promise<unknown>, successMsg: string) => Promise<void>;
}

const GROUP_OPTIONS: Array<{ id: HitGroup | 'all'; label: string }> = [
  { id: 'all', label: 'All Hits' },
  { id: 'issue', label: 'Issue' },
  { id: 'uncertain', label: 'Uncertain' },
  { id: 'no_issue', label: 'No Issue' },
  { id: 'excluded', label: 'Excluded' },
];

export function ConflictsWorkbenchTab({
  request,
  data,
  busy,
  runAction,
}: ConflictsWorkbenchTabProps) {
  const canRunSearch = userHasAnyRole(data.activeUser, [
    'conflicts_analyst',
    'conflicts_counsel',
    'compliance_mlro',
    'general_counsel',
  ]);

  // Step 1: Search List Compilation & Confirmation
  const [searchList, setSearchList] = useState<SearchListItem[]>(request.conflictRun?.compiledSearchList ?? []);
  const [synLibVersion, setSynLibVersion] = useState(request.conflictRun?.synonymLibraryVersion ?? 'syn-v1');
  const [newTermInput, setNewTermInput] = useState('');
  const [searchListConfirmed, setSearchListConfirmed] = useState(Boolean(request.conflictRun?.searchListConfirmedAt));

  // Step 3/4: Group filter & disposition
  const [groupFilter, setGroupFilter] = useState<HitGroup | 'all'>('all');
  const [showDeltaOnly, setShowDeltaOnly] = useState(false);
  const [selectedHitIds, setSelectedHitIds] = useState<string[]>([]);
  const [dispClass, setDispClass] = useState<IssueClassification>('direct');
  const [dispReason, setDispReason] = useState('');

  // Step 5: Lawyer Circular / Questions
  const [lawyerQueryTarget, setLawyerQueryTarget] = useState(
    data.personas.find((p) => p.role === 'responsible_partner')?.id ?? 'usr-rp-01'
  );
  const [lawyerQueryText, setLawyerQueryText] = useState('');
  const [lawyerQuerySla, setLawyerQuerySla] = useState(24);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // Step 6: Escalation
  const [escalationLevel, setEscalationLevel] = useState<'conflicts_counsel' | 'gc_committee'>('conflicts_counsel');
  const [escalationReason, setEscalationReason] = useState('');

  // Step 7: Formal outcome & wall-filtered report
  const [outcomeChoice, setOutcomeChoice] = useState<'clear' | 'clear_with_conditions' | 'waiver_required' | 'decline'>('clear');
  const [outcomeReason, setOutcomeReason] = useState('');
  const [reportPreviewHtml, setReportPreviewHtml] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  // Step 8: Waivers & Consents
  const [waiverKind, setWaiverKind] = useState<'waiver' | 'consent_letter' | 'condition'>('waiver');
  const [waiverTitle, setWaiverTitle] = useState('');
  const [waiverParty, setWaiverParty] = useState('');
  const [waiverScope, setWaiverScope] = useState('');
  const [waiverWording, setWaiverWording] = useState('');
  const [waiverIssueDate, setWaiverIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [waiverDueDate, setWaiverDueDate] = useState(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  const [waiverExpiryDate, setWaiverExpiryDate] = useState('');

  // Verified 3E Shared Site->Address & Payor Affiliations (strictly Ethical Wall masked on server)
  const [affiliations, setAffiliations] = useState<
    Array<{
      kind: 'shared_address' | 'shared_payor';
      masked: boolean;
      matchKey: string;
      matchedClientNumber: string | null;
      matchedClientName: string | null;
      matchedEntityNo: number | null;
      detail: string;
      conflictsContact?: string;
    }>
  >([]);
  const [affLoading, setAffLoading] = useState(false);
  const [affSyncing, setAffSyncing] = useState(false);
  const [affChecked, setAffChecked] = useState(false);
  const [affError, setAffError] = useState<string | null>(null);
  const [affMeta, setAffMeta] = useState<{
    status: 'ok' | 'not_synced' | 'missing_identifier' | 'unmatched_client';
    message: string;
    intelStats?: { lastSyncedAt: string | null; sites: number; addresses: number; payors: number; clientsInListing: number };
    resolvedClient?: { clientIndex: number | null; clientNumber: string | null; entityNo: number | null; name: string | null } | null;
    checkedIdentifiersCount?: number;
  } | null>(null);
  const canSyncIntel = userHasAnyRole(data.activeUser, ['it_admin', 'compliance_mlro', 'general_counsel']);

  useEffect(() => {
    setAffiliations([]);
    setAffChecked(false);
    setAffError(null);
    setAffMeta(null);
  }, [request.id]);

  async function check3EAffiliations() {
    setAffLoading(true);
    setAffError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('requestId', request.id);
      if (request.threeEClientNumber) qs.set('clientNumber', request.threeEClientNumber);
      const primaryLink = request.parties?.find((p) => p.relationship === 'client' || p.relationship === 'joint_client') ?? request.parties?.[0];
      const clientParty = primaryLink ? data.parties.find((p) => p.id === primaryLink.partyId) : undefined;
      if (clientParty?.threeEPartyId && /^\d+$/.test(clientParty.threeEPartyId.trim())) {
        qs.set('entityNo', clientParty.threeEPartyId.trim());
      }
      const res = await apiRequest<{
        status?: 'ok' | 'not_synced' | 'missing_identifier' | 'unmatched_client';
        message?: string;
        intelStats?: { lastSyncedAt: string | null; sites: number; addresses: number; payors: number; clientsInListing: number };
        resolvedClient?: { clientIndex: number | null; clientNumber: string | null; entityNo: number | null; name: string | null } | null;
        checkedIdentifiersCount?: number;
        signals: typeof affiliations;
      }>(
        `/api/elite3e/intelligence/conflicts-affiliations?${qs.toString()}`,
        data.activeUser.id
      );
      setAffiliations(res.signals ?? []);
      setAffMeta(
        res.status
          ? {
              status: res.status,
              message: res.message || '',
              intelStats: res.intelStats,
              resolvedClient: res.resolvedClient,
              checkedIdentifiersCount: res.checkedIdentifiersCount,
            }
          : null
      );
      setAffChecked(true);
    } catch (err) {
      setAffiliations([]);
      setAffMeta(null);
      setAffError((err as Error).message || 'Could not query verified 3E affiliation signals.');
      setAffChecked(true);
    } finally {
      setAffLoading(false);
    }
  }

  async function syncAndRecheck3EAffiliations() {
    setAffSyncing(true);
    setAffError(null);
    try {
      const syncRes = await apiRequest<{
        ok: boolean;
        configured: boolean;
        warnings: string[];
      }>('/api/admin/elite3e/intelligence/sync', data.activeUser.id, { method: 'POST' });
      if (!syncRes.configured) {
        setAffError(syncRes.warnings?.[0] || 'Elite 3E Preview OAuth credentials are not configured in server secrets.');
        return;
      }
      if (!syncRes.ok && syncRes.warnings?.length) {
        setAffError(syncRes.warnings.join(' · '));
      }
      await check3EAffiliations();
    } catch (err) {
      setAffError((err as Error).message || 'Could not sync verified 3E Business Intelligence entities.');
    } finally {
      setAffSyncing(false);
    }
  }

  useEffect(() => {
    let active = true;
    apiRequest<{ items: SearchListItem[]; synonymLibraryVersion: string }>(
      `/api/requests/${request.id}/conflicts/search-list`,
      data.activeUser.id
    )
      .then((res) => {
        if (!active) return;
        setSynLibVersion(res.synonymLibraryVersion);
        if (!request.conflictRun?.compiledSearchList?.length) {
          setSearchList(res.items);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [request.id, data.activeUser.id, request.conflictRun?.compiledSearchList?.length]);

  const run = request.conflictRun;
  const filteredHits = useMemo(() => {
    if (!run) return [];
    return run.hits.filter((h) => {
      if (groupFilter !== 'all' && h.suggestedGroup !== groupFilter) return false;
      if (showDeltaOnly && !h.deltaNew) return false;
      return true;
    });
  }, [run, groupFilter, showDeltaOnly]);

  const selectedHitsGroups = useMemo(() => {
    if (!run) return new Set<HitGroup>();
    return new Set(run.hits.filter((h) => selectedHitIds.includes(h.id)).map((h) => h.suggestedGroup));
  }, [run, selectedHitIds]);

  const deltaCount = run?.hits.filter((h) => h.deltaNew).length ?? 0;
  const pendingQueries = run?.lawyerQueries.filter((q) => q.status === 'awaiting_reply').length ?? 0;
  const unsignedWaivers =
    run?.waiversAndConditions.filter(
      (w) => (w.kind === 'waiver' || w.kind === 'consent_letter') && w.status !== 'satisfied'
    ).length ?? 0;

  function addManualTerm() {
    const clean = newTermInput.trim();
    if (!clean) return;
    setSearchList((prev) => [
      ...prev,
      {
        id: `sl-manual-${Date.now()}`,
        term: clean,
        sourceType: 'manual',
        sourceLabel: `Added by ${data.activeUser.name}`,
        included: true,
      },
    ]);
    setNewTermInput('');
  }

  async function handleDownloadReport(downloadFile: boolean) {
    setReportError(null);
    try {
      const res = await fetch(
        `/api/requests/${request.id}/conflicts/clearance-report${downloadFile ? '?download=1' : ''}`,
        { headers: getAuthHeaders(data.activeUser.id) }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Unable to generate report' }));
        throw new Error(body.error ?? 'Unable to generate report');
      }
      const html = await res.text();
      if (downloadFile) {
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `clearance-report-${request.referenceNumber}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } else {
        setReportPreviewHtml(html);
      }
    } catch (err) {
      setReportError((err as Error).message);
    }
  }

  async function handleSignedFileUpload(waiverId: string, file: File) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const contentBase64 = btoa(binary);
    await runAction(
      () =>
        apiRequest(
          `/api/requests/${request.id}/conflicts/waiver/${waiverId}/upload-signed`,
          data.activeUser.id,
          {
            method: 'POST',
            body: JSON.stringify({ fileName: file.name, contentBase64 }),
          }
        ),
      `Signed consent "${file.name}" uploaded to private storage and marked satisfied.`
    );
  }

  return (
    <div className="space-y-5">
      {/* STEP 1 & 2: Compiled Search List Confirmation & Execution / Diff-Only Rerun */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Search className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>1. Compiled Search List &amp; Snapshot Execution (G2)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Auto-compiles parties, Arabic names, former names, corporate family links, UBOs, directors, lateral disclosures &amp; personal interests. Synonym Library: <span className="font-mono font-semibold">{synLibVersion}</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {run && (
              <button
                type="button"
                disabled={busy || !canRunSearch || !searchListConfirmed}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/conflicts/run`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({
                          searchList,
                          searchListConfirmed,
                          requireConfirmation: true,
                          diffOnly: true,
                        }),
                      }),
                    'Diff-only conflicts rerun complete — delta hits highlighted.'
                  )
                }
                className="px-3 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-300 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                Diff-Only Rerun
              </button>
            )}
            <button
              type="button"
              disabled={busy || !canRunSearch || !searchListConfirmed}
              onClick={() =>
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/conflicts/run`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({
                        searchList,
                        searchListConfirmed,
                        requireConfirmation: true,
                        diffOnly: false,
                      }),
                    }),
                  'Conflicts search executed and immutable snapshot stored.'
                )
              }
              className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{run ? 'Rerun Full Search' : 'Run Conflicts Search'}</span>
            </button>
          </div>
        </div>

        {/* Search list editor */}
        <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 max-h-40 overflow-y-auto">
            {searchList.map((item) => (
              <label
                key={item.id}
                className={`flex items-center gap-1.5 px-2 py-1 rounded border cursor-pointer ${
                  item.included
                    ? 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200'
                    : 'bg-slate-100 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 text-slate-400 line-through'
                }`}
                title={`${item.sourceType}: ${item.sourceLabel}`}
              >
                <input
                  type="checkbox"
                  checked={item.included}
                  onChange={() =>
                    setSearchList((prev) =>
                      prev.map((x) => (x.id === item.id ? { ...x, included: !x.included } : x))
                    )
                  }
                />
                <span dir={/[\u0600-\u06FF]/.test(item.term) ? 'rtl' : 'ltr'}>{item.term}</span>
                <span className="text-[10px] font-mono text-slate-400">({item.sourceType.replace(/_/g, ' ')})</span>
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newTermInput}
                onChange={(e) => setNewTermInput(e.target.value)}
                placeholder="Add alias, former name, or Arabic variant..."
                className="px-2.5 py-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded w-64"
              />
              <button
                type="button"
                onClick={addManualTerm}
                className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-800 flex items-center gap-1"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <label className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={searchListConfirmed}
                onChange={(e) => setSearchListConfirmed(e.target.checked)}
              />
              <span>I confirm the search list is complete ({searchList.filter((x) => x.included).length} terms)</span>
            </label>
          </div>
          {!canRunSearch && (
            <div className="text-[11px] text-amber-700 dark:text-amber-400">
              Switch to Conflicts Analyst, Conflicts Counsel, Compliance/MLRO, or GC to run searches.
            </div>
          )}
        </div>

        {/* Immutable Snapshot Summary */}
        {run && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
            <div>
              <span className="text-slate-500">Immutable Snapshot Hash</span>
              <div className="mt-0.5 font-mono text-slate-800 dark:text-slate-200 truncate" title={run.snapshotHash}>
                {run.snapshotHash}
              </div>
              <div className="text-[11px] text-slate-400">
                {run.isDiffRerun ? `Diff Rerun · ${deltaCount} delta hit(s)` : 'Full Snapshot'} · {run.executionMs ?? 12}ms
              </div>
            </div>
            <div>
              <span className="text-slate-500">Synonyms / Transliterations Used</span>
              <div className="mt-0.5 font-mono text-slate-700 dark:text-slate-300">
                {run.synonymsUsed.join(', ') || 'None triggered'}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Executed / Confirmed By</span>
              <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-200">
                {run.runBy} · {formatGstDateTime(run.runAt)}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Outcome / Escalation</span>
              <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200">
                {(run.outcome ?? 'pending').replace(/_/g, ' ').toUpperCase()} · {run.escalationLevel ?? 'analyst'}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* STEP 3 & 4: Suggested Grouping, Hit-by-Hit & Same-Group Bulk Disposition */}
      {run && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                2–4. Hit Review, Suggested Groups &amp; Classification ({filteredHits.length}/{run.hits.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Groupings are <strong>automated suggestions only</strong>. Bulk disposition is allowed strictly inside one suggested group and logs every hit individually.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {GROUP_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setGroupFilter(opt.id);
                    setSelectedHitIds([]);
                  }}
                  className={`px-2.5 py-1 text-xs rounded border ${
                    groupFilter === opt.id
                      ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              {deltaCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDeltaOnly((v) => !v)}
                  className={`px-2.5 py-1 text-xs rounded border ${
                    showDeltaOnly
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'border-amber-300 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Delta Only ({deltaCount})
                </button>
              )}
            </div>
          </div>

          {selectedHitIds.length > 0 && (
            <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                {selectedHitIds.length} selected
                {selectedHitsGroups.size > 1 && (
                  <span className="ml-1 text-red-600">(Mixed groups — bulk blocked!)</span>
                )}
              </span>
              <select
                value={dispClass}
                onChange={(e) => setDispClass(e.target.value as IssueClassification)}
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900"
              >
                <option value="direct">Direct Conflict</option>
                <option value="positional">Positional</option>
                <option value="commercial">Commercial</option>
                <option value="former_client">Former Client</option>
                <option value="personal_interest">Personal Interest</option>
              </select>
              <input
                type="text"
                value={dispReason}
                onChange={(e) => setDispReason(e.target.value)}
                placeholder="Mandatory documented reason..."
                className="flex-1 min-w-[200px] px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900"
              />
              {(
                [
                  ['cleared_no_issue', 'No Issue'],
                  ['issue_confirmed', 'Confirm Issue'],
                  ['waiver_required', 'Waiver Required'],
                  ['excluded_noise', 'Exclude'],
                ] as Array<[HitDisposition, string]>
              ).map(([disp, label]) => (
                <button
                  key={disp}
                  type="button"
                  disabled={busy || !dispReason.trim() || selectedHitsGroups.size > 1}
                  onClick={() =>
                    runAction(
                      () =>
                        apiRequest(`/api/requests/${request.id}/conflicts/disposition`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({
                            hitIds: selectedHitIds,
                            disposition: disp,
                            issueClassification: dispClass,
                            reason: dispReason,
                          }),
                        }),
                      `Dispositioned ${selectedHitIds.length} hit(s) as ${label}.`
                    ).then(() => {
                      setSelectedHitIds([]);
                      setDispReason('');
                    })
                  }
                  className="px-2.5 py-1 font-medium border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 hover:bg-slate-100 disabled:opacity-40"
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {filteredHits.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No hits match the current filter.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredHits.map((hit) => {
                const checked = selectedHitIds.includes(hit.id);
                return (
                  <div
                    key={hit.id}
                    className={`py-3.5 flex items-start gap-3 ${
                      hit.isWalledMasked ? 'bg-amber-50/40 dark:bg-amber-950/15 px-3 -mx-3 rounded' : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedHitIds((prev) =>
                          checked ? prev.filter((id) => id !== hit.id) : [...prev, hit.id]
                        )
                      }
                      className="mt-1"
                    />
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {hit.isWalledMasked && <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                          <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                            {hit.isWalledMasked ? 'Walled Matter Hit' : hit.matchedNameEn}
                          </span>
                          {!hit.isWalledMasked && hit.matchedNameAr && (
                            <span className="text-sm text-slate-600 dark:text-slate-300" dir="rtl">
                              {hit.matchedNameAr}
                            </span>
                          )}
                          {hit.deltaNew && (
                            <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                              [DELTA NEW]
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                          {hit.matchType} · {hit.confidence}% · Suggested: {hit.suggestedGroup.toUpperCase()} (suggestion only)
                        </span>
                      </div>

                      {hit.isWalledMasked ? (
                        <div className="text-xs text-amber-900 dark:text-amber-200 space-y-0.5">
                          <div><strong>Match Reason:</strong> {hit.suggestionReason}</div>
                          <div><strong>Conflicts Counsel Contact:</strong> {hit.maskedContactPerson ?? 'Claire Vance (Conflicts Counsel)'}</div>
                        </div>
                      ) : (
                        <>
                          <div className="text-xs text-slate-600 dark:text-slate-400">
                            Query: <strong>{hit.queriedPartyName}</strong> · {hit.matchedContext}
                          </div>
                          <div className="text-xs text-slate-500">{hit.suggestionReason}</div>
                        </>
                      )}

                      <div className="text-xs font-medium flex flex-wrap items-center gap-2">
                        <span>Disposition:</span>
                        <span className={hit.disposition === 'pending' ? 'text-amber-600' : 'text-emerald-700 dark:text-emerald-400'}>
                          {hit.disposition.replace(/_/g, ' ')}
                        </span>
                        {hit.issueClassification && (
                          <span className="font-mono text-[11px] text-slate-500">
                            [{hit.issueClassification.replace(/_/g, ' ')}]
                          </span>
                        )}
                        {hit.dispositionReason && (
                          <span className="text-slate-500 font-normal">
                            — &ldquo;{hit.dispositionReason}&rdquo; ({hit.reviewedByName}{hit.reviewedAt ? ` · ${formatGstDateTime(hit.reviewedAt)}` : ''})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* STEP 5 & 6: Lawyer Circular / Questions + Escalation Workflow */}
      {run && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Step 5: Lawyer Queries */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <MessageSquare className="w-4 h-4" />
              <span>5. Lawyer Circular / Questions</span>
            </h3>
            <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded px-2.5 py-1.5">
              Hard Rule: <strong>No reply never counts as clearance.</strong> {pendingQueries > 0 ? `${pendingQueries} awaiting reply (blocking G2 Clear outcome).` : 'All queries replied.'}
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {run.lawyerQueries.map((q) => {
                const overdue = q.status === 'awaiting_reply' && q.dueAt && new Date(q.dueAt).getTime() < Date.now();
                return (
                  <div key={q.id} className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        To: {q.targetUserName}
                      </span>
                      <span className={`font-mono text-[11px] flex items-center gap-1 ${overdue ? 'text-red-600' : q.status === 'replied' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                        <Clock className="w-3 h-3" />
                        {q.status === 'replied' ? 'REPLIED' : overdue ? 'SLA BREACHED' : `SLA ${q.slaHours ?? 24}h`}
                      </span>
                    </div>
                    <div className="text-slate-700 dark:text-slate-300">{q.question}</div>
                    {q.reply ? (
                      <div className="text-emerald-700 dark:text-emerald-400">Reply: {q.reply}</div>
                    ) : (
                      <div className="flex gap-2 pt-1">
                        <input
                          type="text"
                          value={replyDrafts[q.id] ?? ''}
                          onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          placeholder="Log written lawyer reply..."
                          className="flex-1 px-2 py-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                        />
                        <button
                          type="button"
                          disabled={busy || !(replyDrafts[q.id] ?? '').trim()}
                          onClick={() =>
                            runAction(
                              () =>
                                apiRequest(`/api/requests/${request.id}/conflicts/query`, data.activeUser.id, {
                                  method: 'POST',
                                  body: JSON.stringify({ queryId: q.id, reply: replyDrafts[q.id] }),
                                }),
                              'Lawyer reply logged.'
                            ).then(() => setReplyDrafts((prev) => ({ ...prev, [q.id]: '' })))
                          }
                          className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded disabled:opacity-40"
                        >
                          Log Reply
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="flex flex-wrap gap-2">
                <select
                  value={lawyerQueryTarget}
                  onChange={(e) => setLawyerQueryTarget(e.target.value)}
                  className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                >
                  {data.personas
                    .filter((p) => ['responsible_partner', 'fee_earner', 'conflicts_counsel'].includes(p.role))
                    .map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                </select>
                <input
                  type="number"
                  min={4}
                  max={168}
                  value={lawyerQuerySla}
                  onChange={(e) => setLawyerQuerySla(Number(e.target.value) || 24)}
                  className="w-20 px-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                  title="SLA hours"
                />
                <span className="self-center text-slate-500">h SLA</span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={lawyerQueryText}
                  onChange={(e) => setLawyerQueryText(e.target.value)}
                  placeholder="Ask partner about relationship / former matter..."
                  className="flex-1 px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                />
                <button
                  type="button"
                  disabled={busy || !lawyerQueryText.trim()}
                  onClick={() =>
                    runAction(
                      () =>
                        apiRequest(`/api/requests/${request.id}/conflicts/query`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({
                            targetUserId: lawyerQueryTarget,
                            question: lawyerQueryText,
                            slaHours: lawyerQuerySla,
                          }),
                        }),
                      'Lawyer circular sent with SLA tracking.'
                    ).then(() => setLawyerQueryText(''))
                  }
                  className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium disabled:opacity-40"
                >
                  Send
                </button>
              </div>
            </div>
          </div>

          {/* Step 6 & 7: Escalation, Outcome & Wall-Filtered Clearance Report */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <ArrowUpRight className="w-4 h-4" />
                <span>6. Escalation Workflow</span>
              </h3>
              <div className="text-[11px] text-slate-500">
                Chain: Analyst → Conflicts Counsel → General Counsel / Management Committee. Current level: <strong className="font-mono uppercase">{run.escalationLevel ?? 'analyst'}</strong>
                {run.escalationReason && ` · "${run.escalationReason}" (${run.escalatedBy})`}
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <select
                  value={escalationLevel}
                  onChange={(e) => setEscalationLevel(e.target.value as 'conflicts_counsel' | 'gc_committee')}
                  className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                >
                  <option value="conflicts_counsel">Conflicts Counsel</option>
                  <option value="gc_committee">GC / Management Committee</option>
                </select>
                <input
                  type="text"
                  value={escalationReason}
                  onChange={(e) => setEscalationReason(e.target.value)}
                  placeholder="Escalation rationale..."
                  className="flex-1 min-w-[160px] px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                />
                <button
                  type="button"
                  disabled={busy || !escalationReason.trim()}
                  onClick={() =>
                    runAction(
                      () =>
                        apiRequest(`/api/requests/${request.id}/conflicts/escalate`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({ level: escalationLevel, reason: escalationReason }),
                        }),
                      'Escalation recorded and logged.'
                    ).then(() => setEscalationReason(''))
                  }
                  className="px-3 py-1.5 border border-amber-400 text-amber-800 dark:text-amber-300 rounded font-medium disabled:opacity-40"
                >
                  Escalate
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>7. Outcome &amp; Wall-Filtered Clearance Report</span>
              </h3>
              <div className="flex flex-wrap gap-2 text-xs">
                <select
                  value={outcomeChoice}
                  onChange={(e) => setOutcomeChoice(e.target.value as typeof outcomeChoice)}
                  className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                >
                  <option value="clear">Clear</option>
                  <option value="clear_with_conditions">Clear with Conditions</option>
                  <option value="waiver_required">Waiver Required</option>
                  <option value="decline">Decline</option>
                </select>
                <input
                  type="text"
                  value={outcomeReason}
                  onChange={(e) => setOutcomeReason(e.target.value)}
                  placeholder="Outcome rationale..."
                  className="flex-1 min-w-[160px] px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () =>
                        apiRequest(`/api/requests/${request.id}/conflicts/outcome`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({ outcome: outcomeChoice, reason: outcomeReason }),
                        }),
                      `Recorded conflicts outcome: ${outcomeChoice.replace(/_/g, ' ')}.`
                    ).then(() => setOutcomeReason(''))
                  }
                  className="px-3 py-1.5 bg-emerald-700 text-white rounded font-medium disabled:opacity-40"
                >
                  Record Outcome
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleDownloadReport(false)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Preview Clearance Report
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport(true)}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Report (HTML/PDF)</span>
                </button>
              </div>
              {reportError && <div className="text-xs text-red-600">{reportError}</div>}
            </div>
          </div>
        </div>
      )}

      {/* STEP 8: Waivers & Consent Tracking (Strictly blocks G7 until signed upload on file) */}
      {run && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <FileSignature className="w-4 h-4" />
                <span>8. Waivers &amp; Consent Tracking (Private Storage · Blocks G7 Opening)</span>
              </h3>
              <p className="text-xs text-slate-500">
                Tracks consenting party, approved wording, scope, issue/expiry dates &amp; signed upload.
              </p>
            </div>
            {unsignedWaivers > 0 && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4" />
                <span>{unsignedWaivers} signed consent(s) pending — G7 Opening blocked</span>
              </div>
            )}
          </div>

          <div className="space-y-2">
            {run.waiversAndConditions.map((w) => (
              <div
                key={w.id}
                className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs flex flex-wrap items-start justify-between gap-3"
              >
                <div className="space-y-1 max-w-2xl">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    [{w.kind.toUpperCase()}] {w.title} ·{' '}
                    <span className={w.status === 'satisfied' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                      {w.status.toUpperCase()}
                    </span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-400">
                    Consenting Party: <strong>{w.consentingParty ?? 'Pending'}</strong> · Scope: {w.scope}
                  </div>
                  {w.wording && (
                    <div className="text-slate-500 italic">&ldquo;{w.wording}&rdquo;</div>
                  )}
                  <div className="text-[11px] text-slate-500">
                    Issued: {w.issueDate ?? '—'} · Due: {w.dueDate} · Expiry: {w.expiryDate ?? 'None'} · Signed File: {w.signedFileName ?? 'Not uploaded'}
                  </div>
                </div>
                {w.status !== 'satisfied' && (
                  <label className="px-2.5 py-1.5 bg-[#1E3A5F] text-white rounded text-[11px] font-medium cursor-pointer flex items-center gap-1.5">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Signed Copy</span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.doc,.png,.jpg,.jpeg,.txt"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleSignedFileUpload(w.id, file);
                      }}
                    />
                  </label>
                )}
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
            <select
              value={waiverKind}
              onChange={(e) => setWaiverKind(e.target.value as typeof waiverKind)}
              className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            >
              <option value="waiver">Conflict Waiver</option>
              <option value="consent_letter">Consent Letter</option>
              <option value="condition">Post-Clearance Condition</option>
            </select>
            <input
              type="text"
              value={waiverTitle}
              onChange={(e) => setWaiverTitle(e.target.value)}
              placeholder="Title (e.g. Dual-side non-contentious waiver)"
              className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              value={waiverParty}
              onChange={(e) => setWaiverParty(e.target.value)}
              placeholder="Who must consent (party name)"
              className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              value={waiverScope}
              onChange={(e) => setWaiverScope(e.target.value)}
              placeholder="Scope (e.g. Advisory only; excludes disputes)"
              className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              value={waiverWording}
              onChange={(e) => setWaiverWording(e.target.value)}
              placeholder="Approved waiver wording..."
              className="md:col-span-2 px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <div className="flex items-center gap-2">
              <span className="text-slate-500 whitespace-nowrap">Issue:</span>
              <input
                type="date"
                value={waiverIssueDate}
                onChange={(e) => setWaiverIssueDate(e.target.value)}
                className="flex-1 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-slate-500 whitespace-nowrap">Due:</span>
              <input
                type="date"
                value={waiverDueDate}
                onChange={(e) => setWaiverDueDate(e.target.value)}
                className="flex-1 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-slate-500 whitespace-nowrap">Expiry:</span>
              <input
                type="date"
                value={waiverExpiryDate}
                onChange={(e) => setWaiverExpiryDate(e.target.value)}
                className="flex-1 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
              />
            </div>
          </div>
          <button
            type="button"
            disabled={busy || !waiverTitle.trim()}
            onClick={() =>
              runAction(
                () =>
                  apiRequest(`/api/requests/${request.id}/conflicts/waiver`, data.activeUser.id, {
                    method: 'POST',
                    body: JSON.stringify({
                      kind: waiverKind,
                      title: waiverTitle,
                      consentingParty: waiverParty || undefined,
                      scope: waiverScope || 'Specific non-contentious scope',
                      wording: waiverWording || undefined,
                      issueDate: waiverIssueDate,
                      dueDate: waiverDueDate,
                      expiryDate: waiverExpiryDate || undefined,
                      consequenceIfMissed: 'Block G7 matter opening & billing',
                    }),
                  }),
                'Waiver / consent record added.'
              ).then(() => {
                setWaiverTitle('');
                setWaiverParty('');
                setWaiverScope('');
                setWaiverWording('');
                setWaiverExpiryDate('');
              })
            }
            className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-40"
          >
            Record Waiver / Consent Requirement
          </button>
        </div>
      )}

      {/* Verified 3E Shared Address & Payor Affiliations (Ethical Wall Safe) */}
      {canRunSearch && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                3E Shared Address &amp; Payor Affiliation Check (Ethical Wall Filtered)
              </h4>
              <p className="text-[11px] text-slate-500">
                Checks verified <span className="font-mono">Site → Address</span> and billing <span className="font-mono">Payor</span> links. Walled counterparties are masked automatically.
              </p>
            </div>
            <button
              type="button"
              disabled={affLoading}
              onClick={check3EAffiliations}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {affLoading ? 'Checking…' : 'Check 3E Affiliations'}
            </button>
          </div>
          {affError && (
            <div className="p-2 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
              {affError}
            </div>
          )}
          {affChecked && !affError && affMeta && affMeta.status !== 'ok' && (
            <div className="p-3 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-2">
              <div className="font-medium flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {affMeta.status === 'not_synced'
                    ? '3E Site, Address & Payor data not synced yet (check incomplete — not cleared)'
                    : affMeta.status === 'missing_identifier'
                      ? 'No 3E Client # or Party Entity ID linked on this request'
                      : '3E identifier not matched in synced records'}
                </span>
              </div>
              <div className="text-[11px]">{affMeta.message}</div>
              {affMeta.intelStats && (
                <div className="font-mono text-[10px] text-amber-800 dark:text-amber-300">
                  Synced: {affMeta.intelStats.sites} sites · {affMeta.intelStats.addresses} addresses · {affMeta.intelStats.payors} payors · {affMeta.intelStats.clientsInListing} listing clients
                  {affMeta.intelStats.lastSyncedAt ? ` · Last sync ${formatGstDateTime(affMeta.intelStats.lastSyncedAt)}` : ''}
                </div>
              )}
              {affMeta.status === 'not_synced' && canSyncIntel && (
                <button
                  type="button"
                  disabled={affSyncing || affLoading}
                  onClick={syncAndRecheck3EAffiliations}
                  className="px-2.5 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-60 inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3 h-3 ${affSyncing ? 'animate-spin' : ''}`} />
                  <span>{affSyncing ? 'Syncing 3E Entities…' : 'Sync Verified 3E Entities Now'}</span>
                </button>
              )}
            </div>
          )}
          {affChecked && !affError && (!affMeta || affMeta.status === 'ok') && (
            <div className="text-[11px] text-slate-500 space-y-1">
              {affMeta?.resolvedClient && (
                <div>
                  Checked: <span className="font-medium text-slate-700 dark:text-slate-300">{affMeta.resolvedClient.name}</span>
                  {affMeta.resolvedClient.clientNumber ? ` (#${affMeta.resolvedClient.clientNumber})` : ''}
                  {affMeta.resolvedClient.entityNo !== null ? ` · Entity #${affMeta.resolvedClient.entityNo}` : ''}
                </div>
              )}
              {affMeta?.intelStats && (
                <div className="font-mono text-[10px]">
                  Coverage: {affMeta.intelStats.sites} sites · {affMeta.intelStats.addresses} addresses · {affMeta.intelStats.payors} payors
                  {affMeta.intelStats.lastSyncedAt ? ` · Synced ${formatGstDateTime(affMeta.intelStats.lastSyncedAt)}` : ''}
                </div>
              )}
              {affiliations.length === 0 && (
                <div className="text-xs text-slate-600 dark:text-slate-400 pt-0.5">
                  No shared 3E address or billing payor links found across currently synced records.
                </div>
              )}
            </div>
          )}
          {affiliations.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md text-xs">
              {affiliations.map((sig) => (
                <div key={sig.matchKey} className="p-2.5 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      {sig.masked && <Lock className="w-3 h-3 text-red-600 shrink-0" />}
                      {sig.masked
                        ? 'Restricted Walled Match'
                        : `${sig.matchedClientName || 'Linked Client'}${sig.matchedClientNumber ? ` (#${sig.matchedClientNumber})` : ''}`}
                    </span>
                    <span className="font-mono text-[10px] uppercase text-slate-500">
                      {sig.kind === 'shared_address' ? 'Shared Address' : 'Shared Payor'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">{sig.detail}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sandboxed Wall-Filtered Clearance Report Preview Modal */}
      {reportPreviewHtml && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-full max-w-4xl h-[82vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Wall-Filtered Clearance Report Preview ({request.referenceNumber})
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadReport(true)}
                  className="px-2.5 py-1 text-xs bg-[#1E3A5F] text-white rounded"
                >
                  Download HTML/PDF
                </button>
                <button
                  type="button"
                  onClick={() => setReportPreviewHtml(null)}
                  className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded"
                >
                  Close
                </button>
              </div>
            </div>
            <iframe
              title="Clearance Report Preview"
              sandbox=""
              srcDoc={reportPreviewHtml}
              className="flex-1 w-full bg-white"
            />
          </div>
        </div>
      )}
    </div>
  );
}
