import crypto from 'crypto';
import type {
  Role,
  SecurityGroup,
  UserGroupMembership,
  UserPersona,
} from '../types/domain.ts';
import { isExecutiveAssistantJobTitle, normalizeUserRoles } from '../lib/roles.ts';
import {
  VALID_ROLES,
  getDefaultRoleLabel,
  type EntraSyncedUserSnapshot,
  type PartialUserPatch,
} from './userGroupService.ts';

export const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const LOGIN_ORIGIN = 'https://login.microsoftonline.com';
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORE_ADMIN_GROUP_IDS = new Set(['grp-gc-exec', 'grp-it-admins']);
const PRIVILEGED_ADMIN_ROLES = new Set<Role>(['it_admin', 'general_counsel']);

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function getAllowedEmailDomains(): string[] {
  const raw = cleanEnv(process.env.M365_ALLOWED_EMAIL_DOMAIN);
  if (!raw) return [];
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

export function redactEntraSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  const secrets = [...extraSecrets, cleanEnv(process.env.ENTRA_SYNC_CLIENT_SECRET)];
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g, '[REDACTED_JWT]');
  return out;
}

function decodeJwtNonSecretClaims(token: string): {
  aud: string | null;
  tid: string | null;
  roles: string[];
  scp: string | null;
  expIso: string | null;
} {
  const parts = token.split('.');
  if (parts.length < 2) {
    return { aud: null, tid: null, roles: [], scp: null, expIso: null };
  }
  try {
    const json = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    return {
      aud: typeof json.aud === 'string' ? json.aud : null,
      tid: typeof json.tid === 'string' ? json.tid : null,
      roles: Array.isArray(json.roles) ? json.roles.filter((r): r is string => typeof r === 'string') : [],
      scp: typeof json.scp === 'string' ? json.scp : null,
      expIso: typeof json.exp === 'number' ? new Date(json.exp * 1000).toISOString() : null,
    };
  } catch {
    return { aud: null, tid: null, roles: [], scp: null, expIso: null };
  }
}

export interface EntraSyncConfigStatus {
  configured: boolean;
  hasTenantId: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  usedTenantFallback: boolean;
  tenantIdValidFormat: boolean;
  clientIdValidFormat: boolean;
  missingKeys: string[];
  allowedEmailDomains: string[];
}

export function getEntraSyncConfigStatus(): EntraSyncConfigStatus {
  const explicitTenant = cleanEnv(process.env.ENTRA_SYNC_TENANT_ID);
  const fallbackTenant = cleanEnv(process.env.M365_ALLOWED_TENANT_ID);
  const tenantId = explicitTenant || fallbackTenant;
  const clientId = cleanEnv(process.env.ENTRA_SYNC_CLIENT_ID);
  const clientSecret = cleanEnv(process.env.ENTRA_SYNC_CLIENT_SECRET);

  const missingKeys: string[] = [];
  if (!tenantId) missingKeys.push('ENTRA_SYNC_TENANT_ID');
  if (!clientId) missingKeys.push('ENTRA_SYNC_CLIENT_ID');
  if (!clientSecret) missingKeys.push('ENTRA_SYNC_CLIENT_SECRET');

  return {
    configured: missingKeys.length === 0 && GUID_RE.test(tenantId) && GUID_RE.test(clientId),
    hasTenantId: Boolean(tenantId),
    hasClientId: Boolean(clientId),
    hasClientSecret: Boolean(clientSecret),
    usedTenantFallback: !explicitTenant && Boolean(fallbackTenant),
    tenantIdValidFormat: GUID_RE.test(tenantId),
    clientIdValidFormat: GUID_RE.test(clientId),
    missingKeys,
    allowedEmailDomains: getAllowedEmailDomains(),
  };
}

function getResolvedCredentials(): { tenantId: string; clientId: string; clientSecret: string } {
  const tenantId = cleanEnv(process.env.ENTRA_SYNC_TENANT_ID) || cleanEnv(process.env.M365_ALLOWED_TENANT_ID);
  const clientId = cleanEnv(process.env.ENTRA_SYNC_CLIENT_ID);
  const clientSecret = cleanEnv(process.env.ENTRA_SYNC_CLIENT_SECRET);
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Entra ID sync secrets are incomplete (ENTRA_SYNC_TENANT_ID, ENTRA_SYNC_CLIENT_ID, ENTRA_SYNC_CLIENT_SECRET).');
  }
  if (!GUID_RE.test(tenantId) || !GUID_RE.test(clientId)) {
    throw new Error('ENTRA_SYNC_TENANT_ID and ENTRA_SYNC_CLIENT_ID must be valid GUIDs.');
  }
  return { tenantId, clientId, clientSecret };
}

export async function acquireGraphToken(): Promise<{
  accessToken: string;
  claims: ReturnType<typeof decodeJwtNonSecretClaims>;
}> {
  const { tenantId, clientId, clientSecret } = getResolvedCredentials();
  const tokenUrl = `${LOGIN_ORIGIN}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: 'https://graph.microsoft.com/.default',
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    if (!res.ok || typeof parsed.access_token !== 'string') {
      const errCode = typeof parsed.error === 'string' ? parsed.error : `HTTP_${res.status}`;
      const errDesc = typeof parsed.error_description === 'string'
        ? redactEntraSecrets(parsed.error_description, [clientSecret]).slice(0, 260)
        : `Token endpoint returned HTTP ${res.status}`;
      throw new Error(`Entra token failed (${errCode}): ${errDesc}`);
    }
    const accessToken = parsed.access_token;
    return { accessToken, claims: decodeJwtNonSecretClaims(accessToken) };
  } finally {
    clearTimeout(timeout);
  }
}

export async function graphGetJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  const parsedUrl = new URL(url);
  if (parsedUrl.origin !== GRAPH_ORIGIN) {
    throw new Error('Blocked unexpected Microsoft Graph pagination origin.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
    if (!res.ok) {
      const errObj = json.error && typeof json.error === 'object' ? (json.error as Record<string, unknown>) : {};
      const code = typeof errObj.code === 'string' ? errObj.code : `HTTP_${res.status}`;
      const msg = typeof errObj.message === 'string'
        ? redactEntraSecrets(errObj.message, [accessToken]).slice(0, 240)
        : `Microsoft Graph returned HTTP ${res.status}`;
      throw new Error(`Graph API error (${code}): ${msg}`);
    }
    return json;
  } finally {
    clearTimeout(timeout);
  }
}

export interface EntraProbeResult {
  ok: boolean;
  checkedAt: string;
  config: EntraSyncConfigStatus;
  tokenAudience: string | null;
  tokenRoles: string[];
  hasUserReadAll: boolean;
  hasGroupReadAll: boolean;
  graphUsersReachable: boolean;
  graphGroupsReachable: boolean;
  sampleUserCount: number;
  error?: string;
}

export async function probeEntraSyncConnection(): Promise<EntraProbeResult> {
  const checkedAt = new Date().toISOString();
  const config = getEntraSyncConfigStatus();
  if (!config.configured) {
    return {
      ok: false,
      checkedAt,
      config,
      tokenAudience: null,
      tokenRoles: [],
      hasUserReadAll: false,
      hasGroupReadAll: false,
      graphUsersReachable: false,
      graphGroupsReachable: false,
      sampleUserCount: 0,
      error:
        config.missingKeys.length > 0
          ? `Missing secrets: ${config.missingKeys.join(', ')}.`
          : 'Tenant ID or Client ID is not a valid GUID format.',
    };
  }

  try {
    const { accessToken, claims } = await acquireGraphToken();
    const roleSet = new Set(claims.roles.map((r) => r.toLowerCase()));
    const hasUserReadAll = roleSet.has('user.read.all') || roleSet.has('directory.read.all');
    const hasGroupReadAll =
      roleSet.has('groupmember.read.all') ||
      roleSet.has('group.read.all') ||
      roleSet.has('directory.read.all');

    let graphUsersReachable = false;
    let sampleUserCount = 0;
    let usersErr: string | undefined;
    try {
      const usersJson = await graphGetJson(
        `${GRAPH_ORIGIN}/v1.0/users?$filter=accountEnabled%20eq%20true&$top=5&$select=id,accountEnabled,userType`,
        accessToken
      );
      const val = Array.isArray(usersJson.value) ? usersJson.value : [];
      graphUsersReachable = true;
      sampleUserCount = val.length;
    } catch (err) {
      usersErr = (err as Error).message;
    }

    let graphGroupsReachable = false;
    try {
      await graphGetJson(`${GRAPH_ORIGIN}/v1.0/groups?$top=1&$select=id,displayName`, accessToken);
      graphGroupsReachable = true;
    } catch {
      graphGroupsReachable = false;
    }

    return {
      ok: graphUsersReachable,
      checkedAt,
      config,
      tokenAudience: claims.aud,
      tokenRoles: claims.roles,
      hasUserReadAll,
      hasGroupReadAll,
      graphUsersReachable,
      graphGroupsReachable,
      sampleUserCount,
      error: usersErr,
    };
  } catch (err) {
    return {
      ok: false,
      checkedAt,
      config,
      tokenAudience: null,
      tokenRoles: [],
      hasUserReadAll: false,
      hasGroupReadAll: false,
      graphUsersReachable: false,
      graphGroupsReachable: false,
      sampleUserCount: 0,
      error: redactEntraSecrets((err as Error).message),
    };
  }
}

/**
 * Verifies with Microsoft Graph whether a corporate email owns the given Entra Object ID GUID.
 * Used only to safely reconcile a Graph-synced GUID with a Supabase Azure OIDC pairwise sub.
 */
export async function verifyGraphOidMatchesEmail(email: string, expectedOid: string): Promise<boolean> {
  if (!GUID_RE.test(expectedOid)) return false;
  const config = getEntraSyncConfigStatus();
  if (!config.configured) return false;
  try {
    const { accessToken } = await acquireGraphToken();
    const userJson = await graphGetJson(
      `${GRAPH_ORIGIN}/v1.0/users/${encodeURIComponent(expectedOid)}?$select=id,mail,userPrincipalName,accountEnabled`,
      accessToken
    );
    if (userJson.accountEnabled === false) return false;
    const targetEmail = email.trim().toLowerCase();
    const mail = typeof userJson.mail === 'string' ? userJson.mail.trim().toLowerCase() : '';
    const upn = typeof userJson.userPrincipalName === 'string' ? userJson.userPrincipalName.trim().toLowerCase() : '';
    const graphId = typeof userJson.id === 'string' ? userJson.id.trim().toLowerCase() : '';
    return graphId === expectedOid.toLowerCase() && (mail === targetEmail || upn === targetEmail);
  } catch {
    return false;
  }
}

export interface EntraGraphUser {
  id: string;
  displayName: string;
  email: string;
  accountEnabled: boolean;
  department: string;
  officeLocation: string;
  jobTitle: string;
}

export function computeEntraUserContentHash(eu: EntraGraphUser): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        eu.displayName.trim(),
        eu.email.trim().toLowerCase(),
        eu.jobTitle.trim(),
        eu.department.trim(),
        eu.officeLocation.trim(),
        Boolean(eu.accountEnabled),
      ])
    )
    .digest('hex');
}

export interface EntraSnapshotWrite {
  entraObjectId: string;
  localUserId: string;
  displayName: string;
  email: string;
  jobTitle: string;
  department: string;
  officeLocation: string;
  accountEnabled: boolean;
  contentHash: string;
  syncStatus: 'synced' | 'updated' | 'unchanged' | 'blocked';
  changedFields: string[];
}

export interface EntraSyncPlan {
  fetchedAt: string;
  sourceUserCount: number;
  guestsIncluded: number;
  skippedInactive: number;
  skippedOutsideDomain: number;
  skippedGuests: number;
  unchangedCount: number;
  usersToCreate: UserPersona[];
  usersToUpdate: Array<{ before: UserPersona; after: UserPersona; patch: PartialUserPatch; changes: string[] }>;
  snapshotsToUpsert: EntraSnapshotWrite[];
  snapshotsToBackfill: EntraSnapshotWrite[];
  blockedDeactivations: Array<{ email: string; reason: string }>;
  membershipsToAdd: UserGroupMembership[];
  membershipsToRemove: Array<{ groupId: string; groupName: string; userId: string; email: string }>;
  linkedGroupsCount: number;
  groupErrors: Array<{ groupName: string; error: string }>;
  tokenRoles: string[];
  autoAssignedEaUsers: Array<{ userId: string; email: string; previousRole: Role; jobTitle: string; trigger: 'created' | 'updated' }>;
}

export function resolveEntraUserEmail(
  raw: Record<string, unknown>,
  allowedDomains: string[]
): { email: string; isExtUpn: boolean } {
  const mail = typeof raw.mail === 'string' ? raw.mail.trim().toLowerCase() : '';
  if (mail && mail.includes('@') && !mail.includes('#ext#')) {
    return { email: mail, isExtUpn: false };
  }

  if (Array.isArray(raw.otherMails)) {
    for (const candidate of raw.otherMails) {
      if (typeof candidate === 'string') {
        const cleaned = candidate.trim().toLowerCase();
        if (cleaned && cleaned.includes('@') && !cleaned.includes('#ext#')) {
          return { email: cleaned, isExtUpn: true };
        }
      }
    }
  }

  const upn = typeof raw.userPrincipalName === 'string' ? raw.userPrincipalName.trim().toLowerCase() : '';
  const extIdx = upn.indexOf('#ext#@');
  if (extIdx > 0) {
    const encoded = upn.slice(0, extIdx);
    // Match against configured allowed domains first to avoid mis-splitting underscores in local parts
    for (const d of allowedDomains) {
      const suffix = `_${d}`;
      if (encoded.endsWith(suffix) && encoded.length > suffix.length) {
        return { email: `${encoded.slice(0, -suffix.length)}@${d}`, isExtUpn: true };
      }
    }
    const lastUnderscore = encoded.lastIndexOf('_');
    if (lastUnderscore > 0 && lastUnderscore < encoded.length - 1) {
      return {
        email: `${encoded.slice(0, lastUnderscore)}@${encoded.slice(lastUnderscore + 1)}`,
        isExtUpn: true,
      };
    }
    return { email: upn, isExtUpn: true };
  }

  return { email: mail || upn, isExtUpn: upn.includes('#ext#') };
}

async function fetchAllGraphPages(initialUrl: string, accessToken: string, maxPages = 15): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let nextUrl: string | null = initialUrl;
  let pages = 0;
  while (nextUrl && pages < maxPages) {
    const page = await graphGetJson(nextUrl, accessToken);
    if (Array.isArray(page.value)) {
      for (const item of page.value) {
        if (item && typeof item === 'object') rows.push(item as Record<string, unknown>);
      }
    }
    nextUrl = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : null;
    pages += 1;
  }
  return rows;
}

export async function buildEntraSyncPlan(params: {
  existingUsers: UserPersona[];
  existingGroups: SecurityGroup[];
  existingMemberships: UserGroupMembership[];
  existingSnapshots?: Map<string, EntraSyncedUserSnapshot>;
  actor: UserPersona;
  defaultRole: Role;
  includeAuthorizedGuests?: boolean;
  newUsersOnly?: boolean;
}): Promise<EntraSyncPlan> {
  const {
    existingUsers,
    existingGroups,
    existingMemberships,
    existingSnapshots,
    actor,
    defaultRole,
    includeAuthorizedGuests = true,
    newUsersOnly = true,
  } = params;
  const { accessToken, claims } = await acquireGraphToken();
  const allowedDomains = getAllowedEmailDomains();

  const rawUsers = await fetchAllGraphPages(
    `${GRAPH_ORIGIN}/v1.0/users?$filter=accountEnabled%20eq%20true&$top=100&$select=id,displayName,mail,otherMails,userPrincipalName,accountEnabled,department,officeLocation,jobTitle,userType`,
    accessToken
  );

  let guestsIncluded = 0;
  let skippedInactive = 0;
  let skippedGuests = 0;
  let skippedOutsideDomain = 0;
  const entraUsers: EntraGraphUser[] = [];

  for (const r of rawUsers) {
    if (r.accountEnabled !== true) {
      skippedInactive += 1;
      continue;
    }
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const { email, isExtUpn } = resolveEntraUserEmail(r, allowedDomains);
    if (!id || !email || !email.includes('@')) continue;

    const userType = typeof r.userType === 'string' ? r.userType : 'Member';
    const isGuest = userType.toLowerCase() === 'guest' || isExtUpn || email.includes('#ext#');
    const domain = email.split('@')[1] ?? '';

    if (isGuest) {
      // Fail-closed: only allow active guests whose resolved email domain is explicitly allowlisted
      if (
        !includeAuthorizedGuests ||
        email.includes('#ext#') ||
        allowedDomains.length === 0 ||
        !allowedDomains.includes(domain)
      ) {
        skippedGuests += 1;
        continue;
      }
      guestsIncluded += 1;
    } else if (allowedDomains.length > 0 && !allowedDomains.includes(domain)) {
      skippedOutsideDomain += 1;
      continue;
    }

    const rawDept = typeof r.department === 'string' ? r.department.trim() : '';
    entraUsers.push({
      id,
      displayName: typeof r.displayName === 'string' && r.displayName.trim() ? r.displayName.trim().slice(0, 120) : email.split('@')[0],
      email: email.slice(0, 160),
      accountEnabled: true,
      department: rawDept ? rawDept.slice(0, 80) : isGuest ? 'External Guest' : '',
      officeLocation: typeof r.officeLocation === 'string' ? r.officeLocation.trim().slice(0, 80) : '',
      jobTitle: typeof r.jobTitle === 'string' ? r.jobTitle.trim().slice(0, 100) : '',
    });
  }

  const usersByOid = new Map<string, UserPersona>();
  const usersByEmail = new Map<string, UserPersona>();
  const graphIdToEmail = new Map<string, string>();
  for (const eu of entraUsers) {
    graphIdToEmail.set(eu.id.toLowerCase(), eu.email.toLowerCase());
  }
  for (const u of existingUsers) {
    const rawOid = u.entraObjectId ?? '';
    if (rawOid.startsWith('entra-obj-graph-')) {
      usersByOid.set(rawOid.slice('entra-obj-graph-'.length).toLowerCase(), u);
    } else if (rawOid && !rawOid.startsWith('entra-obj-')) {
      usersByOid.set(rawOid.toLowerCase(), u);
    }
    usersByEmail.set(u.email.toLowerCase(), u);
  }

  const usersToCreate: UserPersona[] = [];
  const usersToUpdate: EntraSyncPlan['usersToUpdate'] = [];
  const snapshotsToUpsert: EntraSnapshotWrite[] = [];
  const snapshotsToBackfill: EntraSnapshotWrite[] = [];
  const blockedDeactivations: EntraSyncPlan['blockedDeactivations'] = [];
  const autoAssignedEaUsers: EntraSyncPlan['autoAssignedEaUsers'] = [];
  const simulatedUsers = existingUsers.map((u) => ({ ...u }));
  let unchangedCount = 0;

  for (const eu of entraUsers) {
    const contentHash = computeEntraUserContentHash(eu);
    const prevSnap = existingSnapshots?.get(eu.id.toLowerCase());
    const matched =
      (prevSnap?.localUserId ? simulatedUsers.find((u) => u.id === prevSnap.localUserId) : undefined) ??
      usersByOid.get(eu.id.toLowerCase()) ??
      usersByEmail.get(eu.email);

    if (!matched) {
      if (!eu.accountEnabled) continue; // Do not provision brand-new disabled M365 accounts
      const newId = `usr-${crypto.createHash('sha256').update(eu.id).digest('hex').slice(0, 8)}`;
      const isEaTitle = isExecutiveAssistantJobTitle(eu.jobTitle);
      const assignedRole: Role = isEaTitle ? 'executive_assistant' : defaultRole;
      const created: UserPersona = {
        id: newId,
        name: eu.displayName,
        email: eu.email,
        role: assignedRole,
        roles: assignedRole === 'none' ? [] : [assignedRole],
        roleLabel:
          eu.jobTitle ||
          (assignedRole === 'none' ? 'Unassigned (Pending Activation)' : getDefaultRoleLabel(assignedRole)),
        jobTitle: eu.jobTitle,
        roleManuallyOverridden: false,
        office: eu.officeLocation || 'Dubai Onshore',
        practice: eu.department || 'General',
        department: eu.department || 'General',
        // Prefix keeps account in pending-SSO-binding state until first M365 OIDC sign-in binds the exact provider subject/oid
        entraObjectId: `entra-obj-graph-${eu.id}`,
        mfaVerified: true,
        // Keep all newly synced Entra users inactive until an admin activates them (role is already auto-assigned for Executive Assistant)
        active: false,
      };
      if (isEaTitle) {
        autoAssignedEaUsers.push({
          userId: created.id,
          email: created.email,
          previousRole: defaultRole,
          jobTitle: eu.jobTitle,
          trigger: 'created',
        });
      }
      usersToCreate.push(created);
      simulatedUsers.push(created);
      snapshotsToUpsert.push({
        entraObjectId: eu.id,
        localUserId: created.id,
        displayName: eu.displayName,
        email: eu.email,
        jobTitle: eu.jobTitle,
        department: eu.department,
        officeLocation: eu.officeLocation,
        accountEnabled: eu.accountEnabled,
        contentHash,
        syncStatus: 'synced',
        changedFields: isEaTitle ? ['created', 'role_auto_assigned_ea'] : ['created'],
      });
      continue;
    }

    // In New-Users-Only mode (default), leave every existing user's local profile, role,
    // active status, Entra binding, and intake-gate access completely untouched.
    if (newUsersOnly) {
      unchangedCount += 1;
      if (!prevSnap || prevSnap.localUserId !== matched.id) {
        snapshotsToBackfill.push({
          entraObjectId: eu.id,
          localUserId: matched.id,
          displayName: eu.displayName,
          email: eu.email,
          jobTitle: eu.jobTitle,
          department: eu.department,
          officeLocation: eu.officeLocation,
          accountEnabled: eu.accountEnabled,
          contentHash,
          syncStatus: 'unchanged',
          changedFields: [],
        });
      }
      continue;
    }

    const changes: string[] = [];
    const patch: PartialUserPatch = {};
    const next: UserPersona = { ...matched };

    // Never overwrite an already-bound SSO identifier (prevents mismatching Supabase Azure pairwise sub vs Graph GUID)
    const isUnbound = !matched.entraObjectId || matched.entraObjectId.startsWith('entra-obj-');
    const desiredPendingId = `entra-obj-graph-${eu.id}`;
    if (isUnbound && matched.entraObjectId !== desiredPendingId) {
      next.entraObjectId = desiredPendingId;
      patch.entraObjectId = desiredPendingId;
      changes.push('graph_id_linked');
    }

    if (prevSnap) {
      // Hash matches previous Entra snapshot -> skip updating public.users completely
      if (prevSnap.contentHash === contentHash && changes.length === 0) {
        unchangedCount += 1;
        if (prevSnap.localUserId !== matched.id) {
          snapshotsToBackfill.push({
            entraObjectId: eu.id,
            localUserId: matched.id,
            displayName: eu.displayName,
            email: eu.email,
            jobTitle: eu.jobTitle,
            department: eu.department,
            officeLocation: eu.officeLocation,
            accountEnabled: eu.accountEnabled,
            contentHash,
            syncStatus: 'unchanged',
            changedFields: [],
          });
        }
        continue;
      }

      // Compare each Entra attribute against the previous snapshot so untouched local admin edits stay intact
      if (prevSnap.displayName !== eu.displayName && eu.displayName && matched.name !== eu.displayName) {
        next.name = eu.displayName;
        patch.name = eu.displayName;
        changes.push('name');
      }
      if (prevSnap.email !== eu.email && eu.email && matched.email.toLowerCase() !== eu.email) {
        next.email = eu.email;
        patch.email = eu.email;
        changes.push('email');
      }
      if (prevSnap.officeLocation !== eu.officeLocation && eu.officeLocation && matched.office !== eu.officeLocation) {
        next.office = eu.officeLocation;
        patch.office = eu.officeLocation;
        changes.push('office');
      }
      if (prevSnap.department !== eu.department && eu.department && matched.department !== eu.department) {
        next.department = eu.department;
        patch.department = eu.department;
        next.practice = eu.department;
        patch.practice = eu.department;
        changes.push('department');
      }
      if (prevSnap.jobTitle !== eu.jobTitle && eu.jobTitle && matched.roleLabel !== eu.jobTitle) {
        next.roleLabel = eu.jobTitle;
        patch.roleLabel = eu.jobTitle;
        changes.push('jobTitle');
      }
      if (eu.jobTitle && (matched.jobTitle ?? '') !== eu.jobTitle) {
        next.jobTitle = eu.jobTitle;
        patch.jobTitle = eu.jobTitle;
        if (!changes.includes('jobTitle')) changes.push('jobTitle');
      }
    } else {
      // First sync after mirror table creation: diff directly against local user record
      if (eu.displayName && matched.name !== eu.displayName) {
        next.name = eu.displayName;
        patch.name = eu.displayName;
        changes.push('name');
      }
      if (eu.officeLocation && matched.office !== eu.officeLocation) {
        next.office = eu.officeLocation;
        patch.office = eu.officeLocation;
        changes.push('office');
      }
      if (eu.department && matched.department !== eu.department) {
        next.department = eu.department;
        patch.department = eu.department;
        next.practice = eu.department;
        patch.practice = eu.department;
        changes.push('department');
      }
      if (eu.jobTitle && (matched.jobTitle ?? '') !== eu.jobTitle) {
        next.jobTitle = eu.jobTitle;
        patch.jobTitle = eu.jobTitle;
        changes.push('jobTitle');
      }
    }

    // Automatic Executive Assistant assignment unless IT Admin set role_manually_overridden = true
    if (
      isExecutiveAssistantJobTitle(eu.jobTitle) &&
      !matched.roleManuallyOverridden &&
      matched.role !== 'executive_assistant'
    ) {
      const prevRole = matched.role;
      next.role = 'executive_assistant';
      next.roles = normalizeUserRoles('executive_assistant', matched.roles, VALID_ROLES);
      patch.role = 'executive_assistant';
      patch.roles = next.roles;
      changes.push('role_auto_assigned_ea');
      autoAssignedEaUsers.push({
        userId: matched.id,
        email: matched.email,
        previousRole: prevRole,
        jobTitle: eu.jobTitle,
        trigger: 'updated',
      });
    }

    if (matched.active !== eu.accountEnabled) {
      if (!eu.accountEnabled) {
        if (matched.id === actor.id) {
          blockedDeactivations.push({ email: matched.email, reason: 'Skipped self-deactivation lockout' });
        } else if (PRIVILEGED_ADMIN_ROLES.has(matched.role)) {
          const remaining = simulatedUsers.filter(
            (x) => x.id !== matched.id && x.active && PRIVILEGED_ADMIN_ROLES.has(x.role)
          );
          if (remaining.length === 0) {
            blockedDeactivations.push({ email: matched.email, reason: 'Last active platform administrator' });
          } else {
            next.active = false;
            patch.active = false;
            changes.push('deactivated');
          }
        } else {
          next.active = false;
          patch.active = false;
          changes.push('deactivated');
        }
      } else {
        next.active = true;
        patch.active = true;
        changes.push('reactivated');
      }
    }

    if (changes.length > 0) {
      usersToUpdate.push({ before: matched, after: next, patch, changes });
      snapshotsToUpsert.push({
        entraObjectId: eu.id,
        localUserId: matched.id,
        displayName: eu.displayName,
        email: eu.email,
        jobTitle: eu.jobTitle,
        department: eu.department,
        officeLocation: eu.officeLocation,
        accountEnabled: eu.accountEnabled,
        contentHash,
        syncStatus: 'updated',
        changedFields: changes,
      });
      const idx = simulatedUsers.findIndex((x) => x.id === matched.id);
      if (idx >= 0) simulatedUsers[idx] = next;
    } else {
      unchangedCount += 1;
      if (!prevSnap || prevSnap.contentHash !== contentHash) {
        snapshotsToBackfill.push({
          entraObjectId: eu.id,
          localUserId: matched.id,
          displayName: eu.displayName,
          email: eu.email,
          jobTitle: eu.jobTitle,
          department: eu.department,
          officeLocation: eu.officeLocation,
          accountEnabled: eu.accountEnabled,
          contentHash,
          syncStatus: 'unchanged',
          changedFields: [],
        });
      }
    }
  }

  // Build lookup of simulated users by Graph OID and email for linked security groups
  const simByOid = new Map<string, UserPersona>();
  const simByEmail = new Map<string, UserPersona>();
  const simById = new Map<string, UserPersona>();
  for (const u of simulatedUsers) {
    simById.set(u.id, u);
    simByEmail.set(u.email.toLowerCase(), u);
    const rawOid = u.entraObjectId ?? '';
    if (rawOid.startsWith('entra-obj-graph-')) {
      simByOid.set(rawOid.slice('entra-obj-graph-'.length).toLowerCase(), u);
    } else if (rawOid && !rawOid.startsWith('entra-obj-')) {
      simByOid.set(rawOid.toLowerCase(), u);
    }
  }

  const linkedGroups = existingGroups.filter((g) => g.active && g.entraGroupObjectId && GUID_RE.test(g.entraGroupObjectId));
  const membershipsToAdd: UserGroupMembership[] = [];
  const membershipsToRemove: EntraSyncPlan['membershipsToRemove'] = [];
  const groupErrors: EntraSyncPlan['groupErrors'] = [];
  const nowIso = new Date().toISOString();

  for (const grp of linkedGroups) {
    try {
      const membersRaw = await fetchAllGraphPages(
        `${GRAPH_ORIGIN}/v1.0/groups/${encodeURIComponent(grp.entraGroupObjectId!)}/members?$top=100&$select=id,mail,userPrincipalName`,
        accessToken,
        10
      );
      const entraMemberUserIds = new Set<string>();
      for (const item of membersRaw) {
        const gid = typeof item.id === 'string' ? item.id.toLowerCase() : '';
        const itemMail = typeof item.mail === 'string' && item.mail.trim()
          ? item.mail.trim().toLowerCase()
          : typeof item.userPrincipalName === 'string'
            ? item.userPrincipalName.trim().toLowerCase()
            : '';
        const mappedEmail = itemMail || graphIdToEmail.get(gid) || '';
        const matched = (gid ? simByOid.get(gid) : undefined) ?? (mappedEmail ? simByEmail.get(mappedEmail) : undefined);
        if (matched) entraMemberUserIds.add(matched.id);
      }

      const currentForGroup = existingMemberships.filter((m) => m.groupId === grp.id);
      const currentUserIds = new Set(currentForGroup.map((m) => m.userId));

      const newUserIds = new Set(usersToCreate.map((u) => u.id));
      for (const uid of entraMemberUserIds) {
        if (!currentUserIds.has(uid) && (!newUsersOnly || newUserIds.has(uid))) {
          membershipsToAdd.push({
            id: `ugm-${crypto.createHash('sha256').update(`${grp.id}:${uid}`).digest('hex').slice(0, 12)}`,
            groupId: grp.id,
            userId: uid,
            memberRole: 'member',
            addedBy: `Entra Sync (${actor.name})`,
            reason: `Synced from Entra group ${grp.entraGroupObjectId}`,
            createdAt: nowIso,
          });
        }
      }

      // Never strip existing users' group memberships or intake-gate access in New-Users-Only mode
      if (!newUsersOnly) {
        const removable = currentForGroup.filter((m) => !entraMemberUserIds.has(m.userId));
        const remainingCount = currentForGroup.length - removable.length + membershipsToAdd.filter((a) => a.groupId === grp.id).length;
        if (CORE_ADMIN_GROUP_IDS.has(grp.id) && remainingCount === 0) {
          blockedDeactivations.push({ email: grp.name, reason: 'Would empty core administrator group' });
        } else {
          for (const rem of removable) {
            membershipsToRemove.push({
              groupId: grp.id,
              groupName: grp.name,
              userId: rem.userId,
              email: simById.get(rem.userId)?.email ?? rem.userId,
            });
          }
        }
      }
    } catch (err) {
      groupErrors.push({
        groupName: grp.name,
        error: redactEntraSecrets((err as Error).message),
      });
    }
  }

  return {
    fetchedAt: nowIso,
    sourceUserCount: entraUsers.length,
    guestsIncluded,
    skippedInactive,
    skippedOutsideDomain,
    skippedGuests,
    unchangedCount,
    usersToCreate,
    usersToUpdate,
    snapshotsToUpsert,
    snapshotsToBackfill,
    blockedDeactivations,
    membershipsToAdd,
    membershipsToRemove,
    linkedGroupsCount: linkedGroups.length,
    groupErrors,
    tokenRoles: claims.roles,
    autoAssignedEaUsers,
  };
}
