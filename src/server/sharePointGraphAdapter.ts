import {
  runSharePointArchiveAdapter,
  type AdapterReceipt,
} from '../../supabase/functions/integration-hub-adapters/index.ts';
import {
  GRAPH_ORIGIN,
  acquireGraphToken,
  getEntraSyncConfigStatus,
  graphGetJson,
  redactEntraSecrets,
} from './entraDirectorySyncAdapter.ts';

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function normalizeSharePointSiteTarget(): {
  siteId: string | null;
  siteHost: string | null;
  sitePath: string | null;
  libraryName: string;
  baseFolder: string | null;
  urlValidationError: string | null;
} {
  const rawSiteId = cleanEnv(process.env.SHAREPOINT_SITE_ID);
  const rawHost = cleanEnv(process.env.SHAREPOINT_SITE_HOSTNAME) || cleanEnv(process.env.SHAREPOINT_SITE_URL);
  const rawPath = cleanEnv(process.env.SHAREPOINT_SITE_PATH);
  const rawLibrary = cleanEnv(process.env.SHAREPOINT_LIBRARY_NAME) || 'Documents';
  const rawBaseFolder = cleanEnv(process.env.SHAREPOINT_BASE_FOLDER);

  let siteHost = '';
  let sitePath = rawPath;
  let libraryName = rawLibrary;
  let baseFolder = rawBaseFolder;

  if (!rawSiteId && rawHost) {
    try {
      const parsed = rawHost.startsWith('http://') || rawHost.startsWith('https://')
        ? new URL(rawHost)
        : new URL(`https://${rawHost}`);
      if (parsed.protocol !== 'https:') {
        return {
          siteId: null,
          siteHost: null,
          sitePath: null,
          libraryName,
          baseFolder: null,
          urlValidationError: 'SharePoint hostname must use HTTPS.',
        };
      }
      if (!parsed.hostname.endsWith('.sharepoint.com')) {
        return {
          siteId: null,
          siteHost: null,
          sitePath: null,
          libraryName,
          baseFolder: null,
          urlValidationError: `Expected a *.sharepoint.com hostname (got '${parsed.hostname}').`,
        };
      }
      siteHost = parsed.hostname;
      if (!sitePath && parsed.pathname && parsed.pathname !== '/') {
        sitePath = decodeURIComponent(parsed.pathname);
      }
    } catch {
      return {
        siteId: null,
        siteHost: null,
        sitePath: null,
        libraryName,
        baseFolder: null,
        urlValidationError: 'Invalid SHAREPOINT_SITE_HOSTNAME format.',
      };
    }
  }

  // Decode & normalize sitePath, stripping any accidentally appended library/folder suffix
  if (sitePath) {
    try {
      sitePath = decodeURIComponent(sitePath);
    } catch {
      // keep raw
    }
    sitePath = `/${sitePath.replace(/^\/+/, '').replace(/\/+$/, '')}`;
    const libSplit = sitePath.match(/^(\/(?:sites|teams)\/[^/]+)\/(shared documents|documents)(?:\/(.*))?$/i);
    if (libSplit) {
      sitePath = libSplit[1];
      libraryName = 'Documents';
      if (!baseFolder && libSplit[3]) {
        baseFolder = libSplit[3].replace(/^\/+|\/+$/g, '');
      }
    }
  }

  // Normalize libraryName if user put "/Shared Documents/ComplianceOPS" or "Shared Documents/ComplianceOPS"
  if (libraryName) {
    try {
      libraryName = decodeURIComponent(libraryName);
    } catch {
      // keep raw
    }
    const cleanLib = libraryName.replace(/^\/+|\/+$/g, '');
    const nestedLibMatch = cleanLib.match(/^(shared documents|documents)(?:\/(.*))?$/i);
    if (nestedLibMatch) {
      libraryName = 'Documents';
      if (!baseFolder && nestedLibMatch[2]) {
        baseFolder = nestedLibMatch[2].replace(/^\/+|\/+$/g, '');
      }
    } else {
      libraryName = cleanLib || 'Documents';
    }
  }

  if (baseFolder) {
    baseFolder = baseFolder.replace(/^\/+|\/+$/g, '');
  }

  if (rawSiteId) {
    return {
      siteId: rawSiteId,
      siteHost: rawHost || null,
      sitePath: sitePath || null,
      libraryName,
      baseFolder: baseFolder || null,
      urlValidationError: null,
    };
  }

  return {
    siteId: null,
    siteHost: siteHost || null,
    sitePath: sitePath || null,
    libraryName,
    baseFolder: baseFolder || null,
    urlValidationError: null,
  };
}

export interface SharePointConfigStatus {
  configured: boolean;
  hasGraphCredentials: boolean;
  siteHost: string | null;
  sitePath: string | null;
  siteIdConfigured: boolean;
  libraryName: string;
  baseFolder: string | null;
  urlValidationError: string | null;
  missingRequirements: string[];
}

export function getSharePointConfigStatus(): SharePointConfigStatus {
  const entra = getEntraSyncConfigStatus();
  const target = normalizeSharePointSiteTarget();
  const missingRequirements: string[] = [];

  if (!entra.configured) {
    missingRequirements.push(
      entra.missingKeys.length > 0
        ? `Entra Graph credentials missing: ${entra.missingKeys.join(', ')}`
        : 'Entra Graph Tenant/Client ID must be valid GUIDs'
    );
  }
  if (!target.siteId && (!target.siteHost || !target.sitePath)) {
    missingRequirements.push('Set SHAREPOINT_SITE_HOSTNAME and SHAREPOINT_SITE_PATH (or SHAREPOINT_SITE_ID) in AI Studio Secrets');
  }
  if (target.urlValidationError) {
    missingRequirements.push(target.urlValidationError);
  }

  return {
    configured: missingRequirements.length === 0,
    hasGraphCredentials: entra.configured,
    siteHost: target.siteHost,
    sitePath: target.sitePath,
    siteIdConfigured: Boolean(target.siteId),
    libraryName: target.baseFolder ? `${target.libraryName} / ${target.baseFolder}` : target.libraryName,
    baseFolder: target.baseFolder,
    urlValidationError: target.urlValidationError,
    missingRequirements,
  };
}

export interface SharePointHealthReport {
  ok: boolean;
  tokenOk: boolean;
  siteOk: boolean;
  driveOk: boolean;
  tokenRoles: string[];
  hasSitesSelectedOrAll: boolean;
  siteName?: string;
  siteWebUrl?: string;
  resolvedSiteId?: string;
  driveName?: string;
  rootItemCount?: number;
  config: SharePointConfigStatus;
  error?: string;
  checkedAtUtc: string;
}

export async function probeSharePointConnectivity(): Promise<SharePointHealthReport> {
  const checkedAtUtc = new Date().toISOString();
  const config = getSharePointConfigStatus();
  const target = normalizeSharePointSiteTarget();

  if (!config.hasGraphCredentials) {
    return {
      ok: false,
      tokenOk: false,
      siteOk: false,
      driveOk: false,
      tokenRoles: [],
      hasSitesSelectedOrAll: false,
      config,
      error: 'Entra ID Graph credentials are missing or invalid.',
      checkedAtUtc,
    };
  }

  let accessToken = '';
  let tokenRoles: string[] = [];
  let hasSitesSelectedOrAll = false;
  try {
    const tok = await acquireGraphToken();
    accessToken = tok.accessToken;
    tokenRoles = tok.claims.roles;
    const lowerRoles = new Set(tokenRoles.map((r) => r.toLowerCase()));
    hasSitesSelectedOrAll =
      lowerRoles.has('sites.selected') ||
      lowerRoles.has('sites.read.all') ||
      lowerRoles.has('sites.readwrite.all') ||
      lowerRoles.has('sites.fullcontrol.all');
  } catch (err) {
    return {
      ok: false,
      tokenOk: false,
      siteOk: false,
      driveOk: false,
      tokenRoles: [],
      hasSitesSelectedOrAll: false,
      config,
      error: redactEntraSecrets((err as Error).message),
      checkedAtUtc,
    };
  }

  if (!target.siteId && (!target.siteHost || !target.sitePath)) {
    return {
      ok: false,
      tokenOk: true,
      siteOk: false,
      driveOk: false,
      tokenRoles,
      hasSitesSelectedOrAll,
      config,
      error: hasSitesSelectedOrAll
        ? 'Graph token acquired with SharePoint role! Add SHAREPOINT_SITE_HOSTNAME and SHAREPOINT_SITE_PATH (or SHAREPOINT_SITE_ID) in AI Studio Secrets to verify the site.'
        : 'Graph token acquired, but no Sites.Selected / Sites.* permission claim was found in token roles yet. Also add SHAREPOINT_SITE_HOSTNAME and SHAREPOINT_SITE_PATH in AI Studio Secrets.',
      checkedAtUtc,
    };
  }

  if (target.urlValidationError) {
    return {
      ok: false,
      tokenOk: true,
      siteOk: false,
      driveOk: false,
      tokenRoles,
      hasSitesSelectedOrAll,
      config,
      error: target.urlValidationError,
      checkedAtUtc,
    };
  }

  try {
    const siteEndpoint = target.siteId
      ? `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(target.siteId)}?$select=id,displayName,name,webUrl`
      : `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(target.siteHost!)}:${target.sitePath!}?$select=id,displayName,name,webUrl`;

    const siteJson = await graphGetJson(siteEndpoint, accessToken);
    const resolvedSiteId = typeof siteJson.id === 'string' ? siteJson.id : '';
    const siteName = typeof siteJson.displayName === 'string'
      ? siteJson.displayName
      : typeof siteJson.name === 'string'
        ? siteJson.name
        : undefined;
    const siteWebUrl = typeof siteJson.webUrl === 'string' ? siteJson.webUrl : undefined;

    if (!resolvedSiteId) {
      return {
        ok: false,
        tokenOk: true,
        siteOk: false,
        driveOk: false,
        tokenRoles,
        hasSitesSelectedOrAll,
        config,
        error: 'SharePoint site response did not include a site ID.',
        checkedAtUtc,
      };
    }

    const drivesJson = await graphGetJson(
      `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(resolvedSiteId)}/drives?$select=id,name,webUrl`,
      accessToken
    ).catch(() => ({ value: [] as unknown[] }));
    const drives = Array.isArray(drivesJson.value) ? (drivesJson.value as Array<Record<string, unknown>>) : [];
    const desiredLower = target.libraryName.toLowerCase();
    let matchedDrive: Record<string, unknown> | undefined =
      drives.find((d) => typeof d.name === 'string' && d.name.toLowerCase() === desiredLower) ??
      drives.find((d) => typeof d.name === 'string' && ['documents', 'shared documents'].includes(d.name.toLowerCase())) ??
      drives[0];

    let defaultDriveErr: string | undefined;
    if (!matchedDrive || typeof matchedDrive.id !== 'string') {
      try {
        const singleDrive = await graphGetJson(
          `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(resolvedSiteId)}/drive?$select=id,name,webUrl`,
          accessToken
        );
        if (singleDrive && typeof singleDrive.id === 'string') {
          matchedDrive = singleDrive;
        }
      } catch (err) {
        defaultDriveErr = redactEntraSecrets((err as Error).message, [accessToken]);
      }
    }

    if (!matchedDrive || typeof matchedDrive.id !== 'string') {
      return {
        ok: false,
        tokenOk: true,
        siteOk: true,
        driveOk: false,
        tokenRoles,
        hasSitesSelectedOrAll,
        siteName,
        siteWebUrl,
        resolvedSiteId,
        config,
        error: defaultDriveErr
          ? `Site resolved (${resolvedSiteId}), but default drive access failed: ${defaultDriveErr}. Verify the app has Write/Read permission granted on this specific site via Sites.Selected.`
          : `Site resolved (${resolvedSiteId}), but no accessible document library drive was returned (drives=${drives.length}). Confirm the app has been granted Write permission on https://houraniassociates.sharepoint.com/sites/HP-VOL.`,
        checkedAtUtc,
      };
    }

    const encodedBase = target.baseFolder
      ? target.baseFolder.split('/').map((seg) => encodeURIComponent(seg)).join('/')
      : '';
    const childrenUrl = encodedBase
      ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(matchedDrive.id)}/root:/${encodedBase}:/children?$top=10&$select=id,name`
      : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(matchedDrive.id)}/root/children?$top=10&$select=id,name`;
    let rootItemCount = 0;
    try {
      const childrenJson = await graphGetJson(childrenUrl, accessToken);
      rootItemCount = Array.isArray(childrenJson.value) ? childrenJson.value.length : 0;
    } catch (err) {
      const msg = redactEntraSecrets((err as Error).message, [accessToken]);
      return {
        ok: false,
        tokenOk: true,
        siteOk: true,
        driveOk: false,
        tokenRoles,
        hasSitesSelectedOrAll,
        siteName,
        siteWebUrl,
        resolvedSiteId,
        driveName: typeof matchedDrive.name === 'string' ? matchedDrive.name : target.libraryName,
        config,
        error: target.baseFolder
          ? `Drive '${String(matchedDrive.name ?? 'Documents')}' resolved, but folder '${target.baseFolder}' returned: ${msg}`
          : msg,
        checkedAtUtc,
      };
    }

    return {
      ok: true,
      tokenOk: true,
      siteOk: true,
      driveOk: true,
      tokenRoles,
      hasSitesSelectedOrAll,
      siteName,
      siteWebUrl,
      resolvedSiteId,
      driveName: typeof matchedDrive.name === 'string'
        ? target.baseFolder
          ? `${matchedDrive.name}/${target.baseFolder}`
          : matchedDrive.name
        : config.libraryName,
      rootItemCount,
      config,
      checkedAtUtc,
    };
  } catch (err) {
    return {
      ok: false,
      tokenOk: true,
      siteOk: false,
      driveOk: false,
      tokenRoles,
      hasSitesSelectedOrAll,
      config,
      error: redactEntraSecrets((err as Error).message, [accessToken]),
      checkedAtUtc,
    };
  }
}

export async function createOrGetSharePointFolder(params: {
  folderName: string;
}): Promise<{ ok: boolean; webUrl?: string; folderId?: string; driveName?: string; error?: string }> {
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, error: probe.error || 'SharePoint connector is not ready.' };
  }

  const safeFolder = params.folderName.replace(/[\\/:*?"<>|#%]/g, '_').trim().slice(0, 100);
  if (!safeFolder) return { ok: false, error: 'Folder name is empty.' };

  const { accessToken } = await acquireGraphToken();
  const drivesJson = await graphGetJson(
    `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probe.resolvedSiteId)}/drives?$select=id,name`,
    accessToken
  ).catch(() => ({ value: [] as unknown[] }));
  const drives = Array.isArray(drivesJson.value) ? (drivesJson.value as Array<Record<string, unknown>>) : [];
  const target = normalizeSharePointSiteTarget();
  const driveMatchName = (probe.driveName ?? '').split('/')[0];
  let drive: Record<string, unknown> | undefined = drives.find((d) => d.name === driveMatchName) ?? drives[0];
  if (!drive || typeof drive.id !== 'string') {
    drive = await graphGetJson(
      `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probe.resolvedSiteId)}/drive?$select=id,name`,
      accessToken
    ).catch(() => undefined);
  }
  if (!drive || typeof drive.id !== 'string') {
    return { ok: false, error: 'Document library drive not found.' };
  }

  const encodedBase = target.baseFolder
    ? target.baseFolder.split('/').map((seg) => encodeURIComponent(seg)).join('/')
    : '';
  const parentChildrenUrl = encodedBase
    ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(drive.id)}/root:/${encodedBase}:/children`
    : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(drive.id)}/root/children`;
  const existingItemUrl = encodedBase
    ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(drive.id)}/root:/${encodedBase}/${encodeURIComponent(safeFolder)}?$select=id,webUrl`
    : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(drive.id)}/root:/${encodeURIComponent(safeFolder)}?$select=id,webUrl`;

  const createRes = await fetch(parentChildrenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      name: safeFolder,
      folder: {},
      '@microsoft.graph.conflictBehavior': 'fail',
    }),
    redirect: 'manual',
  });

  if (createRes.status === 409) {
    const existing = await graphGetJson(existingItemUrl, accessToken);
    return {
      ok: true,
      folderId: typeof existing.id === 'string' ? existing.id : undefined,
      webUrl: typeof existing.webUrl === 'string' ? existing.webUrl : undefined,
      driveName: probe.driveName,
    };
  }

  const body = (await createRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!createRes.ok) {
    const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
    return {
      ok: false,
      error: redactEntraSecrets(String(errObj.message ?? `HTTP ${createRes.status}`), [accessToken]),
    };
  }

  return {
    ok: true,
    folderId: typeof body.id === 'string' ? body.id : undefined,
    webUrl: typeof body.webUrl === 'string' ? body.webUrl : undefined,
    driveName: probe.driveName,
  };
}

export async function executeSharePointArchiveAdapter(params: {
  idempotencyKey: string;
  correlationId: string;
  referenceNumber: string;
  archivedArtifacts: string[];
  vendorAvailable: boolean;
}): Promise<AdapterReceipt> {
  const config = getSharePointConfigStatus();
  if (!config.configured || !params.vendorAvailable) {
    return runSharePointArchiveAdapter(params);
  }
  const now = new Date().toISOString();
  const folder = await createOrGetSharePointFolder({ folderName: params.referenceNumber });
  if (!folder.ok) {
    return {
      targetSystem: 'SharePoint',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: `Microsoft Graph SharePoint archive failed: ${folder.error}`,
      detail: 'Live SharePoint Graph folder provisioning failed; queued for retry.',
      timestampUtc: now,
    };
  }
  return {
    targetSystem: 'SharePoint',
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    ok: true,
    externalId: folder.webUrl ?? folder.folderId ?? params.referenceNumber,
    verificationReceipt: `SP-GRAPH-LIVE-${folder.folderId ?? params.referenceNumber}`,
    detail: `Live folder verified in ${folder.driveName ?? 'Documents'} (${params.archivedArtifacts.length} artifact(s) tracked: ${params.archivedArtifacts.join(', ')}).`,
    timestampUtc: now,
  };
}

export function formatNbiArchiveCode(seq: number): string {
  const safe = Math.max(1, Math.floor(Number.isFinite(seq) ? seq : 1));
  return `NBI-Arc ${String(safe).padStart(Math.max(3, String(safe).length), '0')}`;
}

function sanitizeSharePointSegment(raw: string, fallback: string, maxLen = 80): string {
  const cleaned = raw.replace(/[\\/:*?"<>|#%]/g, '_').replace(/\.+/g, (m) => (m.length > 1 ? '_' : m)).trim().slice(0, maxLen);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

/**
 * Builds the canonical NBI SharePoint folder path:
 *   /{nbi_archive_code}/{client_no}/KYC/{YYYY}/
 * or pre-G7 staging path:
 *   /{nbi_archive_code}/PENDING-{request_code}/KYC/{YYYY}/
 */
export function buildNbiSharePointFolderPath(params: {
  nbiArchiveCode: string;
  clientNo?: string | null;
  requestCode?: string | null;
  year?: number | null;
}): string {
  const arc = sanitizeSharePointSegment(params.nbiArchiveCode, 'NBI-Arc 001', 40);
  const rawClient = (params.clientNo ?? '').trim();
  const rawReq = (params.requestCode ?? '').trim();
  const clientSegment = rawClient
    ? sanitizeSharePointSegment(rawClient, 'UNKNOWN-CLIENT', 60)
    : `PENDING-${sanitizeSharePointSegment(rawReq || 'REQ', 'REQ', 60)}`;
  const yearNum =
    typeof params.year === 'number' && Number.isFinite(params.year) && params.year >= 2000 && params.year <= 2100
      ? Math.floor(params.year)
      : new Date().getUTCFullYear();
  return `/${arc}/${clientSegment}/KYC/${yearNum}/`;
}

/**
 * Constructs a safe SharePoint clickable folder URL when a live Graph webUrl is not yet returned.
 */
export function buildSharePointFolderWebUrl(folderPath: string): string | undefined {
  const target = normalizeSharePointSiteTarget();
  const normalized = `/${folderPath.replace(/^\/+|\/+$/g, '')}`;
  if (target.siteHost && target.sitePath) {
    const encodedBase = target.baseFolder
      ? `/${target.baseFolder.split('/').map((s) => encodeURIComponent(s)).join('/')}`
      : '';
    const encodedRel = normalized
      .split('/')
      .filter(Boolean)
      .map((s) => encodeURIComponent(s))
      .join('/');
    const libSeg = encodeURIComponent(target.libraryName === 'Documents' ? 'Shared Documents' : target.libraryName);
    const fullServerPath = `${target.sitePath}/${libSeg}${encodedBase}/${encodedRel}`;
    return `https://${target.siteHost}${target.sitePath}/${libSeg}/Forms/AllItems.aspx?id=${encodeURIComponent(decodeURIComponent(fullServerPath))}`;
  }
  return undefined;
}

async function resolveDefaultDriveAndToken(probeResolvedSiteId: string, preferredDriveName?: string) {
  const { accessToken } = await acquireGraphToken();
  const drivesJson = await graphGetJson(
    `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probeResolvedSiteId)}/drives?$select=id,name`,
    accessToken
  ).catch(() => ({ value: [] as unknown[] }));
  const drives = Array.isArray(drivesJson.value) ? (drivesJson.value as Array<Record<string, unknown>>) : [];
  const driveMatchName = (preferredDriveName ?? '').split('/')[0];
  let drive: Record<string, unknown> | undefined = drives.find((d) => d.name === driveMatchName) ?? drives[0];
  if (!drive || typeof drive.id !== 'string') {
    drive = await graphGetJson(
      `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probeResolvedSiteId)}/drive?$select=id,name`,
      accessToken
    ).catch(() => undefined);
  }
  return { accessToken, driveId: typeof drive?.id === 'string' ? drive.id : null };
}

/**
 * Ensures every nested segment of `folderPath` exists under the configured base folder.
 * Returns the leaf folder's Graph item ID and clickable webUrl.
 */
export async function ensureSharePointFolderPath(folderPath: string): Promise<{
  ok: boolean;
  folderId?: string;
  webUrl?: string;
  folderPath: string;
  drivePath?: string;
  error?: string;
}> {
  const normalized = `/${folderPath.replace(/^\/+|\/+$/g, '')}/`;
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return {
      ok: false,
      folderPath: normalized,
      webUrl: buildSharePointFolderWebUrl(normalized),
      error: 'SharePoint Online is not configured.',
    };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return {
      ok: false,
      folderPath: normalized,
      webUrl: buildSharePointFolderWebUrl(normalized),
      error: probe.error || 'SharePoint connector is not ready.',
    };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, folderPath: normalized, error: 'Document library drive not found.' };
  }

  const target = normalizeSharePointSiteTarget();
  const baseSegments = target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : [];
  const relSegments = normalized
    .split('/')
    .filter(Boolean)
    .map((s) => sanitizeSharePointSegment(s, '_', 100));

  const currentSegments = [...baseSegments];
  let lastId: string | undefined;
  let lastWebUrl: string | undefined;

  for (const seg of relSegments) {
    const parentEncoded = currentSegments.map((s) => encodeURIComponent(s)).join('/');
    const createUrl = parentEncoded
      ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${parentEncoded}:/children`
      : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root/children`;
    const nextSegments = [...currentSegments, seg];
    const nextEncoded = nextSegments.map((s) => encodeURIComponent(s)).join('/');
    const existingUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${nextEncoded}?$select=id,webUrl`;

    const createRes = await fetch(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        name: seg,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      }),
      redirect: 'manual',
    });

    if (createRes.status === 409) {
      const existing = await graphGetJson(existingUrl, accessToken);
      lastId = typeof existing.id === 'string' ? existing.id : lastId;
      lastWebUrl = typeof existing.webUrl === 'string' ? existing.webUrl : lastWebUrl;
    } else if (createRes.ok) {
      const body = (await createRes.json().catch(() => ({}))) as Record<string, unknown>;
      lastId = typeof body.id === 'string' ? body.id : lastId;
      lastWebUrl = typeof body.webUrl === 'string' ? body.webUrl : lastWebUrl;
    } else {
      const body = (await createRes.json().catch(() => ({}))) as Record<string, unknown>;
      const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
      return {
        ok: false,
        folderPath: normalized,
        error: redactEntraSecrets(String(errObj.message ?? `HTTP ${createRes.status}`), [accessToken]),
      };
    }
    currentSegments.push(seg);
  }

  return {
    ok: true,
    folderId: lastId,
    webUrl: lastWebUrl ?? buildSharePointFolderWebUrl(normalized),
    folderPath: normalized,
    drivePath: currentSegments.join('/'),
  };
}

/**
 * Reconciles a pre-G7 staged folder `/{nbi_archive_code}/PENDING-{request_code}/`
 * to `/{nbi_archive_code}/{client_no}/` via Microsoft Graph PATCH rename on G7 3E client creation.
 */
export async function reconcilePendingSharePointFolder(params: {
  nbiArchiveCode: string;
  requestCode: string;
  clientNo: string;
  year?: number;
}): Promise<{
  ok: boolean;
  moved: boolean;
  folderId?: string;
  folderPath: string;
  webUrl?: string;
  error?: string;
}> {
  const newPath = buildNbiSharePointFolderPath({
    nbiArchiveCode: params.nbiArchiveCode,
    clientNo: params.clientNo,
    year: params.year,
  });
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return {
      ok: true,
      moved: false,
      folderPath: newPath,
      webUrl: buildSharePointFolderWebUrl(newPath),
    };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return {
      ok: false,
      moved: false,
      folderPath: newPath,
      webUrl: buildSharePointFolderWebUrl(newPath),
      error: probe.error || 'SharePoint connector is not reachable.',
    };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, moved: false, folderPath: newPath, error: 'Document library drive not found.' };
  }

  const target = normalizeSharePointSiteTarget();
  const arc = sanitizeSharePointSegment(params.nbiArchiveCode, 'NBI-Arc 001', 40);
  const pendingSeg = `PENDING-${sanitizeSharePointSegment(params.requestCode, 'REQ', 60)}`;
  const clientSeg = sanitizeSharePointSegment(params.clientNo, 'CLIENT', 60);
  const baseSegments = target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : [];
  const oldRel = [...baseSegments, arc, pendingSeg].map((s) => encodeURIComponent(s)).join('/');
  const oldItemUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${oldRel}?$select=id,webUrl,name`;

  let pendingItem: Record<string, unknown> | null = null;
  try {
    pendingItem = await graphGetJson(oldItemUrl, accessToken);
  } catch {
    pendingItem = null;
  }

  if (!pendingItem || typeof pendingItem.id !== 'string') {
    const ensured = await ensureSharePointFolderPath(newPath);
    return {
      ok: ensured.ok,
      moved: false,
      folderId: ensured.folderId,
      folderPath: newPath,
      webUrl: ensured.webUrl ?? buildSharePointFolderWebUrl(newPath),
      error: ensured.error,
    };
  }

  const patchRes = await fetch(
    `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(pendingItem.id)}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ name: clientSeg }),
      redirect: 'manual',
    }
  );
  if (!patchRes.ok) {
    const body = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
    const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
    return {
      ok: false,
      moved: false,
      folderPath: newPath,
      error: redactEntraSecrets(String(errObj.message ?? `HTTP ${patchRes.status}`), [accessToken]),
    };
  }

  const ensured = await ensureSharePointFolderPath(newPath);
  return {
    ok: true,
    moved: true,
    folderId: ensured.folderId ?? (typeof pendingItem.id === 'string' ? pendingItem.id : undefined),
    folderPath: newPath,
    webUrl: ensured.webUrl ?? buildSharePointFolderWebUrl(newPath),
  };
}

export async function uploadFileToSharePointFolder(params: {
  referenceNumber: string;
  fileName: string;
  content: Buffer;
  subfolder?: string;
  folderPath?: string;
  nbiArchiveCode?: string;
  clientNo?: string | null;
  archiveYear?: number;
}): Promise<{
  ok: boolean;
  itemId?: string;
  folderPath?: string;
  webUrl?: string;
  drivePath?: string;
  error?: string;
}> {
  const computedFolderPath =
    params.folderPath
      ? `/${params.folderPath.replace(/^\/+|\/+$/g, '')}/`
      : params.nbiArchiveCode
        ? buildNbiSharePointFolderPath({
            nbiArchiveCode: params.nbiArchiveCode,
            clientNo: params.clientNo,
            requestCode: params.referenceNumber,
            year: params.archiveYear,
          })
        : undefined;

  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return {
      ok: false,
      folderPath: computedFolderPath,
      error: 'SharePoint Online is not configured.',
    };
  }
  if (params.content.length === 0 || params.content.length > 4 * 1024 * 1024) {
    return {
      ok: false,
      folderPath: computedFolderPath,
      error: 'SharePoint direct upload supports files up to 4 MB.',
    };
  }

  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return {
      ok: false,
      folderPath: computedFolderPath,
      error: probe.error || 'SharePoint connector is not reachable.',
    };
  }

  const safeFile = sanitizeSharePointSegment(params.fileName, 'document.bin', 120);
  if (!safeFile) return { ok: false, error: 'Invalid file name.' };

  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, folderPath: computedFolderPath, error: 'SharePoint document library drive not found.' };
  }

  const target = normalizeSharePointSiteTarget();
  const baseSegments = target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : [];
  let folderSegments: string[];

  if (computedFolderPath) {
    folderSegments = computedFolderPath
      .split('/')
      .filter(Boolean)
      .map((s) => sanitizeSharePointSegment(s, '_', 100));
    await ensureSharePointFolderPath(computedFolderPath).catch(() => undefined);
  } else {
    const safeRef = sanitizeSharePointSegment(params.referenceNumber, 'REQ', 80);
    const safeSub = sanitizeSharePointSegment(params.subfolder ?? 'KYC', 'KYC', 40);
    folderSegments = [safeRef, ...(safeSub ? [safeSub] : [])];
  }

  const segments = [...baseSegments, ...folderSegments, safeFile].filter(Boolean);
  const encodedPath = segments.map((s) => encodeURIComponent(s)).join('/');
  const putUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${encodedPath}:/content`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(putUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: new Uint8Array(params.content),
      redirect: 'manual',
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
      return {
        ok: false,
        folderPath: computedFolderPath,
        error: redactEntraSecrets(String(errObj.message ?? `HTTP ${res.status}`), [accessToken]),
      };
    }
    return {
      ok: true,
      itemId: typeof body.id === 'string' ? body.id : undefined,
      folderPath: computedFolderPath ?? `/${folderSegments.join('/')}/`,
      webUrl: typeof body.webUrl === 'string' ? body.webUrl : undefined,
      drivePath: segments.join('/'),
    };
  } catch (err) {
    return {
      ok: false,
      folderPath: computedFolderPath,
      error: redactEntraSecrets((err as Error).message, [accessToken]),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function downloadFileFromSharePointPath(
  drivePath: string,
  opts?: { maxBytes?: number }
): Promise<{ ok: boolean; buffer?: Buffer; contentType?: string; error?: string }> {
  const maxBytes = opts?.maxBytes && opts.maxBytes > 0 ? opts.maxBytes : 10 * 1024 * 1024;
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, error: 'SharePoint Online is not configured.' };
  }
  const cleanSegments = drivePath
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..');
  if (cleanSegments.length === 0) {
    return { ok: false, error: 'Invalid SharePoint path.' };
  }

  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, error: probe.error || 'SharePoint connector is not reachable.' };
  }

  const { accessToken } = await acquireGraphToken();
  const drivesJson = await graphGetJson(
    `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probe.resolvedSiteId)}/drives?$select=id,name`,
    accessToken
  ).catch(() => ({ value: [] as unknown[] }));
  const drives = Array.isArray(drivesJson.value) ? (drivesJson.value as Array<Record<string, unknown>>) : [];
  const driveMatchName = (probe.driveName ?? '').split('/')[0];
  let drive: Record<string, unknown> | undefined = drives.find((d) => d.name === driveMatchName) ?? drives[0];
  if (!drive || typeof drive.id !== 'string') {
    drive = await graphGetJson(
      `${GRAPH_ORIGIN}/v1.0/sites/${encodeURIComponent(probe.resolvedSiteId)}/drive?$select=id,name`,
      accessToken
    ).catch(() => undefined);
  }
  if (!drive || typeof drive.id !== 'string') {
    return { ok: false, error: 'SharePoint document library drive not found.' };
  }

  const encodedPath = cleanSegments.map((s) => encodeURIComponent(s)).join('/');
  const contentUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(drive.id)}/root:/${encodedPath}:/content`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(contentUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `SharePoint download returned HTTP ${res.status}.` };
    }
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return {
        ok: false,
        error: `File exceeds download size limit (${Math.round(maxBytes / (1024 * 1024))} MB).`,
      };
    }
    return {
      ok: true,
      buffer: Buffer.from(ab),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  } catch (err) {
    return { ok: false, error: redactEntraSecrets((err as Error).message, [accessToken]) };
  } finally {
    clearTimeout(timeout);
  }
}

export interface SharePointBrowseItem {
  id: string;
  name: string;
  isFolder: boolean;
  sizeBytes: number;
  webUrl?: string;
  lastModifiedDateTime?: string;
  mimeType?: string;
  folderPath: string;
}

async function fetchWithRetry(url: string, init: RequestInit, maxAttempts = 3): Promise<Response> {
  let attempt = 0;
  let lastRes: Response | null = null;
  while (attempt < maxAttempts) {
    attempt += 1;
    const res = await fetch(url, init);
    if (res.status !== 429 && res.status !== 503 && res.status !== 504) {
      return res;
    }
    lastRes = res;
    const retryAfter = Number(res.headers.get('retry-after') || '0');
    const delayMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 4000) : 400 * Math.pow(2, attempt - 1);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return lastRes!;
}

export interface SharePointPathOptions {
  /** When true, resolve paths directly from the document library root instead of prepending SHAREPOINT_BASE_FOLDER (e.g., ComplianceOPS). */
  fromDriveRoot?: boolean;
}

/**
 * Parses either a relative SharePoint folder path (e.g., "Proposal Templates & Toolkit/Precedent Proposals")
 * or a full SharePoint AllItems.aspx / folder URL into a clean drive-root-relative path.
 */
export function parseSharePointFolderInput(raw: string): string {
  let text = String(raw ?? '').trim();
  if (!text) return '';

  // Handle full SharePoint URLs (including /:f:/r/.../Forms/AllItems.aspx?id=...)
  if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      const idParam = parsed.searchParams.get('id');
      if (idParam) {
        text = idParam;
      } else {
        text = parsed.pathname;
      }
    } catch {
      // fall through and sanitize raw text
    }
  }

  // Safely decode any URL-encoded sequences (possibly double-encoded)
  for (let i = 0; i < 2; i++) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded === text) break;
      text = decoded;
    } catch {
      break;
    }
  }

  text = text.replace(/\\/g, '/').trim();
  // Strip SharePoint sharing prefix /:f:/r or /:u:/r if present
  text = text.replace(/^\/:[a-z]:\/[a-z](?=\/)/i, '');
  // Strip /sites/<site>/Shared Documents/ or /sites/<site>/Documents/ or /teams/<site>/Shared Documents/
  const siteLibMatch = text.match(/^\/?(?:sites|teams)\/[^/]+\/(?:shared documents|documents)(?:\/(.*))?$/i);
  if (siteLibMatch) {
    text = siteLibMatch[1] ?? '';
  } else {
    text = text.replace(/^\/?(?:shared documents|documents)(?:\/|$)/i, '');
  }

  // Strip Forms/AllItems.aspx if user pasted a library root link without ?id=
  text = text.replace(/\/?forms\/allitems\.aspx.*$/i, '');

  const cleanSegs = text
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => sanitizeSharePointSegment(s, '', 120))
    .filter(Boolean);

  return cleanSegs.join('/');
}

export async function listSharePointFolderChildren(
  folderPath?: string,
  opts?: SharePointPathOptions
): Promise<{
  ok: boolean;
  folderPath: string;
  drivePath?: string;
  items: SharePointBrowseItem[];
  error?: string;
}> {
  const cleanRel = parseSharePointFolderInput(folderPath ?? '');
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, folderPath: cleanRel ? `/${cleanRel}` : '/', items: [], error: 'SharePoint Online is not configured.' };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, folderPath: cleanRel ? `/${cleanRel}` : '/', items: [], error: probe.error || 'SharePoint connector is not ready.' };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, folderPath: cleanRel ? `/${cleanRel}` : '/', items: [], error: 'SharePoint document library drive not found.' };
  }
  const target = normalizeSharePointSiteTarget();
  const segments = [
    ...(!opts?.fromDriveRoot && target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : []),
    ...cleanRel.split('/').filter(Boolean),
  ];
  const drivePath = segments.join('/');
  const encoded = segments.map((s) => encodeURIComponent(s)).join('/');
  const url = encoded
    ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${encoded}:/children?$top=200&$select=id,name,size,webUrl,lastModifiedDateTime,folder,file`
    : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root/children?$top=200&$select=id,name,size,webUrl,lastModifiedDateTime,folder,file`;

  try {
    const json = await graphGetJson(url, accessToken);
    const rawItems = Array.isArray(json.value) ? (json.value as Array<Record<string, unknown>>) : [];
    const items: SharePointBrowseItem[] = rawItems.map((it) => {
      const name = String(it.name ?? '');
      const fileObj = it.file && typeof it.file === 'object' ? (it.file as Record<string, unknown>) : null;
      return {
        id: String(it.id ?? ''),
        name,
        isFolder: Boolean(it.folder),
        sizeBytes: Number(it.size ?? 0),
        webUrl: typeof it.webUrl === 'string' ? it.webUrl : undefined,
        lastModifiedDateTime: typeof it.lastModifiedDateTime === 'string' ? it.lastModifiedDateTime : undefined,
        mimeType: fileObj && typeof fileObj.mimeType === 'string' ? fileObj.mimeType : undefined,
        folderPath: cleanRel ? `/${cleanRel}/${name}` : `/${name}`,
      };
    });
    return { ok: true, folderPath: cleanRel ? `/${cleanRel}` : '/', drivePath, items };
  } catch (err) {
    return {
      ok: false,
      folderPath: cleanRel ? `/${cleanRel}` : '/',
      drivePath,
      items: [],
      error: `${redactEntraSecrets((err as Error).message, [accessToken])} (path: /Shared Documents/${drivePath})`,
    };
  }
}

export async function searchSharePointFiles(
  query: string,
  folderPath?: string,
  opts?: SharePointPathOptions
): Promise<{
  ok: boolean;
  drivePath?: string;
  items: SharePointBrowseItem[];
  error?: string;
}> {
  const safeQ = String(query ?? '').replace(/['"\\]/g, ' ').trim().slice(0, 120);
  if (!safeQ) return { ok: true, items: [] };
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, items: [], error: 'SharePoint Online is not configured.' };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, items: [], error: probe.error || 'SharePoint connector is not ready.' };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, items: [], error: 'SharePoint document library drive not found.' };
  }
  const target = normalizeSharePointSiteTarget();
  const cleanRel = parseSharePointFolderInput(folderPath ?? '');
  const segments = [
    ...(!opts?.fromDriveRoot && target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : []),
    ...cleanRel.split('/').filter(Boolean),
  ];
  const drivePath = segments.join('/');
  const encoded = segments.map((s) => encodeURIComponent(s)).join('/');
  const qEsc = encodeURIComponent(safeQ);
  const url = encoded
    ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${encoded}:/search(q='${qEsc}')?$top=30&$select=id,name,size,webUrl,lastModifiedDateTime,folder,file,parentReference`
    : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root/search(q='${qEsc}')?$top=30&$select=id,name,size,webUrl,lastModifiedDateTime,folder,file,parentReference`;

  try {
    const json = await graphGetJson(url, accessToken);
    const rawItems = Array.isArray(json.value) ? (json.value as Array<Record<string, unknown>>) : [];
    const items: SharePointBrowseItem[] = rawItems.map((it) => {
      const parent = it.parentReference && typeof it.parentReference === 'object'
        ? (it.parentReference as Record<string, unknown>)
        : {};
      const name = String(it.name ?? '');
      const fileObj = it.file && typeof it.file === 'object' ? (it.file as Record<string, unknown>) : null;
      return {
        id: String(it.id ?? ''),
        name,
        isFolder: Boolean(it.folder),
        sizeBytes: Number(it.size ?? 0),
        webUrl: typeof it.webUrl === 'string' ? it.webUrl : undefined,
        lastModifiedDateTime: typeof it.lastModifiedDateTime === 'string' ? it.lastModifiedDateTime : undefined,
        mimeType: fileObj && typeof fileObj.mimeType === 'string' ? fileObj.mimeType : undefined,
        folderPath: typeof parent.path === 'string' ? `${parent.path}/${name}` : `/${name}`,
      };
    });
    return { ok: true, drivePath, items };
  } catch (err) {
    return {
      ok: false,
      drivePath,
      items: [],
      error: `${redactEntraSecrets((err as Error).message, [accessToken])} (path: /Shared Documents/${drivePath})`,
    };
  }
}

export async function ensureDriveRootFolderPath(folderPath: string): Promise<{
  ok: boolean;
  folderId?: string;
  webUrl?: string;
  folderPath: string;
  drivePath?: string;
  error?: string;
}> {
  const cleanRel = parseSharePointFolderInput(folderPath);
  const normalized = cleanRel ? `/${cleanRel}/` : '/';
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, folderPath: normalized, error: 'SharePoint Online is not configured.' };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, folderPath: normalized, error: probe.error || 'SharePoint connector is not ready.' };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, folderPath: normalized, error: 'Document library drive not found.' };
  }
  const relSegments = cleanRel.split('/').filter(Boolean);
  const currentSegments: string[] = [];
  let lastId: string | undefined;
  let lastWebUrl: string | undefined;

  for (const seg of relSegments) {
    const parentEncoded = currentSegments.map((s) => encodeURIComponent(s)).join('/');
    const createUrl = parentEncoded
      ? `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${parentEncoded}:/children`
      : `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root/children`;
    const nextSegments = [...currentSegments, seg];
    const nextEncoded = nextSegments.map((s) => encodeURIComponent(s)).join('/');
    const existingUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${nextEncoded}?$select=id,webUrl`;

    const createRes = await fetch(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        name: seg,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      }),
      redirect: 'manual',
    });

    if (createRes.status === 409) {
      const existing = await graphGetJson(existingUrl, accessToken);
      lastId = typeof existing.id === 'string' ? existing.id : lastId;
      lastWebUrl = typeof existing.webUrl === 'string' ? existing.webUrl : lastWebUrl;
    } else if (createRes.ok) {
      const body = (await createRes.json().catch(() => ({}))) as Record<string, unknown>;
      lastId = typeof body.id === 'string' ? body.id : lastId;
      lastWebUrl = typeof body.webUrl === 'string' ? body.webUrl : lastWebUrl;
    } else {
      const body = (await createRes.json().catch(() => ({}))) as Record<string, unknown>;
      const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
      return {
        ok: false,
        folderPath: normalized,
        error: redactEntraSecrets(String(errObj.message ?? `HTTP ${createRes.status}`), [accessToken]),
      };
    }
    currentSegments.push(seg);
  }

  return {
    ok: true,
    folderId: lastId,
    webUrl: lastWebUrl,
    folderPath: normalized,
    drivePath: currentSegments.join('/'),
  };
}

export async function uploadProposalFileToSharePoint(params: {
  folderPath: string;
  fileName: string;
  content: Buffer;
  contentType?: string;
  fromDriveRoot?: boolean;
}): Promise<{
  ok: boolean;
  itemId?: string;
  webUrl?: string;
  folderPath: string;
  error?: string;
}> {
  const cleanRelStr = parseSharePointFolderInput(params.folderPath);
  const cleanRel = `/${cleanRelStr}/`;
  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, folderPath: cleanRel, error: 'SharePoint Online is not configured.' };
  }
  if (params.content.length === 0 || params.content.length > 50 * 1024 * 1024) {
    return { ok: false, folderPath: cleanRel, error: 'Proposal upload size must be between 1 byte and 50 MB.' };
  }

  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, folderPath: cleanRel, error: probe.error || 'SharePoint connector is not reachable.' };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, folderPath: cleanRel, error: 'SharePoint document library drive not found.' };
  }

  const ensured = params.fromDriveRoot
    ? await ensureDriveRootFolderPath(cleanRelStr)
    : await ensureSharePointFolderPath(cleanRel);
  if (!ensured.ok) {
    return { ok: false, folderPath: cleanRel, error: ensured.error || 'Could not ensure SharePoint folder.' };
  }

  const target = normalizeSharePointSiteTarget();
  const baseSegments = !params.fromDriveRoot && target.baseFolder ? target.baseFolder.split('/').filter(Boolean) : [];
  const relSegments = cleanRelStr.split('/').filter(Boolean);
  const safeFile = sanitizeSharePointSegment(params.fileName, 'proposal.pptx', 120);
  const fullEncoded = [...baseSegments, ...relSegments, safeFile].map((s) => encodeURIComponent(s)).join('/');

  try {
    const sessionUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/root:/${fullEncoded}:/createUploadSession`;
    const sessionRes = await fetchWithRetry(sessionUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        item: {
          '@microsoft.graph.conflictBehavior': 'rename',
          name: safeFile,
        },
      }),
    });
    const sessionBody = (await sessionRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!sessionRes.ok || typeof sessionBody.uploadUrl !== 'string') {
      const errObj = sessionBody.error && typeof sessionBody.error === 'object'
        ? (sessionBody.error as Record<string, unknown>)
        : {};
      return {
        ok: false,
        folderPath: cleanRel,
        error: redactEntraSecrets(String(errObj.message ?? `Upload session HTTP ${sessionRes.status}`), [accessToken]),
      };
    }

    const uploadUrl = sessionBody.uploadUrl;
    const chunkSize = 5 * 1024 * 1024;
    const total = params.content.length;
    let offset = 0;
    let finalBody: Record<string, unknown> = {};

    while (offset < total) {
      const end = Math.min(offset + chunkSize, total);
      const chunk = params.content.subarray(offset, end);
      const putRes = await fetchWithRetry(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${offset}-${end - 1}/${total}`,
          'Content-Type': params.contentType || 'application/octet-stream',
        },
        body: new Uint8Array(chunk),
      });
      finalBody = (await putRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (!putRes.ok && putRes.status !== 202) {
        return {
          ok: false,
          folderPath: cleanRel,
          error: redactEntraSecrets(`Chunk upload HTTP ${putRes.status}`, [accessToken]),
        };
      }
      offset = end;
    }

    return {
      ok: true,
      itemId: typeof finalBody.id === 'string' ? finalBody.id : undefined,
      webUrl: typeof finalBody.webUrl === 'string' ? finalBody.webUrl : ensured.webUrl,
      folderPath: cleanRel,
    };
  } catch (err) {
    return {
      ok: false,
      folderPath: cleanRel,
      error: redactEntraSecrets((err as Error).message, [accessToken]),
    };
  }
}

export async function deleteSharePointDriveItemById(
  itemId: string
): Promise<{ ok: boolean; alreadyMissing?: boolean; error?: string }> {
  const cleanId = String(itemId || '').trim();
  if (!cleanId) return { ok: true, alreadyMissing: true };

  const config = getSharePointConfigStatus();
  if (!config.configured) {
    return { ok: false, error: 'SharePoint Online is not configured.' };
  }
  const probe = await probeSharePointConnectivity();
  if (!probe.ok || !probe.resolvedSiteId) {
    return { ok: false, error: probe.error || 'SharePoint connector is not reachable.' };
  }
  const { accessToken, driveId } = await resolveDefaultDriveAndToken(probe.resolvedSiteId, probe.driveName);
  if (!driveId) {
    return { ok: false, error: 'SharePoint document library drive not found.' };
  }

  const delUrl = `${GRAPH_ORIGIN}/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(cleanId)}`;
  try {
    const res = await fetchWithRetry(delUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
    });
    if (res.status === 204 || res.status === 200) {
      return { ok: true };
    }
    if (res.status === 404) {
      return { ok: true, alreadyMissing: true };
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const errObj = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
    return {
      ok: false,
      error: redactEntraSecrets(String(errObj.message ?? `HTTP ${res.status}`), [accessToken]),
    };
  } catch (err) {
    return {
      ok: false,
      error: redactEntraSecrets((err as Error).message, [accessToken]),
    };
  }
}
