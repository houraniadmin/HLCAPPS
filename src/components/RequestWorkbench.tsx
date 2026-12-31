import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSignature,
  GitBranch,
  Lock,
  MessageSquare,
  Play,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatAed, formatGstDateTime } from '../lib/api';
import { ConflictsWorkbenchTab } from './ConflictsWorkbenchTab';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';
import { Phase5KycPanel } from './Phase5KycPanel';
import { Phase6ApprovalsEngagementPanel } from './Phase6ApprovalsEngagementPanel';
import {
  HitDisposition,
  IntakeRequest,
  IssueClassification,
  RiskBand,
  ScreeningMatchDisposition,
} from '../types/domain';

interface RequestWorkbenchProps {
  data: BootstrapPayload;
  request: IntakeRequest;
  onBack: () => void;
  onRefresh: () => void;
  onOpenPortal?: (token: string) => void;
}

type WorkbenchTab = 'overview' | 'conflicts' | 'kyc' | 'risk' | 'approvals_opening';

export function RequestWorkbench({ data, request, onBack, onRefresh, onOpenPortal }: RequestWorkbenchProps) {
  const showArabicFields = Boolean(data.complianceSettings.showArabicFields);
  const [tab, setTab] = useState<WorkbenchTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_workbench_tab') as WorkbenchTab | null;
      const valid: WorkbenchTab[] = ['overview', 'conflicts', 'kyc', 'risk', 'approvals_opening'];
      return saved && valid.includes(saved) ? saved : 'overview';
    } catch {
      return 'overview';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_workbench_tab', tab);
    } catch {
      // ignore
    }
  }, [tab]);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Conflicts controls
  const [selectedHitIds, setSelectedHitIds] = useState<string[]>([]);
  const [dispReason, setDispReason] = useState('');
  const [dispClass, setDispClass] = useState<IssueClassification>('former_client');
  const [lawyerQueryText, setLawyerQueryText] = useState('');
  const [lawyerQueryTarget, setLawyerQueryTarget] = useState(
    data.personas.find((p) => p.role === 'responsible_partner')?.id ?? 'usr-rp-02'
  );
  const [replyText, setReplyText] = useState('');
  const [waiverTitle, setWaiverTitle] = useState('');
  const [waiverScope, setWaiverScope] = useState('');

  // Risk override controls
  const [overrideBand, setOverrideBand] = useState<RiskBand>('Medium');
  const [overrideReason, setOverrideReason] = useState('');

  // Approval controls
  const [approvalReason, setApprovalReason] = useState('');

  // Material change simulator
  const [showMaterialModal, setShowMaterialModal] = useState(false);
  const [matChangeType, setMatChangeType] = useState<'party' | 'owner' | 'jurisdiction' | 'scope'>('party');
  const [newPartyEn, setNewPartyEn] = useState('');
  const [newPartyAr, setNewPartyAr] = useState('');
  const [newJurisdiction, setNewJurisdiction] = useState(request.jurisdiction);
  const [newScope, setNewScope] = useState(request.scopeSummary ?? '');

  // Return for info requested (G1) & Side-state controls
  const [returnReason, setReturnReason] = useState('');
  const [showReturnBox, setShowReturnBox] = useState(false);
  const [sideStateTarget, setSideStateTarget] = useState<'On hold' | 'Withdrawn' | null>(null);
  const [sideStateReasonInput, setSideStateReasonInput] = useState('');

  // Conditional approval structured fields
  const [condTitle, setCondTitle] = useState('');
  const [condOwnerId, setCondOwnerId] = useState(data.personas[0]?.id ?? 'usr-rp-01');
  const [condDueDate, setCondDueDate] = useState('2027-01-15');
  const [condEvidence, setCondEvidence] = useState('');
  const [condConsequence, setCondConsequence] = useState<'block_billing' | 'suspend_matter' | 'escalate_gc' | 'freeze_workspace'>('block_billing');

  // Evidence pack viewer
  const [evidencePack, setEvidencePack] = useState<Record<string, unknown> | null>(null);

  const requestParties = request.parties
    .map((l) => ({
      link: l,
      party: data.parties.find((p) => p.id === l.partyId),
    }))
    .filter((x) => Boolean(x.party));

  async function runAction(fn: () => Promise<unknown>, successMsg: string) {
    setFeedback(null);
    setBusy(true);
    try {
      await fn();
      setFeedback({ type: 'success', msg: successMsg });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleExportEvidencePack() {
    setFeedback(null);
    try {
      const pack = await apiRequest<Record<string, unknown>>(
        `/api/requests/${request.id}/evidence-pack?format=json`,
        data.activeUser.id
      );
      setEvidencePack(pack);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  function downloadEvidenceJson() {
    if (!evidencePack) return;
    const blob = new Blob([JSON.stringify(evidencePack, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${request.referenceNumber}-evidence-pack.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const g2Passed = request.gates.find((g) => g.gate === 'G2')?.status === 'passed';
  const g3Passed = request.gates.find((g) => g.gate === 'G3')?.status === 'passed';
  const primaryKyc = request.kycRecords[0];

  return (
    <div className="space-y-6">
      {/* Top Action & Breadcrumb Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 flex items-center gap-1 mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Intake Queue</span>
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-sm font-semibold text-[#1E3A5F] dark:text-sky-400 tabular-nums">
              {request.referenceNumber}
            </span>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {request.jurisdiction === 'onshore' ? 'UAE Onshore' : request.jurisdiction}
              {request.office ? ` · ${request.office}` : ''}
              {' · '}{request.practice} · {formatAed(request.estimatedFeeAed)}
            </span>
            {request.fastTrackActive && (
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                · Fast Track Active
              </span>
            )}
            {request.fastTrackRevokedReason && (
              <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                · Fast Track Revoked
              </span>
            )}
          </div>
          <h1 className="mt-1 text-xl font-semibold text-slate-900 dark:text-slate-100">
            {request.title}
          </h1>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            State: <strong className="text-slate-800 dark:text-slate-200">{request.state}</strong>
            {' · '}RP: <strong className="text-slate-700 dark:text-slate-300">{request.responsiblePartnerName}</strong>
            {request.threeEClientNumber && (
              <span> · 3E Client: <span className="font-mono text-slate-700 dark:text-slate-300">{request.threeEClientNumber}</span></span>
            )}
            {request.threeEMatterNumber && (
              <span> · 3E Matter: <span className="font-mono text-slate-700 dark:text-slate-300">{request.threeEMatterNumber}</span></span>
            )}
            {request.sideState && (
              <span className="text-red-600 dark:text-red-400 font-semibold">
                {' '}· {request.sideState} ({request.sideStateReason})
              </span>
            )}
            {' '}· Pinned Workflow: <span className="font-mono">{request.pinnedVersions.workflowVersion}</span>
            {request.categoryVersionId && (
              <span> · Category Rule Ver: <span className="font-mono">{request.pinnedVersions.rulesVersion}</span></span>
            )}
            {' '}· Risk Model: <span className="font-mono">{request.pinnedVersions.riskModelVersion}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowMaterialModal((v) => !v)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>Add Party / Material Change</span>
          </button>
          <button
            type="button"
            onClick={handleExportEvidencePack}
            className="px-3 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>One-Click Evidence Pack</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {showMaterialModal && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Material Change Trigger (Automatically Reopens Affected Gates & Revokes Fast Track)
            </div>
            <select
              value={matChangeType}
              onChange={(e) => setMatChangeType(e.target.value as 'party' | 'owner' | 'jurisdiction' | 'scope')}
              className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <option value="party">Add / Edit Party (Reopens G2)</option>
              <option value="owner">Ownership / UBO Change (Reopens G2, G3, G4)</option>
              <option value="jurisdiction">Jurisdiction Change (Reopens G2, G3, G4)</option>
              <option value="scope">Scope Change (Reopens G2, G4)</option>
            </select>
          </div>
          {(matChangeType === 'party' || matChangeType === 'owner') && (
            <div className={`grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-2' : ''} gap-3`}>
              <input
                type="text"
                value={newPartyEn}
                onChange={(e) => setNewPartyEn(e.target.value)}
                placeholder={
                  matChangeType === 'owner'
                    ? showArabicFields ? 'New UBO / Shareholder Name (English)' : 'New UBO / Shareholder Name'
                    : showArabicFields ? 'New Adverse / Related Party Name (English)' : 'New Adverse / Related Party Name'
                }
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
              {showArabicFields && (
                <input
                  type="text"
                  dir="rtl"
                  value={newPartyAr}
                  onChange={(e) => setNewPartyAr(e.target.value)}
                  placeholder="الاسم بالعربية (اختياري)"
                  className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              )}
            </div>
          )}
          {matChangeType === 'jurisdiction' && (
            <select
              value={newJurisdiction}
              onChange={(e) => setNewJurisdiction(e.target.value as typeof request.jurisdiction)}
              className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <option value="onshore">UAE Onshore</option>
              <option value="DIFC">DIFC</option>
              <option value="ADGM">ADGM</option>
              <option value="KSA">KSA</option>
              <option value="other">Other Foreign Country</option>
            </select>
          )}
          {matChangeType === 'scope' && (
            <textarea
              rows={2}
              value={newScope}
              onChange={(e) => setNewScope(e.target.value)}
              placeholder="Describe updated legal scope..."
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowMaterialModal(false)}
              className="px-3 py-1.5 text-xs text-slate-600"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || ((matChangeType === 'party' || matChangeType === 'owner') && !newPartyEn.trim())}
              onClick={() => {
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/material-change`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({
                        changeType: matChangeType,
                        newPartyNameEn: newPartyEn || undefined,
                        newPartyNameAr: newPartyAr || undefined,
                        relationship: matChangeType === 'owner' ? 'related' : 'adverse',
                        newJurisdiction,
                        newScopeSummary: newScope,
                        changeDescription: `Material ${matChangeType} change applied post-intake`,
                      }),
                    }),
                  `Material ${matChangeType} change applied: affected checks reopened and Fast Track revoked.`
                );
                setShowMaterialModal(false);
                setNewPartyEn('');
                setNewPartyAr('');
              }}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md"
            >
              Apply Material Change & Reopen Checks
            </button>
          </div>
        </div>
      )}

      {evidencePack && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Compliance Evidence Pack - {request.referenceNumber}
              </h3>
              <p className="text-xs text-slate-500">
                Includes forms, search snapshot, hits, screening, explainable score, approvals, and rule versions in force.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={downloadEvidenceJson}
                className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md"
              >
                Download JSON Pack
              </button>
              <button
                type="button"
                onClick={() => setEvidencePack(null)}
                className="px-3 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-md"
              >
                Close
              </button>
            </div>
          </div>
          <pre className="max-h-64 overflow-auto p-3 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md">
            {JSON.stringify(evidencePack, null, 2)}
          </pre>
        </div>
      )}

      {/* Gate Lifecycle Progress Strip (G0–G8) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Lifecycle Gates (Enforced in Service Layer)
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {request.state === 'Draft' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'submit_g0' }),
                      }),
                    'Gate G0 passed: Request submitted for Triage.'
                  )
                }
                className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded"
              >
                Pass G0 & Submit
              </button>
            )}
            {request.state === 'Submitted' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setShowReturnBox((v) => !v)}
                  className="px-3 py-1 text-xs font-medium border border-amber-400 text-amber-800 dark:text-amber-300 rounded"
                >
                  Return (Info Requested)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () =>
                        apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({ action: 'pass_triage_g1' }),
                        }),
                      'Gate G1 Triage passed: Conflicts (G2) and KYC/Screening (G3) started in parallel.'
                    )
                  }
                  className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded"
                >
                  Pass G1 Triage (Start Parallel G2 & G3)
                </button>
              </>
            )}
            {['Triage', 'Conflicts review', 'KYC review', 'Risk assessment'].includes(request.state) && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'advance_to_approvals' }),
                      }),
                    'Gate G4 Risk Assessment completed and routed to Approvals.'
                  )
                }
                className={`px-3 py-1 text-xs font-medium rounded ${
                  g2Passed && g3Passed
                    ? 'bg-[#1E3A5F] text-white'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                Advance to G4/G5 Approvals (Requires G2 + G3)
              </button>
            )}
            {request.state === 'Open' && request.gates.find((g) => g.gate === 'G8')?.status !== 'passed' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'complete_post_opening_g8' }),
                      }),
                    'Gate G8 Post-Opening verified and closed.'
                  )
                }
                className="px-3 py-1 text-xs font-medium bg-emerald-700 text-white rounded"
              >
                Complete G8 Post-Opening
              </button>
            )}
            {request.sideState && request.sideState !== 'Rejected' && request.sideState !== 'Withdrawn' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'clear_side_state', reason: 'Resumed active workflow' }),
                      }),
                    'Cleared side state and resumed active workflow.'
                  )
                }
                className="px-3 py-1 text-xs font-medium border border-emerald-400 text-emerald-700 dark:text-emerald-300 rounded"
              >
                Resume Workflow
              </button>
            )}
            {request.state !== 'Open' && request.sideState !== 'Rejected' && request.sideState !== 'Withdrawn' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSideStateTarget(sideStateTarget === 'On hold' ? null : 'On hold')}
                  className="px-3 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded"
                >
                  Put on Hold
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSideStateTarget(sideStateTarget === 'Withdrawn' ? null : 'Withdrawn')}
                  className="px-3 py-1 text-xs font-medium border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 rounded"
                >
                  Withdraw
                </button>
              </>
            )}
          </div>
        </div>

        {sideStateTarget && (
          <div className="mb-3 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              {sideStateTarget === 'Withdrawn' ? 'Withdraw Request:' : 'Place Request on Hold:'}
            </span>
            <input
              type="text"
              value={sideStateReasonInput}
              onChange={(e) => setSideStateReasonInput(e.target.value)}
              placeholder={`Documented reason for ${sideStateTarget}...`}
              className="flex-1 min-w-[220px] px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
            />
            <button
              type="button"
              disabled={busy || !sideStateReasonInput.trim()}
              onClick={() => {
                const target = sideStateTarget;
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({
                        action: 'set_side_state',
                        sideState: target,
                        reason: sideStateReasonInput.trim(),
                      }),
                    }),
                  `Request updated to side-state: ${target}.`
                );
                setSideStateTarget(null);
                setSideStateReasonInput('');
              }}
              className={`px-3 py-1.5 text-white rounded font-medium ${
                sideStateTarget === 'Withdrawn' ? 'bg-red-700' : 'bg-[#1E3A5F]'
              }`}
            >
              Confirm {sideStateTarget}
            </button>
          </div>
        )}

        {showReturnBox && (
          <div className="mb-3 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Reason for returning incomplete request to Requester..."
              className="flex-1 min-w-[220px] px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded"
            />
            <button
              type="button"
              disabled={busy || !returnReason.trim()}
              onClick={() => {
                runAction(
                  () =>
                    apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, {
                      method: 'POST',
                      body: JSON.stringify({ action: 'return_info_requested', reason: returnReason }),
                    }),
                  'Returned request with side-state: Information Requested.'
                );
                setShowReturnBox(false);
                setReturnReason('');
              }}
              className="px-3 py-1.5 bg-amber-700 text-white rounded font-medium"
            >
              Confirm Return
            </button>
          </div>
        )}

        <div className="grid grid-cols-3 md:grid-cols-9 gap-2">
          {request.gates.map((g) => {
            const overdue =
              (g.status === 'in_progress' || g.status === 'blocked') &&
              new Date(g.slaDueAt).getTime() < Date.now();
            return (
              <div
                key={g.gate}
                title={g.exitCondition}
                className={`p-2.5 rounded border text-xs ${
                  g.status === 'passed'
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20'
                    : g.status === 'blocked' || overdue
                      ? 'border-red-300 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30'
                      : g.status === 'in_progress'
                        ? 'border-[#1E3A5F] dark:border-sky-700 bg-slate-50 dark:bg-slate-800/60'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between font-mono font-semibold tabular-nums">
                  <span>{g.gate}</span>
                  {g.status === 'passed' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                  {(g.status === 'blocked' || overdue) && <AlertTriangle className="w-3.5 h-3.5 text-red-600" />}
                  {g.status === 'skipped_na' && <span className="text-[10px] text-slate-500">N/A</span>}
                </div>
                <div className="mt-1 font-medium text-slate-900 dark:text-slate-100 truncate">{g.name}</div>
                <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {g.ownerRole} · {g.targetSlaHours}h
                </div>
                {overdue && (
                  <div className="mt-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
                    SLA Overdue
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {request.threeEClientNumber && (
        <Elite3EClientIntelStrip
          activeUserId={data.activeUser.id}
          clientNumber={request.threeEClientNumber}
          compact
        />
      )}

      {/* Role-Based Tailored Summary Strip */}
      <div className="bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-800 dark:text-slate-200">
            Role Summary ({data.activeUser.roleLabel})
          </div>
          <div className="text-slate-600 dark:text-slate-400">
            {data.activeUser.role === 'conflicts_analyst' || data.activeUser.role === 'conflicts_counsel'
              ? `${request.conflictRun?.hits.length ?? 0} conflicts hit(s) · ${request.conflictRun?.hits.filter((h) => h.disposition === 'pending').length ?? 0} pending disposition · Form ${request.pinnedVersions.formVersion ?? 'form-v2.1'}`
              : data.activeUser.role === 'kyc_analyst' || data.activeUser.role === 'compliance_mlro'
                ? `${request.kycRecords.length} client CDD record(s) · ${request.kycRecords.filter((k) => k.cddStatus === 'verified').length} verified · ${(request.structuredConditions ?? []).filter((c) => c.status !== 'satisfied').length} open condition(s)`
                : data.activeUser.role === 'finance' || data.activeUser.role === 'it_admin'
                  ? `3E Client/Matter: ${request.threeEClientNumber ?? 'Pending'} / ${request.threeEMatterNumber ?? 'Pending'} · Billing Validated: ${request.engagement.threeEBillingRulesValidatedByFinance ? 'Yes' : 'No'} · Urgent Billing Block: ${request.urgentOpening.billingBlocked ? 'Active' : 'No'}`
                  : `Risk: ${request.riskAssessment?.effectiveBand ?? 'Pending'} (${request.riskAssessment?.rawScore ?? 0}/100) · Engagement: ${request.engagement.status.replace(/_/g, ' ')} · Joint Clients: ${request.jointClients ? 'Yes' : 'No'}`}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('conflicts')}
            className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-800"
          >
            Conflicts Source
          </button>
          <button
            type="button"
            onClick={() => setTab('kyc')}
            className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-800"
          >
            KYC & Screening
          </button>
          <button
            type="button"
            onClick={() => setTab('approvals_opening')}
            className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-800"
          >
            Approvals & G7
          </button>
        </div>
      </div>

      {/* Workbench Segmented Navigation */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {(
          [
            ['overview', 'Summary & Parties'],
            ['conflicts', `Conflicts (G2) · ${request.conflictRun?.hits.length ?? 0}`],
            ['kyc', 'AML / KYC & Screening (G3)'],
            ['risk', `Risk & Rules (G4) · ${request.riskAssessment?.rawScore ?? 0}/100`],
            ['approvals_opening', 'Approvals, Engagement & Opening (G5–G7)'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === id
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Overview & Parties */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Linked Parties, Corporate Owners & Relationships
            </h2>
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {requestParties.map(({ link, party }) => (
                <div key={link.partyId} className="py-3 first:pt-0 last:pb-0 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <span className="font-medium text-sm text-slate-900 dark:text-slate-100">
                        {party!.nameEn}
                      </span>
                      {showArabicFields && party!.nameAr && (
                        <span className="ml-2 text-sm text-slate-600 dark:text-slate-300" dir="rtl">
                          {party!.nameAr}
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-mono text-slate-500">
                      Role: {link.relationship.toUpperCase()} · {party!.country}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Aliases: {party!.aliases.join(', ') || 'None'} · Former Names: {party!.formerNames.join(', ') || 'None'} · Licence/ID: {party!.identifiers.tradeLicenseOrPassport || 'Pending'}
                  </div>
                  {party!.ownersAndDirectors.length > 0 && (
                    <div className="mt-2 pl-3 border-l border-slate-200 dark:border-slate-700 space-y-1">
                      <div className="text-[11px] font-medium text-slate-500">
                        Corporate Tree / UBOs (&ge;25%) & Directors:
                      </div>
                      {party!.ownersAndDirectors.map((o) => (
                        <div key={o.id} className="text-xs flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-slate-300">
                          <span>
                            {o.nameEn} {showArabicFields && o.nameAr && <span className="text-slate-500">({o.nameAr})</span>} - {o.role.replace(/_/g, ' ')}
                            {o.ownershipPct !== undefined ? ` · ${o.ownershipPct}%` : ''}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {o.nationalityOrCountry} · {o.verified ? 'Verified' : 'Unverified'} · PEP: {o.pepStatus}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Mandate Governance Summary
            </h2>
            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Requester</dt>
                <dd className="font-medium">{request.requesterName}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Responsible Partner</dt>
                <dd className="font-medium">{request.responsiblePartnerName}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Confidentiality</dt>
                <dd className="font-medium">{request.confidentialityLevel}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Joint Clients</dt>
                <dd className="font-medium">{request.jointClients ? 'Yes (Separate CDD)' : 'No'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Retention Anchor</dt>
                <dd className="font-mono">{request.retentionYears}y · Legal Hold: {request.legalHold ? 'Active' : 'No'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">3E Client / Matter</dt>
                <dd className="font-mono">{request.threeEClientNumber ?? 'Pending'} / {request.threeEMatterNumber ?? 'Pending'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">iManage Workspace</dt>
                <dd className="font-mono">
                  {request.imanageWorkspaceId ?? (data.iManageConfig?.mode === 'deactivated' ? 'Deactivated (Deferred)' : 'Pending G7')}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Pinned Form / WF</dt>
                <dd className="font-mono">{request.pinnedVersions.formVersion ?? 'form-v2.1'} / {request.pinnedVersions.workflowVersion}</dd>
              </div>
              {request.categoryVersionId && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">Category Version</dt>
                  <dd className="font-mono">
                    {request.pinnedVersions.rulesVersion} ({request.evaluatedRulesLog?.filter((r) => r.matched).length ?? 0} rules matched)
                  </dd>
                </div>
              )}
            </dl>

            {request.proposedFieldUpdates && Object.keys(request.proposedFieldUpdates).length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
                <div className="font-semibold text-amber-800 dark:text-amber-300">
                  Proposed 3E Master Updates (Pending G7)
                </div>
                {Object.entries(request.proposedFieldUpdates).map(([fieldKey, entry]) => (
                  <div
                    key={fieldKey}
                    className="p-2 rounded border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20 text-[11px]"
                  >
                    <div className="font-mono text-slate-500 dark:text-slate-400">{fieldKey}</div>
                    <div>
                      <span className="line-through text-slate-500 mr-1.5">{String(entry.currentValue ?? '-')}</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{String(entry.proposedValue ?? '-')}</span>
                    </div>
                    {entry.reason && (
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">Reason: {entry.reason}</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {request.jointClients && request.jointClientConsents && request.jointClientConsents.length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Joint-Retainer Consent Tracking
                </div>
                {request.jointClientConsents.map((jc) => (
                  <div key={jc.partyId} className="flex items-center justify-between gap-2 p-2 bg-slate-50 dark:bg-slate-950 rounded border border-slate-200 dark:border-slate-800">
                    <span className="truncate">{jc.partyName}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () =>
                            apiRequest(`/api/requests/${request.id}/joint-consent`, data.activeUser.id, {
                              method: 'POST',
                              body: JSON.stringify({ partyId: jc.partyId, signed: !jc.consentSigned }),
                            }),
                          `Updated joint-retainer consent for ${jc.partyName}.`
                        )
                      }
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border ${
                        jc.consentSigned
                          ? 'border-emerald-300 text-emerald-700 dark:text-emerald-400'
                          : 'border-amber-300 text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {jc.consentSigned ? 'Signed' : 'Mark Signed'}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {(request.materialChangeHistory?.length ?? 0) > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
                <div className="font-semibold text-slate-800 dark:text-slate-200">Material Change History</div>
                {request.materialChangeHistory!.map((mh) => (
                  <div key={mh.id} className="text-[11px] text-slate-500">
                    • [{mh.changeType.toUpperCase()}] {mh.summary} - reopened {mh.reopenedGates.join(', ')} ({mh.changedBy})
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: 8-Step Conflicts Search & Clearance Workbench (G2) */}
      {tab === 'conflicts' && (
        <ConflictsWorkbenchTab
          request={request}
          data={data}
          busy={busy}
          runAction={runAction}
        />
      )}

      {/* TAB 3: AML / KYC & Bridger Screening (G3) */}
      {tab === 'kyc' && primaryKyc && (
        <Phase5KycPanel
          data={data}
          request={request}
          primaryKyc={primaryKyc}
          busy={busy}
          runAction={runAction}
          onOpenPortal={onOpenPortal}
        />
      )}

      {/* TAB 4: Explainable Risk Scoring & Process Trigger Rules (G4) */}
      {tab === 'risk' && request.riskAssessment && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Explainable 9-Factor Risk Assessment (Model {request.riskAssessment.modelVersion})
                </h2>
                <p className="text-xs text-slate-500">
                  Bands: Low 0–24 · Medium 25–49 · High 50–100 · Missing inputs score maximum factor points until resolved.
                </p>
              </div>
              <div className="text-right">
                <div className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {request.riskAssessment.rawScore}/100 · {request.riskAssessment.effectiveBand}
                </div>
                {request.riskAssessment.computedBand !== request.riskAssessment.effectiveBand && (
                  <div className="text-xs text-amber-600">
                    Computed: {request.riskAssessment.computedBand} (Overridden)
                  </div>
                )}
              </div>
            </div>

            {request.riskAssessment.triggeredOverrides.length > 0 && (
              <div className="mt-4 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded text-xs space-y-1 text-amber-900 dark:text-amber-300">
                <div className="font-semibold">Active Policy Overrides & Floors:</div>
                {request.riskAssessment.triggeredOverrides.map((ov, i) => (
                  <div key={i}>• {ov}</div>
                ))}
              </div>
            )}

            <table className="w-full text-left border-collapse mt-4 text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-4">Risk Factor</th>
                  <th className="py-2 pr-4">Selected Answer / Source</th>
                  <th className="py-2 pr-4 text-right">Points</th>
                  <th className="py-2 text-right">Max</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {request.riskAssessment.factorBreakdown.map((f) => (
                  <tr key={f.factorId}>
                    <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100">
                      {f.factorName}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300">
                      {f.selectedLabel}
                      {f.complianceNote && (
                        <div className="text-[11px] text-amber-600 dark:text-amber-400">{f.complianceNote}</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-mono font-semibold tabular-nums">
                      {f.points}
                    </td>
                    <td className="py-2.5 text-right font-mono text-slate-500 tabular-nums">
                      {f.maxPoints}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Manual Override Control */}
            <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600 dark:text-slate-300">
                {request.riskAssessment.manualOverride ? (
                  <span>
                    Manual Override: <strong>{request.riskAssessment.manualOverride.requestedBand}</strong> ({request.riskAssessment.manualOverride.status.replace(/_/g, ' ')}) - Requested by {request.riskAssessment.manualOverride.requestedBy}
                  </span>
                ) : (
                  <span>Manual rating override requires a reason and second Compliance/GC approval (cannot remove sanctions block).</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {request.riskAssessment.manualOverride?.status === 'pending_second_approval' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () =>
                          apiRequest(`/api/requests/${request.id}/risk/override`, data.activeUser.id, {
                            method: 'POST',
                            body: JSON.stringify({ action: 'approve_override' }),
                          }),
                        'Second approval recorded for risk override.'
                      )
                    }
                    className="px-3 py-1.5 text-xs font-medium bg-emerald-700 text-white rounded"
                  >
                    Approve Override (2nd Sign-off)
                  </button>
                ) : (
                  <>
                    <select
                      value={overrideBand}
                      onChange={(e) => setOverrideBand(e.target.value as RiskBand)}
                      className="px-2 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                    >
                      <option value="Low">Low</option>
                      <option value="Medium">Medium</option>
                      <option value="High">High</option>
                    </select>
                    <input
                      type="text"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="Override justification..."
                      className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded w-52 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      disabled={busy || !overrideReason.trim()}
                      onClick={() =>
                        runAction(
                          () =>
                            apiRequest(`/api/requests/${request.id}/risk/override`, data.activeUser.id, {
                              method: 'POST',
                              body: JSON.stringify({
                                action: 'request_override',
                                requestedBand: overrideBand,
                                reason: overrideReason,
                              }),
                            }),
                          'Manual risk override requested (awaiting 2nd approval).'
                        ).then(() => setOverrideReason(''))
                      }
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Request Override
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
              Process Trigger Rules Evaluation (Versioned Table - Skipped Items Logged as N/A)
            </h3>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {request.riskAssessment.triggeredProcesses.map((tp) => (
                <div key={tp.processName} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="font-medium text-slate-900 dark:text-slate-100">{tp.processName}</span>
                    <div className="text-slate-500">{tp.reason}</div>
                  </div>
                  <div className="font-mono text-right">
                    <span className={tp.status === 'required' ? 'text-[#1E3A5F] dark:text-sky-400 font-semibold' : 'text-slate-400'}>
                      {tp.status === 'required' ? 'REQUIRED' : 'NOT APPLICABLE'}
                    </span>
                    <div className="text-[11px] text-slate-400">{tp.ruleId}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Approvals (G5), Engagement (G6) & Opening (G7) */}
      {tab === 'approvals_opening' && (
        <Phase6ApprovalsEngagementPanel
          data={data}
          request={request}
          busy={busy}
          runAction={runAction}
        />
      )}
    </div>
  );
}
