import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import {
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { getUserRoles, normalizeUserRoles } from '../lib/roles.ts';
import type {
  GroupMemberRole,
  Role,
  SecurityGroup,
  SecurityGroupType,
  UserGroupMembership,
  UserPersona,
} from '../types/domain.ts';

export const ROLE_CATALOG: Array<{ role: Role; label: string; privileged: boolean; description: string }> = [
  { role: 'general_counsel', label: 'General Counsel (All Access)', privileged: true, description: 'Firm-wide governance, approvals, overrides, and platform administration.' },
  { role: 'it_admin', label: 'IT Administrator', privileged: true, description: 'Identity, security groups, integrations, SSO, and system governance.' },
  { role: 'compliance_mlro', label: 'Compliance / MLRO', privileged: true, description: 'Isolated MLRO Vault, SAR/STR filings, AML/KYC oversight, and risk policies.' },
  { role: 'management_committee', label: 'Management Committee', privileged: true, description: 'Executive risk sign-off, escalations, and portfolio governance.' },
  { role: 'conflicts_counsel', label: 'Conflicts Counsel', privileged: false, description: 'Conflict clearance decisions, waivers, and ethical wall administration.' },
  { role: 'conflicts_analyst', label: 'Conflicts Analyst', privileged: false, description: 'Conflict search execution, party tree checks, and screening triage.' },
  { role: 'kyc_analyst', label: 'KYC / AML Analyst', privileged: false, description: 'CDD/EDD verification, UBO trees, sanctions screening, and refresh reviews.' },
  { role: 'finance', label: 'Finance & Opening', privileged: false, description: 'AR/WIP credit holds, retainer terms, billing, and G7 matter opening.' },
  { role: 'responsible_partner', label: 'Responsible Partner', privileged: false, description: 'Client/matter ownership, intake sponsorship, and engagement approvals.' },
  { role: 'executive_assistant', label: 'Executive Assistant', privileged: false, description: 'Scoped administrative support for mapped Partners: KYC uploads, renewals, intake drafting, and follow-ups (no approval inheritance).' },
  { role: 'fee_earner', label: 'Fee Earner', privileged: false, description: 'Matter drafting, intake submission, and assigned matter access.' },
  { role: 'requester', label: 'Requester', privileged: false, description: 'Standard intake request submission and status tracking.' },
  { role: 'read_only_auditor', label: 'Read-Only Auditor', privileged: false, description: 'Immutable read-only inspection of audit trails, access controls, and reports.' },
];

export const VALID_ROLES = new Set<Role>(ROLE_CATALOG.map((r) => r.role));
export const VALID_GROUP_TYPES = new Set<SecurityGroupType>([
  'security',
  'practice',
  'office',
  'committee',
  'compliance',
  'ethical_wall',
]);

export function getDefaultRoleLabel(role: Role): string {
  if (role === 'none') return 'None (Unassigned)';
  return ROLE_CATALOG.find((r) => r.role === role)?.label ?? role;
}

export const DEFAULT_SECURITY_GROUPS: Array<Omit<SecurityGroup, 'createdAt' | 'updatedAt'>> = [
  {
    id: 'grp-gc-exec',
    name: 'General Counsel & Super Admins',
    description: 'Firm-wide administrators with governance, user management, and platform oversight.',
    groupType: 'security',
    defaultRole: 'general_counsel',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: true,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-it-admins',
    name: 'IT & Platform Administrators',
    description: 'Technical administrators managing Microsoft 365 SSO, integrations, users, and security groups.',
    groupType: 'security',
    defaultRole: 'it_admin',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: true,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-mlro-vault',
    name: 'AML / MLRO Compliance Vault',
    description: 'Strictly isolated compliance group authorized for MLRO Vault, SAR/STR, and AML disposition records.',
    groupType: 'compliance',
    defaultRole: 'compliance_mlro',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: true,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-conflicts-team',
    name: 'Conflicts Clearance Team',
    description: 'Conflicts analysts and counsel clearing party searches, waivers, and ethical walls.',
    groupType: 'compliance',
    defaultRole: 'conflicts_counsel',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-mgmt-committee',
    name: 'Management Committee',
    description: 'Senior leadership committee reviewing high-risk engagements and policy exceptions.',
    groupType: 'committee',
    defaultRole: 'management_committee',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: true,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-finance-g7',
    name: 'Finance & G7 Matter Opening',
    description: 'Finance specialists controlling AR/WIP holds, retainers, and Elite 3E / iManage opening.',
    groupType: 'security',
    defaultRole: 'finance',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-auditors',
    name: 'Internal Audit & Assurance',
    description: 'Read-only assurance group with access to SHA-256 hash-chained audit logs and compliance reports.',
    groupType: 'compliance',
    defaultRole: 'read_only_auditor',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: true,
    isSystem: true,
    active: true,
    createdBy: 'system',
  },
  {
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
  },
  {
    id: 'grp-prac-corp',
    name: 'Corporate M&A Practice',
    description: 'Lawyers and partners in Corporate M&A.',
    groupType: 'practice',
    defaultRole: 'fee_earner',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: false,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-prac-disp',
    name: 'Disputes & Arbitration Practice',
    description: 'Lawyers and partners in Disputes & Arbitration.',
    groupType: 'practice',
    defaultRole: 'fee_earner',
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: false,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-office-difc',
    name: 'Dubai DIFC Office',
    description: 'Staff assigned to the DIFC jurisdiction office.',
    groupType: 'office',
    defaultRole: null,
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: false,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-office-adgm',
    name: 'Abu Dhabi ADGM Office',
    description: 'Staff assigned to the ADGM jurisdiction office.',
    groupType: 'office',
    defaultRole: null,
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: false,
    active: true,
    createdBy: 'system',
  },
  {
    id: 'grp-office-ruh',
    name: 'Riyadh KSA Office',
    description: 'Staff assigned to the Riyadh jurisdiction office.',
    groupType: 'office',
    defaultRole: null,
    entraGroupObjectId: null,
    mfaRequired: true,
    restrictedAccess: false,
    isSystem: false,
    active: true,
    createdBy: 'system',
  },
];

export function mapGroupRow(r: Record<string, unknown>): SecurityGroup {
  return {
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    groupType: String(r.group_type) as SecurityGroupType,
    defaultRole: r.default_role ? (String(r.default_role) as Role) : null,
    entraGroupObjectId: r.entra_group_object_id ? String(r.entra_group_object_id) : null,
    mfaRequired: Boolean(r.mfa_required),
    restrictedAccess: Boolean(r.restricted_access),
    isSystem: Boolean(r.is_system),
    active: Boolean(r.active),
    createdBy: String(r.created_by ?? 'system'),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? new Date().toISOString()),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at ?? new Date().toISOString()),
  };
}

export function mapMembershipRow(r: Record<string, unknown>): UserGroupMembership {
  return {
    id: String(r.id),
    groupId: String(r.group_id),
    userId: String(r.user_id),
    memberRole: (String(r.member_role ?? 'member') === 'owner' ? 'owner' : 'member') as GroupMemberRole,
    addedBy: String(r.added_by ?? 'system'),
    reason: r.reason ? String(r.reason) : null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? new Date().toISOString()),
  };
}

export function buildDefaultMemberships(users: UserPersona[]): UserGroupMembership[] {
  const now = new Date().toISOString();
  const out: UserGroupMembership[] = [];
  const add = (groupId: string, userId: string, memberRole: GroupMemberRole = 'member') => {
    out.push({
      id: `ugm-${crypto.createHash('sha256').update(`${groupId}:${userId}`).digest('hex').slice(0, 12)}`,
      groupId,
      userId,
      memberRole,
      addedBy: 'system',
      reason: 'Initial RBAC baseline assignment',
      createdAt: now,
    });
  };

  for (const u of users) {
    const roles = getUserRoles(u);
    if (roles.includes('general_counsel')) add('grp-gc-exec', u.id, 'owner');
    if (roles.includes('it_admin')) add('grp-it-admins', u.id, 'owner');
    if (roles.includes('compliance_mlro') || roles.includes('kyc_analyst')) {
      add('grp-mlro-vault', u.id, roles.includes('compliance_mlro') ? 'owner' : 'member');
    }
    if (roles.includes('conflicts_counsel') || roles.includes('conflicts_analyst')) {
      add('grp-conflicts-team', u.id, roles.includes('conflicts_counsel') ? 'owner' : 'member');
    }
    if (roles.includes('management_committee')) add('grp-mgmt-committee', u.id, 'member');
    if (roles.includes('finance')) add('grp-finance-g7', u.id, 'member');
    if (roles.includes('read_only_auditor')) add('grp-auditors', u.id, 'member');

    const p = u.practice.toLowerCase();
    if (p.includes('corporate') || p.includes('m&a')) add('grp-prac-corp', u.id, 'member');
    if (p.includes('dispute') || p.includes('arbitration')) add('grp-prac-disp', u.id, 'member');

    const o = u.office.toLowerCase();
    if (o.includes('difc')) add('grp-office-difc', u.id, 'member');
    if (o.includes('adgm') || o.includes('abu dhabi')) add('grp-office-adgm', u.id, 'member');
    if (o.includes('riyadh') || o.includes('ksa')) add('grp-office-ruh', u.id, 'member');
  }
  return out;
}

export async function seedAndLoadUserGroupsDb(
  p: Pool,
  users: UserPersona[]
): Promise<{ groups: SecurityGroup[]; memberships: UserGroupMembership[] }> {
  const existingGroups = await p.query('SELECT COUNT(*)::text AS cnt FROM public.security_groups');
  const shouldSeed = Number(existingGroups.rows[0]?.cnt ?? 0) === 0;

  if (shouldSeed) {
    for (const g of DEFAULT_SECURITY_GROUPS) {
      await p.query(
        `INSERT INTO public.security_groups
          (id, name, description, group_type, default_role, entra_group_object_id, mfa_required, restricted_access, is_system, active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO NOTHING`,
        [
          g.id,
          g.name,
          g.description,
          g.groupType,
          g.defaultRole ?? null,
          g.entraGroupObjectId ?? null,
          g.mfaRequired,
          g.restrictedAccess,
          g.isSystem,
          g.active,
          g.createdBy,
        ]
      );
    }

    const baseMemberships = buildDefaultMemberships(users);
    for (const m of baseMemberships) {
      await p.query(
        `INSERT INTO public.user_group_memberships (id, group_id, user_id, member_role, added_by, reason)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (group_id, user_id) DO NOTHING`,
        [m.id, m.groupId, m.userId, m.memberRole, m.addedBy, m.reason ?? null]
      );
    }
  } else {
    // Ensure key master admin (sjamal@houranipartners.com) stays linked to GC/Admin group idempotently
    const sjamal = users.find((u) => u.email.toLowerCase() === 'sjamal@houranipartners.com');
    if (sjamal) {
      await p.query(
        `INSERT INTO public.user_group_memberships (id, group_id, user_id, member_role, added_by, reason)
         VALUES ($1,'grp-gc-exec',$2,'owner','system','Platform administrator baseline')
         ON CONFLICT (group_id, user_id) DO NOTHING`,
        [`ugm-gc-${sjamal.id}`, sjamal.id]
      );
    }
  }

  const [gRes, mRes] = await Promise.all([
    p.query('SELECT * FROM public.security_groups ORDER BY is_system DESC, group_type ASC, name ASC'),
    p.query('SELECT * FROM public.user_group_memberships ORDER BY created_at ASC'),
  ]);
  return {
    groups: gRes.rows.map(mapGroupRow),
    memberships: mRes.rows.map(mapMembershipRow),
  };
}

export async function upsertUserDb(p: Pool, user: UserPersona): Promise<void> {
  const normalizedRoles = normalizeUserRoles(user.role, user.roles, VALID_ROLES);
  await p.query(
    `INSERT INTO public.users (id, name, email, role, roles, role_label, office, practice, department, manager_id, entra_object_id, job_title, role_manually_overridden, mfa_verified, active)
     VALUES ($1,$2,$3,$4,$5::text[],$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       email = EXCLUDED.email,
       role = EXCLUDED.role,
       roles = EXCLUDED.roles,
       role_label = EXCLUDED.role_label,
       office = EXCLUDED.office,
       practice = EXCLUDED.practice,
       department = EXCLUDED.department,
       manager_id = EXCLUDED.manager_id,
       entra_object_id = EXCLUDED.entra_object_id,
       job_title = EXCLUDED.job_title,
       role_manually_overridden = EXCLUDED.role_manually_overridden,
       mfa_verified = EXCLUDED.mfa_verified,
       active = EXCLUDED.active`,
    [
      user.id,
      user.name,
      user.email,
      user.role,
      normalizedRoles,
      user.roleLabel,
      user.office,
      user.practice,
      user.department,
      user.managerId ?? null,
      user.entraObjectId,
      user.jobTitle ?? '',
      Boolean(user.roleManuallyOverridden),
      user.mfaVerified,
      user.active,
    ]
  );
}

/**
 * Inserts a newly discovered user ONLY if no existing record matches the same id or email.
 * Never overwrites existing user profiles, assigned roles, or intake-gate permissions.
 */
export async function insertNewUserOnlyDb(p: Pool, user: UserPersona): Promise<boolean> {
  const normalizedRoles = normalizeUserRoles(user.role, user.roles, VALID_ROLES);
  const res = await p.query(
    `INSERT INTO public.users (id, name, email, role, roles, role_label, office, practice, department, manager_id, entra_object_id, job_title, role_manually_overridden, mfa_verified, active)
     SELECT $1,$2,$3,$4,$5::text[],$6,$7,$8,$9,$10,$11,$12,$13,$14,$15
     WHERE NOT EXISTS (
       SELECT 1 FROM public.users WHERE id = $1 OR lower(email) = lower($3)
     )
     ON CONFLICT (id) DO NOTHING`,
    [
      user.id,
      user.name,
      user.email,
      user.role,
      normalizedRoles,
      user.roleLabel,
      user.office,
      user.practice,
      user.department,
      user.managerId ?? null,
      user.entraObjectId,
      user.jobTitle ?? '',
      Boolean(user.roleManuallyOverridden),
      user.mfaVerified,
      user.active,
    ]
  );
  return (res.rowCount ?? 0) > 0;
}

const LOCAL_USERS_SNAPSHOT_PATH = path.join(
  resolvePrivateStorageRoot(),
  'users-profile-snapshot.json'
);

export interface LocalUsersSnapshot {
  savedAt: string;
  users: UserPersona[];
  groups: SecurityGroup[];
  memberships: UserGroupMembership[];
}

export function saveLocalUsersSnapshot(snapshot: {
  users: UserPersona[];
  groups: SecurityGroup[];
  memberships: UserGroupMembership[];
}): void {
  try {
    const payload: LocalUsersSnapshot = {
      savedAt: new Date().toISOString(),
      users: snapshot.users,
      groups: snapshot.groups,
      memberships: snapshot.memberships,
    };
    writeEncryptedTextFileAtomic(LOCAL_USERS_SNAPSHOT_PATH, JSON.stringify(payload, null, 2));
  } catch (err) {
    console.warn('saveLocalUsersSnapshot warning:', redactAllSecrets((err as Error).message));
  }
}

export function loadLocalUsersSnapshot(): LocalUsersSnapshot | null {
  try {
    if (!fs.existsSync(LOCAL_USERS_SNAPSHOT_PATH)) return null;
    const raw = readEncryptedTextFile(LOCAL_USERS_SNAPSHOT_PATH);
    const parsed = JSON.parse(raw) as Partial<LocalUsersSnapshot>;
    if (!Array.isArray(parsed.users) || parsed.users.length === 0) return null;
    return {
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      users: parsed.users.map((u) => ({
        ...u,
        roles: normalizeUserRoles(u.role, u.roles, VALID_ROLES),
      })),
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      memberships: Array.isArray(parsed.memberships) ? parsed.memberships : [],
    };
  } catch {
    return null;
  }
}

export async function upsertGroupDb(p: Pool, group: SecurityGroup): Promise<void> {
  await p.query(
    `INSERT INTO public.security_groups
      (id, name, description, group_type, default_role, entra_group_object_id, mfa_required, restricted_access, is_system, active, created_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, timezone('utc', now()))
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       group_type = EXCLUDED.group_type,
       default_role = EXCLUDED.default_role,
       entra_group_object_id = EXCLUDED.entra_group_object_id,
       mfa_required = EXCLUDED.mfa_required,
       restricted_access = EXCLUDED.restricted_access,
       active = EXCLUDED.active,
       updated_at = timezone('utc', now())`,
    [
      group.id,
      group.name,
      group.description,
      group.groupType,
      group.defaultRole ?? null,
      group.entraGroupObjectId ?? null,
      group.mfaRequired,
      group.restrictedAccess,
      group.isSystem,
      group.active,
      group.createdBy,
    ]
  );
}

export async function deleteGroupDb(p: Pool, groupId: string): Promise<void> {
  await p.query('DELETE FROM public.security_groups WHERE id = $1 AND is_system = FALSE', [groupId]);
}

export async function upsertMembershipDb(p: Pool, m: UserGroupMembership): Promise<void> {
  await p.query(
    `INSERT INTO public.user_group_memberships (id, group_id, user_id, member_role, added_by, reason)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (group_id, user_id) DO UPDATE SET
       member_role = EXCLUDED.member_role,
       added_by = EXCLUDED.added_by,
       reason = EXCLUDED.reason`,
    [m.id, m.groupId, m.userId, m.memberRole, m.addedBy, m.reason ?? null]
  );
}

export async function deleteMembershipDb(p: Pool, groupId: string, userId: string): Promise<void> {
  await p.query(
    'DELETE FROM public.user_group_memberships WHERE group_id = $1 AND user_id = $2',
    [groupId, userId]
  );
}

export async function deleteEntraSyncedMembershipsDb(p: Pool): Promise<number> {
  const res = await p.query(
    `DELETE FROM public.user_group_memberships
     WHERE added_by LIKE 'Entra Sync%' OR reason LIKE 'Synced from Entra group%'`
  );
  return res.rowCount ?? 0;
}

export async function deleteSyncedUsersDb(
  p: Pool,
  userIds: string[]
): Promise<{ deletedIds: string[]; keptIds: string[] }> {
  const deletedIds: string[] = [];
  const keptIds: string[] = [];
  for (const uid of userIds) {
    try {
      const refCheck = await p.query(
        `SELECT 1 FROM public.requests
         WHERE requester_id = $1 OR responsible_partner_id = $1 OR $1 = ANY(fee_earner_ids)
         LIMIT 1`,
        [uid]
      );
      if ((refCheck.rowCount ?? 0) > 0) {
        keptIds.push(uid);
        continue;
      }
      await p.query('DELETE FROM public.user_group_memberships WHERE user_id = $1', [uid]);
      await p.query('DELETE FROM public.entra_synced_users WHERE local_user_id = $1', [uid]);
      await p.query('DELETE FROM public.users WHERE id = $1', [uid]);
      deletedIds.push(uid);
    } catch {
      // Preserve accounts referenced by historical intake/compliance records (FK constraint)
      keptIds.push(uid);
    }
  }
  return { deletedIds, keptIds };
}

export interface EntraSyncedUserSnapshot {
  entraObjectId: string;
  localUserId: string | null;
  displayName: string;
  email: string;
  jobTitle: string;
  department: string;
  officeLocation: string;
  accountEnabled: boolean;
  contentHash: string;
  syncStatus: 'synced' | 'updated' | 'unchanged' | 'blocked';
  changedFields: string[];
  firstSyncedAt: string;
  lastSyncedAt: string;
  lastModifiedAt: string;
}

export interface EntraSyncRunSummary {
  id: string;
  triggeredByUserId: string | null;
  triggeredByEmail: string | null;
  dryRun: boolean;
  sourceCount: number;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  skippedInactive: number;
  skippedGuests: number;
  skippedOutsideDomain: number;
  defaultRole: string;
  createdAt: string;
}

export type PartialUserPatch = Partial<
  Pick<
    UserPersona,
    | 'name'
    | 'email'
    | 'role'
    | 'roles'
    | 'roleLabel'
    | 'office'
    | 'practice'
    | 'department'
    | 'entraObjectId'
    | 'jobTitle'
    | 'roleManuallyOverridden'
    | 'active'
  >
>;

/**
 * Updates ONLY the amended columns on public.users, leaving all untouched attributes intact.
 */
export async function updateUserFieldsOnlyDb(
  p: Pool,
  userId: string,
  patch: PartialUserPatch
): Promise<boolean> {
  const columnMap: Array<[keyof PartialUserPatch, string]> = [
    ['name', 'name'],
    ['email', 'email'],
    ['role', 'role'],
    ['roles', 'roles'],
    ['roleLabel', 'role_label'],
    ['office', 'office'],
    ['practice', 'practice'],
    ['department', 'department'],
    ['entraObjectId', 'entra_object_id'],
    ['jobTitle', 'job_title'],
    ['roleManuallyOverridden', 'role_manually_overridden'],
    ['active', 'active'],
  ];

  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [prop, col] of columnMap) {
    if (patch[prop] !== undefined) {
      params.push(patch[prop]);
      sets.push(col === 'roles' ? `${col} = $${params.length}::text[]` : `${col} = $${params.length}`);
    }
  }
  if (sets.length === 0) return false;
  params.push(userId);
  await p.query(`UPDATE public.users SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  return true;
}

export async function loadEntraSyncedSnapshotsDb(
  p: Pool
): Promise<Map<string, EntraSyncedUserSnapshot>> {
  const map = new Map<string, EntraSyncedUserSnapshot>();
  const res = await p.query('SELECT * FROM public.entra_synced_users');
  for (const r of res.rows as Array<Record<string, unknown>>) {
    const oid = String(r.entra_object_id).toLowerCase();
    map.set(oid, {
      entraObjectId: String(r.entra_object_id),
      localUserId: r.local_user_id ? String(r.local_user_id) : null,
      displayName: String(r.display_name ?? ''),
      email: String(r.email ?? ''),
      jobTitle: String(r.job_title ?? ''),
      department: String(r.department ?? ''),
      officeLocation: String(r.office_location ?? ''),
      accountEnabled: Boolean(r.account_enabled),
      contentHash: String(r.content_hash ?? ''),
      syncStatus: String(r.sync_status ?? 'synced') as EntraSyncedUserSnapshot['syncStatus'],
      changedFields: Array.isArray(r.changed_fields)
        ? r.changed_fields.map((x) => String(x))
        : [],
      firstSyncedAt:
        r.first_synced_at instanceof Date ? r.first_synced_at.toISOString() : String(r.first_synced_at ?? ''),
      lastSyncedAt:
        r.last_synced_at instanceof Date ? r.last_synced_at.toISOString() : String(r.last_synced_at ?? ''),
      lastModifiedAt:
        r.last_modified_at instanceof Date ? r.last_modified_at.toISOString() : String(r.last_modified_at ?? ''),
    });
  }
  return map;
}

export async function upsertEntraSyncedSnapshotDb(
  p: Pool,
  snap: Omit<EntraSyncedUserSnapshot, 'firstSyncedAt' | 'lastSyncedAt' | 'lastModifiedAt'>
): Promise<void> {
  await p.query(
    `INSERT INTO public.entra_synced_users
       (entra_object_id, local_user_id, display_name, email, job_title, department, office_location,
        account_enabled, content_hash, sync_status, changed_fields, first_synced_at, last_synced_at, last_modified_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb, timezone('utc', now()), timezone('utc', now()), timezone('utc', now()))
     ON CONFLICT (entra_object_id) DO UPDATE SET
       local_user_id = EXCLUDED.local_user_id,
       display_name = EXCLUDED.display_name,
       email = EXCLUDED.email,
       job_title = EXCLUDED.job_title,
       department = EXCLUDED.department,
       office_location = EXCLUDED.office_location,
       account_enabled = EXCLUDED.account_enabled,
       content_hash = EXCLUDED.content_hash,
       sync_status = EXCLUDED.sync_status,
       changed_fields = EXCLUDED.changed_fields,
       last_synced_at = timezone('utc', now()),
       last_modified_at = CASE
         WHEN public.entra_synced_users.content_hash IS DISTINCT FROM EXCLUDED.content_hash
           OR public.entra_synced_users.local_user_id IS DISTINCT FROM EXCLUDED.local_user_id
         THEN timezone('utc', now())
         ELSE public.entra_synced_users.last_modified_at
       END`,
    [
      snap.entraObjectId,
      snap.localUserId,
      snap.displayName,
      snap.email,
      snap.jobTitle,
      snap.department,
      snap.officeLocation,
      snap.accountEnabled,
      snap.contentHash,
      snap.syncStatus,
      JSON.stringify(snap.changedFields),
    ]
  );
}

export async function insertEntraSyncRunDb(
  p: Pool,
  run: Omit<EntraSyncRunSummary, 'createdAt'>
): Promise<void> {
  await p.query(
    `INSERT INTO public.entra_sync_runs
       (id, triggered_by_user_id, triggered_by_email, dry_run, source_count, inserted_count,
        updated_count, unchanged_count, skipped_inactive, skipped_guests, skipped_outside_domain, default_role)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      run.id,
      run.triggeredByUserId,
      run.triggeredByEmail,
      run.dryRun,
      run.sourceCount,
      run.insertedCount,
      run.updatedCount,
      run.unchangedCount,
      run.skippedInactive,
      run.skippedGuests,
      run.skippedOutsideDomain,
      run.defaultRole,
    ]
  );
}

export async function getEntraSyncMirrorStatsDb(p: Pool): Promise<{
  mirroredCount: number;
  lastRun: EntraSyncRunSummary | null;
}> {
  const [cntRes, runRes] = await Promise.all([
    p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.entra_synced_users'),
    p.query('SELECT * FROM public.entra_sync_runs WHERE dry_run = FALSE ORDER BY created_at DESC LIMIT 1'),
  ]);
  const r = runRes.rows[0] as Record<string, unknown> | undefined;
  return {
    mirroredCount: Number(cntRes.rows[0]?.cnt ?? 0),
    lastRun: r
      ? {
          id: String(r.id),
          triggeredByUserId: r.triggered_by_user_id ? String(r.triggered_by_user_id) : null,
          triggeredByEmail: r.triggered_by_email ? String(r.triggered_by_email) : null,
          dryRun: Boolean(r.dry_run),
          sourceCount: Number(r.source_count ?? 0),
          insertedCount: Number(r.inserted_count ?? 0),
          updatedCount: Number(r.updated_count ?? 0),
          unchangedCount: Number(r.unchanged_count ?? 0),
          skippedInactive: Number(r.skipped_inactive ?? 0),
          skippedGuests: Number(r.skipped_guests ?? 0),
          skippedOutsideDomain: Number(r.skipped_outside_domain ?? 0),
          defaultRole: String(r.default_role ?? 'none'),
          createdAt:
            r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
        }
      : null,
  };
}


