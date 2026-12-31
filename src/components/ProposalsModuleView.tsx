import {
  AlertTriangle,
  Building2,
  Calculator,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FilePlus2,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';
import {
  APPROVED_DISCOUNT_OPTIONS,
  computeRiskBreakdown,
  DEFAULT_ASSUMPTIONS_ORDERED,
  DEFAULT_HOURLY_DISCOUNT_PCT,
  DEFAULT_PROPOSAL_RISK_MATRIX,
  formatMoney,
  getDefaultRiskAnswers,
  MAX_PROPOSAL_PHASES,
  normalizeClientEntityCategory,
  STANDARD_JURISDICTIONS,
  type FeeStructure,
  type InitialRiskAssessmentInput,
  type InitialRiskRating,
  type ProposalCurrency,
  type ProposalRiskMatrixConfig,
  type ProposalStatus,
  type RiskAnswerMap,
} from '../lib/pricingEngine';

type SubTab = 'my_proposals' | 'editor' | 'quick_pricing';
type EditorStage = 'scope' | 'pricing' | 'export';

interface AllocRow {
  id: string;
  userId?: string | null;
  timekeeperName: string;
  grade: string;
  hours: number;
  hourlyRate: number | null;
  actualHourlyCost?: number | null;
  partnerRecordId?: string | null;
  timekeeperId?: string | null;
  tkprIndex?: number | null;
  office?: string | null;
  practice?: string | null;
  email?: string | null;
  rateSource?: string | null;
  rateCurrency?: string | null;
  rateAsOfDate?: string | null;
  rateLoading?: boolean;
  rateNote?: string | null;
}

interface FeeEarnerDirectoryItem {
  id: string;
  timekeeperId: string;
  tkprIndex: number | null;
  name: string;
  email: string | null;
  grade: string;
  office: string;
  practice: string;
  tkprStatus: string;
  isActive: boolean;
  linkedUserId: string | null;
  standardHourlyRate: number | null;
  rateCurrency: string;
  rateAsOfDate: string | null;
  rateSource: string | null;
}

interface PhaseRow {
  id: string;
  phaseOrder: number;
  name: string;
  scopeDescription: string;
  assumptions: string;
  timeline: string;
  feeStructure: FeeStructure;
  discountPct: number;
  quotedFee: number;
  successFeeDescription?: string;
  successFeeTriggerPct?: number;
  allocations: AllocRow[];
}

interface ClientLookupCandidate {
  source: 'synced_3e' | 'live_3e_api';
  clientIndex: string | null;
  clientNumber: string;
  entityNo: string | null;
  clientName: string;
  status: string;
  clientType: string;
  clientCategory?: 'Corporate' | 'Individual';
  isActive: boolean;
  partnerName: string;
  partnerEmail?: string | null;
  partnerTitle?: string | null;
  matchedPartnerId: string | null;
  office: string | null;
  practiceArea: string | null;
  jurisdiction: string | null;
  currency: ProposalCurrency | null;
  crOrLicense: string | null;
  taxId: string | null;
  nationality: string | null;
  orgType: string | null;
  isPep: boolean;
  matterCount: number;
  latestMatterNumber: string | null;
  latestMatterTitle: string | null;
}

interface ProposalRecord {
  id: string;
  referenceNumber: string;
  title: string;
  clientName: string;
  clientType?: 'existing' | 'new';
  clientDetails?: Record<string, unknown>;
  threeEClientNumber?: string | null;
  matterNumber?: string | null;
  intakeRequestId?: string | null;
  practiceArea: string;
  office: string;
  jurisdiction: string;
  currency: ProposalCurrency;
  requestingPartnerId: string;
  requestingPartnerName: string;
  creatorName: string;
  status: ProposalStatus;
  approvalStatus: string;
  executiveSummary: string;
  assumptions: string[];
  riskAnswers: RiskAnswerMap;
  riskAdjustmentPct: number;
  initialRisk?: InitialRiskAssessmentInput;
  initialRiskRating?: InitialRiskRating;
  initialRiskScore?: number;
  pricingVersion: number;
  updatedAt: string;
  phases: PhaseRow[];
  contributors: Array<{ userId: string; userName: string }>;
  approvals: Array<{
    id: string;
    stage: string;
    decision: string;
    reviewerName: string;
    pricingVersion: number;
    comments: string;
    invalidated: boolean;
    createdAt: string;
  }>;
  exports: Array<{
    id: string;
    format: string;
    fileName: string;
    destination: string;
    sharepointWebUrl?: string | null;
    sharepointFolderPath?: string | null;
    createdBy?: string;
    createdAt: string;
  }>;
  calculation?: {
    limitedModeActive: boolean;
    limitedThresholdMet: boolean;
    suppressedReason: string | null;
    requiresPricingCommittee: boolean;
    riskAdjustmentPct?: number;
    totalHours: number | null;
    totalStandardFee: number | null;
    totalRecommendedFee: number | null;
    totalQuotedFee?: number | null;
    totalEffectiveFee: number | null;
    totalApplicableMinFee: number | null;
    blendedRate?: number | null;
    totalActualCost?: number;
    totalGradeAvgCost?: number;
    totalPartnerActualMinFee?: number;
    grossMarginAmount?: number;
    grossMarginPct?: number;
    grossMarginBand?: string | null;
    phases: Array<{
      phaseId: string;
      phaseOrder: number;
      name?: string;
      belowMinimum: boolean;
      limitedThresholdMet: boolean;
      standardFee?: number | null;
      quotedFee?: number | null;
      effectiveFee: number | null;
      recommendedFee: number | null;
      applicableMinFee: number | null;
      totalHours: number | null;
      blendedRate?: number | null;
      actualCostTotal?: number;
      marginAmount?: number;
      marginPct?: number;
    }>;
  };
  viewerPermissions?: {
    hasFullCalculator: boolean;
    canViewIndividualRates: boolean;
    canViewStaffCosts: boolean;
    canDelete: boolean;
    canSignAsPartner: boolean;
    canVoteCommittee: boolean;
    canShare: boolean;
    canExport: boolean;
  };
}

interface MetaPayload {
  viewerPermissions: {
    hasFullCalculator: boolean;
    canViewIndividualRates: boolean;
    canViewStaffCosts: boolean;
  };
  riskMatrix?: ProposalRiskMatrixConfig;
  requestingPartners: Array<{ id: string; name: string; email: string; office: string; practice: string; source?: 'platform' }>;
  partners3e?: Array<{
    id: string;
    elite3ePartnerId: string;
    timekeeperId: string | null;
    name: string;
    email: string;
    title: string;
    office: string;
    practice: string;
    jurisdiction: string;
    linkedUserId: string | null;
    source: 'elite3e';
  }>;
  eligibleContributors: Array<{ id: string; name: string; email: string; office: string; roleLabel: string }>;
  practices3e?: Array<{ code: string; name: string }>;
  offices3e?: Array<{ code: string; name: string; jurisdiction: string }>;
  jurisdictions?: string[];
  clients3e: Array<{
    clientIndex?: string;
    clientNumber: string;
    name: string;
    status?: string;
    clientType?: string;
    partnerName?: string;
    currency?: ProposalCurrency | null;
    jurisdiction?: string | null;
  }>;
  matters3e: Array<{
    matterNumber: string;
    name: string;
    clientIndex?: string | null;
    clientName: string | null;
    clientNumber?: string | null;
    isOpen?: boolean;
  }>;
  intakes: Array<{ id: string; referenceNumber: string; title: string; clientName: string }>;
  rateCards: Array<{
    id: string;
    entryKind: 'grade_default' | 'individual';
    userId?: string | null;
    displayName: string;
    grade: string;
    standardHourlyRate: number | null;
  }>;
  integrationStatus: {
    sharePointEnabled: boolean;
    sharePointSaveEnabled: boolean;
    sharePointConfigured: boolean;
    sharePointBaseFolder?: string;
    aiEnabled: boolean;
    aiConfigured: boolean;
    elite3eLiveReady?: boolean;
  };
}

const GRADES = [
  'Partner',
  'Senior Consultant',
  'Counsel',
  'Senior Associate',
  'Mid-Level Associate',
  'Associate',
  'Junior Associate',
  'Trainee Associate',
  'Paralegal',
];

function blankPhase(order: number): PhaseRow {
  return {
    id: `ph-${Date.now()}-${order}-${Math.random().toString(36).slice(2, 5)}`,
    phaseOrder: order,
    name: order === 1 ? 'Phase 1 - Review & Structuring' : `Phase ${order}`,
    scopeDescription: '',
    assumptions: '',
    timeline: '2-3 weeks',
    feeStructure: 'fixed_fee',
    discountPct: 0,
    quotedFee: 0,
    allocations: [],
  };
}

function downloadBase64File(base64: string, fileName: string, mime: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ComboOption {
  value: string;
  label?: string;
  meta?: string;
}

function SearchableComboInput({
  value,
  onChange,
  options,
  placeholder,
  emptyText = 'No matching options - press Enter to use typed value',
}: {
  value: string;
  onChange: (next: string) => void;
  options: ComboOption[];
  placeholder: string;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [filterMode, setFilterMode] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setFilterMode(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const filtered = useMemo(() => {
    const q = filterMode ? value.trim().toLowerCase() : '';
    if (!q) return options;
    return options.filter(
      (o) =>
        o.value.toLowerCase().includes(q) ||
        (o.label && o.label.toLowerCase().includes(q)) ||
        (o.meta && o.meta.toLowerCase().includes(q))
    );
  }, [options, value, filterMode]);

  function selectOption(val: string) {
    onChange(val);
    setOpen(false);
    setFilterMode(false);
    setActiveIndex(-1);
  }

  return (
    <div ref={wrapRef} className="relative">
      <div className="relative flex items-center">
        <input
          value={value}
          onFocus={() => {
            setOpen(true);
            setFilterMode(false);
            setActiveIndex(-1);
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setFilterMode(true);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={(e) => {
            if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              setOpen(true);
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) => (filtered.length === 0 ? -1 : (prev + 1) % filtered.length));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((prev) => (filtered.length === 0 ? -1 : (prev - 1 + filtered.length) % filtered.length));
            } else if (e.key === 'Enter' && open) {
              if (activeIndex >= 0 && filtered[activeIndex]) {
                e.preventDefault();
                selectOption(filtered[activeIndex].value);
              } else {
                setOpen(false);
                setFilterMode(false);
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
              setFilterMode(false);
              setActiveIndex(-1);
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full pl-2.5 pr-12 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-[#1E3A5F]"
        />
        <div className="absolute right-1.5 flex items-center gap-0.5">
          {value && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Clear selection"
              onClick={() => {
                onChange('');
                setFilterMode(true);
                setOpen(true);
              }}
              className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Toggle options"
            onClick={() => {
              setOpen((o) => !o);
              setFilterMode(false);
            }}
            className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg divide-y divide-slate-100 dark:divide-slate-800">
          {filtered.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-slate-500">{emptyText}</div>
          ) : (
            filtered.map((opt, idx) => {
              const isSelected = opt.value.toLowerCase() === value.trim().toLowerCase();
              const isActive = idx === activeIndex;
              return (
                <button
                  key={`${opt.value}-${opt.meta ?? idx}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectOption(opt.value);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-2 ${
                    isActive
                      ? 'bg-sky-50 dark:bg-slate-800'
                      : isSelected
                        ? 'bg-slate-50 dark:bg-slate-800/60 font-medium'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <span className="truncate text-slate-900 dark:text-slate-100">{opt.label ?? opt.value}</span>
                  {opt.meta && (
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">{opt.meta}</span>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function RiskAssessmentMatrixPanel({
  matrix,
  answers,
  onSelect,
  badgeClassFn,
}: {
  matrix: ProposalRiskMatrixConfig;
  answers: RiskAnswerMap;
  onSelect: (questionId: string, optionId: string, isClientType: boolean, optionLabel: string) => void;
  badgeClassFn: (rating?: string) => string;
}) {
  const breakdown = useMemo(() => computeRiskBreakdown(answers, matrix), [answers, matrix]);
  const clientTypeItems = useMemo(() => {
    const ctIds = new Set(matrix.questions.filter((q) => q.kind === 'client_type').map((q) => q.id));
    return breakdown.items.filter((it) => ctIds.has(it.questionId));
  }, [matrix, breakdown]);
  const activeQuestions = useMemo(
    () => matrix.questions.filter((q) => q.active && q.kind !== 'client_type' && q.options.length > 0),
    [matrix]
  );

  return (
    <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <ShieldAlert className="w-4 h-4 text-[#B8934A]" />
            <span>Risk assessment</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Rate each factor. The total risk premium applies to the whole proposal and is capped at {matrix.maxCapPct}%.
          </p>
        </div>
        <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded border text-xs font-mono font-semibold ${badgeClassFn(breakdown.rating)}`}>
          <span>Calculated risk</span>
          <span>{breakdown.cappedTotalPct.toFixed(1)}%</span>
          {breakdown.isCapped && <span className="text-[9px] uppercase opacity-80">(capped)</span>}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {activeQuestions.map((q) => {
          const currentItem = breakdown.items.find((it) => it.questionId === q.id);
          const selectedOptionId = currentItem?.optionId ?? q.defaultOptionId;
          return (
            <div
              key={q.id}
              className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">{q.title}</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    +{(currentItem?.pct ?? 0).toFixed(1)}%
                  </span>
                </div>
                {q.question && (
                  <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300 mt-1">{q.question}</div>
                )}
                {q.description && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">{q.description}</div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {q.options.map((opt) => {
                  const active = opt.id === selectedOptionId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelect(q.id, opt.id, false, opt.label)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                        active
                          ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                          : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-600 dark:text-slate-400 font-medium">Calculated risk</span>
          <span className="text-base font-mono font-bold text-slate-900 dark:text-slate-100">
            {breakdown.cappedTotalPct.toFixed(1)}%
          </span>
          {clientTypeItems.length > 0 && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              (includes Client Type: {clientTypeItems.map((it) => `${it.optionLabel} +${it.pct.toFixed(1)}%`).join(', ')})
            </span>
          )}
          {breakdown.isCapped && (
            <span className="text-[11px] text-amber-700 dark:text-amber-300">
              (raw {breakdown.rawTotalPct.toFixed(1)}% capped at {breakdown.maxCapPct}%)
            </span>
          )}
        </div>
        <span className="text-[10px] text-slate-500">
          Configured via Proposal Admin → Risk Matrix
        </span>
      </div>
    </div>
  );
}

export function ProposalsModuleView({
  activeUserId,
  initialProposalId,
  onClearInitialProposal,
  onOpenIntake,
}: {
  activeUserId: string;
  initialProposalId?: string | null;
  onClearInitialProposal?: () => void;
  onOpenIntake?: (id: string) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('my_proposals');
  const [stage, setStage] = useState<EditorStage>('scope');
  const [meta, setMeta] = useState<MetaPayload | null>(null);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [activeProposal, setActiveProposal] = useState<ProposalRecord | null>(null);
  const [quickPhases, setQuickPhases] = useState<PhaseRow[]>([blankPhase(1)]);
  const [quickCurrency, setQuickCurrency] = useState<ProposalCurrency>('USD');
  const [quickRisk, setQuickRisk] = useState<RiskAnswerMap>({});
  const [quickClientCategory, setQuickClientCategory] = useState<'Corporate' | 'Individual'>('Corporate');
  const [quickCalc, setQuickCalc] = useState<ProposalRecord['calculation'] | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [autosaveNote, setAutosaveNote] = useState<string | null>(null);

  // AI Draft state
  const [aiBrief, setAiBrief] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [rfpFile, setRfpFile] = useState<{ name: string; base64: string } | null>(null);

  // Collaboration, Proposal Lab & Approvals
  const [contribUserId, setContribUserId] = useState('');
  const [partnerComment, setPartnerComment] = useState('');
  const [exportFormat, setExportFormat] = useState<'short' | 'mid'>('short');
  const [profitView, setProfitView] = useState<'summarized' | 'detailed'>('summarized');
  const [saveToSp, setSaveToSp] = useState(true);
  const [spAssets, setSpAssets] = useState<{
    ok: boolean;
    folderPath: string;
    contactCards: Array<{ id: string; name: string; webUrl?: string; sizeBytes: number }>;
    templates: Array<{ id: string; name: string; webUrl?: string; sizeBytes: number }>;
    error?: string;
  } | null>(null);
  const [spAssetsBusy, setSpAssetsBusy] = useState(false);
  const [midCatalog, setMidCatalog] = useState<{
    ok: boolean;
    fileName: string;
    totalSlides: number;
    covers: Array<{ slideNumber: number; label: string; layoutName: string }>;
    aboutUs: Array<{ slideNumber: number; label: string; layoutName: string }>;
    practiceAreas: Array<{ slideNumber: number; label: string; layoutName: string }>;
    optionalServices: Array<{ slideNumber: number; label: string; layoutName: string }>;
    biographies: Array<{
      key: string;
      name: string;
      roleTitle: string;
      seniorityRank: number;
      halfPageSlide?: number;
      fullPageSlides: number[];
      preview: string;
    }>;
    error?: string;
  } | null>(null);
  const [midCatalogBusy, setMidCatalogBusy] = useState(false);
  const [midPracticeSearch, setMidPracticeSearch] = useState('');
  const [midBioSearch, setMidBioSearch] = useState('');
  const [pptxProgress, setPptxProgress] = useState<{
    active: boolean;
    percent: number;
    stepIndex: number;
    label: string;
    formatLabel: string;
    savingToSp: boolean;
    done: boolean;
  }>({
    active: false,
    percent: 0,
    stepIndex: 0,
    label: '',
    formatLabel: 'Short form',
    savingToSp: false,
    done: false,
  });
  const pptxTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pptxCloseRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [confirmDeleteExportId, setConfirmDeleteExportId] = useState<string | null>(null);
  const [deletingExportId, setDeletingExportId] = useState<string | null>(null);

  // Existing / New client 3E lookup state
  const [clientQuery, setClientQuery] = useState('');
  const [clientResults, setClientResults] = useState<ClientLookupCandidate[]>([]);
  const [clientLookupBusy, setClientLookupBusy] = useState(false);
  const [clientLookupNote, setClientLookupNote] = useState<string | null>(null);

  // Per-row on-demand 3E Fee Earner search state (no pre-populated directory table)
  const [rowFeSearch, setRowFeSearch] = useState<
    Record<
      string,
      {
        query: string;
        open: boolean;
        loading: boolean;
        includeInactive: boolean;
        results: FeeEarnerDirectoryItem[];
        searched: boolean;
        error: string | null;
      }
    >
  >({});
  const feSearchTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDirtyRef = useRef(false);
  const rfpInputRef = useRef<HTMLInputElement | null>(null);

  const resetAiDraftState = useCallback(() => {
    setAiBrief('');
    setRfpFile(null);
    if (rfpInputRef.current) rfpInputRef.current.value = '';
  }, []);

  const resetRowFeSearchState = useCallback(() => {
    Object.values(feSearchTimersRef.current).forEach((t) => clearTimeout(t));
    feSearchTimersRef.current = {};
    setRowFeSearch({});
  }, []);

  useEffect(() => {
    return () => {
      Object.values(feSearchTimersRef.current).forEach((t) => clearTimeout(t));
    };
  }, []);

  const runRowFeeEarnerSearch = useCallback(
    async (allocId: string, query: string, includeInactive: boolean) => {
      const trimmed = query.trim();
      setRowFeSearch((prev) => ({
        ...prev,
        [allocId]: {
          query,
          open: true,
          loading: true,
          includeInactive,
          results: prev[allocId]?.results ?? [],
          searched: false,
          error: null,
        },
      }));
      try {
        const qs = new URLSearchParams();
        if (trimmed) qs.set('q', trimmed);
        if (includeInactive) qs.set('includeInactive', 'true');
        const res = await apiRequest<{ feeEarners: FeeEarnerDirectoryItem[] }>(
          `/api/proposals/fee-earners?${qs.toString()}`,
          activeUserId
        );
        setRowFeSearch((prev) => {
          const cur = prev[allocId];
          // Ignore stale responses if the query changed while fetching
          if (cur && cur.query !== query) return prev;
          return {
            ...prev,
            [allocId]: {
              query,
              open: true,
              loading: false,
              includeInactive,
              results: res.feeEarners ?? [],
              searched: true,
              error: null,
            },
          };
        });
      } catch (err) {
        setRowFeSearch((prev) => ({
          ...prev,
          [allocId]: {
            query,
            open: true,
            loading: false,
            includeInactive,
            results: [],
            searched: true,
            error: (err as Error).message,
          },
        }));
      }
    },
    [activeUserId]
  );

  const loadAll = useCallback(async () => {
    try {
      const mRes = await apiRequest<MetaPayload>('/api/proposals/meta', activeUserId);
      const pRes = await apiRequest<{ proposals: ProposalRecord[] }>('/api/proposals', activeUserId);
      setMeta(mRes);
      setProposals(pRes.proposals ?? []);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }, [activeUserId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!initialProposalId) return;
    apiRequest<{ proposal: ProposalRecord }>(`/api/proposals/${initialProposalId}`, activeUserId)
      .then((res) => {
        resetAiDraftState();
        setActiveProposal(res.proposal);
        setSubTab('editor');
        setStage('scope');
        onClearInitialProposal?.();
      })
      .catch((err) => setFeedback({ type: 'error', msg: (err as Error).message }));
  }, [initialProposalId, activeUserId, onClearInitialProposal, resetAiDraftState]);

  const gradeRateMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const rc of meta?.rateCards ?? []) {
      if (rc.entryKind === 'grade_default' && rc.standardHourlyRate !== null) {
        map.set(rc.grade, rc.standardHourlyRate);
      }
    }
    return map;
  }, [meta]);

  const clientSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedClientNameRef = useRef<string>('');

  const runClientLookup = useCallback(
    async (q: string, live: 'auto' | 'true' | 'false' = 'auto') => {
      const trimmed = q.trim();
      if (trimmed.length === 0) {
        setClientResults([]);
        setClientLookupNote(
          'Type at least 2 characters to search synced 3E tables by name, number, CR, tax ID, matter, or partner - or fetch live from 3E API.'
        );
        return;
      }
      if (live === 'true' && trimmed.length < 2) {
        setClientLookupNote('Enter at least 2 characters of a client name or number to query the live Elite 3E API.');
        return;
      }
      setClientLookupBusy(true);
      setClientLookupNote(null);
      try {
        const res = await apiRequest<{
          candidates: ClientLookupCandidate[];
          syncedCount: number;
          totalMatched?: number;
          liveCount: number;
          liveRawCount?: number;
          liveMatchedSyncedCount?: number;
          liveApiStatus: string;
          liveApiNote?: string | null;
        }>(`/api/proposals/clients/lookup?q=${encodeURIComponent(trimmed)}&live=${live}`, activeUserId);
        const list = res.candidates ?? [];
        setClientResults(list);
        const totalMatched = res.totalMatched ?? res.syncedCount ?? list.length;
        if (live === 'true') {
          if (res.liveApiNote) {
            setClientLookupNote(res.liveApiNote);
          } else if (res.liveApiStatus === 'ok') {
            setClientLookupNote(`Live Elite 3E API returned ${res.liveRawCount ?? res.liveCount} client(s).`);
          } else {
            setClientLookupNote(`Showing ${list.length} client(s).`);
          }
        } else if (res.liveApiStatus === 'ok' && res.liveCount > 0) {
          setClientLookupNote(`Loaded ${res.syncedCount} from synced 3E tables and ${res.liveCount} additional from live 3E API.`);
        } else if (res.liveApiNote && list.length === 0) {
          setClientLookupNote(res.liveApiNote);
        } else if (list.length === 0) {
          setClientLookupNote('No matching 3E clients found. Click "Fetch Live 3E API" or continue as a New Client.');
        } else if (totalMatched > list.length) {
          setClientLookupNote(
            `Showing first ${list.length} of ${totalMatched} matching clients in synced 3E tables. Type more to narrow down, or click a row to auto-populate.`
          );
        } else {
          setClientLookupNote(
            `Found ${list.length} matching client(s) in synced 3E tables. Click a row to auto-populate.`
          );
        }
      } catch (err) {
        setClientLookupNote(`Client lookup failed: ${(err as Error).message}`);
      } finally {
        setClientLookupBusy(false);
      }
    },
    [activeUserId]
  );

  // Auto-search synced 3E tables as the user types (debounced, min 2 characters)
  useEffect(() => {
    if (subTab !== 'editor' || stage !== 'scope' || !activeProposal || (activeProposal.clientType ?? 'new') !== 'existing') {
      return;
    }
    const trimmed = clientQuery.trim();
    if (trimmed && trimmed === selectedClientNameRef.current) return;
    if (clientSearchTimer.current) clearTimeout(clientSearchTimer.current);
    if (trimmed.length < 2) {
      setClientResults([]);
      if (trimmed.length === 0) {
        setClientLookupNote(null);
      } else {
        setClientLookupNote('Keep typing (at least 2 characters) to search synced 3E tables.');
      }
      return;
    }
    clientSearchTimer.current = setTimeout(() => {
      void runClientLookup(trimmed, 'false');
    }, 280);
    return () => {
      if (clientSearchTimer.current) clearTimeout(clientSearchTimer.current);
    };
  }, [clientQuery, subTab, stage, activeProposal?.clientType, runClientLookup]);

  function startNewProposal() {
    const defaultPartner = meta?.requestingPartners[0] ?? meta?.partners3e?.[0];
    const defaultOffice = defaultPartner?.office || meta?.offices3e?.[0]?.name || 'Dubai (HP)';
    const matchedOfficeJuris = meta?.offices3e?.find((o) => o.name === defaultOffice)?.jurisdiction;
    setActiveProposal({
      id: '',
      referenceNumber: 'NEW',
      title: '',
      clientName: '',
      clientType: 'existing',
      clientDetails: {},
      threeEClientNumber: null,
      matterNumber: null,
      practiceArea: meta?.practices3e?.[0]?.name ?? 'Corporate',
      office: defaultOffice,
      jurisdiction: matchedOfficeJuris || 'UAE Onshore',
      currency: 'USD',
      requestingPartnerId: defaultPartner?.id ?? activeUserId,
      requestingPartnerName: defaultPartner?.name ?? '',
      creatorName: '',
      status: 'draft',
      approvalStatus: 'not_required',
      executiveSummary: '',
      assumptions: [...DEFAULT_ASSUMPTIONS_ORDERED],
      riskAnswers: getDefaultRiskAnswers(meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX, 'Corporate'),
      riskAdjustmentPct: 0,
      initialRisk: {
        newUnverifiedClient: false,
        conflictConcern: 'none',
        notes: '',
      },
      initialRiskRating: 'Low',
      initialRiskScore: 0,
      pricingVersion: 1,
      updatedAt: new Date().toISOString(),
      phases: [blankPhase(1)],
      contributors: [],
      approvals: [],
      exports: [],
    });
    selectedClientNameRef.current = '';
    setClientQuery('');
    setClientResults([]);
    setClientLookupNote(null);
    resetAiDraftState();
    resetRowFeSearchState();
    setSubTab('editor');
    setStage('scope');
    setFeedback(null);
    setAutosaveNote(null);
  }

  function applyClientTypeToRiskAnswers(
    currentAnswers: RiskAnswerMap | undefined,
    category: 'Corporate' | 'Individual'
  ): RiskAnswerMap {
    const activeMatrix = meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
    const next: RiskAnswerMap = { ...(currentAnswers ?? {}) };
    const ctQ = activeMatrix.questions.find((q) => q.kind === 'client_type');
    if (ctQ) {
      const target = category.toLowerCase();
      const opt = ctQ.options.find(
        (o) => o.id.toLowerCase() === target || o.label.toLowerCase() === target
      );
      if (opt) next[ctQ.id] = opt.id;
    }
    return next;
  }

  function selectExisting3EClient(c: ClientLookupCandidate) {
    if (!activeProposal) return;
    const activeMatrix = meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
    const nextPartnerId = c.matchedPartnerId ?? activeProposal.requestingPartnerId;
    const nextPartnerName = c.partnerName || activeProposal.requestingPartnerName;
    const nextOffice = c.office || activeProposal.office;
    const nextJurisdiction = c.jurisdiction || activeProposal.jurisdiction;
    const nextPractice = c.practiceArea || activeProposal.practiceArea;
    const nextCurrency = c.currency || activeProposal.currency;
    const category = c.clientCategory ?? normalizeClientEntityCategory(c.clientType);
    const nextRiskAnswers = applyClientTypeToRiskAnswers(activeProposal.riskAnswers, category);
    const riskEval = computeRiskBreakdown(nextRiskAnswers, activeMatrix);
    mutateProposal({
      clientType: 'existing',
      title: activeProposal.title.trim() ? activeProposal.title : (c.latestMatterTitle || ''),
      clientName: c.clientName,
      threeEClientNumber: c.clientNumber || null,
      matterNumber: c.latestMatterNumber || null,
      office: nextOffice,
      jurisdiction: nextJurisdiction,
      practiceArea: nextPractice,
      currency: nextCurrency,
      requestingPartnerId: nextPartnerId,
      requestingPartnerName: nextPartnerName,
      clientDetails: {
        source: c.source,
        clientIndex: c.clientIndex,
        entityNo: c.entityNo,
        status: c.status,
        entityType: c.clientType,
        clientCategory: category,
        partnerEmail: c.partnerEmail,
        partnerTitle: c.partnerTitle,
        crOrLicense: c.crOrLicense,
        taxId: c.taxId,
        nationality: c.nationality,
        orgType: c.orgType,
        isPep: c.isPep,
        matterCount: c.matterCount,
        latestMatterTitle: c.latestMatterTitle,
      },
      riskAnswers: nextRiskAnswers,
      riskAdjustmentPct: riskEval.cappedTotalPct,
      initialRiskRating: riskEval.rating,
      initialRiskScore: Math.min(100, Math.round(riskEval.cappedTotalPct * 8)),
    });
    selectedClientNameRef.current = c.clientName;
    setClientQuery(c.clientName);
    setClientResults([]);
    setClientLookupNote(
      `Fetched from ${c.source === 'live_3e_api' ? 'Live 3E API' : 'Synced 3E Tables'}${c.clientNumber ? ` (#${c.clientNumber})` : ''} - Client Name & Client Type are synced.`
    );
  }

  function switchToNewClient(prefillName?: string) {
    if (!activeProposal) return;
    const activeMatrix = meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
    const existingCat = normalizeClientEntityCategory(
      String(activeProposal.clientDetails?.clientCategory ?? activeProposal.clientDetails?.entityType ?? 'Corporate')
    );
    const nextRiskAnswers = applyClientTypeToRiskAnswers(activeProposal.riskAnswers, existingCat);
    const riskEval = computeRiskBreakdown(nextRiskAnswers, activeMatrix);
    mutateProposal({
      clientType: 'new',
      clientName: prefillName !== undefined ? prefillName : activeProposal.clientName,
      threeEClientNumber: null,
      matterNumber: null,
      clientDetails: {
        entityType: existingCat === 'Individual' ? 'Person' : 'Org',
        clientCategory: existingCat,
        country: String(activeProposal.clientDetails?.country ?? ''),
        crOrLicense: String(activeProposal.clientDetails?.crOrLicense ?? ''),
        contactEmail: String(activeProposal.clientDetails?.contactEmail ?? ''),
      },
      riskAnswers: nextRiskAnswers,
      riskAdjustmentPct: riskEval.cappedTotalPct,
      initialRiskRating: riskEval.rating,
      initialRiskScore: Math.min(100, Math.round(riskEval.cappedTotalPct * 8)),
    });
    setClientResults([]);
    setClientLookupNote(null);
  }

  function handleRiskOptionSelect(
    questionId: string,
    optionId: string,
    isClientType: boolean,
    optionLabel: string
  ) {
    if (!activeProposal) return;
    const activeMatrix = meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;
    const nextAnswers: RiskAnswerMap = { ...activeProposal.riskAnswers, [questionId]: optionId };
    const riskEval = computeRiskBreakdown(nextAnswers, activeMatrix);
    const nextPatch: Partial<ProposalRecord> = {
      riskAnswers: nextAnswers,
      riskAdjustmentPct: riskEval.cappedTotalPct,
      initialRiskRating: riskEval.rating,
      initialRiskScore: Math.min(100, Math.round(riskEval.cappedTotalPct * 8)),
    };
    if (isClientType && (activeProposal.clientType ?? 'new') === 'new') {
      const cat = normalizeClientEntityCategory(optionLabel);
      nextPatch.clientDetails = {
        ...(activeProposal.clientDetails ?? {}),
        clientCategory: cat,
        entityType: cat === 'Individual' ? 'Person' : 'Org',
      };
    }
    mutateProposal(nextPatch);
  }

  const activeRiskMatrix = meta?.riskMatrix ?? DEFAULT_PROPOSAL_RISK_MATRIX;

  const mergedPartnerOptions = useMemo(() => {
    const platform = meta?.requestingPartners ?? [];
    const e3 = meta?.partners3e ?? [];
    const seenIds = new Set(platform.map((p) => p.id));
    const seenNames = new Set(platform.map((p) => p.name.toLowerCase()));
    const extra3e = e3.filter((p) => !seenIds.has(p.id) && !seenNames.has(p.name.toLowerCase()));
    return { platform, extra3e };
  }, [meta]);

  function riskBadgeClasses(rating?: string) {
    if (rating === 'Critical') return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800';
    if (rating === 'High') return 'bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300 border-orange-200 dark:border-orange-800';
    if (rating === 'Medium') return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
  }

  function mutateProposal(patch: Partial<ProposalRecord>) {
    isDirtyRef.current = true;
    setActiveProposal((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  // Background autosave for existing proposals (incomplete timelines allowed during autosave)
  useEffect(() => {
    if (!activeProposal || !activeProposal.id || !isDirtyRef.current) return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(async () => {
      try {
        setAutosaveNote('Autosaving draft...');
        const res = await apiRequest<{ proposal: ProposalRecord }>(
          `/api/proposals/${activeProposal.id}`,
          activeUserId,
          {
            method: 'PUT',
            body: JSON.stringify({ ...activeProposal, isAutosave: true }),
          }
        );
        isDirtyRef.current = false;
        setActiveProposal((cur) =>
          cur && cur.id === res.proposal.id
            ? { ...cur, calculation: res.proposal.calculation, approvalStatus: res.proposal.approvalStatus, pricingVersion: res.proposal.pricingVersion }
            : cur
        );
        setAutosaveNote(`Draft autosaved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      } catch {
        setAutosaveNote('Autosave paused');
      }
    }, 1800);
    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    };
  }, [activeProposal, activeUserId]);

  async function saveManual() {
    if (!activeProposal) return;
    if (!activeProposal.title.trim() || !activeProposal.clientName.trim()) {
      setFeedback({ type: 'error', msg: 'Please enter a Proposal Title and Client Name first.' });
      return;
    }
    if (activeProposal.phases.some((p) => !p.timeline.trim())) {
      setFeedback({ type: 'error', msg: 'Every phase requires an approximate timeline before manual saving.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = activeProposal.id
        ? await apiRequest<{ proposal: ProposalRecord; pricingChanged?: boolean }>(
            `/api/proposals/${activeProposal.id}`,
            activeUserId,
            { method: 'PUT', body: JSON.stringify({ ...activeProposal, isAutosave: false }) }
          )
        : await apiRequest<{ proposal: ProposalRecord }>(
            '/api/proposals',
            activeUserId,
            { method: 'POST', body: JSON.stringify({ ...activeProposal, isAutosave: false }) }
          );
      isDirtyRef.current = false;
      setActiveProposal(res.proposal);
      setAutosaveNote('Saved');
      setFeedback({
        type: 'info',
        msg: 'pricingChanged' in res && res.pricingChanged
          ? `Saved ${res.proposal.referenceNumber} (v${res.proposal.pricingVersion}). Affected approvals invalidated due to pricing changes.`
          : `Saved ${res.proposal.referenceNumber}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function duplicateProposal(id: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ proposal: ProposalRecord }>(
        `/api/proposals/${id}/duplicate`,
        activeUserId,
        { method: 'POST' }
      );
      resetAiDraftState();
      setActiveProposal(res.proposal);
      setSubTab('editor');
      setFeedback({ type: 'info', msg: `Duplicated as ${res.proposal.referenceNumber} with all discounts & allocations preserved.` });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function deleteProposal(id: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ note: string }>(`/api/proposals/${id}`, activeUserId, { method: 'DELETE' });
      if (activeProposal?.id === id) {
        setActiveProposal(null);
        setSubTab('my_proposals');
      }
      setFeedback({ type: 'info', msg: res.note || 'Proposal deleted.' });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function runQuickCalc() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ calculation: ProposalRecord['calculation'] }>(
        '/api/proposals/quick-calculate',
        activeUserId,
        {
          method: 'POST',
          body: JSON.stringify({
            currency: quickCurrency,
            phases: quickPhases,
            riskAnswers: quickRisk,
          }),
        }
      );
      setQuickCalc(res.calculation ?? null);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function runAiDraft() {
    if (!activeProposal) return;
    setAiBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        draft: {
          proposalName?: string;
          matterDescription?: string;
          executiveSummary: string;
          assumptions: string[];
          phases: Array<{ name: string; scopeDescription: string; timeline: string; feeStructure: FeeStructure }>;
          precedentCitations: string[];
          reviewNotice: string;
        };
      }>('/api/proposal-ai/draft', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          proposalId: activeProposal.id || undefined,
          title: activeProposal.title || 'Legal Proposal',
          clientName: activeProposal.clientName || 'Client',
          practiceArea: activeProposal.practiceArea,
          jurisdiction: activeProposal.jurisdiction,
          briefText: aiBrief,
          rfpFileName: rfpFile?.name,
          rfpBase64: rfpFile?.base64,
        }),
      });
      const d = res.draft;
      const nextMatterDesc = (d.matterDescription || '').trim().slice(0, 160);
      const currentDetails = (activeProposal.clientDetails ?? {}) as Record<string, unknown>;
      const currentLab =
        currentDetails.proposalLab && typeof currentDetails.proposalLab === 'object'
          ? (currentDetails.proposalLab as Record<string, unknown>)
          : {};
      const shouldUpdateTitle =
        Boolean(d.proposalName?.trim()) &&
        (!activeProposal.title.trim() || /^untitled/i.test(activeProposal.title.trim()) || activeProposal.title.trim() === 'Legal Proposal');
      mutateProposal({
        ...(shouldUpdateTitle ? { title: d.proposalName!.trim() } : {}),
        ...(nextMatterDesc
          ? {
              clientDetails: {
                ...currentDetails,
                matterDescription: nextMatterDesc,
                proposalLab: {
                  ...currentLab,
                  matterDescription: nextMatterDesc,
                },
              },
            }
          : {}),
        executiveSummary: d.executiveSummary || activeProposal.executiveSummary,
        assumptions: d.assumptions.length > 0 ? d.assumptions : activeProposal.assumptions,
        phases:
          d.phases.length > 0
            ? d.phases.slice(0, MAX_PROPOSAL_PHASES).map((ph, idx) => ({
                id: `ph-ai-${Date.now()}-${idx}`,
                phaseOrder: idx + 1,
                name: ph.name,
                scopeDescription: ph.scopeDescription,
                assumptions: '',
                timeline: (ph.timeline || '').trim(),
                feeStructure: ph.feeStructure,
                discountPct: ph.feeStructure === 'discounted_hourly' ? DEFAULT_HOURLY_DISCOUNT_PCT : 0,
                quotedFee: 0,
                allocations: [],
              }))
            : activeProposal.phases,
      });
      setFeedback({
        type: 'info',
        msg: `${d.reviewNotice}${d.precedentCitations.length ? ` Precedents cited: ${d.precedentCitations.join(', ')}` : ''}`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setAiBusy(false);
    }
  }

  async function addContributor() {
    if (!activeProposal?.id || !contribUserId) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ proposal: ProposalRecord }>(
        `/api/proposals/${activeProposal.id}/contributors`,
        activeUserId,
        { method: 'POST', body: JSON.stringify({ userId: contribUserId }) }
      );
      setActiveProposal(res.proposal);
      setContribUserId('');
      setFeedback({ type: 'info', msg: 'Contributor added. They keep their own pricing visibility rules.' });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function removeContributor(userId: string) {
    if (!activeProposal?.id) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ proposal: ProposalRecord }>(
        `/api/proposals/${activeProposal.id}/contributors/${encodeURIComponent(userId)}`,
        activeUserId,
        { method: 'DELETE' }
      );
      setActiveProposal(res.proposal);
      setFeedback({ type: 'info', msg: 'Contributor removed.' });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function recordPartnerDecision(decision: 'approved' | 'rejected' | 'returned') {
    if (!activeProposal?.id) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ proposal: ProposalRecord }>(
        `/api/proposals/${activeProposal.id}/approvals`,
        activeUserId,
        {
          method: 'POST',
          body: JSON.stringify({ stage: 'requesting_partner', decision, comments: partnerComment }),
        }
      );
      setActiveProposal(res.proposal);
      setPartnerComment('');
      setFeedback({ type: 'info', msg: `Requesting Partner sign-off recorded (${decision}).` });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  function resolveDefaultFirstPartnerId(p: ProposalRecord): string {
    const reqId = String(p.requestingPartnerId ?? '').trim();
    const reqName = String(p.requestingPartnerName ?? '').trim().toLowerCase();
    const { platform, extra3e } = mergedPartnerOptions;

    if (reqId) {
      const byPlatId = platform.find((u) => u.id === reqId);
      if (byPlatId) return byPlatId.id;
      const byE3Id = extra3e.find((u) => u.id === reqId || u.elite3ePartnerId === reqId);
      if (byE3Id) return byE3Id.id;
    }
    if (reqName) {
      const byPlatName = platform.find((u) => u.name.trim().toLowerCase() === reqName);
      if (byPlatName) return byPlatName.id;
      const byE3Name = extra3e.find((u) => u.name.trim().toLowerCase() === reqName);
      if (byE3Name) return byE3Name.id;
    }
    return reqId;
  }

  function getProposalLabConfig(p: ProposalRecord) {
    const details = (p.clientDetails ?? {}) as Record<string, unknown>;
    const raw = (details.proposalLab && typeof details.proposalLab === 'object'
      ? details.proposalLab
      : {}) as Record<string, unknown>;
    const rawSlots = Array.isArray(raw.partnerSlots)
      ? raw.partnerSlots.map((s) => String(s ?? '').trim())
      : [];
    const defaultDate = new Date().toISOString().slice(0, 10);
    const fmt: 'short' | 'mid' =
      raw.format === 'mid' || raw.format === 'short' ? raw.format : exportFormat;
    const firstPctRaw = Number(raw.firstPaymentPct);
    const secondWeeksRaw = Number(raw.secondPaymentWeeks);
    const autoFirstPartner = resolveDefaultFirstPartnerId(p);
    const allKnownIds = new Set([
      ...mergedPartnerOptions.platform.map((u) => u.id),
      ...mergedPartnerOptions.extra3e.map((u) => u.id),
    ]);
    const savedSlot0 = rawSlots[0] ?? '';
    const slot0 =
      savedSlot0 && (allKnownIds.size === 0 || allKnownIds.has(savedSlot0))
        ? savedSlot0
        : autoFirstPartner;
    const rawMid =
      raw.midSelections && typeof raw.midSelections === 'object'
        ? (raw.midSelections as Record<string, unknown>)
        : {};
    const jurText = `${p.jurisdiction || ''} ${p.office || ''}`.toLowerCase();
    const defaultCover = midCatalog?.covers?.length
      ? (jurText.includes('saudi') || jurText.includes('ksa') || jurText.includes('riyadh') || jurText.includes('khobar') || jurText.includes('jeddah')
          ? midCatalog.covers.find((c) => /ksa/i.test(c.label))?.slideNumber
          : jurText.includes('uae') || jurText.includes('dubai') || jurText.includes('abu dhabi') || jurText.includes('adgm') || jurText.includes('difc')
            ? midCatalog.covers.find((c) => /uae/i.test(c.label))?.slideNumber
            : midCatalog.covers.find((c) => /generic/i.test(c.label))?.slideNumber) ?? midCatalog.covers[0].slideNumber
      : 1;
    const defaultAbout = midCatalog?.aboutUs?.map((a) => a.slideNumber) ?? [23, 24, 25, 26];
    const practiceNorm = (p.practiceArea || '').toLowerCase();
    const practiceTokens = practiceNorm.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
    const autoPracticeSlides =
      midCatalog?.practiceAreas?.length && practiceTokens.length > 0
        ? midCatalog.practiceAreas
            .filter((ps) => {
              const lbl = ps.label.toLowerCase();
              return practiceTokens.some((tok) => lbl.includes(tok));
            })
            .slice(0, 6)
            .map((ps) => ps.slideNumber)
        : [];
    const resolvePartnerNameById = (id: string) =>
      mergedPartnerOptions.platform.find((u) => u.id === id)?.name ??
      mergedPartnerOptions.extra3e.find((u) => u.id === id || u.elite3ePartnerId === id)?.name ??
      '';
    const selectedPartnerNames = [slot0, rawSlots[1] ?? '', rawSlots[2] ?? '']
      .filter(Boolean)
      .map(resolvePartnerNameById)
      .filter(Boolean)
      .map((n) => n.toLowerCase());
    const autoBioKeys =
      midCatalog?.biographies?.length && selectedPartnerNames.length > 0
        ? midCatalog.biographies
            .filter((b) =>
              selectedPartnerNames.some((pn) => {
                const bn = b.name.toLowerCase();
                return bn === pn || bn.split(/\s+/)[0] === pn.split(/\s+/)[0];
              })
            )
            .map((b) => b.key)
        : [];

    const parseNumArr = (val: unknown): number[] | null =>
      Array.isArray(val) ? val.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0) : null;

    const midSelections = {
      coverSlide: Number.isFinite(Number(rawMid.coverSlide)) && Number(rawMid.coverSlide) > 0
        ? Number(rawMid.coverSlide)
        : defaultCover,
      aboutUsSlides: parseNumArr(rawMid.aboutUsSlides) ?? defaultAbout,
      practiceSlides: parseNumArr(rawMid.practiceSlides) ?? autoPracticeSlides,
      optionalServiceSlides: parseNumArr(rawMid.optionalServiceSlides) ?? [],
      bioKeys: Array.isArray(rawMid.bioKeys)
        ? rawMid.bioKeys.map((x) => String(x)).filter(Boolean)
        : autoBioKeys,
      bioStyle: (rawMid.bioStyle === 'full' ? 'full' : 'half') as 'half' | 'full',
    };

    const matterDescription =
      typeof raw.matterDescription === 'string'
        ? raw.matterDescription
        : typeof details.matterDescription === 'string'
          ? details.matterDescription
          : '';

    return {
      format: fmt,
      dealTitle: typeof raw.dealTitle === 'string' ? raw.dealTitle : '',
      matterDescription,
      proposalDate:
        typeof raw.proposalDate === 'string' && raw.proposalDate.trim()
          ? raw.proposalDate
          : defaultDate,
      partnerSlots: [
        slot0,
        rawSlots[1] ?? '',
        rawSlots[2] ?? '',
      ] as [string, string, string],
      firstPaymentPct: Number.isFinite(firstPctRaw) ? Math.max(0, Math.min(100, firstPctRaw)) : 50,
      secondPaymentWeeks: Number.isFinite(secondWeeksRaw)
        ? Math.max(0, Math.min(260, Math.round(secondWeeksRaw)))
        : 4,
      includeHourlyRates: raw.includeHourlyRates !== false,
      includeCostsAndExpenses: raw.includeCostsAndExpenses !== false,
      includeAssumptions: raw.includeAssumptions !== false,
      midSelections,
    };
  }

  function updateProposalLab(
    patch: Partial<ReturnType<typeof getProposalLabConfig>>
  ) {
    if (!activeProposal) return;
    const nextLab = { ...getProposalLabConfig(activeProposal), ...patch };
    if (patch.format) setExportFormat(patch.format);
    mutateProposal({
      clientDetails: {
        ...(activeProposal.clientDetails ?? {}),
        ...(patch.matterDescription !== undefined ? { matterDescription: patch.matterDescription } : {}),
        proposalLab: nextLab,
      },
    });
  }

  const loadSpAssets = useCallback(
    async (forceRefresh = false) => {
      setSpAssetsBusy(true);
      try {
        const res = await apiRequest<{
          ok: boolean;
          folderPath: string;
          contactCards: Array<{ id: string; name: string; webUrl?: string; sizeBytes: number }>;
          templates: Array<{ id: string; name: string; webUrl?: string; sizeBytes: number }>;
          error?: string;
        }>(`/api/proposals/assets${forceRefresh ? '?refresh=true' : ''}`, activeUserId);
        setSpAssets(res);
      } catch (err) {
        setSpAssets({
          ok: false,
          folderPath: 'public/assets/proposals/templates',
          contactCards: [],
          templates: [],
          error: (err as Error).message,
        });
      } finally {
        setSpAssetsBusy(false);
      }
    },
    [activeUserId]
  );

  const loadMidCatalog = useCallback(
    async (forceRefresh = false) => {
      setMidCatalogBusy(true);
      try {
        const res = await apiRequest<{
          ok: boolean;
          fileName: string;
          totalSlides: number;
          covers: Array<{ slideNumber: number; label: string; layoutName: string }>;
          aboutUs: Array<{ slideNumber: number; label: string; layoutName: string }>;
          practiceAreas: Array<{ slideNumber: number; label: string; layoutName: string }>;
          optionalServices: Array<{ slideNumber: number; label: string; layoutName: string }>;
          biographies: Array<{
            key: string;
            name: string;
            roleTitle: string;
            seniorityRank: number;
            halfPageSlide?: number;
            fullPageSlides: number[];
            preview: string;
          }>;
          error?: string;
        }>(`/api/proposals/mid-template-catalog${forceRefresh ? '?refresh=true' : ''}`, activeUserId);
        setMidCatalog(res);
      } catch (err) {
        setMidCatalog({
          ok: false,
          fileName: 'mid_form_template_optional_services.pptx',
          totalSlides: 0,
          covers: [],
          aboutUs: [],
          practiceAreas: [],
          optionalServices: [],
          biographies: [],
          error: (err as Error).message,
        });
      } finally {
        setMidCatalogBusy(false);
      }
    },
    [activeUserId]
  );

  useEffect(() => {
    if (subTab === 'editor' && stage === 'export' && !spAssets && !spAssetsBusy) {
      void loadSpAssets(false);
    }
  }, [subTab, stage, spAssets, spAssetsBusy, loadSpAssets]);

  useEffect(() => {
    if (subTab === 'editor' && stage === 'export' && !midCatalog && !midCatalogBusy) {
      void loadMidCatalog(false);
    }
  }, [subTab, stage, midCatalog, midCatalogBusy, loadMidCatalog]);

  function findSpCardMatch(partnerId: string): string | null {
    if (!partnerId || !spAssets?.ok || spAssets.contactCards.length === 0) return null;
    const pObj =
      mergedPartnerOptions.platform.find((u) => u.id === partnerId) ??
      mergedPartnerOptions.extra3e.find((u) => u.id === partnerId || u.elite3ePartnerId === partnerId);
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const target = norm(pObj?.name ?? '');
    if (!target) return null;
    const tokens = target.split(' ').filter((t) => t.length >= 2);
    for (const c of spAssets.contactCards) {
      if (norm(c.name) === target) return c.name;
    }
    for (const c of spAssets.contactCards) {
      const fTokens = new Set(norm(c.name).split(' ').filter(Boolean));
      if (tokens.every((t) => fTokens.has(t))) return c.name;
    }
    return null;
  }

  useEffect(() => {
    return () => {
      if (pptxTimerRef.current) clearInterval(pptxTimerRef.current);
      if (pptxCloseRef.current) clearTimeout(pptxCloseRef.current);
    };
  }, []);

  useEffect(() => {
    if (!pptxProgress.active) return;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!pptxProgress.done) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [pptxProgress.active, pptxProgress.done]);

  async function runPptxExport() {
    if (!activeProposal?.id) {
      setFeedback({ type: 'error', msg: 'Please save the proposal first before exporting PowerPoint.' });
      return;
    }
    if (pptxProgress.active) return;
    const labCfg = getProposalLabConfig(activeProposal);
    const formatLabel = labCfg.format === 'mid' ? 'Mid form' : 'Short form';
    const willSaveSp = Boolean(saveToSp);

    if (pptxTimerRef.current) clearInterval(pptxTimerRef.current);
    if (pptxCloseRef.current) clearTimeout(pptxCloseRef.current);

    setBusy(true);
    setFeedback(null);
    setPptxProgress({
      active: true,
      percent: 8,
      stepIndex: 0,
      label: 'Validating proposal scope, phases and pricing...',
      formatLabel,
      savingToSp: willSaveSp,
      done: false,
    });

    const startedAt = Date.now();
    pptxTimerRef.current = setInterval(() => {
      const elapsedSec = (Date.now() - startedAt) / 1000;
      let nextPct = 8;
      let nextStep = 0;
      let nextLabel = 'Validating proposal scope, phases and pricing...';

      if (elapsedSec < 1.2) {
        nextPct = Math.min(20, Math.round(8 + elapsedSec * 10));
        nextStep = 0;
        nextLabel = 'Validating proposal scope, phases and pricing...';
      } else if (elapsedSec < 3.5) {
        nextPct = Math.min(48, Math.round(20 + (elapsedSec - 1.2) * 12));
        nextStep = 1;
        nextLabel = 'Loading bundled contact cards & branded template...';
      } else if (elapsedSec < 7.0) {
        nextPct = Math.min(76, Math.round(48 + (elapsedSec - 3.5) * 8));
        nextStep = 2;
        nextLabel = `Populating ${formatLabel} PowerPoint template...`;
      } else {
        // Slowly ease toward 90% until the server finishes responding
        nextPct = Math.min(90, Math.round(76 + (elapsedSec - 7.0) * 1.4));
        nextStep = 3;
        nextLabel = willSaveSp
          ? 'Saving copy to SharePoint practice folder...'
          : 'Packaging PowerPoint file for download...';
      }

      setPptxProgress((prev) => {
        if (!prev.active || prev.done) return prev;
        return {
          ...prev,
          percent: Math.max(prev.percent, nextPct),
          stepIndex: Math.max(prev.stepIndex, nextStep),
          label: nextLabel,
        };
      });
    }, 250);

    try {
      const res = await apiRequest<{
        exportId?: string;
        version?: number;
        fileName: string;
        destination: string;
        templateSource?: 'sharepoint' | 'local' | 'generated';
        templateFileName?: string | null;
        sharepointFolderPath?: string | null;
        sharepointWebUrl?: string | null;
        sharepointWarning?: string | null;
        embeddedContactCards?: string[];
        base64Pptx: string;
      }>(`/api/proposals/${activeProposal.id}/export-pptx`, activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          format: labCfg.format,
          saveToSharePoint: willSaveSp,
          proposalLab: labCfg,
        }),
      });

      if (pptxTimerRef.current) {
        clearInterval(pptxTimerRef.current);
        pptxTimerRef.current = null;
      }

      setPptxProgress((prev) => ({
        ...prev,
        percent: 94,
        stepIndex: 4,
        label: 'Starting download and refreshing export history...',
      }));

      downloadBase64File(
        res.base64Pptx,
        res.fileName,
        'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      );
      const cardNote =
        res.embeddedContactCards && res.embeddedContactCards.length > 0
          ? ` Embedded ${res.embeddedContactCards.length} contact card${res.embeddedContactCards.length === 1 ? '' : 's'}.`
          : '';
      const tplNote =
        res.templateSource === 'sharepoint'
          ? ` Built from SharePoint template (${res.templateFileName || formatLabel}).`
          : res.templateSource === 'local'
          ? ` Built from app template (${res.templateFileName || formatLabel}).`
          : '';
      setFeedback({
        type: 'info',
        msg:
          res.destination === 'sharepoint'
            ? `Saved to SharePoint (${res.sharepointFolderPath || 'Precedent Proposals'}) and downloaded ${res.fileName}.${tplNote}${cardNote}`
            : `Downloaded ${res.fileName} locally.${tplNote}${cardNote}${res.sharepointWarning ? ` (${res.sharepointWarning})` : ''}`,
      });
      const fresh = await apiRequest<{ proposal: ProposalRecord }>(`/api/proposals/${activeProposal.id}`, activeUserId);
      setActiveProposal(fresh.proposal);

      setPptxProgress((prev) => ({
        ...prev,
        percent: 100,
        stepIndex: 5,
        label: 'PowerPoint ready and downloaded.',
        done: true,
      }));

      await new Promise<void>((resolve) => {
        pptxCloseRef.current = setTimeout(() => {
          pptxCloseRef.current = null;
          setPptxProgress((prev) => ({ ...prev, active: false, done: false, percent: 0, stepIndex: 0 }));
          resolve();
        }, 650);
      });
    } catch (err) {
      if (pptxTimerRef.current) {
        clearInterval(pptxTimerRef.current);
        pptxTimerRef.current = null;
      }
      setPptxProgress((prev) => ({ ...prev, active: false, done: false, percent: 0, stepIndex: 0 }));
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function deleteProposalExport(exportId: string) {
    if (!activeProposal?.id) return;
    setDeletingExportId(exportId);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedId: string;
        fileName: string;
        sharepointDeleted?: boolean;
        sharepointWarning?: string | null;
      }>(`/api/proposals/${activeProposal.id}/exports/${exportId}`, activeUserId, {
        method: 'DELETE',
      });
      setConfirmDeleteExportId(null);
      setFeedback({
        type: 'info',
        msg: res.sharepointDeleted
          ? `Deleted ${res.fileName} from Export History and SharePoint.`
          : `Deleted ${res.fileName} from Export History.${res.sharepointWarning ? ` (SharePoint: ${res.sharepointWarning})` : ''}`,
      });
      const fresh = await apiRequest<{ proposal: ProposalRecord }>(`/api/proposals/${activeProposal.id}`, activeUserId);
      setActiveProposal(fresh.proposal);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setDeletingExportId(null);
    }
  }

  async function fetchAndApply3ERate(
    targetMode: 'editor' | 'quick',
    phaseId: string,
    allocId: string,
    opts: { partnerRecordId?: string | null; timekeeperId?: string | null; tkprIndex?: number | null; refresh?: boolean }
  ) {
    const patchAlloc = (patch: Partial<AllocRow>) => {
      const updater = (prev: PhaseRow[]) =>
        prev.map((p) =>
          p.id === phaseId
            ? { ...p, allocations: p.allocations.map((a) => (a.id === allocId ? { ...a, ...patch } : a)) }
            : p
        );
      if (targetMode === 'quick') {
        setQuickPhases(updater);
      } else {
        isDirtyRef.current = true;
        setActiveProposal((cur) => (cur ? { ...cur, phases: updater(cur.phases) } : cur));
      }
    };

    patchAlloc({ rateLoading: true, rateNote: null });
    try {
      const qs = new URLSearchParams();
      if (opts.partnerRecordId) qs.set('id', opts.partnerRecordId);
      if (opts.timekeeperId) qs.set('timekeeperId', opts.timekeeperId);
      if (opts.tkprIndex) qs.set('tkprIndex', String(opts.tkprIndex));
      if (opts.refresh) qs.set('refresh', 'true');
      const res = await apiRequest<{
        allowed: boolean;
        standardHourlyRate: number | null;
        rateCurrency?: string;
        rateAsOfDate?: string | null;
        rateSource?: string;
        message?: string;
        gradeBaselineRate?: number | null;
      }>(`/api/proposals/fee-earners/rate?${qs.toString()}`, activeUserId);

      if (!res.allowed) {
        patchAlloc({ rateLoading: false, rateSource: 'restricted' });
        return;
      }
      if (res.standardHourlyRate && res.standardHourlyRate > 0) {
        patchAlloc({
          hourlyRate: res.standardHourlyRate,
          rateCurrency: res.rateCurrency || 'USD',
          rateAsOfDate: res.rateAsOfDate || null,
          rateSource: res.rateSource || '3e_timecard',
          rateLoading: false,
          rateNote: null,
        });
      } else {
        patchAlloc({
          ...(res.gradeBaselineRate ? { hourlyRate: res.gradeBaselineRate } : {}),
          rateSource: res.rateSource || 'not_found_in_3e',
          rateAsOfDate: null,
          rateLoading: false,
          rateNote: res.message || 'No 3E timecard standard rate found (grade baseline used).',
        });
      }
    } catch (err) {
      patchAlloc({
        rateLoading: false,
        rateNote: `Could not fetch 3E rate: ${(err as Error).message}`,
      });
    }
  }

  function renderPhasePricingRows(
    phases: PhaseRow[],
    setPhases: (next: PhaseRow[]) => void,
    canSeeRates: boolean,
    targetMode: 'editor' | 'quick'
  ) {
    const getRowSearch = (allocId: string, fallbackQuery = '') =>
      rowFeSearch[allocId] ?? {
        query: fallbackQuery,
        open: false,
        loading: false,
        includeInactive: false,
        results: [],
        searched: false,
        error: null,
      };

    const scheduleRowSearch = (allocId: string, nextQuery: string, includeInactive: boolean) => {
      if (feSearchTimersRef.current[allocId]) {
        clearTimeout(feSearchTimersRef.current[allocId]);
        delete feSearchTimersRef.current[allocId];
      }
      const trimmed = nextQuery.trim();
      setRowFeSearch((prev) => ({
        ...prev,
        [allocId]: {
          query: nextQuery,
          open: trimmed.length >= 2,
          loading: trimmed.length >= 2,
          includeInactive,
          results: trimmed.length >= 2 ? (prev[allocId]?.results ?? []) : [],
          searched: false,
          error: null,
        },
      }));
      if (trimmed.length >= 2) {
        feSearchTimersRef.current[allocId] = setTimeout(() => {
          void runRowFeeEarnerSearch(allocId, nextQuery, includeInactive);
        }, 250);
      }
    };

    const closeRowSearch = (allocId: string) => {
      setRowFeSearch((prev) => {
        const cur = prev[allocId];
        if (!cur || !cur.open) return prev;
        return { ...prev, [allocId]: { ...cur, open: false } };
      });
    };

    const assignFeeEarnerToRow = (pIdx: number, aIdx: number, fe: FeeEarnerDirectoryItem) => {
      const ph = phases[pIdx];
      const al = ph?.allocations[aIdx];
      if (!ph || !al) return;
      if (feSearchTimersRef.current[al.id]) {
        clearTimeout(feSearchTimersRef.current[al.id]);
        delete feSearchTimersRef.current[al.id];
      }
      const initialRate = canSeeRates
        ? (fe.standardHourlyRate ?? gradeRateMap.get(fe.grade) ?? null)
        : null;
      setPhases(
        phases.map((x, i) =>
          i === pIdx
            ? {
                ...x,
                allocations: x.allocations.map((y, j) =>
                  j === aIdx
                    ? {
                        ...y,
                        userId: fe.linkedUserId ?? null,
                        timekeeperName: fe.name,
                        grade: fe.grade,
                        hourlyRate: initialRate,
                        partnerRecordId: fe.id,
                        timekeeperId: fe.timekeeperId || null,
                        tkprIndex: fe.tkprIndex ?? null,
                        office: fe.office || null,
                        practice: fe.practice || null,
                        email: fe.email || null,
                        rateSource: canSeeRates ? fe.rateSource : null,
                        rateCurrency: canSeeRates ? fe.rateCurrency : null,
                        rateAsOfDate: canSeeRates ? fe.rateAsOfDate : null,
                        rateLoading: canSeeRates,
                        rateNote: null,
                      }
                    : y
                ),
              }
            : x
        )
      );
      setRowFeSearch((prev) => ({
        ...prev,
        [al.id]: {
          query: fe.name,
          open: false,
          loading: false,
          includeInactive: prev[al.id]?.includeInactive ?? false,
          results: [],
          searched: false,
          error: null,
        },
      }));
      if (canSeeRates) {
        void fetchAndApply3ERate(targetMode, ph.id, al.id, {
          partnerRecordId: fe.id,
          timekeeperId: fe.timekeeperId,
          tkprIndex: fe.tkprIndex,
        });
      }
    };

    const addBlankFeeEarnerRow = (pIdx: number) => {
      const allocId = `pa-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const newAlloc: AllocRow = {
        id: allocId,
        timekeeperName: '',
        grade: '',
        hours: 0,
        hourlyRate: null,
        partnerRecordId: null,
        timekeeperId: null,
        tkprIndex: null,
        office: null,
        practice: null,
        email: null,
        rateSource: null,
        rateCurrency: null,
        rateAsOfDate: null,
        rateLoading: false,
        rateNote: null,
      };
      setPhases(
        phases.map((x, i) => (i === pIdx ? { ...x, allocations: [...x.allocations, newAlloc] } : x))
      );
      setRowFeSearch((prev) => ({
        ...prev,
        [allocId]: {
          query: '',
          open: false,
          loading: false,
          includeInactive: false,
          results: [],
          searched: false,
          error: null,
        },
      }));
    };

    const clearFeeEarnerFromRow = (pIdx: number, aIdx: number) => {
      const ph = phases[pIdx];
      const al = ph?.allocations[aIdx];
      if (!ph || !al) return;
      if (feSearchTimersRef.current[al.id]) {
        clearTimeout(feSearchTimersRef.current[al.id]);
        delete feSearchTimersRef.current[al.id];
      }
      setPhases(
        phases.map((x, i) =>
          i === pIdx
            ? {
                ...x,
                allocations: x.allocations.map((y, j) =>
                  j === aIdx
                    ? {
                        ...y,
                        userId: null,
                        timekeeperName: '',
                        grade: '',
                        hourlyRate: null,
                        partnerRecordId: null,
                        timekeeperId: null,
                        tkprIndex: null,
                        office: null,
                        practice: null,
                        email: null,
                        rateSource: null,
                        rateCurrency: null,
                        rateAsOfDate: null,
                        rateLoading: false,
                        rateNote: null,
                      }
                    : y
                ),
              }
            : x
        )
      );
      setRowFeSearch((prev) => ({
        ...prev,
        [al.id]: {
          query: '',
          open: false,
          loading: false,
          includeInactive: prev[al.id]?.includeInactive ?? false,
          results: [],
          searched: false,
          error: null,
        },
      }));
    };

    const removeFeeEarnerRow = (pIdx: number, aIdx: number) => {
      const ph = phases[pIdx];
      const al = ph?.allocations[aIdx];
      if (al) {
        if (feSearchTimersRef.current[al.id]) {
          clearTimeout(feSearchTimersRef.current[al.id]);
          delete feSearchTimersRef.current[al.id];
        }
        setRowFeSearch((prev) => {
          const next = { ...prev };
          delete next[al.id];
          return next;
        });
      }
      setPhases(
        phases.map((x, i) =>
          i === pIdx ? { ...x, allocations: x.allocations.filter((_, j) => j !== aIdx) } : x
        )
      );
    };

    const activeCurrency = targetMode === 'quick' ? quickCurrency : (activeProposal?.currency ?? 'USD');

    return (
      <div className="space-y-4">
        {phases.map((ph, pIdx) => {
          const phaseTotalHrs = ph.allocations.reduce((s, a) => s + (Number(a.hours) || 0), 0);
          const phaseTotalEst = ph.allocations.reduce(
            (s, a) => s + (Number(a.hours) || 0) * (Number(a.hourlyRate) || 0),
            0
          );

          return (
            <div key={ph.id} className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
              {/* Phase Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  value={ph.name}
                  onChange={(e) => setPhases(phases.map((x, i) => (i === pIdx ? { ...x, name: e.target.value } : x)))}
                  className="font-semibold text-xs px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex-1 min-w-[200px]"
                />
                <select
                  value={ph.feeStructure}
                  onChange={(e) => {
                    const fs = e.target.value as FeeStructure;
                    setPhases(
                      phases.map((x, i) =>
                        i === pIdx
                          ? {
                              ...x,
                              feeStructure: fs,
                              discountPct: fs === 'discounted_hourly' ? DEFAULT_HOURLY_DISCOUNT_PCT : 0,
                            }
                          : x
                      )
                    );
                  }}
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="fixed_fee">Fixed Fee</option>
                  <option value="fee_estimate">Fee Estimate</option>
                  <option value="standard_hourly">Standard Hourly</option>
                  <option value="discounted_hourly">Discounted Hourly (default 10%)</option>
                  <option value="success_fee">Success Fee</option>
                </select>
                {ph.feeStructure === 'discounted_hourly' && (
                  <select
                    value={ph.discountPct || DEFAULT_HOURLY_DISCOUNT_PCT}
                    onChange={(e) => setPhases(phases.map((x, i) => (i === pIdx ? { ...x, discountPct: Number(e.target.value) } : x)))}
                    className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {APPROVED_DISCOUNT_OPTIONS.map((d) => (
                      <option key={d} value={d}>{d}% discount</option>
                    ))}
                  </select>
                )}
                {(ph.feeStructure === 'fixed_fee' || ph.feeStructure === 'fee_estimate' || ph.feeStructure === 'success_fee') && (
                  <input
                    type="number"
                    min={0}
                    value={ph.quotedFee}
                    onChange={(e) => setPhases(phases.map((x, i) => (i === pIdx ? { ...x, quotedFee: Number(e.target.value) } : x)))}
                    placeholder="Quoted fee"
                    className="w-32 px-2.5 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                )}
                <input
                  value={ph.timeline}
                  onChange={(e) => setPhases(phases.map((x, i) => (i === pIdx ? { ...x, timeline: e.target.value } : x)))}
                  placeholder="Timeline (required)"
                  className="w-36 px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                {phases.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      ph.allocations.forEach((al) => {
                        if (feSearchTimersRef.current[al.id]) {
                          clearTimeout(feSearchTimersRef.current[al.id]);
                          delete feSearchTimersRef.current[al.id];
                        }
                      });
                      setPhases(phases.filter((_, i) => i !== pIdx).map((x, i) => ({ ...x, phaseOrder: i + 1 })));
                    }}
                    className="p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded"
                    aria-label="Remove phase"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Fee Earner Rows (Blank rows added on demand; type to search & fetch from 3E) */}
              {ph.allocations.length === 0 ? (
                <div className="px-3 py-3 rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40 text-[11px] text-slate-500">
                  No fee earners added yet. Click <strong>Add Fee Earner Row</strong> below, then type to search and fetch a fee earner from Elite 3E.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="hidden md:grid md:grid-cols-[1.6fr_160px_78px_120px_100px_26px] gap-2 px-2 text-[10px] uppercase tracking-wide text-slate-500">
                    <span>Fee Earner (Search 3E)</span>
                    <span>Grade / Title</span>
                    <span>Hours</span>
                    <span>Std Rate (3E)</span>
                    <span className="text-right">Est. Fee</span>
                    <span />
                  </div>
                  {ph.allocations.map((al, aIdx) => {
                    const rs = getRowSearch(al.id, al.timekeeperName);
                    const hasLinked3E = Boolean(al.partnerRecordId || al.timekeeperId || al.tkprIndex);
                    const rowLineTotal = (Number(al.hours) || 0) * (Number(al.hourlyRate) || 0);
                    return (
                      <div
                        key={al.id}
                        className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5"
                      >
                        <div className="flex flex-wrap md:grid md:grid-cols-[1.6fr_160px_78px_120px_100px_26px] items-center gap-2 text-xs">
                          {/* Search & Fetch 3E Fee Earner Combobox */}
                          <div className="relative flex-1 min-w-[220px]">
                            <div className="flex items-center gap-1">
                              <div className="relative flex-1">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1.5 pointer-events-none" />
                                <input
                                  type="text"
                                  value={rs.query}
                                  onChange={(e) => scheduleRowSearch(al.id, e.target.value, rs.includeInactive)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void runRowFeeEarnerSearch(al.id, rs.query, rs.includeInactive);
                                    } else if (e.key === 'Escape') {
                                      closeRowSearch(al.id);
                                    }
                                  }}
                                  placeholder="Type name, 3E #, office, practice..."
                                  className="w-full pl-7 pr-6 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium"
                                />
                                {(rs.query || hasLinked3E) && (
                                  <button
                                    type="button"
                                    title="Clear fee earner"
                                    onClick={() => clearFeeEarnerFromRow(pIdx, aIdx)}
                                    className="absolute right-1.5 top-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              <button
                                type="button"
                                disabled={rs.loading}
                                onClick={() => void runRowFeeEarnerSearch(al.id, rs.query, rs.includeInactive)}
                                title="Search and fetch from Elite 3E"
                                className="px-2 py-1 rounded border border-[#1E3A5F]/40 dark:border-sky-800 bg-slate-50 dark:bg-slate-950 text-[#1E3A5F] dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-slate-800 text-[11px] font-medium shrink-0 inline-flex items-center gap-1"
                              >
                                {rs.loading ? <RefreshCw className="w-3 h-3 animate-spin" /> : 'Fetch'}
                              </button>
                            </div>

                            {rs.open && (
                              <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
                                <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-600 dark:text-slate-400">
                                  <span className="font-mono">
                                    {rs.loading
                                      ? 'Searching Elite 3E...'
                                      : `${rs.results.length} result${rs.results.length === 1 ? '' : 's'}`}
                                  </span>
                                  <div className="flex items-center gap-2.5">
                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={rs.includeInactive}
                                        onChange={(e) => {
                                          const nextInc = e.target.checked;
                                          void runRowFeeEarnerSearch(al.id, rs.query, nextInc);
                                        }}
                                      />
                                      Include inactive
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => closeRowSearch(al.id)}
                                      className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                      aria-label="Close search results"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                                  {rs.error ? (
                                    <div className="px-3 py-2.5 text-[11px] text-rose-600">{rs.error}</div>
                                  ) : rs.loading && rs.results.length === 0 ? (
                                    <div className="px-3 py-3 text-[11px] text-slate-500 text-center">
                                      Fetching matching fee earners from Elite 3E...
                                    </div>
                                  ) : rs.searched && rs.results.length === 0 ? (
                                    <div className="px-3 py-3 text-[11px] text-slate-500 text-center">
                                      No matching fee earners found. Try another name, 3E #, office, or practice.
                                    </div>
                                  ) : (
                                    rs.results.map((fe) => (
                                      <button
                                        key={fe.id}
                                        type="button"
                                        onClick={() => assignFeeEarnerToRow(pIdx, aIdx, fe)}
                                        className="w-full text-left px-2.5 py-2 hover:bg-sky-50/80 dark:hover:bg-slate-800/70 transition-colors flex items-center justify-between gap-3"
                                      >
                                        <div className="min-w-0">
                                          <div className="font-medium text-xs text-slate-900 dark:text-slate-100 truncate">
                                            {fe.name}
                                            {!fe.isActive && (
                                              <span className="ml-1.5 text-[9px] font-mono uppercase px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                                                Inactive
                                              </span>
                                            )}
                                          </div>
                                          <div className="text-[10px] text-slate-500 truncate">
                                            {[
                                              fe.timekeeperId ? `#${fe.timekeeperId}` : '',
                                              fe.grade,
                                              fe.office,
                                              fe.practice,
                                              fe.email || '',
                                            ]
                                              .filter(Boolean)
                                              .join(' · ')}
                                          </div>
                                        </div>
                                        {canSeeRates && (
                                          <div className="font-mono text-[10px] text-right shrink-0 text-slate-700 dark:text-slate-300">
                                            {fe.standardHourlyRate
                                              ? `${fe.rateCurrency || 'USD'} ${fe.standardHourlyRate.toLocaleString('en-US')}/hr`
                                              : 'Fetch rate'}
                                          </div>
                                        )}
                                      </button>
                                    ))
                                  )}
                                </div>
                              </div>
                            )}
                          </div>

                          <select
                            value={al.grade}
                            onChange={(e) => {
                              const g = e.target.value;
                              const defaultRate = g ? (gradeRateMap.get(g) ?? al.hourlyRate ?? null) : null;
                              setPhases(
                                phases.map((x, i) =>
                                  i === pIdx
                                    ? {
                                        ...x,
                                        allocations: x.allocations.map((y, j) =>
                                          j === aIdx
                                            ? {
                                                ...y,
                                                grade: g,
                                                hourlyRate:
                                                  canSeeRates && !hasLinked3E && defaultRate !== null
                                                    ? defaultRate
                                                    : y.hourlyRate,
                                              }
                                            : y
                                        ),
                                      }
                                    : x
                                )
                              );
                            }}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          >
                            <option value="">Select grade...</option>
                            {al.grade && !GRADES.includes(al.grade) && <option value={al.grade}>{al.grade}</option>}
                            {GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
                          </select>
                          <input
                            type="number"
                            min={0}
                            step={0.5}
                            value={al.hours}
                            onChange={(e) =>
                              setPhases(
                                phases.map((x, i) =>
                                  i === pIdx
                                    ? {
                                        ...x,
                                        allocations: x.allocations.map((y, j) =>
                                          j === aIdx ? { ...y, hours: Number(e.target.value) } : y
                                        ),
                                      }
                                    : x
                                )
                              )
                            }
                            placeholder="0"
                            className="w-20 md:w-full px-2 py-1 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                          {canSeeRates ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                value={al.hourlyRate ?? ''}
                                onChange={(e) =>
                                  setPhases(
                                    phases.map((x, i) =>
                                      i === pIdx
                                        ? {
                                            ...x,
                                            allocations: x.allocations.map((y, j) =>
                                              j === aIdx
                                                ? { ...y, hourlyRate: Number(e.target.value), rateSource: 'manual' }
                                                : y
                                            ),
                                          }
                                        : x
                                    )
                                  )
                                }
                                placeholder={al.rateLoading ? '...' : 'Rate'}
                                className="w-24 md:w-full px-2 py-1 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                              />
                              {hasLinked3E && (
                                <button
                                  type="button"
                                  disabled={Boolean(al.rateLoading)}
                                  title="Re-fetch standard rate from Elite 3E"
                                  onClick={() =>
                                    void fetchAndApply3ERate(targetMode, ph.id, al.id, {
                                      partnerRecordId: al.partnerRecordId ?? undefined,
                                      timekeeperId: al.timekeeperId ?? undefined,
                                      tkprIndex: al.tkprIndex ?? undefined,
                                      refresh: true,
                                    })
                                  }
                                  className="p-1 text-slate-400 hover:text-[#1E3A5F] dark:hover:text-sky-400 shrink-0"
                                >
                                  <RefreshCw className={`w-3 h-3 ${al.rateLoading ? 'animate-spin' : ''}`} />
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500 px-2">
                              <Lock className="w-3 h-3" /> Hidden
                            </span>
                          )}
                          <div className="text-right font-mono font-medium text-slate-900 dark:text-slate-100">
                            {canSeeRates ? formatMoney(rowLineTotal, activeCurrency) : '-'}
                          </div>
                          <button
                            type="button"
                            onClick={() => removeFeeEarnerRow(pIdx, aIdx)}
                            className="text-slate-400 hover:text-rose-600 flex justify-end"
                            aria-label="Remove fee earner row"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Inline 3E Fee Earner Details Strip */}
                        {(al.timekeeperId || al.office || al.practice || al.email || al.rateLoading || al.rateSource === '3e_timecard' || al.rateNote) && (
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1 border-t border-slate-100 dark:border-slate-800 text-[10px] text-slate-500 dark:text-slate-400">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                              {al.timekeeperId && <span className="font-mono"><strong>3E #:</strong> {al.timekeeperId}</span>}
                              {al.office && <span><strong>Office:</strong> {al.office}</span>}
                              {al.practice && <span><strong>Practice:</strong> {al.practice}</span>}
                              {al.email && <span><strong>Email:</strong> {al.email}</span>}
                            </div>
                            {canSeeRates && (
                              <div className="font-mono">
                                {al.rateLoading ? (
                                  <span>Fetching standard rate from Elite 3E...</span>
                                ) : al.rateSource === '3e_timecard' ? (
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    3E Std Rate: {al.rateCurrency || 'USD'} {Number(al.hourlyRate ?? 0).toLocaleString('en-US')}/hr
                                    {al.rateAsOfDate ? ` (as of ${al.rateAsOfDate})` : ''}
                                  </span>
                                ) : al.rateNote ? (
                                  <span className="text-amber-700 dark:text-amber-400">{al.rateNote}</span>
                                ) : null}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <div className="flex flex-wrap items-center justify-end gap-4 px-2 pt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                    <span>Phase Hours: <strong>{phaseTotalHrs}</strong></span>
                    {canSeeRates && (
                      <span>Phase Est. Fee: <strong>{formatMoney(phaseTotalEst, activeCurrency)}</strong></span>
                    )}
                  </div>
                </div>
              )}

              {/* Phase Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => addBlankFeeEarnerRow(pIdx)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded border border-[#1E3A5F]/40 dark:border-sky-800 bg-white dark:bg-slate-900 text-[#1E3A5F] dark:text-sky-400 hover:bg-sky-50/70 dark:hover:bg-slate-800 flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Fee Earner Row
                </button>
                <span className="text-[10px] font-mono text-slate-500">
                  {ph.allocations.length} row(s)
                </span>
              </div>
            </div>
          );
        })}
        {phases.length < MAX_PROPOSAL_PHASES && (
          <button
            type="button"
            onClick={() => setPhases([...phases, blankPhase(phases.length + 1)])}
            className="px-3 py-1.5 text-xs font-medium rounded border border-dashed border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Add Phase ({phases.length}/{MAX_PROPOSAL_PHASES})
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6" aria-busy={pptxProgress.active || undefined}>
      {/* Header & Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Fee Proposals &amp; Pricing Calculator</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Single authoritative pricing engine with risk adjustments, non-blocking approvals, AI drafting, and PowerPoint / SharePoint export.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('my_proposals')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
              subTab === 'my_proposals'
                ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
            }`}
          >
            My Fee Proposals ({proposals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('quick_pricing')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border flex items-center gap-1.5 ${
              subTab === 'quick_pricing'
                ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" /> Quick Pricing
          </button>
          <button
            type="button"
            onClick={startNewProposal}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#B8934A] text-white hover:opacity-90 flex items-center gap-1.5"
          >
            <FilePlus2 className="w-3.5 h-3.5" /> New Proposal
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
            feedback.type === 'error'
              ? 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
              : 'border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200'
          }`}
        >
          {feedback.type === 'error' ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* TAB 1: MY FEE PROPOSALS */}
      {subTab === 'my_proposals' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          {proposals.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <FilePlus2 className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">No proposals yet</div>
              <p className="text-xs text-slate-500">Create a new fee proposal or use Quick Pricing to run an instant calculation.</p>
              <button
                type="button"
                onClick={startNewProposal}
                className="px-4 py-2 text-xs font-medium rounded-md bg-[#1E3A5F] text-white"
              >
                Create First Proposal
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-left text-[11px] text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4">Reference &amp; Title</th>
                    <th className="py-2.5 px-3">Client / Practice</th>
                    <th className="py-2.5 px-3">Partner</th>
                    <th className="py-2.5 px-3">Initial Risk</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Approval</th>
                    <th className="py-2.5 px-3 text-right">Fee Total</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {proposals.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => {
                            selectedClientNameRef.current = p.clientName;
                            resetAiDraftState();
                            setActiveProposal(p);
                            setClientQuery(p.clientName);
                            setClientResults([]);
                            setClientLookupNote(null);
                            resetRowFeSearchState();
                            setSubTab('editor');
                            setStage('scope');
                          }}
                          className="font-semibold text-[#1E3A5F] dark:text-sky-400 hover:underline text-left"
                        >
                          {p.referenceNumber} · {p.title}
                        </button>
                        <div className="text-[11px] text-slate-500">v{p.pricingVersion} · Updated {formatGstDateTime(p.updatedAt)}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          <span>{p.clientName}</span>
                          {p.threeEClientNumber && (
                            <span className="font-mono text-[9px] text-slate-500">#{p.threeEClientNumber}</span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {p.practiceArea} · {p.clientType === 'existing' ? 'Existing 3E' : 'New Client'}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-700 dark:text-slate-300">{p.requestingPartnerName}</td>
                      <td className="py-3 px-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${riskBadgeClasses(p.initialRiskRating)}`}>
                          {p.initialRiskRating ?? 'Low'} · {(p.riskAdjustmentPct ?? 0).toFixed(1)}%
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-[10px] uppercase">{p.status}</td>
                      <td className="py-3 px-3 font-mono text-[10px] uppercase text-slate-600 dark:text-slate-400">
                        {p.approvalStatus.replace('_', ' ')}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-medium">
                        {formatMoney(p.calculation?.totalEffectiveFee, p.currency)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          title="Duplicate (preserves discounts & allocations)"
                          onClick={() => void duplicateProposal(p.id)}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        {p.viewerPermissions?.canDelete && (
                          <button
                            type="button"
                            title="Delete (preserves SharePoint files)"
                            onClick={() => void deleteProposal(p.id)}
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: QUICK PRICING */}
      {subTab === 'quick_pricing' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Currency</label>
              <select
                value={quickCurrency}
                onChange={(e) => setQuickCurrency(e.target.value as ProposalCurrency)}
                className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {(['USD', 'AED', 'SAR', 'EUR', 'GBP'] as const).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Client Type</label>
              <select
                value={quickClientCategory}
                onChange={(e) => {
                  const cat = normalizeClientEntityCategory(e.target.value);
                  setQuickClientCategory(cat);
                  setQuickRisk((prev) => applyClientTypeToRiskAnswers(prev, cat));
                }}
                className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="Corporate">Corporate</option>
                <option value="Individual">Individual</option>
              </select>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runQuickCalc()}
              className="px-4 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white flex items-center gap-1.5"
            >
              <Calculator className="w-3.5 h-3.5" /> Calculate Fees
            </button>
          </div>

          {renderPhasePricingRows(
            quickPhases,
            setQuickPhases,
            Boolean(meta?.viewerPermissions.canViewIndividualRates && meta?.viewerPermissions.hasFullCalculator),
            'quick'
          )}

          <RiskAssessmentMatrixPanel
            matrix={activeRiskMatrix}
            answers={quickRisk}
            badgeClassFn={riskBadgeClasses}
            onSelect={(qid, optId) => setQuickRisk((prev) => ({ ...prev, [qid]: optId }))}
          />

          {quickCalc && (
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
              {quickCalc.suppressedReason && (
                <div className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" /> {quickCalc.suppressedReason}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-[10px] uppercase text-slate-500">Effective Fee</div>
                  <div className="text-lg font-mono font-semibold">{formatMoney(quickCalc.totalEffectiveFee, quickCurrency)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500">Recommended (Risk Adj.)</div>
                  <div className="text-lg font-mono font-semibold">{formatMoney(quickCalc.totalRecommendedFee, quickCurrency)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500">Applicable Minimum</div>
                  <div className="text-lg font-mono font-semibold">{formatMoney(quickCalc.totalApplicableMinFee, quickCurrency)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-500">Margin Summary</div>
                  <div className="text-lg font-mono font-semibold">
                    {quickCalc.grossMarginPct !== undefined
                      ? `${quickCalc.grossMarginPct}%`
                      : quickCalc.grossMarginBand ?? 'Restricted'}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: 3-STAGE PROPOSAL EDITOR */}
      {subTab === 'editor' && activeProposal && (
        <div className="space-y-4">
          {/* Stage Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
            <div className="flex items-center gap-2">
              {([
                ['scope', '1. Scope, Client & Initial Risk'],
                ['pricing', '2. Pricing & Resourcing'],
                ['export', '3. Proposal Lab & Export'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStage(key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                    stage === key
                      ? 'bg-[#1E3A5F] text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              {autosaveNote && <span className="text-[11px] text-slate-500">{autosaveNote}</span>}
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveManual()}
                className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-800 flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" /> Save Proposal
              </button>
            </div>
          </div>

          {/* STAGE 1: SCOPE, CLIENT (EXISTING 3E / NEW), AUTO-POPULATE & INITIAL RISK */}
          {stage === 'scope' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
              {/* Existing vs New Client Selector */}
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Client Type &amp; Elite 3E Lookup</div>
                  <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        mutateProposal({ clientType: 'existing' });
                        if (clientQuery.trim().length >= 2 && clientResults.length === 0) {
                          void runClientLookup(clientQuery, 'false');
                        }
                      }}
                      className={`px-3 py-1.5 flex items-center gap-1.5 font-medium ${
                        (activeProposal.clientType ?? 'new') === 'existing'
                          ? 'bg-[#1E3A5F] text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <Building2 className="w-3.5 h-3.5" /> Existing Client (3E)
                    </button>
                    <button
                      type="button"
                      onClick={() => switchToNewClient()}
                      className={`px-3 py-1.5 flex items-center gap-1.5 font-medium border-l border-slate-300 dark:border-slate-700 ${
                        (activeProposal.clientType ?? 'new') === 'new'
                          ? 'bg-[#1E3A5F] text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" /> New Client
                    </button>
                  </div>
                </div>

                {(activeProposal.clientType ?? 'new') === 'existing' ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-2">
                      <div className="relative flex-1 min-w-[240px]">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                        <input
                          value={clientQuery}
                          onChange={(e) => setClientQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void runClientLookup(clientQuery, 'auto');
                          }}
                          placeholder="Type client name, number, CR, tax ID, matter, or partner..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={clientLookupBusy}
                        onClick={() => void runClientLookup(clientQuery, 'auto')}
                        className="px-3 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white hover:bg-[#162b47] disabled:opacity-60"
                      >
                        {clientLookupBusy ? 'Searching...' : 'Search 3E'}
                      </button>
                      <button
                        type="button"
                        disabled={clientLookupBusy}
                        onClick={() => void runClientLookup(clientQuery, 'true')}
                        className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                      >
                        Fetch Live 3E API
                      </button>
                      <button
                        type="button"
                        onClick={() => switchToNewClient(clientQuery.trim() || activeProposal.clientName)}
                        className="px-3 py-1.5 text-xs font-medium rounded border border-[#B8934A] text-[#8a6b2d] dark:text-[#d6b26a] hover:bg-amber-50 dark:hover:bg-amber-950/20"
                      >
                        Continue as New Client
                      </button>
                    </div>

                    {clientLookupNote ? (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400">{clientLookupNote}</div>
                    ) : !activeProposal.threeEClientNumber ? (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Type at least 2 characters to search locally from synced 3E tables by name, number, CR, tax ID, matter, or partner - or click Fetch Live 3E API.
                      </div>
                    ) : null}

                    {clientResults.length > 0 && (
                      <div className="border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 max-h-60 overflow-y-auto">
                        {clientResults.map((c) => (
                          <button
                            key={`${c.source}-${c.clientNumber || c.clientName}`}
                            type="button"
                            onClick={() => selectExisting3EClient(c)}
                            className="w-full text-left px-3 py-2 hover:bg-sky-50/70 dark:hover:bg-slate-800 flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {c.clientName}{' '}
                                {c.clientNumber && <span className="font-mono font-normal text-slate-500">#{c.clientNumber}</span>}
                                {c.isPep && (
                                  <span className="ml-2 text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                                    PEP
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {c.clientType} · {c.status}
                                {c.partnerName ? ` · Partner: ${c.partnerName}` : ''}
                                {c.currency ? ` · ${c.currency}` : ''}
                                {c.jurisdiction ? ` · ${c.jurisdiction}` : ''}
                                {c.matterCount > 0 ? ` · ${c.matterCount} matter(s)` : ''}
                                {c.crOrLicense ? ` · CR: ${c.crOrLicense}` : ''}
                              </div>
                            </div>
                            <span className={`shrink-0 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${
                              c.source === 'live_3e_api'
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300'
                                : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300'
                            }`}>
                              {c.source === 'live_3e_api' ? 'Live 3E' : 'Synced 3E'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {activeProposal.threeEClientNumber && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] px-3 py-2 rounded bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span><strong>3E Client #:</strong> {activeProposal.threeEClientNumber}</span>
                          <span>
                            <strong>Client Type:</strong>{' '}
                            {normalizeClientEntityCategory(
                              String(activeProposal.clientDetails?.clientCategory ?? activeProposal.clientDetails?.entityType ?? 'Corporate')
                            )}
                          </span>
                          {activeProposal.matterNumber && <span><strong>Latest Matter:</strong> {activeProposal.matterNumber}</span>}
                          {Boolean(activeProposal.clientDetails?.status) && (
                            <span><strong>Status:</strong> {String(activeProposal.clientDetails?.status)}</span>
                          )}
                          {Boolean(activeProposal.requestingPartnerName) && (
                            <span>
                              <strong>Partner:</strong> {activeProposal.requestingPartnerName}
                              {activeProposal.clientDetails?.partnerTitle ? ` (${String(activeProposal.clientDetails.partnerTitle)})` : ''}
                              {activeProposal.clientDetails?.partnerEmail ? ` · ${String(activeProposal.clientDetails.partnerEmail)}` : ''}
                            </span>
                          )}
                          {Boolean(activeProposal.clientDetails?.crOrLicense) && (
                            <span><strong>CR/License:</strong> {String(activeProposal.clientDetails?.crOrLicense)}</span>
                          )}
                          {Boolean(activeProposal.clientDetails?.taxId) && (
                            <span><strong>VAT/Tax ID:</strong> {String(activeProposal.clientDetails?.taxId)}</span>
                          )}
                          {Boolean(activeProposal.clientDetails?.isPep) && (
                            <span className="font-semibold text-rose-700 dark:text-rose-300">PEP Flagged</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            selectedClientNameRef.current = '';
                            mutateProposal({
                              threeEClientNumber: null,
                              matterNumber: null,
                              clientName: '',
                              clientDetails: {},
                            });
                            setClientQuery('');
                            setClientResults([]);
                            setClientLookupNote(null);
                          }}
                          className="text-[11px] font-medium underline hover:opacity-80 shrink-0"
                        >
                          Clear / Change
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Country / Domicile</label>
                      <input
                        value={String(activeProposal.clientDetails?.country ?? '')}
                        onChange={(e) =>
                          mutateProposal({
                            clientDetails: { ...(activeProposal.clientDetails ?? {}), country: e.target.value },
                          })
                        }
                        placeholder="e.g. UAE, Saudi Arabia"
                        className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Trade License / CR # (Optional)</label>
                      <input
                        value={String(activeProposal.clientDetails?.crOrLicense ?? '')}
                        onChange={(e) =>
                          mutateProposal({
                            clientDetails: { ...(activeProposal.clientDetails ?? {}), crOrLicense: e.target.value },
                          })
                        }
                        placeholder="Registration number"
                        className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Primary Contact Email</label>
                      <input
                        type="email"
                        value={String(activeProposal.clientDetails?.contactEmail ?? '')}
                        onChange={(e) =>
                          mutateProposal({
                            clientDetails: { ...(activeProposal.clientDetails ?? {}), contactEmail: e.target.value },
                          })
                        }
                        placeholder="client@company.com"
                        className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-slate-500 mb-1">Proposal Title *</label>
                  <input
                    value={activeProposal.title}
                    onChange={(e) => mutateProposal({ title: e.target.value })}
                    placeholder="e.g. Regional Acquisition - UAE Share Purchase Advisory"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Status</label>
                  <select
                    value={activeProposal.status}
                    onChange={(e) => mutateProposal({ status: e.target.value as ProposalStatus })}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="draft">Draft</option>
                    <option value="sent">Sent</option>
                    <option value="won">Won</option>
                    <option value="lost">Lost</option>
                  </select>
                </div>
                <div>
                  <label className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                    <span>Client Name *</span>
                    {(activeProposal.clientType ?? 'new') === 'existing' && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                        <Lock className="w-2.5 h-2.5" /> Read-only (3E)
                      </span>
                    )}
                  </label>
                  <input
                    value={activeProposal.clientName}
                    readOnly={(activeProposal.clientType ?? 'new') === 'existing'}
                    onChange={(e) => {
                      if ((activeProposal.clientType ?? 'new') === 'existing') return;
                      mutateProposal({ clientName: e.target.value });
                    }}
                    placeholder={
                      (activeProposal.clientType ?? 'new') === 'existing'
                        ? 'Select an existing client from 3E lookup above'
                        : 'Enter new client legal name'
                    }
                    className={`w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 ${
                      (activeProposal.clientType ?? 'new') === 'existing'
                        ? 'bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950'
                    }`}
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                    <span>Client Type *</span>
                    {(activeProposal.clientType ?? 'new') === 'existing' && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                        <Lock className="w-2.5 h-2.5" /> Read-only (3E)
                      </span>
                    )}
                  </label>
                  <select
                    disabled={(activeProposal.clientType ?? 'new') === 'existing'}
                    value={
                      (activeProposal.clientType ?? 'new') === 'existing' && !activeProposal.threeEClientNumber
                        ? ''
                        : normalizeClientEntityCategory(
                            String(
                              activeProposal.clientDetails?.clientCategory ??
                                activeProposal.clientDetails?.entityType ??
                                'Corporate'
                            )
                          )
                    }
                    onChange={(e) => {
                      if ((activeProposal.clientType ?? 'new') === 'existing') return;
                      const cat = normalizeClientEntityCategory(e.target.value);
                      const nextRiskAnswers = applyClientTypeToRiskAnswers(activeProposal.riskAnswers, cat);
                      const riskEval = computeRiskBreakdown(nextRiskAnswers, activeRiskMatrix);
                      mutateProposal({
                        clientDetails: {
                          ...(activeProposal.clientDetails ?? {}),
                          clientCategory: cat,
                          entityType: cat === 'Individual' ? 'Person' : 'Org',
                        },
                        riskAnswers: nextRiskAnswers,
                        riskAdjustmentPct: riskEval.cappedTotalPct,
                        initialRiskRating: riskEval.rating,
                        initialRiskScore: Math.min(100, Math.round(riskEval.cappedTotalPct * 8)),
                      });
                    }}
                    className={`w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 ${
                      (activeProposal.clientType ?? 'new') === 'existing'
                        ? 'bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950'
                    }`}
                  >
                    {(activeProposal.clientType ?? 'new') === 'existing' && !activeProposal.threeEClientNumber && (
                      <option value="">Fetch from 3E lookup above</option>
                    )}
                    <option value="Corporate">Corporate</option>
                    <option value="Individual">Individual</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Requesting Partner (Synced 3E / Portal)</label>
                  <select
                    value={activeProposal.requestingPartnerId}
                    onChange={(e) => {
                      const val = e.target.value;
                      const foundPlatform = mergedPartnerOptions.platform.find((p) => p.id === val);
                      const found3e = meta?.partners3e?.find((p) => p.id === val || p.elite3ePartnerId === val);
                      const office = found3e?.office || foundPlatform?.office || activeProposal.office;
                      const jurisdiction = found3e?.jurisdiction || activeProposal.jurisdiction;
                      const practice = found3e?.practice || foundPlatform?.practice || activeProposal.practiceArea;
                      mutateProposal({
                        requestingPartnerId: val,
                        requestingPartnerName: foundPlatform?.name ?? found3e?.name ?? activeProposal.requestingPartnerName,
                        office: office || activeProposal.office,
                        jurisdiction: jurisdiction || activeProposal.jurisdiction,
                        practiceArea: practice && practice !== 'General' ? practice : activeProposal.practiceArea,
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {mergedPartnerOptions.platform.length > 0 && (
                      <optgroup label="Eligible Requesting Partners (Portal)">
                        {mergedPartnerOptions.platform.map((p) => (
                          <option key={`plat-${p.id}`} value={p.id}>
                            {p.name}{p.office ? ` (${p.office})` : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {mergedPartnerOptions.extra3e.length > 0 && (
                      <optgroup label="Synced Elite 3E Partners">
                        {mergedPartnerOptions.extra3e.map((p) => (
                          <option key={`e3-${p.id}`} value={p.id}>
                            {p.name}{p.office ? ` (${p.office})` : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Linked NBI Intake (Optional)</label>
                  <div className="flex gap-1.5">
                    <select
                      value={activeProposal.intakeRequestId ?? ''}
                      onChange={(e) => mutateProposal({ intakeRequestId: e.target.value || null })}
                      className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="">None</option>
                      {(meta?.intakes ?? []).map((r) => (
                        <option key={r.id} value={r.id}>{r.referenceNumber} - {r.title}</option>
                      ))}
                    </select>
                    {activeProposal.intakeRequestId && onOpenIntake && (
                      <button
                        type="button"
                        onClick={() => onOpenIntake(activeProposal.intakeRequestId!)}
                        className="px-2 rounded border border-slate-300 dark:border-slate-700 text-[11px]"
                      >
                        Open
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Practice Area (Type to filter Synced 3E)</label>
                  <SearchableComboInput
                    value={activeProposal.practiceArea}
                    onChange={(next) => mutateProposal({ practiceArea: next })}
                    placeholder="Type or select practice area..."
                    options={(meta?.practices3e ?? []).map((p) => ({
                      value: p.name,
                      label: p.name,
                      meta: p.code,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Jurisdiction (Type to filter or custom)</label>
                  <SearchableComboInput
                    value={activeProposal.jurisdiction}
                    onChange={(next) => mutateProposal({ jurisdiction: next })}
                    placeholder="Type or select jurisdiction..."
                    options={(meta?.jurisdictions ?? [...STANDARD_JURISDICTIONS]).map((j) => ({
                      value: j,
                      label: j,
                    }))}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Office (3E)</label>
                    <select
                      value={activeProposal.office}
                      onChange={(e) => {
                        const off = e.target.value;
                        const mapped = meta?.offices3e?.find((o) => o.name === off)?.jurisdiction;
                        mutateProposal({
                          office: off,
                          jurisdiction: mapped || activeProposal.jurisdiction,
                        });
                      }}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      {(meta?.offices3e ?? []).length === 0 && (
                        <option value={activeProposal.office}>{activeProposal.office}</option>
                      )}
                      {(meta?.offices3e ?? []).map((o) => (
                        <option key={o.code} value={o.name}>{o.name}</option>
                      ))}
                      {(meta?.offices3e ?? []).length > 0 &&
                        !(meta?.offices3e ?? []).some((o) => o.name === activeProposal.office) && (
                          <option value={activeProposal.office}>{activeProposal.office}</option>
                        )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Currency</label>
                    <select
                      value={activeProposal.currency}
                      onChange={(e) => mutateProposal({ currency: e.target.value as ProposalCurrency })}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      {(['USD', 'AED', 'SAR', 'EUR', 'GBP'] as const).map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              {/* Matrix-Driven Proposal Risk Assessment */}
              <RiskAssessmentMatrixPanel
                matrix={activeRiskMatrix}
                answers={activeProposal.riskAnswers}
                badgeClassFn={riskBadgeClasses}
                onSelect={handleRiskOptionSelect}
              />

              {/* AI Drafting Assist */}
              <div className="p-4 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/20 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                    <Sparkles className="w-4 h-4" /> AI Scope, Phases &amp; Assumptions Assist (Gemini - No Cost Data Sent)
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] text-indigo-700 dark:text-indigo-300 cursor-pointer hover:underline">
                      {rfpFile ? `RFP: ${rfpFile.name}` : 'Upload RFP PDF/TXT'}
                      <input
                        ref={rfpInputRef}
                        type="file"
                        accept=".pdf,.txt,.md"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () => {
                            const dataUrl = String(reader.result || '');
                            setRfpFile({ name: file.name, base64: dataUrl.split(',')[1] || '' });
                          };
                          reader.readAsDataURL(file);
                        }}
                      />
                    </label>
                    {rfpFile && (
                      <button
                        type="button"
                        onClick={() => {
                          setRfpFile(null);
                          if (rfpInputRef.current) rfpInputRef.current.value = '';
                        }}
                        className="text-[10px] text-slate-500 hover:text-rose-600 underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  value={aiBrief}
                  onChange={(e) => setAiBrief(e.target.value)}
                  rows={2}
                  placeholder="Paste client RFP summary or mandate notes here..."
                  className="w-full px-2.5 py-1.5 text-xs rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-950"
                />
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void runAiDraft()}
                  className="px-3 py-1.5 text-xs font-medium rounded bg-indigo-700 text-white hover:bg-indigo-800 flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5" /> {aiBusy ? 'Drafting...' : 'Generate Draft Scope & Phases'}
                </button>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-slate-500">
                    Short Matter Description (inserted into the PPT Introduction)
                  </label>
                  <span className="text-[10px] font-mono text-slate-400">
                    {String((activeProposal.clientDetails as Record<string, unknown> | undefined)?.matterDescription ?? '').length}/160
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={160}
                  value={String((activeProposal.clientDetails as Record<string, unknown> | undefined)?.matterDescription ?? '')}
                  onChange={(e) => {
                    const val = e.target.value;
                    const curDetails = (activeProposal.clientDetails ?? {}) as Record<string, unknown>;
                    const curLab =
                      curDetails.proposalLab && typeof curDetails.proposalLab === 'object'
                        ? (curDetails.proposalLab as Record<string, unknown>)
                        : {};
                    mutateProposal({
                      clientDetails: {
                        ...curDetails,
                        matterDescription: val,
                        proposalLab: { ...curLab, matterDescription: val },
                      },
                    });
                  }}
                  placeholder="e.g. corporate governance and commercial advisory for a UAE subsidiary"
                  className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Executive Summary</label>
                <textarea
                  value={activeProposal.executiveSummary}
                  onChange={(e) => mutateProposal({ executiveSummary: e.target.value })}
                  rows={3}
                  className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Ordered Assumptions (one per line)</label>
                <textarea
                  value={activeProposal.assumptions.join('\n')}
                  onChange={(e) => mutateProposal({ assumptions: e.target.value.split('\n') })}
                  rows={5}
                  className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
          )}

          {/* STAGE 2: PRICING & RESOURCING */}
          {stage === 'pricing' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
              {activeProposal.calculation?.suppressedReason && (
                <div className="p-3 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>{activeProposal.calculation.suppressedReason}</span>
                </div>
              )}

              {/* Proposal / Matter Name (editable directly on Pricing & Resourcing) */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-end justify-between gap-3 text-xs">
                <div className="flex-1 min-w-[260px]">
                  <label className="block text-[11px] text-slate-500 mb-1">
                    Proposal Name (Matter Name) *
                  </label>
                  <input
                    value={activeProposal.title}
                    onChange={(e) => mutateProposal({ title: e.target.value })}
                    placeholder="Enter matter name / proposal title"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium"
                  />
                </div>
                {Boolean(activeProposal.clientDetails?.latestMatterTitle) &&
                  String(activeProposal.clientDetails?.latestMatterTitle) !== activeProposal.title && (
                    <button
                      type="button"
                      onClick={() =>
                        mutateProposal({ title: String(activeProposal.clientDetails?.latestMatterTitle) })
                      }
                      className="px-2.5 py-1.5 rounded border border-[#B8934A] text-[#8a6b2d] dark:text-[#d6b26a] hover:bg-amber-50 dark:hover:bg-amber-950/20 text-[11px] font-medium"
                    >
                      Use 3E Matter Name: {String(activeProposal.clientDetails?.latestMatterTitle)}
                    </button>
                  )}
                <div className="text-[11px] text-slate-500 space-y-0.5 text-right">
                  {activeProposal.clientName && (
                    <div><strong className="text-slate-700 dark:text-slate-300">Client:</strong> {activeProposal.clientName}</div>
                  )}
                  {activeProposal.matterNumber && (
                    <div className="font-mono"><strong>Matter #:</strong> {activeProposal.matterNumber}</div>
                  )}
                </div>
              </div>

              {renderPhasePricingRows(
                activeProposal.phases,
                (next) => mutateProposal({ phases: next }),
                Boolean(
                  activeProposal.viewerPermissions?.canViewIndividualRates ??
                    meta?.viewerPermissions.canViewIndividualRates
                ) &&
                  Boolean(
                    activeProposal.viewerPermissions?.hasFullCalculator ??
                      meta?.viewerPermissions.hasFullCalculator
                  ),
                'editor'
              )}

              {activeProposal.calculation && (
                <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div>
                    <div className="text-[10px] uppercase text-slate-500">Effective Quote</div>
                    <div className="font-mono font-semibold">{formatMoney(activeProposal.calculation.totalEffectiveFee, activeProposal.currency)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-500">Recommended</div>
                    <div className="font-mono font-semibold">{formatMoney(activeProposal.calculation.totalRecommendedFee, activeProposal.currency)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-500">Minimum Fee</div>
                    <div className="font-mono font-semibold">{formatMoney(activeProposal.calculation.totalApplicableMinFee, activeProposal.currency)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-500">Committee Check</div>
                    <div className="font-semibold">
                      {activeProposal.calculation.requiresPricingCommittee ? 'Required (non-blocking)' : 'Not Required'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-500">Profitability</div>
                    <div className="font-mono font-semibold">
                      {activeProposal.calculation.grossMarginPct !== undefined
                        ? `${activeProposal.calculation.grossMarginPct}%`
                        : activeProposal.calculation.grossMarginBand ?? 'Restricted'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STAGE 3: PROPOSAL LAB, PROFITABILITY OVERVIEW, COLLABORATION, APPROVALS & EXPORT */}
          {stage === 'export' && (() => {
            const lab = getProposalLabConfig(activeProposal);
            const calc = activeProposal.calculation;
            const cur = activeProposal.currency || 'USD';
            const limitedBlocked = Boolean(calc?.limitedModeActive && !calc?.limitedThresholdMet);
            const showCosts = Boolean(activeProposal.viewerPermissions?.canViewStaffCosts ?? meta?.viewerPermissions?.canViewStaffCosts);

            // Live fallback from current phase rows when proposal hasn't been saved/recalculated yet
            const rawPhaseRows = activeProposal.phases.map((ph) => {
              const pHrs = ph.allocations.reduce((s, a) => s + (Number(a.hours) || 0), 0);
              const pRack = ph.allocations.reduce(
                (s, a) => s + (Number(a.hours) || 0) * (Number(a.hourlyRate) || 0),
                0
              );
              const pEff =
                ph.feeStructure === 'standard_hourly'
                  ? pRack
                  : ph.feeStructure === 'discounted_hourly'
                    ? pRack * (1 - (Number(ph.discountPct) || DEFAULT_HOURLY_DISCOUNT_PCT) / 100)
                    : Number(ph.quotedFee) || 0;
              const serverPhase = calc?.phases?.find((cp) => cp.phaseId === ph.id || cp.phaseOrder === ph.phaseOrder);
              const totalHours = serverPhase?.totalHours ?? pHrs;
              const standardFee = serverPhase?.standardFee ?? pRack;
              const effectiveFee = serverPhase?.effectiveFee ?? pEff;
              const blendedRate =
                serverPhase?.blendedRate ?? (totalHours > 0 ? effectiveFee / totalHours : 0);
              return {
                phaseId: ph.id,
                name: ph.name || `Phase ${ph.phaseOrder}`,
                totalHours,
                standardFee,
                effectiveFee,
                blendedRate,
                marginPct: serverPhase?.marginPct,
                actualCostTotal: serverPhase?.actualCostTotal,
              };
            });

            const riskPct = calc?.riskAdjustmentPct ?? activeProposal.riskAdjustmentPct ?? 0;
            const liveHours = rawPhaseRows.reduce((s, r) => s + r.totalHours, 0);
            const liveRack = rawPhaseRows.reduce((s, r) => s + r.standardFee, 0);
            const liveEff = rawPhaseRows.reduce((s, r) => s + r.effectiveFee, 0);
            const liveRec = Math.round(liveRack * (1 + riskPct / 100));

            const totalHours = limitedBlocked ? null : (calc?.totalHours ?? liveHours);
            const feesAtRack = limitedBlocked ? null : (calc?.totalStandardFee ?? liveRack);
            const recommendedFee = limitedBlocked ? null : (calc?.totalRecommendedFee ?? liveRec);
            const minFF = limitedBlocked ? null : (calc?.totalApplicableMinFee ?? null);
            const finalQuotedFee = limitedBlocked ? null : (calc?.totalEffectiveFee ?? liveEff);

            const avgPerHourQuoted =
              limitedBlocked || totalHours === null || totalHours <= 0 || finalQuotedFee === null
                ? null
                : (calc?.blendedRate ?? finalQuotedFee / totalHours);
            const avgPerHourRack =
              limitedBlocked || totalHours === null || totalHours <= 0 || feesAtRack === null
                ? null
                : feesAtRack / totalHours;
            const avgPerHourRec =
              limitedBlocked || totalHours === null || totalHours <= 0 || recommendedFee === null
                ? null
                : recommendedFee / totalHours;
            const avgCostPerHour =
              showCosts && !limitedBlocked && totalHours !== null && totalHours > 0 && calc?.totalActualCost !== undefined
                ? calc.totalActualCost / totalHours
                : null;

            const vsRecPct =
              !limitedBlocked && recommendedFee !== null && recommendedFee > 0 && finalQuotedFee !== null
                ? ((finalQuotedFee - recommendedFee) / recommendedFee) * 100
                : null;
            const discountAmount =
              !limitedBlocked && feesAtRack !== null && feesAtRack > 0 && finalQuotedFee !== null
                ? feesAtRack - finalQuotedFee
                : null;
            const discountPct =
              discountAmount !== null && feesAtRack !== null && feesAtRack > 0
                ? (discountAmount / feesAtRack) * 100
                : null;

            const fmtAmt = (val: number | null | undefined) => {
              if (val === null || val === undefined || !Number.isFinite(val)) return '-';
              return `${cur} ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            };
            const fmtHourly = (val: number | null | undefined) => {
              if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '-';
              return `${cur} ${Math.round(val).toLocaleString('en-US')}/hr`;
            };

            const approvalLabel =
              activeProposal.approvalStatus === 'not_required'
                ? 'Not required'
                : activeProposal.approvalStatus.replace(/_/g, ' ');

            return (
              <div className="space-y-4">
                {/* Summary Strip */}
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Total quoted fee</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {limitedBlocked ? 'Restricted' : fmtAmt(finalQuotedFee)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">vs recommended</span>
                    <span
                      className={`font-mono font-semibold ${
                        vsRecPct === null
                          ? 'text-slate-400'
                          : vsRecPct < 0
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {vsRecPct === null ? '-' : `${vsRecPct > 0 ? '+' : ''}${vsRecPct.toFixed(1)}%`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Approval</span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200 capitalize">
                      {approvalLabel}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
                  Exports are saved directly under SharePoint &gt; Precedent Proposals &gt;{' '}
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {activeProposal.practiceArea || '(choose a practice area on Scope & Client)'}
                  </span>{' '}
                  as <span className="font-medium text-slate-700 dark:text-slate-300">{activeProposal.title || 'Proposal Title'} v1.pptx</span>, v2, v3...
                </p>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  {/* LEFT: Proposal Lab Card */}
                  <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden shadow-sm">
                    <div className="px-5 py-3.5 bg-[#1E3A5F] text-white flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <FileText className="w-4 h-4 text-[#B8934A]" />
                        <span className="text-sm font-semibold tracking-tight">Proposal Lab</span>
                      </div>
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-200/90">
                        {lab.format === 'short' ? 'Short form' : 'Mid form'}
                      </span>
                    </div>

                    <div className="p-5 space-y-5 text-xs">
                      {/* Format selector (dropdown + segmented control matching layout) */}
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-1 gap-1">
                          {(
                            [
                              ['short', 'Short form', false],
                              ['mid', 'Mid form', false],
                              ['long', 'Long form', true],
                            ] as const
                          ).map(([val, label, disabled]) => (
                            <button
                              key={val}
                              type="button"
                              disabled={disabled}
                              title={disabled ? 'Long form template is pending final approval' : undefined}
                              onClick={() => {
                                if (!disabled) updateProposalLab({ format: val as 'short' | 'mid' });
                              }}
                              className={`py-2 px-2 text-xs font-medium rounded transition-colors ${
                                lab.format === val
                                  ? 'bg-[#1E3A5F] text-white shadow-sm'
                                  : disabled
                                    ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                                    : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Format
                          </label>
                          <select
                            value={lab.format}
                            onChange={(e) => updateProposalLab({ format: e.target.value as 'short' | 'mid' })}
                            className="w-full px-2.5 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          >
                            <option value="short">Short Form (Branded intro, scope/fee table, assumptions, rates)</option>
                            <option value="mid">Mid Form (Covers, About us, credentials, biographies, optional services)</option>
                            <option value="long" disabled>Long Form (template not yet available)</option>
                          </select>
                        </div>
                      </div>

                      {/* Deal Title (Optional) */}
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Deal title <span className="font-normal text-slate-400">(optional)</span>
                        </label>
                        <input
                          type="text"
                          value={lab.dealTitle}
                          onChange={(e) => updateProposalLab({ dealTitle: e.target.value })}
                          placeholder="Title related to the deal"
                          className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>

                      {/* Proposal Date (with calendar picker) */}
                      <div className="max-w-xs">
                        <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Proposal date
                        </label>
                        <input
                          type="date"
                          value={lab.proposalDate}
                          onChange={(e) => updateProposalLab({ proposalDate: e.target.value })}
                          className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                        />
                      </div>

                      {/* Partner Contact Cards on the Introduction (up to 3) */}
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          Partner contact cards on the introduction <span className="font-normal text-slate-400">(up to 3)</span>
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          {[0, 1, 2].map((slotIdx) => (
                            <div key={slotIdx} className="space-y-1">
                              <select
                                aria-label={`Partner contact card ${slotIdx + 1}`}
                                value={lab.partnerSlots[slotIdx] ?? ''}
                                onChange={(e) => {
                                  const nextSlots = [...lab.partnerSlots] as [string, string, string];
                                  nextSlots[slotIdx] = e.target.value;
                                  updateProposalLab({ partnerSlots: nextSlots });
                                }}
                                className="w-full px-2.5 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                              >
                                <option value="">{slotIdx === 0 ? 'Select partner...' : 'None'}</option>
                                {mergedPartnerOptions.platform.length > 0 && (
                                  <optgroup label="Platform Partners">
                                    {mergedPartnerOptions.platform.map((p) => (
                                      <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                                  </optgroup>
                                )}
                                {mergedPartnerOptions.extra3e.length > 0 && (
                                  <optgroup label="Elite 3E Partners">
                                    {mergedPartnerOptions.extra3e.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}{p.office ? ` (${p.office})` : ''}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              </select>
                              <div className="text-[10px] text-slate-400 flex items-center justify-between gap-1">
                                <span>{slotIdx === 0 ? 'Primary (auto-filled)' : 'Optional'}</span>
                                {(() => {
                                  const matchedCard = findSpCardMatch(lab.partnerSlots[slotIdx] ?? '');
                                  return matchedCard ? (
                                    <span className="text-emerald-700 dark:text-emerald-400 font-medium truncate" title={`Contact card: ${matchedCard}`}>
                                      Card ready
                                    </span>
                                  ) : null;
                                })()}
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                          <span>
                            {spAssetsBusy
                              ? 'Checking bundled templates and contact cards...'
                              : spAssets?.ok
                                ? `Bundled app assets: ${spAssets.contactCards.length} contact card${spAssets.contactCards.length === 1 ? '' : 's'}, ${spAssets.templates.length} PPTX template${spAssets.templates.length === 1 ? '' : 's'}`
                                : 'Bundled templates and contact cards unavailable - SharePoint fallback will be used when connected.'}
                          </span>
                          <button
                            type="button"
                            disabled={spAssetsBusy}
                            onClick={() => void loadSpAssets(true)}
                            className="inline-flex items-center gap-1 text-[#1E3A5F] dark:text-sky-400 hover:underline disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${spAssetsBusy ? 'animate-spin' : ''}`} />
                            Refresh
                          </button>
                        </div>
                      </div>

                      {/* Payment Schedule */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            First payment (% of fixed fee)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={5}
                            value={lab.firstPaymentPct}
                            onChange={(e) =>
                              updateProposalLab({
                                firstPaymentPct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                              })
                            }
                            className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Second payment due after (weeks)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={260}
                            step={1}
                            value={lab.secondPaymentWeeks}
                            onChange={(e) =>
                              updateProposalLab({
                                secondPaymentWeeks: Math.max(0, Math.min(260, Math.round(Number(e.target.value) || 0))),
                              })
                            }
                            className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                          />
                        </div>
                      </div>

                      {/* Sections to Include */}
                      <div className="space-y-2">
                        <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          Sections to include
                        </div>
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={lab.includeHourlyRates}
                              onChange={(e) => updateProposalLab({ includeHourlyRates: e.target.checked })}
                              className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
                            />
                            <span>Hourly rates</span>
                          </label>
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={lab.includeCostsAndExpenses}
                              onChange={(e) => updateProposalLab({ includeCostsAndExpenses: e.target.checked })}
                              className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
                            />
                            <span>Costs and expenses</span>
                          </label>
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={lab.includeAssumptions}
                              onChange={(e) => updateProposalLab({ includeAssumptions: e.target.checked })}
                              className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
                            />
                            <span>Assumptions</span>
                          </label>
                        </div>
                      </div>

                      {/* Mid Form Slide Selectors */}
                      {lab.format === 'mid' && (
                        <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#1E3A5F] dark:text-sky-300">
                              Mid Form Template Slides
                            </div>
                            {midCatalogBusy && (
                              <span className="text-[10px] text-slate-500">Reading template catalog...</span>
                            )}
                          </div>

                          {!midCatalog?.ok && !midCatalogBusy ? (
                            <div className="text-[11px] text-amber-700 dark:text-amber-300">
                              {midCatalog?.error || 'Could not load mid_form_template_optional_services.pptx catalog.'}
                            </div>
                          ) : midCatalog?.ok ? (
                            <div className="space-y-4">
                              {/* Cover */}
                              <div>
                                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  Cover slide
                                </label>
                                <select
                                  value={lab.midSelections.coverSlide}
                                  onChange={(e) =>
                                    updateProposalLab({
                                      midSelections: {
                                        ...lab.midSelections,
                                        coverSlide: Number(e.target.value) || 1,
                                      },
                                    })
                                  }
                                  className="w-full px-2.5 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                                >
                                  {midCatalog.covers.map((cv) => (
                                    <option key={cv.slideNumber} value={cv.slideNumber}>
                                      {cv.label} (S{cv.slideNumber})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {/* About Us */}
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                  About us slides ({lab.midSelections.aboutUsSlides.length} selected)
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {midCatalog.aboutUs.map((ab) => {
                                    const checked = lab.midSelections.aboutUsSlides.includes(ab.slideNumber);
                                    return (
                                      <label key={ab.slideNumber} className="inline-flex items-center gap-2 text-[11px] cursor-pointer select-none">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={(e) => {
                                            const next = e.target.checked
                                              ? [...lab.midSelections.aboutUsSlides, ab.slideNumber]
                                              : lab.midSelections.aboutUsSlides.filter((n) => n !== ab.slideNumber);
                                            updateProposalLab({
                                              midSelections: { ...lab.midSelections, aboutUsSlides: next },
                                            });
                                          }}
                                          className="rounded border-slate-300 text-[#1E3A5F]"
                                        />
                                        <span className="truncate">{ab.label}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Practice Areas & Credentials */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                    Practice areas &amp; credentials ({lab.midSelections.practiceSlides.length} selected)
                                  </span>
                                  {lab.midSelections.practiceSlides.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateProposalLab({
                                          midSelections: { ...lab.midSelections, practiceSlides: [] },
                                        })
                                      }
                                      className="text-[10px] text-slate-500 hover:text-rose-600 underline"
                                    >
                                      Clear
                                    </button>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  value={midPracticeSearch}
                                  onChange={(e) => setMidPracticeSearch(e.target.value)}
                                  placeholder="Search practice & credentials slides..."
                                  className="w-full px-2.5 py-1.5 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                                />
                                <div className="max-h-36 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {midCatalog.practiceAreas
                                    .filter((pa) =>
                                      !midPracticeSearch.trim() ||
                                      pa.label.toLowerCase().includes(midPracticeSearch.trim().toLowerCase())
                                    )
                                    .map((pa) => {
                                      const checked = lab.midSelections.practiceSlides.includes(pa.slideNumber);
                                      return (
                                        <label key={pa.slideNumber} className="inline-flex items-center gap-2 text-[11px] cursor-pointer select-none">
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) => {
                                              const next = e.target.checked
                                                ? [...lab.midSelections.practiceSlides, pa.slideNumber]
                                                : lab.midSelections.practiceSlides.filter((n) => n !== pa.slideNumber);
                                              updateProposalLab({
                                                midSelections: { ...lab.midSelections, practiceSlides: next },
                                              });
                                            }}
                                            className="rounded border-slate-300 text-[#1E3A5F]"
                                          />
                                          <span className="truncate" title={pa.label}>{pa.label}</span>
                                        </label>
                                      );
                                    })}
                                </div>
                              </div>

                              {/* Biographies (strictly sorted by seniority) */}
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                    Biographies - sorted by seniority ({lab.midSelections.bioKeys.length} selected)
                                  </span>
                                  <div className="inline-flex items-center gap-2 text-[10px]">
                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="radio"
                                        name="midBioStyle"
                                        checked={lab.midSelections.bioStyle === 'half'}
                                        onChange={() =>
                                          updateProposalLab({
                                            midSelections: { ...lab.midSelections, bioStyle: 'half' },
                                          })
                                        }
                                      />
                                      Half page
                                    </label>
                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="radio"
                                        name="midBioStyle"
                                        checked={lab.midSelections.bioStyle === 'full'}
                                        onChange={() =>
                                          updateProposalLab({
                                            midSelections: { ...lab.midSelections, bioStyle: 'full' },
                                          })
                                        }
                                      />
                                      Full page
                                    </label>
                                  </div>
                                </div>
                                <input
                                  type="text"
                                  value={midBioSearch}
                                  onChange={(e) => setMidBioSearch(e.target.value)}
                                  placeholder="Search lawyer biographies..."
                                  className="w-full px-2.5 py-1.5 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                                />
                                <div className="max-h-40 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {midCatalog.biographies
                                    .filter((bio) =>
                                      !midBioSearch.trim() ||
                                      `${bio.name} ${bio.roleTitle}`.toLowerCase().includes(midBioSearch.trim().toLowerCase())
                                    )
                                    .map((bio) => {
                                      const checked = lab.midSelections.bioKeys.includes(bio.key);
                                      return (
                                        <label key={bio.key} className="inline-flex items-center gap-2 text-[11px] cursor-pointer select-none">
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) => {
                                              const next = e.target.checked
                                                ? [...lab.midSelections.bioKeys, bio.key]
                                                : lab.midSelections.bioKeys.filter((k) => k !== bio.key);
                                              updateProposalLab({
                                                midSelections: { ...lab.midSelections, bioKeys: next },
                                              });
                                            }}
                                            className="rounded border-slate-300 text-[#1E3A5F]"
                                          />
                                          <span className="truncate">
                                            {bio.name} <span className="text-[10px] text-slate-400">({bio.roleTitle})</span>
                                          </span>
                                        </label>
                                      );
                                    })}
                                </div>
                              </div>

                              {/* Optional Services */}
                              {midCatalog.optionalServices.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                    Optional services
                                  </div>
                                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                                    {midCatalog.optionalServices.map((os) => {
                                      const checked = lab.midSelections.optionalServiceSlides.includes(os.slideNumber);
                                      return (
                                        <label key={os.slideNumber} className="inline-flex items-center gap-2 text-[11px] cursor-pointer select-none">
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) => {
                                              const next = e.target.checked
                                                ? [...lab.midSelections.optionalServiceSlides, os.slideNumber]
                                                : lab.midSelections.optionalServiceSlides.filter((n) => n !== os.slideNumber);
                                              updateProposalLab({
                                                midSelections: { ...lab.midSelections, optionalServiceSlides: next },
                                              });
                                            }}
                                            className="rounded border-slate-300 text-[#1E3A5F]"
                                          />
                                          <span>{os.label}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      )}

                      {/* SharePoint Toggle + Action Button */}
                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                        <label className="inline-flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={saveToSp}
                            onChange={(e) => setSaveToSp(e.target.checked)}
                            className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
                          />
                          <span>Also save to SharePoint (falls back to download)</span>
                        </label>
                        <button
                          type="button"
                          disabled={busy || pptxProgress.active}
                          onClick={() => void runPptxExport()}
                          className="px-5 py-2.5 text-xs font-semibold rounded-md bg-[#1E3A5F] text-white hover:bg-[#162b47] disabled:opacity-60 inline-flex items-center gap-2 shadow-sm"
                        >
                          <Download className="w-4 h-4 text-[#B8934A]" /> Download PowerPoint
                        </button>
                      </div>

                      {activeProposal.exports.length > 0 && (
                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              Export History ({activeProposal.exports.length})
                            </div>
                          </div>
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                            {activeProposal.exports.map((ex) => {
                              const verMatch = ex.fileName.match(/\s(v\d+)\.pptx$/i);
                              const verBadge = verMatch ? verMatch[1].toLowerCase() : null;
                              const isConfirming = confirmDeleteExportId === ex.id;
                              const isDeleting = deletingExportId === ex.id;
                              return (
                                <div
                                  key={ex.id}
                                  className="text-[11px] flex items-center justify-between gap-2 py-1.5 px-2 rounded border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      {verBadge && (
                                        <span className="px-1.5 py-0.5 rounded bg-[#1E3A5F] text-white text-[9px] font-semibold font-mono uppercase shrink-0">
                                          {verBadge}
                                        </span>
                                      )}
                                      <span className="truncate font-medium text-slate-700 dark:text-slate-200" title={ex.fileName}>
                                        {ex.fileName}
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-400 truncate mt-0.5">
                                      {ex.destination === 'sharepoint' ? 'SharePoint' : 'Local download'} - {formatGstDateTime(ex.createdAt)}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {ex.sharepointWebUrl && !isConfirming && (
                                      <a
                                        href={ex.sharepointWebUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-[#1E3A5F] dark:text-sky-400 hover:underline text-[10px] font-medium px-1"
                                      >
                                        Open
                                      </a>
                                    )}
                                    {isConfirming ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={isDeleting}
                                          onClick={() => void deleteProposalExport(ex.id)}
                                          className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-semibold hover:bg-rose-700 disabled:opacity-60"
                                        >
                                          {isDeleting ? 'Deleting...' : 'Confirm'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isDeleting}
                                          onClick={() => setConfirmDeleteExportId(null)}
                                          className="px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[10px] hover:bg-slate-100 dark:hover:bg-slate-800"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={Boolean(deletingExportId) || pptxProgress.active}
                                        onClick={() => setConfirmDeleteExportId(ex.id)}
                                        title={`Delete ${ex.fileName}`}
                                        className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* RIGHT: Profitability Overview Card + Collaboration & Approvals */}
                  <div className="lg:col-span-5 space-y-4">
                    {/* Profitability Overview */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Profitability Overview
                        </span>
                        <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setProfitView('summarized')}
                            className={`px-2.5 py-1 rounded font-medium transition-colors ${
                              profitView === 'summarized'
                                ? 'bg-white dark:bg-slate-800 text-[#1E3A5F] dark:text-sky-400 shadow-sm'
                                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                          >
                            Summarized
                          </button>
                          <button
                            type="button"
                            onClick={() => setProfitView('detailed')}
                            className={`px-2.5 py-1 rounded font-medium transition-colors ${
                              profitView === 'detailed'
                                ? 'bg-white dark:bg-slate-800 text-[#1E3A5F] dark:text-sky-400 shadow-sm'
                                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                          >
                            Detailed
                          </button>
                        </div>
                      </div>

                      {limitedBlocked ? (
                        <div className="p-3 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300">
                          {calc?.suppressedReason ||
                            'Limited calculator visibility requires at least 2 fee earners with 2+ hours each before totals can be displayed.'}
                        </div>
                      ) : (
                        <>
                          <div className="space-y-2 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-600 dark:text-slate-400">Total hours</span>
                              <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                                {totalHours === null ? '-' : totalHours.toLocaleString('en-US')}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-600 dark:text-slate-400">Fees at rack</span>
                              <span className="font-mono text-slate-900 dark:text-slate-100">{fmtAmt(feesAtRack)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-600 dark:text-slate-400">Recommended to be quoted</span>
                              <span className="font-mono text-slate-900 dark:text-slate-100">{fmtAmt(recommendedFee)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-600 dark:text-slate-400">Minimum FF to be quoted</span>
                              <span className="font-mono text-slate-900 dark:text-slate-100">{fmtAmt(minFF)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-600 dark:text-slate-400">Average / hour</span>
                              <span className="font-mono font-medium text-[#1E3A5F] dark:text-sky-400">
                                {fmtHourly(avgPerHourQuoted)}
                              </span>
                            </div>

                            {profitView === 'detailed' && (
                              <div className="pt-2 mt-2 border-t border-dashed border-slate-200 dark:border-slate-800 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500">Risk adjustment</span>
                                  <span className="font-mono text-slate-800 dark:text-slate-200">
                                    +{riskPct.toFixed(1)}%
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500">Average / hour (Rack)</span>
                                  <span className="font-mono text-slate-800 dark:text-slate-200">
                                    {fmtHourly(avgPerHourRack)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500">Average / hour (Recommended)</span>
                                  <span className="font-mono text-slate-800 dark:text-slate-200">
                                    {fmtHourly(avgPerHourRec)}
                                  </span>
                                </div>
                                {showCosts ? (
                                  <>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-slate-500">Total internal cost</span>
                                      <span className="font-mono text-slate-800 dark:text-slate-200">
                                        {fmtAmt(calc?.totalActualCost ?? null)}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-slate-500">Average cost / hour</span>
                                      <span className="font-mono text-slate-800 dark:text-slate-200">
                                        {fmtHourly(avgCostPerHour)}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-slate-500">Gross margin</span>
                                      <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                        {calc?.grossMarginPct !== undefined
                                          ? `${calc.grossMarginPct.toFixed(1)}% (${fmtAmt(calc.grossMarginAmount ?? null)})`
                                          : '-'}
                                      </span>
                                    </div>
                                  </>
                                ) : (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-slate-500">Profitability band</span>
                                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                                      {calc?.grossMarginBand ?? '-'}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Final Quoted Fee */}
                          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              Final Quoted Fee to client
                            </span>
                            <span className="text-lg font-mono font-bold text-[#1E3A5F] dark:text-sky-400">
                              {fmtAmt(finalQuotedFee)}
                            </span>
                          </div>

                          {/* Client Discount Box */}
                          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                              Client Discount
                            </div>
                            {discountAmount !== null && discountAmount > 0 ? (
                              <>
                                <div className="font-mono text-sm font-semibold text-amber-700 dark:text-amber-400">
                                  {fmtAmt(discountAmount)}
                                </div>
                                <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                                  {discountPct !== null ? `${discountPct.toFixed(1)}% off rack fees` : '-'}
                                </div>
                              </>
                            ) : discountAmount !== null && discountAmount < 0 ? (
                              <>
                                <div className="font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                                  +{fmtAmt(Math.abs(discountAmount))} premium
                                </div>
                                <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                                  {discountPct !== null ? `${Math.abs(discountPct).toFixed(1)}% above rack` : '-'}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="font-mono text-xs text-slate-400">-</div>
                                <div className="font-mono text-xs text-slate-400">-</div>
                              </>
                            )}
                          </div>

                          {/* Detailed Phase Breakdown Table */}
                          {profitView === 'detailed' && rawPhaseRows.length > 0 && (
                            <div className="overflow-x-auto rounded border border-slate-200 dark:border-slate-800">
                              <table className="w-full text-[11px]">
                                <thead className="bg-slate-50 dark:bg-slate-950 text-[10px] uppercase text-slate-500">
                                  <tr>
                                    <th className="py-1.5 px-2 text-left">Phase</th>
                                    <th className="py-1.5 px-1.5 text-right">Hrs</th>
                                    <th className="py-1.5 px-1.5 text-right">Quoted</th>
                                    <th className="py-1.5 px-2 text-right">Avg / hr</th>
                                    {showCosts && <th className="py-1.5 px-1.5 text-right">Margin</th>}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                                  {rawPhaseRows.map((pr) => (
                                    <tr key={pr.phaseId}>
                                      <td className="py-1.5 px-2 font-sans text-slate-700 dark:text-slate-300 truncate max-w-[130px]">
                                        {pr.name}
                                      </td>
                                      <td className="py-1.5 px-1.5 text-right">{pr.totalHours}</td>
                                      <td className="py-1.5 px-1.5 text-right">
                                        {Math.round(pr.effectiveFee).toLocaleString('en-US')}
                                      </td>
                                      <td className="py-1.5 px-2 text-right text-[#1E3A5F] dark:text-sky-400">
                                        {pr.totalHours > 0 ? Math.round(pr.blendedRate).toLocaleString('en-US') : '-'}
                                      </td>
                                      {showCosts && (
                                        <td className="py-1.5 px-1.5 text-right">
                                          {pr.marginPct !== undefined ? `${pr.marginPct.toFixed(0)}%` : '-'}
                                        </td>
                                      )}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {/* Contributors & Sharing */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <Users className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" /> Contributors &amp; Sharing
                      </div>
                      <div className="flex gap-2">
                        <select
                          value={contribUserId}
                          onChange={(e) => setContribUserId(e.target.value)}
                          className="flex-1 px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">Select eligible user...</option>
                          {(meta?.eligibleContributors ?? []).map((u) => (
                            <option key={u.id} value={u.id}>{u.name} - {u.roleLabel}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busy || !activeProposal.id || !contribUserId}
                          onClick={() => void addContributor()}
                          className="px-3 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white flex items-center gap-1"
                        >
                          <Share2 className="w-3.5 h-3.5" /> Add
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeProposal.contributors.map((c) => (
                          <span key={c.userId} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                            <span>{c.userName}</span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void removeContributor(c.userId)}
                              title="Remove contributor"
                              className="text-slate-400 hover:text-rose-600"
                              aria-label={`Remove ${c.userName}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                        {activeProposal.contributors.length === 0 && (
                          <span className="text-[11px] text-slate-500">No additional contributors assigned yet.</span>
                        )}
                      </div>
                    </div>

                    {/* Approval Status */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Approval Status: <span className="font-mono uppercase text-xs">{activeProposal.approvalStatus.replace(/_/g, ' ')}</span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Non-blocking workflow: Pricing Committee review (when below minimum fee) → Assigned Requesting Partner sign-off.
                      </p>
                      {activeProposal.viewerPermissions?.canSignAsPartner && activeProposal.id && (
                        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <input
                            value={partnerComment}
                            onChange={(e) => setPartnerComment(e.target.value)}
                            placeholder="Requesting Partner sign-off comments..."
                            className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                          <div className="flex gap-2">
                            <button type="button" onClick={() => void recordPartnerDecision('approved')} className="px-3 py-1.5 text-xs rounded bg-emerald-700 text-white">
                              Partner Approve
                            </button>
                            <button type="button" onClick={() => void recordPartnerDecision('returned')} className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700">
                              Return
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Blocking PowerPoint Generation Progress Overlay */}
      {pptxProgress.active && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 cursor-wait select-none"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pptx-progress-title"
          aria-describedby="pptx-progress-desc"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-700 overflow-hidden cursor-default">
            <div className="bg-[#1E3A5F] px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {pptxProgress.done ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                ) : (
                  <FileText className="w-5 h-5 text-[#B8934A] shrink-0" />
                )}
                <div>
                  <h2 id="pptx-progress-title" className="text-sm font-semibold text-white">
                    {pptxProgress.done ? 'PowerPoint Export Complete' : 'Generating PowerPoint Proposal'}
                  </h2>
                  <p className="text-[11px] text-slate-200">
                    {pptxProgress.formatLabel} template
                  </p>
                </div>
              </div>
              <span className="font-mono text-sm font-semibold text-[#E8C984] tabular-nums">
                {pptxProgress.percent}%
              </span>
            </div>

            <div className="p-5 space-y-4">
              <div className="space-y-2">
                <div
                  className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden border border-slate-200 dark:border-slate-700"
                  role="progressbar"
                  aria-valuenow={pptxProgress.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className={`h-full rounded-full transition-all duration-300 ease-out ${
                      pptxProgress.done
                        ? 'bg-emerald-600'
                        : 'bg-gradient-to-r from-[#1E3A5F] via-[#2B5080] to-[#B8934A]'
                    }`}
                    style={{ width: `${pptxProgress.percent}%` }}
                  />
                </div>
                <p id="pptx-progress-desc" className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  {pptxProgress.label}
                </p>
              </div>

              <ul className="space-y-1.5 text-[11px]">
                {[
                  'Validating proposal scope, phases and pricing',
                  'Loading partner contact cards from SharePoint',
                  `Populating ${pptxProgress.formatLabel} PowerPoint template`,
                  pptxProgress.savingToSp
                    ? 'Saving copy to SharePoint practice folder'
                    : 'Packaging PowerPoint file for download',
                  'Finalizing and downloading file',
                ].map((stepLabel, idx) => {
                  const isDone = pptxProgress.done || pptxProgress.stepIndex > idx;
                  const isActive = !pptxProgress.done && pptxProgress.stepIndex === idx;
                  return (
                    <li
                      key={stepLabel}
                      className={`flex items-center gap-2 ${
                        isDone
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : isActive
                          ? 'text-[#1E3A5F] dark:text-sky-300 font-medium'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : isActive ? (
                        <span className="w-3.5 h-3.5 shrink-0 rounded-full border-2 border-[#B8934A] border-t-transparent animate-spin" />
                      ) : (
                        <span className="w-3.5 h-3.5 shrink-0 rounded-full border border-slate-300 dark:border-slate-600" />
                      )}
                      <span>{stepLabel}</span>
                    </li>
                  );
                })}
              </ul>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <Lock className="w-3.5 h-3.5 text-[#B8934A] shrink-0" />
                <span>Please wait - editing is temporarily locked while your presentation is being generated.</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
