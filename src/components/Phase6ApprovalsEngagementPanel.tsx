import { Download, FileCheck2, FileSignature, Layers, ShieldCheck, UserCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatAed, getAuthHeaders } from '../lib/api';
import { IntakeRequest } from '../types/domain';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';

interface Props {
  data: BootstrapPayload;
  request: IntakeRequest;
  busy: boolean;
  runAction: (fn: () => Promise<unknown>, successMsg: string) => Promise<void>;
}

export function Phase6ApprovalsEngagementPanel({ data, request, busy, runAction }: Props) {
  const [approvalReason, setApprovalReason] = useState('');
  const [condTitle, setCondTitle] = useState('');
  const [condOwnerId, setCondOwnerId] = useState(data.personas[0]?.id ?? 'usr-rp-01');
  const [condDueDate, setCondDueDate] = useState(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
  const [condEvidence, setCondEvidence] = useState('');
  const [condConsequence, setCondConsequence] = useState<'block_billing' | 'suspend_matter' | 'escalate_gc' | 'freeze_workspace'>('block_billing');

  const [letterPreview, setLetterPreview] = useState<string>(request.engagement.generatedLetterBody || '');
  const [rateCaps, setRateCaps] = useState(request.engagement.ocgRules?.rateCaps || 'AED 2,200/hr Partner Cap');
  const [billingFreq, setBillingFreq] = useState<'monthly' | 'quarterly' | 'milestone'>(
    request.engagement.ocgRules?.billingFrequency || 'monthly'
  );
  const [staffing, setStaffing] = useState(request.engagement.ocgRules?.staffingRestrictions || 'Pre-approved core team only');
  const [ebillingCodes, setEbillingCodes] = useState(request.engagement.ocgRules?.ebillingCodes || 'UTBMS-L100/L200');
  const [renewalDate, setRenewalDate] = useState(request.engagement.ocgRules?.renewalDate || '');
  const [orchestrationReceipts, setOrchestrationReceipts] = useState<Array<{
    targetSystem: string;
    ok: boolean;
    deduplicated?: boolean;
    externalId?: string;
    verificationReceipt?: string;
    detail: string;
  }> | null>(null);
  const [evidenceHtml, setEvidenceHtml] = useState<string | null>(null);

  useEffect(() => {
    setApprovalReason('');
    setCondTitle('');
    setCondEvidence('');
    setLetterPreview(request.engagement.generatedLetterBody || '');
    setRateCaps(request.engagement.ocgRules?.rateCaps || 'AED 2,200/hr Partner Cap');
    setBillingFreq(request.engagement.ocgRules?.billingFrequency || 'monthly');
    setStaffing(request.engagement.ocgRules?.staffingRestrictions || 'Pre-approved core team only');
    setEbillingCodes(request.engagement.ocgRules?.ebillingCodes || 'UTBMS-L100/L200');
    setRenewalDate(request.engagement.ocgRules?.renewalDate || '');
    setOrchestrationReceipts(null);
    setEvidenceHtml(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id]);

  async function loadEvidencePack(download: boolean) {
    const res = await fetch(`/api/requests/${request.id}/evidence-pack${download ? '?download=1' : ''}`, {
      headers: getAuthHeaders(data.activeUser.id),
    });
    const html = await res.text();
    if (!res.ok) throw new Error('Unable to generate evidence pack');
    if (download) {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `evidence-pack-${request.referenceNumber}.html`;
      a.click();
      URL.revokeObjectURL(url);
    } else {
      setEvidenceHtml(html);
    }
  }

  return (
    <div className="space-y-5">
      {request.threeEClientNumber && (
        <Elite3EClientIntelStrip
          activeUserId={data.activeUser.id}
          clientNumber={request.threeEClientNumber}
        />
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Mobile-Friendly G5 Approval Card */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <UserCheck className="w-4 h-4" />
              <span>Gate G5 Mobile-Ready Approval Card (SoD Enforced)</span>
            </h3>
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
              {request.riskAssessment?.effectiveBand ?? 'Unrated'} · {request.riskAssessment?.rawScore ?? 0}/100
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-slate-50 dark:bg-slate-950 p-3 rounded border border-slate-200 dark:border-slate-800">
            <div>
              <div className="text-slate-500">Est. Fee</div>
              <div className="font-mono font-medium">{formatAed(request.estimatedFeeAed)}</div>
            </div>
            <div>
              <div className="text-slate-500">Conflicts</div>
              <div className="font-medium uppercase">{request.conflictRun?.outcome?.replace(/_/g, ' ') || 'Pending'}</div>
            </div>
            <div>
              <div className="text-slate-500">Jurisdiction</div>
              <div className="font-medium">{request.jurisdiction}</div>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            {request.approvals.map((a) => (
              <div key={a.id} className="p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded flex justify-between gap-2">
                <div>
                  <span className="font-medium">{a.approverName ?? a.roleRequired.replace(/_/g, ' ')}</span>
                  {a.reason && <div className="text-slate-500">{a.reason}</div>}
                </div>
                <span className="font-mono uppercase shrink-0">{a.decision}</span>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
            <input
              type="text"
              value={approvalReason}
              onChange={(e) => setApprovalReason(e.target.value)}
              placeholder="Approval / condition / decline rationale (mandatory)..."
              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
            />
            <div className="p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-2">
              <div className="font-medium text-slate-700 dark:text-slate-300">Structured Condition (for Conditional Approval):</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input value={condTitle} onChange={(e) => setCondTitle(e.target.value)} placeholder="Condition title" className="px-2 py-1 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900" />
                <select value={condOwnerId} onChange={(e) => setCondOwnerId(e.target.value)} className="px-2 py-1 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900">
                  {data.personas.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <input type="date" value={condDueDate} onChange={(e) => setCondDueDate(e.target.value)} className="px-2 py-1 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900" />
                <select value={condConsequence} onChange={(e) => setCondConsequence(e.target.value as typeof condConsequence)} className="px-2 py-1 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900">
                  <option value="block_billing">Missed: Block Billing</option>
                  <option value="suspend_matter">Missed: Suspend Matter</option>
                  <option value="escalate_gc">Missed: Escalate GC</option>
                  <option value="freeze_workspace">Missed: Freeze Workspace</option>
                </select>
              </div>
              <input value={condEvidence} onChange={(e) => setCondEvidence(e.target.value)} placeholder="Evidence required..." className="w-full px-2 py-1 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900" />
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => runAction(() => apiRequest(`/api/requests/${request.id}/approvals`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ decision: 'approved', reason: approvalReason }) }), 'Acceptance approval recorded.')} className="px-3 py-2 bg-emerald-700 text-white rounded font-medium">
                Approve
              </button>
              <button type="button" disabled={busy} onClick={() => runAction(() => apiRequest(`/api/requests/${request.id}/approvals`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ decision: 'approved', reason: approvalReason, isUrgentOpening: true }) }), 'Urgent Opening approved (time-limited, billing blocked).')} className="px-3 py-2 border border-amber-400 text-amber-800 dark:text-amber-300 rounded font-medium">
                Urgent Opening
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/approvals`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({
                          decision: 'conditionally_approved',
                          reason: approvalReason,
                          condition: { title: condTitle, ownerId: condOwnerId, dueDate: condDueDate, evidenceRequired: condEvidence, missedConsequence: condConsequence },
                        }),
                      }),
                    'Conditional approval saved.'
                  )
                }
                className="px-3 py-2 border border-slate-300 dark:border-slate-700 rounded font-medium"
              >
                Conditional
              </button>
              <button type="button" disabled={busy} onClick={() => runAction(() => apiRequest(`/api/requests/${request.id}/approvals`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ decision: 'rejected', reason: approvalReason }) }), 'Request declined; parties remain indexed for conflicts.')} className="px-3 py-2 border border-red-300 text-red-700 rounded font-medium">
                Decline
              </button>
            </div>

            {request.sideState === 'Rejected' && (
              <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50/40 dark:bg-red-950/20 flex flex-wrap items-center justify-between gap-2">
                <span>Non-Engagement Letter: <strong>{request.engagement.nonEngagementLetterStatus ?? 'none'}</strong></span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        const res = await apiRequest<{ letterBody: string }>(`/api/requests/${request.id}/engagement/generate`, data.activeUser.id, {
                          method: 'POST',
                          body: JSON.stringify({ kind: 'non_engagement' }),
                        });
                        setLetterPreview(res.letterBody);
                      }, 'Non-Engagement Letter drafted.')
                    }
                    className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900"
                  >
                    Draft Letter
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(() => apiRequest(`/api/requests/${request.id}/engagement/non-engagement`, data.activeUser.id, { method: 'POST' }), 'Non-Engagement Letter approved.')
                    }
                    className="px-2.5 py-1 bg-red-700 text-white rounded"
                  >
                    Approve Letter
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* G6 Engagement Letter, OCG & Billing Rules */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <FileSignature className="w-4 h-4" />
              <span>Gate G6 Engagement Letter & OCG Billing Rules</span>
            </h3>
            <span className="font-mono uppercase">{request.engagement.status.replace(/_/g, ' ')}</span>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  const res = await apiRequest<{ letterBody: string }>(`/api/requests/${request.id}/engagement/generate`, data.activeUser.id, {
                    method: 'POST',
                    body: JSON.stringify({ kind: request.jointClients ? 'joint_engagement' : 'engagement' }),
                  });
                  setLetterPreview(res.letterBody);
                }, 'Engagement letter generated from versioned template.')
              }
              className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded font-medium flex items-center gap-1.5"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>Generate from Template</span>
            </button>
            {request.engagement.status !== 'signed' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => runAction(() => apiRequest(`/api/requests/${request.id}/engagement`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ action: 'mark_signed' }) }), 'Engagement letter signed (G6 passed).')}
                className="px-3 py-1.5 bg-emerald-700 text-white rounded font-medium"
              >
                Mark Signed (G6)
              </button>
            )}
          </div>

          {letterPreview && (
            <pre className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-[11px] whitespace-pre-wrap max-h-40 overflow-auto">
              {letterPreview}
            </pre>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="font-semibold text-slate-800 dark:text-slate-200">Client Terms / Outside Counsel Guidelines → 3E Billing Rules</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input value={rateCaps} onChange={(e) => setRateCaps(e.target.value)} placeholder="Rate caps" className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
              <select value={billingFreq} onChange={(e) => setBillingFreq(e.target.value as typeof billingFreq)} className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950">
                <option value="monthly">Monthly Billing</option>
                <option value="quarterly">Quarterly Billing</option>
                <option value="milestone">Milestone Billing</option>
              </select>
              <input value={staffing} onChange={(e) => setStaffing(e.target.value)} placeholder="Staffing restrictions" className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
              <input value={ebillingCodes} onChange={(e) => setEbillingCodes(e.target.value)} placeholder="e-Billing codes" className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
              <input type="date" value={renewalDate} onChange={(e) => setRenewalDate(e.target.value)} className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950" />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      apiRequest(`/api/requests/${request.id}/engagement/ocg`, data.activeUser.id, {
                        method: 'POST',
                        body: JSON.stringify({ rateCaps, billingFrequency: billingFreq, staffingRestrictions: staffing, ebillingCodes, renewalDate: renewalDate || undefined }),
                      }),
                    'OCG billing rules saved & tracked in Obligations register.'
                  )
                }
                className="px-3 py-1.5 bg-slate-800 text-white rounded font-medium"
              >
                Save OCG Rules
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <span className="text-slate-500">
                Finance 3E Validation: <strong>{request.engagement.threeEBillingRulesValidatedByFinance ? `Yes (${request.engagement.financeValidatorName})` : 'Pending'}</strong>
              </span>
              {!request.engagement.threeEBillingRulesValidatedByFinance && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction(() => apiRequest(`/api/requests/${request.id}/engagement`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ action: 'finance_validate_billing' }) }), '3E Billing Rules validated by Finance.')}
                  className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded font-medium"
                >
                  Finance Validate 3E Rules
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* G7 Integration Orchestration Hub & Evidence Pack */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Layers className="w-4 h-4" />
              <span>
                {data.iManageConfig?.mode === 'deactivated'
                  ? 'Gate G7 Orchestration (SharePoint Sites.Selected · 3E Idempotent · iManage Deferred) & Evidence Pack'
                  : 'Gate G7 Orchestration (iManage Wall-First · SharePoint Sites.Selected · 3E Idempotent) & Evidence Pack'}
              </span>
            </h3>
            <p className="text-slate-500 mt-0.5">
              3E Matter: <strong className="font-mono">{request.threeEMatterNumber ?? 'Pending'}</strong> · iManage:{' '}
              <strong className="font-mono">
                {request.imanageWorkspaceId ?? (data.iManageConfig?.mode === 'deactivated' ? 'Deactivated (Deferred)' : 'Pending')}
              </strong>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  const res = await apiRequest<{ receipts: typeof orchestrationReceipts }>(`/api/integrations/g7-orchestrate/${request.id}`, data.activeUser.id, { method: 'POST' });
                  setOrchestrationReceipts(res.receipts);
                }, data.iManageConfig?.mode === 'deactivated'
                  ? 'G7 integration hub executed across SharePoint and Elite 3E (iManage deactivated/deferred).'
                  : 'G7 integration hub executed across iManage, SharePoint, and Elite 3E.')
              }
              className="px-3 py-1.5 border border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-400 rounded font-medium"
            >
              Run Integration Hub (Safe Retry)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(
                  () => apiRequest(`/api/requests/${request.id}/transition`, data.activeUser.id, { method: 'POST', body: JSON.stringify({ action: 'open_matter_g7' }) }),
                  'Gate G7 passed: matter opened.'
                )
              }
              className="px-3.5 py-1.5 bg-[#1E3A5F] text-white rounded font-medium flex items-center gap-1.5"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Execute G7 Opening</span>
            </button>
            <button type="button" onClick={() => void loadEvidencePack(false)} className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded font-medium">
              Preview Evidence Pack
            </button>
            <button type="button" onClick={() => void loadEvidencePack(true)} className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded font-medium flex items-center gap-1">
              <Download className="w-3.5 h-3.5" />
              <span>Export Pack</span>
            </button>
          </div>
        </div>

        {orchestrationReceipts && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {orchestrationReceipts.map((r, i) => (
              <div key={i} className={`p-3 rounded border ${r.ok ? 'border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/20' : 'border-red-300 bg-red-50/40 dark:bg-red-950/20'}`}>
                <div className="font-semibold flex justify-between">
                  <span>{r.targetSystem}</span>
                  <span className="font-mono">{r.ok ? (r.deduplicated ? 'DEDUP OK' : 'OK') : 'DEAD LETTER'}</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">{r.detail}</div>
              </div>
            ))}
          </div>
        )}

        {evidenceHtml && (
          <iframe
            title="Regulatory Evidence Pack Preview"
            sandbox=""
            srcDoc={evidenceHtml}
            className="w-full h-96 border border-slate-300 dark:border-slate-700 rounded bg-white"
          />
        )}
      </div>
    </div>
  );
}
