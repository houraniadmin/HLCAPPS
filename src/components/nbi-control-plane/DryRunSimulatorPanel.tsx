import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { NbiEvaluationResult } from '../../types/nbiControlPlane';
import type { SimulateVersionResponse } from './types';

interface DryRunSimulatorPanelProps {
  userId: string;
  versionId: string;
  versionLabel: string;
  categoryCode: string;
}

export function DryRunSimulatorPanel({
  userId,
  versionId,
  versionLabel,
  categoryCode,
}: DryRunSimulatorPanelProps) {
  const [clientType, setClientType] = useState('private_company');
  const [jurisdiction, setJurisdiction] = useState('onshore');
  const [urgencyFlag, setUrgencyFlag] = useState(false);
  const [escrowFlag, setEscrowFlag] = useState(false);
  const [newPartyRole, setNewPartyRole] = useState('adverse');
  const [changeType, setChangeType] = useState('scope_expansion');
  const [kycCycle, setKycCycle] = useState('triennial');
  const [legalHoldActive, setLegalHoldActive] = useState(false);

  const [riskBand, setRiskBand] = useState<'Low' | 'Medium' | 'High'>('Low');
  const [kycExpired, setKycExpired] = useState(false);
  const [trustBalance, setTrustBalance] = useState('0');
  const [openAlert, setOpenAlert] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<NbiEvaluationResult | null>(null);

  async function runSimulation() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<SimulateVersionResponse>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(versionId)}/simulate`,
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            form: {
              client_type: clientType,
              jurisdiction,
              urgency_flag: urgencyFlag,
              handles_escrow_or_client_funds: escrowFlag,
              new_party_role: newPartyRole,
              change_type: changeType,
              kyc_review_cycle: kycCycle,
              existing_matter_number: 'M-2026-1001',
              trust_balance_aed: Number(trustBalance) || 0,
              legal_hold_active: legalHoldActive,
            },
            threeE: {
              riskBand,
              kycExpired,
              trustBalance: Number(trustBalance) || 0,
            },
            context: {
              riskBand,
              hasOpenMonitoringAlert: openAlert,
            },
          }),
        }
      );
      setResult(res.evaluation);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Dry-Run Rule Simulator
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Test {versionLabel} against sample intake inputs and Elite 3E client flags without creating a request.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={runSimulation}
          className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{busy ? 'Running...' : 'Run Simulation'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
        <label className="space-y-1">
          <span className="text-slate-500 font-medium">3E Risk Band</span>
          <select
            value={riskBand}
            onChange={(e) => setRiskBand(e.target.value as 'Low' | 'Medium' | 'High')}
            className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          >
            <option value="Low">Low</option>
            <option value="Medium">Medium</option>
            <option value="High">High</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-500 font-medium">Client Type</span>
          <select
            value={clientType}
            onChange={(e) => setClientType(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          >
            <option value="individual">Individual</option>
            <option value="private_company">Private Company</option>
            <option value="listed">Listed Entity</option>
            <option value="trust_foundation_layered">Trust / Foundation</option>
            <option value="government">Government</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-500 font-medium">Jurisdiction</span>
          <select
            value={jurisdiction}
            onChange={(e) => setJurisdiction(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          >
            <option value="onshore">UAE Onshore</option>
            <option value="DIFC">DIFC</option>
            <option value="ADGM">ADGM</option>
            <option value="KSA">KSA</option>
            <option value="other">Other Foreign</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-500 font-medium">3E Trust Balance (AED)</span>
          <input
            type="number"
            min={0}
            value={trustBalance}
            onChange={(e) => setTrustBalance(e.target.value)}
            className="w-full px-2.5 py-1.5 font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          />
        </label>

        {categoryCode === 'new_party_added' && (
          <label className="space-y-1">
            <span className="text-slate-500 font-medium">Added Party Role</span>
            <select
              value={newPartyRole}
              onChange={(e) => setNewPartyRole(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="adverse">Adverse / Counterparty</option>
              <option value="witness">Witness</option>
              <option value="co_client">Co-Client</option>
              <option value="beneficial_owner">Beneficial Owner (UBO)</option>
            </select>
          </label>
        )}

        {categoryCode === 'change_scope_ownership' && (
          <label className="space-y-1">
            <span className="text-slate-500 font-medium">Change Type</span>
            <select
              value={changeType}
              onChange={(e) => setChangeType(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="scope_expansion">Scope Expansion</option>
              <option value="ownership_ubo_change">Ownership / UBO Change</option>
              <option value="escrow_added">Escrow Added</option>
            </select>
          </label>
        )}

        {categoryCode === 'periodic_kyc_review' && (
          <label className="space-y-1">
            <span className="text-slate-500 font-medium">KYC Review Cycle</span>
            <select
              value={kycCycle}
              onChange={(e) => setKycCycle(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="triennial">Triennial (Low)</option>
              <option value="biennial">Biennial (Medium)</option>
              <option value="annual">Annual (High)</option>
            </select>
          </label>
        )}
      </div>

      <div className="flex flex-wrap gap-5 text-xs text-slate-700 dark:text-slate-300">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={urgencyFlag} onChange={(e) => setUrgencyFlag(e.target.checked)} />
          <span>Urgent opening</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={escrowFlag} onChange={(e) => setEscrowFlag(e.target.checked)} />
          <span>Handles escrow / client funds</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={kycExpired} onChange={(e) => setKycExpired(e.target.checked)} />
          <span>3E KYC expired</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={openAlert} onChange={(e) => setOpenAlert(e.target.checked)} />
          <span>Open monitoring alert</span>
        </label>
        {categoryCode === 'matter_closure' && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={legalHoldActive} onChange={(e) => setLegalHoldActive(e.target.checked)} />
            <span>Legal Hold active</span>
          </label>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {result && (
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4">
          {result.hardBlocks.length > 0 && (
            <div className="p-3 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 space-y-1">
              {result.hardBlocks.map((b) => (
                <div key={b.ruleKey} className="text-xs text-red-800 dark:text-red-300 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>{b.name}:</strong> {b.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          {result.warnings.length > 0 && (
            <div className="p-3 rounded-md border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 space-y-1">
              {result.warnings.map((w) => (
                <div key={w.ruleKey} className="text-xs text-amber-900 dark:text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>{w.name}:</strong> {w.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="space-y-1">
              <div className="text-slate-500 font-medium">Fast-Track status</div>
              <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                {result.fastTrackEligible ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Eligible</span>
                  </>
                ) : (
                  <span>Not eligible / Standard path</span>
                )}
              </div>
              {result.fastTrackReasons.length > 0 && (
                <div className="text-[11px] text-slate-500">{result.fastTrackReasons.join(' ')}</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="text-slate-500 font-medium">EDD & SoF / SoW</div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                {result.eddRequired ? 'EDD Triggered' : 'Standard CDD'}
                <span aria-hidden="true"> · </span>
                <span>{result.sofSowRequired ? 'SoF/SoW Required' : 'SoF/SoW Optional'}</span>
              </div>
              {result.eddReasons.length > 0 && (
                <div className="text-[11px] text-slate-500">{result.eddReasons.join(' ')}</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="text-slate-500 font-medium">Approvers & access</div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                {result.requiredApproverRoles.length > 0
                  ? result.requiredApproverRoles.join(', ')
                  : 'Default partner acceptance'}
              </div>
              {result.restrictedToRoles.length > 0 && (
                <div className="text-[11px] text-amber-700 dark:text-amber-400">
                  Restricted to: {result.restrictedToRoles.join(', ')}
                </div>
              )}
            </div>
          </div>

          {/* Gate Preview Strip */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-500">Evaluated gates (G0-G8)</div>
            <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 border border-slate-200 dark:border-slate-800 rounded-md divide-x divide-y lg:divide-y-0 divide-slate-200 dark:divide-slate-800 overflow-hidden text-[11px]">
              {result.gates.map((g) => (
                <div
                  key={g.gateId}
                  title={g.reason || g.name}
                  className={`p-2 ${
                    g.status === 'skipped' || g.status === 'disabled'
                      ? 'bg-slate-50 dark:bg-slate-950 text-slate-400'
                      : g.status === 'highlighted'
                        ? 'bg-amber-50/80 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300'
                        : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <div className="font-mono font-semibold">{g.gateId}</div>
                  <div className="truncate">{g.name}</div>
                  <div className="mt-0.5 text-[10px]">
                    {g.status === 'skipped'
                      ? 'Skipped'
                      : g.status === 'disabled'
                        ? 'Disabled'
                        : g.status === 'highlighted'
                          ? 'Triggered'
                          : 'Active'}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <div className="font-medium text-slate-500 mb-1">
                Mandatory fields ({result.mandatoryFieldKeys.length})
              </div>
              <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 leading-relaxed">
                {result.mandatoryFieldKeys.length > 0 ? result.mandatoryFieldKeys.join(', ') : 'None'}
              </div>
            </div>
            <div>
              <div className="font-medium text-slate-500 mb-1">
                Rule trace ({result.evaluatedRulesLog.length})
              </div>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {result.evaluatedRulesLog.length === 0 ? (
                  <div className="text-[11px] text-slate-400">No rules configured on this version.</div>
                ) : (
                  result.evaluatedRulesLog.map((t) => (
                    <div key={t.ruleId} className="text-[11px] flex items-center justify-between gap-2">
                      <span className={t.matched ? 'font-medium text-slate-900 dark:text-slate-100' : 'text-slate-400'}>
                        {t.name}
                      </span>
                      <span className="font-mono text-slate-500 shrink-0">
                        {t.matched ? t.summary : 'No match'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
