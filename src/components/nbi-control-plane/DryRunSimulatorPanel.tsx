import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { NbiCategoryVersion, NbiEvaluationResult } from '../../types/nbiControlPlane';
import type { SimulateVersionResponse } from './types';

interface DryRunSimulatorPanelProps {
  userId: string;
  versionId: string;
  versionLabel: string;
  categoryCode: string;
  /** When provided, evaluates the live in-memory draft (including unsaved edits) via /simulate-draft. */
  draftVersion?: NbiCategoryVersion;
  hasStagedChanges?: boolean;
}

interface SimulatorPreset {
  id: string;
  label: string;
  values: {
    clientType: string;
    jurisdiction: string;
    riskBand: 'Low' | 'Medium' | 'High';
    urgencyFlag: boolean;
    escrowFlag: boolean;
    kycExpired: boolean;
    trustBalance: string;
    openAlert: boolean;
  };
}

const PRESETS: SimulatorPreset[] = [
  {
    id: 'ind_difc_low',
    label: 'Individual · DIFC · Low',
    values: {
      clientType: 'individual',
      jurisdiction: 'DIFC',
      riskBand: 'Low',
      urgencyFlag: false,
      escrowFlag: false,
      kycExpired: false,
      trustBalance: '0',
      openAlert: false,
    },
  },
  {
    id: 'corp_high_edd',
    label: 'Company · High Risk / EDD',
    values: {
      clientType: 'private_company',
      jurisdiction: 'onshore',
      riskBand: 'High',
      urgencyFlag: false,
      escrowFlag: true,
      kycExpired: false,
      trustBalance: '0',
      openAlert: false,
    },
  },
  {
    id: 'urgent_opening',
    label: 'Urgent Opening',
    values: {
      clientType: 'private_company',
      jurisdiction: 'ADGM',
      riskBand: 'Medium',
      urgencyFlag: true,
      escrowFlag: false,
      kycExpired: false,
      trustBalance: '0',
      openAlert: false,
    },
  },
  {
    id: 'expired_kyc_alert',
    label: 'Expired KYC + Alert',
    values: {
      clientType: 'trust_foundation_layered',
      jurisdiction: 'other',
      riskBand: 'High',
      urgencyFlag: false,
      escrowFlag: false,
      kycExpired: true,
      trustBalance: '250000',
      openAlert: true,
    },
  },
];

export function DryRunSimulatorPanel({
  userId,
  versionId,
  versionLabel,
  categoryCode,
  draftVersion,
  hasStagedChanges = false,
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

  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<NbiEvaluationResult | null>(null);

  async function executeSimulation(overrides?: Partial<{
    clientType: string;
    jurisdiction: string;
    riskBand: 'Low' | 'Medium' | 'High';
    urgencyFlag: boolean;
    escrowFlag: boolean;
    kycExpired: boolean;
    trustBalance: string;
    openAlert: boolean;
  }>) {
    setBusy(true);
    setError(null);
    const cType = overrides?.clientType ?? clientType;
    const jur = overrides?.jurisdiction ?? jurisdiction;
    const rBand = overrides?.riskBand ?? riskBand;
    const urgent = overrides?.urgencyFlag ?? urgencyFlag;
    const escrow = overrides?.escrowFlag ?? escrowFlag;
    const expired = overrides?.kycExpired ?? kycExpired;
    const trust = Number(overrides?.trustBalance ?? trustBalance) || 0;
    const alert = overrides?.openAlert ?? openAlert;

    const payloadBody = {
      form: {
        client_type: cType,
        jurisdiction: jur,
        urgency_flag: urgent,
        is_urgent: urgent,
        handles_escrow_or_client_funds: escrow,
        new_party_role: newPartyRole,
        change_type: changeType,
        kyc_review_cycle: kycCycle,
        existing_matter_number: 'M-2026-1001',
        trust_balance_aed: trust,
        legal_hold_active: legalHoldActive,
        request_type: categoryCode,
      },
      threeE: {
        riskBand: rBand,
        kycExpired: expired,
        trustBalance: trust,
      },
      context: {
        riskBand: rBand,
        hasOpenMonitoringAlert: alert,
      },
    };

    try {
      const res = draftVersion
        ? await apiRequest<{ ok: boolean; evaluation: NbiEvaluationResult }>(
            '/api/nbi-control-plane/simulate-draft',
            userId,
            {
              method: 'POST',
              body: JSON.stringify({
                version: draftVersion,
                ...payloadBody,
              }),
            }
          )
        : await apiRequest<SimulateVersionResponse>(
            `/api/nbi-control-plane/versions/${encodeURIComponent(versionId)}/simulate`,
            userId,
            {
              method: 'POST',
              body: JSON.stringify(payloadBody),
            }
          );
      setResult(res.evaluation);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function applyPreset(preset: SimulatorPreset) {
    setActivePresetId(preset.id);
    setClientType(preset.values.clientType);
    setJurisdiction(preset.values.jurisdiction);
    setRiskBand(preset.values.riskBand);
    setUrgencyFlag(preset.values.urgencyFlag);
    setEscrowFlag(preset.values.escrowFlag);
    setKycExpired(preset.values.kycExpired);
    setTrustBalance(preset.values.trustBalance);
    setOpenAlert(preset.values.openAlert);
    void executeSimulation(preset.values);
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Dry-Run Rule Simulator
            </h3>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                draftVersion && hasStagedChanges
                  ? 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {draftVersion && hasStagedChanges
                ? 'Testing unsaved edits'
                : `Testing ${versionLabel}`}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {draftVersion
              ? 'Evaluates your live staged edits instantly without saving or creating a request.'
              : `Test ${versionLabel} against sample intake inputs and Elite 3E client flags without creating a request.`}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void executeSimulation()}
          className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{busy ? 'Running...' : 'Run Simulation'}</span>
        </button>
      </div>

      {/* One-click scenario presets */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-[11px] font-medium text-slate-500">Quick scenarios:</span>
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={busy}
            onClick={() => applyPreset(preset)}
            className={`px-2.5 py-1 text-[11px] rounded border transition-colors whitespace-nowrap ${
              activePresetId === preset.id
                ? 'border-[#1E3A5F] bg-[#1E3A5F]/10 text-[#1E3A5F] dark:border-sky-500 dark:bg-sky-950/40 dark:text-sky-300 font-medium'
                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
        <label className="space-y-1">
          <span className="text-slate-500 font-medium">3E Risk Band</span>
          <select
            value={riskBand}
            onChange={(e) => {
              setActivePresetId(null);
              setRiskBand(e.target.value as 'Low' | 'Medium' | 'High');
            }}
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
            onChange={(e) => {
              setActivePresetId(null);
              setClientType(e.target.value);
            }}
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
            onChange={(e) => {
              setActivePresetId(null);
              setJurisdiction(e.target.value);
            }}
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
            onChange={(e) => {
              setActivePresetId(null);
              setTrustBalance(e.target.value);
            }}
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
          <input
            type="checkbox"
            checked={urgencyFlag}
            onChange={(e) => {
              setActivePresetId(null);
              setUrgencyFlag(e.target.checked);
            }}
          />
          <span>Urgent opening</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={escrowFlag}
            onChange={(e) => {
              setActivePresetId(null);
              setEscrowFlag(e.target.checked);
            }}
          />
          <span>Handles escrow / client funds</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={kycExpired}
            onChange={(e) => {
              setActivePresetId(null);
              setKycExpired(e.target.checked);
            }}
          />
          <span>3E KYC expired</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={openAlert}
            onChange={(e) => {
              setActivePresetId(null);
              setOpenAlert(e.target.checked);
            }}
          />
          <span>Open monitoring alert</span>
        </label>
        {categoryCode === 'matter_closure' && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={legalHoldActive}
              onChange={(e) => setLegalHoldActive(e.target.checked)}
            />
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
