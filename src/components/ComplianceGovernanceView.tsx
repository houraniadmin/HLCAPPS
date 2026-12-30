import { Archive, CheckCircle2, EyeOff, FlaskConical, Lock, Save, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { userHasRole } from '../lib/roles';
import { MlroRestrictedCase, RiskFactorConfig } from '../types/domain';
import { DocumentRenewalQueuePanel } from './DocumentRenewalQueuePanel';
import { DynamicFormBuilderModule } from './DynamicFormBuilderModule';
import { SynonymLibraryModule } from './SynonymLibraryModule';

interface ComplianceGovernanceViewProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

export function ComplianceGovernanceView({ data, onRefresh }: ComplianceGovernanceViewProps) {
  type ComplianceSubTab = 'governance_settings' | 'forms_slas' | 'synonyms' | 'risk_settings' | 'rules' | 'renewals' | 'mlro_vault';
  const [subTab, setSubTab] = useState<ComplianceSubTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_compliance_subtab') as ComplianceSubTab | null;
      const valid: ComplianceSubTab[] = ['governance_settings', 'forms_slas', 'synonyms', 'risk_settings', 'rules', 'renewals', 'mlro_vault'];
      return saved && valid.includes(saved) ? saved : 'governance_settings';
    } catch {
      return 'governance_settings';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_compliance_subtab', subTab);
    } catch {
      // ignore
    }
  }, [subTab]);
  const [fourEyesEnabled, setFourEyesEnabled] = useState(data.complianceSettings.fourEyesReviewEnabled);
  const [claimingEnabled, setClaimingEnabled] = useState(data.complianceSettings.personalTaskClaimingEnabled);
  const [urgentCapHours, setUrgentCapHours] = useState(data.complianceSettings.urgentOpeningHoursCap);
  const [showArabicFields, setShowArabicFields] = useState(Boolean(data.complianceSettings.showArabicFields));
  useEffect(() => {
    setFourEyesEnabled(data.complianceSettings.fourEyesReviewEnabled);
    setClaimingEnabled(data.complianceSettings.personalTaskClaimingEnabled);
    setUrgentCapHours(data.complianceSettings.urgentOpeningHoursCap);
    setShowArabicFields(Boolean(data.complianceSettings.showArabicFields));
  }, [
    data.complianceSettings.fourEyesReviewEnabled,
    data.complianceSettings.personalTaskClaimingEnabled,
    data.complianceSettings.urgentOpeningHoursCap,
    data.complianceSettings.showArabicFields,
  ]);
  const publishedModel = data.riskModels.find((m) => m.status === 'published') ?? data.riskModels[0];
  const draftModel = data.riskModels.find((m) => m.status === 'draft');

  const [editableFactors, setEditableFactors] = useState<RiskFactorConfig[]>(
    () => structuredClone((draftModel ?? publishedModel).factors)
  );
  const [lowMax, setLowMax] = useState<number>((draftModel ?? publishedModel).bands.lowMax);
  const [mediumMax, setMediumMax] = useState<number>((draftModel ?? publishedModel).bands.mediumMax);
  const [changeReason, setChangeReason] = useState('Annual UAE Cabinet Resolution No. 134 calibration');
  const [backtestResults, setBacktestResults] = useState<Array<{
    referenceNumber: string;
    title: string;
    currentScore: number;
    currentBand: string;
    draftScore: number;
    draftBand: string;
    changed: boolean;
  }> | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);

  // MLRO case editor
  const [mlroNotes, setMlroNotes] = useState<Record<string, string>>({});

  function updateOptionPoints(factorId: string, optionId: string, points: number) {
    setEditableFactors((prev) =>
      prev.map((f) =>
        f.id === factorId
          ? {
              ...f,
              options: f.options.map((o) => (o.id === optionId ? { ...o, points } : o)),
            }
          : f
      )
    );
  }

  function toggleRetireOption(factorId: string, optionId: string) {
    setEditableFactors((prev) =>
      prev.map((f) =>
        f.id === factorId
          ? {
              ...f,
              options: f.options.map((o) => (o.id === optionId ? { ...o, retired: !o.retired } : o)),
            }
          : f
      )
    );
  }

  async function saveDraft() {
    setFeedback(null);
    try {
      await apiRequest('/api/config/risk-model/draft', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          factors: editableFactors,
          bands: { lowMax, mediumMax, highMax: 100 },
          changeReason,
        }),
      });
      setFeedback({
        type: 'success',
        msg: 'Draft risk model saved. Run Impact Backtest, then switch to a second Compliance/GC user to publish.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function runBacktest() {
    setFeedback(null);
    try {
      const res = await apiRequest<{
        comparisons: Array<{
          referenceNumber: string;
          title: string;
          currentScore: number;
          currentBand: string;
          draftScore: number;
          draftBand: string;
          changed: boolean;
        }>;
      }>('/api/config/risk-model/backtest', data.activeUser.id, {
        method: 'POST',
      });
      setBacktestResults(res.comparisons);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function publishDraft() {
    setFeedback(null);
    try {
      await apiRequest('/api/config/risk-model/publish', data.activeUser.id, {
        method: 'POST',
      });
      setFeedback({
        type: 'success',
        msg: 'New Risk Model version published via Maker-Checker approval.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  async function updateMlroCase(c: MlroRestrictedCase, status: MlroRestrictedCase['status']) {
    setFeedback(null);
    try {
      await apiRequest(`/api/mlro/${c.id}`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          status,
          legalProfessionalSecrecyAssessment: mlroNotes[c.id] || c.legalProfessionalSecrecyAssessment,
        }),
      });
      setFeedback({ type: 'success', msg: `MLRO restricted case ${c.id} updated.` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  const nowMs = Date.now();
  const isActiveMlroDelegate = data.delegations.some((d) => {
    if (!d.active || d.toUserId !== data.activeUser.id) return false;
    const fromUser = data.personas.find((p) => p.id === d.fromUserId);
    return (
      userHasRole(fromUser, 'compliance_mlro') &&
      new Date(d.startsAt).getTime() <= nowMs &&
      new Date(d.expiresAt).getTime() >= nowMs
    );
  });

  const isMlroAllowed = userHasRole(data.activeUser, 'compliance_mlro') || isActiveMlroDelegate;

  async function saveGovernanceSettings() {
    setFeedback(null);
    try {
      await apiRequest('/api/settings/compliance', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          fourEyesReviewEnabled: fourEyesEnabled,
          personalTaskClaimingEnabled: claimingEnabled,
          urgentOpeningHoursCap: Number(urgentCapHours) || 72,
          strictMlroIsolation: true,
          showArabicFields,
        }),
      });
      setFeedback({ type: 'success', msg: 'Global compliance governance settings persisted and audit-logged.' });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Compliance Settings, Rules & MLRO Restricted Store
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Four-Eyes & Queue governance toggles, versioned risk scoring (retire-not-delete), process rules, and isolated MLRO case vault.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              ['governance_settings', 'Governance Settings'],
              ['forms_slas', 'Form Builder & SLAs'],
              ['synonyms', `Synonyms (${data.synonyms.length})`],
              ['risk_settings', 'Risk Rating Settings'],
              ['rules', `Process Trigger Rules (${data.processRules.length})`],
              ['renewals', `Renewals & EA Queue (${(data.documentRenewalRequests ?? []).length})`],
              ['mlro_vault', 'MLRO Restricted Vault'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                subTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded border text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {subTab === 'governance_settings' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4" />
                <span>Queue Governance, Four-Eyes & Isolation Controls</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Last updated by {data.complianceSettings.updatedBy} on {formatGstDateTime(data.complianceSettings.updatedAt)}
              </p>
            </div>
            <button
              type="button"
              onClick={saveGovernanceSettings}
              className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Governance Toggles</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">Four-Eyes Review Mode</div>
                <p className="text-slate-500 mt-1">
                  Creator of a conflicts search or KYC screening check cannot review, disposition, or verify completion of that same check.
                </p>
              </div>
              <input
                type="checkbox"
                checked={fourEyesEnabled}
                onChange={(e) => setFourEyesEnabled(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#1E3A5F]"
              />
            </label>

            <label className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">Personal Task Claiming</div>
                <p className="text-slate-500 mt-1">
                  Analysts can claim unassigned queue items to their personal list (Claim / Release) to prevent duplicate conflicts or KYC work.
                </p>
              </div>
              <input
                type="checkbox"
                checked={claimingEnabled}
                onChange={(e) => setClaimingEnabled(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#1E3A5F]"
              />
            </label>

            <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg space-y-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100">Urgent Matter Opening Cap (Hours)</div>
              <p className="text-slate-500">
                Maximum pre-engagement window (requires GC approval, blocks billing, never bypasses sanctions).
              </p>
              <input
                type="number"
                min={12}
                max={168}
                value={urgentCapHours}
                onChange={(e) => setUrgentCapHours(Number(e.target.value))}
                className="w-28 px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
              />
            </div>

            <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-red-600" />
                <span>Strict MLRO Store Isolation (Non-Discretionary)</span>
              </div>
              <p className="text-slate-500">
                Enforced via PostgreSQL RLS (`mlro_restricted_cases`): strictly visible to `compliance_mlro` and active MLRO delegates. Read-only Auditors and standard admins are blocked.
              </p>
            </div>

            <label className="md:col-span-2 p-4 border border-slate-200 dark:border-slate-800 rounded-lg flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">Show Arabic Fields</div>
                <p className="text-slate-500 mt-1">
                  Display Arabic legal name inputs, Arabic field labels, and stored Arabic names across intake, party directory, workbench, and renewal views. When Off (default), Arabic data remains preserved in the database and active for backend search and Elite 3E sync.
                </p>
              </div>
              <input
                type="checkbox"
                checked={showArabicFields}
                onChange={(e) => setShowArabicFields(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#1E3A5F]"
              />
            </label>
          </div>
        </div>
      )}

      {subTab === 'risk_settings' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Active Published Model: <span className="font-mono">{publishedModel.version}</span>
                  {draftModel && (
                    <span className="ml-2 text-amber-600 font-mono text-xs">
                      · Draft Pending Approval: {draftModel.version} (Maker: {draftModel.createdBy})
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Compliance drafts changes and a second Compliance / GC officer approves. Retire options rather than deleting so past assessments stay readable.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={saveDraft}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Draft Version</span>
                </button>
                <button
                  type="button"
                  onClick={runBacktest}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded flex items-center gap-1.5"
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>Impact Backtest</span>
                </button>
                {draftModel && (
                  <button
                    type="button"
                    onClick={publishDraft}
                    className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Publish Draft (2nd Approver)</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Low Band Max (0 to N)</label>
                <input
                  type="number"
                  value={lowMax}
                  onChange={(e) => setLowMax(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Medium Band Max ({lowMax + 1} to N)</label>
                <input
                  type="number"
                  value={mediumMax}
                  onChange={(e) => setMediumMax(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Version Change Reason</label>
                <input
                  type="text"
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>
            </div>
          </div>

          {backtestResults && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pre-Publish Impact Backtest Against Existing Requests
              </h3>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-4">Request</th>
                    <th className="py-2 pr-4">Published Rating</th>
                    <th className="py-2 pr-4">Draft Rating</th>
                    <th className="py-2">Impact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {backtestResults.map((row) => (
                    <tr key={row.referenceNumber}>
                      <td className="py-2 pr-4 font-mono">{row.referenceNumber}</td>
                      <td className="py-2 pr-4 font-mono tabular-nums">
                        {row.currentBand} ({row.currentScore})
                      </td>
                      <td className="py-2 pr-4 font-mono tabular-nums">
                        {row.draftBand} ({row.draftScore})
                      </td>
                      <td className={`py-2 font-medium ${row.changed ? 'text-amber-600' : 'text-slate-500'}`}>
                        {row.changed ? 'Rating Changed' : 'Unchanged'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="space-y-3">
            {editableFactors.map((factor) => (
              <div
                key={factor.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
              >
                <div className="flex justify-between items-center text-xs">
                  <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                    {factor.name}
                  </div>
                  <span className="text-slate-500">
                    Source: {factor.filledFrom} · Max {factor.maxPoints} pts
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  {factor.options.map((opt) => (
                    <div
                      key={opt.id}
                      className={`p-3 rounded border ${
                        opt.retired
                          ? 'border-slate-200 dark:border-slate-800 opacity-50 bg-slate-50 dark:bg-slate-950'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100">{opt.label}</span>
                        <input
                          type="number"
                          value={opt.points}
                          onChange={(e) => updateOptionPoints(factor.id, opt.id, Number(e.target.value))}
                          className="w-16 px-2 py-0.5 text-right font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded"
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">{opt.guidance}</p>
                      <div className="mt-2 flex items-center justify-between text-[11px]">
                        <span className="text-slate-400">Evidence: {opt.requiredEvidence}</span>
                        <button
                          type="button"
                          onClick={() => toggleRetireOption(factor.id, opt.id)}
                          className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 flex items-center gap-1"
                        >
                          <Archive className="w-3 h-3" />
                          <span>{opt.retired ? 'Restore' : 'Retire'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'rules' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                <th className="py-3 px-4">Rule ID</th>
                <th className="py-3 px-4">Process</th>
                <th className="py-3 px-4">Runs When</th>
                <th className="py-3 px-4">Exit Condition</th>
                <th className="py-3 px-4">Owner</th>
                <th className="py-3 px-4">Exception Route</th>
                <th className="py-3 px-4">Status / Version</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.processRules.map((rule) => (
                <tr key={rule.id} className={rule.active ? '' : 'opacity-50'}>
                  <td className="py-3 px-4 font-mono">{rule.id} ({rule.version})</td>
                  <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{rule.processName}</td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{rule.runsWhen}</td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{rule.exitCondition}</td>
                  <td className="py-3 px-4">{rule.ownerRole}</td>
                  <td className="py-3 px-4 text-red-700 dark:text-red-400">{rule.exceptionRoute}</td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => {
                        void apiRequest(`/api/config/process-rules/${rule.id}`, data.activeUser.id, {
                          method: 'PATCH',
                          body: JSON.stringify({ active: !rule.active }),
                        })
                          .then(() => {
                            setFeedback({ type: 'success', msg: `Rule ${rule.id} updated (version bumped).` });
                            onRefresh();
                          })
                          .catch((err) => setFeedback({ type: 'error', msg: (err as Error).message }));
                      }}
                      className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded whitespace-nowrap"
                    >
                      {rule.active ? 'Active (Retire)' : 'Retired (Restore)'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'mlro_vault' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
          {!isMlroAllowed ? (
            <div className="py-10 text-center space-y-2 max-w-md mx-auto">
              <EyeOff className="w-8 h-8 text-slate-400 mx-auto" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Restricted Compliance Store - Access Denied
              </h3>
              <p className="text-xs text-slate-500">
                Suspicious transaction assessments, sanctions freeze files, and goAML reports sit in a separate restricted store visible only to the Compliance Officer / MLRO and statutory audit scope. Switch role to MLRO to inspect.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-red-600" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    MLRO Restricted Store & Manual goAML Case Handling
                  </h3>
                </div>
                <span className="text-xs text-slate-500">
                  Federal Decree-Law No. 10 of 2025 · Manual goAML Submission Only
                </span>
              </div>

              {data.mlroCases.map((c) => (
                <div key={c.id} className="p-4 border border-red-200 dark:border-red-900/60 bg-red-50/30 dark:bg-red-950/10 rounded-md space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-red-600" />
                      <span>{c.id} · {c.subjectPartyName}</span>
                    </div>
                    <span className="font-mono uppercase text-red-700 dark:text-red-400">
                      {c.status.replace(/_/g, ' ')} · Linked: {c.linkedRequestRef}
                    </span>
                  </div>

                  <div>
                    <div className="font-medium text-slate-700 dark:text-slate-300">
                      goAML / EOCN Preparation Summary (Manual Submission):
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 mt-0.5">{c.goAmlDraftSummary}</p>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Legal Professional Secrecy Exemption Assessment:
                    </label>
                    <textarea
                      rows={2}
                      value={mlroNotes[c.id] ?? c.legalProfessionalSecrecyAssessment}
                      onChange={(e) => setMlroNotes((p) => ({ ...p, [c.id]: e.target.value }))}
                      className="w-full p-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <span className="text-slate-500">Updated {formatGstDateTime(c.updatedAt)}</span>
                    {isMlroAllowed && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => updateMlroCase(c, 'goaml_prepared')}
                          className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded font-medium"
                        >
                          Save goAML Draft
                        </button>
                        <button
                          type="button"
                          onClick={() => updateMlroCase(c, 'goaml_submitted_manual')}
                          className="px-3 py-1.5 bg-red-700 text-white rounded font-medium"
                        >
                          Record Manual goAML Submission
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'forms_slas' && (
        <DynamicFormBuilderModule data={data} onRefresh={onRefresh} />
      )}

      {subTab === 'synonyms' && (
        <SynonymLibraryModule data={data} onRefresh={onRefresh} />
      )}

      {subTab === 'renewals' && (
        <DocumentRenewalQueuePanel data={data} onRefresh={onRefresh} />
      )}
    </div>
  );
}
