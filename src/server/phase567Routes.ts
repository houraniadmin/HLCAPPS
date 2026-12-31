import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  readEncryptedBufferFile,
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedBufferFileAtomic,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { isReadOnlyAuditorOnly, userHasAnyRole, userHasRole } from '../lib/roles.ts';
import type {
  EngagementTemplate,
  IntakeRequest,
  Role,
  IntegrationJob,
  LateralHireDisclosure,
  KycDocReviewStatus,
  KycDocType,
  KycDocumentReview,
  MlroRestrictedCase,
  MonitoringAlert,
  OcgObligation,
  PartyRecord,
  PeriodicReviewItem,
  PersonalInterestDeclaration,
  ProcessRuleEvaluationLog,
  ProcessTriggerRule,
  RiskModelVersion,
  UserPersona,
  AuditEvent,
  BreakGlassRequest,
  DocumentRenewalRequest,
  EthicalWall,
  PartnerEaMapping,
  SynonymEntry,
  ComplianceSettings,
} from '../types/domain.ts';
import {
  runElite3EMatterOpenAdapter,
} from '../../supabase/functions/integration-hub-adapters/index.ts';
import { executeIManageProvisionAdapter } from './iManageCloudAdapter.ts';
import { isIManageIntegrationEnabled } from './integrations.ts';
import {
  buildNbiSharePointFolderPath,
  buildSharePointFolderWebUrl,
  downloadFileFromSharePointPath,
  executeSharePointArchiveAdapter,
  getSharePointConfigStatus,
  uploadFileToSharePointFolder,
} from './sharePointGraphAdapter.ts';
import {
  assignNbiArchiveCodeIdempotent,
  generateRenewalId,
  resolvePartyClientFolderMeta,
  upsertDocumentRenewalRequestDb,
} from './dbPartnerEa.ts';
import {
  computeMatterActivity,
  getBusinessIntelligenceOverview,
  loadLocalBusinessIntel,
} from './elite3eBusinessIntelligence.ts';
import { getElite3EPreviewConfigSummary } from './elite3eManager.ts';
import {
  getBridgerSoapConfigStatus,
  screenEntitiesViaBridgerSoap,
} from './bridgerSoapConnector.ts';
import {
  getActiveDbPool,
  isPostgresOnlyMode,
  saveLocalRequestsSnapshot,
  saveRequestDb,
  upsertPartyDb,
} from './db.ts';
import {
  buildUnifiedG7IdempotencyKeys,
  buildUnifiedG7OutboundPayloads,
  findCompletedG7JobByKeys,
} from './nbiControlPlaneStore.ts';
import type { ThreeESyncResponse } from '../../supabase/functions/integration-3e-sync/index.ts';
import {
  buildThreeEClientAggregate,
  classifyCalendarExpiry,
  classifyDocumentExpiry,
  collectWalledOutClientKeys,
  csvCell,
  getApplicableDocChecklistForPartyType,
  resolvePartnerPersonaForTimekeeper,
  type CalendarExpiryStatus,
  type TrackedRenewalDocument,
} from './renewalLookupHelper.ts';
import {
  loadElite3ECatalogSnapshotFromDb,
  loadLocalElite3ECatalog,
} from './elite3eLocalStore.ts';
import {
  classifyDubaiExpiry,
  getListingStoreSnapshot,
  joinElite3EListing,
  loadListingFromDb,
  resolveEntityExpiryDate,
} from './elite3eListingStore.ts';
import { getElite3EPreviewReadiness } from './elite3eManager.ts';
import { buildInitialGates } from './workflowHelpers.ts';
import {
  archiveKycDocumentReviewDb,
  deleteKycDocumentReviewDb,
  getKycDocumentBlobDb,
  getPortalSessionDb,
  listKycDocumentReviewsDb,
  updatePortalSessionEmailDb,
  upsertIntegrationJobDb,
  upsertKycDocumentBlobDb,
  upsertKycDocumentReviewDb,
  upsertMlroCaseDb,
  upsertOcgObligationDb,
  upsertPeriodicReviewDb,
  upsertPortalSessionDb,
  upsertProcessRuleDb,
  type KycDocumentReviewRow,
} from './dbPhase567.ts';
import {
  extractKycDocumentFields,
  inferMimeType,
} from './kycDocumentExtractor.ts';
import {
  canEaPerformTask,
  canUserAccessMlroStore,
  canUserAccessRequest,
  evaluateRiskAssessment,
  getActiveEaMappingForPartner,
  isUserWalledOut,
  sanitizeRequestForRole,
  updateGateStatus,
} from './engine.ts';
import {
  buildRegulatoryEvidencePackHtml,
  renderEngagementLetter,
  runComplianceAcceptanceSuite,
} from './phase567Engine.ts';
import type { VendorStatusState } from './integrations.ts';

const ALLOWED_UPLOAD_EXT = new Set(['.pdf', '.docx', '.doc', '.png', '.jpg', '.jpeg', '.txt']);
const PRIVATE_PORTAL_DIR = path.join(resolvePrivateStorageRoot(), 'portal');

function savePrivateFile(
  prefix: string,
  rawFileName: string,
  contentBase64: string
): { fileName: string; storagePath: string; buffer: Buffer; sizeBytes: number; sha256: string } {
  const safeBase = path.basename(rawFileName || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(safeBase).toLowerCase();
  if (!ALLOWED_UPLOAD_EXT.has(ext)) {
    throw new Error(`Unsupported file type (${ext || 'unknown'}). Allowed: ${[...ALLOWED_UPLOAD_EXT].join(', ')}`);
  }
  const buf = Buffer.from(contentBase64 || '', 'base64');
  if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
    throw new Error('Uploaded file must be between 1 byte and 8 MB.');
  }
  const storedName = `${prefix}-${Date.now()}-${safeBase}`;
  const fullPath = path.resolve(PRIVATE_PORTAL_DIR, storedName);
  if (!fullPath.startsWith(PRIVATE_PORTAL_DIR + path.sep)) {
    throw new Error('Invalid file path.');
  }
  if (!isPostgresOnlyMode()) {
    writeEncryptedBufferFileAtomic(fullPath, buf);
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { fileName: safeBase, storagePath: `private://portal/${storedName}`, buffer: buf, sizeBytes: buf.length, sha256 };
}

const COMPLIANCE_DOC_REVIEW_ROLES = new Set<Role>([
  'kyc_analyst',
  'compliance_mlro',
  'general_counsel',
  'conflicts_counsel',
]);

const VALID_KYC_DOC_TYPES = new Set<KycDocType>([
  'emirates_id',
  'passport',
  'trade_license_cr',
  'visa',
  'sof_statement',
  'moa_aoa',
  'ubo_chart',
  'other',
]);

const VALID_REVIEW_STATUSES = new Set<KycDocReviewStatus>([
  'pending_review',
  'verified',
  'rejected',
]);

const KYC_DOCS_SNAPSHOT_PATH = path.join(resolvePrivateStorageRoot(), 'kyc-docs-snapshot.json');
const inMemoryKycDocs = new Map<string, KycDocumentReviewRow>();
const hydratedRequestDocs = new Set<string>();

function loadLocalKycDocsSnapshot(): void {
  if (isPostgresOnlyMode()) return;
  try {
    if (!fs.existsSync(KYC_DOCS_SNAPSHOT_PATH)) return;
    const raw = readEncryptedTextFile(KYC_DOCS_SNAPSHOT_PATH);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (item && typeof item === 'object' && typeof (item as KycDocumentReviewRow).id === 'string') {
        const row = item as KycDocumentReviewRow;
        inMemoryKycDocs.set(row.id, row);
      }
    }
  } catch (err) {
    console.warn('[KYC Docs] Failed to load local snapshot:', redactAllSecrets((err as Error).message));
  }
}

function saveLocalKycDocsSnapshot(): void {
  if (isPostgresOnlyMode()) return;
  try {
    writeEncryptedTextFileAtomic(KYC_DOCS_SNAPSHOT_PATH, JSON.stringify([...inMemoryKycDocs.values()], null, 2));
  } catch (err) {
    console.warn('[KYC Docs] Failed to save local snapshot:', redactAllSecrets((err as Error).message));
  }
}

loadLocalKycDocsSnapshot();

interface LifecycleBridgerAlertRecord {
  id: string;
  clientIndex: number;
  clientNumber: string;
  displayName: string;
  clientType: 'Person' | 'Organization';
  listSource: string;
  listName: string;
  matchedName: string;
  matchScore: number;
  reasonListed: string;
  resultId: string | null;
  correlationId: string;
  status: 'open' | 'escalated' | 'resolved';
  notes: string;
  screenedAt: string;
  triagedBy: string | null;
  triagedAt: string | null;
}

interface LifecycleThreeEReviewRecord {
  clientIndex: number;
  status: 'scheduled' | 'completed';
  outcome: 're_accept' | 'restrict' | 'exit' | null;
  notes: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

interface LifecycleThreeEClosureRecord {
  mattIndex: number;
  matterNumber: string;
  clientNumber: string | null;
  displayName: string;
  billingSettled: boolean;
  legalHold: boolean;
  retentionAnchorDate: string;
  retentionYears: number;
  notes: string;
  closedBy: string;
  closedAt: string;
}

interface LifecycleThreeEState {
  bridgerAlerts: LifecycleBridgerAlertRecord[];
  reviews: Record<string, LifecycleThreeEReviewRecord>;
  closures: Record<string, LifecycleThreeEClosureRecord>;
}

const LIFECYCLE_3E_STATE_PATH = path.join(resolvePrivateStorageRoot(), 'lifecycle-three-e-state.json');
let lifecycle3EMem: LifecycleThreeEState | null = null;
let lifecycle3ETablesEnsured = false;

async function ensureLifecycleThreeETablesPg(pool: import('pg').Pool): Promise<boolean> {
  if (lifecycle3ETablesEnsured) return true;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.lifecycle_bridger_alerts (
        id TEXT PRIMARY KEY,
        client_index INTEGER NOT NULL,
        client_number TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT '',
        client_type TEXT NOT NULL DEFAULT 'Organization',
        list_source TEXT NOT NULL DEFAULT '',
        list_name TEXT NOT NULL DEFAULT '',
        matched_name TEXT NOT NULL DEFAULT '',
        match_score NUMERIC(6, 2) NOT NULL DEFAULT 0,
        reason_listed TEXT NOT NULL DEFAULT '',
        result_id TEXT,
        correlation_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'resolved')),
        notes TEXT NOT NULL DEFAULT '',
        screened_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
        triaged_by TEXT,
        triaged_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS public.lifecycle_3e_reviews (
        client_index INTEGER PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed')),
        outcome TEXT CHECK (outcome IS NULL OR outcome IN ('re_accept', 'restrict', 'exit')),
        notes TEXT NOT NULL DEFAULT '',
        reviewed_by TEXT,
        reviewed_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS public.lifecycle_3e_closures (
        matt_index INTEGER PRIMARY KEY,
        matter_number TEXT NOT NULL DEFAULT '',
        client_number TEXT,
        display_name TEXT NOT NULL DEFAULT '',
        billing_settled BOOLEAN NOT NULL DEFAULT TRUE,
        legal_hold BOOLEAN NOT NULL DEFAULT FALSE,
        retention_anchor_date DATE NOT NULL,
        retention_years INTEGER NOT NULL DEFAULT 5,
        notes TEXT NOT NULL DEFAULT '',
        closed_by TEXT NOT NULL DEFAULT '',
        closed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      );
      ALTER TABLE public.lifecycle_bridger_alerts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.lifecycle_bridger_alerts FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.lifecycle_3e_reviews ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.lifecycle_3e_reviews FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.lifecycle_3e_closures ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.lifecycle_3e_closures FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS lifecycle_bridger_alerts_rw ON public.lifecycle_bridger_alerts;
      CREATE POLICY lifecycle_bridger_alerts_rw ON public.lifecycle_bridger_alerts
        FOR ALL USING (auth.uid() IS NOT NULL) WITH CHECK (auth.uid() IS NOT NULL);
      DROP POLICY IF EXISTS lifecycle_3e_reviews_rw ON public.lifecycle_3e_reviews;
      CREATE POLICY lifecycle_3e_reviews_rw ON public.lifecycle_3e_reviews
        FOR ALL USING (auth.uid() IS NOT NULL) WITH CHECK (auth.uid() IS NOT NULL);
      DROP POLICY IF EXISTS lifecycle_3e_closures_rw ON public.lifecycle_3e_closures;
      CREATE POLICY lifecycle_3e_closures_rw ON public.lifecycle_3e_closures
        FOR ALL USING (auth.uid() IS NOT NULL) WITH CHECK (auth.uid() IS NOT NULL);
    `);
    lifecycle3ETablesEnsured = true;
    return true;
  } catch (err) {
    console.warn('[Lifecycle 3E] Table bootstrap warning:', redactAllSecrets((err as Error).message));
    return false;
  }
}

function loadLocalLifecycleThreeEState(): LifecycleThreeEState {
  if (lifecycle3EMem) return lifecycle3EMem;
  try {
    if (fs.existsSync(LIFECYCLE_3E_STATE_PATH)) {
      const parsed = JSON.parse(readEncryptedTextFile(LIFECYCLE_3E_STATE_PATH)) as Partial<LifecycleThreeEState>;
      lifecycle3EMem = {
        bridgerAlerts: Array.isArray(parsed.bridgerAlerts) ? parsed.bridgerAlerts : [],
        reviews: parsed.reviews && typeof parsed.reviews === 'object' ? parsed.reviews : {},
        closures: parsed.closures && typeof parsed.closures === 'object' ? parsed.closures : {},
      };
      return lifecycle3EMem;
    }
  } catch {
    // start clean
  }
  lifecycle3EMem = { bridgerAlerts: [], reviews: {}, closures: {} };
  return lifecycle3EMem;
}

async function loadLifecycleThreeEState(pool: import('pg').Pool | null): Promise<LifecycleThreeEState> {
  const local = loadLocalLifecycleThreeEState();
  if (!pool) return local;
  const ready = await ensureLifecycleThreeETablesPg(pool);
  if (!ready) return local;
  try {
    const [aRes, rRes, cRes] = await Promise.all([
      pool.query(`SELECT * FROM public.lifecycle_bridger_alerts ORDER BY screened_at DESC LIMIT 300`),
      pool.query(`SELECT * FROM public.lifecycle_3e_reviews`),
      pool.query(`SELECT * FROM public.lifecycle_3e_closures`),
    ]);
    const stateOut: LifecycleThreeEState = {
      bridgerAlerts: aRes.rows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        clientIndex: Number(r.client_index),
        clientNumber: String(r.client_number ?? ''),
        displayName: String(r.display_name ?? ''),
        clientType: r.client_type === 'Person' ? 'Person' : 'Organization',
        listSource: String(r.list_source ?? ''),
        listName: String(r.list_name ?? ''),
        matchedName: String(r.matched_name ?? ''),
        matchScore: Number(r.match_score ?? 0),
        reasonListed: String(r.reason_listed ?? ''),
        resultId: r.result_id ? String(r.result_id) : null,
        correlationId: String(r.correlation_id ?? ''),
        status: r.status === 'escalated' || r.status === 'resolved' ? r.status : 'open',
        notes: String(r.notes ?? ''),
        screenedAt: r.screened_at ? new Date(String(r.screened_at)).toISOString() : new Date().toISOString(),
        triagedBy: r.triaged_by ? String(r.triaged_by) : null,
        triagedAt: r.triaged_at ? new Date(String(r.triaged_at)).toISOString() : null,
      })),
      reviews: {},
      closures: {},
    };
    for (const r of rRes.rows as Array<Record<string, unknown>>) {
      const idx = Number(r.client_index);
      stateOut.reviews[String(idx)] = {
        clientIndex: idx,
        status: r.status === 'completed' ? 'completed' : 'scheduled',
        outcome:
          r.outcome === 're_accept' || r.outcome === 'restrict' || r.outcome === 'exit' ? r.outcome : null,
        notes: String(r.notes ?? ''),
        reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
        reviewedAt: r.reviewed_at ? new Date(String(r.reviewed_at)).toISOString() : null,
      };
    }
    for (const r of cRes.rows as Array<Record<string, unknown>>) {
      const idx = Number(r.matt_index);
      stateOut.closures[String(idx)] = {
        mattIndex: idx,
        matterNumber: String(r.matter_number ?? idx),
        clientNumber: r.client_number ? String(r.client_number) : null,
        displayName: String(r.display_name ?? ''),
        billingSettled: Boolean(r.billing_settled),
        legalHold: Boolean(r.legal_hold),
        retentionAnchorDate: r.retention_anchor_date
          ? new Date(String(r.retention_anchor_date)).toISOString().slice(0, 10)
          : new Date().toISOString().slice(0, 10),
        retentionYears: Number(r.retention_years ?? 5),
        notes: String(r.notes ?? ''),
        closedBy: String(r.closed_by ?? ''),
        closedAt: r.closed_at ? new Date(String(r.closed_at)).toISOString() : new Date().toISOString(),
      };
    }
    // Preserve local-only entries if DB was empty on first migration
    if (
      stateOut.bridgerAlerts.length === 0 &&
      Object.keys(stateOut.reviews).length === 0 &&
      Object.keys(stateOut.closures).length === 0 &&
      (local.bridgerAlerts.length > 0 || Object.keys(local.reviews).length > 0 || Object.keys(local.closures).length > 0)
    ) {
      return local;
    }
    lifecycle3EMem = stateOut;
    return stateOut;
  } catch (err) {
    console.warn('[Lifecycle 3E] DB read fallback:', redactAllSecrets((err as Error).message));
    return local;
  }
}

async function saveLifecycleThreeEState(pool: import('pg').Pool | null, next: LifecycleThreeEState): Promise<void> {
  lifecycle3EMem = next;
  if (!isPostgresOnlyMode()) {
    try {
      writeEncryptedTextFileAtomic(LIFECYCLE_3E_STATE_PATH, JSON.stringify(next, null, 2));
    } catch {
      // ignore local cache write error
    }
  }
  if (!pool) return;
  const ready = await ensureLifecycleThreeETablesPg(pool);
  if (!ready) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const a of next.bridgerAlerts.slice(0, 300)) {
      await client.query(
        `INSERT INTO public.lifecycle_bridger_alerts
          (id, client_index, client_number, display_name, client_type, list_source, list_name, matched_name, match_score, reason_listed, result_id, correlation_id, status, notes, screened_at, triaged_by, triaged_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16,$17::timestamptz)
         ON CONFLICT (id) DO UPDATE SET
           match_score = EXCLUDED.match_score,
           correlation_id = EXCLUDED.correlation_id,
           status = EXCLUDED.status,
           notes = EXCLUDED.notes,
           screened_at = EXCLUDED.screened_at,
           triaged_by = EXCLUDED.triaged_by,
           triaged_at = EXCLUDED.triaged_at`,
        [
          a.id, a.clientIndex, a.clientNumber, a.displayName, a.clientType,
          a.listSource, a.listName, a.matchedName, a.matchScore, a.reasonListed,
          a.resultId, a.correlationId, a.status, a.notes, a.screenedAt, a.triagedBy, a.triagedAt,
        ]
      );
    }
    for (const r of Object.values(next.reviews)) {
      await client.query(
        `INSERT INTO public.lifecycle_3e_reviews (client_index, status, outcome, notes, reviewed_by, reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6::timestamptz)
         ON CONFLICT (client_index) DO UPDATE SET
           status = EXCLUDED.status, outcome = EXCLUDED.outcome, notes = EXCLUDED.notes,
           reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at`,
        [r.clientIndex, r.status, r.outcome, r.notes, r.reviewedBy, r.reviewedAt]
      );
    }
    for (const c of Object.values(next.closures)) {
      await client.query(
        `INSERT INTO public.lifecycle_3e_closures
          (matt_index, matter_number, client_number, display_name, billing_settled, legal_hold, retention_anchor_date, retention_years, notes, closed_by, closed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11::timestamptz)
         ON CONFLICT (matt_index) DO UPDATE SET
           billing_settled = EXCLUDED.billing_settled, legal_hold = EXCLUDED.legal_hold,
           retention_anchor_date = EXCLUDED.retention_anchor_date, retention_years = EXCLUDED.retention_years,
           notes = EXCLUDED.notes, closed_by = EXCLUDED.closed_by, closed_at = EXCLUDED.closed_at`,
        [c.mattIndex, c.matterNumber, c.clientNumber, c.displayName, c.billingSettled, c.legalHold, c.retentionAnchorDate, c.retentionYears, c.notes, c.closedBy, c.closedAt]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.warn('[Lifecycle 3E] DB write warning:', redactAllSecrets((err as Error).message));
  } finally {
    client.release();
  }
}

function canReviewKycDocs(
  user: UserPersona,
  delegations: import('../types/domain.ts').DelegationRule[],
  personas: UserPersona[]
): boolean {
  return (
    userHasAnyRole(user, COMPLIANCE_DOC_REVIEW_ROLES) ||
    canUserAccessMlroStore(user, delegations, personas)
  );
}

function sanitizeKycDocForRole(
  doc: KycDocumentReviewRow,
  isReviewer: boolean
): KycDocumentReview {
  const { privateStorageKey: _priv, ...rest } = doc;
  const maskedDocNo = isReviewer
    ? rest.documentNumber
    : rest.documentNumber
      ? `****-${rest.documentNumber.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase()}`
      : rest.documentNumberLast4
        ? `****-${rest.documentNumberLast4}`
        : undefined;
  return {
    ...rest,
    documentNumber: maskedDocNo,
    hasLocalPreview: Boolean(_priv || doc.sharepointDrivePath || doc.hasLocalPreview),
    complianceNotes: isReviewer ? rest.complianceNotes : undefined,
    extractedJson: isReviewer ? rest.extractedJson : undefined,
  };
}

function resolvePrivateStorageFile(storageKey?: string): string | null {
  if (!storageKey) return null;
  const safeName = path.basename(storageKey.replace(/^private:\/\/portal\//, ''));
  if (!safeName) return null;
  const fullPath = path.resolve(PRIVATE_PORTAL_DIR, safeName);
  if (!fullPath.startsWith(PRIVATE_PORTAL_DIR + path.sep)) return null;
  return fs.existsSync(fullPath) ? fullPath : null;
}

function cacheBinaryLocally(doc: KycDocumentReviewRow, buffer: Buffer): void {
  if (isPostgresOnlyMode()) return;
  try {
    fs.mkdirSync(PRIVATE_PORTAL_DIR, { recursive: true });
    const safeBase = path.basename(doc.fileName || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storageKey = doc.privateStorageKey
      ? path.basename(doc.privateStorageKey.replace(/^private:\/\/portal\//, ''))
      : `cache-${doc.id}-${safeBase}`;
    const fullPath = path.resolve(PRIVATE_PORTAL_DIR, storageKey);
    if (!fullPath.startsWith(PRIVATE_PORTAL_DIR + path.sep)) return;
    if (!fs.existsSync(fullPath)) {
      writeEncryptedBufferFileAtomic(fullPath, buffer);
    }
    if (!doc.privateStorageKey) {
      doc.privateStorageKey = storageKey;
      inMemoryKycDocs.set(doc.id, doc);
    }
  } catch {
    // Cache write is best-effort
  }
}

function deriveSharePointDrivePathFromUrl(
  referenceNumber: string,
  fileName: string,
  storagePath: string
): string | undefined {
  if (!storagePath.startsWith('https://')) return undefined;
  const cfg = getSharePointConfigStatus();
  const baseFolder = cfg.libraryName.includes('/')
    ? cfg.libraryName.split('/').slice(1).join('/')
    : 'ComplianceOPS';
  return `${baseFolder}/${referenceNumber}/KYC/${fileName}`;
}

async function listDocsForRequest(request: IntakeRequest): Promise<KycDocumentReviewRow[]> {
  const pool = getActiveDbPool();
  const byId = new Map<string, KycDocumentReviewRow>();

  // In PostgreSQL-only mode always hydrate directly from PostgreSQL; otherwise hydrate once per request
  if (pool && (isPostgresOnlyMode() || !hydratedRequestDocs.has(request.id))) {
    const rows = isPostgresOnlyMode()
      ? await listKycDocumentReviewsDb(pool, request.id)
      : await listKycDocumentReviewsDb(pool, request.id).catch(() => []);
    for (const r of rows) {
      const existingMem = inMemoryKycDocs.get(r.id);
      const useDb =
        isPostgresOnlyMode() ||
        !existingMem ||
        (r.updatedAt || '') >= (existingMem.updatedAt || '');
      const winner = useDb ? r : existingMem;
      byId.set(r.id, winner);
      inMemoryKycDocs.set(r.id, winner);
    }
    hydratedRequestDocs.add(request.id);
    if (rows.length > 0) saveLocalKycDocsSnapshot();
  }

  if (!isPostgresOnlyMode()) {
    for (const mem of inMemoryKycDocs.values()) {
      if (mem.requestId !== request.id) continue;
      const prev = byId.get(mem.id);
      if (!prev || (mem.updatedAt || '') >= (prev.updatedAt || '')) {
        byId.set(mem.id, mem);
      }
    }
  }

  // Ensure pre-existing legacy sofUploadedFiles entries also appear in the documents table
  const kyc = request.kycRecords[0];
  if (kyc && Array.isArray(kyc.sofUploadedFiles)) {
    for (const f of kyc.sofUploadedFiles) {
      const legacyId =
        f.docId ||
        `kdoc-leg-${crypto.createHash('sha256').update(`${request.id}:${f.fileName}:${f.uploadedAt}`).digest('hex').slice(0, 10)}`;
      const alreadyMatched =
        byId.has(legacyId) ||
        [...byId.values()].some((r) => r.fileName === f.fileName && r.uploadedAt === f.uploadedAt);
      if (!alreadyMatched) {
        const privKey = f.storagePath.startsWith('private://portal/')
          ? f.storagePath.replace('private://portal/', '')
          : undefined;
        const spPath = deriveSharePointDrivePathFromUrl(request.referenceNumber, f.fileName, f.storagePath);
        const legacyRow: KycDocumentReviewRow = {
          id: legacyId,
          requestId: request.id,
          kycId: kyc.id,
          fileName: f.fileName,
          mimeType: inferMimeType(f.fileName),
          sizeBytes: 0,
          sha256: '',
          source: 'internal',
          privateStorageKey: privKey,
          sharepointUrl: f.storagePath.startsWith('https://') ? f.storagePath : undefined,
          sharepointDrivePath: spPath,
          hasLocalPreview: Boolean(privKey || spPath),
          docType: f.fileName.toLowerCase().includes('emirates') ? 'emirates_id' : 'other',
          extractionStatus: 'manual',
          extractionNote: 'Uploaded before automated review tracking. Preview the document and click Re-run Auto-Extract or enter fields manually.',
          extractedJson: {},
          reviewStatus: 'pending_review',
          uploadedBy: 'Previously uploaded',
          uploadedAt: f.uploadedAt,
          updatedAt: f.uploadedAt,
        };
        byId.set(legacyId, legacyRow);
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

async function saveDocRecord(doc: KycDocumentReviewRow): Promise<boolean> {
  const pool = getActiveDbPool();
  if (!pool) {
    if (isPostgresOnlyMode()) {
      throw new Error('PostgreSQL database with RLS is unavailable. Cannot save KYC document metadata.');
    }
    inMemoryKycDocs.set(doc.id, doc);
    hydratedRequestDocs.add(doc.requestId);
    saveLocalKycDocsSnapshot();
    return false;
  }
  await upsertKycDocumentReviewDb(pool, doc);
  inMemoryKycDocs.set(doc.id, doc);
  hydratedRequestDocs.add(doc.requestId);
  saveLocalKycDocsSnapshot();
  return true;
}

async function saveDocBlob(
  docId: string,
  requestId: string,
  mimeType: string,
  sizeBytes: number,
  content: Buffer
): Promise<void> {
  const pool = getActiveDbPool();
  if (!pool) {
    if (isPostgresOnlyMode()) {
      throw new Error('PostgreSQL database with RLS is unavailable. Cannot save KYC document binary.');
    }
    return;
  }
  try {
    await upsertKycDocumentBlobDb(pool, {
      docId,
      requestId,
      mimeType,
      sizeBytes,
      content,
    });
  } catch (err) {
    console.error('[KYC Blob] Failed to persist document binary to PostgreSQL:', (err as Error).message);
    if (isPostgresOnlyMode()) {
      throw new Error(`Failed to store KYC document binary in PostgreSQL: ${(err as Error).message}`);
    }
  }
}

async function loadDocumentBinary(doc: KycDocumentReviewRow): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (!isPostgresOnlyMode()) {
    const localPath = resolvePrivateStorageFile(doc.privateStorageKey);
    if (localPath) {
      return {
        buffer: readEncryptedBufferFile(localPath),
        contentType: doc.mimeType || inferMimeType(doc.fileName),
      };
    }
  }
  const pool = getActiveDbPool();
  if (pool) {
    try {
      const blob = await getKycDocumentBlobDb(pool, doc.id);
      if (blob && blob.content.length > 0) {
        cacheBinaryLocally(doc, blob.content);
        return {
          buffer: blob.content,
          contentType:
            doc.mimeType && doc.mimeType !== 'application/octet-stream'
              ? doc.mimeType
              : blob.mimeType || inferMimeType(doc.fileName),
        };
      }
    } catch (err) {
      console.warn('[KYC Blob] PostgreSQL lookup failed:', (err as Error).message);
    }
  }
  if (doc.sharepointDrivePath) {
    const sp = await downloadFileFromSharePointPath(doc.sharepointDrivePath);
    if (sp.ok && sp.buffer) {
      cacheBinaryLocally(doc, sp.buffer);
      return {
        buffer: sp.buffer,
        contentType: doc.mimeType && doc.mimeType !== 'application/octet-stream' ? doc.mimeType : sp.contentType || inferMimeType(doc.fileName),
      };
    }
  }
  return null;
}

export interface Phase567Context {
  state: {
    personas: UserPersona[];
    requests: IntakeRequest[];
    parties: PartyRecord[];
    synonyms: SynonymEntry[];
    riskModels: RiskModelVersion[];
    processRules: ProcessTriggerRule[];
    ethicalWalls: EthicalWall[];
    mlroCases: MlroRestrictedCase[];
    monitoringAlerts: MonitoringAlert[];
    personalInterests: PersonalInterestDeclaration[];
    lateralHires: LateralHireDisclosure[];
    breakGlassRequests: BreakGlassRequest[];
    delegations: import('../types/domain.ts').DelegationRule[];
    partnerEaMappings: PartnerEaMapping[];
    documentRenewalRequests: DocumentRenewalRequest[];
    integrationJobs: IntegrationJob[];
    auditLog: AuditEvent[];
    vendorStatus: VendorStatusState;
    bridgerEnvironment?: 'test' | 'production';
    complianceSettings: ComplianceSettings;
    threeECatalog?: ThreeESyncResponse | null;
    workflowConfigs?: import('../types/domain.ts').WorkflowConfigVersion[];
    formConfigs?: import('../types/domain.ts').FormConfigVersion[];
  };
  extra: {
    engagementTemplates: EngagementTemplate[];
    ocgObligations: OcgObligation[];
    periodicReviews: PeriodicReviewItem[];
    processRuleEvaluations: ProcessRuleEvaluationLog[];
  };
  getActiveUser: (req: Request) => UserPersona;
  getPublishedRiskModel: () => RiskModelVersion;
  recordAudit: (
    req: Request,
    actor: UserPersona,
    entry: {
      action: string;
      objectType: string;
      objectId: string;
      beforeValue?: string;
      afterValue?: string;
      reason?: string;
      restrictedStore?: boolean;
      delegateForUserId?: string;
    }
  ) => Promise<unknown>;
}

export function registerPhase567Routes(app: Express, ctx: Phase567Context) {
  const { state, extra, getActiveUser, getPublishedRiskModel, recordAudit } = ctx;

  // -------------------------------------------------------------------------
  // PHASE 5: Private MLRO Escalation (Tipping-Off Safeguard), SoF Upload, Client Portal & Process Rules
  // -------------------------------------------------------------------------

  app.post('/api/requests/:id/kyc/refer-mlro', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      await recordAudit(req, user, {
        action: 'SECURITY_WALL_ACCESS_DENIED',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        reason: 'Attempted MLRO referral on walled/unauthorized request',
        restrictedStore: true,
      });
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot initiate MLRO referrals.' });
    }
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) {
      return res.status(400).json({ error: 'Confidential referral rationale is required.' });
    }

    const triggerType: MlroRestrictedCase['triggerType'] =
      req.body?.triggerType === 'suspicious_activity' ? 'suspicious_activity' : 'incomplete_cdd_referral';
    const kyc = target.kycRecords[0];
    if (kyc) {
      kyc.cddStatus = 'incomplete_refer_mlro';
      kyc.tippingOffNeutralStatus = true;
    }
    // Neutral wording shown to non-MLRO users (prevents tipping-off)
    target.sideState = 'On hold';
    target.sideStateReason = 'Under Compliance Review';
    target.legalHold = true;
    updateGateStatus(target, 'G3', 'blocked', 'Compliance', 'Under Compliance Review');
    target.updatedAt = new Date().toISOString();

    const mlroCase: MlroRestrictedCase = {
      id: `mlro-${String(state.mlroCases.length + 1).padStart(3, '0')}-${crypto.randomUUID().slice(0, 3)}`,
      linkedRequestId: target.id,
      linkedRequestRef: target.referenceNumber,
      subjectPartyName: kyc?.clientName ?? target.title,
      triggerType,
      status: 'open_investigation',
      legalProfessionalSecrecyAssessment: '',
      goAmlDraftSummary: `Private referral (${triggerType.replace(/_/g, ' ')}): ${reason}`,
      freezingOrderNotes: 'Matter opening strictly blocked pending MLRO determination.',
      assignedMlroId: 'usr-mlro-01',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.mlroCases.unshift(mlroCase);
    const pool = getActiveDbPool();
    if (pool) await upsertMlroCaseDb(pool, mlroCase).catch((e) => console.error('upsertMlroCaseDb:', e.message));
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'MLRO_PRIVATE_REFERRAL_CREATED',
      objectType: 'MlroRestrictedCase',
      objectId: mlroCase.id,
      afterValue: 'Status: Under Compliance Review (isolated store)',
      reason: 'Confidential compliance escalation (tipping-off safeguard active).',
      restrictedStore: true,
    });

    res.status(201).json({
      ok: true,
      neutralStatus: 'Under Compliance Review',
      request: sanitizeRequestForRole(user, target),
    });
  });

  app.post('/api/requests/:id/kyc/sof-upload', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request or KYC record not found' });
    if (
      !canUserAccessRequest(
        user,
        target,
        state.ethicalWalls,
        state.breakGlassRequests,
        state.partnerEaMappings,
        state.documentRenewalRequests
      )
    ) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot upload KYC documents.' });
    }
    if (isPostgresOnlyMode() && !getActiveDbPool()) {
      return res.status(503).json({
        error: 'PostgreSQL database with RLS is required to upload KYC documents but is currently disconnected.',
        code: 'POSTGRESQL_REQUIRED',
      });
    }
    const prevSofFiles = [...(target.kycRecords[0].sofUploadedFiles ?? [])];
    const prevUpdatedAt = target.updatedAt;
    const prevArchiveCode = target.nbiArchiveCode;
    const prevFolderPath = target.sharePointFolderPath;
    try {
      const saved = savePrivateFile(`sof-${target.id}`, String(req.body?.fileName ?? 'document.pdf'), String(req.body?.contentBase64 ?? ''));
      const mimeType = inferMimeType(saved.fileName);
      const privKey = saved.storagePath.replace('private://portal/', '');
      const clientPartyLink = target.parties.find((p) => p.relationship === 'client') ?? target.parties[0];
      const clientParty = clientPartyLink ? state.parties.find((p) => p.id === clientPartyLink.partyId) : undefined;
      const archiveYear = new Date().getUTCFullYear();
      const poolForArc = getActiveDbPool();
      const nbiArchiveCode = clientParty
        ? await assignNbiArchiveCodeIdempotent(clientParty, poolForArc, state.parties)
        : target.nbiArchiveCode || 'NBI-Arc 001';
      const folderPath = buildNbiSharePointFolderPath({
        nbiArchiveCode,
        clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
        requestCode: target.referenceNumber,
        year: archiveYear,
      });
      target.nbiArchiveCode = nbiArchiveCode;
      target.sharePointFolderPath = folderPath;
      if (clientParty) {
        clientParty.nbiArchiveCode = nbiArchiveCode;
        clientParty.sharePointFolderPath = folderPath;
      }

      let effectiveStoragePath = saved.storagePath;
      let spUrl: string | undefined = buildSharePointFolderWebUrl(folderPath);
      let spDrivePath: string | undefined;
      let spItemId: string | undefined;

      if (getSharePointConfigStatus().configured && state.vendorStatus.sharePointAvailable) {
        const spRes = await uploadFileToSharePointFolder({
          referenceNumber: target.referenceNumber,
          fileName: saved.fileName,
          content: saved.buffer,
          folderPath,
          nbiArchiveCode,
          clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
          archiveYear,
        });
        if (spRes.ok && spRes.webUrl) {
          effectiveStoragePath = spRes.webUrl;
          spUrl = spRes.webUrl;
          spDrivePath = spRes.drivePath;
          spItemId = spRes.itemId;
        }
      }

      // Run automated multimodal field extraction (fails soft to manual entry on error/missing key)
      const extracted = await extractKycDocumentFields({
        fileName: saved.fileName,
        buffer: saved.buffer,
        mimeType,
      });

      const docId = `kdoc-${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const kyc = target.kycRecords[0];
      const uploadedByEaId = userHasRole(user, 'executive_assistant') ? user.id : undefined;
      const docRow: KycDocumentReviewRow = {
        id: docId,
        requestId: target.id,
        kycId: kyc.id,
        fileName: saved.fileName,
        mimeType,
        sizeBytes: saved.sizeBytes,
        sha256: saved.sha256,
        source: 'internal',
        privateStorageKey: privKey,
        sharepointUrl: spUrl,
        sharepointDrivePath: spDrivePath,
        nbiArchiveCode,
        sharepointFolderPath: folderPath,
        sharepointItemId: spItemId,
        uploadedByEaId,
        archiveYear,
        hasLocalPreview: true,
        docType: extracted.docType,
        holderName: extracted.holderName || undefined,
        documentNumber: extracted.documentNumber || undefined,
        issueDate: extracted.issueDate || undefined,
        expiryDate: extracted.expiryDate || undefined,
        issuingCountry: extracted.issuingCountry || undefined,
        extractionStatus: extracted.status,
        extractionNote: extracted.note,
        extractedJson: extracted.rawJson,
        reviewStatus: 'pending_review',
        uploadedBy: user.name,
        uploadedAt: nowIso,
        updatedAt: nowIso,
      };
      const fileRecord = {
        docId,
        fileName: saved.fileName,
        storagePath: effectiveStoragePath,
        uploadedAt: nowIso,
      };
      kyc.sofUploadedFiles = [...(kyc.sofUploadedFiles ?? []), fileRecord];
      const sizeKb = Math.max(0.1, Math.round((saved.sizeBytes / 1024) * 10) / 10);
      kyc.sofExtractionSummary = undefined;
      target.updatedAt = nowIso;
      // Persist parent request first so kyc_document_reviews FK succeeds even for newly created requests
      if (isPostgresOnlyMode()) {
        await saveRequestDb(user, target);
      } else {
        try {
          await saveRequestDb(user, target);
        } catch (err) {
          console.error('[KYC Upload] Failed to persist request to PostgreSQL:', (err as Error).message);
        }
        saveLocalRequestsSnapshot(state.requests);
      }

      let docSavedToDb = false;
      if (isPostgresOnlyMode()) {
        docSavedToDb = await saveDocRecord(docRow);
        if (!docSavedToDb) {
          throw new Error('PostgreSQL database with RLS is unavailable. Cannot store KYC document metadata.');
        }
        await saveDocBlob(docId, target.id, mimeType, saved.sizeBytes, saved.buffer);
      } else {
        try {
          docSavedToDb = await saveDocRecord(docRow);
        } catch (err) {
          console.error('[KYC Upload] saveDocRecord failed:', (err as Error).message);
        }
        if (docSavedToDb) {
          await saveDocBlob(docId, target.id, mimeType, saved.sizeBytes, saved.buffer);
        }
      }

      await recordAudit(req, user, {
        action: 'KYC_DOCUMENT_UPLOADED',
        objectType: 'KycCddRecord',
        objectId: target.referenceNumber,
        afterValue: `${saved.fileName} (${sizeKb} KB, docId=${docId}, extract=${extracted.status}, sp=${Boolean(spUrl)})`,
      });
      const isReviewer = canReviewKycDocs(user, state.delegations, state.personas);
      res.status(201).json({
        ok: true,
        file: fileRecord,
        document: sanitizeKycDocForRole(docRow, isReviewer),
        request: sanitizeRequestForRole(user, target),
      });
    } catch (err) {
      target.kycRecords[0].sofUploadedFiles = prevSofFiles;
      target.updatedAt = prevUpdatedAt;
      target.nbiArchiveCode = prevArchiveCode;
      target.sharePointFolderPath = prevFolderPath;
      const msg = (err as Error).message || 'Failed to upload KYC document.';
      const isDbErr = /postgresql|database_url|econnrefused|connection|kyc document (binary|metadata)|rls/i.test(msg);
      res.status(isDbErr ? 503 : 400).json({ error: msg, code: isDbErr ? 'POSTGRESQL_REQUIRED' : undefined });
    }
  });

  app.get('/api/requests/:id/kyc/documents', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request or KYC record not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const isReviewer = canReviewKycDocs(user, state.delegations, state.personas);
    const docs = await listDocsForRequest(target);
    res.json({
      canReview: isReviewer,
      documents: docs.map((d) => sanitizeKycDocForRole(d, isReviewer)),
    });
  });

  app.get('/api/requests/:id/kyc/documents/:docId/content', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const docs = await listDocsForRequest(target);
    const doc = docs.find((d) => d.id === req.params.docId);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const binary = await loadDocumentBinary(doc);
    if (!binary) {
      return res.status(404).json({ error: 'Document preview binary is unavailable locally or on SharePoint.' });
    }
    const safeFileName = doc.fileName.replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', binary.contentType);
    res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(binary.buffer);
  });

  app.post('/api/requests/:id/kyc/documents/:docId/extract', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const isReviewer = canReviewKycDocs(user, state.delegations, state.personas);
    if (!isReviewer && isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot trigger extraction.' });
    }
    const docs = await listDocsForRequest(target);
    const existing = docs.find((d) => d.id === req.params.docId);
    if (!existing) return res.status(404).json({ error: 'Document not found' });
    if (!isReviewer && existing.reviewStatus === 'verified') {
      return res.status(403).json({ error: 'Cannot re-extract a verified document.' });
    }

    const binary = await loadDocumentBinary(existing);
    if (!binary) {
      return res.status(404).json({ error: 'Document file is not available for extraction. Enter details manually.' });
    }

    const extracted = await extractKycDocumentFields({
      fileName: existing.fileName,
      buffer: binary.buffer,
      mimeType: existing.mimeType || binary.contentType,
    });

    const updated: KycDocumentReviewRow = {
      ...existing,
      docType: extracted.docType !== 'other' ? extracted.docType : existing.docType,
      holderName: extracted.holderName || existing.holderName,
      documentNumber: extracted.documentNumber || existing.documentNumber,
      issueDate: extracted.issueDate || existing.issueDate,
      expiryDate: extracted.expiryDate || existing.expiryDate,
      issuingCountry: extracted.issuingCountry || existing.issuingCountry,
      extractionStatus: extracted.status,
      extractionNote: extracted.note,
      extractedJson: extracted.rawJson,
      updatedAt: new Date().toISOString(),
    };
    await saveDocRecord(updated);

    await recordAudit(req, user, {
      action: 'KYC_DOCUMENT_EXTRACTION_RUN',
      objectType: 'KycDocumentReview',
      objectId: `${target.referenceNumber}:${existing.fileName}`,
      afterValue: `status=${extracted.status} docType=${updated.docType} docNo=${updated.documentNumber || '-'}`,
    });

    res.json({
      ok: true,
      document: sanitizeKycDocForRole(updated, isReviewer),
    });
  });

  app.post('/api/requests/:id/kyc/documents/:docId/review', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (!canReviewKycDocs(user, state.delegations, state.personas)) {
      return res.status(403).json({
        error: 'Only Compliance, KYC Analysts, MLRO, Conflicts Counsel, or General Counsel can review and commit KYC document details.',
      });
    }

    const docs = await listDocsForRequest(target);
    const existing = docs.find((d) => d.id === req.params.docId);
    if (!existing) return res.status(404).json({ error: 'Document not found' });

    const rawDocType = String(req.body?.docType ?? existing.docType) as KycDocType;
    const rawStatus = String(req.body?.reviewStatus ?? existing.reviewStatus) as KycDocReviewStatus;
    const dateOrEmpty = (v: unknown): string | undefined => {
      const s = typeof v === 'string' ? v.trim() : '';
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined;
    };
    const textOrUndef = (v: unknown, max: number): string | undefined => {
      if (typeof v !== 'string') return undefined;
      const t = v.trim().slice(0, max);
      return t || undefined;
    };

    const nowIso = new Date().toISOString();
    const nextStatus: KycDocReviewStatus = VALID_REVIEW_STATUSES.has(rawStatus) ? rawStatus : existing.reviewStatus;
    const updated: KycDocumentReviewRow = {
      ...existing,
      docType: VALID_KYC_DOC_TYPES.has(rawDocType) ? rawDocType : existing.docType,
      holderName: 'holderName' in (req.body ?? {}) ? textOrUndef(req.body?.holderName, 160) : existing.holderName,
      documentNumber: 'documentNumber' in (req.body ?? {}) ? textOrUndef(req.body?.documentNumber, 100) : existing.documentNumber,
      issueDate: 'issueDate' in (req.body ?? {}) ? dateOrEmpty(req.body?.issueDate) : existing.issueDate,
      expiryDate: 'expiryDate' in (req.body ?? {}) ? dateOrEmpty(req.body?.expiryDate) : existing.expiryDate,
      issuingCountry: 'issuingCountry' in (req.body ?? {}) ? textOrUndef(req.body?.issuingCountry, 80) : existing.issuingCountry,
      complianceNotes: 'complianceNotes' in (req.body ?? {}) ? textOrUndef(req.body?.complianceNotes, 2000) : existing.complianceNotes,
      reviewStatus: nextStatus,
      reviewedBy: user.name,
      reviewedAt: nowIso,
      updatedAt: nowIso,
      extractionStatus: existing.extractionStatus === 'failed' ? 'manual' : existing.extractionStatus,
    };

    await saveDocRecord(updated);

    // Reflect latest verified expiry date onto primary KYC record for convenience
    const kyc = target.kycRecords[0];
    if (updated.expiryDate && (nextStatus === 'verified' || !kyc.documentExpiryDate)) {
      kyc.documentExpiryDate = updated.expiryDate;
      target.updatedAt = nowIso;
      try {
        await saveRequestDb(user, target);
      } catch (err) {
        console.error('[KYC Review] Failed to persist request to PostgreSQL:', (err as Error).message);
      }
      saveLocalRequestsSnapshot(state.requests);
    }

    const auditAction =
      nextStatus === 'verified'
        ? 'KYC_DOCUMENT_VERIFIED'
        : nextStatus === 'rejected'
          ? 'KYC_DOCUMENT_REJECTED'
          : 'KYC_DOCUMENT_REVIEWED';

    // Re-upload Rejection Rule: strictly route rejected EA uploads back to `uploaded_by_ea_id`,
    // even if the Partner's Primary EA changed afterward.
    let routedRenewal: DocumentRenewalRequest | null = null;
    if (nextStatus === 'rejected' && existing.uploadedByEaId) {
      const clientLink = target.parties.find((p) => p.relationship === 'client') ?? target.parties[0];
      const clientParty = clientLink ? state.parties.find((p) => p.id === clientLink.partyId) : undefined;
      const folderMeta = resolvePartyClientFolderMeta({
        party: clientParty,
        clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
        requestCode: target.referenceNumber,
        year: new Date().getUTCFullYear(),
      });
      const existingRenewal = state.documentRenewalRequests.find(
        (dr) => dr.sourceDocId === existing.id && dr.status !== 'cancelled'
      );
      if (existingRenewal) {
        existingRenewal.assignedEaId = existing.uploadedByEaId;
        existingRenewal.uploadedByEaId = existing.uploadedByEaId;
        existingRenewal.status = 'rejected_reupload';
        existingRenewal.rejectionReason =
          updated.complianceNotes || 'Document rejected during compliance review; re-upload required.';
        existingRenewal.updatedAt = nowIso;
        routedRenewal = existingRenewal;
      } else {
        routedRenewal = {
          id: generateRenewalId(),
          requestId: target.id,
          partyId: clientParty?.id,
          clientName: clientParty?.nameEn ?? target.kycRecords[0]?.clientName ?? target.title,
          matterNumber: target.threeEMatterNumber ?? target.referenceNumber,
          responsiblePartnerId: target.responsiblePartnerId,
          assignedEaId: existing.uploadedByEaId,
          uploadedByEaId: existing.uploadedByEaId,
          sourceDocId: existing.id,
          docType: updated.docType,
          documentName: updated.fileName,
          expiryDate: updated.expiryDate,
          dueDate: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10),
          archiveYear: new Date().getUTCFullYear(),
          nbiArchiveCode: updated.nbiArchiveCode ?? folderMeta.nbiArchiveCode,
          sharepointFolderPath: updated.sharepointFolderPath ?? folderMeta.folderPath,
          sharepointItemId: updated.sharepointItemId,
          sharepointUrl: updated.sharepointUrl ?? folderMeta.sharepointUrl,
          status: 'rejected_reupload',
          rejectionReason:
            updated.complianceNotes || 'Document rejected during compliance review; re-upload required.',
          notes: 'Auto-routed strictly to the original uploading EA.',
          createdBy: user.name,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        state.documentRenewalRequests.unshift(routedRenewal);
      }
      const poolRej = getActiveDbPool();
      if (poolRej) {
        await upsertDocumentRenewalRequestDb(poolRej, routedRenewal).catch(() => {});
      }
    }

    await recordAudit(req, user, {
      action: auditAction,
      objectType: 'KycDocumentReview',
      objectId: `${target.referenceNumber}:${updated.fileName}`,
      delegateForUserId: routedRenewal?.assignedEaId,
      afterValue: `status=${updated.reviewStatus} type=${updated.docType} docNo=${updated.documentNumber || '-'} expiry=${updated.expiryDate || '-'}${routedRenewal ? ` reuploadRoutedToEa=${routedRenewal.assignedEaId}` : ''}`,
      reason: updated.complianceNotes?.slice(0, 200) || `Document review committed by ${user.name}`,
    });

    res.json({
      ok: true,
      document: sanitizeKycDocForRole(updated, true),
      routedRenewal,
      request: sanitizeRequestForRole(user, target),
    });
  });

  app.delete('/api/requests/:id/kyc/documents/:docId', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request or KYC record not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot delete uploaded documents.' });
    }

    const docs = await listDocsForRequest(target);
    const existing = docs.find((d) => d.id === req.params.docId);
    if (!existing) return res.status(404).json({ error: 'Document not found' });

    if (existing.reviewStatus === 'verified') {
      return res.status(403).json({
        error: 'Verified documents cannot be deleted. Contact Compliance if a replacement is needed.',
      });
    }

    // Retention compliance (Phase 1): soft-archive instead of hard delete / file unlink
    const archiveReason = String(req.body?.reason ?? `Archived by ${user.name}`).slice(0, 240);
    const nowIso = new Date().toISOString();
    const archivedDoc: KycDocumentReviewRow = {
      ...existing,
      isArchived: true,
      archivedAt: nowIso,
      archivedBy: user.name,
      archiveReason,
      updatedAt: nowIso,
    };
    inMemoryKycDocs.set(existing.id, archivedDoc);
    saveLocalKycDocsSnapshot();

    const pool = getActiveDbPool();
    if (pool) {
      try {
        await archiveKycDocumentReviewDb(pool, target.id, existing.id, user.name, archiveReason);
      } catch (err) {
        console.error('[KYC Archive] Failed to soft-archive document row in PostgreSQL:', (err as Error).message);
      }
    }

    const kyc = target.kycRecords[0];
    if (Array.isArray(kyc.sofUploadedFiles)) {
      kyc.sofUploadedFiles = kyc.sofUploadedFiles.filter(
        (f) =>
          f.docId !== existing.id &&
          !(f.fileName === existing.fileName && f.uploadedAt === existing.uploadedAt)
      );
    }
    target.updatedAt = nowIso;

    try {
      await saveRequestDb(user, target);
    } catch (err) {
      console.error('[KYC Archive] Failed to persist request to PostgreSQL:', (err as Error).message);
    }
    saveLocalRequestsSnapshot(state.requests);

    await recordAudit(req, user, {
      action: 'KYC_DOCUMENT_ARCHIVED',
      objectType: 'KycDocumentReview',
      objectId: `${target.referenceNumber}:${existing.fileName}`,
      beforeValue: `docId=${existing.id} status=${existing.reviewStatus} source=${existing.source}`,
      afterValue: `isArchived=true archivedBy=${user.name}`,
      reason: archiveReason,
    });

    res.json({
      ok: true,
      archived: true,
      deletedId: existing.id,
      request: sanitizeRequestForRole(user, target),
    });
  });

  app.post('/api/requests/:id/kyc/portal-link', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request or KYC record not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (
      !userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner', 'requester', 'fee_earner']) &&
      !canUserAccessMlroStore(user, state.delegations, state.personas)
    ) {
      return res.status(403).json({ error: 'Your role cannot issue client upload links.' });
    }
    const rawEmail = typeof req.body?.clientEmail === 'string' ? req.body.clientEmail.trim().slice(0, 200) : '';
    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({ error: 'Please enter a valid client email address.' });
    }
    const kyc = target.kycRecords[0];
    const effectiveEmail = rawEmail || kyc.externalPortalClientEmail || undefined;
    const token = `hp-kyc-${crypto.randomBytes(12).toString('hex')}`;
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    kyc.externalPortalToken = token;
    kyc.externalPortalExpiresAt = expiresAt;
    kyc.externalPortalStatus = 'awaiting_client';
    if (effectiveEmail) {
      kyc.externalPortalClientEmail = effectiveEmail;
    }
    target.updatedAt = new Date().toISOString();

    const pool = getActiveDbPool();
    if (pool) {
      await upsertPortalSessionDb(pool, {
        token,
        requestId: target.id,
        kycId: kyc.id,
        clientName: kyc.clientName,
        clientEmail: effectiveEmail,
        status: 'awaiting_client',
        expiresAt,
        createdBy: user.name,
      }).catch((e) => console.error('upsertPortalSessionDb:', e.message));
    }
    try {
      await saveRequestDb(user, target);
    } catch (err) {
      console.error('[Portal Link] Failed to persist request to PostgreSQL:', (err as Error).message);
    }
    saveLocalRequestsSnapshot(state.requests);

    await recordAudit(req, user, {
      action: 'CLIENT_PORTAL_LINK_GENERATED',
      objectType: 'ClientPortalSession',
      objectId: target.referenceNumber,
      afterValue: `Expires ${expiresAt}${effectiveEmail ? ` · Client email: ${effectiveEmail}` : ''}`,
    });
    res.status(201).json({
      token,
      expiresAt,
      clientEmail: effectiveEmail ?? '',
      portalUrl: `/?portal=${token}`,
      request: sanitizeRequestForRole(user, target),
    });
  });

  app.post('/api/requests/:id/kyc/portal-email', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.kycRecords[0]) return res.status(404).json({ error: 'Request or KYC record not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (
      !userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner', 'requester', 'fee_earner']) &&
      !canUserAccessMlroStore(user, state.delegations, state.personas)
    ) {
      return res.status(403).json({ error: 'Your role cannot update client portal contact email.' });
    }
    const email = typeof req.body?.clientEmail === 'string' ? req.body.clientEmail.trim().slice(0, 200) : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid client email address.' });
    }
    const kyc = target.kycRecords[0];
    const previous = kyc.externalPortalClientEmail || '-';
    kyc.externalPortalClientEmail = email;
    target.updatedAt = new Date().toISOString();

    const pool = getActiveDbPool();
    if (pool && kyc.externalPortalToken) {
      await updatePortalSessionEmailDb(pool, kyc.externalPortalToken, email).catch((e) =>
        console.error('updatePortalSessionEmailDb:', e.message)
      );
    }
    try {
      await saveRequestDb(user, target);
    } catch (err) {
      console.error('[Portal Email] Failed to persist request to PostgreSQL:', (err as Error).message);
    }
    saveLocalRequestsSnapshot(state.requests);

    await recordAudit(req, user, {
      action: 'CLIENT_PORTAL_EMAIL_UPDATED',
      objectType: 'ClientPortalSession',
      objectId: target.referenceNumber,
      beforeValue: previous,
      afterValue: email,
    });
    res.json({
      ok: true,
      clientEmail: email,
      request: sanitizeRequestForRole(user, target),
    });
  });

  // Public Token-Authenticated Unified Client Portal endpoints (NO internal user header required)
  app.get('/api/portal/:token', async (req: Request, res: Response) => {
    const token = String(req.params.token ?? '').trim();
    if (!token || token.length < 10) return res.status(404).json({ error: 'Invalid portal link.' });

    let target = state.requests.find((r) => r.kycRecords.some((k) => k.externalPortalToken === token));
    let kyc = target?.kycRecords.find((k) => k.externalPortalToken === token);
    let expiresAt = kyc?.externalPortalExpiresAt;
    let status = kyc?.externalPortalStatus ?? 'awaiting_client';

    const pool = getActiveDbPool();
    if (pool) {
      const row = await getPortalSessionDb(pool, token).catch(() => null);
      if (row) {
        expiresAt = new Date(row.expires_at).toISOString();
        status = row.status;
        if (!target) {
          target = state.requests.find((r) => r.id === row.request_id);
          kyc = target?.kycRecords.find((k) => k.id === row.kyc_id) ?? target?.kycRecords[0];
        }
      }
    }

    if (!target || !kyc) return res.status(404).json({ error: 'Portal link not found or revoked.' });
    if (expiresAt && new Date(expiresAt).getTime() < Date.now()) {
      return res.status(410).json({ error: 'This secure portal link has expired. Please request a new link.' });
    }

    const clientParty = state.parties.find((p) => p.id === kyc!.clientPartyId);
    // Return strictly client-facing data (zero internal conflicts/risk/MLRO info!)
    res.json({
      token,
      referenceNumber: target.referenceNumber,
      matterTitle: target.title,
      clientName: kyc.clientName,
      status: kyc.tippingOffNeutralStatus ? 'under_review' : status,
      expiresAt,
      uaePassVerified: Boolean(kyc.uaePassVerified),
      uaePassRef: kyc.uaePassRef,
      sourceOfFunds: kyc.sourceOfFunds,
      sourceOfWealth: kyc.sourceOfWealth,
      uboList: (clientParty?.ownersAndDirectors ?? []).map((o) => ({
        nameEn: o.nameEn,
        role: o.role,
        ownershipPct: o.ownershipPct,
      })),
      engagementStatus: target.engagement.status,
      engagementLetterPreview: target.engagement.generatedLetterBody ?? null,
      retainerAmountAed: target.engagement.retainerAmountAed,
      retainerPaymentStatus: target.engagement.retainerPaymentStatus ?? 'pending',
    });
  });

  app.post('/api/portal/:token/submit', async (req: Request, res: Response) => {
    const token = String(req.params.token ?? '').trim();
    if (!token || token.length < 10) return res.status(404).json({ error: 'Invalid portal link.' });
    let target = state.requests.find((r) => r.kycRecords.some((k) => k.externalPortalToken === token));
    let kyc = target?.kycRecords.find((k) => k.externalPortalToken === token);
    let expiresAt = kyc?.externalPortalExpiresAt;

    const poolLookup = getActiveDbPool();
    if (poolLookup) {
      const dbSession = await getPortalSessionDb(poolLookup, token).catch(() => null);
      if (dbSession) {
        expiresAt = new Date(dbSession.expires_at).toISOString();
        if (!target) {
          target = state.requests.find((r) => r.id === dbSession.request_id);
          kyc = target?.kycRecords.find((k) => k.id === dbSession.kyc_id) ?? target?.kycRecords[0];
        }
      }
    }

    if (!target || !kyc) return res.status(404).json({ error: 'Portal link not found.' });
    if (expiresAt && new Date(expiresAt).getTime() < Date.now()) {
      return res.status(410).json({ error: 'Portal link has expired.' });
    }

    const uploaded: Array<{ docId?: string; fileName: string; storagePath: string; uploadedAt: string }> = [];
    const mirrorPortalFile = async (saved: ReturnType<typeof savePrivateFile>) => {
      const clientLink = target.parties.find((p) => p.relationship === 'client') ?? target.parties[0];
      const clientParty = clientLink ? state.parties.find((p) => p.id === clientLink.partyId) : undefined;
      const archiveYear = new Date().getUTCFullYear();
      const nbiArchiveCode = clientParty
        ? await assignNbiArchiveCodeIdempotent(clientParty, getActiveDbPool(), state.parties)
        : target.nbiArchiveCode || 'NBI-Arc 001';
      const folderPath = buildNbiSharePointFolderPath({
        nbiArchiveCode,
        clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
        requestCode: target.referenceNumber,
        year: archiveYear,
      });
      let effectivePath = saved.storagePath;
      let spUrl: string | undefined = buildSharePointFolderWebUrl(folderPath);
      let spDrivePath: string | undefined;
      let spItemId: string | undefined;
      if (getSharePointConfigStatus().configured && state.vendorStatus.sharePointAvailable) {
        const spRes = await uploadFileToSharePointFolder({
          referenceNumber: target.referenceNumber,
          fileName: saved.fileName,
          content: saved.buffer,
          folderPath,
          nbiArchiveCode,
          clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
          archiveYear,
        });
        if (spRes.ok && spRes.webUrl) {
          effectivePath = spRes.webUrl;
          spUrl = spRes.webUrl;
          spDrivePath = spRes.drivePath;
          spItemId = spRes.itemId;
        }
      }
      const mimeType = inferMimeType(saved.fileName);
      const extracted = await extractKycDocumentFields({
        fileName: saved.fileName,
        buffer: saved.buffer,
        mimeType,
      });
      const docId = `kdoc-${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const docSavedToDb = await saveDocRecord({
        id: docId,
        requestId: target.id,
        kycId: kyc.id,
        fileName: saved.fileName,
        mimeType,
        sizeBytes: saved.sizeBytes,
        sha256: saved.sha256,
        source: 'client_portal',
        privateStorageKey: saved.storagePath.replace('private://portal/', ''),
        sharepointUrl: spUrl,
        sharepointDrivePath: spDrivePath,
        nbiArchiveCode,
        sharepointFolderPath: folderPath,
        sharepointItemId: spItemId,
        archiveYear,
        hasLocalPreview: true,
        docType: extracted.docType,
        holderName: extracted.holderName || undefined,
        documentNumber: extracted.documentNumber || undefined,
        issueDate: extracted.issueDate || undefined,
        expiryDate: extracted.expiryDate || undefined,
        issuingCountry: extracted.issuingCountry || undefined,
        extractionStatus: extracted.status,
        extractionNote: extracted.note,
        extractedJson: extracted.rawJson,
        reviewStatus: 'pending_review',
        uploadedBy: `${kyc.clientName} (Client Portal)`,
        uploadedAt: nowIso,
        updatedAt: nowIso,
      }).catch((err) => {
        console.error('[Portal Upload] saveDocRecord failed:', (err as Error).message);
        if (isPostgresOnlyMode()) throw err;
        return false;
      });
      if (docSavedToDb) {
        await saveDocBlob(docId, target.id, mimeType, saved.sizeBytes, saved.buffer);
      }
      return { docId, fileName: saved.fileName, storagePath: effectivePath, uploadedAt: nowIso };
    };
    try {
      if (req.body?.idDocFileName && req.body?.idDocBase64) {
        const saved = savePrivateFile(`portal-id-${target.id}`, String(req.body.idDocFileName), String(req.body.idDocBase64));
        uploaded.push(await mirrorPortalFile(saved));
      }
      if (req.body?.sofDocFileName && req.body?.sofDocBase64) {
        const saved = savePrivateFile(`portal-sof-${target.id}`, String(req.body.sofDocFileName), String(req.body.sofDocBase64));
        uploaded.push(await mirrorPortalFile(saved));
      }
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }

    if (req.body?.sourceOfFunds) kyc.sourceOfFunds = String(req.body.sourceOfFunds);
    if (req.body?.sourceOfWealth) kyc.sourceOfWealth = String(req.body.sourceOfWealth);
    if (req.body?.documentExpiryDate) kyc.documentExpiryDate = String(req.body.documentExpiryDate);
    if (req.body?.uaePassConfirm) {
      kyc.uaePassVerified = true;
      kyc.uaePassRef = `UAEPASS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    }
    if (req.body?.uboConfirmed) kyc.uboVerified = true;
    if (uploaded.length > 0) {
      kyc.sofUploadedFiles = [...(kyc.sofUploadedFiles ?? []), ...uploaded];
    }
    if (req.body?.signEngagement && target.engagement.status !== 'signed') {
      target.engagement.status = 'signed';
      target.engagement.signedAt = new Date().toISOString();
      updateGateStatus(target, 'G6', 'passed', `${kyc.clientName} (Client Portal e-Sign)`, 'Signed via Unified Client Portal');
      target.state = 'Opening';
      updateGateStatus(target, 'G7', 'in_progress', 'Finance and IT');
    }
    if (req.body?.confirmRetainerPayment) {
      target.engagement.retainerPaymentStatus = 'received';
    }

    kyc.externalPortalStatus = 'submitted';
    kyc.cddStatus = kyc.cddStatus === 'not_started' || kyc.cddStatus === 'external_sent' ? 'evidence_collected' : kyc.cddStatus;
    target.updatedAt = new Date().toISOString();

    const pool = getActiveDbPool();
    if (pool) {
      await upsertPortalSessionDb(pool, {
        token,
        requestId: target.id,
        kycId: kyc.id,
        clientName: kyc.clientName,
        clientEmail: kyc.externalPortalClientEmail,
        status: 'submitted',
        expiresAt: kyc.externalPortalExpiresAt ?? new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        uaePassVerified: kyc.uaePassVerified,
        uaePassRef: kyc.uaePassRef,
        submission: {
          sourceOfFunds: kyc.sourceOfFunds,
          sourceOfWealth: kyc.sourceOfWealth,
          uboConfirmed: Boolean(req.body?.uboConfirmed),
        },
        uploadedFiles: uploaded,
        submittedAt: new Date().toISOString(),
        createdBy: 'Client Portal',
      }).catch((e) => console.error('portal submit persist:', e.message));
    }

    const systemActor = state.personas.find((p) => userHasRole(p, 'kyc_analyst')) ?? state.personas[0];
    try {
      await saveRequestDb(systemActor, target);
    } catch (err) {
      console.error('[Portal Submit] Failed to persist request to PostgreSQL:', (err as Error).message);
    }
    saveLocalRequestsSnapshot(state.requests);
    await recordAudit(req, systemActor, {
      action: 'CLIENT_PORTAL_SUBMITTED',
      objectType: 'ClientPortalSession',
      objectId: target.referenceNumber,
      afterValue: `UAE Pass: ${Boolean(kyc.uaePassVerified)} | Files: ${uploaded.length} | e-Sign: ${Boolean(req.body?.signEngagement)}`,
    });

    res.json({
      ok: true,
      status: 'submitted',
      uaePassVerified: Boolean(kyc.uaePassVerified),
      uaePassRef: kyc.uaePassRef,
      uploadedFiles: uploaded.map((u) => u.fileName),
      engagementStatus: target.engagement.status,
    });
  });

  // Versioned Process Trigger Rules CRUD
  app.post('/api/config/process-rules', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, GC, or IT Admin may modify Process Trigger Rules.' });
    }
    const processName = String(req.body?.processName ?? '').trim();
    if (!processName) return res.status(400).json({ error: 'Process name is required.' });
    const rule: ProcessTriggerRule = {
      id: `RULE-${String(state.processRules.length + 1).padStart(2, '0')}`,
      version: 'v1.0',
      processName,
      runsWhen: String(req.body?.runsWhen ?? '').trim() || 'Always',
      exitCondition: String(req.body?.exitCondition ?? '').trim() || 'Completed',
      ownerRole: String(req.body?.ownerRole ?? 'Compliance').trim(),
      exceptionRoute: String(req.body?.exceptionRoute ?? 'Escalate to GC').trim(),
      active: true,
      approvedBy: user.name,
    };
    state.processRules.push(rule);
    const pool = getActiveDbPool();
    if (pool) await upsertProcessRuleDb(pool, rule).catch((e) => console.error('upsertProcessRuleDb:', e.message));
    await recordAudit(req, user, {
      action: 'PROCESS_RULE_ADDED',
      objectType: 'ProcessTriggerRule',
      objectId: `${rule.id} (${rule.version})`,
      afterValue: rule.processName,
    });
    res.status(201).json(rule);
  });

  app.patch('/api/config/process-rules/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, GC, or IT Admin may update Process Trigger Rules.' });
    }
    const rule = state.processRules.find((r) => r.id === req.params.id);
    if (!rule) return res.status(404).json({ error: 'Process rule not found' });
    const verNum = Number(rule.version.replace(/[^0-9.]/g, '')) || 1;
    rule.version = `v${(verNum + 0.1).toFixed(1)}`;
    if (req.body?.runsWhen !== undefined) rule.runsWhen = String(req.body.runsWhen).trim();
    if (req.body?.exitCondition !== undefined) rule.exitCondition = String(req.body.exitCondition).trim();
    if (req.body?.ownerRole !== undefined) rule.ownerRole = String(req.body.ownerRole).trim();
    if (req.body?.exceptionRoute !== undefined) rule.exceptionRoute = String(req.body.exceptionRoute).trim();
    if (typeof req.body?.active === 'boolean') rule.active = req.body.active;
    rule.approvedBy = user.name;

    const pool = getActiveDbPool();
    if (pool) await upsertProcessRuleDb(pool, rule).catch((e) => console.error('upsertProcessRuleDb:', e.message));
    await recordAudit(req, user, {
      action: 'PROCESS_RULE_VERSION_UPDATED',
      objectType: 'ProcessTriggerRule',
      objectId: `${rule.id} (${rule.version})`,
      afterValue: `active=${rule.active} | ${rule.runsWhen}`,
    });
    res.json(rule);
  });

  // -------------------------------------------------------------------------
  // PHASE 6: Engagement Letters, OCG -> 3E Billing Rules & Integration Hub Orchestrator
  // -------------------------------------------------------------------------

  app.post('/api/requests/:id/engagement/generate', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot generate engagement letters.' });
    }
    const kind = req.body?.kind ?? (target.jointClients ? 'joint_engagement' : 'engagement');
    const tpl =
      extra.engagementTemplates.find((t) => t.id === req.body?.templateId) ??
      extra.engagementTemplates.find((t) => t.kind === kind && t.active) ??
      extra.engagementTemplates[0];
    if (!tpl) return res.status(404).json({ error: 'No engagement template configured.' });
    const clientName = target.kycRecords.map((k) => k.clientName).join(' & ') || target.title;
    const body = renderEngagementLetter(tpl, target, clientName);
    target.engagement.templateName = tpl.name;
    target.engagement.templateVersion = tpl.version;
    target.engagement.generatedLetterBody = body;
    target.engagement.status = kind === 'non_engagement' ? target.engagement.status : 'drafted';
    if (kind === 'non_engagement') {
      target.engagement.nonEngagementLetterStatus = 'drafted';
    }
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'ENGAGEMENT_LETTER_GENERATED',
      objectType: 'EngagementRecord',
      objectId: target.referenceNumber,
      afterValue: `${tpl.name} (${tpl.version})`,
    });
    res.json({ letterBody: body, template: tpl, request: sanitizeRequestForRole(user, target) });
  });

  app.post('/api/requests/:id/engagement/ocg', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (!userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'conflicts_counsel'])) {
      return res.status(403).json({ error: 'Only Finance, Partner, Conflicts Counsel, Compliance/MLRO, or GC may capture OCG billing rules.' });
    }
    const ocg = {
      rateCaps: String(req.body?.rateCaps ?? '').trim() || 'Standard rack rates',
      billingFrequency: (['monthly', 'quarterly', 'milestone'].includes(req.body?.billingFrequency)
        ? req.body.billingFrequency
        : 'monthly') as 'monthly' | 'quarterly' | 'milestone',
      staffingRestrictions: String(req.body?.staffingRestrictions ?? '').trim() || 'None specified',
      ebillingCodes: String(req.body?.ebillingCodes ?? '').trim() || 'UTBMS-STD',
      renewalDate: req.body?.renewalDate ? String(req.body.renewalDate) : undefined,
      notes: req.body?.notes ? String(req.body.notes) : undefined,
    };
    target.engagement.ocgRules = ocg;
    target.engagement.outsideCounselGuidelines = `Rate caps: ${ocg.rateCaps} | Billing: ${ocg.billingFrequency} | e-Billing: ${ocg.ebillingCodes}`;
    target.updatedAt = new Date().toISOString();

    const obl: OcgObligation = {
      id: `ocg-${crypto.randomUUID().slice(0, 6)}`,
      requestId: target.id,
      referenceNumber: target.referenceNumber,
      clientName: target.kycRecords[0]?.clientName ?? target.title,
      obligation: `OCG: ${ocg.rateCaps} (${ocg.billingFrequency}, ${ocg.ebillingCodes})`,
      category: 'billing_ocg',
      dueDate: ocg.renewalDate ?? new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString().slice(0, 10),
      status: 'active',
      ownerName: user.name,
      updatedAt: new Date().toISOString(),
    };
    extra.ocgObligations.unshift(obl);
    const pool = getActiveDbPool();
    if (pool) await upsertOcgObligationDb(pool, obl).catch((e) => console.error('upsertOcgObligationDb:', e.message));
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'OCG_BILLING_RULES_CAPTURED',
      objectType: 'EngagementRecord',
      objectId: target.referenceNumber,
      afterValue: target.engagement.outsideCounselGuidelines,
    });
    res.json({ ok: true, ocg, obligation: obl, request: sanitizeRequestForRole(user, target) });
  });

  app.post('/api/requests/:id/engagement/non-engagement', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['responsible_partner', 'general_counsel', 'management_committee', 'conflicts_counsel'])) {
      return res.status(403).json({ error: 'Only Partner, GC, Conflicts Counsel, or Committee can approve a Non-Engagement Letter.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    target.engagement.nonEngagementLetterStatus = 'approved';
    target.engagement.nonEngagementApprovedBy = user.name;
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'NON_ENGAGEMENT_LETTER_APPROVED',
      objectType: 'EngagementRecord',
      objectId: target.referenceNumber,
      afterValue: `Approved by ${user.name}; parties remain indexed for conflicts.`,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  // G7 Orchestration across iManage (Wall First) -> SharePoint (Sites.Selected) -> Elite 3E (Idempotent)
  app.post('/api/integrations/g7-orchestrate/:requestId', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['finance', 'it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Finance, IT Admin, Compliance/MLRO, or GC can trigger G7 matter provisioning.' });
    }
    const target = state.requests.find((r) => r.id === req.params.requestId);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    const wall = state.ethicalWalls.find((w) => w.requestId === target.id && w.status === 'active');
    const corrId = `corr-g7-${crypto.randomUUID().slice(0, 8)}`;
    const pool = getActiveDbPool();
    const g7Keys = buildUnifiedG7IdempotencyKeys(target.id);
    const clientPartyForPayload = state.parties.find(
      (p) => p.id === target.parties.find((l) => l.relationship === 'client')?.partyId
    );
    const mappedPayloads = buildUnifiedG7OutboundPayloads(target, clientPartyForPayload);

    const existingImJob = findCompletedG7JobByKeys(
      state.integrationJobs,
      g7Keys.iManage,
      g7Keys.legacyIManage
    );
    const imKey = existingImJob?.idempotencyKey ?? g7Keys.iManage;
    const imReceipt = await executeIManageProvisionAdapter({
      idempotencyKey: imKey,
      correlationId: corrId,
      referenceNumber: target.referenceNumber,
      matterTitle: target.title,
      clientNumber: target.threeEClientNumber,
      matterNumber: target.threeEMatterNumber,
      wallRequired: Boolean(wall),
      excludedUserIds: wall?.excludedUserIds ?? [],
      memberUserIds: wall?.memberUserIds ?? [],
      vendorAvailable: state.vendorStatus.iManageAvailable,
      existingWorkspaceId: target.imanageWorkspaceId ?? (existingImJob?.receipt?.externalId ? String(existingImJob.receipt.externalId) : undefined),
    });

    const existingSpJob = findCompletedG7JobByKeys(
      state.integrationJobs,
      g7Keys.sharePoint,
      g7Keys.legacySharePoint
    );
    const spKey = existingSpJob?.idempotencyKey ?? g7Keys.sharePoint;
    const spReceipt = await executeSharePointArchiveAdapter({
      idempotencyKey: spKey,
      correlationId: corrId,
      referenceNumber: target.referenceNumber,
      archivedArtifacts: ['KYC Pack', 'Approvals', 'Engagement Letter', 'Conflicts Snapshot'],
      vendorAvailable: state.vendorStatus.sharePointAvailable,
    });

    const existing3eJob = findCompletedG7JobByKeys(
      state.integrationJobs,
      g7Keys.elite3e,
      g7Keys.legacyElite3e
    );
    const threeEKey = existing3eJob?.idempotencyKey ?? g7Keys.elite3e;
    const threeEReceipt = runElite3EMatterOpenAdapter({
      idempotencyKey: threeEKey,
      correlationId: corrId,
      referenceNumber: target.referenceNumber,
      existingReceipt: existing3eJob?.receipt?.externalId
        ? {
            externalId: String(existing3eJob.receipt.externalId),
            verificationReceipt: String(existing3eJob.receipt.verificationReceipt ?? ''),
          }
        : undefined,
      vendorAvailable: state.vendorStatus.threeEAvailable,
      threeEClientNumber: target.threeEClientNumber,
    });

    const payloadBySystem: Record<string, Record<string, unknown>> = {
      iManage: {
        requestId: target.id,
        referenceNumber: target.referenceNumber,
        categoryVersionId: mappedPayloads.versionId,
        versionLabel: mappedPayloads.versionLabel,
        mapped: mappedPayloads.systems.imanage,
      },
      SharePoint: {
        requestId: target.id,
        referenceNumber: target.referenceNumber,
        categoryVersionId: mappedPayloads.versionId,
        versionLabel: mappedPayloads.versionLabel,
        mapped: mappedPayloads.systems.sharepoint,
      },
      'Elite 3E': {
        requestId: target.id,
        referenceNumber: target.referenceNumber,
        categoryVersionId: mappedPayloads.versionId,
        versionLabel: mappedPayloads.versionLabel,
        mapped: mappedPayloads.systems.elite_3e,
        proposedFieldUpdates: mappedPayloads.proposedFieldUpdates,
      },
    };

    const upsertJob = async (r: typeof imReceipt, op: string) => {
      const existing = state.integrationJobs.find((j) => j.idempotencyKey === r.idempotencyKey);
      const jobPayload = payloadBySystem[r.targetSystem] ?? {
        requestId: target.id,
        referenceNumber: target.referenceNumber,
      };
      const job: IntegrationJob = existing
        ? {
            ...existing,
            attempts: existing.attempts + 1,
            status: r.ok ? 'completed' : 'dead_letter',
            deadLetterReason: r.error,
            lastError: r.error,
            payload: jobPayload,
            receipt: r.ok ? { ...r } : existing.receipt,
          }
        : {
            id: `int-${crypto.randomUUID().slice(0, 6)}`,
            correlationId: r.correlationId,
            idempotencyKey: r.idempotencyKey,
            system: r.targetSystem,
            operation: op,
            requestRef: target.referenceNumber,
            status: r.ok ? 'completed' : 'dead_letter',
            attempts: 1,
            deadLetterReason: r.error,
            lastError: r.error,
            payload: jobPayload,
            receipt: { ...r },
            createdAt: r.timestampUtc,
            mockNote: r.detail,
          };
      if (!existing) state.integrationJobs.unshift(job);
      else Object.assign(existing, job);
      if (pool) await upsertIntegrationJobDb(pool, job).catch((e) => console.error('upsertIntegrationJobDb:', e.message));
      return job;
    };

    const iManageEnabled = isIManageIntegrationEnabled();
    const jobs: IntegrationJob[] = [];
    if (iManageEnabled) {
      jobs.push(await upsertJob(imReceipt, 'ProvisionWorkspaceAndEthicalWall'));
    }
    jobs.push(await upsertJob(spReceipt, 'ArchiveCompliancePackSitesSelected'));
    jobs.push(await upsertJob(threeEReceipt, 'CreateOrReuseClientAndMatter3E'));

    if (iManageEnabled && imReceipt.ok && imReceipt.externalId) target.imanageWorkspaceId = imReceipt.externalId;
    if (spReceipt.ok && spReceipt.externalId) target.sharePointFolderUrl = spReceipt.externalId;
    if (threeEReceipt.ok && threeEReceipt.externalId) target.threeEMatterNumber = threeEReceipt.externalId;
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'G7_INTEGRATION_ORCHESTRATION_RUN',
      objectType: 'IntegrationJob',
      objectId: target.referenceNumber,
      afterValue: `iManage=${iManageEnabled ? imReceipt.ok : 'deactivated'} SP=${spReceipt.ok} 3E=${threeEReceipt.ok}${threeEReceipt.deduplicated ? '(dedup)' : ''} ver=${mappedPayloads.versionLabel ?? 'legacy'} mappedFields=${mappedPayloads.mappedFieldCount}`,
    });

    res.json({
      receipts: [imReceipt, spReceipt, threeEReceipt],
      jobs,
      mappedPayloads,
      idempotencyKeys: {
        iManage: imKey,
        sharePoint: spKey,
        elite3e: threeEKey,
      },
      request: sanitizeRequestForRole(user, target),
    });
  });

  app.post('/api/integrations/jobs/:id/retry', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['finance', 'it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Finance, IT Admin, Compliance/MLRO, or GC can retry integration jobs.' });
    }
    const job = state.integrationJobs.find((j) => j.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Integration job not found' });
    const targetRef = job.requestRef ?? 'NBI-UNKNOWN';
    let ok = true;
    let detail = '';
    if (job.system === 'Elite 3E') {
      const r = runElite3EMatterOpenAdapter({
        idempotencyKey: job.idempotencyKey,
        correlationId: job.correlationId,
        referenceNumber: targetRef,
        existingReceipt:
          job.status === 'completed' && job.receipt?.externalId
            ? { externalId: String(job.receipt.externalId), verificationReceipt: String(job.receipt.verificationReceipt ?? '') }
            : undefined,
        vendorAvailable: state.vendorStatus.threeEAvailable,
      });
      ok = r.ok;
      detail = r.detail;
      job.receipt = { ...r };
      job.deadLetterReason = r.error;
    } else if (job.system === 'iManage') {
      const linkedReq = state.requests.find((r) => r.referenceNumber === targetRef);
      const linkedWall = linkedReq
        ? state.ethicalWalls.find((w) => w.requestId === linkedReq.id && w.status === 'active')
        : undefined;
      const r = await executeIManageProvisionAdapter({
        idempotencyKey: job.idempotencyKey,
        correlationId: job.correlationId,
        referenceNumber: targetRef,
        matterTitle: linkedReq?.title,
        clientNumber: linkedReq?.threeEClientNumber,
        matterNumber: linkedReq?.threeEMatterNumber,
        wallRequired: linkedReq ? Boolean(linkedWall) : true,
        excludedUserIds: linkedWall?.excludedUserIds ?? [],
        memberUserIds: linkedWall?.memberUserIds ?? [],
        vendorAvailable: state.vendorStatus.iManageAvailable,
        existingWorkspaceId:
          linkedReq?.imanageWorkspaceId ??
          (job.receipt?.externalId ? String(job.receipt.externalId) : undefined),
      });
      ok = r.ok;
      detail = r.detail;
      job.receipt = { ...r };
      job.deadLetterReason = r.error;
    } else {
      const r = await executeSharePointArchiveAdapter({
        idempotencyKey: job.idempotencyKey,
        correlationId: job.correlationId,
        referenceNumber: targetRef,
        archivedArtifacts: ['Retry Archive'],
        vendorAvailable: state.vendorStatus.sharePointAvailable,
      });
      ok = r.ok;
      detail = r.detail;
      job.receipt = { ...r };
      job.deadLetterReason = r.error;
    }
    job.attempts += 1;
    job.status = ok ? 'completed' : 'dead_letter';
    job.lastError = ok ? undefined : job.deadLetterReason;
    job.mockNote = detail || job.mockNote;
    const pool = getActiveDbPool();
    if (pool) await upsertIntegrationJobDb(pool, job).catch(() => {});
    await recordAudit(req, user, {
      action: 'INTEGRATION_JOB_RETRIED',
      objectType: 'IntegrationJob',
      objectId: job.id,
      afterValue: `attempt=${job.attempts} status=${job.status}`,
    });
    res.json(job);
  });

  // -------------------------------------------------------------------------
  // PHASE 7: Post-Opening Lifecycle, Firm-Wide Dashboard, Evidence Pack & Acceptance Suite
  // -------------------------------------------------------------------------

  app.get('/api/lifecycle/overview', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const visibleRequests = state.requests.filter((r) =>
      canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)
    );
    const visibleRequestIds = new Set(visibleRequests.map((r) => r.id));
    const walledClientNums = new Set<string>();
    for (const r of state.requests) {
      if (isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)) {
        if (r.threeEClientNumber) walledClientNums.add(r.threeEClientNumber.toLowerCase());
      }
    }

    const riskDist = { Low: 0, Medium: 0, High: 0, Unrated: 0 };
    const geoMap = new Map<string, { jurisdiction: string; count: number; highRisk: number; requestIds: string[] }>();
    let expiringKycCount = 0;
    const in30Days = Date.now() + 30 * 24 * 3600 * 1000;

    for (const r of visibleRequests) {
      const band = r.riskAssessment?.effectiveBand;
      if (band === 'Low' || band === 'Medium' || band === 'High') riskDist[band]++;
      else riskDist.Unrated++;

      const cur = geoMap.get(r.jurisdiction) ?? { jurisdiction: r.jurisdiction, count: 0, highRisk: 0, requestIds: [] };
      cur.count++;
      if (band === 'High') cur.highRisk++;
      cur.requestIds.push(r.id);
      geoMap.set(r.jurisdiction, cur);

      for (const k of r.kycRecords) {
        if (k.documentExpiryDate && new Date(k.documentExpiryDate).getTime() <= in30Days) {
          expiringKycCount++;
        }
      }
    }

    const dlqCount = state.integrationJobs.filter((j) => j.status === 'dead_letter' || j.status === 'held_vendor_unavailable').length;

    // Real Elite 3E Listing KYC/Expiry & PEP risk summary (Ethical Wall-safe)
    let listing = getListingStoreSnapshot();
    if (listing.clients.length === 0) {
      const pool = getActiveDbPool();
      if (pool) {
        await loadListingFromDb(pool).catch(() => null);
        listing = getListingStoreSnapshot();
      }
    }
    const entityByIdx = new Map(listing.entities.map((e) => [e.ent_index, e]));
    const clientByIdx = new Map(listing.clients.map((c) => [c.client_index, c]));
    const life3E = await loadLifecycleThreeEState(getActiveDbPool());

    let activeClients = 0;
    let closedClients = 0;
    let pepCount = 0;
    const expiryBreakdown = { expired: 0, thisMonth: 0, nextMonth: 0, valid: 0, noExpiry: 0 };
    const riskClients: Array<{
      clientIndex: number;
      clientNumber: string;
      displayName: string;
      clientType: 'Person' | 'Organization';
      docType: 'Passport / ID' | 'Trade License / CR';
      partnerName: string;
      isActive: boolean;
      pep: 'Yes' | 'No' | 'Unknown';
      expiryDate: string | null;
      expiryStatus: string;
      daysUntilExpiry: number | null;
      kycFlag: string;
    }> = [];
    const threeEPeriodicReviews: Array<{
      clientIndex: number;
      clientNumber: string;
      entityNo: number | null;
      displayName: string;
      clientType: 'Person' | 'Organization';
      docType: 'Passport / ID' | 'Trade License / CR';
      docNumber: string | null;
      expiryDate: string | null;
      expiryStatus: string;
      daysUntilExpiry: number | null;
      pep: 'Yes' | 'No' | 'Unknown';
      isActive: boolean;
      partnerName: string;
      kycFlag: string;
      recommendedCadenceMonths: 12 | 24 | 36;
      reviewStatus: 'pending' | 'scheduled' | 'completed';
      outcome: 're_accept' | 'restrict' | 'exit' | null;
      notes: string;
      reviewedBy: string | null;
      reviewedAt: string | null;
    }> = [];

    for (const c of listing.clients) {
      if (c.is_active) activeClients++;
      else closedClients++;
      if (walledClientNums.has(c.number.toLowerCase())) continue;
      const ent = c.entity_no !== null ? entityByIdx.get(c.entity_no) : undefined;
      const clientType: 'Person' | 'Organization' =
        ent?.kind ?? ((c.cli_type || '').toLowerCase().includes('per') ? 'Person' : 'Organization');
      const docType: 'Passport / ID' | 'Trade License / CR' =
        clientType === 'Person' ? 'Passport / ID' : 'Trade License / CR';
      const resolvedExpiry = resolveEntityExpiryDate(ent);
      const exp = classifyDubaiExpiry(resolvedExpiry);
      if (exp.status === 'expired') expiryBreakdown.expired++;
      else if (exp.status === 'this_month') expiryBreakdown.thisMonth++;
      else if (exp.status === 'next_month') expiryBreakdown.nextMonth++;
      else if (exp.status === 'valid') expiryBreakdown.valid++;
      else expiryBreakdown.noExpiry++;

      const isPep = ent?.pep === 'Yes';
      if (isPep) pepCount++;

      let kycFlag = 'Current';
      let recommendedCadenceMonths: 12 | 24 | 36 = 36;
      if (exp.status === 'expired') {
        kycFlag = isPep ? 'PEP · Expired Doc' : 'Expired Doc - Refresh';
        recommendedCadenceMonths = 12;
      } else if (isPep) {
        kycFlag = 'PEP - EDD Required';
        recommendedCadenceMonths = 12;
      } else if (exp.status === 'this_month' || exp.status === 'next_month') {
        kycFlag = exp.status === 'this_month' ? 'Expiring This Month' : 'Expiring Next Month';
        recommendedCadenceMonths = 12;
      } else if (exp.status === 'no_expiry') {
        kycFlag = 'Missing Expiry Date';
        recommendedCadenceMonths = 24;
      }

      if (isPep || exp.status === 'expired' || exp.status === 'this_month' || exp.status === 'next_month') {
        riskClients.push({
          clientIndex: c.client_index,
          clientNumber: c.number,
          displayName: c.display_name,
          clientType,
          docType,
          partnerName: c.partner_name || '-',
          isActive: c.is_active,
          pep: ent?.pep ?? 'Unknown',
          expiryDate: resolvedExpiry,
          expiryStatus: exp.status,
          daysUntilExpiry: exp.daysUntilExpiry,
          kycFlag,
        });
      }

      const savedRev = life3E.reviews[String(c.client_index)];
      threeEPeriodicReviews.push({
        clientIndex: c.client_index,
        clientNumber: c.number,
        entityNo: c.entity_no,
        displayName: c.display_name,
        clientType,
        docType,
        docNumber: (clientType === 'Person' ? ent?.ss_number : ent?.cr_number) ?? null,
        expiryDate: resolvedExpiry,
        expiryStatus: exp.status,
        daysUntilExpiry: exp.daysUntilExpiry,
        pep: ent?.pep ?? 'Unknown',
        isActive: c.is_active,
        partnerName: c.partner_name || '-',
        kycFlag,
        recommendedCadenceMonths,
        reviewStatus: savedRev?.status ?? 'pending',
        outcome: savedRev?.outcome ?? null,
        notes: savedRev?.notes ?? '',
        reviewedBy: savedRev?.reviewedBy ?? null,
        reviewedAt: savedRev?.reviewedAt ?? null,
      });
    }

    const riskRank = (r: { pep: string; expiryStatus: string }) =>
      r.expiryStatus === 'expired' && r.pep === 'Yes'
        ? 0
        : r.expiryStatus === 'expired'
          ? 1
          : r.pep === 'Yes'
            ? 2
            : r.expiryStatus === 'this_month'
              ? 3
              : r.expiryStatus === 'next_month'
                ? 4
                : r.expiryStatus === 'no_expiry'
                  ? 5
                  : 6;

    riskClients.sort((a, b) => {
      const d = riskRank(a) - riskRank(b);
      if (d !== 0) return d;
      return (a.daysUntilExpiry ?? 99999) - (b.daysUntilExpiry ?? 99999);
    });
    threeEPeriodicReviews.sort((a, b) => {
      const d = riskRank(a) - riskRank(b);
      if (d !== 0) return d;
      return (a.daysUntilExpiry ?? 99999) - (b.daysUntilExpiry ?? 99999);
    });

    // Existing Elite 3E Matters for Matter Closure (Ethical Wall-filtered)
    const biSnap = loadLocalBusinessIntel();
    const activity = computeMatterActivity(biSnap.matters, biSnap.timecards);
    const activityByMatt = new Map(activity.items.map((it) => [it.mattIndex, it]));
    const threeEMatters = biSnap.matters
      .map((m) => {
        const cli = m.clientIndex !== null ? clientByIdx.get(m.clientIndex) : undefined;
        const clientNumber = cli?.number ?? null;
        if (clientNumber && walledClientNums.has(clientNumber.toLowerCase())) return null;
        const act = activityByMatt.get(m.mattIndex);
        const closure = life3E.closures[String(m.mattIndex)];
        return {
          mattIndex: m.mattIndex,
          matterNumber: m.matterNumber,
          displayName: m.displayName,
          clientIndex: m.clientIndex,
          clientNumber,
          clientName: cli?.display_name ?? null,
          lastWorkDate: act?.lastWorkDate ?? null,
          daysSinceLastWork: act?.daysSinceLastWork ?? null,
          isDormant: act?.isDormant ?? false,
          closedAt: closure?.closedAt ?? null,
          closedBy: closure?.closedBy ?? null,
          retentionAnchorDate: closure?.retentionAnchorDate ?? null,
          retentionYears: closure?.retentionYears ?? 5,
          legalHold: closure?.legalHold ?? false,
          closureNotes: closure?.notes ?? '',
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => {
        if (Boolean(a.closedAt) !== Boolean(b.closedAt)) return a.closedAt ? 1 : -1;
        if (a.isDormant !== b.isDormant) return a.isDormant ? -1 : 1;
        return (b.daysSinceLastWork ?? 999999) - (a.daysSinceLastWork ?? 999999);
      });

    const bridgerMonitoringAlerts = life3E.bridgerAlerts
      .filter((a) => !a.clientNumber || !walledClientNums.has(a.clientNumber.toLowerCase()))
      .sort((a, b) => b.screenedAt.localeCompare(a.screenedAt));

    const previewCfg = getElite3EPreviewConfigSummary();
    const bridgerStatus = getBridgerSoapConfigStatus(state.bridgerEnvironment);
    const visibleAlerts = state.monitoringAlerts.filter((a) => visibleRequestIds.has(a.requestId));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      generatedAt: new Date().toISOString(),
      riskDistribution: riskDist,
      jurisdictionHeatmap: [...geoMap.values()].sort((a, b) => b.highRisk - a.highRisk || b.count - a.count),
      slaBreachedCount: visibleRequests.filter((r) => r.slaBreached).length,
      openAlertsCount:
        visibleAlerts.filter((a) => a.status === 'open').length +
        bridgerMonitoringAlerts.filter((a) => a.status !== 'resolved').length,
      monitoringAlerts: visibleAlerts.slice(0, 50),
      bridgerMonitoringAlerts: bridgerMonitoringAlerts.slice(0, 200),
      bridgerConfigured: bridgerStatus.screeningConfigured && bridgerStatus.configured,
      bridgerEnvironment: state.bridgerEnvironment,
      expiringKycCount,
      dlqCount,
      totalJobs: state.integrationJobs.length,
      periodicReviews: extra.periodicReviews.filter((pr) => visibleRequestIds.has(pr.requestId)),
      threeEPeriodicReviews: threeEPeriodicReviews.slice(0, 300),
      threeEMatters: threeEMatters.slice(0, 300),
      ocgObligations: extra.ocgObligations.filter((o) => visibleRequestIds.has(o.requestId)),
      engagementTemplates: extra.engagementTemplates,
      processRuleEvaluations: extra.processRuleEvaluations.filter((e) => visibleRequestIds.has(e.requestId)).slice(0, 60),
      threeEPreviewConfigured: previewCfg.configured,
      threeEInstanceId: previewCfg.instanceId,
      canSyncThreeE: userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel']),
      canTriageAlerts: userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'conflicts_counsel', 'general_counsel']),
      canScreenBridger: userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'it_admin']),
      canManageReviews: userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee']),
      canManageOcg: userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'conflicts_counsel']),
      canCloseMatter: userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner']),
      canRunTests: userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor']),
      threeEListingRisk: {
        hasData: listing.clients.length > 0,
        lastSyncedAt: listing.meta.lastDeltaSyncAt ?? listing.meta.lastFullSyncAt ?? null,
        totalClients: listing.clients.length,
        activeClients,
        closedClients,
        totalEntities: listing.entities.length,
        pepCount,
        expiryBreakdown,
        riskClients: riskClients.slice(0, 200),
      },
    });
  });

  app.post('/api/lifecycle/bridger/screen-clients', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, KYC Analyst, GC, or IT Admin can run Bridger client screening.' });
    }
    const pool = getActiveDbPool();
    let listing = getListingStoreSnapshot();
    if (listing.clients.length === 0 && pool) {
      await loadListingFromDb(pool).catch(() => null);
      listing = getListingStoreSnapshot();
    }
    if (listing.clients.length === 0) {
      return res.status(400).json({ ok: false, error: 'No Elite 3E clients synced yet. Sync Client Listing first.' });
    }

    const walledClientNums = new Set<string>();
    for (const r of state.requests) {
      if (isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests) && r.threeEClientNumber) {
        walledClientNums.add(r.threeEClientNumber.toLowerCase());
      }
    }

    const entityByIdx = new Map(listing.entities.map((e) => [e.ent_index, e]));
    const body = (req.body ?? {}) as {
      scope?: 'risk_only' | 'active' | 'selected';
      clientIndices?: number[];
      maxClients?: number;
    };
    const scope = body.scope === 'active' || body.scope === 'selected' ? body.scope : 'risk_only';
    const maxClients = Math.max(1, Math.min(25, Number(body.maxClients ?? 10)));
    const selectedSet = new Set(Array.isArray(body.clientIndices) ? body.clientIndices.map(Number) : []);

    const candidates = listing.clients
      .filter((c) => !walledClientNums.has(c.number.toLowerCase()))
      .filter((c) => {
        if (scope === 'selected') return selectedSet.has(c.client_index);
        if (scope === 'active') return c.is_active;
        const ent = c.entity_no !== null ? entityByIdx.get(c.entity_no) : undefined;
        const exp = classifyDubaiExpiry(resolveEntityExpiryDate(ent));
        return ent?.pep === 'Yes' || exp.status === 'expired' || exp.status === 'this_month' || exp.status === 'next_month' || c.is_active;
      })
      .sort((a, b) => {
        const ea = a.entity_no !== null ? entityByIdx.get(a.entity_no) : undefined;
        const eb = b.entity_no !== null ? entityByIdx.get(b.entity_no) : undefined;
        const rank = (ent: typeof ea) => {
          const exp = classifyDubaiExpiry(resolveEntityExpiryDate(ent));
          return ent?.pep === 'Yes' ? 0 : exp.status === 'expired' ? 1 : exp.status === 'this_month' ? 2 : 3;
        };
        return rank(ea) - rank(eb);
      })
      .slice(0, maxClients);

    if (candidates.length === 0) {
      return res.json({ ok: true, checkedCount: 0, matchCount: 0, newAlertsCount: 0, alerts: [] });
    }

    const searchEntities = candidates.map((c) => {
      const ent = c.entity_no !== null ? entityByIdx.get(c.entity_no) : undefined;
      const isPerson = ent?.kind === 'Person' || (c.cli_type || '').toLowerCase().includes('per');
      return {
        partyId: `3e:${c.client_index}`,
        recordId: c.client_index,
        name: c.display_name,
        entityType: (isPerson ? 'Individual' : 'Business') as 'Individual' | 'Business',
        role: (isPerson ? 'individual' : 'company') as 'individual' | 'company',
        idNumber: (isPerson ? ent?.ss_number : ent?.cr_number) ?? undefined,
        idType: (isPerson ? 'Passport' : 'BusinessRegistrationNumber') as 'Passport' | 'BusinessRegistrationNumber',
        nationality: ent?.nationality ?? undefined,
      };
    });

    const bridgerRes = await screenEntitiesViaBridgerSoap({
      entities: searchEntities,
      clientReference: `lifecycle-mon-${Date.now()}`,
      writeResultsToDatabase: false,
      environment: state.bridgerEnvironment,
    });

    if (!bridgerRes.ok) {
      await recordAudit(req, user, {
        action: 'BRIDGER_CLIENT_MONITORING_FAILED',
        objectType: 'BridgerMonitoring',
        objectId: state.bridgerEnvironment ?? 'test',
        afterValue: `${bridgerRes.errorCode ?? 'error'}: ${bridgerRes.error ?? 'Unknown error'}`,
      });
      return res.status(bridgerRes.errorCode === 'MissingConfig' ? 400 : 502).json({
        ok: false,
        failClosedHold: bridgerRes.failClosedHold,
        errorCode: bridgerRes.errorCode,
        error: bridgerRes.error || 'Bridger screening request failed.',
        checkedCount: candidates.length,
      });
    }

    const life3E = await loadLifecycleThreeEState(pool);
    const candidateByPartyId = new Map(candidates.map((c) => [`3e:${c.client_index}`, c]));
    let newAlertsCount = 0;

    for (const m of bridgerRes.matches) {
      const cli = candidateByPartyId.get(m.subjectPartyId);
      if (!cli) continue;
      const ent = cli.entity_no !== null ? entityByIdx.get(cli.entity_no) : undefined;
      const isPerson = ent?.kind === 'Person' || (cli.cli_type || '').toLowerCase().includes('per');
      const alertKey = `brg-${crypto
        .createHash('sha256')
        .update(`${cli.client_index}|${m.listSource}|${m.matchedName.toLowerCase()}`)
        .digest('hex')
        .slice(0, 12)}`;
      const existing = life3E.bridgerAlerts.find((a) => a.id === alertKey);
      if (!existing) {
        life3E.bridgerAlerts.unshift({
          id: alertKey,
          clientIndex: cli.client_index,
          clientNumber: cli.number,
          displayName: cli.display_name,
          clientType: isPerson ? 'Person' : 'Organization',
          listSource: m.listSource,
          listName: m.listName,
          matchedName: m.matchedName,
          matchScore: m.matchScore,
          reasonListed: m.reasonListed ?? m.evidenceSummary ?? '',
          resultId: m.resultId ?? null,
          correlationId: bridgerRes.correlationId,
          status: 'open',
          notes: '',
          screenedAt: bridgerRes.screenedAt,
          triagedBy: null,
          triagedAt: null,
        });
        newAlertsCount++;
      } else {
        existing.screenedAt = bridgerRes.screenedAt;
        existing.matchScore = Math.max(existing.matchScore, m.matchScore);
        existing.correlationId = bridgerRes.correlationId;
      }
    }

    await saveLifecycleThreeEState(pool, life3E);
    await recordAudit(req, user, {
      action: 'BRIDGER_CLIENT_MONITORING_RUN',
      objectType: 'BridgerMonitoring',
      objectId: bridgerRes.correlationId,
      afterValue: `scope=${scope} checked=${candidates.length} matches=${bridgerRes.matches.length} newAlerts=${newAlertsCount} search=${bridgerRes.searchNameUsed}`,
    });

    res.json({
      ok: true,
      failClosedHold: false,
      checkedCount: candidates.length,
      matchCount: bridgerRes.matches.length,
      newAlertsCount,
      screenedAt: bridgerRes.screenedAt,
      correlationId: bridgerRes.correlationId,
      searchNameUsed: bridgerRes.searchNameUsed,
      alerts: life3E.bridgerAlerts.slice(0, 100),
    });
  });

  app.post('/api/lifecycle/bridger/alerts/:id/triage', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'conflicts_counsel', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, KYC Analyst, Conflicts Counsel, or GC can triage Bridger alerts.' });
    }
    const pool = getActiveDbPool();
    const life3E = await loadLifecycleThreeEState(pool);
    const alert = life3E.bridgerAlerts.find((a) => a.id === req.params.id);
    if (!alert) return res.status(404).json({ error: 'Bridger monitoring alert not found.' });
    const nextStatus = req.body?.status as 'open' | 'escalated' | 'resolved';
    if (!['open', 'escalated', 'resolved'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Status must be open, escalated, or resolved.' });
    }
    alert.status = nextStatus;
    alert.notes = String(req.body?.notes ?? alert.notes ?? '').slice(0, 500);
    alert.triagedBy = user.name;
    alert.triagedAt = new Date().toISOString();
    await saveLifecycleThreeEState(pool, life3E);
    await recordAudit(req, user, {
      action: `BRIDGER_ALERT_${nextStatus.toUpperCase()}`,
      objectType: 'BridgerMonitoringAlert',
      objectId: alert.id,
      afterValue: `${alert.clientNumber} ${alert.displayName} (${alert.matchedName}) -> ${nextStatus}`,
      reason: alert.notes || undefined,
    });
    res.json(alert);
  });

  app.post('/api/lifecycle/three-e-periodic-reviews/:clientIndex/action', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC, GC, or Management Committee can action 3E periodic reviews.' });
    }
    const clientIndex = Number(req.params.clientIndex);
    if (!Number.isInteger(clientIndex) || clientIndex <= 0) {
      return res.status(400).json({ error: 'Invalid Elite 3E client index.' });
    }
    const action = String(req.body?.action ?? '') as 'schedule' | 're_accept' | 'restrict' | 'exit';
    if (!['schedule', 're_accept', 'restrict', 'exit'].includes(action)) {
      return res.status(400).json({ error: 'Action must be schedule, re_accept, restrict, or exit.' });
    }
    const pool = getActiveDbPool();
    const life3E = await loadLifecycleThreeEState(pool);
    const notes = String(req.body?.notes ?? '').slice(0, 500);
    const now = new Date().toISOString();
    const entry: LifecycleThreeEReviewRecord = {
      clientIndex,
      status: action === 'schedule' ? 'scheduled' : 'completed',
      outcome: action === 'schedule' ? null : action,
      notes,
      reviewedBy: user.name,
      reviewedAt: now,
    };
    life3E.reviews[String(clientIndex)] = entry;
    await saveLifecycleThreeEState(pool, life3E);
    await recordAudit(req, user, {
      action: `THREE_E_PERIODIC_REVIEW_${action.toUpperCase()}`,
      objectType: 'Elite3EClientReview',
      objectId: String(clientIndex),
      afterValue: notes || action,
    });
    res.json(entry);
  });

  app.post('/api/lifecycle/three-e-matter-closure/:mattIndex', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner'])) {
      return res.status(403).json({ error: 'Only Finance, Responsible Partner, Compliance/MLRO, or GC can close an Elite 3E matter.' });
    }
    const mattIndex = Number(req.params.mattIndex);
    if (!Number.isInteger(mattIndex) || mattIndex <= 0) {
      return res.status(400).json({ error: 'Invalid Elite 3E matter index.' });
    }
    const biSnap = loadLocalBusinessIntel();
    const matter = biSnap.matters.find((m) => m.mattIndex === mattIndex);
    if (!matter) return res.status(404).json({ error: 'Elite 3E matter not found in synced snapshot.' });

    const listing = getListingStoreSnapshot();
    const cli = matter.clientIndex !== null ? listing.clients.find((c) => c.client_index === matter.clientIndex) : undefined;
    if (cli) {
      const walled = state.requests.some(
        (r) =>
          (r.threeEClientNumber ?? '').toLowerCase() === cli.number.toLowerCase() &&
          isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)
      );
      if (walled) {
        return res.status(403).json({ error: 'Access denied by Ethical Wall policy.' });
      }
    }
    if (!req.body?.billingSettled) {
      return res.status(400).json({ error: 'Matter closure blocked: Finance must confirm all billing and client money balances are settled.' });
    }

    const nowDate = new Date().toISOString().slice(0, 10);
    const pool = getActiveDbPool();
    const life3E = await loadLifecycleThreeEState(pool);
    const closure: LifecycleThreeEClosureRecord = {
      mattIndex,
      matterNumber: matter.matterNumber ?? String(mattIndex),
      clientNumber: cli?.number ?? null,
      displayName: matter.displayName ?? '',
      billingSettled: true,
      legalHold: Boolean(req.body?.legalHold),
      retentionAnchorDate: nowDate,
      retentionYears: 5,
      notes: String(req.body?.notes ?? '').slice(0, 500),
      closedBy: user.name,
      closedAt: new Date().toISOString(),
    };
    life3E.closures[String(mattIndex)] = closure;
    await saveLifecycleThreeEState(pool, life3E);
    await recordAudit(req, user, {
      action: 'THREE_E_MATTER_CLOSURE_COMPLETED',
      objectType: 'Elite3EMatter',
      objectId: closure.matterNumber,
      afterValue: `Anchor=${nowDate} | Retention=5y | LegalHold=${closure.legalHold}`,
      reason: closure.notes || undefined,
    });
    res.json(closure);
  });

  app.post('/api/lifecycle/periodic-reviews/schedule', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC, GC, or Management Committee can schedule periodic reviews.' });
    }
    const highMonths = Number(req.body?.highMonths ?? 12);
    const medMonths = Number(req.body?.mediumMonths ?? 24);
    const lowMonths = Number(req.body?.lowMonths ?? 36);
    const pool = getActiveDbPool();
    const created: PeriodicReviewItem[] = [];

    for (const r of state.requests) {
      if (extra.periodicReviews.some((pr) => pr.requestId === r.id)) continue;
      const band = r.riskAssessment?.effectiveBand ?? 'Medium';
      const cadence = band === 'High' ? highMonths : band === 'Low' ? lowMonths : medMonths;
      const next = new Date();
      next.setMonth(next.getMonth() + cadence);
      const item: PeriodicReviewItem = {
        id: `prev-${crypto.randomUUID().slice(0, 6)}`,
        requestId: r.id,
        referenceNumber: r.referenceNumber,
        clientName: r.kycRecords[0]?.clientName ?? r.title,
        riskBand: band,
        cadenceMonths: cadence,
        nextDueDate: next.toISOString().slice(0, 10),
        status: 'scheduled',
      };
      extra.periodicReviews.push(item);
      created.push(item);
      if (pool) await upsertPeriodicReviewDb(pool, item).catch(() => {});
    }
    await recordAudit(req, user, {
      action: 'PERIODIC_REVIEWS_AUTO_SCHEDULED',
      objectType: 'PeriodicReviewItem',
      objectId: `batch-${created.length}`,
      afterValue: `Cadence High=${highMonths}m Med=${medMonths}m Low=${lowMonths}m`,
    });
    res.json({ createdCount: created.length, periodicReviews: extra.periodicReviews });
  });

  app.post('/api/lifecycle/periodic-reviews/:id/complete', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC, GC, or Management Committee can complete periodic reviews.' });
    }
    const item = extra.periodicReviews.find((p) => p.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Periodic review not found' });
    const outcome = req.body?.outcome as 're_accept' | 'restrict' | 'exit';
    if (!['re_accept', 'restrict', 'exit'].includes(outcome)) {
      return res.status(400).json({ error: 'Outcome must be re_accept, restrict, or exit.' });
    }
    item.status = 'completed';
    item.outcome = outcome;
    item.outcomeNotes = String(req.body?.notes ?? '');
    item.reviewedBy = user.name;
    item.reviewedAt = new Date().toISOString();
    const pool = getActiveDbPool();
    if (pool) await upsertPeriodicReviewDb(pool, item).catch(() => {});
    await recordAudit(req, user, {
      action: `PERIODIC_REVIEW_${outcome.toUpperCase()}`,
      objectType: 'PeriodicReviewItem',
      objectId: item.referenceNumber,
      afterValue: item.outcomeNotes || outcome,
    });
    res.json(item);
  });

  app.post('/api/lifecycle/ocg/:id/status', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'conflicts_counsel'])) {
      return res.status(403).json({ error: 'Only Finance, Partner, Conflicts Counsel, Compliance/MLRO, or GC can update OCG obligations.' });
    }
    const item = extra.ocgObligations.find((o) => o.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'OCG obligation not found' });
    item.status = ['active', 'renewed', 'completed'].includes(req.body?.status) ? req.body.status : 'renewed';
    item.updatedAt = new Date().toISOString();
    const pool = getActiveDbPool();
    if (pool) await upsertOcgObligationDb(pool, item).catch(() => {});
    await recordAudit(req, user, {
      action: 'OCG_OBLIGATION_UPDATED',
      objectType: 'OcgObligation',
      objectId: item.id,
      afterValue: item.status,
    });
    res.json(item);
  });

  app.post('/api/lifecycle/matter-closure/:requestId', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['finance', 'compliance_mlro', 'general_counsel', 'responsible_partner'])) {
      return res.status(403).json({ error: 'Only Finance, Responsible Partner, Compliance/MLRO, or GC can close a matter.' });
    }
    const target = state.requests.find((r) => r.id === req.params.requestId);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (!req.body?.billingSettled) {
      return res.status(400).json({ error: 'Matter closure blocked: Finance must confirm all billing and client money balances are settled.' });
    }
    const nowIso = new Date().toISOString().slice(0, 10);
    target.retentionAnchorDate = nowIso;
    target.retentionYears = 5;
    if (typeof req.body?.legalHold === 'boolean') target.legalHold = req.body.legalHold;
    target.sideState = 'Withdrawn';
    target.sideStateReason = target.legalHold
      ? `Closed with Legal Hold active (retention clock paused since ${nowIso}).`
      : `Matter closed cleanly on ${nowIso}. 5-year retention clock started.`;
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'MATTER_CLOSURE_COMPLETED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `Anchor=${nowIso} | Retention=5y | LegalHold=${target.legalHold}`,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.get('/api/requests/:id/evidence-pack', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const includeMlro = canUserAccessMlroStore(user, state.delegations, state.personas);
    const html = buildRegulatoryEvidencePackHtml({
      request: target,
      viewer: user,
      ethicalWalls: state.ethicalWalls,
      breakGlassRequests: state.breakGlassRequests,
      auditEvents: state.auditLog,
      mlroCases: state.mlroCases,
      includeMlro,
      integrationJobs: state.integrationJobs,
    });
    await recordAudit(req, user, {
      action: 'EVIDENCE_PACK_EXPORTED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `MLRO included: ${includeMlro}`,
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="evidence-pack-${target.referenceNumber.replace(/[^A-Za-z0-9-]/g, '_')}.html"`);
    }
    res.send(html);
  });

  app.post('/api/compliance/acceptance-tests/run', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, GC, or Auditor may run the Acceptance Test Suite.' });
    }
    const previewCfg = getElite3EPreviewConfigSummary();
    const biOverview = await getBusinessIntelligenceOverview(getActiveDbPool()).catch(() => null);
    const listingSnap = getListingStoreSnapshot();
    const report = runComplianceAcceptanceSuite({
      requests: state.requests,
      parties: state.parties,
      personas: state.personas,
      ethicalWalls: state.ethicalWalls,
      breakGlassRequests: state.breakGlassRequests,
      lateralHires: state.lateralHires,
      personalInterests: state.personalInterests,
      synonyms: state.synonyms,
      auditLog: state.auditLog,
      threeEStatus: {
        configured: previewCfg.configured,
        instanceId: previewCfg.instanceId,
        tokenCached: previewCfg.tokenCached,
        listingClients: listingSnap.clients.length,
        matters: biOverview?.counts.matters ?? 0,
        invoices: biOverview?.counts.invoices ?? 0,
        timecards: biOverview?.counts.timecards ?? 0,
        lastSyncedAt: biOverview?.lastSyncedAt ?? listingSnap.meta.lastDeltaSyncAt ?? listingSnap.meta.lastFullSyncAt ?? null,
      },
    });
    await recordAudit(req, user, {
      action: 'ACCEPTANCE_SUITE_EXECUTED',
      objectType: 'ComplianceAcceptanceSuite',
      objectId: `suite-${report.passedCount}of${report.totalCount}`,
      afterValue: report.allPassed ? 'ALL 6 MANDATORY TESTS PASSED' : `${report.passedCount}/${report.totalCount} passed`,
    });
    res.json(report);
  });

  app.get('/api/docs/reference-guide.pdf', async (req: Request, res: Response) => {
    getActiveUser(req);
    const pdfPath = path.resolve(process.cwd(), 'docs/hourani-platform-reference-guide.pdf');
    if (!fs.existsSync(pdfPath)) {
      return res.status(404).json({ error: 'Reference guide PDF has not been generated yet.' });
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="Hourani-Platform-Reference-Guide.pdf"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(pdfPath);
  });

  // ---------------------------------------------------------------------------
  // Document Expiration Renewal Requests & EA Upload Queue (NBI-Arc Scoped)
  // ---------------------------------------------------------------------------
  app.get('/api/renewals', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const isAdminOrCompliance = userHasAnyRole(user, [
      'it_admin',
      'compliance_mlro',
      'kyc_analyst',
      'general_counsel',
      'conflicts_counsel',
      'read_only_auditor',
    ]);
    const isEa = userHasRole(user, 'executive_assistant');
    const isPartner = userHasRole(user, 'responsible_partner');

    const visible = state.documentRenewalRequests.filter((dr) => {
      const targetReq = state.requests.find((r) => r.id === dr.requestId);
      // Ethical Wall supremacy: ALWAYS hide walled-out matters even if EA is mapped to Partner or assigned directly
      if (targetReq && !canUserAccessRequest(user, targetReq, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
        return false;
      }
      if (isAdminOrCompliance) return true;
      if (isPartner && dr.responsiblePartnerId === user.id) return true;
      if (isEa) {
        // Re-upload Rejection Rule: strictly routed to uploadedByEaId
        if (dr.status === 'rejected_reupload') {
          return dr.uploadedByEaId === user.id;
        }
        // Directly assigned renewal
        if (dr.assignedEaId === user.id || dr.uploadedByEaId === user.id) return true;
        // Partner-scoped EA access with expiry_renewals scope
        const mapping = getActiveEaMappingForPartner(user.id, dr.responsiblePartnerId, state.partnerEaMappings);
        if (mapping && mapping.taskScopes.includes('expiry_renewals')) return true;
        return false;
      }
      return targetReq ? targetReq.requesterId === user.id || targetReq.feeEarnerIds.includes(user.id) : false;
    });

    res.json({ renewals: visible });
  });

  app.get('/api/renewals/overview', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const soonDays = Math.min(180, Math.max(7, Number(req.query.soonDays) || 30));
    const isAdminOrCompliance = userHasAnyRole(user, [
      'it_admin',
      'compliance_mlro',
      'kyc_analyst',
      'general_counsel',
      'conflicts_counsel',
      'read_only_auditor',
    ]);
    const isEa = userHasRole(user, 'executive_assistant');
    const isPartner = userHasRole(user, 'responsible_partner');

    const visibleRequests = state.requests.filter((r) =>
      canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)
    );

    const visibleRenewals = state.documentRenewalRequests.filter((dr) => {
      const targetReq = state.requests.find((r) => r.id === dr.requestId);
      if (targetReq && !canUserAccessRequest(user, targetReq, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
        return false;
      }
      if (isAdminOrCompliance) return true;
      if (isPartner && dr.responsiblePartnerId === user.id) return true;
      if (isEa) {
        if (dr.status === 'rejected_reupload') return dr.uploadedByEaId === user.id;
        if (dr.assignedEaId === user.id || dr.uploadedByEaId === user.id) return true;
        const mapping = getActiveEaMappingForPartner(user.id, dr.responsiblePartnerId, state.partnerEaMappings);
        return Boolean(mapping && mapping.taskScopes.includes('expiry_renewals'));
      }
      return targetReq ? targetReq.requesterId === user.id || targetReq.feeEarnerIds.includes(user.id) : false;
    });

    const renewalByDocId = new Map<string, DocumentRenewalRequest>();
    const renewalByKey = new Map<string, DocumentRenewalRequest>();
    for (const dr of visibleRenewals) {
      if (dr.status === 'cancelled') continue;
      if (dr.sourceDocId && !renewalByDocId.has(dr.sourceDocId)) renewalByDocId.set(dr.sourceDocId, dr);
      const key = `${dr.requestId}:${dr.docType}`;
      if (!renewalByKey.has(key)) renewalByKey.set(key, dr);
    }

    const trackedDocuments: TrackedRenewalDocument[] = [];
    for (const r of visibleRequests) {
      const docs = await listDocsForRequest(r).catch(() => []);
      const clientLink = r.parties.find((l) => l.relationship === 'client');
      const party = state.parties.find((p) => p.id === clientLink?.partyId);
      const clientName = party?.nameEn ?? r.kycRecords[0]?.clientName ?? r.title;
      for (const doc of docs) {
        const exp = classifyDocumentExpiry(doc.expiryDate, soonDays);
        const linkedRenewal = renewalByDocId.get(doc.id) ?? renewalByKey.get(`${r.id}:${doc.docType}`);
        trackedDocuments.push({
          id: doc.id,
          sourceKind: 'stored_doc',
          requestId: r.id,
          referenceNumber: r.referenceNumber,
          clientName,
          threeEClientNumber: r.threeEClientNumber ?? party?.threeEPartyId,
          nbiArchiveCode: doc.nbiArchiveCode ?? party?.nbiArchiveCode ?? r.nbiArchiveCode,
          responsiblePartnerId: r.responsiblePartnerId,
          responsiblePartnerName: r.responsiblePartnerName,
          assignedEaId: linkedRenewal?.assignedEaId,
          uploadedByEaId: doc.uploadedByEaId,
          docId: doc.id,
          docType: doc.docType,
          documentName: doc.fileName,
          fileName: doc.fileName,
          holderName: doc.holderName,
          documentNumber: doc.documentNumber,
          expiryDate: doc.expiryDate,
          daysUntilExpiry: exp.daysUntilExpiry,
          expiryStatus: exp.expiryStatus,
          reviewStatus: doc.reviewStatus,
          sharepointFolderPath: doc.sharepointFolderPath ?? r.sharePointFolderPath ?? party?.sharePointFolderPath,
          sharepointUrl: doc.sharepointUrl ?? r.sharePointFolderUrl ?? party?.sharePointFolderUrl,
          activeRenewalId: linkedRenewal?.id,
          activeRenewalStatus: linkedRenewal?.status,
        });
      }
    }

    const summary = {
      soonThresholdDays: soonDays,
      totalRenewals: visibleRenewals.length,
      pendingUploadCount: visibleRenewals.filter((x) => x.status === 'pending').length,
      rejectedReuploadCount: visibleRenewals.filter((x) => x.status === 'rejected_reupload').length,
      uploadedPendingKycCount: visibleRenewals.filter((x) => x.status === 'uploaded').length,
      verifiedCount: visibleRenewals.filter((x) => x.status === 'verified').length,
      totalTrackedDocs: trackedDocuments.length,
      expiredCount: trackedDocuments.filter((x) => x.expiryStatus === 'expired').length,
      expiringSoonCount: trackedDocuments.filter((x) => x.expiryStatus === 'expiring_soon').length,
      validCount: trackedDocuments.filter((x) => x.expiryStatus === 'valid').length,
      noExpiryCount: trackedDocuments.filter((x) => x.expiryStatus === 'no_expiry').length,
      threeESyncedClientsCount: state.threeECatalog?.clients?.length ?? 0,
      threeESyncedAtUtc: state.threeECatalog?.syncedAtUtc ?? null,
    };

    res.json({ summary, renewals: visibleRenewals, trackedDocuments });
  });

  // -------------------------------------------------------------------------
  // Full 3E Client Expiry Directory & Audited CSV Exports
  // -------------------------------------------------------------------------
  interface RenewalDirectoryRow {
    rowKey: string;
    source: '3e_synced' | 'local_intake' | 'canonical_party';
    entityNumber: string;
    clientNumber: string;
    nameEn: string;
    nameAr: string;
    partnerId: string;
    partnerName: string;
    creationDate: string;
    clientType: 'Person' | 'Organization';
    docNumber: string;
    documentExpiry: string;
    daysUntilExpiry: number | null;
    status: string;
    expiryStatus: CalendarExpiryStatus;
    nbiArchiveCode: string;
    sharepointFolderPath: string;
    sharepointFolderUrl: string;
    partyId: string;
    requestId: string;
    referenceNumber: string;
    openRenewalsCount: number;
    hasCountry: boolean;
    country: string;
    clientIndex?: number;
    nationality?: string;
    pep?: 'Yes' | 'No' | 'Unknown';
    placeOfBirth?: string;
    orgType?: string;
    tax1?: string;
    ssNumber?: string;
    crNumber?: string;
    e3ChangedAt?: string;
    isActive?: boolean;
  }

  async function ensureThreeECatalogLoaded(): Promise<ThreeESyncResponse | null> {
    if (state.threeECatalog && Array.isArray(state.threeECatalog.clients) && state.threeECatalog.clients.length > 0) {
      return state.threeECatalog;
    }
    const disk = loadLocalElite3ECatalog();
    if (disk?.catalog?.clients?.length) {
      state.threeECatalog = disk.catalog;
      return disk.catalog;
    }
    const pool = getActiveDbPool();
    if (pool) {
      const fromDb = await loadElite3ECatalogSnapshotFromDb(pool);
      if (fromDb?.catalog?.clients?.length) {
        state.threeECatalog = fromDb.catalog;
        return fromDb.catalog;
      }
    }
    return state.threeECatalog ?? null;
  }

  async function buildRenewalDirectoryRows(user: UserPersona): Promise<RenewalDirectoryRow[]> {
    const { walledPartyIds, walledThreeEIds, walledNames } = collectWalledOutClientKeys(
      user,
      state.requests,
      state.parties,
      state.ethicalWalls,
      state.breakGlassRequests
    );
    const catalog = await ensureThreeECatalogLoaded();

    // Pre-index accessible requests & documents
    const accessibleRequests = state.requests.filter((r) =>
      canUserAccessRequest(
        user,
        r,
        state.ethicalWalls,
        state.breakGlassRequests,
        state.partnerEaMappings,
        state.documentRenewalRequests
      )
    );
    const reqByThreeENo = new Map<string, IntakeRequest>();
    const reqByPartyId = new Map<string, IntakeRequest>();
    const docsByReqId = new Map<string, KycDocumentReviewRow[]>();

    for (const r of accessibleRequests) {
      if (r.threeEClientNumber) {
        const k = r.threeEClientNumber.toLowerCase();
        if (!reqByThreeENo.has(k)) reqByThreeENo.set(k, r);
      }
      const clientLink = r.parties.find((l) => l.relationship === 'client');
      if (clientLink && !reqByPartyId.has(clientLink.partyId)) {
        reqByPartyId.set(clientLink.partyId, r);
      }
    }

    await Promise.all(
      accessibleRequests.map(async (r) => {
        const docs = await listDocsForRequest(r).catch(() => []);
        docsByReqId.set(r.id, docs);
      })
    );

    // Pre-index open renewals per request/party
    const openRenewalsByReq = new Map<string, number>();
    const openRenewalsByParty = new Map<string, number>();
    for (const dr of state.documentRenewalRequests) {
      if (!['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)) continue;
      if (dr.requestId) {
        openRenewalsByReq.set(dr.requestId, (openRenewalsByReq.get(dr.requestId) ?? 0) + 1);
      }
      if (dr.partyId) {
        openRenewalsByParty.set(dr.partyId, (openRenewalsByParty.get(dr.partyId) ?? 0) + 1);
      }
    }

    // Pre-index canonical parties
    const partyByThreeE = new Map<string, PartyRecord>();
    const partyByName = new Map<string, PartyRecord>();
    for (const p of state.parties) {
      if (walledPartyIds.has(p.id)) continue;
      if (p.threeEPartyId) partyByThreeE.set(p.threeEPartyId.toLowerCase(), p);
      if (p.nameEn) partyByName.set(p.nameEn.toLowerCase(), p);
    }

    // Pre-index 3E lookup tables (O(1) per client for 2,700+ rows)
    const timekeeperById = new Map<string, NonNullable<ThreeESyncResponse['timekeepers']>[number]>();
    for (const t of catalog?.timekeepers ?? []) {
      timekeeperById.set(t.timekeeperId.toLowerCase(), t);
    }
    const party3EById = new Map<string, NonNullable<ThreeESyncResponse['parties']>[number]>();
    const party3EByName = new Map<string, NonNullable<ThreeESyncResponse['parties']>[number]>();
    for (const p3 of catalog?.parties ?? []) {
      party3EById.set(p3.threeEPartyId.toLowerCase(), p3);
      if (p3.nameEn) party3EByName.set(p3.nameEn.toLowerCase(), p3);
    }
    const earliestMatterDateByClient = new Map<string, string>();
    for (const m of catalog?.matters ?? []) {
      const ck = m.clientNumber.toLowerCase();
      const d = m.openDate ? String(m.openDate).slice(0, 10) : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const prev = earliestMatterDateByClient.get(ck);
      if (!prev || d < prev) earliestMatterDateByClient.set(ck, d);
    }

    const pickDocSummary = (
      reqItem?: IntakeRequest,
      canonicalParty?: PartyRecord,
      party3E?: NonNullable<ThreeESyncResponse['parties']>[number],
      client3E?: NonNullable<ThreeESyncResponse['clients']>[number]
    ) => {
      const docs = reqItem ? docsByReqId.get(reqItem.id) ?? [] : [];
      const datedDocs = docs
        .filter((d) => d.expiryDate && /^\d{4}-\d{2}-\d{2}/.test(d.expiryDate.trim()))
        .sort((a, b) => (a.expiryDate ?? '').localeCompare(b.expiryDate ?? ''));
      const primaryDoc = datedDocs[0] ?? docs[0];
      const documentExpiry = (
        datedDocs[0]?.expiryDate ??
        reqItem?.kycRecords[0]?.documentExpiryDate ??
        client3E?.documentExpiry ??
        party3E?.documentExpiry ??
        ''
      ).slice(0, 10);
      const docNumber =
        primaryDoc?.documentNumber ??
        docs.find((d) => d.documentNumber)?.documentNumber ??
        client3E?.documentNumber ??
        canonicalParty?.identifiers?.tradeLicense ??
        canonicalParty?.identifiers?.emiratesId ??
        canonicalParty?.identifiers?.passportNumber ??
        canonicalParty?.identifiers?.tradeLicenseOrPassport ??
        party3E?.tradeLicenseOrPassport ??
        '';
      return {
        documentExpiry: /^\d{4}-\d{2}-\d{2}$/.test(documentExpiry) ? documentExpiry : '',
        docNumber: String(docNumber || ''),
      };
    };

    const refDate = new Date();
    const rows: RenewalDirectoryRow[] = [];
    const seenThreeE = new Set<string>();

    // Ensure authoritative Elite 3E listing tables are hydrated if available in PostgreSQL
    let listingSnap = getListingStoreSnapshot();
    if (!listingSnap.meta.hasData) {
      const pool = getActiveDbPool();
      if (pool) {
        const dbListing = await loadListingFromDb(pool);
        if (dbListing) {
          listingSnap = getListingStoreSnapshot();
        }
      }
    }

    if (listingSnap.clients.length > 0) {
      const joinedRows = joinElite3EListing(listingSnap.clients, listingSnap.entities, refDate);
      for (const j of joinedRows) {
        const ck = (j.number || String(j.client_index)).toLowerCase();
        const entKey = j.entity_no !== null ? String(j.entity_no).toLowerCase() : '';
        if (
          walledThreeEIds.has(ck) ||
          (entKey && walledThreeEIds.has(entKey)) ||
          walledNames.has(j.display_name.toLowerCase())
        ) {
          continue;
        }
        if (seenThreeE.has(ck)) continue;
        seenThreeE.add(ck);

        const canonicalParty =
          partyByThreeE.get(ck) ??
          (entKey ? partyByThreeE.get(entKey) : undefined) ??
          partyByName.get(j.display_name.toLowerCase());
        const linkedReq =
          reqByThreeENo.get(ck) ?? (canonicalParty ? reqByPartyId.get(canonicalParty.id) : undefined);

        const resolvedPartner = resolvePartnerPersonaForTimekeeper(
          j.partner_name !== 'Unassigned' ? j.partner_name : undefined,
          undefined,
          state.personas,
          linkedReq?.responsiblePartnerId
        );

        const folderPath =
          linkedReq?.sharePointFolderPath ?? canonicalParty?.sharePointFolderPath ?? '';
        const folderUrl =
          linkedReq?.sharePointFolderUrl ??
          canonicalParty?.sharePointFolderUrl ??
          (folderPath ? buildSharePointFolderWebUrl(folderPath) ?? '' : '');
        const country = String(canonicalParty?.country || '').trim();

        rows.push({
          rowKey: `3e:${j.number || j.client_index}`,
          source: '3e_synced',
          entityNumber: j.entity_no !== null ? String(j.entity_no) : '',
          clientNumber: j.number || String(j.client_index),
          nameEn: j.display_name,
          nameAr: canonicalParty?.nameAr ?? '',
          partnerId: linkedReq?.responsiblePartnerId ?? resolvedPartner?.id ?? '',
          partnerName: j.partner_name || linkedReq?.responsiblePartnerName || resolvedPartner?.name || 'Unassigned',
          creationDate: j.open_date,
          clientType: j.client_type,
          docNumber: j.doc_number,
          documentExpiry: j.expiry_date,
          daysUntilExpiry: j.days_until_expiry,
          status: j.cli_status_type || (j.is_active ? 'Open' : 'Closed'),
          expiryStatus: j.expiry_status,
          nbiArchiveCode: canonicalParty?.nbiArchiveCode ?? linkedReq?.nbiArchiveCode ?? '',
          sharepointFolderPath: folderPath,
          sharepointFolderUrl: folderUrl,
          partyId: canonicalParty?.id ?? '',
          requestId: linkedReq?.id ?? '',
          referenceNumber: linkedReq?.referenceNumber ?? '',
          openRenewalsCount:
            (linkedReq ? openRenewalsByReq.get(linkedReq.id) ?? 0 : 0) ||
            (canonicalParty ? openRenewalsByParty.get(canonicalParty.id) ?? 0 : 0),
          hasCountry: Boolean(country),
          country,
          clientIndex: j.client_index,
          nationality: j.nationality,
          pep: j.pep,
          placeOfBirth: j.place_of_birth,
          orgType: j.org_type,
          tax1: j.tax1,
          ssNumber: j.ss_number,
          crNumber: j.cr_number,
          e3ChangedAt: j.e3_changed_at,
          isActive: j.is_active,
        });
      }
    } else {
    for (const c of catalog?.clients ?? []) {
      const ck = c.clientNumber.toLowerCase();
      if (walledThreeEIds.has(ck) || walledNames.has(c.nameEn.toLowerCase())) continue;
      if (seenThreeE.has(ck)) continue;
      seenThreeE.add(ck);

      const canonicalParty = partyByThreeE.get(ck) ?? partyByName.get(c.nameEn.toLowerCase());
      const party3E = party3EById.get(ck) ?? party3EByName.get(c.nameEn.toLowerCase());
      const linkedReq =
        reqByThreeENo.get(ck) ?? (canonicalParty ? reqByPartyId.get(canonicalParty.id) : undefined);

      const timekeeper = c.responsibleTimekeeperId
        ? timekeeperById.get(c.responsibleTimekeeperId.toLowerCase())
        : undefined;
      const resolvedPartner = resolvePartnerPersonaForTimekeeper(
        timekeeper?.displayName,
        c.responsibleTimekeeperId,
        state.personas,
        linkedReq?.responsiblePartnerId
      );

      const rawOpen = c.openDate ? String(c.openDate).slice(0, 10) : '';
      const creationDate =
        (/^\d{4}-\d{2}-\d{2}$/.test(rawOpen) ? rawOpen : '') ||
        earliestMatterDateByClient.get(ck) ||
        (linkedReq?.createdAt ? linkedReq.createdAt.slice(0, 10) : '') ||
        (canonicalParty?.lastUpdatedAt ? canonicalParty.lastUpdatedAt.slice(0, 10) : '') ||
        '';

      const clientType: 'Person' | 'Organization' =
        c.clientType === 'Person' || c.clientType === 'Organization'
          ? c.clientType
          : party3E?.partyType === 'individual' || canonicalParty?.partyType === 'individual'
            ? 'Person'
            : 'Organization';

      const { documentExpiry, docNumber } = pickDocSummary(linkedReq, canonicalParty, party3E, c);
      const expClass = classifyCalendarExpiry(documentExpiry || null, refDate);
      const country = String(c.country || canonicalParty?.country || party3E?.country || '').trim();

      const folderPath =
        linkedReq?.sharePointFolderPath ?? canonicalParty?.sharePointFolderPath ?? '';
      const folderUrl =
        linkedReq?.sharePointFolderUrl ??
        canonicalParty?.sharePointFolderUrl ??
        (folderPath ? buildSharePointFolderWebUrl(folderPath) ?? '' : '');

      rows.push({
        rowKey: `3e:${c.clientNumber}`,
        source: '3e_synced',
        entityNumber: String(c.entityNumber || canonicalParty?.threeEPartyId || ''),
        clientNumber: c.clientNumber,
        nameEn: c.nameEn,
        nameAr: c.nameAr ?? canonicalParty?.nameAr ?? '',
        partnerId: linkedReq?.responsiblePartnerId ?? resolvedPartner?.id ?? '',
        partnerName:
          linkedReq?.responsiblePartnerName ??
          timekeeper?.displayName ??
          resolvedPartner?.name ??
          'Unassigned',
        creationDate,
        clientType,
        docNumber,
        documentExpiry,
        daysUntilExpiry: expClass.daysUntilExpiry,
        status: c.status || 'Open',
        expiryStatus: expClass.status,
        nbiArchiveCode: canonicalParty?.nbiArchiveCode ?? linkedReq?.nbiArchiveCode ?? '',
        sharepointFolderPath: folderPath,
        sharepointFolderUrl: folderUrl,
        partyId: canonicalParty?.id ?? '',
        requestId: linkedReq?.id ?? '',
        referenceNumber: linkedReq?.referenceNumber ?? '',
        openRenewalsCount:
          (linkedReq ? openRenewalsByReq.get(linkedReq.id) ?? 0 : 0) ||
          (canonicalParty ? openRenewalsByParty.get(canonicalParty.id) ?? 0 : 0),
        hasCountry: Boolean(country),
        country,
      });
    }
    }

    // Include accessible local intake requests not already represented by a 3E client row
    for (const r of accessibleRequests) {
      if (r.threeEClientNumber && seenThreeE.has(r.threeEClientNumber.toLowerCase())) continue;
      const clientLink = r.parties.find((l) => l.relationship === 'client');
      const canonicalParty = clientLink
        ? state.parties.find((p) => p.id === clientLink.partyId)
        : undefined;
      const nameEn = canonicalParty?.nameEn ?? r.kycRecords[0]?.clientName ?? r.title;
      const clientType: 'Person' | 'Organization' =
        canonicalParty?.partyType === 'individual' ? 'Person' : 'Organization';
      const { documentExpiry, docNumber } = pickDocSummary(r, canonicalParty, undefined);
      const expClass = classifyCalendarExpiry(documentExpiry || null, refDate);
      const country = String(canonicalParty?.country || '').trim();
      const folderPath = r.sharePointFolderPath ?? canonicalParty?.sharePointFolderPath ?? '';
      const folderUrl =
        r.sharePointFolderUrl ??
        canonicalParty?.sharePointFolderUrl ??
        (folderPath ? buildSharePointFolderWebUrl(folderPath) ?? '' : '');

      rows.push({
        rowKey: `req:${r.id}`,
        source: 'local_intake',
        entityNumber: canonicalParty?.threeEPartyId ?? '',
        clientNumber: r.threeEClientNumber ?? '',
        nameEn,
        nameAr: canonicalParty?.nameAr ?? '',
        partnerId: r.responsiblePartnerId ?? '',
        partnerName: r.responsiblePartnerName ?? 'Unassigned',
        creationDate: r.createdAt ? r.createdAt.slice(0, 10) : '',
        clientType,
        docNumber,
        documentExpiry,
        daysUntilExpiry: expClass.daysUntilExpiry,
        status: r.state === 'Open' ? 'Open' : 'Pending',
        expiryStatus: expClass.status,
        nbiArchiveCode: canonicalParty?.nbiArchiveCode ?? r.nbiArchiveCode ?? '',
        sharepointFolderPath: folderPath,
        sharepointFolderUrl: folderUrl,
        partyId: canonicalParty?.id ?? '',
        requestId: r.id,
        referenceNumber: r.referenceNumber,
        openRenewalsCount: openRenewalsByReq.get(r.id) ?? 0,
        hasCountry: Boolean(country),
        country,
      });
    }

    // Include any non-walled canonical parties (including 3E parties previously persisted to PostgreSQL)
    // not already represented by a 3E client row or intake request row.
    const coveredPartyIds = new Set(rows.map((r) => r.partyId).filter(Boolean));
    const coveredNames = new Set(rows.map((r) => r.nameEn.toLowerCase()));
    for (const p of state.parties) {
      if (p.isMerged) continue;
      if (walledPartyIds.has(p.id)) continue;
      if (p.threeEPartyId && walledThreeEIds.has(p.threeEPartyId.toLowerCase())) continue;
      if (walledNames.has(p.nameEn.toLowerCase())) continue;
      if (coveredPartyIds.has(p.id) || coveredNames.has(p.nameEn.toLowerCase())) continue;
      if (p.threeEPartyId && seenThreeE.has(p.threeEPartyId.toLowerCase())) continue;

      const isFrom3E = Boolean(p.threeEPartyId || p.source?.toLowerCase().includes('3e'));
      // Only include canonical parties that are synced from 3E or have an NBI-Arc/client record when catalog is empty
      if (!isFrom3E && catalog?.clients?.length) continue;

      const docNumber =
        p.identifiers?.tradeLicense ??
        p.identifiers?.emiratesId ??
        p.identifiers?.passportNumber ??
        p.identifiers?.tradeLicenseOrPassport ??
        '';
      const folderPath = p.sharePointFolderPath ?? '';
      const folderUrl =
        p.sharePointFolderUrl ?? (folderPath ? buildSharePointFolderWebUrl(folderPath) ?? '' : '');
      const country = String(p.country || '').trim();

      rows.push({
        rowKey: `pty:${p.id}`,
        source: isFrom3E ? '3e_synced' : 'canonical_party',
        entityNumber: p.threeEPartyId ?? '',
        clientNumber: p.threeEPartyId ?? '',
        nameEn: p.nameEn,
        nameAr: p.nameAr ?? '',
        partnerId: '',
        partnerName: 'Unassigned',
        creationDate: p.lastUpdatedAt ? p.lastUpdatedAt.slice(0, 10) : '',
        clientType: p.partyType === 'individual' ? 'Person' : 'Organization',
        docNumber: String(docNumber || ''),
        documentExpiry: '',
        daysUntilExpiry: null,
        status: 'Open',
        expiryStatus: 'no_expiry',
        nbiArchiveCode: p.nbiArchiveCode ?? '',
        sharepointFolderPath: folderPath,
        sharepointFolderUrl: folderUrl,
        partyId: p.id,
        requestId: '',
        referenceNumber: '',
        openRenewalsCount: openRenewalsByParty.get(p.id) ?? 0,
        hasCountry: Boolean(country),
        country,
      });
      coveredPartyIds.add(p.id);
      coveredNames.add(p.nameEn.toLowerCase());
    }

    rows.sort((a, b) => {
      if (a.creationDate && b.creationDate) {
        if (a.creationDate !== b.creationDate) return a.creationDate.localeCompare(b.creationDate);
      } else if (a.creationDate && !b.creationDate) {
        return -1;
      } else if (!a.creationDate && b.creationDate) {
        return 1;
      }
      return a.nameEn.localeCompare(b.nameEn);
    });

    return rows;
  }

  function filterRenewalDirectoryRows(
    rows: RenewalDirectoryRow[],
    query: Record<string, unknown>
  ): {
    scopedByTab: RenewalDirectoryRow[];
    filtered: RenewalDirectoryRow[];
  } {
    const clientTypeTab = String(query.clientType ?? 'all').trim();
    const scopedByTab = rows.filter((r) => {
      if (clientTypeTab === 'Person' || clientTypeTab === 'Organization') {
        return r.clientType === clientTypeTab;
      }
      return true;
    });

    const quick = String(query.quick ?? 'all').trim();
    const attentionOnly =
      query.attentionOnly === '1' || query.attentionOnly === 'true' || query.attentionOnly === true;
    const q = String(query.q ?? '').trim().toLowerCase();
    const entityNumber = String(query.entityNumber ?? '').trim().toLowerCase();
    const clientName = String(query.clientName ?? '').trim().toLowerCase();
    const createdFrom = String(query.createdFrom ?? '').trim().slice(0, 10);
    const createdTo = String(query.createdTo ?? '').trim().slice(0, 10);
    const expiryFrom = String(query.expiryFrom ?? '').trim().slice(0, 10);
    const expiryTo = String(query.expiryTo ?? '').trim().slice(0, 10);
    const clientStatus = String(query.clientStatus ?? '').trim().toLowerCase();
    const expiryStatus = String(query.expiryStatus ?? '').trim();

    const filtered = scopedByTab.filter((r) => {
      if (quick === 'expired' && r.expiryStatus !== 'expired') return false;
      if (quick === 'this_month' && r.expiryStatus !== 'this_month') return false;
      if (quick === 'next_month' && r.expiryStatus !== 'next_month') return false;
      if (quick === 'valid' && r.expiryStatus !== 'valid') return false;
      if (quick === 'missing_expiry' && r.expiryStatus !== 'no_expiry') return false;

      if (attentionOnly && r.expiryStatus === 'valid') return false;

      if (expiryStatus && expiryStatus !== 'any' && expiryStatus !== 'Any') {
        if (r.expiryStatus !== expiryStatus) return false;
      }

      if (clientStatus && clientStatus !== 'any') {
        if (r.status.toLowerCase() !== clientStatus) return false;
      }

      if (entityNumber) {
        const eh = `${r.entityNumber} ${r.clientNumber}`.toLowerCase();
        if (!eh.includes(entityNumber)) return false;
      }

      if (clientName) {
        const nh = `${r.nameEn} ${r.nameAr}`.toLowerCase();
        if (!nh.includes(clientName)) return false;
      }

      if (createdFrom && (!r.creationDate || r.creationDate < createdFrom)) return false;
      if (createdTo && (!r.creationDate || r.creationDate > createdTo)) return false;
      if (expiryFrom && (!r.documentExpiry || r.documentExpiry < expiryFrom)) return false;
      if (expiryTo && (!r.documentExpiry || r.documentExpiry > expiryTo)) return false;

      if (q) {
        const hay = `${r.entityNumber} ${r.clientNumber} ${r.nameEn} ${r.nameAr} ${r.partnerName} ${r.docNumber} ${r.nbiArchiveCode} ${r.referenceNumber}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return { scopedByTab, filtered };
  }

  app.get('/api/renewals/directory', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const allRows = await buildRenewalDirectoryRows(user);
    const { scopedByTab, filtered } = filterRenewalDirectoryRows(
      allRows,
      req.query as Record<string, unknown>
    );

    const kpis = {
      totalClients: scopedByTab.length,
      activeClients: scopedByTab.filter((r) =>
        r.isActive !== undefined
          ? r.isActive
          : ['open', 'active', 'pending'].includes(r.status.toLowerCase())
      ).length,
      expiredDocuments: scopedByTab.filter((r) => r.expiryStatus === 'expired').length,
      expiringThisMonth: scopedByTab.filter((r) => r.expiryStatus === 'this_month').length,
      expiringNextMonth: scopedByTab.filter((r) => r.expiryStatus === 'next_month').length,
    };

    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50));
    const start = (page - 1) * pageSize;
    const pagedRows = filtered.slice(start, start + pageSize);

    const readiness = getElite3EPreviewReadiness();
    const activeCatalog = await ensureThreeECatalogLoaded();
    const listingSnap = getListingStoreSnapshot();
    const effectiveSyncedAt =
      listingSnap.meta.lastDeltaSyncAt ??
      listingSnap.meta.lastFullSyncAt ??
      activeCatalog?.syncedAtUtc ??
      null;
    const effectiveClientsCount =
      listingSnap.meta.clientsCount > 0
        ? listingSnap.meta.clientsCount
        : activeCatalog?.clients?.length ?? 0;

    res.json({
      syncedAtUtc: effectiveSyncedAt,
      threeEClientsCount: effectiveClientsCount,
      listingMeta: listingSnap.meta,
      canonicalPartiesIncludedCount: allRows.filter((r) => r.rowKey.startsWith('pty:')).length,
      elite3ePreviewReady: readiness.ready,
      elite3ePreviewReason: readiness.ready
        ? null
        : readiness.reason || 'Elite 3E OData Preview credentials are not configured.',
      kpis,
      totalMatching: filtered.length,
      page,
      pageSize,
      hasCountryField: allRows.some((r) => r.hasCountry),
      rows: pagedRows,
    });
  });

  app.get('/api/renewals/export', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const mode = req.query.mode === 'followup' ? 'followup' : 'standard';
    const allRows = await buildRenewalDirectoryRows(user);
    const { filtered } = filterRenewalDirectoryRows(
      allRows,
      req.query as Record<string, unknown>
    );

    const statusLabel = (s: CalendarExpiryStatus) => {
      switch (s) {
        case 'expired':
          return 'Expired';
        case 'this_month':
          return 'This Month';
        case 'next_month':
          return 'Next Month';
        case 'valid':
          return 'Valid';
        default:
          return 'No expiry date';
      }
    };

    const lines: string[] = [];
    if (mode === 'followup') {
      lines.push(
        [
          'Client Name',
          'Client Number',
          'Entity Number',
          'Partner',
          'Creation Date',
          'Client Type',
          'Doc.',
          'Document expiry',
          'Status',
          'Expiry Status',
          'Nationality',
          'PEP',
          'Place of Birth',
          'Organization Type',
          'Tax ID',
          'Last Changed (3E)',
          'NBI-Arc Code',
          'SharePoint Folder Path',
          'Contact Name',
          'Contact Email',
          'Contact Phone',
        ]
          .map(csvCell)
          .join(',')
      );
      for (const r of filtered) {
        lines.push(
          [
            r.nameEn,
            r.clientNumber,
            r.entityNumber,
            r.partnerName,
            r.creationDate,
            r.clientType,
            r.docNumber,
            r.documentExpiry,
            r.status,
            statusLabel(r.expiryStatus),
            r.nationality ?? '',
            r.pep ?? '',
            r.placeOfBirth ?? '',
            r.orgType ?? '',
            r.tax1 ?? '',
            r.e3ChangedAt ?? '',
            r.nbiArchiveCode,
            r.sharepointFolderPath,
            '', // Intentionally blank until contact mappings are confirmed
            '',
            '',
          ]
            .map(csvCell)
            .join(',')
        );
      }
    } else {
      lines.push(
        [
          'Client Name',
          'Client Number',
          'Entity Number',
          'Partner',
          'Creation Date',
          'Client Type',
          'Doc.',
          'Document expiry',
          'Status',
          'Expiry Status',
          'Nationality',
          'PEP',
          'Place of Birth',
          'Organization Type',
          'Tax ID',
          'Last Changed (3E)',
          'NBI-Arc Code',
          'SharePoint Folder Path',
        ]
          .map(csvCell)
          .join(',')
      );
      for (const r of filtered) {
        lines.push(
          [
            r.nameEn,
            r.clientNumber,
            r.entityNumber,
            r.partnerName,
            r.creationDate,
            r.clientType,
            r.docNumber,
            r.documentExpiry,
            r.status,
            statusLabel(r.expiryStatus),
            r.nationality ?? '',
            r.pep ?? '',
            r.placeOfBirth ?? '',
            r.orgType ?? '',
            r.tax1 ?? '',
            r.e3ChangedAt ?? '',
            r.nbiArchiveCode,
            r.sharepointFolderPath,
          ]
            .map(csvCell)
            .join(',')
        );
      }
    }

    const filterSummary = JSON.stringify({
      clientType: req.query.clientType ?? 'all',
      quick: req.query.quick ?? 'all',
      attentionOnly: req.query.attentionOnly ?? '0',
      q: req.query.q ?? '',
      entityNumber: req.query.entityNumber ?? '',
      clientName: req.query.clientName ?? '',
      createdFrom: req.query.createdFrom ?? '',
      createdTo: req.query.createdTo ?? '',
      expiryFrom: req.query.expiryFrom ?? '',
      expiryTo: req.query.expiryTo ?? '',
      clientStatus: req.query.clientStatus ?? '',
      expiryStatus: req.query.expiryStatus ?? '',
    }).slice(0, 400);

    await recordAudit(req, user, {
      action: mode === 'followup' ? 'RENEWAL_FOLLOWUP_EXPORTED' : 'RENEWAL_DIRECTORY_EXPORTED',
      objectType: 'RenewalDirectoryExport',
      objectId: `export-${Date.now()}`,
      afterValue: `mode=${mode} rows=${filtered.length} filters=${filterSummary}`,
      reason: 'Audited client expiry directory CSV export (never emails clients).',
    });

    const stamp = new Date().toISOString().slice(0, 10);
    const filename =
      mode === 'followup'
        ? `client-followup-expiry-${stamp}.csv`
        : `client-expiry-directory-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  app.get('/api/renewals/client-lookup', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const qRaw = String(req.query.q ?? '').trim();
    const q = qRaw.toLowerCase();
    const selectedClientNo = String(req.query.clientNumber ?? '').trim();
    const selectedRequestId = String(req.query.requestId ?? '').trim();
    const selectedPartyId = String(req.query.partyId ?? '').trim();
    const soonDays = Math.min(180, Math.max(7, Number(req.query.soonDays) || 30));

    const { walledPartyIds, walledThreeEIds, walledNames } = collectWalledOutClientKeys(
      user,
      state.requests,
      state.parties,
      state.ethicalWalls,
      state.breakGlassRequests
    );

    const catalog = await ensureThreeECatalogLoaded();

    // 1. If a specific client/party/request was requested, return the full dossier + ALL applicable documents
    if (selectedClientNo || selectedRequestId || selectedPartyId) {
      let party = selectedPartyId ? state.parties.find((p) => p.id === selectedPartyId) : undefined;
      let request = selectedRequestId ? state.requests.find((r) => r.id === selectedRequestId) : undefined;
      if (request && !canUserAccessRequest(user, request, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
        return res.status(403).json({ error: 'Access denied by Ethical Wall / Row-Level Security policy.' });
      }
      if (selectedClientNo) {
        if (walledThreeEIds.has(selectedClientNo.toLowerCase())) {
          return res.status(403).json({ error: 'Access denied by Ethical Wall policy.' });
        }
        party =
          party ??
          state.parties.find((p) => p.threeEPartyId?.toLowerCase() === selectedClientNo.toLowerCase());
        request =
          request ??
          state.requests.find(
            (r) =>
              r.threeEClientNumber?.toLowerCase() === selectedClientNo.toLowerCase() &&
              canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)
          );
      }
      if (party && walledPartyIds.has(party.id)) {
        return res.status(403).json({ error: 'Access denied by Ethical Wall policy.' });
      }
      if (party && !request) {
        request = state.requests.find(
          (r) =>
            r.parties.some((l) => l.partyId === party!.id && l.relationship === 'client') &&
            canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)
        );
      }
      if (!party && request) {
        const clientLink = request.parties.find((l) => l.relationship === 'client');
        party = clientLink ? state.parties.find((p) => p.id === clientLink.partyId) : undefined;
      }

      const clientNo = selectedClientNo || request?.threeEClientNumber || party?.threeEPartyId || '';
      const threeEAgg = clientNo ? buildThreeEClientAggregate(catalog, clientNo) : null;
      if (threeEAgg?.client && walledNames.has(threeEAgg.client.nameEn.toLowerCase())) {
        return res.status(403).json({ error: 'Access denied by Ethical Wall policy.' });
      }
      if (!threeEAgg?.client && !party && !request) {
        return res.status(404).json({ error: 'Client not found in 3E synced catalog or local records.' });
      }

      const linkedRequests = state.requests.filter((r) => {
        if (!canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
          return false;
        }
        if (request && r.id === request.id) return true;
        if (clientNo && r.threeEClientNumber?.toLowerCase() === clientNo.toLowerCase()) return true;
        if (party && r.parties.some((l) => l.partyId === party!.id && l.relationship === 'client')) return true;
        return false;
      });

      const resolvedPartner = resolvePartnerPersonaForTimekeeper(
        threeEAgg?.timekeeper?.displayName,
        threeEAgg?.client?.responsibleTimekeeperId,
        state.personas,
        request?.responsiblePartnerId
      );
      const partnerId = request?.responsiblePartnerId ?? resolvedPartner?.id ?? '';
      const partnerMappings = state.partnerEaMappings.filter(
        (m) => m.partnerUserId === partnerId && m.status === 'active'
      );
      const primaryEaId = partnerMappings.find((m) => m.isPrimary)?.eaUserId ?? partnerMappings[0]?.eaUserId ?? '';

      const clientNameEn = threeEAgg?.client?.nameEn ?? party?.nameEn ?? request?.kycRecords[0]?.clientName ?? request?.title ?? 'Client';
      const clientNameAr = threeEAgg?.client?.nameAr ?? party?.nameAr;
      const partyType = party?.partyType ?? threeEAgg?.party3E?.partyType ?? 'company';
      const year = new Date().getUTCFullYear();
      const nbiArchiveCode = party?.nbiArchiveCode ?? request?.nbiArchiveCode;
      const sharepointFolderPath = nbiArchiveCode
        ? buildNbiSharePointFolderPath({
            nbiArchiveCode,
            clientNo: clientNo || null,
            requestCode: request?.referenceNumber ?? party?.id ?? 'NEW',
            year,
          })
        : undefined;
      const sharepointFolderUrl = sharepointFolderPath
        ? buildSharePointFolderWebUrl(sharepointFolderPath)
        : party?.sharePointFolderUrl ?? request?.sharePointFolderUrl;

      // Gather ALL stored KYC documents across all accessible linked requests
      const existingDocs: TrackedRenewalDocument[] = [];
      const docTypesPresent = new Set<KycDocType>();
      const clientRenewals = state.documentRenewalRequests.filter(
        (dr) =>
          dr.status !== 'cancelled' &&
          (linkedRequests.some((r) => r.id === dr.requestId) ||
            (party && dr.partyId === party.id))
      );

      for (const lr of linkedRequests) {
        const docs = await listDocsForRequest(lr).catch(() => []);
        for (const doc of docs) {
          docTypesPresent.add(doc.docType);
          const exp = classifyDocumentExpiry(doc.expiryDate, soonDays);
          const activeRen = clientRenewals.find(
            (dr) => dr.sourceDocId === doc.id || (dr.requestId === lr.id && dr.docType === doc.docType && ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status))
          );
          existingDocs.push({
            id: doc.id,
            sourceKind: 'stored_doc',
            requestId: lr.id,
            referenceNumber: lr.referenceNumber,
            clientName: clientNameEn,
            threeEClientNumber: clientNo || undefined,
            nbiArchiveCode: doc.nbiArchiveCode ?? nbiArchiveCode,
            responsiblePartnerId: partnerId,
            responsiblePartnerName: request?.responsiblePartnerName ?? resolvedPartner?.name,
            assignedEaId: activeRen?.assignedEaId ?? (primaryEaId || undefined),
            uploadedByEaId: doc.uploadedByEaId,
            docId: doc.id,
            docType: doc.docType,
            documentName: doc.fileName,
            fileName: doc.fileName,
            holderName: doc.holderName,
            documentNumber: doc.documentNumber,
            expiryDate: doc.expiryDate,
            daysUntilExpiry: exp.daysUntilExpiry,
            expiryStatus: exp.expiryStatus,
            reviewStatus: doc.reviewStatus,
            sharepointFolderPath: doc.sharepointFolderPath ?? sharepointFolderPath,
            sharepointUrl: doc.sharepointUrl ?? sharepointFolderUrl,
            activeRenewalId: activeRen?.id,
            activeRenewalStatus: activeRen?.status,
          });
        }
      }

      // Build missing / applicable document checklist entries
      const checklistTemplates = getApplicableDocChecklistForPartyType(partyType);
      const missingChecklistDocs: TrackedRenewalDocument[] = [];
      for (const tpl of checklistTemplates) {
        if (docTypesPresent.has(tpl.docType)) continue;
        const activeRen = clientRenewals.find(
          (dr) => dr.docType === tpl.docType && ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)
        );
        missingChecklistDocs.push({
          id: `missing-${tpl.docType}`,
          sourceKind: 'checklist_missing',
          requestId: request?.id,
          referenceNumber: request?.referenceNumber,
          clientName: clientNameEn,
          threeEClientNumber: clientNo || undefined,
          nbiArchiveCode,
          responsiblePartnerId: partnerId,
          responsiblePartnerName: request?.responsiblePartnerName ?? resolvedPartner?.name,
          assignedEaId: activeRen?.assignedEaId ?? (primaryEaId || undefined),
          docType: tpl.docType,
          documentName: tpl.documentName,
          daysUntilExpiry: null,
          expiryStatus: 'missing',
          sharepointFolderPath,
          sharepointUrl: sharepointFolderUrl,
          required: tpl.required,
          rationale: tpl.rationale,
          activeRenewalId: activeRen?.id,
          activeRenewalStatus: activeRen?.status,
        });
      }

      const applicableDocuments = [...existingDocs, ...missingChecklistDocs];
      return res.json({
        dossier: {
          clientNumber: clientNo || undefined,
          nameEn: clientNameEn,
          nameAr: clientNameAr,
          clientStatus: threeEAgg?.client?.status ?? (request?.state === 'Open' ? 'Active' : 'Intake'),
          primaryOfficeCode: threeEAgg?.client?.primaryOfficeCode ?? request?.office ?? party?.country ?? 'UAE',
          partyType,
          clientType: party?.clientType ?? (partyType === 'individual' ? 'individual' : 'private_company'),
          country: party?.country ?? threeEAgg?.party3E?.country ?? 'UAE',
          industry: party?.industry ?? 'Commercial Services',
          countryRisk: party?.countryRisk ?? 'standard',
          industryRisk: party?.industryRisk ?? 'standard',
          ownershipComplexity: party?.ownershipComplexity ?? 'simple',
          identifiers: party?.identifiers ?? {
            tradeLicenseOrPassport: threeEAgg?.party3E?.tradeLicenseOrPassport,
            issuingJurisdiction: threeEAgg?.party3E?.jurisdiction,
          },
          ownersCount: party?.ownersAndDirectors?.length ?? 0,
          nbiArchiveCode,
          sharepointFolderPath,
          sharepointFolderUrl,
          partyId: party?.id,
          requestId: request?.id,
          referenceNumber: request?.referenceNumber,
          threeESyncedAtUtc: catalog?.syncedAtUtc ?? null,
          responsibleTimekeeper: threeEAgg?.timekeeper ?? (threeEAgg?.client?.responsibleTimekeeperId ? {
            timekeeperId: threeEAgg.client.responsibleTimekeeperId,
            displayName: threeEAgg.client.responsibleTimekeeperId,
            title: 'Timekeeper',
            officeCode: threeEAgg.client.primaryOfficeCode,
            practiceCode: '',
            active: true,
          } : null),
          responsiblePartnerId: partnerId,
          responsiblePartnerName: request?.responsiblePartnerName ?? resolvedPartner?.name ?? 'Unassigned',
          primaryEaId: primaryEaId || undefined,
          mappedEaIds: partnerMappings.map((m) => m.eaUserId),
          arSummary: threeEAgg?.arSummary ?? null,
          matters: threeEAgg?.matters ?? [],
          linkedRequests: linkedRequests.map((lr) => ({
            id: lr.id,
            referenceNumber: lr.referenceNumber,
            title: lr.title,
            state: lr.state,
            threeEMatterNumber: lr.threeEMatterNumber,
            riskBand: lr.riskAssessment?.effectiveBand,
          })),
          summary: {
            expired: existingDocs.filter((d) => d.expiryStatus === 'expired').length,
            expiringSoon: existingDocs.filter((d) => d.expiryStatus === 'expiring_soon').length,
            valid: existingDocs.filter((d) => d.expiryStatus === 'valid').length,
            noExpiry: existingDocs.filter((d) => d.expiryStatus === 'no_expiry').length,
            missing: missingChecklistDocs.length,
            openRenewals: clientRenewals.filter((dr) => ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)).length,
          },
          applicableDocuments,
          existingRenewals: clientRenewals,
          listingDetails: (() => {
            const snap = getListingStoreSnapshot();
            if (!snap.clients.length) return null;
            const joined = joinElite3EListing(snap.clients, snap.entities, new Date());
            const key = clientNo.toLowerCase();
            const hit =
              joined.find(
                (j) =>
                  (j.number && j.number.toLowerCase() === key) ||
                  String(j.client_index) === key ||
                  (j.entity_no !== null && String(j.entity_no) === key)
              ) ??
              joined.find((j) => j.display_name.toLowerCase() === clientNameEn.toLowerCase());
            if (!hit) return null;
            return {
              entityNo: hit.entity_no,
              nationality: hit.nationality,
              pep: hit.pep,
              placeOfBirth: hit.place_of_birth,
              orgType: hit.org_type,
              tax1: hit.tax1,
              ssNumber: hit.ss_number,
              crNumber: hit.cr_number,
              e3ChangedAt: hit.e3_changed_at,
              expiryDate: hit.expiry_date,
              expiryStatus: hit.expiry_status,
            };
          })(),
        },
      });
    }

    // 2. Otherwise search across 3E locally synced clients + matters + parties + local intake requests
    const seen = new Set<string>();
    const candidates: Array<{
      key: string;
      source: '3e_synced' | 'local_intake' | 'canonical_party';
      clientNumber?: string;
      partyId?: string;
      requestId?: string;
      referenceNumber?: string;
      nameEn: string;
      nameAr?: string;
      office?: string;
      status: string;
      creditHold?: boolean;
      arBalanceAed?: number;
      matterCount: number;
      nbiArchiveCode?: string;
      responsiblePartnerName?: string;
      tradeLicense?: string;
    }> = [];

    for (const c of catalog?.clients ?? []) {
      if (walledThreeEIds.has(c.clientNumber.toLowerCase()) || walledNames.has(c.nameEn.toLowerCase())) continue;
      const agg = buildThreeEClientAggregate(catalog, c.clientNumber);
      const matterMatch = agg.matters.some(
        (m) => m.matterNumber.toLowerCase().includes(q) || m.title.toLowerCase().includes(q)
      );
      const partyMatch = state.parties.find((p) => p.threeEPartyId?.toLowerCase() === c.clientNumber.toLowerCase());
      const reqMatch = state.requests.find(
        (r) =>
          r.threeEClientNumber?.toLowerCase() === c.clientNumber.toLowerCase() &&
          canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)
      );
      const hay = `${c.clientNumber} ${c.nameEn} ${c.nameAr ?? ''} ${c.primaryOfficeCode} ${partyMatch?.nbiArchiveCode ?? ''} ${partyMatch?.identifiers?.tradeLicense ?? ''} ${agg.party3E?.tradeLicenseOrPassport ?? ''}`.toLowerCase();
      if (q && !hay.includes(q) && !matterMatch) continue;
      const k = `3e:${c.clientNumber.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push({
        key: k,
        source: '3e_synced',
        clientNumber: c.clientNumber,
        partyId: partyMatch?.id,
        requestId: reqMatch?.id,
        referenceNumber: reqMatch?.referenceNumber,
        nameEn: c.nameEn,
        nameAr: c.nameAr,
        office: c.primaryOfficeCode,
        status: c.status,
        creditHold: agg.arSummary.creditHold,
        arBalanceAed: agg.arSummary.arBalanceAed,
        matterCount: agg.matters.length,
        nbiArchiveCode: partyMatch?.nbiArchiveCode ?? reqMatch?.nbiArchiveCode,
        responsiblePartnerName: reqMatch?.responsiblePartnerName ?? agg.timekeeper?.displayName,
        tradeLicense: partyMatch?.identifiers?.tradeLicense ?? agg.party3E?.tradeLicenseOrPassport,
      });
      if (candidates.length >= 25) break;
    }

    if (candidates.length < 25) {
      for (const r of state.requests) {
        if (!canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) continue;
        if (r.threeEClientNumber && seen.has(`3e:${r.threeEClientNumber.toLowerCase()}`)) continue;
        const link = r.parties.find((l) => l.relationship === 'client');
        const p = link ? state.parties.find((x) => x.id === link.partyId) : undefined;
        const nameEn = p?.nameEn ?? r.kycRecords[0]?.clientName ?? r.title;
        const hay = `${r.referenceNumber} ${r.threeEClientNumber ?? ''} ${r.threeEMatterNumber ?? ''} ${nameEn} ${p?.nameAr ?? ''} ${p?.nbiArchiveCode ?? ''} ${p?.identifiers?.tradeLicense ?? ''}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        const k = `req:${r.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        candidates.push({
          key: k,
          source: 'local_intake',
          clientNumber: r.threeEClientNumber,
          partyId: p?.id,
          requestId: r.id,
          referenceNumber: r.referenceNumber,
          nameEn,
          nameAr: p?.nameAr,
          office: r.office,
          status: r.state,
          matterCount: r.threeEMatterNumber ? 1 : 0,
          nbiArchiveCode: p?.nbiArchiveCode ?? r.nbiArchiveCode,
          responsiblePartnerName: r.responsiblePartnerName,
          tradeLicense: p?.identifiers?.tradeLicense,
        });
        if (candidates.length >= 30) break;
      }
    }

    res.json({
      syncedAtUtc: catalog?.syncedAtUtc ?? null,
      totalThreeEClients: catalog?.clients?.length ?? 0,
      candidates,
    });
  });

  app.post('/api/renewals/batch', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC Analyst, GC, Conflicts Counsel, Responsible Partner, or IT Admin can raise document renewal requests.' });
    }
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
      return res.status(400).json({ error: 'Select at least one document to request renewal.' });
    }

    const pool = getActiveDbPool();
    const clientNumber = req.body?.clientNumber ? String(req.body.clientNumber).trim() : '';
    let requestId = req.body?.requestId ? String(req.body.requestId).trim() : '';
    let partyId = req.body?.partyId ? String(req.body.partyId).trim() : '';
    const archiveYear = Number(req.body?.archiveYear) || new Date().getUTCFullYear();
    const dueDate = String(req.body?.dueDate ?? new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10)).slice(0, 10);
    const notes = req.body?.notes ? String(req.body.notes).slice(0, 1000) : undefined;

    let target = requestId ? state.requests.find((r) => r.id === requestId) : undefined;
    let clientParty = partyId ? state.parties.find((p) => p.id === partyId) : undefined;
    const threeEAgg = clientNumber ? buildThreeEClientAggregate(state.threeECatalog, clientNumber) : null;

    if (!clientParty && clientNumber) {
      clientParty = state.parties.find((p) => p.threeEPartyId?.toLowerCase() === clientNumber.toLowerCase());
    }
    if (!target && clientNumber) {
      target = state.requests.find((r) => r.threeEClientNumber?.toLowerCase() === clientNumber.toLowerCase());
    }
    if (target && !canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    // Materialize a canonical party & renewal anchor request if client comes purely from 3E locally synced catalog
    const now = new Date().toISOString();
    if (!clientParty && threeEAgg?.client) {
      clientParty = {
        id: `pty-3e-${clientNumber.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase()}`,
        threeEPartyId: threeEAgg.client.clientNumber,
        nameEn: threeEAgg.client.nameEn,
        nameAr: threeEAgg.client.nameAr,
        aliases: [],
        formerNames: [],
        tradingNames: [],
        transliterationVariants: [],
        partyType: threeEAgg.party3E?.partyType ?? 'company',
        clientType: threeEAgg.party3E?.partyType === 'individual' ? 'individual' : 'private_company',
        identifiers: {
          tradeLicense: threeEAgg.party3E?.tradeLicenseOrPassport,
          tradeLicenseOrPassport: threeEAgg.party3E?.tradeLicenseOrPassport,
          issuingJurisdiction: threeEAgg.party3E?.jurisdiction ?? threeEAgg.client.primaryOfficeCode,
        },
        country: threeEAgg.party3E?.country ?? threeEAgg.client.primaryOfficeCode ?? 'UAE',
        nationalityOrIncorporation: threeEAgg.party3E?.country ?? 'UAE',
        industry: 'Elite 3E Client',
        industryRisk: 'standard',
        countryRisk: 'standard',
        ownersAndDirectors: [],
        ownershipComplexity: 'simple',
        lastUpdatedAt: now,
        lastUpdatedBy: user.name,
        source: 'Elite 3E Synced Catalog (Renewal)',
      };
      state.parties.push(clientParty);
      await assignNbiArchiveCodeIdempotent(clientParty, pool, state.parties);
      const initFolder = buildNbiSharePointFolderPath({
        nbiArchiveCode: clientParty.nbiArchiveCode!,
        clientNo: clientParty.threeEPartyId,
        requestCode: clientParty.id,
        year: archiveYear,
      });
      clientParty.sharePointFolderPath = initFolder;
      clientParty.sharePointFolderUrl = buildSharePointFolderWebUrl(initFolder);
      await upsertPartyDb(user, clientParty).catch(() => {});
    }
    if (clientParty && !clientParty.nbiArchiveCode) {
      await assignNbiArchiveCodeIdempotent(clientParty, pool, state.parties);
      await upsertPartyDb(user, clientParty).catch(() => {});
    }

    const resolvedPartner = resolvePartnerPersonaForTimekeeper(
      threeEAgg?.timekeeper?.displayName,
      threeEAgg?.client?.responsibleTimekeeperId,
      state.personas,
      req.body?.responsiblePartnerId || target?.responsiblePartnerId
    );
    const partnerId = String(req.body?.responsiblePartnerId || target?.responsiblePartnerId || resolvedPartner?.id || '');
    const partnerName =
      state.personas.find((u) => u.id === partnerId)?.name ?? resolvedPartner?.name ?? 'Responsible Partner';

    if (!target && clientParty) {
      const reqRef = `REN-${archiveYear}-${clientNumber || clientParty.id.slice(-4).toUpperCase()}`;
      const newReqId = `req-ren-${crypto.randomUUID().slice(0, 6)}`;
      const activeWf = state.workflowConfigs?.[0];
      const activeForm = state.formConfigs?.[0];
      const model = getPublishedRiskModel();
      const folderMetaInit = resolvePartyClientFolderMeta({
        party: clientParty,
        clientNo: clientNumber || clientParty.threeEPartyId || null,
        requestCode: reqRef,
        year: archiveYear,
      });
      const anchorReq: IntakeRequest = {
        id: newReqId,
        referenceNumber: reqRef,
        title: `${clientParty.nameEn} - KYC Renewal (${archiveYear})`,
        requestType: 'new_matter_existing_client',
        jurisdiction: 'onshore',
        office: threeEAgg?.client?.primaryOfficeCode ?? user.office,
        practice: user.practice,
        estimatedFeeAed: 0,
        serviceComplexity: 'in_scope_routine',
        fundsType: 'fees_only_clear',
        deliveryChannel: 'met_verified',
        adverseMediaLevel: 'none',
        state: 'Open',
        requesterId: user.id,
        requesterName: user.name,
        requesterEmail: user.email.toLowerCase(),
        responsiblePartnerId: partnerId,
        responsiblePartnerName: partnerName,
        feeEarnerIds: [user.id],
        confidentialityLevel: 'standard',
        fastTrackEligible: false,
        fastTrackActive: false,
        urgentOpening: {
          requested: false,
          approved: false,
          timeEntryCapped: false,
          billingBlocked: false,
          autoSuspended: false,
        },
        jointClients: false,
        adversePartiesConfirmedNone: true,
        parties: [{ partyId: clientParty.id, relationship: 'client', addedAt: now, addedBy: user.name }],
        pinnedVersions: {
          workflowVersion: activeWf?.version ?? 'v1.0',
          riskModelVersion: model.version,
          rulesVersion: 'v1.0',
          formVersion: activeForm?.version ?? 'v1.0',
        },
        gates: activeWf
          ? buildInitialGates({
              workflowConfig: activeWf,
              riskBand: 'Medium',
              isUrgent: false,
              startIso: now,
              submitNow: true,
              submittedBy: user.name,
            })
          : [],
        threeEClientNumber: clientNumber || clientParty.threeEPartyId,
        threeEMatterNumber: threeEAgg?.matters?.[0]?.matterNumber,
        nbiArchiveCode: folderMetaInit.nbiArchiveCode,
        sharePointFolderPath: folderMetaInit.folderPath,
        sharePointFolderUrl: folderMetaInit.sharepointUrl,
        kycRecords: [
          {
            id: `kyc-${crypto.randomUUID().slice(0, 6)}`,
            requestId: newReqId,
            clientPartyId: clientParty.id,
            clientName: clientParty.nameEn,
            inAmlScope: true,
            amlScopeRationale: 'Existing Elite 3E client periodic KYC renewal.',
            cddLevel: clientParty.countryRisk === 'high' ? 'enhanced' : 'standard',
            cddStatus: 'evidence_collected',
            uboVerified: false,
            seniorOfficialFallbackUsed: false,
            sourceOfFunds: 'Pending renewal verification',
            sourceOfWealth: 'Pending renewal verification',
            sofVerified: false,
            eddCompleted: false,
            externalPortalStatus: 'not_sent',
            reusedFrom3E: true,
            jointRetainerConsentSigned: true,
            screeningMatches: [],
          },
        ],
        approvals: [],
        engagement: {
          templateName: 'Periodic KYC Renewal',
          templateVersion: 'v1.0',
          status: 'signed',
          feeArrangement: 'Existing Engagement',
          retainerAmountAed: 0,
          billingCurrency: 'AED',
          clientTermsSummary: 'Ongoing client KYC refresh.',
          outsideCounselGuidelines: 'None.',
          threeEBillingRulesValidatedByFinance: true,
        },
        legalHold: false,
        retentionYears: 5,
        createdAt: now,
        updatedAt: now,
        slaBreached: false,
      };
      state.requests.unshift(anchorReq);
      await saveRequestDb(user, anchorReq).catch(() => {});
      target = anchorReq;
    }

    if (!target) {
      return res.status(404).json({ error: 'Unable to locate or initialize client record for batch renewal.' });
    }

    const folderMeta = resolvePartyClientFolderMeta({
      party: clientParty,
      clientNo: target.threeEClientNumber || clientNumber || clientParty?.threeEPartyId || null,
      requestCode: target.referenceNumber,
      year: archiveYear,
    });

    let assignedEaId = req.body?.assignedEaId ? String(req.body.assignedEaId).trim() : '';
    if (!assignedEaId) {
      const primary = state.partnerEaMappings.find(
        (m) => m.partnerUserId === partnerId && m.status === 'active' && m.isPrimary
      );
      if (primary) assignedEaId = primary.eaUserId;
    }

    const created: DocumentRenewalRequest[] = [];
    const skipped: Array<{ documentName: string; reason: string }> = [];

    for (const rawItem of items.slice(0, 25)) {
      const docTypeRaw = String(rawItem?.docType ?? 'other') as KycDocType;
      const docType: KycDocType = VALID_KYC_DOC_TYPES.has(docTypeRaw) ? docTypeRaw : 'other';
      const documentName = String(rawItem?.documentName ?? '').trim();
      if (!documentName) continue;
      const alreadyOpen = state.documentRenewalRequests.some(
        (dr) =>
          dr.requestId === target!.id &&
          dr.docType === docType &&
          dr.documentName.toLowerCase() === documentName.toLowerCase() &&
          ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)
      );
      if (alreadyOpen && !req.body?.allowDuplicate) {
        skipped.push({ documentName, reason: 'Active renewal already exists' });
        continue;
      }
      const renewal: DocumentRenewalRequest = {
        id: generateRenewalId(),
        requestId: target.id,
        partyId: clientParty?.id,
        clientName: clientParty?.nameEn || target.kycRecords[0]?.clientName || target.title,
        matterNumber: rawItem?.matterNumber ? String(rawItem.matterNumber) : target.threeEMatterNumber,
        responsiblePartnerId: partnerId,
        assignedEaId: assignedEaId || undefined,
        sourceDocId: rawItem?.sourceDocId ? String(rawItem.sourceDocId) : undefined,
        docType,
        documentName,
        expiryDate: rawItem?.expiryDate ? String(rawItem.expiryDate).slice(0, 10) : undefined,
        dueDate: rawItem?.dueDate ? String(rawItem.dueDate).slice(0, 10) : dueDate,
        archiveYear,
        nbiArchiveCode: folderMeta.nbiArchiveCode,
        sharepointFolderPath: folderMeta.folderPath,
        sharepointUrl: folderMeta.sharepointUrl,
        status: 'pending',
        notes: rawItem?.notes ? String(rawItem.notes).slice(0, 1000) : notes,
        createdBy: user.id,
        createdAt: now,
        updatedAt: now,
      };
      state.documentRenewalRequests.unshift(renewal);
      if (pool) await upsertDocumentRenewalRequestDb(pool, renewal).catch(() => {});
      created.push(renewal);
    }

    if (created.length > 0) {
      await recordAudit(req, user, {
        action: 'DOCUMENT_RENEWAL_BATCH_REQUESTED',
        objectType: 'DocumentRenewalRequest',
        objectId: target.referenceNumber,
        afterValue: `Created ${created.length} renewal(s) (${skipped.length} skipped) | ${folderMeta.folderPath} | EA=${assignedEaId || 'unassigned'} | Year=${archiveYear}`,
        delegateForUserId: userHasRole(user, 'executive_assistant') ? partnerId : undefined,
      });
    }

    res.status(201).json({
      created,
      skipped,
      requestId: target.id,
      referenceNumber: target.referenceNumber,
      sharepointFolderPath: folderMeta.folderPath,
    });
  });

  app.post('/api/renewals', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC Analyst, GC, Conflicts Counsel, Responsible Partner, or IT Admin can raise document renewal requests.' });
    }
    const requestId = String(req.body?.requestId ?? '').trim();
    const target = state.requests.find((r) => r.id === requestId);
    if (!target) return res.status(404).json({ error: 'Client/Matter intake request not found.' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const clientLink = target.parties.find((l) => l.relationship === 'client');
    const clientParty =
      state.parties.find((p) => p.id === clientLink?.partyId) ??
      state.parties.find((p) => p.nameEn.toLowerCase() === (target.kycRecords[0]?.clientName ?? '').toLowerCase());
    const pool = getActiveDbPool();
    if (clientParty && !clientParty.nbiArchiveCode) {
      await assignNbiArchiveCodeIdempotent(clientParty, pool, state.parties);
    }
    const archiveYear = Number(req.body?.archiveYear) || new Date().getUTCFullYear();
    const folderMeta = resolvePartyClientFolderMeta({
      party: clientParty,
      clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
      requestCode: target.referenceNumber,
      year: archiveYear,
    });
    const partnerId = String(req.body?.responsiblePartnerId || target.responsiblePartnerId || '');
    // Default to Primary EA mapped to Responsible Partner when not explicitly selected
    let assignedEaId = req.body?.assignedEaId ? String(req.body.assignedEaId).trim() : '';
    if (!assignedEaId) {
      const primary = state.partnerEaMappings.find(
        (m) => m.partnerUserId === partnerId && m.status === 'active' && m.isPrimary
      );
      if (primary) assignedEaId = primary.eaUserId;
    }
    const docTypeRaw = String(req.body?.docType ?? 'trade_license_cr') as KycDocType;
    const docType: KycDocType = VALID_KYC_DOC_TYPES.has(docTypeRaw) ? docTypeRaw : 'other';
    const documentName = String(req.body?.documentName ?? '').trim();
    if (!documentName) return res.status(400).json({ error: 'documentName is required.' });
    const dueDate = String(req.body?.dueDate ?? new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10)).slice(0, 10);
    const now = new Date().toISOString();
    const renewal: DocumentRenewalRequest = {
      id: generateRenewalId(),
      requestId: target.id,
      partyId: clientParty?.id,
      clientName: clientParty?.nameEn || target.kycRecords[0]?.clientName || target.title,
      matterNumber: target.threeEMatterNumber,
      responsiblePartnerId: partnerId,
      assignedEaId: assignedEaId || undefined,
      sourceDocId: req.body?.sourceDocId ? String(req.body.sourceDocId) : undefined,
      docType,
      documentName,
      expiryDate: req.body?.expiryDate ? String(req.body.expiryDate).slice(0, 10) : undefined,
      dueDate,
      archiveYear,
      nbiArchiveCode: folderMeta.nbiArchiveCode,
      sharepointFolderPath: folderMeta.folderPath,
      sharepointUrl: folderMeta.sharepointUrl,
      status: 'pending',
      notes: req.body?.notes ? String(req.body.notes).slice(0, 1000) : undefined,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };
    state.documentRenewalRequests.unshift(renewal);
    if (pool) await upsertDocumentRenewalRequestDb(pool, renewal).catch(() => {});
    await recordAudit(req, user, {
      action: 'DOCUMENT_RENEWAL_REQUESTED',
      objectType: 'DocumentRenewalRequest',
      objectId: renewal.id,
      afterValue: `${renewal.documentName} | ${renewal.sharepointFolderPath} | EA=${renewal.assignedEaId ?? 'unassigned'} | Year=${renewal.archiveYear}`,
      delegateForUserId: userHasRole(user, 'executive_assistant') ? partnerId : undefined,
    });
    res.status(201).json(renewal);
  });

  app.post('/api/renewals/:id/upload', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-Only Auditor cannot upload renewal documents.' });
    }
    const renewal = state.documentRenewalRequests.find((r) => r.id === req.params.id);
    if (!renewal) return res.status(404).json({ error: 'Renewal request not found.' });
    const target = state.requests.find((r) => r.id === renewal.requestId);
    if (!target) return res.status(404).json({ error: 'Parent client/matter request not found.' });

    // Ethical Wall Supremacy check
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Ethical Wall / Row-Level Security policy.' });
    }

    const isEa = userHasRole(user, 'executive_assistant');
    const isAdminOrCompliance = userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel']);
    if (isEa && !isAdminOrCompliance) {
      // Strict Re-upload Rejection Rule: only uploaded_by_ea_id may re-upload rejected items
      if (renewal.status === 'rejected_reupload' && renewal.uploadedByEaId && renewal.uploadedByEaId !== user.id) {
        return res.status(403).json({
          error: 'Rejected document must be re-uploaded strictly by the original uploading Executive Assistant.',
        });
      }
      const allowedByScope = canEaPerformTask(
        user,
        target,
        'expiry_renewals',
        state.ethicalWalls,
        state.breakGlassRequests,
        state.partnerEaMappings,
        state.documentRenewalRequests
      );
      const isDirectAssignee = renewal.assignedEaId === user.id || renewal.uploadedByEaId === user.id;
      if (!allowedByScope && !isDirectAssignee) {
        return res.status(403).json({ error: 'You do not have expiry_renewals scope for this Partner or direct assignment.' });
      }
    } else if (!isAdminOrCompliance && !userHasAnyRole(user, ['responsible_partner', 'fee_earner'])) {
      return res.status(403).json({ error: 'Not authorized to upload renewal documents.' });
    }

    const fileNameRaw = String(req.body?.fileName ?? `${renewal.documentName}.pdf`);
    const contentBase64 = String(req.body?.contentBase64 ?? '');
    if (!contentBase64) return res.status(400).json({ error: 'contentBase64 is required.' });

    let saved: ReturnType<typeof savePrivateFile>;
    try {
      saved = savePrivateFile(`ren-${renewal.id}`, fileNameRaw, contentBase64);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }

    const clientLinkUp = target.parties.find((l) => l.relationship === 'client');
    const clientParty =
      state.parties.find((p) => p.id === (renewal.partyId || clientLinkUp?.partyId)) ??
      state.parties.find((p) => p.nameEn.toLowerCase() === renewal.clientName.toLowerCase());
    const pool = getActiveDbPool();
    if (clientParty && !clientParty.nbiArchiveCode) {
      await assignNbiArchiveCodeIdempotent(clientParty, pool, state.parties);
    }
    const year = renewal.archiveYear || new Date().getUTCFullYear();
    const folderPath = buildNbiSharePointFolderPath({
      nbiArchiveCode: clientParty?.nbiArchiveCode || renewal.nbiArchiveCode || 'NBI-Arc 001',
      clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
      requestCode: target.referenceNumber,
      year,
    });
    const spCfg = getSharePointConfigStatus();
    let sharepointUrl = renewal.sharepointUrl || buildSharePointFolderWebUrl(folderPath);
    let sharepointDrivePath: string | undefined;
    let sharepointItemId: string | undefined;
    if (spCfg.configured) {
      const up = await uploadFileToSharePointFolder({
        referenceNumber: target.referenceNumber,
        fileName: saved.fileName,
        content: saved.buffer,
        folderPath,
        nbiArchiveCode: clientParty?.nbiArchiveCode || renewal.nbiArchiveCode,
        clientNo: target.threeEClientNumber || clientParty?.threeEPartyId || null,
        archiveYear: year,
      });
      if (up.ok) {
        sharepointUrl = up.webUrl || sharepointUrl;
        sharepointDrivePath = up.drivePath;
        sharepointItemId = up.itemId;
      }
    }

    const docId = `kdoc-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const extracted = await extractKycDocumentFields({
      fileName: saved.fileName,
      buffer: saved.buffer,
      mimeType: inferMimeType(saved.fileName),
    }).catch(() => undefined);
    const kycDoc: KycDocumentReviewRow = {
      id: docId,
      requestId: target.id,
      kycId: target.kycRecords[0]?.id ?? target.id,
      fileName: saved.fileName,
      docType: renewal.docType,
      source: 'internal',
      mimeType: inferMimeType(saved.fileName),
      sizeBytes: saved.sizeBytes,
      sha256: saved.sha256,
      sharepointUrl: sharepointUrl || saved.storagePath,
      sharepointDrivePath,
      nbiArchiveCode: clientParty?.nbiArchiveCode || renewal.nbiArchiveCode || 'NBI-Arc 001',
      sharepointFolderPath: folderPath,
      sharepointItemId,
      uploadedByEaId: isEa ? user.id : renewal.uploadedByEaId,
      archiveYear: year,
      reviewStatus: 'pending_review',
      extractionStatus: extracted?.status ?? 'manual',
      extractionNote: extracted?.note,
      extractedJson: extracted?.rawJson ?? {},
      uploadedBy: user.name,
      uploadedAt: now,
      updatedAt: now,
      privateStorageKey: path.basename(saved.storagePath.replace(/^private:\/\/portal\//, '')),
      hasLocalPreview: true,
    };
    if (isPostgresOnlyMode()) {
      await saveRequestDb(user, target);
      const savedOk = await saveDocRecord(kycDoc);
      if (!savedOk) {
        throw new Error('PostgreSQL database with RLS is unavailable. Cannot store renewal document metadata.');
      }
      await saveDocBlob(kycDoc.id, target.id, kycDoc.mimeType, kycDoc.sizeBytes, saved.buffer);
    } else {
      inMemoryKycDocs.set(kycDoc.id, kycDoc);
      saveLocalKycDocsSnapshot();
      if (pool) await upsertKycDocumentReviewDb(pool, kycDoc).catch(() => {});
      await saveDocBlob(kycDoc.id, target.id, kycDoc.mimeType, kycDoc.sizeBytes, saved.buffer);
    }

    renewal.uploadedByEaId = isEa ? user.id : renewal.uploadedByEaId;
    renewal.sourceDocId = kycDoc.id;
    renewal.nbiArchiveCode = kycDoc.nbiArchiveCode;
    renewal.sharepointFolderPath = folderPath;
    renewal.sharepointItemId = sharepointItemId ?? renewal.sharepointItemId;
    renewal.sharepointUrl = sharepointUrl ?? renewal.sharepointUrl;
    renewal.status = 'uploaded';
    renewal.rejectionReason = undefined;
    renewal.updatedAt = now;
    if (pool) {
      if (isPostgresOnlyMode()) {
        await upsertDocumentRenewalRequestDb(pool, renewal);
      } else {
        await upsertDocumentRenewalRequestDb(pool, renewal).catch(() => {});
      }
    }

    await recordAudit(req, user, {
      action: 'DOCUMENT_RENEWAL_UPLOADED',
      objectType: 'DocumentRenewalRequest',
      objectId: renewal.id,
      afterValue: `${saved.fileName} -> ${folderPath} (doc=${kycDoc.id})`,
      delegateForUserId: isEa ? renewal.responsiblePartnerId : undefined,
    });
    res.status(201).json({
      renewal,
      document: sanitizeKycDocForRole(kycDoc, canReviewKycDocs(user, state.delegations, state.personas)),
    });
  });

  app.post('/api/renewals/:id/cancel', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner', 'it_admin'])) {
      return res.status(403).json({ error: 'Not authorized to cancel renewal requests.' });
    }
    const renewal = state.documentRenewalRequests.find((r) => r.id === req.params.id);
    if (!renewal) return res.status(404).json({ error: 'Renewal request not found.' });
    renewal.status = 'cancelled';
    renewal.notes = String(req.body?.reason ?? renewal.notes ?? 'Cancelled').slice(0, 1000);
    renewal.updatedAt = new Date().toISOString();
    const pool = getActiveDbPool();
    if (pool) await upsertDocumentRenewalRequestDb(pool, renewal).catch(() => {});
    await recordAudit(req, user, {
      action: 'DOCUMENT_RENEWAL_CANCELLED',
      objectType: 'DocumentRenewalRequest',
      objectId: renewal.id,
      afterValue: renewal.notes,
    });
    res.json(renewal);
  });

  // Unused import guard
  void getPublishedRiskModel;
}
