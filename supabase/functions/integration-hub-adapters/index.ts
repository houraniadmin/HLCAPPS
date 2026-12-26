// Supabase Edge Function contracts: integration-hub-adapters
// Covers iManage (Ethical Wall First), SharePoint (Microsoft Graph Sites.Selected),
// and Elite 3E (Idempotent Client/Matter Creation preventing duplicates on retry).

export interface AdapterReceipt {
  targetSystem: 'iManage' | 'SharePoint' | 'Elite 3E';
  idempotencyKey: string;
  correlationId: string;
  ok: boolean;
  deduplicated?: boolean;
  externalId?: string;
  verificationReceipt?: string;
  error?: string;
  detail: string;
  timestampUtc: string;
}

export function runIManageProvisionAdapter(params: {
  idempotencyKey: string;
  correlationId: string;
  referenceNumber: string;
  wallRequired: boolean;
  excludedUserIds: string[];
  memberUserIds: string[];
  vendorAvailable: boolean;
}): AdapterReceipt {
  const now = new Date().toISOString();
  if (!params.vendorAvailable) {
    return {
      targetSystem: 'iManage',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: 'iManage Work API unavailable — Ethical Wall barrier cannot be verified; workspace access blocked.',
      detail: 'Fail-closed: workspace provisioning held until wall barrier receipt succeeds.',
      timestampUtc: now,
    };
  }
  const suffix = params.referenceNumber.replace(/\D/g, '').slice(-4) || '1001';
  const workspaceId = `IMG-WS-2026-${suffix}`;
  const receipt = params.wallRequired
    ? `IMG-WALL-VERIFIED-${suffix}-${params.excludedUserIds.length}EXCL`
    : `IMG-OPEN-ACL-${suffix}`;
  return {
    targetSystem: 'iManage',
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    ok: true,
    externalId: workspaceId,
    verificationReceipt: receipt,
    detail: params.wallRequired
      ? `Ethical Wall barrier applied BEFORE workspace unlock (${params.excludedUserIds.length} excluded, ${params.memberUserIds.length} included). Receipt: ${receipt}`
      : `Standard workspace provisioned (${workspaceId}).`,
    timestampUtc: now,
  };
}

export function runSharePointArchiveAdapter(params: {
  idempotencyKey: string;
  correlationId: string;
  referenceNumber: string;
  archivedArtifacts: string[];
  vendorAvailable: boolean;
}): AdapterReceipt {
  const now = new Date().toISOString();
  if (!params.vendorAvailable) {
    return {
      targetSystem: 'SharePoint',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: 'Microsoft Graph (Sites.Selected) unavailable — compliance pack archiving queued for retry.',
      detail: 'Least-privilege Sites.Selected token check failed during outage simulation.',
      timestampUtc: now,
    };
  }
  const safeRef = params.referenceNumber.replace(/[^A-Za-z0-9-]/g, '_');
  const folderUrl = `https://houranipartners.sharepoint.com/sites/NBI-Compliance-Vault/Shared%20Documents/${safeRef}`;
  return {
    targetSystem: 'SharePoint',
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    ok: true,
    externalId: folderUrl,
    verificationReceipt: `SP-GRAPH-SITES-SELECTED-${safeRef}`,
    detail: `Archived ${params.archivedArtifacts.length} artifact(s) (${params.archivedArtifacts.join(', ')}) via Sites.Selected scope.`,
    timestampUtc: now,
  };
}

export function runElite3EMatterOpenAdapter(params: {
  idempotencyKey: string;
  correlationId: string;
  referenceNumber: string;
  existingReceipt?: { externalId: string; verificationReceipt: string };
  vendorAvailable: boolean;
  threeEClientNumber?: string;
}): AdapterReceipt {
  const now = new Date().toISOString();
  if (params.existingReceipt) {
    return {
      targetSystem: 'Elite 3E',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: true,
      deduplicated: true,
      externalId: params.existingReceipt.externalId,
      verificationReceipt: params.existingReceipt.verificationReceipt,
      detail: `Idempotent hit: reused existing Elite 3E record ${params.existingReceipt.externalId} (zero duplicate created).`,
      timestampUtc: now,
    };
  }
  if (!params.vendorAvailable) {
    return {
      targetSystem: 'Elite 3E',
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      ok: false,
      error: 'Elite 3E Cloud Stage unavailable — matter opening queued for dead-letter retry.',
      detail: 'Fail-closed: no matter number assigned until 3E confirms creation.',
      timestampUtc: now,
    };
  }
  const digits = params.referenceNumber.replace(/\D/g, '').slice(-4) || '9001';
  const clientNo = params.threeEClientNumber || `3E-CL-${digits}`;
  const matterNo = `3E-2026-${digits}`;
  const receipt = `3E-SYNC-OK-${digits}`;
  return {
    targetSystem: 'Elite 3E',
    idempotencyKey: params.idempotencyKey,
    correlationId: params.correlationId,
    ok: true,
    deduplicated: false,
    externalId: matterNo,
    verificationReceipt: receipt,
    detail: `Created Client ${clientNo} & Matter ${matterNo} with validated billing setup.`,
    timestampUtc: now,
  };
}
