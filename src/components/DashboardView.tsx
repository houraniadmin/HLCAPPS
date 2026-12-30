import { AlertTriangle, ArrowRight, CheckCircle2, Clock, FileCheck2, Lock, Search, ShieldAlert, UserCheck, UserMinus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { userHasAnyRole } from '../lib/roles';
import { apiRequest, BootstrapPayload, formatAed, formatGstDateTime } from '../lib/api';
import { IntakeRequest, Jurisdiction, RiskBand } from '../types/domain';

interface DashboardViewProps {
  data: BootstrapPayload;
  onOpenRequest: (requestId: string) => void;
  onOpenNewRequest: () => void;
  onRefresh: () => void;
}

export function DashboardView({ data, onOpenRequest, onOpenNewRequest, onRefresh }: DashboardViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [jurisdictionFilter, setJurisdictionFilter] = useState<Jurisdiction | 'all'>('all');
  const [riskFilter, setRiskFilter] = useState<RiskBand | 'all'>('all');
  const [queueFilter, setQueueFilter] = useState<'all' | 'mine' | 'unclaimed'>('all');
  const [queueMsg, setQueueMsg] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reassignToUserId, setReassignToUserId] = useState<string>(data.personas[0]?.id ?? '');

  const canBulkReassign = userHasAnyRole(data.activeUser, [
    'responsible_partner',
    'conflicts_counsel',
    'compliance_mlro',
    'general_counsel',
    'management_committee',
    'it_admin',
  ]);

  async function handleBulkReassign() {
    if (selectedIds.length === 0 || !reassignToUserId) return;
    setQueueMsg(null);
    try {
      const res = await apiRequest<{ reassigned: number; assigneeName: string }>(
        '/api/requests/bulk-reassign',
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            requestIds: selectedIds,
            assigneeUserId: reassignToUserId,
            reason: 'Manager bulk queue rebalancing',
          }),
        }
      );
      setQueueMsg(`Reassigned ${res.reassigned} request(s) to ${res.assigneeName}.`);
      setSelectedIds([]);
      onRefresh();
    } catch (err) {
      setQueueMsg((err as Error).message);
    }
  }

  const metrics = useMemo(() => {
    const reqs = data.requests;
    const slaBreaches = reqs.filter((r) => r.slaBreached && r.state !== 'Open').length;
    const highRisk = reqs.filter((r) => r.riskAssessment?.effectiveBand === 'High').length;
    const medRisk = reqs.filter((r) => r.riskAssessment?.effectiveBand === 'Medium').length;
    const lowRisk = reqs.filter((r) => r.riskAssessment?.effectiveBand === 'Low').length;
    const heldCount = reqs.filter((r) => r.sideState === 'On hold').length;
    const myClaimedCount = reqs.filter((r) => r.claimedByUserId === data.activeUser.id).length;
    const expiringDocs = reqs.filter((r) =>
      r.kycRecords.some((k) => k.documentExpiryDate && k.documentExpiryDate <= '2027-04-01')
    ).length;
    const integrationIssues = data.integrationJobs.filter((j) => j.status !== 'completed').length;
    return { slaBreaches, highRisk, medRisk, lowRisk, heldCount, myClaimedCount, expiringDocs, integrationIssues };
  }, [data]);

  const filteredRequests = useMemo(() => {
    return data.requests.filter((r) => {
      if (jurisdictionFilter !== 'all' && r.jurisdiction !== jurisdictionFilter) return false;
      if (riskFilter !== 'all' && r.riskAssessment?.effectiveBand !== riskFilter) return false;
      if (data.complianceSettings.personalTaskClaimingEnabled) {
        if (queueFilter === 'mine' && r.claimedByUserId !== data.activeUser.id) return false;
        if (queueFilter === 'unclaimed' && r.claimedByUserId) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hitText = `${r.referenceNumber} ${r.title} ${r.responsiblePartnerName} ${r.practice} ${r.office ?? ''} ${r.threeEClientNumber ?? ''} ${r.threeEMatterNumber ?? ''} ${r.claimedByName ?? ''}`.toLowerCase();
        if (!hitText.includes(q)) return false;
      }
      return true;
    });
  }, [data.requests, data.complianceSettings.personalTaskClaimingEnabled, data.activeUser.id, jurisdictionFilter, riskFilter, queueFilter, searchQuery]);

  const hiddenByWallCount = data.totalRequestsInSystem - data.requests.length;

  async function handleClaimToggle(e: React.MouseEvent, req: IntakeRequest) {
    e.stopPropagation();
    setQueueMsg(null);
    try {
      const endpoint = req.claimedByUserId ? `/api/requests/${req.id}/release` : `/api/requests/${req.id}/claim`;
      await apiRequest(endpoint, data.activeUser.id, { method: 'POST' });
      onRefresh();
    } catch (err) {
      setQueueMsg((err as Error).message);
    }
  }

  return (
    <div className="space-y-6">
      {/* Operational KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Visible Active Queue</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {data.requests.length}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {metrics.heldCount} on hold · {metrics.myClaimedCount} mine
            </span>
          </div>
          {hiddenByWallCount > 0 && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{hiddenByWallCount} restricted by RLS / ethical wall</span>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">SLA Breaches & Ageing</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className={`text-2xl font-semibold font-mono tabular-nums ${metrics.slaBreaches > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'}`}>
              {metrics.slaBreaches}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">Business-hour targets</span>
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>{data.monitoringAlerts.filter((a) => a.status === 'open').length} monitoring alerts open</span>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Risk & Governance Controls</div>
          <div className="mt-2 flex items-baseline gap-3 font-mono tabular-nums text-sm">
            <span className="text-red-600 dark:text-red-400 font-semibold">{metrics.highRisk} High</span>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <span className="text-amber-600 dark:text-amber-400 font-semibold">{metrics.medRisk} Med</span>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{metrics.lowRisk} Low</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Four-Eyes: {data.complianceSettings.fourEyesReviewEnabled ? 'Enforced' : 'Off'} · {metrics.expiringDocs} docs &lt;90d
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">PostgreSQL RLS & Audit</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className={`text-2xl font-semibold font-mono tabular-nums ${
              data.supabaseConfig?.dbConnected
                ? 'text-emerald-600 dark:text-emerald-400'
                : data.supabaseConfig?.postgresOnly
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-sky-700 dark:text-sky-400'
            }`}>
              {data.supabaseConfig?.dbConnected
                ? 'RLS Active'
                : data.supabaseConfig?.postgresOnly
                  ? 'DB Offline'
                  : data.supabaseConfig?.localTableStore?.active
                    ? 'Local Store'
                    : 'Memory'}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {data.auditVerification.valid ? 'Chain verified' : 'Chain mismatch'}
              {!data.supabaseConfig?.dbConnected && !data.supabaseConfig?.postgresOnly && data.supabaseConfig?.localTableStore?.persistedTablesCount
                ? ` · ${data.supabaseConfig.localTableStore.persistedTablesCount} tbl`
                : ''}
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {!data.supabaseConfig?.dbConnected && data.supabaseConfig?.postgresOnly
              ? `PostgreSQL required - writes paused${data.supabaseConfig?.dbError ? ` (${data.supabaseConfig.dbError})` : ''}`
              : `${data.reconciliation.reconciled3ECount}/${data.reconciliation.openMattersCount} open matters synced to 3E`}
          </div>
        </div>
      </div>

      {data.slaAlerts.length > 0 && (
        <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-md text-xs space-y-1">
          <div className="font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              SLA Escalations ({data.slaAlerts.filter((a) => a.severity === 'breached').length} breached · {data.slaAlerts.filter((a) => a.severity === 'warning').length} warning)
            </span>
          </div>
          <div className="text-amber-800 dark:text-amber-300/90 space-y-0.5">
            {data.slaAlerts.slice(0, 3).map((a) => (
              <div key={a.id}>• {a.message}</div>
            ))}
          </div>
        </div>
      )}

      {queueMsg && (
        <div className="p-3 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 rounded-md text-xs text-sky-900 dark:text-sky-200">
          {queueMsg}
        </div>
      )}

      {canBulkReassign && selectedIds.length > 0 && (
        <div className="p-3 bg-white dark:bg-slate-900 border border-[#1E3A5F]/40 dark:border-sky-700 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="font-medium text-slate-900 dark:text-slate-100">
            {selectedIds.length} request{selectedIds.length === 1 ? '' : 's'} selected for bulk reassignment
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={reassignToUserId}
              onChange={(e) => setReassignToUserId(e.target.value)}
              className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              {data.personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.roleLabel})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleBulkReassign}
              className="px-3 py-1.5 bg-[#1E3A5F] text-white font-medium rounded hover:bg-[#162b47]"
            >
              Reassign Selected
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="px-2.5 py-1.5 text-slate-600 dark:text-slate-300"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Filters & Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search reference, client, partner, or assignee..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {data.complianceSettings.personalTaskClaimingEnabled && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                {(
                  [
                    ['all', 'All Queue'],
                    ['mine', `My Claimed (${metrics.myClaimedCount})`],
                    ['unclaimed', 'Unclaimed'],
                  ] as const
                ).map(([qKey, label]) => (
                  <button
                    key={qKey}
                    type="button"
                    onClick={() => setQueueFilter(qKey)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      queueFilter === qKey
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              {(['all', 'onshore', 'DIFC', 'ADGM', 'KSA'] as const).map((jur) => (
                <button
                  key={jur}
                  type="button"
                  onClick={() => setJurisdictionFilter(jur)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    jurisdictionFilter === jur
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {jur === 'all' ? 'All Jurisdictions' : jur === 'onshore' ? 'Onshore UAE' : jur}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              {(['all', 'High', 'Medium', 'Low'] as const).map((band) => (
                <button
                  key={band}
                  type="button"
                  onClick={() => setRiskFilter(band)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    riskFilter === band
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {band === 'all' ? 'All Risk' : band}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* High-Density Requests Table */}
        {filteredRequests.length === 0 ? (
          <div className="p-12 text-center">
            <FileCheck2 className="w-8 h-8 text-slate-400 mx-auto mb-3" />
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">No intake requests match the current filter</div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Adjust your search terms or create a new intake request.
            </p>
            {(data.effectiveAccess?.functions.create_intake ?? true) && (
              <button
                type="button"
                onClick={onOpenNewRequest}
                className="mt-4 px-4 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162b47] transition-colors"
              >
                New Intake Request
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/50">
                  {canBulkReassign && (
                    <th className="py-3 pl-4 pr-2 w-8">
                      <input
                        type="checkbox"
                        aria-label="Select all visible requests"
                        checked={filteredRequests.length > 0 && selectedIds.length === filteredRequests.length}
                        onChange={(e) =>
                          setSelectedIds(e.target.checked ? filteredRequests.map((r) => r.id) : [])
                        }
                      />
                    </th>
                  )}
                  <th className="py-3 px-4">Reference & Matter</th>
                  <th className="py-3 px-4">Jurisdiction / Practice</th>
                  <th className="py-3 px-4">Workflow & Queue Owner</th>
                  <th className="py-3 px-4">Active Gate & SLA</th>
                  <th className="py-3 px-4">Risk Score</th>
                  <th className="py-3 px-4 text-right">Est. Fee</th>
                  <th className="py-3 px-4 text-right">Queue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {filteredRequests.map((req) => (
                  <RequestRow
                    key={req.id}
                    request={req}
                    activeUserId={data.activeUser.id}
                    claimingEnabled={data.complianceSettings.personalTaskClaimingEnabled}
                    showCheckbox={canBulkReassign}
                    checked={selectedIds.includes(req.id)}
                    onToggleSelect={(e) => {
                      e.stopPropagation();
                      setSelectedIds((prev) =>
                        prev.includes(req.id) ? prev.filter((x) => x !== req.id) : [...prev, req.id]
                      );
                    }}
                    onOpen={() => onOpenRequest(req.id)}
                    onClaimToggle={(e) => handleClaimToggle(e, req)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function RequestRow({
  request,
  activeUserId,
  claimingEnabled,
  showCheckbox,
  checked,
  onToggleSelect,
  onOpen,
  onClaimToggle,
}: {
  request: IntakeRequest;
  activeUserId: string;
  claimingEnabled: boolean;
  showCheckbox: boolean;
  checked: boolean;
  onToggleSelect: (e: React.MouseEvent) => void;
  onOpen: () => void;
  onClaimToggle: (e: React.MouseEvent) => void;
}) {
  const activeGate =
    request.gates.find((g) => g.status === 'blocked') ??
    request.gates.find((g) => g.status === 'in_progress') ??
    request.gates[request.gates.length - 1];

  const band = request.riskAssessment?.effectiveBand ?? 'Medium';
  const score = request.riskAssessment?.rawScore ?? 0;
  const claimedByMe = request.claimedByUserId === activeUserId;

  return (
    <tr
      onClick={onOpen}
      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
    >
      {showCheckbox && (
        <td className="py-3.5 pl-4 pr-2 align-top" onClick={onToggleSelect}>
          <input type="checkbox" checked={checked} readOnly aria-label={`Select ${request.referenceNumber}`} />
        </td>
      )}
      <td className="py-3.5 px-4 align-top">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-medium text-[#1E3A5F] dark:text-sky-400 tabular-nums">
            {request.referenceNumber}
          </span>
          {request.fastTrackActive && (
            <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
              · Fast Track
            </span>
          )}
          {request.urgentOpening.requested && (
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
              · Urgent Opening
            </span>
          )}
        </div>
        <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100 line-clamp-1">
          {request.title}
        </div>
        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          RP: {request.responsiblePartnerName}
          {request.threeEClientNumber ? ` · 3E Cli #${request.threeEClientNumber}` : ''}
          {request.threeEMatterNumber ? ` · Mat #${request.threeEMatterNumber}` : ''}
          {' · '}Updated {formatGstDateTime(request.updatedAt)}
        </div>
      </td>
      <td className="py-3.5 px-4 align-top text-xs text-slate-600 dark:text-slate-300">
        <div className="font-medium text-slate-900 dark:text-slate-100">
          {request.jurisdiction === 'onshore' ? 'UAE Onshore' : request.jurisdiction}
          {request.office ? ` · ${request.office}` : ''}
        </div>
        <div className="mt-0.5 text-slate-500 dark:text-slate-400">{request.practice}</div>
      </td>
      <td className="py-3.5 px-4 align-top text-xs">
        <div className="font-medium text-slate-900 dark:text-slate-100">{request.state}</div>
        {request.claimedByName ? (
          <div className="mt-0.5 text-sky-700 dark:text-sky-400 font-medium">
            Claimed: {claimedByMe ? 'You' : request.claimedByName}
          </div>
        ) : (
          <div className="mt-0.5 text-slate-400">Unclaimed shared queue</div>
        )}
        {request.sideState && (
          <div className="mt-0.5 flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{request.sideState}</span>
          </div>
        )}
      </td>
      <td className="py-3.5 px-4 align-top text-xs">
        <div className="flex items-center gap-1.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
          {activeGate.status === 'blocked' ? (
            <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
          ) : activeGate.status === 'passed' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          ) : (
            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          )}
          <span>{activeGate.gate} {activeGate.name}</span>
        </div>
        <div className={`mt-0.5 ${request.slaBreached && request.state !== 'Open' ? 'text-red-600 dark:text-red-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
          {request.slaBreached && request.state !== 'Open' ? 'SLA Breached' : `Target ${activeGate.targetSlaHours}h`}
        </div>
      </td>
      <td className="py-3.5 px-4 align-top text-xs">
        <div className={`font-semibold font-mono tabular-nums ${
          band === 'High'
            ? 'text-red-600 dark:text-red-400'
            : band === 'Medium'
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-emerald-600 dark:text-emerald-400'
        }`}>
          {band} ({score}/100)
        </div>
        <div className="mt-0.5 text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          {request.pinnedVersions.riskModelVersion}
        </div>
      </td>
      <td className="py-3.5 px-4 align-top text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
        {formatAed(request.estimatedFeeAed)}
      </td>
      <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
        <div className="inline-flex items-center gap-2">
          {claimingEnabled && (
            <button
              type="button"
              onClick={onClaimToggle}
              className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                claimedByMe
                  ? 'border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/30'
                  : request.claimedByUserId
                    ? 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-900'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {request.claimedByUserId ? (
                <>
                  <UserMinus className="w-3 h-3" />
                  <span>Release</span>
                </>
              ) : (
                <>
                  <UserCheck className="w-3 h-3" />
                  <span>Claim</span>
                </>
              )}
            </button>
          )}
          <ArrowRight className="w-4 h-4 text-slate-400 inline-block" />
        </div>
      </td>
    </tr>
  );
}
