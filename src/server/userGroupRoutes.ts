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
import { redactAllSecrets } from './cryptoVault.ts';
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
import {
  fetchElite3EOfficesFromPreview,
  fetchElite3EPracticesFromPreview,
  fetchElite3ETimekeepersFromPreview,
} from './elite3eManager.ts';
import {
  ensureResponsiblePartnerRoleOnUser,
  isPartnerTitleOrCategory,
  loadLocalElite3EPartnersSnapshot,
  matchPartnersToUsersByEmail,
  merge3EPartnersFromSources,
  normalizeEmail,
  promoteMappingsForLinkedPartner,
  saveElite3EPartnersDb,
  saveLocalElite3EPartnersSnapshot,
  saveLocalPartnerEaMappingsSnapshot,
  summarizeElite3EPartnerTitles,
  upsertElite3EPartnerDb,
} from './elite3ePartnerStore.ts';
import {
  loadElite3EPracticesDb,
  loadLocalElite3EPracticesSnapshot,
  mergePracticesRecords,
  saveElite3EPracticesDb,
  saveLocalElite3EPracticesSnapshot,
} from './elite3ePracticeStore.ts';
import {
  loadElite3EOfficesDb,
  loadLocalElite3EOfficesSnapshot,
  mergeOfficesRecords,
  replaceElite3EOfficesDb,
  saveElite3EOfficesDb,
  saveLocalElite3EOfficesSnapshot,
} from './elite3eOfficeStore.ts';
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

  type DirectoryCandidate = {
    id: string;
    name: string;
    email: string;
    office: string;
    practice: string;
    jobTitle: string;
    role: Role;
    roleLabel: string;
    hasEaRole: boolean;
    active: boolean;
    source: 'local_rbac' | 'entra_mirror' | 'elite3e';
  };

  function normalizePersonNameKey(name: string | null | undefined): string {
    return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function isSynthetic3EEmail(email: string | null | undefined): boolean {
    return (email || '').trim().toLowerCase().endsWith('@3e-synced.local');
  }

  function isHouraniSyntheticEmail(email: string | null | undefined): boolean {
    return (email || '').trim().toLowerCase().endsWith('@hourani-synthetic.ae');
  }

  function compute3EUserId(partnerId: string): string {
    return `usr-3e-${crypto.createHash('sha256').update(partnerId).digest('hex').slice(0, 12)}`;
  }

  function computeEntraUserId(entraObjectId: string): string {
    return `usr-entra-${crypto.createHash('sha256').update(entraObjectId.toLowerCase()).digest('hex').slice(0, 12)}`;
  }

  /**
   * Removes duplicate UserPersona entries from state.personas (preferring real non-synthetic
   * emails over @3e-synced.local placeholders) and re-points any group memberships onto the
   * canonical user id. Returns the list of removed duplicate user IDs.
   */
  function deduplicatePersonasInMemory(): { removedIds: string[]; remappedIds: Map<string, string> } {
    const keptById = new Map<string, UserPersona>();
    const keptByRealEmail = new Map<string, UserPersona>();
    const keptBySyntheticEmail = new Map<string, UserPersona>();
    const remappedIds = new Map<string, string>();
    const removedIds: string[] = [];
    const nextPersonas: UserPersona[] = [];

    // Sort so non-synthetic (real RBAC / Entra) accounts always win over @3e-synced.local placeholders
    const ordered = [...state.personas].sort((a, b) => {
      const aSyn = isSynthetic3EEmail(a.email) ? 1 : 0;
      const bSyn = isSynthetic3EEmail(b.email) ? 1 : 0;
      return aSyn - bSyn;
    });

    for (const u of ordered) {
      const emailLow = (u.email || '').trim().toLowerCase();
      if (isHouraniSyntheticEmail(emailLow)) {
        removedIds.push(u.id);
        continue;
      }
      const synthetic = isSynthetic3EEmail(emailLow);
      const dupById = keptById.get(u.id);
      if (dupById) {
        removedIds.push(u.id);
        continue;
      }
      const dupByEmail = emailLow
        ? synthetic
          ? keptBySyntheticEmail.get(emailLow)
          : keptByRealEmail.get(emailLow)
        : undefined;
      if (dupByEmail) {
        remappedIds.set(u.id, dupByEmail.id);
        removedIds.push(u.id);
        continue;
      }
      keptById.set(u.id, u);
      if (emailLow) {
        if (synthetic) keptBySyntheticEmail.set(emailLow, u);
        else keptByRealEmail.set(emailLow, u);
      }
      nextPersonas.push(u);
    }

    if (removedIds.length > 0) {
      state.personas.length = 0;
      state.personas.push(...nextPersonas);

      if (remappedIds.size > 0) {
        const seenMemberKey = new Set<string>();
        const nextMemberships: UserGroupMembership[] = [];
        for (const m of state.userGroupMemberships) {
          const targetUserId = remappedIds.get(m.userId) ?? m.userId;
          const key = `${m.groupId}::${targetUserId}`;
          if (seenMemberKey.has(key)) continue;
          seenMemberKey.add(key);
          nextMemberships.push(targetUserId === m.userId ? m : { ...m, userId: targetUserId });
        }
        state.userGroupMemberships.length = 0;
        state.userGroupMemberships.push(...nextMemberships);
      }
    }

    return { removedIds, remappedIds };
  }

  async function buildDirectoryCandidates(): Promise<DirectoryCandidate[]> {
    deduplicatePersonasInMemory();
    const out: DirectoryCandidate[] = [];
    const seenEmails = new Set<string>();
    const seenIds = new Set<string>();
    const seenRealNames = new Set<string>();
    const seenAnyNames = new Set<string>();

    const pool = getActiveDbPool();
    const entraSnaps = pool ? await loadEntraSyncedSnapshotsDb(pool).catch(() => null) : null;
    const entraRealNames = new Set<string>();
    if (entraSnaps) {
      for (const snap of entraSnaps.values()) {
        if (!snap.accountEnabled) continue;
        const nameKey = normalizePersonNameKey(snap.displayName);
        if (nameKey && snap.email && !isSynthetic3EEmail(snap.email)) {
          entraRealNames.add(nameKey);
        }
      }
    }

    // 1. Local RBAC / real non-synthetic accounts first
    const orderedPersonas = [...state.personas].sort((a, b) => {
      const aSyn = isSynthetic3EEmail(a.email) ? 1 : 0;
      const bSyn = isSynthetic3EEmail(b.email) ? 1 : 0;
      return aSyn - bSyn;
    });

    for (const u of orderedPersonas) {
      const emailKey = (u.email || '').trim().toLowerCase();
      if (isHouraniSyntheticEmail(emailKey)) continue;
      const synthetic = isSynthetic3EEmail(emailKey);
      const nameKey = normalizePersonNameKey(u.name);
      if (seenIds.has(u.id)) continue;
      if (emailKey && seenEmails.has(emailKey)) continue;
      // Hide synthetic @3e-synced.local rows if a real RBAC or Entra user shares the exact same name
      if (synthetic && nameKey && (seenRealNames.has(nameKey) || entraRealNames.has(nameKey))) continue;
      // Collapse duplicate synthetic rows sharing the same display name
      if (synthetic && nameKey && seenAnyNames.has(nameKey)) continue;

      seenIds.add(u.id);
      if (emailKey) seenEmails.add(emailKey);
      if (nameKey) {
        seenAnyNames.add(nameKey);
        if (!synthetic) seenRealNames.add(nameKey);
      }
      out.push({
        id: u.id,
        name: u.name,
        email: synthetic ? '' : u.email,
        office: u.office,
        practice: u.practice,
        jobTitle: u.jobTitle ?? u.roleLabel,
        role: u.role,
        roleLabel: u.roleLabel,
        hasEaRole: userHasRole(u, 'executive_assistant'),
        active: u.active,
        source: synthetic ? 'elite3e' : 'local_rbac',
      });
    }

    // 2. Entra ID active mirror users
    if (entraSnaps) {
      for (const snap of entraSnaps.values()) {
        if (!snap.accountEnabled) continue;
        const emailKey = (snap.email || '').trim().toLowerCase();
        if (isHouraniSyntheticEmail(emailKey)) continue;
        const nameKey = normalizePersonNameKey(snap.displayName || snap.email);
        const id = `entra:${snap.entraObjectId}`;
        const provisionedId = computeEntraUserId(snap.entraObjectId);
        if (emailKey && seenEmails.has(emailKey)) continue;
        if (snap.localUserId && seenIds.has(snap.localUserId)) continue;
        if (seenIds.has(id) || seenIds.has(provisionedId)) continue;
        if (emailKey) seenEmails.add(emailKey);
        seenIds.add(id);
        seenIds.add(provisionedId);
        if (nameKey) {
          seenAnyNames.add(nameKey);
          if (emailKey && !isSynthetic3EEmail(emailKey)) seenRealNames.add(nameKey);
        }
        out.push({
          id,
          name: snap.displayName || snap.email,
          email: snap.email,
          office: snap.officeLocation || '—',
          practice: snap.department || '—',
          jobTitle: snap.jobTitle || 'Entra ID User',
          role: 'none',
          roleLabel: 'Synced (Entra ID)',
          hasEaRole: false,
          active: true,
          source: 'entra_mirror',
        });
      }
    }

    // 3. Elite 3E synced people not already represented via RBAC, provisioned usr-3e-*, or Entra ID
    for (const p of state.elite3ePartners) {
      if (p.linkedUserId && seenIds.has(p.linkedUserId)) continue;
      const provisionedId = compute3EUserId(p.id);
      if (seenIds.has(provisionedId)) continue;
      const emailKey = (p.email || '').trim().toLowerCase();
      const syntheticEmail = `${p.id.replace(/[^a-z0-9]/gi, '').toLowerCase()}@3e-synced.local`;
      if (emailKey && seenEmails.has(emailKey)) continue;
      if (seenEmails.has(syntheticEmail)) continue;
      const nameKey = normalizePersonNameKey(p.displayName);
      if (!p.displayName && !emailKey) continue;
      if (nameKey && (seenRealNames.has(nameKey) || (!emailKey && seenAnyNames.has(nameKey)))) continue;
      const id = `3e:${p.id}`;
      if (seenIds.has(id)) continue;
      if (emailKey) seenEmails.add(emailKey);
      seenIds.add(id);
      seenIds.add(provisionedId);
      if (nameKey) seenAnyNames.add(nameKey);
      out.push({
        id,
        name: p.displayName || p.email || p.id,
        email: emailKey && !isSynthetic3EEmail(emailKey) ? (p.email ?? '') : '',
        office: p.officeCode || '—',
        practice: p.practiceCode || '—',
        jobTitle: p.title || 'Elite 3E User',
        role: 'none',
        roleLabel: 'Synced (Elite 3E)',
        hasEaRole: false,
        active: p.isActive !== false,
        source: 'elite3e',
      });
    }

    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function resolveOrProvisionDirectoryUser(
    req: Request,
    actor: UserPersona,
    rawUserId: string,
    grantRole?: Role
  ): Promise<UserPersona | null> {
    const existing = state.personas.find((u) => u.id === rawUserId);
    if (existing) return existing;

    const pool = getActiveDbPool();
    let newUser: UserPersona | null = null;
    let sourceLabel = '';

    if (rawUserId.startsWith('entra:')) {
      const oid = rawUserId.slice('entra:'.length).trim().toLowerCase();
      if (!pool || !oid) return null;
      const snaps = await loadEntraSyncedSnapshotsDb(pool).catch(() => null);
      const snap = snaps?.get(oid);
      if (!snap) return null;
      const byEmail = state.personas.find(
        (u) => u.email.toLowerCase() === (snap.email || '').toLowerCase()
      );
      if (byEmail) return byEmail;
      const initialRole: Role = grantRole && grantRole !== 'none' ? grantRole : 'none';
      newUser = {
        id: `usr-entra-${crypto.createHash('sha256').update(oid).digest('hex').slice(0, 12)}`,
        name: snap.displayName || snap.email,
        email: snap.email,
        role: initialRole,
        roles: initialRole === 'none' ? [] : [initialRole],
        roleLabel: initialRole === 'none' ? getDefaultRoleLabel('none') : getDefaultRoleLabel(initialRole),
        office: snap.officeLocation || 'Dubai Onshore',
        practice: snap.department || 'General',
        department: snap.department || 'General',
        entraObjectId: snap.entraObjectId,
        jobTitle: snap.jobTitle || '',
        roleManuallyOverridden: initialRole !== 'none',
        mfaVerified: false,
        active: Boolean(snap.accountEnabled),
      };
      sourceLabel = 'Entra ID mirror';
    } else if (rawUserId.startsWith('3e:')) {
      const pid = rawUserId.slice('3e:'.length).trim();
      const partner = state.elite3ePartners.find((p) => p.id === pid);
      if (!partner) return null;
      if (partner.linkedUserId) {
        const linked = state.personas.find((u) => u.id === partner.linkedUserId);
        if (linked) return linked;
      }
      const computedId = compute3EUserId(partner.id);
      const existingByComputedId = state.personas.find((u) => u.id === computedId);
      if (existingByComputedId) return existingByComputedId;
      const normalizedPartnerEmail = (partner.email || '').trim().toLowerCase();
      if (normalizedPartnerEmail) {
        const byEmail = state.personas.find((u) => u.email.toLowerCase() === normalizedPartnerEmail);
        if (byEmail) return byEmail;
      }
      const syntheticEmail = `${partner.id.replace(/[^a-z0-9]/gi, '').toLowerCase()}@3e-synced.local`;
      const bySyntheticEmail = state.personas.find((u) => u.email.toLowerCase() === syntheticEmail);
      if (bySyntheticEmail) return bySyntheticEmail;

      // Prefer an unambiguous real RBAC or Entra ID match by full display name over a fake email
      const nameKey = normalizePersonNameKey(partner.displayName);
      if (nameKey) {
        const nameMatches = state.personas.filter(
          (u) => normalizePersonNameKey(u.name) === nameKey && !isSynthetic3EEmail(u.email)
        );
        if (nameMatches.length === 1) return nameMatches[0];
        if (pool) {
          const snaps = await loadEntraSyncedSnapshotsDb(pool).catch(() => null);
          if (snaps) {
            const entraMatches = Array.from(snaps.values()).filter(
              (s) => s.accountEnabled && normalizePersonNameKey(s.displayName) === nameKey
            );
            if (entraMatches.length === 1) {
              return resolveOrProvisionDirectoryUser(req, actor, `entra:${entraMatches[0].entraObjectId}`, grantRole);
            }
          }
        }
      }

      const initialRole: Role = grantRole && grantRole !== 'none' ? grantRole : 'none';
      newUser = {
        id: computedId,
        name: partner.displayName || partner.email || partner.id,
        email: normalizedPartnerEmail || syntheticEmail,
        role: initialRole,
        roles: initialRole === 'none' ? [] : [initialRole],
        roleLabel: initialRole === 'none' ? getDefaultRoleLabel('none') : getDefaultRoleLabel(initialRole),
        office: partner.officeCode || 'Dubai Onshore',
        practice: partner.practiceCode || 'General',
        department: partner.practiceCode || 'General',
        entraObjectId: '',
        jobTitle: partner.title || '',
        roleManuallyOverridden: initialRole !== 'none',
        mfaVerified: false,
        active: partner.isActive !== false,
      };
      sourceLabel = 'Elite 3E directory';
    }

    if (!newUser) return null;
    if (pool) {
      await upsertUserDb(pool, newUser);
    }
    state.personas.push(newUser);
    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });
    await recordAudit(req, actor, {
      action: 'USER_PROVISIONED_FROM_DIRECTORY',
      objectType: 'User',
      objectId: newUser.email,
      afterValue: `source=${sourceLabel} role=${newUser.role} office=${newUser.office}`,
      reason: `Auto-provisioned from ${sourceLabel} during admin assignment.`,
    });
    return newUser;
  }

  app.get('/api/admin/users-groups', async (req: Request, res: Response) => {
    const user = requireRead(req, res);
    if (!user) return;
    deduplicatePersonasInMemory();
    const directoryCandidates = await buildDirectoryCandidates();
    res.json({
      canManage: userHasAnyRole(user, USER_GROUP_ADMIN_ROLES),
      allowedEmailDomains: getAllowedEmailDomains(),
      roleCatalog: ROLE_CATALOG,
      users: state.personas
        .filter((u) => !isHouraniSyntheticEmail(u.email))
        .map((u) => ({
          ...u,
          roles: getUserRoles(u),
        })),
      directoryCandidates,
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

  app.get('/api/admin/groups/3e-practices', async (req: Request, res: Response) => {
    const actor = requireRead(req, res);
    if (!actor) return;
    const pool = getActiveDbPool();
    const localSnap = loadLocalElite3EPracticesSnapshot();
    const dbRows = await loadElite3EPracticesDb(pool);
    const practices = dbRows && dbRows.length > 0 ? dbRows : localSnap.practices;
    res.json({
      practices,
      meta: localSnap.meta,
      dbTable: 'public.elite3e_practices',
      sourceStorage: dbRows ? 'postgresql' : 'local_encrypted',
    });
  });

  app.post('/api/admin/groups/sync-3e-practices', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    try {
      const mode: 'force' | 'delta' = req.body?.mode === 'delta' ? 'delta' : 'force';
      const prevSnap = loadLocalElite3EPracticesSnapshot();
      const pool = getActiveDbPool();
      const existingTableRows =
        (await loadElite3EPracticesDb(pool)) ?? prevSnap.practices;

      const liveRes = await fetchElite3EPracticesFromPreview({
        actorName: actor.name,
        mode,
        watermarkIso: mode === 'delta' ? prevSnap.meta.watermarkIso : null,
      });

      const incomingMap = new Map<
        string,
        {
          practiceCode: string;
          practiceName: string;
          isActive: boolean;
          sourceSet: string;
          e3ChangedAt?: string | null;
        }
      >();

      for (const p of liveRes.practices) {
        const key = (p.practiceCode || p.practiceName).trim().toLowerCase();
        if (key && !incomingMap.has(key)) incomingMap.set(key, p);
      }
      // On force sync (or first sync with no live rows), also fold in cached catalog practices
      if (mode === 'force' || (!liveRes.ok && existingTableRows.length === 0)) {
        for (const cp of state.threeECatalog?.practices ?? []) {
          const pName = (cp.practiceName || cp.practiceCode || '').trim();
          const pCode = (cp.practiceCode || pName).trim();
          const key = (pCode || pName).toLowerCase();
          if (key && !incomingMap.has(key)) {
            incomingMap.set(key, {
              practiceCode: pCode,
              practiceName: pName,
              isActive: true,
              sourceSet: 'Cached3ECatalog',
              e3ChangedAt: null,
            });
          }
        }
      }

      const incoming = Array.from(incomingMap.values()).sort((a, b) =>
        a.practiceName.localeCompare(b.practiceName)
      );

      if (!liveRes.ok && incoming.length === 0 && existingTableRows.length === 0) {
        return res.status(502).json({
          ok: false,
          error: liveRes.warning || 'No practices were returned from Elite 3E or the local 3E catalog.',
          counts: {
            totalFound: 0,
            totalSavedInTable: 0,
            created: 0,
            updated: 0,
            skippedExisting: 0,
            totalPracticeGroups: state.securityGroups.filter((g) => g.groupType === 'practice').length,
          },
        });
      }

      const now = new Date().toISOString();
      const mergedTableRows =
        liveRes.modeUsed === 'force' && !liveRes.deltaFallbackUsed && liveRes.ok && incoming.length > 0
          ? mergePracticesRecords([], incoming, now)
          : mergePracticesRecords(existingTableRows, incoming, now);

      const practicesTableDbSaved = await saveElite3EPracticesDb(pool, mergedTableRows);
      const nextMeta = {
        lastSyncedAt: now,
        lastMode: liveRes.modeUsed,
        watermarkIso: liveRes.newWatermarkIso ?? prevSnap.meta.watermarkIso,
        source: liveRes.endpointUsed ?? prevSnap.meta.source ?? 'cached_catalog',
        deltaFallbackUsed: liveRes.deltaFallbackUsed,
      };
      saveLocalElite3EPracticesSnapshot({
        meta: nextMeta,
        practices: mergedTableRows,
      });

      let created = 0;
      let updated = 0;
      let skippedExisting = 0;
      const toPersistGroups: SecurityGroup[] = [];

      for (const pr of mergedTableRows) {
        const name = sanitizeText(pr.practiceName, 100);
        if (!name || name.length < 2) continue;
        const codeClean = pr.practiceCode.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 36) || 'item';
        const detId = `grp-3e-prac-${codeClean}`;
        const desc = `Synced from Elite 3E (${pr.sourceSet}, code: ${pr.practiceCode})`;

        const byId = state.securityGroups.find((g) => g.id === detId);
        if (byId && !byId.isSystem) {
          const changed = byId.name !== name || byId.description !== desc || byId.active !== pr.isActive;
          if (changed) {
            byId.name = name;
            byId.description = desc;
            byId.active = pr.isActive;
            byId.updatedAt = now;
            toPersistGroups.push(byId);
            updated++;
          } else {
            skippedExisting++;
          }
          continue;
        }

        const byName = state.securityGroups.find(
          (g) => g.name.toLowerCase() === name.toLowerCase()
        );
        if (byName) {
          skippedExisting++;
          continue;
        }

        const newGroup: SecurityGroup = {
          id: state.securityGroups.some((g) => g.id === detId)
            ? `grp-3e-prac-${crypto.randomUUID().slice(0, 8)}`
            : detId,
          name,
          description: desc,
          groupType: 'practice',
          defaultRole: null,
          entraGroupObjectId: null,
          mfaRequired: true,
          restrictedAccess: false,
          isSystem: false,
          active: pr.isActive,
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        };
        state.securityGroups.push(newGroup);
        toPersistGroups.push(newGroup);
        created++;
      }

      let groupsDbSaved = false;
      if (pool && toPersistGroups.length > 0) {
        try {
          for (const g of toPersistGroups) {
            await upsertGroupDb(pool, g);
          }
          groupsDbSaved = true;
        } catch (err) {
          console.warn('[sync-3e-practices] DB save warning:', (err as Error).message);
        }
      } else if (pool) {
        groupsDbSaved = true;
      }

      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });

      // Keep in-memory 3E catalog practices aligned when catalog is present
      if (state.threeECatalog && mergedTableRows.length > 0) {
        const existingCodes = new Set(
          state.threeECatalog.practices.map((x) => x.practiceCode.toLowerCase())
        );
        for (const pr of mergedTableRows) {
          if (!existingCodes.has(pr.practiceCode.toLowerCase())) {
            state.threeECatalog.practices.push({
              practiceCode: pr.practiceCode,
              practiceName: pr.practiceName,
              amlDefaultInScope: true,
            });
            existingCodes.add(pr.practiceCode.toLowerCase());
          }
        }
      }

      const dbSaved = practicesTableDbSaved && groupsDbSaved;
      await recordAudit(req, actor, {
        action: 'ELITE3E_PRACTICES_SYNCED_TO_GROUPS',
        objectType: 'SecurityGroup',
        objectId: nextMeta.source ?? 'cached_catalog',
        afterValue: `mode=${liveRes.modeUsed} incoming=${incoming.length} savedTable=${mergedTableRows.length} created=${created} updated=${updated} skipped=${skippedExisting} dbSaved=${dbSaved}`,
        reason: liveRes.warning
          ? `Synced 3E practices (${liveRes.modeUsed}) to public.elite3e_practices & Security Groups (warning: ${liveRes.warning})`
          : `Synced 3E practices (${liveRes.modeUsed}) to public.elite3e_practices & Security Groups.`,
      });

      res.json({
        ok: true,
        modeUsed: liveRes.modeUsed,
        deltaFallbackUsed: liveRes.deltaFallbackUsed,
        source: nextMeta.source,
        warning: liveRes.warning ?? null,
        dbSaved,
        dbTable: 'public.elite3e_practices',
        meta: nextMeta,
        counts: {
          totalFound: incoming.length,
          totalSavedInTable: mergedTableRows.length,
          created,
          updated,
          skippedExisting,
          totalPracticeGroups: state.securityGroups.filter((g) => g.groupType === 'practice').length,
        },
        practices: mergedTableRows,
      });
    } catch (err) {
      const msg = redactAllSecrets((err as Error)?.message || 'Failed to sync practices from Elite 3E.');
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/admin/groups/3e-offices', async (req: Request, res: Response) => {
    const actor = requireRead(req, res);
    if (!actor) return;
    const pool = getActiveDbPool();
    const localSnap = loadLocalElite3EOfficesSnapshot();
    const dbRows = await loadElite3EOfficesDb(pool);
    const rawOffices = dbRows && dbRows.length > 0 ? dbRows : localSnap.offices;
    const offices = rawOffices.filter((o) => o.sourceSet !== 'Cached3ECatalog');
    res.json({
      offices,
      meta: localSnap.meta,
      dbTable: 'public.elite3e_offices',
      sourceStorage: dbRows ? 'postgresql' : 'local_encrypted',
    });
  });

  app.post('/api/admin/groups/sync-3e-offices', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;

    try {
      const mode: 'force' | 'delta' = req.body?.mode === 'delta' ? 'delta' : 'force';
      const prevSnap = loadLocalElite3EOfficesSnapshot();
      const pool = getActiveDbPool();
      const existingTableRows = ((await loadElite3EOfficesDb(pool)) ?? prevSnap.offices).filter(
        (o) => o.sourceSet !== 'Cached3ECatalog'
      );

      const liveRes = await fetchElite3EOfficesFromPreview({
        actorName: actor.name,
        mode,
        watermarkIso: mode === 'delta' ? prevSnap.meta.watermarkIso : null,
      });

      if (!liveRes.ok) {
        return res.status(502).json({
          ok: false,
          error: liveRes.warning || 'Elite 3E did not return any office records. Existing saved offices were not overwritten with mock/cached values.',
          counts: {
            totalFound: 0,
            totalSavedInTable: existingTableRows.length,
            created: 0,
            updated: 0,
            skippedExisting: 0,
            removedOffices: 0,
            totalOfficeGroups: state.securityGroups.filter((g) => g.groupType === 'office').length,
          },
        });
      }

      const incomingMap = new Map<
        string,
        {
          officeCode: string;
          officeName: string;
          isActive: boolean;
          sourceSet: string;
          e3ChangedAt?: string | null;
        }
      >();
      for (const o of liveRes.offices) {
        const key = (o.officeCode || o.officeName).trim().toLowerCase();
        if (key && !incomingMap.has(key)) incomingMap.set(key, o);
      }
      const incoming = Array.from(incomingMap.values()).sort((a, b) =>
        a.officeName.localeCompare(b.officeName)
      );

      const now = new Date().toISOString();
      const shouldReplaceAll =
        liveRes.modeUsed === 'force' || liveRes.deltaFallbackUsed;
      const mergedTableRows = shouldReplaceAll
        ? mergeOfficesRecords([], incoming, now)
        : mergeOfficesRecords(existingTableRows, incoming, now);

      let officesTableDbSaved = false;
      let removedOfficesTable = 0;
      if (shouldReplaceAll) {
        const rep = await replaceElite3EOfficesDb(pool, mergedTableRows);
        officesTableDbSaved = rep.ok;
        removedOfficesTable = rep.removed;
      } else {
        officesTableDbSaved = await saveElite3EOfficesDb(pool, mergedTableRows);
      }

      const nextMeta = {
        lastSyncedAt: now,
        lastMode: liveRes.modeUsed,
        watermarkIso: liveRes.newWatermarkIso ?? prevSnap.meta.watermarkIso,
        source: liveRes.endpointUsed ?? prevSnap.meta.source ?? '/Office',
        deltaFallbackUsed: liveRes.deltaFallbackUsed,
      };
      saveLocalElite3EOfficesSnapshot({
        meta: nextMeta,
        offices: mergedTableRows,
      });

      let created = 0;
      let updated = 0;
      let skippedExisting = 0;
      let removedOfficeGroups = 0;
      const toPersistGroups: SecurityGroup[] = [];
      const keepOfficeGroupIds = new Set<string>();

      for (const off of mergedTableRows) {
        const name = sanitizeText(off.officeName, 100);
        if (!name || name.length < 2) continue;
        const codeClean = off.officeCode.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 36) || 'item';
        const detId = `grp-3e-off-${codeClean}`;
        const desc = `Synced from Elite 3E (${off.sourceSet}, code: ${off.officeCode})`;
        keepOfficeGroupIds.add(detId);

        const byId = state.securityGroups.find((g) => g.id === detId);
        if (byId && !byId.isSystem) {
          const changed =
            byId.name !== name ||
            byId.description !== desc ||
            byId.active !== off.isActive ||
            byId.groupType !== 'office';
          if (changed) {
            byId.name = name;
            byId.description = desc;
            byId.active = off.isActive;
            byId.groupType = 'office';
            byId.updatedAt = now;
            toPersistGroups.push(byId);
            updated++;
          } else {
            skippedExisting++;
          }
          continue;
        }

        const newGroup: SecurityGroup = {
          id: state.securityGroups.some((g) => g.id === detId)
            ? `grp-3e-off-${crypto.randomUUID().slice(0, 8)}`
            : detId,
          name,
          description: desc,
          groupType: 'office',
          defaultRole: null,
          entraGroupObjectId: null,
          mfaRequired: true,
          restrictedAccess: false,
          isSystem: false,
          active: off.isActive,
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        };
        keepOfficeGroupIds.add(newGroup.id);
        state.securityGroups.push(newGroup);
        toPersistGroups.push(newGroup);
        created++;
      }

      // Remove ALL office security groups NOT synced from Elite 3E (including legacy seeded offices)
      const groupsToRemove = state.securityGroups.filter(
        (g) => g.groupType === 'office' && !g.isSystem && !keepOfficeGroupIds.has(g.id)
      );
      const removedGroupIds = new Set(groupsToRemove.map((g) => g.id));
      if (groupsToRemove.length > 0) {
        state.securityGroups = state.securityGroups.filter((g) => !removedGroupIds.has(g.id));
        const membershipsToRemove = state.userGroupMemberships.filter((m) =>
          removedGroupIds.has(m.groupId)
        );
        state.userGroupMemberships = state.userGroupMemberships.filter(
          (m) => !removedGroupIds.has(m.groupId)
        );
        removedOfficeGroups = groupsToRemove.length;
        if (pool) {
          for (const m of membershipsToRemove) {
            await deleteMembershipDb(pool, m.groupId, m.userId).catch(() => {});
          }
          for (const g of groupsToRemove) {
            await deleteGroupDb(pool, g.id).catch(() => {});
          }
        }
      }

      let groupsDbSaved = false;
      if (pool && toPersistGroups.length > 0) {
        try {
          for (const g of toPersistGroups) {
            await upsertGroupDb(pool, g);
          }
          groupsDbSaved = true;
        } catch (err) {
          console.warn('[sync-3e-offices] DB save warning:', (err as Error).message);
        }
      } else if (pool) {
        groupsDbSaved = true;
      }

      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });

      // Replace in-memory 3E catalog offices strictly with live 3E offices (no mock offices kept)
      if (state.threeECatalog) {
        state.threeECatalog.offices = mergedTableRows.map((off) => ({
          officeCode: off.officeCode,
          officeName: off.officeName,
          jurisdiction: off.officeName,
        }));
      }

      // Populate matched members from Elite 3E & Entra ID into the synced 3E Office groups
      const officeMapRes = await syncPracticesAndEaFromAd(req, actor, pool).catch(() => null);
      const dbSaved = officesTableDbSaved && groupsDbSaved && (officeMapRes ? officeMapRes.dbSaved : true);
      await recordAudit(req, actor, {
        action: 'ELITE3E_OFFICES_SYNCED_TO_GROUPS',
        objectType: 'SecurityGroup',
        objectId: nextMeta.source,
        afterValue: `mode=${liveRes.modeUsed} incoming=${incoming.length} savedTable=${mergedTableRows.length} created=${created} updated=${updated} skipped=${skippedExisting} removedTable=${removedOfficesTable} removedGroups=${removedOfficeGroups} officeMembersAdded=${officeMapRes?.officeMembershipsAdded ?? 0} dbSaved=${dbSaved}`,
        reason: liveRes.warning
          ? `Kept only live Elite 3E offices (${liveRes.modeUsed}); removed ${removedOfficeGroups} non-3E office group(s) (warning: ${liveRes.warning})`
          : `Kept only live Elite 3E offices (${liveRes.modeUsed}); removed ${removedOfficeGroups} non-3E office group(s).`,
      });

      res.json({
        ok: true,
        modeUsed: liveRes.modeUsed,
        deltaFallbackUsed: liveRes.deltaFallbackUsed,
        source: nextMeta.source,
        warning: liveRes.warning ?? null,
        dbSaved,
        dbTable: 'public.elite3e_offices',
        meta: nextMeta,
        counts: {
          totalFound: incoming.length,
          totalSavedInTable: mergedTableRows.length,
          created,
          updated,
          skippedExisting,
          removedOffices: Math.max(removedOfficesTable, removedOfficeGroups),
          officeMembershipsAdded: officeMapRes?.officeMembershipsAdded ?? 0,
          totalOfficeGroups: state.securityGroups.filter((g) => g.groupType === 'office').length,
        },
        offices: mergedTableRows,
      });
    } catch (err) {
      const msg = redactAllSecrets((err as Error)?.message || 'Failed to sync offices from Elite 3E.');
      res.status(502).json({ error: msg });
    }
  });

  async function syncPracticesAndEaFromAd(
    req: Request,
    actor: UserPersona,
    pool: ReturnType<typeof getActiveDbPool>
  ): Promise<{
    practiceMembershipsAdded: number;
    officeMembershipsAdded: number;
    eaMembershipsAdded: number;
    eaRolesGranted: number;
    eaCandidatesFound: number;
    eaTotalMembers: number;
    eaSyncWarning?: string;
    usersProvisioned: number;
    matchedUsersCount: number;
    eaGroupId: string;
    dbSaved: boolean;
  }> {
    const nowIso = new Date().toISOString();
    const normPracticeText = (val: string): string =>
      val
        .toLowerCase()
        .replace(/\s*&\s*/g, ' and ')
        .replace(/\b(practice\s*group|practice|department|dept|group|team)\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const GENERIC_TOKENS = new Set([
      '',
      'general',
      'all',
      'staff',
      'admin',
      'administration',
      'management',
      'operations',
      'legal',
      'support',
      'corporate services',
      'n a',
      'na',
      'none',
    ]);

    const MA_PATTERN = /\b(m\s*&\s*a|m\s+and\s+a|mergers?\s*(?:&|and)\s*acquisitions?)\b/i;

    const splitDeptTokens = (raw: string): string[] => {
      if (!raw) return [];
      return Array.from(
        new Set(
          raw
            .split(/[;,|/\n]+/)
            .map((t) => t.trim())
            .filter(Boolean)
        )
      );
    };

    // Ensure Executive Assistants group exists in memory AND in PostgreSQL (even if previously missing due to CHECK constraint)
    let eaGroup = state.securityGroups.find(
      (g) => g.id === 'grp-executive-assistants' || g.defaultRole === 'executive_assistant'
    );
    if (!eaGroup) {
      eaGroup = {
        id: 'grp-executive-assistants',
        name: 'Executive Assistants',
        description: 'Auto-assigned group for synced Executive Assistants performing scoped Partner support tasks.',
        groupType: 'security',
        defaultRole: 'executive_assistant',
        entraGroupObjectId: null,
        mfaRequired: true,
        restrictedAccess: false,
        isSystem: true,
        active: true,
        createdBy: 'system',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.securityGroups.push(eaGroup);
    }
    const eaSyncErrors: string[] = [];
    if (pool) {
      try {
        await upsertGroupDb(pool, eaGroup);
      } catch (err) {
        const msg = (err as Error).message || String(err);
        // Self-heal missing 'executive_assistant' in security_groups default_role CHECK constraint
        if (/default_role|check constraint/i.test(msg)) {
          try {
            await pool.query(`
              DO $$
              DECLARE c RECORD;
              BEGIN
                FOR c IN
                  SELECT conname FROM pg_constraint
                   WHERE conrelid = 'public.security_groups'::regclass
                     AND contype = 'c'
                     AND pg_get_constraintdef(oid) ILIKE '%default_role%'
                LOOP
                  EXECUTE format('ALTER TABLE public.security_groups DROP CONSTRAINT %I', c.conname);
                END LOOP;
                ALTER TABLE public.security_groups
                  ADD CONSTRAINT security_groups_default_role_check CHECK (
                    default_role IS NULL OR default_role IN (
                      'none','requester','fee_earner','executive_assistant','responsible_partner',
                      'conflicts_analyst','conflicts_counsel','kyc_analyst','compliance_mlro',
                      'finance','general_counsel','management_committee','it_admin','read_only_auditor'
                    )
                  );
              END $$;
            `);
            await upsertGroupDb(pool, eaGroup);
          } catch (healErr) {
            eaSyncErrors.push(`EA group DB save failed: ${(healErr as Error).message}`);
            console.warn('[sync-practices-ea-from-ad] EA group self-heal warning:', (healErr as Error).message);
          }
        } else {
          eaSyncErrors.push(`EA group DB save failed: ${msg}`);
          console.warn('[sync-practices-ea-from-ad] EA group save warning:', msg);
        }
      }
    }

    // Load AD mirror snapshots and saved 3E practices table for accurate matching
    const entraSnaps = pool
      ? await loadEntraSyncedSnapshotsDb(pool).catch(() => null)
      : null;
    const saved3EPractices =
      (await loadElite3EPracticesDb(pool)) ?? loadLocalElite3EPracticesSnapshot().practices;
    const practiceCodeNameByGroupId = new Map<string, string[]>();
    for (const p of saved3EPractices) {
      const codeClean = p.practiceCode.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 36) || 'item';
      const detId = `grp-3e-prac-${codeClean}`;
      practiceCodeNameByGroupId.set(detId, [p.practiceCode, p.practiceName]);
    }

    const practiceGroups = state.securityGroups.filter((g) => g.groupType === 'practice' && g.active);
    const groupMatchers = practiceGroups.map((g) => {
      const aliases = new Set<string>();
      aliases.add(g.name.toLowerCase().trim());
      aliases.add(normPracticeText(g.name));
      for (const extra of practiceCodeNameByGroupId.get(g.id) ?? []) {
        aliases.add(extra.toLowerCase().trim());
        aliases.add(normPracticeText(extra));
      }
      return {
        group: g,
        exactSet: new Set(Array.from(aliases).filter(Boolean)),
        normNames: Array.from(aliases).filter((a) => a.length >= 4 && !GENERIC_TOKENS.has(a)),
        isStandaloneMa: /\bmergers?\s*(?:&|and)\s*acquisitions?\b/i.test(g.name),
        isAnyMa: MA_PATTERN.test(g.name),
      };
    });

    const maStandaloneGroups = groupMatchers.filter((gm) => gm.isStandaloneMa).map((gm) => gm.group);
    const maFallbackGroups = groupMatchers.filter((gm) => gm.isAnyMa).map((gm) => gm.group);
    const maTargetGroups = maStandaloneGroups.length > 0 ? maStandaloneGroups : maFallbackGroups;

    const matchPracticeGroups = (rawDept: string): SecurityGroup[] => {
      const tokens = splitDeptTokens(rawDept);
      const matchedById = new Map<string, SecurityGroup>();

      // Explicit M&A alias check (handles 3-char "M&A", "M & A", "Corporate M&A", etc.)
      if (MA_PATTERN.test(rawDept)) {
        for (const grp of maTargetGroups) {
          matchedById.set(grp.id, grp);
        }
      }

      for (const tok of tokens) {
        const low = tok.toLowerCase();
        const norm = normPracticeText(tok);
        if (!norm || GENERIC_TOKENS.has(norm)) continue;

        if (MA_PATTERN.test(tok)) {
          for (const grp of maTargetGroups) {
            matchedById.set(grp.id, grp);
          }
        }

        // Pass 1: exact match on token or normalized token
        let foundExact = false;
        for (const gm of groupMatchers) {
          if (gm.exactSet.has(low) || gm.exactSet.has(norm)) {
            matchedById.set(gm.group.id, gm.group);
            foundExact = true;
          }
        }
        if (foundExact) continue;
        // Pass 2: clear substring match for tokens >= 4 chars
        if (norm.length >= 4) {
          for (const gm of groupMatchers) {
            if (gm.normNames.some((n) => n.includes(norm) || (n.length >= 5 && norm.includes(n)))) {
              matchedById.set(gm.group.id, gm.group);
            }
          }
        }
      }
      return Array.from(matchedById.values());
    };

    const existingMembershipKey = new Set(
      state.userGroupMemberships.map((m) => `${m.groupId}::${m.userId}`)
    );

    const addMembershipIfMissing = async (
      grp: SecurityGroup,
      user: UserPersona,
      reason: string
    ): Promise<boolean> => {
      const key = `${grp.id}::${user.id}`;
      if (existingMembershipKey.has(key)) return false;
      const membership: UserGroupMembership = {
        id: `ugm-${crypto.createHash('sha256').update(`${grp.id}:${user.id}`).digest('hex').slice(0, 12)}`,
        groupId: grp.id,
        userId: user.id,
        memberRole: 'member',
        addedBy: actor.name,
        reason,
        createdAt: nowIso,
      };
      if (pool) {
        await upsertMembershipDb(pool, membership);
      }
      state.userGroupMemberships.push(membership);
      existingMembershipKey.add(key);
      return true;
    };

    // Build matchers for synced Elite 3E Office groups ONLY
    const saved3EOffices = (
      (await loadElite3EOfficesDb(pool)) ?? loadLocalElite3EOfficesSnapshot().offices
    ).filter((o) => o.sourceSet !== 'Cached3ECatalog');
    const officeAliasesByGroupId = new Map<string, { codes: Set<string>; names: Set<string> }>();
    for (const o of saved3EOffices) {
      const codeClean = o.officeCode.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 36) || 'item';
      const detId = `grp-3e-off-${codeClean}`;
      const entry = officeAliasesByGroupId.get(detId) ?? { codes: new Set<string>(), names: new Set<string>() };
      if (o.officeCode.trim()) entry.codes.add(o.officeCode.trim().toLowerCase());
      if (o.officeName.trim()) {
        entry.names.add(o.officeName.trim().toLowerCase());
        const normName = o.officeName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(office|hlc|branch)\b/g, ' ').replace(/\s+/g, ' ').trim();
        if (normName.length >= 3) entry.names.add(normName);
      }
      officeAliasesByGroupId.set(detId, entry);
    }
    const officeGroups = state.securityGroups.filter(
      (g) => g.groupType === 'office' && g.active && g.id.startsWith('grp-3e-off-')
    );
    const matchOfficeGroups = (rawValues: Array<string | null | undefined>): SecurityGroup[] => {
      const matched = new Map<string, SecurityGroup>();
      for (const raw of rawValues) {
        if (!raw) continue;
        const low = raw.trim().toLowerCase();
        if (!low || low === '—') continue;
        // Extract trailing code in parens e.g. "Dubai (HLC) (20)" -> "20"
        const parenCodeMatch = low.match(/\(([^()]{1,20})\)\s*$/);
        const parenCode = parenCodeMatch ? parenCodeMatch[1].trim() : '';
        const normVal = low.replace(/[^a-z0-9]+/g, ' ').replace(/\b(office|hlc|branch)\b/g, ' ').replace(/\s+/g, ' ').trim();
        for (const og of officeGroups) {
          const meta = officeAliasesByGroupId.get(og.id);
          const ogNameLow = og.name.toLowerCase().trim();
          const ogNorm = ogNameLow.replace(/[^a-z0-9]+/g, ' ').replace(/\b(office|hlc|branch)\b/g, ' ').replace(/\s+/g, ' ').trim();
          if (
            meta?.codes.has(low) ||
            (parenCode && meta?.codes.has(parenCode)) ||
            low === ogNameLow ||
            meta?.names.has(low) ||
            (normVal.length >= 3 && (meta?.names.has(normVal) || normVal === ogNorm)) ||
            (normVal.length >= 4 && ogNorm.length >= 4 && (ogNorm.includes(normVal) || normVal.includes(ogNorm)))
          ) {
            matched.set(og.id, og);
          }
        }
      }
      return Array.from(matched.values());
    };

    const partnerByEmail = new Map<string, Elite3EPartnerRecord>();
    const partnerByLinkedUser = new Map<string, Elite3EPartnerRecord>();
    for (const p of state.elite3ePartners) {
      if (p.email) partnerByEmail.set(p.email.toLowerCase(), p);
      if (p.linkedUserId) partnerByLinkedUser.set(p.linkedUserId, p);
    }

    let practiceMembershipsAdded = 0;
    let officeMembershipsAdded = 0;
    let eaMembershipsAdded = 0;
    let eaRolesGranted = 0;
    let usersProvisioned = 0;
    const matchedUserIds = new Set<string>();
    let dbSaved = Boolean(pool);

    // Clean any in-memory duplicate personas before matching
    deduplicatePersonasInMemory();

    let eaCandidatesFound = 0;
    const snapByEmail = new Map<string, { department: string; jobTitle: string; officeLocation: string; displayName: string; email: string; entraObjectId: string; localUserId: string | null; accountEnabled: boolean }>();
    const snapByOid = new Map<string, { department: string; jobTitle: string; officeLocation: string; displayName: string; email: string; entraObjectId: string; localUserId: string | null; accountEnabled: boolean }>();
    const snapByLocalId = new Map<string, { department: string; jobTitle: string; officeLocation: string; displayName: string; email: string; entraObjectId: string; localUserId: string | null; accountEnabled: boolean }>();
    const snapNameCounts = new Map<string, number>();
    const snapByUniqueName = new Map<string, { department: string; jobTitle: string; officeLocation: string; displayName: string; email: string; entraObjectId: string; localUserId: string | null; accountEnabled: boolean }>();
    if (entraSnaps) {
      for (const s of entraSnaps.values()) {
        if (s.email) snapByEmail.set(s.email.toLowerCase(), s);
        if (s.entraObjectId) snapByOid.set(s.entraObjectId.toLowerCase(), s);
        if (s.localUserId) snapByLocalId.set(s.localUserId, s);
        if (s.accountEnabled && s.displayName) {
          const nk = normalizePersonNameKey(s.displayName);
          if (nk) snapNameCounts.set(nk, (snapNameCounts.get(nk) ?? 0) + 1);
        }
      }
      for (const s of entraSnaps.values()) {
        if (!s.accountEnabled || !s.displayName) continue;
        const nk = normalizePersonNameKey(s.displayName);
        if (nk && snapNameCounts.get(nk) === 1) {
          snapByUniqueName.set(nk, s);
        }
      }
    }

    // 1. Evaluate all existing state.personas users (Practices + Offices from AD/3E + EA)
    for (const user of state.personas) {
      const emailLow = (user.email || '').toLowerCase();
      const rawOid = (user.entraObjectId || '')
        .toLowerCase()
        .replace(/^entra-obj-(graph-|seed-)?/, '');
      const snap =
        snapByLocalId.get(user.id) ??
        (rawOid ? snapByOid.get(rawOid) : undefined) ??
        (emailLow ? snapByEmail.get(emailLow) : undefined);
      const partner = partnerByLinkedUser.get(user.id) ?? (emailLow ? partnerByEmail.get(emailLow) : undefined);
      const combinedDept = [user.department, user.practice, snap?.department]
        .filter((x): x is string => Boolean(x && x.trim()))
        .join('; ');
      const matchedPractices = matchPracticeGroups(combinedDept);
      for (const pg of matchedPractices) {
        try {
          const added = await addMembershipIfMissing(
            pg,
            user,
            `Auto-matched from AD department (${snap?.department || user.department || user.practice})`
          );
          if (added) {
            practiceMembershipsAdded++;
            matchedUserIds.add(user.id);
          }
        } catch (err) {
          dbSaved = false;
          console.warn('[sync-practices-ea-from-ad] Practice membership save warning:', (err as Error).message);
        }
      }

      const matchedOffices = matchOfficeGroups([partner?.officeCode, snap?.officeLocation, user.office]);
      for (const og of matchedOffices) {
        try {
          const srcHint = partner?.officeCode
            ? `3E office ${partner.officeCode}`
            : snap?.officeLocation
              ? `AD office ${snap.officeLocation}`
              : `profile office ${user.office}`;
          const added = await addMembershipIfMissing(og, user, `Auto-matched from ${srcHint}`);
          if (added) {
            officeMembershipsAdded++;
            matchedUserIds.add(user.id);
          }
        } catch (err) {
          dbSaved = false;
          console.warn('[sync-practices-ea-from-ad] Office membership save warning:', (err as Error).message);
        }
      }

      const jobTitleCandidate = `${snap?.jobTitle ?? ''} ${user.jobTitle ?? ''} ${user.roleLabel ?? ''}`;
      const isEa =
        userHasRole(user, 'executive_assistant') ||
        isExecutiveAssistantJobTitle(jobTitleCandidate);
      if (isEa) {
        eaCandidatesFound++;
        if (!userHasRole(user, 'executive_assistant')) {
          const nextPrimary: Role = !user.role || user.role === 'none' ? 'executive_assistant' : user.role;
          user.role = nextPrimary;
          user.roles = normalizeUserRoles(
            nextPrimary,
            [...(user.roles ?? []), 'executive_assistant'],
            VALID_ROLES
          );
          if (nextPrimary === 'executive_assistant') {
            user.roleLabel = getDefaultRoleLabel('executive_assistant');
          }
          user.roleManuallyOverridden = false;
          if (pool) {
            await upsertUserDb(pool, user).catch((err) => {
              dbSaved = false;
              eaSyncErrors.push(`EA role save failed for ${user.name}: ${(err as Error).message}`);
              console.warn('[sync-practices-ea-from-ad] EA role save warning:', (err as Error).message);
            });
          }
          eaRolesGranted++;
        }
        try {
          const added = await addMembershipIfMissing(
            eaGroup,
            user,
            `Auto-assigned from Executive Assistant/Assistance title or role (${(snap?.jobTitle || user.jobTitle || user.roleLabel || 'executive_assistant').trim()})`
          );
          if (added) {
            eaMembershipsAdded++;
            matchedUserIds.add(user.id);
          }
        } catch (err) {
          dbSaved = false;
          eaSyncErrors.push(`EA group add failed for ${user.name}: ${(err as Error).message}`);
          console.warn('[sync-practices-ea-from-ad] EA membership save warning:', (err as Error).message);
        }
      }
    }

    // 2. Also evaluate active AD mirror users not yet in state.personas (Practices + Offices + EA)
    if (entraSnaps) {
      for (const snap of entraSnaps.values()) {
        if (!snap.accountEnabled) continue;
        const emailLow = (snap.email || '').toLowerCase();
        const oidLow = (snap.entraObjectId || '').toLowerCase();
        const candidateId = computeEntraUserId(snap.entraObjectId);
        if (emailLow && state.personas.some((u) => u.email.toLowerCase() === emailLow)) continue;
        if (snap.localUserId && state.personas.some((u) => u.id === snap.localUserId)) continue;
        if (state.personas.some((u) => u.id === candidateId || (oidLow && u.entraObjectId?.toLowerCase() === oidLow))) continue;

        const partner = emailLow ? partnerByEmail.get(emailLow) : undefined;
        const matchedPractices = matchPracticeGroups(snap.department || '');
        const matchedOffices = matchOfficeGroups([partner?.officeCode, snap.officeLocation]);
        const isEa = isExecutiveAssistantJobTitle(snap.jobTitle);
        if (matchedPractices.length === 0 && matchedOffices.length === 0 && !isEa) continue;

        const initialRole: Role = isEa ? 'executive_assistant' : 'none';
        const newUser: UserPersona = {
          id: candidateId,
          name: snap.displayName || snap.email,
          email: snap.email,
          role: initialRole,
          roles: initialRole === 'none' ? [] : [initialRole],
          roleLabel: getDefaultRoleLabel(initialRole),
          office: snap.officeLocation || partner?.officeCode || '—',
          practice: snap.department || 'General',
          department: snap.department || 'General',
          entraObjectId: snap.entraObjectId,
          jobTitle: snap.jobTitle || '',
          roleManuallyOverridden: false,
          mfaVerified: false,
          active: true,
        };
        if (pool) {
          await upsertUserDb(pool, newUser).catch((err) => {
            dbSaved = false;
            console.warn('[sync-practices-ea-from-ad] Provision warning:', (err as Error).message);
          });
        }
        state.personas.push(newUser);
        usersProvisioned++;
        if (isEa) eaRolesGranted++;
        matchedUserIds.add(newUser.id);

        for (const pg of matchedPractices) {
          try {
            const added = await addMembershipIfMissing(
              pg,
              newUser,
              `Auto-matched from AD department (${snap.department})`
            );
            if (added) practiceMembershipsAdded++;
          } catch {
            dbSaved = false;
          }
        }
        for (const og of matchedOffices) {
          try {
            const added = await addMembershipIfMissing(
              og,
              newUser,
              `Auto-matched from ${partner?.officeCode ? `3E office ${partner.officeCode}` : `AD office ${snap.officeLocation}`}`
            );
            if (added) officeMembershipsAdded++;
          } catch {
            dbSaved = false;
          }
        }
        if (isEa) {
          eaCandidatesFound++;
          try {
            const added = await addMembershipIfMissing(
              eaGroup,
              newUser,
              `Auto-assigned from Executive Assistant/Assistance AD title (${snap.jobTitle})`
            );
            if (added) eaMembershipsAdded++;
          } catch (err) {
            dbSaved = false;
            eaSyncErrors.push(`EA group add failed for ${newUser.name}: ${(err as Error).message}`);
          }
        }
      }
    }

    // 3. Also evaluate Elite 3E synced people (Offices from 3E) — never duplicate existing users
    //    and always prefer matching real RBAC / Entra ID users over synthetic @3e-synced.local rows.
    const personaNameCounts = new Map<string, number>();
    for (const u of state.personas) {
      if (isSynthetic3EEmail(u.email)) continue;
      const nk = normalizePersonNameKey(u.name);
      if (nk) personaNameCounts.set(nk, (personaNameCounts.get(nk) ?? 0) + 1);
    }

    for (const p of state.elite3ePartners) {
      const matchedOffices = matchOfficeGroups([p.officeCode]);
      if (matchedOffices.length === 0) continue;

      const emailLow = (p.email || '').trim().toLowerCase();
      const syntheticEmail = `${p.id.replace(/[^a-z0-9]/gi, '').toLowerCase()}@3e-synced.local`;
      const computedId = compute3EUserId(p.id);
      const nameKey = normalizePersonNameKey(p.displayName);

      // Try reusing an existing user first (linked ID, email, deterministic ID, synthetic email, or unambiguous real name)
      let targetUser: UserPersona | undefined =
        (p.linkedUserId ? state.personas.find((u) => u.id === p.linkedUserId) : undefined) ??
        (emailLow ? state.personas.find((u) => u.email.toLowerCase() === emailLow) : undefined) ??
        state.personas.find((u) => u.id === computedId || u.email.toLowerCase() === syntheticEmail);

      if (!targetUser && nameKey && personaNameCounts.get(nameKey) === 1) {
        targetUser = state.personas.find(
          (u) => !isSynthetic3EEmail(u.email) && normalizePersonNameKey(u.name) === nameKey
        );
      }

      // If still unmatched, check unambiguous Entra ID mirror user by display name before falling back
      if (!targetUser && nameKey) {
        const entraMatch = snapByUniqueName.get(nameKey);
        if (entraMatch) {
          const entraEmailLow = (entraMatch.email || '').toLowerCase();
          const entraId = computeEntraUserId(entraMatch.entraObjectId);
          targetUser =
            state.personas.find(
              (u) =>
                u.id === entraId ||
                (entraEmailLow && u.email.toLowerCase() === entraEmailLow) ||
                (entraMatch.entraObjectId && u.entraObjectId?.toLowerCase() === entraMatch.entraObjectId.toLowerCase())
            );
          if (!targetUser) {
            const isEa = isExecutiveAssistantJobTitle(entraMatch.jobTitle);
            const initialRole: Role = isEa ? 'executive_assistant' : 'none';
            targetUser = {
              id: entraId,
              name: entraMatch.displayName || entraMatch.email,
              email: entraMatch.email,
              role: initialRole,
              roles: initialRole === 'none' ? [] : [initialRole],
              roleLabel: getDefaultRoleLabel(initialRole),
              office: matchedOffices[0].name,
              practice: entraMatch.department || p.practiceCode || 'General',
              department: entraMatch.department || p.practiceCode || 'General',
              entraObjectId: entraMatch.entraObjectId,
              jobTitle: entraMatch.jobTitle || p.title || '',
              roleManuallyOverridden: false,
              mfaVerified: false,
              active: true,
            };
            if (pool) {
              await upsertUserDb(pool, targetUser).catch((err) => {
                dbSaved = false;
                console.warn('[sync-practices-ea-from-ad] Entra link provision warning:', (err as Error).message);
              });
            }
            state.personas.push(targetUser);
            personaNameCounts.set(nameKey, 1);
            usersProvisioned++;
            if (isEa) {
              eaRolesGranted++;
              eaCandidatesFound++;
              try {
                const added = await addMembershipIfMissing(
                  eaGroup,
                  targetUser,
                  `Auto-assigned from Executive Assistant/Assistance AD title (${entraMatch.jobTitle})`
                );
                if (added) eaMembershipsAdded++;
              } catch (err) {
                dbSaved = false;
                eaSyncErrors.push(`EA group add failed for ${targetUser.name}: ${(err as Error).message}`);
              }
            }
          }
        }
      }

      if (!targetUser) {
        targetUser = {
          id: computedId,
          name: p.displayName || p.email || p.id,
          email: emailLow || syntheticEmail,
          role: 'none',
          roles: [],
          roleLabel: getDefaultRoleLabel('none'),
          office: matchedOffices[0].name,
          practice: p.practiceCode || 'General',
          department: p.practiceCode || 'General',
          entraObjectId: '',
          jobTitle: p.title || '',
          roleManuallyOverridden: false,
          mfaVerified: false,
          active: p.isActive !== false,
        };
        if (pool) {
          await upsertUserDb(pool, targetUser).catch((err) => {
            dbSaved = false;
            console.warn('[sync-practices-ea-from-ad] 3E provision warning:', (err as Error).message);
          });
        }
        state.personas.push(targetUser);
        usersProvisioned++;
      }

      matchedUserIds.add(targetUser.id);
      for (const og of matchedOffices) {
        try {
          const added = await addMembershipIfMissing(og, targetUser, `Auto-matched from Elite 3E office (${p.officeCode})`);
          if (added) officeMembershipsAdded++;
        } catch {
          dbSaved = false;
        }
      }
    }

    // Cleanup any obsolete synthetic @3e-synced.local users that duplicate a real RBAC/Entra user by display name
    const realUserByName = new Map<string, UserPersona>();
    for (const u of state.personas) {
      if (isSynthetic3EEmail(u.email)) continue;
      const nk = normalizePersonNameKey(u.name);
      if (nk && personaNameCounts.get(nk) === 1) realUserByName.set(nk, u);
    }
    const syntheticToRemove = new Map<string, UserPersona>();
    const seenSyntheticNames = new Map<string, UserPersona>();
    for (const u of state.personas) {
      if (!isSynthetic3EEmail(u.email)) continue;
      const nk = normalizePersonNameKey(u.name);
      const realMatch = nk ? realUserByName.get(nk) : undefined;
      if (realMatch) {
        syntheticToRemove.set(u.id, realMatch);
      } else if (nk) {
        const firstSyn = seenSyntheticNames.get(nk);
        if (firstSyn && firstSyn.id !== u.id) {
          syntheticToRemove.set(u.id, firstSyn);
        } else {
          seenSyntheticNames.set(nk, u);
        }
      }
    }
    if (syntheticToRemove.size > 0) {
      for (const m of [...state.userGroupMemberships]) {
        const canonical = syntheticToRemove.get(m.userId);
        if (!canonical) continue;
        const grp = state.securityGroups.find((g) => g.id === m.groupId);
        if (grp) {
          try {
            await addMembershipIfMissing(grp, canonical, m.reason || 'Migrated from duplicate 3E record');
          } catch {
            // non-fatal
          }
        }
        if (pool) {
          await deleteMembershipDb(pool, m.groupId, m.userId).catch(() => {});
        }
      }
      const rmSet = new Set(syntheticToRemove.keys());
      const keepMemberships = state.userGroupMemberships.filter((m) => !rmSet.has(m.userId));
      state.userGroupMemberships.length = 0;
      state.userGroupMemberships.push(...keepMemberships);
      const keepPersonas = state.personas.filter((u) => !rmSet.has(u.id));
      state.personas.length = 0;
      state.personas.push(...keepPersonas);
      if (pool) {
        await deleteSyncedUsersDb(pool, Array.from(rmSet)).catch(() => {});
      }
    }

    saveLocalUsersSnapshot({
      users: state.personas,
      groups: state.securityGroups,
      memberships: state.userGroupMemberships,
    });

    await recordAudit(req, actor, {
      action: 'AD_PRACTICES_AND_EA_SYNCED',
      objectType: 'SecurityGroup',
      objectId: 'entra-3e-auto-map',
      afterValue: `practiceAdded=${practiceMembershipsAdded} officeAdded=${officeMembershipsAdded} eaAdded=${eaMembershipsAdded} eaRolesGranted=${eaRolesGranted} usersProvisioned=${usersProvisioned} matchedUsers=${matchedUserIds.size} dbSaved=${dbSaved}`,
      reason: 'Mapped AD departments to multiple practices (incl. M&A -> Mergers & Acquisitions), 3E/Entra users to 3E offices, and Executive Assistant/Assistance users into Executive Assistants group.',
    });

    const eaTotalMembers = state.userGroupMemberships.filter((m) => m.groupId === eaGroup.id).length;
    const eaSyncWarning = eaSyncErrors.length > 0 ? eaSyncErrors.slice(0, 2).join(' | ') : undefined;

    return {
      practiceMembershipsAdded,
      officeMembershipsAdded,
      eaMembershipsAdded,
      eaRolesGranted,
      eaCandidatesFound,
      eaTotalMembers,
      eaSyncWarning,
      usersProvisioned,
      matchedUsersCount: matchedUserIds.size,
      eaGroupId: eaGroup.id,
      dbSaved,
    };
  }

  app.post('/api/admin/groups/sync-practices-ea-from-ad', async (req: Request, res: Response) => {
    const actor = requireAdmin(req, res);
    if (!actor) return;
    try {
      const pool = getActiveDbPool();
      const result = await syncPracticesAndEaFromAd(req, actor, pool);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = redactAllSecrets((err as Error)?.message || 'Failed to map practices and EAs from AD.');
      res.status(500).json({ error: msg });
    }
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

    const targetUser = await resolveOrProvisionDirectoryUser(req, actor, userId);
    if (!targetUser) return res.status(404).json({ error: 'User not found in firm directory, Entra ID mirror, or Elite 3E records.' });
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

        // Auto-map AD departments -> multiple practice groups & Executive Assistant/Assistance -> EA group + tables
        const adAutoMap = await syncPracticesAndEaFromAd(req, actor, pool);

        await recordAudit(req, actor, {
          action: 'ENTRA_DIRECTORY_SYNCED',
          objectType: 'DirectorySync',
          objectId: 'microsoft-graph',
          afterValue: `newUsersOnly=${newUsersOnly} includeAuthorizedGuests=${includeAuthorizedGuests} guestsIncluded=${plan.guestsIncluded} source=${plan.sourceUserCount} created=${actuallyInserted} updated=${newUsersOnly ? 0 : plan.usersToUpdate.length} unchanged=${plan.unchangedCount} eaAutoAssigned=${plan.autoAssignedEaUsers.length} grpAdded=${plan.membershipsToAdd.length} grpRemoved=${newUsersOnly ? 0 : plan.membershipsToRemove.length} practiceMapped=${adAutoMap.practiceMembershipsAdded} eaGroupMapped=${adAutoMap.eaMembershipsAdded} defaultRole=${defaultRole}`,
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
  interface PartnerSyncResultPayload {
    ok: true;
    protocolUsed: 'odata' | 'rest' | 'clients_only';
    endpointUsed: string | null;
    warning: string | null;
    dbSaved: boolean;
    syncedAt: string;
    counts: {
      total: number;
      partnerTitleMatches: number;
      added: number;
      updated: number;
      fromTimekeeperApi: number;
      matchedByEmail: number;
      newlyMatched: number;
      rolesAutoAssigned: number;
      skippedOverrides: number;
      skippedNonPartners: number;
      promotedMappings: number;
    };
  }

  const partnerSyncStatus: {
    running: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    triggeredBy: string | null;
    lastError: string | null;
    lastResult: PartnerSyncResultPayload | null;
  } = {
    running: false,
    startedAt: null,
    finishedAt: null,
    triggeredBy: null,
    lastError: null,
    lastResult: null,
  };

  async function executeElite3EPartnerSync(req: Request, actor: UserPersona): Promise<PartnerSyncResultPayload> {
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
        reason: `Matched Elite 3E partner email address with Partner title/category (${ra.partner.title ?? 'Partner'}) during Partner Sync.`,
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
      afterValue: `total=${state.elite3ePartners.length} added=${merged.addedCount} updated=${merged.updatedCount} apiTk=${tkRes.timekeepers.length} autoMatched=${matchRes.matchedPartners.length} rolesAssigned=${matchRes.roleAssignedUsers.length} skippedNonPartners=${matchRes.skippedNonPartnerUsers.length} promotedMappings=${matchRes.promotedMappings.length} dbSaved=${dbSaved}`,
      reason: tkRes.warning
        ? `Dual-source 3E partner sync (fallback warning: ${tkRes.warning})`
        : 'Synced partners from Elite 3E timekeepers endpoint and local synced 3E clients; auto-role restricted to Partner titles/categories.',
    });

    return {
      ok: true,
      protocolUsed,
      endpointUsed: tkRes.endpointUsed,
      warning: tkRes.warning ?? null,
      dbSaved,
      syncedAt: nowIso,
      counts: {
        total: state.elite3ePartners.length,
        partnerTitleMatches: state.elite3ePartners.filter((p) => isPartnerTitleOrCategory(p)).length,
        added: merged.addedCount,
        updated: merged.updatedCount,
        fromTimekeeperApi: tkRes.timekeepers.length,
        matchedByEmail: state.elite3ePartners.filter((p) => Boolean(p.linkedUserId)).length,
        newlyMatched: matchRes.matchedPartners.length,
        rolesAutoAssigned: matchRes.roleAssignedUsers.length,
        skippedOverrides: matchRes.skippedOverrideUsers.length,
        skippedNonPartners: matchRes.skippedNonPartnerUsers.length,
        promotedMappings: matchRes.promotedMappings.length,
      },
    };
  }

  app.get('/api/admin/elite3e-partners/sync/status', (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...partnerSyncStatus });
  });

  app.post('/api/admin/elite3e-partners/sync', async (req: Request, res: Response) => {
    const actor = requirePartnerEaAdmin(req, res);
    if (!actor) return;

    if (partnerSyncStatus.running) {
      return res.status(202).json({
        accepted: true,
        alreadyRunning: true,
        status: { ...partnerSyncStatus },
      });
    }

    const useAsync = req.body?.async === true;
    partnerSyncStatus.running = true;
    partnerSyncStatus.startedAt = new Date().toISOString();
    partnerSyncStatus.finishedAt = null;
    partnerSyncStatus.triggeredBy = actor.name;
    partnerSyncStatus.lastError = null;
    partnerSyncStatus.lastResult = null;

    if (useAsync) {
      void (async () => {
        try {
          const result = await executeElite3EPartnerSync(req, actor);
          partnerSyncStatus.lastResult = result;
          partnerSyncStatus.lastError = null;
        } catch (err) {
          const msg = redactAllSecrets((err as Error)?.message || 'Unexpected error during Elite 3E Partner Sync.');
          console.error('[Elite 3E Partner Sync] Background sync failed:', msg);
          partnerSyncStatus.lastError = msg;
          partnerSyncStatus.lastResult = null;
        } finally {
          partnerSyncStatus.running = false;
          partnerSyncStatus.finishedAt = new Date().toISOString();
        }
      })();

      return res.status(202).json({
        accepted: true,
        status: { ...partnerSyncStatus },
      });
    }

    try {
      const result = await executeElite3EPartnerSync(req, actor);
      partnerSyncStatus.lastResult = result;
      return res.json(result);
    } catch (err) {
      const msg = redactAllSecrets((err as Error)?.message || 'Unexpected error during Elite 3E Partner Sync.');
      console.error('[Elite 3E Partner Sync] Sync failed:', msg);
      partnerSyncStatus.lastError = msg;
      return res.status(502).json({ error: msg });
    } finally {
      partnerSyncStatus.running = false;
      partnerSyncStatus.finishedAt = new Date().toISOString();
    }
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

  app.get('/api/admin/partner-ea-mappings', async (req: Request, res: Response) => {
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

    const includeNonPartners = canAdmin && req.query.includeNonPartners === 'true';

    // Unified partner rows: only Partner-titled 3E records (plus manually linked / actively mapped records)
    // and local responsible_partner users not covered by any 3E record.
    // Admins may explicitly pass ?includeNonPartners=true to inspect untitled/non-partner 3E records.
    const activeMappingPartnerIds = new Set<string>();
    for (const m of state.partnerEaMappings) {
      if (m.status === 'active' && m.elite3ePartnerId) {
        activeMappingPartnerIds.add(m.elite3ePartnerId);
      }
    }

    let visible3EPartnerCount = 0;
    let hiddenNonPartnerCount = 0;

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

      const isTitlePartner = isPartnerTitleOrCategory(p);
      const isLinkedUserTitlePartner = Boolean(
        linkedUser?.jobTitle && isPartnerTitleOrCategory({ title: linkedUser.jobTitle, rawJson: {} })
      );
      const keepManualOrMapped =
        (p.manuallyLinked && Boolean(p.linkedUserId)) || activeMappingPartnerIds.has(p.id);

      if (!isTitlePartner && !isLinkedUserTitlePartner && !keepManualOrMapped) {
        hiddenNonPartnerCount++;
        if (!includeNonPartners) continue;
      } else {
        visible3EPartnerCount++;
      }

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
        title: p.title ?? linkedUser?.jobTitle ?? '—',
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

    const EA_TITLE_RE =
      /\b(executive\s+assistant|executive\s+assistance|exec\.?\s+assistant|exec\.?\s+assistance|legal\s+assistant|personal\s+assistant|administrative\s+assistant|admin\s+assistant|senior\s+ea|ea\s+to|ea\b|p\.?a\.?\s+to|secretary|legal\s+secretary|office\s+coordinator|practice\s+assistant)\b/i;

    const allDirectoryCandidates = await buildDirectoryCandidates();
    const mappedEaIds = new Set(mappings.map((m) => m.eaUserId));
    const executiveAssistants = allDirectoryCandidates
      .filter((u) => {
        if (u.hasEaRole) return true;
        if (mappedEaIds.has(u.id)) return true;
        return EA_TITLE_RE.test(`${u.jobTitle ?? ''} ${u.roleLabel ?? ''}`);
      })
      .sort((a, b) => {
        if (a.hasEaRole !== b.hasEaRole) return a.hasEaRole ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const linkableUsers = canAdmin ? allDirectoryCandidates : [];

    const snapMeta = loadLocalElite3EPartnersSnapshot();
    const titleDiagnostics = canAdmin ? summarizeElite3EPartnerTitles(state.elite3ePartners) : undefined;
    res.json({
      canManage: canAdmin,
      mappings,
      partners: unifiedPartners,
      executiveAssistants,
      linkableUsers,
      syncMeta: {
        lastSyncedAt: snapMeta.lastSyncedAt,
        lastProtocolUsed: snapMeta.lastProtocolUsed,
        total3EPartners: visible3EPartnerCount,
        raw3ERecordsTotal: state.elite3ePartners.length,
        hiddenNonPartnerCount,
        matchedCount: unifiedPartners.filter((p) => p.linkStatus === 'matched_auto' || p.linkStatus === 'matched_manual').length,
        unlinkedCount: unifiedPartners.filter((p) => p.linkStatus === 'unlinked_3e').length,
        titleBreakdown: titleDiagnostics?.titleBreakdown ?? [],
        detectedRawFields: titleDiagnostics?.detectedRawFields ?? [],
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

    const ea = await resolveOrProvisionDirectoryUser(req, actor, eaUserId, 'executive_assistant');
    if (!ea) {
      return res.status(400).json({ error: 'Selected user was not found in the firm directory, Entra ID mirror, or Elite 3E records.' });
    }
    let eaRoleGranted = !userHasRole(ea, 'executive_assistant');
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
    if (!userHasRole(ea, 'executive_assistant')) {
      const nextPrimary: Role = !ea.role || ea.role === 'none' ? 'executive_assistant' : ea.role;
      const nextRoles = normalizeUserRoles(
        nextPrimary,
        [...(ea.roles ?? []), 'executive_assistant'],
        VALID_ROLES
      );
      ea.role = nextPrimary;
      ea.roles = nextRoles;
      if (nextPrimary === 'executive_assistant' && !ea.roleLabel) {
        ea.roleLabel = getDefaultRoleLabel('executive_assistant');
      }
      ea.roleManuallyOverridden = true;
      eaRoleGranted = true;
      if (pool) {
        await upsertUserDb(pool, ea).catch((err) => {
          console.warn('[partner-ea-mappings] Failed to persist granted EA role:', (err as Error).message);
        });
      }
      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });
    }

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
      afterValue: `partner=${partnerLabel} 3ePartnerId=${effective3EPartnerId ?? 'none'} ea=${ea.name} primary=${isPrimary} scopes=${taskScopes.join(',')}${eaRoleGranted ? ' grantedRole=executive_assistant' : ''}`,
      reason,
    });

    res.status(201).json({ mapping, eaRoleGranted });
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
