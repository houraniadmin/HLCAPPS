import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileWarning,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiRequest,
  type BootstrapPayload,
  fetchApiBlob,
  formatAed,
  formatGstDateTime,
} from '../lib/api';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';
import { userHasAnyRole, userHasRole } from '../lib/roles';
import type {
  DocumentRenewalRequest,
  KycDocReviewStatus,
  KycDocType,
} from '../types/domain';

function safeExternalUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

const DOC_TYPE_LABELS: Record<KycDocType, string> = {
  emirates_id: 'Emirates ID',
  passport: 'Passport',
  trade_license_cr: 'Trade License / CR',
  visa: 'Residence Visa',
  sof_statement: 'Source of Funds / Wealth',
  moa_aoa: 'MOA / AOA',
  ubo_chart: 'UBO Chart',
  other: 'Other KYC Doc',
};

type CalendarExpiryStatus =
  | 'expired'
  | 'this_month'
  | 'next_month'
  | 'valid'
  | 'no_expiry';

type ClientTypeTab = 'all' | 'Person' | 'Organization';
type QuickChip =
  | 'all'
  | 'expired'
  | 'this_month'
  | 'next_month'
  | 'valid'
  | 'missing_expiry';

interface DirectoryRow {
  rowKey: string;
  source: '3e_synced' | 'local_intake';
  entityNumber: string;
  clientNumber: string;
  nameEn: string;
  nameAr: string;
  partnerId: string;
  partnerName: string;
  creationDate: string;
  clientType: 'Person' | 'Organization';
  docNumber: string;
  documentExpiry: string;
  daysUntilExpiry: number | null;
  status: string;
  expiryStatus: CalendarExpiryStatus;
  nbiArchiveCode: string;
  sharepointFolderPath: string;
  sharepointFolderUrl: string;
  partyId: string;
  requestId: string;
  referenceNumber: string;
  openRenewalsCount: number;
  hasCountry: boolean;
  country: string;
}

interface DirectoryPayload {
  syncedAtUtc: string | null;
  threeEClientsCount?: number;
  canonicalPartiesIncludedCount?: number;
  elite3ePreviewReady?: boolean;
  elite3ePreviewReason?: string | null;
  kpis: {
    totalClients: number;
    activeClients: number;
    expiredDocuments: number;
    expiringThisMonth: number;
    expiringNextMonth: number;
  };
  totalMatching: number;
  page: number;
  pageSize: number;
  hasCountryField: boolean;
  rows: DirectoryRow[];
}

interface TrackedDocItem {
  id: string;
  sourceKind: 'stored_doc' | 'checklist_missing';
  requestId?: string;
  referenceNumber?: string;
  clientName: string;
  threeEClientNumber?: string;
  nbiArchiveCode?: string;
  responsiblePartnerId?: string;
  responsiblePartnerName?: string;
  assignedEaId?: string;
  uploadedByEaId?: string;
  docId?: string;
  docType: KycDocType;
  documentName: string;
  fileName?: string;
  holderName?: string;
  documentNumber?: string;
  expiryDate?: string;
  daysUntilExpiry: number | null;
  expiryStatus: 'expired' | 'expiring_soon' | 'valid' | 'no_expiry' | 'missing';
  reviewStatus?: KycDocReviewStatus;
  sharepointFolderPath?: string;
  sharepointUrl?: string;
  required?: boolean;
  rationale?: string;
  activeRenewalId?: string;
  activeRenewalStatus?: DocumentRenewalRequest['status'];
}

interface ClientDossier {
  clientNumber?: string;
  nameEn: string;
  nameAr?: string;
  clientStatus: string;
  primaryOfficeCode: string;
  partyType: string;
  clientType: string;
  country: string;
  industry: string;
  countryRisk: string;
  industryRisk: string;
  ownershipComplexity: string;
  identifiers: Record<string, string | undefined>;
  ownersCount: number;
  nbiArchiveCode?: string;
  sharepointFolderPath?: string;
  sharepointFolderUrl?: string;
  partyId?: string;
  requestId?: string;
  referenceNumber?: string;
  threeESyncedAtUtc: string | null;
  responsibleTimekeeper: {
    timekeeperId: string;
    displayName: string;
    title: string;
    officeCode: string;
    practiceCode: string;
    active: boolean;
  } | null;
  responsiblePartnerId: string;
  responsiblePartnerName: string;
  primaryEaId?: string;
  mappedEaIds: string[];
  arSummary: {
    unbilledWipAed: number;
    arBalanceAed: number;
    overdueDays: number;
    creditHold: boolean;
  } | null;
  matters: Array<{
    matterNumber: string;
    clientNumber: string;
    title: string;
    practiceCode: string;
    officeCode: string;
    openDate: string;
    status: string;
  }>;
  linkedRequests: Array<{
    id: string;
    referenceNumber: string;
    title: string;
    state: string;
    threeEMatterNumber?: string;
    riskBand?: string;
  }>;
  summary: {
    expired: number;
    expiringSoon: number;
    valid: number;
    noExpiry: number;
    missing: number;
    openRenewals: number;
  };
  applicableDocuments: TrackedDocItem[];
  existingRenewals: DocumentRenewalRequest[];
  listingDetails?: {
    entityNo: number | null;
    nationality: string;
    pep: 'Yes' | 'No' | 'Unknown';
    placeOfBirth: string;
    orgType: string;
    tax1: string;
    ssNumber: string;
    crNumber: string;
    e3ChangedAt: string;
    expiryDate: string;
    expiryStatus: string;
  } | null;
}

interface RenewalOverviewPayload {
  summary: {
    soonThresholdDays: number;
    totalRenewals: number;
    pendingUploadCount: number;
    rejectedReuploadCount: number;
    uploadedPendingKycCount: number;
    verifiedCount: number;
  };
  renewals: DocumentRenewalRequest[];
  trackedDocuments: TrackedDocItem[];
}

function CalendarExpiryPill({ status }: { status: CalendarExpiryStatus }) {
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded border border-red-300 bg-red-50 text-[11px] font-medium text-red-700 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300 whitespace-nowrap">
        Expired
      </span>
    );
  }
  if (status === 'this_month') {
    return (
      <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded border border-amber-300 bg-amber-50 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300 whitespace-nowrap">
        This Month
      </span>
    );
  }
  if (status === 'next_month') {
    return (
      <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded border border-sky-300 bg-sky-50 text-[11px] font-medium text-sky-800 dark:bg-sky-950/40 dark:border-sky-800 dark:text-sky-300 whitespace-nowrap">
        Next Month
      </span>
    );
  }
  if (status === 'valid') {
    return (
      <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded border border-emerald-300 bg-emerald-50 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300 whitespace-nowrap">
        Valid
      </span>
    );
  }
  return (
    <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded border border-stone-300 bg-white text-[11px] font-normal text-stone-600 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-400 whitespace-nowrap">
      No expiry date
    </span>
  );
}

function DocExpiryBadge({
  status,
  days,
}: {
  status: TrackedDocItem['expiryStatus'];
  days: number | null;
}) {
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-300 bg-red-50 text-[11px] font-medium text-red-700 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300">
        <FileWarning className="w-3 h-3" />
        Expired{days !== null ? ` (${Math.abs(days)}d ago)` : ''}
      </span>
    );
  }
  if (status === 'expiring_soon') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-300 bg-amber-50 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300">
        <Clock className="w-3 h-3" />
        Expiring Soon{days !== null ? ` (${days}d)` : ''}
      </span>
    );
  }
  if (status === 'missing') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded border border-stone-300 bg-stone-100 text-[11px] font-medium text-stone-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300">
        Missing on File
      </span>
    );
  }
  if (status === 'valid') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-300 bg-emerald-50 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300">
        <CheckCircle2 className="w-3 h-3" />
        Valid{days !== null ? ` (${days}d)` : ''}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded border border-stone-300 bg-white text-[11px] text-stone-500 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-400">
      No expiry date
    </span>
  );
}

const PAGE_SIZE = 50;

export function DocumentRenewalQueuePanel({
  data,
  onRefresh,
}: {
  data: BootstrapPayload;
  onRefresh: () => void;
}) {
  const mappings = data.partnerEaMappings ?? [];
  const allEas = useMemo(
    () => data.personas.filter((p) => userHasRole(p, 'executive_assistant')),
    [data.personas]
  );
  const canRaise = userHasAnyRole(data.activeUser, [
    'kyc_analyst',
    'compliance_mlro',
    'general_counsel',
    'conflicts_counsel',
    'responsible_partner',
    'it_admin',
  ]);
  const isEa = userHasRole(data.activeUser, 'executive_assistant');
  const canSync3E = userHasAnyRole(data.activeUser, [
    'it_admin',
    'compliance_mlro',
    'general_counsel',
    'finance',
    'conflicts_analyst',
    'conflicts_counsel',
    'kyc_analyst',
    'responsible_partner',
  ]);
  const [syncing3E, setSyncing3E] = useState(false);

  // Top mode: directory (All Clients / Person / Organization) vs EA Upload Queue
  const [surface, setSurface] = useState<'directory' | 'ea_queue'>('directory');
  const [clientTypeTab, setClientTypeTab] = useState<ClientTypeTab>('all');
  const [quickChip, setQuickChip] = useState<QuickChip>('all');
  const [attentionOnly, setAttentionOnly] = useState(false);

  // Filter inputs
  const [searchText, setSearchText] = useState('');
  const [entityNumber, setEntityNumber] = useState('');
  const [clientName, setClientName] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [expiryFrom, setExpiryFrom] = useState('');
  const [expiryTo, setExpiryTo] = useState('');
  const [clientStatus, setClientStatus] = useState('Any');
  const [expiryStatusFilter, setExpiryStatusFilter] = useState('Any');
  const [page, setPage] = useState(1);

  // Directory data
  const [directory, setDirectory] = useState<DirectoryPayload | null>(null);
  const [dirLoading, setDirLoading] = useState(false);
  const [exportingMode, setExportingMode] = useState<'standard' | 'followup' | null>(null);

  // Checked rows in directory table (for bulk renewal creation)
  const [checkedRowKeys, setCheckedRowKeys] = useState<Set<string>>(new Set());
  const [bulkEaId, setBulkEaId] = useState('');
  const [bulkDueDate, setBulkDueDate] = useState(
    new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10)
  );
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  // Client Dossier Overlay / Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dossier, setDossier] = useState<ClientDossier | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(new Set());
  const [archiveYear, setArchiveYear] = useState<number>(new Date().getUTCFullYear());
  const [dueDate, setDueDate] = useState(
    new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10)
  );
  const [notes, setNotes] = useState('');
  const [eaFilter, setEaFilter] = useState('');
  const [selectedEaId, setSelectedEaId] = useState('');

  // EA Upload Queue data
  const [overview, setOverview] = useState<RenewalOverviewPayload | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [queueFilter, setQueueFilter] = useState<'all' | 'pending' | 'rejected_reupload' | 'uploaded' | 'verified'>('all');
  const [queueSearch, setQueueSearch] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const buildFilterQueryParams = useCallback(
    (includePaging: boolean) => {
      const params = new URLSearchParams();
      if (clientTypeTab !== 'all') params.set('clientType', clientTypeTab);
      if (quickChip !== 'all') params.set('quick', quickChip);
      if (attentionOnly) params.set('attentionOnly', '1');
      if (searchText.trim()) params.set('q', searchText.trim());
      if (entityNumber.trim()) params.set('entityNumber', entityNumber.trim());
      if (clientName.trim()) params.set('clientName', clientName.trim());
      if (createdFrom) params.set('createdFrom', createdFrom);
      if (createdTo) params.set('createdTo', createdTo);
      if (expiryFrom) params.set('expiryFrom', expiryFrom);
      if (expiryTo) params.set('expiryTo', expiryTo);
      if (clientStatus && clientStatus !== 'Any') params.set('clientStatus', clientStatus);
      if (expiryStatusFilter && expiryStatusFilter !== 'Any') {
        params.set('expiryStatus', expiryStatusFilter);
      }
      if (includePaging) {
        params.set('page', String(page));
        params.set('pageSize', String(PAGE_SIZE));
      }
      return params;
    },
    [
      clientTypeTab,
      quickChip,
      attentionOnly,
      searchText,
      entityNumber,
      clientName,
      createdFrom,
      createdTo,
      expiryFrom,
      expiryTo,
      clientStatus,
      expiryStatusFilter,
      page,
    ]
  );

  const loadDirectory = useCallback(async () => {
    setDirLoading(true);
    try {
      const params = buildFilterQueryParams(true);
      const res = await apiRequest<DirectoryPayload>(
        `/api/renewals/directory?${params.toString()}`,
        data.activeUser.id
      );
      setDirectory(res);
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setDirLoading(false);
    }
  }, [buildFilterQueryParams, data.activeUser.id]);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const res = await apiRequest<RenewalOverviewPayload>(
        '/api/renewals/overview?soonDays=30',
        data.activeUser.id
      );
      setOverview(res);
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setOverviewLoading(false);
    }
  }, [data.activeUser.id]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadDirectory();
    }, 180);
    return () => clearTimeout(t);
  }, [loadDirectory]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Reset to page 1 when filters change
  const resetToPage1 = () => setPage(1);

  const clearAllFilters = () => {
    setQuickChip('all');
    setAttentionOnly(false);
    setSearchText('');
    setEntityNumber('');
    setClientName('');
    setCreatedFrom('');
    setCreatedTo('');
    setExpiryFrom('');
    setExpiryTo('');
    setClientStatus('Any');
    setExpiryStatusFilter('Any');
    setPage(1);
    setCheckedRowKeys(new Set());
  };

  const handleKpiClick = (kpi: 'total' | 'active' | 'expired' | 'this_month' | 'next_month') => {
    setSurface('directory');
    setPage(1);
    if (kpi === 'total') {
      setQuickChip('all');
      setClientStatus('Any');
      setExpiryStatusFilter('Any');
      setAttentionOnly(false);
    } else if (kpi === 'active') {
      setQuickChip('all');
      setExpiryStatusFilter('Any');
      setAttentionOnly(false);
      setClientStatus('Open');
    } else if (kpi === 'expired') {
      setQuickChip('expired');
      setExpiryStatusFilter('Any');
      setClientStatus('Any');
    } else if (kpi === 'this_month') {
      setQuickChip('this_month');
      setExpiryStatusFilter('Any');
      setClientStatus('Any');
    } else if (kpi === 'next_month') {
      setQuickChip('next_month');
      setExpiryStatusFilter('Any');
      setClientStatus('Any');
    }
  };

  const handleExport = async (mode: 'standard' | 'followup') => {
    setExportingMode(mode);
    setFeedback(null);
    try {
      const params = buildFilterQueryParams(false);
      params.set('mode', mode);
      const { blob } = await fetchApiBlob(
        `/api/renewals/export?${params.toString()}`,
        data.activeUser.id
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download =
        mode === 'followup'
          ? `client-followup-expiry-${stamp}.csv`
          : `client-expiry-directory-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        msg:
          mode === 'followup'
            ? 'Client Follow-up CSV exported and recorded in the audit log. Contact columns are intentionally left blank.'
            : 'Filtered directory CSV exported and recorded in the audit log.',
      });
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setExportingMode(null);
    }
  };

  const openClientDossier = useCallback(
    async (row: { clientNumber?: string; requestId?: string; partyId?: string }) => {
      setDrawerOpen(true);
      setDossierLoading(true);
      setDossier(null);
      setFeedback(null);
      try {
        const params = new URLSearchParams({ soonDays: '30' });
        if (row.clientNumber) params.set('clientNumber', row.clientNumber);
        if (row.requestId) params.set('requestId', row.requestId);
        if (row.partyId) params.set('partyId', row.partyId);
        const res = await apiRequest<{ dossier: ClientDossier }>(
          `/api/renewals/client-lookup?${params.toString()}`,
          data.activeUser.id
        );
        setDossier(res.dossier);
        const autoIds = new Set<string>();
        for (const doc of res.dossier.applicableDocuments) {
          if (
            doc.activeRenewalId &&
            ['pending', 'rejected_reupload', 'uploaded'].includes(doc.activeRenewalStatus ?? '')
          ) {
            continue;
          }
          if (
            doc.expiryStatus === 'expired' ||
            doc.expiryStatus === 'expiring_soon' ||
            (doc.expiryStatus === 'missing' && doc.required)
          ) {
            autoIds.add(doc.id);
          }
        }
        setSelectedDocIds(autoIds);
        setSelectedEaId(res.dossier.primaryEaId || '');
      } catch (e) {
        setFeedback({ type: 'error', msg: (e as Error).message });
        setDrawerOpen(false);
      } finally {
        setDossierLoading(false);
      }
    },
    [data.activeUser.id]
  );

  // Split EAs into Mapped to Responsible Partner vs All Other Executive Assistants
  const { mappedEas, otherEas } = useMemo(() => {
    const partnerId = dossier?.responsiblePartnerId ?? '';
    const activeForPartner = mappings.filter(
      (m) => m.partnerUserId === partnerId && m.status === 'active'
    );
    const mappedIds = new Set(activeForPartner.map((m) => m.eaUserId));
    const q = eaFilter.trim().toLowerCase();
    const mapped = activeForPartner
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map((m) => {
        const u = allEas.find((x) => x.id === m.eaUserId);
        return u ? { user: u, isPrimary: m.isPrimary } : null;
      })
      .filter((x): x is { user: (typeof allEas)[number]; isPrimary: boolean } => Boolean(x));
    const others = allEas
      .filter((u) => !mappedIds.has(u.id))
      .filter(
        (u) =>
          !q ||
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.office.toLowerCase().includes(q)
      );
    return { mappedEas: mapped, otherEas: others };
  }, [allEas, mappings, dossier, eaFilter]);

  const previewFolderPath = useMemo(() => {
    if (dossier?.sharepointFolderPath) return dossier.sharepointFolderPath;
    const arc = dossier?.nbiArchiveCode || 'NBI-Arc (auto)';
    const segment =
      dossier?.clientNumber ||
      (dossier?.referenceNumber ? `PENDING-${dossier.referenceNumber}` : 'CLIENT-NO');
    return `/${arc}/${segment}/KYC/${archiveYear}/`;
  }, [dossier, archiveYear]);

  const toggleDocSelect = (id: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectByPreset = (preset: 'risk' | 'missing' | 'all' | 'none') => {
    if (!dossier) return;
    if (preset === 'none') {
      setSelectedDocIds(new Set());
      return;
    }
    const next = new Set<string>();
    for (const d of dossier.applicableDocuments) {
      if (preset === 'all') next.add(d.id);
      else if (preset === 'missing' && d.expiryStatus === 'missing') next.add(d.id);
      else if (preset === 'risk' && (d.expiryStatus === 'expired' || d.expiryStatus === 'expiring_soon')) {
        next.add(d.id);
      }
    }
    setSelectedDocIds(next);
  };

  const handleRaiseBatch = async () => {
    if (!dossier || selectedDocIds.size === 0) {
      setFeedback({ type: 'error', msg: 'Select one or more documents to raise renewals.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const items = dossier.applicableDocuments
        .filter((d) => selectedDocIds.has(d.id))
        .map((d) => ({
          docType: d.docType,
          documentName: d.documentName,
          sourceDocId: d.docId,
          expiryDate: d.expiryDate,
          dueDate,
          matterNumber: dossier.matters[0]?.matterNumber,
          notes: notes.trim() || undefined,
        }));
      const res = await apiRequest<{
        created: DocumentRenewalRequest[];
        skipped: Array<{ documentName: string; reason: string }>;
        sharepointFolderPath: string;
      }>('/api/renewals/batch', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          clientNumber: dossier.clientNumber,
          partyId: dossier.partyId,
          requestId: dossier.requestId,
          responsiblePartnerId: dossier.responsiblePartnerId || undefined,
          assignedEaId: selectedEaId || undefined,
          archiveYear,
          dueDate,
          notes: notes.trim() || undefined,
          items,
        }),
      });
      setNotes('');
      setFeedback({
        type: 'success',
        msg: `Created ${res.created.length} renewal request(s)${res.skipped.length ? ` (${res.skipped.length} skipped as already open)` : ''} under ${res.sharepointFolderPath}.`,
      });
      await Promise.all([
        loadOverview(),
        loadDirectory(),
        openClientDossier({
          clientNumber: dossier.clientNumber,
          requestId: dossier.requestId,
          partyId: dossier.partyId,
        }),
      ]);
      onRefresh();
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // Bulk renewal across checked rows in the table
  const handleBulkRaiseForSelectedClients = async () => {
    const rows = directory?.rows ?? [];
    const selectedRows = rows.filter((r) => checkedRowKeys.has(r.rowKey));
    if (selectedRows.length === 0) return;
    setBusy(true);
    setFeedback(null);
    let totalCreated = 0;
    let totalSkipped = 0;
    const errors: string[] = [];
    for (const r of selectedRows) {
      try {
        const res = await apiRequest<{
          created: DocumentRenewalRequest[];
          skipped: Array<{ documentName: string; reason: string }>;
        }>('/api/renewals/batch', data.activeUser.id, {
          method: 'POST',
          body: JSON.stringify({
            clientNumber: r.clientNumber || undefined,
            partyId: r.partyId || undefined,
            requestId: r.requestId || undefined,
            responsiblePartnerId: r.partnerId || undefined,
            assignedEaId: bulkEaId || undefined,
            archiveYear: new Date().getUTCFullYear(),
            dueDate: bulkDueDate,
            notes: `Bulk expiry follow-up request (${r.nameEn})`,
            items: [
              r.clientType === 'Person'
                ? {
                    docType: 'passport' as KycDocType,
                    documentName: 'Passport Copy (Valid ≥6 months)',
                    expiryDate: r.documentExpiry || undefined,
                    dueDate: bulkDueDate,
                  }
                : {
                    docType: 'trade_license_cr' as KycDocType,
                    documentName: 'Commercial Trade License / CR',
                    expiryDate: r.documentExpiry || undefined,
                    dueDate: bulkDueDate,
                  },
            ],
          }),
        });
        totalCreated += res.created.length;
        totalSkipped += res.skipped.length;
      } catch (e) {
        errors.push(`${r.nameEn}: ${(e as Error).message}`);
      }
    }
    setBusy(false);
    setBulkModalOpen(false);
    setCheckedRowKeys(new Set());
    if (errors.length > 0 && totalCreated === 0) {
      setFeedback({ type: 'error', msg: errors.slice(0, 2).join('; ') });
    } else {
      setFeedback({
        type: 'success',
        msg: `Raised ${totalCreated} renewal request(s) for ${selectedRows.length} client(s)${totalSkipped ? ` (${totalSkipped} already open)` : ''}.`,
      });
    }
    await Promise.all([loadOverview(), loadDirectory()]);
    onRefresh();
  };

  const triggerFileUpload = (renewalId: string) => {
    setUploadTargetId(renewalId);
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (file: File | null) => {
    if (!file || !uploadTargetId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
      const contentBase64 = btoa(binary);
      const res = await apiRequest<{ renewal: DocumentRenewalRequest }>(
        `/api/renewals/${uploadTargetId}/upload`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({ fileName: file.name, contentBase64 }),
        }
      );
      setFeedback({
        type: 'success',
        msg: `Uploaded ${file.name} to ${res.renewal.sharepointFolderPath ?? 'NBI-Arc folder'} for Compliance verification.`,
      });
      await Promise.all([loadOverview(), loadDirectory()]);
      onRefresh();
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setBusy(false);
      setUploadTargetId(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSync3EClients = async () => {
    setSyncing3E(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok?: boolean;
        protocolUsed?: string | null;
        dbSaved?: boolean;
        counts?: {
          clients: number;
          persons: number;
          organizations: number;
          skippedClients?: number;
          skippedPersons?: number;
          skippedOrganizations?: number;
        };
        warnings?: string[];
        error?: string;
      }>('/api/admin/elite3e/listing-sync', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ mode: 'full' }),
      });
      const warnSuffix =
        res.warnings && res.warnings.length > 0 ? ` (${res.warnings[0]})` : '';
      setFeedback({
        type: 'success',
        msg: `Synced ${(res.counts?.clients ?? 0).toLocaleString()} client(s), ${(res.counts?.persons ?? 0).toLocaleString()} person(s), and ${(res.counts?.organizations ?? 0).toLocaleString()} organization(s) via ${(res.protocolUsed ?? 'odata').toUpperCase()}. Persisted locally${res.dbSaved ? ' and to PostgreSQL' : ''}.${warnSuffix}`,
      });
      await Promise.all([loadDirectory(), loadOverview()]);
      onRefresh();
    } catch (e) {
      setFeedback({ type: 'error', msg: (e as Error).message });
    } finally {
      setSyncing3E(false);
    }
  };

  const userNameById = (id?: string) =>
    id ? data.personas.find((u) => u.id === id)?.name ?? id : 'Unassigned';

  const rows = directory?.rows ?? [];
  const kpis = directory?.kpis ?? {
    totalClients: 0,
    activeClients: 0,
    expiredDocuments: 0,
    expiringThisMonth: 0,
    expiringNextMonth: 0,
  };
  const totalMatching = directory?.totalMatching ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalMatching / PAGE_SIZE));

  const allOnPageChecked = rows.length > 0 && rows.every((r) => checkedRowKeys.has(r.rowKey));
  const toggleCheckAllOnPage = () => {
    setCheckedRowKeys((prev) => {
      const next = new Set(prev);
      if (allOnPageChecked) {
        for (const r of rows) next.delete(r.rowKey);
      } else {
        for (const r of rows) next.add(r.rowKey);
      }
      return next;
    });
  };
  const toggleCheckRow = (key: string) => {
    setCheckedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renewals = overview?.renewals ?? data.documentRenewalRequests ?? [];
  const filteredRenewals = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();
    return renewals.filter((r) => {
      if (queueFilter !== 'all' && r.status !== queueFilter) return false;
      if (!q) return true;
      return `${r.clientName} ${r.documentName} ${r.nbiArchiveCode ?? ''} ${r.matterNumber ?? ''} ${r.sharepointFolderPath ?? ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [renewals, queueFilter, queueSearch]);

  const activeKpiId =
    quickChip === 'expired'
      ? 'expired'
      : quickChip === 'this_month'
        ? 'this_month'
        : quickChip === 'next_month'
          ? 'next_month'
          : clientStatus.toLowerCase() === 'open'
            ? 'active'
            : quickChip === 'all' && clientStatus === 'Any' && expiryStatusFilter === 'Any' && !attentionOnly
              ? 'total'
              : null;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.txt"
        className="hidden"
        onChange={(e) => void handleFileSelected(e.target.files?.[0] ?? null)}
      />

      {feedback && (
        <div
          className={`px-3.5 py-2.5 rounded-md border text-xs flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
              : 'border-red-300 bg-red-50 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300'
          }`}
        >
          <span>{feedback.msg}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Top Segmented Tabs: All Clients | Person | Organization   +   EA Upload Queue */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center p-1 rounded-md bg-stone-100 dark:bg-slate-800/80 border border-stone-200 dark:border-slate-700">
          {(
            [
              ['all', 'All Clients'],
              ['Person', 'Person'],
              ['Organization', 'Organization'],
            ] as Array<[ClientTypeTab, string]>
          ).map(([id, label]) => {
            const active = surface === 'directory' && clientTypeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSurface('directory');
                  setClientTypeTab(id);
                  resetToPage1();
                }}
                className={`px-3.5 py-1.5 rounded text-xs font-medium transition-colors ${
                  active
                    ? 'bg-white dark:bg-slate-950 text-stone-900 dark:text-slate-100 shadow-sm border border-stone-200 dark:border-slate-700'
                    : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-slate-200 border border-transparent'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {directory?.syncedAtUtc && (
            <span className="hidden md:inline text-[11px] text-stone-500 dark:text-slate-400">
              3E synced {formatGstDateTime(directory.syncedAtUtc)}
            </span>
          )}
          {canSync3E && (
            <button
              type="button"
              disabled={syncing3E}
              onClick={() => void handleSync3EClients()}
              className="px-3 py-1.5 rounded-md text-xs font-medium border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-700 dark:text-slate-200 hover:bg-stone-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing3E ? 'animate-spin' : ''}`} />
              {syncing3E ? 'Syncing 3E…' : 'Sync 3E'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setSurface(surface === 'ea_queue' ? 'directory' : 'ea_queue')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
              surface === 'ea_queue'
                ? 'bg-stone-900 text-white border-stone-900 dark:bg-sky-600 dark:border-sky-500'
                : 'bg-white dark:bg-slate-900 text-stone-700 dark:text-slate-200 border-stone-300 dark:border-slate-700 hover:bg-stone-50 dark:hover:bg-slate-800'
            }`}
          >
            EA Upload Queue ({renewals.length})
          </button>
        </div>
      </div>

      {surface === 'directory' ? (
        <>
          {directory && (directory.threeEClientsCount ?? 0) === 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50/80 dark:bg-amber-950/30 dark:border-amber-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold">
                  0 Elite 3E clients synced in local/database catalog
                </div>
                <div className="text-[11px] text-amber-900/90 dark:text-amber-300/90">
                  {directory.elite3ePreviewReady
                    ? 'Showing intake requests and canonical party records only. Run a Full 3E Sync now to load all Elite 3E clients and save them persistently to PostgreSQL.'
                    : `${directory.elite3ePreviewReason || 'Elite 3E OData connection is not configured in this environment.'} Showing intake requests and canonical party records only. Configure Elite 3E under Audit, Security & Monitoring → Elite 3E Management, then run a Full 3E Sync.`}
                </div>
              </div>
              {canSync3E && (
                <button
                  type="button"
                  disabled={syncing3E}
                  onClick={() => void handleSync3EClients()}
                  className="px-3 py-1.5 rounded bg-stone-900 text-white text-xs font-medium hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 dark:bg-amber-600 dark:hover:bg-amber-500"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing3E ? 'animate-spin' : ''}`} />
                  {syncing3E ? 'Syncing…' : directory.elite3ePreviewReady ? 'Sync 3E Clients Now' : 'Retry Sync Check'}
                </button>
              )}
            </div>
          )}

          {/* 5 KPI Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {(
              [
                ['total', 'TOTAL CLIENTS', kpis.totalClients],
                ['active', 'ACTIVE CLIENTS', kpis.activeClients],
                ['expired', 'EXPIRED DOCUMENTS', kpis.expiredDocuments],
                ['this_month', 'EXPIRING THIS MONTH', kpis.expiringThisMonth],
                ['next_month', 'EXPIRING NEXT MONTH', kpis.expiringNextMonth],
              ] as const
            ).map(([id, label, value]) => {
              const isActive = activeKpiId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleKpiClick(id)}
                  className={`text-left rounded-lg bg-white dark:bg-slate-900 px-4 py-3.5 transition-all border ${
                    isActive
                      ? 'border-stone-900 dark:border-sky-400 ring-1 ring-stone-900 dark:ring-sky-400'
                      : 'border-stone-200 dark:border-slate-800 hover:border-stone-400 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="text-[10px] font-semibold tracking-wider text-stone-500 dark:text-slate-400 uppercase">
                    {label}
                  </div>
                  <div className="mt-1.5 text-[24px] leading-none font-bold text-stone-900 dark:text-slate-100 tabular-nums">
                    {value.toLocaleString()}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Quick Status Chips + Only records requiring attention */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {(
              [
                ['all', 'All'],
                ['expired', 'Expired'],
                ['this_month', 'This Month'],
                ['next_month', 'Next Month'],
                ['valid', 'Valid'],
                ['missing_expiry', 'Missing Expiry'],
              ] as Array<[QuickChip, string]>
            ).map(([id, label]) => {
              const active = quickChip === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setQuickChip(id);
                    resetToPage1();
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-stone-900 text-white border-stone-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-stone-700 dark:text-slate-300 border-stone-300 dark:border-slate-700 hover:bg-stone-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              );
            })}

            <label className="ml-1 inline-flex items-center gap-2 text-xs text-stone-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={attentionOnly}
                onChange={(e) => {
                  setAttentionOnly(e.target.checked);
                  resetToPage1();
                }}
                className="w-3.5 h-3.5 rounded border-stone-400 text-stone-900 focus:ring-stone-700"
              />
              <span>Only records requiring attention</span>
            </label>
          </div>

          {/* Search & Structured Filter Card */}
          <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-[#FCFBF9] dark:bg-slate-900 p-4 space-y-3">
            <input
              type="text"
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                resetToPage1();
              }}
              placeholder="Search entity number, client number or name..."
              className="w-full px-3 py-2 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-stone-900 dark:text-slate-100 placeholder:text-stone-400 focus:outline-none focus:border-stone-600"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Entity number
                </label>
                <input
                  type="text"
                  value={entityNumber}
                  onChange={(e) => {
                    setEntityNumber(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Client name
                </label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => {
                    setClientName(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Created from
                </label>
                <input
                  type="date"
                  value={createdFrom}
                  onChange={(e) => {
                    setCreatedFrom(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Created to
                </label>
                <input
                  type="date"
                  value={createdTo}
                  onChange={(e) => {
                    setCreatedTo(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Document expiry from
                </label>
                <input
                  type="date"
                  value={expiryFrom}
                  onChange={(e) => {
                    setExpiryFrom(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Document expiry to
                </label>
                <input
                  type="date"
                  value={expiryTo}
                  onChange={(e) => {
                    setExpiryTo(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Client status
                </label>
                <select
                  value={clientStatus}
                  onChange={(e) => {
                    setClientStatus(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="Any">Any</option>
                  <option value="Open">Open</option>
                  <option value="Active">Active</option>
                  <option value="Pending">Pending</option>
                  <option value="OnHold">OnHold</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-slate-400 mb-1">
                  Expiry status
                </label>
                <select
                  value={expiryStatusFilter}
                  onChange={(e) => {
                    setExpiryStatusFilter(e.target.value);
                    resetToPage1();
                  }}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="Any">Any</option>
                  <option value="expired">Expired</option>
                  <option value="this_month">Expiring This Month</option>
                  <option value="next_month">Expiring Next Month</option>
                  <option value="valid">Valid</option>
                  <option value="no_expiry">No expiry date</option>
                </select>
              </div>
            </div>

            {directory && !directory.hasCountryField && (
              <p className="text-[11px] text-stone-500 dark:text-slate-400">
                Country search is unavailable: 3E does not expose that field to this listing (see below).
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="text-xs text-stone-600 dark:text-slate-400 tabular-nums flex items-center gap-2">
                <span>{totalMatching.toLocaleString()} matching records</span>
                {dirLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-stone-400" />}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="px-2 py-1.5 text-xs font-medium text-stone-700 dark:text-slate-300 hover:underline"
                >
                  Clear all filters
                </button>
                <button
                  type="button"
                  disabled={exportingMode !== null}
                  onClick={() => void handleExport('standard')}
                  className="px-3.5 py-1.5 rounded bg-stone-900 hover:bg-stone-800 text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                >
                  {exportingMode === 'standard' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Export
                </button>
                <button
                  type="button"
                  disabled={exportingMode !== null}
                  onClick={() => void handleExport('followup')}
                  className="px-3.5 py-1.5 rounded border border-stone-300 bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  {exportingMode === 'followup' && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  Export for Client Follow-up
                </button>
              </div>
            </div>

            <p className="text-[11px] text-stone-500 dark:text-slate-400 leading-relaxed">
              Exports use the current tab and filters, are recorded for audit, and never email clients. Contact columns are left blank until contact mappings are confirmed.
            </p>
          </div>

          {/* Bulk Selection Bar (only visible when checkboxes ticked) */}
          {checkedRowKeys.size > 0 && (
            <div className="rounded-md border border-stone-300 dark:border-slate-700 bg-stone-100 dark:bg-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-medium text-stone-900 dark:text-slate-100">
                {checkedRowKeys.size} client{checkedRowKeys.size === 1 ? '' : 's'} selected
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCheckedRowKeys(new Set())}
                  className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-stone-700 dark:text-slate-300"
                >
                  Clear selection
                </button>
                {canRaise && (
                  <button
                    type="button"
                    onClick={() => setBulkModalOpen(true)}
                    className="px-3 py-1 rounded bg-stone-900 text-white font-medium hover:bg-stone-800 dark:bg-sky-600 dark:hover:bg-sky-500 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Raise Renewals for Selected ({checkedRowKeys.size})
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Main Checkable Client Directory Table */}
          <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#FAF9F7] dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800 text-left text-[11px] font-medium text-stone-600 dark:text-slate-400">
                    <th className="py-2.5 pl-4 pr-2 w-10">
                      <input
                        type="checkbox"
                        checked={allOnPageChecked}
                        onChange={toggleCheckAllOnPage}
                        aria-label="Select all rows on page"
                        className="w-3.5 h-3.5 rounded border-stone-400"
                      />
                    </th>
                    <th className="py-2.5 px-3">Client Name</th>
                    <th className="py-2.5 px-3">Partner</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Creation Date</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Client Type</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Doc.</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Document expiry</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                    <th className="py-2.5 pl-3 pr-4 whitespace-nowrap">Expiry Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/80 dark:divide-slate-800">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-xs text-stone-400">
                        {dirLoading ? (
                          <span className="inline-flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Loading 3E client directory…
                          </span>
                        ) : (
                          'No client records match the selected tab and filters.'
                        )}
                      </td>
                    </tr>
                  ) : (
                    rows.map((r) => {
                      const checked = checkedRowKeys.has(r.rowKey);
                      return (
                        <tr
                          key={r.rowKey}
                          onClick={() =>
                            void openClientDossier({
                              clientNumber: r.clientNumber || undefined,
                              requestId: r.requestId || undefined,
                              partyId: r.partyId || undefined,
                            })
                          }
                          className={`cursor-pointer transition-colors hover:bg-stone-50 dark:hover:bg-slate-800/60 ${
                            checked ? 'bg-stone-100/70 dark:bg-slate-800/40' : ''
                          }`}
                        >
                          <td
                            className="py-2.5 pl-4 pr-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCheckRow(r.rowKey)}
                              aria-label={`Select ${r.nameEn}`}
                              className="w-3.5 h-3.5 rounded border-stone-400"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-stone-900 dark:text-slate-100 font-medium max-w-[280px] truncate">
                            {r.nameEn}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 whitespace-nowrap">
                            {r.partnerName}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {r.creationDate || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 whitespace-nowrap">
                            {r.clientType}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {r.docNumber || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {r.documentExpiry || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 dark:text-slate-300 whitespace-nowrap">
                            {r.status}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 whitespace-nowrap">
                            <CalendarExpiryPill status={r.expiryStatus} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {totalMatching > PAGE_SIZE && (
              <div className="px-4 py-2.5 border-t border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex items-center justify-between gap-2 text-xs text-stone-600 dark:text-slate-400">
                <span className="tabular-nums">
                  Showing {((page - 1) * PAGE_SIZE + 1).toLocaleString()}–
                  {Math.min(page * PAGE_SIZE, totalMatching).toLocaleString()} of{' '}
                  {totalMatching.toLocaleString()}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Previous
                  </button>
                  <span className="px-2 tabular-nums">
                    Page {page} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        /* EA Upload Queue View */
        <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `All (${renewals.length})`],
                  ['pending', `Pending Upload (${overview?.summary.pendingUploadCount ?? 0})`],
                  ['rejected_reupload', `Rejected · Re-up (${overview?.summary.rejectedReuploadCount ?? 0})`],
                  ['uploaded', `Pending KYC (${overview?.summary.uploadedPendingKycCount ?? 0})`],
                  ['verified', `Verified (${overview?.summary.verifiedCount ?? 0})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setQueueFilter(id)}
                  className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                    queueFilter === id
                      ? 'bg-stone-900 text-white border-stone-900 dark:bg-slate-100 dark:text-slate-900'
                      : 'bg-white dark:bg-slate-900 text-stone-600 dark:text-slate-300 border-stone-300 dark:border-slate-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-56 max-w-full">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={queueSearch}
                  onChange={(e) => setQueueSearch(e.target.value)}
                  placeholder="Filter client, doc, NBI-Arc..."
                  className="w-full pl-8 pr-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadOverview()}
                className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${overviewLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>

          {filteredRenewals.length === 0 ? (
            <div className="p-8 text-center text-xs text-stone-400">
              No document renewal requests match the current filter under your role, Partner–EA mapping, and Ethical Wall policies.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#FAF9F7] dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800 text-left text-[11px] font-medium text-stone-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">Client / Document</th>
                    <th className="py-2.5 px-3">SharePoint Folder Path (NBI-Arc)</th>
                    <th className="py-2.5 px-3">Partner / Assigned EA</th>
                    <th className="py-2.5 px-3">Expiry / Due / Status</th>
                    <th className="py-2.5 px-4 text-right">Upload Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 dark:divide-slate-800">
                  {filteredRenewals.map((r) => {
                    const link = safeExternalUrl(r.sharepointUrl);
                    const isLockedToOtherEa =
                      isEa &&
                      r.status === 'rejected_reupload' &&
                      Boolean(r.uploadedByEaId) &&
                      r.uploadedByEaId !== data.activeUser.id;
                    const canUpload =
                      !isLockedToOtherEa &&
                      ['pending', 'rejected_reupload'].includes(r.status) &&
                      !userHasAnyRole(data.activeUser, ['read_only_auditor']) &&
                      (isEa || canRaise);
                    return (
                      <tr
                        key={r.id}
                        className="align-top hover:bg-stone-50/60 dark:hover:bg-slate-800/40"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-stone-900 dark:text-slate-100">
                            {r.clientName}
                          </div>
                          <div className="text-stone-700 dark:text-slate-300">{r.documentName}</div>
                          <div className="text-[10px] font-mono text-stone-500">
                            {r.nbiArchiveCode ? `${r.nbiArchiveCode} · ` : ''}Year {r.archiveYear}
                            {r.matterNumber ? ` · ${r.matterNumber}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-[11px] text-stone-800 dark:text-slate-200 break-all">
                            {r.sharepointFolderPath ?? 'Pending provisioning'}
                          </div>
                          {link && (
                            <a
                              href={link}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#1E3A5F] dark:text-sky-400 hover:underline"
                            >
                              <ExternalLink className="w-3 h-3" />
                              Open SharePoint Folder
                            </a>
                          )}
                        </td>
                        <td className="py-3 px-3 text-[11px]">
                          <div className="text-stone-800 dark:text-slate-200">
                            Partner:{' '}
                            <span className="font-medium">
                              {userNameById(r.responsiblePartnerId)}
                            </span>
                          </div>
                          <div className="text-stone-600 dark:text-slate-400">
                            EA: <span className="font-medium">{userNameById(r.assignedEaId)}</span>
                          </div>
                          {r.uploadedByEaId && (
                            <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                              Original uploader: {userNameById(r.uploadedByEaId)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-mono text-[11px] text-stone-700 dark:text-slate-300">
                            Due {r.dueDate}
                            {r.expiryDate ? ` · Exp ${r.expiryDate}` : ''}
                          </div>
                          {r.status === 'rejected_reupload' ? (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-300 bg-red-50 dark:bg-red-950/40 text-[10px] font-semibold text-red-700 dark:text-red-300">
                              <AlertTriangle className="w-3 h-3" />
                              Rejected · Re-upload
                            </span>
                          ) : r.status === 'uploaded' ? (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded border border-sky-300 bg-sky-50 dark:bg-sky-950/40 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                              <CheckCircle2 className="w-3 h-3" />
                              Uploaded · Pending KYC
                            </span>
                          ) : r.status === 'verified' ? (
                            <span className="mt-1 inline-flex items-center px-2 py-0.5 rounded border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              Verified
                            </span>
                          ) : (
                            <span className="mt-1 inline-flex items-center px-2 py-0.5 rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                              Pending Upload
                            </span>
                          )}
                          {r.rejectionReason && (
                            <div className="mt-1 text-[10px] text-red-600 dark:text-red-400 max-w-[220px] whitespace-normal">
                              {r.rejectionReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {canUpload ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => triggerFileUpload(r.id)}
                              className="px-2.5 py-1.5 rounded bg-stone-900 text-white text-[11px] font-medium hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-1 dark:bg-sky-600 dark:hover:bg-sky-500"
                            >
                              <Upload className="w-3 h-3" />
                              {r.status === 'rejected_reupload' ? 'Re-upload' : 'Upload File'}
                            </button>
                          ) : isLockedToOtherEa ? (
                            <span className="text-[10px] text-stone-400 italic">
                              Locked to original EA
                            </span>
                          ) : (
                            <span className="text-[10px] text-stone-400">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Bulk Renewal Modal */}
      {bulkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-700 shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-stone-900 dark:text-slate-100">
                Raise Renewals for {checkedRowKeys.size} Client{checkedRowKeys.size === 1 ? '' : 's'}
              </h3>
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                className="text-stone-400 hover:text-stone-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-stone-600 dark:text-slate-400">
              Creates a primary KYC renewal request (Trade License for Organizations, Passport for Persons) under each client&apos;s <span className="font-mono">NBI-Arc</span> SharePoint folder.
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-stone-700 dark:text-slate-300 mb-1">
                  Concerned Executive Assistant
                </label>
                <select
                  value={bulkEaId}
                  onChange={(e) => setBulkEaId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Auto-assign each Partner&apos;s Primary EA</option>
                  {allEas.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.office}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-stone-700 dark:text-slate-300 mb-1">
                  Due Date
                </label>
                <input
                  type="date"
                  value={bulkDueDate}
                  onChange={(e) => setBulkDueDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                className="px-3 py-1.5 rounded border border-stone-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleBulkRaiseForSelectedClients()}
                className="px-3.5 py-1.5 rounded bg-stone-900 text-white text-xs font-medium hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Raise {checkedRowKeys.size} Renewal{checkedRowKeys.size === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Client Dossier & All Applicable Documents Overlay Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-4xl h-full bg-white dark:bg-slate-900 border-l border-stone-200 dark:border-slate-800 shadow-2xl flex flex-col">
            <div className="px-5 py-3.5 border-b border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-slate-100 truncate">
                    {dossier?.nameEn ?? 'Loading 3E Client Dossier…'}
                  </h2>
                  {dossier?.nbiArchiveCode && (
                    <span className="px-1.5 py-0.5 rounded border border-sky-300 bg-sky-50 dark:bg-sky-950/40 font-mono text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                      {dossier.nbiArchiveCode}
                    </span>
                  )}
                  {dossier?.arSummary?.creditHold && (
                    <span className="px-1.5 py-0.5 rounded border border-red-300 bg-red-50 text-[10px] font-semibold text-red-700">
                      Credit Hold
                    </span>
                  )}
                </div>
                {dossier?.nameAr && (
                  <div className="text-xs text-stone-500 mt-0.5 truncate" dir="rtl">
                    {dossier.nameAr}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-600 hover:text-stone-900"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {dossierLoading ? (
                <div className="py-16 flex items-center justify-center gap-2 text-stone-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Fetching 3E client parameters, matters, AR balance, and all applicable documents…
                </div>
              ) : !dossier ? (
                <div className="py-16 text-center text-stone-400">
                  Unable to load client details.
                </div>
              ) : (
                <>
                  {/* SharePoint Folder Banner */}
                  <div className="rounded border border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 font-mono text-[11px] text-stone-700 dark:text-slate-300">
                      <FolderOpen className="w-3.5 h-3.5 text-stone-500 shrink-0" />
                      <span className="truncate">{previewFolderPath}</span>
                    </div>
                    {safeExternalUrl(dossier.sharepointFolderUrl) && (
                      <a
                        href={safeExternalUrl(dossier.sharepointFolderUrl)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline shrink-0"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Open SharePoint
                      </a>
                    )}
                  </div>

                  {/* Full 3E Client Parameters */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-5 gap-y-3 p-4 rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">3E Client No.</div>
                      <div className="font-mono font-medium mt-0.5">{dossier.clientNumber ?? 'Pre-G7 (Pending)'}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Status / Office</div>
                      <div className="font-medium mt-0.5">{dossier.clientStatus} · {dossier.primaryOfficeCode}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Type / Country</div>
                      <div className="font-medium capitalize mt-0.5">{dossier.partyType.replace(/_/g, ' ')} · {dossier.country}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Responsible Timekeeper</div>
                      <div className="font-medium mt-0.5">
                        {dossier.responsibleTimekeeper
                          ? `${dossier.responsibleTimekeeper.displayName} (${dossier.responsibleTimekeeper.timekeeperId})`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Responsible Partner</div>
                      <div className="font-medium mt-0.5">{dossier.responsiblePartnerName}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Risk (Country / Industry)</div>
                      <div className="font-medium capitalize mt-0.5">{dossier.countryRisk} / {dossier.industryRisk}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Trade License / ID</div>
                      <div className="font-mono mt-0.5">
                        {dossier.identifiers.tradeLicense ??
                          dossier.identifiers.tradeLicenseOrPassport ??
                          dossier.identifiers.emiratesId ??
                          '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">AR Balance / Unbilled WIP</div>
                      <div className="font-mono mt-0.5">
                        {dossier.arSummary
                          ? `${formatAed(dossier.arSummary.arBalanceAed)} / ${formatAed(dossier.arSummary.unbilledWipAed)}`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-stone-500">Overdue / Matters / UBOs</div>
                      <div className="font-mono mt-0.5">
                        {dossier.arSummary ? `${dossier.arSummary.overdueDays}d` : '0d'} · {dossier.matters.length} mat · {dossier.ownersCount} UBO
                      </div>
                    </div>
                    {dossier.listingDetails && (
                      <>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-stone-500">Entity No.</div>
                          <div className="font-mono mt-0.5">
                            {dossier.listingDetails.entityNo ?? '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-stone-500">Nationality / Place of Birth</div>
                          <div className="font-medium mt-0.5">
                            {dossier.listingDetails.nationality || '—'}
                            {dossier.listingDetails.placeOfBirth ? ` · ${dossier.listingDetails.placeOfBirth}` : ''}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-stone-500">PEP / Org Type / Tax ID</div>
                          <div className="font-mono mt-0.5">
                            {dossier.listingDetails.pep}
                            {dossier.listingDetails.orgType ? ` · ${dossier.listingDetails.orgType}` : ''}
                            {dossier.listingDetails.tax1 ? ` · ${dossier.listingDetails.tax1}` : ''}
                          </div>
                        </div>
                        {dossier.listingDetails.e3ChangedAt && (
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-stone-500">3E Last Changed</div>
                            <div className="font-mono mt-0.5">
                              {formatGstDateTime(dossier.listingDetails.e3ChangedAt)}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Verified 3E Invoice, Third-Party Payor AML, Site Address & TimeCard Activity */}
                  {(dossier.clientNumber || dossier.listingDetails?.entityNo) && (
                    <Elite3EClientIntelStrip
                      activeUserId={data.activeUser.id}
                      clientNumber={dossier.clientNumber ?? null}
                      entityNo={dossier.listingDetails?.entityNo ?? null}
                    />
                  )}

                  {/* Linked 3E Matters */}
                  {dossier.matters.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        3E Matters ({dossier.matters.length})
                      </div>
                      <div className="max-h-32 overflow-y-auto divide-y divide-stone-200 dark:divide-slate-800 rounded-lg border border-stone-200 dark:border-slate-800">
                        {dossier.matters.map((m) => (
                          <div
                            key={m.matterNumber}
                            className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="truncate">
                              <span className="font-mono font-semibold">{m.matterNumber}</span> · {m.title}
                            </span>
                            <span className="font-mono text-[10px] text-stone-500 shrink-0">
                              {m.practiceCode} · {m.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* All Applicable Documents Table */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-stone-900 dark:text-slate-100">
                          All Applicable Documents ({dossier.applicableDocuments.length})
                        </span>
                        <span className="text-[11px] font-mono text-red-600">{dossier.summary.expired} expired</span>
                        <span className="text-[11px] font-mono text-amber-600">{dossier.summary.expiringSoon} expiring</span>
                        <span className="text-[11px] font-mono text-stone-500">{dossier.summary.missing} missing</span>
                        <span className="text-[11px] font-mono text-emerald-600">{dossier.summary.valid} valid</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => selectByPreset('risk')}
                          className="px-2 py-1 rounded border border-stone-300 dark:border-slate-700 hover:bg-stone-50"
                        >
                          Expired &amp; Expiring
                        </button>
                        <button
                          type="button"
                          onClick={() => selectByPreset('missing')}
                          className="px-2 py-1 rounded border border-stone-300 dark:border-slate-700 hover:bg-stone-50"
                        >
                          Missing Only
                        </button>
                        <button
                          type="button"
                          onClick={() => selectByPreset('all')}
                          className="px-2 py-1 rounded border border-stone-300 dark:border-slate-700 hover:bg-stone-50"
                        >
                          Select All
                        </button>
                        <button
                          type="button"
                          onClick={() => selectByPreset('none')}
                          className="px-2 py-1 rounded border border-stone-300 dark:border-slate-700 hover:bg-stone-50"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-slate-800">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-[#FAF9F7] dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800 text-left text-[10px] uppercase tracking-wider text-stone-500">
                            <th className="py-2 px-3 w-8">Sel</th>
                            <th className="py-2 px-3">Document Type / Name</th>
                            <th className="py-2 px-3">Doc No. / Holder</th>
                            <th className="py-2 px-3">Expiry Status</th>
                            <th className="py-2 px-3">Review / Renewal</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200 dark:divide-slate-800">
                          {dossier.applicableDocuments.map((doc) => (
                            <tr key={doc.id} className="hover:bg-stone-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2 px-3">
                                <input
                                  type="checkbox"
                                  checked={selectedDocIds.has(doc.id)}
                                  onChange={() => toggleDocSelect(doc.id)}
                                  disabled={!canRaise}
                                />
                              </td>
                              <td className="py-2 px-3">
                                <div className="font-medium text-stone-900 dark:text-slate-100">
                                  {DOC_TYPE_LABELS[doc.docType] ?? doc.docType}
                                  {doc.required && (
                                    <span className="ml-1 text-[10px] text-red-600 font-semibold">*Req</span>
                                  )}
                                </div>
                                <div
                                  className="text-[11px] text-stone-500 font-mono truncate max-w-[230px]"
                                  title={doc.documentName}
                                >
                                  {doc.documentName}
                                </div>
                              </td>
                              <td className="py-2 px-3 text-[11px]">
                                <div className="font-mono text-stone-700 dark:text-slate-300">
                                  {doc.documentNumber ?? '—'}
                                </div>
                                <div className="text-stone-500">{doc.holderName ?? doc.rationale ?? '—'}</div>
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <DocExpiryBadge status={doc.expiryStatus} days={doc.daysUntilExpiry} />
                                {doc.expiryDate && (
                                  <div className="text-[10px] font-mono text-stone-500 mt-0.5">
                                    Exp {doc.expiryDate}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 text-[11px]">
                                <div className="capitalize text-stone-700 dark:text-slate-300">
                                  {doc.reviewStatus ? doc.reviewStatus.replace(/_/g, ' ') : 'Not uploaded'}
                                </div>
                                {doc.activeRenewalStatus && (
                                  <div className="text-[10px] font-mono text-sky-700 dark:text-sky-400">
                                    Renewal: {doc.activeRenewalStatus.replace(/_/g, ' ')}
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Sticky Batch Renewal Footer inside Drawer */}
            {dossier && canRaise && (
              <div className="px-5 py-3.5 border-t border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 space-y-2.5 shrink-0">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] uppercase tracking-wider text-stone-500 mb-1">
                      Year
                    </label>
                    <input
                      type="number"
                      min={2024}
                      max={2035}
                      value={archiveYear}
                      onChange={(e) => setArchiveYear(Number(e.target.value) || new Date().getUTCFullYear())}
                      className="w-full px-2 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[10px] uppercase tracking-wider text-stone-500 mb-1">
                      Due Date
                    </label>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-7">
                    <label className="block text-[10px] uppercase tracking-wider text-stone-500 mb-1">
                      Concerned Executive Assistant
                    </label>
                    <div className="flex gap-1.5">
                      <select
                        value={selectedEaId}
                        onChange={(e) => setSelectedEaId(e.target.value)}
                        className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      >
                        <option value="">Auto-assign Partner Primary EA</option>
                        {mappedEas.length > 0 && (
                          <optgroup label="Mapped to Responsible Partner">
                            {mappedEas.map(({ user, isPrimary }) => (
                              <option key={user.id} value={user.id}>
                                {user.name} {isPrimary ? '(Primary EA)' : '(Mapped)'} — {user.office}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="All Other Executive Assistants">
                          {otherEas.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} — {u.email} ({u.office})
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <input
                        type="text"
                        value={eaFilter}
                        onChange={(e) => setEaFilter(e.target.value)}
                        placeholder="Filter EAs"
                        className="w-24 px-2 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                      />
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional notes for the EA..."
                    className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy || selectedDocIds.size === 0}
                    onClick={() => void handleRaiseBatch()}
                    className="px-4 py-1.5 rounded bg-stone-900 text-white text-xs font-medium hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-1.5 dark:bg-sky-600 dark:hover:bg-sky-500 whitespace-nowrap"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    Raise Selected Renewals ({selectedDocIds.size})
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
