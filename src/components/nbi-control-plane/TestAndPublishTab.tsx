import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  Play,
  Power,
  Save,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type {
  ExternalSystemColumn,
  NbiCategoryPermission,
  NbiCategoryStatus,
  NbiCategoryVersion,
  NbiExternalSystem,
  NbiFieldDefinition,
  NbiRuleConditionGroup,
  NbiRuleLeafCondition,
} from '../../types/nbiControlPlane';
import type { EditorTabId } from './ControlPlaneEditorTabs';
import { DryRunSimulatorPanel } from './DryRunSimulatorPanel';
import { formatCategoryStatusLabel } from './types';

interface TestAndPublishTabProps {
  userId: string;
  categoryCode: string;
  categoryName: string;
  categoryStatus: NbiCategoryStatus;
  draft: NbiCategoryVersion;
  baseVersion: NbiCategoryVersion | null;
  fieldDefinitions: NbiFieldDefinition[];
  unmappedRequired: ExternalSystemColumn[];
  permissions: NbiCategoryPermission[];
  canManage: boolean;
  isDraftEditable: boolean;
  isEditingFromPublished: boolean;
  hasStagedChanges: boolean;
  nextVersionLabel: string;
  makerCheckerRequired: boolean;
  isSameMaker: boolean;
  busy: boolean;
  onJumpToTab: (tab: EditorTabId) => void;
  onOpenDraftPreview: () => void;
  onSaveDraft: () => void;
  onSubmitOrPublish: () => void;
  onApprovePublish: () => void;
  onOpenRejectModal: () => void;
  onActivateCategory: (reason: string) => Promise<void>;
}

const EXTERNAL_SYSTEMS: Array<[NbiExternalSystem, string]> = [
  ['elite_3e', 'Elite 3E'],
  ['bridger', 'Bridger Insight'],
  ['sharepoint', 'SharePoint (NBI-Arc)'],
  ['nexl', 'NEXL CRM'],
];

const STANDARD_RULE_FIELDS = new Set([
  'client_type',
  'jurisdiction',
  'urgency_flag',
  'is_urgent',
  'handles_escrow_or_client_funds',
  'new_party_role',
  'change_type',
  'kyc_review_cycle',
  'existing_matter_number',
  'trust_balance_aed',
  'legal_hold_active',
  'request_type',
]);

function collectRuleFormFields(group?: NbiRuleConditionGroup): string[] {
  if (!group) return [];
  const out: string[] = [];
  const visit = (item: NbiRuleLeafCondition | NbiRuleConditionGroup) => {
    if ('field' in item) {
      if (item.source === 'form' && item.field) out.push(item.field);
    } else {
      for (const child of item.all ?? []) visit(child);
      for (const child of item.any ?? []) visit(child);
    }
  };
  for (const child of group.all ?? []) visit(child);
  for (const child of group.any ?? []) visit(child);
  return out;
}

interface CheckItem {
  id: string;
  status: 'pass' | 'warn' | 'blocker';
  title: string;
  detail: string;
  jumpTab?: EditorTabId;
  jumpLabel?: string;
}

export function computeReadinessSummary(params: {
  draft: NbiCategoryVersion;
  fieldDefinitions: NbiFieldDefinition[];
  unmappedRequired: ExternalSystemColumn[];
  permissions: NbiCategoryPermission[];
  categoryStatus: NbiCategoryStatus;
}): { checks: CheckItem[]; warningCount: number; blockerCount: number } {
  const { draft, fieldDefinitions, unmappedRequired, permissions, categoryStatus } = params;
  const checks: CheckItem[] = [];
  const defByKey = new Map(fieldDefinitions.map((d) => [d.fieldKey, d]));
  const fieldKeySet = new Set(draft.fields.map((f) => f.fieldKey));

  const visibleFields = draft.fields.filter((f) => f.isVisible);
  checks.push({
    id: 'visible_fields',
    status: visibleFields.length > 0 ? 'pass' : 'blocker',
    title: visibleFields.length > 0 ? `${visibleFields.length} visible intake field(s)` : 'No visible intake fields',
    detail:
      visibleFields.length > 0
        ? `${draft.fields.filter((f) => f.isMandatory).length} marked mandatory.`
        : 'Add at least one visible field so requesters can submit this category.',
    jumpTab: visibleFields.length === 0 ? 'fields' : undefined,
    jumpLabel: 'Fix in 1. Fields',
  });

  const emptyDropdowns = draft.fields
    .filter((f) => f.isVisible)
    .map((f) => defByKey.get(f.fieldKey))
    .filter((def): def is NbiFieldDefinition => {
      if (!def) return false;
      return (
        (def.fieldType === 'select' || def.fieldType === 'multiselect') &&
        (!def.options || def.options.length === 0)
      );
    });
  checks.push({
    id: 'empty_dropdowns',
    status: emptyDropdowns.length > 0 ? 'warn' : 'pass',
    title:
      emptyDropdowns.length > 0
        ? `${emptyDropdowns.length} dropdown field(s) have no options`
        : 'All dropdown fields have options',
    detail:
      emptyDropdowns.length > 0
        ? `Empty: ${emptyDropdowns.map((d) => d.fieldKey).slice(0, 5).join(', ')}`
        : 'Static selects and pickers are ready to render.',
    jumpTab: emptyDropdowns.length > 0 ? 'fields' : undefined,
    jumpLabel: 'Edit in 1. Fields',
  });

  const danglingRules: string[] = [];
  for (const r of draft.rules) {
    if (!r.isActive) continue;
    const refs = [
      ...collectRuleFormFields(r.conditions),
      ...(r.actions.fieldKeys ?? []),
    ];
    const missing = refs.filter((k) => !fieldKeySet.has(k) && !STANDARD_RULE_FIELDS.has(k));
    if (missing.length > 0) {
      danglingRules.push(`${r.name} (${Array.from(new Set(missing)).join(', ')})`);
    }
  }
  checks.push({
    id: 'rule_refs',
    status: danglingRules.length > 0 ? 'warn' : 'pass',
    title:
      danglingRules.length > 0
        ? `${danglingRules.length} rule(s) reference missing field(s)`
        : 'All active rules match valid fields',
    detail:
      danglingRules.length > 0
        ? danglingRules.slice(0, 2).join('; ')
        : `${draft.rules.filter((r) => r.isActive).length} active rule(s) checked.`,
    jumpTab: danglingRules.length > 0 ? 'rules' : undefined,
    jumpLabel: 'Review in 2. Rules',
  });

  // Compute unmapped required columns live against current draft.mappings across all external systems
  const mappedOutboundCols = new Set(
    draft.mappings
      .filter((m) => m.direction === 'outbound_write' || m.direction === 'bidirectional')
      .map((m) => `${m.systemName}:${m.objectName}:${m.columnName}`.toLowerCase())
  );
  const stillUnmapped = unmappedRequired.filter(
    (c) =>
      c.systemName !== 'imanage' &&
      !mappedOutboundCols.has(`${c.systemName}:${c.objectName}:${c.columnName}`.toLowerCase())
  );
  const inScopeMappingCount = draft.mappings.filter((m) => m.systemName !== 'imanage').length;
  checks.push({
    id: 'mappings',
    status: stillUnmapped.length > 0 ? 'warn' : 'pass',
    title:
      stillUnmapped.length > 0
        ? `${stillUnmapped.length} required external column(s) unmapped`
        : 'All required external columns mapped',
    detail:
      stillUnmapped.length > 0
        ? stillUnmapped.map((c) => `${c.systemName}.${c.objectName}.${c.columnName}`).slice(0, 4).join(', ')
        : `${inScopeMappingCount} total mapping(s) configured.`,
    jumpTab: stillUnmapped.length > 0 ? 'mappings' : undefined,
    jumpLabel: 'Map in 5. 3E Mapping',
  });

  const initiatorCount = permissions.filter((p) => p.canInitiate).length;
  checks.push({
    id: 'initiators',
    status: initiatorCount > 0 ? 'pass' : 'warn',
    title:
      initiatorCount > 0
        ? `${initiatorCount} role(s) can initiate requests`
        : 'No roles allowed to initiate requests',
    detail:
      initiatorCount > 0
        ? 'Users in those roles will see this category when active.'
        : 'Enable Initiate for at least one role before activating.',
    jumpTab: initiatorCount === 0 ? 'permissions' : undefined,
    jumpLabel: 'Set in 6. Roles',
  });

  checks.push({
    id: 'status',
    status: categoryStatus === 'active' ? 'pass' : 'warn',
    title:
      categoryStatus === 'active'
        ? 'Category status is Active'
        : `Category status is ${formatCategoryStatusLabel(categoryStatus)}`,
    detail:
      categoryStatus === 'active'
        ? 'New intake requests can use the published version.'
        : 'Even after publishing a version, requesters will not see this category until activated.',
  });

  const warningCount = checks.filter((c) => c.status === 'warn').length;
  const blockerCount = checks.filter((c) => c.status === 'blocker').length;
  return { checks, warningCount, blockerCount };
}

export function TestAndPublishTab({
  userId,
  categoryCode,
  categoryName,
  categoryStatus,
  draft,
  baseVersion,
  fieldDefinitions,
  unmappedRequired,
  permissions,
  canManage,
  isDraftEditable,
  isEditingFromPublished,
  hasStagedChanges,
  nextVersionLabel,
  makerCheckerRequired,
  isSameMaker,
  busy,
  onJumpToTab,
  onOpenDraftPreview,
  onSaveDraft,
  onSubmitOrPublish,
  onApprovePublish,
  onOpenRejectModal,
  onActivateCategory,
}: TestAndPublishTabProps) {
  const [previewSystem, setPreviewSystem] = useState<NbiExternalSystem>('elite_3e');
  const [activateReason, setActivateReason] = useState('Verified configuration and ready for intake.');
  const [activating, setActivating] = useState(false);

  const readiness = useMemo(
    () =>
      computeReadinessSummary({
        draft,
        fieldDefinitions,
        unmappedRequired,
        permissions,
        categoryStatus,
      }),
    [draft, fieldDefinitions, unmappedRequired, permissions, categoryStatus]
  );

  // What changed summary vs baseVersion
  const diffItems = useMemo(() => {
    if (!baseVersion) return [] as string[];
    const changes: string[] = [];

    const baseFields = new Map(baseVersion.fields.map((f) => [f.fieldKey, f]));
    const currFields = new Map(draft.fields.map((f) => [f.fieldKey, f]));
    const addedFields = draft.fields.filter((f) => !baseFields.has(f.fieldKey)).map((f) => f.fieldKey);
    const removedFields = baseVersion.fields.filter((f) => !currFields.has(f.fieldKey)).map((f) => f.fieldKey);
    let updatedFieldFlags = 0;
    for (const f of draft.fields) {
      const bf = baseFields.get(f.fieldKey);
      if (!bf) continue;
      if (
        bf.isVisible !== f.isVisible ||
        bf.isMandatory !== f.isMandatory ||
        bf.sectionTitle !== f.sectionTitle ||
        bf.displayOrder !== f.displayOrder ||
        bf.overrideLabelEn !== f.overrideLabelEn
      ) {
        updatedFieldFlags += 1;
      }
    }
    if (addedFields.length) changes.push(`Added ${addedFields.length} field(s): ${addedFields.slice(0, 6).join(', ')}`);
    if (removedFields.length) changes.push(`Removed ${removedFields.length} field(s): ${removedFields.slice(0, 6).join(', ')}`);
    if (updatedFieldFlags) changes.push(`Updated settings/order on ${updatedFieldFlags} existing field(s)`);

    const baseRules = new Map(baseVersion.rules.map((r) => [r.ruleKey, r]));
    const currRules = new Map(draft.rules.map((r) => [r.ruleKey, r]));
    const addedRules = draft.rules.filter((r) => !baseRules.has(r.ruleKey)).length;
    const removedRules = baseVersion.rules.filter((r) => !currRules.has(r.ruleKey)).length;
    const modifiedRules = draft.rules.filter((r) => {
      const br = baseRules.get(r.ruleKey);
      return br && JSON.stringify({ c: br.conditions, a: br.actions, on: br.isActive }) !== JSON.stringify({ c: r.conditions, a: r.actions, on: r.isActive });
    }).length;
    if (addedRules) changes.push(`Added ${addedRules} rule(s)`);
    if (removedRules) changes.push(`Removed ${removedRules} rule(s)`);
    if (modifiedRules) changes.push(`Modified ${modifiedRules} rule(s)`);

    const baseGates = new Map(baseVersion.gates.map((g) => [g.gateId, g]));
    const changedGates = draft.gates.filter((g) => {
      const bg = baseGates.get(g.gateId);
      return (
        bg &&
        (bg.isEnabled !== g.isEnabled ||
          bg.defaultHours !== g.defaultHours ||
          bg.highRiskHours !== g.highRiskHours ||
          bg.urgentHours !== g.urgentHours)
      );
    }).length;
    if (changedGates) changes.push(`Updated ${changedGates} gate setting(s) / SLA(s)`);

    if (JSON.stringify(baseVersion.approvals) !== JSON.stringify(draft.approvals)) {
      changes.push(`Updated approval stages (${baseVersion.approvals.length} -> ${draft.approvals.length})`);
    }

    const mappingKey = (m: NbiCategoryVersion['mappings'][number]) =>
      `${m.fieldKey}|${m.systemName}|${m.objectName}.${m.columnName}|${m.direction}`;
    const baseMaps = new Set(baseVersion.mappings.map(mappingKey));
    const currMaps = new Set(draft.mappings.map(mappingKey));
    let addedMaps = 0;
    let removedMaps = 0;
    for (const k of currMaps) if (!baseMaps.has(k)) addedMaps += 1;
    for (const k of baseMaps) if (!currMaps.has(k)) removedMaps += 1;
    if (addedMaps) changes.push(`Added ${addedMaps} integration mapping(s)`);
    if (removedMaps) changes.push(`Removed ${removedMaps} integration mapping(s)`);

    if (baseVersion.notes !== draft.notes) {
      changes.push('Updated version change notes');
    }

    return changes;
  }, [baseVersion, draft]);

  // Live outbound mapped payload preview computed straight from draft.mappings (no save required!)
  const livePayloadPreview = useMemo(() => {
    const grouped: Record<string, Record<string, string>> = {};
    for (const m of draft.mappings) {
      if (m.systemName !== previewSystem || m.direction === 'inbound_prefill') continue;
      if (!grouped[m.objectName]) grouped[m.objectName] = {};
      grouped[m.objectName][m.columnName] = `<sample:${m.fieldKey}>`;
    }
    return grouped;
  }, [draft.mappings, previewSystem]);

  const liveMappingCount = useMemo(
    () =>
      draft.mappings.filter(
        (m) => m.systemName === previewSystem && m.direction !== 'inbound_prefill'
      ).length,
    [draft.mappings, previewSystem]
  );

  async function handleActivate() {
    if (activateReason.trim().length < 5) return;
    setActivating(true);
    try {
      await onActivateCategory(activateReason.trim());
    } finally {
      setActivating(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* 1. Readiness Checklist + Publish Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pre-Publish Readiness Check
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Quick automated checks on your current draft before publishing live.
              </p>
            </div>
            <span
              className={`text-xs font-medium px-2.5 py-1 rounded border ${
                readiness.blockerCount > 0
                  ? 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                  : readiness.warningCount > 0
                    ? 'border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                    : 'border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              }`}
            >
              {readiness.blockerCount > 0
                ? `${readiness.blockerCount} blocker(s)`
                : readiness.warningCount > 0
                  ? `${readiness.warningCount} warning(s)`
                  : 'Ready to publish'}
            </span>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
            {readiness.checks.map((item) => (
              <div key={item.id} className="p-3 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5 min-w-0">
                  {item.status === 'pass' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : item.status === 'blocker' ? (
                    <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{item.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5 break-words">{item.detail}</div>
                  </div>
                </div>
                {item.jumpTab && item.jumpLabel && (
                  <button
                    type="button"
                    onClick={() => onJumpToTab(item.jumpTab!)}
                    className="text-[11px] font-medium text-[#1E3A5F] dark:text-sky-400 hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <span>{item.jumpLabel}</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {canManage && categoryStatus !== 'active' && (
            <div className="p-3 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex-1 min-w-[200px]">
                <div className="font-medium text-amber-900 dark:text-amber-200">
                  Activate "{categoryName}" for new requests
                </div>
                <input
                  type="text"
                  value={activateReason}
                  onChange={(e) => setActivateReason(e.target.value)}
                  placeholder="Audit reason (min 5 chars)..."
                  className="mt-1.5 w-full px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded"
                />
              </div>
              <button
                type="button"
                disabled={activating || activateReason.trim().length < 5}
                onClick={() => void handleActivate()}
                className="px-3.5 py-2 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
              >
                <Power className="w-3.5 h-3.5" />
                <span>{activating ? 'Activating...' : 'Activate Category'}</span>
              </button>
            </div>
          )}
        </div>

        {/* What Changed + Actions */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              What Changed
            </h3>
            {diffItems.length === 0 ? (
              <p className="text-xs text-slate-500">
                No unsaved edits staged on <span className="font-mono">{draft.versionLabel}</span> yet.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                {diffItems.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onOpenDraftPreview}
              className="w-full px-3.5 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Open Interactive Form Preview</span>
            </button>

            {isDraftEditable && (!isEditingFromPublished || hasStagedChanges) && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onSaveDraft}
                  className="w-full px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isEditingFromPublished ? `Save as ${nextVersionLabel} Draft` : 'Save Draft'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy || readiness.blockerCount > 0}
                  onClick={onSubmitOrPublish}
                  className="w-full px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {makerCheckerRequired ? <Send className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>
                    {makerCheckerRequired
                      ? isEditingFromPublished
                        ? `Submit ${nextVersionLabel} for Approval`
                        : 'Submit for Approval'
                      : isEditingFromPublished
                        ? `Publish ${nextVersionLabel}`
                        : 'Publish Version'}
                  </span>
                </button>
              </>
            )}

            {canManage && draft.status === 'pending_approval' && (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={busy || (makerCheckerRequired && isSameMaker)}
                  onClick={onApprovePublish}
                  className="w-full px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{makerCheckerRequired ? 'Approve & Publish' : 'Publish Version'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onOpenRejectModal}
                  className="w-full px-3.5 py-2 text-xs font-medium border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  Return to Draft
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2. Live Dry-Run Simulator (always evaluates unsaved draftCopy!) */}
      <DryRunSimulatorPanel
        userId={userId}
        versionId={draft.id}
        versionLabel={draft.versionLabel}
        categoryCode={categoryCode}
        draftVersion={draft}
        hasStagedChanges={hasStagedChanges}
      />

      {/* 3. Live Outbound Payload Preview (computed from unsaved draft.mappings) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Live Outbound Payload Preview
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Generated directly from your current draft mappings ({liveMappingCount} outbound field(s) for selected system).
            </p>
          </div>
          <select
            value={previewSystem}
            onChange={(e) => setPreviewSystem(e.target.value as NbiExternalSystem)}
            className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          >
            {EXTERNAL_SYSTEMS.map(([s, lbl]) => (
              <option key={s} value={s}>
                {lbl}
              </option>
            ))}
          </select>
        </div>

        {liveMappingCount === 0 ? (
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
            No outbound mappings configured for this system yet.{' '}
            <button
              type="button"
              onClick={() => onJumpToTab('mappings')}
              className="text-[#1E3A5F] dark:text-sky-400 font-medium hover:underline"
            >
              Go to 5. 3E Mapping
            </button>
          </div>
        ) : (
          <pre className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-[11px] font-mono overflow-x-auto max-h-56">
            {JSON.stringify(livePayloadPreview, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}
