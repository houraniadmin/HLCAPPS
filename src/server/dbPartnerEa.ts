import crypto from 'crypto';
import type { Pool } from 'pg';
import type {
  DocumentRenewalRequest,
  DocumentRenewalStatus,
  EaTaskScope,
  KycDocType,
  PartnerEaMapping,
  PartyRecord,
} from '../types/domain.ts';
import {
  buildNbiSharePointFolderPath,
  buildSharePointFolderWebUrl,
  formatNbiArchiveCode,
} from './sharePointGraphAdapter.ts';

let memoryNbiSeq = 0;

/**
 * Keeps the in-memory sequence counter at least as high as any already-assigned NBI-Arc code.
 */
export function syncMemoryNbiSeqFromParties(parties: PartyRecord[]): void {
  for (const p of parties) {
    const m = /^NBI-Arc\s+(\d+)$/i.exec((p.nbiArchiveCode ?? '').trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > memoryNbiSeq) memoryNbiSeq = n;
    }
  }
}

/**
 * Idempotently assigns a unique immutable NBI-Arc code (`NBI-Arc 001`, `NBI-Arc 002`, ...)
 * to a client/party record. Retries never allocate a duplicate sequence number.
 */
export async function assignNbiArchiveCodeIdempotent(
  party: PartyRecord,
  pool: Pool | null,
  allParties: PartyRecord[]
): Promise<string> {
  if (party.nbiArchiveCode && party.nbiArchiveCode.trim()) {
    return party.nbiArchiveCode;
  }

  if (pool) {
    try {
      const res = await pool.query<{ code: string }>(
        `SELECT public.fn_assign_nbi_archive_code($1) AS code`,
        [party.id]
      );
      const code = res.rows[0]?.code;
      if (code && code.trim()) {
        party.nbiArchiveCode = code.trim();
        syncMemoryNbiSeqFromParties([party]);
        return party.nbiArchiveCode;
      }
    } catch (err) {
      console.warn('assignNbiArchiveCodeIdempotent DB fallback:', (err as Error).message);
    }
  }

  syncMemoryNbiSeqFromParties(allParties);
  memoryNbiSeq += 1;
  const code = formatNbiArchiveCode(memoryNbiSeq);
  party.nbiArchiveCode = code;
  return code;
}

export function resolvePartyClientFolderMeta(params: {
  party?: PartyRecord | null;
  clientNo?: string | null;
  requestCode?: string | null;
  year?: number | null;
}): {
  nbiArchiveCode: string;
  folderPath: string;
  sharepointUrl?: string;
} {
  const arc = params.party?.nbiArchiveCode?.trim() || 'NBI-Arc 001';
  const clientNo = params.clientNo?.trim() || params.party?.threeEPartyId?.trim() || null;
  const folderPath = buildNbiSharePointFolderPath({
    nbiArchiveCode: arc,
    clientNo,
    requestCode: params.requestCode,
    year: params.year,
  });
  return {
    nbiArchiveCode: arc,
    folderPath,
    sharepointUrl: buildSharePointFolderWebUrl(folderPath),
  };
}

export function mapPartnerEaRow(r: Record<string, unknown>): PartnerEaMapping {
  return {
    id: String(r.id),
    partnerUserId: r.partner_user_id ? String(r.partner_user_id) : null,
    elite3ePartnerId: r.elite3e_partner_id ? String(r.elite3e_partner_id) : null,
    eaUserId: String(r.ea_user_id),
    isPrimary: Boolean(r.is_primary),
    taskScopes: Array.isArray(r.task_scopes)
      ? (r.task_scopes.map((x) => String(x)) as EaTaskScope[])
      : [],
    status: String(r.status) === 'inactive' ? 'inactive' : 'active',
    deactivationReason: r.deactivation_reason ? String(r.deactivation_reason) : null,
    effectiveFrom:
      r.effective_from instanceof Date
        ? r.effective_from.toISOString()
        : String(r.effective_from ?? new Date().toISOString()),
    effectiveTo: r.effective_to
      ? r.effective_to instanceof Date
        ? r.effective_to.toISOString()
        : String(r.effective_to)
      : null,
    createdBy: String(r.created_by ?? 'system'),
    updatedBy: String(r.updated_by ?? 'system'),
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : String(r.created_at ?? new Date().toISOString()),
    updatedAt:
      r.updated_at instanceof Date
        ? r.updated_at.toISOString()
        : r.updated_at
          ? String(r.updated_at)
          : undefined,
  };
}

export async function loadPartnerEaMappingsDb(pool: Pool): Promise<PartnerEaMapping[]> {
  const res = await pool.query(`SELECT * FROM public.partner_ea_mappings ORDER BY created_at ASC`);
  return (res.rows as Array<Record<string, unknown>>).map(mapPartnerEaRow);
}

export async function upsertPartnerEaMappingDb(pool: Pool, m: PartnerEaMapping): Promise<void> {
  if (m.status === 'active' && m.isPrimary) {
    // Demote any existing active primary EA for this partner (linked user OR unlinked 3E partner) so unique partial index stays satisfied
    if (m.partnerUserId) {
      await pool.query(
        `UPDATE public.partner_ea_mappings
            SET is_primary = FALSE,
                updated_by = $3,
                updated_at = timezone('utc', now())
          WHERE partner_user_id = $1
            AND id <> $2
            AND status = 'active'
            AND is_primary = TRUE`,
        [m.partnerUserId, m.id, m.updatedBy]
      );
    } else if (m.elite3ePartnerId) {
      await pool.query(
        `UPDATE public.partner_ea_mappings
            SET is_primary = FALSE,
                updated_by = $3,
                updated_at = timezone('utc', now())
          WHERE elite3e_partner_id = $1
            AND partner_user_id IS NULL
            AND id <> $2
            AND status = 'active'
            AND is_primary = TRUE`,
        [m.elite3ePartnerId, m.id, m.updatedBy]
      );
    }
  }
  await pool.query(
    `INSERT INTO public.partner_ea_mappings (
       id, partner_user_id, elite3e_partner_id, ea_user_id, is_primary, task_scopes, status,
       deactivation_reason, effective_from, effective_to, created_by, updated_by, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6::text[],$7,$8,$9,$10,$11,$12,$13, timezone('utc', now()))
     ON CONFLICT (id) DO UPDATE SET
       partner_user_id = EXCLUDED.partner_user_id,
       elite3e_partner_id = EXCLUDED.elite3e_partner_id,
       is_primary = EXCLUDED.is_primary,
       task_scopes = EXCLUDED.task_scopes,
       status = EXCLUDED.status,
       deactivation_reason = EXCLUDED.deactivation_reason,
       effective_to = EXCLUDED.effective_to,
       updated_by = EXCLUDED.updated_by,
       updated_at = timezone('utc', now())`,
    [
      m.id,
      m.partnerUserId ?? null,
      m.elite3ePartnerId ?? null,
      m.eaUserId,
      m.isPrimary,
      m.taskScopes,
      m.status,
      m.deactivationReason ?? null,
      m.effectiveFrom,
      m.effectiveTo ?? null,
      m.createdBy,
      m.updatedBy,
      m.createdAt,
    ]
  );
}

export function mapDocumentRenewalRow(r: Record<string, unknown>): DocumentRenewalRequest {
  return {
    id: String(r.id),
    requestId: String(r.request_id),
    partyId: r.party_id ? String(r.party_id) : undefined,
    clientName: String(r.client_name ?? ''),
    matterNumber: r.matter_number ? String(r.matter_number) : undefined,
    responsiblePartnerId: String(r.responsible_partner_id),
    assignedEaId: r.assigned_ea_id ? String(r.assigned_ea_id) : undefined,
    uploadedByEaId: r.uploaded_by_ea_id ? String(r.uploaded_by_ea_id) : undefined,
    sourceDocId: r.source_doc_id ? String(r.source_doc_id) : undefined,
    docType: String(r.doc_type ?? 'other') as KycDocType,
    documentName: String(r.document_name ?? ''),
    expiryDate: r.expiry_date ? String(r.expiry_date) : undefined,
    dueDate: String(r.due_date ?? ''),
    archiveYear: Number(r.archive_year ?? new Date().getUTCFullYear()),
    nbiArchiveCode: r.nbi_archive_code ? String(r.nbi_archive_code) : undefined,
    sharepointFolderPath: r.sharepoint_folder_path ? String(r.sharepoint_folder_path) : undefined,
    sharepointItemId: r.sharepoint_item_id ? String(r.sharepoint_item_id) : undefined,
    sharepointUrl: r.sharepoint_url ? String(r.sharepoint_url) : undefined,
    status: String(r.status ?? 'pending') as DocumentRenewalStatus,
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : undefined,
    notes: r.notes ? String(r.notes) : undefined,
    createdBy: String(r.created_by ?? 'system'),
    createdAt:
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? new Date().toISOString()),
    updatedAt:
      r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at ?? new Date().toISOString()),
  };
}

export async function loadDocumentRenewalRequestsDb(pool: Pool): Promise<DocumentRenewalRequest[]> {
  const res = await pool.query(`SELECT * FROM public.document_renewal_requests ORDER BY created_at DESC`);
  return (res.rows as Array<Record<string, unknown>>).map(mapDocumentRenewalRow);
}

export async function upsertDocumentRenewalRequestDb(
  pool: Pool,
  r: DocumentRenewalRequest
): Promise<void> {
  await pool.query(
    `INSERT INTO public.document_renewal_requests (
       id, request_id, party_id, client_name, matter_number, responsible_partner_id,
       assigned_ea_id, uploaded_by_ea_id, source_doc_id, doc_type, document_name,
       expiry_date, due_date, archive_year, nbi_archive_code, sharepoint_folder_path,
       sharepoint_item_id, sharepoint_url, status, rejection_reason, notes,
       created_by, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,
       $7,$8,$9,$10,$11,
       $12,$13,$14,$15,$16,
       $17,$18,$19,$20,$21,
       $22,$23, timezone('utc', now())
     )
     ON CONFLICT (id) DO UPDATE SET
       assigned_ea_id = EXCLUDED.assigned_ea_id,
       uploaded_by_ea_id = COALESCE(EXCLUDED.uploaded_by_ea_id, public.document_renewal_requests.uploaded_by_ea_id),
       nbi_archive_code = COALESCE(EXCLUDED.nbi_archive_code, public.document_renewal_requests.nbi_archive_code),
       sharepoint_folder_path = COALESCE(EXCLUDED.sharepoint_folder_path, public.document_renewal_requests.sharepoint_folder_path),
       sharepoint_item_id = COALESCE(EXCLUDED.sharepoint_item_id, public.document_renewal_requests.sharepoint_item_id),
       sharepoint_url = COALESCE(EXCLUDED.sharepoint_url, public.document_renewal_requests.sharepoint_url),
       status = EXCLUDED.status,
       rejection_reason = EXCLUDED.rejection_reason,
       notes = EXCLUDED.notes,
       updated_at = timezone('utc', now())`,
    [
      r.id,
      r.requestId,
      r.partyId ?? null,
      r.clientName,
      r.matterNumber ?? null,
      r.responsiblePartnerId,
      r.assignedEaId ?? null,
      r.uploadedByEaId ?? null,
      r.sourceDocId ?? null,
      r.docType,
      r.documentName,
      r.expiryDate ?? null,
      r.dueDate,
      r.archiveYear,
      r.nbiArchiveCode ?? null,
      r.sharepointFolderPath ?? null,
      r.sharepointItemId ?? null,
      r.sharepointUrl ?? null,
      r.status,
      r.rejectionReason ?? null,
      r.notes ?? null,
      r.createdBy,
      r.createdAt,
    ]
  );
}

/**
 * Updates party & request & KYC document SharePoint folder paths in Postgres after G7 3E client number assignment.
 */
export async function reconcileRequestDocsSharePointPathDb(
  pool: Pool,
  params: {
    requestId: string;
    partyId?: string;
    nbiArchiveCode: string;
    oldPendingToken: string;
    newClientNo: string;
    newFolderPath: string;
    newFolderItemId?: string;
    newFolderUrl?: string;
  }
): Promise<void> {
  await pool.query(
    `UPDATE public.requests
        SET nbi_archive_code = $2,
            sharepoint_folder_path = $3,
            sharepoint_item_id = COALESCE($4, sharepoint_item_id)
      WHERE id = $1`,
    [params.requestId, params.nbiArchiveCode, params.newFolderPath, params.newFolderItemId ?? null]
  );
  if (params.partyId) {
    await pool.query(
      `UPDATE public.parties
          SET sharepoint_folder_path = $2,
              sharepoint_item_id = COALESCE($3, sharepoint_item_id)
        WHERE id = $1`,
      [params.partyId, params.newFolderPath, params.newFolderItemId ?? null]
    );
  }
  const needle = `/${params.oldPendingToken}/`;
  const replacement = `/${params.newClientNo}/`;
  await pool.query(
    `UPDATE public.kyc_document_reviews
        SET nbi_archive_code = COALESCE(nbi_archive_code, $2),
            sharepoint_folder_path = CASE
              WHEN sharepoint_folder_path LIKE '%' || $3 || '%'
              THEN replace(sharepoint_folder_path, $3, $4)
              ELSE COALESCE(sharepoint_folder_path, $5)
            END,
            sharepoint_drive_path = CASE
              WHEN sharepoint_drive_path LIKE '%' || $3 || '%'
              THEN replace(sharepoint_drive_path, $3, $4)
              ELSE sharepoint_drive_path
            END,
            sharepoint_url = COALESCE($6, sharepoint_url),
            updated_at = timezone('utc', now())
      WHERE request_id = $1`,
    [params.requestId, params.nbiArchiveCode, needle, replacement, params.newFolderPath, params.newFolderUrl ?? null]
  );
  await pool.query(
    `UPDATE public.document_renewal_requests
        SET nbi_archive_code = COALESCE(nbi_archive_code, $2),
            sharepoint_folder_path = CASE
              WHEN sharepoint_folder_path LIKE '%' || $3 || '%'
              THEN replace(sharepoint_folder_path, $3, $4)
              ELSE COALESCE(sharepoint_folder_path, $5)
            END,
            sharepoint_url = COALESCE($6, sharepoint_url),
            updated_at = timezone('utc', now())
      WHERE request_id = $1`,
    [params.requestId, params.nbiArchiveCode, needle, replacement, params.newFolderPath, params.newFolderUrl ?? null]
  );
}

export function generateRenewalId(): string {
  return `ren-${crypto.randomUUID().slice(0, 8)}`;
}

export function generatePartnerEaMappingId(): string {
  return `pea-${crypto.randomUUID().slice(0, 8)}`;
}
