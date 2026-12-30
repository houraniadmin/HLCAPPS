import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  Database,
  ExternalLink,
  FolderOpen,
  GitMerge,
  Info,
  Network,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, BootstrapPayload, formatAed, formatGstDateTime } from '../lib/api';
import type { UnifiedThreeEOverview, UnifiedThreeESyncStage } from '../lib/unifiedThreeESync';
import { isReadOnlyAuditorOnly, userHasAnyRole } from '../lib/roles';
import type {
  PartyClientType,
  PartyRecord,
  PartyRelationship,
  PartyRelationshipRole,
  VerificationSource,
} from '../types/domain';

interface PartiesDirectoryModuleProps {
  data: BootstrapPayload;
  onRefresh: () => void;
  onFeedback: (msg: string) => void;
}

type ModuleView = 'directory' | 'tree' | 'dedup' | 'sync3e';

const CLIENT_TYPE_LABELS: Record<PartyClientType, string> = {
  individual: 'Individual',
  listed: 'Listed Entity',
  government: 'Government / Sovereign',
  private_company: 'Private Company',
  trust_foundation_layered: 'Trust / Foundation / Layered',
};

const SOURCE_LABELS: Record<VerificationSource, string> = {
  DED: 'Dubai DED / DET',
  DIFC: 'DIFC Registrar',
  ADGM: 'ADGM Registration Authority',
  MOJ: 'UAE Ministry of Justice',
  Moody_Diligencia_Placeholder: "Moody's / Diligencia (Placeholder)",
  Intake_Form: 'Intake Self-Declaration',
  Elite_3E: 'Elite 3E Master',
};

function normalizeArabicClient(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
    .toLowerCase();
}

const AR_LATIN_MAP: Record<string, string> = {
  ا: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'dh',
  ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a',
  غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w', ي: 'y',
};

function toPhoneticClient(text: string): string {
  const norm = normalizeArabicClient(text);
  let out = '';
  for (const ch of norm) {
    if (AR_LATIN_MAP[ch]) out += AR_LATIN_MAP[ch];
    else if (/[a-z0-9\s]/.test(ch)) out += ch;
    else out += ' ';
  }
  return out
    .replace(/ou|oo|u+/g, 'u')
    .replace(/ee|ie|i+/g, 'i')
    .replace(/aa|a+/g, 'a')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/\s+/g, ' ')
    .trim();
}

function partyMatchesQuery(party: PartyRecord, rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (!q) return true;
  const qLower = q.toLowerCase();
  const qAr = normalizeArabicClient(q);
  const qPhon = toPhoneticClient(q);

  const haystack = [
    party.nameEn,
    party.nameAr ?? '',
    ...party.aliases,
    ...party.formerNames,
    ...(party.tradingNames ?? []),
    ...(party.transliterationVariants ?? []),
    party.threeEPartyId ?? '',
    party.identifiers.emiratesId ?? '',
    party.identifiers.passportNumber ?? '',
    party.identifiers.tradeLicense ?? '',
    party.identifiers.tradeLicenseOrPassport ?? '',
    party.identifiers.lei ?? '',
    party.identifiers.duns ?? '',
    party.country,
  ].filter(Boolean);

  return haystack.some((field) => {
    if (field.toLowerCase().includes(qLower)) return true;
    if (normalizeArabicClient(field).includes(qAr)) return true;
    const fPhon = toPhoneticClient(field);
    if (qPhon.length >= 3 && fPhon.includes(qPhon)) return true;
    return false;
  });
}

export function PartiesDirectoryModule({ data, onRefresh, onFeedback }: PartiesDirectoryModuleProps) {
  const showArabicFields = Boolean(data.complianceSettings.showArabicFields);
  const [view, setView] = useState<ModuleView>('directory');
  const [searchQuery, setSearchQuery] = useState('');
  const [clientTypeFilter, setClientTypeFilter] = useState<'all' | PartyClientType>('all');
  const [showNewForm, setShowNewForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeParties = useMemo(() => data.parties.filter((p) => !p.isMerged), [data.parties]);
  const [selectedPartyId, setSelectedPartyId] = useState<string>(activeParties[0]?.id ?? 'pty-001');
  const [showHistoricalLinks, setShowHistoricalLinks] = useState(false);

  // New Party Form state
  const [npNameEn, setNpNameEn] = useState('');
  const [npNameAr, setNpNameAr] = useState('');
  const [npClientType, setNpClientType] = useState<PartyClientType>('private_company');
  const [npCountry, setNpCountry] = useState('UAE (Onshore)');
  const [npNationality, setNpNationality] = useState('UAE');
  const [npIndustry, setNpIndustry] = useState('Commercial & Trading');
  const [npAliases, setNpAliases] = useState('');
  const [npFormerNames, setNpFormerNames] = useState('');
  const [npTradingNames, setNpTradingNames] = useState('');
  const [npTranslit, setNpTranslit] = useState('');
  const [npTradeLicense, setNpTradeLicense] = useState('');
  const [npEmiratesId, setNpEmiratesId] = useState('');
  const [npPassport, setNpPassport] = useState('');
  const [npLei, setNpLei] = useState('');
  const [npDuns, setNpDuns] = useState('');
  const [npIssuingJurisdiction, setNpIssuingJurisdiction] = useState('Dubai DET (DED)');

  // Add Relationship Form state
  const [relNameEn, setRelNameEn] = useState('');
  const [relNameAr, setRelNameAr] = useState('');
  const [relRole, setRelRole] = useState<PartyRelationshipRole>('beneficial_owner');
  const [relPct, setRelPct] = useState('30');
  const [relJurisdiction, setRelJurisdiction] = useState('UAE');
  const [relSource, setRelSource] = useState<VerificationSource>('DED');
  const [relStatus, setRelStatus] = useState<'verified' | 'unverified' | 'gap'>('verified');

  // 3E Sync state
  const [threeETab, setThreeETab] = useState<'clients' | 'matters' | 'parties' | 'timekeepers' | 'offices' | 'ar'>('clients');
  const [threeESearch, setThreeESearch] = useState('');
  const [threeEPage, setThreeEPage] = useState(1);
  const THREE_E_PAGE_SIZE = 100;
  const [expandedSyncRunId, setExpandedSyncRunId] = useState<string | null>(null);
  const [syncJobState, setSyncJobState] = useState<{
    running: boolean;
    stage?: UnifiedThreeESyncStage;
    syncType?: 'full' | 'delta' | null;
    startedAt?: string | null;
    correlationId?: string | null;
  } | null>(null);
  const [unifiedOverview, setUnifiedOverview] = useState<UnifiedThreeEOverview | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const onFeedbackRef = useRef(onFeedback);
  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onFeedbackRef.current = onFeedback;
    onRefreshRef.current = onRefresh;
  }, [onFeedback, onRefresh]);
  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const filteredParties = useMemo(() => {
    return activeParties.filter((p) => {
      if (clientTypeFilter !== 'all' && (p.clientType ?? 'private_company') !== clientTypeFilter) {
        return false;
      }
      return partyMatchesQuery(p, searchQuery);
    });
  }, [activeParties, clientTypeFilter, searchQuery]);

  const selectedParty = useMemo(
    () => activeParties.find((p) => p.id === selectedPartyId) ?? filteredParties[0] ?? activeParties[0],
    [activeParties, filteredParties, selectedPartyId]
  );

  const partyRelationshipsForSelected = useMemo(() => {
    if (!selectedParty) return [];
    return data.partyRelationships.filter(
      (r) => r.subjectPartyId === selectedParty.id && (showHistoricalLinks || !r.isHistorical)
    );
  }, [data.partyRelationships, selectedParty, showHistoricalLinks]);

  // Expand second-tier child/parent links from linked party records for multi-layer tree view
  const secondTierMap = useMemo(() => {
    const map = new Map<string, PartyRelationship[]>();
    for (const rel of partyRelationshipsForSelected) {
      if (rel.relatedPartyId) {
        const subRels = data.partyRelationships.filter(
          (sr) => sr.subjectPartyId === rel.relatedPartyId && !sr.isHistorical
        );
        if (subRels.length > 0) {
          map.set(rel.relatedPartyId, subRels);
        }
      }
    }
    return map;
  }, [data.partyRelationships, partyRelationshipsForSelected]);

  const unverifiedGapsCount = useMemo(() => {
    return partyRelationshipsForSelected.filter((r) => !r.isHistorical && r.verificationStatus !== 'verified').length;
  }, [partyRelationshipsForSelected]);

  const linkedMattersForSelected = useMemo(() => {
    if (!selectedParty) return [];
    return data.requests
      .filter((req) => req.parties.some((lp) => lp.partyId === selectedParty.id))
      .map((req) => ({
        request: req,
        roles: req.parties.filter((lp) => lp.partyId === selectedParty.id).map((lp) => lp.relationship),
      }));
  }, [data.requests, selectedParty]);

  const pendingDedup = useMemo(
    () => data.dedupCandidates.filter((c) => c.status === 'pending'),
    [data.dedupCandidates]
  );

  async function handleCreateParty() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const created = await apiRequest<PartyRecord>('/api/parties', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          nameEn: npNameEn,
          nameAr: npNameAr,
          clientType: npClientType,
          country: npCountry,
          nationalityOrIncorporation: npNationality,
          industry: npIndustry,
          aliases: npAliases.split(',').map((s) => s.trim()).filter(Boolean),
          formerNames: npFormerNames.split(',').map((s) => s.trim()).filter(Boolean),
          tradingNames: npTradingNames.split(',').map((s) => s.trim()).filter(Boolean),
          transliterationVariants: npTranslit.split(',').map((s) => s.trim()).filter(Boolean),
          tradeLicense: npTradeLicense,
          emiratesId: npEmiratesId,
          passportNumber: npPassport,
          lei: npLei,
          duns: npDuns,
          issuingJurisdiction: npIssuingJurisdiction,
        }),
      });
      setSelectedPartyId(created.id);
      setShowNewForm(false);
      setNpNameEn('');
      setNpNameAr('');
      setNpAliases('');
      setNpFormerNames('');
      setNpTradingNames('');
      setNpTranslit('');
      setNpTradeLicense('');
      setNpEmiratesId('');
      setNpPassport('');
      setNpLei('');
      setNpDuns('');
      onFeedback(`Canonical party "${created.nameEn}" saved and logged to immutable audit trail.`);
      onRefresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddRelationship() {
    if (!selectedParty) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/parties/${selectedParty.id}/relationships`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          relatedNameEn: relNameEn,
          relatedNameAr: relNameAr,
          relationshipRole: relRole,
          ownershipPct: relPct ? Number(relPct) : undefined,
          nationalityOrJurisdiction: relJurisdiction,
          verificationSource: relSource,
          verificationStatus: relStatus,
          supersedeExisting: true,
        }),
      });
      setRelNameEn('');
      setRelNameAr('');
      onFeedback(`Ownership / corporate link added to ${selectedParty.nameEn} with historical version tracking.`);
      onRefresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyRelationship(relId: string, verificationStatus: 'verified' | 'gap') {
    if (!selectedParty) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/parties/${selectedParty.id}/relationships/${relId}/verify`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ verificationStatus }),
      });
      onFeedback(`Relationship verification marked as "${verificationStatus}" and recorded in audit log.`);
      onRefresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDedupDecision(candId: string, decision: 'merge' | 'dismiss', survivorPartyId?: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/parties/dedup/${candId}/decide`, data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ decision, survivorPartyId }),
      });
      onFeedback(
        decision === 'merge'
          ? 'Duplicate party records merged; aliases, Arabic variants, matter links, and audit trail preserved.'
          : 'Duplicate pair dismissed as distinct entities.'
      );
      onRefresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  type ThreeESyncResultPayload = {
    newlyImportedParties: number;
    discoveredEntitySets?: string[];
    liveFallbackReason?: string;
    syncType?: 'full' | 'delta';
    fetchedCounts?: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    deltaStats?: {
      clientsInserted: number;
      clientsUpdated: number;
      mattersInserted: number;
      mattersUpdated: number;
      partiesInserted: number;
      partiesUpdated: number;
      timekeepersInserted: number;
      arInserted: number;
    };
    counts?: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    localSyncMeta?: BootstrapPayload['elite3eLocalSyncMeta'];
    syncResponse?: { mode?: string; warnings?: string[] };
    linkedTables?: {
      listing: {
        ok: boolean;
        clients: number;
        persons: number;
        organizations: number;
        dbSaved: boolean;
        error?: string;
      };
      businessIntel: {
        ok: boolean;
        invoicesCommitted: number;
        matters: number;
        payors: number;
        sites: number;
        addresses: number;
        receipts: number;
        timecards: number;
        timecardEntityUsed?: string | null;
        error?: string;
      };
    };
    runRecord: { correlationId: string };
  };

  const formatThreeESyncFeedback = useCallback((result: ThreeESyncResultPayload) => {
    const warnings = result.syncResponse?.warnings ?? [];
    const isLive = result.syncResponse?.mode === 'live_odata';
    const syncTypeLabel = result.syncType === 'delta' ? 'Delta' : 'Full';
    const modeText = isLive ? `Live OData Preview · ${syncTypeLabel}` : 'Mocked Sandbox';
    const fc = result.fetchedCounts;
    const c = result.counts;
    const fetchedTotal = fc
      ? fc.clients + fc.matters + fc.parties + fc.timekeepers + fc.offices + fc.practices + fc.arBilling
      : 0;
    const fetchedSummary =
      isLive && result.syncType === 'delta' && fc
        ? `Fetched ${fetchedTotal.toLocaleString()} modified (${fc.clients.toLocaleString()} clients, ${fc.matters.toLocaleString()} matters, ${fc.parties.toLocaleString()} entities, ${fc.arBilling.toLocaleString()} AR)`
        : fc
          ? `Fetched ${fc.clients.toLocaleString()} clients, ${fc.matters.toLocaleString()} matters, ${fc.parties.toLocaleString()} entities, ${fc.timekeepers.toLocaleString()} timekeepers, ${fc.arBilling.toLocaleString()} AR`
          : '';
    const savedSummary = c
      ? `Saved locally: ${c.clients.toLocaleString()} clients, ${c.matters.toLocaleString()} matters, ${c.parties.toLocaleString()} entities, ${c.timekeepers.toLocaleString()} timekeepers, ${c.arBilling.toLocaleString()} AR`
      : '';
    const deltaDetail =
      isLive && result.syncType === 'delta' && result.deltaStats
        ? ` (+${result.deltaStats.clientsInserted + result.deltaStats.mattersInserted + result.deltaStats.partiesInserted} new, ${result.deltaStats.clientsUpdated + result.deltaStats.mattersUpdated + result.deltaStats.partiesUpdated} updated)`
        : '';
    const metaText = isLive
      ? ` · ${result.discoveredEntitySets?.length ?? 0} EntitySet(s) discovered`
      : result.liveFallbackReason
        ? ` · Fallback reason: ${result.liveFallbackReason}`
        : '';
    const linkedSummary = result.linkedTables
      ? ` · Listing: ${result.linkedTables.listing.ok ? `${result.linkedTables.listing.clients.toLocaleString()} clients, ${result.linkedTables.listing.persons.toLocaleString()} persons, ${result.linkedTables.listing.organizations.toLocaleString()} orgs` : `warn (${result.linkedTables.listing.error ?? 'failed'})`} · BI: ${result.linkedTables.businessIntel.ok ? `${result.linkedTables.businessIntel.invoicesCommitted.toLocaleString()} inv, ${result.linkedTables.businessIntel.matters.toLocaleString()} matters, ${result.linkedTables.businessIntel.payors.toLocaleString()} payors, ${result.linkedTables.businessIntel.sites.toLocaleString()} sites, ${result.linkedTables.businessIntel.addresses.toLocaleString()} addr, ${result.linkedTables.businessIntel.receipts.toLocaleString()} rcpt, ${result.linkedTables.businessIntel.timecards.toLocaleString()} tc` : `warn (${result.linkedTables.businessIntel.error ?? 'failed'})`}`
      : '';
    const warnText =
      warnings.length > 0 ? ` · ${warnings.length} warning(s): ${warnings[0]}` : '';
    return `Elite 3E [${modeText}] sync completed (${result.runRecord.correlationId}) - ${result.newlyImportedParties.toLocaleString()} new party record(s) imported.${fetchedSummary ? ` ${fetchedSummary}${deltaDetail}.` : ''}${savedSummary ? ` ${savedSummary}.` : ''}${linkedSummary}${metaText}${warnText}`;
  }, []);

  const loadUnifiedOverview = useCallback(async () => {
    try {
      const ov = await apiRequest<UnifiedThreeEOverview>(
        '/api/integrations/3e-sync/overview',
        data.activeUser.id,
        { cache: 'no-store' }
      );
      setUnifiedOverview(ov);
    } catch {
      // Non-fatal overview fetch
    }
  }, [data.activeUser.id]);

  const pollThreeESyncStatus = useCallback(async () => {
    try {
      const status = await apiRequest<{
        running: boolean;
        stage?: UnifiedThreeESyncStage;
        syncType?: 'full' | 'delta' | null;
        startedAt?: string | null;
        correlationId?: string | null;
        lastError?: string | null;
        lastResult?: ThreeESyncResultPayload | null;
      }>('/api/integrations/3e-sync/status', data.activeUser.id, { cache: 'no-store' });

      if (status.running) {
        setBusy(true);
        setSyncJobState({
          running: true,
          stage: status.stage ?? null,
          syncType: status.syncType,
          startedAt: status.startedAt,
          correlationId: status.correlationId,
        });
        if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = window.setTimeout(() => {
          void pollThreeESyncStatus();
        }, 2500);
        return;
      }

      setSyncJobState(null);
      setBusy(false);
      if (status.lastError) {
        setErrorMsg(status.lastError);
        void loadUnifiedOverview();
        onRefreshRef.current();
      } else if (status.lastResult) {
        onFeedbackRef.current(formatThreeESyncFeedback(status.lastResult));
        void loadUnifiedOverview();
        onRefreshRef.current();
      }
    } catch {
      // Transient polling interruption - retry once while background sync continues
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = window.setTimeout(() => {
        void pollThreeESyncStatus();
      }, 4000);
    }
  }, [data.activeUser.id, formatThreeESyncFeedback]);

  useEffect(() => {
    if (view !== 'sync3e') return;
    let cancelled = false;
    void loadUnifiedOverview();
    void (async () => {
      try {
        const status = await apiRequest<{
          running: boolean;
          stage?: UnifiedThreeESyncStage;
          syncType?: 'full' | 'delta' | null;
          startedAt?: string | null;
          correlationId?: string | null;
        }>('/api/integrations/3e-sync/status', data.activeUser.id, { cache: 'no-store' });
        if (!cancelled && status.running) {
          setBusy(true);
          setSyncJobState({
            running: true,
            stage: status.stage ?? null,
            syncType: status.syncType,
            startedAt: status.startedAt,
            correlationId: status.correlationId,
          });
          if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
          pollTimerRef.current = window.setTimeout(() => {
            void pollThreeESyncStatus();
          }, 2500);
        }
      } catch {
        // Ignore status check error on initial tab open
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view, data.activeUser.id, pollThreeESyncStatus, loadUnifiedOverview]);

  async function handleRunThreeESync(mode: 'auto' | 'full' = 'auto') {
    setBusy(true);
    setErrorMsg(null);
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    try {
      const result = await apiRequest<
        Partial<ThreeESyncResultPayload> & {
          accepted?: boolean;
          alreadyRunning?: boolean;
          status?: {
            running: boolean;
            syncType?: 'full' | 'delta' | null;
            startedAt?: string | null;
            correlationId?: string | null;
          };
        }
      >(
        '/api/integrations/3e-sync',
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            idempotencyKey: `idem-3e-ui-${mode}-${Date.now()}`,
            mode,
            async: true,
          }),
        }
      );

      if (result.accepted) {
        setSyncJobState({
          running: true,
          syncType: result.status?.syncType ?? (mode === 'full' ? 'full' : 'delta'),
          startedAt: result.status?.startedAt ?? new Date().toISOString(),
          correlationId: result.status?.correlationId ?? null,
        });
        onFeedback(
          result.alreadyRunning
            ? 'An Elite 3E sync is already running in the background - waiting for completion…'
            : `Elite 3E ${result.status?.syncType === 'delta' ? 'delta' : 'full'} sync started in the background. You can keep working while it finishes.`
        );
        pollTimerRef.current = window.setTimeout(() => {
          void pollThreeESyncStatus();
        }, 2000);
        return;
      }

      if (result.runRecord) {
        onFeedback(formatThreeESyncFeedback(result as ThreeESyncResultPayload));
      }
      onRefresh();
      setBusy(false);
    } catch (err) {
      setErrorMsg((err as Error).message);
      setSyncJobState(null);
      setBusy(false);
      onRefresh();
    }
  }

  const canModifyParties = !isReadOnlyAuditorOnly(data.activeUser);
  const canVerifyOwnership = userHasAnyRole(data.activeUser, [
    'kyc_analyst',
    'compliance_mlro',
    'conflicts_analyst',
    'conflicts_counsel',
    'general_counsel',
  ]);
  const canAdjudicateDedup = userHasAnyRole(data.activeUser, [
    'conflicts_analyst',
    'conflicts_counsel',
    'kyc_analyst',
    'compliance_mlro',
    'general_counsel',
    'it_admin',
  ]);

  return (
    <div className="space-y-5">
      {/* Sub-navigation bar inside Parties & Entities */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              ['directory', `Directory (${activeParties.length})`, Users],
              ['tree', 'Corporate Tree & UBO Graph', Network],
              ['dedup', `De-duplication Queue (${pendingDedup.length})`, GitMerge],
              ['sync3e', 'Elite 3E Read/Sync Adapter', Database],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                view === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>Active Entities: {activeParties.length}</span>
          <span aria-hidden="true">·</span>
          <span>Merged Archived: {data.parties.filter((p) => p.isMerged).length}</span>
          <span aria-hidden="true">·</span>
          <span>3E Sync Runs: {data.threeESyncRuns.length}</span>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* 1. PARTIES DIRECTORY & BILINGUAL EN/AR SEARCH                      */}
      {/* ------------------------------------------------------------------ */}
      {view === 'directory' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search English, العربية, Emirates ID, License, LEI, D-U-N-S, 3E ID..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              </div>

              <select
                value={clientTypeFilter}
                onChange={(e) => setClientTypeFilter(e.target.value as 'all' | PartyClientType)}
                aria-label="Filter by client type"
                className="px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
              >
                <option value="all">All Client Types</option>
                <option value="private_company">Private Company</option>
                <option value="trust_foundation_layered">Trust / Foundation / Layered</option>
                <option value="listed">Listed Entity</option>
                <option value="government">Government / Sovereign</option>
                <option value="individual">Individual (Natural Person)</option>
              </select>
            </div>

            {canModifyParties && (
              <button
                type="button"
                onClick={() => setShowNewForm((s) => !s)}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showNewForm ? 'Close Form' : 'Add Canonical Party'}</span>
              </button>
            )}
          </div>

          {showNewForm && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {showArabicFields ? 'New Canonical Party (Bilingual EN / Arabic RTL)' : 'New Canonical Party'}
                </h3>
                <span className="text-xs text-slate-500">Logged to append-only audit trail</span>
              </div>

              <div className={`grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-3 text-xs`}>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">
                    {showArabicFields ? 'English Legal Name *' : 'Legal Name *'}
                  </label>
                  <input
                    type="text"
                    value={npNameEn}
                    onChange={(e) => setNpNameEn(e.target.value)}
                    placeholder="e.g. Al Noor Infrastructure Holding LLC"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                {showArabicFields && (
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Arabic Name (RTL Input)</label>
                    <input
                      type="text"
                      dir="rtl"
                      value={npNameAr}
                      onChange={(e) => setNpNameAr(e.target.value)}
                      placeholder="مثال: شركة النور القابضة للبنية التحتية ذ.م.م"
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Client Type</label>
                  <select
                    value={npClientType}
                    onChange={(e) => setNpClientType(e.target.value as PartyClientType)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  >
                    <option value="private_company">Private Company</option>
                    <option value="trust_foundation_layered">Trust / Foundation / Layered</option>
                    <option value="listed">Listed Entity</option>
                    <option value="government">Government / Sovereign</option>
                    <option value="individual">Individual</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Jurisdiction / Country</label>
                  <input
                    type="text"
                    value={npCountry}
                    onChange={(e) => setNpCountry(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Nationality / Incorporation</label>
                  <input
                    type="text"
                    value={npNationality}
                    onChange={(e) => setNpNationality(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Industry Sector</label>
                  <input
                    type="text"
                    value={npIndustry}
                    onChange={(e) => setNpIndustry(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Aliases (comma-separated)</label>
                  <input
                    type="text"
                    value={npAliases}
                    onChange={(e) => setNpAliases(e.target.value)}
                    placeholder="Alnoor Group, ANH"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Former Names</label>
                  <input
                    type="text"
                    value={npFormerNames}
                    onChange={(e) => setNpFormerNames(e.target.value)}
                    placeholder="Former Est. name"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Trading Names / Transliterations</label>
                  <input
                    type="text"
                    value={npTradingNames}
                    onChange={(e) => setNpTradingNames(e.target.value)}
                    placeholder="Trading DBA name"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Trade License</label>
                  <input
                    type="text"
                    value={npTradeLicense}
                    onChange={(e) => setNpTradeLicense(e.target.value)}
                    placeholder="DED-CN-..."
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Emirates ID / Passport</label>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={npEmiratesId}
                      onChange={(e) => setNpEmiratesId(e.target.value)}
                      placeholder="784-..."
                      className="w-full px-2 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                    <input
                      type="text"
                      value={npPassport}
                      onChange={(e) => setNpPassport(e.target.value)}
                      placeholder="Passport"
                      className="w-full px-2 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">LEI · D-U-N-S · Issuing Authority</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      value={npLei}
                      onChange={(e) => setNpLei(e.target.value)}
                      placeholder="LEI"
                      className="w-full px-2 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                    <input
                      type="text"
                      value={npDuns}
                      onChange={(e) => setNpDuns(e.target.value)}
                      placeholder="D-U-N-S"
                      className="w-full px-2 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-mono"
                    />
                    <input
                      type="text"
                      value={npIssuingJurisdiction}
                      onChange={(e) => setNpIssuingJurisdiction(e.target.value)}
                      placeholder="Authority"
                      className="w-full px-2 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <input
                  type="text"
                  value={npTranslit}
                  onChange={(e) => setNpTranslit(e.target.value)}
                  placeholder="Transliteration variants (comma-separated, e.g. Al-Nour, Alnoor)"
                  className="w-full max-w-md px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <button
                  type="button"
                  disabled={busy || !npNameEn.trim()}
                  onClick={handleCreateParty}
                  className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50 whitespace-nowrap"
                >
                  Save Canonical Party
                </button>
              </div>
            </div>
          )}

          {filteredParties.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No party records matched "{searchQuery}"
              </p>
              <p className="text-xs text-slate-500">
                Clear the search or register a new bilingual entity in the canonical directory.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setClientTypeFilter('all');
                }}
                className="mt-2 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Reset Search Filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Directory list */}
              <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 max-h-[680px] overflow-y-auto">
                {filteredParties.slice(0, 200).map((party) => {
                  const active = selectedParty?.id === party.id;
                  const rels = data.partyRelationships.filter(
                    (r) => r.subjectPartyId === party.id && !r.isHistorical
                  );
                  const gapCount = rels.filter((r) => r.verificationStatus !== 'verified').length;
                  return (
                    <button
                      key={party.id}
                      type="button"
                      onClick={() => setSelectedPartyId(party.id)}
                      className={`w-full text-left p-4 transition-colors ${
                        active
                          ? 'bg-slate-100/90 dark:bg-slate-800/80'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                          {party.nameEn}
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                          {party.threeEPartyId ?? party.id}
                        </span>
                      </div>
                      {showArabicFields && party.nameAr && (
                        <div className="mt-1 text-sm text-slate-700 dark:text-slate-300" dir="rtl">
                          {party.nameAr}
                        </div>
                      )}
                      <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                        <span>{CLIENT_TYPE_LABELS[party.clientType ?? 'private_company']}</span>
                        <span aria-hidden="true">·</span>
                        <span>{party.country}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{rels.length} links</span>
                        {gapCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-700 dark:text-amber-400 font-medium tabular-nums">
                              {gapCount} unverified gap{gapCount > 1 ? 's' : ''}
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
                {filteredParties.length > 200 && (
                  <div className="p-3 text-center text-[11px] text-slate-500 bg-slate-50/70 dark:bg-slate-950/40">
                    Showing first 200 of {filteredParties.length.toLocaleString()} matching parties - narrow your search to find specific records.
                  </div>
                )}
              </div>

              {/* Detail Panel */}
              {selectedParty && (
                <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <div className="flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400 shrink-0" />
                        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                          {selectedParty.nameEn}
                        </h2>
                      </div>
                      {showArabicFields && selectedParty.nameAr && (
                        <div className="mt-1 text-base text-slate-700 dark:text-slate-300" dir="rtl">
                          {selectedParty.nameAr}
                        </div>
                      )}
                      <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap gap-1.5">
                        <span>{CLIENT_TYPE_LABELS[selectedParty.clientType ?? 'private_company']}</span>
                        <span aria-hidden="true">·</span>
                        <span>{selectedParty.country}</span>
                        <span aria-hidden="true">·</span>
                        <span>{selectedParty.industry}</span>
                        <span aria-hidden="true">·</span>
                        <span>Updated {formatGstDateTime(selectedParty.lastUpdatedAt)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setView('tree')}
                      className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Network className="w-3.5 h-3.5" />
                      <span>Open UBO Tree Explorer</span>
                    </button>
                  </div>

                  {/* SharePoint NBI-Arc Archive Folder */}
                  {(selectedParty.nbiArchiveCode || selectedParty.sharePointFolderPath) && (
                    <div className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-start gap-2 min-w-0">
                        <FolderOpen className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              SharePoint KYC Archive
                            </span>
                            {selectedParty.nbiArchiveCode && (
                              <span className="px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 font-mono text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                                {selectedParty.nbiArchiveCode}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all mt-0.5">
                            {selectedParty.sharePointFolderPath ?? `/${selectedParty.nbiArchiveCode}/${selectedParty.threeEPartyId ?? 'PENDING'}/KYC/${new Date().getUTCFullYear()}/`}
                          </div>
                        </div>
                      </div>
                      {selectedParty.sharePointFolderUrl && /^https?:\/\//i.test(selectedParty.sharePointFolderUrl) && (
                        <a
                          href={selectedParty.sharePointFolderUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline whitespace-nowrap shrink-0"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Open Folder
                        </a>
                      )}
                    </div>
                  )}

                  {/* Official Identifiers */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Official Identifiers & Issuing Jurisdiction
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <div className="text-[11px] text-slate-500">Trade License</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100">
                          {selectedParty.identifiers.tradeLicense ?? selectedParty.identifiers.tradeLicenseOrPassport ?? '-'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Emirates ID / National ID</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100">
                          {selectedParty.identifiers.emiratesId ?? selectedParty.identifiers.emiratesIdOrNationalId ?? '-'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Passport Number</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100">
                          {selectedParty.identifiers.passportNumber ?? '-'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">LEI / D-U-N-S</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100">
                          {selectedParty.identifiers.lei ?? '-'}
                          {selectedParty.identifiers.duns ? ` · ${selectedParty.identifiers.duns}` : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Elite 3E Party ID</div>
                        <div className="font-mono text-slate-900 dark:text-slate-100">
                          {selectedParty.threeEPartyId ?? 'Not yet in 3E'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Issuing Authority</div>
                        <div className="text-slate-900 dark:text-slate-100">
                          {selectedParty.identifiers.issuingJurisdiction ?? selectedParty.country}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Names & Variants */}
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-500">Aliases & Trading Names</div>
                      <div className="text-slate-800 dark:text-slate-200 mt-0.5">
                        {[...selectedParty.aliases, ...(selectedParty.tradingNames ?? [])].join(' · ') || 'None recorded'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Former Names & Transliterations</div>
                      <div className="text-slate-800 dark:text-slate-200 mt-0.5">
                        {[...selectedParty.formerNames, ...(selectedParty.transliterationVariants ?? [])].join(' · ') || 'None recorded'}
                      </div>
                    </div>
                  </div>

                  {/* Matter Role Links (`matter_parties`) */}
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Matter Role Links ({linkedMattersForSelected.length})
                      </h3>
                      <span className="text-[11px] text-slate-500">
                        client · joint_client · adverse · related · witness · intermediary · other
                      </span>
                    </div>

                    {linkedMattersForSelected.length === 0 ? (
                      <p className="text-xs text-slate-500">No active accessible matters currently linked to this party.</p>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
                        {linkedMattersForSelected.map(({ request, roles }) => (
                          <div key={request.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-slate-500 mr-2">{request.threeEMatterNumber ?? request.referenceNumber}</span>
                              <span className="font-medium text-slate-900 dark:text-slate-100">{request.title}</span>
                            </div>
                            <span className="font-mono text-[11px] text-[#1E3A5F] dark:text-sky-400 uppercase shrink-0">
                              {roles.join(', ')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* 2. VISUAL CORPORATE TREE / UBO OWNERSHIP EXPLORER                  */}
      {/* ------------------------------------------------------------------ */}
      {view === 'tree' && selectedParty && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Explore Entity Tree:
              </label>
              <select
                value={selectedParty.id}
                onChange={(e) => setSelectedPartyId(e.target.value)}
                className="px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded font-medium"
              >
                {activeParties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nameEn} {showArabicFields && p.nameAr ? `- ${p.nameAr}` : ''} ({p.country})
                  </option>
                ))}
              </select>

              <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showHistoricalLinks}
                  onChange={(e) => setShowHistoricalLinks(e.target.checked)}
                />
                <span>Show historical versions</span>
              </label>
            </div>

            <div className="text-xs tabular-nums flex items-center gap-3">
              <span className="text-slate-600 dark:text-slate-400">
                Links: {partyRelationshipsForSelected.length}
              </span>
              <span aria-hidden="true">·</span>
              {unverifiedGapsCount > 0 ? (
                <span className="text-amber-700 dark:text-amber-400 font-semibold flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{unverifiedGapsCount} Unverified Ownership Gap(s)</span>
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Ownership Chain Verified</span>
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Visual Tree Canvas */}
            <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-6">
              {/* Parent / Upstream Shareholders Tier */}
              {partyRelationshipsForSelected.filter(
                (r) =>
                  r.relationshipRole === 'parent_company' ||
                  r.relationshipRole === 'beneficial_owner' ||
                  r.relationshipRole === 'shareholder'
              ).length > 0 && (
                <div className="space-y-3">
                  <div className="text-[11px] font-medium text-slate-500">
                    Upstream Ownership, Parent Holdings &ge;25% UBOs
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {partyRelationshipsForSelected
                      .filter(
                        (r) =>
                          r.relationshipRole === 'parent_company' ||
                          r.relationshipRole === 'beneficial_owner' ||
                          r.relationshipRole === 'shareholder'
                      )
                      .map((rel) => {
                        const subRels = rel.relatedPartyId ? secondTierMap.get(rel.relatedPartyId) ?? [] : [];
                        return (
                          <div
                            key={rel.id}
                            className={`p-3.5 rounded border text-xs space-y-2 ${
                              rel.isHistorical
                                ? 'border-dashed border-slate-300 dark:border-slate-700 opacity-70'
                                : rel.verificationStatus !== 'verified'
                                  ? 'border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20'
                                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {rel.relatedNameEn}
                                </div>
                                {rel.relatedNameAr && (
                                  <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5" dir="rtl">
                                    {rel.relatedNameAr}
                                  </div>
                                )}
                              </div>
                              {rel.ownershipPct !== undefined && (
                                <span className="font-mono font-semibold text-sm text-[#1E3A5F] dark:text-sky-400 tabular-nums shrink-0">
                                  {rel.ownershipPct}%
                                </span>
                              )}
                            </div>

                            <div className="text-[11px] text-slate-500 flex flex-wrap gap-1.5">
                              <span className="capitalize">{rel.relationshipRole.replace(/_/g, ' ')}</span>
                              <span aria-hidden="true">·</span>
                              <span>{rel.isUboAbove25Threshold ? 'UBO ≥25%' : 'Shareholder'}</span>
                              <span aria-hidden="true">·</span>
                              <span>{rel.nationalityOrJurisdiction}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">v{rel.version} ({rel.effectiveFrom}{rel.effectiveTo ? ` → ${rel.effectiveTo}` : ''})</span>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-800">
                              <div className="text-[11px]">
                                <span
                                  className={
                                    rel.verificationStatus === 'verified'
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-amber-700 dark:text-amber-400 font-semibold'
                                  }
                                >
                                  {rel.verificationStatus === 'verified'
                                    ? 'Verified'
                                    : rel.verificationStatus === 'gap'
                                      ? 'Unverified Gap'
                                      : 'Pending Verification'}
                                </span>
                                <span className="text-slate-400 mx-1">·</span>
                                <span className="text-slate-500">{SOURCE_LABELS[rel.verificationSource]}</span>
                                {rel.pepStatus !== 'none' && (
                                  <>
                                    <span className="text-slate-400 mx-1">·</span>
                                    <span className="text-red-600 dark:text-red-400 font-medium">PEP Flag</span>
                                  </>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5">
                                {rel.relatedPartyId && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPartyId(rel.relatedPartyId!)}
                                    className="px-2 py-0.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-800"
                                  >
                                    Inspect
                                  </button>
                                )}
                                {canVerifyOwnership && !rel.isHistorical && rel.verificationStatus !== 'verified' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleVerifyRelationship(rel.id, 'verified')}
                                    className="px-2 py-0.5 text-[11px] bg-emerald-700 text-white rounded hover:bg-emerald-800"
                                  >
                                    Verify
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Layer 2 nested trust/parent insight */}
                            {subRels.length > 0 && (
                              <div className="mt-2 pl-3 border-l border-slate-300 dark:border-slate-700 space-y-1">
                                {subRels.map((sr) => (
                                  <div key={sr.id} className="text-[11px] text-amber-800 dark:text-amber-300">
                                    Layer 2: {sr.relatedNameEn} ({sr.ownershipPct ?? 100}% · {sr.verificationStatus})
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Connector stem */}
              <div className="flex justify-center">
                <div className="h-6 w-px bg-slate-300 dark:bg-slate-700" />
              </div>

              {/* Root Selected Subject Entity */}
              <div className="p-4 border-2 border-[#1E3A5F] dark:border-sky-500 rounded-lg text-center space-y-1 bg-slate-50/70 dark:bg-slate-950/60">
                <div className="text-[11px] font-mono text-slate-500">
                  CANONICAL SUBJECT ENTITY · {selectedParty.threeEPartyId ?? selectedParty.id}
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {selectedParty.nameEn}
                </div>
                {showArabicFields && selectedParty.nameAr && (
                  <div className="text-sm text-slate-700 dark:text-slate-300" dir="rtl">
                    {selectedParty.nameAr}
                  </div>
                )}
                <div className="text-xs text-slate-500">
                  {CLIENT_TYPE_LABELS[selectedParty.clientType ?? 'private_company']} · {selectedParty.country} ·{' '}
                  {selectedParty.identifiers.tradeLicense ?? selectedParty.identifiers.emiratesId ?? 'No primary ID'}
                </div>
              </div>

              {/* Governance (Directors / Senior Managing Official Fallback) & Downstream Subsidiaries */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-slate-500">
                    Directors & Senior Managing Official Fallback
                  </div>
                  {partyRelationshipsForSelected.filter(
                    (r) => r.relationshipRole === 'director' || r.relationshipRole === 'senior_managing_official'
                  ).length === 0 ? (
                    <p className="text-xs text-slate-400">No directors or senior managing officials recorded.</p>
                  ) : (
                    partyRelationshipsForSelected
                      .filter(
                        (r) => r.relationshipRole === 'director' || r.relationshipRole === 'senior_managing_official'
                      )
                      .map((rel) => (
                        <div
                          key={rel.id}
                          className="p-3 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1"
                        >
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{rel.relatedNameEn}</div>
                          {rel.relatedNameAr && (
                            <div className="text-slate-600 dark:text-slate-300" dir="rtl">
                              {rel.relatedNameAr}
                            </div>
                          )}
                          <div className="text-[11px] text-slate-500">
                            {rel.isSeniorOfficialFallback ? 'Senior Managing Official (UBO Fallback)' : 'Director'} ·{' '}
                            {SOURCE_LABELS[rel.verificationSource]} · {rel.verificationStatus}
                          </div>
                        </div>
                      ))
                  )}
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-slate-500">
                    Downstream Subsidiaries & Controlled SPVs
                  </div>
                  {partyRelationshipsForSelected.filter((r) => r.relationshipRole === 'subsidiary').length === 0 ? (
                    <p className="text-xs text-slate-400">No downstream subsidiaries recorded.</p>
                  ) : (
                    partyRelationshipsForSelected
                      .filter((r) => r.relationshipRole === 'subsidiary')
                      .map((rel) => {
                        const subRels = rel.relatedPartyId ? secondTierMap.get(rel.relatedPartyId) ?? [] : [];
                        return (
                          <div
                            key={rel.id}
                            className="p-3 border border-slate-200 dark:border-slate-800 rounded text-xs space-y-1"
                          >
                            <div className="flex justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">{rel.relatedNameEn}</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {rel.ownershipPct ?? 100}%
                              </span>
                            </div>
                            {rel.relatedNameAr && (
                              <div className="text-slate-600 dark:text-slate-300" dir="rtl">
                                {rel.relatedNameAr}
                              </div>
                            )}
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span>
                                {rel.nationalityOrJurisdiction} · {SOURCE_LABELS[rel.verificationSource]}
                              </span>
                              {rel.relatedPartyId && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedPartyId(rel.relatedPartyId!)}
                                  className="underline hover:text-slate-900 dark:hover:text-slate-100"
                                >
                                  Expand Entity
                                </button>
                              )}
                            </div>
                            {subRels.map((sr) => (
                              <div key={sr.id} className="text-[11px] text-slate-600 dark:text-slate-300 pl-2 border-l border-slate-300 dark:border-slate-700">
                                Tier 2 Subsidiary: {sr.relatedNameEn} ({sr.ownershipPct ?? 100}%)
                              </div>
                            ))}
                          </div>
                        );
                      })
                  )}
                </div>
              </div>
            </div>

            {/* Add / Version Relationship Panel */}
            <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                <span>Add Ownership / Family Link</span>
              </h3>
              <p className="text-xs text-slate-500">
                Adds a new versioned relationship (25% UBO threshold or Senior Managing Official fallback). Adding a matching role automatically retires the previous version to history.
              </p>

              <input
                type="text"
                value={relNameEn}
                onChange={(e) => setRelNameEn(e.target.value)}
                placeholder={showArabicFields ? 'Related Person / Entity (EN)' : 'Related Person / Entity'}
                className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
              />
              {showArabicFields && (
                <input
                  type="text"
                  dir="rtl"
                  value={relNameAr}
                  onChange={(e) => setRelNameAr(e.target.value)}
                  placeholder="الاسم بالعربية (اختياري)"
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              )}

              <select
                value={relRole}
                onChange={(e) => setRelRole(e.target.value as PartyRelationshipRole)}
                className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
              >
                <option value="beneficial_owner">Beneficial Owner (≥25% UBO)</option>
                <option value="senior_managing_official">Senior Managing Official (Fallback)</option>
                <option value="parent_company">Parent Company / Holding</option>
                <option value="subsidiary">Subsidiary / Controlled SPV</option>
                <option value="shareholder">Shareholder</option>
                <option value="director">Director / Authorized Signatory</option>
              </select>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={relPct}
                  onChange={(e) => setRelPct(e.target.value)}
                  placeholder="Ownership %"
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded tabular-nums"
                />
                <input
                  type="text"
                  value={relJurisdiction}
                  onChange={(e) => setRelJurisdiction(e.target.value)}
                  placeholder="Nationality / Jurisd."
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={relSource}
                  onChange={(e) => setRelSource(e.target.value as VerificationSource)}
                  className="w-full px-2 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="DED">DED / DET</option>
                  <option value="DIFC">DIFC Registrar</option>
                  <option value="ADGM">ADGM Authority</option>
                  <option value="MOJ">MOJ</option>
                  <option value="Moody_Diligencia_Placeholder">Moody&apos;s / Diligencia</option>
                  <option value="Intake_Form">Intake Form</option>
                  <option value="Elite_3E">Elite 3E</option>
                </select>
                <select
                  value={relStatus}
                  onChange={(e) => setRelStatus(e.target.value as 'verified' | 'unverified' | 'gap')}
                  className="w-full px-2 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="verified">Verified</option>
                  <option value="unverified">Unverified</option>
                  <option value="gap">Unverified Gap</option>
                </select>
              </div>

              <button
                type="button"
                disabled={busy || !canModifyParties || !relNameEn.trim()}
                onClick={handleAddRelationship}
                className="w-full py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-50"
              >
                Save Relationship Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* 3. DE-DUPLICATION REVIEW QUEUE                                     */}
      {/* ------------------------------------------------------------------ */}
      {view === 'dedup' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                De-duplication Review Queue
              </h3>
              <p className="text-xs text-slate-500">
                {showArabicFields
                  ? 'Flags fuzzy English, Arabic script, cross-script transliteration, and shared-ID duplicate candidates. Merging preserves all aliases, Arabic variants, matter links, and audit history.'
                  : 'Flags fuzzy name, alias, and shared-ID duplicate candidates. Merging preserves all aliases, matter links, and audit history.'}
              </p>
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              Pending: {pendingDedup.length} · Resolved: {data.dedupCandidates.filter((c) => c.status !== 'pending').length}
            </div>
          </div>

          {data.dedupCandidates.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-xs text-slate-500">
              No duplicate party candidates detected.
            </div>
          ) : (
            <div className="space-y-4">
              {data.dedupCandidates.map((cand) => {
                const partyA = data.parties.find((p) => p.id === cand.partyAId);
                const partyB = data.parties.find((p) => p.id === cand.partyBId);
                if (!partyA || !partyB) return null;

                return (
                  <div
                    key={cand.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                      <div className="flex items-center gap-2 text-xs">
                        <ArrowRightLeft className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                        <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {cand.matchScore}% Match Confidence
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-600 dark:text-slate-300">
                          {cand.matchReasons.join(' · ')}
                        </span>
                      </div>

                      <span
                        className={`text-xs font-mono uppercase ${
                          cand.status === 'pending'
                            ? 'text-amber-700 dark:text-amber-400 font-semibold'
                            : cand.status === 'merged'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                              : 'text-slate-500'
                        }`}
                      >
                        {cand.status}
                        {cand.reviewedBy ? ` by ${cand.reviewedBy}` : ''}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      {[
                        { label: 'Candidate A', party: partyA },
                        { label: 'Candidate B', party: partyB },
                      ].map(({ label, party }) => (
                        <div
                          key={party.id}
                          className="p-3.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-1.5"
                        >
                          <div className="flex justify-between gap-2 text-[11px] text-slate-500">
                            <span>{label}</span>
                            <span className="font-mono">{party.threeEPartyId ?? party.id}</span>
                          </div>
                          <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                            {party.nameEn}
                          </div>
                          {showArabicFields && party.nameAr && (
                            <div className="text-sm text-slate-700 dark:text-slate-300" dir="rtl">
                              {party.nameAr}
                            </div>
                          )}
                          <div className="text-slate-500">
                            {party.country} · ID: {party.identifiers.tradeLicense ?? party.identifiers.emiratesId ?? '-'} · Source: {party.source}
                          </div>
                          <div className="text-slate-500">
                            Aliases: {party.aliases.join(', ') || 'None'}
                          </div>
                        </div>
                      ))}
                    </div>

                    {cand.status === 'pending' && canAdjudicateDedup && (
                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDedupDecision(cand.id, 'dismiss')}
                          className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Dismiss (Distinct Entities)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDedupDecision(cand.id, 'merge', partyB.id)}
                          className="px-3 py-1.5 text-xs border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Keep B &amp; Merge A
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDedupDecision(cand.id, 'merge', partyA.id)}
                          className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47]"
                        >
                          Keep A &amp; Merge B
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* 4. ELITE 3E READ/SYNC ADAPTER (MOCKED EDGE FUNCTION CONTRACT)      */}
      {/* ------------------------------------------------------------------ */}
      {view === 'sync3e' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Elite 3E Read/Sync Adapter (
                  {data.elite3ePreviewReady
                    ? 'Live OData Preview Ready'
                    : 'Not Configured'}
                  )
                </h3>
              </div>
              <p className="text-xs text-slate-500">
                Single source of truth for Elite 3E API synchronization. Updates Master Catalog (Clients, Matters, Parties, Timekeepers, Offices, Practices, AR/Billing), Client Listing (KYC/Expiry/PEP), and Billing &amp; Activity Intelligence (InvMaster, Payor, Site, Address, RcptMaster, TimeCard) in one run - never writes back to 3E.
              </p>
              <div className="text-[11px] font-mono text-slate-500">
                Adapter Status: {!data.vendorStatus.threeEAvailable
                  ? 'UNAVAILABLE (Fail-Closed Hold Active)'
                  : data.threeECatalog?.mode === 'live_odata'
                    ? `ONLINE (Live OData · ${data.threeECatalog.odataHost ?? 'Preview'})`
                    : data.elite3ePreviewReady
                      ? `READY (Live OData Preview Ready - click ${data.elite3eLocalSyncMeta?.hasLocalSnapshot ? 'Run Delta Sync' : 'Run Full Sync'})`
                      : 'NOT CONFIGURED (Configure in Audit, Security & Monitoring → Elite 3E Management)'}
                {data.threeECatalog ? ` · Last Payload Correlation: ${data.threeECatalog.correlationId}` : ''}
              </div>
              {(() => {
                const localMeta = data.elite3eLocalSyncMeta;
                if (!localMeta?.hasLocalSnapshot) {
                  return (
                    <div className="text-[11px] font-mono text-slate-500">
                      Local Snapshot: None yet - first sync saves the full baseline locally; future syncs fetch modified records only.
                    </div>
                  );
                }
                const deltaEntries = Object.entries(localMeta.deltaFields ?? {}).filter(
                  (entry): entry is [string, string] => Boolean(entry[1])
                );
                return (
                  <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 space-y-0.5 pt-0.5">
                    <div>
                      Saved locally: {localMeta.totalRecords.toLocaleString()} records (
                      {localMeta.counts.clients.toLocaleString()} clients ·{' '}
                      {localMeta.counts.matters.toLocaleString()} matters ·{' '}
                      {localMeta.counts.parties.toLocaleString()} entities ·{' '}
                      {localMeta.counts.timekeepers.toLocaleString()} timekeepers ·{' '}
                      {localMeta.counts.arBilling.toLocaleString()} AR)
                    </div>
                    <div>
                      Last full sync: {localMeta.lastFullSyncAt ? formatGstDateTime(localMeta.lastFullSyncAt) : '-'}
                      {' · '}
                      Last delta sync: {localMeta.lastDeltaSyncAt ? formatGstDateTime(localMeta.lastDeltaSyncAt) : 'Not run yet'}
                      {deltaEntries.length > 0
                        ? ` · Delta fields: ${deltaEntries.map(([k, f]) => `${k}→${f}`).join(', ')}`
                        : ' · Delta fields: auto-detect on next sync'}
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {data.elite3eLocalSyncMeta?.hasLocalSnapshot && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRunThreeESync('full')}
                  className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Force Full Sync
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => handleRunThreeESync('auto')}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>
                  {syncJobState?.running
                    ? `Syncing (${syncJobState.syncType === 'delta' ? 'Delta' : 'Full'})…`
                    : data.elite3eLocalSyncMeta?.hasLocalSnapshot
                      ? 'Run Delta Sync'
                      : 'Run Full Sync'}
                </span>
              </button>
            </div>
          </div>

          {syncJobState?.running && (
            <div className="p-3 bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 rounded-lg text-xs text-sky-900 dark:text-sky-200 flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>
                Running unified Elite 3E {syncJobState.syncType === 'delta' ? 'Delta' : 'Full'} Sync -{' '}
                {syncJobState.stage === 'linked_tables'
                  ? 'Syncing Client Listing (KYC/Expiry/PEP) & Billing/Activity tables…'
                  : 'Syncing Master Catalog (Clients, Matters, Parties, Timekeepers, AR)…'}
                {syncJobState.startedAt ? ` (started ${formatGstDateTime(syncJobState.startedAt)})` : ''}
                {syncJobState.correlationId ? ` · ${syncJobState.correlationId}` : ''}. Results will appear automatically when finished.
              </span>
            </div>
          )}

          {unifiedOverview && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  1 · Master Catalog
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {unifiedOverview.masterCatalog.totalRecords.toLocaleString()} records
                </div>
                <div className="text-[11px] font-mono text-slate-500 leading-relaxed">
                  {unifiedOverview.masterCatalog.counts.clients.toLocaleString()} clients ·{' '}
                  {unifiedOverview.masterCatalog.counts.matters.toLocaleString()} matters ·{' '}
                  {unifiedOverview.masterCatalog.counts.parties.toLocaleString()} entities ·{' '}
                  {unifiedOverview.masterCatalog.counts.timekeepers.toLocaleString()} timekeepers ·{' '}
                  {unifiedOverview.masterCatalog.counts.arBilling.toLocaleString()} AR
                </div>
                <div className="text-[10px] text-slate-400">
                  {unifiedOverview.masterCatalog.syncedAtUtc
                    ? `Updated ${formatGstDateTime(unifiedOverview.masterCatalog.syncedAtUtc)}`
                    : 'Not synced yet'}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  2 · Client Listing (KYC / Expiry / PEP)
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {(
                    unifiedOverview.listing.clientsCount +
                    unifiedOverview.listing.personsCount +
                    unifiedOverview.listing.organizationsCount
                  ).toLocaleString()}{' '}
                  records
                </div>
                <div className="text-[11px] font-mono text-slate-500 leading-relaxed">
                  {unifiedOverview.listing.clientsCount.toLocaleString()} clients ·{' '}
                  {unifiedOverview.listing.personsCount.toLocaleString()} persons ·{' '}
                  {unifiedOverview.listing.organizationsCount.toLocaleString()} organizations
                </div>
                <div className="text-[10px] text-slate-400">
                  {unifiedOverview.listing.lastDeltaSyncAt || unifiedOverview.listing.lastFullSyncAt
                    ? `Updated ${formatGstDateTime(unifiedOverview.listing.lastDeltaSyncAt || unifiedOverview.listing.lastFullSyncAt!)}`
                    : 'Not synced yet'}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  3 · Billing &amp; Activity Intelligence
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {unifiedOverview.businessIntel
                    ? `${unifiedOverview.businessIntel.counts.invoices.toLocaleString()} invoices / AR`
                    : 'Unavailable'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 leading-relaxed">
                  {unifiedOverview.businessIntel
                    ? `${unifiedOverview.businessIntel.counts.matters.toLocaleString()} matters · ${unifiedOverview.businessIntel.counts.payors.toLocaleString()} payors · ${unifiedOverview.businessIntel.counts.sites.toLocaleString()} sites · ${unifiedOverview.businessIntel.counts.addresses.toLocaleString()} addr · ${unifiedOverview.businessIntel.counts.receipts.toLocaleString()} rcpt · ${unifiedOverview.businessIntel.counts.timecards.toLocaleString()} tc`
                    : 'No intelligence snapshot loaded'}
                </div>
                <div className="text-[10px] text-slate-400">
                  {unifiedOverview.businessIntel?.lastSyncedAt
                    ? `Updated ${formatGstDateTime(unifiedOverview.businessIntel.lastSyncedAt)}`
                    : 'Not synced yet'}
                </div>
              </div>

              <div className="md:col-span-3 text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2">
                <span className="font-medium text-slate-700 dark:text-slate-300">Linked pages using this single sync connection:</span>{' '}
                {unifiedOverview.linkedPages.join(' · ')}
              </div>
            </div>
          )}

          {data.threeECatalog?.warnings && data.threeECatalog.warnings.length > 0 && (
            <div className="p-3 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 rounded-lg text-[11px] text-amber-900 dark:text-amber-300 space-y-1">
              <div className="font-semibold">Live Sync Warnings ({data.threeECatalog.warnings.length}):</div>
              {data.threeECatalog.warnings.map((w, idx) => (
                <div key={idx} className="font-mono break-words">
                  • {w}
                </div>
              ))}
            </div>
          )}

          {data.threeECatalog?.discoveredEntitySets && data.threeECatalog.discoveredEntitySets.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-500">
                Discovered OData Preview EntitySets ({data.threeECatalog.discoveredEntitySets.length})
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                {data.threeECatalog.discoveredEntitySets.map((es) => (
                  <span
                    key={es}
                    className="px-2 py-0.5 text-[11px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                  >
                    {es}
                  </span>
                ))}
              </div>
            </div>
          )}

          {data.threeECatalog && (() => {
            const q = threeESearch.trim().toLowerCase();
            const filteredClients = q
              ? data.threeECatalog.clients.filter((c) =>
                  `${c.clientNumber} ${c.nameEn} ${c.nameAr ?? ''} ${c.primaryOfficeCode} ${c.responsibleTimekeeperId} ${c.status}`
                    .toLowerCase()
                    .includes(q)
                )
              : data.threeECatalog.clients;
            const filteredMatters = q
              ? data.threeECatalog.matters.filter((m) =>
                  `${m.matterNumber} ${m.clientNumber} ${m.title} ${m.practiceCode} ${m.officeCode} ${m.status}`
                    .toLowerCase()
                    .includes(q)
                )
              : data.threeECatalog.matters;
            const filteredParties = q
              ? data.threeECatalog.parties.filter((p) =>
                  `${p.threeEPartyId} ${p.nameEn} ${p.nameAr ?? ''} ${p.tradeLicenseOrPassport ?? ''} ${p.jurisdiction}`
                    .toLowerCase()
                    .includes(q)
                )
              : data.threeECatalog.parties;
            const filteredTimekeepers = q
              ? data.threeECatalog.timekeepers.filter((tk) =>
                  `${tk.timekeeperId} ${tk.displayName} ${tk.title} ${tk.officeCode} ${tk.practiceCode}`
                    .toLowerCase()
                    .includes(q)
                )
              : data.threeECatalog.timekeepers;
            const filteredAr = q
              ? data.threeECatalog.arBilling.filter((ar) =>
                  `${ar.clientNumber} ${ar.matterNumber}`.toLowerCase().includes(q)
                )
              : data.threeECatalog.arBilling;

            const activeTotal =
              threeETab === 'clients'
                ? filteredClients.length
                : threeETab === 'matters'
                  ? filteredMatters.length
                  : threeETab === 'parties'
                    ? filteredParties.length
                    : threeETab === 'timekeepers'
                      ? filteredTimekeepers.length
                      : threeETab === 'ar'
                        ? filteredAr.length
                        : 0;
            const totalPages = Math.max(1, Math.ceil(activeTotal / THREE_E_PAGE_SIZE));
            const safePage = Math.min(threeEPage, totalPages);
            const sliceStart = (safePage - 1) * THREE_E_PAGE_SIZE;
            const sliceEnd = sliceStart + THREE_E_PAGE_SIZE;

            return (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 p-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['clients', `Clients (${data.threeECatalog.clients.length.toLocaleString()})`],
                      ['matters', `Matters (${data.threeECatalog.matters.length.toLocaleString()})`],
                      ['parties', `3E Parties (${data.threeECatalog.parties.length.toLocaleString()})`],
                      ['timekeepers', `Timekeepers (${data.threeECatalog.timekeepers.length.toLocaleString()})`],
                      ['offices', `Offices & Practices (${(data.threeECatalog.offices.length + data.threeECatalog.practices.length).toLocaleString()})`],
                      ['ar', `AR & Billing Status (${data.threeECatalog.arBilling.length.toLocaleString()})`],
                    ] as const
                  ).map(([tId, tLabel]) => (
                    <button
                      key={tId}
                      type="button"
                      onClick={() => {
                        setThreeETab(tId);
                        setThreeEPage(1);
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        threeETab === tId
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {tLabel}
                    </button>
                  ))}
                </div>
                {threeETab !== 'offices' && (
                  <input
                    type="text"
                    value={threeESearch}
                    onChange={(e) => {
                      setThreeESearch(e.target.value);
                      setThreeEPage(1);
                    }}
                    placeholder="Filter synced rows..."
                    className="px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded w-52"
                  />
                )}
              </div>

              <div className="overflow-x-auto">
                {threeETab === 'clients' && (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">3E Client #</th>
                        <th className="py-2.5 px-4 font-medium">{showArabicFields ? 'English Name' : 'Client Name'}</th>
                        {showArabicFields && <th className="py-2.5 px-4 font-medium text-right">Arabic Name</th>}
                        <th className="py-2.5 px-4 font-medium">Office</th>
                        <th className="py-2.5 px-4 font-medium">Resp. TK</th>
                        <th className="py-2.5 px-4 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredClients.slice(sliceStart, sliceEnd).map((c, idx) => (
                        <tr key={`${c.clientNumber}-${idx}`}>
                          <td className="py-2.5 px-4 font-mono">{c.clientNumber}</td>
                          <td className="py-2.5 px-4 font-medium">{c.nameEn}</td>
                          {showArabicFields && <td className="py-2.5 px-4 text-right" dir="rtl">{c.nameAr ?? '-'}</td>}
                          <td className="py-2.5 px-4 font-mono">{c.primaryOfficeCode}</td>
                          <td className="py-2.5 px-4 font-mono">{c.responsibleTimekeeperId}</td>
                          <td className="py-2.5 px-4 text-emerald-700 dark:text-emerald-400">{c.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {threeETab === 'matters' && (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Matter #</th>
                        <th className="py-2.5 px-4 font-medium">Client #</th>
                        <th className="py-2.5 px-4 font-medium">Title</th>
                        <th className="py-2.5 px-4 font-medium">Practice / Office</th>
                        <th className="py-2.5 px-4 font-medium">Open Date</th>
                        <th className="py-2.5 px-4 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredMatters.slice(sliceStart, sliceEnd).map((m, idx) => (
                        <tr key={`${m.matterNumber}-${idx}`}>
                          <td className="py-2.5 px-4 font-mono">{m.matterNumber}</td>
                          <td className="py-2.5 px-4 font-mono">{m.clientNumber}</td>
                          <td className="py-2.5 px-4 font-medium">{m.title}</td>
                          <td className="py-2.5 px-4 font-mono">{m.practiceCode} · {m.officeCode}</td>
                          <td className="py-2.5 px-4 font-mono tabular-nums">{m.openDate}</td>
                          <td className="py-2.5 px-4">{m.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {threeETab === 'parties' && (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">3E Party ID</th>
                        <th className="py-2.5 px-4 font-medium">{showArabicFields ? 'English Name' : 'Party Name'}</th>
                        {showArabicFields && <th className="py-2.5 px-4 font-medium text-right">Arabic Name</th>}
                        <th className="py-2.5 px-4 font-medium">Identifier</th>
                        <th className="py-2.5 px-4 font-medium">Jurisdiction</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredParties.slice(sliceStart, sliceEnd).map((p, idx) => (
                        <tr key={`${p.threeEPartyId}-${idx}`}>
                          <td className="py-2.5 px-4 font-mono">{p.threeEPartyId}</td>
                          <td className="py-2.5 px-4 font-medium">{p.nameEn}</td>
                          {showArabicFields && <td className="py-2.5 px-4 text-right" dir="rtl">{p.nameAr ?? '-'}</td>}
                          <td className="py-2.5 px-4 font-mono">{p.tradeLicenseOrPassport ?? '-'}</td>
                          <td className="py-2.5 px-4">{p.jurisdiction}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {threeETab === 'timekeepers' && (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">TK ID</th>
                        <th className="py-2.5 px-4 font-medium">Display Name</th>
                        <th className="py-2.5 px-4 font-medium">Title</th>
                        <th className="py-2.5 px-4 font-medium">Office</th>
                        <th className="py-2.5 px-4 font-medium">Practice</th>
                        <th className="py-2.5 px-4 font-medium">Active</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredTimekeepers.slice(sliceStart, sliceEnd).map((tk, idx) => (
                        <tr key={`${tk.timekeeperId}-${idx}`}>
                          <td className="py-2.5 px-4 font-mono">{tk.timekeeperId}</td>
                          <td className="py-2.5 px-4 font-medium">{tk.displayName}</td>
                          <td className="py-2.5 px-4">{tk.title}</td>
                          <td className="py-2.5 px-4 font-mono">{tk.officeCode}</td>
                          <td className="py-2.5 px-4 font-mono">{tk.practiceCode}</td>
                          <td className="py-2.5 px-4">{tk.active ? 'Active' : 'Inactive'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {threeETab === 'offices' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
                    <div className="p-4 space-y-2">
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Offices</div>
                      {data.threeECatalog.offices.map((o) => (
                        <div key={o.officeCode} className="flex justify-between text-xs py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                          <span>{o.officeName} ({o.jurisdiction})</span>
                          <span className="font-mono text-slate-500">{o.officeCode}</span>
                        </div>
                      ))}
                    </div>
                    <div className="p-4 space-y-2">
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Practices</div>
                      {data.threeECatalog.practices.map((pr) => (
                        <div key={pr.practiceCode} className="flex justify-between text-xs py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                          <span>{pr.practiceName} ({pr.amlDefaultInScope ? 'AML In-Scope' : 'Outside AML Default'})</span>
                          <span className="font-mono text-slate-500">{pr.practiceCode}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {threeETab === 'ar' && (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Client #</th>
                        <th className="py-2.5 px-4 font-medium">Matter #</th>
                        <th className="py-2.5 px-4 font-medium text-right">Unbilled WIP</th>
                        <th className="py-2.5 px-4 font-medium text-right">AR Balance</th>
                        <th className="py-2.5 px-4 font-medium text-right">Overdue Days</th>
                        <th className="py-2.5 px-4 font-medium">Credit Hold</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                      {filteredAr.slice(sliceStart, sliceEnd).map((ar, idx) => (
                        <tr key={`${ar.clientNumber}-${ar.matterNumber}-${idx}`}>
                          <td className="py-2.5 px-4 font-mono">{ar.clientNumber}</td>
                          <td className="py-2.5 px-4 font-mono">{ar.matterNumber}</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatAed(ar.unbilledWipAed)}</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatAed(ar.arBalanceAed)}</td>
                          <td className="py-2.5 px-4 text-right font-mono">{ar.overdueDays}</td>
                          <td className="py-2.5 px-4">
                            {ar.creditHold ? (
                              <span className="text-red-600 dark:text-red-400 font-semibold">Credit Hold Active</span>
                            ) : (
                              <span className="text-emerald-700 dark:text-emerald-400">Clear</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {threeETab !== 'offices' && activeTotal > THREE_E_PAGE_SIZE && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-400">
                  <span className="tabular-nums">
                    Showing {(sliceStart + 1).toLocaleString()}–{Math.min(sliceEnd, activeTotal).toLocaleString()} of {activeTotal.toLocaleString()}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setThreeEPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <span className="font-mono tabular-nums">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setThreeEPage((p) => Math.min(totalPages, p + 1))}
                      className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
            );
          })()}

          {data.threeESyncRuns.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Recent 3E Sync Runs
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {data.threeESyncRuns.slice(0, 6).map((run) => {
                  const isOpen = expandedSyncRunId === run.id;
                  const statusLower = String(run.status ?? '').toLowerCase();
                  const statusTone = statusLower.includes('fail') || statusLower.includes('error')
                    ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                    : statusLower.includes('warn') || statusLower.includes('partial')
                      ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
                  return (
                    <div key={run.id} className="py-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-medium capitalize ${statusTone}`}>
                          {run.status}
                        </span>
                        <button
                          type="button"
                          onClick={() => setExpandedSyncRunId(isOpen ? null : run.id)}
                          aria-expanded={isOpen}
                          aria-label="Toggle 3E sync run details"
                          title="View sync run details"
                          className={`inline-flex items-center justify-center w-5 h-5 rounded-full border transition-colors ${
                            isOpen
                              ? 'bg-[#1E3A5F] text-white border-[#1E3A5F] dark:bg-sky-500 dark:border-sky-500'
                              : 'bg-slate-50 text-slate-500 border-slate-200 hover:text-slate-800 hover:border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:text-white'
                          }`}
                        >
                          <Info className="w-3 h-3" />
                        </button>
                      </div>
                      {isOpen && (
                        <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                          <span className="font-mono">
                            {run.correlationId} · {run.idempotencyKey}
                          </span>
                          <span className="tabular-nums">
                            {run.recordsSynced} records · {run.createdBy} · {formatGstDateTime(run.createdAt)}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
