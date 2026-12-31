import { AlertOctagon, AlertTriangle, CheckCircle2, ShieldAlert, Zap } from 'lucide-react';
import type { GateId, Role } from '../../types/domain';

export interface LiveGatePreviewResult {
  visibleFieldKeys: string[];
  hiddenFieldKeys: string[];
  mandatoryFieldKeys: string[];
  optionalFieldKeys: string[];
  gates: Array<{
    gateId: GateId;
    name: string;
    ownerRole: string;
    status: 'active' | 'skipped' | 'highlighted' | 'disabled';
    reason?: string;
    defaultHours: number;
    highRiskHours: number;
    urgentHours: number;
    exitCondition: string;
  }>;
  fastTrackEligible: boolean;
  fastTrackReasons: string[];
  eddRequired: boolean;
  sofSowRequired: boolean;
  eddReasons: string[];
  requiredApproverRoles: Role[];
  restrictedToRoles: Role[];
  hardBlocks: Array<{ ruleKey: string; name: string; message: string }>;
  warnings: Array<{ ruleKey: string; name: string; message: string }>;
}

interface DynamicGatePreviewRailProps {
  versionLabel?: string;
  workflowVersion?: string;
  simulation: LiveGatePreviewResult | null;
  loading?: boolean;
}

export function DynamicGatePreviewRail({
  versionLabel,
  workflowVersion,
  simulation,
  loading = false,
}: DynamicGatePreviewRailProps) {
  if (!simulation && !loading) return null;

  return (
    <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-slate-800 dark:text-slate-200">
            Live Gate Preview
          </span>
          {(workflowVersion || versionLabel) && (
            <span className="font-mono text-slate-500 dark:text-slate-400">
              {workflowVersion ?? 'wf-v2.2'} · {versionLabel ?? 'v1.0'}
            </span>
          )}
          {loading && (
            <span className="text-slate-400 dark:text-slate-500">Evaluating rules...</span>
          )}
          {simulation?.fastTrackEligible && (
            <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
              <Zap className="w-3 h-3 shrink-0" />
              Fast-Track Eligible
            </span>
          )}
          {simulation && !simulation.fastTrackEligible && simulation.fastTrackReasons.length > 0 && (
            <span className="text-amber-700 dark:text-amber-400 font-medium">
              Fast-Track Revoked / N/A
            </span>
          )}
          {simulation?.eddRequired && (
            <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
              <ShieldAlert className="w-3 h-3 shrink-0" />
              {simulation.sofSowRequired ? 'EDD + SoF/SoW Required' : 'EDD Required'}
            </span>
          )}
        </div>
        {simulation && simulation.requiredApproverRoles.length > 0 && (
          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
            Approvers: {simulation.requiredApproverRoles.map((r) => r.replace(/_/g, ' ')).join(', ')}
          </div>
        )}
      </div>

      {simulation && (
        <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
          {simulation.gates.map((g) => {
            const isSkipped = g.status === 'skipped' || g.status === 'disabled';
            const isHighlighted = g.status === 'highlighted';
            return (
              <div
                key={g.gateId}
                title={g.reason ? `${g.name}: ${g.reason}` : `${g.name} (${g.ownerRole})`}
                className={`px-2 py-1 rounded border text-[10px] leading-tight transition-colors ${
                  isSkipped
                    ? 'border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/40 text-slate-400 dark:text-slate-500 opacity-65'
                    : isHighlighted
                      ? 'border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-200'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-1 font-mono font-semibold tabular-nums">
                  <span>{g.gateId}</span>
                  {!isSkipped && (
                    <CheckCircle2
                      className={`w-2.5 h-2.5 shrink-0 ${
                        isHighlighted ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    />
                  )}
                </div>
                <div className="truncate mt-0.5">
                  {isSkipped ? 'N/A - Skipped' : g.name}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {simulation && simulation.hardBlocks.length > 0 && (
        <div className="p-2 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-[11px] text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertOctagon className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {simulation.hardBlocks.map((hb) => (
              <div key={hb.ruleKey}>
                <span className="font-semibold">Hard Block - {hb.name}:</span> {hb.message}
              </div>
            ))}
          </div>
        </div>
      )}

      {simulation && simulation.warnings.length > 0 && simulation.hardBlocks.length === 0 && (
        <div className="p-2 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {simulation.warnings.map((w) => (
              <div key={w.ruleKey}>
                <span className="font-semibold">{w.name}:</span> {w.message}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
