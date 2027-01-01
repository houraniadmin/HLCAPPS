import type { Express, Request, Response } from 'express';
import { getUserRoles } from '../lib/roles.ts';
import { canAccessFunction } from '../lib/accessControl.ts';
import type { ComplianceSettings, IntakeRequest, PartyRelationship, Role, UserPersona } from '../types/domain.ts';
import type { NbiCategoryStatus, NbiExternalSystem } from '../types/nbiControlPlane.ts';
import { getCachedAccessMatrix } from './accessMatrixStore.ts';
import { getActiveDbPool } from './db.ts';
import {
  approveAndPublishVersion,
  batchUpsertMasterFieldDefinitions,
  buildCategoryPayloadForRequest,
  canUserRolesInitiateCategory,
  createCustomCategory,
  createDraftVersionFromExisting,
  deleteDraftVersion,
  deleteUnusedCustomCategory,
  discoverExternalSystemColumns,
  ensureNbiControlPlaneHydrated,
  findUnmappedRequiredColumns,
  getNbiControlPlaneSnapshot,
  getNbiControlPlaneStorageStatus,
  isMakerCheckerRequired,
  rejectPendingVersion,
  rollbackToRetiredVersion,
  submitVersionForApproval,
  syncExternalSystemColumns,
  updateCategoryPermissions,
  updateCategoryStatus,
  updateDraftVersion,
  upsertMasterFieldDefinition,
} from './nbiControlPlaneStore.ts';
import { evaluateCategoryVersion } from './nbiRuleEngine.ts';
import type { ExternalSystemColumn, NbiCategoryVersion } from '../types/nbiControlPlane.ts';
import { loadLocalElite3EOfficesSnapshot } from './elite3eOfficeStore.ts';
import {
  isPartnerTitleOrCategory,
  isTimekeeperPartnerFlag,
  loadLocalElite3EPartnersSnapshot,
} from './elite3ePartnerStore.ts';
import { loadLocalElite3EPracticesSnapshot } from './elite3ePracticeStore.ts';
import {
  collectDistinctLocalRoles,
  getCachedThreeEPartyRoles,
  refreshThreeEPartyRolesCache,
} from './elite3ePartyRelationships.ts';
import {
  getCachedThreeECountries,
  refreshThreeECountriesCache,
} from './elite3eCountries.ts';

export interface NbiControlPlaneRouteDeps {
  state: {
    requests: IntakeRequest[];
    complianceSettings: ComplianceSettings;
    users?: UserPersona[];
    partyRelationships?: PartyRelationship[];
    parties?: Array<{ country?: string | null }>;
    elite3ePartners?: Array<{
      id: string;
      timekeeperId?: string | null;
      displayName: string;
      title?: string | null;
      officeCode?: string | null;
      isActive?: boolean;
      rawJson?: Record<string, unknown>;
    }>;
    threeECatalog?: {
      clients?: Array<{ country?: string | null; jurisdiction?: string | null }>;
      parties?: Array<{ country?: string | null; jurisdiction?: string | null }>;
      offices?: Array<{ officeCode?: string; officeName?: string }>;
      practices?: Array<{ practiceCode?: string; practiceName?: string }>;
      timekeepers?: Array<{
        timekeeperId?: string;
        displayName?: string;
        name?: string;
        title?: string;
        active?: boolean;
        isPartner?: boolean;
      }>;
    } | null;
  };
  getActiveUser: (req: Request) => UserPersona;
  recordAudit: (
    req: Request | null,
    actor: UserPersona,
    params: {
      action: string;
      objectType: string;
      objectId: string;
      beforeValue?: string;
      afterValue?: string;
      reason?: string;
      correlationId?: string;
    }
  ) => Promise<unknown> | void;
}

const VALID_STATUSES = new Set<NbiCategoryStatus>(['active', 'disabled_new_only', 'archived']);

function isControlPlaneAdmin(actor: UserPersona): boolean {
  return canAccessFunction(actor, 'manage_forms_workflows', getCachedAccessMatrix());
}

function resolveHttpErrorStatus(err: unknown): number {
  const code = (err as { statusCode?: number })?.statusCode;
  if (typeof code === 'number' && code >= 400 && code < 600) return code;
  const msg = (err as Error)?.message?.toLowerCase() ?? '';
  if (msg.includes('not found')) return 404;
  if (msg.includes('maker-checker') || msg.includes('cannot approve')) return 403;
  if (msg.includes('already exists') || msg.includes('only draft') || msg.includes('only pending')) return 409;
  return 400;
}

function mergeExternalColumns(stored: ExternalSystemColumn[]): ExternalSystemColumn[] {
  const discovered = discoverExternalSystemColumns();
  const byKey = new Map<string, ExternalSystemColumn>();
  for (const col of stored) {
    byKey.set(`${col.systemName}:${col.objectName}:${col.columnName}`.toLowerCase(), col);
  }
  for (const col of discovered) {
    const key = `${col.systemName}:${col.objectName}:${col.columnName}`.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, col);
    }
  }
  return Array.from(byKey.values());
}

function computeInFlightCounts(requests: IntakeRequest[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of requests) {
    if (r.isArchived) continue;
    if (r.state === 'Open' || r.sideState === 'Rejected' || r.sideState === 'Withdrawn') continue;
    const key = r.requestType;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function registerNbiControlPlaneRoutes(app: Express, deps: NbiControlPlaneRouteDeps): void {
  const { state, getActiveUser, recordAudit } = deps;

  // 1. Launcher endpoint: strictly returns ACTIVE categories the caller's role(s) may initiate
  app.get('/api/nbi-control-plane/launcher', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    const roles = getUserRoles(actor);
    const snap = await ensureNbiControlPlaneHydrated(getActiveDbPool());
    const showArabicFields = state.complianceSettings?.showArabicFields !== false;

    const items = snap.categories
      .filter((c) => c.status === 'active' && Boolean(c.activeVersionId))
      .filter((c) =>
        snap.permissions.some((p) => p.categoryId === c.id && roles.includes(p.role) && p.canInitiate)
      )
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((c) => {
        const activeVer = snap.versions.find((v) => v.id === c.activeVersionId);
        return {
          id: c.id,
          code: c.code,
          name: c.name,
          description: c.description,
          icon: c.icon,
          activeVersionId: c.activeVersionId,
          versionLabel: activeVer?.versionLabel ?? 'v1.0',
          workflowVersion: activeVer?.workflowVersion ?? 'wf-v2.2',
          fieldCount: activeVer
            ? activeVer.fields.filter((f) => {
                const def = snap.fieldDefinitions.find((d) => d.id === f.fieldId);
                return f.isVisible && !(def?.isArabicField && !showArabicFields);
              }).length
            : 0,
          enabledGateCount: activeVer ? activeVer.gates.filter((g) => g.isEnabled).length : 0,
        };
      });

    res.json({ ok: true, showArabicFields, categories: items });
  });

  // 1b. Active category form schema for dynamic NewRequestModal rendering
  app.get('/api/nbi-control-plane/launcher/:id/schema', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const roles = getUserRoles(actor);
    const snap = getNbiControlPlaneSnapshot();
    const cat = snap.categories.find((c) => c.id === req.params.id || c.code === req.params.id);
    if (!cat) return res.status(404).json({ error: 'Intake category not found.' });

    const isAdmin = isControlPlaneAdmin(actor);
    const canAccess =
      isAdmin ||
      (cat.status === 'active' &&
        snap.permissions.some(
          (p) => p.categoryId === cat.id && roles.includes(p.role) && (p.canInitiate || p.canView)
        ));
    if (!canAccess) {
      return res.status(403).json({ error: 'Access denied to this intake category schema.' });
    }

    const version =
      snap.versions.find((v) => v.id === cat.activeVersionId) ??
      snap.versions.find((v) => v.categoryId === cat.id && v.status === 'published') ??
      snap.versions.find((v) => v.categoryId === cat.id);
    if (!version) return res.status(404).json({ error: 'No active schema version found.' });

    res.json({
      ok: true,
      showArabicFields: state.complianceSettings?.showArabicFields !== false,
      category: {
        id: cat.id,
        code: cat.code,
        name: cat.name,
        description: cat.description,
        status: cat.status,
      },
      version,
      fieldDefinitions: snap.fieldDefinitions,
    });
  });

  // 2. Full admin category registry dashboard (with live in-flight request counts)
  app.get('/api/nbi-control-plane/categories', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const snap = await ensureNbiControlPlaneHydrated(getActiveDbPool());
    const inFlight = computeInFlightCounts(state.requests);
    const isAdmin = isControlPlaneAdmin(actor);
    const roles = getUserRoles(actor);

    const visibleCategories = snap.categories
      .filter((c) => {
        if ((c.disabledReason ?? '').startsWith('[DELETED_UNUSED]')) return false;
        if (isAdmin) return true;
        return snap.permissions.some((p) => p.categoryId === c.id && roles.includes(p.role) && p.canView);
      })
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((c) => {
        const activeVer = snap.versions.find((v) => v.id === c.activeVersionId);
        const pendingOrDraft = snap.versions.find(
          (v) => v.categoryId === c.id && (v.status === 'draft' || v.status === 'pending_approval')
        );
        const unmappedRequired = activeVer ? findUnmappedRequiredColumns(activeVer.id).length : 0;
        return {
          ...c,
          inFlightCount: inFlight.get(c.code) ?? 0,
          publishedVersionLabel: activeVer?.versionLabel ?? null,
          workflowVersion: activeVer?.workflowVersion ?? 'wf-v2.2',
          draftStatus: pendingOrDraft?.status ?? null,
          draftVersionId: pendingOrDraft?.id ?? null,
          unmappedRequiredCount: unmappedRequired,
        };
      });

    const storageStatus = getNbiControlPlaneStorageStatus();
    res.json({
      ok: true,
      canManage: isAdmin,
      showArabicFields: state.complianceSettings?.showArabicFields !== false,
      makerCheckerRequired: isMakerCheckerRequired(),
      categories: visibleCategories,
      updatedAt: snap.updatedAt,
      storageMode: storageStatus.storageMode,
      migrationFile: storageStatus.migrationFile,
      storageWarning: storageStatus.warning,
    });
  });

  // 3. Detailed single category view (all versions, permissions, master fields, external columns)
  app.get('/api/nbi-control-plane/categories/:id', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const snap = await ensureNbiControlPlaneHydrated(getActiveDbPool());
    const cat = snap.categories.find((c) => c.id === req.params.id || c.code === req.params.id);
    if (!cat) return res.status(404).json({ error: 'Intake category not found.' });

    const roles = getUserRoles(actor);
    const canView =
      isControlPlaneAdmin(actor) ||
      snap.permissions.some((p) => p.categoryId === cat.id && roles.includes(p.role) && p.canView);
    if (!canView) {
      return res.status(403).json({ error: 'Access denied to this intake category.' });
    }

    const versions = snap.versions
      .filter(
        (v) =>
          v.categoryId === cat.id &&
          !(v.status === 'retired' && (v.rejectionReason ?? '').startsWith('[DELETED_DRAFT]'))
      )
      .sort((a, b) => b.versionNumber - a.versionNumber);
    const permissions = snap.permissions.filter((p) => p.categoryId === cat.id);
    const inFlightCount = computeInFlightCounts(state.requests).get(cat.code) ?? 0;

    res.json({
      ok: true,
      canManage: isControlPlaneAdmin(actor),
      showArabicFields: state.complianceSettings?.showArabicFields !== false,
      makerCheckerRequired: isMakerCheckerRequired(),
      category: { ...cat, inFlightCount },
      versions,
      permissions,
      fieldDefinitions: snap.fieldDefinitions,
      externalColumns: mergeExternalColumns(snap.externalColumns),
    });
  });

  // 4. Check server-side initiation eligibility for a category
  app.post('/api/nbi-control-plane/categories/:id/check-initiate', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    const allowed = canUserRolesInitiateCategory(req.params.id, getUserRoles(actor));
    res.json({ ok: true, allowed });
  });

  // 5. Create custom intake category (Admin only)
  app.post('/api/nbi-control-plane/categories', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may create categories.' });
    }
    const { code, name, description, icon, cloneFromCategoryId } = (req.body ?? {}) as {
      code?: string;
      name?: string;
      description?: string;
      icon?: string;
      cloneFromCategoryId?: string;
    };
    if (!code || !name || String(name).trim().length < 3) {
      return res.status(400).json({ error: 'Both category code and name (min 3 chars) are required.' });
    }
    try {
      const created = await createCustomCategory(getActiveDbPool(), {
        code: String(code),
        name: String(name),
        description: description ? String(description) : undefined,
        icon: icon ? String(icon) : undefined,
        cloneFromCategoryId: cloneFromCategoryId ? String(cloneFromCategoryId) : undefined,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: cloneFromCategoryId ? 'NBI_CATEGORY_CLONED' : 'NBI_CATEGORY_CREATED',
        objectType: 'NbiIntakeCategory',
        objectId: created.category.id,
        afterValue: `${created.category.code} (${created.category.name})`,
        reason: cloneFromCategoryId
          ? `Cloned intake category from ${cloneFromCategoryId} via NBI Control Plane`
          : 'Created custom intake category via NBI Control Plane',
      });
      res.status(201).json({ ok: true, ...created });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 6. Toggle category status (active | disabled_new_only | archived) with mandatory audit reason
  app.patch('/api/nbi-control-plane/categories/:id/status', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may change category status.' });
    }
    const { status, reason } = (req.body ?? {}) as { status?: string; reason?: string };
    if (!status || !VALID_STATUSES.has(status as NbiCategoryStatus)) {
      return res.status(400).json({ error: 'Status must be active, disabled_new_only, or archived.' });
    }
    const snap = getNbiControlPlaneSnapshot();
    const existing = snap.categories.find((c) => c.id === req.params.id || c.code === req.params.id);
    const prevStatus = existing?.status;

    try {
      const updated = await updateCategoryStatus(getActiveDbPool(), {
        categoryId: req.params.id,
        status: status as NbiCategoryStatus,
        reason: String(reason ?? ''),
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_CATEGORY_STATUS_CHANGED',
        objectType: 'NbiIntakeCategory',
        objectId: updated.id,
        beforeValue: prevStatus,
        afterValue: updated.status,
        reason: updated.disabledReason,
      });
      res.json({ ok: true, category: updated });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 6b. Delete an unpublished draft custom category (audit-logged; blocks system/published/used categories)
  app.delete('/api/nbi-control-plane/categories/:id', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may delete categories.' });
    }
    const reason = String((req.body ?? {}).reason ?? req.query.reason ?? '').trim();
    const snap = getNbiControlPlaneSnapshot();
    const cat = snap.categories.find((c) => c.id === req.params.id || c.code === req.params.id);
    if (!cat) {
      return res.status(404).json({ error: 'Category not found.' });
    }
    const catVersionIds = new Set(snap.versions.filter((v) => v.categoryId === cat.id).map((v) => v.id));
    const linkedRequestCount = state.requests.filter(
      (r) =>
        r.requestType === cat.code ||
        r.categoryId === cat.id ||
        (r.categoryVersionId && catVersionIds.has(r.categoryVersionId))
    ).length;

    try {
      const deleted = await deleteUnusedCustomCategory(getActiveDbPool(), {
        categoryId: cat.id,
        reason,
        linkedRequestCount,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_CUSTOM_CATEGORY_DELETED',
        objectType: 'NbiIntakeCategory',
        objectId: deleted.deletedCategoryId,
        beforeValue: `${deleted.code} (${deleted.name})`,
        reason,
      });
      res.json({ ok: true, ...deleted });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 6c. Delete an unused draft version (audit-logged; never deletes published/retired/pending versions)
  app.delete('/api/nbi-control-plane/versions/:versionId', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may delete draft versions.' });
    }
    const reason = String((req.body ?? {}).reason ?? req.query.reason ?? '').trim();
    const linkedRequestCount = state.requests.filter(
      (r) => r.categoryVersionId === req.params.versionId
    ).length;

    try {
      const deleted = await deleteDraftVersion(getActiveDbPool(), {
        versionId: req.params.versionId,
        reason,
        linkedRequestCount,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_DRAFT_VERSION_DELETED',
        objectType: 'NbiCategoryVersion',
        objectId: deleted.deletedVersionId,
        beforeValue: `${deleted.categoryId} ${deleted.versionLabel} (draft)`,
        reason,
      });
      res.json({ ok: true, ...deleted });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 7. Clone latest/published version into editable draft
  app.post('/api/nbi-control-plane/categories/:id/versions/draft', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may draft versions.' });
    }
    const { sourceVersionId, notes } = (req.body ?? {}) as { sourceVersionId?: string; notes?: string };
    try {
      const version = await createDraftVersionFromExisting(getActiveDbPool(), {
        categoryId: req.params.id,
        sourceVersionId,
        notes,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_VERSION_DRAFT_OPENED',
        objectType: 'NbiCategoryVersion',
        objectId: version.id,
        afterValue: `${version.categoryId} ${version.versionLabel} (${version.status})`,
        reason: version.notes,
      });
      res.json({ ok: true, version });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 8. Save edits to a draft version (published/retired versions are immutable)
  app.put('/api/nbi-control-plane/versions/:versionId', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may edit drafts.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const updated = await updateDraftVersion(getActiveDbPool(), {
        versionId: req.params.versionId,
        patch: {
          notes: typeof body.notes === 'string' ? body.notes : undefined,
          wizardSteps: Array.isArray(body.wizardSteps) ? (body.wizardSteps as never[]) : undefined,
          fields: Array.isArray(body.fields) ? (body.fields as never[]) : undefined,
          rules: Array.isArray(body.rules) ? (body.rules as never[]) : undefined,
          gates: Array.isArray(body.gates) ? (body.gates as never[]) : undefined,
          approvals: Array.isArray(body.approvals) ? (body.approvals as never[]) : undefined,
          mappings: Array.isArray(body.mappings) ? (body.mappings as never[]) : undefined,
        },
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_VERSION_DRAFT_SAVED',
        objectType: 'NbiCategoryVersion',
        objectId: updated.id,
        afterValue: `fields=${updated.fields.length}, rules=${updated.rules.length}, gates=${updated.gates.length}, mappings=${updated.mappings.length}`,
        reason: updated.notes,
      });
      res.json({ ok: true, version: updated });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 9. Submit draft for Maker-Checker approval
  app.post('/api/nbi-control-plane/versions/:versionId/submit', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may submit drafts.' });
    }
    try {
      const version = await submitVersionForApproval(getActiveDbPool(), {
        versionId: req.params.versionId,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_VERSION_SUBMITTED',
        objectType: 'NbiCategoryVersion',
        objectId: version.id,
        afterValue: 'pending_approval',
        reason: 'Submitted draft for Maker-Checker review',
      });
      res.json({ ok: true, version });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 10. Maker-Checker approve & publish (server enforces approved_by <> drafted_by)
  app.post('/api/nbi-control-plane/versions/:versionId/approve-publish', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may publish versions.' });
    }
    try {
      const result = await approveAndPublishVersion(getActiveDbPool(), {
        versionId: req.params.versionId,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_VERSION_PUBLISHED',
        objectType: 'NbiCategoryVersion',
        objectId: result.version.id,
        afterValue: `published (${result.category.code} ${result.version.versionLabel})`,
        reason: isMakerCheckerRequired()
          ? 'Independent Maker-Checker approval granted'
          : 'Single-admin publish (Maker-Checker currently disabled)',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 11. Return pending version to draft with reason
  app.post('/api/nbi-control-plane/versions/:versionId/reject', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const { reason } = (req.body ?? {}) as { reason?: string };
    try {
      const version = await rejectPendingVersion(getActiveDbPool(), {
        versionId: req.params.versionId,
        reason: String(reason ?? ''),
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_VERSION_REJECTED_TO_DRAFT',
        objectType: 'NbiCategoryVersion',
        objectId: version.id,
        afterValue: 'draft',
        reason: version.rejectionReason,
      });
      res.json({ ok: true, version });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 11b. Roll forward / restore a retired version (immutable history; respects Maker-Checker)
  app.post('/api/nbi-control-plane/versions/:versionId/rollback', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may rollback versions.' });
    }
    const { reason } = (req.body ?? {}) as { reason?: string };
    try {
      const result = await rollbackToRetiredVersion(getActiveDbPool(), {
        sourceVersionId: req.params.versionId,
        reason: String(reason ?? ''),
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action:
          result.mode === 'published'
            ? 'NBI_VERSION_ROLLBACK_PUBLISHED'
            : 'NBI_VERSION_ROLLBACK_SUBMITTED',
        objectType: 'NbiCategoryVersion',
        objectId: result.version.id,
        beforeValue: result.previousActiveVersionLabel ?? undefined,
        afterValue: `${result.mode} ${result.version.versionLabel} (restored from ${result.sourceVersionLabel})`,
        reason: String(reason ?? '').trim(),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 12. Update category role permissions matrix
  app.put('/api/nbi-control-plane/categories/:id/permissions', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may update role permissions.' });
    }
    const { rows } = (req.body ?? {}) as {
      rows?: Array<{
        role: Role;
        canInitiate: boolean;
        canView: boolean;
        canEditDraft: boolean;
        canSubmit: boolean;
        canApprove: boolean;
        canManageConfig: boolean;
      }>;
    };
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'rows array is required.' });
    }
    try {
      const permissions = await updateCategoryPermissions(getActiveDbPool(), {
        categoryId: req.params.id,
        rows,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_CATEGORY_PERMISSIONS_UPDATED',
        objectType: 'NbiCategoryPermission',
        objectId: req.params.id,
        afterValue: `${permissions.length} role permission row(s) saved`,
        reason: 'Updated per-category RBAC permissions via Control Plane',
      });
      res.json({ ok: true, permissions });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 13. Master reusable field catalog
  app.get('/api/nbi-control-plane/fields', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const snap = getNbiControlPlaneSnapshot();
    const showArabicFields = state.complianceSettings?.showArabicFields !== false;
    res.json({
      ok: true,
      showArabicFields,
      fields: snap.fieldDefinitions,
    });
  });

  app.post('/api/nbi-control-plane/fields', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may manage master fields.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!body.fieldKey || !body.labelEn || !body.fieldType) {
      return res.status(400).json({ error: 'fieldKey, labelEn, and fieldType are required.' });
    }
    try {
      const field = await upsertMasterFieldDefinition(getActiveDbPool(), {
        field: {
          fieldKey: String(body.fieldKey),
          labelEn: String(body.labelEn),
          labelAr: body.labelAr ? String(body.labelAr) : undefined,
          fieldType: body.fieldType as never,
          options: Array.isArray(body.options) ? (body.options as never[]) : [],
          validation: body.validation && typeof body.validation === 'object' ? (body.validation as never) : {},
          placeholder: body.placeholder ? String(body.placeholder) : undefined,
          helpText: body.helpText ? String(body.helpText) : undefined,
          isSensitivePii: Boolean(body.isSensitivePii),
          isArabicField: Boolean(body.isArabicField),
          sourceHint: body.sourceHint ? String(body.sourceHint) : undefined,
          defaultThreeEColumn: body.defaultThreeEColumn ? String(body.defaultThreeEColumn) : undefined,
          isActive: body.isActive !== false,
        },
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_MASTER_FIELD_SAVED',
        objectType: 'NbiFieldDefinition',
        objectId: field.id,
        afterValue: `${field.fieldKey} (${field.fieldType})`,
        reason: 'Saved master reusable intake field definition',
      });
      res.json({ ok: true, field });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  app.post('/api/nbi-control-plane/fields/batch', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may manage master fields.' });
    }
    const body = (req.body ?? {}) as { fields?: Array<Record<string, unknown>> };
    if (!Array.isArray(body.fields) || body.fields.length === 0) {
      return res.status(400).json({ error: 'fields array is required.' });
    }
    if (body.fields.length > 50) {
      return res.status(400).json({ error: 'Maximum 50 fields per batch.' });
    }
    const valid = body.fields
      .filter((f) => f && f.fieldKey && f.labelEn && f.fieldType)
      .map((f) => ({
        fieldKey: String(f.fieldKey),
        labelEn: String(f.labelEn),
        labelAr: f.labelAr ? String(f.labelAr) : undefined,
        fieldType: f.fieldType as never,
        options: Array.isArray(f.options) ? (f.options as never[]) : [],
        validation: f.validation && typeof f.validation === 'object' ? (f.validation as never) : {},
        placeholder: f.placeholder ? String(f.placeholder) : undefined,
        helpText: f.helpText ? String(f.helpText) : undefined,
        isSensitivePii: Boolean(f.isSensitivePii),
        isArabicField: Boolean(f.isArabicField),
        sourceHint: f.sourceHint ? String(f.sourceHint) : undefined,
        defaultThreeEColumn: f.defaultThreeEColumn ? String(f.defaultThreeEColumn) : undefined,
        isActive: f.isActive !== false,
      }));
    if (valid.length === 0) {
      return res.status(400).json({ error: 'Each field requires fieldKey, labelEn, and fieldType.' });
    }
    try {
      const saved = await batchUpsertMasterFieldDefinitions(getActiveDbPool(), {
        fields: valid,
        actor: { id: actor.id, name: actor.name, role: actor.role, practice: actor.practice },
      });
      await recordAudit(req, actor, {
        action: 'NBI_MASTER_FIELDS_BATCH_SAVED',
        objectType: 'NbiFieldDefinition',
        objectId: 'BATCH',
        afterValue: `savedCount=${saved.length} keys=${saved.map((x) => x.fieldKey).slice(0, 12).join(',')}`,
        reason: 'Batch-added Elite 3E fields to NBI master field catalog',
      });
      res.json({ ok: true, fields: saved });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 13b. Non-walled live Elite 3E & platform reference datasets for dropdown fields
  const STATIC_REFERENCE_DATASETS: Record<
    string,
    { label: string; source: string; suggestedFieldType: string; options: Array<{ value: string; label: string }> }
  > = {
    jurisdictions: {
      label: 'Jurisdictions',
      source: 'Platform Reference',
      suggestedFieldType: 'select',
      options: [
        { value: 'DIFC', label: 'DIFC' },
        { value: 'ADGM', label: 'ADGM' },
        { value: 'onshore', label: 'UAE Onshore' },
        { value: 'KSA', label: 'Saudi Arabia (KSA)' },
        { value: 'Qatar', label: 'Qatar' },
        { value: 'Bahrain', label: 'Bahrain' },
        { value: 'Kuwait', label: 'Kuwait' },
        { value: 'Oman', label: 'Oman' },
        { value: 'UK', label: 'United Kingdom' },
        { value: 'US', label: 'United States' },
        { value: 'EU', label: 'European Union' },
        { value: 'offshore', label: 'Offshore (BVI / Cayman)' },
        { value: 'other', label: 'Other / Cross-Border' },
      ],
    },
    client_types: {
      label: 'Client Types',
      source: 'Platform Reference',
      suggestedFieldType: 'select',
      options: [
        { value: 'individual', label: 'Individual (Person)' },
        { value: 'private_company', label: 'Private Company' },
        { value: 'listed', label: 'Listed Entity' },
        { value: 'trust_foundation_layered', label: 'Trust / Foundation / Layered' },
        { value: 'government', label: 'Government Entity' },
      ],
    },
    risk_bands: {
      label: 'AML Risk Bands',
      source: 'Compliance Policy',
      suggestedFieldType: 'select',
      options: [
        { value: 'Low', label: 'Low' },
        { value: 'Medium', label: 'Medium' },
        { value: 'High', label: 'High' },
      ],
    },
    currencies: {
      label: 'Currencies',
      source: 'Platform Reference',
      suggestedFieldType: 'select',
      options: [
        { value: 'AED', label: 'AED — UAE Dirham' },
        { value: 'USD', label: 'USD — US Dollar' },
        { value: 'SAR', label: 'SAR — Saudi Riyal' },
        { value: 'EUR', label: 'EUR — Euro' },
        { value: 'GBP', label: 'GBP — British Pound' },
        { value: 'QAR', label: 'QAR — Qatari Riyal' },
        { value: 'BHD', label: 'BHD — Bahraini Dinar' },
        { value: 'KWD', label: 'KWD — Kuwaiti Dinar' },
        { value: 'OMR', label: 'OMR — Omani Rial' },
      ],
    },
    fee_arrangements: {
      label: 'Fee Arrangements',
      source: 'Platform Reference',
      suggestedFieldType: 'select',
      options: [
        { value: 'hourly', label: 'Hourly Billing' },
        { value: 'fixed', label: 'Fixed Fee' },
        { value: 'capped', label: 'Capped Fee' },
        { value: 'retainer', label: 'Retainer' },
        { value: 'blended', label: 'Blended Rate' },
        { value: 'contingency_hybrid', label: 'Contingency / Hybrid' },
        { value: 'pro_bono', label: 'Pro Bono' },
      ],
    },
  };

  function dedupeOptions(
    items: Array<{ value: string; label: string }>,
    sortByLabel = true
  ): Array<{ value: string; label: string }> {
    const seen = new Set<string>();
    const out: Array<{ value: string; label: string }> = [];
    for (const item of items) {
      const value = String(item.value ?? '').trim();
      const label = String(item.label ?? '').trim() || value;
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ value, label });
    }
    if (sortByLabel) {
      out.sort((a, b) => a.label.localeCompare(b.label));
    }
    return out;
  }

  function resolveReferenceDataset(datasetKey: string): {
    key: string;
    label: string;
    source: string;
    suggestedFieldType: string;
    options: Array<{ value: string; label: string }>;
  } | null {
    const key = datasetKey.trim().toLowerCase();
    const collectMergedTimekeepers = () => {
      const snap = loadLocalElite3EPartnersSnapshot();
      const rows: Array<{
        value: string;
        label: string;
        title: string;
        rawJson: Record<string, unknown>;
        isPartnerFlag: boolean | null;
        isActive: boolean;
      }> = [];
      const pushRow = (r: {
        value: string;
        label: string;
        title: string;
        rawJson: Record<string, unknown>;
        isPartnerFlag: boolean | null;
        isActive: boolean;
      }) => {
        if (!r.value || !r.isActive) return;
        rows.push(r);
      };
      for (const p of snap.partners) {
        pushRow({
          value: (p.timekeeperId || p.id || p.displayName || '').trim(),
          label: (p.displayName || p.timekeeperId || p.id || '').trim(),
          title: p.title ?? '',
          rawJson: p.rawJson ?? {},
          isPartnerFlag: isTimekeeperPartnerFlag(p.rawJson),
          isActive: p.isActive !== false,
        });
      }
      for (const p of state.elite3ePartners ?? []) {
        pushRow({
          value: (p.timekeeperId || p.id || p.displayName || '').trim(),
          label: (p.displayName || p.timekeeperId || p.id || '').trim(),
          title: p.title ?? '',
          rawJson: p.rawJson ?? {},
          isPartnerFlag: isTimekeeperPartnerFlag(p.rawJson),
          isActive: p.isActive !== false,
        });
      }
      for (const tk of state.threeECatalog?.timekeepers ?? []) {
        pushRow({
          value: (tk.timekeeperId || tk.displayName || tk.name || '').trim(),
          label: (tk.displayName || tk.name || tk.timekeeperId || '').trim(),
          title: tk.title ?? '',
          rawJson: {},
          isPartnerFlag: typeof tk.isPartner === 'boolean' ? tk.isPartner : null,
          isActive: tk.active !== false,
        });
      }
      return rows;
    };

    if (key === '3e_partners') {
      const merged = collectMergedTimekeepers();
      const hasExplicitFlag = merged.some((r) => r.isPartnerFlag !== null);
      const items: Array<{ value: string; label: string }> = [];
      for (const r of merged) {
        const isPartner = hasExplicitFlag
          ? r.isPartnerFlag === true
          : isPartnerTitleOrCategory({ title: r.title, rawJson: r.rawJson });
        if (isPartner) {
          items.push({ value: r.value, label: r.label });
        }
      }
      if (items.length === 0) {
        for (const u of state.users ?? []) {
          if (u.active === false) continue;
          const roles = getUserRoles(u);
          if (
            roles.includes('responsible_partner') ||
            roles.includes('management_committee') ||
            roles.includes('general_counsel')
          ) {
            items.push({ value: u.id, label: u.name });
          }
        }
      }
      return {
        key: '3e_partners',
        label: 'Partners (3E Timekeepers: IsPartner)',
        source: 'Elite 3E Timekeepers (DisplayName where IsPartner)',
        suggestedFieldType: 'partner_picker',
        options: dedupeOptions(items, true),
      };
    }

    if (key === '3e_timekeepers') {
      const merged = collectMergedTimekeepers();
      const items: Array<{ value: string; label: string }> = merged.map((r) => ({
        value: r.value,
        label: r.label,
      }));
      if (items.length === 0) {
        for (const u of state.users ?? []) {
          if (u.active === false || u.role === 'none') continue;
          items.push({ value: u.id, label: u.name });
        }
      }
      return {
        key: '3e_timekeepers',
        label: 'All Timekeepers — Active (Elite 3E)',
        source: 'Elite 3E Timekeepers (DisplayName where Active)',
        suggestedFieldType: 'timekeeper_picker',
        options: dedupeOptions(items, true),
      };
    }

    if (key === '3e_offices') {
      const snap = loadLocalElite3EOfficesSnapshot();
      const items: Array<{ value: string; label: string }> = [];
      for (const o of snap.offices) {
        if (o.isActive === false) continue;
        const value = (o.officeCode || o.officeName || '').trim();
        const label = (o.officeName || o.officeCode || '').trim();
        if (value) items.push({ value, label });
      }
      for (const o of state.threeECatalog?.offices ?? []) {
        const value = (o.officeCode || o.officeName || '').trim();
        const label = (o.officeName || o.officeCode || '').trim();
        if (value) items.push({ value, label });
      }
      return {
        key: '3e_offices',
        label: 'Offices (Elite 3E)',
        source: 'Elite 3E API',
        suggestedFieldType: 'office_picker',
        options: dedupeOptions(items, true),
      };
    }

    if (key === '3e_practices') {
      const snap = loadLocalElite3EPracticesSnapshot();
      const items: Array<{ value: string; label: string }> = [];
      for (const p of snap.practices) {
        if (p.isActive === false) continue;
        const value = (p.practiceCode || p.practiceName || '').trim();
        const label = (p.practiceName || p.practiceCode || '').trim();
        if (value) items.push({ value, label });
      }
      for (const p of state.threeECatalog?.practices ?? []) {
        const value = (p.practiceCode || p.practiceName || '').trim();
        const label = (p.practiceName || p.practiceCode || '').trim();
        if (value) items.push({ value, label });
      }
      return {
        key: '3e_practices',
        label: 'Practice Groups (Elite 3E)',
        source: 'Elite 3E API',
        suggestedFieldType: 'practice_picker',
        options: dedupeOptions(items, true),
      };
    }

    if (key === '3e_party_roles') {
      const localRoles = collectDistinctLocalRoles(state.partyRelationships ?? []);
      const resolvedRoles = getCachedThreeEPartyRoles(localRoles);
      return {
        key: '3e_party_roles',
        label: 'Party Roles / Relationships (Elite 3E)',
        source:
          resolvedRoles.source === '3e_live'
            ? `Elite 3E (${resolvedRoles.entitySetUsed ?? 'Live OData'})`
            : 'Standard Legal Roles (3E fallback)',
        suggestedFieldType: 'select',
        options: dedupeOptions(
          resolvedRoles.roles.map((r) => ({ value: r.value, label: r.label })),
          true
        ),
      };
    }

    if (key === '3e_countries') {
      const resolvedCountries = getCachedThreeECountries(state);
      return {
        key: '3e_countries',
        label: 'Countries (ISO 3166-1 + Elite 3E)',
        source:
          resolvedCountries.source === '3e_live'
            ? `ISO 3166-1 + Elite 3E (${resolvedCountries.entitySetUsed ?? 'Live OData'})`
            : resolvedCountries.source === '3e_synced'
              ? `ISO 3166-1 + Synced 3E Clients (${resolvedCountries.syncedClientCountryCount} matched)`
              : 'ISO 3166-1 Standard (249 countries)',
        suggestedFieldType: 'country_picker',
        options: dedupeOptions(
          resolvedCountries.countries.map((c) => ({ value: c.value, label: c.label })),
          true
        ),
      };
    }

    const staticDef = STATIC_REFERENCE_DATASETS[key];
    if (staticDef) {
      return {
        key,
        label: staticDef.label,
        source: staticDef.source,
        suggestedFieldType: staticDef.suggestedFieldType,
        options: staticDef.options,
      };
    }

    return null;
  }

  const DATASET_KEYS = [
    '3e_partners',
    '3e_timekeepers',
    '3e_offices',
    '3e_practices',
    '3e_countries',
    '3e_party_roles',
    'jurisdictions',
    'client_types',
    'risk_bands',
    'currencies',
    'fee_arrangements',
  ];

  app.get('/api/nbi-control-plane/datasets', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const datasets = DATASET_KEYS.map((key) => {
      const resolved = resolveReferenceDataset(key);
      if (!resolved) return null;
      return {
        key: resolved.key,
        label: resolved.label,
        source: resolved.source,
        suggestedFieldType: resolved.suggestedFieldType,
        count: resolved.options.length,
      };
    }).filter((d): d is NonNullable<typeof d> => d !== null);
    res.json({ ok: true, datasets });
  });

  app.get('/api/nbi-control-plane/datasets/:key/options', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const key = String(req.params.key ?? '');
    if (key === '3e_party_roles') {
      await refreshThreeEPartyRolesCache({
        actorName: actor.name,
        localRoles: collectDistinctLocalRoles(state.partyRelationships ?? []),
      }).catch(() => undefined);
    } else if (key === '3e_countries') {
      await refreshThreeECountriesCache({
        actorName: actor.name,
        state,
      }).catch(() => undefined);
    }
    const dataset = resolveReferenceDataset(key);
    if (!dataset) {
      return res.status(404).json({ error: 'Dataset not found.' });
    }
    res.json({ ok: true, ...dataset });
  });

  app.get('/api/nbi-control-plane/live-pickers', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const partnersDs = resolveReferenceDataset('3e_partners');
    const timekeepersDs = resolveReferenceDataset('3e_timekeepers');
    const countriesDs = resolveReferenceDataset('3e_countries');
    const partyRolesDs = resolveReferenceDataset('3e_party_roles');
    res.json({
      ok: true,
      partners: (partnersDs?.options ?? []).map((o) => ({ id: o.value, name: o.label })),
      timekeepers: (timekeepersDs?.options ?? []).map((o) => ({ id: o.value, name: o.label })),
      countries: (countriesDs?.options ?? []).map((o) => ({ code: o.value, name: o.label })),
      partyRoles: (partyRolesDs?.options ?? []).map((o) => ({ value: o.value, label: o.label })),
    });
  });

  // 14. External system columns registry & live sync
  app.get('/api/nbi-control-plane/external-columns', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const systemFilter = typeof req.query.system === 'string' ? req.query.system.trim().toLowerCase() : '';
    const snap = getNbiControlPlaneSnapshot();
    const merged = mergeExternalColumns(snap.externalColumns);
    const columns = systemFilter
      ? merged.filter((c) => c.systemName === systemFilter)
      : merged;
    res.json({ ok: true, columns });
  });

  app.post('/api/nbi-control-plane/external-columns/sync', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    try {
      const result = await syncExternalSystemColumns(getActiveDbPool(), {
        id: actor.id,
        name: actor.name,
        role: actor.role,
        practice: actor.practice,
      });
      await recordAudit(req, actor, {
        action: 'NBI_EXTERNAL_COLUMNS_SYNCED',
        objectType: 'ExternalSystemColumn',
        objectId: 'ALL',
        afterValue: `syncedCount=${result.syncedCount}`,
        reason: 'Synced live Elite 3E & connector column metadata for Column Mapper',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(resolveHttpErrorStatus(err)).json({ error: (err as Error).message });
    }
  });

  // 15. Unmapped mandatory target columns report for a category version
  app.get('/api/nbi-control-plane/versions/:versionId/unmapped-required', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const unmapped = findUnmappedRequiredColumns(req.params.versionId);
    res.json({ ok: true, count: unmapped.length, unmapped });
  });

  // 16. Dry-Run Rule Engine Simulator
  app.post('/api/nbi-control-plane/versions/:versionId/simulate', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const snap = getNbiControlPlaneSnapshot();
    const version = snap.versions.find((v) => v.id === req.params.versionId);
    if (!version) return res.status(404).json({ error: 'Category version not found.' });

    const body = (req.body ?? {}) as {
      form?: Record<string, unknown>;
      threeE?: Record<string, unknown>;
      context?: Record<string, unknown>;
    };

    const result = evaluateCategoryVersion(version, snap.fieldDefinitions, {
      form: body.form && typeof body.form === 'object' ? body.form : {},
      threeE: body.threeE && typeof body.threeE === 'object' ? body.threeE : {},
      context: {
        ...(body.context && typeof body.context === 'object' ? body.context : {}),
        showArabicFields: state.complianceSettings?.showArabicFields !== false,
        userRole: actor.role,
        userRoles: getUserRoles(actor),
      },
    });

    res.json({ ok: true, versionId: version.id, versionLabel: version.versionLabel, evaluation: result });
  });

  // 16b. Live Draft Preview Simulator (evaluates unsaved in-memory draft without DB writes)
  app.post('/api/nbi-control-plane/simulate-draft', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied. Only NBI Control Plane admins may preview unsaved drafts.' });
    }
    const snap = getNbiControlPlaneSnapshot();
    const body = (req.body ?? {}) as {
      version?: Partial<NbiCategoryVersion>;
      form?: Record<string, unknown>;
      threeE?: Record<string, unknown>;
      context?: Record<string, unknown>;
    };
    const rawVer = body.version;
    if (!rawVer || typeof rawVer !== 'object') {
      return res.status(400).json({ error: 'version object is required.' });
    }

    const previewVersion: NbiCategoryVersion = {
      id: typeof rawVer.id === 'string' ? rawVer.id : 'draft-preview',
      categoryId: typeof rawVer.categoryId === 'string' ? rawVer.categoryId : 'preview',
      versionNumber: typeof rawVer.versionNumber === 'number' ? rawVer.versionNumber : 0,
      versionLabel: typeof rawVer.versionLabel === 'string' ? rawVer.versionLabel : 'Draft Preview',
      workflowVersion: typeof rawVer.workflowVersion === 'string' ? rawVer.workflowVersion : 'wf-v2.2',
      status: 'draft',
      notes: typeof rawVer.notes === 'string' ? rawVer.notes : '',
      draftedBy: actor.id,
      draftedByName: actor.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      fields: Array.isArray(rawVer.fields) ? rawVer.fields : [],
      rules: Array.isArray(rawVer.rules) ? rawVer.rules : [],
      gates: Array.isArray(rawVer.gates) ? rawVer.gates : [],
      approvals: Array.isArray(rawVer.approvals) ? rawVer.approvals : [],
      mappings: Array.isArray(rawVer.mappings) ? rawVer.mappings : [],
    };

    const showArabicOverride =
      typeof body.context?.showArabicFields === 'boolean'
        ? body.context.showArabicFields
        : state.complianceSettings?.showArabicFields !== false;

    const result = evaluateCategoryVersion(previewVersion, snap.fieldDefinitions, {
      form: body.form && typeof body.form === 'object' ? body.form : {},
      threeE: body.threeE && typeof body.threeE === 'object' ? body.threeE : {},
      context: {
        ...(body.context && typeof body.context === 'object' ? body.context : {}),
        showArabicFields: showArabicOverride,
        userRole: actor.role,
        userRoles: getUserRoles(actor),
      },
    });

    res.json({ ok: true, versionId: previewVersion.id, versionLabel: previewVersion.versionLabel, evaluation: result });
  });

  // 17. Preview mapped outbound payload for a version & external system (ready for G7 Phase D)
  app.post('/api/nbi-control-plane/versions/:versionId/preview-payload', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!isControlPlaneAdmin(actor)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const body = (req.body ?? {}) as { systemName?: NbiExternalSystem; values?: Record<string, unknown> };
    const systemName = (body.systemName || 'elite_3e') as NbiExternalSystem;
    const payload = buildCategoryPayloadForRequest(
      req.params.versionId,
      systemName,
      body.values && typeof body.values === 'object' ? body.values : {}
    );
    res.json({ ok: true, systemName, payload });
  });
}
