import {
  Activity,
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  Database,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import type { AcceptanceTestResult, MonitoringAlert, OcgObligation, PeriodicReviewItem } from '../types/domain';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';

type LifecycleTab = 'overview' | 'three_e' | 'governance' | 'tests';

interface ThreeERiskClientRow {
  clientIndex: number;
  clientNumber: string;
  displayName: string;
  clientType: 'Person' | 'Organization';
  docType?: 'Passport / ID' | 'Trade License / CR';
  partnerName: string;
  isActive: boolean;
  pep: 'Yes' | 'No' | 'Unknown';
  expiryDate: string | null;
  expiryStatus: string;
  daysUntilExpiry: number | null;
  kycFlag?: string;
}

interface BridgerMonitoringAlertRow {
  id: string;
  clientIndex: number;
  clientNumber: string;
  displayName: string;
  clientType: 'Person' | 'Organization';
  listSource: string;
  listName: string;
  matchedName: string;
  matchScore: number;
  reasonListed: string;
  resultId: string | null;
  correlationId: string;
  status: 'open' | 'escalated' | 'resolved';
  notes: string;
  screenedAt: string;
  triagedBy: string | null;
  triagedAt: string | null;
}

interface ThreeEPeriodicReviewRow {
  clientIndex: number;
  clientNumber: string;
  entityNo: number | null;
  displayName: string;
  clientType: 'Person' | 'Organization';
  docType: 'Passport / ID' | 'Trade License / CR';
  docNumber: string | null;
  expiryDate: string | null;
  expiryStatus: string;
  daysUntilExpiry: number | null;
  pep: 'Yes' | 'No' | 'Unknown';
  isActive: boolean;
  partnerName: string;
  kycFlag: string;
  recommendedCadenceMonths: 12 | 24 | 36;
  reviewStatus: 'pending' | 'scheduled' | 'completed';
  outcome: 're_accept' | 'restrict' | 'exit' | null;
  notes: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

interface ThreeEMatterClosureRow {
  mattIndex: number;
  matterNumber: string | null;
  displayName: string | null;
  clientIndex: number | null;
  clientNumber: string | null;
  clientName: string | null;
  lastWorkDate: string | null;
  daysSinceLastWork: number | null;
  isDormant: boolean;
  closedAt: string | null;
  closedBy: string | null;
  retentionAnchorDate: string | null;
  retentionYears: number;
  legalHold: boolean;
  closureNotes: string;
}

interface OverviewPayload {
  generatedAt?: string;
  riskDistribution: { Low: number; Medium: number; High: number; Unrated: number };
  jurisdictionHeatmap: Array<{ jurisdiction: string; count: number; highRisk: number; requestIds?: string[] }>;
  slaBreachedCount: number;
  openAlertsCount: number;
  monitoringAlerts?: MonitoringAlert[];
  bridgerMonitoringAlerts?: BridgerMonitoringAlertRow[];
  bridgerConfigured?: boolean;
  bridgerEnvironment?: string;
  expiringKycCount: number;
  dlqCount: number;
  totalJobs: number;
  periodicReviews: PeriodicReviewItem[];
  threeEPeriodicReviews?: ThreeEPeriodicReviewRow[];
  threeEMatters?: ThreeEMatterClosureRow[];
  ocgObligations: OcgObligation[];
  threeEPreviewConfigured?: boolean;
  threeEInstanceId?: string;
  canSyncThreeE?: boolean;
  canTriageAlerts?: boolean;
  canScreenBridger?: boolean;
  canManageReviews?: boolean;
  canManageOcg?: boolean;
  canCloseMatter?: boolean;
  canRunTests?: boolean;
  threeEListingRisk?: {
    hasData: boolean;
    lastSyncedAt: string | null;
    totalClients: number;
    activeClients: number;
    closedClients: number;
    totalEntities: number;
    pepCount: number;
    expiryBreakdown: {
      expired: number;
      thisMonth: number;
      nextMonth: number;
      valid: number;
      noExpiry: number;
    };
    riskClients: ThreeERiskClientRow[];
  };
}

interface ThreeEBiOverview {
  instanceId: string;
  hasData: boolean;
  lastSyncedAt: string | null;
  timecardEntityUsed: 'TimeCard' | 'Timecard' | null;
  invoiceSource?: 'invmaster' | 'master_ar_billing' | 'none';
  mattersSource?: 'bi_sync' | 'master_catalog' | 'none';
  masterCatalogSyncedAt?: string | null;
  counts: {
    invoices: number;
    reversedExcluded: number;
    thirdPartyPayorFlags: number;
    matters: number;
    dormantMatters: number;
    payors: number;
    sites: number;
    addresses: number;
    receipts: number;
    timecards: number;
  };
  unpaidByCurrency: Array<{
    currency: string;
    unpaidAmount: number;
    invoiceCount: number;
    oldestInvDate: string | null;
    maxAgingDays: number;
  }>;
  receiptsByCurrency: Array<{ currency: string; totalAmt: number; count: number }>;
  thirdPartyPayors: Array<{
    instanceId: string;
    invIndex: number;
    invNumber: string | null;
    leadMatterNumber: string | null;
    leadClientIndex: number | null;
    leadClientNumber: string | null;
    leadClientName: string | null;
    payorClientIndex: number | null;
    payorClientNumber: string | null;
    payorName: string | null;
    currency: string | null;
    balAmt: number | null;
    isPaid: boolean | null;
    invDate: string | null;
    reason: string;
  }>;
  dormantMattersSample: Array<{
    mattIndex: number;
    matterNumber: string | null;
    clientIndex: number | null;
    displayName: string | null;
    lastWorkDate: string | null;
    daysSinceLastWork: number | null;
    activeTimekeeperIndices: number[];
    entryCount: number;
    isDormant: boolean;
  }>;
  activeTimekeepersByIndex: Array<{
    timekeeperIndex: number;
    timekeeperNumber?: string | null;
    displayName?: string | null;
    lastWorkDate: string | null;
    activeMattersCount: number;
    entryCount: number;
    totalHrs: number;
  }>;
}

function fmtMoney(amount: number | null | undefined, currency?: string | null): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—';
  const cur = (currency || '').trim();
  const formatted = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return cur ? `${cur} ${formatted}` : formatted;
}

function expiryBadgeLabel(status: string): string {
  if (status === 'expired') return 'Expired';
  if (status === 'this_month') return 'This Month';
  if (status === 'next_month') return 'Next Month';
  if (status === 'valid') return 'Valid';
  return 'No Date';
}

export function Phase7LifecycleDashboardView({
  data,
  onRefresh,
  onOpenRequest,
}: {
  data: BootstrapPayload;
  onRefresh: () => void;
  onOpenRequest?: (requestId: string) => void;
}) {
  const [tab, setTab] = useState<LifecycleTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_lifecycle_tab') as LifecycleTab | null;
      return saved && ['overview', 'three_e', 'governance', 'tests'].includes(saved) ? saved : 'overview';
    } catch {
      return 'overview';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_lifecycle_tab', tab);
    } catch {
      // ignore
    }
  }, [tab]);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [bi, setBi] = useState<ThreeEBiOverview | null>(null);
  const [biRestricted, setBiRestricted] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing3E, setSyncing3E] = useState(false);
  const [syncingListing, setSyncingListing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  // Interactive filter states
  const [selectedJurisdiction, setSelectedJurisdiction] = useState<string | null>(null);
  const [riskClientFilter, setRiskClientFilter] = useState<'all' | 'pep' | 'expired' | 'this_month' | 'next_month'>('all');
  const [riskClientQuery, setRiskClientQuery] = useState('');

  // 3E Matters & Billing interactive states
  const [tppQuery, setTppQuery] = useState('');
  const [tppUnpaidOnly, setTppUnpaidOnly] = useState(false);
  const [dormantQuery, setDormantQuery] = useState('');
  const [dormantSort, setDormantSort] = useState<'inactive' | 'matter'>('inactive');

  // Reviews, Alerts & Closure interactive states
  const [alertFilter, setAlertFilter] = useState<'open' | 'all'>('open');
  const [bridgerScope, setBridgerScope] = useState<'risk_only' | 'active'>('risk_only');
  const [bridgerBatchSize, setBridgerBatchSize] = useState<5 | 10 | 20>(10);
  const [screeningBridger, setScreeningBridger] = useState(false);
  const [bridgerFilter, setBridgerFilter] = useState<'open' | 'escalated' | 'resolved' | 'all'>('open');
  const [bridgerNotes, setBridgerNotes] = useState<Record<string, string>>({});

  const [reviewSource, setReviewSource] = useState<'three_e' | 'intakes' | null>(null);
  const [threeERevFilter, setThreeERevFilter] = useState<'flagged' | 'expired' | 'pep' | 'expiring' | 'no_expiry' | 'valid' | 'all'>('flagged');
  const [threeERevQuery, setThreeERevQuery] = useState('');
  const [threeERevNotes, setThreeERevNotes] = useState<Record<number, string>>({});
  const [reviewFilter, setReviewFilter] = useState<'all' | 'scheduled' | 'completed'>('all');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const [ocgFilter, setOcgFilter] = useState<'all' | 'active' | 'renewed'>('all');

  const [closureSource, setClosureSource] = useState<'three_e' | 'intakes' | null>(null);
  const [selectedThreeEMattIndex, setSelectedThreeEMattIndex] = useState<number | null>(null);
  const [threeEMatterQuery, setThreeEMatterQuery] = useState('');
  const [threeECloseNotes, setThreeECloseNotes] = useState('');
  const [closeReqId, setCloseReqId] = useState(data.requests[0]?.id ?? '');
  const [billingSettled, setBillingSettled] = useState(false);
  const [legalHold, setLegalHold] = useState(false);

  // Acceptance suite interactive states
  const [suite, setSuite] = useState<{
    executedAt: string;
    allPassed: boolean;
    passedCount: number;
    totalCount: number;
    results: AcceptanceTestResult[];
  } | null>(null);
  const [testFilter, setTestFilter] = useState<'all' | 'passed' | 'failed'>('all');

  // Keep matter closure dropdown valid when requests are added/removed
  useEffect(() => {
    if (data.requests.length === 0) {
      setCloseReqId('');
    } else if (!data.requests.some((r) => r.id === closeReqId)) {
      setCloseReqId(data.requests[0].id);
    }
  }, [data.requests, closeReqId]);

  useEffect(() => {
    const matters = overview?.threeEMatters ?? [];
    if (matters.length > 0 && (selectedThreeEMattIndex === null || !matters.some((m) => m.mattIndex === selectedThreeEMattIndex))) {
      setSelectedThreeEMattIndex(matters[0].mattIndex);
    }
  }, [overview?.threeEMatters, selectedThreeEMattIndex]);

  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const loadAll = useCallback(
    async (manual = false) => {
      setRefreshing(true);
      if (manual) setFeedback(null);
      try {
        const [ov, biRes] = await Promise.all([
          apiRequest<OverviewPayload>('/api/lifecycle/overview', data.activeUser.id, { cache: 'no-store' }),
          apiRequest<ThreeEBiOverview>('/api/elite3e/intelligence/overview', data.activeUser.id, { cache: 'no-store' })
            .then((r) => {
              setBiRestricted(false);
              return r;
            })
            .catch((err: Error) => {
              if (/403|denied/i.test(err.message)) setBiRestricted(true);
              return null;
            }),
        ]);
        setOverview(ov);
        if (biRes) setBi(biRes);
        const stamp = ov?.generatedAt || new Date().toISOString();
        setLastRefreshedAt(stamp);
        if (manual) {
          onRefreshRef.current();
          setFeedback({ type: 'ok', msg: `Live Lifecycle & Elite 3E metrics refreshed at ${formatGstDateTime(stamp)}.` });
        }
      } catch (e) {
        setFeedback({ type: 'err', msg: (e as Error).message || 'Could not load lifecycle metrics.' });
      } finally {
        setRefreshing(false);
      }
    },
    [data.activeUser.id]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll, data.requests.length]);

  async function runAction(key: string, fn: () => Promise<unknown>, okMsg: string) {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
      setFeedback({ type: 'ok', msg: okMsg });
      await loadAll(false);
      onRefresh();
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleSync3E() {
    setSyncing3E(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        counts?: {
          invoicesCommitted: number;
          matters: number;
          payors: number;
          sites?: number;
          addresses?: number;
          receipts: number;
          timecards: number;
        };
        warnings?: string[];
        error?: string;
      }>('/api/admin/elite3e/intelligence/sync', data.activeUser.id, { method: 'POST' });
      if (res.ok) {
        const c = res.counts;
        const summary = c
          ? `Synced Elite 3E Preview: ${c.matters} matters, ${c.invoicesCommitted} invoices, ${c.payors} payors, ${c.sites ?? 0} sites, ${c.addresses ?? 0} addresses, ${c.receipts} receipts, ${c.timecards} timecards.`
          : 'Elite 3E business intelligence synced.';
        const warnSuffix = res.warnings?.length ? ` Warnings: ${res.warnings.join(' · ')}` : '';
        setFeedback({
          type: 'ok',
          msg: `${summary}${warnSuffix}`,
        });
      } else {
        setFeedback({
          type: 'err',
          msg: res.warnings?.join(' · ') || res.error || 'Elite 3E sync completed with warnings.',
        });
      }
      await loadAll(false);
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message || 'Elite 3E sync failed.' });
    } finally {
      setSyncing3E(false);
    }
  }

  async function handleSyncListing(mode: 'delta' | 'full') {
    setSyncingListing(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        dbSaved?: boolean;
        counts?: {
          clients: number;
          persons: number;
          organizations: number;
        };
        warnings?: string[];
        error?: string;
      }>('/api/admin/elite3e/listing-sync', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (res.ok) {
        const c = res.counts;
        const summary = c
          ? `Synced 3E Client Listing (${mode}): ${c.clients} clients, ${c.persons} persons, ${c.organizations} orgs.`
          : `Synced 3E Client Listing (${mode}).`;
        const warnSuffix = res.warnings?.length ? ` Warnings: ${res.warnings.join(' · ')}` : '';
        setFeedback({ type: 'ok', msg: `${summary}${warnSuffix}` });
      } else {
        setFeedback({
          type: 'err',
          msg: res.warnings?.join(' · ') || res.error || 'Elite 3E client listing sync failed.',
        });
      }
      await loadAll(false);
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message || 'Elite 3E client listing sync failed.' });
    } finally {
      setSyncingListing(false);
    }
  }

  async function handleScreenBridger() {
    setScreeningBridger(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        checkedCount?: number;
        matchCount?: number;
        newAlertsCount?: number;
        searchNameUsed?: string;
        error?: string;
      }>('/api/lifecycle/bridger/screen-clients', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ scope: bridgerScope, maxClients: bridgerBatchSize }),
      });
      if (res.ok) {
        setFeedback({
          type: 'ok',
          msg: `Bridger screening complete: checked ${res.checkedCount ?? 0} 3E client(s), ${res.matchCount ?? 0} match(es) returned, ${res.newAlertsCount ?? 0} new alert(s) logged.`,
        });
        setBridgerFilter('open');
      } else {
        setFeedback({ type: 'err', msg: res.error || 'Bridger screening failed.' });
      }
      await loadAll(false);
    } catch (e) {
      setFeedback({ type: 'err', msg: (e as Error).message || 'Bridger screening request failed.' });
    } finally {
      setScreeningBridger(false);
    }
  }

  async function handleTriageBridger(id: string, status: 'open' | 'escalated' | 'resolved') {
    await runAction(
      `brg-${id}-${status}`,
      () =>
        apiRequest(`/api/lifecycle/bridger/alerts/${encodeURIComponent(id)}/triage`, data.activeUser.id, {
          method: 'POST',
          body: JSON.stringify({ status, notes: bridgerNotes[id] ?? '' }),
        }),
      `Bridger alert marked ${status}.`
    );
  }

  async function handleThreeEReviewAction(clientIndex: number, action: 'schedule' | 're_accept' | 'restrict' | 'exit') {
    await runAction(
      `3e-rev-${clientIndex}-${action}`,
      () =>
        apiRequest(`/api/lifecycle/three-e-periodic-reviews/${clientIndex}/action`, data.activeUser.id, {
          method: 'POST',
          body: JSON.stringify({ action, notes: threeERevNotes[clientIndex] ?? '' }),
        }),
      `Elite 3E client #${clientIndex} review marked ${action.replace('_', ' ')}.`
    );
  }

  async function handleCloseThreeEMatter() {
    if (selectedThreeEMattIndex === null) return;
    await runAction(
      `close-3e-${selectedThreeEMattIndex}`,
      () =>
        apiRequest(`/api/lifecycle/three-e-matter-closure/${selectedThreeEMattIndex}`, data.activeUser.id, {
          method: 'POST',
          body: JSON.stringify({ billingSettled, legalHold, notes: threeECloseNotes }),
        }),
      'Elite 3E matter closed with 5-year retention anchor recorded.'
    );
    setThreeECloseNotes('');
  }

  const selectedCloseReq = useMemo(
    () => data.requests.find((r) => r.id === closeReqId) ?? null,
    [data.requests, closeReqId]
  );

  const filteredRiskClients = useMemo(() => {
    const rows = overview?.threeEListingRisk?.riskClients ?? [];
    const q = riskClientQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (riskClientFilter === 'pep' && r.pep !== 'Yes') return false;
      if (riskClientFilter !== 'all' && riskClientFilter !== 'pep' && r.expiryStatus !== riskClientFilter) return false;
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.clientNumber.toLowerCase().includes(q) ||
        r.partnerName.toLowerCase().includes(q)
      );
    });
  }, [overview?.threeEListingRisk?.riskClients, riskClientFilter, riskClientQuery]);

  const filteredTpp = useMemo(() => {
    const rows = bi?.thirdPartyPayors ?? [];
    const q = tppQuery.trim().toLowerCase();
    return rows.filter((tp) => {
      if (tppUnpaidOnly && tp.isPaid === true) return false;
      if (!q) return true;
      return [tp.leadClientName, tp.leadClientNumber, tp.payorName, tp.payorClientNumber, tp.invNumber, tp.leadMatterNumber]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [bi?.thirdPartyPayors, tppQuery, tppUnpaidOnly]);

  const filteredDormant = useMemo(() => {
    const rows = [...(bi?.dormantMattersSample ?? [])];
    const q = dormantQuery.trim().toLowerCase();
    const out = rows.filter((m) => {
      if (!q) return true;
      return (
        (m.matterNumber ?? '').toLowerCase().includes(q) ||
        (m.displayName ?? '').toLowerCase().includes(q)
      );
    });
    if (dormantSort === 'inactive') {
      out.sort((a, b) => (b.daysSinceLastWork ?? 999999) - (a.daysSinceLastWork ?? 999999));
    } else {
      out.sort((a, b) => (a.matterNumber ?? '').localeCompare(b.matterNumber ?? ''));
    }
    return out;
  }, [bi?.dormantMattersSample, dormantQuery, dormantSort]);

  const jurisdictionRequests = useMemo(() => {
    if (!selectedJurisdiction) return [];
    return data.requests.filter((r) => r.jurisdiction === selectedJurisdiction);
  }, [data.requests, selectedJurisdiction]);

  const visibleAlerts = useMemo(() => {
    const list = overview?.monitoringAlerts ?? [];
    return alertFilter === 'open' ? list.filter((a) => a.status === 'open') : list;
  }, [overview?.monitoringAlerts, alertFilter]);

  const visibleReviews = useMemo(() => {
    const list = overview?.periodicReviews ?? [];
    if (reviewFilter === 'all') return list;
    return list.filter((r) => r.status === reviewFilter);
  }, [overview?.periodicReviews, reviewFilter]);

  const visibleOcg = useMemo(() => {
    const list = overview?.ocgObligations ?? [];
    if (ocgFilter === 'all') return list;
    return list.filter((o) => o.status === ocgFilter);
  }, [overview?.ocgObligations, ocgFilter]);

  const visibleTests = useMemo(() => {
    const list = suite?.results ?? [];
    if (testFilter === 'passed') return list.filter((t) => t.passed);
    if (testFilter === 'failed') return list.filter((t) => !t.passed);
    return list;
  }, [suite?.results, testFilter]);

  const effectiveReviewSource: 'three_e' | 'intakes' =
    reviewSource ?? ((overview?.threeEPeriodicReviews?.length ?? 0) > 0 ? 'three_e' : 'intakes');

  const effectiveClosureSource: 'three_e' | 'intakes' =
    closureSource ?? ((overview?.threeEMatters?.length ?? 0) > 0 ? 'three_e' : 'intakes');

  const visibleBridgerAlerts = useMemo(() => {
    const list = overview?.bridgerMonitoringAlerts ?? [];
    if (bridgerFilter === 'all') return list;
    return list.filter((a) => a.status === bridgerFilter);
  }, [overview?.bridgerMonitoringAlerts, bridgerFilter]);

  const visibleThreeEReviews = useMemo(() => {
    const rows = overview?.threeEPeriodicReviews ?? [];
    const q = threeERevQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (threeERevFilter === 'flagged' && !(r.pep === 'Yes' || r.expiryStatus === 'expired' || r.expiryStatus === 'this_month' || r.expiryStatus === 'next_month')) {
        return false;
      }
      if (threeERevFilter === 'expired' && r.expiryStatus !== 'expired') return false;
      if (threeERevFilter === 'pep' && r.pep !== 'Yes') return false;
      if (threeERevFilter === 'expiring' && r.expiryStatus !== 'this_month' && r.expiryStatus !== 'next_month') return false;
      if (threeERevFilter === 'no_expiry' && r.expiryStatus !== 'no_expiry') return false;
      if (threeERevFilter === 'valid' && r.expiryStatus !== 'valid') return false;
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.clientNumber.toLowerCase().includes(q) ||
        (r.docNumber ?? '').toLowerCase().includes(q) ||
        r.partnerName.toLowerCase().includes(q)
      );
    });
  }, [overview?.threeEPeriodicReviews, threeERevFilter, threeERevQuery]);

  const filteredThreeEMatters = useMemo(() => {
    const rows = overview?.threeEMatters ?? [];
    const q = threeEMatterQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((m) =>
      [m.matterNumber, m.displayName, m.clientNumber, m.clientName]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [overview?.threeEMatters, threeEMatterQuery]);

  const selectedThreeEMatter = useMemo(
    () => (overview?.threeEMatters ?? []).find((m) => m.mattIndex === selectedThreeEMattIndex) ?? null,
    [overview?.threeEMatters, selectedThreeEMattIndex]
  );

  const flaggedThreeEReviewCount = useMemo(
    () =>
      (overview?.threeEPeriodicReviews ?? []).filter(
        (r) => r.pep === 'Yes' || r.expiryStatus === 'expired' || r.expiryStatus === 'this_month' || r.expiryStatus === 'next_month'
      ).length,
    [overview?.threeEPeriodicReviews]
  );

  const threeEListing = overview?.threeEListingRisk;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Lifecycle, Risk &amp; Tests
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Live AML/KYC risk posture, Elite 3E Preview client/matter/billing intelligence, periodic reviews, matter closure &amp; compliance verification.
            {lastRefreshedAt ? ` · Updated ${formatGstDateTime(lastRefreshedAt)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overview?.canSyncThreeE && (
            <button
              type="button"
              disabled={syncing3E || !overview.threeEPreviewConfigured}
              onClick={() => void handleSync3E()}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5 hover:bg-[#162b47] disabled:opacity-50"
              title={!overview.threeEPreviewConfigured ? 'Configure Elite 3E Preview credentials in server secrets first.' : 'Fetch fresh Matters, Payors, Invoices, Receipts & TimeCards from Elite 3E Preview.'}
            >
              <Database className={`w-3.5 h-3.5 ${syncing3E ? 'animate-spin' : ''}`} />
              <span>{syncing3E ? 'Syncing 3E…' : 'Sync Elite 3E Data'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAll(true)}
            className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded border text-xs ${
            feedback.type === 'err'
              ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
              : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {(
          [
            ['overview', 'Overview & Risk', Activity],
            ['three_e', `3E Matters & Billing${bi ? ` (${bi.counts.matters})` : ''}`, CreditCard],
            ['governance', `Reviews, Alerts & Closure${overview ? ` (${overview.openAlertsCount + overview.periodicReviews.length + flaggedThreeEReviewCount})` : ''}`, Clock],
            ['tests', 'Compliance Tests', ShieldCheck],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap ${
              tab === id
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* KPI Strip (live intake + live 3E) */}
      {overview && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <KpiCard label="High Risk Intakes" value={overview.riskDistribution?.High ?? 0} tone="red" />
          <KpiCard label="Medium / Low Risk" value={`${overview.riskDistribution?.Medium ?? 0} / ${overview.riskDistribution?.Low ?? 0}`} />
          <KpiCard label="Open Alerts" value={overview.openAlertsCount ?? 0} tone={overview.openAlertsCount > 0 ? 'amber' : undefined} />
          <KpiCard label="3E Active Clients" value={threeEListing?.activeClients ?? 0} sub={threeEListing ? `${threeEListing.closedClients} closed` : undefined} />
          <KpiCard
            label="3E Expired Docs / PEP"
            value={`${threeEListing?.expiryBreakdown.expired ?? 0} / ${threeEListing?.pepCount ?? 0}`}
            tone={(threeEListing?.expiryBreakdown.expired ?? 0) > 0 || (threeEListing?.pepCount ?? 0) > 0 ? 'amber' : undefined}
          />
          <KpiCard
            label="3E Dormant Matters"
            value={bi ? bi.counts.dormantMatters : '—'}
            sub={bi ? `${bi.counts.thirdPartyPayorFlags} 3rd-party payor` : biRestricted ? 'Restricted role' : 'Not synced'}
          />
        </div>
      )}

      {/* TAB 1: OVERVIEW & RISK */}
      {tab === 'overview' && overview && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            {/* Interactive Jurisdiction Risk Heatmap */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                  <span>Geographic &amp; Jurisdiction Risk</span>
                </h2>
                {selectedJurisdiction && (
                  <button
                    type="button"
                    onClick={() => setSelectedJurisdiction(null)}
                    className="text-[11px] text-[#1E3A5F] dark:text-sky-400 hover:underline"
                  >
                    Clear filter
                  </button>
                )}
              </div>

              {(overview.jurisdictionHeatmap ?? []).length === 0 ? (
                <div className="py-6 text-center text-slate-500">
                  No active intake requests to chart yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {overview.jurisdictionHeatmap.map((j) => {
                    const pct = j.count > 0 ? Math.round((j.highRisk / j.count) * 100) : 0;
                    const active = selectedJurisdiction === j.jurisdiction;
                    return (
                      <button
                        key={j.jurisdiction}
                        type="button"
                        onClick={() => setSelectedJurisdiction(active ? null : j.jurisdiction)}
                        className={`w-full text-left p-2 rounded border transition-colors space-y-1 ${
                          active
                            ? 'border-[#1E3A5F] bg-sky-50/70 dark:border-sky-500 dark:bg-sky-950/30'
                            : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <div className="flex justify-between">
                          <span className="font-medium">{j.jurisdiction}</span>
                          <span className="font-mono text-slate-500">
                            {j.highRisk}/{j.count} High Risk ({pct}%)
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                          <div
                            className={`h-full ${pct >= 50 ? 'bg-red-600' : 'bg-[#1E3A5F] dark:bg-sky-500'}`}
                            style={{ width: `${Math.max(j.count > 0 ? 6 : 0, pct)}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedJurisdiction && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    Intakes in {selectedJurisdiction} ({jurisdictionRequests.length})
                  </div>
                  <div className="max-h-40 overflow-auto space-y-1">
                    {jurisdictionRequests.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onOpenRequest?.(r.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 flex items-center justify-between gap-2"
                      >
                        <span className="truncate">
                          <span className="font-mono text-[10px] text-slate-500 mr-1.5">{r.referenceNumber}</span>
                          <span className="font-medium">{r.title}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0 font-mono text-[10px] text-slate-500">
                          {r.riskAssessment?.effectiveBand ?? 'Unrated'}
                          <ChevronRight className="w-3 h-3" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Live Elite 3E KYC Expiry & PEP Summary */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                  <span>Elite 3E Client Expiry &amp; PEP Risk</span>
                </h2>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono text-slate-500">
                    {threeEListing?.lastSyncedAt ? `Synced ${formatGstDateTime(threeEListing.lastSyncedAt)}` : 'Not synced'}
                  </span>
                  {overview?.canSyncThreeE && (
                    <button
                      type="button"
                      disabled={syncingListing || !overview.threeEPreviewConfigured}
                      onClick={() => void handleSyncListing(threeEListing?.hasData ? 'delta' : 'full')}
                      className="px-2 py-1 text-[11px] font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-300 rounded flex items-center gap-1 hover:bg-sky-50 dark:hover:bg-sky-950/30 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${syncingListing ? 'animate-spin' : ''}`} />
                      <span>{syncingListing ? 'Syncing…' : threeEListing?.hasData ? 'Sync Delta' : 'Sync Clients'}</span>
                    </button>
                  )}
                  {overview?.canSyncThreeE && threeEListing?.hasData && (
                    <button
                      type="button"
                      disabled={syncingListing || !overview.threeEPreviewConfigured}
                      onClick={() => void handleSyncListing('full')}
                      className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 rounded hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Full
                    </button>
                  )}
                </div>
              </div>

              {!threeEListing?.hasData ? (
                <div className="py-6 text-center text-slate-500 space-y-2">
                  <div>No Elite 3E Client Listing synced yet. Sync Client Listing to populate live Trade License/EID expiry &amp; PEP risk counts.</div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-5 gap-2 text-center">
                    {(
                      [
                        ['Expired', threeEListing.expiryBreakdown.expired, 'expired', 'text-red-600'],
                        ['This Mo', threeEListing.expiryBreakdown.thisMonth, 'this_month', 'text-amber-600'],
                        ['Next Mo', threeEListing.expiryBreakdown.nextMonth, 'next_month', 'text-sky-700 dark:text-sky-400'],
                        ['Valid', threeEListing.expiryBreakdown.valid, 'all', 'text-emerald-700 dark:text-emerald-400'],
                        ['PEP', threeEListing.pepCount, 'pep', 'text-red-700 dark:text-red-400'],
                      ] as const
                    ).map(([label, val, filterKey, cls]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setRiskClientFilter(riskClientFilter === filterKey ? 'all' : filterKey)}
                        className={`p-2 rounded border text-center transition-colors ${
                          riskClientFilter === filterKey && filterKey !== 'all'
                            ? 'border-[#1E3A5F] bg-sky-50/70 dark:border-sky-500 dark:bg-sky-950/30'
                            : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="text-[10px] text-slate-500">{label}</div>
                        <div className={`font-mono font-semibold text-base ${cls}`}>{val}</div>
                      </button>
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Total clients: <strong className="font-mono">{threeEListing.totalClients}</strong> ({threeEListing.activeClients} active, {threeEListing.closedClients} closed) · No expiry date: <strong className="font-mono">{threeEListing.expiryBreakdown.noExpiry}</strong> · Dubai UTC+4 calendar classification.
                  </div>
                  {threeEListing.totalClients > 0 && threeEListing.expiryBreakdown.noExpiry === threeEListing.totalClients && (
                    <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 rounded px-2.5 py-1.5">
                      No expiry dates were populated on the synced 3E records (checked <span className="font-mono">ID_PassportExpDt_ccc</span>, <span className="font-mono">TradeLicCRExpDt_ccc</span>, and standard alternate Person/Organization expiry fields). Click <strong>Full</strong> to re-pull after updating Elite 3E records.
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Interactive 3E Risk Clients Table */}
          {threeEListing?.hasData && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">
                  Flagged Elite 3E Clients (PEP &amp; Expiring Documents)
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={riskClientQuery}
                      onChange={(e) => setRiskClientQuery(e.target.value)}
                      placeholder="Search client, # or partner…"
                      className="pl-8 pr-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-52"
                    />
                  </div>
                  <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                    {(
                      [
                        ['all', 'All'],
                        ['pep', 'PEP'],
                        ['expired', 'Expired'],
                        ['this_month', 'This Mo'],
                        ['next_month', 'Next Mo'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setRiskClientFilter(k)}
                        className={`px-2 py-1 text-[11px] rounded ${
                          riskClientFilter === k
                            ? 'bg-white dark:bg-slate-900 font-semibold text-[#1E3A5F] dark:text-sky-300 shadow-sm'
                            : 'text-slate-500'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredRiskClients.length === 0 ? (
                <div className="py-5 text-center text-slate-500">
                  No flagged Elite 3E clients match the current filter.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded max-h-80">
                  <table className="w-full text-[11px] border-collapse">
                    <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Client #</th>
                        <th className="py-2 px-3">Client Name</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Partner</th>
                        <th className="py-2 px-3">PEP</th>
                        <th className="py-2 px-3">Expiry</th>
                        <th className="py-2 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredRiskClients.map((c) => (
                        <tr key={c.clientIndex} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-1.5 px-3 font-mono text-slate-600 dark:text-slate-300">{c.clientNumber}</td>
                          <td className="py-1.5 px-3 font-medium text-slate-900 dark:text-slate-100">{c.displayName}</td>
                          <td className="py-1.5 px-3 text-slate-500">{c.clientType}</td>
                          <td className="py-1.5 px-3 text-slate-600 dark:text-slate-300">{c.partnerName}</td>
                          <td className={`py-1.5 px-3 font-mono font-semibold ${c.pep === 'Yes' ? 'text-red-600' : 'text-slate-400'}`}>
                            {c.pep}
                          </td>
                          <td className="py-1.5 px-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {c.expiryDate || '—'}
                            {c.daysUntilExpiry !== null && (
                              <span className="ml-1 text-[10px] text-slate-400">
                                ({c.daysUntilExpiry < 0 ? `${Math.abs(c.daysUntilExpiry)}d ago` : `${c.daysUntilExpiry}d`})
                              </span>
                            )}
                          </td>
                          <td className={`py-1.5 px-3 font-medium ${
                            c.expiryStatus === 'expired'
                              ? 'text-red-600'
                              : c.expiryStatus === 'this_month'
                                ? 'text-amber-600'
                                : 'text-slate-600 dark:text-slate-300'
                          }`}>
                            {expiryBadgeLabel(c.expiryStatus)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ELITE 3E MATTERS & BILLING */}
      {tab === 'three_e' && (
        <div className="space-y-5 text-xs">
          {biRestricted ? (
            <div className="p-5 bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900 rounded-lg text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Your active role does not have access to firm-wide Elite 3E billing and matter intelligence.</span>
            </div>
          ) : !bi || !bi.hasData ? (
            <div className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-center space-y-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100">No Elite 3E business intelligence synced yet</div>
              <p className="text-slate-500">
                {overview?.canSyncThreeE
                  ? 'Click "Sync Elite 3E Data" above to fetch live Matters, Payors, Unpaid Invoices, Receipts, and TimeCards from Elite 3E Preview.'
                  : 'Ask an IT Administrator, Compliance MLRO, or General Counsel to run the Elite 3E data sync.'}
              </p>
            </div>
          ) : (
            <>
              {/* 3E Summary Bar */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px]">
                  <span>Matters: <strong className="font-mono">{bi.counts.matters.toLocaleString()}</strong></span>
                  <span>Invoices: <strong className="font-mono">{bi.counts.invoices.toLocaleString()}</strong></span>
                  <span>Reversed excluded: <strong className="font-mono">{bi.counts.reversedExcluded.toLocaleString()}</strong></span>
                  <span>Payors: <strong className="font-mono">{bi.counts.payors.toLocaleString()}</strong></span>
                  <span>Receipts: <strong className="font-mono">{bi.counts.receipts.toLocaleString()}</strong></span>
                  <span>{bi.timecardEntityUsed || 'TimeCard'}: <strong className="font-mono">{bi.counts.timecards.toLocaleString()}</strong></span>
                </div>
                <div className="text-[10px] font-mono text-slate-500">
                  Instance: {bi.instanceId} {bi.lastSyncedAt ? `· Synced ${formatGstDateTime(bi.lastSyncedAt)}` : ''}
                </div>
              </div>

              {/* Unpaid Invoices & Receipts by Currency */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                      <span>Unpaid Balances by Currency (Aging Risk)</span>
                    </h2>
                    {bi.invoiceSource === 'master_ar_billing' && (
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300">
                        Reused from Master 3E Sync (AR/Billing)
                      </span>
                    )}
                  </div>
                  {bi.unpaidByCurrency.length === 0 ? (
                    <div className="py-4 text-slate-500">
                      {bi.counts.invoices === 0
                        ? 'No invoices or AR rows available yet — run Master 3E Sync (or click "Sync Elite 3E Data" above) to load unpaid balances and aging risk.'
                        : 'No unpaid balances across synced records.'}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {bi.unpaidByCurrency.map((u) => (
                        <div
                          key={u.currency}
                          className={`p-3 rounded border ${
                            u.maxAgingDays > 90
                              ? 'border-red-200 bg-red-50/50 dark:border-red-900 dark:bg-red-950/20'
                              : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/50'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{u.currency}</span>
                            <span>{u.invoiceCount} inv</span>
                          </div>
                          <div className="mt-1 font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                            {fmtMoney(u.unpaidAmount, u.currency)}
                          </div>
                          <div className={`mt-0.5 text-[10px] font-mono ${u.maxAgingDays > 90 ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-500'}`}>
                            Max aging: {u.maxAgingDays}d {u.oldestInvDate ? `· oldest ${u.oldestInvDate}` : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                  <h2 className="text-sm font-semibold">Recent Receipts by Currency (RcptMaster)</h2>
                  {bi.receiptsByCurrency.length === 0 ? (
                    <div className="py-4 text-slate-500">No receipt records synced yet.</div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {bi.receiptsByCurrency.map((r) => (
                        <div key={r.currency} className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{r.currency}</span>
                            <span>{r.count} receipt{r.count === 1 ? '' : 's'}</span>
                          </div>
                          <div className="mt-1 font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                            {fmtMoney(r.totalAmt, r.currency)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Third-Party Payor AML Signals */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    <span>Third-Party Payor Flags ({bi.counts.thirdPartyPayorFlags})</span>
                  </h2>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tppUnpaidOnly}
                        onChange={(e) => setTppUnpaidOnly(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      <span>Unpaid only</span>
                    </label>
                    <input
                      value={tppQuery}
                      onChange={(e) => setTppQuery(e.target.value)}
                      placeholder="Search client, payor, inv #…"
                      className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-52"
                    />
                  </div>
                </div>

                {filteredTpp.length === 0 ? (
                  <div className="py-4 text-center text-slate-500">
                    {bi.invoiceSource === 'master_ar_billing'
                      ? 'Master 3E Sync AR/Billing rows do not include Payor (DefPayor) links. Run "Sync Elite 3E Data" above once to add InvMaster + Payor joins for third-party payor flags.'
                      : bi.counts.invoices === 0
                        ? 'No InvMaster invoices synced yet — click "Sync Elite 3E Data" above to evaluate third-party payor flags.'
                        : 'No third-party payor flags match the current filter.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded max-h-72">
                    <table className="w-full text-[11px] border-collapse">
                      <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Invoice</th>
                          <th className="py-2 px-3">Lead Client</th>
                          <th className="py-2 px-3">Payor</th>
                          <th className="py-2 px-3 text-right">Balance</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3">Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredTpp.map((tp) => (
                          <tr key={`${tp.instanceId}-${tp.invIndex}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="py-1.5 px-3 font-mono">{tp.invNumber || `#${tp.invIndex}`}</td>
                            <td className="py-1.5 px-3">
                              <div className="font-medium">{tp.leadClientName || '—'}</div>
                              {tp.leadClientNumber && <div className="font-mono text-[10px] text-slate-500">#{tp.leadClientNumber}</div>}
                            </td>
                            <td className="py-1.5 px-3">
                              <div className="font-medium">{tp.payorName || '—'}</div>
                              {tp.payorClientNumber && <div className="font-mono text-[10px] text-slate-500">#{tp.payorClientNumber}</div>}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono">{fmtMoney(tp.balAmt, tp.currency)}</td>
                            <td className={`py-1.5 px-3 font-mono text-[10px] uppercase ${tp.isPaid ? 'text-emerald-700' : 'text-amber-700'}`}>
                              {tp.isPaid === true ? 'Paid' : tp.isPaid === false ? 'Unpaid' : '—'}
                            </td>
                            <td className="py-1.5 px-3 font-mono text-[10px] text-slate-500">{tp.invDate || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Dormant Matters + Active Fee-Earners */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold flex items-center gap-1.5">
                      <Briefcase className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                      <span>Dormant Matters (&ge;365d Inactive · {bi.counts.dormantMatters})</span>
                    </h2>
                    <div className="flex items-center gap-2">
                      <select
                        value={dormantSort}
                        onChange={(e) => setDormantSort(e.target.value as 'inactive' | 'matter')}
                        className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                      >
                        <option value="inactive">Most Inactive</option>
                        <option value="matter">Matter #</option>
                      </select>
                      <input
                        value={dormantQuery}
                        onChange={(e) => setDormantQuery(e.target.value)}
                        placeholder="Search matter…"
                        className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-32"
                      />
                    </div>
                  </div>
                  {filteredDormant.length === 0 ? (
                    <div className="py-4 text-center text-slate-500">No dormant matters match the current filter.</div>
                  ) : (
                    <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded max-h-72">
                      <table className="w-full text-[11px] border-collapse">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                          <tr>
                            <th className="py-1.5 px-2">Matter</th>
                            <th className="py-1.5 px-2">Last Work</th>
                            <th className="py-1.5 px-2 text-right">Inactive</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {filteredDormant.map((m) => (
                            <tr key={m.mattIndex}>
                              <td className="py-1.5 px-2">
                                <div className="font-mono font-medium">{m.matterNumber || `#${m.mattIndex}`}</div>
                                {m.displayName && <div className="text-[10px] text-slate-500 truncate max-w-[200px]">{m.displayName}</div>}
                              </td>
                              <td className="py-1.5 px-2 font-mono text-[10px] text-slate-500">{m.lastWorkDate || 'No entries'}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-amber-700 dark:text-amber-400">
                                {m.daysSinceLastWork !== null ? `${m.daysSinceLastWork}d` : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                  <h2 className="text-sm font-semibold">
                    Active Fee-Earners ({bi.activeTimekeepersByIndex.length})
                  </h2>
                  {bi.activeTimekeepersByIndex.length === 0 ? (
                    <div className="py-4 text-center text-slate-500">No TimeCard entries synced yet.</div>
                  ) : (
                    <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded max-h-72">
                      <table className="w-full text-[11px] border-collapse">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                          <tr>
                            <th className="py-1.5 px-2">Fee-Earner</th>
                            <th className="py-1.5 px-2 text-right">Matters</th>
                            <th className="py-1.5 px-2 text-right">Hours</th>
                            <th className="py-1.5 px-2">Last Work</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {bi.activeTimekeepersByIndex.slice(0, 30).map((tk) => (
                            <tr key={tk.timekeeperIndex}>
                              <td className="py-1.5 px-2">
                                {tk.displayName ? (
                                  <>
                                    <div className="font-medium text-slate-900 dark:text-slate-100">{tk.displayName}</div>
                                    <div className="font-mono text-[10px] text-slate-500">
                                      #{tk.timekeeperNumber || tk.timekeeperIndex}
                                      {tk.timekeeperNumber && tk.timekeeperNumber !== String(tk.timekeeperIndex) ? ` (Idx ${tk.timekeeperIndex})` : ''}
                                    </div>
                                  </>
                                ) : (
                                  <span className="font-mono">#{tk.timekeeperNumber || tk.timekeeperIndex}</span>
                                )}
                              </td>
                              <td className="py-1.5 px-2 text-right font-mono">{tk.activeMattersCount}</td>
                              <td className="py-1.5 px-2 text-right font-mono">{tk.totalHrs.toLocaleString(undefined, { maximumFractionDigits: 1 })}</td>
                              <td className="py-1.5 px-2 font-mono text-[10px] text-slate-500">{tk.lastWorkDate || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: REVIEWS, ALERTS & CLOSURE */}
      {tab === 'governance' && overview && (
        <div className="space-y-5 text-xs">
          {/* Ongoing Monitoring: Real Bridger SOAP Screening of 3E Clients + Intake Monitoring Alerts */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Ongoing Monitoring Alerts (Bridger &amp; 3E Clients)</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Screen synced Elite 3E Person &amp; Organization clients directly against LexisNexis Bridger ({overview.bridgerEnvironment || 'test'}) and triage every hit. Matches are never auto-cleared.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bridgerScope}
                  onChange={(e) => setBridgerScope(e.target.value as 'risk_only' | 'active')}
                  className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                >
                  <option value="risk_only">Risk / PEP First</option>
                  <option value="active">Active Clients</option>
                </select>
                <select
                  value={bridgerBatchSize}
                  onChange={(e) => setBridgerBatchSize(Number(e.target.value) as 5 | 10 | 20)}
                  className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                >
                  <option value={5}>Batch: 5</option>
                  <option value={10}>Batch: 10</option>
                  <option value={20}>Batch: 20</option>
                </select>
                <button
                  type="button"
                  disabled={
                    screeningBridger ||
                    !overview.canScreenBridger ||
                    !overview.bridgerConfigured ||
                    !threeEListing?.hasData
                  }
                  title={
                    !overview.bridgerConfigured
                      ? 'Configure Bridger SOAP credentials in server environment first.'
                      : !threeEListing?.hasData
                        ? 'Sync Elite 3E Client Listing first.'
                        : !overview.canScreenBridger
                          ? 'Your role cannot initiate Bridger monitoring runs.'
                          : 'Screen selected Elite 3E clients against live Bridger SOAP.'
                  }
                  onClick={() => void handleScreenBridger()}
                  className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium text-[11px] flex items-center gap-1.5 hover:bg-[#162b47] disabled:opacity-50"
                >
                  <ShieldCheck className={`w-3.5 h-3.5 ${screeningBridger ? 'animate-pulse' : ''}`} />
                  <span>{screeningBridger ? 'Checking Bridger…' : 'Check Against Bridger'}</span>
                </button>
              </div>
            </div>

            {!overview.bridgerConfigured && (
              <div className="px-3 py-2 rounded border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300 text-[11px]">
                Bridger SOAP screening is not configured in this environment ({overview.bridgerEnvironment || 'test'}). Configure Bridger credentials under Integrations / server secrets to run live monitoring checks.
              </div>
            )}

            {/* Bridger 3E Client Alerts List */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Bridger 3E Client Alerts ({overview.bridgerMonitoringAlerts?.length ?? 0})
                </div>
                <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                  {(['open', 'escalated', 'resolved', 'all'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBridgerFilter(k)}
                      className={`px-2 py-0.5 text-[10px] rounded capitalize ${
                        bridgerFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </div>

              {visibleBridgerAlerts.length === 0 ? (
                <div className="py-4 text-center text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded">
                  {bridgerFilter === 'open'
                    ? 'No open Bridger alerts. Click "Check Against Bridger" to screen 3E clients.'
                    : `No Bridger alerts with status "${bridgerFilter}".`}
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded max-h-80 overflow-auto">
                  {visibleBridgerAlerts.map((a) => (
                    <div key={a.id} className="p-3 space-y-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium flex flex-wrap items-center gap-1.5">
                            <span
                              className={`font-mono uppercase text-[10px] px-1.5 py-0.5 rounded border ${
                                a.status === 'escalated'
                                  ? 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                                  : a.status === 'resolved'
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                                    : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                              }`}
                            >
                              {a.status}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">#{a.clientNumber}</span>
                            <span>{a.displayName}</span>
                            <span className="text-[10px] text-slate-400">({a.clientType})</span>
                          </div>
                          <div className="text-[11px] text-slate-700 dark:text-slate-200">
                            Matched: <strong>{a.matchedName}</strong> · Score: <strong className="font-mono">{a.matchScore}</strong> · List: <span className="font-mono text-[10px]">{a.listSource || a.listName || 'Bridger'}</span>
                          </div>
                          {a.reasonListed && <div className="text-[11px] text-slate-500">{a.reasonListed}</div>}
                          <div className="text-[10px] font-mono text-slate-400">
                            Screened {formatGstDateTime(a.screenedAt)}
                            {a.triagedBy ? ` · Triaged by ${a.triagedBy}` : ''}
                            {a.notes ? ` · Note: ${a.notes}` : ''}
                          </div>
                        </div>

                        {overview.canTriageAlerts && (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <input
                              value={bridgerNotes[a.id] ?? ''}
                              onChange={(e) => setBridgerNotes((prev) => ({ ...prev, [a.id]: e.target.value }))}
                              placeholder="Triage note"
                              className="px-2 py-1 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-36"
                            />
                            {a.status !== 'escalated' && (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void handleTriageBridger(a.id, 'escalated')}
                                className="px-2 py-1 border border-red-300 text-red-700 dark:text-red-300 rounded text-[11px] hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                              >
                                Escalate
                              </button>
                            )}
                            {a.status !== 'resolved' ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void handleTriageBridger(a.id, 'resolved')}
                                className="px-2 py-1 border border-emerald-400 text-emerald-800 dark:text-emerald-300 rounded text-[11px] hover:bg-emerald-50 dark:hover:bg-emerald-950/30 disabled:opacity-50"
                              >
                                Resolve
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void handleTriageBridger(a.id, 'open')}
                                className="px-2 py-1 border border-slate-300 dark:border-slate-700 rounded text-[11px] hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                              >
                                Reopen
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Intake Monitoring Alerts (shown when present or alongside Bridger) */}
            {(overview.monitoringAlerts?.length ?? 0) > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    Intake Monitoring Alerts ({overview.monitoringAlerts?.length ?? 0})
                  </div>
                  <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                    {(['open', 'all'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setAlertFilter(k)}
                        className={`px-2 py-0.5 text-[10px] rounded capitalize ${
                          alertFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>
                {visibleAlerts.length === 0 ? (
                  <div className="py-3 text-center text-slate-500">
                    {alertFilter === 'open' ? 'No open intake monitoring alerts.' : 'No intake monitoring alerts recorded.'}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-56 overflow-auto">
                    {visibleAlerts.map((a) => (
                      <div key={a.id} className="py-2 flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium flex flex-wrap items-center gap-1.5">
                            <span
                              className={`font-mono uppercase text-[10px] px-1.5 py-0.5 rounded border ${
                                a.severity === 'high'
                                  ? 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                                  : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                              }`}
                            >
                              {a.severity}
                            </span>
                            <span>{a.clientName}</span>
                            {a.matterNumber && <span className="font-mono text-[10px] text-slate-500">#{a.matterNumber}</span>}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">{a.description}</div>
                          <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                            Due {a.dueDate} · Status: {a.status}
                          </div>
                        </div>
                        {a.status === 'open' && overview.canTriageAlerts && (
                          <div className="flex gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(
                                  `alt-res-${a.id}`,
                                  () =>
                                    apiRequest(`/api/monitoring/alerts/${a.id}/triage`, data.activeUser.id, {
                                      method: 'POST',
                                      body: JSON.stringify({ action: 'resolve' }),
                                    }),
                                  `Alert ${a.id} marked resolved.`
                                )
                              }
                              className="px-2 py-1 border border-slate-300 dark:border-slate-700 rounded text-[11px] hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              Resolve
                            </button>
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(
                                  `alt-reopen-${a.id}`,
                                  () =>
                                    apiRequest(`/api/monitoring/alerts/${a.id}/triage`, data.activeUser.id, {
                                      method: 'POST',
                                      body: JSON.stringify({ action: 'reopen' }),
                                    }),
                                  `Alert ${a.id} reopened to KYC Review.`
                                )
                              }
                              className="px-2 py-1 border border-amber-400 text-amber-800 dark:text-amber-300 rounded text-[11px] hover:bg-amber-50 dark:hover:bg-amber-950/30"
                            >
                              Reopen KYC
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Periodic KYC Reviews (3E Clients / Entities + Intake Requests) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-sm font-semibold">Periodic KYC Reviews (12m / 24m / 36m)</h2>
                <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                  <button
                    type="button"
                    onClick={() => setReviewSource('three_e')}
                    className={`px-2.5 py-0.5 text-[11px] rounded ${
                      effectiveReviewSource === 'three_e' ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    3E Clients / Entities ({overview.threeEPeriodicReviews?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewSource('intakes')}
                    className={`px-2.5 py-0.5 text-[11px] rounded ${
                      effectiveReviewSource === 'intakes' ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    Intake Requests ({overview.periodicReviews.length})
                  </button>
                </div>
              </div>

              {effectiveReviewSource === 'intakes' && (
                <div className="flex items-center gap-2">
                  <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                    {(['all', 'scheduled', 'completed'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setReviewFilter(k)}
                        className={`px-2 py-0.5 text-[10px] rounded capitalize ${
                          reviewFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                  {overview.canManageReviews && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction(
                          'schedule-reviews',
                          () =>
                            apiRequest('/api/lifecycle/periodic-reviews/schedule', data.activeUser.id, {
                              method: 'POST',
                              body: JSON.stringify({ highMonths: 12, mediumMonths: 24, lowMonths: 36 }),
                            }),
                          'Periodic KYC reviews scheduled based on current risk ratings.'
                        )
                      }
                      className="px-2.5 py-1 bg-[#1E3A5F] text-white rounded font-medium text-[11px] disabled:opacity-50"
                    >
                      Auto-Schedule
                    </button>
                  )}
                </div>
              )}
            </div>

            {effectiveReviewSource === 'three_e' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={threeERevQuery}
                      onChange={(e) => setThreeERevQuery(e.target.value)}
                      placeholder="Search client #, name, doc #, partner…"
                      className="pl-8 pr-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 w-64 text-[11px]"
                    />
                  </div>
                  <div className="inline-flex flex-wrap p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                    {(
                      [
                        ['flagged', 'Flagged'],
                        ['expired', 'Expired'],
                        ['pep', 'PEP'],
                        ['expiring', 'Expiring'],
                        ['no_expiry', 'No Expiry'],
                        ['valid', 'Valid'],
                        ['all', 'All'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setThreeERevFilter(k)}
                        className={`px-2 py-0.5 text-[10px] rounded ${
                          threeERevFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {visibleThreeEReviews.length === 0 ? (
                  <div className="py-6 text-slate-500 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded">
                    {(overview.threeEPeriodicReviews?.length ?? 0) === 0
                      ? 'No Elite 3E client/entity records synced yet. Sync Client Listing from Overview & Risk.'
                      : 'No 3E clients match the current filter.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded max-h-96">
                    <table className="w-full text-[11px] border-collapse">
                      <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Client / Entity</th>
                          <th className="py-2 px-3">Document &amp; Expiry</th>
                          <th className="py-2 px-3">KYC Flag &amp; Cadence</th>
                          <th className="py-2 px-3">Review Status</th>
                          <th className="py-2 px-3">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {visibleThreeEReviews.map((r) => (
                          <tr key={r.clientIndex} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 align-top">
                            <td className="py-2 px-3">
                              <div className="font-medium text-slate-900 dark:text-slate-100">{r.displayName}</div>
                              <div className="text-[10px] font-mono text-slate-500">
                                #{r.clientNumber} · {r.clientType}
                                {r.pep === 'Yes' && <span className="ml-1.5 text-red-600 font-semibold">PEP</span>}
                              </div>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <div className="text-slate-700 dark:text-slate-200">{r.docType}</div>
                              <div className="font-mono text-[10px] text-slate-500">
                                {r.docNumber ? `${r.docNumber} · ` : ''}
                                {r.expiryDate || 'No expiry date'}
                                {r.daysUntilExpiry !== null && (
                                  <span className="ml-1">
                                    ({r.daysUntilExpiry < 0 ? `${Math.abs(r.daysUntilExpiry)}d ago` : `${r.daysUntilExpiry}d`})
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                                  r.expiryStatus === 'expired' || r.pep === 'Yes'
                                    ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
                                    : r.expiryStatus === 'this_month' || r.expiryStatus === 'next_month'
                                      ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300'
                                      : r.expiryStatus === 'valid'
                                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
                                        : 'border-slate-300 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                {r.kycFlag}
                              </span>
                              <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                                Cadence: {r.recommendedCadenceMonths}m
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-mono uppercase text-[10px] font-semibold text-slate-700 dark:text-slate-200">
                                {r.outcome ? r.outcome.replace('_', ' ') : r.reviewStatus}
                              </div>
                              {r.reviewedBy && (
                                <div className="text-[10px] text-slate-500">
                                  {r.reviewedBy}
                                </div>
                              )}
                              {r.notes && <div className="text-[10px] text-slate-500 max-w-[160px] truncate">{r.notes}</div>}
                            </td>
                            <td className="py-2 px-3">
                              {overview.canManageReviews ? (
                                <div className="flex flex-col gap-1 min-w-[200px]">
                                  <input
                                    value={threeERevNotes[r.clientIndex] ?? ''}
                                    onChange={(e) => setThreeERevNotes((prev) => ({ ...prev, [r.clientIndex]: e.target.value }))}
                                    placeholder="Optional note"
                                    className="px-2 py-0.5 text-[10px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                                  />
                                  <div className="flex flex-wrap gap-1">
                                    {(
                                      [
                                        ['schedule', 'Schedule'],
                                        ['re_accept', 'Re-accept'],
                                        ['restrict', 'Restrict'],
                                        ['exit', 'Exit'],
                                      ] as const
                                    ).map(([act, lbl]) => (
                                      <button
                                        key={act}
                                        type="button"
                                        disabled={busy !== null}
                                        onClick={() => void handleThreeEReviewAction(r.clientIndex, act)}
                                        className="px-1.5 py-0.5 text-[10px] border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                                      >
                                        {lbl}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-400">View only</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-72 overflow-auto">
                {visibleReviews.length === 0 ? (
                  <div className="py-6 text-slate-500 text-center">No periodic reviews match this filter.</div>
                ) : (
                  visibleReviews.map((pr) => (
                    <div key={pr.id} className="py-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <button
                            type="button"
                            onClick={() => onOpenRequest?.(pr.requestId)}
                            className="font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline text-left"
                          >
                            {pr.referenceNumber} · {pr.clientName}
                          </button>
                          <div className="text-[11px] text-slate-500">
                            {pr.riskBand} ({pr.cadenceMonths}m) · Due {pr.nextDueDate}
                          </div>
                        </div>
                        {pr.status === 'completed' && (
                          <span className="font-mono uppercase text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                            {pr.outcome?.replace('_', ' ')}
                          </span>
                        )}
                      </div>
                      {pr.status !== 'completed' && overview.canManageReviews && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            value={reviewNotes[pr.id] ?? ''}
                            onChange={(e) => setReviewNotes((prev) => ({ ...prev, [pr.id]: e.target.value }))}
                            placeholder="Optional decision note"
                            className="px-2 py-0.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 flex-1 min-w-[140px]"
                          />
                          {(['re_accept', 'restrict', 'exit'] as const).map((out) => (
                            <button
                              key={out}
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(
                                  `rev-${pr.id}-${out}`,
                                  () =>
                                    apiRequest(`/api/lifecycle/periodic-reviews/${pr.id}/complete`, data.activeUser.id, {
                                      method: 'POST',
                                      body: JSON.stringify({ outcome: out, notes: reviewNotes[pr.id] ?? '' }),
                                    }),
                                  `Review ${pr.referenceNumber} marked ${out.replace('_', ' ')}.`
                                )
                              }
                              className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded text-[11px] hover:bg-slate-50 dark:hover:bg-slate-800"
                            >
                              {out.replace('_', ' ')}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* OCG Obligations */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Client Terms / OCG Obligations</h2>
                <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                  {(['all', 'active', 'renewed'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setOcgFilter(k)}
                      className={`px-2 py-0.5 text-[10px] rounded capitalize ${
                        ocgFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-72 overflow-auto">
                {visibleOcg.length === 0 ? (
                  <div className="py-6 text-slate-500 text-center">No OCG obligations match this filter.</div>
                ) : (
                  visibleOcg.map((o) => (
                    <div key={o.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => onOpenRequest?.(o.requestId)}
                          className="font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline text-left"
                        >
                          {o.referenceNumber} — {o.obligation}
                        </button>
                        <div className="text-[11px] text-slate-500">Due {o.dueDate} · Status: {o.status}</div>
                      </div>
                      {o.status !== 'completed' && o.status !== 'renewed' && overview.canManageOcg && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void runAction(
                              `ocg-${o.id}`,
                              () =>
                                apiRequest(`/api/lifecycle/ocg/${o.id}/status`, data.activeUser.id, {
                                  method: 'POST',
                                  body: JSON.stringify({ status: 'renewed' }),
                                }),
                              `OCG obligation ${o.id} marked renewed.`
                            )
                          }
                          className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded text-[11px] hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Mark Renewed
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Matter Closure & 5-Year Retention Anchor (3E Matters + Intake Matters) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Matter Closure &amp; 5-Year Retention Anchor</h2>
                <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                  <button
                    type="button"
                    onClick={() => setClosureSource('three_e')}
                    className={`px-2 py-0.5 text-[10px] rounded ${
                      effectiveClosureSource === 'three_e' ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    3E Matters ({overview.threeEMatters?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setClosureSource('intakes')}
                    className={`px-2 py-0.5 text-[10px] rounded ${
                      effectiveClosureSource === 'intakes' ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    Intake Matters ({data.requests.length})
                  </button>
                </div>
              </div>

              {effectiveClosureSource === 'three_e' ? (
                (overview.threeEMatters?.length ?? 0) === 0 ? (
                  <div className="py-4 text-slate-500">
                    No Elite 3E matters synced yet. Click <strong>Sync Elite 3E Data</strong> above to load matters for closure.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={threeEMatterQuery}
                        onChange={(e) => setThreeEMatterQuery(e.target.value)}
                        placeholder="Filter 3E matters by #, name or client…"
                        className="pl-8 pr-2.5 py-1 w-full border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 text-[11px]"
                      />
                    </div>

                    <select
                      value={selectedThreeEMattIndex ?? ''}
                      onChange={(e) => setSelectedThreeEMattIndex(e.target.value ? Number(e.target.value) : null)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 text-[11px]"
                    >
                      {filteredThreeEMatters.map((m) => (
                        <option key={m.mattIndex} value={m.mattIndex}>
                          {m.matterNumber || `#${m.mattIndex}`} — {m.displayName || 'Untitled matter'}
                          {m.clientNumber ? ` (Client #${m.clientNumber})` : ''}
                          {m.isDormant ? ' [Dormant]' : ''}
                          {m.closedAt ? ' [Closed]' : ''}
                        </option>
                      ))}
                    </select>

                    {selectedThreeEMatter && (
                      <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">
                          <span className="font-mono">{selectedThreeEMatter.matterNumber || `#${selectedThreeEMatter.mattIndex}`}</span>
                          <span>{selectedThreeEMatter.displayName}</span>
                          {selectedThreeEMatter.isDormant && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                              Dormant
                            </span>
                          )}
                          {selectedThreeEMatter.closedAt && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                              Closed {selectedThreeEMatter.retentionAnchorDate}
                            </span>
                          )}
                          {selectedThreeEMatter.legalHold && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-red-300 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300">
                              Legal Hold
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Last work: {selectedThreeEMatter.lastWorkDate || 'No TimeCards'}
                          {selectedThreeEMatter.daysSinceLastWork !== null ? ` (${selectedThreeEMatter.daysSinceLastWork}d ago)` : ''}
                          {selectedThreeEMatter.clientName ? ` · Client: ${selectedThreeEMatter.clientName}` : ''}
                        </div>
                      </div>
                    )}

                    {selectedThreeEMatter?.clientNumber && (
                      <Elite3EClientIntelStrip
                        activeUserId={data.activeUser.id}
                        clientNumber={selectedThreeEMatter.clientNumber}
                        compact
                      />
                    )}

                    <input
                      value={threeECloseNotes}
                      onChange={(e) => setThreeECloseNotes(e.target.value)}
                      placeholder="Optional closure note (e.g. final bill settled, archive ref)"
                      className="w-full px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950 text-[11px]"
                    />

                    <div className="flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={billingSettled}
                          onChange={(e) => setBillingSettled(e.target.checked)}
                          className="accent-[#1E3A5F]"
                        />
                        <span>Finance confirmed billing &amp; client money settled</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={legalHold}
                          onChange={(e) => setLegalHold(e.target.checked)}
                          className="accent-[#1E3A5F]"
                        />
                        <span>Apply Legal Hold (pause retention destruction)</span>
                      </label>
                    </div>

                    <button
                      type="button"
                      disabled={busy !== null || selectedThreeEMattIndex === null || !billingSettled || !overview.canCloseMatter}
                      onClick={() => void handleCloseThreeEMatter()}
                      className="px-3.5 py-1.5 bg-slate-900 dark:bg-sky-700 text-white rounded font-medium disabled:opacity-50"
                    >
                      Close 3E Matter &amp; Start 5-Yr Retention
                    </button>
                  </div>
                )
              ) : data.requests.length === 0 ? (
                <div className="py-4 text-slate-500">No intake requests available to close.</div>
              ) : (
                <>
                  <select
                    value={closeReqId}
                    onChange={(e) => setCloseReqId(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-950"
                  >
                    {data.requests.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.referenceNumber} — {r.title}
                        {r.threeEMatterNumber ? ` (3E #${r.threeEMatterNumber})` : ''}
                      </option>
                    ))}
                  </select>

                  {selectedCloseReq?.threeEClientNumber && (
                    <Elite3EClientIntelStrip
                      activeUserId={data.activeUser.id}
                      clientNumber={selectedCloseReq.threeEClientNumber}
                      compact
                    />
                  )}

                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={billingSettled}
                        onChange={(e) => setBillingSettled(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      <span>Finance confirmed billing &amp; client money settled</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={legalHold}
                        onChange={(e) => setLegalHold(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      <span>Apply Legal Hold (pause retention destruction)</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={busy !== null || !closeReqId || !billingSettled || !overview.canCloseMatter}
                    onClick={() =>
                      void runAction(
                        'close-matter',
                        () =>
                          apiRequest(`/api/lifecycle/matter-closure/${closeReqId}`, data.activeUser.id, {
                            method: 'POST',
                            body: JSON.stringify({ billingSettled, legalHold }),
                          }),
                        'Matter closed cleanly with 5-year retention anchor recorded.'
                      )
                    }
                    className="px-3.5 py-1.5 bg-slate-900 dark:bg-sky-700 text-white rounded font-medium disabled:opacity-50"
                  >
                    Close Matter &amp; Start Retention Clock
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: COMPLIANCE VERIFICATION TESTS */}
      {tab === 'tests' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                <span>Compliance Verification Suite (6 Live Checks)</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Checks Ethical Wall Isolation, Segregation of Duties, Bridger Fail-Closed Policy, Live Elite 3E Readiness &amp; Idempotency, Audit Tamper Detection, and Live Conflicts Recall.
              </p>
            </div>
            <button
              type="button"
              disabled={busy !== null || overview?.canRunTests === false}
              onClick={() =>
                void runAction(
                  'run-tests',
                  async () => {
                    const res = await apiRequest<NonNullable<typeof suite>>(
                      '/api/compliance/acceptance-tests/run',
                      data.activeUser.id,
                      { method: 'POST' }
                    );
                    setSuite(res);
                  },
                  'Compliance verification suite completed.'
                )
              }
              className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center gap-1.5 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busy === 'run-tests' ? 'Running…' : 'Run All 6 Checks'}</span>
            </button>
          </div>

          {!suite ? (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded">
              Click <strong>Run All 6 Checks</strong> to execute live compliance &amp; Elite 3E readiness checks against the current environment.
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className={`px-3 py-2 rounded border font-semibold ${
                    suite.allPassed
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
                      : 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200'
                  }`}
                >
                  {suite.passedCount}/{suite.totalCount} Checks Passed · Executed {formatGstDateTime(suite.executedAt)}
                </div>
                <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded">
                  {(['all', 'passed', 'failed'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setTestFilter(k)}
                      className={`px-2.5 py-1 text-[11px] rounded capitalize ${
                        testFilter === k ? 'bg-white dark:bg-slate-900 font-semibold shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      {k === 'failed' ? 'Needs Attention' : k}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {visibleTests.map((t) => (
                  <div
                    key={t.id}
                    className={`p-3 rounded border ${
                      t.passed
                        ? 'border-emerald-200 dark:border-emerald-900'
                        : 'border-red-300 dark:border-red-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold">
                      <span className="flex items-center gap-1.5">
                        {t.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                        )}
                        <span>{t.id}: {t.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">{t.durationMs}ms</span>
                    </div>
                    <div className="mt-1 text-slate-700 dark:text-slate-200">{t.summary}</div>
                    <div className="mt-1 text-[11px] text-slate-500">{t.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone?: 'red' | 'amber';
}) {
  const valClass =
    tone === 'red'
      ? 'text-red-600 dark:text-red-400'
      : tone === 'amber'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-900 dark:text-slate-100';
  return (
    <div className="p-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{label}</div>
      <div className={`mt-1 text-xl font-mono font-semibold ${valClass}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-slate-500 truncate">{sub}</div>}
    </div>
  );
}
