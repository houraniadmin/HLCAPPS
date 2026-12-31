import { AlertOctagon, Lock, ShieldCheck, Upload } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import type { RequestType } from '../../types/domain';

export interface ProposedFieldUpdateEntry {
  currentValue: unknown;
  proposedValue: unknown;
  reason?: string;
}

interface SyncedFieldLockToggleProps {
  fieldKey: string;
  label: string;
  currentValue: string;
  proposedUpdate?: ProposedFieldUpdateEntry;
  onChangeProposed: (fieldKey: string, next: ProposedFieldUpdateEntry | null) => void;
}

export function SyncedFieldLockToggle({
  fieldKey,
  label,
  currentValue,
  proposedUpdate,
  onChangeProposed,
}: SyncedFieldLockToggleProps) {
  const [editing, setEditing] = useState(Boolean(proposedUpdate));

  return (
    <div className="mt-1 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
        <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
          <Lock className="w-3 h-3 shrink-0" />
          3E Synced (read-only snapshot)
        </span>
        <button
          type="button"
          onClick={() => {
            if (editing) {
              setEditing(false);
              onChangeProposed(fieldKey, null);
            } else {
              setEditing(true);
              onChangeProposed(fieldKey, {
                currentValue,
                proposedValue: currentValue,
                reason: '',
              });
            }
          }}
          className="font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline"
        >
          {editing ? 'Cancel Proposed Update' : 'Propose Update'}
        </button>
      </div>
      {editing && (
        <div className="p-2 rounded border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20 space-y-1.5 text-[11px]">
          <div className="text-slate-600 dark:text-slate-400">
            Propose a change to <span className="font-medium text-slate-900 dark:text-slate-100">{label}</span> (original 3E value stays locked until G7 sync):
          </div>
          <input
            type="text"
            value={String(proposedUpdate?.proposedValue ?? '')}
            onChange={(e) =>
              onChangeProposed(fieldKey, {
                currentValue,
                proposedValue: e.target.value,
                reason: proposedUpdate?.reason ?? '',
              })
            }
            placeholder="Proposed new value..."
            className="w-full px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
          />
          <input
            type="text"
            value={String(proposedUpdate?.reason ?? '')}
            onChange={(e) =>
              onChangeProposed(fieldKey, {
                currentValue,
                proposedValue: proposedUpdate?.proposedValue ?? '',
                reason: e.target.value,
              })
            }
            placeholder="Reason for proposing update to 3E master record..."
            className="w-full px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
          />
        </div>
      )}
    </div>
  );
}

interface CategoryGuidedPanelProps {
  requestType: RequestType | string;
  dynamicValues: Record<string, unknown>;
  onChangeValue: (key: string, value: unknown) => void;
  nbiArchiveCode?: string;
  creditHoldAr?: number;
  creditHoldWip?: number;
}

export function CategoryGuidedPanel({
  requestType,
  dynamicValues,
  onChangeValue,
  nbiArchiveCode,
  creditHoldAr,
  creditHoldWip,
}: CategoryGuidedPanelProps) {
  function handleCsvFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      onChangeValue('portable_matters_csv', text);
      onChangeValue('portable_matters_filename', file.name);
      const rows = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      onChangeValue('portable_matters_count', Math.max(0, rows.length > 1 ? rows.length - 1 : rows.length));
    };
    reader.readAsText(file);
  }

  if (requestType === 'new_party_added') {
    const role = String(dynamicValues.new_party_role ?? 'adverse');
    const isDiffOnly = role === 'adverse' || role === 'witness';
    return (
      <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-md space-y-3 text-xs">
        <div className="font-semibold text-slate-900 dark:text-slate-100">
          New Party Role &amp; Screening Scope
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Added Party Role *
            </label>
            <select
              value={role}
              onChange={(e) => onChangeValue('new_party_role', e.target.value)}
              className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <option value="adverse">Adverse Party (diff-only G2 conflicts)</option>
              <option value="witness">Witness / Expert (diff-only G2 conflicts)</option>
              <option value="co_client">Co-Client (full G2 + G3 KYC/CD)</option>
              <option value="beneficial_owner">Beneficial Owner / UBO (full G2 + G3 KYC/CDD)</option>
            </select>
          </div>
          <div className="flex items-end">
            <div className="p-2.5 w-full rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-[11px] text-slate-600 dark:text-slate-300">
              {isDiffOnly
                ? 'Rule preview: Adverse / Witness roles run diff-only G2 conflicts re-check and skip client CDD/EL gates.'
                : 'Rule preview: Co-Client / UBO roles trigger full G2 conflicts + G3 KYC/AML verification and UBO re-check.'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (requestType === 'change_scope_ownership') {
    const changeType = String(dynamicValues.change_type ?? 'scope_expansion');
    return (
      <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-md space-y-3 text-xs">
        <div className="font-semibold text-slate-900 dark:text-slate-100">
          Scope / Ownership Change Diff
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Change Classification *
            </label>
            <select
              value={changeType}
              onChange={(e) => {
                const v = e.target.value;
                onChangeValue('change_type', v);
                if (v === 'escrow_added') onChangeValue('handles_escrow_or_client_funds', true);
              }}
              className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <option value="scope_expansion">Scope Expansion / New Service Line</option>
              <option value="escrow_added">Client Funds / Escrow Added (triggers EDD + SoF/SoW)</option>
              <option value="ownership_ubo_change">Ownership / UBO Change (resets G2/G3)</option>
            </select>
          </div>
          <div className="flex items-center pt-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(dynamicValues.handles_escrow_or_client_funds)}
                onChange={(e) => onChangeValue('handles_escrow_or_client_funds', e.target.checked)}
              />
              <span>Handles Escrow / Client Funds</span>
            </label>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Current Approved Scope / Structure
            </label>
            <textarea
              rows={2}
              value={String(dynamicValues.current_scope_summary ?? '')}
              onChange={(e) => onChangeValue('current_scope_summary', e.target.value)}
              placeholder="Summarize existing scope or ownership chain..."
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Proposed Change Summary *
            </label>
            <textarea
              rows={2}
              value={String(dynamicValues.proposed_change_summary ?? '')}
              onChange={(e) => onChangeValue('proposed_change_summary', e.target.value)}
              placeholder="Detail new service scope, escrow, or UBO changes..."
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
        </div>
      </div>
    );
  }

  if (requestType === 'matter_reopening') {
    return (
      <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-md space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Closed-Matter Reopening Inspector
          </div>
          <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
            Full G2 Conflicts Re-Check Mandatory
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Prior Closure Date
            </label>
            <input
              type="date"
              value={String(dynamicValues.previous_closure_date ?? '')}
              onChange={(e) => onChangeValue('previous_closure_date', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Reopening Rationale *
            </label>
            <input
              type="text"
              value={String(dynamicValues.reopen_reason ?? '')}
              onChange={(e) => onChangeValue('reopen_reason', e.target.value)}
              placeholder="Explain why this closed matter must be reactivated..."
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
        </div>
      </div>
    );
  }

  if (requestType === 'lateral_hire_screening') {
    const count = Number(dynamicValues.portable_matters_count ?? 0);
    const filename = String(dynamicValues.portable_matters_filename ?? '');
    return (
      <div className="p-4 border border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/20 rounded-md space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
            Lateral Hire Screening (Restricted: HR / Conflicts / GC)
          </div>
          <span className="text-[10px] font-mono text-amber-800 dark:text-amber-300">
            G7 Ethical Walls Only
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Candidate Full Name *
            </label>
            <input
              type="text"
              value={String(dynamicValues.candidate_name ?? '')}
              onChange={(e) => onChangeValue('candidate_name', e.target.value)}
              placeholder="e.g. Dr. Rami Al-Khatib"
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Portable Matters CSV Import
            </label>
            <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md cursor-pointer hover:border-[#1E3A5F]">
              <span className="truncate text-slate-600 dark:text-slate-300">
                {filename ? `${filename} (${count} rows)` : 'Choose CSV (client, matter, adverse)...'}
              </span>
              <Upload className="w-3.5 h-3.5 shrink-0 text-slate-500" />
              <input type="file" accept=".csv,.txt" onChange={handleCsvFile} className="hidden" />
            </label>
          </div>
        </div>
        <textarea
          rows={2}
          value={String(dynamicValues.portable_matters_csv ?? '')}
          onChange={(e) => {
            const text = e.target.value;
            onChangeValue('portable_matters_csv', text);
            const rows = text
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            onChangeValue('portable_matters_count', Math.max(0, rows.length > 1 ? rows.length - 1 : rows.length));
          }}
          placeholder="Or paste portable matters CSV rows: client_name, matter_desc, adverse_parties"
          className="w-full px-2.5 py-1.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
        />
      </div>
    );
  }

  if (requestType === 'periodic_kyc_review') {
    return (
      <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-md space-y-3 text-xs">
        <div className="font-semibold text-slate-900 dark:text-slate-100">
          Periodic KYC Review Configuration
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Review Cycle *
            </label>
            <select
              value={String(dynamicValues.kyc_review_cycle ?? 'annual')}
              onChange={(e) => onChangeValue('kyc_review_cycle', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <option value="annual">Annual (High Risk)</option>
              <option value="biennial">Biennial (Medium Risk)</option>
              <option value="triennial">Triennial (Low Risk)</option>
              <option value="event_driven">Event-Driven Refresh</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              NBI-Arc Folder Code
            </label>
            <input
              type="text"
              value={String(dynamicValues.nbi_arc_code ?? nbiArchiveCode ?? '')}
              onChange={(e) => onChangeValue('nbi_arc_code', e.target.value)}
              placeholder="Auto-assigned on link"
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(dynamicValues.ea_renewal_chase)}
                onChange={(e) => onChangeValue('ea_renewal_chase', e.target.checked)}
              />
              <span>Queue EA Renewal Chase</span>
            </label>
          </div>
        </div>
      </div>
    );
  }

  if (requestType === 'matter_closure') {
    const trustBalance = Number(dynamicValues.trust_balance_aed ?? 0);
    const unbilledWip = Number(dynamicValues.unbilled_wip_aed ?? creditHoldWip ?? 0);
    const overdueAr = Number(dynamicValues.overdue_ar_aed ?? creditHoldAr ?? 0);
    const trustBlocked = Number.isFinite(trustBalance) && trustBalance > 0;
    return (
      <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-md space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Matter Closure Financial &amp; Retention Checks
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            UAE AML Floor: 5-year rolling retention
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Trust Balance (AED) *
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={String(dynamicValues.trust_balance_aed ?? 0)}
              onChange={(e) => onChangeValue('trust_balance_aed', Number(e.target.value || 0))}
              className={`w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border rounded-md ${
                trustBlocked ? 'border-red-400 dark:border-red-700 text-red-700 dark:text-red-300' : 'border-slate-200 dark:border-slate-800'
              }`}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Unbilled WIP (AED)
            </label>
            <input
              type="number"
              step="0.01"
              value={String(unbilledWip)}
              onChange={(e) => onChangeValue('unbilled_wip_aed', Number(e.target.value || 0))}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Overdue AR (AED)
            </label>
            <input
              type="number"
              step="0.01"
              value={String(overdueAr)}
              onChange={(e) => onChangeValue('overdue_ar_aed', Number(e.target.value || 0))}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
              Retention Years
            </label>
            <input
              type="number"
              min="5"
              value={String(dynamicValues.retention_years ?? 5)}
              onChange={(e) => onChangeValue('retention_years', Math.max(5, Number(e.target.value || 5)))}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-5 pt-1">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(dynamicValues.finance_signoff_confirmed)}
              onChange={(e) => onChangeValue('finance_signoff_confirmed', e.target.checked)}
            />
            <span>Finance clearance confirmed for closure</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(dynamicValues.legal_hold_active)}
              onChange={(e) => onChangeValue('legal_hold_active', e.target.checked)}
            />
            <span>Legal Hold Active (blocks archival purge)</span>
          </label>
        </div>

        {trustBlocked && (
          <div className="p-2.5 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-[11px] text-red-800 dark:text-red-200 flex items-start gap-2">
            <AlertOctagon className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              <strong>Unbypassable Hard Block:</strong> Trust Balance must be 0.00 AED before submitting matter closure. Current balance:{' '}
              <span className="font-mono tabular-nums">
                AED {trustBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              . Save as Draft while Finance clears funds.
            </span>
          </div>
        )}
      </div>
    );
  }

  return null;
}
