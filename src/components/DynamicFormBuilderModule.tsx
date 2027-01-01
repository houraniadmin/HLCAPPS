import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  FileCode2,
  GitBranch,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { userHasAnyRole } from '../lib/roles';
import {
  DynamicFormSectionConfig,
  FormConfigVersion,
  GateSlaRule,
  Jurisdiction,
  RequestType,
} from '../types/domain';
import type {
  ExternalSystemColumn,
  NbiCategoryPermission,
  NbiCategoryVersion,
  NbiFieldDefinition,
} from '../types/nbiControlPlane';
import { CategoryRegistryDashboard } from './nbi-control-plane/CategoryRegistryDashboard';
import { ControlPlaneEditorTabs, type EditorTabId } from './nbi-control-plane/ControlPlaneEditorTabs';
import { DraftIntakePreviewModal } from './nbi-control-plane/DraftIntakePreviewModal';
import { Elite3EFieldBrowserModal } from './nbi-control-plane/Elite3EFieldBrowserModal';
import { resolveSectionKeyForTitle } from './nbi-intake/ControlPlaneFieldsRenderer';
import { computeReadinessSummary, TestAndPublishTab } from './nbi-control-plane/TestAndPublishTab';
import {
  formatCategoryStatusLabel,
  formatVersionStatusLabel,
  type CategoriesListResponse,
  type CategoryDetailResponse,
  type CategorySummaryItem,
  type UnmappedRequiredResponse,
} from './nbi-control-plane/types';

interface DynamicFormBuilderModuleProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

const ALL_REQUEST_TYPES: Array<[RequestType, string]> = [
  ['new_client', 'New Client'],
  ['new_matter_existing_client', 'New Matter (Existing)'],
  ['new_party_added', 'New Party Added'],
  ['change_scope_ownership', 'Scope / Ownership Change'],
  ['matter_reopening', 'Matter Reopening'],
  ['lateral_hire_screening', 'Lateral Hire Screening'],
  ['periodic_kyc_review', 'Periodic KYC Review'],
  ['matter_closure', 'Matter Closure'],
];

const ALL_JURISDICTIONS: Array<[Jurisdiction, string]> = [
  ['onshore', 'UAE Onshore'],
  ['DIFC', 'DIFC'],
  ['ADGM', 'ADGM'],
  ['KSA', 'KSA'],
  ['other', 'Foreign / Other'],
];

const EDITOR_TABS: Array<[EditorTabId, string]> = [
  ['fields', '1. Fields'],
  ['rules', '2. Rules'],
  ['gates', '3. Gates'],
  ['approvals', '4. Approvals'],
  ['mappings', '5. 3E Mapping'],
  ['permissions', '6. Roles'],
  ['test', '7. Test & Publish'],
];

export function DynamicFormBuilderModule({ data, onRefresh }: DynamicFormBuilderModuleProps) {
  const [viewMode, setViewMode] = useState<'control_plane' | 'legacy'>('control_plane');
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);

  // ==================== NBI Control Plane State (wf-v2.2) ====================
  const [categories, setCategories] = useState<CategorySummaryItem[]>([]);
  const [cpCanManage, setCpCanManage] = useState(false);
  const [cpShowArabic, setCpShowArabic] = useState(false);
  const [cpMakerCheckerRequired, setCpMakerCheckerRequired] = useState(false);
  const [cpLoading, setCpLoading] = useState(false);
  const [cpStorageMode, setCpStorageMode] = useState<'postgres' | 'local_preview' | null>(null);
  const [cpStorageWarning, setCpStorageWarning] = useState<string | null>(null);
  const [cpMigrationFile, setCpMigrationFile] = useState<string>('0031_nbi_control_plane.sql');

  const [selectedCatId, setSelectedCatId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CategoryDetailResponse | null>(null);
  const [selectedVerId, setSelectedVerId] = useState<string | null>(null);
  const [draftCopy, setDraftCopy] = useState<NbiCategoryVersion | null>(null);
  const [permCopy, setPermCopy] = useState<NbiCategoryPermission[]>([]);
  const [unmappedCols, setUnmappedCols] = useState<ExternalSystemColumn[]>([]);
  const [editorTab, setEditorTab] = useState<EditorTabId>('fields');
  const [cpBusy, setCpBusy] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [showDeleteDraftModal, setShowDeleteDraftModal] = useState(false);
  const [deleteDraftReason, setDeleteDraftReason] = useState('');
  const [showRollbackModal, setShowRollbackModal] = useState(false);
  const [rollbackReason, setRollbackReason] = useState('');
  const [show3EBrowser, setShow3EBrowser] = useState(false);
  const [showDraftPreview, setShowDraftPreview] = useState(false);
  const [livePickers, setLivePickers] = useState<{
    partners: Array<{ id: string; name: string }>;
    timekeepers: Array<{ id: string; name: string }>;
    countries: Array<{ code: string; name: string }>;
    partyRoles: Array<{ value: string; label: string }>;
  } | null>(null);

  useEffect(() => {
    if (!showDraftPreview) return;
    let active = true;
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
        // Fallback to locally loaded personas / 3E catalog snapshot
      });
    return () => {
      active = false;
    };
  }, [showDraftPreview, data.activeUser.id]);

  const loadCategories = useCallback(async () => {
    setCpLoading(true);
    try {
      const res = await apiRequest<CategoriesListResponse>(
        '/api/nbi-control-plane/categories',
        data.activeUser.id
      );
      setCategories(res.categories);
      setCpCanManage(res.canManage);
      setCpShowArabic(false);
      setCpMakerCheckerRequired(Boolean(res.makerCheckerRequired));
      setCpStorageMode(res.storageMode ?? 'local_preview');
      setCpStorageWarning(res.storageWarning ?? null);
      if (res.migrationFile) setCpMigrationFile(res.migrationFile);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpLoading(false);
    }
  }, [data.activeUser.id]);

  const loadCategoryDetail = useCallback(
    async (categoryId: string, preferredVerId?: string) => {
      setCpLoading(true);
      setFeedback(null);
      try {
        const res = await apiRequest<CategoryDetailResponse>(
          `/api/nbi-control-plane/categories/${encodeURIComponent(categoryId)}`,
          data.activeUser.id
        );
        setDetail(res);
        setCpCanManage(res.canManage);
        setCpShowArabic(false);
        setCpMakerCheckerRequired(Boolean(res.makerCheckerRequired));
        setPermCopy(structuredClone(res.permissions));

        const chosen =
          (preferredVerId ? res.versions.find((v) => v.id === preferredVerId) : undefined) ??
          res.versions.find((v) => v.status === 'draft' || v.status === 'pending_approval') ??
          res.versions.find((v) => v.id === res.category.activeVersionId) ??
          res.versions[0];

        if (chosen) {
          setSelectedVerId(chosen.id);
          setDraftCopy(structuredClone(chosen));
          apiRequest<UnmappedRequiredResponse>(
            `/api/nbi-control-plane/versions/${encodeURIComponent(chosen.id)}/unmapped-required`,
            data.activeUser.id
          )
            .then((u) => setUnmappedCols(u.unmapped.filter((c) => String(c.systemName).toLowerCase().trim() !== 'imanage')))
            .catch(() => setUnmappedCols([]));
        } else {
          setSelectedVerId(null);
          setDraftCopy(null);
          setUnmappedCols([]);
        }
      } catch (err) {
        setFeedback({ type: 'error', msg: (err as Error).message });
      } finally {
        setCpLoading(false);
      }
    },
    [data.activeUser.id]
  );

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  function openCategory(catId: string) {
    setSelectedCatId(catId);
    setEditorTab('fields');
    void loadCategoryDetail(catId);
  }

  function backToRegistry() {
    setSelectedCatId(null);
    setDetail(null);
    setDraftCopy(null);
    setSelectedVerId(null);
    void loadCategories();
  }

  function handleSelectVersion(verId: string) {
    if (!detail) return;
    const found = detail.versions.find((v) => v.id === verId);
    if (!found) return;
    setSelectedVerId(found.id);
    setDraftCopy(structuredClone(found));
    apiRequest<UnmappedRequiredResponse>(
      `/api/nbi-control-plane/versions/${encodeURIComponent(found.id)}/unmapped-required`,
      data.activeUser.id
    )
      .then((u) => setUnmappedCols(u.unmapped.filter((c) => String(c.systemName).toLowerCase().trim() !== 'imanage')))
      .catch(() => setUnmappedCols([]));
  }

  async function saveStagedVersion(mode: 'save' | 'submit' | 'publish') {
    if (!detail || !draftCopy) return;
    setCpBusy(true);
    setFeedback(null);
    try {
      const wasPublishedOrHistorical = draftCopy.status !== 'draft';
      const sourceLabel = draftCopy.versionLabel;
      let targetVersionId = draftCopy.id;
      let targetLabel = draftCopy.versionLabel;

      if (wasPublishedOrHistorical) {
        const openPending = detail.versions.find((v) => v.status === 'pending_approval');
        if (openPending) {
          setFeedback({
            type: 'error',
            msg: `Version ${openPending.versionLabel} is currently pending approval. Review or return it to draft before saving new edits.`,
          });
          return;
        }
        const openDraft = detail.versions.find((v) => v.status === 'draft');
        if (openDraft && openDraft.id !== draftCopy.id) {
          setFeedback({
            type: 'error',
            msg: `Draft ${openDraft.versionLabel} is already open for this category. Switch to ${openDraft.versionLabel} to continue editing or submit it first.`,
          });
          return;
        }

        const cloned = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
          `/api/nbi-control-plane/categories/${encodeURIComponent(detail.category.id)}/versions/draft`,
          data.activeUser.id,
          {
            method: 'POST',
            body: JSON.stringify({
              sourceVersionId: draftCopy.id,
              notes:
                draftCopy.notes && draftCopy.notes !== detail.versions.find((v) => v.id === draftCopy.id)?.notes
                  ? draftCopy.notes
                  : `Draft created from ${draftCopy.versionLabel}`,
            }),
          }
        );
        targetVersionId = cloned.version.id;
        targetLabel = cloned.version.versionLabel;
      }

      const payloadFields = wasPublishedOrHistorical
        ? draftCopy.fields.map((f) => ({ ...f, id: '', categoryVersionId: targetVersionId }))
        : draftCopy.fields;
      const payloadRules = wasPublishedOrHistorical
        ? draftCopy.rules.map((r) => ({ ...r, id: '', categoryVersionId: targetVersionId }))
        : draftCopy.rules;
      const payloadGates = wasPublishedOrHistorical
        ? draftCopy.gates.map((g) => ({ ...g, id: '', categoryVersionId: targetVersionId }))
        : draftCopy.gates;
      const payloadApprovals = wasPublishedOrHistorical
        ? draftCopy.approvals.map((a) => ({ ...a, id: '', categoryVersionId: targetVersionId }))
        : draftCopy.approvals;
      const payloadMappings = wasPublishedOrHistorical
        ? draftCopy.mappings.map((m) => ({ ...m, id: '', categoryVersionId: targetVersionId }))
        : draftCopy.mappings;

      const saved = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(targetVersionId)}`,
        data.activeUser.id,
        {
          method: 'PUT',
          body: JSON.stringify({
            notes: draftCopy.notes,
            wizardSteps: draftCopy.wizardSteps,
            fields: payloadFields,
            rules: payloadRules,
            gates: payloadGates,
            approvals: payloadApprovals,
            mappings: payloadMappings,
          }),
        }
      );

      if (mode === 'publish') {
        const submitted = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
          `/api/nbi-control-plane/versions/${encodeURIComponent(saved.version.id)}/submit`,
          data.activeUser.id,
          { method: 'POST' }
        );
        const published = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
          `/api/nbi-control-plane/versions/${encodeURIComponent(submitted.version.id)}/approve-publish`,
          data.activeUser.id,
          { method: 'POST' }
        );
        setDraftCopy(structuredClone(published.version));
        await loadCategoryDetail(published.version.categoryId, published.version.id);
        setFeedback({
          type: 'success',
          msg: wasPublishedOrHistorical
            ? `Published new version ${published.version.versionLabel}. Previous version ${sourceLabel} is retired for new requests while in-flight requests remain pinned.`
            : `Published ${published.version.versionLabel}. New requests immediately use this version.`,
        });
        onRefresh();
      } else if (mode === 'submit') {
        const submitted = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
          `/api/nbi-control-plane/versions/${encodeURIComponent(saved.version.id)}/submit`,
          data.activeUser.id,
          { method: 'POST' }
        );
        setDraftCopy(structuredClone(submitted.version));
        await loadCategoryDetail(submitted.version.categoryId, submitted.version.id);
        setFeedback({
          type: 'success',
          msg: wasPublishedOrHistorical
            ? `Saved your edits into new version ${submitted.version.versionLabel} and submitted it for Maker-Checker approval. Live ${sourceLabel} remains unchanged until published.`
            : `Submitted ${submitted.version.versionLabel} for independent Maker-Checker approval.`,
        });
      } else {
        setDraftCopy(structuredClone(saved.version));
        await loadCategoryDetail(saved.version.categoryId, saved.version.id);
        setFeedback({
          type: 'success',
          msg: wasPublishedOrHistorical
            ? `Saved your edits as new draft ${targetLabel}. Live ${sourceLabel} remains unchanged until ${targetLabel} is published.`
            : `Saved draft ${saved.version.versionLabel}.`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleCloneDraft() {
    if (!detail) return;
    setCpBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
        `/api/nbi-control-plane/categories/${encodeURIComponent(detail.category.id)}/versions/draft`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({
            sourceVersionId: selectedVerId ?? undefined,
          }),
        }
      );
      await loadCategoryDetail(detail.category.id, res.version.id);
      setFeedback({
        type: 'success',
        msg: `Opened editable draft ${res.version.versionLabel}. Published versions remain immutable for running requests.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleSaveDraft() {
    await saveStagedVersion('save');
  }

  async function handleSubmitDraft() {
    await saveStagedVersion(cpMakerCheckerRequired ? 'submit' : 'publish');
  }

  function handleDiscardStagedEdits() {
    if (!detail || !draftCopy) return;
    const orig = detail.versions.find((v) => v.id === draftCopy.id);
    if (orig) {
      setDraftCopy(structuredClone(orig));
      setFeedback({ type: 'success', msg: `Discarded unsaved edits and reverted view to ${orig.versionLabel}.` });
    }
  }

  async function handleApprovePublish() {
    if (!draftCopy) return;
    setCpBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(draftCopy.id)}/approve-publish`,
        data.activeUser.id,
        { method: 'POST' }
      );
      await loadCategoryDetail(res.version.categoryId, res.version.id);
      setFeedback({
        type: 'success',
        msg: `Published ${res.version.versionLabel} via Maker-Checker approval. In-flight requests remain pinned to their original version.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleRejectDraft() {
    if (!draftCopy || rejectReason.trim().length < 5) return;
    setCpBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; version: NbiCategoryVersion }>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(draftCopy.id)}/reject`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({ reason: rejectReason.trim() }),
        }
      );
      setShowRejectModal(false);
      setRejectReason('');
      await loadCategoryDetail(res.version.categoryId, res.version.id);
      setFeedback({ type: 'success', msg: `Returned ${res.version.versionLabel} to draft.` });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleRollbackVersion() {
    if (!detail || !draftCopy) return;
    if (rollbackReason.trim().length < 5) {
      setFeedback({ type: 'error', msg: 'Provide an audit reason of at least 5 characters.' });
      return;
    }
    setCpBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        version: NbiCategoryVersion;
        sourceVersionLabel: string;
        previousActiveVersionLabel: string | null;
        mode: 'published' | 'pending_approval';
      }>(
        `/api/nbi-control-plane/versions/${encodeURIComponent(draftCopy.id)}/rollback`,
        data.activeUser.id,
        {
          method: 'POST',
          body: JSON.stringify({ reason: rollbackReason.trim() }),
        }
      );
      setShowRollbackModal(false);
      setRollbackReason('');
      await loadCategories();
      await loadCategoryDetail(res.version.categoryId, res.version.id);
      setFeedback({
        type: 'success',
        msg:
          res.mode === 'published'
            ? `Restored ${res.sourceVersionLabel} as new published version ${res.version.versionLabel}. Previous version ${res.previousActiveVersionLabel ?? ''} is retired; in-flight requests remain pinned.`
            : `Created rollback version ${res.version.versionLabel} from ${res.sourceVersionLabel} and submitted for Maker-Checker approval.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleSavePermissions() {
    if (!detail) return;
    setCpBusy(true);
    setFeedback(null);
    try {
      await apiRequest(
        `/api/nbi-control-plane/categories/${encodeURIComponent(detail.category.id)}/permissions`,
        data.activeUser.id,
        {
          method: 'PUT',
          body: JSON.stringify({
            rows: permCopy.map((p) => ({
              role: p.role,
              canInitiate: p.canInitiate,
              canView: p.canView,
              canEditDraft: p.canEditDraft,
              canSubmit: p.canSubmit,
              canApprove: p.canApprove,
              canManageConfig: p.canManageConfig,
            })),
          }),
        }
      );
      setFeedback({ type: 'success', msg: 'Saved category role permissions.' });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleDeleteDraftVersion() {
    if (!detail || !draftCopy) return;
    if (deleteDraftReason.trim().length < 5) {
      setFeedback({ type: 'error', msg: 'Provide an audit reason of at least 5 characters.' });
      return;
    }
    setCpBusy(true);
    setFeedback(null);
    try {
      const deletedLabel = draftCopy.versionLabel;
      const catId = detail.category.id;
      await apiRequest(
        `/api/nbi-control-plane/versions/${encodeURIComponent(draftCopy.id)}`,
        data.activeUser.id,
        {
          method: 'DELETE',
          body: JSON.stringify({ reason: deleteDraftReason.trim() }),
        }
      );
      setShowDeleteDraftModal(false);
      setDeleteDraftReason('');
      setFeedback({ type: 'success', msg: `Deleted draft version ${deletedLabel}.` });
      await loadCategories();
      await loadCategoryDetail(catId);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setCpBusy(false);
    }
  }

  async function handleActivateCategory(reason: string) {
    if (!detail) return;
    setFeedback(null);
    try {
      await apiRequest(
        `/api/nbi-control-plane/categories/${encodeURIComponent(detail.category.id)}/status`,
        data.activeUser.id,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: 'active', reason }),
        }
      );
      setFeedback({
        type: 'success',
        msg: `Activated "${detail.category.name}". New intake requests can now use the published version.`,
      });
      await loadCategories();
      await loadCategoryDetail(detail.category.id, selectedVerId ?? undefined);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    }
  }

  const baseVersion = detail && draftCopy ? detail.versions.find((v) => v.id === draftCopy.id) ?? null : null;
  const existingDraftVersion =
    detail && draftCopy
      ? detail.versions.find((v) => v.status === 'draft' && v.id !== draftCopy.id) ?? null
      : null;
  const existingPendingVersion =
    detail && draftCopy
      ? detail.versions.find((v) => v.status === 'pending_approval' && v.id !== draftCopy.id) ?? null
      : null;
  const isEditingFromPublished = Boolean(
    draftCopy && draftCopy.status !== 'draft' && draftCopy.status !== 'pending_approval'
  );
  const nextVersionNum = detail
    ? Math.max(0, ...detail.versions.map((v) => v.versionNumber)) + 1
    : 2;
  const nextVersionLabel = `v${nextVersionNum}.0`;
  const hasStagedChanges = Boolean(
    baseVersion &&
      draftCopy &&
      JSON.stringify({
        notes: draftCopy.notes,
        wizardSteps: draftCopy.wizardSteps ?? null,
        fields: draftCopy.fields,
        rules: draftCopy.rules,
        gates: draftCopy.gates,
        approvals: draftCopy.approvals,
        mappings: draftCopy.mappings,
      }) !==
        JSON.stringify({
          notes: baseVersion.notes,
          wizardSteps: baseVersion.wizardSteps ?? null,
          fields: baseVersion.fields,
          rules: baseVersion.rules,
          gates: baseVersion.gates,
          approvals: baseVersion.approvals,
          mappings: baseVersion.mappings,
        })
  );
  const isDraftEditable = Boolean(
    cpCanManage &&
      draftCopy &&
      draftCopy.status !== 'pending_approval' &&
      !(isEditingFromPublished && (existingPendingVersion || existingDraftVersion))
  );
  const isSameMaker = Boolean(draftCopy && draftCopy.draftedBy === data.activeUser.id);
  const readinessSummary =
    detail && draftCopy
      ? computeReadinessSummary({
          draft: draftCopy,
          fieldDefinitions: detail.fieldDefinitions,
          unmappedRequired: unmappedCols,
          permissions: permCopy,
          categoryStatus: detail.category.status,
        })
      : { checks: [], warningCount: 0, blockerCount: 0 };
  const liveUnmappedCount = draftCopy
    ? unmappedCols.filter(
        (c) =>
          c.systemName !== 'imanage' &&
          !draftCopy.mappings.some(
            (m) =>
              (m.direction === 'outbound_write' || m.direction === 'bidirectional') &&
              m.systemName.toLowerCase() === c.systemName.toLowerCase() &&
              m.objectName.toLowerCase() === c.objectName.toLowerCase() &&
              m.columnName.toLowerCase() === c.columnName.toLowerCase()
          )
      ).length
    : 0;
  const activeTabIndex = EDITOR_TABS.findIndex(([id]) => id === editorTab);
  const prevTab = activeTabIndex > 0 ? EDITOR_TABS[activeTabIndex - 1] : null;
  const nextTab = activeTabIndex >= 0 && activeTabIndex < EDITOR_TABS.length - 1 ? EDITOR_TABS[activeTabIndex + 1] : null;

  // ==================== Legacy Form & Global SLAs State (Preserved) ====================
  const activeForm = data.formConfigs.find((f) => f.status === 'published') ?? data.formConfigs[0];
  const activeWf = data.workflowConfigs.find((w) => w.status === 'published') ?? data.workflowConfigs[0];
  const [formName, setFormName] = useState(activeForm?.name ?? 'Hourani Partners Master NBI Dynamic Form');
  const [formDesc, setFormDesc] = useState(activeForm?.description ?? '');
  const [sections, setSections] = useState<DynamicFormSectionConfig[]>(() =>
    structuredClone(activeForm?.sections ?? [])
  );
  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [newSectionJur, setNewSectionJur] = useState<Jurisdiction | 'any'>('any');
  const [newSectionType, setNewSectionType] = useState<RequestType | 'any'>('any');
  const [gateSlas, setGateSlas] = useState<GateSlaRule[]>(() => structuredClone(activeWf?.gateSlas ?? []));
  const [recheckAgeLimitDays, setRecheckAgeLimitDays] = useState(activeWf?.recheckAgeLimitDays ?? 30);
  const [autoSuspendUrgent, setAutoSuspendUrgent] = useState(activeWf?.autoSuspendUrgentOpening ?? true);
  const [legacyBusy, setLegacyBusy] = useState(false);

  const canEditLegacy = userHasAnyRole(data.activeUser, ['it_admin', 'compliance_mlro', 'general_counsel']);

  function addSection() {
    if (!newSectionTitle.trim()) return;
    const id = `sec-${Date.now().toString(36)}`;
    const fieldKey = newSectionTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    setSections((prev) => [
      ...prev,
      {
        id,
        title: newSectionTitle.trim(),
        description: 'Custom admin-configured conditional section.',
        order: prev.length + 1,
        condition: {
          ...(newSectionJur !== 'any' ? { jurisdictions: [newSectionJur] } : {}),
          ...(newSectionType !== 'any' ? { requestTypes: [newSectionType] } : {}),
        },
        fields: [
          {
            id: `fld-${Date.now().toString(36)}`,
            key: fieldKey || 'custom_detail',
            label: `${newSectionTitle.trim()} Details`,
            type: 'text',
            required: false,
            placeholder: 'Enter compliance or matter details...',
          },
        ],
      },
    ]);
    setNewSectionTitle('');
  }

  async function publishFormConfig(status: 'draft' | 'published') {
    setFeedback(null);
    setLegacyBusy(true);
    try {
      const nextVer = `form-v2.${data.formConfigs.length + 1}`;
      await apiRequest('/api/config/forms', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ version: nextVer, name: formName, description: formDesc, status, sections }),
      });
      setFeedback({ type: 'success', msg: `Saved ${nextVer} (${status}) to PostgreSQL.` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setLegacyBusy(false);
    }
  }

  async function promoteDraft(fc: FormConfigVersion) {
    setFeedback(null);
    setLegacyBusy(true);
    try {
      await apiRequest('/api/config/forms', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          id: fc.id,
          version: fc.version,
          name: fc.name,
          description: fc.description,
          status: 'published',
          sections: fc.sections,
        }),
      });
      setFeedback({ type: 'success', msg: `Promoted ${fc.version} to Published.` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setLegacyBusy(false);
    }
  }

  async function saveWorkflowSlas() {
    setFeedback(null);
    setLegacyBusy(true);
    try {
      await apiRequest('/api/config/workflow-slas', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ recheckAgeLimitDays, autoSuspendUrgentOpening: autoSuspendUrgent, gateSlas }),
      });
      setFeedback({ type: 'success', msg: 'Updated G0-G8 SLA targets and G7 recheck age limit.' });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setLegacyBusy(false);
    }
  }

  async function runUrgentSweep() {
    setFeedback(null);
    setLegacyBusy(true);
    try {
      const res = await apiRequest<{ suspendedCount: number; suspendedRefs: string[] }>(
        '/api/workflow/check-urgent-expiries',
        data.activeUser.id,
        { method: 'POST' }
      );
      setFeedback({
        type: 'success',
        msg:
          res.suspendedCount > 0
            ? `Auto-suspended ${res.suspendedCount} overdue Urgent Opening request(s): ${res.suspendedRefs.join(', ')}`
            : 'Checked all Urgent Openings - none past regularization deadline.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setLegacyBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Top workspace header & view switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            NBI Control Plane
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {cpMakerCheckerRequired
              ? 'Backend-driven intake categories, Maker-Checker versioning, declarative rules, and Elite 3E mapping.'
              : 'Configure intake categories step-by-step (1-7), test unsaved drafts live, and publish new versions.'}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('control_plane')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'control_plane'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Intake Categories
          </button>
          <button
            type="button"
            onClick={() => setViewMode('legacy')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'legacy'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Legacy Form & Global SLAs
          </button>
        </div>
      </div>

      {cpStorageMode === 'local_preview' && (
        <div className="p-3 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            {cpStorageWarning && !/does not exist|relation/i.test(cpStorageWarning) ? (
              <>
                PostgreSQL sync unavailable ({cpStorageWarning}) — showing local preview until reconnected.
              </>
            ) : (
              <>
                Database migration <span className="font-mono font-semibold">{cpMigrationFile}</span> pending (note: <span className="font-mono">0030</span> slot is already used by intake encryption &amp; retention) - showing local seeded v1.0 preview for all 8 categories until the migration is applied.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => void loadCategories()}
            className="px-2.5 py-1 rounded border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-[11px] font-medium shrink-0"
          >
            Retry Sync
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span>{feedback.msg}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 opacity-70 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ==================== CONTROL PLANE VIEW ==================== */}
      {viewMode === 'control_plane' && !selectedCatId && (
        <CategoryRegistryDashboard
          userId={data.activeUser.id}
          categories={categories}
          canManage={cpCanManage}
          loading={cpLoading}
          makerCheckerRequired={cpMakerCheckerRequired}
          onRefresh={() => void loadCategories()}
          onOpenCategory={openCategory}
          onFeedback={setFeedback}
        />
      )}

      {viewMode === 'control_plane' && selectedCatId && detail && draftCopy && (
        <div className="space-y-5">
          {/* Category Detail Header & Maker-Checker Publish Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={backToRegistry}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 mb-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>All Intake Categories</span>
                </button>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {detail.category.name}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono">{detail.category.code}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatCategoryStatusLabel(detail.category.status)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{detail.category.inFlightCount} in-flight</span>
                  <span aria-hidden="true">·</span>
                  <span>Version {draftCopy.versionLabel} ({formatVersionStatusLabel(draftCopy.status)})</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select version"
                  value={selectedVerId ?? ''}
                  onChange={(e) => handleSelectVersion(e.target.value)}
                  className="px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                >
                  {detail.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.versionLabel} - {formatVersionStatusLabel(v.status)}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setShowDraftPreview(true)}
                  className="px-3.5 py-2 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-500 dark:text-sky-400 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Preview Form</span>
                </button>

                {cpCanManage &&
                  isEditingFromPublished &&
                  !hasStagedChanges &&
                  !existingDraftVersion &&
                  !existingPendingVersion && (
                    <button
                      type="button"
                      disabled={cpBusy}
                      onClick={handleCloneDraft}
                      className="px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>Clone to {nextVersionLabel}</span>
                    </button>
                  )}

                {cpCanManage &&
                  draftCopy.status === 'retired' &&
                  !(draftCopy.rejectionReason ?? '').startsWith('[DELETED_DRAFT]') &&
                  !hasStagedChanges && (
                    <button
                      type="button"
                      disabled={cpBusy || Boolean(existingDraftVersion || existingPendingVersion)}
                      title={
                        existingDraftVersion || existingPendingVersion
                          ? `Complete or discard ${existingDraftVersion?.versionLabel ?? existingPendingVersion?.versionLabel} before restoring ${draftCopy.versionLabel}`
                          : `Restore ${draftCopy.versionLabel} as new version ${nextVersionLabel}`
                      }
                      onClick={() => {
                        setRollbackReason('');
                        setShowRollbackModal(true);
                      }}
                      className="px-3.5 py-2 text-xs font-medium border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 rounded-md hover:bg-amber-100 dark:hover:bg-amber-900/40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restore {draftCopy.versionLabel}</span>
                    </button>
                  )}

                {cpCanManage &&
                  draftCopy.status === 'draft' &&
                  draftCopy.id !== detail.category.activeVersionId && (
                    <button
                      type="button"
                      disabled={cpBusy}
                      onClick={() => {
                        setDeleteDraftReason('');
                        setShowDeleteDraftModal(true);
                      }}
                      title={`Delete draft ${draftCopy.versionLabel}`}
                      className="px-3 py-2 text-xs font-medium border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 text-red-700 dark:text-red-300 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Draft</span>
                    </button>
                  )}

                {isDraftEditable && hasStagedChanges && (
                  <button
                    type="button"
                    disabled={cpBusy}
                    onClick={handleDiscardStagedEdits}
                    className="px-3 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Discard
                  </button>
                )}

                {isDraftEditable && (!isEditingFromPublished || hasStagedChanges) && (
                  <>
                    <button
                      type="button"
                      disabled={cpBusy}
                      onClick={handleSaveDraft}
                      className="px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isEditingFromPublished ? `Save as ${nextVersionLabel} Draft` : 'Save Draft'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={cpBusy}
                      onClick={handleSubmitDraft}
                      className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {cpMakerCheckerRequired ? <Send className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>
                        {cpMakerCheckerRequired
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

                {cpCanManage && draftCopy.status === 'pending_approval' && (
                  <>
                    <button
                      type="button"
                      disabled={cpBusy}
                      onClick={() => setShowRejectModal(true)}
                      className="px-3.5 py-2 text-xs font-medium border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0"
                    >
                      Return to Draft
                    </button>
                    <button
                      type="button"
                      disabled={cpBusy || (cpMakerCheckerRequired && isSameMaker)}
                      title={
                        cpMakerCheckerRequired && isSameMaker
                          ? 'Maker-Checker rule: a different administrator must approve and publish this draft.'
                          : 'Approve and publish this version'
                      }
                      onClick={handleApprovePublish}
                      className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{cpMakerCheckerRequired ? 'Approve & Publish' : 'Publish Version'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {cpCanManage && isEditingFromPublished && existingPendingVersion && (
              <div className="p-2.5 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Version <span className="font-mono font-semibold">{existingPendingVersion.versionLabel}</span> is currently pending approval. Publish or return it to draft before editing from {draftCopy.versionLabel}.
                </span>
                <button
                  type="button"
                  onClick={() => handleSelectVersion(existingPendingVersion.id)}
                  className="px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded hover:bg-amber-100/60"
                >
                  Open {existingPendingVersion.versionLabel}
                </button>
              </div>
            )}

            {cpCanManage && isEditingFromPublished && !existingPendingVersion && existingDraftVersion && (
              <div className="p-2.5 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Draft <span className="font-mono font-semibold">{existingDraftVersion.versionLabel}</span> is already open. Switch to it to edit and publish changes without overwriting live {draftCopy.versionLabel}.
                </span>
                <button
                  type="button"
                  onClick={() => handleSelectVersion(existingDraftVersion.id)}
                  className="px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded hover:bg-amber-100/60"
                >
                  Switch to {existingDraftVersion.versionLabel}
                </button>
              </div>
            )}

            {cpCanManage && isEditingFromPublished && !existingPendingVersion && !existingDraftVersion && (
              <div
                className={`p-2.5 rounded-md border text-xs flex flex-wrap items-center justify-between gap-2 ${
                  hasStagedChanges
                    ? 'border-[#1E3A5F]/30 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 text-[#1E3A5F] dark:text-sky-200'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 text-slate-600 dark:text-slate-300'
                }`}
              >
                <span>
                  {hasStagedChanges
                    ? cpMakerCheckerRequired
                      ? `Unpublished edits staged from ${draftCopy.versionLabel}. Live ${draftCopy.versionLabel} is unchanged — save or submit to create ${nextVersionLabel} for Maker-Checker approval.`
                      : `Unpublished edits staged from ${draftCopy.versionLabel}. Live ${draftCopy.versionLabel} is unchanged — save as draft or click Publish ${nextVersionLabel} to make it live.`
                    : `Editing enabled on live ${draftCopy.versionLabel}. Changes stay staged until you save or publish them as new version ${nextVersionLabel} (live ${draftCopy.versionLabel} is never modified in place).`}
                </span>
              </div>
            )}

            {cpMakerCheckerRequired && draftCopy.status === 'pending_approval' && isSameMaker && (
              <div className="p-2.5 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
                Maker-Checker control active: you drafted this version ({draftCopy.draftedByName}). An independent administrator must click Approve & Publish.
              </div>
            )}

            {draftCopy.rejectionReason && draftCopy.status === 'draft' && (
              <div className="p-2.5 rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
                Returned to draft: {draftCopy.rejectionReason}
              </div>
            )}

            {/* Version notes */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="md:col-span-2">
                <label className="block text-[11px] text-slate-500 mb-1">Version change notes</label>
                <input
                  type="text"
                  disabled={!isDraftEditable}
                  value={draftCopy.notes}
                  onChange={(e) => setDraftCopy((prev) => (prev ? { ...prev, notes: e.target.value } : prev))}
                  placeholder="Describe what changed in this version..."
                  className="w-full px-3 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              </div>
              <div className="text-[11px] text-slate-500 flex flex-col justify-end">
                <div>Drafted by: {draftCopy.draftedByName || draftCopy.draftedBy}</div>
                <div>
                  {draftCopy.approvedByName
                    ? `Approved by: ${draftCopy.approvedByName} · ${formatGstDateTime(draftCopy.approvedAt)}`
                    : `Updated: ${formatGstDateTime(draftCopy.updatedAt)}`}
                </div>
              </div>
            </div>
          </div>

          {/* 7-Step Guided Editor Bar */}
          <div className="border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
            <nav className="flex items-center gap-1 min-w-max" aria-label="Control plane editor steps">
              {EDITOR_TABS.map(([id, label]) => {
                let badge: string | null = null;
                let badgeTone = 'text-slate-500 bg-slate-100 dark:bg-slate-800 dark:text-slate-400';
                if (id === 'fields') {
                  const defByKey = new Map((detail?.fieldDefinitions ?? []).map((d) => [d.fieldKey, d]));
                  badge = String(
                    draftCopy.fields.filter((f) => cpShowArabic || !defByKey.get(f.fieldKey)?.isArabicField).length
                  );
                } else if (id === 'rules') badge = String(draftCopy.rules.length);
                else if (id === 'gates') badge = String(draftCopy.gates.filter((g) => g.isEnabled).length);
                else if (id === 'approvals') badge = String(draftCopy.approvals.filter((a) => a.isActive).length);
                else if (id === 'mappings') {
                  if (liveUnmappedCount > 0) {
                    badge = `${liveUnmappedCount}!`;
                    badgeTone = 'text-amber-800 bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300';
                  } else {
                    badge = String(draftCopy.mappings.filter((m) => m.systemName !== 'imanage').length);
                  }
                } else if (id === 'permissions') {
                  badge = String(permCopy.filter((p) => p.canInitiate).length);
                } else if (id === 'test') {
                  if (readinessSummary.blockerCount > 0) {
                    badge = `${readinessSummary.blockerCount}!`;
                    badgeTone = 'text-red-700 bg-red-100 dark:bg-red-950/60 dark:text-red-300';
                  } else if (readinessSummary.warningCount > 0) {
                    badge = `${readinessSummary.warningCount}`;
                    badgeTone = 'text-amber-800 bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300';
                  } else {
                    badge = 'OK';
                    badgeTone = 'text-emerald-700 bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300';
                  }
                }
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setEditorTab(id)}
                    className={`px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                      editorTab === id
                        ? 'border-[#1E3A5F] text-[#1E3A5F] dark:border-sky-400 dark:text-sky-400'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <span>{label}</span>
                    {badge && (
                      <span className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${badgeTone}`}>
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {editorTab === 'test' ? (
            <TestAndPublishTab
              userId={data.activeUser.id}
              categoryCode={detail.category.code}
              categoryName={detail.category.name}
              categoryStatus={detail.category.status}
              draft={draftCopy}
              baseVersion={baseVersion}
              fieldDefinitions={detail.fieldDefinitions}
              unmappedRequired={unmappedCols}
              permissions={permCopy}
              canManage={cpCanManage}
              isDraftEditable={isDraftEditable}
              isEditingFromPublished={isEditingFromPublished}
              hasStagedChanges={hasStagedChanges}
              nextVersionLabel={nextVersionLabel}
              makerCheckerRequired={cpMakerCheckerRequired}
              isSameMaker={isSameMaker}
              busy={cpBusy}
              onJumpToTab={setEditorTab}
              onOpenDraftPreview={() => setShowDraftPreview(true)}
              onSaveDraft={() => void handleSaveDraft()}
              onSubmitOrPublish={() => void handleSubmitDraft()}
              onApprovePublish={() => void handleApprovePublish()}
              onOpenRejectModal={() => setShowRejectModal(true)}
              onActivateCategory={handleActivateCategory}
            />
          ) : (
            <ControlPlaneEditorTabs
              userId={data.activeUser.id}
              activeTab={editorTab}
              categoryId={detail.category.id}
              categoryCode={detail.category.code}
              draft={draftCopy}
              isEditable={isDraftEditable}
              canManage={cpCanManage}
              showArabicFields={false}
              fieldDefinitions={detail.fieldDefinitions}
              externalColumns={detail.externalColumns}
              unmappedRequired={unmappedCols}
              permissions={permCopy}
              onDraftChange={(updater) => setDraftCopy((prev) => (prev ? updater(prev) : prev))}
              onPermissionsChange={setPermCopy}
              onFieldCatalogCreated={(field: NbiFieldDefinition) =>
                setDetail((prev) =>
                  prev
                    ? {
                        ...prev,
                        fieldDefinitions: [
                          ...prev.fieldDefinitions.filter((f) => f.id !== field.id),
                          field,
                        ],
                      }
                    : prev
                )
              }
              onExternalColumnsSynced={(cols) =>
                setDetail((prev) => (prev ? { ...prev, externalColumns: cols } : prev))
              }
              onSavePermissions={() => void handleSavePermissions()}
              onOpen3EBrowser={() => setShow3EBrowser(true)}
              onOpenDraftPreview={() => setShowDraftPreview(true)}
              onFeedback={setFeedback}
            />
          )}

          {/* Guided Back / Next Step Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div>
              {prevTab && (
                <button
                  type="button"
                  onClick={() => setEditorTab(prevTab[0])}
                  className="px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back: {prevTab[1]}</span>
                </button>
              )}
            </div>
            <div className="text-[11px] text-slate-500">
              Step {activeTabIndex + 1} of {EDITOR_TABS.length}
            </div>
            <div>
              {nextTab && (
                <button
                  type="button"
                  onClick={() => setEditorTab(nextTab[0])}
                  className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] inline-flex items-center gap-1.5"
                >
                  <span>Next: {nextTab[1]}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {show3EBrowser && (
            <Elite3EFieldBrowserModal
              userId={data.activeUser.id}
              versionId={draftCopy.id}
              externalColumns={detail.externalColumns}
              existingFieldKeys={new Set(draftCopy.fields.map((f) => f.fieldKey))}
              existingSections={Array.from(new Set(draftCopy.fields.map((f) => f.sectionTitle))).filter(Boolean)}
              onClose={() => setShow3EBrowser(false)}
              onExternalColumnsSynced={(cols) =>
                setDetail((prev) => (prev ? { ...prev, externalColumns: cols } : prev))
              }
              onFieldsAdded={({ newDefinitions, newCategoryFields, newMappings }) => {
                setDetail((prev) => {
                  if (!prev) return prev;
                  const byId = new Map(prev.fieldDefinitions.map((f) => [f.id, f]));
                  for (const d of newDefinitions) byId.set(d.id, d);
                  return { ...prev, fieldDefinitions: Array.from(byId.values()) };
                });
                setDraftCopy((prev) => {
                  if (!prev) return prev;
                  const existingMapKeys = new Set(
                    prev.mappings.map((m) => `${m.fieldKey}:${m.systemName}:${m.objectName}:${m.columnName}`.toLowerCase())
                  );
                  const dedupedMappings = newMappings.filter(
                    (m) => !existingMapKeys.has(`${m.fieldKey}:${m.systemName}:${m.objectName}:${m.columnName}`.toLowerCase())
                  );
                  const baseOrder = prev.fields.length * 10;
                  const orderedNewFields = newCategoryFields.map((nf, i) => ({
                    ...nf,
                    sectionKey: resolveSectionKeyForTitle(prev.fields, nf.sectionTitle),
                    displayOrder: baseOrder + (i + 1) * 10,
                  }));
                  return {
                    ...prev,
                    fields: [...prev.fields, ...orderedNewFields],
                    mappings: [...prev.mappings, ...dedupedMappings],
                  };
                });
              }}
              onFeedback={setFeedback}
            />
          )}

          {showDraftPreview && (
            <DraftIntakePreviewModal
              userId={data.activeUser.id}
              categoryName={detail.category.name}
              categoryCode={detail.category.code}
              draft={draftCopy}
              fieldDefinitions={detail.fieldDefinitions}
              initialShowArabic={false}
              catalogContext={{
                partners:
                  livePickers?.partners && livePickers.partners.length > 0
                    ? livePickers.partners
                    : data.personas
                        .filter((u) => userHasAnyRole(u, ['responsible_partner', 'general_counsel']))
                        .map((u) => ({ id: u.id, name: u.name })),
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
              }}
              onClose={() => setShowDraftPreview(false)}
            />
          )}
        </div>
      )}

      {/* Reject to Draft Modal */}
      {showRejectModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Return Version to Draft
              </h3>
              <button
                type="button"
                onClick={() => setShowRejectModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Reason for returning (min 5 characters)
              </span>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Explain required changes before approval..."
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </label>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRejectModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={cpBusy || rejectReason.trim().length < 5}
                onClick={handleRejectDraft}
                className="px-4 py-2 text-xs font-medium bg-red-700 text-white rounded-md hover:bg-red-800 disabled:opacity-50"
              >
                Return to Draft
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Draft Version Modal */}
      {showDeleteDraftModal && draftCopy && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Delete Draft Version
              </h3>
              <button
                type="button"
                onClick={() => setShowDeleteDraftModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Permanently delete unused draft <span className="font-mono font-semibold">{draftCopy.versionLabel}</span>. Published versions and running requests are unaffected. This action is audit-logged.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Audit reason (required, min 5 characters)
              </span>
              <textarea
                rows={3}
                value={deleteDraftReason}
                onChange={(e) => setDeleteDraftReason(e.target.value)}
                placeholder="Explain why this draft version is being deleted..."
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </label>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteDraftModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={cpBusy || deleteDraftReason.trim().length < 5}
                onClick={() => void handleDeleteDraftVersion()}
                className="px-4 py-2 text-xs font-medium bg-red-700 text-white rounded-md hover:bg-red-800 disabled:opacity-50"
              >
                {cpBusy ? 'Deleting...' : 'Delete Draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore / Rollback Retired Version Modal */}
      {showRollbackModal && draftCopy && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <RotateCcw className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Restore Retired Version</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowRollbackModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {cpMakerCheckerRequired ? (
                <>
                  Creates a new version <span className="font-mono font-semibold">{nextVersionLabel}</span> copied from <span className="font-mono font-semibold">{draftCopy.versionLabel}</span> and submits it for independent Maker-Checker approval. In-flight requests remain pinned to their current version.
                </>
              ) : (
                <>
                  Creates a new version <span className="font-mono font-semibold">{nextVersionLabel}</span> copied from <span className="font-mono font-semibold">{draftCopy.versionLabel}</span> and publishes it immediately. The current active version is retired while in-flight requests remain pinned.
                </>
              )}
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Rollback audit reason (required, min 5 characters)
              </span>
              <textarea
                rows={3}
                value={rollbackReason}
                onChange={(e) => setRollbackReason(e.target.value)}
                placeholder="Explain why you are restoring this earlier version..."
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </label>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRollbackModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={cpBusy || rollbackReason.trim().length < 5}
                onClick={() => void handleRollbackVersion()}
                className="px-4 py-2 text-xs font-medium bg-amber-600 text-white rounded-md hover:bg-amber-700 disabled:opacity-50"
              >
                {cpBusy
                  ? 'Restoring...'
                  : cpMakerCheckerRequired
                    ? `Submit ${nextVersionLabel} for Approval`
                    : `Restore & Publish ${nextVersionLabel}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== LEGACY FORM & GLOBAL SLAs VIEW (PRESERVED) ==================== */}
      {viewMode === 'legacy' && (
        <div className="space-y-6">
          {!canEditLegacy && (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-md text-xs text-amber-800 dark:text-amber-300">
              Read-only preview for role <strong>{data.activeUser.roleLabel}</strong>. Switch to IT Admin, Compliance/MLRO, or General Counsel to publish form or SLA updates.
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <FileCode2 className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                  <span>Legacy Versioned Form Builder</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Active published version: <span className="font-mono font-semibold">{activeForm?.version}</span> · {data.formConfigs.length} version(s) · Updated {formatGstDateTime(activeForm?.updatedAt)}
                </p>
              </div>
              {canEditLegacy && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={legacyBusy}
                    onClick={() => publishFormConfig('draft')}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md"
                  >
                    Save Draft Version
                  </button>
                  <button
                    type="button"
                    disabled={legacyBusy}
                    onClick={() => publishFormConfig('published')}
                    className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Publish New Version</span>
                  </button>
                </div>
              )}
            </div>

            {data.formConfigs.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-slate-500 font-medium">Versions:</span>
                {data.formConfigs.map((fc) => (
                  <div
                    key={fc.id}
                    className="flex items-center gap-1.5 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  >
                    <span className="font-mono font-semibold">{fc.version}</span>
                    <span className={fc.status === 'published' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'}>
                      {fc.status}
                    </span>
                    {canEditLegacy && fc.status === 'draft' && (
                      <button
                        type="button"
                        disabled={legacyBusy}
                        onClick={() => promoteDraft(fc)}
                        className="ml-1 px-1.5 py-0.5 bg-[#1E3A5F] text-white rounded"
                      >
                        Publish
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                value={formName}
                disabled={!canEditLegacy}
                onChange={(e) => setFormName(e.target.value)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
              <input
                type="text"
                value={formDesc}
                disabled={!canEditLegacy}
                onChange={(e) => setFormDesc(e.target.value)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
              {sections.map((sec) => (
                <div key={sec.id} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold">{sec.title}</div>
                      <div className="text-[11px] text-slate-500">{sec.description}</div>
                    </div>
                    {canEditLegacy && (
                      <button
                        type="button"
                        onClick={() => setSections((prev) => prev.filter((s) => s.id !== sec.id))}
                        className="p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {canEditLegacy && (
              <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md grid grid-cols-1 md:grid-cols-5 gap-2">
                <input
                  type="text"
                  value={newSectionTitle}
                  onChange={(e) => setNewSectionTitle(e.target.value)}
                  placeholder="New conditional section title..."
                  className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded md:col-span-2"
                />
                <select
                  value={newSectionJur}
                  onChange={(e) => setNewSectionJur(e.target.value as Jurisdiction | 'any')}
                  className="px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="any">Any Jurisdiction</option>
                  {ALL_JURISDICTIONS.map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
                <select
                  value={newSectionType}
                  onChange={(e) => setNewSectionType(e.target.value as RequestType | 'any')}
                  className="px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                >
                  <option value="any">Any Request Type</option>
                  {ALL_REQUEST_TYPES.map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addSection}
                  disabled={!newSectionTitle.trim()}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Section</span>
                </button>
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                  <span>Global Workflow Gates (G0-G8) SLA Configuration</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Pinned workflow version: <span className="font-mono font-semibold">{activeWf?.version}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={legacyBusy}
                  onClick={runUrgentSweep}
                  className="px-3 py-1.5 text-xs font-medium border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 rounded-md flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check Urgent Expiries</span>
                </button>
                {canEditLegacy && (
                  <button
                    type="button"
                    disabled={legacyBusy}
                    onClick={saveWorkflowSlas}
                    className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save SLA Config</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-xs">
              <label className="flex items-center gap-2">
                <span className="font-medium">G7 Auto-Recheck Age Limit (days):</span>
                <input
                  type="number"
                  min={1}
                  max={180}
                  disabled={!canEditLegacy}
                  value={recheckAgeLimitDays}
                  onChange={(e) => setRecheckAgeLimitDays(Number(e.target.value) || 30)}
                  className="w-20 px-2 py-1 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditLegacy}
                  checked={autoSuspendUrgent}
                  onChange={(e) => setAutoSuspendUrgent(e.target.checked)}
                />
                <span>Auto-suspend overdue Urgent Opening matters & block 3E billing</span>
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-3">Gate</th>
                    <th className="py-2 pr-3">Owner Role</th>
                    <th className="py-2 pr-3">Exit Condition</th>
                    <th className="py-2 px-2 text-right">Default (hrs)</th>
                    <th className="py-2 px-2 text-right">High Risk (hrs)</th>
                    <th className="py-2 pl-2 text-right">Urgent (hrs)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {gateSlas.map((g) => (
                    <tr key={g.gate}>
                      <td className="py-2 pr-3 font-mono font-semibold whitespace-nowrap">{g.gate} · {g.name}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{g.ownerRole}</td>
                      <td className="py-2 pr-3 text-slate-500 max-w-md">{g.exitCondition}</td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          min={1}
                          disabled={!canEditLegacy}
                          value={g.defaultHours}
                          onChange={(e) =>
                            setGateSlas((prev) =>
                              prev.map((row) =>
                                row.gate === g.gate ? { ...row, defaultHours: Math.max(1, Number(e.target.value)) } : row
                              )
                            )
                          }
                          className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                        />
                      </td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          min={1}
                          disabled={!canEditLegacy}
                          value={g.highRiskHours}
                          onChange={(e) =>
                            setGateSlas((prev) =>
                              prev.map((row) =>
                                row.gate === g.gate ? { ...row, highRiskHours: Math.max(1, Number(e.target.value)) } : row
                              )
                            )
                          }
                          className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                        />
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <input
                          type="number"
                          min={1}
                          disabled={!canEditLegacy}
                          value={g.urgentHours}
                          onChange={(e) =>
                            setGateSlas((prev) =>
                              prev.map((row) =>
                                row.gate === g.gate ? { ...row, urgentHours: Math.max(1, Number(e.target.value)) } : row
                              )
                            )
                          }
                          className="w-16 px-1.5 py-1 text-right font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
