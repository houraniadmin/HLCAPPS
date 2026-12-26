import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  areRoleListsEqual,
  getUserRoles,
  isExecutiveAssistantJobTitle,
  normalizeUserRoles,
  userHasAnyRole,
  userHasRole,
  VALID_EA_TASK_SCOPES,
} from '../lib/roles.ts';
import type {
  DocumentRenewalRequest,
  EaTaskScope,
  Elite3EPartnerRecord,
  GroupMemberRole,
  PartnerEaMapping,
  Role,
  SecurityGroup,
  SecurityGroupType,
  UserGroupMembership,
  UserPersona,
} from '../types/domain.ts';
import { getActiveDbPool } from './db.ts';
import {
  DEFAULT_SECURITY_GROUPS,
  ROLE_CATALOG,
  VALID_GROUP_TYPES,
  VALID_ROLES,
  deleteEntraSyncedMembershipsDb,
  deleteGroupDb,
  deleteMembershipDb,
  deleteSyncedUsersDb,
  getDefaultRoleLabel,
  getEntraSyncMirrorStatsDb,
  insertEntraSyncRunDb,
  insertNewUserOnlyDb,
  loadEntraSyncedSnapshotsDb,
  saveLocalUsersSnapshot,
  updateUserFieldsOnlyDb,
  upsertEntraSyncedSnapshotDb,
  upsertGroupDb,
  upsertMembershipDb,
  upsertUserDb,
} from './userGroupService.ts';
import {
  buildEntraSyncPlan,
  getEntraSyncConfigStatus,
  probeEntraSyncConnection,
} from './entraDirectorySyncAdapter.ts';
import {
  generatePartnerEaMappingId,
  upsertDocumentRenewalRequestDb,
  upsertPartnerEaMappingDb,
} from './dbPartnerEa.ts';
import { getListingStoreSnapshot } from './elite3eListingStore.ts';
import { fetchElite3ETimekeepersFromPreview } from './elite3eManager.ts';
import {
  ensureResponsiblePartnerRoleOnUser,
  loadLocalElite3EPartnersSnapshot,
  matchPartnersToUsersByEmail,
  merge3EPartnersFromSources,
  normalizeEmail,
  promoteMappingsForLinkedPartner,
  saveElite3EPartnersDb,
  saveLocalElite3EPartnersSnapshot,
  saveLocalPartnerEaMappingsSnapshot,
  upsertElite3EPartnerDb,
} from './elite3ePartnerStore.ts';
import type { ThreeESyncResponse } from '../../supabase/functions/integration-3e-sync/index.ts';

const USER_GROUP_READ_ROLES = new Set<Role>([
  'it_admin',
  'general_counsel',
  'compliance_mlro',
  'management_committee',
  'read_only_auditor',
]);

const USER_GROUP_ADMIN_ROLES = new Set<Role>(['it_admin', 'general_counsel']);
const PARTNER_EA_ADMIN_ROLES = new Set<Role>(['it_admin', 'compliance_mlro', 'general_counsel']);

const CORE_ADMIN_GROUP_IDS = new Set(['grp-gc-exec', 'grp-it-admins']);

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 160;
}

function getAllowedEmailDomains(): string[] {
  const raw = (process.env.M365_ALLOWED_EMAIL_DOMAIN ?? '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

function sanitizeText(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? raw.trim().slice(0, maxLen) : '';
}

function isValidEntraGuid(val: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

export function registerUserGroupRoutes(
  app: Express,
  deps: {
    state: {
      personas: UserPersona[];
      securityGroups: SecurityGroup[];
      userGroupMemberships: UserGroupMembership[];
      partnerEaMappings: PartnerEaMapping[];
      elite3ePartners: Elite3EPartnerRecord[];
      documentRenewalRequests: DocumentRenewalRequest[];
      threeECatalog?: ThreeESyncResponse | null;
    };
    getActiveUser: (req: Request) => UserPersona;
    recordAudit: (
      req: Request,
      user: UserPersona,
      event: {
        action: string;
        objectType: string;
        objectId: string;
        beforeValue?: string;
        afterValue?: string;
        reason?: string;
        delegateForUserId?: string;
      }
    ) => Promise<unknown>;
  }
) {
  const { state, getActiveUser, recordAudit } = deps;

  function requireRead(req: Request, res: Response): UserPersona | null {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, USER_GROUP_READ_ROLES)) {
      res.status(403).json({
        error: 'Access denied. Only IT Admin, General Counsel, Compliance/MLRO, Management Committee, or Auditors can view User & Group Management.',
      });
      return null;
    }
    return user;
  }

  function requireAdmin(req: Request, res: Response): UserPersona | null {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, USER_GROUP_ADMIN_ROLES)) {
      res.status(403).json({
        error: 'Access denied. Only IT Administrator or General Counsel can modify users, roles, or security groups.',
      });
      return null;
    }
    return user;
  }

  app.get('/api/admin/users-groups', (req: Request, res: Response) => {
    const user = requireRead(req, res);
    if (!user) return;
    res.json({
      canManage: userHasAnyRole(user, USER_GROUP_ADMIN_ROLES),
      allowedEmailDomains: getAllowedEmailDomains(),
      roleCatalog: ROLE_CATALOG,
      users: state.personas.map((u) => ({
        ...u,
        roles: getUserRoles(u),
      })),
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });
  });

  app.post('/api/admin/users', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const name = sanitizeText(req.body?.name, 120);
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const role = sanitizeText(req.body?.role, 40) as Role;
    const roleLabel = sanitizeText(req.body?.roleLabel, 120) || getDefaultRoleLabel(role);
    const office = sanitizeText(req.body?.office, 80) || 'Dubai Onshore';
    const practice = sanitizeText(req.body?.practice, 80) || 'Corporate M&A';
    const department = sanitizeText(req.body?.department, 80) || practice;
    const managerId = sanitizeText(req.body?.managerId, 80) || undefined;
    const reason = sanitizeText(req.body?.reason, 300);
    const groupIds = Array.isArray(req.body?.groupIds)
      ? Array.from(new Set(req.body.groupIds.map((g: unknown) => sanitizeText(g, 80)).filter(Boolean)))
      : [];

    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Full name is required (min 2 characters).' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'A valid corporate email address is required.' });
    }
    const allowedDomains = getAllowedEmailDomains();
    if (allowedDomains.length > 0) {
      const emailDomain = email.split('@')[1] ?? '';
      if (!allowedDomains.includes(emailDomain)) {
        return res.status(400).json({
          error: `Email domain '${emailDomain}' is outside the authorized firm domain policy (${allowedDomains.join(', ')}).`,
        });
      }
    }
    if (!VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Invalid RBAC role selected.' });
    }
    if (req.body?.roles !== undefined && !Array.isArray(req.body.roles)) {
      return res.status(400).json({ error: 'Assigned roles must be an array of valid RBAC roles.' });
    }
    if (Array.isArray(req.body?.roles)) {
      const invalidExtra = req.body.roles.find(
        (r: unknown) => typeof r !== 'string' || !VALID_ROLES.has(r.trim() as Role)
      );
      if (invalidExtra !== undefined) {
        return res.status(400).json({ error: `Invalid additional RBAC role: ${String(invalidExtra)}` });
      }
    }
    const assignedRoles = normalizeUserRoles(role, req.body?.roles, VALID_ROLES);
    if (reason.length < 6) {
      return res.status(400).json({ error: 'Provide an audit reason (min 6 characters) for provisioning a user.' });
    }
    if (state.personas.some((u) => u.email.toLowerCase() === email)) {
      return res.status(409).json({ error: `A user account already exists for ${email}.` });
    }
    if (managerId && !state.personas.some((u) => u.id === managerId)) {
      return res.status(400).json({ error: 'Selected manager does not exist.' });
    }

    const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
    const newUser: UserPersona = {
      id,
      name,
      email,
      role,
      roles: assignedRoles,
      roleLabel,
      office,
      practice,
      department,
      managerId,
      entraObjectId: `entra-obj-pending-${id}`,
      mfaVerified: true,
      active: true,
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertUserDb(pool, newUser);
      } catch (err) {
        return res.status(500).json({ error: `Failed to persist user in database: ${(err as Error).message}` });
      }
    }
    state.personas.push(newUser);
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    // Attach optional initial security groups (auto-adding role's matching system group if selected)
    const addedMemberships: UserGroupMembership[] = [];
    for (const gid of groupIds) {
      const grp = state.securityGroups.find((g) => g.id === gid && g.active);
      if (!grp) continue;
      const membership: UserGroupMembership = {
        id: `ugm-${crypto.createHash('sha256').update(`${grp.id}:${newUser.id}`).digest('hex').slice(0, 12)}`,
        groupId: grp.id,
        userId: newUser.id,
        memberRole: 'member',
        addedBy: actor.name,
        reason: `Initial provisioning: ${reason}`,
        createdAt: new Date().toISOString(),
      };
      if (pool) await upsertMembershipDb(pool, membership).catch(() => {});
      state.userGroupMemberships.push(membership);
      addedMemberships.push(membership);
    }

    await recordAudit(req, actor, {
      action: 'USER_PROVISIONED',
      objectType: 'User',
      objectId: newUser.email,
      afterValue: `role=${newUser.role} roles=${assignedRoles.join(',')} office=${newUser.office} practice=${newUser.practice} groups=${addedMemberships.length}`,
      reason,
    });

    res.status(201).json({ user: newUser, memberships: addedMemberships });
  });

  app.patch('/api/admin/users/:id', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const target = state.personas.find((u) => u.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'User not found.' });

    const reason = sanitizeText(req.body?.reason, 300);
    const nextRole = req.body?.role !== undefined ? (sanitizeText(req.body.role, 40) as Role) : target.role;
    const nextActive = typeof req.body?.active === 'boolean' ? req.body.active : target.active;
    const nextName = req.body?.name !== undefined ? sanitizeText(req.body.name, 120) : target.name;
    const nextOffice = req.body?.office !== undefined ? sanitizeText(req.body.office, 80) : target.office;
    const nextPractice = req.body?.practice !== undefined ? sanitizeText(req.body.practice, 80) : target.practice;
    const nextDepartment = req.body?.department !== undefined ? sanitizeText(req.body.department, 80) : target.department;
    const nextRoleLabel = req.body?.roleLabel !== undefined
      ? sanitizeText(req.body.roleLabel, 120) || getDefaultRoleLabel(nextRole)
      : nextRole !== target.role
        ? getDefaultRoleLabel(nextRole)
        : target.roleLabel;
    const nextMfa = typeof req.body?.mfaVerified === 'boolean' ? req.body.mfaVerified : target.mfaVerified;
    const resetEntraBinding = req.body?.resetEntraBinding === true;
    const nextManagerId = req.body?.managerId !== undefined
      ? sanitizeText(req.body.managerId, 80) || undefined
      : target.managerId;

    const isUnassigned = nextRole === 'none';
    if (!isUnassigned && !VALID_ROLES.has(nextRole)) {
      return res.status(400).json({ error: 'Invalid RBAC role selected.' });
    }
    if (req.body?.roles !== undefined && !Array.isArray(req.body.roles)) {
      return res.status(400).json({ error: 'Assigned roles must be an array of valid RBAC roles.' });
    }
    if (Array.isArray(req.body?.roles)) {
      const invalidExtra = req.body.roles.find(
        (r: unknown) => typeof r !== 'string' || !VALID_ROLES.has(r.trim() as Role)
      );
      if (invalidExtra !== undefined) {
        return res.status(400).json({ error: `Invalid additional RBAC role: ${String(invalidExtra)}` });
      }
    }
    const prevRoles = getUserRoles(target);
    const nextRoles = isUnassigned
      ? []
      : req.body?.roles !== undefined
        ? normalizeUserRoles(nextRole, req.body.roles, VALID_ROLES)
        : normalizeUserRoles(nextRole, target.roles, VALID_ROLES);

    if (nextActive && (isUnassigned || nextRoles.length === 0)) {
      return res.status(400).json({
        error: 'Assign a valid RBAC role before activating this user account.',
      });
    }

    if (!nextName || nextName.length < 2) {
      return res.status(400).json({ error: 'Full name cannot be empty.' });
    }
    if (nextManagerId && nextManagerId === target.id) {
      return res.status(400).json({ error: 'A user cannot be their own manager.' });
    }
    if (nextManagerId && !state.personas.some((u) => u.id === nextManagerId)) {
      return res.status(400).json({ error: 'Selected manager does not exist.' });
    }

    const roleChanged = nextRole !== target.role || !areRoleListsEqual(prevRoles, nextRoles);
    const statusChanged = nextActive !== target.active;
    if ((roleChanged || statusChanged || resetEntraBinding) && reason.length < 6) {
      return res.status(400).json({
        error: 'An audit reason (min 6 characters) is required for role changes, account status changes, or SSO binding resets.',
      });
    }

    // Prevent self-deactivation lockout
    if (actor.id === target.id && !nextActive) {
      return res.status(400).json({ error: 'You cannot deactivate your own administrator account.' });
    }

    // Prevent removing the last active privileged administrator (GC or IT Admin)
    const wasPrivileged = target.active && userHasAnyRole(target, USER_GROUP_ADMIN_ROLES);
    const staysPrivileged = nextActive && nextRoles.some((r) => USER_GROUP_ADMIN_ROLES.has(r));
    if (wasPrivileged && !staysPrivileged) {
      const remainingAdmins = state.personas.filter(
        (u) => u.id !== target.id && u.active && userHasAnyRole(u, USER_GROUP_ADMIN_ROLES)
      );
      if (remainingAdmins.length === 0) {
        return res.status(400).json({
          error: 'Cannot deactivate or demote the last active platform administrator (General Counsel / IT Admin).',
        });
      }
    }

    const nextRoleManuallyOverridden =
      typeof req.body?.roleManuallyOverridden === 'boolean'
        ? req.body.roleManuallyOverridden
        : roleChanged && isExecutiveAssistantJobTitle(target.jobTitle || target.roleLabel)
          ? true
          : Boolean(target.roleManuallyOverridden);

    const beforeSnapshot = `role=${target.role} roles=${prevRoles.join(',')} active=${target.active} office=${target.office} practice=${target.practice} mfa=${target.mfaVerified} override=${Boolean(target.roleManuallyOverridden)}`;
    const updated: UserPersona = {
      ...target,
      name: nextName,
      role: nextRole,
      roles: nextRoles,
      roleLabel: nextRoleLabel,
      roleManuallyOverridden: nextRoleManuallyOverridden,
      office: nextOffice || target.office,
      practice: nextPractice || target.practice,
      department: nextDepartment || target.department,
      managerId: nextManagerId,
      mfaVerified: nextMfa,
      active: nextActive,
      entraObjectId: resetEntraBinding ? `entra-obj-pending-${target.id}` : target.entraObjectId,
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertUserDb(pool, updated);
      } catch (err) {
        return res.status(500).json({ error: `Failed to update user in database: ${(err as Error).message}` });
      }
    }
    Object.assign(target, updated);
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    const action = resetEntraBinding
      ? 'USER_SSO_BINDING_RESET'
      : statusChanged
        ? nextActive
          ? 'USER_REACTIVATED'
          : 'USER_DEACTIVATED'
        : roleChanged
          ? 'USER_ROLE_CHANGED'
          : 'USER_UPDATED';

    await recordAudit(req, actor, {
      action,
      objectType: 'User',
      objectId: target.email,
      beforeValue: beforeSnapshot,
      afterValue: `role=${updated.role} roles=${nextRoles.join(',')} active=${updated.active} office=${updated.office} practice=${updated.practice} mfa=${updated.mfaVerified}${resetEntraBinding ? ' sso=reset_pending' : ''}`,
      reason: reason || 'Profile metadata updated',
    });

    res.json({ user: updated });
  });

  app.post('/api/admin/groups', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const name = sanitizeText(req.body?.name, 100);
    const description = sanitizeText(req.body?.description, 300);
    const groupType = sanitizeText(req.body?.groupType, 40) as SecurityGroupType;
    const rawDefaultRole = sanitizeText(req.body?.defaultRole, 40);
    const defaultRole = rawDefaultRole ? (rawDefaultRole as Role) : null;
    const rawEntraId = sanitizeText(req.body?.entraGroupObjectId, 80);
    const mfaRequired = req.body?.mfaRequired !== false;
    const restrictedAccess = Boolean(req.body?.restrictedAccess);
    const reason = sanitizeText(req.body?.reason, 300);

    if (!name || name.length < 3) {
      return res.status(400).json({ error: 'Group name is required (min 3 characters).' });
    }
    if (!VALID_GROUP_TYPES.has(groupType)) {
      return res.status(400).json({ error: 'Invalid group type.' });
    }
    if (defaultRole && !VALID_ROLES.has(defaultRole)) {
      return res.status(400).json({ error: 'Invalid default role.' });
    }
    if (rawEntraId && !isValidEntraGuid(rawEntraId)) {
      return res.status(400).json({ error: 'Entra Group Object ID must be a valid GUID (or leave blank).' });
    }
    if (state.securityGroups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: `A group named '${name}' already exists.` });
    }

    const now = new Date().toISOString();
    const newGroup: SecurityGroup = {
      id: `grp-${crypto.randomUUID().slice(0, 8)}`,
      name,
      description,
      groupType,
      defaultRole,
      entraGroupObjectId: rawEntraId || null,
      mfaRequired,
      restrictedAccess,
      isSystem: false,
      active: true,
      createdBy: actor.name,
      createdAt: now,
      updatedAt: now,
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertGroupDb(pool, newGroup);
      } catch (err) {
        return res.status(500).json({ error: `Failed to save group in database: ${(err as Error).message}` });
      }
    }
    state.securityGroups.push(newGroup);

    await recordAudit(req, actor, {
      action: 'GROUP_CREATED',
      objectType: 'SecurityGroup',
      objectId: newGroup.name,
      afterValue: `type=${newGroup.groupType} restricted=${newGroup.restrictedAccess} mfa=${newGroup.mfaRequired}${newGroup.defaultRole ? ` defaultRole=${newGroup.defaultRole}` : ''}`,
      reason: reason || 'Security group created via admin console',
    });

    res.status(201).json({ group: newGroup });
  });

  app.patch('/api/admin/groups/:id', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const grp = state.securityGroups.find((g) => g.id === req.params.id);
    if (!grp) return res.status(404).json({ error: 'Group not found.' });

    const name = req.body?.name !== undefined ? sanitizeText(req.body.name, 100) : grp.name;
    const description = req.body?.description !== undefined ? sanitizeText(req.body.description, 300) : grp.description;
    const rawDefaultRole = req.body?.defaultRole !== undefined ? sanitizeText(req.body.defaultRole, 40) : grp.defaultRole ?? '';
    const defaultRole = rawDefaultRole ? (rawDefaultRole as Role) : null;
    const rawEntraId = req.body?.entraGroupObjectId !== undefined
      ? sanitizeText(req.body.entraGroupObjectId, 80)
      : grp.entraGroupObjectId ?? '';
    const mfaRequired = typeof req.body?.mfaRequired === 'boolean' ? req.body.mfaRequired : grp.mfaRequired;
    const restrictedAccess = typeof req.body?.restrictedAccess === 'boolean' ? req.body.restrictedAccess : grp.restrictedAccess;
    const active = typeof req.body?.active === 'boolean' ? req.body.active : grp.active;
    const reason = sanitizeText(req.body?.reason, 300);

    if (!name || name.length < 3) {
      return res.status(400).json({ error: 'Group name must be at least 3 characters.' });
    }
    if (defaultRole && !VALID_ROLES.has(defaultRole)) {
      return res.status(400).json({ error: 'Invalid default role.' });
    }
    if (rawEntraId && !isValidEntraGuid(rawEntraId)) {
      return res.status(400).json({ error: 'Entra Group Object ID must be a valid GUID (or leave blank).' });
    }
    if (CORE_ADMIN_GROUP_IDS.has(grp.id) && !active) {
      return res.status(400).json({ error: 'Core administrator security groups cannot be deactivated.' });
    }
    if (state.securityGroups.some((g) => g.id !== grp.id && g.name.toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: `Another group named '${name}' already exists.` });
    }

    const before = `name=${grp.name} active=${grp.active} restricted=${grp.restrictedAccess} mfa=${grp.mfaRequired}`;
    const updated: SecurityGroup = {
      ...grp,
      name: grp.isSystem ? grp.name : name,
      description,
      defaultRole,
      entraGroupObjectId: rawEntraId || null,
      mfaRequired,
      restrictedAccess,
      active,
      updatedAt: new Date().toISOString(),
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertGroupDb(pool, updated);
      } catch (err) {
        return res.status(500).json({ error: `Failed to update group in database: ${(err as Error).message}` });
      }
    }
    Object.assign(grp, updated);

    await recordAudit(req, actor, {
      action: 'GROUP_UPDATED',
      objectType: 'SecurityGroup',
      objectId: grp.name,
      beforeValue: before,
      afterValue: `name=${updated.name} active=${updated.active} restricted=${updated.restrictedAccess} mfa=${updated.mfaRequired}`,
      reason: reason || 'Group policy updated',
    });

    res.json({ group: updated });
  });

  app.delete('/api/admin/groups/:id', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const grp = state.securityGroups.find((g) => g.id === req.params.id);
    if (!grp) return res.status(404).json({ error: 'Group not found.' });
    if (grp.isSystem || DEFAULT_SECURITY_GROUPS.some((s) => s.id === grp.id && s.isSystem)) {
      return res.status(400).json({ error: 'System security groups are protected and cannot be deleted.' });
    }

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await deleteGroupDb(pool, grp.id);
      } catch (err) {
        return res.status(500).json({ error: `Failed to delete group: ${(err as Error).message}` });
      }
    }
    state.securityGroups = state.securityGroups.filter((g) => g.id !== grp.id);
    state.userGroupMemberships = state.userGroupMemberships.filter((m) => m.groupId !== grp.id);

    await recordAudit(req, actor, {
      action: 'GROUP_DELETED',
      objectType: 'SecurityGroup',
      objectId: grp.name,
      beforeValue: `id=${grp.id} type=${grp.groupType}`,
      reason: sanitizeText(req.body?.reason, 300) || 'Custom group deleted by administrator',
    });

    res.json({ ok: true });
  });

  app.post('/api/admin/groups/:id/members', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const grp = state.securityGroups.find((g) => g.id === req.params.id);
    if (!grp) return res.status(404).json({ error: 'Group not found.' });

    const userId = sanitizeText(req.body?.userId, 80);
    const memberRole = (sanitizeText(req.body?.memberRole, 20) === 'owner' ? 'owner' : 'member') as GroupMemberRole;
    const reason = sanitizeText(req.body?.reason, 300);

    const targetUser = state.personas.find((u) => u.id === userId);
    if (!targetUser) return res.status(404).json({ error: 'User not found.' });
    if (grp.restrictedAccess && reason.length < 6) {
      return res.status(400).json({
        error: 'An audit reason (min 6 characters) is required when granting membership in a restricted security group.',
      });
    }

    const existing = state.userGroupMemberships.find(
      (m) => m.groupId === grp.id && m.userId === targetUser.id
    );
    const membership: UserGroupMembership = existing
      ? { ...existing, memberRole, addedBy: actor.name, reason: reason || existing.reason }
      : {
          id: `ugm-${crypto.createHash('sha256').update(`${grp.id}:${targetUser.id}`).digest('hex').slice(0, 12)}`,
          groupId: grp.id,
          userId: targetUser.id,
          memberRole,
          addedBy: actor.name,
          reason: reason || 'Added via User & Group Management',
          createdAt: new Date().toISOString(),
        };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertMembershipDb(pool, membership);
      } catch (err) {
        return res.status(500).json({ error: `Failed to save group membership: ${(err as Error).message}` });
      }
    }
    if (existing) Object.assign(existing, membership);
    else state.userGroupMemberships.push(membership);
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    await recordAudit(req, actor, {
      action: existing ? 'GROUP_MEMBER_UPDATED' : 'GROUP_MEMBER_ADDED',
      objectType: 'SecurityGroup',
      objectId: grp.name,
      afterValue: `user=${targetUser.email} memberRole=${memberRole}`,
      reason: reason || 'Group membership updated',
    });

    res.status(existing ? 200 : 201).json({ membership });
  });

  app.delete('/api/admin/groups/:id/members/:userId', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const grp = state.securityGroups.find((g) => g.id === req.params.id);
    if (!grp) return res.status(404).json({ error: 'Group not found.' });

    const targetUser = state.personas.find((u) => u.id === req.params.userId);
    const existing = state.userGroupMemberships.find(
      (m) => m.groupId === grp.id && m.userId === req.params.userId
    );
    if (!existing) return res.status(404).json({ error: 'Membership not found.' });

    if (CORE_ADMIN_GROUP_IDS.has(grp.id)) {
      const remaining = state.userGroupMemberships.filter(
        (m) => m.groupId === grp.id && m.userId !== req.params.userId
      );
      if (remaining.length === 0) {
        return res.status(400).json({
          error: `Cannot remove the last member from core administrator group '${grp.name}'.`,
        });
      }
    }

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await deleteMembershipDb(pool, grp.id, req.params.userId);
      } catch (err) {
        return res.status(500).json({ error: `Failed to remove member: ${(err as Error).message}` });
      }
    }
    state.userGroupMemberships = state.userGroupMemberships.filter(
      (m) => !(m.groupId === grp.id && m.userId === req.params.userId)
    );
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    await recordAudit(req, actor, {
      action: 'GROUP_MEMBER_REMOVED',
      objectType: 'SecurityGroup',
      objectId: grp.name,
      beforeValue: `user=${targetUser?.email ?? req.params.userId} memberRole=${existing.memberRole}`,
      reason: sanitizeText(req.body?.reason, 300) || 'Member removed via User & Group Management',
    });

    res.json({ ok: true });
  });

  app.get('/api/admin/entra-sync/status', async (req: Request, res: Response) => {
    const user = requireRead(req, res);
    if (!user) return;
    const pool = getActiveDbPool();
    const mirror = pool
      ? await getEntraSyncMirrorStatsDb(pool).catch(() => ({ mirroredCount: 0, lastRun: null }))
      : { mirroredCount: 0, lastRun: null };
    res.json({
      ...getEntraSyncConfigStatus(),
      mirroredCount: mirror.mirroredCount,
      lastRun: mirror.lastRun,
    });
  });

  app.post('/api/admin/entra-sync/test', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;
    const probe = await probeEntraSyncConnection();
    res.status(probe.ok ? 200 : 200).json(probe);
  });

  app.post('/api/admin/entra-sync/sync', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const dryRun = req.body?.dryRun !== false;
    const includeAuthorizedGuests = req.body?.includeAuthorizedGuests !== false;
    const newUsersOnly = req.body?.newUsersOnly !== false;
    const rawDefaultRole = sanitizeText(req.body?.defaultRole, 40) as Role;
    const defaultRole: Role =
      rawDefaultRole && rawDefaultRole !== 'none' && VALID_ROLES.has(rawDefaultRole) && !USER_GROUP_ADMIN_ROLES.has(rawDefaultRole)
        ? rawDefaultRole
        : 'none';

    try {
      const pool = getActiveDbPool();
      const existingSnapshots = pool
        ? await loadEntraSyncedSnapshotsDb(pool).catch(() => undefined)
        : undefined;

      const plan = await buildEntraSyncPlan({
        existingUsers: state.personas,
        existingGroups: state.securityGroups,
        existingMemberships: state.userGroupMemberships,
        existingSnapshots,
        actor,
        defaultRole,
        includeAuthorizedGuests,
        newUsersOnly,
      });

      if (!dryRun) {
        let actuallyInserted = 0;
        for (const u of plan.usersToCreate) {
          if (pool) {
            const inserted = await insertNewUserOnlyDb(pool, u);
            if (!inserted) continue;
          }
          if (!state.personas.some((x) => x.id === u.id || x.email.toLowerCase() === u.email.toLowerCase())) {
            state.personas.push(u);
            actuallyInserted += 1;
          }
        }
        if (!newUsersOnly) {
          for (const upd of plan.usersToUpdate) {
            if (pool) await updateUserFieldsOnlyDb(pool, upd.after.id, upd.patch);
            const target = state.personas.find((x) => x.id === upd.after.id);
            if (target) Object.assign(target, upd.patch);
          }
        }
        if (pool) {
          for (const snap of plan.snapshotsToUpsert) {
            await upsertEntraSyncedSnapshotDb(pool, snap);
          }
          for (const snap of plan.snapshotsToBackfill) {
            await upsertEntraSyncedSnapshotDb(pool, snap);
          }
          await insertEntraSyncRunDb(pool, {
            id: `sync-${crypto.randomBytes(6).toString('hex')}`,
            triggeredByUserId: actor.id,
            triggeredByEmail: actor.email,
            dryRun: false,
            sourceCount: plan.sourceUserCount,
            insertedCount: actuallyInserted,
            updatedCount: newUsersOnly ? 0 : plan.usersToUpdate.length,
            unchangedCount: plan.unchangedCount,
            skippedInactive: plan.skippedInactive,
            skippedGuests: plan.skippedGuests,
            skippedOutsideDomain: plan.skippedOutsideDomain,
            defaultRole,
          }).catch(() => {});
        }
        for (const m of plan.membershipsToAdd) {
          if (pool) await upsertMembershipDb(pool, m);
          if (!state.userGroupMemberships.some((x) => x.groupId === m.groupId && x.userId === m.userId)) {
            state.userGroupMemberships.push(m);
          }
        }
        if (!newUsersOnly) {
          for (const rem of plan.membershipsToRemove) {
            if (pool) await deleteMembershipDb(pool, rem.groupId, rem.userId);
            state.userGroupMemberships = state.userGroupMemberships.filter(
              (x) => !(x.groupId === rem.groupId && x.userId === rem.userId)
            );
          }
        }

        saveLocalUsersSnapshot({
          users: state.personas,
          groups: state.securityGroups,
          memberships: state.userGroupMemberships,
        });

        for (const autoEa of plan.autoAssignedEaUsers) {
          await recordAudit(req, actor, {
            action: 'USER_ROLE_AUTO_ASSIGNED',
            objectType: 'User',
            objectId: autoEa.email,
            beforeValue: `role=${autoEa.previousRole} jobTitle=${autoEa.jobTitle}`,
            afterValue: `role=executive_assistant trigger=${autoEa.trigger}`,
            reason: `Entra ID sync auto-assigned executive_assistant because job_title matched "Executive Assistant" (role_manually_overridden=false).`,
          });
        }

        // Re-run email-based auto-match against stored Elite 3E partners
        if (state.elite3ePartners.length > 0) {
          const matchRes = matchPartnersToUsersByEmail({
            partners: state.elite3ePartners,
            users: state.personas,
            mappings: state.partnerEaMappings,
            actorName: actor.name,
          });
          if (matchRes.matchedPartners.length > 0 || matchRes.roleAssignedUsers.length > 0 || matchRes.promotedMappings.length > 0) {
            for (const ra of matchRes.roleAssignedUsers) {
              if (pool) await upsertUserDb(pool, ra.user).catch(() => {});
              await recordAudit(req, actor, {
                action: 'USER_ROLE_AUTO_ASSIGNED',
                objectType: 'User',
                objectId: ra.user.email,
                beforeValue: `role=${ra.previousRole}`,
                afterValue: `role+=responsible_partner (3e=${ra.partner.timekeeperId ?? ra.partner.displayName})`,
                reason: 'Entra ID user email matched synced Elite 3E partner record.',
              });
            }
            for (const pm of matchRes.promotedMappings) {
              if (pool) await upsertPartnerEaMappingDb(pool, pm).catch(() => {});
            }
            if (pool) {
              await saveElite3EPartnersDb(pool, state.elite3ePartners);
            }
            saveLocalElite3EPartnersSnapshot({
              lastSyncedAt: loadLocalElite3EPartnersSnapshot().lastSyncedAt,
              lastProtocolUsed: loadLocalElite3EPartnersSnapshot().lastProtocolUsed,
              partners: state.elite3ePartners,
            });
            saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);
            saveLocalUsersSnapshot({
              users: state.personas,
              groups: state.securityGroups,
              memberships: state.userGroupMemberships,
            });
          }
        }

        await recordAudit(req, actor, {
          action: 'ENTRA_DIRECTORY_SYNCED',
          objectType: 'DirectorySync',
          objectId: 'microsoft-graph',
          afterValue: `newUsersOnly=${newUsersOnly} includeAuthorizedGuests=${includeAuthorizedGuests} guestsIncluded=${plan.guestsIncluded} source=${plan.sourceUserCount} created=${actuallyInserted} updated=${newUsersOnly ? 0 : plan.usersToUpdate.length} unchanged=${plan.unchangedCount} eaAutoAssigned=${plan.autoAssignedEaUsers.length} grpAdded=${plan.membershipsToAdd.length} grpRemoved=${newUsersOnly ? 0 : plan.membershipsToRemove.length} defaultRole=${defaultRole}`,
          reason: newUsersOnly
            ? `Microsoft 365 Entra ID add-only sync executed by ${actor.name} (existing users, roles & gate access preserved)`
            : `Microsoft 365 Entra ID differential sync executed by ${actor.name}`,
        });
      }

      const mirrorStats = pool && !dryRun
        ? await getEntraSyncMirrorStatsDb(pool).catch(() => null)
        : null;

      res.json({
        dryRun,
        newUsersOnly,
        defaultRole,
        fetchedAt: plan.fetchedAt,
        sourceUserCount: plan.sourceUserCount,
        guestsIncluded: plan.guestsIncluded,
        skippedInactive: plan.skippedInactive,
        skippedGuests: plan.skippedGuests,
        skippedOutsideDomain: plan.skippedOutsideDomain,
        linkedGroupsCount: plan.linkedGroupsCount,
        mirroredCount: mirrorStats?.mirroredCount,
        summary: {
          toCreate: plan.usersToCreate.length,
          toUpdate: newUsersOnly ? 0 : plan.usersToUpdate.length,
          unchanged: plan.unchangedCount,
          membershipsToAdd: plan.membershipsToAdd.length,
          membershipsToRemove: newUsersOnly ? 0 : plan.membershipsToRemove.length,
          blockedDeactivations: plan.blockedDeactivations.length,
        },
        usersToCreate: plan.usersToCreate.slice(0, 50).map((u) => ({
          name: u.name,
          email: u.email,
          office: u.office,
          department: u.department,
          role: u.role,
        })),
        usersToUpdate: plan.usersToUpdate.slice(0, 50).map((u) => ({
          name: u.after.name,
          email: u.after.email,
          changes: u.changes,
        })),
        blockedDeactivations: plan.blockedDeactivations,
        membershipsToAdd: plan.membershipsToAdd.slice(0, 50).map((m) => ({
          groupName: state.securityGroups.find((g) => g.id === m.groupId)?.name ?? m.groupId,
          email: state.personas.find((u) => u.id === m.userId)?.email ?? m.userId,
        })),
        membershipsToRemove: plan.membershipsToRemove.slice(0, 50),
        autoAssignedEaUsers: plan.autoAssignedEaUsers,
        groupErrors: plan.groupErrors,
      });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/entra-sync/clear', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const SYNCED_ID_RE = /^usr-[0-9a-f]{8}$/i;

    // Identify accounts created by previous Entra ID sync while protecting admins, self, and sjamal
    const candidates = state.personas.filter((u) => {
      if (u.id === actor.id) return false;
      if (u.email.toLowerCase() === 'sjamal@houranipartners.com') return false;
      if (userHasAnyRole(u, USER_GROUP_ADMIN_ROLES)) return false;
      if (!SYNCED_ID_RE.test(u.id)) return false;
      const oid = u.entraObjectId ?? '';
      return GUID_RE.test(oid) || oid.startsWith('entra-obj-graph-');
    });

    const candidateIds = candidates.map((u) => u.id);
    const pool = getActiveDbPool();
    let deletedIds: string[] = candidateIds;
    let keptIds: string[] = [];
    let removedMemberships = 0;

    if (pool) {
      if (candidateIds.length > 0) {
        const dbResult = await deleteSyncedUsersDb(pool, candidateIds);
        deletedIds = dbResult.deletedIds;
        keptIds = dbResult.keptIds;
      }
      removedMemberships = await deleteEntraSyncedMembershipsDb(pool).catch(() => 0);
    }

    const deletedSet = new Set(deletedIds);
    state.personas = state.personas.filter((u) => !deletedSet.has(u.id));

    const beforeMemLen = state.userGroupMemberships.length;
    state.userGroupMemberships = state.userGroupMemberships.filter((m) => {
      if (deletedSet.has(m.userId)) return false;
      if (m.addedBy.startsWith('Entra Sync') || (m.reason ?? '').startsWith('Synced from Entra group')) {
        return false;
      }
      return true;
    });
    if (!pool) {
      removedMemberships = Math.max(0, beforeMemLen - state.userGroupMemberships.length);
    }
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    await recordAudit(req, actor, {
      action: 'ENTRA_SYNC_CLEARED',
      objectType: 'DirectorySync',
      objectId: 'microsoft-graph',
      beforeValue: `candidates=${candidateIds.length}`,
      afterValue: `deletedUsers=${deletedIds.length} keptReferenced=${keptIds.length} removedMemberships=${removedMemberships}`,
      reason: `Cleared previous Entra ID sync records before active-users-only resync`,
    });

    res.json({
      ok: true,
      deletedUsers: deletedIds.length,
      keptReferencedUsers: keptIds.length,
      removedMemberships,
    });
  });

  // -------------------------------------------------------------------------
  // Partner–Executive Assistant (EA) Mapping Management
  // Accessible to: it_admin, compliance_mlro, general_counsel (write)
  //                + read_only_auditor / Partners / EAs (scoped read)
  // -------------------------------------------------------------------------

  function requirePartnerEaAdmin(req: Request, res: Response): UserPersona | null {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, PARTNER_EA_ADMIN_ROLES)) {
      res.status(403).json({
        error: 'Access denied. Only IT Admin, Compliance / MLRO, or General Counsel can manage Partner–EA mappings.',
      });
      return null;
    }
    return user;
  }

  function sanitizeScopes(raw: unknown): EaTaskScope[] {
    if (!Array.isArray(raw)) return [];
    const out: EaTaskScope[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && VALID_EA_TASK_SCOPES.has(item.trim() as EaTaskScope)) {
        const key = item.trim() as EaTaskScope;
        if (!out.includes(key)) out.push(key);
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Elite 3E Partner Sync & Email-Based RBAC Mapping
  // -------------------------------------------------------------------------
  app.post('/api/admin/elite3e-partners/sync', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    const tkRes = await fetchElite3ETimekeepersFromPreview({ actorName: actor.name });
    const listingSnap = getListingStoreSnapshot();

    const catalogTimekeepers = state.threeECatalog?.timekeepers ?? [];
    const tkNameById = new Map<string, string>();
    for (const ct of catalogTimekeepers) {
      if (ct.timekeeperId) tkNameById.set(ct.timekeeperId.toLowerCase(), ct.displayName || ct.timekeeperId);
    }
    const catalogClientPartners = (state.threeECatalog?.clients ?? []).map((c) => {
      const tkId = (c.responsibleTimekeeperId ?? '').trim();
      return {
        timekeeperId: tkId || null,
        partnerName: (tkId ? tkNameById.get(tkId.toLowerCase()) : '') || null,
      };
    });

    const merged = merge3EPartnersFromSources({
      existing: state.elite3ePartners,
      apiTimekeepers: tkRes.timekeepers,
      catalogTimekeepers,
      listingClients: listingSnap.clients,
      catalogClientPartners,
    });
    state.elite3ePartners = merged.partners;

    const matchRes = matchPartnersToUsersByEmail({
      partners: state.elite3ePartners,
      users: state.personas,
      mappings: state.partnerEaMappings,
      actorName: actor.name,
    });

    const nowIso = new Date().toISOString();
    const protocolUsed: 'odata' | 'rest' | 'clients_only' =
      tkRes.ok && tkRes.protocolUsed ? tkRes.protocolUsed : 'clients_only';

    const pool = getActiveDbPool();
    const dbSaved = await saveElite3EPartnersDb(pool, state.elite3ePartners);
    saveLocalElite3EPartnersSnapshot({
      lastSyncedAt: nowIso,
      lastProtocolUsed: protocolUsed,
      partners: state.elite3ePartners,
    });

    for (const ra of matchRes.roleAssignedUsers) {
      if (pool) await upsertUserDb(pool, ra.user).catch(() => {});
      await recordAudit(req, actor, {
        action: 'USER_ROLE_AUTO_ASSIGNED',
        objectType: 'User',
        objectId: ra.user.email,
        beforeValue: `role=${ra.previousRole}`,
        afterValue: `role+=responsible_partner (3e=${ra.partner.timekeeperId ?? ra.partner.displayName})`,
        reason: 'Matched Elite 3E partner email address during Partner Sync.',
      });
    }

    if (matchRes.roleAssignedUsers.length > 0) {
      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });
    }

    if (matchRes.promotedMappings.length > 0) {
      for (const pm of matchRes.promotedMappings) {
        if (pool) await upsertPartnerEaMappingDb(pool, pm).catch(() => {});
      }
      saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);
    }

    await recordAudit(req, actor, {
      action: 'ELITE3E_PARTNERS_SYNCED',
      objectType: 'Elite3EPartner',
      objectId: protocolUsed,
      afterValue: `total=${state.elite3ePartners.length} added=${merged.addedCount} updated=${merged.updatedCount} apiTk=${tkRes.timekeepers.length} autoMatched=${matchRes.matchedPartners.length} rolesAssigned=${matchRes.roleAssignedUsers.length} promotedMappings=${matchRes.promotedMappings.length} dbSaved=${dbSaved}`,
      reason: tkRes.warning
        ? `Dual-source 3E partner sync (fallback warning: ${tkRes.warning})`
        : 'Synced partners from Elite 3E timekeepers endpoint and local synced 3E clients.',
    });

    res.json({
      ok: true,
      protocolUsed,
      endpointUsed: tkRes.endpointUsed,
      warning: tkRes.warning ?? null,
      dbSaved,
      syncedAt: nowIso,
      counts: {
        total: state.elite3ePartners.length,
        added: merged.addedCount,
        updated: merged.updatedCount,
        fromTimekeeperApi: tkRes.timekeepers.length,
        matchedByEmail: state.elite3ePartners.filter((p) => Boolean(p.linkedUserId)).length,
        newlyMatched: matchRes.matchedPartners.length,
        rolesAutoAssigned: matchRes.roleAssignedUsers.length,
        skippedOverrides: matchRes.skippedOverrideUsers.length,
        promotedMappings: matchRes.promotedMappings.length,
      },
    });
  });

  app.post('/api/admin/elite3e-partners/:id/link-user', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    const partner = state.elite3ePartners.find((p) => p.id === req.params.id);
    if (!partner) {
      return res.status(404).json({ error: 'Elite 3E partner record not found.' });
    }

    const userId = sanitizeText(req.body?.userId, 80);
    const emailInput = normalizeEmail(sanitizeText(req.body?.email, 160));
    const reason = sanitizeText(req.body?.reason, 300) || 'Admin manually linked Elite 3E partner to internal user email';

    const targetUser =
      (userId ? state.personas.find((u) => u.id === userId) : undefined) ??
      (emailInput ? state.personas.find((u) => normalizeEmail(u.email) === emailInput) : undefined);

    if (!targetUser) {
      return res.status(400).json({ error: 'Select a valid internal user or enter an existing user email address.' });
    }

    const before = `linkedUserId=${partner.linkedUserId ?? 'none'} email=${partner.email ?? 'none'} method=${partner.linkMethod}`;
    const nowIso = new Date().toISOString();
    partner.linkedUserId = targetUser.id;
    partner.linkMethod = 'manual_admin';
    partner.manuallyLinked = true;
    if (emailInput) {
      partner.email = emailInput;
    } else if (!partner.email) {
      partner.email = normalizeEmail(targetUser.email);
    }
    partner.updatedAt = nowIso;

    const roleRes = ensureResponsiblePartnerRoleOnUser(targetUser);
    const promoted = promoteMappingsForLinkedPartner({
      mappings: state.partnerEaMappings,
      elite3ePartnerId: partner.id,
      linkedUserId: targetUser.id,
      actorName: actor.name,
    });

    const pool = getActiveDbPool();
    if (pool) {
      await upsertElite3EPartnerDb(pool, partner).catch((err) => {
        console.warn('upsertElite3EPartnerDb warning:', (err as Error).message);
      });
      if (roleRes.changed) await upsertUserDb(pool, targetUser).catch(() => {});
      for (const pm of promoted) {
        await upsertPartnerEaMappingDb(pool, pm).catch(() => {});
      }
    }

    const localMeta = loadLocalElite3EPartnersSnapshot();
    saveLocalElite3EPartnersSnapshot({
      lastSyncedAt: localMeta.lastSyncedAt ?? nowIso,
      lastProtocolUsed: localMeta.lastProtocolUsed,
      partners: state.elite3ePartners,
    });
    saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);
    if (roleRes.changed) {
      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });
    }

    await recordAudit(req, actor, {
      action: 'ELITE3E_PARTNER_LINKED_TO_USER',
      objectType: 'Elite3EPartner',
      objectId: partner.id,
      delegateForUserId: targetUser.id,
      beforeValue: before,
      afterValue: `linkedUserId=${targetUser.id} email=${targetUser.email} roleAssigned=${roleRes.changed} promotedMappings=${promoted.length}`,
      reason,
    });

    res.json({
      partner,
      roleAssigned: roleRes.changed,
      skippedDueToOverride: roleRes.skippedDueToOverride,
      promotedMappings: promoted.length,
    });
  });

  app.get('/api/admin/partner-ea-mappings', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const canAdmin = userHasAnyRole(user, PARTNER_EA_ADMIN_ROLES);
    const canViewAll =
      canAdmin ||
      userHasAnyRole(user, [
        'read_only_auditor',
        'kyc_analyst',
        'conflicts_analyst',
        'conflicts_counsel',
        'management_committee',
      ]);
    const mappings = canViewAll
      ? state.partnerEaMappings
      : state.partnerEaMappings.filter(
          (m) => m.partnerUserId === user.id || m.eaUserId === user.id
        );

    const userById = new Map(state.personas.map((u) => [u.id, u]));
    const coveredUserIds = new Set<string>();

    // Unified partner rows: every synced 3E partner (linked OR unlinked) + any local responsible_partner user not yet in 3E
    const unifiedPartners: Array<{
      key: string;
      id: string;
      partnerUserId: string | null;
      elite3ePartnerId: string | null;
      timekeeperId: string | null;
      name: string;
      email: string;
      linkedUserEmail: string | null;
      linkedUserName: string | null;
      office: string;
      practice: string;
      title: string;
      source: 'timekeeper_api' | 'synced_clients' | 'both' | 'local_user';
      linkStatus: 'matched_auto' | 'matched_manual' | 'unlinked_3e' | 'local_only';
      isActive: boolean;
    }> = [];

    for (const p of state.elite3ePartners) {
      const linkedUser = p.linkedUserId ? userById.get(p.linkedUserId) : undefined;
      if (linkedUser) coveredUserIds.add(linkedUser.id);
      unifiedPartners.push({
        key: `3e:${p.id}`,
        id: p.id,
        partnerUserId: linkedUser?.id ?? p.linkedUserId ?? null,
        elite3ePartnerId: p.id,
        timekeeperId: p.timekeeperId ?? null,
        name: p.displayName,
        email: p.email ?? linkedUser?.email ?? '',
        linkedUserEmail: linkedUser?.email ?? null,
        linkedUserName: linkedUser?.name ?? null,
        office: p.officeCode ?? linkedUser?.office ?? '—',
        practice: p.practiceCode ?? linkedUser?.practice ?? '—',
        title: p.title ?? linkedUser?.jobTitle ?? 'Partner (3E)',
        source: p.source,
        linkStatus: linkedUser
          ? p.linkMethod === 'manual_admin'
            ? 'matched_manual'
            : 'matched_auto'
          : 'unlinked_3e',
        isActive: p.isActive,
      });
    }

    for (const u of state.personas) {
      if (!userHasRole(u, 'responsible_partner')) continue;
      if (coveredUserIds.has(u.id)) continue;
      unifiedPartners.push({
        key: `usr:${u.id}`,
        id: u.id,
        partnerUserId: u.id,
        elite3ePartnerId: null,
        timekeeperId: null,
        name: u.name,
        email: u.email,
        linkedUserEmail: u.email,
        linkedUserName: u.name,
        office: u.office,
        practice: u.practice,
        title: u.jobTitle ?? u.roleLabel,
        source: 'local_user',
        linkStatus: 'local_only',
        isActive: u.active,
      });
    }

    unifiedPartners.sort((a, b) => a.name.localeCompare(b.name));

    const executiveAssistants = state.personas
      .filter((u) => userHasRole(u, 'executive_assistant'))
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        office: u.office,
        practice: u.practice,
        jobTitle: u.jobTitle ?? u.roleLabel,
        active: u.active,
      }));

    const linkableUsers = canAdmin
      ? state.personas
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            office: u.office,
            practice: u.practice,
            role: u.role,
            active: u.active,
          }))
      : [];

    const snapMeta = loadLocalElite3EPartnersSnapshot();
    res.json({
      canManage: canAdmin,
      mappings,
      partners: unifiedPartners,
      executiveAssistants,
      linkableUsers,
      syncMeta: {
        lastSyncedAt: snapMeta.lastSyncedAt,
        lastProtocolUsed: snapMeta.lastProtocolUsed,
        total3EPartners: state.elite3ePartners.length,
        matchedCount: unifiedPartners.filter((p) => p.linkStatus === 'matched_auto' || p.linkStatus === 'matched_manual').length,
        unlinkedCount: unifiedPartners.filter((p) => p.linkStatus === 'unlinked_3e').length,
      },
      pendingRenewalsByPair: state.documentRenewalRequests
        .filter((dr) => dr.status === 'pending' || dr.status === 'rejected_reupload')
        .map((dr) => ({
          id: dr.id,
          partnerUserId: dr.responsiblePartnerId,
          eaUserId: dr.assignedEaId ?? dr.uploadedByEaId,
          clientName: dr.clientName,
          documentName: dr.documentName,
          status: dr.status,
          dueDate: dr.dueDate,
        })),
    });
  });

  app.post('/api/admin/partner-ea-mappings', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    const rawPartnerUserId = sanitizeText(req.body?.partnerUserId, 80) || null;
    const raw3EPartnerId = sanitizeText(req.body?.elite3ePartnerId, 80) || null;
    const eaUserId = sanitizeText(req.body?.eaUserId, 80);
    const isPrimary = Boolean(req.body?.isPrimary);
    const taskScopes = sanitizeScopes(req.body?.taskScopes);
    const effectiveFrom = sanitizeText(req.body?.effectiveFrom, 40) || new Date().toISOString();
    const effectiveTo = sanitizeText(req.body?.effectiveTo, 40) || null;
    const reason = sanitizeText(req.body?.reason, 300) || 'Partner–EA mapping assigned';

    let partnerUser = rawPartnerUserId
      ? state.personas.find((u) => u.id === rawPartnerUserId && userHasRole(u, 'responsible_partner'))
      : undefined;
    const threeEPartner = raw3EPartnerId
      ? state.elite3ePartners.find((p) => p.id === raw3EPartnerId)
      : undefined;

    if (!partnerUser && threeEPartner?.linkedUserId) {
      partnerUser = state.personas.find((u) => u.id === threeEPartner.linkedUserId);
    }

    if (!partnerUser && !threeEPartner) {
      return res.status(400).json({
        error: 'Select a valid Responsible Partner or synced Elite 3E partner record.',
      });
    }

    const ea = state.personas.find((u) => u.id === eaUserId && userHasRole(u, 'executive_assistant'));
    if (!ea) {
      return res.status(400).json({ error: 'Selected user must hold the executive_assistant role.' });
    }
    if (partnerUser && partnerUser.id === ea.id) {
      return res.status(400).json({ error: 'Partner and Executive Assistant must be different users.' });
    }
    if (taskScopes.length === 0) {
      return res.status(400).json({ error: 'Select at least one allowed task scope.' });
    }

    const effectivePartnerUserId = partnerUser?.id ?? null;
    const effective3EPartnerId = threeEPartner?.id ?? null;
    const partnerLabel = partnerUser?.name ?? threeEPartner?.displayName ?? 'Partner';

    const existingActive = state.partnerEaMappings.find((m) => {
      if (m.status !== 'active' || m.eaUserId !== ea.id) return false;
      if (effectivePartnerUserId && m.partnerUserId === effectivePartnerUserId) return true;
      if (!effectivePartnerUserId && effective3EPartnerId && m.elite3ePartnerId === effective3EPartnerId && !m.partnerUserId) return true;
      return false;
    });
    if (existingActive) {
      return res.status(409).json({
        error: `${ea.name} is already actively mapped to ${partnerLabel}. Update the existing mapping instead.`,
      });
    }

    const nowIso = new Date().toISOString();
    if (isPrimary) {
      for (const m of state.partnerEaMappings) {
        if (m.status !== 'active' || !m.isPrimary) continue;
        const samePartner = effectivePartnerUserId
          ? m.partnerUserId === effectivePartnerUserId
          : Boolean(effective3EPartnerId && m.elite3ePartnerId === effective3EPartnerId && !m.partnerUserId);
        if (samePartner) {
          m.isPrimary = false;
          m.updatedBy = actor.name;
          m.updatedAt = nowIso;
        }
      }
    }

    const mapping: PartnerEaMapping = {
      id: generatePartnerEaMappingId(),
      partnerUserId: effectivePartnerUserId,
      elite3ePartnerId: effective3EPartnerId,
      eaUserId: ea.id,
      isPrimary,
      taskScopes,
      status: 'active',
      effectiveFrom,
      effectiveTo,
      createdBy: actor.name,
      updatedBy: actor.name,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertPartnerEaMappingDb(pool, mapping);
      } catch (err) {
        return res.status(500).json({ error: `Failed to save Partner–EA mapping: ${(err as Error).message}` });
      }
    }
    state.partnerEaMappings.push(mapping);
    saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);

    await recordAudit(req, actor, {
      action: 'PARTNER_EA_MAPPED',
      objectType: 'PartnerEaMapping',
      objectId: mapping.id,
      delegateForUserId: effectivePartnerUserId ?? undefined,
      afterValue: `partner=${partnerLabel} 3ePartnerId=${effective3EPartnerId ?? 'none'} ea=${ea.name} primary=${isPrimary} scopes=${taskScopes.join(',')}`,
      reason,
    });

    res.status(201).json({ mapping });
  });

  app.patch('/api/admin/partner-ea-mappings/:id', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    const existing = state.partnerEaMappings.find((m) => m.id === req.params.id);
    if (!existing) return res.status(404).json({ error: 'Partner–EA mapping not found.' });

    const nextIsPrimary = typeof req.body?.isPrimary === 'boolean' ? req.body.isPrimary : existing.isPrimary;
    const nextScopes = req.body?.taskScopes !== undefined ? sanitizeScopes(req.body.taskScopes) : existing.taskScopes;
    const nextEffectiveTo = req.body?.effectiveTo !== undefined
      ? (sanitizeText(req.body.effectiveTo, 40) || null)
      : existing.effectiveTo ?? null;
    const reason = sanitizeText(req.body?.reason, 300) || 'Partner–EA mapping updated';

    if (nextScopes.length === 0) {
      return res.status(400).json({ error: 'At least one task scope must remain selected.' });
    }

    const before = `primary=${existing.isPrimary} scopes=${existing.taskScopes.join(',')} status=${existing.status}`;
    const nowIso = new Date().toISOString();
    if (nextIsPrimary && existing.status === 'active') {
      for (const m of state.partnerEaMappings) {
        if (m.id === existing.id || m.status !== 'active' || !m.isPrimary) continue;
        const samePartner = existing.partnerUserId
          ? m.partnerUserId === existing.partnerUserId
          : Boolean(existing.elite3ePartnerId && m.elite3ePartnerId === existing.elite3ePartnerId && !m.partnerUserId);
        if (samePartner) {
          m.isPrimary = false;
          m.updatedBy = actor.name;
          m.updatedAt = nowIso;
        }
      }
    }

    const updated: PartnerEaMapping = {
      ...existing,
      isPrimary: nextIsPrimary,
      taskScopes: nextScopes,
      effectiveTo: nextEffectiveTo,
      updatedBy: actor.name,
      updatedAt: nowIso,
    };

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await upsertPartnerEaMappingDb(pool, updated);
      } catch (err) {
        return res.status(500).json({ error: `Failed to update Partner–EA mapping: ${(err as Error).message}` });
      }
    }
    Object.assign(existing, updated);
    saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);

    await recordAudit(req, actor, {
      action: 'PARTNER_EA_UPDATED',
      objectType: 'PartnerEaMapping',
      objectId: existing.id,
      delegateForUserId: existing.partnerUserId ?? undefined,
      beforeValue: before,
      afterValue: `primary=${updated.isPrimary} scopes=${updated.taskScopes.join(',')} status=${updated.status}`,
      reason,
    });

    res.json({ mapping: existing });
  });

  app.post('/api/admin/partner-ea-mappings/:id/deactivate', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    const existing = state.partnerEaMappings.find((m) => m.id === req.params.id);
    if (!existing) return res.status(404).json({ error: 'Partner–EA mapping not found.' });

    const reason = sanitizeText(req.body?.reason, 300);
    if (reason.length < 6) {
      return res.status(400).json({
        error: 'A mandatory deactivation reason (minimum 6 characters) is required for auditability.',
      });
    }

    const reassignToEaId = sanitizeText(req.body?.reassignToEaId, 80) || '';
    const openRenewals = existing.partnerUserId
      ? state.documentRenewalRequests.filter(
          (dr) =>
            dr.responsiblePartnerId === existing.partnerUserId &&
            dr.assignedEaId === existing.eaUserId &&
            dr.status === 'pending'
        )
      : [];

    const pool = getActiveDbPool();
    const reassignedIds: string[] = [];
    if (reassignToEaId && openRenewals.length > 0) {
      const targetEa = state.personas.find((u) => u.id === reassignToEaId && userHasRole(u, 'executive_assistant'));
      if (!targetEa) {
        return res.status(400).json({ error: 'Reassignment target must be an Executive Assistant.' });
      }
      const nowIso = new Date().toISOString();
      for (const dr of openRenewals) {
        dr.assignedEaId = targetEa.id;
        dr.updatedAt = nowIso;
        reassignedIds.push(dr.id);
        if (pool) await upsertDocumentRenewalRequestDb(pool, dr).catch(() => {});
      }
    }

    const nowIso = new Date().toISOString();
    const updated: PartnerEaMapping = {
      ...existing,
      isPrimary: false,
      status: 'inactive',
      deactivationReason: reason,
      effectiveTo: nowIso,
      updatedBy: actor.name,
      updatedAt: nowIso,
    };

    if (pool) {
      try {
        await upsertPartnerEaMappingDb(pool, updated);
      } catch (err) {
        return res.status(500).json({ error: `Failed to deactivate Partner–EA mapping: ${(err as Error).message}` });
      }
    }
    Object.assign(existing, updated);
    saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);

    const partnerName =
      (existing.partnerUserId ? state.personas.find((u) => u.id === existing.partnerUserId)?.name : undefined) ??
      (existing.elite3ePartnerId
        ? state.elite3ePartners.find((p) => p.id === existing.elite3ePartnerId)?.displayName
        : undefined) ??
      'Partner';
    const ea = state.personas.find((u) => u.id === existing.eaUserId);
    await recordAudit(req, actor, {
      action: 'PARTNER_EA_DEACTIVATED',
      objectType: 'PartnerEaMapping',
      objectId: existing.id,
      delegateForUserId: existing.partnerUserId ?? undefined,
      beforeValue: `status=active partner=${partnerName} ea=${ea?.name ?? existing.eaUserId}`,
      afterValue: `status=inactive reassignedPendingRenewals=${reassignedIds.length}`,
      reason,
    });

    res.json({
      mapping: existing,
      reassignedRenewals: reassignedIds.length,
      remainingPendingRenewals: Math.max(0, openRenewals.length - reassignedIds.length),
    });
  });
}
