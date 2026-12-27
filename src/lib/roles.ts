import type { Role, UserPersona } from '../types/domain.ts';

type RoleHolder = Pick<UserPersona, 'role' | 'roles'> | null | undefined;

/**
 * Returns a deduplicated list of all roles assigned to a user,
 * with the primary `user.role` always placed first.
 */
export function getUserRoles(user: RoleHolder): Role[] {
  if (!user) return [];
  const seen = new Set<Role>();
  const out: Role[] = [];
  if (user.role && user.role !== 'none') {
    seen.add(user.role);
    out.push(user.role);
  }
  if (Array.isArray(user.roles)) {
    for (const r of user.roles) {
      if (r && r !== 'none' && !seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
  }
  return out;
}

/**
 * Checks whether a user holds a specific role (either primary or additional).
 */
export function userHasRole(user: RoleHolder, role: Role): boolean {
  if (!user || role === 'none') return false;
  if (user.role === role) return true;
  return Array.isArray(user.roles) && user.roles.includes(role);
}

/**
 * Checks whether a user holds at least one role in the allowed array or Set.
 */
export function userHasAnyRole(
  user: RoleHolder,
  allowed: readonly Role[] | ReadonlySet<Role>
): boolean {
  if (!user) return false;
  const userRoles = getUserRoles(user);
  if (Array.isArray(allowed)) {
    return userRoles.some((r) => allowed.includes(r));
  }
  const allowedSet = allowed as ReadonlySet<Role>;
  return userRoles.some((r) => allowedSet.has(r));
}

/**
 * Returns true only when the user is exclusively a read-only auditor
 * (so a multi-role user who holds both auditor and an operational role is not blocked).
 */
export function isReadOnlyAuditorOnly(user: RoleHolder): boolean {
  const roles = getUserRoles(user);
  return roles.length > 0 && roles.every((r) => r === 'read_only_auditor');
}

/**
 * Normalizes a primary role + optional additional roles into a deduplicated array
 * with the primary role first. Filters against `validSet` when provided.
 */
export function normalizeUserRoles(
  primary: Role,
  extra?: readonly unknown[] | null,
  validSet?: ReadonlySet<Role>
): Role[] {
  if (!primary || primary === 'none') return [];
  const seen = new Set<Role>();
  const out: Role[] = [];
  const add = (candidate: unknown) => {
    if (typeof candidate !== 'string') return;
    const trimmed = candidate.trim() as Role;
    if (!trimmed || trimmed === 'none') return;
    if (validSet && !validSet.has(trimmed)) return;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  add(primary);
  if (Array.isArray(extra)) {
    for (const item of extra) add(item);
  }
  return out;
}

/**
 * Returns true if two role lists contain the exact same set of roles (order-independent).
 */
export function areRoleListsEqual(a: readonly Role[], b: readonly Role[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const r of setA) {
    if (!setB.has(r)) return false;
  }
  return true;
}

export const EA_TASK_SCOPES: ReadonlyArray<{
  key: 'intake_drafting' | 'kyc_doc_upload' | 'expiry_renewals' | 'engagement_chasing' | 'client_info_followup';
  label: string;
  shortLabel: string;
}> = [
  { key: 'intake_drafting', label: 'Intake Drafting', shortLabel: 'Intake' },
  { key: 'kyc_doc_upload', label: 'KYC Document Upload', shortLabel: 'KYC Upload' },
  { key: 'expiry_renewals', label: 'Document Expiry & Renewals', shortLabel: 'Renewals' },
  { key: 'engagement_chasing', label: 'Engagement Letter Chasing', shortLabel: 'Engagement' },
  { key: 'client_info_followup', label: 'Client Info Follow-up', shortLabel: 'Follow-up' },
];

export const VALID_EA_TASK_SCOPES = new Set(EA_TASK_SCOPES.map((s) => s.key));

/**
 * Case-insensitive check matching "Executive Assistant" / "Executive Assistance" job titles
 * (including Senior / "to <Partner>" variants).
 */
export function isExecutiveAssistantJobTitle(jobTitle: string | null | undefined): boolean {
  if (typeof jobTitle !== 'string') return false;
  const normalized = jobTitle.trim().toLowerCase().replace(/[\s._\-/]+/g, ' ');
  if (!normalized) return false;
  return /\b(executive|exec)\s+(assistant|assistance|asst)\b/i.test(normalized);
}

