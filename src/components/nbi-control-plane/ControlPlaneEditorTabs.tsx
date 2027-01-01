import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Database,
  Eye,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { GateId, RiskBand, Role } from '../../types/domain';
import type {
  ExternalSystemColumn,
  NbiCategoryApprovalConfig,
  NbiCategoryFieldConfig,
  NbiCategoryGateConfig,
  NbiCategoryMapping,
  NbiCategoryPermission,
  NbiCategoryRule,
  NbiCategoryVersion,
  NbiExternalSystem,
  NbiFieldDefinition,
  NbiFieldType,
  NbiMappingDirection,
  NbiRuleConditionGroup,
  NbiRuleLeafCondition,
  NbiRuleOperator,
  NbiRuleType,
  NbiWizardStep,
} from '../../types/nbiControlPlane';
import { ROLE_DISPLAY_LABELS } from './types';
import { ManageSectionsModal } from './ManageSectionsModal';
import { ManageStepsModal } from './ManageStepsModal';
import {
  normalizeSectionTitleKey,
  resolveCategoryWizardSteps,
  resolveFieldWizardStep,
  resolveSectionKeyForTitle,
} from '../nbi-intake/ControlPlaneFieldsRenderer';

export type EditorTabId = 'fields' | 'rules' | 'gates' | 'approvals' | 'mappings' | 'permissions' | 'test';

interface ControlPlaneEditorTabsProps {
  userId: string;
  activeTab: EditorTabId;
  categoryId: string;
  categoryCode: string;
  draft: NbiCategoryVersion;
  isEditable: boolean;
  canManage: boolean;
  showArabicFields: boolean;
  fieldDefinitions: NbiFieldDefinition[];
  externalColumns: ExternalSystemColumn[];
  unmappedRequired: ExternalSystemColumn[];
  permissions: NbiCategoryPermission[];
  onDraftChange: (updater: (prev: NbiCategoryVersion) => NbiCategoryVersion) => void;
  onPermissionsChange: (next: NbiCategoryPermission[]) => void;
  onFieldCatalogCreated: (field: NbiFieldDefinition) => void;
  onExternalColumnsSynced: (columns: ExternalSystemColumn[]) => void;
  onSavePermissions: () => void;
  onOpen3EBrowser?: () => void;
  onOpenDraftPreview?: () => void;
  onFeedback: (fb: { type: 'success' | 'error'; msg: string } | null) => void;
}

const RULE_TYPES: Array<[NbiRuleType, string]> = [
  ['field_visibility', 'Field Visibility'],
  ['field_mandatory', 'Field Mandatory'],
  ['gate_skip', 'Gate Skip'],
  ['fast_track', 'Fast-Track'],
  ['edd_trigger', 'EDD Trigger'],
  ['approval_routing', 'Approval Routing'],
  ['hard_block', 'Hard Block'],
];

const OPERATORS: Array<[NbiRuleOperator, string]> = [
  ['eq', 'equals'],
  ['neq', 'not equals'],
  ['in', 'in list (comma-sep)'],
  ['not_in', 'not in list'],
  ['gt', '>'],
  ['gte', '>='],
  ['lt', '<'],
  ['lte', '<='],
  ['is_true', 'is true'],
  ['is_false', 'is false'],
  ['exists', 'exists'],
  ['not_exists', 'does not exist'],
  ['contains', 'contains'],
];

const ALL_GATE_IDS: GateId[] = ['G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'];
const ALL_RISK_BANDS: RiskBand[] = ['Low', 'Medium', 'High'];
const EXTERNAL_SYSTEMS: Array<[NbiExternalSystem, string]> = [
  ['elite_3e', 'Elite 3E'],
  ['bridger', 'Bridger Insight'],
  ['sharepoint', 'SharePoint (NBI-Arc)'],
  ['nexl', 'NEXL CRM'],
];
const ALL_FIELD_TYPES: NbiFieldType[] = [
  'text', 'textarea', 'number', 'currency', 'date', 'select', 'multiselect',
  'checkbox', 'toggle', 'email', 'phone', 'url', 'file', 'party_picker',
  'partner_picker', 'timekeeper_picker', 'office_picker', 'practice_picker',
  'country_picker', 'client_picker', 'json',
];

const FIELD_TYPE_LABELS: Partial<Record<NbiFieldType, string>> = {
  select: 'select (Dropdown)',
  multiselect: 'multiselect (Multi-Select)',
  partner_picker: 'partner_picker (Live 3E Partners: IsPartner)',
  timekeeper_picker: 'timekeeper_picker (Live 3E Active Timekeepers)',
  office_picker: 'office_picker (Live 3E Offices)',
  practice_picker: 'practice_picker (Live 3E Practices)',
  country_picker: 'country_picker (ISO 3166-1 + Live 3E Countries)',
  client_picker: 'client_picker (Live 3E Client Search)',
  party_picker: 'party_picker (Repeatable Multi-Row Parties List)',
};

interface DatasetSummary {
  key: string;
  label: string;
  source: string;
  suggestedFieldType: NbiFieldType;
  count: number;
}

function parseOptionsText(raw: string): Array<{ value: string; label: string }> {
  const entries = raw
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const item of entries) {
    const colonIdx = item.indexOf(':');
    const value =
      colonIdx > 0
        ? item.slice(0, colonIdx).trim()
        : item.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || item;
    const label = colonIdx > 0 ? item.slice(colonIdx + 1).trim() || value : item;
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    out.push({ value, label });
  }
  return out;
}

function formatOptionsText(options?: Array<{ value: string; label: string }>): string {
  if (!options || options.length === 0) return '';
  return options
    .map((o) => (o.label && o.label !== o.value ? `${o.value}: ${o.label}` : o.value))
    .join('\n');
}

const STANDARD_CONDITION_FIELDS: Array<{ key: string; label: string; source: 'form' | 'threeE' | 'context' }> = [
  { key: 'client_type', label: 'Client Type (individual / private_company / listed / trust / government)', source: 'form' },
  { key: 'jurisdiction', label: 'Jurisdiction (DIFC / ADGM / onshore / KSA / other)', source: 'form' },
  { key: 'urgency_flag', label: 'Urgent Opening Requested', source: 'form' },
  { key: 'handles_escrow_or_client_funds', label: 'Handles Escrow / Client Funds', source: 'form' },
  { key: 'new_party_role', label: 'Added Party Role', source: 'form' },
  { key: 'change_type', label: 'Scope / Ownership Change Type', source: 'form' },
  { key: 'kyc_review_cycle', label: 'KYC Review Cycle', source: 'form' },
  { key: 'riskBand', label: '3E Risk Band (Low / Medium / High)', source: 'threeE' },
  { key: 'kycExpired', label: '3E KYC Expired', source: 'threeE' },
  { key: 'trustBalance', label: '3E Trust Balance (AED)', source: 'threeE' },
  { key: 'hasOpenMonitoringAlert', label: 'Open Monitoring Alert', source: 'context' },
];

const VALUE_SUGGESTIONS: Record<string, Array<{ value: string; label: string }>> = {
  client_type: [
    { value: 'individual', label: 'Individual (Person)' },
    { value: 'private_company', label: 'Private Company (Organization)' },
    { value: 'listed', label: 'Listed Entity (Organization)' },
    { value: 'trust_foundation_layered', label: 'Trust / Foundation' },
    { value: 'government', label: 'Government Entity' },
  ],
  jurisdiction: [
    { value: 'DIFC', label: 'DIFC' },
    { value: 'ADGM', label: 'ADGM' },
    { value: 'onshore', label: 'UAE Onshore' },
    { value: 'KSA', label: 'KSA' },
    { value: 'other', label: 'Foreign / Other' },
  ],
  riskBand: [
    { value: 'Low', label: 'Low' },
    { value: 'Medium', label: 'Medium' },
    { value: 'High', label: 'High' },
  ],
  new_party_role: [
    { value: 'adverse', label: 'Adverse Party' },
    { value: 'witness', label: 'Witness' },
    { value: 'co_client', label: 'Co-Client' },
    { value: 'beneficial_owner', label: 'Beneficial Owner (UBO)' },
  ],
};

const BOOLEAN_CONDITION_FIELDS = new Set<string>([
  'urgency_flag',
  'is_urgent',
  'handles_escrow_or_client_funds',
  'aml_in_scope',
  'legal_hold_active',
  'kycExpired',
  'hasOpenMonitoringAlert',
  'finance_signoff_confirmed',
]);

function looksLikeIndividualField(key: string): boolean {
  const k = key.toLowerCase();
  return (
    k.includes('person_') ||
    k.includes('emirates') ||
    k.includes('passport') ||
    k.includes('birth') ||
    k.includes('dob') ||
    k.includes('nationality') ||
    k.includes('occupation') ||
    k.includes('residence') ||
    k.includes('pep')
  );
}

function looksLikeOrganizationField(key: string): boolean {
  const k = key.toLowerCase();
  return (
    k.includes('org_') ||
    k.includes('trade_lic') ||
    k.includes('license') ||
    k.includes('incorporat') ||
    k.includes('legal_form') ||
    k.includes('trn') ||
    k.includes('ubo') ||
    k.includes('signatory') ||
    k.includes('parent') ||
    k.includes('duns') ||
    k.includes('issuing_authority')
  );
}

export function ControlPlaneEditorTabs({
  userId,
  activeTab,
  categoryCode,
  draft,
  isEditable,
  canManage,
  showArabicFields,
  fieldDefinitions,
  externalColumns,
  unmappedRequired,
  permissions,
  onDraftChange,
  onPermissionsChange,
  onFieldCatalogCreated,
  onExternalColumnsSynced,
  onSavePermissions,
  onOpen3EBrowser,
  onOpenDraftPreview,
  onFeedback,
}: ControlPlaneEditorTabsProps) {
  const fieldDefByKey = useMemo(() => {
    const map = new Map<string, NbiFieldDefinition>();
    for (const d of fieldDefinitions) map.set(d.fieldKey, d);
    return map;
  }, [fieldDefinitions]);

  // Add existing field picker
  const [pickFieldKey, setPickFieldKey] = useState('');
  const [pickSectionTitle, setPickSectionTitle] = useState('General Details');
  const [stepFilter, setStepFilter] = useState<string>('all');
  const [subTabFilter, setSubTabFilter] = useState<string | null>(null);
  const [showManageSteps, setShowManageSteps] = useState(false);
  const [showManageSections, setShowManageSections] = useState(false);
  const [customSectionTitles, setCustomSectionTitles] = useState<string[]>([]);

  // Create new master field
  const [newFieldKey, setNewFieldKey] = useState('');
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<NbiFieldType>('text');
  const [newFieldDatasetKey, setNewFieldDatasetKey] = useState('');
  const [newFieldOptionsText, setNewFieldOptionsText] = useState('');
  const [newFieldPii, setNewFieldPii] = useState(false);

  // Live 3E & API datasets catalog + Edit Field modal
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [loadingDataset, setLoadingDataset] = useState(false);
  const [editingFieldDef, setEditingFieldDef] = useState<NbiFieldDefinition | null>(null);
  const [editDefType, setEditDefType] = useState<NbiFieldType>('text');
  const [editDefLabel, setEditDefLabel] = useState('');
  const [editDefDatasetKey, setEditDefDatasetKey] = useState('');
  const [editDefOptionsText, setEditDefOptionsText] = useState('');
  const [savingDef, setSavingDef] = useState(false);

  useEffect(() => {
    if (activeTab !== 'fields' || datasets.length > 0) return;
    apiRequest<{ ok: boolean; datasets: DatasetSummary[] }>('/api/nbi-control-plane/datasets', userId)
      .then((res) => setDatasets(res.datasets ?? []))
      .catch(() => {});
  }, [activeTab, userId, datasets.length]);

  async function loadDatasetInto(datasetKey: string, mode: 'new' | 'edit') {
    if (!datasetKey) return;
    setLoadingDataset(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        label: string;
        suggestedFieldType: NbiFieldType;
        options: Array<{ value: string; label: string }>;
      }>(`/api/nbi-control-plane/datasets/${encodeURIComponent(datasetKey)}/options`, userId);
      const formatted = formatOptionsText(res.options);
      if (mode === 'new') {
        setNewFieldDatasetKey(datasetKey);
        setNewFieldOptionsText(formatted);
        if (newFieldType === 'text' || newFieldType === 'select' || newFieldType === 'multiselect') {
          if (
            res.suggestedFieldType === 'partner_picker' ||
            res.suggestedFieldType === 'timekeeper_picker' ||
            res.suggestedFieldType === 'office_picker' ||
            res.suggestedFieldType === 'practice_picker' ||
            res.suggestedFieldType === 'country_picker'
          ) {
            setNewFieldType(res.suggestedFieldType);
          } else {
            setNewFieldType('select');
          }
        }
      } else {
        setEditDefDatasetKey(datasetKey);
        setEditDefOptionsText(formatted);
        if (
          res.suggestedFieldType === 'partner_picker' ||
          res.suggestedFieldType === 'timekeeper_picker' ||
          res.suggestedFieldType === 'office_picker' ||
          res.suggestedFieldType === 'practice_picker' ||
          res.suggestedFieldType === 'country_picker'
        ) {
          setEditDefType(res.suggestedFieldType);
        } else if (editDefType !== 'multiselect') {
          setEditDefType('select');
        }
      }
      onFeedback({ type: 'success', msg: `Loaded ${res.options.length} option(s) from ${res.label}.` });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setLoadingDataset(false);
    }
  }

  // New rule quick-add
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleType, setNewRuleType] = useState<NbiRuleType>('field_mandatory');

  // New mapping quick-add
  const [mapFieldKey, setMapFieldKey] = useState('');
  const [mapSystem, setMapSystem] = useState<NbiExternalSystem>('elite_3e');
  const [mapObject, setMapObject] = useState('Matters');
  const [mapColumn, setMapColumn] = useState('');
  const [mapDirection, setMapDirection] = useState<NbiMappingDirection>('outbound_write');
  const [syncingCols, setSyncingCols] = useState(false);
  const [previewSystem, setPreviewSystem] = useState<NbiExternalSystem>('elite_3e');
  const [previewPayload, setPreviewPayload] = useState<Record<string, unknown> | null>(null);

  const availableFieldsToAdd = useMemo(() => {
    const used = new Set(draft.fields.map((f) => f.fieldKey));
    return fieldDefinitions.filter(
      (d) => !used.has(d.fieldKey) && (showArabicFields || !d.isArabicField)
    );
  }, [draft.fields, fieldDefinitions, showArabicFields]);

  const inScopeExternalCols = useMemo(
    () => externalColumns.filter((c) => c.systemName !== 'imanage'),
    [externalColumns]
  );

  const filteredExternalCols = useMemo(
    () => inScopeExternalCols.filter((c) => c.systemName === mapSystem),
    [inScopeExternalCols, mapSystem]
  );

  // ---------------------------- Tab 1: Fields ----------------------------
  const mapped3EByFieldKey = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const m of draft.mappings) {
      if (m.systemName !== 'elite_3e') continue;
      const list = map.get(m.fieldKey) ?? [];
      list.push(`${m.objectName}.${m.columnName}`);
      map.set(m.fieldKey, list);
    }
    return map;
  }, [draft.mappings]);

  const orderedFields = useMemo(
    () => [...draft.fields].sort((a, b) => a.displayOrder - b.displayOrder),
    [draft.fields]
  );

  function updateFieldRow(id: string, patch: Partial<NbiCategoryFieldConfig>) {
    onDraftChange((prev) => ({
      ...prev,
      fields: prev.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  }

  function moveField(id: string, dir: -1 | 1) {
    onDraftChange((prev) => {
      const sorted = [...prev.fields].sort((a, b) => a.displayOrder - b.displayOrder);
      const idx = sorted.findIndex((f) => f.id === id);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const copy = [...sorted];
      const temp = copy[idx];
      copy[idx] = copy[swapIdx];
      copy[swapIdx] = temp;
      return {
        ...prev,
        fields: copy.map((f, i) => ({ ...f, displayOrder: (i + 1) * 10 })),
      };
    });
  }

  function addExistingField() {
    if (!pickFieldKey) {
      onFeedback({
        type: 'error',
        msg: 'Select a reusable field from the dropdown before clicking Add to Draft.',
      });
      return;
    }
    const def = fieldDefByKey.get(pickFieldKey);
    if (!def) return;
    if (draft.fields.some((f) => f.fieldKey === def.fieldKey)) {
      onFeedback({
        type: 'error',
        msg: `"${def.labelEn}" (${def.fieldKey}) is already in this draft.`,
      });
      return;
    }
    const sectionTitle = pickSectionTitle.trim() || 'General Details';
    const sectionKey = resolveSectionKeyForTitle(draft.fields, sectionTitle);
    onDraftChange((prev) => ({
      ...prev,
      fields: [
        ...prev.fields,
        {
          id: `cf-tmp-${Date.now().toString(36)}`,
          categoryVersionId: prev.id,
          fieldId: def.id,
          fieldKey: def.fieldKey,
          sectionKey,
          sectionTitle,
          displayOrder: (prev.fields.length + 1) * 10,
          isVisible: true,
          isMandatory: false,
          isReadonlySynced: false,
          allowProposeUpdate: false,
        },
      ],
    }));
    setPickFieldKey('');
  }

  async function handleCreateMasterField() {
    if (!newFieldKey.trim() || !newFieldLabel.trim()) {
      onFeedback({ type: 'error', msg: 'Enter both field key and English label.' });
      return;
    }
    const parsedOpts =
      newFieldType === 'select' ||
      newFieldType === 'multiselect' ||
      newFieldType === 'partner_picker' ||
      newFieldType === 'timekeeper_picker' ||
      newFieldType === 'office_picker' ||
      newFieldType === 'practice_picker' ||
      newFieldType === 'country_picker' ||
      newFieldType === 'party_picker'
        ? parseOptionsText(newFieldOptionsText)
        : [];
    try {
      const res = await apiRequest<{ ok: boolean; field: NbiFieldDefinition }>(
        '/api/nbi-control-plane/fields',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            fieldKey: newFieldKey.trim(),
            labelEn: newFieldLabel.trim(),
            fieldType: newFieldType,
            options: parsedOpts,
            sourceHint: newFieldDatasetKey ? `dataset:${newFieldDatasetKey}` : undefined,
            isSensitivePii: newFieldPii,
            isArabicField: false,
          }),
        }
      );
      onFieldCatalogCreated(res.field);
      setPickFieldKey(res.field.fieldKey);
      setNewFieldKey('');
      setNewFieldLabel('');
      setNewFieldDatasetKey('');
      setNewFieldOptionsText('');
      setNewFieldPii(false);
      onFeedback({
        type: 'success',
        msg:
          parsedOpts.length > 0
            ? `Added "${res.field.fieldKey}" (${res.field.fieldType}) with ${parsedOpts.length} dropdown option(s) to the catalog and selected it in Add Field from Master Catalog.`
            : `Added master field "${res.field.fieldKey}" to the catalog and selected it in Add Field from Master Catalog — choose a section and click + Add to Draft.`,
      });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  function openEditFieldDefModal(def: NbiFieldDefinition) {
    setEditingFieldDef(def);
    setEditDefLabel(def.labelEn);
    setEditDefType(def.fieldType);
    const hint = def.sourceHint?.startsWith('dataset:') ? def.sourceHint.slice('dataset:'.length) : '';
    setEditDefDatasetKey(hint);
    setEditDefOptionsText(formatOptionsText(def.options));
  }

  async function handleSaveEditedFieldDef() {
    if (!editingFieldDef) return;
    setSavingDef(true);
    try {
      const parsedOpts =
        editDefType === 'select' ||
        editDefType === 'multiselect' ||
        editDefType === 'partner_picker' ||
        editDefType === 'timekeeper_picker' ||
        editDefType === 'office_picker' ||
        editDefType === 'practice_picker' ||
        editDefType === 'country_picker' ||
        editDefType === 'party_picker'
          ? parseOptionsText(editDefOptionsText)
          : [];
      const res = await apiRequest<{ ok: boolean; field: NbiFieldDefinition }>(
        '/api/nbi-control-plane/fields',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            fieldKey: editingFieldDef.fieldKey,
            labelEn: editDefLabel.trim() || editingFieldDef.labelEn,
            labelAr: editingFieldDef.labelAr,
            fieldType: editDefType,
            options: parsedOpts,
            validation: editingFieldDef.validation,
            placeholder: editingFieldDef.placeholder,
            helpText: editingFieldDef.helpText,
            isSensitivePii: editingFieldDef.isSensitivePii,
            isArabicField: editingFieldDef.isArabicField,
            sourceHint: editDefDatasetKey ? `dataset:${editDefDatasetKey}` : editingFieldDef.sourceHint,
            defaultThreeEColumn: editingFieldDef.defaultThreeEColumn,
            isActive: editingFieldDef.isActive,
          }),
        }
      );
      onFieldCatalogCreated(res.field);
      setEditingFieldDef(null);
      onFeedback({
        type: 'success',
        msg: `Updated "${res.field.fieldKey}" (${res.field.fieldType}${parsedOpts.length ? `, ${parsedOpts.length} option(s)` : ''}).`,
      });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSavingDef(false);
    }
  }

  // ---------------------------- Tab 2: Rules -----------------------------
  function addRule() {
    const label = newRuleName.trim();
    if (!label) return;
    const ruleKey = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const rule: NbiCategoryRule = {
      id: `cr-tmp-${Date.now().toString(36)}`,
      categoryVersionId: draft.id,
      ruleKey: `${ruleKey}_${Date.now().toString(36).slice(-3)}`,
      name: label,
      description: 'Admin-configured declarative rule.',
      ruleType: newRuleType,
      priority: (draft.rules.length + 1) * 10,
      conditions:
        newRuleType === 'field_visibility' || newRuleType === 'field_mandatory'
          ? { all: [{ source: 'form', field: 'client_type', operator: 'eq', value: 'private_company' }] }
          : { all: [{ source: 'form', field: 'urgency_flag', operator: 'is_true' }] },
      actions:
        newRuleType === 'hard_block'
          ? { hardBlock: true, severity: 'blocker', message: 'Blocked by policy rule.' }
          : newRuleType === 'gate_skip'
            ? { skipGates: ['G3'], gateSkipReason: 'Skipped by conditional rule.' }
            : newRuleType === 'edd_trigger'
              ? { triggerEdd: true, requireSofSow: true, highlightGates: ['G3', 'G4'] }
              : { fieldKeys: [], visible: true, mandatory: true },
      isActive: true,
    };
    onDraftChange((prev) => ({ ...prev, rules: [...prev.rules, rule] }));
    setNewRuleName('');
  }

  function updateRule(id: string, patch: Partial<NbiCategoryRule>) {
    onDraftChange((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  }

  function toggleRuleTargetField(rule: NbiCategoryRule, fieldKey: string) {
    const existing = rule.actions.fieldKeys ?? [];
    const next = existing.includes(fieldKey)
      ? existing.filter((k) => k !== fieldKey)
      : [...existing, fieldKey];
    updateRule(rule.id, {
      actions: {
        ...rule.actions,
        fieldKeys: next,
      },
    });
  }

  function addClientTypePreset(preset: 'show_individual' | 'hide_org_for_individual' | 'show_org' | 'hide_ind_for_org' | 'high_risk_edd') {
    const ts = Date.now().toString(36).slice(-4);
    const indKeys = orderedFields.map((f) => f.fieldKey).filter(looksLikeIndividualField);
    const orgKeys = orderedFields.map((f) => f.fieldKey).filter(looksLikeOrganizationField);

    let rule: NbiCategoryRule;
    if (preset === 'show_individual') {
      rule = {
        id: `cr-tmp-${ts}-si`,
        categoryVersionId: draft.id,
        ruleKey: `client_type_individual_show_${ts}`,
        name: 'Individual client -> Show person / KYC fields',
        description: 'Shows and requires individual-specific fields when Client Type is Individual.',
        ruleType: 'field_visibility',
        priority: 10,
        conditions: { all: [{ source: 'form', field: 'client_type', operator: 'eq', value: 'individual' }] },
        actions: { fieldKeys: indKeys, visible: true, mandatory: true },
        isActive: true,
      };
    } else if (preset === 'hide_org_for_individual') {
      rule = {
        id: `cr-tmp-${ts}-ho`,
        categoryVersionId: draft.id,
        ruleKey: `client_type_individual_hide_org_${ts}`,
        name: 'Individual client -> Hide organization fields',
        description: 'Hides company/entity fields when Client Type is Individual.',
        ruleType: 'field_visibility',
        priority: 15,
        conditions: { all: [{ source: 'form', field: 'client_type', operator: 'eq', value: 'individual' }] },
        actions: { fieldKeys: orgKeys, visible: false, mandatory: false },
        isActive: true,
      };
    } else if (preset === 'show_org') {
      rule = {
        id: `cr-tmp-${ts}-so`,
        categoryVersionId: draft.id,
        ruleKey: `client_type_org_show_${ts}`,
        name: 'Organization client -> Show entity / licence fields',
        description: 'Shows organization fields when Client Type is Private Company, Listed, Trust, or Government.',
        ruleType: 'field_visibility',
        priority: 20,
        conditions: {
          all: [
            {
              source: 'form',
              field: 'client_type',
              operator: 'in',
              value: ['private_company', 'listed', 'trust_foundation_layered', 'government'],
            },
          ],
        },
        actions: { fieldKeys: orgKeys, visible: true, mandatory: true },
        isActive: true,
      };
    } else if (preset === 'hide_ind_for_org') {
      rule = {
        id: `cr-tmp-${ts}-hi`,
        categoryVersionId: draft.id,
        ruleKey: `client_type_org_hide_ind_${ts}`,
        name: 'Organization client -> Hide individual fields',
        description: 'Hides person-only fields when Client Type is an organization.',
        ruleType: 'field_visibility',
        priority: 25,
        conditions: {
          all: [
            {
              source: 'form',
              field: 'client_type',
              operator: 'in',
              value: ['private_company', 'listed', 'trust_foundation_layered', 'government'],
            },
          ],
        },
        actions: { fieldKeys: indKeys, visible: false, mandatory: false },
        isActive: true,
      };
    } else {
      rule = {
        id: `cr-tmp-${ts}-edd`,
        categoryVersionId: draft.id,
        ruleKey: `high_risk_edd_${ts}`,
        name: 'High risk -> Trigger EDD & SoF/SoW',
        description: 'Triggers Enhanced Due Diligence and Source of Funds/Wealth when 3E risk band is High.',
        ruleType: 'edd_trigger',
        priority: 30,
        conditions: { all: [{ source: 'threeE', field: 'riskBand', operator: 'eq', value: 'High' }] },
        actions: { triggerEdd: true, requireSofSow: true, highlightGates: ['G3', 'G4'] },
        isActive: true,
      };
    }
    onDraftChange((prev) => ({ ...prev, rules: [...prev.rules, rule] }));
    onFeedback({
      type: 'success',
      msg: `Added template rule "${rule.name}". Check/adjust the target fields below, then click Save Draft.`,
    });
  }

  // ---------------------------- Tab 3: Gates -----------------------------
  function updateGate(gateId: GateId, patch: Partial<NbiCategoryGateConfig>) {
    onDraftChange((prev) => ({
      ...prev,
      gates: prev.gates.map((g) => (g.gateId === gateId ? { ...g, ...patch } : g)),
    }));
  }

  // ---------------------------- Tab 4: Approvals -------------------------
  function updateApproval(id: string, patch: Partial<NbiCategoryApprovalConfig>) {
    onDraftChange((prev) => ({
      ...prev,
      approvals: prev.approvals.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));
  }

  function addApprovalStage() {
    const idx = draft.approvals.length + 1;
    onDraftChange((prev) => ({
      ...prev,
      approvals: [
        ...prev.approvals,
        {
          id: `ca-tmp-${Date.now().toString(36)}`,
          categoryVersionId: prev.id,
          stageCode: `STAGE_${idx}`,
          label: `Approval Stage ${idx}`,
          approverRole: 'general_counsel',
          riskBandFilter: [],
          minApprovals: 1,
          disallowSelfApproval: true,
          requireReason: true,
          isActive: true,
          displayOrder: idx * 10,
        },
      ],
    }));
  }

  // ---------------------------- Tab 5: Mappings --------------------------
  async function handleSyncColumns() {
    setSyncingCols(true);
    onFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; syncedCount: number; columns: ExternalSystemColumn[] }>(
        '/api/nbi-control-plane/external-columns/sync',
        userId,
        { method: 'POST' }
      );
      onExternalColumnsSynced(res.columns);
      onFeedback({
        type: 'success',
        msg: `Synced ${res.syncedCount} external column definition(s) from Elite 3E and connected systems.`,
      });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSyncingCols(false);
    }
  }

  function addMapping() {
    const fk = mapFieldKey || draft.fields[0]?.fieldKey;
    if (!fk || !mapObject.trim() || !mapColumn.trim()) {
      onFeedback({ type: 'error', msg: 'Select an intake field, target object, and target column.' });
      return;
    }
    const colMeta = externalColumns.find(
      (c) => c.systemName === mapSystem && c.objectName === mapObject && c.columnName === mapColumn
    );
    const mapping: NbiCategoryMapping = {
      id: `cm-tmp-${Date.now().toString(36)}`,
      categoryVersionId: draft.id,
      fieldKey: fk,
      systemName: mapSystem,
      objectName: mapObject.trim(),
      columnName: mapColumn.trim(),
      direction: mapDirection,
      isLocked3eSync: mapSystem === 'elite_3e' && mapDirection === 'inbound_prefill',
      allowProposeUpdate: false,
      isRequiredByTarget: Boolean(colMeta?.isMandatory),
    };
    onDraftChange((prev) => ({ ...prev, mappings: [...prev.mappings, mapping] }));
    setMapColumn('');
  }

  async function handlePreviewPayload() {
    onFeedback(null);
    try {
      const sampleValues: Record<string, unknown> = {};
      for (const f of draft.fields) {
        sampleValues[f.fieldKey] = `<sample:${f.fieldKey}>`;
      }
      const res = await apiRequest<{ ok: boolean; payload: Record<string, unknown> }>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(draft.id)}/preview-payload`,
        userId,
        {
          method: 'POST',
          body: JSON.stringify({ systemName: previewSystem, values: sampleValues }),
        }
      );
      setPreviewPayload(res.payload);
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  // ---------------------------- Tab 6: Permissions -----------------------
  function togglePerm(role: Role, key: keyof Omit<NbiCategoryPermission, 'id' | 'categoryId' | 'role' | 'updatedBy' | 'updatedAt'>) {
    onPermissionsChange(
      permissions.map((p) => (p.role === role ? { ...p, [key]: !p[key] } : p))
    );
  }

  // =======================================================================
  // RENDER
  // =======================================================================

  if (activeTab === 'fields') {
    const wizardSteps = resolveCategoryWizardSteps(draft);
    const wizardStepIndexByKey = new Map(wizardSteps.map((s, i) => [s.stepKey, i]));
    const wizardStepByKey = new Map(wizardSteps.map((s) => [s.stepKey, s]));
    const inScopeFields = orderedFields.filter((fc) => {
      if (showArabicFields) return true;
      return !fieldDefByKey.get(fc.fieldKey)?.isArabicField;
    });

    const stepCounts: Record<string, number> = {};
    const step3SubTabCounts = new Map<string, { title: string; count: number }>();
    for (const fc of inScopeFields) {
      const ws = resolveFieldWizardStep(fc, categoryCode);
      const bucket = wizardStepByKey.has(ws) ? ws : 'step3';
      stepCounts[bucket] = (stepCounts[bucket] ?? 0) + 1;
      if (bucket === 'step3') {
        const key = normalizeSectionTitleKey(fc.sectionTitle || 'General Details');
        const cur = step3SubTabCounts.get(key);
        if (cur) cur.count += 1;
        else step3SubTabCounts.set(key, { title: (fc.sectionTitle || 'General Details').trim(), count: 1 });
      }
    }
    const step3SubTabs = Array.from(step3SubTabCounts.entries());

    const filteredFields = inScopeFields.filter((fc) => {
      const ws = resolveFieldWizardStep(fc, categoryCode);
      if (stepFilter !== 'all' && ws !== stepFilter) return false;
      if (subTabFilter && ws === 'step3') {
        const key = normalizeSectionTitleKey(fc.sectionTitle || 'General Details');
        if (key !== subTabFilter) return false;
      } else if (subTabFilter && stepFilter === 'step3') {
        return false;
      }
      return true;
    });

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          <div className="text-xs text-slate-600 dark:text-slate-300">
            Design which fields appear on the intake flow, reorder them, mark 3E-synced locks, or pull additional columns directly from Elite 3E.
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowManageSteps(true)}
              className="px-3.5 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Manage Steps</span>
            </button>
            <button
              type="button"
              onClick={() => setShowManageSections(true)}
              title="Optional: group Step 3 fields into sub-tabs"
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Manage Sub-Tabs</span>
            </button>
            {onOpen3EBrowser && (
              <button
                type="button"
                disabled={!isEditable}
                title={isEditable ? 'Browse and map Elite 3E columns into this category' : 'Switch to an editable draft version to add 3E field mappings'}
                onClick={onOpen3EBrowser}
                className="px-3.5 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Database className="w-3.5 h-3.5" />
                <span>Browse All 3E Fields</span>
              </button>
            )}
            {onOpenDraftPreview && (
              <button
                type="button"
                onClick={onOpenDraftPreview}
                className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview Draft Form</span>
              </button>
            )}
          </div>
        </div>

        {/* 4-Step Intake Wizard Map */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                New Intake Wizard Step Map
              </h4>
              <p className="text-[11px] text-slate-500">
                Click any step to inspect its fields. Use the <strong>Wizard Tab</strong> dropdown in each row to place custom &amp; 3E fields inside Step 1, 2, 3, or 4.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setStepFilter('all');
                setSubTabFilter(null);
              }}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-md border ${
                stepFilter === 'all' && !subTabFilter
                  ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              All Fields ({orderedFields.length})
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {wizardSteps.map((wsObj, idx) => {
              const active = stepFilter === wsObj.stepKey;
              const count = stepCounts[wsObj.stepKey] ?? 0;
              const subtitle =
                wsObj.stepKey === 'step3' && step3SubTabs.length > 0
                  ? `${step3SubTabs.length} optional sub-tab(s)`
                  : wsObj.subtitle || (wsObj.isCore ? 'Core step' : 'Custom step');
              return (
                <button
                  key={wsObj.stepKey}
                  type="button"
                  onClick={() => {
                    setStepFilter(wsObj.stepKey);
                    setSubTabFilter(null);
                  }}
                  className={`text-left p-2.5 rounded-md border transition-colors ${
                    active
                      ? 'border-[#1E3A5F] bg-sky-50/70 dark:border-sky-500 dark:bg-sky-950/40'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {idx + 1}. {wsObj.title}
                    </span>
                    <span className="text-xs font-mono font-semibold tabular-nums text-[#1E3A5F] dark:text-sky-400">
                      {count}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">{subtitle}</div>
                </button>
              );
            })}
          </div>

          {(stepFilter === 'all' || stepFilter === 'step3') && step3SubTabs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px]">
              <span className="text-slate-500 mr-1">Step 3 sub-tabs:</span>
              <button
                type="button"
                onClick={() => {
                  setStepFilter('step3');
                  setSubTabFilter(null);
                }}
                className={`px-2 py-0.5 rounded border ${
                  stepFilter === 'step3' && !subTabFilter
                    ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                All Step 3 ({stepCounts.step3})
              </button>
              {step3SubTabs.map(([sKey, info]) => (
                <button
                  key={sKey}
                  type="button"
                  onClick={() => {
                    setStepFilter('step3');
                    setSubTabFilter(sKey);
                  }}
                  className={`px-2 py-0.5 rounded border ${
                    subTabFilter === sKey
                      ? 'border-[#1E3A5F] bg-[#1E3A5F] text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {info.title} ({info.count})
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                  {isEditable && <th className="py-2.5 px-2 font-medium text-center w-14">Order</th>}
                  <th className="py-2.5 px-4 font-medium">Field, Label &amp; 3E Mapping</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">Wizard Step</th>
                  <th className="py-2.5 px-3 font-medium">Sub-Tab <span className="text-[10px] font-normal text-slate-400">(Step 3 optional)</span></th>
                  <th className="py-2.5 px-2 font-medium text-center">Visible</th>
                  <th className="py-2.5 px-2 font-medium text-center">Mandatory</th>
                  <th className="py-2.5 px-2 font-medium text-center">3E Synced</th>
                  <th className="py-2.5 px-2 font-medium text-center">Propose Update</th>
                  {isEditable && <th className="py-2.5 px-3 font-medium text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredFields.length === 0 && (
                  <tr>
                    <td colSpan={isEditable ? 9 : 7} className="py-6 px-4 text-center text-xs text-slate-500">
                      No fields mapped to this wizard step yet. Use &ldquo;Browse All 3E Fields&rdquo; or &ldquo;Add Field&rdquo; below to map fields to Step 3.
                    </td>
                  </tr>
                )}
                {filteredFields.map((f) => {
                  const fullIdx = orderedFields.findIndex((row) => row.id === f.id);
                  const def = fieldDefByKey.get(f.fieldKey);
                  const hiddenBySetting = Boolean(def?.isArabicField && !showArabicFields);
                  const mappedCols = mapped3EByFieldKey.get(f.fieldKey) ?? [];
                  const rawWs = resolveFieldWizardStep(f, categoryCode);
                  const ws = wizardStepByKey.has(rawWs) ? rawWs : 'step3';
                  const wsIdx = wizardStepIndexByKey.get(ws) ?? 2;
                  const wsObj = wizardStepByKey.get(ws);
                  const wsMeta =
                    ws === 'step1' || ws === 'step2'
                      ? { label: `${wsIdx + 1}. ${wsObj?.title ?? ws}`, cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' }
                      : ws === 'step4'
                        ? { label: `${wsIdx + 1}. ${wsObj?.title ?? ws}`, cls: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' }
                        : { label: `${wsIdx + 1}. ${wsObj?.title ?? ws}`, cls: 'bg-sky-50 text-[#1E3A5F] dark:bg-sky-950/40 dark:text-sky-300' };
                  return (
                    <tr
                      key={f.id}
                      className={hiddenBySetting ? 'opacity-50' : undefined}
                    >
                      {isEditable && (
                        <td className="py-2.5 px-2 text-center">
                          <div className="inline-flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={fullIdx <= 0}
                              onClick={() => moveField(f.id, -1)}
                              className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-25"
                              aria-label={`Move ${f.fieldKey} up`}
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={fullIdx < 0 || fullIdx >= orderedFields.length - 1}
                              onClick={() => moveField(f.id, 1)}
                              className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-25"
                              aria-label={`Move ${f.fieldKey} down`}
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                      )}
                      <td className="py-2.5 px-4 space-y-1">
                        {isEditable ? (
                          <input
                            type="text"
                            value={f.overrideLabelEn ?? def?.labelEn ?? f.fieldKey}
                            onChange={(e) => updateFieldRow(f.id, { overrideLabelEn: e.target.value })}
                            className="w-full max-w-xs px-1.5 py-0.5 font-medium text-slate-900 dark:text-slate-100 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-[#1E3A5F] focus:bg-white dark:focus:bg-slate-950 rounded focus:outline-none"
                          />
                        ) : (
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {f.overrideLabelEn || def?.labelEn || f.fieldKey}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono">
                          <span>{f.fieldKey}</span>
                          <span aria-hidden="true">·</span>
                          <span>{def?.fieldType ?? 'text'}</span>
                          {def?.options && def.options.length > 0 && (
                            <span className="font-sans text-[10px] text-emerald-700 dark:text-emerald-400">
                              {def.options.length} opts
                            </span>
                          )}
                          {def?.sourceHint?.startsWith('dataset:') && (
                            <span className="font-sans text-[10px] text-indigo-700 dark:text-indigo-400">
                              3E/API set
                            </span>
                          )}
                          {isEditable && def && (
                            <button
                              type="button"
                              onClick={() => openEditFieldDefModal(def)}
                              title="Edit field type, 3E dataset source, or dropdown options"
                              className="inline-flex items-center gap-0.5 font-sans text-[10px] text-[#1E3A5F] dark:text-sky-400 hover:underline"
                            >
                              <Pencil className="w-2.5 h-2.5" />
                              <span>Edit options</span>
                            </button>
                          )}
                          {def?.isSensitivePii && (
                            <span className="font-sans text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              PII
                            </span>
                          )}
                          {def?.isArabicField && (
                            <span className="font-sans text-[10px] text-slate-500">
                              Arabic
                            </span>
                          )}
                          {mappedCols.length > 0 && (
                            <span className="font-mono text-[10px] text-sky-700 dark:text-sky-400">
                              3E: {mappedCols.join(', ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {isEditable ? (
                          <select
                            aria-label={`Wizard tab for ${f.fieldKey}`}
                            value={ws}
                            onChange={(e) =>
                              updateFieldRow(f.id, {
                                wizardStep: e.target.value as NbiWizardStep,
                              })
                            }
                            className={`px-2 py-1 rounded text-[11px] font-medium border border-slate-200 dark:border-slate-700 ${wsMeta.cls}`}
                          >
                            {wizardSteps.map((s, i) => (
                              <option key={s.stepKey} value={s.stepKey}>
                                {i + 1}. {s.title}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${wsMeta.cls}`}
                          >
                            {wsMeta.label}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="text"
                          list="nbi-cp-section-suggestions"
                          disabled={!isEditable}
                          value={f.sectionTitle}
                          onChange={(e) =>
                            updateFieldRow(f.id, {
                              sectionTitle: e.target.value,
                              sectionKey: resolveSectionKeyForTitle(
                                draft.fields.filter((x) => x.id !== f.id),
                                e.target.value
                              ),
                            })
                          }
                          className="w-44 px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-70"
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={f.isVisible}
                          onChange={() => updateFieldRow(f.id, { isVisible: !f.isVisible })}
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={f.isMandatory}
                          onChange={() => updateFieldRow(f.id, { isMandatory: !f.isMandatory })}
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={f.isReadonlySynced}
                          onChange={() => updateFieldRow(f.id, { isReadonlySynced: !f.isReadonlySynced })}
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={f.allowProposeUpdate}
                          onChange={() => updateFieldRow(f.id, { allowProposeUpdate: !f.allowProposeUpdate })}
                        />
                      </td>
                      {isEditable && (
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onDraftChange((prev) => ({
                                ...prev,
                                fields: prev.fields.filter((row) => row.id !== f.id),
                              }))
                            }
                            className="p-1 text-slate-400 hover:text-red-600"
                            aria-label={`Remove ${f.fieldKey}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <datalist id="nbi-cp-section-suggestions">
              {Array.from(
                new Set([
                  ...draft.fields.map((f) => (f.sectionTitle || '').trim()).filter(Boolean),
                  ...customSectionTitles,
                  'Client Identity',
                  'Individual / KYC Details',
                  'Organization / Entity Details',
                  'Matter Scope & Engagement',
                  'Addresses & Billing',
                  'Financials & Trust',
                  'Governance & Risk',
                ])
              ).map((title) => (
                <option key={title} value={title} />
              ))}
            </datalist>
          </div>
        </div>

        {isEditable && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Add Field from Master Catalog
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Reusable Field</span>
                  <select
                    value={pickFieldKey}
                    onChange={(e) => setPickFieldKey(e.target.value)}
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  >
                    <option value="">Select reusable field...</option>
                    {availableFieldsToAdd.map((d) => (
                      <option key={d.id} value={d.fieldKey}>
                        {d.labelEn} ({d.fieldKey})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Target Section</span>
                  <input
                    type="text"
                    list="nbi-cp-section-suggestions"
                    value={pickSectionTitle}
                    onChange={(e) => setPickSectionTitle(e.target.value)}
                    placeholder="e.g. Identity & Licences"
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </label>
              </div>
              <button
                type="button"
                disabled={!pickFieldKey || availableFieldsToAdd.length === 0}
                onClick={addExistingField}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add to Draft</span>
              </button>
            </div>

            <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Register New Master Field
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Field Label</span>
                  <input
                    type="text"
                    value={newFieldLabel}
                    onChange={(e) => setNewFieldLabel(e.target.value)}
                    placeholder="e.g. ID Expiry Date"
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Field Key (snake_case)</span>
                  <input
                    type="text"
                    value={newFieldKey}
                    onChange={(e) => setNewFieldKey(e.target.value)}
                    placeholder="e.g. id_expiry_date"
                    className="w-full px-2.5 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Field Type</span>
                  <select
                    value={newFieldType}
                    onChange={(e) => setNewFieldType(e.target.value as NbiFieldType)}
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                  >
                    {ALL_FIELD_TYPES.map((ft) => (
                      <option key={ft} value={ft}>
                        {FIELD_TYPE_LABELS[ft] ?? ft}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(newFieldType === 'select' ||
                newFieldType === 'multiselect' ||
                newFieldType === 'partner_picker' ||
                newFieldType === 'timekeeper_picker' ||
                newFieldType === 'office_picker' ||
                newFieldType === 'practice_picker' ||
                newFieldType === 'country_picker' ||
                newFieldType === 'party_picker') && (
                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Dropdown Dataset Source (3E / API or Custom)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={newFieldDatasetKey}
                        onChange={(e) => setNewFieldDatasetKey(e.target.value)}
                        className="px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                      >
                        <option value="">Custom list (type below)</option>
                        {datasets.map((ds) => (
                          <option key={ds.key} value={ds.key}>
                            {ds.label} ({ds.count})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!newFieldDatasetKey || loadingDataset}
                        onClick={() => void loadDatasetInto(newFieldDatasetKey, 'new')}
                        className="px-2.5 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-40 whitespace-nowrap"
                      >
                        {loadingDataset ? 'Loading...' : 'Load Options'}
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={newFieldOptionsText}
                    onChange={(e) => setNewFieldOptionsText(e.target.value)}
                    placeholder={'One option per line or comma-separated\ne.g. DIFC: DIFC (DFSA)\nADGM: ADGM (FSRA)'}
                    className="w-full px-2.5 py-1.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                  />
                  <div className="text-[10px] text-slate-500">
                    Tip: Built-in 3E pickers (<span className="font-mono">partner_picker</span>, <span className="font-mono">timekeeper_picker</span>, <span className="font-mono">office_picker</span>, <span className="font-mono">practice_picker</span>, <span className="font-mono">country_picker</span>) always pull live synced records in Preview and New Request.
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={newFieldPii} onChange={(e) => setNewFieldPii(e.target.checked)} />
                    <span>Sensitive PII</span>
                  </label>
                </div>
                <button
                  type="button"
                  onClick={handleCreateMasterField}
                  className="px-3.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Save to Catalog
                </button>
              </div>
            </div>
          </div>
        )}

        {editingFieldDef && (
          <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
            <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Edit Dropdown &amp; Dataset Source
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500">{editingFieldDef.fieldKey}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingFieldDef(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">English label</span>
                  <input
                    type="text"
                    value={editDefLabel}
                    onChange={(e) => setEditDefLabel(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Field type</span>
                  <select
                    value={editDefType}
                    onChange={(e) => setEditDefType(e.target.value as NbiFieldType)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                  >
                    {ALL_FIELD_TYPES.map((ft) => (
                      <option key={ft} value={ft}>
                        {FIELD_TYPE_LABELS[ft] ?? ft}
                      </option>
                    ))}
                  </select>
                </label>

                {(editDefType === 'select' ||
                  editDefType === 'multiselect' ||
                  editDefType === 'partner_picker' ||
                  editDefType === 'timekeeper_picker' ||
                  editDefType === 'office_picker' ||
                  editDefType === 'practice_picker' ||
                  editDefType === 'country_picker' ||
                  editDefType === 'party_picker') && (
                  <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-700 dark:text-slate-300">Pull from 3E / API dataset</span>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={editDefDatasetKey}
                          onChange={(e) => setEditDefDatasetKey(e.target.value)}
                          className="px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                        >
                          <option value="">Custom list</option>
                          {datasets.map((ds) => (
                            <option key={ds.key} value={ds.key}>
                              {ds.label} ({ds.count})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!editDefDatasetKey || loadingDataset}
                          onClick={() => void loadDatasetInto(editDefDatasetKey, 'edit')}
                          className="px-2.5 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] disabled:opacity-40 whitespace-nowrap"
                        >
                          {loadingDataset ? 'Loading...' : 'Sync Options'}
                        </button>
                      </div>
                    </div>
                    <textarea
                      rows={5}
                      value={editDefOptionsText}
                      onChange={(e) => setEditDefOptionsText(e.target.value)}
                      placeholder={'One option per line (optional value: Label format)\ne.g. DIFC: DIFC (DFSA)\nADGM: ADGM (FSRA)'}
                      className="w-full px-2.5 py-1.5 text-[11px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingFieldDef(null)}
                  className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingDef}
                  onClick={() => void handleSaveEditedFieldDef()}
                  className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50"
                >
                  {savingDef ? 'Saving...' : 'Save Field'}
                </button>
              </div>
            </div>
          </div>
        )}

        {showManageSteps && (
          <ManageStepsModal
            categoryCode={categoryCode}
            steps={wizardSteps}
            fields={draft.fields}
            fieldDefinitions={fieldDefinitions}
            isEditable={isEditable}
            onSaveSteps={(nextSteps, nextFields) => {
              onDraftChange((prev) => ({
                ...prev,
                wizardSteps: nextSteps,
                fields: nextFields,
              }));
              setStepFilter('all');
              setSubTabFilter(null);
              onFeedback({
                type: 'success',
                msg: 'Updated wizard steps. Remember to Save Draft and Publish to apply changes live.',
              });
            }}
            onClose={() => setShowManageSteps(false)}
          />
        )}

        {showManageSections && (
          <ManageSectionsModal
            draft={draft}
            fieldDefinitions={fieldDefinitions}
            isEditable={isEditable}
            showArabicFields={showArabicFields}
            extraSections={customSectionTitles}
            onAddExtraSection={(title) =>
              setCustomSectionTitles((prev) =>
                prev.some((t) => normalizeSectionTitleKey(t) === normalizeSectionTitleKey(title))
                  ? prev
                  : [...prev, title]
              )
            }
            onDraftChange={onDraftChange}
            onFeedback={onFeedback}
            onClose={() => setShowManageSections(false)}
          />
        )}
      </div>
    );
  }

  if (activeTab === 'rules') {
    const visibleRuleFields = orderedFields.filter(
      (f) => showArabicFields || !fieldDefByKey.get(f.fieldKey)?.isArabicField
    );
    const standardFormFields = STANDARD_CONDITION_FIELDS.filter((c) => c.source === 'form');
    const standardThreeEFields = STANDARD_CONDITION_FIELDS.filter((c) => c.source === 'threeE');
    const standardContextFields = STANDARD_CONDITION_FIELDS.filter((c) => c.source === 'context');
    const extraDraftFormFields = visibleRuleFields
      .filter((f) => !STANDARD_CONDITION_FIELDS.some((c) => c.key === f.fieldKey))
      .map((f) => ({
        key: f.fieldKey,
        label: `${f.overrideLabelEn || fieldDefByKey.get(f.fieldKey)?.labelEn || f.fieldKey} (${f.fieldKey})`,
        source: 'form' as const,
      }));
    const allConditionFieldMeta = [
      ...STANDARD_CONDITION_FIELDS,
      ...extraDraftFormFields,
    ];
    const getFieldValueOptions = (fieldKey: string): Array<{ value: string; label: string }> => {
      const preset = VALUE_SUGGESTIONS[fieldKey] ?? [];
      const fromDef = fieldDefByKey.get(fieldKey)?.options ?? [];
      if (preset.length === 0) return fromDef;
      if (fromDef.length === 0) return preset;
      const seen = new Set(preset.map((o) => o.value));
      return [...preset, ...fromDef.filter((o) => !seen.has(o.value))];
    };
    const isFieldBoolean = (fieldKey: string): boolean => {
      const def = fieldDefByKey.get(fieldKey);
      return (
        BOOLEAN_CONDITION_FIELDS.has(fieldKey) ||
        def?.fieldType === 'checkbox' ||
        def?.fieldType === 'toggle'
      );
    };
    const formatLeafSummary = (leaf: NbiRuleLeafCondition): string => {
      if (['is_true', 'is_false', 'exists', 'not_exists'].includes(leaf.operator)) {
        return `${leaf.field} ${leaf.operator}`;
      }
      if (Array.isArray(leaf.value)) {
        return `${leaf.field} ${leaf.operator} [${leaf.value.join(', ')}]`;
      }
      return `${leaf.field} ${leaf.operator} "${String(leaf.value ?? '')}"`;
    };

    return (
      <div className="space-y-4">
        {/* Rule Quick-Start Templates */}
        <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
                <span>Conditional Field &amp; Workflow Rules</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                To show different fields for <strong>Individual</strong> vs <strong>Organization</strong>, set the default fields in Data Structure, then add Show/Hide rules below and pick target fields directly.
              </p>
            </div>
            {onOpenDraftPreview && (
              <button
                type="button"
                onClick={onOpenDraftPreview}
                className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Test Rules in Draft Preview</span>
              </button>
            )}
          </div>

          {isEditable && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
              <span className="text-slate-500 font-medium">Quick templates:</span>
              <button
                type="button"
                onClick={() => addClientTypePreset('show_individual')}
                className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                + Individual: Show Person Fields
              </button>
              <button
                type="button"
                onClick={() => addClientTypePreset('hide_org_for_individual')}
                className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                + Individual: Hide Org Fields
              </button>
              <button
                type="button"
                onClick={() => addClientTypePreset('show_org')}
                className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                + Organization: Show Entity Fields
              </button>
              <button
                type="button"
                onClick={() => addClientTypePreset('hide_ind_for_org')}
                className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                + Organization: Hide Person Fields
              </button>
              <button
                type="button"
                onClick={() => addClientTypePreset('high_risk_edd')}
                className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                + High Risk: Trigger EDD
              </button>
            </div>
          )}
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {draft.rules.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No conditional rules configured on this version yet. Click a quick template above or add a custom rule below.
            </div>
          ) : (
            draft.rules.map((rule) => {
              const hasAllArr = Array.isArray(rule.conditions.all) && rule.conditions.all.length > 0;
              const hasAnyArr = Array.isArray(rule.conditions.any) && rule.conditions.any.length > 0;
              const condGroupKey: 'all' | 'any' = hasAllArr ? 'all' : hasAnyArr ? 'any' : 'all';
              const condList: Array<NbiRuleLeafCondition | NbiRuleConditionGroup> = hasAllArr
                ? rule.conditions.all!
                : hasAnyArr
                  ? rule.conditions.any!
                  : [];
              const otherGroupKey: 'all' | 'any' = condGroupKey === 'all' ? 'any' : 'all';
              const otherGroupItems = rule.conditions[otherGroupKey];

              const setCondList = (
                nextList: Array<NbiRuleLeafCondition | NbiRuleConditionGroup>,
                targetKey: 'all' | 'any' = condGroupKey
              ) => {
                const nextConds: NbiRuleConditionGroup = {};
                if (nextList.length > 0) {
                  nextConds[targetKey] = nextList;
                }
                if (Array.isArray(otherGroupItems) && otherGroupItems.length > 0 && targetKey === condGroupKey) {
                  nextConds[otherGroupKey] = otherGroupItems;
                } else if (Array.isArray(otherGroupItems) && otherGroupItems.length > 0 && targetKey !== condGroupKey) {
                  // Switching combinator merges cleanly while preserving any existing secondary items
                  nextConds[targetKey] = [...nextList, ...otherGroupItems];
                }
                updateRule(rule.id, { conditions: nextConds });
              };

              const updateConditionAt = (idx: number, nextLeaf: NbiRuleLeafCondition) => {
                const updated = condList.map((item, i) => (i === idx ? nextLeaf : item));
                setCondList(updated);
              };

              const removeConditionAt = (idx: number) => {
                setCondList(condList.filter((_, i) => i !== idx));
              };

              const addCondition = () => {
                const usedFields = new Set(
                  condList
                    .filter((item): item is NbiRuleLeafCondition => 'field' in item && 'operator' in item)
                    .map((l) => l.field)
                );
                let newLeaf: NbiRuleLeafCondition;
                if (!usedFields.has('client_type')) {
                  newLeaf = { source: 'form', field: 'client_type', operator: 'eq', value: 'private_company' };
                } else if (!usedFields.has('jurisdiction')) {
                  newLeaf = { source: 'form', field: 'jurisdiction', operator: 'eq', value: 'DIFC' };
                } else if (!usedFields.has('riskBand')) {
                  newLeaf = { source: 'threeE', field: 'riskBand', operator: 'eq', value: 'High' };
                } else if (!usedFields.has('urgency_flag')) {
                  newLeaf = { source: 'form', field: 'urgency_flag', operator: 'is_true' };
                } else {
                  const unused = allConditionFieldMeta.find((c) => !usedFields.has(c.key));
                  const fKey = unused?.key ?? 'client_type';
                  const src = unused?.source ?? 'form';
                  if (isFieldBoolean(fKey)) {
                    newLeaf = { source: src, field: fKey, operator: 'is_true' };
                  } else {
                    const opts = getFieldValueOptions(fKey);
                    newLeaf = { source: src, field: fKey, operator: 'eq', value: opts[0]?.value ?? '' };
                  }
                }
                setCondList([...condList, newLeaf]);
              };

              const targetKeys = rule.actions.fieldKeys ?? [];
              const showFieldAction =
                rule.ruleType === 'field_visibility' ||
                rule.ruleType === 'field_mandatory' ||
                targetKeys.length > 0;

              const visMode =
                rule.actions.visible === true
                  ? 'show'
                  : rule.actions.visible === false
                    ? 'hide'
                    : 'unchanged';
              const reqMode =
                rule.actions.mandatory === true
                  ? 'require'
                  : rule.actions.mandatory === false
                    ? 'optional'
                    : 'unchanged';

              const condSummaryParts = condList.map((node) =>
                'field' in node && 'operator' in node ? formatLeafSummary(node) : '(nested group)'
              );
              const condSummary =
                condSummaryParts.length > 0
                  ? `When ${condSummaryParts.join(condGroupKey === 'all' ? ' AND ' : ' OR ')}`
                  : 'Always applies';

              const actParts: string[] = [];
              if (visMode === 'show' && targetKeys.length > 0) actParts.push(`Show ${targetKeys.length} field(s)`);
              if (visMode === 'hide' && targetKeys.length > 0) actParts.push(`Hide ${targetKeys.length} field(s)`);
              if (reqMode === 'require' && targetKeys.length > 0) actParts.push(`Require ${targetKeys.length} field(s)`);
              if (reqMode === 'optional' && targetKeys.length > 0) actParts.push(`Optional ${targetKeys.length} field(s)`);
              if (rule.actions.skipGates?.length) actParts.push(`Skip ${rule.actions.skipGates.join(', ')}`);
              if (rule.actions.triggerEdd) actParts.push('Trigger EDD');
              if (rule.actions.hardBlock) actParts.push('Hard Block');

              const draftFieldKeySet = new Set(draft.fields.map((f) => f.fieldKey));
              const missingTargetKeys = targetKeys.filter((k) => !draftFieldKeySet.has(k));

              const ruleDiagnostics: Array<{ message: string; fixLabel?: string; onFix?: () => void }> = [];
              condList.forEach((node, idx) => {
                if (!('field' in node && 'operator' in node)) return;
                const leaf = node;
                const leafDef = leaf.field ? fieldDefByKey.get(leaf.field) : undefined;
                const leafOpts = getFieldValueOptions(leaf.field);
                const leafIsBool = isFieldBoolean(leaf.field);
                const prefix = condList.length > 1 ? `Condition ${idx + 1}: ` : '';

                if (
                  (leaf.operator === 'is_true' || leaf.operator === 'is_false') &&
                  !leafIsBool &&
                  (leafOpts.length > 0 ||
                    (leafDef && leafDef.fieldType !== 'checkbox' && leafDef.fieldType !== 'toggle'))
                ) {
                  const suggestedVal =
                    leaf.field === 'client_type'
                      ? 'private_company'
                      : leafOpts[0]?.value ?? '';
                  ruleDiagnostics.push({
                    message: `${prefix}"${leaf.field}" is not a yes/no checkbox, so "${leaf.operator}" will never match.`,
                    fixLabel: suggestedVal ? `Fix: equals ${suggestedVal}` : 'Fix: switch to equals',
                    onFix: () => updateConditionAt(idx, { ...leaf, operator: 'eq', value: suggestedVal }),
                  });
                } else if (
                  ['eq', 'neq', 'in', 'not_in', 'contains'].includes(leaf.operator) &&
                  (Array.isArray(leaf.value)
                    ? leaf.value.length === 0
                    : String(leaf.value ?? '').trim() === '')
                ) {
                  const suggestedVal =
                    leaf.field === 'client_type'
                      ? 'private_company'
                      : leafOpts[0]?.value;
                  ruleDiagnostics.push({
                    message: `${prefix}Comparison value is empty — this condition will not match properly in Preview.`,
                    fixLabel: suggestedVal ? `Set to "${suggestedVal}"` : undefined,
                    onFix: suggestedVal
                      ? () =>
                          updateConditionAt(idx, {
                            ...leaf,
                            value:
                              leaf.operator === 'in' || leaf.operator === 'not_in'
                                ? [suggestedVal]
                                : suggestedVal,
                          })
                      : undefined,
                  });
                }
              });
              if (
                showFieldAction &&
                (visMode === 'show' || visMode === 'hide' || reqMode === 'require') &&
                targetKeys.length === 0
              ) {
                ruleDiagnostics.push({
                  message: 'No target fields selected — pick one or more fields below so this rule takes effect.',
                });
              }
              if (missingTargetKeys.length > 0) {
                ruleDiagnostics.push({
                  message: `Target field(s) not in this draft: ${missingTargetKeys.join(', ')}. Add them in 1. Fields or via Browse & Map 3E Fields so they render in Preview.`,
                });
              }

              return (
                <div key={rule.id} className="p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 flex-1 min-w-[220px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          disabled={!isEditable}
                          value={rule.name}
                          onChange={(e) => updateRule(rule.id, { name: e.target.value })}
                          className="font-semibold text-slate-900 dark:text-slate-100 bg-transparent border-b border-transparent focus:border-slate-300 dark:focus:border-slate-600 focus:outline-none min-w-[260px]"
                        />
                        <span className="text-[11px] text-slate-500 font-mono">
                          {rule.ruleType}
                        </span>
                      </div>
                      <p className="text-[11px] text-sky-800 dark:text-sky-400">
                        {condSummary}
                        {actParts.length > 0 ? ` -> ${actParts.join(' · ')}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                        <span>Priority</span>
                        <input
                          type="number"
                          disabled={!isEditable}
                          value={rule.priority}
                          onChange={(e) => {
                            const parsed = Number(e.target.value);
                            updateRule(rule.id, { priority: Number.isFinite(parsed) ? parsed : 10 });
                          }}
                          className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={rule.isActive}
                          onChange={() => updateRule(rule.id, { isActive: !rule.isActive })}
                        />
                        <span>Active</span>
                      </label>
                      {isEditable && (
                        <button
                          type="button"
                          onClick={() =>
                            onDraftChange((prev) => ({
                              ...prev,
                              rules: prev.rules.filter((r) => r.id !== rule.id),
                            }))
                          }
                          className="p-1 text-slate-400 hover:text-red-600"
                          aria-label={`Remove rule ${rule.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Multi-Condition Builder */}
                  <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-medium text-slate-600 dark:text-slate-400">
                          Conditions
                        </span>
                        {condList.length > 1 && (
                          <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 overflow-hidden">
                            <button
                              type="button"
                              disabled={!isEditable}
                              onClick={() => setCondList(condList, 'all')}
                              className={`px-2 py-0.5 text-[10px] font-medium transition-colors ${
                                condGroupKey === 'all'
                                  ? 'bg-[#1E3A5F] text-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              Match ALL (AND)
                            </button>
                            <button
                              type="button"
                              disabled={!isEditable}
                              onClick={() => setCondList(condList, 'any')}
                              className={`px-2 py-0.5 text-[10px] font-medium border-l border-slate-200 dark:border-slate-700 transition-colors ${
                                condGroupKey === 'any'
                                  ? 'bg-[#1E3A5F] text-white'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              Match ANY (OR)
                            </button>
                          </div>
                        )}
                      </div>
                      {isEditable && (
                        <button
                          type="button"
                          onClick={addCondition}
                          className="px-2 py-1 text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          <span>Add Condition</span>
                        </button>
                      )}
                    </div>

                    {condList.length === 0 ? (
                      <div className="text-[11px] text-slate-500 py-1">
                        No conditions — this rule always applies. Click <strong>+ Add Condition</strong> to restrict when it fires.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {condList.map((node, idx) => {
                          if (!('field' in node && 'operator' in node)) {
                            return (
                              <div
                                key={idx}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-500"
                              >
                                <span>Nested condition group (preserved when you edit).</span>
                                {isEditable && (
                                  <button
                                    type="button"
                                    onClick={() => removeConditionAt(idx)}
                                    className="p-1 text-slate-400 hover:text-red-600"
                                    aria-label="Remove nested condition group"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            );
                          }

                          const leaf = node;
                          const leafOptions = getFieldValueOptions(leaf.field);
                          const isNoValueOp = ['is_true', 'is_false', 'exists', 'not_exists'].includes(leaf.operator);
                          const isListOp = leaf.operator === 'in' || leaf.operator === 'not_in';
                          const isKnownField = allConditionFieldMeta.some((c) => c.key === leaf.field);
                          const currentStrVal = Array.isArray(leaf.value) ? '' : String(leaf.value ?? '');
                          const currentListVals = Array.isArray(leaf.value)
                            ? leaf.value.map((v) => String(v).trim()).filter(Boolean)
                            : typeof leaf.value === 'string'
                              ? leaf.value.split(',').map((v) => v.trim()).filter(Boolean)
                              : [];
                          const hasCustomStrVal =
                            currentStrVal !== '' && !leafOptions.some((vs) => vs.value === currentStrVal);

                          return (
                            <div key={idx} className="space-y-1.5">
                              {idx > 0 && (
                                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 pl-1">
                                  {condGroupKey === 'all' ? 'AND' : 'OR'}
                                </div>
                              )}
                              <div className="grid grid-cols-1 md:grid-cols-[150px_1fr_140px_1fr_auto] gap-2 items-start">
                                <select
                                  disabled={!isEditable}
                                  value={leaf.source}
                                  onChange={(e) => {
                                    const nextSrc = e.target.value as 'form' | 'threeE' | 'context';
                                    updateConditionAt(idx, { ...leaf, source: nextSrc });
                                  }}
                                  className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                                >
                                  <option value="form">Form field</option>
                                  <option value="threeE">Live 3E field</option>
                                  <option value="context">Context</option>
                                </select>

                                <select
                                  disabled={!isEditable}
                                  value={leaf.field}
                                  onChange={(e) => {
                                    const nextField = e.target.value;
                                    const meta = allConditionFieldMeta.find((c) => c.key === nextField);
                                    const nextIsBool = isFieldBoolean(nextField);
                                    const nextOpts = getFieldValueOptions(nextField);
                                    let nextOp: NbiRuleOperator = leaf.operator;
                                    let nextVal: NbiRuleLeafCondition['value'] = leaf.value;

                                    if (nextIsBool) {
                                      if (!['is_true', 'is_false', 'exists', 'not_exists'].includes(leaf.operator)) {
                                        nextOp = 'is_true';
                                      }
                                      nextVal = undefined;
                                    } else {
                                      if (leaf.operator === 'is_true' || leaf.operator === 'is_false') {
                                        nextOp = 'eq';
                                        nextVal =
                                          nextField === 'client_type'
                                            ? 'private_company'
                                            : nextOpts[0]?.value ?? '';
                                      } else if (leaf.operator === 'in' || leaf.operator === 'not_in') {
                                        nextVal =
                                          nextField === 'client_type'
                                            ? ['private_company']
                                            : nextOpts[0]
                                              ? [nextOpts[0].value]
                                              : [];
                                      } else if (
                                        (leaf.operator === 'eq' || leaf.operator === 'neq') &&
                                        nextOpts.length > 0 &&
                                        !nextOpts.some((s) => s.value === String(leaf.value ?? ''))
                                      ) {
                                        nextVal =
                                          nextField === 'client_type'
                                            ? 'private_company'
                                            : nextOpts[0].value;
                                      } else if (nextOpts.length === 0 && Array.isArray(leaf.value)) {
                                        nextVal = '';
                                      }
                                    }

                                    updateConditionAt(idx, {
                                      source: meta?.source ?? leaf.source,
                                      field: nextField,
                                      operator: nextOp,
                                      value: nextVal,
                                    });
                                  }}
                                  className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded min-w-0"
                                >
                                  {!isKnownField && leaf.field && (
                                    <option value={leaf.field}>{leaf.field} (custom)</option>
                                  )}
                                  <optgroup label="Standard Form Fields">
                                    {standardFormFields.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                  {extraDraftFormFields.length > 0 && (
                                    <optgroup label="Draft Category Fields">
                                      {extraDraftFormFields.map((opt) => (
                                        <option key={opt.key} value={opt.key}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  <optgroup label="Live 3E Fields">
                                    {standardThreeEFields.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                  <optgroup label="Context">
                                    {standardContextFields.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                </select>

                                <select
                                  disabled={!isEditable}
                                  value={leaf.operator}
                                  onChange={(e) => {
                                    const nextOp = e.target.value as NbiRuleOperator;
                                    let nextVal = leaf.value;
                                    if (nextOp === 'in' || nextOp === 'not_in') {
                                      if (!Array.isArray(nextVal)) {
                                        const s = String(nextVal ?? '').trim();
                                        nextVal = s ? s.split(',').map((v) => v.trim()).filter(Boolean) : [];
                                      }
                                    } else if (['is_true', 'is_false', 'exists', 'not_exists'].includes(nextOp)) {
                                      nextVal = undefined;
                                    } else if (Array.isArray(nextVal)) {
                                      nextVal = nextVal[0] ?? (leafOptions[0]?.value ?? '');
                                    } else if ((nextVal === undefined || nextVal === '') && (nextOp === 'eq' || nextOp === 'neq') && leafOptions.length > 0) {
                                      nextVal = leaf.field === 'client_type' ? 'private_company' : leafOptions[0].value;
                                    }
                                    updateConditionAt(idx, { ...leaf, operator: nextOp, value: nextVal });
                                  }}
                                  className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                                >
                                  {OPERATORS.map(([op, lbl]) => (
                                    <option key={op} value={op}>{lbl}</option>
                                  ))}
                                </select>

                                {isNoValueOp ? (
                                  <div className="px-2 py-1.5 text-[11px] text-slate-400 italic bg-slate-100/70 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded">
                                    No value needed
                                  </div>
                                ) : isListOp && leafOptions.length > 0 ? (
                                  <div className="flex flex-wrap gap-1 p-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded">
                                    {leafOptions.map((vs) => {
                                      const picked = currentListVals.includes(vs.value);
                                      return (
                                        <button
                                          key={vs.value}
                                          type="button"
                                          disabled={!isEditable}
                                          onClick={() => {
                                            const nextArr = picked
                                              ? currentListVals.filter((v) => v !== vs.value)
                                              : [...currentListVals, vs.value];
                                            updateConditionAt(idx, { ...leaf, value: nextArr });
                                          }}
                                          className={`px-2 py-0.5 rounded text-[10px] border transition-colors ${
                                            picked
                                              ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                                              : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                                          }`}
                                        >
                                          {vs.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : leafOptions.length > 0 && (leaf.operator === 'eq' || leaf.operator === 'neq') ? (
                                  <select
                                    disabled={!isEditable}
                                    value={currentStrVal}
                                    onChange={(e) => updateConditionAt(idx, { ...leaf, value: e.target.value })}
                                    className="px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded min-w-0"
                                  >
                                    <option value="">Choose value...</option>
                                    {hasCustomStrVal && (
                                      <option value={currentStrVal}>{currentStrVal} (custom)</option>
                                    )}
                                    {leafOptions.map((vs) => (
                                      <option key={vs.value} value={vs.value}>{vs.label}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    type="text"
                                    disabled={!isEditable}
                                    value={
                                      leaf.value !== undefined
                                        ? Array.isArray(leaf.value)
                                          ? leaf.value.join(', ')
                                          : String(leaf.value)
                                        : ''
                                    }
                                    placeholder={
                                      isListOp
                                        ? 'Comma-separated values...'
                                        : 'Comparison value...'
                                    }
                                    onChange={(e) => updateConditionAt(idx, { ...leaf, value: e.target.value })}
                                    onBlur={(e) => {
                                      if (isListOp) {
                                        const arr = e.target.value
                                          .split(',')
                                          .map((s) => s.trim())
                                          .filter(Boolean);
                                        updateConditionAt(idx, { ...leaf, value: arr });
                                      }
                                    }}
                                    className="px-2 py-1.5 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded disabled:opacity-50 min-w-0"
                                  />
                                )}

                                {isEditable ? (
                                  <button
                                    type="button"
                                    onClick={() => removeConditionAt(idx)}
                                    className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50 dark:hover:bg-red-950/30"
                                    title="Remove condition"
                                    aria-label={`Remove condition ${idx + 1}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ) : (
                                  <span />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {ruleDiagnostics.length > 0 && (
                    <div className="space-y-1.5">
                      {ruleDiagnostics.map((diag, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-300"
                        >
                          <span className="flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{diag.message}</span>
                          </span>
                          {isEditable && diag.fixLabel && diag.onFix && (
                            <button
                              type="button"
                              onClick={diag.onFix}
                              className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 font-medium shrink-0"
                            >
                              {diag.fixLabel}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Target Fields & Visibility / Mandatory Actions */}
                  {showFieldAction && (
                    <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[10px] font-medium text-slate-500">Field Visibility Action</span>
                          <select
                            disabled={!isEditable}
                            value={visMode}
                            onChange={(e) => {
                              const mode = e.target.value;
                              updateRule(rule.id, {
                                actions: {
                                  ...rule.actions,
                                  visible: mode === 'show' ? true : mode === 'hide' ? false : undefined,
                                },
                              });
                            }}
                            className="w-full px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                          >
                            <option value="unchanged">No visibility change</option>
                            <option value="show">SHOW only when matched</option>
                            <option value="hide">HIDE when matched</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[10px] font-medium text-slate-500">Mandatory Action</span>
                          <select
                            disabled={!isEditable}
                            value={reqMode}
                            onChange={(e) => {
                              const mode = e.target.value;
                              updateRule(rule.id, {
                                actions: {
                                  ...rule.actions,
                                  mandatory: mode === 'require' ? true : mode === 'optional' ? false : undefined,
                                },
                              });
                            }}
                            className="w-full px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                          >
                            <option value="unchanged">No mandatory change</option>
                            <option value="require">Make MANDATORY</option>
                            <option value="optional">Make OPTIONAL</option>
                          </select>
                        </label>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[10px] font-medium text-slate-500">
                          Target Fields ({targetKeys.length} selected)
                        </div>
                        {orderedFields.length === 0 ? (
                          <div className="text-[11px] text-slate-400">
                            Add fields in the Data Structure tab first, then select them here.
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-1">
                            {visibleRuleFields.map((f) => {
                              const selected = targetKeys.includes(f.fieldKey);
                              const lbl = f.overrideLabelEn || fieldDefByKey.get(f.fieldKey)?.labelEn || f.fieldKey;
                              return (
                                <button
                                  key={f.id}
                                  type="button"
                                  disabled={!isEditable}
                                  onClick={() => toggleRuleTargetField(rule, f.fieldKey)}
                                  className={`px-2 py-1 rounded text-[11px] border transition-colors ${
                                    selected
                                      ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                                  }`}
                                >
                                  {lbl}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Action Summary & Editable Message */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={rule.actions.message ?? ''}
                      placeholder="User-facing rule message / warning..."
                      onChange={(e) =>
                        updateRule(rule.id, {
                          actions: { ...rule.actions, message: e.target.value },
                        })
                      }
                      className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={(rule.actions.skipGates ?? []).join(', ')}
                      placeholder="Skip gates (e.g. G3, G6)"
                      onChange={(e) =>
                        updateRule(rule.id, {
                          actions: {
                            ...rule.actions,
                            skipGates: e.target.value
                              .split(',')
                              .map((s) => s.trim().toUpperCase())
                              .filter((s): s is GateId => ALL_GATE_IDS.includes(s as GateId)),
                          },
                        })
                      }
                      className="px-2.5 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>

        {isEditable && (
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={newRuleName}
              onChange={(e) => setNewRuleName(e.target.value)}
              placeholder="New conditional rule name..."
              className="flex-1 min-w-[220px] px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            />
            <select
              value={newRuleType}
              onChange={(e) => setNewRuleType(e.target.value as NbiRuleType)}
              className="px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              {RULE_TYPES.map(([val, lbl]) => (
                <option key={val} value={val}>{lbl}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={!newRuleName.trim()}
              onClick={addRule}
              className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Rule</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  if (activeTab === 'gates') {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                <th className="py-2.5 px-4 font-medium">Gate</th>
                <th className="py-2.5 px-2 font-medium text-center">Enabled</th>
                <th className="py-2.5 px-2 font-medium text-center">Skippable</th>
                <th className="py-2.5 px-3 font-medium">Owner Role</th>
                <th className="py-2.5 px-2 font-medium text-right">Default (h)</th>
                <th className="py-2.5 px-2 font-medium text-right">High Risk (h)</th>
                <th className="py-2.5 px-2 font-medium text-right">Urgent (h)</th>
                <th className="py-2.5 px-4 font-medium">Exit Condition</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {draft.gates.map((g) => (
                <tr key={g.gateId} className={!g.isEnabled ? 'opacity-55' : undefined}>
                  <td className="py-2.5 px-4 font-mono font-semibold whitespace-nowrap">
                    {g.gateId} · {g.name}
                  </td>
                  <td className="py-2.5 px-2 text-center">
                    <input
                      type="checkbox"
                      disabled={!isEditable}
                      checked={g.isEnabled}
                      onChange={() => updateGate(g.gateId, { isEnabled: !g.isEnabled })}
                    />
                  </td>
                  <td className="py-2.5 px-2 text-center">
                    <input
                      type="checkbox"
                      disabled={!isEditable}
                      checked={g.isSkippable}
                      onChange={() => updateGate(g.gateId, { isSkippable: !g.isSkippable })}
                    />
                  </td>
                  <td className="py-2.5 px-3">
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={g.ownerRole}
                      onChange={(e) => updateGate(g.gateId, { ownerRole: e.target.value })}
                      className="w-40 px-2 py-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2.5 px-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!isEditable}
                      value={g.defaultHours}
                      onChange={(e) => updateGate(g.gateId, { defaultHours: Math.max(1, Number(e.target.value) || 1) })}
                      className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2.5 px-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!isEditable}
                      value={g.highRiskHours}
                      onChange={(e) => updateGate(g.gateId, { highRiskHours: Math.max(1, Number(e.target.value) || 1) })}
                      className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2.5 px-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!isEditable}
                      value={g.urgentHours}
                      onChange={(e) => updateGate(g.gateId, { urgentHours: Math.max(1, Number(e.target.value) || 1) })}
                      className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2.5 px-4 text-slate-500 max-w-sm">
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={g.exitCondition}
                      onChange={(e) => updateGate(g.gateId, { exitCondition: e.target.value })}
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (activeTab === 'approvals') {
    return (
      <div className="space-y-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Stage Code & Label</th>
                  <th className="py-2.5 px-3 font-medium">Approver Role</th>
                  <th className="py-2.5 px-3 font-medium">Risk Bands</th>
                  <th className="py-2.5 px-2 font-medium text-right">Min</th>
                  <th className="py-2.5 px-2 font-medium text-center">No Self-Approval</th>
                  <th className="py-2.5 px-2 font-medium text-center">Reason Req.</th>
                  <th className="py-2.5 px-2 font-medium text-center">Active</th>
                  {isEditable && <th className="py-2.5 px-3 text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {draft.approvals.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 space-y-1">
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={a.label}
                        onChange={(e) => updateApproval(a.id, { label: e.target.value })}
                        className="w-52 px-2 py-1 font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                      />
                      <div className="font-mono text-[11px] text-slate-400">{a.stageCode}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        disabled={!isEditable}
                        value={a.approverRole}
                        onChange={(e) => updateApproval(a.id, { approverRole: e.target.value as Role })}
                        className="px-2 py-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                      >
                        {Object.entries(ROLE_DISPLAY_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        {ALL_RISK_BANDS.map((band) => {
                          const checked = a.riskBandFilter.includes(band);
                          return (
                            <label key={band} className="flex items-center gap-1 text-[11px]">
                              <input
                                type="checkbox"
                                disabled={!isEditable}
                                checked={checked}
                                onChange={() => {
                                  const next = checked
                                    ? a.riskBandFilter.filter((b) => b !== band)
                                    : [...a.riskBandFilter, band];
                                  updateApproval(a.id, { riskBandFilter: next });
                                }}
                              />
                              <span>{band}</span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {a.riskBandFilter.length === 0 ? 'Applies to all risk bands' : `Only ${a.riskBandFilter.join(', ')}`}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      <input
                        type="number"
                        min={1}
                        max={5}
                        disabled={!isEditable}
                        value={a.minApprovals}
                        onChange={(e) => updateApproval(a.id, { minApprovals: Math.max(1, Number(e.target.value) || 1) })}
                        className="w-12 px-1.5 py-1 text-right font-mono tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                      />
                    </td>
                    <td className="py-2.5 px-2 text-center">
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={a.disallowSelfApproval}
                        onChange={() => updateApproval(a.id, { disallowSelfApproval: !a.disallowSelfApproval })}
                      />
                    </td>
                    <td className="py-2.5 px-2 text-center">
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={a.requireReason}
                        onChange={() => updateApproval(a.id, { requireReason: !a.requireReason })}
                      />
                    </td>
                    <td className="py-2.5 px-2 text-center">
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={a.isActive}
                        onChange={() => updateApproval(a.id, { isActive: !a.isActive })}
                      />
                    </td>
                    {isEditable && (
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            onDraftChange((prev) => ({
                              ...prev,
                              approvals: prev.approvals.filter((row) => row.id !== a.id),
                            }))
                          }
                          className="p-1 text-slate-400 hover:text-red-600"
                          aria-label={`Remove stage ${a.stageCode}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {isEditable && (
          <button
            type="button"
            onClick={addApprovalStage}
            className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Approval Stage</span>
          </button>
        )}
      </div>
    );
  }

  if (activeTab === 'mappings') {
    const mappedOutboundSet = new Set(
      draft.mappings
        .filter((m) => m.direction === 'outbound_write' || m.direction === 'bidirectional')
        .map((m) => `${m.systemName}:${m.objectName}:${m.columnName}`.toLowerCase())
    );
    const liveUnmappedRequired = unmappedRequired.filter(
      (c) =>
        c.systemName !== 'imanage' &&
        !mappedOutboundSet.has(`${c.systemName}:${c.objectName}:${c.columnName}`.toLowerCase())
    );

    const FALLBACK_FIELD_BY_TARGET: Record<string, string> = {
      'bridger:entitysearch:entitytype': 'client_type',
      'elite_3e:clients:office': 'office',
      'elite_3e:matters:description': 'scope_summary',
      'elite_3e:organizations:displayname': 'client_name_en',
      'elite_3e:persons:displayname': 'client_name_en',
    };

    function autoMapRequiredColumns() {
      const existingFieldKeys = new Set(draft.fields.map((f) => f.fieldKey));
      const allDefKeys = new Set(fieldDefinitions.map((f) => f.fieldKey));
      const added: NbiCategoryMapping[] = [];
      const skipped: string[] = [];

      for (const col of liveUnmappedRequired) {
        const targetKey = `${col.systemName}:${col.objectName}:${col.columnName}`.toLowerCase();
        const candidate = col.mappedHint || FALLBACK_FIELD_BY_TARGET[targetKey] || '';
        const chosenField =
          candidate && (existingFieldKeys.has(candidate) || allDefKeys.has(candidate))
            ? candidate
            : draft.fields[0]?.fieldKey;
        if (!chosenField) {
          skipped.push(`${col.systemName}.${col.objectName}.${col.columnName}`);
          continue;
        }
        added.push({
          id: `cm-auto-${Date.now().toString(36)}-${added.length}`,
          categoryVersionId: draft.id,
          fieldKey: chosenField,
          systemName: col.systemName,
          objectName: col.objectName,
          columnName: col.columnName,
          direction: 'outbound_write',
          isLocked3eSync: false,
          allowProposeUpdate: false,
          isRequiredByTarget: true,
        });
      }

      if (added.length > 0) {
        onDraftChange((prev) => ({ ...prev, mappings: [...prev.mappings, ...added] }));
        onFeedback({
          type: 'success',
          msg: `Auto-mapped ${added.length} mandatory column(s)${skipped.length ? ` (${skipped.length} skipped — map manually)` : ''}. Review below and click Save Draft or Publish.`,
        });
      } else {
        onFeedback({
          type: 'error',
          msg: 'No matching intake fields found to auto-map. Add the required fields in Step 1 first or map them manually below.',
        });
      }
    }

    return (
      <div className="space-y-4">
        {liveUnmappedRequired.length > 0 && (
          <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-300 flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold">
                  {liveUnmappedRequired.length} mandatory external target column(s) are not yet mapped for outbound writes
                </div>
                <div className="mt-1 font-mono text-[11px] break-words">
                  {liveUnmappedRequired.map((c) => `${c.systemName}.${c.objectName}.${c.columnName}`).join(', ')}
                </div>
              </div>
            </div>
            {isEditable && (
              <button
                type="button"
                onClick={autoMapRequiredColumns}
                className="px-3 py-1.5 text-xs font-medium bg-amber-700 text-white rounded-md hover:bg-amber-800 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Auto-Map Recommended</span>
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            <span className="font-mono tabular-nums">{inScopeExternalCols.length}</span> discovered target columns across Elite 3E, Bridger, SharePoint, and NEXL.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpen3EBrowser && (
              <button
                type="button"
                disabled={!isEditable}
                title={isEditable ? 'Browse and map Elite 3E columns into this category' : 'Switch to an editable draft version to add 3E field mappings'}
                onClick={onOpen3EBrowser}
                className="px-3.5 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Database className="w-3.5 h-3.5" />
                <span>Browse &amp; Map 3E Fields</span>
              </button>
            )}
            {canManage && (
              <button
                type="button"
                disabled={syncingCols}
                onClick={handleSyncColumns}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingCols ? 'animate-spin' : ''}`} />
                <span>{syncingCols ? 'Syncing...' : 'Sync Live Columns'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Intake Field</th>
                  <th className="py-2.5 px-3 font-medium">Target System</th>
                  <th className="py-2.5 px-3 font-medium">Object / Column</th>
                  <th className="py-2.5 px-3 font-medium">Direction</th>
                  <th className="py-2.5 px-2 font-medium text-center">Locked 3E</th>
                  <th className="py-2.5 px-2 font-medium text-center">Propose Update</th>
                  {isEditable && <th className="py-2.5 px-3 text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {draft.mappings.filter((m) => m.systemName !== 'imanage').length === 0 ? (
                  <tr>
                    <td colSpan={isEditable ? 7 : 6} className="p-6 text-center text-slate-500">
                      No integration column mappings defined for this version.
                    </td>
                  </tr>
                ) : (
                  draft.mappings
                    .filter((m) => m.systemName !== 'imanage')
                    .map((m) => (
                    <tr key={m.id}>
                      <td className="py-2.5 px-4 font-mono text-slate-900 dark:text-slate-100">{m.fieldKey}</td>
                      <td className="py-2.5 px-3 whitespace-nowrap">{m.systemName}</td>
                      <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                        {m.objectName}.{m.columnName}
                        {m.isRequiredByTarget && (
                          <span className="ml-2 font-sans text-[11px] text-amber-700 dark:text-amber-400">
                            Required
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-400">{m.direction}</td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={m.isLocked3eSync}
                          onChange={() =>
                            onDraftChange((prev) => ({
                              ...prev,
                              mappings: prev.mappings.map((row) =>
                                row.id === m.id ? { ...row, isLocked3eSync: !row.isLocked3eSync } : row
                              ),
                            }))
                          }
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!isEditable}
                          checked={m.allowProposeUpdate}
                          onChange={() =>
                            onDraftChange((prev) => ({
                              ...prev,
                              mappings: prev.mappings.map((row) =>
                                row.id === m.id ? { ...row, allowProposeUpdate: !row.allowProposeUpdate } : row
                              ),
                            }))
                          }
                        />
                      </td>
                      {isEditable && (
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onDraftChange((prev) => ({
                                ...prev,
                                mappings: prev.mappings.filter((row) => row.id !== m.id),
                              }))
                            }
                            className="p-1 text-slate-400 hover:text-red-600"
                            aria-label={`Remove mapping ${m.fieldKey}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {isEditable && (
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-1 md:grid-cols-6 gap-2 items-center text-xs">
            <select
              value={mapFieldKey}
              onChange={(e) => setMapFieldKey(e.target.value)}
              className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="">Intake field...</option>
              {draft.fields
                .filter((f) => showArabicFields || !fieldDefByKey.get(f.fieldKey)?.isArabicField)
                .map((f) => (
                  <option key={f.id} value={f.fieldKey}>{f.fieldKey}</option>
                ))}
            </select>
            <select
              value={mapSystem}
              onChange={(e) => {
                const nextSys = e.target.value as NbiExternalSystem;
                setMapSystem(nextSys);
                const firstCol = externalColumns.find((c) => c.systemName === nextSys);
                setMapObject(firstCol?.objectName ?? 'Matters');
                setMapColumn(firstCol?.columnName ?? '');
              }}
              className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              {EXTERNAL_SYSTEMS.map(([s, lbl]) => (
                <option key={s} value={s}>{lbl}</option>
              ))}
            </select>
            <select
              value={mapColumn ? `${mapObject}::${mapColumn}` : ''}
              onChange={(e) => {
                const [obj, col] = e.target.value.split('::');
                setMapObject(obj || 'Matters');
                setMapColumn(col || '');
              }}
              className="md:col-span-2 px-2.5 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="">Select target column...</option>
              {filteredExternalCols.map((c) => (
                <option key={c.id} value={`${c.objectName}::${c.columnName}`}>
                  {c.objectName}.{c.columnName}{c.isMandatory ? ' *' : ''}
                </option>
              ))}
            </select>
            <select
              value={mapDirection}
              onChange={(e) => setMapDirection(e.target.value as NbiMappingDirection)}
              className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="outbound_write">Outbound write</option>
              <option value="inbound_prefill">Inbound prefill</option>
              <option value="bidirectional">Bidirectional</option>
            </select>
            <button
              type="button"
              onClick={addMapping}
              className="px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Map</span>
            </button>
          </div>
        )}

        {canManage && (
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Preview Mapped Outbound Payload
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={previewSystem}
                  onChange={(e) => setPreviewSystem(e.target.value as NbiExternalSystem)}
                  className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  {EXTERNAL_SYSTEMS.map(([s, lbl]) => (
                    <option key={s} value={s}>{lbl}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handlePreviewPayload}
                  className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Preview JSON
                </button>
              </div>
            </div>
            {previewPayload && (
              <pre className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-[11px] font-mono overflow-x-auto max-h-48">
                {JSON.stringify(previewPayload, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }

  // Tab 6: Permissions
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Role-level initiation, visibility, drafting, approval, and configuration permissions for this category (including Executive Assistant). <span className="font-medium text-slate-700 dark:text-slate-300">Saves independently from draft version changes.</span>
        </p>
        {canManage && (
          <button
            type="button"
            onClick={onSavePermissions}
            className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Role Permissions</span>
          </button>
        )}
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                <th className="py-2.5 px-4 font-medium">Role</th>
                <th className="py-2.5 px-2 font-medium text-center">Initiate</th>
                <th className="py-2.5 px-2 font-medium text-center">View</th>
                <th className="py-2.5 px-2 font-medium text-center">Edit Draft</th>
                <th className="py-2.5 px-2 font-medium text-center">Submit</th>
                <th className="py-2.5 px-2 font-medium text-center">Approve</th>
                <th className="py-2.5 px-2 font-medium text-center">Manage Config</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {permissions.map((p) => (
                <tr key={p.role} className={p.role === 'executive_assistant' ? 'bg-slate-50/60 dark:bg-slate-800/30' : undefined}>
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {ROLE_DISPLAY_LABELS[p.role] ?? p.role}
                    <span className="ml-2 font-mono text-[10px] text-slate-400">{p.role}</span>
                  </td>
                  {(['canInitiate', 'canView', 'canEditDraft', 'canSubmit', 'canApprove', 'canManageConfig'] as const).map(
                    (col) => (
                      <td key={col} className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          disabled={!canManage}
                          checked={p[col]}
                          onChange={() => togglePerm(p.role, col)}
                        />
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
