import crypto from 'crypto';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Request } from 'express';
import type { UserPersona } from '../types/domain.ts';
import { getUserRoles } from '../lib/roles.ts';
import { verifyGraphOidMatchesEmail } from './entraDirectorySyncAdapter.ts';

const AUTH_TOKEN_CACHE_TTL_MS = 20_000;
const AUTH_TOKEN_CACHE_MAX = 500;
const verifiedTokenCache = new Map<string, { user: User; expiresAt: number }>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function invalidateCachedAuthToken(req: Request): void {
  const authHeader = String(req.headers.authorization ?? '');
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return;
  verifiedTokenCache.delete(hashToken(token));
}

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function isM365SsoRequired(): boolean {
  // Production ALWAYS enforces M365 SSO regardless of env flag
  if (process.env.NODE_ENV === 'production') return true;
  // Non-production defaults to SSO-only unless explicitly opted out for sandbox preview
  return cleanEnv(process.env.M365_SSO_REQUIRED).toLowerCase() !== 'false';
}

export function getPublicSupabaseAuthConfig() {
  const supabaseUrl =
    cleanEnv(process.env.SUPABASE_URL) ||
    cleanEnv(process.env.VITE_SUPABASE_URL) ||
    'https://vumfknvosxvdzzvbjwvy.supabase.co';
  const supabaseAnonKey =
    cleanEnv(process.env.SUPABASE_ANON_KEY) || cleanEnv(process.env.VITE_SUPABASE_ANON_KEY);
  const allowedTenantId = cleanEnv(process.env.M365_ALLOWED_TENANT_ID);
  const allowedDomains = cleanEnv(process.env.M365_ALLOWED_EMAIL_DOMAIN)
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);

  return {
    ssoRequired: isM365SsoRequired(),
    supabaseUrl,
    supabaseAnonKey,
    hasAnonKey: Boolean(supabaseAnonKey),
    allowedTenantConfigured: Boolean(allowedTenantId),
    allowedDomainConfigured: allowedDomains.length > 0,
    allowedDomains,
  };
}

let cachedAuthClient: SupabaseClient | null = null;
let cachedAuthClientKey = '';

function getServerSupabaseAuthClient(): SupabaseClient | null {
  const { supabaseUrl, supabaseAnonKey } = getPublicSupabaseAuthConfig();
  const key = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY) || supabaseAnonKey;
  if (!supabaseUrl || !key) return null;
  const cacheSig = `${supabaseUrl}:${key.slice(0, 12)}`;
  if (!cachedAuthClient || cachedAuthClientKey !== cacheSig) {
    cachedAuthClient = createClient(supabaseUrl, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    cachedAuthClientKey = cacheSig;
  }
  return cachedAuthClient;
}

export async function probeSupabaseAzureProvider(): Promise<{
  azureEnabled: boolean;
  checked: boolean;
  detail?: string;
}> {
  const { supabaseUrl, supabaseAnonKey } = getPublicSupabaseAuthConfig();
  const apiKey = supabaseAnonKey || cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!supabaseUrl || !apiKey) {
    return {
      azureEnabled: false,
      checked: false,
      detail: 'Missing SUPABASE_ANON_KEY / SUPABASE_URL.',
    };
  }
  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/settings`, {
      headers: { apikey: apiKey },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      return {
        azureEnabled: false,
        checked: true,
        detail: `Supabase Auth settings returned HTTP ${res.status}.`,
      };
    }
    const settings = (await res.json()) as {
      external?: Record<string, boolean>;
    };
    const azureEnabled = Boolean(settings.external?.azure);
    return {
      azureEnabled,
      checked: true,
      detail: azureEnabled
        ? undefined
        : 'Enable the Azure (Microsoft) provider in Supabase Dashboard → Authentication → Providers.',
    };
  } catch (err) {
    return {
      azureEnabled: false,
      checked: false,
      detail: `Could not verify Supabase Auth provider status: ${(err as Error).message}`,
    };
  }
}

function decodeJwtClaimsUnsafeAfterVerify(token: string): Record<string, unknown> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return {};
    const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isAzureSsoUser(user: User): boolean {
  if (user.app_metadata?.provider === 'azure') return true;
  if (Array.isArray(user.app_metadata?.providers) && user.app_metadata.providers.includes('azure')) {
    return true;
  }
  if (Array.isArray(user.identities) && user.identities.some((id) => id.provider === 'azure')) {
    return true;
  }
  return false;
}

export interface VerifiedM365Result {
  ok: true;
  persona: UserPersona;
  supabaseUserId: string;
  email: string;
  entraObjectId: string;
  tenantId?: string;
  mfaVerified: boolean;
  rebindEntraObjectId?: boolean;
}

export interface RejectedM365Result {
  ok: false;
  status: 401 | 403 | 503;
  code: string;
  error: string;
  email?: string;
}

export async function verifyM365BearerRequest(
  req: Request,
  personas: UserPersona[],
  lookupMissingUser?: (email: string, candidateOids: string[]) => Promise<UserPersona | null>
): Promise<VerifiedM365Result | RejectedM365Result> {
  const authHeader = String(req.headers.authorization ?? '');
  const token = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'M365_AUTH_REQUIRED',
      error: 'Microsoft 365 SSO sign-in required. Provide a valid Bearer session token.',
    };
  }

  const client = getServerSupabaseAuthClient();
  if (!client) {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_BACKEND_UNCONFIGURED',
      error: 'Supabase Auth backend is not configured on the server.',
    };
  }

  const tokenKey = hashToken(token);
  const cached = verifiedTokenCache.get(tokenKey);
  let sbUser: User | null = cached && cached.expiresAt > Date.now() ? cached.user : null;

  if (!sbUser) {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) {
      verifiedTokenCache.delete(tokenKey);
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SESSION_TOKEN',
        error: 'Microsoft 365 session expired or invalid. Please sign in again.',
      };
    }
    sbUser = data.user;
    if (verifiedTokenCache.size >= AUTH_TOKEN_CACHE_MAX) {
      const oldestKey = verifiedTokenCache.keys().next().value;
      if (oldestKey) verifiedTokenCache.delete(oldestKey);
    }
    verifiedTokenCache.set(tokenKey, {
      user: sbUser,
      expiresAt: Date.now() + AUTH_TOKEN_CACHE_TTL_MS,
    });
  }

  // Enforce M365 Entra ID (azure) provider ONLY — block password, magic link, Google, etc.
  if (!isAzureSsoUser(sbUser)) {
    return {
      ok: false,
      status: 403,
      code: 'NON_M365_PROVIDER_BLOCKED',
      error: 'Only Microsoft 365 (Entra ID) SSO authentication is permitted.',
      email: sbUser.email,
    };
  }

  const email = (sbUser.email ?? '').trim().toLowerCase();
  if (!email) {
    return {
      ok: false,
      status: 403,
      code: 'MISSING_EMAIL_CLAIM',
      error: 'Microsoft 365 identity did not include a verified email address.',
    };
  }

  // Only inspect JWT claims AFTER Supabase cryptographically verified the token above.
  // Prefer server-verified azure identity_data over user-editable user_metadata.
  const claims = decodeJwtClaimsUnsafeAfterVerify(token);
  const azureIdentity = sbUser.identities?.find((id) => id.provider === 'azure');
  const identityData = (azureIdentity?.identity_data ?? {}) as Record<string, unknown>;
  const customClaims =
    identityData.custom_claims && typeof identityData.custom_claims === 'object'
      ? (identityData.custom_claims as Record<string, unknown>)
      : {};
  const issRaw = typeof identityData.iss === 'string' ? identityData.iss : '';
  const issTenantMatch = issRaw.match(
    /^https:\/\/(?:login\.microsoftonline\.com|sts\.windows\.net)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i
  );

  const tenantId =
    (typeof identityData.tid === 'string' && identityData.tid) ||
    (typeof identityData.tenant_id === 'string' && identityData.tenant_id) ||
    (typeof customClaims.tid === 'string' && customClaims.tid) ||
    (issTenantMatch ? issTenantMatch[1] : undefined) ||
    (typeof claims.tid === 'string' && claims.tid) ||
    undefined;

  const candidateOids = [
    typeof identityData.oid === 'string' ? identityData.oid : '',
    typeof identityData.sub === 'string' ? identityData.sub : '',
    typeof azureIdentity?.id === 'string' ? azureIdentity.id : '',
    typeof sbUser.user_metadata?.provider_id === 'string' ? sbUser.user_metadata.provider_id : '',
    sbUser.id,
  ]
    .map((v) => v.trim())
    .filter(Boolean);
  const entraObjectId = candidateOids[0] ?? sbUser.id;
  const candidateOidSet = new Set(candidateOids.map((v) => v.toLowerCase()));

  const allowedTenantId = cleanEnv(process.env.M365_ALLOWED_TENANT_ID);
  if (allowedTenantId && tenantId) {
    if (tenantId.toLowerCase() !== allowedTenantId.toLowerCase()) {
      console.warn(
        `[SSO] TENANT_NOT_ALLOWED for ${email}: token tid=${tenantId} did not match M365_ALLOWED_TENANT_ID`
      );
      return {
        ok: false,
        status: 403,
        code: 'TENANT_NOT_ALLOWED',
        error: `Microsoft 365 account tenant (${tenantId}) does not match configured M365_ALLOWED_TENANT_ID. Update M365_ALLOWED_TENANT_ID in AI Studio Secrets or contact IT Admin.`,
        email,
      };
    }
  }

  const { allowedDomains } = getPublicSupabaseAuthConfig();
  if (allowedDomains.length > 0) {
    const domain = email.split('@')[1] ?? '';
    if (!allowedDomains.includes(domain)) {
      return {
        ok: false,
        status: 403,
        code: 'EMAIL_DOMAIN_NOT_ALLOWED',
        error: `Microsoft 365 email domain (${domain}) is not in M365_ALLOWED_EMAIL_DOMAIN.`,
        email,
      };
    }
  }

  // Match provisioned user strictly by any verified Entra/Supabase ID first, then corporate email
  const personaByOid = personas.find(
    (u) =>
      u.entraObjectId &&
      !u.entraObjectId.startsWith('entra-obj-') &&
      candidateOidSet.has(u.entraObjectId.toLowerCase())
  );
  const personaByEmail = personas.find((u) => u.email.toLowerCase() === email);
  let persona = personaByOid ?? personaByEmail;

  if (!persona && lookupMissingUser) {
    persona = (await lookupMissingUser(email, candidateOids)) ?? undefined;
  }

  if (!persona) {
    return {
      ok: false,
      status: 403,
      code: 'USER_NOT_PROVISIONED',
      error: `Your Microsoft 365 account (${email}) is not yet provisioned in this platform. Contact IT Admin or Compliance to assign your role.`,
      email,
    };
  }

  // Prevent a different Entra identity from hijacking an already-bound account via matching email.
  // If Microsoft Graph sync previously stored the user's raw Entra Object ID GUID while Supabase Azure OIDC
  // emitted a pairwise `sub` (no `oid` claim), verify directly with Microsoft Graph before re-binding.
  let rebindEntraObjectId = false;
  if (
    persona.entraObjectId &&
    !persona.entraObjectId.startsWith('entra-obj-') &&
    !candidateOidSet.has(persona.entraObjectId.toLowerCase())
  ) {
    const isAzurePairwiseWithoutOid =
      typeof identityData.oid !== 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(persona.entraObjectId);
    const graphConfirmed = isAzurePairwiseWithoutOid
      ? await verifyGraphOidMatchesEmail(email, persona.entraObjectId)
      : false;

    if (graphConfirmed) {
      rebindEntraObjectId = true;
      console.info(
        `[SSO] Graph-verified Entra GUID reconciliation for ${email}; re-binding to verified Azure OIDC subject.`
      );
    } else {
      console.warn(
        `[SSO] ENTRA_OBJECT_ID_MISMATCH for ${email}: stored=${persona.entraObjectId}, candidates=${candidateOids.join(',')}`
      );
      return {
        ok: false,
        status: 403,
        code: 'ENTRA_OBJECT_ID_MISMATCH',
        error: 'Microsoft 365 object identifier does not match the bound directory record for this account. Contact IT Security.',
        email,
      };
    }
  }

  if (!persona.active) {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_DEACTIVATED',
      error:
        persona.role === 'none'
          ? 'Your account is pending role assignment and activation by IT Admin or Compliance.'
          : 'Your access has been deactivated. Contact IT Security or General Counsel.',
      email,
    };
  }

  if (persona.role === 'none' || getUserRoles(persona).length === 0) {
    return {
      ok: false,
      status: 403,
      code: 'ROLE_NOT_ASSIGNED',
      error: 'No RBAC role has been assigned to your account yet. Contact IT Admin or Compliance to assign your role.',
      email,
    };
  }

  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  const hasMfaClaim = amr.some((m) =>
    typeof m === 'string'
      ? m === 'mfa' || m === 'otp' || m === 'sms' || m === 'hwk'
      : Boolean((m as { method?: string })?.method === 'mfa')
  );

  return {
    ok: true,
    persona,
    supabaseUserId: sbUser.id,
    email,
    entraObjectId,
    tenantId,
    mfaVerified: hasMfaClaim || persona.mfaVerified,
    rebindEntraObjectId,
  };
}
