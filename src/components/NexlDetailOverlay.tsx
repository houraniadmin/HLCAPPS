import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  FolderKanban,
  Lock,
  Network,
  RefreshCw,
  User,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';

export type NexlDetailEntity =
  | 'company'
  | 'contact'
  | 'opportunity'
  | 'project'
  | 'activity'
  | 'meeting';

export interface NexlDetailTarget {
  entity: NexlDetailEntity;
  id: string;
}

interface CurrencyBucket {
  currencyCode: string;
  currencySymbol: string | null;
  exponent: number;
  totalCents: string;
  formattedTotal: string;
  count: number;
}

interface OppSummary {
  id: string;
  trackingNumber: string | null;
  title: string;
  companyId: string | null;
  companyName: string | null;
  statusName: string | null;
  statusOutcome: string | null;
  currencyCode: string;
  proposedFeeDisplay: string;
  assignedToName: string | null;
  updatedAt: string | null;
}

interface ContactSummary {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  office: string | null;
  primaryEmail: string | null;
  isKeyContact: boolean;
  isArchived: boolean;
  companyNames: string[];
}

interface ActivitySummary {
  id: string;
  activityTitle: string;
  category: string | null;
  interactionOn: string | null;
  contactsInvolvedCount: number;
  dataQualityFlags: string[];
}

interface MeetingSummary {
  id: string;
  title: string;
  startTime: string | null;
  endTime: string | null;
  isCancelled: boolean;
  organizerName: string;
  associatedContactsCount: number;
}

interface CompanySummary {
  id: string;
  name: string;
  domain: string | null;
  openOpportunityCount: number | null;
}

interface EmployeeSummary {
  id: string | null;
  displayName: string;
  email: string | null;
  jobTitle: string | null;
  departmentName: string | null;
  officeName: string | null;
}

interface RelationshipSummary {
  key: string;
  companyId: string | null;
  companyName: string;
  employeeName: string;
  employeeEmail: string | null;
  employeeTitle: string | null;
  meetingsCount: number;
  activitiesCount: number;
  opportunitiesCount: number;
  apiInteractionsTotal: number | null;
  totalTouchpoints: number;
  lastInteractionAt: string | null;
  source: 'nexl_relationship_partners' | 'derived_interactions' | 'combined';
}

interface DetailPayload {
  entity: NexlDetailEntity;
  id: string;
  title: string;
  subtitle: string;
  masked: boolean;
  dbSource: 'postgresql' | 'memory';
  note?: string;
  disclaimer?: string;
  permissions: {
    canViewFees: boolean;
    canViewEmails: boolean;
    canViewOpportunities: boolean;
    canViewActivitiesMeetings: boolean;
  };
  record: Record<string, unknown>;
  pipelineByCurrency?: CurrencyBucket[];
  enriched?: {
    enrichedAt: string | null;
    sourceQuery: string | null;
    fields: Record<string, string | number | boolean>;
  };
  related: {
    companies?: CompanySummary[];
    opportunities?: OppSummary[];
    opportunitiesTotal?: number;
    contacts?: ContactSummary[];
    contactsTotal?: number;
    activities?: ActivitySummary[];
    activitiesTotal?: number;
    meetings?: MeetingSummary[];
    meetingsTotal?: number;
    relationships?: RelationshipSummary[];
    assignedEmployee?: EmployeeSummary | null;
    primaryOwnerEmployee?: EmployeeSummary | null;
    createdByEmployee?: EmployeeSummary | null;
    organizerEmployee?: EmployeeSummary | null;
    suggestedPartyLink?: { id: string; name: string } | null;
    suggestedThreeEClient?: {
      clientNumber: string;
      name: string;
      openDate?: string | null;
      office?: string | null;
      partner?: string | null;
      status?: string | null;
    } | null;
    suggestedThreeEMatters?: Array<{
      matterNumber: string;
      title: string;
      practice?: string | null;
      office?: string | null;
      openDate?: string | null;
      partner?: string | null;
      status?: string | null;
    }>;
    relatedIntakes?: Array<{
      id: string;
      referenceNumber: string;
      title: string;
      status: string;
      updatedAt: string;
    }>;
  };
  refreshResult?: {
    ok: boolean;
    sourceQuery: string | null;
    updatedFieldsCount: number;
    savedToPg: boolean;
    timestampUtc: string;
    note: string;
  };
}

const ENTITY_META: Record<
  NexlDetailEntity,
  { label: string; icon: typeof Building2; badgeClass: string }
> = {
  company: {
    label: 'Company',
    icon: Building2,
    badgeClass: 'bg-sky-100 text-sky-900 dark:bg-sky-950/60 dark:text-sky-200 border-sky-200 dark:border-sky-800',
  },
  contact: {
    label: 'Contact',
    icon: User,
    badgeClass: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800',
  },
  opportunity: {
    label: 'Opportunity',
    icon: Briefcase,
    badgeClass: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800',
  },
  project: {
    label: 'Project',
    icon: FolderKanban,
    badgeClass: 'bg-violet-100 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200 border-violet-200 dark:border-violet-800',
  },
  activity: {
    label: 'Key Activity',
    icon: Activity,
    badgeClass: 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200 border-amber-200 dark:border-amber-800',
  },
  meeting: {
    label: 'Meeting',
    icon: CalendarClock,
    badgeClass: 'bg-slate-200 text-slate-900 dark:bg-slate-800 dark:text-slate-100 border-slate-300 dark:border-slate-700',
  },
};

function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  const candidate = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function prettyFieldLabel(key: string): string {
  return key
    .replace(/\./g, ' · ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function formatFieldVal(key: string, val: unknown): string {
  if (val === null || val === undefined || val === '') return '-';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number') return val.toLocaleString();
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && /(at|on|time|date)/i.test(key)) {
    return formatGstDateTime(s);
  }
  return s;
}

export function NexlDetailOverlay({
  target,
  activeUserId,
  onClose,
  onRecordUpdated,
  onOpenIntake,
}: {
  target: NexlDetailTarget | null;
  activeUserId: string;
  onClose: () => void;
  onRecordUpdated?: () => void;
  onOpenIntake?: (requestId: string) => void;
}) {
  const [stack, setStack] = useState<NexlDetailTarget[]>([]);
  const [payload, setPayload] = useState<DetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ masked?: boolean; message: string } | null>(null);
  const [refreshNote, setRefreshNote] = useState<{ ok: boolean; msg: string } | null>(null);
  const [wkCategory, setWkCategory] = useState<'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY'>('EMPLOYEES');
  const [wkItems, setWkItems] = useState<Array<{
    id: string;
    entryId: string;
    connectionCategory: string;
    personName: string;
    personEmail: string | null;
    personTitle: string | null;
    companyName: string | null;
    interactionsCount: number | null;
    lastInteractionAt: string | null;
    fetchedAt: string;
    isUnresolvedId?: boolean;
    needsRefresh?: boolean;
  }>>([]);
  const [wkFetchedAt, setWkFetchedAt] = useState<string | null>(null);
  const [wkTotal, setWkTotal] = useState<number>(0);
  const [wkLoading, setWkLoading] = useState(false);
  const [wkFetching, setWkFetching] = useState(false);
  const [wkMsg, setWkMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mattersExpanded, setMattersExpanded] = useState(false);
  const autoFetchedWkRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setMattersExpanded(false);
    if (target) {
      setStack([target]);
    } else {
      setStack([]);
      setPayload(null);
      setError(null);
      setRefreshNote(null);
    }
  }, [target]);

  const current = stack[stack.length - 1] ?? null;

  const loadDetail = useCallback(
    async (t: NexlDetailTarget) => {
      setLoading(true);
      setError(null);
      setRefreshNote(null);
      setMattersExpanded(false);
      try {
        const res = await apiRequest<DetailPayload>(
          `/api/nexl/detail/${t.entity}/${encodeURIComponent(t.id)}`,
          activeUserId
        );
        setPayload(res);
      } catch (err) {
        const msg = (err as Error).message || 'Could not load record details.';
        setPayload(null);
        setError({
          masked: /ethical wall|restricted/i.test(msg),
          message: msg,
        });
      } finally {
        setLoading(false);
      }
    },
    [activeUserId]
  );

  useEffect(() => {
    if (current) void loadDetail(current);
  }, [current, loadDetail]);

  const runFetchWhoKnows = useCallback(
    async (
      t: NexlDetailTarget,
      category: 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY',
      isAuto = false
    ) => {
      if (t.entity !== 'company' && t.entity !== 'contact') return;
      setWkFetching(true);
      if (!isAuto) setWkMsg(null);
      try {
        const res = await apiRequest<{
          items: typeof wkItems;
          total: number;
          storedInPg: boolean;
          fetchedAt: string;
        }>(
          `/api/nexl/detail/${t.entity}/${encodeURIComponent(t.id)}/who-knows/fetch`,
          activeUserId,
          { method: 'POST', body: JSON.stringify({ category }) }
        );
        setWkItems(res.items ?? []);
        setWkTotal(res.total ?? 0);
        setWkFetchedAt(res.fetchedAt ?? null);
        if (!isAuto || res.items.length > 0) {
          setWkMsg({
            ok: true,
            text: `Loaded ${res.items.length}${res.total > res.items.length ? ` of ${res.total}` : ''} ${category} match${res.items.length === 1 ? '' : 'es'}${res.storedInPg ? ' (saved to PostgreSQL).' : '.'}`,
          });
        }
        if (onRecordUpdated) onRecordUpdated();
      } catch (err) {
        if (!isAuto) {
          setWkMsg({ ok: false, text: (err as Error).message || 'NEXL Who Knows lookup failed.' });
        }
      } finally {
        setWkFetching(false);
      }
    },
    [activeUserId, onRecordUpdated]
  );

  const loadWhoKnows = useCallback(
    async (t: NexlDetailTarget, category: 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY') => {
      if (t.entity !== 'company' && t.entity !== 'contact') {
        setWkItems([]);
        setWkFetchedAt(null);
        setWkTotal(0);
        return;
      }
      setWkLoading(true);
      setWkMsg(null);
      try {
        const res = await apiRequest<{
          items: typeof wkItems;
          total: number;
          fetchedAt: string | null;
        }>(
          `/api/nexl/detail/${t.entity}/${encodeURIComponent(t.id)}/who-knows?category=${category}`,
          activeUserId
        );
        const rows = res.items ?? [];
        setWkItems(rows);
        setWkTotal(res.total ?? 0);
        setWkFetchedAt(res.fetchedAt ?? null);
        const key = `${t.entity}:${t.id}:${category}`;
        const hasStaleIdOnlyRows = rows.length > 0 && rows.every((r) => r.needsRefresh);
        if ((rows.length === 0 || hasStaleIdOnlyRows) && !autoFetchedWkRef.current.has(key)) {
          autoFetchedWkRef.current.add(key);
          setWkLoading(false);
          await runFetchWhoKnows(t, category, true);
          return;
        }
      } catch {
        setWkItems([]);
        setWkTotal(0);
        setWkFetchedAt(null);
      } finally {
        setWkLoading(false);
      }
    },
    [activeUserId, runFetchWhoKnows]
  );

  useEffect(() => {
    if (current && (current.entity === 'company' || current.entity === 'contact') && payload && !error) {
      void loadWhoKnows(current, wkCategory);
    }
  }, [current, payload, error, wkCategory, loadWhoKnows]);

  const handleFetchWhoKnows = async () => {
    if (!current || (current.entity !== 'company' && current.entity !== 'contact') || wkFetching) return;
    await runFetchWhoKnows(current, wkCategory, false);
  };

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  const pushTarget = (next: NexlDetailTarget) => {
    if (!next.id) return;
    setStack((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.entity === next.entity && top.id === next.id) return prev;
      return [...prev, next];
    });
  };

  const goBack = () => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  const handleRefreshFromNexl = async () => {
    if (!current || refreshing) return;
    setRefreshing(true);
    setRefreshNote(null);
    try {
      const res = await apiRequest<DetailPayload>(
        `/api/nexl/detail/${current.entity}/${encodeURIComponent(current.id)}/refresh`,
        activeUserId,
        { method: 'POST' }
      );
      setPayload(res);
      if (res.refreshResult) {
        setRefreshNote({ ok: res.refreshResult.ok, msg: res.refreshResult.note });
      }
      if (res.refreshResult?.ok && onRecordUpdated) onRecordUpdated();
    } catch (err) {
      setRefreshNote({ ok: false, msg: (err as Error).message || 'Could not refresh from NEXL API.' });
    } finally {
      setRefreshing(false);
    }
  };

  if (!target || !current) return null;

  const meta = ENTITY_META[current.entity];
  const Icon = meta.icon;
  const r = payload?.record ?? {};
  const enrichedEntries = Object.entries(payload?.enriched?.fields ?? {});

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`${meta.label} detail`}>
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close detail overlay"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px] cursor-default"
      />

      {/* Slide-over drawer */}
      <aside className="relative z-10 w-full max-w-2xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {/* Sticky Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {stack.length > 1 && (
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>Back</span>
                </button>
              )}
              <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium border rounded ${meta.badgeClass}`}>
                <Icon className="w-3 h-3" />
                {meta.label}
              </span>
              {payload && (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                  <Database className="w-3 h-3" />
                  {payload.dbSource === 'postgresql' ? 'PostgreSQL' : 'Synced Store'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {payload && !error && (
                <button
                  type="button"
                  disabled={refreshing || loading}
                  onClick={() => void handleRefreshFromNexl()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-300 rounded hover:bg-sky-50 dark:hover:bg-sky-950/40 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>{refreshing ? 'Refreshing…' : 'Refresh from NEXL'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 break-words">
              {loading && !payload ? 'Loading details…' : payload?.title || current.id}
            </h2>
            {payload?.subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">{payload.subtitle}</p>
            )}
          </div>

          {refreshNote && (
            <div
              className={`px-2.5 py-1.5 rounded text-[11px] border ${
                refreshNote.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
              }`}
            >
              {refreshNote.msg}
            </div>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {loading && (
            <div className="py-12 text-center text-slate-500 flex flex-col items-center gap-2">
              <RefreshCw className="w-5 h-5 animate-spin text-[#1E3A5F] dark:text-sky-400" />
              <span>Loading record and linked tables…</span>
            </div>
          )}

          {!loading && error && (
            <div className="p-4 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 flex items-start gap-2.5 text-red-900 dark:text-red-200">
              {error.masked ? <Lock className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />}
              <div>
                <div className="font-semibold">{error.masked ? 'Restricted Record' : 'Unable to Load Details'}</div>
                <div className="mt-0.5">{error.message}</div>
              </div>
            </div>
          )}

          {!loading && !error && payload && (
            <>
              {payload.disclaimer && (
                <div className="p-2.5 rounded border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/25 text-[11px] text-sky-900 dark:text-sky-200">
                  {payload.disclaimer}
                </div>
              )}

              {payload.note && (
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] text-slate-600 dark:text-slate-400">
                  {payload.note}
                </div>
              )}

              {/* Activity Date Quality Flags */}
              {payload.entity === 'activity' && Array.isArray(r.dataQualityFlags) && r.dataQualityFlags.length > 0 && (
                <div className="p-2.5 rounded border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>QA Flags: {(r.dataQualityFlags as string[]).join(' · ')}</span>
                </div>
              )}

              {/* Core Metadata Grid */}
              <Section title="Key Details">
                {payload.entity === 'company' && (
                  <FieldGrid
                    items={[
                      { label: 'Domain', value: formatFieldVal('domain', r.domain), mono: true },
                      { label: 'Website', value: formatFieldVal('website', r.website), href: safeExternalUrl(r.website) },
                      { label: 'Employees', value: formatFieldVal('numberOfEmployees', r.numberOfEmployees), mono: true },
                      { label: 'Open Opportunities', value: formatFieldVal('openOpportunityCount', r.openOpportunityCount), mono: true },
                      { label: 'LinkedIn', value: r.linkedinUrl ? 'View Profile' : '-', href: safeExternalUrl(r.linkedinUrl) },
                      { label: 'Last Synced (GST)', value: formatFieldVal('lastSeenAt', r.lastSeenAt), mono: true },
                    ]}
                  />
                )}
                {payload.entity === 'company' && Boolean(r.description) && (
                  <div className="mt-3 p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {String(r.description)}
                  </div>
                )}

                {payload.entity === 'contact' && (
                  <FieldGrid
                    items={[
                      { label: 'Email', value: payload.permissions.canViewEmails ? formatFieldVal('email', r.primaryEmail) : 'Restricted', mono: true },
                      { label: 'Job Title', value: formatFieldVal('jobTitle', r.jobTitle) },
                      { label: 'Department', value: formatFieldVal('department', r.department) },
                      { label: 'Office', value: formatFieldVal('office', r.office) },
                      { label: 'Key Contact', value: formatFieldVal('isKeyContact', r.isKeyContact) },
                      { label: 'Archived', value: formatFieldVal('isArchived', r.isArchived) },
                      { label: 'LinkedIn', value: r.linkedinUrl ? 'View Profile' : '-', href: safeExternalUrl(r.linkedinUrl) },
                      { label: 'Created in NEXL (GST)', value: formatFieldVal('sourceCreatedAt', r.sourceCreatedAt), mono: true },
                    ]}
                  />
                )}

                {payload.entity === 'opportunity' && (
                  <FieldGrid
                    items={[
                      { label: 'Tracking #', value: formatFieldVal('trackingNumber', r.trackingNumber), mono: true },
                      { label: 'Proposed Fee', value: formatFieldVal('proposedFeeDisplay', r.proposedFeeDisplay), mono: true },
                      { label: 'Currency', value: formatFieldVal('currencyCode', r.currencyCode), mono: true },
                      { label: 'Status', value: formatFieldVal('statusName', r.statusName) },
                      { label: 'Outcome', value: formatFieldVal('statusOutcome', r.statusOutcome), mono: true },
                      { label: 'Assigned To', value: formatFieldVal('assignedToName', r.assignedToName) },
                      { label: 'Opportunity Date (GST)', value: formatFieldVal('date', r.date), mono: true },
                      { label: 'Last Updated (GST)', value: formatFieldVal('updatedAt', r.updatedAt), mono: true },
                    ]}
                  />
                )}

                {payload.entity === 'project' && (
                  <FieldGrid
                    items={[
                      { label: 'Workspace Type', value: formatFieldVal('workspaceTypeLabel', r.workspaceTypeLabel) },
                      { label: 'Primary Owner', value: r.primaryOwnerName ? String(r.primaryOwnerName) : '- (not set in API)' },
                      { label: 'Created By', value: formatFieldVal('createdByName', r.createdByName) },
                      { label: 'Team Members', value: formatFieldVal('teamMembersCount', r.teamMembersCount), mono: true },
                      { label: 'Named Members', value: formatFieldVal('namedMemberCount', r.namedMemberCount), mono: true },
                      { label: 'Firm Wide', value: formatFieldVal('firmWide', r.firmWide) },
                      { label: 'API Enabled', value: formatFieldVal('apiEnabled', r.apiEnabled) },
                      { label: 'Read Only', value: formatFieldVal('readOnly', r.readOnly) },
                      { label: 'NEXL Apps', value: formatFieldVal('nexlApps', r.nexlApps) },
                      { label: 'Last Updated (GST)', value: formatFieldVal('updatedAt', r.updatedAt), mono: true },
                    ]}
                  />
                )}

                {payload.entity === 'activity' && (
                  <>
                    <FieldGrid
                      items={[
                        { label: 'Category', value: formatFieldVal('category', r.category), mono: true },
                        { label: 'Interaction (GST)', value: formatFieldVal('interactionOn', r.interactionOn), mono: true },
                        { label: 'Contacts Count', value: formatFieldVal('contactsInvolvedCount', r.contactsInvolvedCount), mono: true },
                        { label: 'Last Synced (GST)', value: formatFieldVal('lastSeenAt', r.lastSeenAt), mono: true },
                      ]}
                    />
                    {Boolean(r.description) && (
                      <div className="mt-3 p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                        {String(r.description)}
                      </div>
                    )}
                    {Array.isArray(r.staffInvolvedNames) && r.staffInvolvedNames.length > 0 && (
                      <div className="mt-2.5">
                        <div className="text-[11px] font-medium text-slate-500 mb-1">Staff Involved</div>
                        <div className="flex flex-wrap gap-1.5">
                          {(r.staffInvolvedNames as string[]).map((s, idx) => (
                            <span key={`${s}-${idx}`} className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {Array.isArray(r.contactsInvolvedNames) && r.contactsInvolvedNames.length > 0 && (
                      <div className="mt-2.5">
                        <div className="text-[11px] font-medium text-slate-500 mb-1">Contacts Involved</div>
                        <div className="flex flex-wrap gap-1.5">
                          {(r.contactsInvolvedNames as string[]).map((s, idx) => (
                            <span key={`${s}-${idx}`} className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200 text-[11px]">
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {payload.entity === 'meeting' && (
                  <>
                    <FieldGrid
                      items={[
                        { label: 'Status', value: r.isCancelled ? 'Cancelled' : 'Scheduled' },
                        { label: 'Start (GST)', value: formatFieldVal('startTime', r.startTime), mono: true },
                        { label: 'End (GST)', value: formatFieldVal('endTime', r.endTime), mono: true },
                        { label: 'Organizer', value: formatFieldVal('organizerName', r.organizerName) },
                        { label: 'Organizer Title', value: formatFieldVal('organizerTitle', r.organizerTitle) },
                        { label: 'Assoc. Contacts*', value: formatFieldVal('associatedContactsCount', r.associatedContactsCount), mono: true },
                      ]}
                    />
                    {Array.isArray(r.associatedContactNames) && r.associatedContactNames.length > 0 && (
                      <div className="mt-2.5">
                        <div className="text-[11px] font-medium text-slate-500 mb-1">
                          Associated Contacts* (Calendar Association Only)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(r.associatedContactNames as string[]).map((s, idx) => (
                            <span key={`${s}-${idx}`} className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </Section>

              {/* Company Pipeline by Currency */}
              {payload.entity === 'company' && payload.permissions.canViewFees && (payload.pipelineByCurrency?.length ?? 0) > 0 && (
                <Section title="Pipeline by Currency (Separate Totals)">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {payload.pipelineByCurrency!.map((b) => (
                      <div
                        key={b.currencyCode}
                        className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                      >
                        <div className="text-[10px] font-mono text-slate-500">{b.currencyCode}</div>
                        <div className="text-sm font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                          {b.formattedTotal}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {b.count} opportunit{b.count === 1 ? 'y' : 'ies'}
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {/* Company Internal Cross-System Links */}
              {payload.entity === 'company' &&
                (payload.related.suggestedThreeEClient ||
                  payload.related.suggestedPartyLink ||
                  (payload.related.relatedIntakes?.length ?? 0) > 0) && (
                  <Section title="Internal System Links">
                    <div className="space-y-2">
                      {payload.related.suggestedThreeEClient && (
                        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 space-y-2.5">
                          <div>
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                              Client Details
                            </div>
                            <div className="mt-0.5 text-sm font-semibold text-emerald-950 dark:text-emerald-100">
                              {payload.related.suggestedThreeEClient.name} ({payload.related.suggestedThreeEClient.clientNumber})
                            </div>
                            <div className="mt-1.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                              <div>
                                <div className="text-[10px] uppercase tracking-wide text-emerald-700/80 dark:text-emerald-400/80">CDate</div>
                                <div className="font-mono text-emerald-950 dark:text-emerald-100">
                                  {payload.related.suggestedThreeEClient.openDate || '-'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wide text-emerald-700/80 dark:text-emerald-400/80">Office</div>
                                <div className="text-emerald-950 dark:text-emerald-100 truncate">
                                  {payload.related.suggestedThreeEClient.office || '-'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wide text-emerald-700/80 dark:text-emerald-400/80">Partner</div>
                                <div className="text-emerald-950 dark:text-emerald-100 truncate">
                                  {payload.related.suggestedThreeEClient.partner || '-'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wide text-emerald-700/80 dark:text-emerald-400/80">Status</div>
                                <div className="font-medium text-emerald-950 dark:text-emerald-100">
                                  {payload.related.suggestedThreeEClient.status || '-'}
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="pt-2 border-t border-emerald-200/80 dark:border-emerald-900/70 space-y-1.5">
                            {(payload.related.suggestedThreeEMatters?.length ?? 0) === 0 ? (
                              <>
                                <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                                  Matter Details (0)
                                </div>
                                <div className="text-[11px] text-emerald-800/75 dark:text-emerald-300/75">
                                  No matters synced for this client yet.
                                </div>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setMattersExpanded((prev) => !prev)}
                                  aria-expanded={mattersExpanded}
                                  className="w-full flex items-center justify-between gap-2 text-left py-1 rounded hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40 transition-colors"
                                >
                                  <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                                    {mattersExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5" />
                                    )}
                                    Matter Details ({payload.related.suggestedThreeEMatters!.length})
                                  </span>
                                  <span className="text-[10px] font-medium text-emerald-700/80 dark:text-emerald-300/80 pr-1">
                                    {mattersExpanded ? 'Hide' : 'Show'}
                                  </span>
                                </button>
                                {mattersExpanded && (
                                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                                    {payload.related.suggestedThreeEMatters!.map((m) => (
                                      <div
                                        key={m.matterNumber}
                                        className="p-2 rounded border border-emerald-200/80 dark:border-emerald-900/80 bg-white/80 dark:bg-slate-900/60"
                                      >
                                        <div className="font-medium text-xs text-slate-900 dark:text-slate-100">
                                          {m.title} ({m.matterNumber})
                                        </div>
                                        <div className="mt-1 grid grid-cols-2 sm:grid-cols-5 gap-x-2 gap-y-1 text-[10px]">
                                          <div>
                                            <span className="text-slate-500">Practice: </span>
                                            <span className="text-slate-800 dark:text-slate-200">{m.practice || '-'}</span>
                                          </div>
                                          <div>
                                            <span className="text-slate-500">Office: </span>
                                            <span className="text-slate-800 dark:text-slate-200">{m.office || '-'}</span>
                                          </div>
                                          <div>
                                            <span className="text-slate-500">Open Date: </span>
                                            <span className="font-mono text-slate-800 dark:text-slate-200">{m.openDate || '-'}</span>
                                          </div>
                                          <div>
                                            <span className="text-slate-500">Partner: </span>
                                            <span className="text-slate-800 dark:text-slate-200">{m.partner || '-'}</span>
                                          </div>
                                          <div>
                                            <span className="text-slate-500">Status: </span>
                                            <span className="font-medium text-slate-800 dark:text-slate-200">{m.status || '-'}</span>
                                          </div>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      )}
                      {payload.related.suggestedPartyLink && (
                        <div className="p-2 rounded border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30 flex items-center justify-between gap-2">
                          <span className="font-medium text-sky-900 dark:text-sky-200">Party Registry Match</span>
                          <span className="text-sky-800 dark:text-sky-300 truncate">
                            {payload.related.suggestedPartyLink.name}
                          </span>
                        </div>
                      )}
                      {(payload.related.relatedIntakes ?? []).length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-slate-500">Related Intakes</div>
                          {payload.related.relatedIntakes!.map((ink) => (
                            <button
                              key={ink.id}
                              type="button"
                              onClick={() => {
                                if (!onOpenIntake) return;
                                onClose();
                                onOpenIntake(ink.id);
                              }}
                              disabled={!onOpenIntake}
                              className="w-full text-left p-2 rounded border border-slate-200 dark:border-slate-800 hover:border-[#1E3A5F]/40 dark:hover:border-sky-500/40 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex items-center justify-between gap-2 disabled:cursor-default"
                            >
                              <div className="min-w-0">
                                <div className="font-mono text-[10px] text-slate-500">{ink.referenceNumber}</div>
                                <div className="font-medium truncate text-[#1E3A5F] dark:text-sky-300">{ink.title}</div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                                  {ink.status}
                                </span>
                                {onOpenIntake && <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </Section>
                )}

              {/* Employee Cards (Assignee / Organizer / Owner / Creator) */}
              {(payload.related.assignedEmployee ||
                payload.related.organizerEmployee ||
                payload.related.primaryOwnerEmployee ||
                payload.related.createdByEmployee) && (
                <Section title="Internal People">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {payload.related.assignedEmployee && (
                      <EmployeeCard label="Assigned To" emp={payload.related.assignedEmployee} />
                    )}
                    {payload.related.organizerEmployee && (
                      <EmployeeCard label="Organizer" emp={payload.related.organizerEmployee} />
                    )}
                    {payload.related.primaryOwnerEmployee && (
                      <EmployeeCard label="Primary Owner" emp={payload.related.primaryOwnerEmployee} />
                    )}
                    {payload.related.createdByEmployee && (
                      <EmployeeCard label="Created By" emp={payload.related.createdByEmployee} />
                    )}
                  </div>
                </Section>
              )}

              {/* Linked Companies */}
              {(payload.related.companies?.length ?? 0) > 0 && (
                <Section title={`Linked Companies (${payload.related.companies!.length})`}>
                  <div className="space-y-1.5">
                    {payload.related.companies!.map((c) => (
                      <ClickableRow
                        key={c.id}
                        title={c.name}
                        subtitle={c.domain || (c.openOpportunityCount !== null ? `${c.openOpportunityCount} open opps` : 'NEXL Company')}
                        right={c.openOpportunityCount !== null ? `${c.openOpportunityCount} open` : undefined}
                        icon={<Building2 className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />}
                        onClick={() => pushTarget({ entity: 'company', id: c.id })}
                      />
                    ))}
                  </div>
                </Section>
              )}

              {/* Linked Opportunities */}
              {(payload.related.opportunities?.length ?? 0) > 0 && (
                <Section
                  title={
                    payload.entity === 'opportunity'
                      ? `Other Opportunities at Company (${payload.related.opportunitiesTotal ?? payload.related.opportunities!.length})`
                      : `Opportunities (${payload.related.opportunitiesTotal ?? payload.related.opportunities!.length})`
                  }
                >
                  <div className="space-y-1.5">
                    {payload.related.opportunities!.map((o) => (
                      <ClickableRow
                        key={o.id}
                        title={`${o.trackingNumber ? `#${o.trackingNumber} · ` : ''}${o.title}`}
                        subtitle={[o.statusName, o.statusOutcome, o.assignedToName].filter(Boolean).join(' · ')}
                        right={o.proposedFeeDisplay}
                        icon={<Briefcase className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
                        onClick={() => pushTarget({ entity: 'opportunity', id: o.id })}
                      />
                    ))}
                  </div>
                </Section>
              )}

              {/* Linked Contacts */}
              {(payload.related.contacts?.length ?? 0) > 0 && (
                <Section title={`Contacts (${payload.related.contactsTotal ?? payload.related.contacts!.length})`}>
                  <div className="space-y-1.5">
                    {payload.related.contacts!.map((ct) => (
                      <ClickableRow
                        key={ct.id}
                        title={ct.displayName}
                        subtitle={[ct.jobTitle, ct.department, payload.permissions.canViewEmails ? ct.primaryEmail : null]
                          .filter(Boolean)
                          .join(' · ') || 'NEXL Contact'}
                        right={ct.isKeyContact ? 'Key' : ct.isArchived ? 'Archived' : undefined}
                        icon={<User className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
                        onClick={() => pushTarget({ entity: 'contact', id: ct.id })}
                      />
                    ))}
                  </div>
                </Section>
              )}

              {/* Live Who Knows (PostgreSQL-Persisted, requires connectionCategory) */}
              {(payload.entity === 'company' || payload.entity === 'contact') && (
                <Section
                  title={`Who Knows (NEXL Live)${wkFetchedAt ? ` · Saved ${formatGstDateTime(wkFetchedAt)}` : ''}`}
                >
                  <div className="space-y-2.5 p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded">
                        {(['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'] as const).map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setWkCategory(cat)}
                            className={`px-2 py-1 text-[10px] font-mono rounded ${
                              wkCategory === cat
                                ? 'bg-white dark:bg-slate-900 font-semibold text-[#1E3A5F] dark:text-sky-300 shadow-sm'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {cat === 'THIRD_PARTY' ? 'THIRD PARTY' : cat}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={wkFetching}
                        onClick={() => void handleFetchWhoKnows()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${wkFetching ? 'animate-spin' : ''}`} />
                        <span>{wkFetching ? 'Checking NEXL…' : 'Refresh'}</span>
                      </button>
                    </div>

                    {wkMsg && (
                      <div
                        className={`px-2 py-1.5 rounded text-[11px] border ${
                          wkMsg.ok
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                            : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                        }`}
                      >
                        {wkMsg.text}
                      </div>
                    )}

                    {wkLoading || (wkFetching && wkItems.length === 0) ? (
                      <div className="text-[11px] text-slate-500 py-2">Checking NEXL Who Knows…</div>
                    ) : wkItems.length === 0 ? (
                      <div className="text-[11px] text-slate-500 py-1">
                        No <span className="font-mono">{wkCategory}</span> connections found for this record.
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="text-[10px] text-slate-500 font-mono">
                          Showing {wkItems.length}{wkTotal > wkItems.length ? ` of ${wkTotal}` : ''} {wkCategory} match(es)
                        </div>
                        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900">
                          <table className="w-full text-[11px] border-collapse">
                            <thead>
                              <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                                <th className="py-1.5 px-2">Person</th>
                                <th className="py-1.5 px-2 text-right">Interactions</th>
                                <th className="py-1.5 px-2">Last (GST)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {wkItems.map((it) => (
                                <tr key={it.id}>
                                  <td className="py-1.5 px-2">
                                    <div className={`font-medium ${it.isUnresolvedId ? 'text-slate-500 italic' : 'text-slate-800 dark:text-slate-100'}`}>
                                      {it.personName}
                                    </div>
                                    {it.isUnresolvedId ? (
                                      <div className="text-[10px] font-mono text-slate-400">
                                        NEXL ID: {it.entryId} · Sync contacts or click Refresh
                                      </div>
                                    ) : (it.personTitle || it.companyName || it.personEmail) ? (
                                      <div className="text-[10px] text-slate-500">
                                        {[it.personTitle, it.companyName, it.personEmail].filter(Boolean).join(' · ')}
                                      </div>
                                    ) : null}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {it.interactionsCount !== null ? it.interactionsCount.toLocaleString() : '-'}
                                  </td>
                                  <td className="py-1.5 px-2 font-mono text-[10px] whitespace-nowrap text-slate-500">
                                    {it.lastInteractionAt ? formatGstDateTime(it.lastInteractionAt) : '-'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </Section>
              )}

              {/* Relationship Intelligence */}
              {(payload.related.relationships?.length ?? 0) > 0 && (
                <Section title={`Relationship Partners (${payload.related.relationships!.length})`}>
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
                    <table className="w-full text-[11px] border-collapse">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                          <th className="py-1.5 px-2">Colleague</th>
                          <th className="py-1.5 px-2 text-right">M / A / O</th>
                          <th className="py-1.5 px-2 text-right">Total</th>
                          <th className="py-1.5 px-2">Last (GST)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {payload.related.relationships!.map((rel) => (
                          <tr key={rel.key}>
                            <td className="py-1.5 px-2">
                              <div className="font-medium text-slate-800 dark:text-slate-100">{rel.employeeName}</div>
                              {(rel.employeeTitle || rel.employeeEmail) && (
                                <div className="text-[10px] text-slate-500">
                                  {[rel.employeeTitle, rel.employeeEmail].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-500">
                              {rel.meetingsCount}/{rel.activitiesCount}/{rel.opportunitiesCount}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono font-semibold">{rel.totalTouchpoints}</td>
                            <td className="py-1.5 px-2 font-mono text-[10px] whitespace-nowrap text-slate-500">
                              {rel.lastInteractionAt ? formatGstDateTime(rel.lastInteractionAt) : '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Section>
              )}

              {/* Linked Activities */}
              {(payload.related.activities?.length ?? 0) > 0 && (
                <Section title={`Key Activities (${payload.related.activitiesTotal ?? payload.related.activities!.length})`}>
                  <div className="space-y-1.5">
                    {payload.related.activities!.map((a) => (
                      <ClickableRow
                        key={a.id}
                        title={a.activityTitle}
                        subtitle={[
                          a.category,
                          a.interactionOn ? formatGstDateTime(a.interactionOn) : null,
                          a.dataQualityFlags.length > 0 ? `QA: ${a.dataQualityFlags.join(', ')}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        right={a.contactsInvolvedCount > 0 ? `${a.contactsInvolvedCount} cts` : undefined}
                        icon={<Activity className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />}
                        onClick={() => pushTarget({ entity: 'activity', id: a.id })}
                      />
                    ))}
                  </div>
                </Section>
              )}

              {/* Linked Meetings */}
              {(payload.related.meetings?.length ?? 0) > 0 && (
                <Section title={`Meetings (${payload.related.meetingsTotal ?? payload.related.meetings!.length})`}>
                  <div className="space-y-1.5">
                    {payload.related.meetings!.map((m) => (
                      <ClickableRow
                        key={m.id}
                        title={m.title}
                        subtitle={[
                          m.startTime ? formatGstDateTime(m.startTime) : null,
                          m.organizerName,
                          m.isCancelled ? 'Cancelled' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        right={`${m.associatedContactsCount} assoc.`}
                        icon={<CalendarClock className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />}
                        onClick={() => pushTarget({ entity: 'meeting', id: m.id })}
                      />
                    ))}
                  </div>
                </Section>
              )}

              {/* Enriched Live NEXL API Fields (stored in PostgreSQL JSONB) */}
              {enrichedEntries.length > 0 && (
                <Section
                  title={`Extended NEXL API Fields${payload.enriched?.enrichedAt ? ` · Saved ${formatGstDateTime(payload.enriched.enrichedAt)}` : ''}`}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
                    {enrichedEntries.map(([k, v]) => (
                      <div key={k} className="min-w-0">
                        <div className="text-[10px] font-medium text-slate-500 truncate">{prettyFieldLabel(k)}</div>
                        <div className="text-slate-800 dark:text-slate-200 break-words font-mono text-[11px]">
                          {formatFieldVal(k, v)}
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {/* Record ID Footer */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                <span className="flex items-center gap-1">
                  <Network className="w-3 h-3" />
                  NEXL ID: {payload.id}
                </span>
                <span className="flex items-center gap-1">
                  <Users className="w-3 h-3" />
                  Read-only mirror · Stored in PostgreSQL
                </span>
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {title}
      </h3>
      {children}
    </section>
  );
}

function FieldGrid({
  items,
}: {
  items: Array<{ label: string; value: string; mono?: boolean; href?: string | null }>;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <div className="text-[10px] text-slate-500 font-medium">{it.label}</div>
          {it.href ? (
            <a
              href={it.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline break-all"
            >
              <span>{it.value}</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          ) : (
            <div className={`text-slate-900 dark:text-slate-100 break-words ${it.mono ? 'font-mono text-[11px]' : ''}`}>
              {it.value}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function EmployeeCard({ label, emp }: { label: string; emp: EmployeeSummary }) {
  return (
    <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50">
      <div className="text-[10px] text-slate-500 font-medium">{label}</div>
      <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">{emp.displayName}</div>
      {(emp.jobTitle || emp.departmentName || emp.officeName) && (
        <div className="text-[11px] text-slate-500">
          {[emp.jobTitle, emp.departmentName, emp.officeName].filter(Boolean).join(' · ')}
        </div>
      )}
      {emp.email && <div className="text-[10px] font-mono text-slate-500 mt-0.5 break-all">{emp.email}</div>}
    </div>
  );
}

function ClickableRow({
  title,
  subtitle,
  right,
  icon,
  onClick,
}: {
  title: string;
  subtitle?: string;
  right?: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left px-3 py-2 rounded border border-slate-200 dark:border-slate-800 hover:border-[#1E3A5F]/40 dark:hover:border-sky-500/40 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex items-center justify-between gap-2.5"
    >
      <div className="flex items-start gap-2 min-w-0">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{title}</div>
          {subtitle && <div className="text-[11px] text-slate-500 truncate">{subtitle}</div>}
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {right && <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{right}</span>}
        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
      </div>
    </button>
  );
}
