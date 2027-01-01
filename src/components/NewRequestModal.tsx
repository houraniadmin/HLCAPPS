import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  FileText,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiRequest, BootstrapPayload } from '../lib/api';
import { userHasRole } from '../lib/roles';
import { Elite3EClientIntelStrip } from './Elite3EClientIntelStrip';
import { Elite3EPartyRelationshipsCard } from './nbi-intake/Elite3EPartyRelationshipsCard';
import {
  CategoryGuidedPanel,
  type ProposedFieldUpdateEntry,
  SyncedFieldLockToggle,
} from './nbi-intake/CategoryGuidedPanel';
import {
  computeMissingMandatoryControlPlaneFields,
  ControlPlaneFieldsRenderer,
  groupVersionFieldsBySection,
  resolveCategoryWizardSteps,
  resolveFieldWizardStep,
} from './nbi-intake/ControlPlaneFieldsRenderer';
import {
  DynamicGatePreviewRail,
  type LiveGatePreviewResult,
} from './nbi-intake/DynamicGatePreviewRail';
import type { NbiCategoryVersion, NbiFieldDefinition } from '../types/nbiControlPlane';
import {
  DynamicFormSectionConfig,
  Jurisdiction,
  ParsedSuggestionField,
  PartyClientType,
  PartyRecord,
  RequestBriefDocument,
  RequestType,
} from '../types/domain';

interface NewRequestModalProps {
  data: BootstrapPayload;
  onClose: () => void;
  onCreated: (requestId: string) => void;
}

interface JointClientDraft {
  id: string;
  nameEn: string;
  nameAr: string;
  identifier: string;
  country: string;
  countryRisk: 'standard' | 'elevated' | 'high';
  consentSigned: boolean;
}

interface AdditionalPartyDraft {
  id: string;
  nameEn: string;
  nameAr: string;
  role: string;
  country: string;
  identifier: string;
}

function sectionMatches(
  section: DynamicFormSectionConfig,
  requestType: RequestType,
  jurisdiction: Jurisdiction,
  practice: string,
  clientType: PartyClientType
) {
  const cond = section.condition;
  if (!cond) return true;
  if (cond.requestTypes?.length && !cond.requestTypes.includes(requestType)) return false;
  if (cond.jurisdictions?.length && !cond.jurisdictions.includes(jurisdiction)) return false;
  if (cond.practices?.length && !cond.practices.includes(practice)) return false;
  if (cond.clientTypes?.length && cond.clientTypes.includes(clientType)) return true;
  if (cond.clientTypes?.length || cond.riskBands?.length) return false;
  return true;
}

export function NewRequestModal({ data, onClose, onCreated }: NewRequestModalProps) {
  const activeForm = data.formConfigs.find((f) => f.status === 'published') ?? data.formConfigs[0];
  const activeWf = data.workflowConfigs.find((w) => w.status === 'published') ?? data.workflowConfigs[0];
  const showArabicFields = Boolean(data.complianceSettings.showArabicFields);

  const [activeStepKey, setActiveStepKey] = useState<string>('step1');

  // Step 1: Request Scope & Jurisdiction
  const [requestType, setRequestType] = useState<RequestType>('new_client');
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction>('DIFC');
  const [office, setOffice] = useState(() => {
    const userOff = (data.activeUser.office || '').trim();
    const syncedOffices = data.threeECatalog?.offices ?? [];
    if (userOff) {
      const lower = userOff.toLowerCase();
      const matched = syncedOffices.find(
        (o) =>
          o.officeCode?.toLowerCase() === lower ||
          o.officeName?.toLowerCase() === lower ||
          o.jurisdiction?.toLowerCase() === lower
      );
      if (matched) return matched.officeCode || matched.officeName;
      return userOff;
    }
    return syncedOffices[0]?.officeCode || syncedOffices[0]?.officeName || 'DIFC';
  });
  const initialPartners = data.personas.filter(
    (p) => p.active !== false && userHasRole(p, 'responsible_partner')
  );
  const initialPartner = initialPartners[0];
  const findMatchingPracticeValue = (candidate?: string): string | null => {
    const clean = (candidate ?? '').trim().toLowerCase();
    if (!clean) return null;
    const synced = data.threeECatalog?.practices ?? [];
    for (const pr of synced) {
      const name = pr.practiceName || pr.practiceCode;
      if (!name) continue;
      if (name.toLowerCase() === clean || pr.practiceCode?.toLowerCase() === clean) {
        return name;
      }
    }
    for (const fb of ['Corporate M&A', 'Disputes & Arbitration', 'Banking & Finance', 'Real Estate']) {
      if (fb.toLowerCase() === clean) return fb;
    }
    return null;
  };
  const [practice, setPractice] = useState(() => {
    const fromPartner =
      findMatchingPracticeValue(initialPartner?.practice) ??
      findMatchingPracticeValue(initialPartner?.department);
    if (fromPartner) return fromPartner;
    const fromUser =
      findMatchingPracticeValue(data.activeUser.practice) ??
      findMatchingPracticeValue(data.activeUser.department);
    if (fromUser) return fromUser;
    const synced = data.threeECatalog?.practices?.[0]?.practiceName;
    return synced || 'Corporate M&A';
  });
  const [title, setTitle] = useState('');
  const [scopeSummary, setScopeSummary] = useState('');
  const [estimatedFeeAed, setEstimatedFeeAed] = useState('350000');
  const [responsiblePartnerId, setResponsiblePartnerId] = useState(initialPartner?.id ?? '');
  const [responsiblePartnerName, setResponsiblePartnerName] = useState(initialPartner?.name ?? '');
  const [confidentialityLevel, setConfidentialityLevel] = useState<'standard' | 'restricted' | 'highly_confidential'>('standard');

  // Linked 3E Client / Matter metadata (from Quick Picker or 3E Prefill)
  const [matterLookupQuery, setMatterLookupQuery] = useState('');
  const [threeEClientNumber, setThreeEClientNumber] = useState('');
  const [threeEMatterNumber, setThreeEMatterNumber] = useState('');
  const [threeEPartyId, setThreeEPartyId] = useState('');
  const [threeECreditHoldAlert, setThreeECreditHoldAlert] = useState<{
    creditHold: boolean;
    arBalanceAed?: number;
    unbilledWipAed?: number;
    status?: string;
  } | null>(null);

  // Step 2: 3E Prefill, Bilingual Client, Joint Clients & Duplicate Check
  const [threeEQuery, setThreeEQuery] = useState('');
  const [prefillResults, setPrefillResults] = useState<PartyRecord[]>([]);
  const [prefillClientMeta, setPrefillClientMeta] = useState<
    Record<
      string,
      {
        clientNumber: string;
        primaryOfficeCode?: string;
        responsibleTimekeeperId?: string;
        clientStatus?: string;
        creditHold?: boolean;
        arBalanceAed?: number;
        unbilledWipAed?: number;
      }
    >
  >({});
  const [prefillLiveSource, setPrefillLiveSource] = useState(false);
  const [prefillWarning, setPrefillWarning] = useState<string | null>(null);
  const [selectedPartyId, setSelectedPartyId] = useState<string>('');
  const [clientNameEn, setClientNameEn] = useState('');
  const [clientNameAr, setClientNameAr] = useState('');
  const [clientType, setClientType] = useState<PartyClientType>('private_company');
  const [identifier, setIdentifier] = useState('');
  const [country, setCountry] = useState('UAE (DIFC)');
  const [countryRisk, setCountryRisk] = useState<'standard' | 'elevated' | 'high'>('standard');
  const [ownershipComplexity, setOwnershipComplexity] = useState<'simple' | 'private_layered' | 'trust_nominee'>('simple');

  const [jointClients, setJointClients] = useState(false);
  const [primaryJointConsentSigned, setPrimaryJointConsentSigned] = useState(false);
  const [jointClientList, setJointClientList] = useState<JointClientDraft[]>([]);

  const [adverseNameEn, setAdverseNameEn] = useState('');
  const [adverseNameAr, setAdverseNameAr] = useState('');
  const [adverseConfirmedNone, setAdverseConfirmedNone] = useState(false);
  const [duplicateCheckDoneAt, setDuplicateCheckDoneAt] = useState<string | null>(null);
  const [duplicateMatches, setDuplicateMatches] = useState<PartyRecord[]>([]);

  // Step 3: Dynamic Form Fields & AML Inputs
  const [dynamicFields, setDynamicFields] = useState<Record<string, string | number | boolean>>({});
  const [additionalParties, setAdditionalParties] = useState<AdditionalPartyDraft[]>([]);
  const [activeStep3Section, setActiveStep3Section] = useState<string | null>(null);
  const [serviceComplexity, setServiceComplexity] = useState<'outside_aml' | 'in_scope_routine' | 'in_scope_complex'>('in_scope_routine');
  const [fundsType, setFundsType] = useState<'fees_only_clear' | 'transaction_clear' | 'client_money_or_unclear'>('fees_only_clear');
  const [deliveryChannel, setDeliveryChannel] = useState<'met_verified' | 'remote_verified' | 'intermediary_no_direct'>('met_verified');
  const [uboNameEn, setUboNameEn] = useState('');
  const [uboNameAr, setUboNameAr] = useState('');
  const [uboPct, setUboPct] = useState('50');
  const [pepStatus, setPepStatus] = useState<'none' | 'former_or_associate_low' | 'current_pep_or_family'>('none');
  const [urgentOpeningRequested, setUrgentOpeningRequested] = useState(false);
  const [urgentOpeningReason, setUrgentOpeningReason] = useState('');
  const [useFastTrack, setUseFastTrack] = useState(true);

  // Email / Document Upload Parser (AI/Parsed Suggestion - Requester Must Confirm)
  const [showExtractor, setShowExtractor] = useState(false);
  const [rawEmailText, setRawEmailText] = useState(
    showArabicFields
      ? 'Subject: DIFC HoldCo Acquisition Instruction\nClient: Al Noor Capital Partners LLC\nالاسم: شركة النور كابيتال\nAdverse: Horizon Emirates Contracting\nJurisdiction: DIFC\nEstimated Fee: AED 480,000'
      : 'Subject: DIFC HoldCo Acquisition Instruction\nClient: Al Noor Capital Partners LLC\nAdverse: Horizon Emirates Contracting\nJurisdiction: DIFC\nEstimated Fee: AED 480,000'
  );
  const [uploadedFileName, setUploadedFileName] = useState<string>('forwarded-instruction.eml');
  const [uploadedFileType, setUploadedFileType] = useState<'email' | 'pdf' | 'docx' | 'text'>('email');
  const [parsedDoc, setParsedDoc] = useState<RequestBriefDocument | null>(null);
  const [pendingSuggestions, setPendingSuggestions] = useState<ParsedSuggestionField[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Phase C: Backend-driven Control Plane launcher & live rule preview
  interface LauncherCategoryItem {
    id: string;
    code: string;
    name: string;
    description: string;
    icon: string;
    activeVersionId: string;
    versionLabel: string;
    workflowVersion: string;
    fieldCount: number;
    enabledGateCount: number;
  }
  const [launcherCategories, setLauncherCategories] = useState<LauncherCategoryItem[] | null>(null);
  const [launcherError, setLauncherError] = useState<string | null>(null);
  const [dynamicValues, setDynamicValues] = useState<Record<string, unknown>>({});
  const [proposedFieldUpdates, setProposedFieldUpdates] = useState<
    Record<string, ProposedFieldUpdateEntry>
  >({});
  const [simulation, setSimulation] = useState<LiveGatePreviewResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [activeCategorySchema, setActiveCategorySchema] = useState<{
    version: NbiCategoryVersion;
    fieldDefinitions: NbiFieldDefinition[];
  } | null>(null);
  const [livePickers, setLivePickers] = useState<{
    partners: Array<{ id: string; name: string }>;
    timekeepers: Array<{ id: string; name: string }>;
    countries: Array<{ code: string; name: string }>;
    partyRoles: Array<{ value: string; label: string }>;
  } | null>(null);

  useEffect(() => {
    let active = true;
    setLauncherError(null);
    apiRequest<{ ok: boolean; categories: LauncherCategoryItem[] }>(
      '/api/nbi-control-plane/launcher',
      data.activeUser.id
    )
      .then((res) => {
        if (!active) return;
        const list = res.categories ?? [];
        setLauncherCategories(list);
        if (list.length > 0 && !list.some((c) => c.code === requestType)) {
          setRequestType(list[0].code as RequestType);
        }
      })
      .catch((err: Error) => {
        if (!active) return;
        setLauncherError(err.message);
      });
    apiRequest<{
      ok: boolean;
      partners: Array<{ id: string; name: string }>;
      timekeepers: Array<{ id: string; name: string }>;
      countries?: Array<{ code: string; name: string }>;
      partyRoles?: Array<{ value: string; label: string }>;
    }>('/api/nbi-control-plane/live-pickers', data.activeUser.id)
      .then((res) => {
        if (!active || !res?.ok) return;
        setLivePickers({
          partners: Array.isArray(res.partners) ? res.partners : [],
          timekeepers: Array.isArray(res.timekeepers) ? res.timekeepers : [],
          countries: Array.isArray(res.countries) ? res.countries : [],
          partyRoles: Array.isArray(res.partyRoles) ? res.partyRoles : [],
        });
      })
      .catch(() => {
        // Fallback to locally loaded partners / 3E catalog snapshot
      });
    return () => {
      active = false;
    };
  }, [data.activeUser.id]);

  const activeLauncherCat = useMemo(
    () => (launcherCategories ?? []).find((c) => c.code === requestType) ?? null,
    [launcherCategories, requestType]
  );

  const clientContextMetrics = useMemo(() => {
    const cleanClient = threeEClientNumber.trim().toLowerCase();
    const matchedClient = cleanClient
      ? (data.threeECatalog?.clients ?? []).find(
          (c) => (c?.clientNumber ?? '').toLowerCase() === cleanClient
        )
      : undefined;
    const activeWallsCount = cleanClient
      ? data.ethicalWalls.filter(
          (w) =>
            w.status === 'active' &&
            data.requests.some(
              (r) =>
                r.id === w.requestId &&
                (r.threeEClientNumber ?? '').toLowerCase() === cleanClient
            )
        ).length
      : undefined;
    const derivedRiskBand =
      countryRisk === 'high' || pepStatus === 'current_pep_or_family'
        ? 'High'
        : countryRisk === 'elevated' || ownershipComplexity !== 'simple'
          ? 'Medium'
          : 'Low';
    return {
      clientStatus: threeECreditHoldAlert?.status ?? matchedClient?.status,
      overdueAr: threeECreditHoldAlert?.arBalanceAed,
      unbilledWip: threeECreditHoldAlert?.unbilledWipAed,
      trustBalance:
        dynamicValues.trust_balance_aed !== undefined
          ? Number(dynamicValues.trust_balance_aed)
          : undefined,
      riskBand: derivedRiskBand,
      activeWallsCount,
      linkedParty: cleanClient
        ? data.parties.find((p) => (p.threeEPartyId ?? '').toLowerCase() === cleanClient)
        : undefined,
    };
  }, [
    threeEClientNumber,
    threeECreditHoldAlert,
    data.threeECatalog?.clients,
    data.ethicalWalls,
    data.requests,
    data.parties,
    countryRisk,
    pepStatus,
    ownershipComplexity,
    dynamicValues.trust_balance_aed,
  ]);

  useEffect(() => {
    if (!activeLauncherCat?.id) {
      setActiveCategorySchema(null);
      return;
    }
    let active = true;
    apiRequest<{
      ok: boolean;
      version: NbiCategoryVersion;
      fieldDefinitions: NbiFieldDefinition[];
    }>(`/api/nbi-control-plane/launcher/${encodeURIComponent(activeLauncherCat.id)}/schema`, data.activeUser.id)
      .then((res) => {
        if (!active) return;
        setActiveCategorySchema({ version: res.version, fieldDefinitions: res.fieldDefinitions });
      })
      .catch(() => {
        if (!active) return;
        setActiveCategorySchema(null);
      });
    return () => {
      active = false;
    };
  }, [activeLauncherCat?.id, data.activeUser.id]);

  useEffect(() => {
    if (!activeLauncherCat?.activeVersionId) {
      setSimulation(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setSimLoading(true);
      apiRequest<{ ok: boolean; evaluation?: LiveGatePreviewResult; simulation?: LiveGatePreviewResult }>(
        `/api/nbi-control-plane/versions/${activeLauncherCat.activeVersionId}/simulate`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            form: {
              ...dynamicValues,
              request_type: requestType,
              jurisdiction,
              client_type: clientType,
              is_urgent: urgentOpeningRequested,
              urgency_flag: urgentOpeningRequested,
              urgency_reason: urgentOpeningReason,
              handles_escrow_or_client_funds:
                Boolean(dynamicValues.handles_escrow_or_client_funds) ||
                fundsType === 'client_money_or_unclear',
            },
            threeE: {
              clientNumber: threeEClientNumber || undefined,
              matterNumber: threeEMatterNumber || undefined,
              riskBand: clientContextMetrics.riskBand,
              kycExpired: Boolean(dynamicValues.kyc_expired),
              trustBalance: Number(dynamicValues.trust_balance_aed ?? 0),
            },
            context: {
              office,
              practice,
              riskBand: clientContextMetrics.riskBand,
              showArabicFields,
            },
          }),
        }
      )
        .then((res) => {
          if (!active) return;
          setSimulation(res.evaluation ?? res.simulation ?? null);
        })
        .catch(() => {
          if (!active) return;
          setSimulation(null);
        })
        .finally(() => {
          if (active) setSimLoading(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    activeLauncherCat?.activeVersionId,
    data.activeUser.id,
    requestType,
    jurisdiction,
    clientType,
    office,
    practice,
    fundsType,
    urgentOpeningRequested,
    urgentOpeningReason,
    threeEClientNumber,
    threeEMatterNumber,
    clientContextMetrics.riskBand,
    showArabicFields,
    dynamicValues,
  ]);

  const hasHardBlock =
    (simulation?.hardBlocks?.length ?? 0) > 0 ||
    (requestType === 'matter_closure' && Number(dynamicValues.trust_balance_aed ?? 0) > 0);

  function updateDynamicValue(key: string, value: unknown) {
    setDynamicValues((prev) => ({ ...prev, [key]: value }));
    const str = value === null || value === undefined ? '' : String(value);
    if (key === 'matter_title') setTitle(str);
    else if (key === 'office') setOffice(str);
    else if (key === 'practice_area') setPractice(str);
    else if (key === 'jurisdiction' && str) setJurisdiction(str as Jurisdiction);
    else if (key === 'scope_summary') setScopeSummary(str);
    else if (key === 'estimated_value_aed') setEstimatedFeeAed(str);
    else if (key === 'client_name_en') setClientNameEn(str);
    else if (key === 'client_name_ar') setClientNameAr(str);
    else if (key === 'client_type' && str) setClientType(str as PartyClientType);
    else if (key === 'existing_matter_number') setThreeEMatterNumber(str);
    else if (key === 'responsible_partner_id') {
      setResponsiblePartnerId(str);
      const p = partners.find((x) => x.id === str);
      setResponsiblePartnerName(p ? p.name : '');
    }
  }

  function updateProposedField(fieldKey: string, next: ProposedFieldUpdateEntry | null) {
    setProposedFieldUpdates((prev) => {
      const copy = { ...prev };
      if (!next) delete copy[fieldKey];
      else copy[fieldKey] = next;
      return copy;
    });
  }

  const partners = useMemo(
    () => data.personas.filter((p) => p.active !== false && userHasRole(p, 'responsible_partner')),
    [data.personas]
  );

  const liveCatalogContext = useMemo(
    () => ({
      partners:
        livePickers?.partners && livePickers.partners.length > 0
          ? livePickers.partners
          : partners.map((p) => ({ id: p.id, name: p.name })),
      timekeepers:
        livePickers?.timekeepers && livePickers.timekeepers.length > 0
          ? livePickers.timekeepers
          : (data.threeECatalog?.timekeepers ?? [])
              .filter((t) => t.active !== false && Boolean(t.displayName))
              .map((t) => ({ id: t.timekeeperId || t.displayName, name: t.displayName })),
      offices: (data.threeECatalog?.offices ?? []).map((o) => ({
        code: o.officeCode || o.officeName,
        name: o.officeName || o.officeCode,
      })),
      practices: (data.threeECatalog?.practices ?? []).map((pr) => ({
        code: pr.practiceCode || pr.practiceName,
        name: pr.practiceName || pr.practiceCode,
      })),
      countries: livePickers?.countries ?? [],
      partyRoles: livePickers?.partyRoles ?? [],
    }),
    [livePickers, partners, data.threeECatalog]
  );

  // Map core keys to their configured Wizard step so unlocked/moved core fields render where assigned
  const configuredFieldStepMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of activeCategorySchema?.version?.fields ?? []) {
      map.set(f.fieldKey, resolveFieldWizardStep(f, requestType));
    }
    return map;
  }, [activeCategorySchema, requestType]);

  const isCoreNativeVisible = (fieldKey: string, defaultStep: string): boolean => {
    const configured = configuredFieldStepMap.get(fieldKey);
    return !configured || configured === defaultStep;
  };

  // Skip core fields ONLY while they remain on their native default step (avoid duplicates).
  // Once an admin moves a core field to another step, render it dynamically there!
  const coreIntakeSkipKeys = useMemo(() => {
    const defaults: Array<[string, string]> = [
      ['office', 'step1'],
      ['practice_area', 'step1'],
      ['responsible_partner_id', 'step1'],
      ['jurisdiction', 'step1'],
      ['matter_title', 'step1'],
      ['scope_summary', 'step1'],
      ['estimated_value_aed', 'step1'],
      ['client_lookup', 'step2'],
      ['existing_matter_number', 'step2'],
      ['client_name_en', 'step2'],
      ['client_name_ar', 'step2'],
      ['client_type', 'step2'],
    ];
    if (requestType === 'matter_closure') {
      defaults.push(
        ['trust_balance_aed', 'step4'],
        ['unbilled_wip_aed', 'step4'],
        ['overdue_ar_aed', 'step4'],
        ['retention_years', 'step4'],
        ['finance_signoff_confirmed', 'step4'],
        ['legal_hold_active', 'step4']
      );
    }
    const keys = new Set<string>();
    for (const [fieldKey, defaultStep] of defaults) {
      const configured = configuredFieldStepMap.get(fieldKey);
      if (!configured || configured === defaultStep) {
        keys.add(fieldKey);
      }
    }
    return keys;
  }, [requestType, configuredFieldStepMap]);

  const controlPlaneValues = useMemo(
    () => ({
      office,
      practice_area: practice,
      responsible_partner_id: responsiblePartnerId,
      jurisdiction,
      matter_title: title,
      scope_summary: scopeSummary,
      estimated_value_aed: estimatedFeeAed,
      client_name_en: clientNameEn,
      client_name_ar: clientNameAr,
      client_type: clientType,
      existing_matter_number: threeEMatterNumber,
      ...dynamicValues,
    }),
    [
      office,
      practice,
      responsiblePartnerId,
      jurisdiction,
      title,
      scopeSummary,
      estimatedFeeAed,
      clientNameEn,
      clientNameAr,
      clientType,
      threeEMatterNumber,
      dynamicValues,
    ]
  );

  const missingControlPlaneFields = useMemo(() => {
    if (!activeCategorySchema) return [];
    return computeMissingMandatoryControlPlaneFields({
      version: activeCategorySchema.version,
      fieldDefinitions: activeCategorySchema.fieldDefinitions,
      values: controlPlaneValues,
      evaluation: simulation,
      showArabicFields,
      skipFieldKeys: coreIntakeSkipKeys,
    });
  }, [activeCategorySchema, controlPlaneValues, simulation, showArabicFields, coreIntakeSkipKeys]);

  const step3SectionTabs = useMemo(() => {
    if (!activeCategorySchema) return [];
    const groups = groupVersionFieldsBySection(activeCategorySchema.version);
    const visibleSet = simulation ? new Set(simulation.visibleFieldKeys) : null;
    const defByKey = new Map(activeCategorySchema.fieldDefinitions.map((d) => [d.fieldKey, d]));
    return groups
      .map((g) => ({
        sectionKey: g.sectionKey,
        sectionTitle: g.sectionTitle,
        count: g.fields.filter((f) => {
          if (coreIntakeSkipKeys.has(f.fieldKey)) return false;
          if (resolveFieldWizardStep(f, requestType) !== 'step3') return false;
          const def = defByKey.get(f.fieldKey);
          if (def?.isArabicField && !showArabicFields) return false;
          return visibleSet ? visibleSet.has(f.fieldKey) : f.isVisible;
        }).length,
      }))
      .filter((g) => g.count > 0);
  }, [activeCategorySchema, simulation, coreIntakeSkipKeys, showArabicFields, requestType]);

  const orderedWizardSteps = useMemo(
    () => resolveCategoryWizardSteps(activeCategorySchema?.version),
    [activeCategorySchema]
  );
  const currentStepIdx = Math.max(
    0,
    orderedWizardSteps.findIndex((s) => s.stepKey === activeStepKey)
  );
  const currentStepObj = orderedWizardSteps[currentStepIdx] ?? orderedWizardSteps[0];
  const resolvedStepKey = currentStepObj?.stepKey ?? 'step1';
  const isLastWizardStep = currentStepIdx >= orderedWizardSteps.length - 1;
  const step = resolvedStepKey === 'step1' ? 1 : resolvedStepKey === 'step2' ? 2 : resolvedStepKey === 'step3' ? 3 : resolvedStepKey === 'step4' ? 4 : 0;
  const threeEPractices = useMemo(() => {
    const fallback = ['Corporate M&A', 'Disputes & Arbitration', 'Banking & Finance', 'Real Estate'];
    const synced = data.threeECatalog?.practices ?? [];
    const seen = new Set<string>();
    const list: Array<{ value: string; label: string; code?: string; amlDefaultInScope?: boolean }> = [];
    for (const pr of synced) {
      const name = pr.practiceName || pr.practiceCode;
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      list.push({
        value: name,
        label: pr.practiceCode && pr.practiceCode !== name ? `${name} (${pr.practiceCode})` : name,
        code: pr.practiceCode,
        amlDefaultInScope: pr.amlDefaultInScope,
      });
    }
    for (const fb of fallback) {
      if (!seen.has(fb.toLowerCase())) {
        seen.add(fb.toLowerCase());
        list.push({ value: fb, label: fb });
      }
    }
    return list;
  }, [data.threeECatalog?.practices]);

  const threeEOffices = useMemo(() => {
    const fallback = ['DIFC', 'ADGM', 'UAE Onshore', 'KSA'];
    const synced = data.threeECatalog?.offices ?? [];
    const seen = new Set<string>();
    const list: Array<{ value: string; label: string }> = [];
    for (const o of synced) {
      const code = o.officeCode || o.officeName;
      if (!code || seen.has(code.toLowerCase())) continue;
      seen.add(code.toLowerCase());
      list.push({
        value: code,
        label: o.officeName && o.officeName !== code ? `${o.officeName} (${code})` : code,
      });
    }
    for (const fb of fallback) {
      if (!seen.has(fb.toLowerCase())) {
        seen.add(fb.toLowerCase());
        list.push({ value: fb, label: fb });
      }
    }
    if (office && !seen.has(office.toLowerCase())) {
      list.unshift({ value: office, label: office });
    }
    return list;
  }, [data.threeECatalog?.offices, office]);

  const applyPracticeFromPartner = (partnerUser?: { practice?: string; department?: string }) => {
    if (!partnerUser) return;
    const target = [partnerUser.practice, partnerUser.department]
      .map((v) => (v ?? '').trim().toLowerCase())
      .find(Boolean);
    if (!target) return;
    const match = threeEPractices.find(
      (pr) => pr.value.toLowerCase() === target || pr.code?.toLowerCase() === target
    );
    if (match) {
      setPractice(match.value);
    }
  };

  const quickLookupMatches = useMemo(() => {
    const q = matterLookupQuery.trim().toLowerCase();
    if (q.length < 2) return { matters: [], clients: [] };
    const isExistingClientMode = requestType === 'new_matter_existing_client';
    const matters = isExistingClientMode
      ? []
      : (data.threeECatalog?.matters ?? [])
          .filter((m) =>
            `${m?.matterNumber ?? ''} ${m?.clientNumber ?? ''} ${m?.title ?? ''} ${m?.practiceCode ?? ''}`
              .toLowerCase()
              .includes(q)
          )
          .slice(0, 8);
    const clients = (data.threeECatalog?.clients ?? [])
      .filter((c) => {
        const nameEn = (c?.nameEn ?? '').toLowerCase();
        const nameAr = c?.nameAr ?? '';
        if (isExistingClientMode) {
          return nameEn.includes(q) || nameAr.includes(matterLookupQuery.trim());
        }
        return `${c?.clientNumber ?? ''} ${nameEn} ${nameAr}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const aStarts = (a?.nameEn ?? '').toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = (b?.nameEn ?? '').toLowerCase().startsWith(q) ? 0 : 1;
        return aStarts - bStarts || (a?.nameEn ?? '').localeCompare(b?.nameEn ?? '');
      })
      .slice(0, 10);
    return { matters, clients };
  }, [matterLookupQuery, requestType, data.threeECatalog?.matters, data.threeECatalog?.clients]);

  const visibleDynamicSections = useMemo(() => {
    return (activeForm?.sections ?? []).filter((sec) =>
      sectionMatches(sec, requestType, jurisdiction, practice, clientType)
    );
  }, [activeForm, requestType, jurisdiction, practice, clientType]);

  function mapOfficeToJurisdiction(officeCode?: string): Jurisdiction | null {
    const v = (officeCode ?? '').toUpperCase();
    if (!v) return null;
    if (v.includes('DIFC')) return 'DIFC';
    if (v.includes('ADGM')) return 'ADGM';
    if (v.includes('KSA') || v.includes('RIY') || v.includes('RUH') || v.includes('JED')) return 'KSA';
    if (v.includes('DXB') || v.includes('AUH') || v.includes('UAE') || v.includes('ONSHORE')) return 'onshore';
    return null;
  }

  function applyResponsibleTimekeeper(rawTk?: string) {
    if (!rawTk || rawTk === 'UNKNOWN') return;
    const tkLower = rawTk.toLowerCase();
    const matchedDirect = partners.find(
      (p) => p.name.toLowerCase().includes(tkLower) || tkLower.includes(p.name.toLowerCase())
    );
    if (matchedDirect) {
      setResponsiblePartnerId(matchedDirect.id);
      setResponsiblePartnerName(matchedDirect.name);
      applyPracticeFromPartner(matchedDirect);
      return;
    }
    const matchedTk = (data.threeECatalog?.timekeepers ?? []).find((tk) => {
      const tkId = (tk?.timekeeperId ?? '').toLowerCase();
      const disp = (tk?.displayName ?? '').toLowerCase();
      return (
        (tkId && (tkId === tkLower || tkLower.startsWith(tkId))) ||
        (disp && (disp === tkLower || tkLower.includes(disp)))
      );
    });
    if (matchedTk?.displayName) {
      const dispLower = matchedTk.displayName.toLowerCase();
      const partnerUser = partners.find(
        (p) => p.name.toLowerCase() === dispLower || p.name.toLowerCase().includes(dispLower) || dispLower.includes(p.name.toLowerCase())
      );
      if (partnerUser) {
        setResponsiblePartnerId(partnerUser.id);
        setResponsiblePartnerName(partnerUser.name);
        applyPracticeFromPartner(partnerUser);
      }
    }
  }

  function applySyncedClientMeta(clientNumber: string) {
    if (!clientNumber) return;
    const c = (data.threeECatalog?.clients ?? []).find(
      (x) => (x?.clientNumber ?? '').toLowerCase() === clientNumber.toLowerCase()
    );
    if (!c) return;
    setThreeEClientNumber(c.clientNumber);
    setThreeEPartyId((prev) => prev || c.clientNumber);
    setClientNameEn((prev) => prev || c.nameEn);
    if (c.nameAr) setClientNameAr(c.nameAr);
    if (c.primaryOfficeCode) {
      setOffice(c.primaryOfficeCode);
      const mappedJ = mapOfficeToJurisdiction(c.primaryOfficeCode);
      if (mappedJ) setJurisdiction(mappedJ);
    }
    applyResponsibleTimekeeper(c.responsibleTimekeeperId);
    const arMatches = (data.threeECatalog?.arBilling ?? []).filter(
      (a) => (a?.clientNumber ?? '').toLowerCase() === c.clientNumber.toLowerCase()
    );
    const creditHold = c.status === 'OnHold' || arMatches.some((a) => a.creditHold);
    const arBalanceAed = arMatches.reduce((acc, a) => acc + (a.arBalanceAed || 0), 0);
    const unbilledWipAed = arMatches.reduce((acc, a) => acc + (a.unbilledWipAed || 0), 0);
    if (creditHold || arBalanceAed > 0 || unbilledWipAed > 0) {
      setThreeECreditHoldAlert({ creditHold, arBalanceAed, unbilledWipAed, status: c.status });
    } else {
      setThreeECreditHoldAlert(null);
    }
  }

  function applySyncedMatter(matterNumber: string) {
    const m = (data.threeECatalog?.matters ?? []).find((x) => x.matterNumber === matterNumber);
    if (!m) return;
    setThreeEMatterNumber(m.matterNumber);
    setDynamicFields((prev) => ({ ...prev, existingMatterNumber: m.matterNumber }));
    if (m.practiceCode) {
      const matchedPr = threeEPractices.find(
        (p) =>
          p.code?.toLowerCase() === m.practiceCode.toLowerCase() ||
          p.value.toLowerCase() === m.practiceCode.toLowerCase()
      );
      setPractice(matchedPr ? matchedPr.value : m.practiceCode);
    }
    if (m.officeCode) {
      setOffice(m.officeCode);
      const mappedJ = mapOfficeToJurisdiction(m.officeCode);
      if (mappedJ) setJurisdiction(mappedJ);
    }
    if (m.clientNumber && m.clientNumber !== 'UNKNOWN') {
      applySyncedClientMeta(m.clientNumber);
      const c = (data.threeECatalog?.clients ?? []).find(
        (x) => x.clientNumber.toLowerCase() === m.clientNumber.toLowerCase()
      );
      if (c) {
        setClientNameEn(c.nameEn);
        if (c.nameAr) setClientNameAr(c.nameAr);
      }
    }
    if (!title) setTitle(m.title || `Matter ${m.matterNumber}`);
  }

  async function handleThreeEPrefill(queryOverride?: string) {
    const effectiveQuery = (queryOverride ?? threeEQuery).trim();
    if (effectiveQuery.length < 2) {
      setError('Enter at least 2 characters of the client name to fetch data.');
      return;
    }
    setError(null);
    setPrefillLiveSource(false);
    setPrefillWarning(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        error?: string;
        candidates: PartyRecord[];
        clientMetaByKey?: typeof prefillClientMeta;
        liveSource?: boolean;
        liveLookupWarning?: string;
      }>(
        `/api/3e/prefill?q=${encodeURIComponent(effectiveQuery)}`,
        data.activeUser.id
      );
      if (!res.ok) {
        setError(res.error ?? 'Elite 3E prefill unavailable');
        return;
      }
      setPrefillResults(res.candidates);
      setPrefillClientMeta(res.clientMetaByKey ?? {});
      setPrefillLiveSource(Boolean(res.liveSource));
      setPrefillWarning(res.liveLookupWarning ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function applyPrefillParty(p: PartyRecord) {
    setSelectedPartyId(p.id);
    setClientNameEn(p.nameEn);
    setClientNameAr(p.nameAr ?? '');
    setCountry(p.country);
    setCountryRisk(p.countryRisk);
    setOwnershipComplexity(p.ownershipComplexity);
    if (p.clientType) setClientType(p.clientType);
    const idVal =
      p.identifiers?.tradeLicenseOrPassport ||
      p.identifiers?.tradeLicense ||
      p.identifiers?.emiratesId ||
      p.identifiers?.passportNumber ||
      '';
    if (idVal) setIdentifier(idVal);
    if (p.threeEPartyId) setThreeEPartyId(p.threeEPartyId);

    const meta =
      (p.threeEPartyId ? prefillClientMeta[p.threeEPartyId.toLowerCase()] : undefined) ??
      prefillClientMeta[p.nameEn.toLowerCase()];
    if (meta) {
      setThreeEClientNumber(meta.clientNumber);
      if (meta.primaryOfficeCode) {
        setOffice(meta.primaryOfficeCode);
        const mappedJ = mapOfficeToJurisdiction(meta.primaryOfficeCode);
        if (mappedJ) setJurisdiction(mappedJ);
      }
      applyResponsibleTimekeeper(meta.responsibleTimekeeperId);
      setThreeECreditHoldAlert(
        meta.creditHold || (meta.arBalanceAed ?? 0) > 0 || (meta.unbilledWipAed ?? 0) > 0
          ? {
              creditHold: Boolean(meta.creditHold),
              arBalanceAed: meta.arBalanceAed,
              unbilledWipAed: meta.unbilledWipAed,
              status: meta.clientStatus,
            }
          : null
      );
    } else if (p.threeEPartyId) {
      applySyncedClientMeta(p.threeEPartyId);
    } else {
      const mappedJ = mapOfficeToJurisdiction(p.identifiers?.issuingJurisdiction || p.country);
      if (mappedJ) setJurisdiction(mappedJ);
    }

    if (!title) setTitle(`${p.nameEn} - ${practice} Mandate`);
  }

  function runDuplicateCheck() {
    const q = clientNameEn.trim().toLowerCase();
    const qAr = clientNameAr.trim();
    const hits = data.parties.filter((p) => {
      if (p.id === selectedPartyId || p.isMerged) return false;
      const enHit = q.length >= 3 && p.nameEn.toLowerCase().includes(q.split(' ')[0]);
      const arHit = qAr.length >= 2 && (p.nameAr ?? '').includes(qAr);
      return enHit || arHit;
    });
    setDuplicateMatches(hits.slice(0, 5));
    setDuplicateCheckDoneAt(new Date().toISOString());
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFileName(file.name);
    const ext = file.name.toLowerCase().split('.').pop();
    setUploadedFileType(ext === 'pdf' ? 'pdf' : ext === 'docx' || ext === 'doc' ? 'docx' : ext === 'txt' ? 'text' : 'email');
    const text = await file.text();
    setRawEmailText(text.slice(0, 8000));
  }

  async function handleExtractEmail() {
    setError(null);
    try {
      const res = await apiRequest<{
        document: RequestBriefDocument;
        parsedSuggestions: ParsedSuggestionField[];
      }>('/api/extract-email', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          rawText: rawEmailText,
          fileName: uploadedFileName,
          fileType: uploadedFileType,
        }),
      });
      setParsedDoc(res.document);
      setPendingSuggestions(res.parsedSuggestions);
      setShowExtractor(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function confirmSuggestion(sug: ParsedSuggestionField) {
    if (sug.key === 'title') setTitle(sug.value);
    else if (sug.key === 'requestType') setRequestType(sug.value as RequestType);
    else if (sug.key === 'jurisdiction') setJurisdiction(sug.value as Jurisdiction);
    else if (sug.key === 'practice') setPractice(sug.value);
    else if (sug.key === 'clientNameEn') setClientNameEn(sug.value);
    else if (sug.key === 'clientNameAr') setClientNameAr(sug.value);
    else if (sug.key === 'adverseNameEn') setAdverseNameEn(sug.value);
    else if (sug.key === 'estimatedFeeAed') setEstimatedFeeAed(sug.value);
    else if (sug.key === 'uboNameEn') setUboNameEn(sug.value);
    else if (sug.key === 'existingMatterNumber') {
      setDynamicFields((prev) => ({ ...prev, existingMatterNumber: sug.value }));
    }
    setPendingSuggestions((prev) =>
      prev.map((s) => (s.key === sug.key ? { ...s, confirmed: true, rejected: false } : s))
    );
  }

  function rejectSuggestion(key: string) {
    setPendingSuggestions((prev) =>
      prev.map((s) => (s.key === key ? { ...s, rejected: true, confirmed: false } : s))
    );
  }

  function addJointClient() {
    setJointClients(true);
    setJointClientList((prev) => [
      ...prev,
      {
        id: `jc-${Date.now().toString(36)}`,
        nameEn: '',
        nameAr: '',
        identifier: '',
        country: 'UAE',
        countryRisk: 'standard',
        consentSigned: false,
      },
    ]);
  }

  async function handleSubmit(submitNow: boolean) {
    setError(null);
    if (!clientNameEn.trim() && !selectedPartyId) {
      setError('Client name (English or 3E prefill) is required.');
      return;
    }
    if (submitNow && !adverseNameEn.trim() && !adverseConfirmedNone) {
      setError('Gate G0 Validation: Name adverse/related parties or explicitly confirm None before submitting.');
      return;
    }
    if (submitNow && !duplicateCheckDoneAt) {
      setError('Gate G0 Validation: Run the Duplicate Party Check in Step 2 before submitting.');
      return;
    }
    if (submitNow && urgentOpeningRequested && !urgentOpeningReason.trim()) {
      setError('Urgent Opening requests require a documented urgency rationale.');
      return;
    }
    if (submitNow && missingControlPlaneFields.length > 0) {
      setError(
        `Required NBI Control Plane fields missing: ${missingControlPlaneFields.map((f) => f.label).join(', ')}. Complete them in Step 3 or save as Draft.`
      );
      return;
    }
    setSubmitting(true);
    try {
      const submissionKey =
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `sub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      const created = await apiRequest<{ id: string }>('/api/requests', data.activeUser.id, {
        method: 'POST',
        retryOnHtml: true,
        headers: {
          'x-idempotency-key': submissionKey,
        },
        body: JSON.stringify({
          clientSubmissionId: submissionKey,
          requestType,
          jurisdiction,
          office,
          practice,
          title: title || `${clientNameEn} - ${practice}`,
          scopeSummary,
          estimatedFeeAed: Number(estimatedFeeAed) || 250000,
          responsiblePartnerId,
          responsiblePartnerName: responsiblePartnerName || undefined,
          threeEClientNumber: threeEClientNumber || undefined,
          threeEMatterNumber: threeEMatterNumber || undefined,
          threeEPartyId: threeEPartyId || undefined,
          serviceComplexity,
          fundsType,
          deliveryChannel,
          confidentialityLevel,
          clientPartyId: selectedPartyId || undefined,
          clientType,
          clientNameEn,
          clientNameAr,
          identifier,
          country,
          countryRisk,
          ownershipComplexity,
          uboNameEn,
          uboNameAr,
          uboPct: Number(uboPct),
          pepStatus,
          adverseNameEn,
          adverseNameAr,
          adversePartiesConfirmedNone: adverseConfirmedNone,
          jointClients: jointClients || jointClientList.length > 0,
          primaryJointConsentSigned,
          jointClientRecords: jointClientList.filter((j) => j.nameEn.trim()),
          additionalPartyRecords: additionalParties.filter((p) => p.nameEn.trim()),
          dynamicFields,
          categoryId: activeLauncherCat?.id,
          categoryVersionId: activeLauncherCat?.activeVersionId,
          dynamicValues,
          proposedFieldUpdates:
            Object.keys(proposedFieldUpdates).length > 0 ? proposedFieldUpdates : undefined,
          threeEContext: {
            riskBand: clientContextMetrics.riskBand,
            trustBalance: Number(dynamicValues.trust_balance_aed ?? 0),
            overdueAr: clientContextMetrics.overdueAr ?? 0,
            unbilledWip: clientContextMetrics.unbilledWip ?? 0,
            clientStatus: clientContextMetrics.clientStatus,
          },
          briefDocuments: parsedDoc
            ? [{ ...parsedDoc, parsedSuggestions: pendingSuggestions }]
            : [],
          duplicateCheckCompletedAt: duplicateCheckDoneAt,
          urgentOpeningRequested,
          urgentOpeningReason,
          useFastTrack,
          submitNow,
        }),
      });
      onCreated(created.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  const hasAdditionalAdverseParty = additionalParties.some(
    (p) =>
      p.nameEn.trim() &&
      /adverse|opposing|counterparty/i.test(p.role)
  );
  const g0Ready =
    Boolean(clientNameEn.trim() || selectedPartyId) &&
    Boolean(adverseNameEn.trim() || adverseConfirmedNone || hasAdditionalAdverseParty) &&
    Boolean(duplicateCheckDoneAt) &&
    missingControlPlaneFields.length === 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-full max-w-4xl max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              New Business Intake Request Wizard
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Pinned Form: <span className="font-mono">{activeForm?.version}</span> · Workflow: <span className="font-mono">{activeWf?.version}</span> · Gate G0 validation enforced
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowExtractor((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Start from Email / PDF / DOCX</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              aria-label="Close modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Step Indicator */}
        <div
          className={`px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center gap-2 overflow-x-auto text-xs`}
        >
          {orderedWizardSteps.map((ws, i) => (
            <button
              key={ws.stepKey}
              type="button"
              onClick={() => setActiveStepKey(ws.stepKey)}
              className={`px-3 py-1.5 rounded text-left font-medium transition-colors whitespace-nowrap flex-1 min-w-0 truncate ${
                resolvedStepKey === ws.stepKey
                  ? 'bg-[#1E3A5F] text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              {i + 1}. {ws.title}
            </button>
          ))}
        </div>

        <DynamicGatePreviewRail
          versionLabel={activeLauncherCat?.versionLabel}
          workflowVersion={activeLauncherCat?.workflowVersion ?? activeWf?.version}
          simulation={simulation}
          loading={simLoading}
        />

        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {error && (
            <div className="p-3 border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 rounded-md text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {/* Email / Document Upload Drawer */}
          {showExtractor && (
            <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 rounded-md space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Upload Forwarded Email / Brief (.eml, .txt, .pdf, .docx) or Paste Text
                </div>
                <label className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded cursor-pointer hover:bg-white dark:hover:bg-slate-900 flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Choose File</span>
                  <input
                    type="file"
                    accept=".eml,.txt,.pdf,.docx,.doc,.msg"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
              <textarea
                rows={4}
                value={rawEmailText}
                onChange={(e) => setRawEmailText(e.target.value)}
                className="w-full p-2.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 font-mono truncate">{uploadedFileName}</span>
                <button
                  type="button"
                  onClick={handleExtractEmail}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Parse Brief into Suggestions</span>
                </button>
              </div>
            </div>
          )}

          {/* Unconfirmed Parsed Suggestions Panel */}
          {pendingSuggestions.some((s) => !s.confirmed && !s.rejected) && (
            <div className="p-4 border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>AI/Parsed Suggestion - Requester Must Confirm</span>
                </div>
                <span className="text-[11px] font-mono text-amber-800 dark:text-amber-400">
                  Source: {parsedDoc?.fileName}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {pendingSuggestions
                  .filter((s) => !s.confirmed && !s.rejected)
                  .map((s) => (
                    <div
                      key={s.key}
                      className="p-2 bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900 rounded text-xs flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {s.label}: <span className="text-[#1E3A5F] dark:text-sky-400">{s.value}</span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">
                          {s.confidence}% · {s.sourceSnippet}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => confirmSuggestion(s)}
                          className="px-2 py-1 text-[10px] font-medium bg-emerald-700 text-white rounded"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => rejectSuggestion(s.key)}
                          className="px-1.5 py-1 text-[10px] border border-slate-300 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* STEP 1: Request Scope & Jurisdiction */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Intake Category {activeLauncherCat ? `(${activeLauncherCat.workflowVersion} · ${activeLauncherCat.versionLabel})` : ''}
                  </label>
                  <select
                    value={requestType}
                    onChange={(e) => setRequestType(e.target.value as RequestType)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                  >
                    {launcherCategories && launcherCategories.length > 0 ? (
                      launcherCategories.map((cat) => (
                        <option key={cat.id} value={cat.code}>
                          {cat.name}
                        </option>
                      ))
                    ) : (
                      <>
                        <option value="new_client">New Client</option>
                        <option value="new_matter_existing_client">New Matter for Existing Client</option>
                        <option value="new_party_added">New Party Added to Matter</option>
                        <option value="change_scope_ownership">Change of Scope or Ownership</option>
                        <option value="matter_reopening">Matter Reopening</option>
                        <option value="lateral_hire_screening">Lateral Hire Screening</option>
                        <option value="periodic_kyc_review">Periodic KYC Review</option>
                        <option value="matter_closure">Matter Closure</option>
                      </>
                    )}
                  </select>
                  {launcherError && (
                    <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-400">
                      Launcher sync fallback: {launcherError}
                    </p>
                  )}
                  {launcherCategories && launcherCategories.length === 0 && (
                    <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-400">
                      No active categories are currently enabled for your role. Contact IT Admin or GC.
                    </p>
                  )}
                </div>

                {isCoreNativeVisible('jurisdiction', 'step1') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Regulatory Jurisdiction
                    </label>
                    <select
                      value={jurisdiction}
                      onChange={(e) => setJurisdiction(e.target.value as Jurisdiction)}
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      <option value="onshore">UAE Onshore (MOJ / Mainland)</option>
                      <option value="DIFC">DIFC (DFSA)</option>
                      <option value="ADGM">ADGM (FSRA)</option>
                      <option value="KSA">KSA (Saudi Arabia)</option>
                      <option value="other">Other Foreign Country</option>
                    </select>
                  </div>
                )}

                {isCoreNativeVisible('practice_area', 'step1') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Practice Group {data.threeECatalog?.practices?.length ? `(3E: ${data.threeECatalog.practices.length})` : ''}
                    </label>
                    <select
                      value={practice}
                      onChange={(e) => setPractice(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      {threeEPractices.map((pr) => (
                        <option key={pr.value} value={pr.value}>
                          {pr.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {!data.elite3eLocalSyncMeta?.hasLocalSnapshot && (
                <div className="px-3 py-2 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 rounded-md text-[11px] text-amber-900 dark:text-amber-300">
                  No local Elite 3E snapshot is loaded yet - dropdowns show preview defaults. Run Sync under <span className="font-medium">Parties &amp; Ethical Walls → 3E Sync</span> to populate live Clients, Matters, Offices, Practices, and Timekeepers.
                </div>
              )}

              {(requestType === 'new_matter_existing_client' || data.threeECatalog?.clients?.length || data.threeECatalog?.matters?.length) ? (
                <div className="p-3 bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-md space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {requestType === 'new_matter_existing_client'
                        ? 'Search Existing Client by Name (auto-fills Client, Office, Practice & Partner)'
                        : 'Link Existing Elite 3E Client or Matter (auto-fills Client, Office, Practice & Partner)'}
                    </label>
                    {(clientNameEn || threeEClientNumber || threeEMatterNumber) && (
                      <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        {clientNameEn ? `${clientNameEn}` : ''}
                        {clientNameEn && threeEClientNumber ? ' · ' : ''}
                        {threeEClientNumber ? <span className="font-mono">#{threeEClientNumber}</span> : null}
                        {threeEMatterNumber ? <span className="font-mono"> · Matter #{threeEMatterNumber}</span> : null}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={matterLookupQuery}
                      onChange={(e) => setMatterLookupQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && matterLookupQuery.trim().length >= 2) {
                          e.preventDefault();
                          setThreeEQuery(matterLookupQuery.trim());
                          void handleThreeEPrefill(matterLookupQuery.trim());
                        }
                      }}
                      placeholder={
                        requestType === 'new_matter_existing_client'
                          ? 'Type client name to search & fetch data...'
                          : 'Search Client Name, Client #, or Matter #...'
                      }
                      className="flex-1 min-w-[220px] px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md"
                    />
                    <button
                      type="button"
                      disabled={matterLookupQuery.trim().length < 2}
                      onClick={() => {
                        const q = matterLookupQuery.trim();
                        setThreeEQuery(q);
                        void handleThreeEPrefill(q);
                      }}
                      className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Fetch by Name</span>
                    </button>
                  </div>
                  {(quickLookupMatches.matters.length > 0 || quickLookupMatches.clients.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {quickLookupMatches.clients.map((c) => (
                        <button
                          key={`qc-${c.clientNumber}`}
                          type="button"
                          onClick={() => {
                            applySyncedClientMeta(c.clientNumber);
                            setClientNameEn(c.nameEn);
                            if (c.nameAr) setClientNameAr(c.nameAr);
                            if (!title) setTitle(`${c.nameEn} - ${practice} Mandate`);
                            setMatterLookupQuery('');
                            setPrefillResults([]);
                          }}
                          className="px-2.5 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-[#1E3A5F]"
                        >
                          <span className="font-medium text-slate-900 dark:text-slate-100">{c.nameEn}</span>
                          {c.clientNumber && (
                            <span className="ml-1.5 font-mono text-[10px] text-slate-500">#{c.clientNumber}</span>
                          )}
                        </button>
                      ))}
                      {quickLookupMatches.matters.map((m) => (
                        <button
                          key={`qm-${m.matterNumber}`}
                          type="button"
                          onClick={() => {
                            applySyncedMatter(m.matterNumber);
                            setMatterLookupQuery('');
                          }}
                          className="px-2.5 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-[#1E3A5F]"
                        >
                          <span className="font-mono text-emerald-700 dark:text-emerald-400">Mat {m.matterNumber}</span>
                          <span className="mx-1 text-slate-400">·</span>
                          <span>{m.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {prefillResults.length > 0 && (
                    <div className="pt-1 space-y-1.5">
                      <div className="text-[11px] text-slate-500">
                        Matches fetched by client name ({prefillLiveSource ? 'Live 3E + Directory' : 'Directory / Synced Catalog'}):
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {prefillResults.map((p) => (
                          <button
                            key={`s1-${p.id}`}
                            type="button"
                            onClick={() => {
                              applyPrefillParty(p);
                              if (!title) setTitle(`${p.nameEn} - ${practice} Mandate`);
                              setMatterLookupQuery('');
                            }}
                            className="px-2.5 py-1 text-[11px] bg-white dark:bg-slate-900 border border-[#1E3A5F]/40 dark:border-sky-700 rounded hover:border-[#1E3A5F]"
                          >
                            <span className="font-medium text-slate-900 dark:text-slate-100">{p.nameEn}</span>
                            {p.threeEPartyId && (
                              <span className="ml-1.5 font-mono text-[10px] text-slate-500">#{p.threeEPartyId}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                {isCoreNativeVisible('matter_title', 'step1') && (
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Matter Title *
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Al Noor Capital - DIFC HoldCo Acquisition"
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    />
                  </div>
                )}
                {isCoreNativeVisible('office', 'step1') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Billing Office {data.threeECatalog?.offices?.length ? `(3E: ${data.threeECatalog.offices.length})` : ''}
                    </label>
                    <select
                      value={office}
                      onChange={(e) => setOffice(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      {threeEOffices.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {isCoreNativeVisible('responsible_partner_id', 'step1') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Responsible Partner ({partners.length} active partner{partners.length === 1 ? '' : 's'})
                    </label>
                    <select
                      value={responsiblePartnerId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setResponsiblePartnerId(val);
                        const p = partners.find((x) => x.id === val);
                        if (p) {
                          setResponsiblePartnerName(p.name);
                          applyPracticeFromPartner(p);
                        } else {
                          setResponsiblePartnerName('');
                        }
                      }}
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      {partners.length === 0 ? (
                        <option value="">No active Partner-role users found</option>
                      ) : (
                        partners.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.office}{p.practice || p.department ? ` · ${p.practice || p.department}` : ''})
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {isCoreNativeVisible('scope_summary', 'step1') && (
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Scope Summary
                    </label>
                    <textarea
                      rows={2}
                      value={scopeSummary}
                      onChange={(e) => setScopeSummary(e.target.value)}
                      placeholder="Concise description of legal services and transaction context..."
                      className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    />
                  </div>
                )}
                <div className="space-y-3">
                  {isCoreNativeVisible('estimated_value_aed', 'step1') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Estimated Fee (AED)
                      </label>
                      <input
                        type="number"
                        value={estimatedFeeAed}
                        onChange={(e) => setEstimatedFeeAed(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Confidentiality Level
                    </label>
                    <select
                      value={confidentialityLevel}
                      onChange={(e) => setConfidentialityLevel(e.target.value as 'standard' | 'restricted' | 'highly_confidential')}
                      className="w-full px-3 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      <option value="standard">Standard</option>
                      <option value="restricted">Restricted</option>
                      <option value="highly_confidential">Highly Confidential (Ethical Wall)</option>
                    </select>
                  </div>
                </div>
              </div>

              <CategoryGuidedPanel
                requestType={requestType}
                dynamicValues={dynamicValues}
                onChangeValue={updateDynamicValue}
                nbiArchiveCode={clientContextMetrics.linkedParty?.nbiArchiveCode}
                creditHoldAr={clientContextMetrics.overdueAr}
                creditHoldWip={clientContextMetrics.unbilledWip}
              />

              {activeCategorySchema && (
                <ControlPlaneFieldsRenderer
                  version={activeCategorySchema.version}
                  fieldDefinitions={activeCategorySchema.fieldDefinitions}
                  values={controlPlaneValues}
                  onChangeValue={updateDynamicValue}
                  evaluation={simulation}
                  showArabicFields={showArabicFields}
                  proposedUpdates={proposedFieldUpdates}
                  onChangeProposed={updateProposedField}
                  skipFieldKeys={coreIntakeSkipKeys}
                  stepFilter="step1"
                  categoryCode={requestType}
                  hideWhenEmpty
                  hideSectionHeaders
                  catalogContext={liveCatalogContext}
                />
              )}
            </div>
          )}

          {/* STEP 2: 3E Prefill, Parties, Joint Clients & Duplicate Check */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {showArabicFields ? 'Primary Client (English & Arabic)' : 'Primary Client'} · 3E Prefill & Duplicate Check
                </h3>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={threeEQuery}
                    onChange={(e) => setThreeEQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && threeEQuery.trim().length >= 2) {
                        e.preventDefault();
                        void handleThreeEPrefill();
                      }
                    }}
                    placeholder={
                      requestType === 'new_matter_existing_client'
                        ? 'Search Client Name...'
                        : 'Lookup Client Name...'
                    }
                    className="px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md w-56"
                  />
                  <button
                    type="button"
                    onClick={() => void handleThreeEPrefill()}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{requestType === 'new_matter_existing_client' ? 'Fetch Client' : '3E Prefill'}</span>
                  </button>
                </div>
              </div>

              {prefillWarning && (
                <div className="p-2.5 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 rounded-md text-[11px] text-amber-900 dark:text-amber-300">
                  Live Elite 3E lookup unavailable ({prefillWarning}). Showing local directory matches only.
                </div>
              )}

              {prefillResults.length > 0 && (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md space-y-2">
                  <div className="text-xs font-medium text-slate-500">
                    Elite 3E Prefill Candidates ({prefillLiveSource ? 'Live OData Preview + Synced Catalog' : 'Synced Catalog / Local'}):
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {prefillResults.map((p) => {
                      const cm =
                        (p.threeEPartyId ? prefillClientMeta[p.threeEPartyId.toLowerCase()] : undefined) ??
                        prefillClientMeta[p.nameEn.toLowerCase()];
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => applyPrefillParty(p)}
                          className="px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded hover:border-[#1E3A5F] text-left"
                        >
                          <span className="font-medium">{p.nameEn}</span>
                          {p.threeEPartyId && <span className="ml-2 font-mono text-slate-500">{p.threeEPartyId}</span>}
                          {cm?.primaryOfficeCode && (
                            <span className="ml-1.5 text-[10px] text-slate-400">· {cm.primaryOfficeCode}</span>
                          )}
                          {cm?.creditHold && (
                            <span className="ml-1.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
                              · Credit Hold
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {(threeEClientNumber || threeEPartyId || threeEMatterNumber || threeECreditHoldAlert) && (
                <div
                  className={`p-3 rounded-md border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                    threeECreditHoldAlert?.creditHold
                      ? 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
                      : 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-300'
                  }`}
                >
                  <div className="font-mono space-x-2">
                    <span className="font-semibold font-sans">3E Linked:</span>
                    {threeEClientNumber && <span>Client #{threeEClientNumber}</span>}
                    {threeEMatterNumber && <span>· Matter #{threeEMatterNumber}</span>}
                    {threeEPartyId && threeEPartyId !== threeEClientNumber && <span>· Entity {threeEPartyId}</span>}
                    {office && <span>· Office {office}</span>}
                  </div>
                  {threeECreditHoldAlert && (
                    <div className="font-mono">
                      {threeECreditHoldAlert.creditHold ? 'CREDIT HOLD · ' : ''}
                      AR AED {Math.round(threeECreditHoldAlert.arBalanceAed ?? 0).toLocaleString()} · WIP AED{' '}
                      {Math.round(threeECreditHoldAlert.unbilledWipAed ?? 0).toLocaleString()}
                    </div>
                  )}
                </div>
              )}

              {(threeEClientNumber || threeEPartyId) && (
                <Elite3EClientIntelStrip
                  activeUserId={data.activeUser.id}
                  clientNumber={threeEClientNumber || null}
                  entityNo={threeEPartyId || null}
                  compact
                  clientStatus={clientContextMetrics.clientStatus}
                  overdueAr={clientContextMetrics.overdueAr}
                  unbilledWip={clientContextMetrics.unbilledWip}
                  trustBalance={clientContextMetrics.trustBalance}
                  riskBand={clientContextMetrics.riskBand}
                  activeWallsCount={clientContextMetrics.activeWallsCount}
                />
              )}

              {(threeEClientNumber || threeEPartyId || selectedPartyId) && (
                <Elite3EPartyRelationshipsCard
                  activeUserId={data.activeUser.id}
                  entityId={threeEPartyId || null}
                  clientNumber={threeEClientNumber || null}
                  partyId={selectedPartyId || null}
                  name={clientNameEn || null}
                />
              )}

              <div className={`grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-2' : ''} gap-4`}>
                {isCoreNativeVisible('client_name_en', 'step2') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {showArabicFields ? 'Client Legal Name (English) *' : 'Client Legal Name *'}
                    </label>
                    <input
                      type="text"
                      value={clientNameEn}
                      readOnly={Boolean(threeEClientNumber && clientNameEn)}
                      onChange={(e) => setClientNameEn(e.target.value)}
                      placeholder="e.g. Al Noor Capital Partners LLC"
                      className={`w-full px-3 py-2 text-sm border rounded-md ${
                        threeEClientNumber && clientNameEn
                          ? 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800'
                      }`}
                    />
                    {threeEClientNumber && clientNameEn && (
                      <SyncedFieldLockToggle
                        fieldKey="client_name_en"
                        label="Client Legal Name"
                        currentValue={clientNameEn}
                        proposedUpdate={proposedFieldUpdates.client_name_en}
                        onChangeProposed={updateProposedField}
                      />
                    )}
                  </div>
                )}
                {showArabicFields && isCoreNativeVisible('client_name_ar', 'step2') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Client Legal Name (Arabic / الاسم بالعربية)
                    </label>
                    <input
                      type="text"
                      dir="rtl"
                      value={clientNameAr}
                      onChange={(e) => setClientNameAr(e.target.value)}
                      placeholder="مثال: شركة النور كابيتال ذ.م.م"
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                {isCoreNativeVisible('client_type', 'step2') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Client Type
                    </label>
                    <select
                      value={clientType}
                      onChange={(e) => setClientType(e.target.value as PartyClientType)}
                      className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    >
                      <option value="private_company">Private Company</option>
                      <option value="individual">Individual</option>
                      <option value="listed">Listed Company</option>
                      <option value="government">Government / Sovereign</option>
                      <option value="trust_foundation_layered">Trust / Foundation / Layered</option>
                    </select>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Trade Licence / Passport
                  </label>
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="DIFC-CL-..."
                    className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Country Risk
                  </label>
                  <select
                    value={countryRisk}
                    onChange={(e) => setCountryRisk(e.target.value as 'standard' | 'elevated' | 'high')}
                    className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                  >
                    <option value="standard">Standard (0 pts)</option>
                    <option value="elevated">Elevated (10 pts)</option>
                    <option value="high">High-Risk (20 pts)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={runDuplicateCheck}
                    className="w-full px-3 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-400 dark:border-sky-600 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center gap-1.5"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{duplicateCheckDoneAt ? 'Re-check Duplicates' : 'Run G0 Duplicate Check'}</span>
                  </button>
                </div>
              </div>

              {duplicateCheckDoneAt && (
                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      Duplicate check completed ({duplicateMatches.length} potential match{duplicateMatches.length === 1 ? '' : 'es'} found)
                    </span>
                  </div>
                  {duplicateMatches.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {duplicateMatches.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => applyPrefillParty(m)}
                          className="px-2 py-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded text-[11px]"
                        >
                          Link existing: {m.nameEn}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Joint Clients Section */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={jointClients}
                      onChange={(e) => setJointClients(e.target.checked)}
                    />
                    <span>Joint Clients (separate CDD + conflicts clearance + joint-retainer consent per client)</span>
                  </label>
                  <button
                    type="button"
                    onClick={addJointClient}
                    className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Joint Client</span>
                  </button>
                </div>

                {jointClients && (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                      <input
                        type="checkbox"
                        checked={primaryJointConsentSigned}
                        onChange={(e) => setPrimaryJointConsentSigned(e.target.checked)}
                      />
                      <span>Primary client joint-retainer consent letter signed</span>
                    </label>
                    {jointClientList.map((jc, idx) => (
                      <div key={jc.id} className={`p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-2 items-center text-xs`}>
                        <input
                          type="text"
                          value={jc.nameEn}
                          onChange={(e) =>
                            setJointClientList((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, nameEn: e.target.value } : x))
                            )
                          }
                          placeholder={showArabicFields ? 'Joint client (English)' : 'Joint client name'}
                          className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        />
                        {showArabicFields && (
                          <input
                            type="text"
                            dir="rtl"
                            value={jc.nameAr}
                            onChange={(e) =>
                              setJointClientList((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, nameAr: e.target.value } : x))
                              )
                            }
                            placeholder="الاسم بالعربية"
                            className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                          />
                        )}
                        <input
                          type="text"
                          value={jc.identifier}
                          onChange={(e) =>
                            setJointClientList((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, identifier: e.target.value } : x))
                            )
                          }
                          placeholder="Licence / Passport"
                          className="px-2 py-1.5 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        />
                        <label className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={jc.consentSigned}
                            onChange={(e) =>
                              setJointClientList((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, consentSigned: e.target.checked } : x))
                              )
                            }
                          />
                          <span>Consent Signed</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setJointClientList((prev) => prev.filter((_, i) => i !== idx))}
                          className="justify-self-end p-1 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Adverse Party (Mandatory for G0) */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
                <div className={`grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-2' : ''} gap-4`}>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {showArabicFields ? 'Adverse / Counterparty Name (English)' : 'Adverse / Counterparty Name'}
                    </label>
                    <input
                      type="text"
                      value={adverseNameEn}
                      onChange={(e) => setAdverseNameEn(e.target.value)}
                      placeholder="Leave blank only if confirming None below"
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                    />
                  </div>
                  {showArabicFields && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Adverse / Counterparty Name (Arabic)
                      </label>
                      <input
                        type="text"
                        dir="rtl"
                        value={adverseNameAr}
                        onChange={(e) => setAdverseNameAr(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                      />
                    </div>
                  )}
                </div>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adverseConfirmedNone}
                    onChange={(e) => setAdverseConfirmedNone(e.target.checked)}
                  />
                  <span>I explicitly confirm there are no adverse or opposing parties on this instruction (G0).</span>
                </label>

                <div className="pt-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Additional Adverse / Counterparty / Related Parties ({additionalParties.length})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setAdditionalParties((prev) => [
                          ...prev,
                          {
                            id: `ap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                            nameEn: '',
                            nameAr: '',
                            role: 'adverse_party',
                            country: 'AE',
                            identifier: '',
                          },
                        ])
                      }
                      className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Party</span>
                    </button>
                  </div>

                  {additionalParties.map((ap, idx) => {
                    const roleOptions =
                      livePickers?.partyRoles && livePickers.partyRoles.length > 0
                        ? livePickers.partyRoles
                        : [
                            { value: 'adverse_party', label: 'Adverse Party' },
                            { value: 'counterparty', label: 'Counterparty' },
                            { value: 'opposing_counsel', label: 'Opposing Counsel' },
                            { value: 'ubo', label: 'UBO / Beneficial Owner' },
                            { value: 'director', label: 'Director / Officer' },
                            { value: 'shareholder', label: 'Shareholder' },
                            { value: 'guarantor', label: 'Guarantor' },
                            { value: 'third_party_payor', label: 'Third-Party Payor' },
                            { value: 'related_entity', label: 'Related Entity' },
                            { value: 'witness', label: 'Witness' },
                          ];
                    const countryOptions = livePickers?.countries ?? [];
                    return (
                      <div
                        key={ap.id}
                        className={`p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-[1.3fr_1fr_1fr_1fr_1fr_auto]' : 'md:grid-cols-[1.4fr_1fr_1fr_1fr_auto]'} gap-2 items-center text-xs`}
                      >
                        <input
                          type="text"
                          value={ap.nameEn}
                          onChange={(e) =>
                            setAdditionalParties((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, nameEn: e.target.value } : x))
                            )
                          }
                          placeholder={showArabicFields ? 'Party name (English)' : 'Party name'}
                          className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        />
                        {showArabicFields && (
                          <input
                            type="text"
                            dir="rtl"
                            value={ap.nameAr}
                            onChange={(e) =>
                              setAdditionalParties((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, nameAr: e.target.value } : x))
                              )
                            }
                            placeholder="الاسم بالعربية"
                            className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                          />
                        )}
                        <select
                          value={ap.role}
                          onChange={(e) =>
                            setAdditionalParties((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, role: e.target.value } : x))
                            )
                          }
                          className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        >
                          {roleOptions.map((ro) => (
                            <option key={ro.value} value={ro.value}>
                              {ro.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={ap.country}
                          onChange={(e) =>
                            setAdditionalParties((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, country: e.target.value } : x))
                            )
                          }
                          className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        >
                          <option value="">Country...</option>
                          {countryOptions.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.name} ({c.code})
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={ap.identifier}
                          onChange={(e) =>
                            setAdditionalParties((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, identifier: e.target.value } : x))
                            )
                          }
                          placeholder="Licence / ID (opt.)"
                          className="px-2 py-1.5 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                        />
                        <button
                          type="button"
                          onClick={() => setAdditionalParties((prev) => prev.filter((_, i) => i !== idx))}
                          className="justify-self-end p-1 text-slate-400 hover:text-red-600"
                          aria-label="Remove party"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {activeCategorySchema && (
                <ControlPlaneFieldsRenderer
                  version={activeCategorySchema.version}
                  fieldDefinitions={activeCategorySchema.fieldDefinitions}
                  values={controlPlaneValues}
                  onChangeValue={updateDynamicValue}
                  evaluation={simulation}
                  showArabicFields={showArabicFields}
                  proposedUpdates={proposedFieldUpdates}
                  onChangeProposed={updateProposedField}
                  skipFieldKeys={coreIntakeSkipKeys}
                  stepFilter="step2"
                  categoryCode={requestType}
                  hideWhenEmpty
                  hideSectionHeaders
                  catalogContext={liveCatalogContext}
                />
              )}
            </div>
          )}

          {/* STEP 3: Control Plane Dynamic Fields + Conditional Form Sections & AML Inputs */}
          {step === 3 && (
            <div className="space-y-5">
              {/* Live Control Plane designed sections & fields */}
              {activeCategorySchema && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Category Fields ({activeCategorySchema.version.versionLabel} · Designed in NBI Control Plane)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Client type: <span className="font-mono">{clientType}</span>
                      {simulation ? ` · ${simulation.visibleFieldKeys.length} visible` : ''}
                    </span>
                  </div>
                  {step3SectionTabs.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 pb-1 border-b border-slate-200 dark:border-slate-800 text-xs">
                      <button
                        type="button"
                        onClick={() => setActiveStep3Section(null)}
                        className={`px-2.5 py-1 rounded-md transition-colors ${
                          activeStep3Section === null
                            ? 'bg-[#1E3A5F] text-white font-medium'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        All Sections ({step3SectionTabs.length})
                      </button>
                      {step3SectionTabs.map((sec, idx) => (
                        <button
                          key={sec.sectionKey}
                          type="button"
                          onClick={() => setActiveStep3Section(sec.sectionKey)}
                          className={`px-2.5 py-1 rounded-md transition-colors ${
                            activeStep3Section === sec.sectionKey
                              ? 'bg-[#1E3A5F] text-white font-medium'
                              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {idx + 1}. {sec.sectionTitle} ({sec.count})
                        </button>
                      ))}
                    </div>
                  )}
                  <ControlPlaneFieldsRenderer
                    version={activeCategorySchema.version}
                    fieldDefinitions={activeCategorySchema.fieldDefinitions}
                    values={controlPlaneValues}
                    onChangeValue={updateDynamicValue}
                    evaluation={simulation}
                    showArabicFields={showArabicFields}
                    proposedUpdates={proposedFieldUpdates}
                    onChangeProposed={updateProposedField}
                    activeSectionKey={activeStep3Section}
                    skipFieldKeys={coreIntakeSkipKeys}
                    stepFilter="step3"
                    categoryCode={requestType}
                    catalogContext={liveCatalogContext}
                  />
                </div>
              )}

              {/* Dynamically rendered sections from active FormConfigVersion */}
              {visibleDynamicSections.length > 0 && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Conditional Sections ({activeForm?.version} · Matched for {requestType.replace(/_/g, ' ')}, {jurisdiction}, {practice})
                  </div>
                  {visibleDynamicSections.map((sec) => (
                    <div key={sec.id} className="p-4 border border-sky-200 dark:border-sky-900 bg-sky-50/40 dark:bg-sky-950/20 rounded-md space-y-3">
                      <div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{sec.title}</div>
                        <div className="text-[11px] text-slate-500">{sec.description}</div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {sec.fields.map((fld) => (
                          <div key={fld.id}>
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {fld.label}
                              {showArabicFields && fld.labelAr && (
                                <span className="ml-1.5 text-slate-500 font-normal" dir="rtl">
                                  ({fld.labelAr})
                                </span>
                              )}{' '}
                              {fld.required && <span className="text-red-500">*</span>}
                            </label>
                            {fld.type === 'textarea' ? (
                              <textarea
                                rows={2}
                                value={String(dynamicFields[fld.key] ?? '')}
                                onChange={(e) => setDynamicFields((prev) => ({ ...prev, [fld.key]: e.target.value }))}
                                placeholder={fld.placeholder}
                                className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                              />
                            ) : fld.type === 'select' ? (
                              <select
                                value={String(dynamicFields[fld.key] ?? '')}
                                onChange={(e) => setDynamicFields((prev) => ({ ...prev, [fld.key]: e.target.value }))}
                                className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                              >
                                <option value="">Select...</option>
                                {(fld.options ?? []).map((opt) => (
                                  <option key={opt} value={opt}>{opt}</option>
                                ))}
                              </select>
                            ) : fld.type === 'checkbox' ? (
                              <label className="flex items-center gap-2 text-xs pt-1">
                                <input
                                  type="checkbox"
                                  checked={Boolean(dynamicFields[fld.key])}
                                  onChange={(e) => setDynamicFields((prev) => ({ ...prev, [fld.key]: e.target.checked }))}
                                />
                                <span>{fld.helpText || 'Yes'}</span>
                              </label>
                            ) : (
                              <input
                                type={fld.type === 'number' ? 'number' : fld.type === 'date' ? 'date' : 'text'}
                                value={String(dynamicFields[fld.key] ?? '')}
                                onChange={(e) => setDynamicFields((prev) => ({ ...prev, [fld.key]: e.target.value }))}
                                placeholder={fld.placeholder}
                                className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Standard AML Risk Inputs */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  AML Scope, Ownership & Delivery Inputs
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Service Type (AML Scope)
                    </label>
                    <select
                      value={serviceComplexity}
                      onChange={(e) => setServiceComplexity(e.target.value as 'outside_aml' | 'in_scope_routine' | 'in_scope_complex')}
                      className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      <option value="outside_aml">Outside AML Scope (0 pts)</option>
                      <option value="in_scope_routine">In Scope, Routine (5 pts)</option>
                      <option value="in_scope_complex">In Scope, Complex (10 pts)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Funds & Transaction
                    </label>
                    <select
                      value={fundsType}
                      onChange={(e) => setFundsType(e.target.value as 'fees_only_clear' | 'transaction_clear' | 'client_money_or_unclear')}
                      className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      <option value="fees_only_clear">Fees Only, Clear Source (0 pts)</option>
                      <option value="transaction_clear">Transaction, Clear Source (5 pts)</option>
                      <option value="client_money_or_unclear">Client Money / Unclear (10 pts)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Delivery Channel
                    </label>
                    <select
                      value={deliveryChannel}
                      onChange={(e) => setDeliveryChannel(e.target.value as 'met_verified' | 'remote_verified' | 'intermediary_no_direct')}
                      className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      <option value="met_verified">Met and Verified (0 pts)</option>
                      <option value="remote_verified">Remote, Verified (3 pts)</option>
                      <option value="intermediary_no_direct">Intermediary, No Direct Contact (5 pts)</option>
                    </select>
                  </div>
                </div>

                {serviceComplexity !== 'outside_aml' && (
                  <div className={`grid grid-cols-1 ${showArabicFields ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md`}>
                    <input
                      type="text"
                      value={uboNameEn}
                      onChange={(e) => setUboNameEn(e.target.value)}
                      placeholder="Primary UBO (≥25%)"
                      className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                    />
                    {showArabicFields && (
                      <input
                        type="text"
                        dir="rtl"
                        value={uboNameAr}
                        onChange={(e) => setUboNameAr(e.target.value)}
                        placeholder="الاسم بالعربية"
                        className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                      />
                    )}
                    <input
                      type="number"
                      value={uboPct}
                      onChange={(e) => setUboPct(e.target.value)}
                      placeholder="Ownership %"
                      className="px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                    />
                    <select
                      value={pepStatus}
                      onChange={(e) => setPepStatus(e.target.value as 'none' | 'former_or_associate_low' | 'current_pep_or_family')}
                      className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      <option value="none">PEP: None</option>
                      <option value="former_or_associate_low">Former PEP / Low Risk</option>
                      <option value="current_pep_or_family">Current PEP / Family</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Fast Track & Urgent Opening */}
              <div className="space-y-2 text-xs">
                <label className="flex items-center gap-2 p-2.5 border border-slate-200 dark:border-slate-800 rounded-md cursor-pointer">
                  <input
                    type="checkbox"
                    checked={urgentOpeningRequested}
                    onChange={(e) => setUrgentOpeningRequested(e.target.checked)}
                  />
                  <span>Request Urgent Opening ({data.complianceSettings.urgentOpeningHoursCap}h cap; Partner/GC approval; restricts 3E billing; never skips sanctions)</span>
                </label>
                {urgentOpeningRequested && (
                  <input
                    type="text"
                    value={urgentOpeningReason}
                    onChange={(e) => setUrgentOpeningReason(e.target.value)}
                    placeholder="Document urgent business/court deadline reason (mandatory)..."
                    className="w-full px-3 py-2 text-xs bg-amber-50/40 dark:bg-amber-950/20 border border-amber-300 dark:border-amber-800 rounded-md"
                  />
                )}
                {requestType === 'new_matter_existing_client' && (
                  <label className="flex items-center gap-2 p-2.5 border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-md cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useFastTrack}
                      onChange={(e) => setUseFastTrack(e.target.checked)}
                    />
                    <span>Apply Fast Track if existing Low-risk client with valid CDD (re-runs conflicts & sanctions screening; auto-revoked on changes/alerts)</span>
                  </label>
                )}
              </div>
            </div>
          )}

          {/* STEP 4: G0 Completeness Review */}
          {step === 4 && (
            <div className="space-y-4 text-xs">
              <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-slate-950 space-y-2">
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Gate G0 Pre-Submission Checklist
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                  <div className={`flex items-center gap-2 ${clientNameEn.trim() || selectedPartyId ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Primary client identified: {clientNameEn || 'Missing'}</span>
                  </div>
                  <div className={`flex items-center gap-2 ${duplicateCheckDoneAt ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Duplicate party check: {duplicateCheckDoneAt ? 'Completed' : 'Pending (run in Step 2)'}</span>
                  </div>
                  <div className={`flex items-center gap-2 ${adverseNameEn.trim() || adverseConfirmedNone ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Adverse parties: {adverseNameEn || (adverseConfirmedNone ? 'Confirmed None' : 'Missing')}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      Pinned versions:{' '}
                      <span className="font-mono">
                        {activeLauncherCat
                          ? `${activeLauncherCat.workflowVersion} / ${activeLauncherCat.versionLabel}`
                          : `${activeForm?.version} / ${activeWf?.version}`}
                      </span>
                    </span>
                  </div>
                  {activeCategorySchema && (
                    <div
                      className={`flex items-center gap-2 md:col-span-2 ${
                        missingControlPlaneFields.length === 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {missingControlPlaneFields.length === 0
                          ? 'All required NBI Control Plane fields completed'
                          : `Missing required fields: ${missingControlPlaneFields.map((f) => f.label).join(', ')}`}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-md grid grid-cols-2 md:grid-cols-3 gap-3">
                <div>
                  <div className="text-slate-500">Request Type</div>
                  <div className="font-medium mt-0.5">{requestType.replace(/_/g, ' ')}</div>
                </div>
                <div>
                  <div className="text-slate-500">Jurisdiction / Office</div>
                  <div className="font-medium mt-0.5">{jurisdiction} · {office}</div>
                </div>
                <div>
                  <div className="text-slate-500">Practice Group</div>
                  <div className="font-medium mt-0.5">{practice}</div>
                </div>
                <div>
                  <div className="text-slate-500">Responsible Partner</div>
                  <div className="font-medium mt-0.5">{responsiblePartnerName || responsiblePartnerId}</div>
                </div>
                <div>
                  <div className="text-slate-500">3E Client / Matter Link</div>
                  <div className="font-medium font-mono mt-0.5">
                    {threeEClientNumber || threeEPartyId || 'New'}
                    {threeEMatterNumber ? ` / ${threeEMatterNumber}` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Joint Clients</div>
                  <div className="font-medium mt-0.5">{jointClients ? `${1 + jointClientList.length} clients` : 'No'}</div>
                </div>
              </div>

              {activeCategorySchema && (
                <ControlPlaneFieldsRenderer
                  version={activeCategorySchema.version}
                  fieldDefinitions={activeCategorySchema.fieldDefinitions}
                  values={controlPlaneValues}
                  onChangeValue={updateDynamicValue}
                  evaluation={simulation}
                  showArabicFields={showArabicFields}
                  proposedUpdates={proposedFieldUpdates}
                  onChangeProposed={updateProposedField}
                  skipFieldKeys={coreIntakeSkipKeys}
                  stepFilter="step4"
                  categoryCode={requestType}
                  hideWhenEmpty
                  hideSectionHeaders
                  catalogContext={liveCatalogContext}
                />
              )}

              {!g0Ready && (
                <div className="p-3 border border-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded text-amber-800 dark:text-amber-300">
                  Complete any red G0 checklist items before submitting, or save as a Draft to finish later.
                </div>
              )}
            </div>
          )}

          {/* Custom Wizard Step (configured in NBI Control Plane -> Manage Steps) */}
          {step === 0 && activeCategorySchema && currentStepObj && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {currentStepIdx + 1}. {currentStepObj.title}
                </h3>
                {currentStepObj.subtitle && (
                  <p className="text-xs text-slate-500 mt-0.5">{currentStepObj.subtitle}</p>
                )}
              </div>
              <ControlPlaneFieldsRenderer
                version={activeCategorySchema.version}
                fieldDefinitions={activeCategorySchema.fieldDefinitions}
                values={controlPlaneValues}
                onChangeValue={updateDynamicValue}
                evaluation={simulation}
                showArabicFields={showArabicFields}
                proposedUpdates={proposedFieldUpdates}
                onChangeProposed={updateProposedField}
                skipFieldKeys={coreIntakeSkipKeys}
                stepFilter={currentStepObj.stepKey}
                categoryCode={requestType}
                hideSectionHeaders
                catalogContext={liveCatalogContext}
              />
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {currentStepIdx > 0 && (
              <button
                type="button"
                onClick={() => setActiveStepKey(orderedWizardSteps[currentStepIdx - 1].stepKey)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit(false)}
              className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Save Draft
            </button>
            {!isLastWizardStep ? (
              <button
                type="button"
                onClick={() => setActiveStepKey(orderedWizardSteps[currentStepIdx + 1].stepKey)}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5"
              >
                <span>Next Step</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || !g0Ready || hasHardBlock}
                onClick={() => handleSubmit(true)}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{hasHardBlock ? 'Blocked by Policy' : 'Validate G0 & Submit'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
