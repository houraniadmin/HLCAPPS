import {
  AlertTriangle,
  Briefcase,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  FolderKanban,
  Lock,
  Network,
  RefreshCw,
  Search,
  Square,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, BootstrapPayload, fetchApiBlob, formatGstDateTime } from '../lib/api';
import { NexlDetailOverlay, type NexlDetailTarget } from './NexlDetailOverlay';
import {
  NexlActivityTimelineChart,
  NexlPipelineInteractiveChart,
  NexlRelationshipNetworkGraph,
  type NexlPipelineCurrencyStage,
  type NexlTimelineMonth,
} from './NexlInteractiveGraphs';

type NexlSubTab =
  | 'overview'
  | 'network'
  | 'opportunities'
  | 'directory'
  | 'activities_meetings'
  | 'projects'
  | 'sync';

interface NexlPermissions {
  canViewOverview: boolean;
  canViewOpportunities: boolean;
  canViewFees: boolean;
  canViewCompaniesContacts: boolean;
  canViewEmails: boolean;
  canViewActivitiesMeetings: boolean;
  canViewProjects: boolean;
  canViewSync: boolean;
  canRunSync: boolean;
  canExport: boolean;
}

interface NexlCheckpoint {
  entityName: string;
  status: 'idle' | 'syncing' | 'completed' | 'partial' | 'error';
  lastPageSynced: number;
  lastSyncedMode?: 'full' | 'delta';
  lastTotalEntries?: number | null;
  highWatermarkAt?: string | null;
  lastDeltaNewOrUpdated?: number | null;
  lastDeltaRunAt?: string | null;
  totalPages: number | null;
  totalEntries: number | null;
  rowsStored: number;
  lastRequestId: string | null;
  lastError: string | null;
  lastSyncedAt: string | null;
}

interface NexlDiagnosticProbeResult {
  probeId: 'whoknows_baseline' | 'whoknows_email_filter' | 'company_relationship_partners';
  label: string;
  ok: boolean;
  httpStatus: number;
  requestId: string | null;
  timestampUtc: string;
  sampleCount: number | null;
  totalEntries: number | null;
  errorMessage: string | null;
  testedInput?: string | null;
}

interface NexlWhoKnowsState {
  status: 'blocked' | 'available' | 'error';
  relationshipPartnersStatus?: 'unknown' | 'available' | 'error';
  lastCheckedAt: string | null;
  lastHttpStatus: number | null;
  lastRequestId: string | null;
  lastError: string | null;
  knownVendorRefs: Array<{ testId: string; timestampUtc: string; requestId: string; error: string }>;
  diagnostics?: NexlDiagnosticProbeResult[];
}

interface NexlStatusPayload {
  config: {
    configured: boolean;
    baseUrl: string;
    hasApiKey: boolean;
    hostAllowed: boolean;
    regionNote: string;
  };
  syncStatus: {
    running: boolean;
    cancelRequested: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    activeCollection: string | null;
    activePage: number;
    activeTotalPages: number | null;
    triggeredBy: string | null;
    warnings: string[];
  };
  checkpoints: NexlCheckpoint[];
  whoKnows: NexlWhoKnowsState;
  counts: Record<string, number>;
  permissions: NexlPermissions;
}

interface CurrencyBucket {
  currencyCode: string;
  currencySymbol: string | null;
  exponent: number;
  totalCents: string;
  formattedTotal: string;
  count: number;
}

interface NexlOverviewPayload {
  config: NexlStatusPayload['config'];
  syncStatus: NexlStatusPayload['syncStatus'];
  whoKnows: NexlWhoKnowsState;
  counts: {
    contacts: number;
    keyContacts: number;
    companies: number;
    opportunities: number;
    maskedOpportunities: number;
    activities: number;
    activityDateAnomalies: number;
    projects: number;
    projectsNullOwner: number;
    meetings: number;
    cancelledMeetings: number;
    relationshipPartners?: number;
  };
  relationshipsSummary?: {
    totalConnections: number;
    apiRecordsCount: number;
    disclaimer: string;
    top: Array<{
      key: string;
      companyId?: string | null;
      companyName: string;
      companyDomain: string | null;
      employeeName: string;
      employeeTitle: string | null;
      meetingsCount: number;
      activitiesCount: number;
      opportunitiesCount: number;
      apiInteractionsTotal: number | null;
      totalTouchpoints: number;
      lastInteractionAt: string | null;
      source: 'nexl_relationship_partners' | 'derived_interactions' | 'combined';
    }>;
  };
  pipelineByCurrency: CurrencyBucket[];
  pipelineByCurrencyAndStatus?: NexlPipelineCurrencyStage[];
  monthlyTimeline?: NexlTimelineMonth[];
  canViewFees: boolean;
  statusDistribution: Array<{ statusName: string; outcome: string; count: number }>;
  checkpoints: NexlCheckpoint[];
  dataNotes: string[];
}

const VALID_TABS: NexlSubTab[] = [
  'overview',
  'network',
  'opportunities',
  'directory',
  'activities_meetings',
  'projects',
  'sync',
];

const VERIFICATION_MATRIX = [
  { collection: 'opportunitiesForGrid', confidence: 'SR', detail: 'IDs, trackingNumber (text), company, assignee, Money.cents + currency, status/outcome' },
  { collection: 'projects', confidence: 'SR', detail: 'Title, workspaceType, member counts, primaryOwner (nullable), createdBy, flags' },
  { collection: 'meetings', confidence: 'SR', detail: 'UTC start/end, isCancelled, organizer, associated contacts (NOT attendees); ref protected' },
  { collection: 'contacts', confidence: 'SR', detail: 'Profile, archived/key flags, company links; detail refresh enriches live fields' },
  { collection: 'keyActivities', confidence: 'R', detail: 'Title, category, interactionOn (2025/26 date anomaly monitored), linked entities' },
  { collection: 'Company / CompanyGrid', confidence: 'R / SR', detail: 'Derived from nested links; domain matching treated as suggested only' },
  { collection: 'whoKnows', confidence: 'SR', detail: 'Active — auto-fetched with filter.connectionCategory (EMPLOYEES | COLLEAGUES | THIRD_PARTY) & saved in PostgreSQL' },
  { collection: 'portfolioDetailsColleagues', confidence: 'N/A', detail: 'Excluded — Portfolio feature is not enabled on tenant (per NEXL)' },
  { collection: 'myContacts', confidence: 'N/A', detail: 'Excluded — returns 0 for integration accounts without personal contacts (per NEXL)' },
];

export function NexlBdIntelligenceView({
  data,
  onOpenIntake,
}: {
  data: BootstrapPayload;
  onOpenIntake?: (requestId: string) => void;
}) {
  const [subTab, setSubTab] = useState<NexlSubTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_nexl_subtab') as NexlSubTab | null;
      return saved && VALID_TABS.includes(saved) ? saved : 'overview';
    } catch {
      return 'overview';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_nexl_subtab', subTab);
    } catch {
      // ignore
    }
  }, [subTab]);

  const [status, setStatus] = useState<NexlStatusPayload | null>(null);
  const [overview, setOverview] = useState<NexlOverviewPayload | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'info'; msg: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailTarget, setDetailTarget] = useState<NexlDetailTarget | null>(null);
  const [listRefreshSeq, setListRefreshSeq] = useState(0);
  const prevRunningRef = useRef(false);

  // Opportunities state
  const [oppQuery, setOppQuery] = useState('');
  const [oppCurrency, setOppCurrency] = useState('');
  const [oppStatus, setOppStatus] = useState('');
  const [oppPage, setOppPage] = useState(1);
  const [oppData, setOppData] = useState<{
    items: Array<{
      id: string;
      masked: boolean;
      trackingNumber: string | null;
      title: string | null;
      companyId?: string | null;
      companyName: string | null;
      assignedToName: string | null;
      currencyCode: string | null;
      proposedFeeDisplay: string;
      statusName: string | null;
      statusOutcome: string | null;
      updatedAt: string | null;
    }>;
    total: number;
    facets: { currencies: string[]; statuses: string[]; outcomes: string[] };
    currencyTotals: CurrencyBucket[];
  } | null>(null);

  // Directory state
  const [dirMode, setDirMode] = useState<'companies' | 'contacts'>('companies');
  const [dirQuery, setDirQuery] = useState('');
  const [dirPage, setDirPage] = useState(1);
  const [keyContactsOnly, setKeyContactsOnly] = useState(false);
  const [contactTypeFilter, setContactTypeFilter] = useState('');
  const [companiesData, setCompaniesData] = useState<{
    items: Array<{
      id: string;
      masked: boolean;
      name: string;
      domain: string | null;
      openOpportunityCount: number | null;
      numberOfEmployees: number | null;
      suggestedPartyLink: { id: string; name: string } | null;
      suggestedThreeEClient: { clientNumber: string; name: string } | null;
    }>;
    total: number;
  } | null>(null);
  const [contactsData, setContactsData] = useState<{
    items: Array<{
      id: string;
      masked: boolean;
      displayName: string;
      primaryEmail: string | null;
      jobTitle: string | null;
      department: string | null;
      office: string | null;
      companyNames: string[];
      contactTypes?: string[];
      isKeyContact: boolean;
      isArchived: boolean;
    }>;
    total: number;
    emailsVisible: boolean;
    contactTypeFacets?: Array<{ label: string; count: number }>;
    untypedCount?: number;
    archivedCount?: number;
    contactTypeFields?: string[];
  } | null>(null);

  // Activities & Meetings state
  const [amMode, setAmMode] = useState<'activities' | 'meetings'>('activities');
  const [amQuery, setAmQuery] = useState('');
  const [amMonth, setAmMonth] = useState('');
  const [amPage, setAmPage] = useState(1);
  const [anomaliesOnly, setAnomaliesOnly] = useState(false);
  const [meetingScope, setMeetingScope] = useState<'ALL' | 'FUTURE' | 'PAST'>('ALL');
  const [activitiesData, setActivitiesData] = useState<{
    items: Array<{
      id: string;
      masked: boolean;
      activityTitle: string | null;
      category: string | null;
      interactionOn: string | null;
      contactsInvolvedCount: number;
      involvedCompanyNames: string[];
      staffInvolvedNames: string[];
      dataQualityFlags: string[];
    }>;
    total: number;
  } | null>(null);
  const [meetingsData, setMeetingsData] = useState<{
    items: Array<{
      id: string;
      masked: boolean;
      title: string;
      startTime: string | null;
      endTime: string | null;
      isCancelled: boolean;
      organizerName: string;
      associatedContactsCount: number;
      associatedCompanyNames: string[];
    }>;
    total: number;
    disclaimer: string;
  } | null>(null);

  // Projects state
  const [projQuery, setProjQuery] = useState('');
  const [projectsData, setProjectsData] = useState<{
    items: Array<{
      id: string;
      title: string;
      workspaceTypeLabel: string | null;
      teamMembersCount: number | null;
      namedMemberCount: number | null;
      firmWide: boolean | null;
      apiEnabled: boolean | null;
      readOnly: boolean | null;
      primaryOwnerName: string | null;
      createdByName: string | null;
      createdByTitle: string | null;
      updatedAt: string | null;
    }>;
    total: number;
    note: string;
  } | null>(null);

  const loadCore = useCallback(async () => {
    try {
      const st = await apiRequest<NexlStatusPayload>('/api/nexl/status', data.activeUser.id);
      setStatus(st);
      if (st.permissions.canViewOverview) {
        const ov = await apiRequest<NexlOverviewPayload>('/api/nexl/overview', data.activeUser.id);
        setOverview(ov);
      } else {
        setOverview(null);
      }
      setFeedback((prev) => (prev?.type === 'err' && prev.msg.includes('load NEXL') ? null : prev));
    } catch (err) {
      setFeedback({ type: 'err', msg: (err as Error).message || 'Could not load NEXL status.' });
    } finally {
      setLoading(false);
    }
  }, [data.activeUser.id]);

  useEffect(() => {
    setLoading(true);
    void loadCore();
  }, [loadCore]);

  // Poll live sync progress automatically while running and refresh active list when sync completes
  useEffect(() => {
    const running = Boolean(status?.syncStatus.running);
    if (prevRunningRef.current && !running) {
      setListRefreshSeq((s) => s + 1);
    }
    prevRunningRef.current = running;
    if (!running) return;
    const id = window.setInterval(() => {
      void loadCore();
    }, 3000);
    return () => window.clearInterval(id);
  }, [status?.syncStatus.running, loadCore]);

  // Ensure active tab is permitted for current persona
  useEffect(() => {
    if (!status) return;
    const p = status.permissions;
    const tabAllowed: Record<NexlSubTab, boolean> = {
      overview: p.canViewOverview,
      network: p.canViewCompaniesContacts,
      opportunities: p.canViewOpportunities,
      directory: p.canViewCompaniesContacts,
      activities_meetings: p.canViewActivitiesMeetings,
      projects: p.canViewProjects,
      sync: p.canViewSync,
    };
    if (!tabAllowed[subTab]) {
      const firstAllowed = VALID_TABS.find((t) => tabAllowed[t]);
      if (firstAllowed) setSubTab(firstAllowed);
    }
  }, [status, subTab]);

  // Tab loaders
  useEffect(() => {
    if (!status || subTab !== 'opportunities' || !status.permissions.canViewOpportunities) return;
    const qs = new URLSearchParams({ page: String(oppPage), pageSize: '25' });
    if (oppQuery.trim()) qs.set('q', oppQuery.trim());
    if (oppCurrency) qs.set('currency', oppCurrency);
    if (oppStatus) qs.set('status', oppStatus);
    apiRequest<NonNullable<typeof oppData>>(`/api/nexl/opportunities?${qs.toString()}`, data.activeUser.id)
      .then(setOppData)
      .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
  }, [status, subTab, oppPage, oppQuery, oppCurrency, oppStatus, listRefreshSeq, data.activeUser.id]);

  useEffect(() => {
    if (!status || subTab !== 'directory' || !status.permissions.canViewCompaniesContacts) return;
    const qs = new URLSearchParams({ page: String(dirPage), pageSize: '25' });
    if (dirQuery.trim()) qs.set('q', dirQuery.trim());
    if (dirMode === 'companies') {
      apiRequest<NonNullable<typeof companiesData>>(`/api/nexl/companies?${qs.toString()}`, data.activeUser.id)
        .then(setCompaniesData)
        .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
    } else {
      if (keyContactsOnly) qs.set('keyOnly', '1');
      if (contactTypeFilter) qs.set('contactType', contactTypeFilter);
      apiRequest<NonNullable<typeof contactsData>>(`/api/nexl/contacts?${qs.toString()}`, data.activeUser.id)
        .then(setContactsData)
        .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
    }
  }, [status, subTab, dirMode, dirPage, dirQuery, keyContactsOnly, contactTypeFilter, listRefreshSeq, data.activeUser.id]);

  useEffect(() => {
    if (!status || subTab !== 'activities_meetings' || !status.permissions.canViewActivitiesMeetings) return;
    const qs = new URLSearchParams({ page: String(amPage), pageSize: '25' });
    if (amQuery.trim()) qs.set('q', amQuery.trim());
    if (amMonth) qs.set('month', amMonth);
    if (amMode === 'activities') {
      if (anomaliesOnly) qs.set('anomaliesOnly', '1');
      apiRequest<NonNullable<typeof activitiesData>>(`/api/nexl/activities?${qs.toString()}`, data.activeUser.id)
        .then(setActivitiesData)
        .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
    } else {
      qs.set('timeScope', meetingScope);
      apiRequest<NonNullable<typeof meetingsData>>(`/api/nexl/meetings?${qs.toString()}`, data.activeUser.id)
        .then(setMeetingsData)
        .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
    }
  }, [status, subTab, amMode, amPage, amQuery, amMonth, anomaliesOnly, meetingScope, listRefreshSeq, data.activeUser.id]);

  useEffect(() => {
    if (!status || subTab !== 'projects' || !status.permissions.canViewProjects) return;
    const qs = new URLSearchParams();
    if (projQuery.trim()) qs.set('q', projQuery.trim());
    apiRequest<NonNullable<typeof projectsData>>(`/api/nexl/projects?${qs.toString()}`, data.activeUser.id)
      .then(setProjectsData)
      .catch((e: Error) => setFeedback({ type: 'err', msg: e.message }));
  }, [status, subTab, projQuery, listRefreshSeq, data.activeUser.id]);

  async function handleTestConnection() {
    setBusy('test');
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; httpStatus: number; requestId?: string | null; errorMessage?: string }>(
        '/api/nexl/test-connection',
        data.activeUser.id,
        { method: 'POST' }
      );
      setFeedback({
        type: res.ok ? 'ok' : 'err',
        msg: res.ok
          ? `NEXL GraphQL connection verified (HTTP ${res.httpStatus}${res.requestId ? `, reqId ${res.requestId}` : ''}).`
          : res.errorMessage || `Connection check failed (HTTP ${res.httpStatus}).`,
      });
      await loadCore();
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleStartSync(
    resume: boolean,
    opts?: { mode?: 'auto' | 'delta' | 'full'; collections?: string[] }
  ) {
    setBusy('sync');
    setFeedback(null);
    try {
      const res = await apiRequest<{ started: boolean; effectiveMode?: 'full' | 'delta' }>(
        '/api/nexl/sync/start',
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            resume,
            mode: opts?.mode ?? 'auto',
            ...(opts?.collections ? { collections: opts.collections } : {}),
          }),
        }
      );
      const eff = res.effectiveMode ?? (opts?.mode === 'full' ? 'full' : 'auto');
      setFeedback({
        type: 'info',
        msg: resume
          ? 'Resuming read-only paginated sync from saved checkpoint…'
          : opts?.collections?.length
            ? `Started ${eff.toUpperCase()} sync for ${opts.collections.join(', ')}.`
            : eff === 'delta'
              ? 'Started automatic DELTA sync — only new or updated records since the last local watermark will be fetched.'
              : 'Started full read-only sync across verified NEXL collections. Future syncs will automatically run delta-only.',
      });
      await loadCore();
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleCancelSync() {
    setBusy('cancel');
    try {
      const res = await apiRequest<{ cancelled: boolean }>(
        '/api/nexl/sync/cancel',
        data.activeUser.id,
        { method: 'POST' }
      );
      setFeedback({
        type: 'info',
        msg: res.cancelled
          ? 'Pause requested — stopping immediately after the current response and saving checkpoint to PostgreSQL.'
          : 'No active sync is currently running.',
      });
      await loadCore();
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleExport(dataset: string) {
    setBusy(`exp-${dataset}`);
    setFeedback(null);
    try {
      const expQs = new URLSearchParams({ dataset });
      if (dataset === 'contacts' && contactTypeFilter) expQs.set('contactType', contactTypeFilter);
      const { blob } = await fetchApiBlob(`/api/nexl/export?${expQs.toString()}`, data.activeUser.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexl-${dataset}-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', msg: `Exported Ethical Wall-filtered ${dataset} workbook (audit-logged).` });
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  if (loading && !status) {
    return (
      <div className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-500">
        Loading NEXL CRM & BD Intelligence…
      </div>
    );
  }

  if (!status) {
    return (
      <div className="p-6 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 rounded-lg text-xs text-red-700 dark:text-red-300">
        {feedback?.msg || 'Access denied to NEXL CRM & BD Intelligence.'}
      </div>
    );
  }

  const p = status.permissions;
  const hasAnySyncedRows = Object.values(status.counts).some((c) => c > 0);
  const canResume = status.checkpoints.some((c) => c.status === 'partial' && c.lastPageSynced > 0);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            CRM &amp; BD Intelligence (NEXL)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Read-only GraphQL sync · Multi-currency exact totals · Ethical Wall filtered · UTC stored, displayed in GST (UTC+4).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!status.config.configured && (
            <span className="text-[11px] px-2.5 py-1 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300">
              NEXL_API_KEY not set in server secrets
            </span>
          )}
          {status.syncStatus.running && (
            <span className="text-[11px] font-mono px-2.5 py-1 rounded border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/30 text-sky-800 dark:text-sky-300 flex items-center gap-1.5">
              <RefreshCw className="w-3 h-3 animate-spin" />
              Syncing {status.syncStatus.activeCollection} · p.{status.syncStatus.activePage}
              {status.syncStatus.activeTotalPages ? `/${status.syncStatus.activeTotalPages}` : ''}
            </span>
          )}
          {p.canRunSync && !status.syncStatus.running && (
            <button
              type="button"
              disabled={busy !== null || !status.config.configured}
              onClick={() => void handleStartSync(false)}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
              <span>Sync All Collections</span>
            </button>
          )}
          {p.canRunSync && status.syncStatus.running && (
            <button
              type="button"
              disabled={busy === 'cancel' || status.syncStatus.cancelRequested}
              onClick={() => void handleCancelSync()}
              className="px-3 py-1.5 text-xs font-medium border border-amber-400 text-amber-800 dark:text-amber-300 rounded-md hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-60 flex items-center gap-1.5"
            >
              <Square className="w-3 h-3" />
              <span>{busy === 'cancel' || status.syncStatus.cancelRequested ? 'Pausing…' : 'Pause Sync'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {(
          [
            p.canViewOverview ? (['overview', 'Overview', Database] as const) : null,
            p.canViewCompaniesContacts ? (['network', 'Relationship Graph', Network] as const) : null,
            p.canViewOpportunities ? (['opportunities', `Opportunities (${status.counts.opportunities ?? 0})`, Briefcase] as const) : null,
            p.canViewCompaniesContacts ? (['directory', `Companies & Contacts (${status.counts.companies ?? 0})`, Building2] as const) : null,
            p.canViewActivitiesMeetings ? (['activities_meetings', `Activities & Meetings (${(status.counts.activities ?? 0) + (status.counts.meetings ?? 0)})`, CalendarClock] as const) : null,
            p.canViewProjects ? (['projects', `Projects (${status.counts.projects ?? 0})`, FolderKanban] as const) : null,
            p.canViewSync ? (['sync', 'Sync Status', Database] as const) : null,
          ].filter(Boolean) as Array<readonly [NexlSubTab, string, typeof Database]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap ${
              subTab === id
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs ${
            feedback.type === 'err'
              ? 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : feedback.type === 'ok'
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                : 'border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-sky-800 dark:text-sky-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* TAB 1: OVERVIEW */}
      {subTab === 'overview' && overview && (
        <div className="space-y-5">
          {!hasAnySyncedRows && (
            <div className="p-4 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/25 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>No NEXL data synced yet (fail-closed — zero mock records shown)</span>
              </div>
              <p className="text-[11px]">
                {status.config.configured
                  ? 'Click "Sync All Collections" above to pull all verified read-only NEXL records (projects, opportunities, activities, contacts, meetings, relationship partners) across every currency.'
                  : 'Add NEXL_API_KEY in AI Studio Secrets (server-side only; preserved as entered), restart the server if needed, and run "Sync All Collections".'}
              </p>
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { label: 'Contacts', value: overview.counts.contacts.toLocaleString(), sub: `${overview.counts.keyContacts.toLocaleString()} key contacts` },
              { label: 'Companies', value: overview.counts.companies.toLocaleString(), sub: 'Derived from linked records' },
              {
                label: 'Opportunities',
                value: overview.counts.opportunities.toLocaleString(),
                sub: overview.counts.maskedOpportunities > 0 ? `${overview.counts.maskedOpportunities} walled (masked)` : 'All visible (wall-filtered)',
              },
              {
                label: 'Key Activities',
                value: overview.counts.activities.toLocaleString(),
                sub: overview.counts.activityDateAnomalies > 0 ? `${overview.counts.activityDateAnomalies} date QA flag(s)` : 'Timestamp check active',
              },
              {
                label: 'Projects',
                value: overview.counts.projects.toLocaleString(),
                sub: overview.counts.projectsNullOwner > 0 ? `${overview.counts.projectsNullOwner} null primaryOwner` : 'Owner field preserved',
              },
              {
                label: 'Meetings',
                value: overview.counts.meetings.toLocaleString(),
                sub: `${overview.counts.cancelledMeetings.toLocaleString()} cancelled · assoc. only`,
              },
            ].map((k) => (
              <div key={k.label} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{k.label}</div>
                <div className="mt-1 text-xl font-semibold font-mono text-slate-900 dark:text-slate-100">{k.value}</div>
                <div className="mt-0.5 text-[10px] text-slate-500 truncate">{k.sub}</div>
              </div>
            ))}
          </div>

          {/* Pipeline By Currency (ALL currencies, strictly separated) */}
          {overview.canViewFees && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Proposed Fee Pipeline by Currency (Exact Integer Cents)
                </h2>
                <span className="text-[11px] text-slate-500">Currencies shown separately — never mixed without FX policy</span>
              </div>
              {overview.pipelineByCurrency.length === 0 ? (
                <div className="text-xs text-slate-500">No synced opportunity fee records yet.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {overview.pipelineByCurrency.map((b) => (
                    <div key={b.currencyCode} className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span
                          className="font-mono font-semibold text-slate-700 dark:text-slate-300"
                          title={b.currencyCode === 'No Currency' || b.currencyCode === 'UNKNOWN' ? 'Opportunities with no currency set in NEXL (kept separate so they are never mixed into USD).' : undefined}
                        >
                          {b.currencyCode === 'UNKNOWN' ? 'No Currency' : b.currencyCode}
                        </span>
                        <span>{b.count} opp{b.count === 1 ? '' : 's'}</span>
                      </div>
                      <div className="mt-1 text-base font-semibold font-mono text-slate-900 dark:text-slate-100">
                        {b.formattedTotal}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Interactive BD Activity & Meeting Timeline (Graph #3) */}
          <NexlActivityTimelineChart
            timeline={overview.monthlyTimeline ?? []}
            onDrillDownMonth={(month, focus) => {
              if (!p.canViewActivitiesMeetings) return;
              setAmMonth(month);
              setAmMode(focus);
              setAmPage(1);
              setSubTab('activities_meetings');
            }}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Interactive Multi-Currency Pipeline Stage Chart (Graph #2) */}
            <NexlPipelineInteractiveChart
              rows={overview.pipelineByCurrencyAndStatus ?? []}
              canViewFees={overview.canViewFees}
              onDrillDown={({ currency, status: stageName }) => {
                if (!p.canViewOpportunities) return;
                setOppCurrency(currency === 'No Currency' || currency === 'UNKNOWN' ? '' : currency);
                setOppStatus(stageName);
                setOppPage(1);
                setSubTab('opportunities');
              }}
            />

            {/* Relationship Intelligence: Ready API + Derived Touchpoints */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Network className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                  <span>Relationship Intelligence</span>
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded uppercase border border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                    whoKnows: Ready
                  </span>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded uppercase border border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                    Rel. Partners: Ready
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {overview.relationshipsSummary?.disclaimer ??
                  'Shows synced relationship partners alongside meetings, activities, and opportunities. Open any company or contact for live Who Knows connections.'}
              </p>

              {overview.relationshipsSummary && overview.relationshipsSummary.top.length > 0 ? (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                        <th className="py-1.5 px-2">Company</th>
                        <th className="py-1.5 px-2">Colleague</th>
                        <th className="py-1.5 px-2 text-right">M / A / O</th>
                        <th className="py-1.5 px-2 text-right">Total</th>
                        <th className="py-1.5 px-2">Source</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {overview.relationshipsSummary.top.slice(0, 5).map((r) => (
                        <tr
                          key={r.key}
                          onClick={() =>
                            setDetailTarget({ entity: 'company', id: r.companyId || r.companyName })
                          }
                          className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                          title="View company details and live Who Knows"
                        >
                          <td className="py-1.5 px-2 font-medium truncate max-w-[140px] text-[#1E3A5F] dark:text-sky-300">{r.companyName}</td>
                          <td className="py-1.5 px-2 truncate max-w-[130px]">{r.employeeName}</td>
                          <td className="py-1.5 px-2 text-right font-mono text-slate-500">
                            {r.meetingsCount}/{r.activitiesCount}/{r.opportunitiesCount}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono font-semibold">{r.totalTouchpoints}</td>
                          <td className="py-1.5 px-2 font-mono text-[10px] uppercase text-slate-500">
                            {r.source === 'nexl_relationship_partners'
                              ? 'API'
                              : r.source === 'combined'
                                ? 'API+Derived'
                                : 'Derived'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-950 p-3 rounded border border-slate-200 dark:border-slate-800">
                  Run <strong>Sync All Collections</strong> to populate relationship partner links. You can also click any Company or Contact row for live <strong>Who Knows</strong> results.
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-slate-500">
                  {(overview.counts.relationshipPartners ?? 0).toLocaleString()} partner links stored
                </span>
                {p.canViewCompaniesContacts && (
                  <button
                    type="button"
                    onClick={() => setSubTab('network')}
                    className="inline-flex items-center gap-1 font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline"
                  >
                    <span>Open Relationship Graph</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1 text-[11px] text-slate-500">
                {overview.dataNotes.map((n) => (
                  <div key={n}>• {n}</div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: INTERACTIVE RELATIONSHIP NETWORK GRAPH (Graph #1) */}
      {subTab === 'network' && (
        <NexlRelationshipNetworkGraph
          activeUserId={data.activeUser.id}
          onSelectCompanyDirectory={(companyName) => {
            setDetailTarget({ entity: 'company', id: companyName });
          }}
        />
      )}

      {/* TAB 2: OPPORTUNITIES */}
      {subTab === 'opportunities' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  value={oppQuery}
                  onChange={(e) => { setOppQuery(e.target.value); setOppPage(1); }}
                  placeholder="Search tracking #, title, company…"
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                />
              </div>
              <select
                value={oppCurrency}
                onChange={(e) => { setOppCurrency(e.target.value); setOppPage(1); }}
                className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
              >
                <option value="">All Currencies</option>
                {(oppData?.facets.currencies ?? []).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <select
                value={oppStatus}
                onChange={(e) => { setOppStatus(e.target.value); setOppPage(1); }}
                className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
              >
                <option value="">All Statuses</option>
                {(oppData?.facets.statuses ?? []).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            {p.canExport && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport('opportunities')}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export XLSX</span>
              </button>
            )}
          </div>

          {p.canViewFees && oppData && oppData.currencyTotals.length > 0 && (
            <div className="flex flex-wrap gap-2 text-[11px] font-mono text-slate-600 dark:text-slate-300">
              {oppData.currencyTotals.map((t) => (
                <span key={t.currencyCode} className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                  Filtered {t.formattedTotal} ({t.count})
                </span>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                  <th className="py-2 pr-3">Tracking #</th>
                  <th className="py-2 pr-3">Title</th>
                  <th className="py-2 pr-3">Company</th>
                  <th className="py-2 pr-3 text-right">Proposed Fee</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Outcome</th>
                  <th className="py-2 pr-3">Assigned To</th>
                  <th className="py-2">Updated (GST)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(oppData?.items ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      No matching opportunities found.
                    </td>
                  </tr>
                ) : (
                  (oppData?.items ?? []).map((o) => (
                    <tr
                      key={o.id}
                      onClick={() => !o.masked && setDetailTarget({ entity: 'opportunity', id: o.id })}
                      className={o.masked ? 'opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'}
                    >
                      <td className="py-2 pr-3 font-mono">{o.trackingNumber ?? '—'}</td>
                      <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">
                        {o.masked && <Lock className="w-3 h-3 text-red-600 inline mr-1" />}
                        <span className={!o.masked ? 'text-[#1E3A5F] dark:text-sky-300' : ''}>{o.title || '—'}</span>
                      </td>
                      <td className="py-2 pr-3 text-slate-600 dark:text-slate-400">
                        {!o.masked && (o.companyId || o.companyName) ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDetailTarget({ entity: 'company', id: o.companyId || o.companyName || '' });
                            }}
                            className="hover:underline text-left text-[#1E3A5F] dark:text-sky-300"
                          >
                            {o.companyName || '—'}
                          </button>
                        ) : (
                          o.companyName || '—'
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{o.proposedFeeDisplay}</td>
                      <td className="py-2 pr-3">{o.statusName || '—'}</td>
                      <td className="py-2 pr-3 font-mono text-[11px]">{o.statusOutcome || '—'}</td>
                      <td className="py-2 pr-3">{o.assignedToName || '—'}</td>
                      <td className="py-2 font-mono text-[11px] whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          {o.updatedAt ? formatGstDateTime(o.updatedAt) : '—'}
                          {!o.masked && <ChevronRight className="w-3 h-3 text-slate-400" />}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <Pager page={oppPage} total={oppData?.total ?? 0} pageSize={25} onChange={setOppPage} />
        </div>
      )}

      {/* TAB 3: COMPANIES & CONTACTS */}
      {subTab === 'directory' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => { setDirMode('companies'); setDirPage(1); }}
                  className={`px-3 py-1 text-xs rounded ${dirMode === 'companies' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
                >
                  Companies ({status.counts.companies ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => { setDirMode('contacts'); setDirPage(1); }}
                  className={`px-3 py-1 text-xs rounded ${dirMode === 'contacts' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
                >
                  Contacts ({status.counts.contacts ?? 0})
                </button>
              </div>
              <div className="relative min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  value={dirQuery}
                  onChange={(e) => { setDirQuery(e.target.value); setDirPage(1); }}
                  placeholder={`Search ${dirMode}…`}
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                />
              </div>
              {dirMode === 'contacts' && (
                <>
                  <select
                    value={contactTypeFilter}
                    onChange={(e) => { setContactTypeFilter(e.target.value); setDirPage(1); }}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                  >
                    <option value="">All contact types</option>
                    {(contactsData?.contactTypeFacets ?? []).map((f) => (
                      <option key={f.label} value={f.label}>
                        {f.label} ({f.count})
                      </option>
                    ))}
                    {(contactsData?.untypedCount ?? 0) > 0 && (
                      <option value="__untyped__">No type assigned ({contactsData!.untypedCount})</option>
                    )}
                    {(contactsData?.archivedCount ?? 0) > 0 && (
                      <option value="__archived__">Archived ({contactsData!.archivedCount})</option>
                    )}
                  </select>
                  <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                    <input type="checkbox" checked={keyContactsOnly} onChange={(e) => { setKeyContactsOnly(e.target.checked); setDirPage(1); }} />
                    Key contacts only
                  </label>
                </>
              )}
            </div>
            {p.canExport && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport(dirMode)}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export XLSX</span>
              </button>
            )}
          </div>

          {dirMode === 'companies' ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                      <th className="py-2 pr-3">Company</th>
                      <th className="py-2 pr-3">Domain</th>
                      <th className="py-2 pr-3 text-right">Open Opps</th>
                      <th className="py-2 pr-3 text-right">Employees</th>
                      <th className="py-2">Suggested Internal Link</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(companiesData?.items ?? []).length === 0 ? (
                      <tr><td colSpan={5} className="py-6 text-center text-slate-500">No companies found.</td></tr>
                    ) : (
                      (companiesData?.items ?? []).map((c) => (
                        <tr
                          key={c.id}
                          onClick={() => !c.masked && setDetailTarget({ entity: 'company', id: c.id })}
                          className={c.masked ? 'opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'}
                        >
                          <td className="py-2 pr-3 font-medium">
                            {c.masked && <Lock className="w-3 h-3 text-red-600 inline mr-1" />}
                            <span className={!c.masked ? 'text-[#1E3A5F] dark:text-sky-300' : ''}>{c.name}</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{c.domain || '—'}</td>
                          <td className="py-2 pr-3 text-right font-mono">{c.openOpportunityCount ?? '—'}</td>
                          <td className="py-2 pr-3 text-right font-mono">{c.numberOfEmployees ?? '—'}</td>
                          <td className="py-2 text-[11px]">
                            <span className="inline-flex items-center justify-between gap-2 w-full">
                              <span>
                                {c.suggestedThreeEClient
                                  ? `3E #${c.suggestedThreeEClient.clientNumber} (${c.suggestedThreeEClient.name})`
                                  : c.suggestedPartyLink
                                    ? `Party: ${c.suggestedPartyLink.name}`
                                    : <span className="text-slate-400">No suggested match</span>}
                              </span>
                              {!c.masked && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={dirPage} total={companiesData?.total ?? 0} pageSize={25} onChange={setDirPage} />
            </>
          ) : (
            <>
              {(contactsData?.contactTypeFacets?.length ?? 0) > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setContactTypeFilter(''); setDirPage(1); }}
                    className={`px-2 py-0.5 text-[11px] rounded border ${
                      contactTypeFilter === ''
                        ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white font-medium'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    All
                  </button>
                  {contactsData!.contactTypeFacets!.slice(0, 12).map((f) => (
                    <button
                      key={f.label}
                      type="button"
                      onClick={() => { setContactTypeFilter(contactTypeFilter === f.label ? '' : f.label); setDirPage(1); }}
                      className={`px-2 py-0.5 text-[11px] rounded border ${
                        contactTypeFilter === f.label
                          ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white font-medium'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {f.label} <span className="font-mono opacity-80">({f.count})</span>
                    </button>
                  ))}
                </div>
              ) : (contactsData?.total ?? 0) > 0 ? (
                <div className="text-[11px] text-slate-500">
                  No NEXL contact type/list labels detected on stored contacts yet. Run a <strong>Full</strong> NEXL sync to auto-detect contact type, list, tag, or category fields from the NEXL schema.
                </div>
              ) : null}

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                      <th className="py-2 pr-3">Name</th>
                      <th className="py-2 pr-3">Title / Dept</th>
                      <th className="py-2 pr-3">Company</th>
                      {contactsData?.emailsVisible && <th className="py-2 pr-3">Email</th>}
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2">Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(contactsData?.items ?? []).length === 0 ? (
                      <tr><td colSpan={6} className="py-6 text-center text-slate-500">No contacts found.</td></tr>
                    ) : (
                      (contactsData?.items ?? []).map((c) => (
                        <tr
                          key={c.id}
                          onClick={() => !c.masked && setDetailTarget({ entity: 'contact', id: c.id })}
                          className={c.masked ? 'opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'}
                        >
                          <td className="py-2 pr-3 font-medium">
                            {c.masked && <Lock className="w-3 h-3 text-red-600 inline mr-1" />}
                            <span className={!c.masked ? 'text-[#1E3A5F] dark:text-sky-300' : ''}>{c.displayName}</span>
                          </td>
                          <td className="py-2 pr-3 text-slate-600 dark:text-slate-400">
                            {[c.jobTitle, c.department, c.office].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="py-2 pr-3">{c.companyNames.join(', ') || '—'}</td>
                          {contactsData?.emailsVisible && (
                            <td className="py-2 pr-3 font-mono text-[11px]">{c.primaryEmail || '—'}</td>
                          )}
                          <td className="py-2 pr-3 text-[11px] text-slate-600 dark:text-slate-300">
                            {(c.contactTypes?.length ?? 0) > 0 ? c.contactTypes!.join(', ') : '—'}
                          </td>
                          <td className="py-2 text-[11px] text-slate-500">
                            <span className="inline-flex items-center justify-between gap-2 w-full">
                              <span>
                                {c.isKeyContact ? 'Key Contact' : ''}
                                {c.isKeyContact && c.isArchived ? ' · ' : ''}
                                {c.isArchived ? 'Archived' : ''}
                                {!c.isKeyContact && !c.isArchived ? '—' : ''}
                              </span>
                              {!c.masked && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={dirPage} total={contactsData?.total ?? 0} pageSize={25} onChange={setDirPage} />
            </>
          )}
        </div>
      )}

      {/* TAB 4: ACTIVITIES & MEETINGS */}
      {subTab === 'activities_meetings' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => { setAmMode('activities'); setAmPage(1); }}
                  className={`px-3 py-1 text-xs rounded ${amMode === 'activities' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
                >
                  Key Activities ({status.counts.activities ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => { setAmMode('meetings'); setAmPage(1); }}
                  className={`px-3 py-1 text-xs rounded ${amMode === 'meetings' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
                >
                  Meetings ({status.counts.meetings ?? 0})
                </button>
              </div>
              <div className="relative min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  value={amQuery}
                  onChange={(e) => { setAmQuery(e.target.value); setAmPage(1); }}
                  placeholder={`Search ${amMode}…`}
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                />
              </div>
              {amMode === 'activities' ? (
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                  <input type="checkbox" checked={anomaliesOnly} onChange={(e) => { setAnomaliesOnly(e.target.checked); setAmPage(1); }} />
                  Date QA flags only
                </label>
              ) : (
                <select
                  value={meetingScope}
                  onChange={(e) => { setMeetingScope(e.target.value as typeof meetingScope); setAmPage(1); }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
                >
                  <option value="ALL">All Time</option>
                  <option value="FUTURE">Upcoming</option>
                  <option value="PAST">Past</option>
                </select>
              )}
              {amMonth && (
                <button
                  type="button"
                  onClick={() => { setAmMonth(''); setAmPage(1); }}
                  className="px-2 py-1 text-[11px] font-mono bg-[#1E3A5F] text-white rounded inline-flex items-center gap-1"
                >
                  <span>Month: {amMonth}</span>
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            {p.canExport && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport(amMode)}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export XLSX</span>
              </button>
            )}
          </div>

          {amMode === 'meetings' && (
            <div className="p-2.5 rounded border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/25 text-[11px] text-sky-900 dark:text-sky-200">
              {meetingsData?.disclaimer || 'Listed contacts are NEXL calendar associations only and must NOT be treated as confirmed attendees.'}{' '}
              Raw <span className="font-mono">sourceEventReference</span> values are protected and excluded from display.
            </div>
          )}

          {amMode === 'activities' ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                      <th className="py-2 pr-3">Title</th>
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 pr-3">Interaction (GST)</th>
                      <th className="py-2 pr-3">Companies</th>
                      <th className="py-2 pr-3 text-right">Contacts</th>
                      <th className="py-2">QA Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(activitiesData?.items ?? []).length === 0 ? (
                      <tr><td colSpan={6} className="py-6 text-center text-slate-500">No activities found.</td></tr>
                    ) : (
                      (activitiesData?.items ?? []).map((a) => (
                        <tr
                          key={a.id}
                          onClick={() => !a.masked && setDetailTarget({ entity: 'activity', id: a.id })}
                          className={a.masked ? 'opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'}
                        >
                          <td className="py-2 pr-3 font-medium">
                            {a.masked && <Lock className="w-3 h-3 text-red-600 inline mr-1" />}
                            <span className={!a.masked ? 'text-[#1E3A5F] dark:text-sky-300' : ''}>{a.activityTitle || '—'}</span>
                          </td>
                          <td className="py-2 pr-3 text-[11px] font-mono">{a.category || '—'}</td>
                          <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap">{a.interactionOn ? formatGstDateTime(a.interactionOn) : '—'}</td>
                          <td className="py-2 pr-3">{a.involvedCompanyNames.join(', ') || '—'}</td>
                          <td className="py-2 pr-3 text-right font-mono">{a.contactsInvolvedCount}</td>
                          <td className="py-2 text-[11px] text-amber-700 dark:text-amber-400">
                            <span className="inline-flex items-center justify-between gap-2 w-full">
                              <span>
                                {a.dataQualityFlags.length > 0 ? a.dataQualityFlags.join(' · ') : <span className="text-slate-400">OK</span>}
                              </span>
                              {!a.masked && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={amPage} total={activitiesData?.total ?? 0} pageSize={25} onChange={setAmPage} />
            </>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                      <th className="py-2 pr-3">Meeting</th>
                      <th className="py-2 pr-3">Start (GST)</th>
                      <th className="py-2 pr-3">Organizer</th>
                      <th className="py-2 pr-3">Associated Companies</th>
                      <th className="py-2 pr-3 text-right">Assoc. Contacts*</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(meetingsData?.items ?? []).length === 0 ? (
                      <tr><td colSpan={6} className="py-6 text-center text-slate-500">No meetings found.</td></tr>
                    ) : (
                      (meetingsData?.items ?? []).map((m) => (
                        <tr
                          key={m.id}
                          onClick={() => !m.masked && setDetailTarget({ entity: 'meeting', id: m.id })}
                          className={m.masked ? 'opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'}
                        >
                          <td className="py-2 pr-3 font-medium">
                            {m.masked && <Lock className="w-3 h-3 text-red-600 inline mr-1" />}
                            <span className={!m.masked ? 'text-[#1E3A5F] dark:text-sky-300' : ''}>{m.title}</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap">{m.startTime ? formatGstDateTime(m.startTime) : '—'}</td>
                          <td className="py-2 pr-3">{m.organizerName}</td>
                          <td className="py-2 pr-3">{m.associatedCompanyNames.join(', ') || '—'}</td>
                          <td className="py-2 pr-3 text-right font-mono">{m.associatedContactsCount}</td>
                          <td className="py-2 text-[11px]">
                            <span className="inline-flex items-center justify-between gap-2 w-full">
                              <span>{m.isCancelled ? 'Cancelled' : 'Scheduled'}</span>
                              {!m.masked && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={amPage} total={meetingsData?.total ?? 0} pageSize={25} onChange={setAmPage} />
            </>
          )}
        </div>
      )}

      {/* TAB 5: PROJECTS */}
      {subTab === 'projects' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                value={projQuery}
                onChange={(e) => setProjQuery(e.target.value)}
                placeholder="Search projects…"
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
              />
            </div>
            {p.canExport && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport('projects')}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export XLSX</span>
              </button>
            )}
          </div>
          <div className="text-[11px] text-slate-500">{projectsData?.note}</div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                  <th className="py-2 pr-3">Project Title</th>
                  <th className="py-2 pr-3">Workspace Type</th>
                  <th className="py-2 pr-3">Primary Owner</th>
                  <th className="py-2 pr-3">Created By</th>
                  <th className="py-2 pr-3 text-right">Members</th>
                  <th className="py-2">Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(projectsData?.items ?? []).length === 0 ? (
                  <tr><td colSpan={6} className="py-6 text-center text-slate-500">No synced projects yet.</td></tr>
                ) : (
                  (projectsData?.items ?? []).map((pr) => (
                    <tr
                      key={pr.id}
                      onClick={() => setDetailTarget({ entity: 'project', id: pr.id })}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-2 pr-3 font-medium text-[#1E3A5F] dark:text-sky-300">{pr.title}</td>
                      <td className="py-2 pr-3">{pr.workspaceTypeLabel || '—'}</td>
                      <td className="py-2 pr-3 text-slate-500">{pr.primaryOwnerName ?? '— (not set in API)'}</td>
                      <td className="py-2 pr-3">{pr.createdByName || '—'}</td>
                      <td className="py-2 pr-3 text-right font-mono">{pr.teamMembersCount ?? '—'}</td>
                      <td className="py-2 text-[11px] font-mono text-slate-500">
                        <span className="inline-flex items-center justify-between gap-2 w-full">
                          <span>
                            {[
                              pr.firmWide ? 'firmWide' : null,
                              pr.apiEnabled === false ? 'apiEnabled:false' : pr.apiEnabled ? 'apiEnabled:true' : null,
                              pr.readOnly ? 'readOnly' : null,
                            ].filter(Boolean).join(' · ') || '—'}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: SYNC & DIAGNOSTICS */}
      {subTab === 'sync' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  NEXL GraphQL Connection &amp; Full Sync Control
                </h2>
                <p className="text-[11px] text-slate-500">
                  Endpoint: <span className="font-mono">{status.config.baseUrl}</span> · Secret <span className="font-mono">NEXL_API_KEY</span>:{' '}
                  <strong>{status.config.hasApiKey ? 'Configured (server-side)' : 'Missing'}</strong> · {status.config.regionNote}
                </p>
              </div>
              {p.canRunSync && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleTestConnection()}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    {busy === 'test' ? 'Testing…' : 'Test Connection'}
                  </button>
                  {canResume && !status.syncStatus.running && (
                    <button
                      type="button"
                      disabled={busy !== null || !status.config.configured}
                      onClick={() => void handleStartSync(true)}
                      className="px-3 py-1.5 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-300 rounded-md"
                    >
                      Resume Partial Sync
                    </button>
                  )}
                  {status.checkpoints.some((cp) => cp.status === 'completed' && cp.rowsStored > 0) ? (
                    <>
                      <button
                        type="button"
                        disabled={busy !== null || status.syncStatus.running || !status.config.configured}
                        onClick={() => void handleStartSync(false, { mode: 'delta' })}
                        className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50"
                      >
                        Sync Delta Changes
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null || status.syncStatus.running || !status.config.configured}
                        onClick={() => void handleStartSync(false, { mode: 'full' })}
                        className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                      >
                        Force Full Re-Sync
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null || status.syncStatus.running || !status.config.configured}
                      onClick={() => void handleStartSync(false, { mode: 'auto' })}
                      className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50"
                    >
                      Sync All Collections
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="text-[11px] text-slate-500">
              After a collection completes its initial sync locally, subsequent syncs automatically run in <strong>delta-only mode</strong> (24h overlap watermark + page-1 total check) without overwriting stored history.
            </div>

            {status.syncStatus.warnings.length > 0 && (
              <div className="p-2.5 rounded border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300 space-y-0.5">
                {status.syncStatus.warnings.slice(0, 8).map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-500">
                    <th className="py-2 pr-3">Collection</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Mode</th>
                    <th className="py-2 pr-3 text-right">Pages</th>
                    <th className="py-2 pr-3 text-right">API Total</th>
                    <th className="py-2 pr-3 text-right">Stored</th>
                    <th className="py-2 pr-3 text-right">Last Delta</th>
                    <th className="py-2 pr-3">Last Request ID</th>
                    <th className="py-2">Last Synced (GST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {status.checkpoints.map((cp) => (
                    <tr key={cp.entityName}>
                      <td className="py-2 pr-3 font-mono font-medium">{cp.entityName}</td>
                      <td className="py-2 pr-3 uppercase font-mono text-[10px]">{cp.status}</td>
                      <td className="py-2 pr-3 uppercase font-mono text-[10px] text-slate-500">{cp.lastSyncedMode || '—'}</td>
                      <td className="py-2 pr-3 text-right font-mono">{cp.lastPageSynced}{cp.totalPages ? `/${cp.totalPages}` : ''}</td>
                      <td className="py-2 pr-3 text-right font-mono">{cp.totalEntries !== null ? cp.totalEntries.toLocaleString() : '—'}</td>
                      <td className="py-2 pr-3 text-right font-mono">{cp.rowsStored.toLocaleString()}</td>
                      <td className="py-2 pr-3 text-right font-mono text-slate-500">
                        {typeof cp.lastDeltaNewOrUpdated === 'number' ? `+${cp.lastDeltaNewOrUpdated}` : '—'}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">{cp.lastRequestId || '—'}</td>
                      <td className="py-2 font-mono text-[11px]">{cp.lastSyncedAt ? formatGstDateTime(cp.lastSyncedAt) : '—'}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="py-2 pr-3 font-mono font-medium">whoKnows</td>
                    <td className="py-2 pr-3 uppercase font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                      available
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">on-demand</td>
                    <td className="py-2 pr-3 text-right font-mono">—</td>
                    <td className="py-2 pr-3 text-right font-mono">—</td>
                    <td className="py-2 pr-3 text-right font-mono">{(status.counts.whoKnows ?? 0).toLocaleString()}</td>
                    <td className="py-2 pr-3 text-right font-mono">—</td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">{status.whoKnows.lastRequestId || '—'}</td>
                    <td className="py-2 font-mono text-[11px]">{status.whoKnows.lastCheckedAt ? formatGstDateTime(status.whoKnows.lastCheckedAt) : '—'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="text-[11px] text-slate-500">
              <span className="font-mono">relationshipPartners</span> syncs automatically with every full or delta sync.{' '}
              <span className="font-mono">whoKnows</span> auto-fetches on first open of any Company or Contact overlay and saves to PostgreSQL. For live GraphQL probes, open <strong>Audit &amp; Monitoring → Integrations</strong>.
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
              <span>Field-Level Verification Status Register (NEXL Reference)</span>
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {VERIFICATION_MATRIX.map((v) => (
                <div key={v.collection} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-medium">{v.collection}</span>
                    <span className="text-slate-500 ml-2">{v.detail}</span>
                  </div>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{v.confidence}</span>
                </div>
              ))}
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500">
              <span className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                Encrypted local snapshots + PostgreSQL Power BI-ready schema (`v_nexl_pipeline_by_currency`).
              </span>
            </div>
          </div>
        </div>
      )}

      <NexlDetailOverlay
        target={detailTarget}
        activeUserId={data.activeUser.id}
        onClose={() => setDetailTarget(null)}
        onOpenIntake={onOpenIntake}
        onRecordUpdated={() => {
          void loadCore();
          setListRefreshSeq((s) => s + 1);
        }}
      />
    </div>
  );
}

function Pager({
  page,
  total,
  pageSize,
  onChange,
}: {
  page: number;
  total: number;
  pageSize: number;
  onChange: (next: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) {
    return <div className="text-[11px] text-slate-500">{total.toLocaleString()} record{total === 1 ? '' : 's'}</div>;
  }
  return (
    <div className="flex items-center justify-between text-xs text-slate-500 pt-2 border-t border-slate-100 dark:border-slate-800">
      <span>
        Page {page} of {totalPages.toLocaleString()} ({total.toLocaleString()} records)
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
          className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded disabled:opacity-40"
        >
          Prev
        </button>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
          className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
