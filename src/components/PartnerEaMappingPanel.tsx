import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Edit3,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';
import { EA_TASK_SCOPES } from '../lib/roles';
import type { EaTaskScope, PartnerEaMapping } from '../types/domain';

interface UnifiedPartnerSummary {
  key: string;
  id: string;
  partnerUserId: string | null;
  elite3ePartnerId: string | null;
  timekeeperId: string | null;
  name: string;
  email: string;
  linkedUserEmail: string | null;
  linkedUserName: string | null;
  office: string;
  practice: string;
  title: string;
  source: 'timekeeper_api' | 'synced_clients' | 'both' | 'local_user';
  linkStatus: 'matched_auto' | 'matched_manual' | 'unlinked_3e' | 'local_only';
  isActive: boolean;
}

interface PartnerEaUserSummary {
  id: string;
  name: string;
  email: string;
  office: string;
  practice: string;
  jobTitle?: string;
  role?: string;
  roleLabel?: string;
  hasEaRole?: boolean;
  source?: 'local_rbac' | 'entra_mirror' | 'elite3e';
  active: boolean;
}

interface PendingRenewalPair {
  id: string;
  partnerUserId: string;
  eaUserId?: string;
  clientName: string;
  documentName: string;
  status: string;
  dueDate: string;
}

interface PartnerEaPayload {
  canManage: boolean;
  mappings: PartnerEaMapping[];
  partners: UnifiedPartnerSummary[];
  executiveAssistants: PartnerEaUserSummary[];
  linkableUsers?: PartnerEaUserSummary[];
  syncMeta?: {
    lastSyncedAt: string | null;
    lastProtocolUsed: string | null;
    total3EPartners: number;
    raw3ERecordsTotal?: number;
    hiddenNonPartnerCount?: number;
    matchedCount: number;
    unlinkedCount: number;
    titleBreakdown?: Array<{ label: string; count: number }>;
    detectedRawFields?: string[];
  };
  pendingRenewalsByPair: PendingRenewalPair[];
}

type StatusFilter = 'all' | 'matched' | 'unlinked';

function mappingMatchesPartner(m: PartnerEaMapping, p: UnifiedPartnerSummary): boolean {
  if (p.partnerUserId && m.partnerUserId === p.partnerUserId) return true;
  if (p.elite3ePartnerId && m.elite3ePartnerId === p.elite3ePartnerId) return true;
  return false;
}

function sourceLabel(src: UnifiedPartnerSummary['source']): string {
  switch (src) {
    case 'timekeeper_api':
      return '3E Timekeepers';
    case 'synced_clients':
      return '3E Synced Clients';
    case 'both':
      return '3E Timekeepers & Clients';
    default:
      return 'Local RBAC User';
  }
}

export function PartnerEaMappingPanel({
  activeUserId,
  onChanged,
}: {
  activeUserId: string;
  onChanged: () => void;
}) {
  const [payload, setPayload] = useState<PartnerEaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing3E, setSyncing3E] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);
  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [showInactive, setShowInactive] = useState(false);
  const [showAll3ERecords, setShowAll3ERecords] = useState(false);

  // Add EA Modal
  const [addPartner, setAddPartner] = useState<UnifiedPartnerSummary | null>(null);
  const [eaSearch, setEaSearch] = useState('');
  const [showAllUsersForEa, setShowAllUsersForEa] = useState(false);
  const [selectedEaId, setSelectedEaId] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [scopes, setScopes] = useState<EaTaskScope[]>(['intake_drafting', 'kyc_doc_upload', 'expiry_renewals']);
  const [addReason, setAddReason] = useState('');

  // Link User Email Modal
  const [linkPartner, setLinkPartner] = useState<UnifiedPartnerSummary | null>(null);
  const [linkUserSearch, setLinkUserSearch] = useState('');
  const [linkUserId, setLinkUserId] = useState('');
  const [linkEmail, setLinkEmail] = useState('');
  const [linkReason, setLinkReason] = useState('');

  // Edit Mapping Modal
  const [editingMapping, setEditingMapping] = useState<PartnerEaMapping | null>(null);
  const [editIsPrimary, setEditIsPrimary] = useState(false);
  const [editScopes, setEditScopes] = useState<EaTaskScope[]>([]);
  const [editReason, setEditReason] = useState('');

  // Deactivate Modal
  const [deactivatingMapping, setDeactivatingMapping] = useState<PartnerEaMapping | null>(null);
  const [deactivateReason, setDeactivateReason] = useState('');
  const [reassignToEaId, setReassignToEaId] = useState('');

  const [tkActivity, setTkActivity] = useState<
    Record<number, { lastWorkDate: string | null; activeMattersCount: number; entryCount: number; totalHrs: number }>
  >({});

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, actRes] = await Promise.all([
        apiRequest<PartnerEaPayload>(
          `/api/admin/partner-ea-mappings${showAll3ERecords ? '?includeNonPartners=true' : ''}`,
          activeUserId
        ),
        apiRequest<{
          activeTimekeepersByIndex?: Array<{
            timekeeperIndex: number;
            lastWorkDate: string | null;
            activeMattersCount: number;
            entryCount: number;
            totalHrs: number;
          }>;
        }>('/api/elite3e/intelligence/matter-activity', activeUserId).catch(() => null),
      ]);
      setPayload(res);
      if (actRes?.activeTimekeepersByIndex) {
        const map: typeof tkActivity = {};
        for (const item of actRes.activeTimekeepersByIndex) {
          map[item.timekeeperIndex] = {
            lastWorkDate: item.lastWorkDate,
            activeMattersCount: item.activeMattersCount,
            entryCount: item.entryCount,
            totalHrs: item.totalHrs,
          };
        }
        setTkActivity(map);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeUserId, showAll3ERecords]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const eaById = useMemo(() => {
    const map = new Map<string, PartnerEaUserSummary>();
    for (const u of payload?.linkableUsers ?? []) map.set(u.id, u);
    for (const ea of payload?.executiveAssistants ?? []) map.set(ea.id, ea);
    return map;
  }, [payload]);

  const partnerNameForMapping = useCallback(
    (m: PartnerEaMapping): string => {
      const hit = (payload?.partners ?? []).find((p) => mappingMatchesPartner(m, p));
      return hit?.name ?? m.partnerUserId ?? m.elite3ePartnerId ?? 'Partner';
    },
    [payload]
  );

  const counts = useMemo(() => {
    const list = payload?.partners ?? [];
    const matched = list.filter(
      (p) => p.linkStatus === 'matched_auto' || p.linkStatus === 'matched_manual' || p.linkStatus === 'local_only'
    ).length;
    const unlinked = list.filter((p) => p.linkStatus === 'unlinked_3e').length;
    return { all: list.length, matched, unlinked };
  }, [payload]);

  const filteredPartners = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = payload?.partners ?? [];
    return list.filter((p) => {
      if (statusFilter === 'matched' && p.linkStatus === 'unlinked_3e') return false;
      if (statusFilter === 'unlinked' && p.linkStatus !== 'unlinked_3e') return false;
      if (!q) return true;
      if (
        p.name.toLowerCase().includes(q) ||
        p.email.toLowerCase().includes(q) ||
        (p.linkedUserEmail ?? '').toLowerCase().includes(q) ||
        (p.timekeeperId ?? '').toLowerCase().includes(q) ||
        p.office.toLowerCase().includes(q) ||
        p.practice.toLowerCase().includes(q)
      ) {
        return true;
      }
      const mapped = (payload?.mappings ?? []).filter((m) => mappingMatchesPartner(m, p));
      return mapped.some((m) => {
        const ea = eaById.get(m.eaUserId);
        return ea ? ea.name.toLowerCase().includes(q) || ea.email.toLowerCase().includes(q) : false;
      });
    });
  }, [payload, search, statusFilter, eaById]);

  const selectableEas = useMemo(() => {
    const q = eaSearch.trim().toLowerCase();
    const list =
      showAllUsersForEa && payload?.linkableUsers && payload.linkableUsers.length > 0
        ? payload.linkableUsers
        : (payload?.executiveAssistants ?? []);
    if (!q) return list;
    return list.filter(
      (ea) =>
        ea.name.toLowerCase().includes(q) ||
        ea.email.toLowerCase().includes(q) ||
        ea.office.toLowerCase().includes(q) ||
        (ea.jobTitle ?? '').toLowerCase().includes(q) ||
        (ea.roleLabel ?? '').toLowerCase().includes(q)
    );
  }, [payload, eaSearch, showAllUsersForEa]);

  const selectableLinkUsers = useMemo(() => {
    const q = linkUserSearch.trim().toLowerCase();
    const list = payload?.linkableUsers ?? [];
    if (!q) return list;
    return list.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.office.toLowerCase().includes(q)
    );
  }, [payload, linkUserSearch]);

  type PartnerSyncResponse = {
    ok: boolean;
    protocolUsed: string;
    endpointUsed?: string | null;
    warning?: string | null;
    dbSaved: boolean;
    counts: {
      total: number;
      partnerTitleMatches?: number;
      added: number;
      updated: number;
      fromTimekeeperApi: number;
      matchedByEmail: number;
      newlyMatched: number;
      rolesAutoAssigned: number;
      skippedNonPartners?: number;
      promotedMappings: number;
    };
  };

  const formatPartnerSyncNotice = useCallback((res: PartnerSyncResponse) => {
    const warnText = res.warning ? ` Note: ${res.warning}` : '';
    const partnerCountText =
      typeof res.counts.partnerTitleMatches === 'number'
        ? ` · ${res.counts.partnerTitleMatches} partner-titled`
        : '';
    const skipText =
      typeof res.counts.skippedNonPartners === 'number' && res.counts.skippedNonPartners > 0
        ? `, skipped non-partner roles: ${res.counts.skippedNonPartners}`
        : '';
    return `Synced ${res.counts.total} 3E record(s) (${res.counts.fromTimekeeperApi} from 3E timekeepers endpoint, ${res.counts.added} new${partnerCountText}). Email-matched: ${res.counts.matchedByEmail}, roles auto-assigned: ${res.counts.rolesAutoAssigned}${skipText}, EA mappings promoted: ${res.counts.promotedMappings}. Saved locally${res.dbSaved ? ' and to PostgreSQL' : ''}.${warnText}`;
  }, []);

  const pollPartnerSyncStatus = useCallback(async () => {
    try {
      const status = await apiRequest<{
        running: boolean;
        lastError?: string | null;
        lastResult?: PartnerSyncResponse | null;
      }>('/api/admin/elite3e-partners/sync/status', activeUserId, { cache: 'no-store' });

      if (status.running) {
        setSyncing3E(true);
        if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = window.setTimeout(() => {
          void pollPartnerSyncStatus();
        }, 2500);
        return;
      }

      setSyncing3E(false);
      if (status.lastError) {
        setError(status.lastError);
      } else if (status.lastResult) {
        setNotice(formatPartnerSyncNotice(status.lastResult));
        await loadData();
        onChangedRef.current();
      }
    } catch {
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = window.setTimeout(() => {
        void pollPartnerSyncStatus();
      }, 4000);
    }
  }, [activeUserId, formatPartnerSyncNotice, loadData]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await apiRequest<{ running: boolean }>(
          '/api/admin/elite3e-partners/sync/status',
          activeUserId,
          { cache: 'no-store' }
        );
        if (!cancelled && status.running) {
          setSyncing3E(true);
          if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
          pollTimerRef.current = window.setTimeout(() => {
            void pollPartnerSyncStatus();
          }, 2500);
        }
      } catch {
        // Ignore on initial mount
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeUserId, pollPartnerSyncStatus]);

  const handleSync3EPartners = async () => {
    setSyncing3E(true);
    setError(null);
    setNotice(null);
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    try {
      const res = await apiRequest<
        Partial<PartnerSyncResponse> & { accepted?: boolean; alreadyRunning?: boolean }
      >('/api/admin/elite3e-partners/sync', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ async: true }),
      });

      if (res.accepted) {
        setNotice(
          res.alreadyRunning
            ? 'Partner sync is already running in the background — waiting for results…'
            : 'Elite 3E Partner Sync started in the background (resolving titles via TkprDate → Title and emails via WF_User). Results will appear automatically.'
        );
        pollTimerRef.current = window.setTimeout(() => {
          void pollPartnerSyncStatus();
        }, 2000);
        return;
      }

      if (res.counts) {
        setNotice(formatPartnerSyncNotice(res as PartnerSyncResponse));
      }
      await loadData();
      onChanged();
      setSyncing3E(false);
    } catch (e) {
      setError((e as Error).message);
      setSyncing3E(false);
    }
  };

  const openAddModal = (partner: UnifiedPartnerSummary) => {
    setAddPartner(partner);
    setEaSearch('');
    setSelectedEaId('');
    const hasPrimary = (payload?.mappings ?? []).some(
      (m) => mappingMatchesPartner(m, partner) && m.status === 'active' && m.isPrimary
    );
    setIsPrimary(!hasPrimary);
    setScopes(['intake_drafting', 'kyc_doc_upload', 'expiry_renewals']);
    setAddReason('');
    setError(null);
  };

  const openLinkModal = (partner: UnifiedPartnerSummary) => {
    setLinkPartner(partner);
    setLinkUserSearch('');
    setLinkUserId(partner.partnerUserId ?? '');
    setLinkEmail(partner.linkedUserEmail ?? partner.email ?? '');
    setLinkReason('');
    setError(null);
  };

  const openEditModal = (mapping: PartnerEaMapping) => {
    setEditingMapping(mapping);
    setEditIsPrimary(mapping.isPrimary);
    setEditScopes([...mapping.taskScopes]);
    setEditReason('');
    setError(null);
  };

  const openDeactivateModal = (mapping: PartnerEaMapping) => {
    setDeactivatingMapping(mapping);
    setDeactivateReason('');
    const fallback = (payload?.mappings ?? []).find((m) => {
      if (m.status !== 'active' || m.eaUserId === mapping.eaUserId) return false;
      if (mapping.partnerUserId) return m.partnerUserId === mapping.partnerUserId;
      return Boolean(mapping.elite3ePartnerId && m.elite3ePartnerId === mapping.elite3ePartnerId);
    });
    setReassignToEaId(fallback?.eaUserId ?? '');
    setError(null);
  };

  const toggleScope = (
    list: EaTaskScope[],
    setter: (next: EaTaskScope[]) => void,
    scope: EaTaskScope
  ) => {
    setter(list.includes(scope) ? list.filter((s) => s !== scope) : [...list, scope]);
  };

  const submitAdd = async () => {
    if (!addPartner || !selectedEaId) {
      setError('Select an Executive Assistant to map.');
      return;
    }
    if (scopes.length === 0) {
      setError('Select at least one allowed task scope.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/admin/partner-ea-mappings', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          partnerUserId: addPartner.partnerUserId ?? undefined,
          elite3ePartnerId: addPartner.elite3ePartnerId ?? undefined,
          eaUserId: selectedEaId,
          isPrimary,
          taskScopes: scopes,
          reason: addReason.trim() || `Mapped EA to ${addPartner.name}`,
        }),
      });
      setNotice(
        `Mapped ${eaById.get(selectedEaId)?.name ?? 'EA'} to ${addPartner.name}${
          !addPartner.partnerUserId ? ' (saved on unlinked 3E partner — will auto-promote when matched by email)' : ''
        }.`
      );
      setAddPartner(null);
      await loadData();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitLinkUser = async () => {
    if (!linkPartner?.elite3ePartnerId) return;
    if (!linkUserId && !linkEmail.trim()) {
      setError('Select an internal user or enter their email address.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        roleAssigned: boolean;
        skippedDueToOverride: boolean;
        promotedMappings: number;
      }>(`/api/admin/elite3e-partners/${encodeURIComponent(linkPartner.elite3ePartnerId)}/link-user`, activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          userId: linkUserId || undefined,
          email: linkEmail.trim() || undefined,
          reason: linkReason.trim() || `Linked 3E partner ${linkPartner.name} to internal user email`,
        }),
      });
      const roleMsg = res.roleAssigned
        ? ' Assigned responsible_partner role.'
        : res.skippedDueToOverride
          ? ' Kept existing role due to manual IT Admin override.'
          : '';
      const mapMsg =
        res.promotedMappings > 0
          ? ` Carried over ${res.promotedMappings} existing EA mapping(s).`
          : '';
      setNotice(`Linked ${linkPartner.name} and saved locally.${roleMsg}${mapMsg}`);
      setLinkPartner(null);
      await loadData();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitEdit = async () => {
    if (!editingMapping) return;
    if (editScopes.length === 0) {
      setError('Select at least one allowed task scope.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/partner-ea-mappings/${editingMapping.id}`, activeUserId, {
        method: 'PATCH',
        body: JSON.stringify({
          isPrimary: editIsPrimary,
          taskScopes: editScopes,
          reason: editReason.trim() || 'Updated Partner–EA primary flag / task scopes',
        }),
      });
      setNotice('Partner–EA mapping updated locally and recorded in audit trail.');
      setEditingMapping(null);
      await loadData();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitDeactivate = async () => {
    if (!deactivatingMapping) return;
    if (deactivateReason.trim().length < 6) {
      setError('Please enter a mandatory deactivation reason (minimum 6 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(
        `/api/admin/partner-ea-mappings/${deactivatingMapping.id}/deactivate`,
        activeUserId,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: deactivateReason.trim(),
            reassignToEaId: reassignToEaId || undefined,
          }),
        }
      );
      setNotice('Partner–EA mapping deactivated (historical record preserved for audit).');
      setDeactivatingMapping(null);
      await loadData();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openRenewalsForDeactivation = useMemo(() => {
    if (!deactivatingMapping?.partnerUserId) return [];
    return (payload?.pendingRenewalsByPair ?? []).filter(
      (r) =>
        r.partnerUserId === deactivatingMapping.partnerUserId &&
        r.eaUserId === deactivatingMapping.eaUserId &&
        r.status === 'pending'
    );
  }, [deactivatingMapping, payload]);

  const rejectedRenewalsForDeactivation = useMemo(() => {
    if (!deactivatingMapping?.partnerUserId) return [];
    return (payload?.pendingRenewalsByPair ?? []).filter(
      (r) =>
        r.partnerUserId === deactivatingMapping.partnerUserId &&
        r.eaUserId === deactivatingMapping.eaUserId &&
        r.status === 'rejected_reupload'
    );
  }, [deactivatingMapping, payload]);

  if (loading && !payload) {
    return (
      <div className="p-8 text-center text-xs text-slate-500">
        Loading Partners &amp; Executive Assistant mappings…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Governance Guardrail & Sync Strip */}
      <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 max-w-3xl">
          <Shield className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div>
              <span className="font-semibold text-slate-900 dark:text-slate-100">Hard Governance Guardrails:</span>{' '}
              Mapping an EA grants scoped delegation only (<span className="font-mono">task_scopes</span>). It{' '}
              <span className="font-medium">never</span> inherits G5 acceptance, conflict clearance, risk overrides, or{' '}
              <span className="font-mono">mlro_restricted_cases</span> access. Ethical Walls always take precedence.
            </div>
            {payload?.syncMeta?.lastSyncedAt && (
              <div className="text-[11px] font-mono text-slate-500">
                Last 3E Partner Sync: {formatGstDateTime(payload.syncMeta.lastSyncedAt)} ·{' '}
                {payload.syncMeta.total3EPartners} 3E partner(s) ({payload.syncMeta.matchedCount} matched by email,{' '}
                {payload.syncMeta.unlinkedCount} unlinked
                {(payload.syncMeta.hiddenNonPartnerCount ?? 0) > 0
                  ? ` · ${payload.syncMeta.hiddenNonPartnerCount} non-partner record(s) hidden`
                  : ''}
                )
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {payload?.canManage && (
            <button
              type="button"
              disabled={syncing3E}
              onClick={() => void handleSync3EPartners()}
              className="px-3 py-1.5 rounded bg-[#1E3A5F] text-white text-xs font-medium hover:bg-[#162C49] disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {syncing3E ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Database className="w-3.5 h-3.5" />
              )}
              Sync Partners from 3E
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData()}
            className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-800 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{notice}</span>
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-700 hover:underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {payload?.canManage && (payload.syncMeta?.hiddenNonPartnerCount ?? 0) > 0 && !showAll3ERecords && (
        <div className="rounded border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div>
              <strong>{payload.syncMeta?.hiddenNonPartnerCount}</strong> synced Elite 3E record(s) are hidden because they do not carry a Partner title/category.
              {(payload.syncMeta?.titleBreakdown?.length ?? 0) > 0 && (
                <span className="ml-1 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                  Detected titles:{' '}
                  {payload.syncMeta!.titleBreakdown!.map((t) => `${t.label}: ${t.count}`).join(' · ')}
                </span>
              )}
            </div>
            {(payload.syncMeta?.detectedRawFields?.length ?? 0) > 0 && (
              <div className="font-mono text-[10px] text-amber-800/80 dark:text-amber-300/80">
                3E fields returned: {payload.syncMeta!.detectedRawFields!.join(', ')}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowAll3ERecords(true)}
            className="px-2.5 py-1 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 shrink-0"
          >
            Inspect all {payload.syncMeta?.raw3ERecordsTotal ?? payload.syncMeta?.hiddenNonPartnerCount} 3E records
          </button>
        </div>
      )}

      {/* Filters, Status Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5 text-xs">
            {(
              [
                ['all', `All Partners (${counts.all})`],
                ['matched', `Matched (${counts.matched})`],
                ['unlinked', `Unlinked 3E (${counts.unlinked})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStatusFilter(id)}
                className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                  statusFilter === id
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-sm border border-slate-200 dark:border-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[240px] max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter Partner, 3E ID, email, or EA…"
              className="w-full pl-9 pr-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {payload?.canManage && (payload.syncMeta?.hiddenNonPartnerCount ?? 0) > 0 && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={showAll3ERecords}
                onChange={(e) => setShowAll3ERecords(e.target.checked)}
                className="rounded border-slate-300"
              />
              Include non-partner / untitled 3E records ({payload.syncMeta?.hiddenNonPartnerCount})
            </label>
          )}
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-slate-300"
            />
            Show historical (inactive) mappings
          </label>
        </div>
      </div>

      {/* Unified Partners Table */}
      <div className="rounded border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-950">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th className="py-2.5 px-4">Partner &amp; Email Match</th>
              <th className="py-2.5 px-3">3E Source / Office</th>
              <th className="py-2.5 px-3">Mapped Executive Assistants &amp; Task Scopes</th>
              {payload?.canManage && <th className="py-2.5 px-4 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {filteredPartners.map((partner) => {
              const partnerMappings = (payload?.mappings ?? []).filter(
                (m) => mappingMatchesPartner(m, partner) && (showInactive || m.status === 'active')
              );
              return (
                <tr key={partner.key} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                  <td className="py-3 px-4 min-w-[240px] space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{partner.name}</span>
                      {partner.linkStatus === 'matched_auto' && (
                        <span className="px-1.5 py-0.5 rounded border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                          Matched · Email
                        </span>
                      )}
                      {partner.linkStatus === 'matched_manual' && (
                        <span className="px-1.5 py-0.5 rounded border border-sky-300 bg-sky-50 dark:bg-sky-950/40 dark:border-sky-800 text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                          Matched · Admin
                        </span>
                      )}
                      {partner.linkStatus === 'unlinked_3e' && (
                        <span className="px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                          Unlinked 3E
                        </span>
                      )}
                      {partner.linkStatus === 'local_only' && (
                        <span className="px-1.5 py-0.5 rounded border border-slate-300 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-700 dark:text-slate-300">
                          Local RBAC
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {partner.linkedUserEmail || partner.email || 'No email on 3E record'}
                    </div>
                    {partner.timekeeperId && (
                      <div className="text-[10px] font-mono text-slate-400">
                        3E Tkpr ID: {partner.timekeeperId}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3 min-w-[160px] space-y-0.5">
                    <div className="text-slate-800 dark:text-slate-200">
                      {partner.office}
                      {partner.practice && partner.practice !== '—' ? ` · ${partner.practice}` : ''}
                    </div>
                    <div className="text-[11px] text-slate-500">{sourceLabel(partner.source)}</div>
                    <div className="text-[10px] text-slate-400">{partner.title}</div>
                    {partner.timekeeperId && /^\d+$/.test(partner.timekeeperId) && tkActivity[Number(partner.timekeeperId)] && (
                      <div className="text-[10px] font-mono text-sky-700 dark:text-sky-400">
                        Active TimeCard: {tkActivity[Number(partner.timekeeperId)].activeMattersCount} matter(s) ·{' '}
                        {tkActivity[Number(partner.timekeeperId)].totalHrs}h
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3">
                    {partnerMappings.length === 0 ? (
                      <span className="text-slate-400 italic">No active Executive Assistants mapped</span>
                    ) : (
                      <div className="space-y-2">
                        {partnerMappings
                          .slice()
                          .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
                          .map((m) => {
                            const ea = eaById.get(m.eaUserId);
                            const openCount = m.partnerUserId
                              ? (payload?.pendingRenewalsByPair ?? []).filter(
                                  (r) =>
                                    r.partnerUserId === m.partnerUserId &&
                                    r.eaUserId === m.eaUserId &&
                                    (r.status === 'pending' || r.status === 'rejected_reupload')
                                ).length
                              : 0;
                            return (
                              <div
                                key={m.id}
                                className={`rounded border px-3 py-2 flex flex-wrap items-start justify-between gap-2 ${
                                  m.status === 'inactive'
                                    ? 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30 opacity-75'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/50'
                                }`}
                              >
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-slate-900 dark:text-slate-100">
                                      {ea?.name ?? m.eaUserId}
                                    </span>
                                    {m.isPrimary && m.status === 'active' && (
                                      <span className="px-1.5 py-0.5 rounded border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 text-[10px] font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                                        Primary
                                      </span>
                                    )}
                                    {!m.partnerUserId && m.status === 'active' && (
                                      <span className="px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-[10px] font-mono text-amber-800 dark:text-amber-300">
                                        Pending email link
                                      </span>
                                    )}
                                    {m.status === 'inactive' && (
                                      <span className="px-1.5 py-0.5 rounded border border-slate-300 bg-slate-100 dark:bg-slate-800 text-[10px] font-mono uppercase text-slate-600 dark:text-slate-300">
                                        Inactive
                                      </span>
                                    )}
                                    {openCount > 0 && (
                                      <span className="px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-[10px] font-mono text-amber-800 dark:text-amber-300">
                                        {openCount} open renewal{openCount === 1 ? '' : 's'}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500">
                                    {ea?.email ?? ''}
                                    {m.status === 'inactive' && m.effectiveTo && (
                                      <> · Ended {formatGstDateTime(m.effectiveTo)}</>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap gap-1 pt-0.5">
                                    {m.taskScopes.map((sc) => {
                                      const meta = EA_TASK_SCOPES.find((x) => x.key === sc);
                                      return (
                                        <span
                                          key={sc}
                                          className="px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-[10px] font-mono text-sky-800 dark:text-sky-300"
                                        >
                                          {meta?.shortLabel ?? sc}
                                        </span>
                                      );
                                    })}
                                  </div>
                                  {m.status === 'inactive' && m.deactivationReason && (
                                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                      Reason: {m.deactivationReason}
                                    </div>
                                  )}
                                </div>
                                {payload?.canManage && m.status === 'active' && (
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => openEditModal(m)}
                                      className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                                      title="Edit Primary flag & task scopes"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openDeactivateModal(m)}
                                      className="p-1.5 rounded border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/50 text-red-700 dark:text-red-400"
                                      title="Remove / Deactivate EA"
                                    >
                                      <UserMinus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </td>
                  {payload?.canManage && (
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openAddModal(partner)}
                          className="px-2.5 py-1.5 rounded border border-[#1E3A5F] bg-[#1E3A5F] text-white text-[11px] font-medium hover:bg-[#162C49] inline-flex items-center gap-1"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          Add EA
                        </button>
                        {partner.elite3ePartnerId && (
                          <button
                            type="button"
                            onClick={() => openLinkModal(partner)}
                            className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                          >
                            <Link2 className="w-3 h-3" />
                            {partner.partnerUserId ? 'Change Email Link' : 'Link User Email'}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {filteredPartners.length === 0 && (
              <tr>
                <td colSpan={4} className="py-10 text-center text-slate-400 space-y-2">
                  <div>No partners match your filter.</div>
                  {payload?.canManage && counts.all === 0 && (
                    <div>
                      Click <strong>Sync Partners from 3E</strong> above to pull all partners from Elite 3E and match them by user email.
                    </div>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add EA Modal */}
      {addPartner && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Add Executive Assistant to {addPartner.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {addPartner.partnerUserId
                    ? 'Includes EA-role, EA-titled, and optional synced Entra/3E users (grants executive_assistant role on save).'
                    : 'Unlinked 3E partner: mapping saves locally now and auto-links once a matching user email exists.'}
                </p>
              </div>
              <button type="button" onClick={() => setAddPartner(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="font-medium text-slate-700 dark:text-slate-200">
                    Search &amp; Select Executive Assistant
                  </label>
                  {(payload?.linkableUsers?.length ?? 0) > (payload?.executiveAssistants?.length ?? 0) && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showAllUsersForEa}
                        onChange={(e) => setShowAllUsersForEa(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Show all firm / synced users ({payload?.linkableUsers?.length ?? 0})
                    </label>
                  )}
                </div>
                <div className="relative mb-2">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={eaSearch}
                    onChange={(e) => setEaSearch(e.target.value)}
                    placeholder="Filter by name, email, title, or office…"
                    className="w-full pl-8 pr-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <select
                  value={selectedEaId}
                  onChange={(e) => setSelectedEaId(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Select Executive Assistant ({selectableEas.length} available)…</option>
                  {selectableEas.map((ea) => {
                    const tags: string[] = [];
                    if (ea.source === 'entra_mirror') tags.push('Entra ID');
                    else if (ea.source === 'elite3e') tags.push('Elite 3E');
                    if (ea.hasEaRole === false) tags.push('grants EA role');
                    const tagText = tags.length > 0 ? ` [${tags.join(' · ')}]` : '';
                    return (
                      <option key={ea.id} value={ea.id}>
                        {ea.name}{ea.email ? ` — ${ea.email}` : ''} ({ea.office}){tagText}
                      </option>
                    );
                  })}
                </select>
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPrimary}
                  onChange={(e) => setIsPrimary(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  Designate as Primary EA for {addPartner.name}
                </span>
              </label>

              <div>
                <div className="font-medium text-slate-700 dark:text-slate-200 mb-1.5">Allowed Task Scopes</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {EA_TASK_SCOPES.map((sc) => (
                    <label
                      key={sc.key}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={scopes.includes(sc.key)}
                        onChange={() => toggleScope(scopes, setScopes, sc.key)}
                      />
                      <span>{sc.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Audit Note (optional)</label>
                <input
                  type="text"
                  value={addReason}
                  onChange={(e) => setAddReason(e.target.value)}
                  placeholder="e.g., Assigned as dedicated corporate EA coverage"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddPartner(null)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !selectedEaId}
                onClick={() => void submitAdd()}
                className="px-3 py-1.5 rounded bg-[#1E3A5F] text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Save Mapping
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Link 3E Partner to Internal User Email Modal */}
      {linkPartner && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Link User Email — {linkPartner.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Grants <span className="font-mono">responsible_partner</span> RBAC (unless overridden) and promotes any pre-mapped EAs.
                </p>
              </div>
              <button type="button" onClick={() => setLinkPartner(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Search &amp; Select Internal User
                </label>
                <div className="relative mb-2">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={linkUserSearch}
                    onChange={(e) => setLinkUserSearch(e.target.value)}
                    placeholder="Filter users by name, email, or office…"
                    className="w-full pl-8 pr-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <select
                  value={linkUserId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setLinkUserId(id);
                    const picked = (payload?.linkableUsers ?? []).find((u) => u.id === id);
                    if (picked) setLinkEmail(picked.email);
                  }}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Select internal user…</option>
                  {selectableLinkUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.email} ({u.role})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Matched Corporate Email Address
                </label>
                <input
                  type="email"
                  value={linkEmail}
                  onChange={(e) => setLinkEmail(e.target.value)}
                  placeholder="partner@houranipartners.com"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Audit Reason (optional)</label>
                <input
                  type="text"
                  value={linkReason}
                  onChange={(e) => setLinkReason(e.target.value)}
                  placeholder="e.g., Confirmed partner corporate email mapping"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLinkPartner(null)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || (!linkUserId && !linkEmail.trim())}
                onClick={() => void submitLinkUser()}
                className="px-3 py-1.5 rounded bg-[#1E3A5F] text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1"
              >
                <Link2 className="w-3.5 h-3.5" />
                Save Email Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Mapping Modal */}
      {editingMapping && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Edit Mapping: {eaById.get(editingMapping.eaUserId)?.name ?? editingMapping.eaUserId} →{' '}
                {partnerNameForMapping(editingMapping)}
              </h3>
              <button type="button" onClick={() => setEditingMapping(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editIsPrimary}
                  onChange={(e) => setEditIsPrimary(e.target.checked)}
                />
                <span className="font-medium">Primary EA for this Partner</span>
              </label>
              <div>
                <div className="font-medium text-slate-700 dark:text-slate-200 mb-1.5">Allowed Task Scopes</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {EA_TASK_SCOPES.map((sc) => (
                    <label
                      key={sc.key}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={editScopes.includes(sc.key)}
                        onChange={() => toggleScope(editScopes, setEditScopes, sc.key)}
                      />
                      <span>{sc.label}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Reason for update</label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Optional audit note"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingMapping(null)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitEdit()}
                className="px-3 py-1.5 rounded bg-[#1E3A5F] text-white text-xs font-medium disabled:opacity-50"
              >
                Update Mapping
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Deactivate Modal */}
      {deactivatingMapping && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">
                Deactivate EA Mapping
              </h3>
              <button type="button" onClick={() => setDeactivatingMapping(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <p className="text-slate-700 dark:text-slate-300">
                Deactivating <span className="font-semibold">{eaById.get(deactivatingMapping.eaUserId)?.name}</span> from{' '}
                <span className="font-semibold">{partnerNameForMapping(deactivatingMapping)}</span> preserves
                the historical mapping row for UAE AML 5-year auditability.
              </p>

              {openRenewalsForDeactivation.length > 0 && (
                <div className="rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {openRenewalsForDeactivation.length} pending renewal request(s) assigned
                  </div>
                  <select
                    value={reassignToEaId}
                    onChange={(e) => setReassignToEaId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="">Keep assigned without reassigning</option>
                    {(payload?.executiveAssistants ?? [])
                      .filter((ea) => ea.id !== deactivatingMapping.eaUserId)
                      .map((ea) => (
                        <option key={ea.id} value={ea.id}>
                          Reassign pending renewals to: {ea.name} ({ea.office})
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {rejectedRenewalsForDeactivation.length > 0 && (
                <div className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400">
                  Note: {rejectedRenewalsForDeactivation.length} rejected document re-upload task(s) remain strictly routed to
                  the original uploader (<span className="font-mono">{eaById.get(deactivatingMapping.eaUserId)?.name}</span>).
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">
                  Mandatory Reason (min 6 characters)
                </label>
                <textarea
                  rows={2}
                  value={deactivateReason}
                  onChange={(e) => setDeactivateReason(e.target.value)}
                  placeholder="e.g., Internal rotation to Litigation practice group"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeactivatingMapping(null)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || deactivateReason.trim().length < 6}
                onClick={() => void submitDeactivate()}
                className="px-3 py-1.5 rounded bg-red-700 text-white text-xs font-medium disabled:opacity-50"
              >
                Deactivate Mapping
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
