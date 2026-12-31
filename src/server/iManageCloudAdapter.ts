import crypto from 'crypto';
import {
  runIManageProvisionAdapter,
  type AdapterReceipt,
} from '../../supabase/functions/integration-hub-adapters/index.ts';
import {
  getIManageConnectorProfile,
  isIManageIntegrationEnabled,
  validateHttpsConnectorUrl,
  type IManageConnectorProfile,
} from './integrations.ts';

const iManageTokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function redactIManageSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  const secrets = [
    ...extraSecrets,
    cleanEnv(process.env.IMANAGE_CLIENT_SECRET),
    cleanEnv(process.env.IMANAGE_PASSWORD),
  ];
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'g'), '[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  out = out.replace(/X-Auth-Token['":\s=]+[A-Za-z0-9\-._~+/]+=*/gi, 'X-Auth-Token: [REDACTED]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g, '[REDACTED_JWT]');
  return out;
}

function resolveIManageEndpoints(baseNormalized: string, customerId: string, libraryId: string): {
  defaultTokenUrl: string;
  apiBaseUrl: string;
  libraryUrl: string;
} {
  // Normalize whether user set https://cloudimanage.com or https://cloudimanage.com/work/api/v2
  const stripped = baseNormalized
    .replace(/\/work\/api\/v2$/i, '')
    .replace(/\/api\/v2$/i, '')
    .replace(/\/work$/i, '')
    .replace(/\/+$/, '');
  const apiRoot = /\/api\/v2$/i.test(baseNormalized)
    ? baseNormalized.replace(/\/+$/, '')
    : `${stripped}/work/api/v2`;
  const libraryUrl = `${apiRoot}/customers/${encodeURIComponent(customerId)}/libraries/${encodeURIComponent(libraryId)}`;
  return {
    defaultTokenUrl: `${stripped}/auth/oauth2/token`,
    apiBaseUrl: apiRoot,
    libraryUrl,
  };
}

function buildIManageHeaders(accessToken: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'X-Auth-Token': accessToken,
    Accept: 'application/json',
    ...extra,
  };
}

async function buildIManageHttpDiagnostics(
  res: Response,
  accessToken: string,
  options?: { includePath?: string }
): Promise<string> {
  const parts: string[] = [];
  if (options?.includePath) {
    parts.push(`path=${redactIManageSecrets(options.includePath, [accessToken]).slice(0, 160)}`);
  }
  const wwwAuth = res.headers.get('www-authenticate');
  if (wwwAuth && wwwAuth.trim()) {
    parts.push(`WWW-Authenticate: ${redactIManageSecrets(wwwAuth.trim(), [accessToken]).slice(0, 200)}`);
  }
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc && loc.trim()) {
      parts.push(`Location: ${redactIManageSecrets(loc.trim(), [accessToken]).slice(0, 180)}`);
    }
  }
  const contentType = res.headers.get('content-type');
  if (contentType && contentType.trim()) {
    parts.push(`Content-Type: ${contentType.split(';')[0].trim().slice(0, 80)}`);
  }
  try {
    const bodyText = await res.text();
    const cleaned = redactIManageSecrets(bodyText.replace(/\s+/g, ' ').trim(), [accessToken]).slice(0, 240);
    if (cleaned) {
      parts.push(`body: ${cleaned}`);
    }
  } catch {
    // Ignore unreadable response body
  }
  if (res.status === 401 || res.status === 403) {
    const grant = cleanEnv(process.env.IMANAGE_USERNAME) || cleanEnv(process.env.IMANAGE_PASSWORD)
      ? 'password'
      : 'client_credentials';
    parts.push(
      `cfg: grant=${grant} tokenUrlOverride=${cleanEnv(process.env.IMANAGE_TOKEN_URL) ? 'yes' : 'no'} scopeSet=${cleanEnv(process.env.IMANAGE_SCOPE) ? 'yes' : 'no'} templateSet=${cleanEnv(process.env.IMANAGE_WORKSPACE_TEMPLATE_ID) ? 'yes' : 'no'}`
    );
  }
  return parts.length > 0 ? ` | ${parts.join(' | ')}` : '';
}

async function acquireIManageToken(options?: { forceRefresh?: boolean }): Promise<{
  accessToken: string;
  tokenUrl: string;
}> {
  const profile = getIManageConnectorProfile();
  if (profile.mode === 'invalid_url') {
    throw new Error(profile.urlValidationError || 'Invalid iManage Cloud URL configuration.');
  }
  if (profile.mode !== 'ready_for_live_api' || !profile.customerId || !profile.libraryId) {
    throw new Error('iManage Cloud secrets are incomplete.');
  }

  const baseCheck = validateHttpsConnectorUrl(cleanEnv(process.env.IMANAGE_BASE_URL), 'iManage Cloud');
  if (!baseCheck.ok || !baseCheck.normalized) {
    throw new Error(baseCheck.error || 'Invalid IMANAGE_BASE_URL');
  }
  const { defaultTokenUrl } = resolveIManageEndpoints(baseCheck.normalized, profile.customerId, profile.libraryId);

  const rawTokenUrl = cleanEnv(process.env.IMANAGE_TOKEN_URL);
  let tokenUrl = defaultTokenUrl;
  if (rawTokenUrl) {
    const tokenCheck = validateHttpsConnectorUrl(rawTokenUrl, 'iManage OAuth');
    if (!tokenCheck.ok || !tokenCheck.normalized) {
      throw new Error(`IMANAGE_TOKEN_URL invalid: ${tokenCheck.error}`);
    }
    tokenUrl = tokenCheck.normalized;
  }

  const clientId = cleanEnv(process.env.IMANAGE_CLIENT_ID);
  const clientSecret = cleanEnv(process.env.IMANAGE_CLIENT_SECRET);
  const username = cleanEnv(process.env.IMANAGE_USERNAME);
  const password = cleanEnv(process.env.IMANAGE_PASSWORD);
  const scope = cleanEnv(process.env.IMANAGE_SCOPE);
  const isPasswordGrant = Boolean(username && password);

  const cacheKey = `${tokenUrl}:${isPasswordGrant ? 'password' : 'client_credentials'}:${clientId}:${isPasswordGrant ? username : ''}:${scope}`;
  if (!options?.forceRefresh) {
    const cached = iManageTokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 60_000) {
      return { accessToken: cached.accessToken, tokenUrl };
    }
  }

  const form = new URLSearchParams({
    grant_type: isPasswordGrant ? 'password' : 'client_credentials',
    client_id: clientId,
  });
  if (clientSecret) form.set('client_secret', clientSecret);
  if (isPasswordGrant) {
    form.set('username', username);
    form.set('password', password);
  }
  if (scope) form.set('scope', scope);

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const rawErr = await res.text().catch(() => '');
    const safeErr = redactIManageSecrets(rawErr.replace(/\s+/g, ' ').trim()).slice(0, 240);
    const grantLabel = isPasswordGrant ? 'password grant' : 'client_credentials';
    throw new Error(`iManage OAuth (${grantLabel}) token request failed (HTTP ${res.status})${safeErr ? `: ${safeErr}` : '.'}`);
  }

  const payload = (await res.json()) as { access_token?: string; expires_in?: number };
  const headerToken = res.headers.get('x-auth-token') ?? undefined;
  const accessToken = (payload.access_token || headerToken || '').trim();
  if (!accessToken) {
    throw new Error('iManage OAuth response did not include an access_token.');
  }

  const expiresInSec = Math.max(120, Number(payload.expires_in ?? 1800));
  iManageTokenCache.set(cacheKey, {
    accessToken,
    expiresAtMs: Date.now() + expiresInSec * 1000,
  });
  return { accessToken, tokenUrl };
}

export interface IManageHealthReport {
  ok: boolean;
  checkedAtUtc: string;
  profile: IManageConnectorProfile;
  tokenOk: boolean;
  libraryOk: boolean;
  libraryStatus: number | null;
  libraryName?: string;
  templateOk?: boolean;
  error?: string;
}

export async function probeIManageCloudConnectivity(): Promise<IManageHealthReport> {
  const profile = getIManageConnectorProfile();
  const checkedAtUtc = new Date().toISOString();

  if (profile.mode === 'deactivated') {
    return {
      ok: true,
      checkedAtUtc,
      profile,
      tokenOk: false,
      libraryOk: false,
      libraryStatus: null,
      error: 'iManage integration is currently deactivated (deferred). Set IMANAGE_INTEGRATION_ENABLED=true when ready to activate.',
    };
  }

  if (profile.mode === 'invalid_url') {
    return {
      ok: false,
      checkedAtUtc,
      profile,
      tokenOk: false,
      libraryOk: false,
      libraryStatus: null,
      error: profile.urlValidationError,
    };
  }

  if (profile.mode !== 'ready_for_live_api' || !profile.customerId || !profile.libraryId) {
    const missingRequired = profile.missingRequirements.filter(
      (item) =>
        !item.startsWith('IMANAGE_TOKEN_URL') &&
        !item.startsWith('IMANAGE_WORKSPACE_TEMPLATE_ID') &&
        !item.startsWith('IMANAGE_USERNAME & IMANAGE_PASSWORD')
    );
    return {
      ok: false,
      checkedAtUtc,
      profile,
      tokenOk: false,
      libraryOk: false,
      libraryStatus: null,
      error:
        missingRequired.length > 0
          ? `Missing required AI Studio Secrets: ${missingRequired.join(' | ')}`
          : 'iManage Cloud secrets are not configured yet.',
    };
  }

  const baseCheck = validateHttpsConnectorUrl(cleanEnv(process.env.IMANAGE_BASE_URL), 'iManage Cloud');
  if (!baseCheck.ok || !baseCheck.normalized) {
    return {
      ok: false,
      checkedAtUtc,
      profile,
      tokenOk: false,
      libraryOk: false,
      libraryStatus: null,
      error: baseCheck.error || 'Invalid IMANAGE_BASE_URL',
    };
  }

  const { libraryUrl } = resolveIManageEndpoints(baseCheck.normalized, profile.customerId, profile.libraryId);

  let accessToken = '';
  try {
    const tok = await acquireIManageToken({ forceRefresh: true });
    accessToken = tok.accessToken;
  } catch (err) {
    return {
      ok: false,
      checkedAtUtc,
      profile,
      tokenOk: false,
      libraryOk: false,
      libraryStatus: null,
      error: (err as Error).message,
    };
  }

  try {
    const libRes = await fetch(libraryUrl, {
      method: 'GET',
      headers: buildIManageHeaders(accessToken),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });

    if (!libRes.ok) {
      if (libRes.status === 401 || libRes.status === 403) {
        iManageTokenCache.clear();
      }
      let libPath = '/work/api/v2/customers/.../libraries/...';
      try {
        libPath = new URL(libraryUrl).pathname;
      } catch {
        // Keep fallback path
      }
      const diag = await buildIManageHttpDiagnostics(libRes, accessToken, { includePath: libPath });
      return {
        ok: false,
        checkedAtUtc,
        profile,
        tokenOk: true,
        libraryOk: false,
        libraryStatus: libRes.status,
        error: `iManage library probe returned HTTP ${libRes.status}.${diag}`,
      };
    }

    const libJson = (await libRes.json().catch(() => ({}))) as {
      data?: { alias?: string; id?: string; name?: string };
      alias?: string;
      id?: string;
      name?: string;
    };
    const libData = libJson.data ?? libJson;
    const libraryName = libData.alias || libData.name || libData.id || profile.libraryId;

    const templateId = cleanEnv(process.env.IMANAGE_WORKSPACE_TEMPLATE_ID);
    let templateOk: boolean | undefined;
    if (templateId && /^[A-Za-z0-9_.-]{1,64}$/.test(templateId)) {
      const tplRes = await fetch(`${libraryUrl}/templates/${encodeURIComponent(templateId)}`, {
        method: 'GET',
        headers: buildIManageHeaders(accessToken),
        redirect: 'manual',
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null);
      templateOk = Boolean(tplRes && tplRes.ok);
    }

    return {
      ok: true,
      checkedAtUtc,
      profile,
      tokenOk: true,
      libraryOk: true,
      libraryStatus: libRes.status,
      libraryName,
      templateOk,
    };
  } catch (err) {
    return {
      ok: false,
      checkedAtUtc,
      profile,
      tokenOk: true,
      libraryOk: false,
      libraryStatus: null,
      error: `Failed to reach iManage Cloud API: ${(err as Error).message}`,
    };
  }
}

export async function executeIManageProvisionAdapter(params: {
  idempotencyKey: string;
  correlationId: string;
  referenceNumber: string;
  matterTitle?: string;
  clientNumber?: string;
  matterNumber?: string;
  wallRequired: boolean;
  excludedUserIds: string[];
  memberUserIds: string[];
  vendorAvailable: boolean;
  existingWorkspaceId?: string;
}): Promise<AdapterReceipt> {
  const now = new Date().toISOString();

  // Temporary deactivation: bypass external iManage cleanly without blocking workflows.
  // Internal app/PostgreSQL RLS Ethical Walls remain 100% active.
  if (!isIManageIntegrationEnabled()) {
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: true,
      deduplicated: true,
      externalId: params.existingWorkspaceId,
      detail: 'iManage integration is deactivated (deferred) - skipped cleanly without blocking workflow. Internal RLS Ethical Walls remain enforced.',
      timestampUtc: now,
    };
  }

  // Always honor explicit fail-closed outage switch
  if (!params.vendorAvailable) {
    return runIManageProvisionAdapter(params);
  }

  const profile = getIManageConnectorProfile();
  if (profile.mode === 'mocked_sandbox') {
    return runIManageProvisionAdapter(params);
  }

  if (profile.mode === 'invalid_url' || !profile.customerId || !profile.libraryId) {
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: profile.urlValidationError || 'iManage Cloud connector URL or library configuration is invalid.',
      detail: 'Fail-closed: workspace provisioning held until iManage configuration is valid.',
      timestampUtc: now,
    };
  }

  const baseCheck = validateHttpsConnectorUrl(cleanEnv(process.env.IMANAGE_BASE_URL), 'iManage Cloud');
  if (!baseCheck.ok || !baseCheck.normalized) {
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: baseCheck.error || 'Invalid IMANAGE_BASE_URL',
      detail: 'Fail-closed: workspace provisioning held.',
      timestampUtc: now,
    };
  }

  const { libraryUrl } = resolveIManageEndpoints(baseCheck.normalized, profile.customerId, profile.libraryId);

  try {
    const { accessToken } = await acquireIManageToken();

    // Step 1: Idempotent lookup - reuse existing workspace ID if already provisioned
    let workspaceId = params.existingWorkspaceId?.trim() || '';
    let deduplicated = false;

    if (!workspaceId) {
      const searchParams = new URLSearchParams({ limit: '5' });
      if (params.matterNumber) {
        searchParams.set('custom2', params.matterNumber);
      } else {
        searchParams.set('name', params.referenceNumber);
      }
      const searchRes = await fetch(`${libraryUrl}/workspaces?${searchParams.toString()}`, {
        method: 'GET',
        headers: buildIManageHeaders(accessToken, { 'x-correlation-id': params.correlationId }),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (searchRes.ok) {
        const searchBody = (await searchRes.json().catch(() => ({}))) as {
          data?: Array<{ id?: string; name?: string }>;
        };
        const match = Array.isArray(searchBody.data)
          ? searchBody.data.find((w) => w.id)
          : undefined;
        if (match?.id) {
          workspaceId = match.id;
          deduplicated = true;
        }
      }
    } else {
      deduplicated = true;
    }

    // Step 2: Create workspace if none found
    if (!workspaceId) {
      const templateId = cleanEnv(process.env.IMANAGE_WORKSPACE_TEMPLATE_ID);
      const workspaceData: Record<string, unknown> = {
        name: params.matterTitle
          ? `${params.referenceNumber} - ${params.matterTitle}`.slice(0, 200)
          : params.referenceNumber,
        description: `Provisioned via NBI Compliance Platform (${params.referenceNumber})`,
        default_security: params.wallRequired ? 'private' : 'public',
      };
      if (templateId && /^[A-Za-z0-9_.-]{1,64}$/.test(templateId)) {
        workspaceData.template_id = templateId;
      }
      if (params.clientNumber) workspaceData.custom1 = params.clientNumber.slice(0, 32);
      if (params.matterNumber) workspaceData.custom2 = params.matterNumber.slice(0, 32);

      const createRes = await fetch(`${libraryUrl}/workspaces`, {
        method: 'POST',
        headers: buildIManageHeaders(accessToken, {
          'Content-Type': 'application/json',
          'x-correlation-id': params.correlationId,
        }),
        body: JSON.stringify({ data: workspaceData }),
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      });

      if (!createRes.ok) {
        if (createRes.status === 401 || createRes.status === 403) {
          iManageTokenCache.clear();
        }
        const diag = await buildIManageHttpDiagnostics(createRes, accessToken);
        return {
          targetSystem: 'iManage',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          ok: false,
          error: `iManage workspace create failed (HTTP ${createRes.status})${diag}`,
          detail: 'Fail-closed: workspace provisioning held until iManage confirms creation.',
          timestampUtc: now,
        };
      }

      const createJson = (await createRes.json().catch(() => ({}))) as {
        data?: { id?: string; workspace_id?: string };
        id?: string;
      };
      workspaceId = (createJson.data?.id || createJson.data?.workspace_id || createJson.id || '').trim();
      if (!workspaceId) {
        return {
          targetSystem: 'iManage',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          ok: false,
          error: 'iManage workspace creation succeeded without returning a workspace ID.',
          detail: 'Fail-closed: manual reconciliation required in iManage Control Center.',
          timestampUtc: now,
        };
      }
    }

    // Step 3: Wall-first security enforcement & read-back verification
    if (params.wallRequired) {
      const secPatchRes = await fetch(
        `${libraryUrl}/workspaces/${encodeURIComponent(workspaceId)}/security`,
        {
          method: 'PATCH',
          headers: buildIManageHeaders(accessToken, {
            'Content-Type': 'application/json',
            'x-correlation-id': params.correlationId,
          }),
          body: JSON.stringify({
            data: {
              default_security: 'private',
            },
          }),
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        }
      );

      if (!secPatchRes.ok) {
        const diag = await buildIManageHttpDiagnostics(secPatchRes, accessToken);
        return {
          targetSystem: 'iManage',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          ok: false,
          externalId: workspaceId,
          error: `Ethical Wall security enforcement failed on workspace ${workspaceId} (HTTP ${secPatchRes.status})${diag}`,
          detail: 'Fail-closed: workspace remains blocked from matter opening until private ACL verification succeeds.',
          timestampUtc: now,
        };
      }

      // Read-back verification so receipt proves private barrier is active in iManage
      const secVerifyRes = await fetch(
        `${libraryUrl}/workspaces/${encodeURIComponent(workspaceId)}/security`,
        {
          method: 'GET',
          headers: buildIManageHeaders(accessToken, { 'x-correlation-id': params.correlationId }),
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (!secVerifyRes.ok) {
        return {
          targetSystem: 'iManage',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          ok: false,
          externalId: workspaceId,
          error: `Ethical Wall read-back verification failed (HTTP ${secVerifyRes.status}).`,
          detail: 'Fail-closed: workspace barrier could not be verified.',
          timestampUtc: now,
        };
      }
      const secBody = (await secVerifyRes.json().catch(() => ({}))) as {
        data?: { default_security?: string };
        default_security?: string;
      };
      const defaultSec = String(secBody.data?.default_security ?? secBody.default_security ?? '').toLowerCase();
      if (defaultSec !== 'private') {
        return {
          targetSystem: 'iManage',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          ok: false,
          externalId: workspaceId,
          error: `Ethical Wall verification mismatch: expected default_security='private', got '${defaultSec || 'unknown'}'.`,
          detail: 'Fail-closed: workspace blocked until security policy is confirmed private.',
          timestampUtc: now,
        };
      }

      const sig = crypto.createHash('sha256').update(`${workspaceId}:${now}:${params.correlationId}`).digest('hex').slice(0, 8).toUpperCase();
      const receipt = `IMG-LIVE-WALL-${sig}`;
      return {
        targetSystem: 'iManage',
        idempotencyKey: params.idempotencyKey,
        correlationId: params.correlationId,
        ok: true,
        deduplicated,
        externalId: workspaceId,
        verificationReceipt: receipt,
        detail: `Live iManage workspace ${workspaceId} locked private & verified (${params.excludedUserIds.length} excluded, ${params.memberUserIds.length} included; trustee ACL sync pending user-ID mapping). Receipt: ${receipt}`,
        timestampUtc: now,
      };
    }

    const sig = crypto.createHash('sha256').update(`${workspaceId}:${now}:${params.correlationId}`).digest('hex').slice(0, 8).toUpperCase();
    const receipt = `IMG-LIVE-OK-${sig}`;
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: true,
      deduplicated,
      externalId: workspaceId,
      verificationReceipt: receipt,
      detail: `${deduplicated ? 'Reused' : 'Created'} live iManage Cloud workspace ${workspaceId} in library ${profile.libraryId}. Receipt: ${receipt}`,
      timestampUtc: now,
    };
  } catch (err) {
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: `iManage Cloud integration error (fail-closed): ${redactIManageSecrets((err as Error).message)}`,
      detail: 'Fail-closed: workspace provisioning held until iManage Cloud responds cleanly.',
      timestampUtc: now,
    };
  }
}
