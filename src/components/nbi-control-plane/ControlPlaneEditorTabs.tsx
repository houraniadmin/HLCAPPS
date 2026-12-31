import { useMemo, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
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
  NbiRuleOperator,
  NbiRuleType,
} from '../../types/nbiControlPlane';
import { ROLE_DISPLAY_LABELS } from './types';

export type EditorTabId = 'fields' | 'rules' | 'gates' | 'approvals' | 'mappings' | 'permissions';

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
  compareFields?: {
    newClientKeys: Set<string>;
    existingClientKeys: Set<string>;
  } | null;
  onDraftChange: (updater: (prev: NbiCategoryVersion) => NbiCategoryVersion) => void;
  onPermissionsChange: (next: NbiCategoryPermission[]) => void;
  onFieldCatalogCreated: (field: NbiFieldDefinition) => void;
  onExternalColumnsSynced: (columns: ExternalSystemColumn[]) => void;
  onSavePermissions: () => void;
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
  ['imanage', 'iManage Work (Paused)'],
  ['nexl', 'NEXL CRM'],
];
const ALL_FIELD_TYPES: NbiFieldType[] = [
  'text', 'textarea', 'number', 'currency', 'date', 'select', 'multiselect',
  'checkbox', 'toggle', 'email', 'phone', 'url', 'file', 'party_picker',
  'partner_picker', 'office_picker', 'practice_picker', 'client_picker', 'json',
];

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
  compareFields,
  onDraftChange,
  onPermissionsChange,
  onFieldCatalogCreated,
  onExternalColumnsSynced,
  onSavePermissions,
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
  const [showCompareMatrix, setShowCompareMatrix] = useState(
    categoryCode === 'new_client' || categoryCode === 'new_matter_existing_client'
  );

  // Create new master field
  const [newFieldKey, setNewFieldKey] = useState('');
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldLabelAr, setNewFieldLabelAr] = useState('');
  const [newFieldType, setNewFieldType] = useState<NbiFieldType>('text');
  const [newFieldPii, setNewFieldPii] = useState(false);
  const [newFieldArabic, setNewFieldArabic] = useState(false);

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
    return fieldDefinitions.filter((d) => !used.has(d.fieldKey));
  }, [draft.fields, fieldDefinitions]);

  const filteredExternalCols = useMemo(
    () => externalColumns.filter((c) => c.systemName === mapSystem),
    [externalColumns, mapSystem]
  );

  // ---------------------------- Tab 1: Fields ----------------------------
  function updateFieldRow(id: string, patch: Partial<NbiCategoryFieldConfig>) {
    onDraftChange((prev) => ({
      ...prev,
      fields: prev.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  }

  function addExistingField() {
    const key = pickFieldKey || availableFieldsToAdd[0]?.fieldKey;
    if (!key) return;
    const def = fieldDefByKey.get(key);
    if (!def) return;
    const sectionTitle = pickSectionTitle.trim() || 'General Details';
    const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_');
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
    try {
      const res = await apiRequest<{ ok: boolean; field: NbiFieldDefinition }>(
        '/api/nbi-control-plane/fields',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            fieldKey: newFieldKey.trim(),
            labelEn: newFieldLabel.trim(),
            labelAr: newFieldLabelAr.trim() || undefined,
            fieldType: newFieldType,
            isSensitivePii: newFieldPii,
            isArabicField: newFieldArabic,
          }),
        }
      );
      onFieldCatalogCreated(res.field);
      setNewFieldKey('');
      setNewFieldLabel('');
      setNewFieldLabelAr('');
      setNewFieldPii(false);
      setNewFieldArabic(false);
      onFeedback({ type: 'success', msg: `Added master field "${res.field.fieldKey}" to the catalog.` });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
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
      conditions: { all: [{ source: 'form', field: 'urgency_flag', operator: 'is_true' }] },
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
    const allMatrixKeys = compareFields
      ? Array.from(new Set([...compareFields.newClientKeys, ...compareFields.existingClientKeys])).sort()
      : [];

    return (
      <div className="space-y-5">
        {!showArabicFields && (
          <div className="p-3 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
            Arabic fields are currently hidden firmwide by Compliance Settings (show_arabic_fields = off).
          </div>
        )}

        {compareFields && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Side-by-Side Comparison: New Client vs New Matter (Existing Client)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Highlights shared vs unique fields across the two core onboarding categories.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCompareMatrix((v) => !v)}
                className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                {showCompareMatrix ? 'Hide Matrix' : 'Show Matrix'}
              </button>
            </div>
            {showCompareMatrix && (
              <div className="overflow-x-auto max-h-60 border border-slate-200 dark:border-slate-800 rounded-md">
                <table className="w-full text-left text-[11px] border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-950 sticky top-0">
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 px-3 font-medium">Field</th>
                      <th className="py-2 px-3 font-medium text-center">New Client</th>
                      <th className="py-2 px-3 font-medium text-center">Existing Client Matter</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {allMatrixKeys.map((k) => {
                      const def = fieldDefByKey.get(k);
                      return (
                        <tr key={k}>
                          <td className="py-1.5 px-3">
                            <span className="font-medium text-slate-800 dark:text-slate-200">
                              {def?.labelEn ?? k}
                            </span>
                            <span className="ml-2 font-mono text-slate-400">{k}</span>
                          </td>
                          <td className="py-1.5 px-3 text-center">
                            {compareFields.newClientKeys.has(k) ? 'Included' : '-'}
                          </td>
                          <td className="py-1.5 px-3 text-center">
                            {compareFields.existingClientKeys.has(k) ? 'Included' : '-'}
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

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Field & Key</th>
                  <th className="py-2.5 px-3 font-medium">Section</th>
                  <th className="py-2.5 px-2 font-medium text-center">Visible</th>
                  <th className="py-2.5 px-2 font-medium text-center">Mandatory</th>
                  <th className="py-2.5 px-2 font-medium text-center">3E Synced</th>
                  <th className="py-2.5 px-2 font-medium text-center">Propose Update</th>
                  {isEditable && <th className="py-2.5 px-3 font-medium text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {draft.fields.map((f) => {
                  const def = fieldDefByKey.get(f.fieldKey);
                  const hiddenBySetting = Boolean(def?.isArabicField && !showArabicFields);
                  return (
                    <tr
                      key={f.id}
                      className={hiddenBySetting ? 'opacity-50' : undefined}
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {f.overrideLabelEn || def?.labelEn || f.fieldKey}
                          {def?.isSensitivePii && (
                            <span className="ml-2 text-[11px] font-normal text-amber-700 dark:text-amber-400">
                              Sensitive PII
                            </span>
                          )}
                          {def?.isArabicField && (
                            <span className="ml-2 text-[11px] font-normal text-slate-500">
                              Arabic
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {f.fieldKey}
                          <span aria-hidden="true"> · </span>
                          {def?.fieldType ?? 'text'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="text"
                          disabled={!isEditable}
                          value={f.sectionTitle}
                          onChange={(e) =>
                            updateFieldRow(f.id, {
                              sectionTitle: e.target.value,
                              sectionKey: e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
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
          </div>
        </div>

        {isEditable && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Add Field from Master Catalog
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <select
                  value={pickFieldKey}
                  onChange={(e) => setPickFieldKey(e.target.value)}
                  className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="">Select reusable field...</option>
                  {availableFieldsToAdd.map((d) => (
                    <option key={d.id} value={d.fieldKey}>
                      {d.labelEn} ({d.fieldKey})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={pickSectionTitle}
                  onChange={(e) => setPickSectionTitle(e.target.value)}
                  placeholder="Section title..."
                  className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>
              <button
                type="button"
                disabled={availableFieldsToAdd.length === 0}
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <input
                  type="text"
                  value={newFieldKey}
                  onChange={(e) => setNewFieldKey(e.target.value)}
                  placeholder="field_key (snake_case)"
                  className="px-2.5 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <input
                  type="text"
                  value={newFieldLabel}
                  onChange={(e) => setNewFieldLabel(e.target.value)}
                  placeholder="English label"
                  className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <input
                  type="text"
                  value={newFieldLabelAr}
                  onChange={(e) => setNewFieldLabelAr(e.target.value)}
                  placeholder="Arabic label (optional)"
                  className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
                <select
                  value={newFieldType}
                  onChange={(e) => setNewFieldType(e.target.value as NbiFieldType)}
                  className="px-2.5 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                >
                  {ALL_FIELD_TYPES.map((ft) => (
                    <option key={ft} value={ft}>{ft}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={newFieldPii} onChange={(e) => setNewFieldPii(e.target.checked)} />
                    <span>Sensitive PII</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={newFieldArabic} onChange={(e) => setNewFieldArabic(e.target.checked)} />
                    <span>Arabic-only</span>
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
      </div>
    );
  }

  if (activeTab === 'rules') {
    return (
      <div className="space-y-4">
        <div className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {draft.rules.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No conditional rules configured on this version yet.
            </div>
          ) : (
            draft.rules.map((rule) => {
              const firstLeaf = rule.conditions.all?.[0] ?? rule.conditions.any?.[0];
              const isLeaf = firstLeaf && 'field' in firstLeaf;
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
                          className="font-semibold text-slate-900 dark:text-slate-100 bg-transparent border-b border-transparent focus:border-slate-300 dark:focus:border-slate-600 focus:outline-none min-w-[240px]"
                        />
                        <span className="text-[11px] text-slate-500 font-mono">
                          {rule.ruleType}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">{rule.description}</p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                        <span>Priority</span>
                        <input
                          type="number"
                          disabled={!isEditable}
                          value={rule.priority}
                          onChange={(e) => updateRule(rule.id, { priority: Number(e.target.value) || 10 })}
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

                  {/* Condition Row */}
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2 pt-1">
                    <select
                      disabled={!isEditable}
                      value={isLeaf ? firstLeaf.source : 'form'}
                      onChange={(e) => {
                        const nextSrc = e.target.value as 'form' | 'threeE' | 'context';
                        const curField = isLeaf ? firstLeaf.field : 'urgency_flag';
                        const curOp = isLeaf ? firstLeaf.operator : 'is_true';
                        const curVal = isLeaf ? firstLeaf.value : undefined;
                        updateRule(rule.id, {
                          conditions: { all: [{ source: nextSrc, field: curField, operator: curOp, value: curVal }] },
                        });
                      }}
                      className="px-2 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      <option value="form">When Form field</option>
                      <option value="threeE">When Live 3E field</option>
                      <option value="context">When Context</option>
                    </select>
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={isLeaf ? firstLeaf.field : ''}
                      placeholder="Always runs (or enter field key)"
                      onChange={(e) => {
                        const nextField = e.target.value.trim();
                        if (!nextField) {
                          updateRule(rule.id, { conditions: {} });
                          return;
                        }
                        updateRule(rule.id, {
                          conditions: {
                            all: [
                              {
                                source: isLeaf ? firstLeaf.source : 'form',
                                field: nextField,
                                operator: isLeaf ? firstLeaf.operator : 'eq',
                                value: isLeaf ? firstLeaf.value : '',
                              },
                            ],
                          },
                        });
                      }}
                      className="px-2 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                    <select
                      disabled={!isEditable || !isLeaf}
                      value={isLeaf ? firstLeaf.operator : 'is_true'}
                      onChange={(e) => {
                        if (!isLeaf) return;
                        updateRule(rule.id, {
                          conditions: {
                            all: [{ ...firstLeaf, operator: e.target.value as NbiRuleOperator }],
                          },
                        });
                      }}
                      className="px-2 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    >
                      {OPERATORS.map(([op, lbl]) => (
                        <option key={op} value={op}>{lbl}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      disabled={!isEditable || !isLeaf || ['is_true', 'is_false', 'exists', 'not_exists'].includes(firstLeaf.operator)}
                      value={
                        isLeaf && firstLeaf.value !== undefined
                          ? Array.isArray(firstLeaf.value)
                            ? firstLeaf.value.join(', ')
                            : String(firstLeaf.value)
                          : ''
                      }
                      placeholder="Comparison value..."
                      onChange={(e) => {
                        if (!isLeaf) return;
                        const raw = e.target.value;
                        const nextVal =
                          firstLeaf.operator === 'in' || firstLeaf.operator === 'not_in'
                            ? raw.split(',').map((s) => s.trim()).filter(Boolean)
                            : raw;
                        updateRule(rule.id, {
                          conditions: { all: [{ ...firstLeaf, value: nextVal }] },
                        });
                      }}
                      className="px-2 py-1.5 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-50"
                    />
                  </div>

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
    return (
      <div className="space-y-4">
        {unmappedRequired.length > 0 && (
          <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-300 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">
                {unmappedRequired.length} mandatory external target column(s) are not yet mapped for outbound writes
              </div>
              <div className="mt-1 font-mono text-[11px]">
                {unmappedRequired.map((c) => `${c.systemName}.${c.objectName}.${c.columnName}`).join(', ')}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            <span className="font-mono tabular-nums">{externalColumns.length}</span> discovered target columns across Elite 3E, Bridger, SharePoint, iManage, and NEXL.
          </div>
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
                {draft.mappings.length === 0 ? (
                  <tr>
                    <td colSpan={isEditable ? 7 : 6} className="p-6 text-center text-slate-500">
                      No integration column mappings defined for this version.
                    </td>
                  </tr>
                ) : (
                  draft.mappings.map((m) => (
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
              {draft.fields.map((f) => (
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
          Role-level initiation, visibility, drafting, approval, and configuration permissions for this category (including Executive Assistant).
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
