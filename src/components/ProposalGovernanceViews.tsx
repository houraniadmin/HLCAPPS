import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Database,
  Lock,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';
import {
  computeRiskBreakdown,
  DEFAULT_PROPOSAL_RISK_MATRIX,
  getDefaultRiskAnswers,
  type ProposalRiskMatrixConfig,
  type ProposalRiskQuestion,
  type RiskAnswerMap,
} from '../lib/pricingEngine';

interface CommitteeProposal {
  id: string;
  referenceNumber: string;
  title: string;
  clientName: string;
  practiceArea: string;
  currency: string;
  requestingPartnerName: string;
  approvalStatus: string;
  pricingVersion: number;
  calculation?: {
    totalEffectiveFee: number | null;
    totalApplicableMinFee: number | null;
    requiresPricingCommittee: boolean;
  };
  approvals: Array<{
    id: string;
    stage: string;
    decision: string;
    reviewerName: string;
    pricingVersion: number;
    comments: string;
    invalidated: boolean;
    createdAt: string;
  }>;
  viewerPermissions?: { canVoteCommittee?: boolean };
}

export function PricingCommitteeView({
  activeUserId,
  onOpenProposal,
}: {
  activeUserId: string;
  onOpenProposal: (id: string) => void;
}) {
  const [items, setItems] = useState<CommitteeProposal[]>([]);
  const [commentsById, setCommentsById] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ proposals: CommitteeProposal[] }>(
        '/api/proposals?filter=committee',
        activeUserId
      );
      setItems(res.proposals ?? []);
    } catch (err) {
      setFeedback((err as Error).message);
    }
  }, [activeUserId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, decision: 'approved' | 'rejected' | 'returned') {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/proposals/${id}/approvals`, activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          stage: 'pricing_committee',
          decision,
          comments: commentsById[id] ?? '',
        }),
      });
      setFeedback(`Committee decision recorded (${decision}). Next stage: Assigned Requesting Partner.`);
      await load();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Pricing Committee</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Review queue for proposals quoted below Partner actual-cost minimum fee (non-blocking approval tracking).
        </p>
      </div>

      {feedback && (
        <div className="p-3 rounded-md border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-xs text-sky-900 dark:text-sky-200">
          {feedback}
        </div>
      )}

      {items.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-10 text-center space-y-2">
          <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto" />
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Queue is clear</div>
          <p className="text-xs text-slate-500">No proposals are currently pending Pricing Committee review.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((p) => {
            const canVote = Boolean(p.viewerPermissions?.canVoteCommittee);
            return (
              <div key={p.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <button
                      type="button"
                      onClick={() => onOpenProposal(p.id)}
                      className="text-sm font-semibold text-[#1E3A5F] dark:text-sky-400 hover:underline"
                    >
                      {p.referenceNumber} · {p.title}
                    </button>
                    <div className="text-xs text-slate-500">
                      {p.clientName} · {p.practiceArea} · Partner: {p.requestingPartnerName} · Pricing v{p.pricingVersion}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                    <ShieldAlert className="w-3 h-3" /> Below Minimum Fee
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500 uppercase">Effective Quote</div>
                    <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {p.calculation?.totalEffectiveFee !== null && p.calculation?.totalEffectiveFee !== undefined
                        ? `${p.currency} ${Math.round(p.calculation.totalEffectiveFee).toLocaleString('en-US')}`
                        : 'Restricted'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500 uppercase">Applicable Minimum</div>
                    <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {p.calculation?.totalApplicableMinFee !== null && p.calculation?.totalApplicableMinFee !== undefined
                        ? `${p.currency} ${Math.round(p.calculation.totalApplicableMinFee).toLocaleString('en-US')}`
                        : 'Restricted'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500 uppercase">History</div>
                    <div className="font-mono text-slate-700 dark:text-slate-300">{p.approvals.length} event(s)</div>
                  </div>
                </div>

                {canVote && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <input
                      value={commentsById[p.id] ?? ''}
                      onChange={(e) => setCommentsById((prev) => ({ ...prev, [p.id]: e.target.value }))}
                      placeholder="Reviewer comments (audit-logged)..."
                      className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(p.id, 'returned')}
                      className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700"
                    >
                      Return
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(p.id, 'rejected')}
                      className="px-3 py-1.5 text-xs rounded bg-rose-700 text-white flex items-center gap-1"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(p.id, 'approved')}
                      className="px-3 py-1.5 text-xs rounded bg-emerald-700 text-white flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                    </button>
                  </div>
                )}

                {p.approvals.length > 0 && (
                  <div className="pt-2 space-y-1">
                    {p.approvals.slice(0, 4).map((ap) => (
                      <div key={ap.id} className="text-[11px] text-slate-500 flex items-center justify-between gap-2">
                        <span>
                          {ap.stage.replace('_', ' ')} · <strong>{ap.decision}</strong> by {ap.reviewerName} (v{ap.pricingVersion})
                          {ap.invalidated ? ' · [invalidated]' : ''}
                        </span>
                        <span className="font-mono">{formatGstDateTime(ap.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface AdminRateCard {
  id: string;
  entryKind: 'grade_default' | 'individual';
  displayName: string;
  grade: string;
  office: string;
  currency: string;
  standardHourlyRate: number | null;
  gradeAvgHourlyCost?: number;
  actualHourlyCost?: number;
  bioSummary: string;
  isBaselinePlaceholder?: boolean;
}

interface AdminIntegrationConfig {
  sharePointEnabled: boolean;
  sharePointRetrieveEnabled: boolean;
  sharePointSaveEnabled: boolean;
  sharePointBaseFolder: string;
  approvedFolders: string[];
  aiEnabled: boolean;
  aiConfigured: boolean;
  sharePointConfigured: boolean;
}

export function ProposalAdminView({ activeUserId }: { activeUserId: string }) {
  const [summary, setSummary] = useState<{
    totalProposals: number;
    byStatus: Record<string, number>;
    byPractice: Record<string, number>;
  } | null>(null);
  const [rates, setRates] = useState<AdminRateCard[]>([]);
  const [cfg, setCfg] = useState<AdminIntegrationConfig | null>(null);
  const [foldersText, setFoldersText] = useState('');
  const [canViewCosts, setCanViewCosts] = useState(false);
  const [canManageRates, setCanManageRates] = useState(false);
  const [canManageRiskMatrix, setCanManageRiskMatrix] = useState(false);
  const [riskMatrix, setRiskMatrix] = useState<ProposalRiskMatrixConfig>(DEFAULT_PROPOSAL_RISK_MATRIX);
  const [previewAnswers, setPreviewAnswers] = useState<RiskAnswerMap>(() =>
    getDefaultRiskAnswers(DEFAULT_PROPOSAL_RISK_MATRIX)
  );
  const [riskDirty, setRiskDirty] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{
        summary: { totalProposals: number; byStatus: Record<string, number>; byPractice: Record<string, number> };
        rateCards: AdminRateCard[];
        integrationConfig: AdminIntegrationConfig;
        riskMatrix?: ProposalRiskMatrixConfig;
        canViewStaffCosts: boolean;
        canManageRates: boolean;
        canManageRiskMatrix?: boolean;
      }>('/api/proposal-admin/overview', activeUserId);
      setSummary(res.summary);
      setRates(res.rateCards ?? []);
      setCfg(res.integrationConfig);
      setFoldersText((res.integrationConfig?.approvedFolders ?? []).join(', '));
      setCanViewCosts(Boolean(res.canViewStaffCosts));
      setCanManageRates(Boolean(res.canManageRates));
      setCanManageRiskMatrix(Boolean(res.canManageRiskMatrix));
      if (res.riskMatrix && Array.isArray(res.riskMatrix.questions) && res.riskMatrix.questions.length > 0) {
        setRiskMatrix(res.riskMatrix);
        setPreviewAnswers(getDefaultRiskAnswers(res.riskMatrix));
        setRiskDirty(false);
      }
    } catch (err) {
      setFeedback((err as Error).message);
    }
  }, [activeUserId]);

  useEffect(() => {
    void load();
  }, [load]);

  const previewBreakdown = useMemo(
    () => computeRiskBreakdown(previewAnswers, riskMatrix),
    [previewAnswers, riskMatrix]
  );

  const maxPossibleRawPct = useMemo(
    () =>
      Number(
        riskMatrix.questions
          .filter((q) => q.active)
          .reduce((sum, q) => sum + Math.max(0, ...q.options.map((o) => Number(o.pct) || 0)), 0)
          .toFixed(2)
      ),
    [riskMatrix]
  );

  function mutateRiskMatrix(updater: (prev: ProposalRiskMatrixConfig) => ProposalRiskMatrixConfig) {
    setRiskMatrix((prev) => updater(prev));
    setRiskDirty(true);
  }

  function addRiskQuestion() {
    const idx = riskMatrix.questions.length + 1;
    const newId = `factor_${Date.now().toString(36)}_${idx}`;
    const nextQ: ProposalRiskQuestion = {
      id: newId,
      title: `New Risk Factor ${idx}`,
      question: 'Describe the question reviewers should answer.',
      description: 'Brief guidance on how to rate this factor.',
      kind: 'standard',
      defaultOptionId: 'low',
      active: true,
      options: [
        { id: 'low', label: 'Low', pct: 0 },
        { id: 'medium', label: 'Medium', pct: 1.0 },
        { id: 'high', label: 'High', pct: 2.0 },
      ],
    };
    mutateRiskMatrix((prev) => ({ ...prev, questions: [...prev.questions, nextQ] }));
    setPreviewAnswers((prev) => ({ ...prev, [newId]: 'low' }));
  }

  function moveRiskQuestion(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= riskMatrix.questions.length) return;
    mutateRiskMatrix((prev) => {
      const next = [...prev.questions];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return { ...prev, questions: next };
    });
  }

  function deleteRiskQuestion(index: number) {
    const targetQ = riskMatrix.questions[index];
    if (!targetQ || riskMatrix.questions.length <= 1) return;
    mutateRiskMatrix((prev) => ({
      ...prev,
      questions: prev.questions.filter((_, i) => i !== index),
    }));
    setPreviewAnswers((prev) => {
      const next = { ...prev };
      delete next[targetQ.id];
      return next;
    });
  }

  function updateRiskQuestion(index: number, patch: Partial<ProposalRiskQuestion>) {
    mutateRiskMatrix((prev) => ({
      ...prev,
      questions: prev.questions.map((q, i) => (i === index ? { ...q, ...patch } : q)),
    }));
  }

  function addRiskOption(qIndex: number) {
    const q = riskMatrix.questions[qIndex];
    if (!q || q.options.length >= 10) return;
    const optId = `opt_${Date.now().toString(36)}_${q.options.length + 1}`;
    updateRiskQuestion(qIndex, {
      options: [...q.options, { id: optId, label: `Option ${q.options.length + 1}`, pct: 0 }],
    });
  }

  function removeRiskOption(qIndex: number, optIndex: number) {
    const q = riskMatrix.questions[qIndex];
    if (!q || q.options.length <= 2) return;
    const removed = q.options[optIndex];
    const nextOptions = q.options.filter((_, i) => i !== optIndex);
    const nextDefault =
      q.defaultOptionId === removed.id ? nextOptions[0].id : q.defaultOptionId;
    updateRiskQuestion(qIndex, { options: nextOptions, defaultOptionId: nextDefault });
    setPreviewAnswers((prev) =>
      prev[q.id] === removed.id ? { ...prev, [q.id]: nextDefault } : prev
    );
  }

  function updateRiskOption(
    qIndex: number,
    optIndex: number,
    patch: { label?: string; pct?: number }
  ) {
    const q = riskMatrix.questions[qIndex];
    if (!q) return;
    const nextOptions = q.options.map((o, i) => (i === optIndex ? { ...o, ...patch } : o));
    updateRiskQuestion(qIndex, { options: nextOptions });
  }

  function resetRiskMatrixToDefaults() {
    setRiskMatrix({
      ...DEFAULT_PROPOSAL_RISK_MATRIX,
      questions: DEFAULT_PROPOSAL_RISK_MATRIX.questions.map((q) => ({
        ...q,
        options: q.options.map((o) => ({ ...o })),
      })),
    });
    setPreviewAnswers(getDefaultRiskAnswers(DEFAULT_PROPOSAL_RISK_MATRIX));
    setRiskDirty(true);
    setFeedback('Loaded default 7-factor Risk Matrix (cap 12.5%). Click "Save Risk Matrix" to apply.');
  }

  async function saveRiskMatrix() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; riskMatrix: ProposalRiskMatrixConfig }>(
        '/api/proposal-admin/risk-matrix',
        activeUserId,
        {
          method: 'PUT',
          body: JSON.stringify({ riskMatrix }),
        }
      );
      if (res.riskMatrix) {
        setRiskMatrix(res.riskMatrix);
        setPreviewAnswers(getDefaultRiskAnswers(res.riskMatrix));
      }
      setRiskDirty(false);
      setFeedback('Risk assessment matrix saved and applied to all proposals.');
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveRate(rc: AdminRateCard) {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest('/api/proposal-admin/rates', activeUserId, {
        method: 'PUT',
        body: JSON.stringify(rc),
      });
      setFeedback(`Saved rate card for ${rc.displayName}.`);
      await load();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveIntegrations() {
    if (!cfg) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest('/api/proposal-admin/integrations', activeUserId, {
        method: 'PUT',
        body: JSON.stringify({
          sharePointEnabled: cfg.sharePointEnabled,
          sharePointRetrieveEnabled: cfg.sharePointRetrieveEnabled,
          sharePointSaveEnabled: cfg.sharePointSaveEnabled,
          sharePointBaseFolder: cfg.sharePointBaseFolder,
          approvedFolders: foldersText.split(',').map((s) => s.trim()).filter(Boolean),
          aiEnabled: cfg.aiEnabled,
        }),
      });
      setFeedback('Proposal SharePoint & AI integration settings saved.');
      await load();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Proposal Administration &amp; Rates</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Reporting, Individual Rates &amp; grade-average assumptions, SharePoint proposal folders, and Gemini AI availability.
        </p>
      </div>

      {feedback && (
        <div className="p-3 rounded-md border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-xs text-sky-900 dark:text-sky-200">
          {feedback}
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
            <div className="text-[10px] uppercase text-slate-500">Total</div>
            <div className="text-2xl font-semibold font-mono text-slate-900 dark:text-slate-100">{summary.totalProposals}</div>
          </div>
          {(['draft', 'sent', 'won', 'lost'] as const).map((k) => (
            <div key={k} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
              <div className="text-[10px] uppercase text-slate-500">{k}</div>
              <div className="text-2xl font-semibold font-mono text-slate-900 dark:text-slate-100">{summary.byStatus[k] ?? 0}</div>
            </div>
          ))}
        </div>
      )}

      {/* SharePoint & AI Settings */}
      {cfg && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <SlidersHorizontal className="w-4 h-4 text-[#B8934A]" />
              <span>SharePoint &amp; AI Integration Controls</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveIntegrations()}
              className="px-3 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" /> Save Settings
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cfg.sharePointEnabled}
                onChange={(e) => setCfg({ ...cfg, sharePointEnabled: e.target.checked })}
              />
              <span>Enable SharePoint Proposal Library ({cfg.sharePointConfigured ? 'Configured' : 'Needs env vars'})</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cfg.aiEnabled}
                onChange={(e) => setCfg({ ...cfg, aiEnabled: e.target.checked })}
              />
              <span>Enable Gemini AI Drafting Assist ({cfg.aiConfigured ? 'Key present' : 'Key missing'})</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cfg.sharePointRetrieveEnabled}
                onChange={(e) => setCfg({ ...cfg, sharePointRetrieveEnabled: e.target.checked })}
              />
              <span>Allow precedent browsing &amp; search</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cfg.sharePointSaveEnabled}
                onChange={(e) => setCfg({ ...cfg, sharePointSaveEnabled: e.target.checked })}
              />
              <span>Allow non-overwriting PPTX archiving</span>
            </label>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">
                Base Proposal Folder (relative to Shared Documents or paste full SharePoint URL)
              </label>
              <input
                value={cfg.sharePointBaseFolder}
                onChange={(e) => setCfg({ ...cfg, sharePointBaseFolder: e.target.value })}
                placeholder="Proposal Templates & Toolkit/Precedent Proposals"
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Approved Practice Folders (comma-separated)</label>
              <input
                value={foldersText}
                onChange={(e) => setFoldersText(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>
        </div>
      )}

      {/* Risk Assessment Matrix Builder */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <ShieldAlert className="w-4 h-4 text-[#B8934A]" />
              <span>Risk Assessment Matrix Builder</span>
              {riskDirty && (
                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                  Unsaved changes
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Configure risk questions, option labels, percentage premiums, Client Type syncing, and the overall cap applied to every proposal.
              {riskMatrix.updatedAt && (
                <span className="ml-2 font-mono text-[10px] text-slate-400">
                  Last saved {formatGstDateTime(riskMatrix.updatedAt)}
                  {riskMatrix.updatedBy ? ` by ${riskMatrix.updatedBy}` : ''}
                </span>
              )}
            </p>
          </div>
          {canManageRiskMatrix ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={resetRiskMatrixToDefaults}
                className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset to Defaults
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={addRiskQuestion}
                className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Question
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveRiskMatrix()}
                className="px-3 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" /> Save Risk Matrix
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
              <Lock className="w-3 h-3" /> View only
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <label className="block text-[10px] uppercase tracking-wide text-slate-500 mb-1">
              Total Risk Cap (%)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.5"
                min={0}
                max={50}
                disabled={!canManageRiskMatrix}
                value={riskMatrix.maxCapPct}
                onChange={(e) => {
                  const val = Math.max(0, Math.min(50, Number(e.target.value) || 0));
                  mutateRiskMatrix((prev) => ({ ...prev, maxCapPct: val }));
                }}
                className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm font-semibold disabled:opacity-60"
              />
              <span className="text-[11px] text-slate-500">Default 12.5%</span>
            </div>
          </div>
          <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Active Questions</div>
            <div className="text-lg font-mono font-semibold text-slate-900 dark:text-slate-100">
              {riskMatrix.questions.filter((q) => q.active).length}{' '}
              <span className="text-xs font-normal text-slate-500">
                of {riskMatrix.questions.length}
              </span>
            </div>
          </div>
          <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Max Uncapped Sum</div>
            <div className="text-lg font-mono font-semibold text-slate-900 dark:text-slate-100">
              {maxPossibleRawPct.toFixed(1)}%
              {maxPossibleRawPct > riskMatrix.maxCapPct && (
                <span className="ml-2 text-[11px] font-normal text-amber-700 dark:text-amber-400">
                  capped at {riskMatrix.maxCapPct.toFixed(1)}%
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {riskMatrix.questions.map((q, qIdx) => (
            <div
              key={q.id}
              className={`rounded-md border p-3.5 space-y-3 transition-colors ${
                q.active
                  ? 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/50'
                  : 'border-dashed border-slate-300 dark:border-slate-800 bg-slate-100/40 dark:bg-slate-950/20 opacity-75'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    Q{qIdx + 1}
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!canManageRiskMatrix}
                      checked={q.active}
                      onChange={(e) => updateRiskQuestion(qIdx, { active: e.target.checked })}
                    />
                    Active
                  </label>
                  <label
                    className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300"
                    title="Shown as the Client Type dropdown in Client Details (locked for existing 3E clients, editable for new clients) and automatically included in the total Risk Assessment percentage"
                  >
                    <input
                      type="checkbox"
                      disabled={!canManageRiskMatrix}
                      checked={q.kind === 'client_type'}
                      onChange={(e) =>
                        updateRiskQuestion(qIdx, {
                          kind: e.target.checked ? 'client_type' : 'standard',
                        })
                      }
                    />
                    Client Type dropdown factor
                  </label>
                </div>
                {canManageRiskMatrix && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={qIdx === 0}
                      onClick={() => moveRiskQuestion(qIdx, -1)}
                      title="Move up"
                      className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 hover:bg-white dark:hover:bg-slate-900"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={qIdx === riskMatrix.questions.length - 1}
                      onClick={() => moveRiskQuestion(qIdx, 1)}
                      title="Move down"
                      className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 hover:bg-white dark:hover:bg-slate-900"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={riskMatrix.questions.length <= 1}
                      onClick={() => deleteRiskQuestion(qIdx)}
                      title="Delete question"
                      className="p-1 rounded border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 disabled:opacity-30 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">Title</label>
                  <input
                    disabled={!canManageRiskMatrix}
                    value={q.title}
                    onChange={(e) => updateRiskQuestion(qIdx, { title: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">Question prompt</label>
                  <input
                    disabled={!canManageRiskMatrix}
                    value={q.question}
                    onChange={(e) => updateRiskQuestion(qIdx, { question: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">Description</label>
                  <input
                    disabled={!canManageRiskMatrix}
                    value={q.description}
                    onChange={(e) => updateRiskQuestion(qIdx, { description: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wide text-slate-500">
                    Answer Options &amp; Risk % Weights
                  </span>
                  {canManageRiskMatrix && q.options.length < 10 && (
                    <button
                      type="button"
                      onClick={() => addRiskOption(qIdx)}
                      className="text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline flex items-center gap-0.5"
                    >
                      <Plus className="w-3 h-3" /> Add Option
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {q.options.map((opt, optIdx) => (
                    <div
                      key={opt.id}
                      className="flex items-center gap-1.5 p-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs"
                    >
                      <input
                        type="radio"
                        name={`default-opt-${q.id}`}
                        title="Default option"
                        disabled={!canManageRiskMatrix}
                        checked={q.defaultOptionId === opt.id}
                        onChange={() => updateRiskQuestion(qIdx, { defaultOptionId: opt.id })}
                      />
                      <input
                        disabled={!canManageRiskMatrix}
                        value={opt.label}
                        placeholder="Label"
                        onChange={(e) =>
                          updateRiskOption(qIdx, optIdx, { label: e.target.value })
                        }
                        className="flex-1 min-w-0 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 disabled:opacity-60"
                      />
                      <input
                        type="number"
                        step="0.5"
                        min={0}
                        max={50}
                        disabled={!canManageRiskMatrix}
                        value={opt.pct}
                        onChange={(e) =>
                          updateRiskOption(qIdx, optIdx, {
                            pct: Math.max(0, Math.min(50, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-16 px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-right disabled:opacity-60"
                      />
                      <span className="text-[10px] text-slate-400">%</span>
                      {canManageRiskMatrix && q.options.length > 2 && (
                        <button
                          type="button"
                          onClick={() => removeRiskOption(qIdx, optIdx)}
                          title="Remove option"
                          className="p-1 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Live Interactive Preview Calculator */}
        <div className="rounded-md border border-[#1E3A5F]/20 dark:border-sky-900/60 bg-slate-50/70 dark:bg-slate-950/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Live Risk Calculation Preview
              </div>
              <div className="text-[11px] text-slate-500">
                Rate each factor to verify total risk premium (capped at {riskMatrix.maxCapPct.toFixed(1)}%).
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Calculated risk</div>
              <div className="flex items-baseline justify-end gap-2">
                <span className="text-lg font-mono font-semibold text-[#1E3A5F] dark:text-sky-400">
                  {previewBreakdown.cappedTotalPct.toFixed(1)}%
                </span>
                {previewBreakdown.isCapped && (
                  <span className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                    (raw {previewBreakdown.rawTotalPct.toFixed(1)}% capped at {previewBreakdown.maxCapPct.toFixed(1)}%)
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {riskMatrix.questions
              .filter((q) => q.active)
              .map((q) => {
                const selected = previewAnswers[q.id] ?? q.defaultOptionId;
                return (
                  <div
                    key={`preview-${q.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100">{q.title}</div>
                      <div className="text-[10px] text-slate-500 truncate">{q.question}</div>
                    </div>
                    <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 overflow-hidden">
                      {q.options.map((opt) => {
                        const active = selected === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              setPreviewAnswers((prev) => ({ ...prev, [q.id]: opt.id }))
                            }
                            className={`px-2 py-1 text-[11px] font-medium transition-colors ${
                              active
                                ? 'bg-[#1E3A5F] text-white'
                                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Individual Rates & Grade Defaults */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <span>Rate Cards &amp; Grade-Average Baseline</span>
          </div>
          {!canViewCosts && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-900">
              <Lock className="w-3 h-3" /> Staff costs masked (explicit opt-in required)
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[11px] text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2 pr-3">Name / Grade</th>
                <th className="py-2 px-2">Type</th>
                <th className="py-2 px-2">Std Rate (USD/h)</th>
                {canViewCosts && <th className="py-2 px-2">Grade Avg Cost</th>}
                {canViewCosts && <th className="py-2 px-2">Actual Cost</th>}
                <th className="py-2 pl-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rates.map((rc, idx) => (
                <tr key={rc.id}>
                  <td className="py-2 pr-3">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {rc.displayName}
                      {rc.isBaselinePlaceholder && (
                        <span className="ml-2 text-[9px] font-mono uppercase text-amber-700 dark:text-amber-400">
                          Baseline
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">{rc.grade}</div>
                  </td>
                  <td className="py-2 px-2 font-mono text-[10px] uppercase text-slate-500">{rc.entryKind.replace('_', ' ')}</td>
                  <td className="py-2 px-2">
                    <input
                      type="number"
                      disabled={!canManageRates || rc.standardHourlyRate === null}
                      value={rc.standardHourlyRate ?? ''}
                      placeholder="Hidden"
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setRates((prev) => prev.map((x, i) => (i === idx ? { ...x, standardHourlyRate: val } : x)));
                      }}
                      className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono disabled:opacity-60"
                    />
                  </td>
                  {canViewCosts && (
                    <td className="py-2 px-2">
                      <input
                        type="number"
                        disabled={!canManageRates}
                        value={rc.gradeAvgHourlyCost ?? 0}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setRates((prev) => prev.map((x, i) => (i === idx ? { ...x, gradeAvgHourlyCost: val } : x)));
                        }}
                        className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </td>
                  )}
                  {canViewCosts && (
                    <td className="py-2 px-2">
                      <input
                        type="number"
                        disabled={!canManageRates}
                        value={rc.actualHourlyCost ?? 0}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setRates((prev) => prev.map((x, i) => (i === idx ? { ...x, actualHourlyCost: val } : x)));
                        }}
                        className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </td>
                  )}
                  <td className="py-2 pl-2 text-right">
                    {canManageRates && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void saveRate(rc)}
                        className="px-2.5 py-1 rounded bg-[#1E3A5F] text-white text-[11px]"
                      >
                        Save
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
