import { useMemo } from 'react';
import { EyeOff, Lock, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import type {
  NbiCategoryFieldConfig,
  NbiCategoryVersion,
  NbiEvaluationResult,
  NbiFieldDefinition,
  NbiFieldType,
  NbiWizardStep,
  NbiWizardStepConfig,
} from '../../types/nbiControlPlane';
import { ISO_COUNTRIES } from '../../lib/isoCountries';
import {
  type ProposedFieldUpdateEntry,
  SyncedFieldLockToggle,
} from './CategoryGuidedPanel';

export interface ControlPlaneCatalogContext {
  partners?: Array<{ id: string; name: string }>;
  timekeepers?: Array<{ id: string; name: string }>;
  offices?: Array<{ code: string; name: string }>;
  practices?: Array<{ code: string; name: string }>;
  countries?: Array<{ code: string; name: string }>;
  partyRoles?: Array<{ value: string; label: string }>;
}

interface ControlPlaneFieldsRendererProps {
  version: NbiCategoryVersion;
  fieldDefinitions: NbiFieldDefinition[];
  values: Record<string, unknown>;
  onChangeValue: (fieldKey: string, value: unknown) => void;
  evaluation?: Pick<NbiEvaluationResult, 'visibleFieldKeys' | 'mandatoryFieldKeys'> | null;
  showArabicFields: boolean;
  proposedUpdates?: Record<string, ProposedFieldUpdateEntry>;
  onChangeProposed?: (fieldKey: string, next: ProposedFieldUpdateEntry | null) => void;
  adminHints?: boolean;
  activeSectionKey?: string | null;
  skipFieldKeys?: Set<string>;
  stepFilter?: NbiWizardStep | null;
  categoryCode?: string;
  hideWhenEmpty?: boolean;
  hideSectionHeaders?: boolean;
  catalogContext?: ControlPlaneCatalogContext;
  readOnly?: boolean;
}

export const DEFAULT_WIZARD_STEPS: NbiWizardStepConfig[] = [
  { stepKey: 'step1', title: 'Scope & Jurisdiction', subtitle: 'Core fields', displayOrder: 10, isCore: true },
  { stepKey: 'step2', title: 'Client & Parties', subtitle: 'Core fields', displayOrder: 20, isCore: true },
  { stepKey: 'step3', title: 'Dynamic Fields & AML', subtitle: 'Custom & 3E fields', displayOrder: 30, isCore: true },
  { stepKey: 'step4', title: 'Review & Submit', subtitle: 'Summary & G0', displayOrder: 40, isCore: true },
];

export function resolveCategoryWizardSteps(
  version?: Pick<NbiCategoryVersion, 'wizardSteps'> | null
): NbiWizardStepConfig[] {
  const raw = version?.wizardSteps;
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_WIZARD_STEPS.map((s) => ({ ...s }));
  }
  const byKey = new Map<string, NbiWizardStepConfig>();
  for (const s of raw) {
    if (!s?.stepKey || !s?.title?.trim()) continue;
    byKey.set(s.stepKey, {
      ...s,
      isCore: DEFAULT_WIZARD_STEPS.some((d) => d.stepKey === s.stepKey),
    });
  }
  if (byKey.size === 0) {
    return DEFAULT_WIZARD_STEPS.map((s) => ({ ...s }));
  }
  return Array.from(byKey.values()).sort((a, b) => a.displayOrder - b.displayOrder);
}

export const STEP_1_CORE_KEYS = new Set([
  'office',
  'practice_area',
  'responsible_partner_id',
  'jurisdiction',
  'matter_title',
  'scope_summary',
  'estimated_value_aed',
]);

export const STEP_2_CORE_KEYS = new Set([
  'client_lookup',
  'existing_matter_number',
  'client_name_en',
  'client_name_ar',
  'client_type',
]);

export const STEP_4_CLOSURE_CORE_KEYS = new Set([
  'trust_balance_aed',
  'unbilled_wip_aed',
  'overdue_ar_aed',
  'retention_years',
  'finance_signoff_confirmed',
  'legal_hold_active',
]);

export function isCoreFixedWizardField(_fieldKey: string, _categoryCode?: string): boolean {
  return false;
}

export function resolveFieldWizardStep(
  field: Pick<NbiCategoryFieldConfig, 'fieldKey' | 'wizardStep'>,
  categoryCode?: string
): NbiWizardStep {
  if (typeof field.wizardStep === 'string' && /^[a-z0-9][a-z0-9_]{1,39}$/.test(field.wizardStep.trim().toLowerCase())) {
    return field.wizardStep.trim().toLowerCase();
  }
  if (STEP_1_CORE_KEYS.has(field.fieldKey)) return 'step1';
  if (STEP_2_CORE_KEYS.has(field.fieldKey)) return 'step2';
  if (categoryCode === 'matter_closure' && STEP_4_CLOSURE_CORE_KEYS.has(field.fieldKey)) return 'step4';
  return 'step3';
}

export interface RenderedSectionGroup {
  sectionKey: string;
  sectionTitle: string;
  order: number;
  fields: NbiCategoryFieldConfig[];
}

export function normalizeSectionTitleKey(title: string): string {
  return (title || 'General Details').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function resolveSectionKeyForTitle(
  existingFields: Array<{ sectionKey: string; sectionTitle: string }>,
  sectionTitle: string
): string {
  const norm = normalizeSectionTitleKey(sectionTitle);
  const existing = existingFields.find(
    (f) => f.sectionTitle && normalizeSectionTitleKey(f.sectionTitle) === norm && f.sectionKey
  );
  if (existing) return existing.sectionKey;
  return norm.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'general';
}

export function groupVersionFieldsBySection(
  version: NbiCategoryVersion
): RenderedSectionGroup[] {
  const ordered = [...version.fields].sort((a, b) => a.displayOrder - b.displayOrder);
  const byTitle = new Map<string, RenderedSectionGroup>();
  for (const fc of ordered) {
    const title = (fc.sectionTitle || 'General Details').trim() || 'General Details';
    const titleKey = normalizeSectionTitleKey(title);
    const fallbackKey = fc.sectionKey || titleKey.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'general';
    const existing = byTitle.get(titleKey);
    if (existing) {
      existing.fields.push(fc);
    } else {
      byTitle.set(titleKey, {
        sectionKey: fallbackKey,
        sectionTitle: title,
        order: fc.displayOrder,
        fields: [fc],
      });
    }
  }
  return Array.from(byTitle.values()).sort((a, b) => a.order - b.order);
}

export function computeMissingMandatoryControlPlaneFields(params: {
  version: NbiCategoryVersion;
  fieldDefinitions: NbiFieldDefinition[];
  values: Record<string, unknown>;
  evaluation?: Pick<NbiEvaluationResult, 'visibleFieldKeys' | 'mandatoryFieldKeys'> | null;
  showArabicFields: boolean;
  skipFieldKeys?: Set<string>;
}): Array<{ fieldKey: string; label: string }> {
  const { version, fieldDefinitions, values, evaluation, showArabicFields, skipFieldKeys } = params;
  const defByKey = new Map(fieldDefinitions.map((d) => [d.fieldKey, d]));
  const visibleSet = evaluation ? new Set(evaluation.visibleFieldKeys) : null;
  const mandatorySet = evaluation ? new Set(evaluation.mandatoryFieldKeys) : null;
  const missing: Array<{ fieldKey: string; label: string }> = [];

  for (const fc of version.fields) {
    if (skipFieldKeys?.has(fc.fieldKey)) continue;
    const def = defByKey.get(fc.fieldKey);
    if (def?.isArabicField && !showArabicFields) continue;
    const isVisible = visibleSet ? visibleSet.has(fc.fieldKey) : fc.isVisible;
    if (!isVisible) continue;
    const isMandatory = mandatorySet ? mandatorySet.has(fc.fieldKey) : fc.isMandatory;
    if (!isMandatory || fc.isReadonlySynced) continue;
    const val = values[fc.fieldKey];
    const empty =
      val === undefined ||
      val === null ||
      (typeof val === 'string' && val.trim() === '') ||
      (Array.isArray(val) && val.length === 0);
    if (empty) {
      missing.push({
        fieldKey: fc.fieldKey,
        label: fc.overrideLabelEn || def?.labelEn || fc.fieldKey,
      });
    }
  }
  return missing;
}

export function ControlPlaneFieldsRenderer({
  version,
  fieldDefinitions,
  values,
  onChangeValue,
  evaluation,
  showArabicFields,
  proposedUpdates,
  onChangeProposed,
  adminHints = false,
  activeSectionKey = null,
  skipFieldKeys,
  stepFilter = null,
  categoryCode,
  hideWhenEmpty = false,
  hideSectionHeaders = false,
  catalogContext,
  readOnly = false,
}: ControlPlaneFieldsRendererProps) {
  const defByKey = useMemo(() => {
    const map = new Map<string, NbiFieldDefinition>();
    for (const d of fieldDefinitions) map.set(d.fieldKey, d);
    return map;
  }, [fieldDefinitions]);

  const mappingByFieldKey = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const m of version.mappings) {
      if (m.systemName !== 'elite_3e') continue;
      const list = map.get(m.fieldKey) ?? [];
      list.push(`${m.objectName}.${m.columnName}`);
      map.set(m.fieldKey, list);
    }
    return map;
  }, [version.mappings]);

  const visibleSet = useMemo(
    () => (evaluation ? new Set(evaluation.visibleFieldKeys) : null),
    [evaluation]
  );
  const mandatorySet = useMemo(
    () => (evaluation ? new Set(evaluation.mandatoryFieldKeys) : null),
    [evaluation]
  );

  const sections = useMemo(() => groupVersionFieldsBySection(version), [version]);
  const filteredSections = activeSectionKey
    ? sections.filter((s) => s.sectionKey === activeSectionKey)
    : sections;

  function renderInput(
    fc: NbiCategoryFieldConfig,
    def: NbiFieldDefinition | undefined,
    fieldType: NbiFieldType,
    isMandatory: boolean
  ) {
    const disabled = readOnly || fc.isReadonlySynced;
    const rawVal = values[fc.fieldKey] ?? fc.defaultValue ?? '';
    const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal);
    const placeholder = def?.placeholder || (fc.isReadonlySynced ? 'Synced from Elite 3E' : '');
    const isArabic = Boolean(def?.isArabicField);
    const baseCls =
      'w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-[#1E3A5F] disabled:bg-slate-50 dark:disabled:bg-slate-950 disabled:text-slate-500';

    if (fieldType === 'textarea' || fieldType === 'json') {
      return (
        <textarea
          rows={fieldType === 'json' ? 3 : 2}
          disabled={disabled}
          dir={isArabic ? 'rtl' : undefined}
          required={isMandatory}
          value={strVal}
          placeholder={placeholder}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={`${baseCls} ${fieldType === 'json' ? 'font-mono text-[11px]' : ''}`}
        />
      );
    }

    if (fieldType === 'checkbox' || fieldType === 'toggle') {
      return (
        <label className="flex items-center gap-2 pt-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            disabled={disabled}
            checked={Boolean(rawVal === true || rawVal === 'true' || rawVal === 1)}
            onChange={(e) => onChangeValue(fc.fieldKey, e.target.checked)}
          />
          <span>{fc.overrideHelpText || def?.helpText || 'Yes'}</span>
        </label>
      );
    }

    if (fieldType === 'select') {
      const options = def?.options ?? [];
      return (
        <select
          disabled={disabled}
          required={isMandatory}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select...</option>
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
              {showArabicFields && opt.labelAr ? ` (${opt.labelAr})` : ''}
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'multiselect') {
      const selectedArr = Array.isArray(rawVal)
        ? rawVal.map(String)
        : typeof rawVal === 'string' && rawVal.trim()
          ? rawVal.split(',').map((s) => s.trim())
          : [];
      const options = def?.options ?? [];
      return (
        <div className="flex flex-wrap gap-2 p-2 border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-xs">
          {options.length === 0 ? (
            <input
              type="text"
              disabled={disabled}
              value={selectedArr.join(', ')}
              placeholder="Comma-separated values..."
              onChange={(e) =>
                onChangeValue(
                  fc.fieldKey,
                  e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                )
              }
              className="w-full bg-transparent focus:outline-none"
            />
          ) : (
            options.map((opt) => {
              const checked = selectedArr.includes(opt.value);
              return (
                <label key={opt.value} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={checked}
                    onChange={() => {
                      const next = checked
                        ? selectedArr.filter((v) => v !== opt.value)
                        : [...selectedArr, opt.value];
                      onChangeValue(fc.fieldKey, next);
                    }}
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })
          )}
        </div>
      );
    }

    if (fieldType === 'partner_picker' && catalogContext?.partners?.length) {
      return (
        <select
          disabled={disabled}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select partner...</option>
          {catalogContext.partners.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'timekeeper_picker' && catalogContext?.timekeepers?.length) {
      return (
        <select
          disabled={disabled}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select timekeeper...</option>
          {catalogContext.timekeepers.map((tk) => (
            <option key={tk.id} value={tk.id}>
              {tk.name}
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'office_picker' && catalogContext?.offices?.length) {
      return (
        <select
          disabled={disabled}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select office...</option>
          {catalogContext.offices.map((o) => (
            <option key={o.code} value={o.code}>
              {o.name} ({o.code})
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'practice_picker' && catalogContext?.practices?.length) {
      return (
        <select
          disabled={disabled}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select practice group...</option>
          {catalogContext.practices.map((pr) => (
            <option key={pr.code} value={pr.name}>
              {pr.name}
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'country_picker') {
      const countryOpts =
        catalogContext?.countries && catalogContext.countries.length > 0
          ? catalogContext.countries
          : def?.options && def.options.length > 0
            ? def.options.map((o) => ({ code: o.value, name: o.label }))
            : ISO_COUNTRIES;
      return (
        <select
          disabled={disabled}
          value={strVal}
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        >
          <option value="">Select country...</option>
          {countryOpts.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name} ({c.code})
            </option>
          ))}
        </select>
      );
    }

    if (fieldType === 'party_picker') {
      interface RepeatablePartyRow {
        id: string;
        name: string;
        role: string;
        country: string;
        identifier: string;
      }
      const rows: RepeatablePartyRow[] = Array.isArray(rawVal)
        ? rawVal.map((item, idx) => {
            if (item && typeof item === 'object') {
              const r = item as Record<string, unknown>;
              return {
                id: String(r.id ?? `pr-${idx}`),
                name: String(r.name ?? r.nameEn ?? ''),
                role: String(r.role ?? 'adverse_party'),
                country: String(r.country ?? 'AE'),
                identifier: String(r.identifier ?? ''),
              };
            }
            return { id: `pr-${idx}`, name: String(item ?? ''), role: 'adverse_party', country: 'AE', identifier: '' };
          })
        : strVal.trim()
          ? [{ id: 'pr-0', name: strVal, role: 'adverse_party', country: 'AE', identifier: '' }]
          : [];

      const roleOpts =
        def?.options && def.options.length > 0
          ? def.options
          : catalogContext?.partyRoles && catalogContext.partyRoles.length > 0
            ? catalogContext.partyRoles
            : [
                { value: 'adverse_party', label: 'Adverse Party' },
                { value: 'counterparty', label: 'Counterparty' },
                { value: 'co_client', label: 'Co-Client / Joint Client' },
                { value: 'ubo', label: 'UBO / Beneficial Owner' },
                { value: 'director', label: 'Director / Officer' },
                { value: 'shareholder', label: 'Shareholder' },
                { value: 'related_entity', label: 'Related Entity' },
                { value: 'guarantor', label: 'Guarantor' },
                { value: 'third_party_payor', label: 'Third-Party Payor' },
                { value: 'witness', label: 'Witness' },
              ];
      const countryOpts =
        catalogContext?.countries && catalogContext.countries.length > 0
          ? catalogContext.countries
          : ISO_COUNTRIES;

      const updateRow = (idx: number, patch: Partial<RepeatablePartyRow>) => {
        const next = rows.map((r, i) => (i === idx ? { ...r, ...patch } : r));
        onChangeValue(fc.fieldKey, next);
      };
      const addRow = () => {
        onChangeValue(fc.fieldKey, [
          ...rows,
          {
            id: `pr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: '',
            role: roleOpts[0]?.value ?? 'related_entity',
            country: 'AE',
            identifier: '',
          },
        ]);
      };
      const removeRow = (idx: number) => {
        onChangeValue(fc.fieldKey, rows.filter((_, i) => i !== idx));
      };

      return (
        <div className="space-y-2">
          {rows.map((row, idx) => (
            <div
              key={row.id}
              className="grid grid-cols-1 md:grid-cols-[1.5fr_1fr_1fr_1fr_auto] gap-1.5 items-center p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
            >
              <input
                type="text"
                disabled={disabled}
                value={row.name}
                placeholder="Party name"
                onChange={(e) => updateRow(idx, { name: e.target.value })}
                className={baseCls}
              />
              <select
                disabled={disabled}
                value={row.role}
                onChange={(e) => updateRow(idx, { role: e.target.value })}
                className={baseCls}
              >
                {roleOpts.map((ro) => (
                  <option key={ro.value} value={ro.value}>
                    {ro.label}
                  </option>
                ))}
              </select>
              <select
                disabled={disabled}
                value={row.country}
                onChange={(e) => updateRow(idx, { country: e.target.value })}
                className={baseCls}
              >
                <option value="">Country...</option>
                {countryOpts.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
              <input
                type="text"
                disabled={disabled}
                value={row.identifier}
                placeholder="Licence / ID (opt.)"
                onChange={(e) => updateRow(idx, { identifier: e.target.value })}
                className={`${baseCls} font-mono`}
              />
              {!disabled && (
                <button
                  type="button"
                  onClick={() => removeRow(idx)}
                  className="p-1.5 text-slate-400 hover:text-red-600"
                  aria-label="Remove party row"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          {!disabled && (
            <button
              type="button"
              onClick={addRow}
              className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1 text-slate-700 dark:text-slate-200"
            >
              <Plus className="w-3 h-3" />
              <span>Add Party</span>
            </button>
          )}
        </div>
      );
    }

    if (fieldType === 'file') {
      return (
        <input
          type="text"
          disabled={disabled}
          value={strVal}
          placeholder="Document name or SharePoint link..."
          onChange={(e) => onChangeValue(fc.fieldKey, e.target.value)}
          className={baseCls}
        />
      );
    }

    const inputType =
      fieldType === 'number' || fieldType === 'currency'
        ? 'number'
        : fieldType === 'date'
          ? 'date'
          : fieldType === 'email'
            ? 'email'
            : fieldType === 'url'
              ? 'url'
              : fieldType === 'phone'
                ? 'tel'
                : 'text';

    return (
      <input
        type={inputType}
        step={fieldType === 'currency' ? '0.01' : undefined}
        disabled={disabled}
        dir={isArabic ? 'rtl' : undefined}
        required={isMandatory}
        value={strVal}
        placeholder={placeholder}
        onChange={(e) =>
          onChangeValue(
            fc.fieldKey,
            fieldType === 'number' || fieldType === 'currency'
              ? e.target.value === ''
                ? ''
                : Number(e.target.value)
              : e.target.value
          )
        }
        className={`${baseCls} ${
          fieldType === 'number' || fieldType === 'currency' ? 'font-mono tabular-nums' : ''
        }`}
      />
    );
  }

  let anyRendered = false;

  const renderedBlocks = filteredSections.map((sec) => {
    const items = sec.fields
      .filter((fc) => !skipFieldKeys?.has(fc.fieldKey))
      .filter((fc) => !stepFilter || resolveFieldWizardStep(fc, categoryCode) === stepFilter)
      .map((fc) => {
        const def = defByKey.get(fc.fieldKey);
        const hiddenByArabic = Boolean(def?.isArabicField && !showArabicFields);
        const isVisible = visibleSet ? visibleSet.has(fc.fieldKey) : fc.isVisible && !hiddenByArabic;
        const isMandatory = mandatorySet ? mandatorySet.has(fc.fieldKey) : fc.isMandatory;
        return { fc, def, hiddenByArabic, isVisible, isMandatory };
      })
      .filter((item) => !item.hiddenByArabic && (adminHints ? true : item.isVisible));

    if (items.length === 0) return null;
    anyRendered = true;

    return (
      <div
        key={sec.sectionKey}
        className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 rounded-lg space-y-3"
      >
        {!hideSectionHeaders && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {sec.sectionTitle}
            </h4>
            {adminHints && (
              <span className="text-[10px] font-mono text-slate-400">
                section: {sec.sectionKey}
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {items.map(({ fc, def, hiddenByArabic, isVisible, isMandatory }) => {
            const labelEn = fc.overrideLabelEn || def?.labelEn || fc.fieldKey;
            const labelAr = fc.overrideLabelAr || def?.labelAr;
            const helpText = fc.overrideHelpText || def?.helpText;
            const fieldType: NbiFieldType = def?.fieldType ?? 'text';
            const mapped3E = mappingByFieldKey.get(fc.fieldKey) ?? [];
            const isDimmedHidden = !isVisible || hiddenByArabic;
            const isFullWidth = fieldType === 'textarea' || fieldType === 'json' || fieldType === 'multiselect';

            return (
              <div
                key={fc.id}
                className={`${isFullWidth ? 'md:col-span-2' : ''} ${
                  isDimmedHidden ? 'opacity-50 border border-dashed border-slate-300 dark:border-slate-700 rounded-md p-2' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {labelEn}
                    {showArabicFields && labelAr && (
                      <span className="ml-1.5 font-normal text-slate-500" dir="rtl">
                        ({labelAr})
                      </span>
                    )}
                    {isMandatory && !isDimmedHidden && (
                      <span className="ml-1 text-red-600 dark:text-red-400">*</span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {def?.isSensitivePii && (
                      <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-400 font-medium">
                        <ShieldAlert className="w-3 h-3" />
                        PII
                      </span>
                    )}
                    {fc.isReadonlySynced && (
                      <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-medium">
                        <Lock className="w-3 h-3" />
                        3E
                      </span>
                    )}
                    {adminHints && isDimmedHidden && (
                      <span className="inline-flex items-center gap-0.5 text-slate-500">
                        <EyeOff className="w-3 h-3" />
                        {hiddenByArabic ? 'Hidden (Arabic off)' : 'Hidden by rule'}
                      </span>
                    )}
                  </div>
                </div>

                {renderInput(fc, def, fieldType, isMandatory && !isDimmedHidden)}

                {helpText && fieldType !== 'checkbox' && fieldType !== 'toggle' && (
                  <p className="mt-1 text-[10px] text-slate-500">{helpText}</p>
                )}

                {fc.isReadonlySynced && fc.allowProposeUpdate && onChangeProposed && !readOnly && (
                  <SyncedFieldLockToggle
                    fieldKey={fc.fieldKey}
                    label={labelEn}
                    currentValue={String(values[fc.fieldKey] ?? '')}
                    proposedUpdate={proposedUpdates?.[fc.fieldKey]}
                    onChangeProposed={onChangeProposed}
                  />
                )}

                {adminHints && (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-400">
                    <span>{fc.fieldKey} ({fieldType})</span>
                    {mapped3E.length > 0 && (
                      <span className="text-sky-700 dark:text-sky-400">
                        3E: {mapped3E.join(', ')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  });

  if (!anyRendered) {
    if (hideWhenEmpty) return null;
    return (
      <div className="p-5 border border-dashed border-slate-300 dark:border-slate-700 rounded-lg text-center text-xs text-slate-500">
        No visible fields match the current rules and filter settings.
      </div>
    );
  }

  return <div className="space-y-4">{renderedBlocks}</div>;
}
