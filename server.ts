import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { isReadOnlyAuditorOnly, userHasAnyRole, userHasRole } from './src/lib/roles.ts';
import {
  acknowledgeWallDb,
  findUserInDb,
  getActiveDbPool,
  getDbStatus,
  initSupabaseDatabase,
  isPostgresOnlyMode,
  insertAuditEventDb,
  insertConflictSnapshotDb,
  insertPartyRelationshipDb,
  loadLocalRequestsSnapshot,
  loadRequestsFromDb,
  mergePartiesDb,
  runRlsSelfTestDb,
  saveBreakGlassDb,
  saveComplianceSettingsDb,
  saveConflictWaiverDb,
  saveDedupDecisionDb,
  saveDelegationDb,
  saveEthicalWallDb,
  saveFormConfigDb,
  allocateNextRequestIdentifiers,
  saveLocalRequestsSnapshot,
  saveRequestConditionDb,
  saveRequestDb,
  saveRequestDocumentDb,
  saveThreeESyncRunDb,
  saveWorkflowConfigDb,
  updateRecertificationDb,
  updateRequestClaimDb,
  upsertPartyDb,
  upsertSynonymDb,
  verifyAuditChainDb,
} from './src/server/db.ts';
import {
  appendAuditEvent,
  buildWallFilteredClearanceReportHtml,
  canUserAccessMlroStore,
  canUserAccessRequest,
  checkSegregationOfDuties,
  compileRequestSearchList,
  detectDuplicatePartyCandidates,
  evaluateRiskAssessment,
  isUserWalledOut,
  isUserWalledOutOfRecordId,
  runConflictsSearchEngine,
  sanitizeRequestForRole,
  updateGateStatus,
  verifyAuditChain,
} from './src/server/engine.ts';
import {
  buildReconciliationReport,
  checkSupabaseConnectivity,
  detectDefaultBridgerEnv,
  enqueueIntegrationJob,
  getBridgerConnectorProfile,
  getIManageConnectorProfile,
  getSupabaseConnectorProfile,
  mockBridgerScreening,
  mockThreeEPrefill,
  probeBridgerConnectivity,
  type VendorStatusState,
  isIManageIntegrationEnabled,
} from './src/server/integrations.ts';
import {
  checkBridgerWsdl,
  getBridgerDataFileList,
  getBridgerResultRecords,
  getBridgerSoapConfigStatus,
  getLastBridgerRateLimitInfo,
  runBridgerValidationSuite,
  screenEntitiesViaBridgerSoap,
  searchBridgerResultRecords,
  type BridgerEntityRole,
  type BridgerSearchEntityInput,
} from './src/server/bridgerSoapConnector.ts';
import {
  getCachedBridgerSearchOverride,
  getCachedIntegrationSettings,
  getRecentBridgerRuns,
  initIntegrationSettingsStore,
  recordBridgerScreeningRun,
  updatePersistedIntegrationSettings,
} from './src/server/integrationSettingsStore.ts';
import {
  getPublicSupabaseAuthConfig,
  invalidateCachedAuthToken,
  isM365SsoRequired,
  probeSupabaseAzureProvider,
  verifyM365BearerRequest,
} from './src/server/auth.ts';
import { maskWalledConflictHit } from './supabase/functions/conflicts-search-proxy/index.ts';
import { evaluateGateTransition } from './supabase/functions/workflow-gate-engine/index.ts';
import {
  DELEGATIONS,
  ETHICAL_WALLS,
  INITIAL_ACCESS_RECERTIFICATIONS,
  INITIAL_BREAK_GLASS_REQUESTS,
  INITIAL_COMPLIANCE_SETTINGS,
  INITIAL_DOCUMENT_RENEWAL_REQUESTS,
  INITIAL_FORM_CONFIGS,
  INITIAL_INTEGRATION_JOBS,
  INITIAL_PARTNER_EA_MAPPINGS,
  INITIAL_PARTY_RELATIONSHIPS,
  INITIAL_WORKFLOW_CONFIGS,
  INTAKE_REQUESTS,
  LATERAL_HIRE_DISCLOSURES,
  MLRO_CASES,
  MONITORING_ALERTS,
  PARTIES,
  PERSONAL_INTEREST_DECLARATIONS,
  PROCESS_TRIGGER_RULES,
  RISK_MODELS,
  SYNONYMS,
  USER_PERSONAS,
} from './src/server/seedData.ts';
import {
  buildInitialGates,
  collectRequestKycSubjects,
  computeSlaEscalationAlerts,
  generateDocumentId,
  getActiveFormConfig,
  parseBriefTextToSuggestions,
  shouldRevokeFastTrack,
} from './src/server/workflowHelpers.ts';
import {
  getLocalTableStoreStatus,
  hydrateStateFromLocalTables,
  persistDirtyLocalTables,
  saveLocalTable,
} from './src/server/localStateStore.ts';
import {
  buildDefaultAccessMatrix,
  canAccessFunction,
  canAccessPage,
  computeEffectiveAccess,
} from './src/lib/accessControl.ts';
import {
  getCachedAccessMatrix,
  hydrateAccessMatrix,
  saveAccessMatrix,
} from './src/server/accessMatrixStore.ts';
import type { ThreeESyncResponse } from './supabase/functions/integration-3e-sync/index.ts';
import { probeIManageCloudConnectivity } from './src/server/iManageCloudAdapter.ts';
import {
  buildNbiSharePointFolderPath,
  buildSharePointFolderWebUrl,
  getSharePointConfigStatus,
  probeSharePointConnectivity,
  reconcilePendingSharePointFolder,
} from './src/server/sharePointGraphAdapter.ts';
import {
  assignNbiArchiveCodeIdempotent,
  loadDocumentRenewalRequestsDb,
  loadPartnerEaMappingsDb,
  reconcileRequestDocsSharePointPathDb,
  syncMemoryNbiSeqFromParties,
  upsertDocumentRenewalRequestDb,
  upsertPartnerEaMappingDb,
} from './src/server/dbPartnerEa.ts';
import {
  discoverODataPreviewEntitySets,
  executeODataPreviewGet,
  getElite3EConnectionLogs,
  getElite3EOverview,
  getElite3EPreviewReadiness,
  isValidElite3EConnectionId,
  lookupElite3EFullPersonProfile,
  searchElite3EODataPreviewParties,
  syncElite3EListingFromPreview,
  syncFromElite3EODataPreview,
  testElite3EConnection,
  updateElite3EConnectionConfig,
} from './src/server/elite3eManager.ts';
import {
  getLocalElite3ESyncMeta,
  loadElite3ECatalogSnapshotFromDb,
  loadLocalElite3ECatalog,
  mergeAndSaveElite3ECatalog,
  saveElite3ECatalogSnapshotToDb,
} from './src/server/elite3eLocalStore.ts';
import {
  applyAndSaveListingSync,
  getListingMeta,
  inspectListingTable,
  loadListingFromDb,
  saveListingToDb,
} from './src/server/elite3eListingStore.ts';
import {
  loadElite3EPartnersDb,
  loadLocalElite3EPartnersSnapshot,
  loadLocalPartnerEaMappingsSnapshot,
  saveLocalPartnerEaMappingsSnapshot,
} from './src/server/elite3ePartnerStore.ts';
import {
  acknowledgeTokenRotation,
  getPilotGovernanceStatus,
  observeWatchInvoiceFromPreview,
  runTests65Ato65H,
  runTokenHygieneAudit,
  syncInvMasterBatchFromPreview,
} from './src/server/elite3eInvoicePilot.ts';
import {
  findSharedAffiliationSignals,
  findSharedAffiliationSignalsWithStatus,
  getBusinessIntelligenceOverview,
  getClientBusinessIntelSummary,
  syncVerifiedBusinessIntelligenceFromPreview,
} from './src/server/elite3eBusinessIntelligence.ts';
import { csvCell } from './src/server/renewalLookupHelper.ts';
import {
  hardenPrivateStorage,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedBufferFileAtomic,
} from './src/server/cryptoVault.ts';
import { executeBridgerScreeningAdapter } from './supabase/functions/bridger-screening-adapter/index.ts';
import {
  getSanctionsOverview,
  searchSanctionsEntries,
  startSanctionsNightlyScheduler,
  syncSanctionsFromUpload,
  syncSanctionsFromUrl,
  validateSanctionsFeedUrl,
} from './src/server/sanctionsListEngine.ts';
import {
  retirePublishedRiskModelsDb,
  saveRiskModelDb,
  seedAndHydratePhase567,
  upsertMlroCaseDb,
} from './src/server/dbPhase567.ts';
import { registerPhase567Routes } from './src/server/phase567Routes.ts';
import {
  DEFAULT_SECURITY_GROUPS,
  buildDefaultMemberships,
  loadLocalUsersSnapshot,
  saveLocalUsersSnapshot,
  seedAndLoadUserGroupsDb,
} from './src/server/userGroupService.ts';
import { registerUserGroupRoutes } from './src/server/userGroupRoutes.ts';
import { registerNexlRoutes } from './src/server/nexlRoutes.ts';
import { registerProposalRoutes } from './src/server/proposalRoutes.ts';
import { hydrateNexlStoreFromDb } from './src/server/nexlStore.ts';
import { getUserRoles } from './src/lib/roles.ts';
import {
  buildUnifiedG7IdempotencyKeys,
  buildUnifiedG7OutboundPayloads,
  canUserRolesInitiateCategory,
  getNbiControlPlaneSnapshot,
  getPublishedVersionForCategoryCode,
  hydrateNbiControlPlane,
} from './src/server/nbiControlPlaneStore.ts';
import { evaluateCategoryVersion } from './src/server/nbiRuleEngine.ts';
import { registerNbiControlPlaneRoutes } from './src/server/nbiControlPlaneRoutes.ts';
import { registerElite3EPartyRelationshipRoutes } from './src/server/elite3ePartyRelationships.ts';
import { registerElite3ECountryRoutes } from './src/server/elite3eCountries.ts';
import { normalizeIsoCountry } from './src/lib/isoCountries.ts';
import type {
  AccessRecertificationRecord,
  AuditEvent,
  BreakGlassRequest,
  ComplianceSettings,
  DelegationRule,
  DocumentRenewalRequest,
  DuplicatePartyCandidate,
  EthicalWall,
  FormConfigVersion,
  GateId,
  HitDisposition,
  IntakeRequest,
  IntegrationJob,
  IssueClassification,
  LateralHireDisclosure,
  MlroRestrictedCase,
  MonitoringAlert,
  Elite3EPartnerRecord,
  PartnerEaMapping,
  PartyRecord,
  PartyRelationship,
  PersonalInterestDeclaration,
  ProcessTriggerRule,
  RequestBriefDocument,
  RequestPartyLink,
  RiskBand,
  RiskModelVersion,
  Role,
  SecurityGroup,
  StructuredCondition,
  SynonymEntry,
  ThreeESyncRunRecord,
  UserGroupMembership,
  UserPersona,
  WorkflowConfigVersion,
} from './src/types/domain.ts';

dotenv.config();

const vaultStartup = hardenPrivateStorage();
console.info(
  `[cryptoVault] Private storage hardened (${vaultStartup.dirsHardened} dir(s), ${vaultStartup.filesHardened} file(s) -> 0700/0600) · encryption=${vaultStartup.encryptionActive ? 'AES-256-GCM' : 'transition-waiting-for-key'} · migrated=${vaultStartup.filesMigrated}`
);

const PORT = Number(process.env.PORT) || 3000;

// In-memory synthetic operational store (per Working Rule 6: synthetic data outside production)
const state = {
  personas: structuredClone(USER_PERSONAS) as UserPersona[],
  parties: structuredClone(PARTIES) as PartyRecord[],
  partyRelationships: structuredClone(INITIAL_PARTY_RELATIONSHIPS) as PartyRelationship[],
  dedupReviews: [] as DuplicatePartyCandidate[],
  threeESyncRuns: [] as ThreeESyncRunRecord[],
  threeECatalog: (loadLocalElite3ECatalog()?.catalog ?? null) as ThreeESyncResponse | null,
  formConfigs: structuredClone(INITIAL_FORM_CONFIGS) as FormConfigVersion[],
  workflowConfigs: structuredClone(INITIAL_WORKFLOW_CONFIGS) as WorkflowConfigVersion[],
  synonyms: structuredClone(SYNONYMS) as SynonymEntry[],
  riskModels: structuredClone(RISK_MODELS) as RiskModelVersion[],
  processRules: structuredClone(PROCESS_TRIGGER_RULES) as ProcessTriggerRule[],
  ethicalWalls: structuredClone(ETHICAL_WALLS) as EthicalWall[],
  requests: structuredClone(INTAKE_REQUESTS) as IntakeRequest[],
  mlroCases: structuredClone(MLRO_CASES) as MlroRestrictedCase[],
  monitoringAlerts: structuredClone(MONITORING_ALERTS) as MonitoringAlert[],
  personalInterests: structuredClone(PERSONAL_INTEREST_DECLARATIONS) as PersonalInterestDeclaration[],
  lateralHires: structuredClone(LATERAL_HIRE_DISCLOSURES) as LateralHireDisclosure[],
  delegations: structuredClone(DELEGATIONS) as DelegationRule[],
  complianceSettings: structuredClone(INITIAL_COMPLIANCE_SETTINGS) as ComplianceSettings,
  breakGlassRequests: structuredClone(INITIAL_BREAK_GLASS_REQUESTS) as BreakGlassRequest[],
  accessRecertifications: structuredClone(INITIAL_ACCESS_RECERTIFICATIONS) as AccessRecertificationRecord[],
  integrationJobs: structuredClone(INITIAL_INTEGRATION_JOBS) as IntegrationJob[],
  securityGroups: DEFAULT_SECURITY_GROUPS.map((g) => ({
    ...g,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })) as SecurityGroup[],
  userGroupMemberships: buildDefaultMemberships(USER_PERSONAS) as UserGroupMembership[],
  partnerEaMappings: structuredClone(INITIAL_PARTNER_EA_MAPPINGS) as PartnerEaMapping[],
  elite3ePartners: [] as Elite3EPartnerRecord[],
  documentRenewalRequests: structuredClone(INITIAL_DOCUMENT_RENEWAL_REQUESTS) as DocumentRenewalRequest[],
  auditLog: [] as AuditEvent[],
  vendorStatus: {
    threeEAvailable: true,
    bridgerAvailable: true,
    sharePointAvailable: true,
    iManageAvailable: isIManageIntegrationEnabled(),
    entraIdAvailable: true,
    ...getCachedIntegrationSettings().vendorStatus,
    ...(isIManageIntegrationEnabled() ? {} : { iManageAvailable: false }),
  } as VendorStatusState,
  bridgerEnvironment: (getCachedIntegrationSettings().bridgerEnvironment ??
    detectDefaultBridgerEnv()) as 'test' | 'production',
};
syncMemoryNbiSeqFromParties(state.parties);

// Bootstrap initial risk assessments and baseline audit events
const publishedModel = state.riskModels.find((m) => m.status === 'published')!;
for (const req of state.requests) {
  req.riskAssessment = evaluateRiskAssessment({
    request: req,
    parties: state.parties,
    model: publishedModel,
    rules: state.processRules,
  });
}

appendAuditEvent(state.auditLog, {
  actor: state.personas.find((u) => u.role === 'compliance_mlro') ?? state.personas[0],
  action: 'SYSTEM_CONFIG_PUBLISHED',
  objectType: 'RiskModelVersion',
  objectId: publishedModel.version,
  afterValue: 'Published 9-factor scoring model (0-100) & 8 process trigger rules',
  reason: 'Initial baseline compliance governance approval',
});

appendAuditEvent(state.auditLog, {
  actor: state.personas.find((u) => u.role === 'conflicts_counsel') ?? state.personas[0],
  action: 'ETHICAL_WALL_ENFORCED',
  objectType: 'EthicalWall',
  objectId: 'wall-001',
  afterValue: 'Exclusionary wall active & verified in iManage (IMG-WALL-VERIFIED-99210)',
  reason: 'DIAC Arbitration confidentiality & prior representation exclusion',
});

appendAuditEvent(state.auditLog, {
  actor: state.personas.find((u) => u.role === 'compliance_mlro') ?? state.personas[0],
  action: 'MLRO_RESTRICTED_CASE_OPENED',
  objectType: 'MlroRestrictedCase',
  objectId: 'mlro-001',
  afterValue: 'Freezing measures & goAML draft initiated',
  reason: 'Confirmed synthetic UAE Local Terrorist List match',
  restrictedStore: true,
});

type AuthedRequest = Request & {
  authPersona?: UserPersona;
  authMeta?: { email: string; entraObjectId: string; tenantId?: string; mfaVerified: boolean; provider: 'azure' };
};

function getActiveUser(req: Request): UserPersona {
  const authed = (req as AuthedRequest).authPersona;
  if (authed) return authed;
  if (isM365SsoRequired()) {
    throw new Error('Unauthorized: Microsoft 365 SSO authentication required.');
  }
  const userId = (req.headers['x-user-id'] as string) || 'usr-sjamal-01';
  return state.personas.find((u) => u.id === userId) ?? state.personas[0];
}

function resolveDelegateContext(req: Request, actor: UserPersona): { delegateId?: string; delegateName?: string } {
  const requestedFromId = req.headers['x-delegate-for'] as string | undefined;
  const now = Date.now();
  const activeDel = state.delegations.find(
    (d) =>
      d.active &&
      d.toUserId === actor.id &&
      (!requestedFromId || d.fromUserId === requestedFromId) &&
      new Date(d.startsAt).getTime() <= now &&
      new Date(d.expiresAt).getTime() >= now
  );
  if (!activeDel) return {};
  return { delegateId: activeDel.fromUserId, delegateName: activeDel.fromUserName };
}

async function recordAudit(
  req: Request | null,
  actor: UserPersona,
  params: {
    action: string;
    objectType: string;
    objectId: string;
    beforeValue?: string;
    afterValue?: string;
    reason?: string;
    correlationId?: string;
    restrictedStore?: boolean;
    delegateForUserId?: string;
  }
) {
  const del = req ? resolveDelegateContext(req, actor) : {};
  let delegateForUserId = params.delegateForUserId ?? del.delegateId;
  let delegateName = del.delegateName;
  if (!delegateForUserId && userHasRole(actor, 'executive_assistant')) {
    const reqPartner = req ? String(req.headers['x-delegate-for'] ?? '').trim() : '';
    const eaMapping =
      (reqPartner
        ? state.partnerEaMappings.find((m) => m.eaUserId === actor.id && m.partnerUserId === reqPartner && m.status === 'active')
        : undefined) ??
      state.partnerEaMappings.find((m) => m.eaUserId === actor.id && m.status === 'active' && m.isPrimary) ??
      state.partnerEaMappings.find((m) => m.eaUserId === actor.id && m.status === 'active');
    if (eaMapping) {
      delegateForUserId = eaMapping.partnerUserId ?? undefined;
      delegateName =
        delegateName ??
        (eaMapping.partnerUserId
          ? state.personas.find((u) => u.id === eaMapping.partnerUserId)?.name
          : undefined);
    }
  }
  const ip = req ? (req.ip || '10.24.18.42') : '10.24.18.42';
  const deviceInfo = req ? String(req.headers['user-agent'] || 'Entra-Managed Workstation').slice(0, 80) : 'Entra-Managed Workstation';

  const ev = appendAuditEvent(state.auditLog, {
    actor,
    ...params,
    delegateId: delegateForUserId,
    delegateForUserId,
    delegateName,
    ipAddress: ip,
    deviceInfo,
  });

  const dbRow = await insertAuditEventDb({
    actor,
    ...params,
    delegateId: delegateForUserId,
    delegateForUserId,
    delegateName,
    ipAddress: ip,
    deviceInfo,
  });
  if (dbRow) {
    ev.id = dbRow.id;
    ev.sequence = dbRow.sequence;
    ev.timestampUtc = dbRow.timestampUtc;
    ev.prevHash = dbRow.prevHash;
    ev.hash = dbRow.hash;
  }
  saveLocalTable('audit_log', state.auditLog);
  return ev;
}

function getPublishedRiskModel(): RiskModelVersion {
  return state.riskModels.find((m) => m.status === 'published') ?? state.riskModels[0];
}

async function startServer() {
  let dbHydrated = false;
  const phase567Extra = {
    engagementTemplates: [] as import('./src/types/domain.ts').EngagementTemplate[],
    ocgObligations: [] as import('./src/types/domain.ts').OcgObligation[],
    periodicReviews: [] as import('./src/types/domain.ts').PeriodicReviewItem[],
    processRuleEvaluations: [] as import('./src/types/domain.ts').ProcessRuleEvaluationLog[],
  };
  const dbInitPromise = initSupabaseDatabase({
    personas: state.personas,
    parties: state.parties,
    partyRelationships: state.partyRelationships,
    requests: state.requests,
    ethicalWalls: state.ethicalWalls,
    delegations: state.delegations,
    mlroCases: state.mlroCases,
    settings: state.complianceSettings,
    breakGlassRequests: state.breakGlassRequests,
    recertifications: state.accessRecertifications,
    formConfigs: state.formConfigs,
    workflowConfigs: state.workflowConfigs,
    synonyms: state.synonyms,
  })
    .then(async (dbInit) => {
      if (dbInit.ok && dbInit.hydrated) {
        if (dbInit.hydrated.users && dbInit.hydrated.users.length > 0) {
          const dbUserIds = new Set(dbInit.hydrated.users.map((u) => u.id));
          const dbEmails = new Set(dbInit.hydrated.users.map((u) => u.email.toLowerCase()));
          const inMemoryOnly = state.personas.filter(
            (u) =>
              !dbUserIds.has(u.id) &&
              !dbEmails.has(u.email.toLowerCase()) &&
              !u.entraObjectId.startsWith('entra-obj-seed-')
          );
          state.personas = [...dbInit.hydrated.users, ...inMemoryOnly];
        }
        if (dbInit.hydrated.settings) state.complianceSettings = dbInit.hydrated.settings;
        await initIntegrationSettingsStore();
        const persistedInt = getCachedIntegrationSettings();
        if (persistedInt.bridgerEnvironment) {
          state.bridgerEnvironment = persistedInt.bridgerEnvironment;
        }
        state.vendorStatus = {
          ...state.vendorStatus,
          ...persistedInt.vendorStatus,
        };
        if (dbInit.hydrated.delegations.length > 0) state.delegations = dbInit.hydrated.delegations;
        if (dbInit.hydrated.ethicalWalls.length > 0) state.ethicalWalls = dbInit.hydrated.ethicalWalls;
        if (dbInit.hydrated.breakGlassRequests.length > 0) state.breakGlassRequests = dbInit.hydrated.breakGlassRequests;
        if (dbInit.hydrated.recertifications.length > 0) state.accessRecertifications = dbInit.hydrated.recertifications;
        if (dbInit.hydrated.auditLog.length > 0) state.auditLog = dbInit.hydrated.auditLog;
        if (dbInit.hydrated.parties.length > 0) state.parties = dbInit.hydrated.parties;
        if (dbInit.hydrated.partyRelationships.length > 0) state.partyRelationships = dbInit.hydrated.partyRelationships;
        if (dbInit.hydrated.dedupReviews.length > 0) state.dedupReviews = dbInit.hydrated.dedupReviews;
        if (dbInit.hydrated.threeESyncRuns.length > 0) state.threeESyncRuns = dbInit.hydrated.threeESyncRuns;
        if (dbInit.hydrated.formConfigs.length > 0) state.formConfigs = dbInit.hydrated.formConfigs;
        if (dbInit.hydrated.workflowConfigs.length > 0) state.workflowConfigs = dbInit.hydrated.workflowConfigs;
        if (dbInit.hydrated.synonyms.length > 0) state.synonyms = dbInit.hydrated.synonyms;
        const seedReqIds = new Set(['req-001', 'req-002', 'req-003', 'req-004', 'req-005']);
        const seedRefNums = new Set([
          'NBI-2026-0104',
          'NBI-2026-0105',
          'NBI-2026-0106',
          'NBI-2026-0107',
          'NBI-2026-0108',
        ]);
        const seedSyntheticUserIds = new Set([
          'usr-req-01',
          'usr-fe-01',
          'usr-rp-01',
          'usr-rp-02',
          'usr-ca-01',
          'usr-cc-01',
          'usr-kyc-01',
          'usr-mlro-01',
          'usr-fin-01',
          'usr-gc-01',
          'usr-mc-01',
          'usr-it-01',
          'usr-aud-01',
          'usr-ea-01',
          'usr-ea-02',
          'usr-ea-03',
        ]);
        const isSeededBootReq = (r: IntakeRequest) =>
          seedReqIds.has(r.id) ||
          seedRefNums.has(r.referenceNumber) ||
          seedSyntheticUserIds.has(r.requesterId) ||
          seedSyntheticUserIds.has(r.responsiblePartnerId) ||
          (r.requesterEmail || '').trim().toLowerCase().endsWith('@hourani-synthetic.ae');
        const dbRequests = dbInit.hydrated.requests ?? [];
        if (isPostgresOnlyMode()) {
          // PostgreSQL is strictly authoritative — never resurrect deleted rows from memory or local snapshots
          state.requests = [...dbRequests];
          console.info(`[Requests] Hydrated ${dbRequests.length} request(s) strictly from PostgreSQL.`);
        } else {
          const localReqSnap = loadLocalRequestsSnapshot();
          const dbReqIds = new Set(dbRequests.map((r) => r.id));
          const inMemoryOnly = state.requests.filter(
            (r) => !dbReqIds.has(r.id) && !isSeededBootReq(r)
          );
          const snapOnly = (localReqSnap?.requests ?? []).filter(
            (r) =>
              !dbReqIds.has(r.id) &&
              !isSeededBootReq(r) &&
              !inMemoryOnly.some((m) => m.id === r.id)
          );
          if (dbRequests.length > 0) {
            state.requests = [...inMemoryOnly, ...snapOnly, ...dbRequests];
          } else {
            // Do not resurrect old seeded demo intakes if PostgreSQL has been cleared
            state.requests = [...inMemoryOnly, ...snapOnly];
          }
          console.info(
            `[Requests] Hydrated ${dbRequests.length} request(s) from PostgreSQL (${snapOnly.length} restored from local snapshot, total active: ${state.requests.length}).`
          );
          saveLocalRequestsSnapshot(state.requests);
        }
        for (const r of state.requests) {
          if (!r.requesterEmail) {
            const owner = state.personas.find((u) => u.id === r.requesterId);
            if (owner?.email) r.requesterEmail = owner.email.toLowerCase();
          }
          const claim = dbInit.hydrated.claimsByRequestId.get(r.id);
          if (claim) {
            r.claimedByUserId = claim.claimedByUserId;
            r.claimedByName = claim.claimedByName;
            r.claimedAt = claim.claimedAt;
          }
          const conds = dbInit.hydrated.conditionsByRequestId.get(r.id);
          if (conds && conds.length > 0) {
            r.structuredConditions = conds;
          }
          const docs = dbInit.hydrated.documentsByRequestId.get(r.id);
          if (docs && docs.length > 0) {
            r.briefDocuments = docs;
          }
          const waivers = dbInit.hydrated.waiversByRequestId.get(r.id);
          if (waivers && waivers.length > 0 && r.conflictRun) {
            r.conflictRun.waiversAndConditions = waivers;
          }
        }
        const activePool = getActiveDbPool();
        if (activePool) {
          const p567 = await seedAndHydratePhase567(activePool, {
            riskModels: state.riskModels,
            processRules: state.processRules,
            integrationJobs: state.integrationJobs,
          }).catch((e) => {
            console.error('seedAndHydratePhase567 warning:', (e as Error).message);
            return null;
          });
          if (p567) {
            if (p567.riskModels.length > 0) state.riskModels = p567.riskModels;
            if (p567.processRules.length > 0) state.processRules = p567.processRules;
            if (p567.integrationJobs.length > 0) state.integrationJobs = p567.integrationJobs;
            phase567Extra.engagementTemplates = p567.engagementTemplates;
            phase567Extra.ocgObligations = p567.ocgObligations;
            phase567Extra.periodicReviews = p567.periodicReviews;
            phase567Extra.processRuleEvaluations = p567.processRuleEvaluations;
          }
          const ug = await seedAndLoadUserGroupsDb(activePool, state.personas).catch((e) => {
            console.error('seedAndLoadUserGroupsDb warning:', (e as Error).message);
            return null;
          });
          if (ug) {
            state.securityGroups = ug.groups;
            state.userGroupMemberships = ug.memberships;
          }
          // Hydrate or seed Partner-EA mappings and Document Renewal Requests
          try {
            const dbMappings = await loadPartnerEaMappingsDb(activePool);
            if (dbMappings.length > 0) {
              state.partnerEaMappings = dbMappings;
              saveLocalPartnerEaMappingsSnapshot(dbMappings);
            } else {
              const localMappings = loadLocalPartnerEaMappingsSnapshot();
              if (localMappings && localMappings.length > 0) {
                state.partnerEaMappings = localMappings;
              }
              for (const m of state.partnerEaMappings) {
                await upsertPartnerEaMappingDb(activePool, m).catch(() => {});
              }
            }
          } catch (e) {
            console.warn('loadPartnerEaMappingsDb warning:', (e as Error).message);
            const localMappings = loadLocalPartnerEaMappingsSnapshot();
            if (localMappings && localMappings.length > 0) {
              state.partnerEaMappings = localMappings;
            }
          }
          try {
            const dbPartners = await loadElite3EPartnersDb(activePool);
            if (dbPartners.length > 0) {
              state.elite3ePartners = dbPartners;
            } else {
              const localP = loadLocalElite3EPartnersSnapshot();
              if (localP.partners.length > 0) {
                state.elite3ePartners = localP.partners;
              }
            }
          } catch (e) {
            console.warn('loadElite3EPartnersDb warning:', (e as Error).message);
            const localP = loadLocalElite3EPartnersSnapshot();
            if (localP.partners.length > 0) {
              state.elite3ePartners = localP.partners;
            }
          }
          try {
            const dbRenewals = await loadDocumentRenewalRequestsDb(activePool);
            if (dbRenewals.length > 0) {
              state.documentRenewalRequests = dbRenewals;
            } else {
              for (const dr of state.documentRenewalRequests) {
                await upsertDocumentRenewalRequestDb(activePool, dr).catch(() => {});
              }
            }
          } catch (e) {
            console.warn('loadDocumentRenewalRequestsDb warning:', (e as Error).message);
          }
          syncMemoryNbiSeqFromParties(state.parties);
          if (!state.threeECatalog?.clients?.length) {
            try {
              const dbCat = await loadElite3ECatalogSnapshotFromDb(activePool);
              if (dbCat) {
                state.threeECatalog = dbCat.catalog;
                console.info(
                  `[Elite 3E] Hydrated ${dbCat.catalog.clients.length} client(s) from PostgreSQL (${dbCat.source}).`
                );
              }
            } catch (e) {
              console.warn('loadElite3ECatalogSnapshotFromDb warning:', (e as Error).message);
            }
          }
          if (!getListingMeta().hasData) {
            try {
              const dbListing = await loadListingFromDb(activePool);
              if (dbListing) {
                console.info(
                  `[Elite 3E Listing] Hydrated ${dbListing.clients.length} client(s) and ${dbListing.entities.length} entity row(s) from PostgreSQL.`
                );
              }
            } catch (e) {
              console.warn('loadListingFromDb warning:', (e as Error).message);
            }
          }
          try {
            await hydrateNexlStoreFromDb(activePool);
          } catch (e) {
            console.warn('hydrateNexlStoreFromDb warning:', (e as Error).message);
          }
        }
        await purgeHouraniSyntheticUsers(activePool).catch((err) =>
          console.warn('[purge-synthetic] startup cleanup warning:', (err as Error).message)
        );
        if (!isPostgresOnlyMode()) {
          saveLocalUsersSnapshot({
            users: state.personas,
            groups: state.securityGroups,
            memberships: state.userGroupMemberships,
          });
        }
      } else if (!isPostgresOnlyMode()) {
        // DB unreachable during boot: hydrate ALL persisted local encrypted tables so edits to users, requests, parties, walls, settings, risk models, etc. stay intact!
        const restoredTables = hydrateStateFromLocalTables(
          state as unknown as Record<string, unknown>,
          phase567Extra
        );
        if (restoredTables.tablesRestored > 0) {
          console.info(
            `[LocalStore] Restored ${restoredTables.tablesRestored} encrypted table(s) from persistent encrypted storage (${restoredTables.names.join(', ')}).`
          );
        } else {
          // Legacy snapshot fallback for pre-migration environments
          const localSnap = loadLocalUsersSnapshot();
          if (localSnap && localSnap.users.length > 0) {
            const byId = new Map(state.personas.map((u) => [u.id, u]));
            for (const u of localSnap.users) {
              byId.set(u.id, u);
            }
            state.personas = Array.from(byId.values());
            if (localSnap.groups.length > 0) state.securityGroups = localSnap.groups;
            if (localSnap.memberships.length > 0) state.userGroupMemberships = localSnap.memberships;
            console.info(`[Users] Loaded ${localSnap.users.length} profile(s) from local snapshot backup (saved ${localSnap.savedAt}).`);
          }
          const localReqSnap = loadLocalRequestsSnapshot();
          if (localReqSnap && localReqSnap.requests.length > 0) {
            const reqById = new Map(state.requests.map((r) => [r.id, r]));
            for (const r of localReqSnap.requests) {
              reqById.set(r.id, r);
            }
            state.requests = Array.from(reqById.values());
            console.info(`[Requests] Restored ${localReqSnap.requests.length} intake request(s) from local snapshot backup (saved ${localReqSnap.savedAt}).`);
          }
        }
        const localPartnersSnap = loadLocalElite3EPartnersSnapshot();
        if (localPartnersSnap.partners.length > 0) {
          state.elite3ePartners = localPartnersSnap.partners;
          console.info(`[Elite 3E Partners] Restored ${localPartnersSnap.partners.length} partner(s) from encrypted local snapshot.`);
        }
        if (!restoredTables.names.includes('partner_ea_mappings')) {
          const localMappingsSnap = loadLocalPartnerEaMappingsSnapshot();
          if (localMappingsSnap && localMappingsSnap.length > 0) {
            state.partnerEaMappings = localMappingsSnap;
            console.info(`[Partner–EA] Restored ${localMappingsSnap.length} mapping(s) from encrypted local snapshot.`);
          }
        }
      } else {
        console.error(
          `[PostgreSQL-only] Database is required but unreachable at boot (${getDbStatus().lastError || 'DATABASE_URL not configured'}). Local JSON fallback is disabled.`
        );
      }
      // Always hydrate integration settings (even when PostgreSQL is offline) so TEST/PROD & vendor toggles survive restarts
      await initIntegrationSettingsStore().catch((err) =>
        console.warn('[integrationSettingsStore] boot warning:', (err as Error).message)
      );
      await hydrateAccessMatrix(getActiveDbPool()).catch((err) =>
        console.warn('[accessMatrix] boot warning:', (err as Error).message)
      );
      await hydrateNbiControlPlane(getActiveDbPool()).catch((err) =>
        console.warn('[nbiControlPlane] boot warning:', (err as Error).message)
      );
      const persistedIntFinal = getCachedIntegrationSettings();
      if (persistedIntFinal.bridgerEnvironment) {
        state.bridgerEnvironment = persistedIntFinal.bridgerEnvironment;
      }
      state.vendorStatus = {
        ...state.vendorStatus,
        ...persistedIntFinal.vendorStatus,
      };
      // Remove any leftover @hourani-synthetic.ae users restored from local snapshots
      await purgeHouraniSyntheticUsers(null).catch(() => null);
      // Ensure local encrypted tables exist & match current hydrated state (disabled in PostgreSQL-only mode)
      if (!isPostgresOnlyMode()) {
        persistDirtyLocalTables(state, phase567Extra, {
          onPersonasChanged: () =>
            saveLocalUsersSnapshot({
              users: state.personas,
              groups: state.securityGroups,
              memberships: state.userGroupMemberships,
            }),
          onRequestsChanged: () => saveLocalRequestsSnapshot(state.requests),
          onPartnerEaChanged: () => saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings),
        });
      }
      dbHydrated = true;
      return dbInit;
    })
    .catch(async (err) => {
      console.error('Background Supabase init error:', err);
      if (!isPostgresOnlyMode()) {
        hydrateStateFromLocalTables(
          state as unknown as Record<string, unknown>,
          phase567Extra
        );
      }
      await initIntegrationSettingsStore().catch(() => {});
      const persistedIntErr = getCachedIntegrationSettings();
      if (persistedIntErr.bridgerEnvironment) {
        state.bridgerEnvironment = persistedIntErr.bridgerEnvironment;
      }
      state.vendorStatus = {
        ...state.vendorStatus,
        ...persistedIntErr.vendorStatus,
      };
      dbHydrated = true;
      return { ok: false, seeded: false, hydrated: null };
    });

  // Periodic background reconnect so transient boot timeouts recover without manual App Service restart
  let dbReconnectInFlight = false;
  const runDbReconnectAttempt = async (): Promise<boolean> => {
    if (dbReconnectInFlight || getDbStatus().connected || !process.env.DATABASE_URL?.trim()) {
      return getDbStatus().connected;
    }
    dbReconnectInFlight = true;
    try {
      const retryRes = await initSupabaseDatabase({
        personas: state.personas,
        parties: state.parties,
        partyRelationships: state.partyRelationships,
        requests: state.requests,
        ethicalWalls: state.ethicalWalls,
        delegations: state.delegations,
        mlroCases: state.mlroCases,
        settings: state.complianceSettings,
        breakGlassRequests: state.breakGlassRequests,
        recertifications: state.accessRecertifications,
        formConfigs: state.formConfigs,
        workflowConfigs: state.workflowConfigs,
        synonyms: state.synonyms,
      });
      if (retryRes.ok && retryRes.hydrated) {
        if (retryRes.hydrated.users?.length) state.personas = retryRes.hydrated.users;
        if (retryRes.hydrated.parties?.length) state.parties = retryRes.hydrated.parties;
        if (retryRes.hydrated.partyRelationships?.length) state.partyRelationships = retryRes.hydrated.partyRelationships;
        if (retryRes.hydrated.requests?.length) state.requests = retryRes.hydrated.requests;
        if (retryRes.hydrated.ethicalWalls?.length) state.ethicalWalls = retryRes.hydrated.ethicalWalls;
        if (retryRes.hydrated.delegations?.length) state.delegations = retryRes.hydrated.delegations;
        if (retryRes.hydrated.settings) state.complianceSettings = retryRes.hydrated.settings;
        console.info('[PostgreSQL] Reconnected successfully and hydrated state from PostgreSQL.');
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[PostgreSQL] Reconnect attempt failed:', (err as Error).message);
      return false;
    } finally {
      dbReconnectInFlight = false;
    }
  };
  const dbRetryTimer = setInterval(() => {
    if (!getDbStatus().connected && dbHydrated && process.env.DATABASE_URL?.trim()) {
      void runDbReconnectAttempt();
    }
  }, 20_000);
  if (typeof dbRetryTimer.unref === 'function') dbRetryTimer.unref();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));
  app.use((err: { type?: string; status?: number; message?: string }, _req: Request, res: Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({
        error: 'Uploaded file is too large. Please upload a file of 8 MB or smaller.',
      });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    return next(err);
  });

  // Baseline security headers (omits X-Frame-Options to remain compatible with embedded preview iframe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // In-memory sliding-window rate limiter protecting public & authenticated API routes
  const rateBuckets = new Map<string, number[]>();
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const subPath = req.path || '';
    const isPortal = subPath.startsWith('/portal/');
    const isAuthCfg = subPath === '/auth/config';
    const isSanctionsPush = subPath === '/integrations/sanctions/uae-push';
    const bucketKey = isPortal
      ? `portal:${ip}`
      : isAuthCfg
        ? `authcfg:${ip}`
        : isSanctionsPush
          ? `uaepush:${ip}`
          : `api:${ip}`;
    const limit = isPortal ? 30 : isAuthCfg ? 60 : isSanctionsPush ? 10 : 240;
    const windowMs = 60_000;
    const now = Date.now();
    const hits = (rateBuckets.get(bucketKey) ?? []).filter((t) => now - t < windowMs);
    if (hits.length >= limit) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
    }
    hits.push(now);
    rateBuckets.set(bucketKey, hits);
    if (rateBuckets.size > 5_000) {
      for (const [k, arr] of rateBuckets) {
        if (arr.length === 0 || now - arr[arr.length - 1] >= windowMs) rateBuckets.delete(k);
      }
    }
    next();
  });

  // Ensure API requests wait for initial DB hydration without blocking port 3000 startup
  app.use('/api', async (_req, _res, next) => {
    if (!dbHydrated) {
      await Promise.race([
        dbInitPromise,
        new Promise((resolve) => setTimeout(resolve, 15000)),
      ]);
    }
    next();
  });

  // Auto-persist any changed table to its dedicated encrypted local file after every successful mutating API call (disabled in PostgreSQL-only mode)
  app.use('/api', (req, res, next) => {
    if (
      !isPostgresOnlyMode() &&
      (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')
    ) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          persistDirtyLocalTables(state, phase567Extra, {
            onPersonasChanged: () =>
              saveLocalUsersSnapshot({
                users: state.personas,
                groups: state.securityGroups,
                memberships: state.userGroupMemberships,
              }),
            onRequestsChanged: () => saveLocalRequestsSnapshot(state.requests),
            onPartnerEaChanged: () => saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings),
          });
        }
      });
    }
    next();
  });

  // Public auth config endpoint (non-secret values ONLY — never exposes service role or Entra secrets)
  app.get('/api/auth/config', async (_req: Request, res: Response) => {
    const cfg = getPublicSupabaseAuthConfig();
    const providerProbe = await probeSupabaseAzureProvider();
    res.json({
      ...cfg,
      azureEnabled: providerProbe.azureEnabled,
      providerChecked: providerProbe.checked,
      providerDetail: providerProbe.detail,
    });
  });

  // Mandatory Microsoft 365 / Entra ID SSO enforcement middleware (fail-closed)
  // Allowlist ONLY: /api/auth/config, tokenized Client KYC Portal (/api/portal/:token*),
  // and machine-to-machine /api/integrations/sanctions/uae-push (enforces X-Sanctions-Push-Token)
  app.use('/api', async (req: Request, res: Response, next) => {
    const subPath = req.path || '';
    if (
      subPath === '/auth/config' ||
      subPath.startsWith('/portal/') ||
      subPath === '/integrations/sanctions/uae-push'
    ) {
      return next();
    }
    if (!isM365SsoRequired()) {
      return next();
    }

    const result = await verifyM365BearerRequest(req, state.personas, async (email, candidateOids) => {
      const dbUser = await findUserInDb(email, candidateOids);
      if (dbUser) {
        if (!state.personas.some((u) => u.id === dbUser.id || u.email.toLowerCase() === dbUser.email.toLowerCase())) {
          state.personas.push(dbUser);
          if (!isPostgresOnlyMode()) {
            saveLocalUsersSnapshot({
              users: state.personas,
              groups: state.securityGroups,
              memberships: state.userGroupMemberships,
            });
          }
        }
        return dbUser;
      }
      if (!isPostgresOnlyMode()) {
        const localSnap = loadLocalUsersSnapshot();
        const snapUser = localSnap?.users.find((u) => u.email.toLowerCase() === email);
        if (snapUser) {
          if (!state.personas.some((u) => u.id === snapUser.id || u.email.toLowerCase() === snapUser.email.toLowerCase())) {
            state.personas.push(snapUser);
          }
          return snapUser;
        }
      }
      return null;
    });
    if (!result.ok) {
      if (result.status === 403) {
        const systemActor: UserPersona = {
          id: 'usr-sso-gate',
          name: result.email || 'Unverified M365 Identity',
          email: result.email || 'unknown@unverified',
          role: 'read_only_auditor',
          roleLabel: 'SSO Gate',
          office: 'External',
          practice: 'Security',
          department: 'Identity',
          entraObjectId: 'unverified',
          mfaVerified: false,
          active: false,
        };
        await recordAudit(req, systemActor, {
          action: `SSO_ACCESS_DENIED_${result.code}`,
          objectType: 'Authentication',
          objectId: result.email || 'anonymous',
          reason: result.error,
        }).catch(() => {});
      }
      return res.status(result.status).json({ error: result.error, code: result.code });
    }

    // Bind real Entra Object ID to provisioned user record if still using seed placeholder or after Graph-verified GUID reconciliation
    if (
      result.entraObjectId &&
      (result.persona.entraObjectId.startsWith('entra-obj-') || result.rebindEntraObjectId) &&
      result.entraObjectId !== result.persona.entraObjectId
    ) {
      result.persona.entraObjectId = result.entraObjectId;
      const pool = getActiveDbPool();
      if (pool) {
        await pool
          .query(`UPDATE public.users SET entra_object_id = $1 WHERE id = $2`, [
            result.entraObjectId,
            result.persona.id,
          ])
          .catch(() => {});
      }
      if (!isPostgresOnlyMode()) {
        saveLocalUsersSnapshot({
          users: state.personas,
          groups: state.securityGroups,
          memberships: state.userGroupMemberships,
        });
      }
    }
    if (result.mfaVerified) {
      result.persona.mfaVerified = true;
    }

    (req as AuthedRequest).authPersona = result.persona;
    (req as AuthedRequest).authMeta = {
      email: result.email,
      entraObjectId: result.entraObjectId,
      tenantId: result.tenantId,
      mfaVerified: result.mfaVerified,
      provider: 'azure',
    };
    next();
  });

  // Fail-closed PostgreSQL-only guard: block mutating API writes when PostgreSQL + RLS is required but disconnected
  app.use('/api', (req: Request, res: Response, next) => {
    const subPath = req.path || '';
    const isMutating =
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE';
    if (
      isMutating &&
      isPostgresOnlyMode() &&
      !getDbStatus().connected &&
      !subPath.startsWith('/auth/') &&
      subPath !== '/integrations/supabase/reconnect' &&
      subPath !== '/integrations/sanctions/uae-push'
    ) {
      const dbStatus = getDbStatus();
      return res.status(503).json({
        error: `PostgreSQL database with RLS is required but currently disconnected (${dbStatus.lastError || 'DATABASE_URL not configured'}). Local fallback storage is disabled.`,
        code: 'POSTGRESQL_REQUIRED',
      });
    }
    next();
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const meta = (req as AuthedRequest).authMeta;
    res.json({
      user,
      ssoRequired: isM365SsoRequired(),
      authMeta: meta ?? null,
    });
  });

  app.post('/api/auth/logout-audit', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    invalidateCachedAuthToken(req);
    await recordAudit(req, user, {
      action: 'SSO_LOGOUT',
      objectType: 'Authentication',
      objectId: user.email,
      afterValue: 'Signed out of Microsoft 365 SSO session',
    }).catch(() => {});
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // API Routes
  // -------------------------------------------------------------------------

  let lastRequestsDbSyncAt = 0;
  let lastAuditVerifyAt = 0;
  let cachedAuditVerify: Awaited<ReturnType<typeof verifyAuditChainDb>> = null;
  let cachedDedupKey = '';
  let cachedDedupCandidates: ReturnType<typeof detectDuplicatePartyCandidates> = [];

  app.get('/api/bootstrap', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const dbStatusForSync = getDbStatus();
    const onlySeedPresent =
      state.requests.length > 0 &&
      state.requests.every((r) =>
        ['req-001', 'req-002', 'req-003', 'req-004', 'req-005'].includes(r.id)
      );
    const nowMs = Date.now();
    const shouldSyncRequests =
      dbStatusForSync.connected && (onlySeedPresent || nowMs - lastRequestsDbSyncAt > 15_000);
    const shouldVerifyAudit =
      dbStatusForSync.connected && (!cachedAuditVerify || nowMs - lastAuditVerifyAt > 30_000);

    const [dbReqs, freshAuditVerify] = await Promise.all([
      shouldSyncRequests
        ? (() => {
            lastRequestsDbSyncAt = nowMs;
            return loadRequestsFromDb();
          })()
        : Promise.resolve(null),
      shouldVerifyAudit
        ? (() => {
            lastAuditVerifyAt = nowMs;
            return verifyAuditChainDb(user);
          })()
        : Promise.resolve(cachedAuditVerify),
    ]);

    if (shouldVerifyAudit && freshAuditVerify) {
      cachedAuditVerify = freshAuditVerify;
    }

    if (dbReqs !== null) {
      if (isPostgresOnlyMode()) {
        // PostgreSQL is strictly authoritative — deletions (including 0 remaining rows) reflect immediately
        const existingMap = new Map(state.requests.map((r) => [r.id, r]));
        state.requests = dbReqs.map((dr) => {
          const prev = existingMap.get(dr.id);
          if (!dr.requesterEmail) {
            const owner = state.personas.find((u) => u.id === dr.requesterId);
            if (owner?.email) dr.requesterEmail = owner.email.toLowerCase();
          }
          if (prev && prev.updatedAt && dr.updatedAt && prev.updatedAt > dr.updatedAt) {
            return prev;
          }
          return dr;
        });
      } else if (dbReqs.length > 0) {
        const dbIds = new Set(dbReqs.map((r) => r.id));
        const existingMap = new Map(state.requests.map((r) => [r.id, r]));
        let requestsChanged = dbReqs.length !== state.requests.length;
        const mergedFromDb = dbReqs.map((dr) => {
          const prev = existingMap.get(dr.id);
          if (!dr.requesterEmail) {
            const owner = state.personas.find((u) => u.id === dr.requesterId);
            if (owner?.email) dr.requesterEmail = owner.email.toLowerCase();
          }
          if (prev && prev.updatedAt && dr.updatedAt && prev.updatedAt > dr.updatedAt) {
            return prev;
          }
          if (!prev || prev.updatedAt !== dr.updatedAt || prev.state !== dr.state) {
            requestsChanged = true;
          }
          return dr;
        });
        const localOnly = state.requests.filter(
          (r) => !dbIds.has(r.id) && !['req-001', 'req-002', 'req-003', 'req-004', 'req-005'].includes(r.id)
        );
        if (localOnly.length > 0) requestsChanged = true;
        state.requests = [...localOnly, ...mergedFromDb];
        if (requestsChanged) {
          saveLocalRequestsSnapshot(state.requests);
        }
      } else if (dbReqs.length === 0) {
        // PostgreSQL is connected and empty: never keep leftover seeded demo rows in memory
        const beforeLen = state.requests.length;
        state.requests = state.requests.filter(
          (r) => !['req-001', 'req-002', 'req-003', 'req-004', 'req-005'].includes(r.id)
        );
        if (state.requests.length !== beforeLen) {
          saveLocalRequestsSnapshot(state.requests);
          saveLocalTable('requests', state.requests);
        }
      }
    }
    const mlroAllowed = canUserAccessMlroStore(user, state.delegations, state.personas);
    const visibleRequests = state.requests
      .filter((r) => canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests))
      .map((r) => sanitizeRequestForRole(user, r, mlroAllowed));

    const visibleWalls = state.ethicalWalls.filter((w) => {
      if (w.wallType === 'exclusionary' && w.excludedUserIds.includes(user.id)) {
        return false;
      }
      if (w.wallType === 'inclusionary' && !w.memberUserIds.includes(user.id) && !userHasAnyRole(user, ['conflicts_counsel', 'compliance_mlro', 'general_counsel'])) {
        return false;
      }
      return true;
    });

    const visibleMlroCases = mlroAllowed ? state.mlroCases : [];
    const visibleAuditLog = mlroAllowed
      ? state.auditLog
      : state.auditLog.filter((e) => !e.restrictedStore);

    const visibleRequestIds = new Set(visibleRequests.map((r) => r.id));
    const visibleAlerts = state.monitoringAlerts.filter((a) => visibleRequestIds.has(a.requestId));

    const visibleBreakGlass = state.breakGlassRequests.filter(
      (b) =>
        b.requesterId === user.id ||
        userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor'])
    );

    const visibleRecerts = userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor', 'responsible_partner'])
      ? state.accessRecertifications
      : state.accessRecertifications.filter((r) => r.userId === user.id);

    const dbStatus = getDbStatus();
    const dbAuditVerify = freshAuditVerify;

    const walledOutPartyIds = new Set<string>();
    for (const reqItem of state.requests) {
      if (isUserWalledOut(user, reqItem, state.ethicalWalls, state.breakGlassRequests)) {
        for (const link of reqItem.parties) {
          walledOutPartyIds.add(link.partyId);
        }
      }
    }
    const visibleParties = state.parties.filter((p) => !walledOutPartyIds.has(p.id));
    const visiblePartyIdSet = new Set(visibleParties.map((p) => p.id));
    const visiblePartyRelationships = state.partyRelationships.filter(
      (rel) => visiblePartyIdSet.has(rel.subjectPartyId)
    );
    const lastParty = state.parties[state.parties.length - 1];
    const dedupKey = `${state.parties.length}:${lastParty?.id ?? ''}:${lastParty?.lastUpdatedAt ?? ''}:${state.dedupReviews.length}`;
    if (dedupKey !== cachedDedupKey) {
      cachedDedupCandidates = detectDuplicatePartyCandidates(state.parties, state.dedupReviews);
      cachedDedupKey = dedupKey;
    }
    const dedupCandidates = cachedDedupCandidates.filter(
      (d) => visiblePartyIdSet.has(d.partyAId) && visiblePartyIdSet.has(d.partyBId)
    );

    const slaAlerts = computeSlaEscalationAlerts(visibleRequests);
    for (const r of visibleRequests) {
      if (slaAlerts.some((a) => a.requestId === r.id && a.severity === 'breached')) {
        r.slaBreached = true;
      }
    }

    res.json({
      activeUser: user,
      isNonProduction: process.env.NODE_ENV !== 'production' && !isM365SsoRequired(),
      ssoRequired: isM365SsoRequired(),
      personas: state.personas,
      requests: visibleRequests,
      totalRequestsInSystem: state.requests.length,
      parties: visibleParties,
      partyRelationships: visiblePartyRelationships,
      dedupCandidates,
      threeESyncRuns: state.threeESyncRuns,
      threeECatalog: state.threeECatalog,
      formConfigs: state.formConfigs,
      workflowConfigs: state.workflowConfigs,
      slaAlerts,
      synonyms: state.synonyms,
      riskModels: state.riskModels,
      processRules: state.processRules,
      ethicalWalls: visibleWalls,
      mlroCases: visibleMlroCases,
      mlroStoreAllowed: mlroAllowed,
      accessMatrix: getCachedAccessMatrix(),
      effectiveAccess: computeEffectiveAccess(user, getCachedAccessMatrix()),
      monitoringAlerts: visibleAlerts,
      personalInterests: state.personalInterests,
      lateralHires:
        userHasAnyRole(user, [
          'conflicts_analyst',
          'conflicts_counsel',
          'general_counsel',
          'compliance_mlro',
          'read_only_auditor',
        ])
          ? state.lateralHires
          : [],
      delegations: state.delegations,
      partnerEaMappings: userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor', 'responsible_partner', 'conflicts_counsel', 'kyc_analyst'])
        ? state.partnerEaMappings
        : state.partnerEaMappings.filter((m) => m.eaUserId === user.id || m.partnerUserId === user.id),
      documentRenewalRequests: state.documentRenewalRequests.filter((dr) => {
        const parent = state.requests.find((r) => r.id === dr.requestId);
        if (parent && !canUserAccessRequest(user, parent, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
          return false;
        }
        if (userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'conflicts_counsel', 'read_only_auditor'])) {
          return true;
        }
        if (userHasRole(user, 'responsible_partner') && dr.responsiblePartnerId === user.id) return true;
        if (userHasRole(user, 'executive_assistant')) {
          if (dr.status === 'rejected_reupload') return dr.uploadedByEaId === user.id;
          if (dr.assignedEaId === user.id || dr.uploadedByEaId === user.id) return true;
          return state.partnerEaMappings.some(
            (m) =>
              m.status === 'active' &&
              m.eaUserId === user.id &&
              m.partnerUserId === dr.responsiblePartnerId &&
              m.taskScopes.includes('expiry_renewals')
          );
        }
        return false;
      }),
      complianceSettings: state.complianceSettings,
      breakGlassRequests: visibleBreakGlass,
      accessRecertifications: visibleRecerts,
      integrationJobs: state.integrationJobs,
      vendorStatus: state.vendorStatus,
      bridgerConfig: getBridgerConnectorProfile(state.bridgerEnvironment),
      elite3ePreviewReady: getElite3EPreviewReadiness().ready,
      elite3eLocalSyncMeta: getLocalElite3ESyncMeta(),
      iManageConfig: getIManageConnectorProfile(),
      sharePointConfig: getSharePointConfigStatus(),
      supabaseConfig: {
        ...getSupabaseConnectorProfile(),
        dbConnected: dbStatus.connected,
        dbError: dbStatus.lastError,
        dbDiagnostics: dbStatus.diagnostics,
        postgresOnly: dbStatus.postgresOnly,
        localTableStore: getLocalTableStoreStatus(),
      },
      reconciliation: buildReconciliationReport(state.requests, state.integrationJobs),
      auditLog: visibleAuditLog.slice().reverse(),
      auditVerification: dbAuditVerify ?? { ...verifyAuditChain(state.auditLog), source: 'memory' },
    });
  });

  app.get('/api/3e/prefill', async (req: Request, res: Response) => {
    const query = String(req.query.q ?? '');
    const user = getActiveUser(req);
    const walledOutPartyIds = new Set<string>();
    const walledOutThreeEIds = new Set<string>();
    const walledOutNames = new Set<string>();
    for (const reqItem of state.requests) {
      if (isUserWalledOut(user, reqItem, state.ethicalWalls, state.breakGlassRequests)) {
        for (const link of reqItem.parties) {
          walledOutPartyIds.add(link.partyId);
          const p = state.parties.find((item) => item.id === link.partyId);
          if (p?.threeEPartyId) walledOutThreeEIds.add(p.threeEPartyId.toLowerCase());
          if (p?.nameEn) walledOutNames.add(p.nameEn.toLowerCase());
        }
      }
    }
    const visibleParties = state.parties.filter((p) => !walledOutPartyIds.has(p.id));
    const result = mockThreeEPrefill(query, visibleParties, state.vendorStatus.threeEAvailable);

    let mergedCandidates: PartyRecord[] = result.candidates;
    let liveSource = false;
    let liveEntitySetUsed: string | undefined;
    let liveLookupWarning: string | undefined;
    let liveHitCount = 0;

    const readiness = getElite3EPreviewReadiness();
    if (
      state.vendorStatus.threeEAvailable &&
      readiness.ready &&
      query.trim().length >= 2
    ) {
      const liveRes = await searchElite3EODataPreviewParties({
        query,
        actorName: user.name,
        top: 10,
      });
      if (liveRes.ok) {
        liveSource = true;
        liveEntitySetUsed = liveRes.entitySetUsed;
        const liveMapped: PartyRecord[] = liveRes.candidates
          .filter(
            (tp) =>
              !walledOutThreeEIds.has(tp.threeEPartyId.toLowerCase()) &&
              !walledOutNames.has(tp.nameEn.toLowerCase())
          )
          .map((tp) => ({
            id: `pty-3e-live-${tp.threeEPartyId.toLowerCase()}`,
            threeEPartyId: tp.threeEPartyId,
            nameEn: tp.nameEn,
            nameAr: tp.nameAr,
            aliases: [],
            formerNames: [],
            tradingNames: [],
            transliterationVariants: [],
            partyType: tp.partyType,
            clientType:
              tp.partyType === 'government'
                ? 'government'
                : tp.partyType === 'individual'
                  ? 'individual'
                  : 'private_company',
            identifiers: {
              tradeLicense: tp.tradeLicenseOrPassport,
              tradeLicenseOrPassport: tp.tradeLicenseOrPassport,
              issuingJurisdiction: tp.jurisdiction,
            },
            country: tp.country,
            nationalityOrIncorporation: tp.country,
            industry: 'Elite 3E OData Preview (Live)',
            industryRisk: 'standard',
            countryRisk: 'standard',
            ownersAndDirectors: [],
            ownershipComplexity: 'simple',
            lastUpdatedAt: new Date().toISOString(),
            lastUpdatedBy: 'Elite 3E OData Preview',
            source: 'Elite 3E OData Preview (Live)',
          }));

        liveHitCount = liveMapped.length;
        const seenThreeEIds = new Set<string>();
        const seenNames = new Set<string>();
        const deduped: PartyRecord[] = [];
        for (const p of [...liveMapped, ...result.candidates]) {
          const idKey = (p.threeEPartyId ?? '').toLowerCase();
          const nameKey = p.nameEn.toLowerCase();
          if ((idKey && seenThreeEIds.has(idKey)) || seenNames.has(nameKey)) continue;
          if (idKey) seenThreeEIds.add(idKey);
          seenNames.add(nameKey);
          deduped.push(p);
        }
        mergedCandidates = deduped;
      } else {
        liveLookupWarning = liveRes.error || 'Live Elite 3E OData Preview lookup failed; showing local directory matches.';
      }
    }

    // Also search locally synced Elite 3E Clients & Entities (fast, encrypted-at-rest local snapshot)
    const qLower = query.trim().toLowerCase();
    const clientMetaByKey: Record<
      string,
      {
        clientNumber: string;
        primaryOfficeCode?: string;
        responsibleTimekeeperId?: string;
        clientStatus?: string;
        creditHold?: boolean;
        arBalanceAed?: number;
        unbilledWipAed?: number;
      }
    > = {};
    const catalogCandidates: PartyRecord[] = [];
    if (state.threeECatalog && qLower.length >= 2) {
      const arByClient = new Map<string, { creditHold: boolean; arBalanceAed: number; unbilledWipAed: number }>();
      for (const ar of state.threeECatalog.arBilling ?? []) {
        if (!ar.clientNumber || ar.clientNumber === 'UNKNOWN') continue;
        const k = ar.clientNumber.toLowerCase();
        const prev = arByClient.get(k) ?? { creditHold: false, arBalanceAed: 0, unbilledWipAed: 0 };
        arByClient.set(k, {
          creditHold: prev.creditHold || Boolean(ar.creditHold),
          arBalanceAed: prev.arBalanceAed + (ar.arBalanceAed || 0),
          unbilledWipAed: prev.unbilledWipAed + (ar.unbilledWipAed || 0),
        });
      }

      for (const c of state.threeECatalog.clients ?? []) {
        const hay = `${c.clientNumber} ${c.nameEn} ${c.nameAr ?? ''}`.toLowerCase();
        if (!hay.includes(qLower)) continue;
        if (walledOutThreeEIds.has(c.clientNumber.toLowerCase()) || walledOutNames.has(c.nameEn.toLowerCase())) continue;
        const arAgg = arByClient.get(c.clientNumber.toLowerCase());
        clientMetaByKey[c.clientNumber.toLowerCase()] = {
          clientNumber: c.clientNumber,
          primaryOfficeCode: c.primaryOfficeCode,
          responsibleTimekeeperId: c.responsibleTimekeeperId,
          clientStatus: c.status,
          creditHold: arAgg?.creditHold ?? c.status === 'OnHold',
          arBalanceAed: arAgg?.arBalanceAed,
          unbilledWipAed: arAgg?.unbilledWipAed,
        };
        catalogCandidates.push({
          id: `pty-3e-cli-${c.clientNumber.toLowerCase()}`,
          threeEPartyId: c.clientNumber,
          nameEn: c.nameEn,
          nameAr: c.nameAr,
          aliases: [],
          formerNames: [],
          tradingNames: [],
          transliterationVariants: [],
          partyType: 'company',
          clientType: 'private_company',
          identifiers: {
            issuingJurisdiction: c.primaryOfficeCode,
          },
          country: c.primaryOfficeCode || 'UAE',
          nationalityOrIncorporation: c.primaryOfficeCode || 'UAE',
          industry: 'Elite 3E Client',
          industryRisk: 'standard',
          countryRisk: 'standard',
          ownersAndDirectors: [],
          ownershipComplexity: 'simple',
          lastUpdatedAt: state.threeECatalog.syncedAtUtc ?? new Date().toISOString(),
          lastUpdatedBy: 'Elite 3E Synced Catalog',
          source: 'Elite 3E Synced Catalog',
        });
        if (catalogCandidates.length >= 15) break;
      }

      if (catalogCandidates.length < 20) {
        for (const tp of state.threeECatalog.parties ?? []) {
          const hay = `${tp.threeEPartyId} ${tp.nameEn} ${tp.nameAr ?? ''} ${tp.tradeLicenseOrPassport ?? ''}`.toLowerCase();
          if (!hay.includes(qLower)) continue;
          if (walledOutThreeEIds.has(tp.threeEPartyId.toLowerCase()) || walledOutNames.has(tp.nameEn.toLowerCase())) continue;
          catalogCandidates.push({
            id: `pty-3e-${tp.threeEPartyId.toLowerCase()}`,
            threeEPartyId: tp.threeEPartyId,
            nameEn: tp.nameEn,
            nameAr: tp.nameAr,
            aliases: [],
            formerNames: [],
            tradingNames: [],
            transliterationVariants: [],
            partyType: tp.partyType,
            clientType:
              tp.partyType === 'government'
                ? 'government'
                : tp.partyType === 'individual'
                  ? 'individual'
                  : 'private_company',
            identifiers: {
              tradeLicense: tp.tradeLicenseOrPassport,
              tradeLicenseOrPassport: tp.tradeLicenseOrPassport,
              issuingJurisdiction: tp.jurisdiction,
            },
            country: tp.country,
            nationalityOrIncorporation: tp.country,
            industry: 'Elite 3E Entity',
            industryRisk: 'standard',
            countryRisk: 'standard',
            ownersAndDirectors: [],
            ownershipComplexity: 'simple',
            lastUpdatedAt: state.threeECatalog.syncedAtUtc ?? new Date().toISOString(),
            lastUpdatedBy: 'Elite 3E Synced Catalog',
            source: 'Elite 3E Synced Catalog',
          });
          if (catalogCandidates.length >= 25) break;
        }
      }
    }

    if (catalogCandidates.length > 0) {
      const seenThreeEIds = new Set<string>();
      const seenNames = new Set<string>();
      const combined: PartyRecord[] = [];
      for (const p of [...mergedCandidates, ...catalogCandidates]) {
        const idKey = (p.threeEPartyId ?? '').toLowerCase();
        const nameKey = p.nameEn.toLowerCase();
        if ((idKey && seenThreeEIds.has(idKey)) || seenNames.has(nameKey)) continue;
        if (idKey) seenThreeEIds.add(idKey);
        seenNames.add(nameKey);
        combined.push(p);
      }
      mergedCandidates = combined;
      // Backfill client metadata map for live/local matches sharing the same name/ID
      for (const c of state.threeECatalog?.clients ?? []) {
        const k = c.clientNumber.toLowerCase();
        if (clientMetaByKey[k]) continue;
        const nameMatch = mergedCandidates.find(
          (mc) =>
            mc.threeEPartyId?.toLowerCase() === k ||
            mc.nameEn.toLowerCase() === c.nameEn.toLowerCase()
        );
        if (nameMatch) {
          clientMetaByKey[k] = {
            clientNumber: c.clientNumber,
            primaryOfficeCode: c.primaryOfficeCode,
            responsibleTimekeeperId: c.responsibleTimekeeperId,
            clientStatus: c.status,
            creditHold: c.status === 'OnHold',
          };
          clientMetaByKey[nameMatch.nameEn.toLowerCase()] = clientMetaByKey[k];
        }
      }
    }

    enqueueIntegrationJob(state.integrationJobs, {
      system: 'Elite 3E',
      operation: liveSource ? 'PrefillEntityLookup [live_odata_preview]' : 'PrefillEntityLookup',
      idempotencyKey: `idem-3e-lookup-${query}-${Date.now()}`,
      vendorAvailable: state.vendorStatus.threeEAvailable,
    });
    await recordAudit(req, user, {
      action: 'INTEGRATION_3E_PREFILL',
      objectType: 'PartyLookup',
      objectId: query || 'empty',
      afterValue: result.ok
        ? liveSource
          ? `${mergedCandidates.length} candidates (${liveHitCount} live OData Preview)`
          : `${mergedCandidates.length} candidates returned${liveLookupWarning ? ' (local/synced catalog)' : ''}`
        : 'Held (3E unavailable)',
    });
    res.json({
      ...result,
      candidates: mergedCandidates,
      clientMetaByKey,
      liveSource,
      catalogSourceCount: catalogCandidates.length,
      liveEntitySetUsed,
      liveLookupWarning,
    });
  });

  app.post('/api/extract-email', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const rawText = String(req.body?.rawText ?? '');
    const fileName = req.body?.fileName ? String(req.body.fileName) : undefined;
    const fileType = (['email', 'pdf', 'docx', 'text'].includes(req.body?.fileType)
      ? req.body.fileType
      : 'email') as RequestBriefDocument['fileType'];

    const { suggestions, excerpt } = parseBriefTextToSuggestions(rawText, fileName);
    const getVal = (k: string) => suggestions.find((s) => s.key === k)?.value;

    const parsedDoc: RequestBriefDocument = {
      id: generateDocumentId(),
      fileName: fileName || 'forwarded-instruction.eml',
      fileType,
      uploadedBy: user.name,
      uploadedAt: new Date().toISOString(),
      rawExcerpt: excerpt,
      parsedSuggestions: suggestions,
    };

    res.json({
      requiresRequesterConfirmation: true,
      badge: 'AI/Parsed Suggestion — Requester Must Confirm',
      document: parsedDoc,
      parsedSuggestions: suggestions,
      suggestions: {
        title: getVal('title') || 'New Client Matter Intake (Parsed)',
        suggestedRequestType: getVal('requestType') || 'new_client',
        suggestedPractice: getVal('practice') || 'Corporate M&A',
        suggestedClientName: getVal('clientNameEn') ?? '',
        suggestedClientNameAr: getVal('clientNameAr') ?? '',
        suggestedAdverseName: getVal('adverseNameEn') ?? '',
        suggestedUboName: getVal('uboNameEn') ?? '',
        suggestedJurisdiction: getVal('jurisdiction') || 'onshore',
        suggestedFeeAed: Number(getVal('estimatedFeeAed') || 250000),
        suggestedExistingMatter: getVal('existingMatterNumber') ?? '',
        extractedNote: 'AI/Parsed Suggestion — Requester Must Confirm every field before G0 submission.',
      },
    });
  });

  app.post('/api/requests', async (req: Request, res: Response) => {
    try {
      const user = getActiveUser(req);
      if (!canAccessFunction(user, 'create_intake', getCachedAccessMatrix())) {
        return res.status(403).json({ error: 'Access denied. Your role or user override does not allow creating new intakes.' });
      }
      const body = req.body ?? {};
      const clientSubmissionId = String(
        body.clientSubmissionId || req.headers['x-idempotency-key'] || ''
      ).trim();
      if (clientSubmissionId) {
        const existingDup = state.requests.find(
          (r) =>
            (r.dynamicFields as Record<string, unknown> | undefined)?._clientSubmissionId ===
            clientSubmissionId
        );
        if (existingDup) {
          return res.status(200).json(sanitizeRequestForRole(user, existingDup));
        }
      }

      // Phase C: Server-side NBI Control Plane category enforcement & rule evaluation
      const requestedCategoryCode = String(body.categoryId || body.requestType || 'new_client').trim();
      const cpResolved = getPublishedVersionForCategoryCode(requestedCategoryCode);
      if (cpResolved) {
        if (cpResolved.category.status !== 'active') {
          return res.status(403).json({
            error: `Intake category "${cpResolved.category.name}" is currently ${cpResolved.category.status.replace(/_/g, ' ')} and cannot accept new requests.`,
            code: 'CATEGORY_DISABLED',
          });
        }
        const callerRoles = getUserRoles(user);
        if (!canUserRolesInitiateCategory(cpResolved.category.id, callerRoles)) {
          return res.status(403).json({
            error: `Your role(s) are not permitted to initiate "${cpResolved.category.name}".`,
            code: 'CATEGORY_FORBIDDEN',
          });
        }
      }

      const safeDynamicValues: Record<string, unknown> = {};
      if (body.dynamicValues && typeof body.dynamicValues === 'object' && !Array.isArray(body.dynamicValues)) {
        for (const [k, v] of Object.entries(body.dynamicValues as Record<string, unknown>)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          safeDynamicValues[k] = v;
        }
      }
      const safeProposedUpdates: Record<string, { currentValue: unknown; proposedValue: unknown; reason?: string }> = {};
      if (
        body.proposedFieldUpdates &&
        typeof body.proposedFieldUpdates === 'object' &&
        !Array.isArray(body.proposedFieldUpdates)
      ) {
        for (const [k, v] of Object.entries(body.proposedFieldUpdates as Record<string, unknown>)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const entry = v as Record<string, unknown>;
            safeProposedUpdates[k] = {
              currentValue: entry.currentValue ?? null,
              proposedValue: entry.proposedValue ?? null,
              reason: entry.reason ? String(entry.reason) : undefined,
            };
          }
        }
      }

      const threeEContextInput =
        body.threeEContext && typeof body.threeEContext === 'object' && !Array.isArray(body.threeEContext)
          ? (body.threeEContext as Record<string, unknown>)
          : {};
      const cpSnap = getNbiControlPlaneSnapshot();
      const cpEvaluation = cpResolved
        ? evaluateCategoryVersion(cpResolved.version, cpSnap.fieldDefinitions, {
            form: {
              ...safeDynamicValues,
              request_type: cpResolved.category.code,
              jurisdiction: body.jurisdiction ?? 'onshore',
              client_type: body.clientType ?? 'private_company',
              is_urgent: Boolean(body.urgentOpeningRequested),
              urgency_reason: body.urgentOpeningReason ?? safeDynamicValues.urgency_reason ?? '',
              handles_escrow_or_client_funds:
                Boolean(safeDynamicValues.handles_escrow_or_client_funds) ||
                body.fundsType === 'client_money_or_unclear',
            },
            threeE: {
              clientNumber: body.threeEClientNumber ?? undefined,
              matterNumber: body.threeEMatterNumber ?? undefined,
              ...threeEContextInput,
            },
            context: {
              office: body.office ?? user.office,
              practice: body.practice ?? user.practice,
              userRole: user.role,
              userRoles: getUserRoles(user),
              showArabicFields: state.complianceSettings.showArabicFields !== false,
            },
          })
        : null;

      if (Boolean(body.submitNow) && cpEvaluation && cpEvaluation.hardBlocks.length > 0) {
        return res.status(409).json({
          error: cpEvaluation.hardBlocks.map((hb) => `${hb.name}: ${hb.message}`).join(' | '),
          code: 'POLICY_HARD_BLOCK',
          hardBlocks: cpEvaluation.hardBlocks,
        });
      }

      const allocated = await allocateNextRequestIdentifiers(state.requests, state.parties);
      const newId = allocated.requestId;
      const refNo = allocated.referenceNumber;
      let nextPartySeq = allocated.nextPartyNum;

    // Create or link client party (also materialize 3E live/catalog prefill parties not yet in state.parties)
    let clientPartyId = body.clientPartyId as string | undefined;
    let clientParty = clientPartyId ? state.parties.find((p) => p.id === clientPartyId) : undefined;
    if (!clientParty && body.clientNameEn) {
      const incomingThreeEId = body.threeEPartyId ? String(body.threeEPartyId).trim() : undefined;
      const existingByThreeE = incomingThreeEId
        ? state.parties.find((p) => p.threeEPartyId?.toLowerCase() === incomingThreeEId.toLowerCase())
        : undefined;
      if (existingByThreeE) {
        clientParty = existingByThreeE;
        clientPartyId = existingByThreeE.id;
      } else {
        const newParty: PartyRecord = {
          id: clientPartyId && clientPartyId.startsWith('pty-3e-')
            ? clientPartyId
            : `pty-${String(nextPartySeq++).padStart(3, '0')}`,
          threeEPartyId: incomingThreeEId,
          nameEn: String(body.clientNameEn).trim(),
          nameAr: body.clientNameAr ? String(body.clientNameAr).trim() : undefined,
          aliases: body.aliases ? String(body.aliases).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
          formerNames: [],
          partyType: body.partyType ?? 'company',
          clientType: body.clientType ?? 'private_company',
          identifiers: {
            tradeLicense: body.identifier ? String(body.identifier).trim() : undefined,
            tradeLicenseOrPassport: body.identifier ? String(body.identifier).trim() : undefined,
            issuingJurisdiction: body.office ? String(body.office).trim() : undefined,
          },
          country: body.country ?? 'UAE (Onshore)',
          nationalityOrIncorporation: body.country ?? 'UAE (Onshore)',
          industry: body.industry ?? (incomingThreeEId ? 'Synced from Elite 3E' : 'Commercial Services'),
          industryRisk: body.industryRisk ?? 'standard',
          countryRisk: body.countryRisk ?? 'standard',
          ownershipComplexity: body.ownershipComplexity ?? 'simple',
          ownersAndDirectors: body.uboNameEn
            ? [
                {
                  id: `own-${crypto.randomUUID().slice(0, 6)}`,
                  nameEn: String(body.uboNameEn),
                  nameAr: body.uboNameAr ? String(body.uboNameAr) : undefined,
                  ownershipPct: Number(body.uboPct ?? 50),
                  role: 'ubo',
                  nationalityOrCountry: body.uboCountry ?? 'UAE',
                  verified: false,
                  pepStatus: body.pepStatus ?? 'none',
                },
              ]
            : [],
          lastUpdatedAt: new Date().toISOString(),
          lastUpdatedBy: user.name,
          source: incomingThreeEId ? 'Elite 3E Prefill' : 'New Intake Form',
        };
        state.parties.push(newParty);
        await assignNbiArchiveCodeIdempotent(newParty, getActiveDbPool(), state.parties);
        const initialYear = new Date().getUTCFullYear();
        const initialFolder = buildNbiSharePointFolderPath({
          nbiArchiveCode: newParty.nbiArchiveCode!,
          clientNo: newParty.threeEPartyId || null,
          requestCode: refNo,
          year: initialYear,
        });
        newParty.sharePointFolderPath = initialFolder;
        newParty.sharePointFolderUrl = buildSharePointFolderWebUrl(initialFolder);
        await upsertPartyDb(user, newParty).catch(() => {});
        clientParty = newParty;
        clientPartyId = newParty.id;
      }
    }

    if (clientParty && !clientParty.nbiArchiveCode) {
      await assignNbiArchiveCodeIdempotent(clientParty, getActiveDbPool(), state.parties);
      const initialFolder = buildNbiSharePointFolderPath({
        nbiArchiveCode: clientParty.nbiArchiveCode!,
        clientNo: clientParty.threeEPartyId || null,
        requestCode: refNo,
        year: new Date().getUTCFullYear(),
      });
      clientParty.sharePointFolderPath = initialFolder;
      clientParty.sharePointFolderUrl = buildSharePointFolderWebUrl(initialFolder);
      await upsertPartyDb(user, clientParty).catch(() => {});
    }

    const partyLinks: RequestPartyLink[] = clientPartyId
      ? [{ partyId: clientPartyId, relationship: 'client', addedAt: new Date().toISOString(), addedBy: user.name }]
      : [];

    if (body.adverseNameEn) {
      const advParty: PartyRecord = {
        id: `pty-${String(nextPartySeq++).padStart(3, '0')}`,
        nameEn: String(body.adverseNameEn).trim(),
        nameAr: body.adverseNameAr ? String(body.adverseNameAr).trim() : undefined,
        aliases: [],
        formerNames: [],
        partyType: 'company',
        identifiers: {},
        country: 'UAE',
        industry: 'General',
        industryRisk: 'standard',
        countryRisk: 'standard',
        ownershipComplexity: 'simple',
        ownersAndDirectors: [],
        lastUpdatedAt: new Date().toISOString(),
        lastUpdatedBy: user.name,
        source: 'Intake Adverse Party',
      };
      state.parties.push(advParty);
      await upsertPartyDb(user, advParty).catch(() => {});
      partyLinks.push({ partyId: advParty.id, relationship: 'adverse' as const, addedAt: new Date().toISOString(), addedBy: user.name });
    }

    // Support multiple joint clients + dynamic form fields + pinned form/workflow versions
    const jointInputs = Array.isArray(body.jointClientRecords) ? body.jointClientRecords : [];
    const jointClientConsents = [] as NonNullable<IntakeRequest['jointClientConsents']>;

    if (clientParty) {
      jointClientConsents.push({
        partyId: clientParty.id,
        partyName: clientParty.nameEn,
        consentSigned: Boolean(body.primaryJointConsentSigned),
        signedAt: body.primaryJointConsentSigned ? new Date().toISOString() : undefined,
        signedBy: body.primaryJointConsentSigned ? user.name : undefined,
      });
    }

    const extraClientParties: PartyRecord[] = [];
    for (const jc of jointInputs) {
      if (!jc?.nameEn?.trim()) continue;
      const jp: PartyRecord = {
        id: `pty-jc-${crypto.randomUUID().slice(0, 6)}`,
        nameEn: String(jc.nameEn).trim(),
        nameAr: jc.nameAr ? String(jc.nameAr).trim() : undefined,
        aliases: [],
        formerNames: [],
        partyType: jc.partyType ?? 'company',
        identifiers: { tradeLicenseOrPassport: jc.identifier ?? undefined },
        country: jc.country ?? body.country ?? 'UAE (Onshore)',
        industry: body.industry ?? 'Commercial Services',
        industryRisk: 'standard',
        countryRisk: jc.countryRisk ?? 'standard',
        ownershipComplexity: jc.ownershipComplexity ?? 'simple',
        ownersAndDirectors: [],
        lastUpdatedAt: new Date().toISOString(),
        lastUpdatedBy: user.name,
        source: 'Joint Client Intake Form',
      };
      state.parties.push(jp);
      await upsertPartyDb(user, jp).catch(() => {});
      extraClientParties.push(jp);
      partyLinks.push({
        partyId: jp.id,
        relationship: 'joint_client',
        addedAt: new Date().toISOString(),
        addedBy: user.name,
      });
      jointClientConsents.push({
        partyId: jp.id,
        partyName: jp.nameEn,
        consentSigned: Boolean(jc.consentSigned),
        signedAt: jc.consentSigned ? new Date().toISOString() : undefined,
        signedBy: jc.consentSigned ? user.name : undefined,
      });
    }

    // Support repeatable additional parties (adverse, counterparty, related, UBO, director, witness, etc.)
    const additionalPartyInputs = Array.isArray(body.additionalPartyRecords)
      ? body.additionalPartyRecords.slice(0, 50)
      : [];
    let hasAdditionalAdverse = false;
    const mapRoleToMatterRelationship = (rawRole: unknown): RequestPartyLink['relationship'] => {
      const r = String(rawRole ?? '').trim().toLowerCase();
      if (r.includes('adverse') || r.includes('opposing') || r.includes('counterparty')) return 'adverse';
      if (r.includes('joint') || r.includes('co_client') || r.includes('co-client')) return 'joint_client';
      if (r.includes('witness')) return 'witness';
      if (r.includes('intermediary') || r.includes('payor')) return 'intermediary';
      if (r.includes('client') && !r.includes('co_')) return 'client';
      return 'related';
    };
    for (const ap of additionalPartyInputs) {
      const rawNameEn = typeof ap?.nameEn === 'string' ? ap.nameEn.trim().slice(0, 160) : '';
      if (!rawNameEn) continue;
      const relationship = mapRoleToMatterRelationship(ap.role);
      if (relationship === 'adverse') hasAdditionalAdverse = true;
      const normCountry = normalizeIsoCountry(typeof ap.country === 'string' ? ap.country : undefined);
      const rawRoleLabel = typeof ap.role === 'string' && ap.role.trim() ? ap.role.trim().slice(0, 80) : relationship;
      const extraParty: PartyRecord = {
        id: `pty-ap-${crypto.randomUUID().slice(0, 8)}`,
        nameEn: rawNameEn,
        nameAr: typeof ap.nameAr === 'string' && ap.nameAr.trim() ? ap.nameAr.trim().slice(0, 160) : undefined,
        aliases: [],
        formerNames: [],
        partyType: ap.partyType === 'individual' || ap.partyType === 'government' || ap.partyType === 'trust' ? ap.partyType : 'company',
        identifiers: {
          tradeLicenseOrPassport: typeof ap.identifier === 'string' && ap.identifier.trim()
            ? ap.identifier.trim().slice(0, 100)
            : undefined,
        },
        country: normCountry ? normCountry.name : (typeof ap.country === 'string' && ap.country.trim() ? ap.country.trim().slice(0, 80) : 'United Arab Emirates'),
        industry: 'General',
        industryRisk: 'standard',
        countryRisk: 'standard',
        ownershipComplexity: 'simple',
        ownersAndDirectors: [],
        lastUpdatedAt: new Date().toISOString(),
        lastUpdatedBy: user.name,
        source: `Intake Party (${rawRoleLabel})`,
      };
      state.parties.push(extraParty);
      await upsertPartyDb(user, extraParty).catch(() => {});
      partyLinks.push({
        partyId: extraParty.id,
        relationship,
        addedAt: new Date().toISOString(),
        addedBy: user.name,
      });
    }

    const model = getPublishedRiskModel();
    const activeForm = getActiveFormConfig(state.formConfigs);
    const activeWorkflow = state.workflowConfigs.find((w) => w.status === 'published') ?? state.workflowConfigs[0];
    const isSubmit = Boolean(body.submitNow);
    const reqRpId = typeof body.responsiblePartnerId === 'string' ? body.responsiblePartnerId.trim() : '';
    const activePartnerUsers = state.personas.filter(
      (p) => p.active !== false && userHasRole(p, 'responsible_partner')
    );
    const matchedPersonaPartner = reqRpId ? activePartnerUsers.find((p) => p.id === reqRpId) : undefined;
    if (reqRpId && !matchedPersonaPartner) {
      return res.status(400).json({
        error: 'Responsible Partner must be an active user with the responsible_partner role.',
      });
    }
    const partner = matchedPersonaPartner ?? activePartnerUsers[0] ?? user;

    const allClientParties = [...(clientParty ? [clientParty] : []), ...extraClientParties];
    const fastTrackEligible =
      body.requestType === 'new_matter_existing_client' &&
      Boolean(clientParty?.threeEPartyId) &&
      clientParty?.countryRisk === 'standard' &&
      body.serviceComplexity === 'outside_aml';

    const now = new Date().toISOString();
    const initialGates = buildInitialGates({
      workflowConfig: activeWorkflow,
      riskBand: 'Medium',
      isUrgent: Boolean(body.urgentOpeningRequested),
      startIso: now,
      submitNow: isSubmit,
      submittedBy: user.name,
    });

    const newReq: IntakeRequest = {
      id: newId,
      referenceNumber: refNo,
      title: String(body.title || `${clientParty?.nameEn ?? 'New Client'} — Mandate Intake`),
      requestType: body.requestType ?? 'new_client',
      jurisdiction: body.jurisdiction ?? 'onshore',
      office: body.office ?? user.office,
      practice: body.practice ?? user.practice,
      estimatedFeeAed: Number(body.estimatedFeeAed ?? 250000),
      serviceComplexity: body.serviceComplexity ?? 'in_scope_routine',
      fundsType: body.fundsType ?? 'fees_only_clear',
      deliveryChannel: body.deliveryChannel ?? 'met_verified',
      adverseMediaLevel: 'none',
      state: isSubmit ? 'Submitted' : 'Draft',
      requesterId: user.id,
      requesterName: user.name,
      requesterEmail: user.email.toLowerCase(),
      responsiblePartnerId: partner.id,
      responsiblePartnerName: partner.name,
      feeEarnerIds: [user.id],
      confidentialityLevel: body.confidentialityLevel ?? 'standard',
      fastTrackEligible,
      fastTrackActive: fastTrackEligible && Boolean(body.useFastTrack),
      urgentOpening: {
        requested: Boolean(body.urgentOpeningRequested),
        approved: false,
        timeEntryCapped: Boolean(body.urgentOpeningRequested),
        billingBlocked: Boolean(body.urgentOpeningRequested),
        autoSuspended: false,
      },
      urgentOpeningReason: body.urgentOpeningReason ? String(body.urgentOpeningReason) : undefined,
      jointClients: Boolean(body.jointClients) || extraClientParties.length > 0,
      jointClientConsents: Boolean(body.jointClients) || extraClientParties.length > 0 ? jointClientConsents : undefined,
      adversePartiesConfirmedNone: Boolean(body.adversePartiesConfirmedNone) || Boolean(body.adverseNameEn) || hasAdditionalAdverse,
      parties: partyLinks,
      pinnedVersions: {
        workflowVersion: cpResolved?.version.workflowVersion ?? activeWorkflow.version,
        riskModelVersion: model.version,
        rulesVersion: cpResolved?.version.versionLabel ?? 'v1.0',
        formVersion: activeForm.version,
      },
      categoryId: cpResolved?.category.id,
      categoryVersionId: cpResolved?.version.id,
      dynamicValues: Object.keys(safeDynamicValues).length > 0 ? safeDynamicValues : undefined,
      evaluatedRulesLog: cpEvaluation?.evaluatedRulesLog,
      proposedFieldUpdates:
        Object.keys(safeProposedUpdates).length > 0 ? safeProposedUpdates : undefined,
      gates: initialGates,
      scopeSummary: body.scopeSummary ? String(body.scopeSummary) : undefined,
      threeEClientNumber: body.threeEClientNumber
        ? String(body.threeEClientNumber).trim()
        : clientParty?.threeEPartyId,
      nbiArchiveCode: clientParty?.nbiArchiveCode,
      sharePointFolderPath: clientParty?.nbiArchiveCode
        ? buildNbiSharePointFolderPath({
            nbiArchiveCode: clientParty.nbiArchiveCode,
            clientNo: (body.threeEClientNumber ? String(body.threeEClientNumber).trim() : clientParty?.threeEPartyId) || null,
            requestCode: refNo,
            year: new Date().getUTCFullYear(),
          })
        : undefined,
      sharePointFolderUrl: clientParty?.nbiArchiveCode
        ? buildSharePointFolderWebUrl(
            buildNbiSharePointFolderPath({
              nbiArchiveCode: clientParty.nbiArchiveCode,
              clientNo: (body.threeEClientNumber ? String(body.threeEClientNumber).trim() : clientParty?.threeEPartyId) || null,
              requestCode: refNo,
              year: new Date().getUTCFullYear(),
            })
          )
        : undefined,
      threeEMatterNumber: body.threeEMatterNumber
        ? String(body.threeEMatterNumber).trim()
        : body.dynamicFields?.existingMatterNumber
          ? String(body.dynamicFields.existingMatterNumber).trim()
          : undefined,
      dynamicFields: {
        ...(typeof body.dynamicFields === 'object' && body.dynamicFields ? body.dynamicFields : {}),
        ...(clientSubmissionId ? { _clientSubmissionId: clientSubmissionId } : {}),
      },
      structuredConditions: [],
      briefDocuments: Array.isArray(body.briefDocuments) ? body.briefDocuments : [],
      duplicateCheckCompletedAt: body.duplicateCheckCompletedAt || (isSubmit ? now : undefined),
      kycRecords: allClientParties.map((cp) => ({
        id: `kyc-${crypto.randomUUID().slice(0, 6)}`,
        requestId: newId,
        clientPartyId: cp.id,
        clientName: cp.nameEn,
        inAmlScope: (body.serviceComplexity ?? 'in_scope_routine') !== 'outside_aml',
        amlScopeRationale:
          (body.serviceComplexity ?? 'in_scope_routine') !== 'outside_aml'
            ? 'Work falls within designated DNFBP activities under Cabinet Resolution No. 134 of 2025.'
            : 'Outside AML scope (pure litigation/advisory); sanctions screening still mandatory.',
        cddLevel: cp.countryRisk === 'high' ? 'enhanced' : 'standard',
        cddStatus: fastTrackEligible && body.useFastTrack ? 'verified' : 'not_started',
        uboVerified: Boolean(fastTrackEligible && body.useFastTrack),
        seniorOfficialFallbackUsed: false,
        sourceOfFunds: body.sourceOfFunds ?? 'Pending verification',
        sourceOfWealth: body.sourceOfWealth ?? 'Pending verification',
        sofVerified: false,
        eddCompleted: false,
        externalPortalStatus: 'not_sent',
        reusedFrom3E: Boolean(fastTrackEligible && body.useFastTrack),
        reusedValidUntil:
          fastTrackEligible && body.useFastTrack
            ? new Date(Date.now() + 180 * 24 * 3600 * 1000).toISOString().slice(0, 10)
            : undefined,
        jointRetainerConsentSigned: Boolean(
          jointClientConsents.find((jc) => jc.partyId === cp.id)?.consentSigned
        ),
        screeningMatches: [],
      })),
      approvals: [{ id: `app-${crypto.randomUUID().slice(0, 6)}`, roleRequired: 'general_counsel', decision: 'pending' }],
      engagement: {
        templateName: `${(body.jurisdiction ?? 'UAE').toUpperCase()} Standard Engagement Letter`,
        templateVersion: 'v3.4',
        status: 'not_started',
        feeArrangement: body.feeArrangement ?? 'Hourly Blended Rate',
        retainerAmountAed: Number(body.retainerAmountAed ?? 50000),
        billingCurrency: 'AED',
        clientTermsSummary: 'Standard firm terms.',
        outsideCounselGuidelines: body.outsideCounselGuidelines ?? 'None.',
        threeEBillingRulesValidatedByFinance: false,
      },
      legalHold: false,
      retentionYears: 5,
      createdAt: now,
      updatedAt: now,
      slaBreached: false,
    };

    newReq.riskAssessment = evaluateRiskAssessment({
      request: newReq,
      parties: state.parties,
      model,
      rules: state.processRules,
    });

    // Recompute SLA targets using evaluated risk band
    newReq.gates = buildInitialGates({
      workflowConfig: activeWorkflow,
      riskBand: newReq.riskAssessment.effectiveBand,
      isUrgent: Boolean(body.urgentOpeningRequested),
      startIso: now,
      submitNow: isSubmit,
      submittedBy: user.name,
    });

    // Apply Control Plane rule-driven gate skips / disabled states (preserving non-skippable floors)
    if (cpEvaluation) {
      for (const gate of newReq.gates) {
        const evalGate = cpEvaluation.gates.find((eg) => eg.gateId === gate.gate);
        if (evalGate && (evalGate.status === 'skipped' || evalGate.status === 'disabled')) {
          if (gate.status !== 'passed') {
            gate.status = 'skipped_na';
            gate.exitCondition = evalGate.reason
              ? `${gate.exitCondition} (N/A - ${evalGate.reason})`
              : `${gate.exitCondition} (N/A - Rule-Skipped)`;
          }
        }
      }
      if (!cpEvaluation.fastTrackEligible && newReq.fastTrackActive) {
        newReq.fastTrackActive = false;
        newReq.fastTrackRevokedReason =
          cpEvaluation.fastTrackReasons.join(' ') || 'Fast Track not eligible under pinned category rules.';
      }
    }

    // Revoke fast track immediately if risk is not Low
    const ftRevoke = shouldRevokeFastTrack(newReq, state.monitoringAlerts);
    if (ftRevoke) {
      newReq.fastTrackActive = false;
      newReq.fastTrackRevokedReason = ftRevoke;
    }

    try {
      await saveRequestDb(user, newReq);
    } catch (e) {
      console.error('saveRequestDb error on POST /api/requests:', (e as Error)?.message ?? e);
      return res.status(500).json({
        error: `Failed to persist intake request to the database: ${(e as Error)?.message ?? 'database error'}`,
      });
    }
    state.requests.unshift(newReq);
    saveLocalRequestsSnapshot(state.requests);
    for (const doc of newReq.briefDocuments ?? []) {
      await saveRequestDocumentDb(user, newReq.id, doc).catch((e) => console.error('saveRequestDocumentDb error:', e?.message ?? e));
    }
    await recordAudit(req, user, {
      action: isSubmit ? 'REQUEST_CREATED_AND_SUBMITTED' : 'REQUEST_DRAFT_SAVED',
      objectType: 'IntakeRequest',
      objectId: newReq.referenceNumber,
      afterValue: `State: ${newReq.state} | Form: ${activeForm.version} | WF: ${activeWorkflow.version} | Risk: ${newReq.riskAssessment.effectiveBand} (${newReq.riskAssessment.rawScore}/100)`,
      reason: 'New business intake capture',
    });

      res.status(201).json(sanitizeRequestForRole(user, newReq));
    } catch (err) {
      console.error('POST /api/requests unhandled error:', (err as Error)?.message ?? err);
      if (!res.headersSent) {
        res.status(500).json({
          error: (err as Error)?.message || 'Failed to create intake request.',
        });
      }
    }
  });

  app.post('/api/requests/:id/transition', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED_RLS',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        reason: 'Ethical wall or RLS policy denied transition attempt',
      });
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    const { action, reason } = req.body ?? {};
    const prevState = target.state;

    // Compliance floor: matter_closure cannot advance while Trust Balance > 0.00 AED
    if (
      target.requestType === 'matter_closure' &&
      action !== 'reject' &&
      action !== 'withdraw' &&
      action !== 'return_for_info'
    ) {
      const trustBal = Number(target.dynamicValues?.trust_balance_aed ?? 0);
      if (Number.isFinite(trustBal) && trustBal > 0) {
        return res.status(409).json({
          error: `Matter closure hard-blocked: Trust Balance is AED ${trustBal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (must be 0.00 AED before closing).`,
          code: 'POLICY_HARD_BLOCK',
        });
      }
    }

    const activeWfForGate =
      state.workflowConfigs.find((w) => w.version === target.pinnedVersions.workflowVersion) ??
      state.workflowConfigs[0];
    const recheckAgeLimitDays = activeWfForGate?.recheckAgeLimitDays ?? 30;
    const gateStatuses: Record<string, string> = Object.fromEntries(
      target.gates.map((g) => [g.gate, g.status])
    );
    const unresolvedSanctionsCount = target.kycRecords.reduce(
      (sum, k) =>
        sum +
        k.screeningMatches.filter(
          (m) =>
            (m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List') &&
            m.disposition === 'unresolved'
        ).length,
      0
    );
    const confirmedSanctionsCount = target.kycRecords.reduce(
      (sum, k) =>
        sum +
        k.screeningMatches.filter(
          (m) =>
            (m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List') &&
            m.disposition === 'true_match'
        ).length,
      0
    );
    const incompleteMandatoryCddCount = target.kycRecords.filter(
      (k) => k.inAmlScope && k.cddStatus !== 'verified'
    ).length;
    const jointClientsMissingConsentCount = target.jointClients
      ? (target.jointClientConsents ?? []).filter((jc) => !jc.consentSigned).length
      : 0;
    const activeWall = state.ethicalWalls.find((w) => w.requestId === target.id && w.status === 'active');
    const wallAcksMissingCount = activeWall
      ? [...activeWall.excludedUserIds, ...activeWall.memberUserIds].filter(
          (id) => !activeWall.acknowledgements.some((a) => a.userId === id)
        ).length
      : 0;
    const daysSince = (iso?: string) =>
      iso ? Math.max(0, (Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24)) : undefined;

    if (
      action === 'submit_g0' ||
      action === 'pass_triage_g1' ||
      action === 'advance_to_approvals' ||
      action === 'open_matter_g7' ||
      action === 'complete_post_opening_g8'
    ) {
      const gateResult = evaluateGateTransition({
        requestId: target.id,
        action,
        gateStatuses,
        hasAdverseOrConfirmedNone:
          Boolean(target.adversePartiesConfirmedNone) || target.parties.some((p) => p.relationship === 'adverse'),
        duplicateChecked: Boolean(target.duplicateCheckCompletedAt),
        unresolvedSanctionsCount,
        confirmedSanctionsCount,
        incompleteMandatoryCddCount,
        jointClientsMissingConsentCount,
        engagementSignedOrUrgentApproved:
          target.engagement.status === 'signed' || Boolean(target.urgentOpening.approved),
        isUrgentOpening: Boolean(target.urgentOpening.approved),
        lastConflictsAgeDays: daysSince(target.lastConflictsRunAt),
        lastScreeningAgeDays: daysSince(target.lastScreenedAt),
        recheckAgeLimitDays,
        openConditionsCount: (target.structuredConditions ?? []).filter((c) => c.status !== 'satisfied').length,
        wallAcksMissingCount,
      });

      if (!gateResult.allowed) {
        return res.status(400).json({ error: gateResult.reason });
      }

      if (action === 'submit_g0') {
        if (!target.title?.trim() || target.parties.length === 0) {
          return res.status(400).json({ error: 'G0 Gate blocked: Mandatory title and client party are required.' });
        }
        target.state = 'Submitted';
        target.sideState = undefined;
        updateGateStatus(target, 'G0', 'passed', user.name, 'Mandatory fields, duplicate check & adverse confirmation validated');
        updateGateStatus(target, 'G1', 'in_progress', user.name);
      } else if (action === 'pass_triage_g1') {
        target.triageConfirmed = true;
        target.triageConfirmedBy = user.name;
        target.state = 'Conflicts review';
        target.sideState = undefined;
        updateGateStatus(target, 'G1', 'passed', user.name, 'Request type, urgency, AML scope & reviewers confirmed');
        updateGateStatus(target, 'G2', 'in_progress', user.name);
        updateGateStatus(target, 'G3', 'in_progress', user.name);
      } else if (action === 'advance_to_approvals') {
        const model = state.riskModels.find((m) => m.version === target.pinnedVersions.riskModelVersion) ?? getPublishedRiskModel();
        target.riskAssessment = evaluateRiskAssessment({
          request: target,
          parties: state.parties,
          model,
          rules: state.processRules,
          existingAssessment: target.riskAssessment,
        });

        const ftRevoke = shouldRevokeFastTrack(target, state.monitoringAlerts);
        if (ftRevoke) {
          target.fastTrackActive = false;
          target.fastTrackRevokedReason = ftRevoke;
        }

        updateGateStatus(target, 'G4', 'passed', user.name, `Score ${target.riskAssessment.rawScore}/100 (${target.riskAssessment.effectiveBand})`);
        target.state = target.fastTrackActive ? 'Engagement letter' : 'Approvals';
        if (target.fastTrackActive) {
          updateGateStatus(target, 'G5', 'skipped_na', 'RULE-FAST-TRACK', 'Fast-track skipped extra approvals (Low risk existing client, CDD valid)');
          updateGateStatus(target, 'G6', 'in_progress', user.name);
        } else {
          updateGateStatus(target, 'G5', 'in_progress', user.name);
        }
      } else if (action === 'open_matter_g7') {
        // Strict Phase 4 Waiver & Consent gate: G7 blocked until all required signed consents are on file and non-expired
        const requiredWaivers = (target.conflictRun?.waiversAndConditions ?? []).filter(
          (w) => w.kind === 'waiver' || w.kind === 'consent_letter'
        );
        const todayIso = new Date().toISOString().slice(0, 10);
        const blockingWaiver = requiredWaivers.find(
          (w) =>
            w.status !== 'satisfied' ||
            (!w.signedCopyRef && !w.signedFileName) ||
            (w.expiryDate && w.expiryDate < todayIso)
        );
        if (blockingWaiver) {
          return res.status(400).json({
            error: `G7 Opening strictly blocked: Signed waiver/consent "${blockingWaiver.title}" is pending, missing signed upload, or expired.`,
          });
        }

        // Check vendor availability (fail-closed; external iManage skipped while deactivated)
        const iManageEnabledG7 = isIManageIntegrationEnabled();
        if (!state.vendorStatus.threeEAvailable || (iManageEnabledG7 && !state.vendorStatus.iManageAvailable)) {
          target.sideState = 'On hold';
          target.sideStateReason = iManageEnabledG7
            ? '3E or iManage integration unavailable - fail-closed hold at G7.'
            : 'Elite 3E integration unavailable - fail-closed hold at G7.';
          enqueueIntegrationJob(state.integrationJobs, {
            system: !state.vendorStatus.threeEAvailable ? 'Elite 3E' : 'iManage',
            operation: 'ProvisionMatterAndVerifyWalls',
            requestRef: target.referenceNumber,
            idempotencyKey: `idem-g7-${target.id}-${Date.now()}`,
            vendorAvailable: false,
          });
          await saveRequestDb(user, target).catch(() => {});
          return res.status(503).json({ error: target.sideStateReason });
        }

        let autoRecheckedNote = '';
        if (gateResult.requiresAutoRecheck) {
          const reqParties = target.parties
            .map((l) => state.parties.find((p) => p.id === l.partyId))
            .filter((p): p is PartyRecord => Boolean(p));
          const searchTerms = reqParties.flatMap((p) => [p.nameEn, ...(p.nameAr ? [p.nameAr] : [])]);
          const conflictsAge = daysSince(target.lastConflictsRunAt);
          if (conflictsAge === undefined || conflictsAge > recheckAgeLimitDays) {
            const runId = `crun-g7-${crypto.randomUUID().slice(0, 6)}`;
            const { hits, synonymsUsed, snapshotHash } = runConflictsSearchEngine({
              request: target,
              searchTerms,
              allParties: state.parties,
              allRequests: state.requests,
              ethicalWalls: state.ethicalWalls,
              lateralDisclosures: state.lateralHires,
              personalInterests: state.personalInterests,
              synonyms: state.synonyms,
              existingHits: target.conflictRun?.hits,
              searchRunId: runId,
            });
            target.conflictRun = {
              id: runId,
              requestId: target.id,
              runAt: new Date().toISOString(),
              runBy: user.name,
              searchTerms,
              synonymsUsed,
              snapshotHash,
              hits,
              lawyerQueries: target.conflictRun?.lawyerQueries ?? [],
              waiversAndConditions: target.conflictRun?.waiversAndConditions ?? [],
              counselEscalated: target.conflictRun?.counselEscalated ?? false,
            };
            target.lastConflictsRunAt = target.conflictRun.runAt;
            const deltaHits = hits.filter((h) => h.deltaNew).length;
            if (deltaHits > 0) {
              updateGateStatus(target, 'G2', 'in_progress', user.name, `G7 auto-recheck found ${deltaHits} new conflict hit(s)`);
              await saveRequestDb(user, target).catch(() => {});
              return res.status(400).json({ error: `G7 Auto-Recheck blocked opening: ${deltaHits} new conflict hit(s) require Conflicts disposition.` });
            }
            autoRecheckedNote += ' Auto-rechecked Conflicts (clean).';
          }

          const screeningAge = daysSince(target.lastScreenedAt);
          if (screeningAge === undefined || screeningAge > recheckAgeLimitDays) {
            if (!state.vendorStatus.bridgerAvailable) {
              target.sideState = 'On hold';
              target.sideStateReason = 'G7 Auto-Recheck blocked: Bridger Insight XG unavailable (fail-closed).';
              await saveRequestDb(user, target).catch(() => {});
              return res.status(503).json({ error: target.sideStateReason });
            }
            const nowIso = new Date().toISOString();
            const g7SoapStatus = getBridgerSoapConfigStatus(state.bridgerEnvironment);
            if (state.bridgerEnvironment === 'production' && !g7SoapStatus.screeningConfigured) {
              target.sideState = 'On hold';
              target.sideStateReason = `G7 Auto-Recheck blocked: Bridger Production SOAP 12.1 missing ${g7SoapStatus.missingForScreening.join(', ')} (fail-closed).`;
              updateGateStatus(target, 'G3', 'blocked', user.name, 'G7 Bridger PROD config missing (fail-closed)');
              await saveRequestDb(user, target).catch(() => {});
              return res.status(503).json({ error: target.sideStateReason, failClosedHold: true });
            }
            for (const kyc of target.kycRecords) {
              const clientParty = state.parties.find((p) => p.id === kyc.clientPartyId);
              if (!clientParty) continue;
              const subjects = [
                { id: clientParty.id, name: clientParty.nameEn, entityType: (clientParty.partyType === 'individual' ? 'Individual' : 'Business') as 'Individual' | 'Business', country: clientParty.country },
                ...clientParty.ownersAndDirectors.map((o) => ({ id: o.id, name: o.nameEn, entityType: 'Individual' as const, country: clientParty.country })),
              ];
              if (g7SoapStatus.screeningConfigured) {
                const g7Corr = `corr-g7-${crypto.randomUUID().slice(0, 8)}`;
                const g7WriteDb = getCachedIntegrationSettings().bridgerWriteResultsDefault;
                const g7Override = getCachedBridgerSearchOverride(state.bridgerEnvironment);
                const soapRes = await screenEntitiesViaBridgerSoap({
                  entities: subjects.map((s, idx) => ({
                    partyId: s.id,
                    recordId: idx + 1,
                    name: s.name,
                    entityType: s.entityType,
                    role: idx === 0 ? 'client' : 'ubo',
                    country: s.country,
                  })),
                  correlationId: g7Corr,
                  clientReference: target.referenceNumber,
                  writeResultsToDatabase: g7WriteDb,
                  environment: state.bridgerEnvironment,
                  searchNameOverride: g7Override || undefined,
                });
                await recordBridgerScreeningRun({
                  correlationId: g7Corr,
                  environment: state.bridgerEnvironment,
                  operation: 'ISearch/Search (G7 Auto-Recheck)',
                  requestId: target.id,
                  searchName: soapRes.searchNameUsed,
                  writeResultsToDb: soapRes.writeResultsToDatabase,
                  recordsProcessed: soapRes.recordsProcessed,
                  matchCount: soapRes.matches.length,
                  resultIds: soapRes.recordStatuses.map((rs) => rs.resultId || '').filter(Boolean),
                  runIds: soapRes.recordStatuses.map((rs) => rs.runId || '').filter(Boolean),
                  rateLimitLimit: soapRes.rateLimit?.limit ?? null,
                  rateLimitRemaining: soapRes.rateLimit?.remaining ?? null,
                  rateLimitReset: soapRes.rateLimit?.reset ?? null,
                  ok: soapRes.ok,
                  errorCode: soapRes.errorCode,
                  createdBy: user.name,
                });
                if (!soapRes.ok) {
                  target.sideState = 'On hold';
                  target.sideStateReason = soapRes.error ?? 'G7 Auto-Recheck blocked: Bridger SOAP 12.1 unavailable (fail-closed).';
                  updateGateStatus(target, 'G3', 'blocked', user.name, `G7 Bridger SOAP hold (${soapRes.errorCode || 'error'})`);
                  await saveRequestDb(user, target).catch(() => {});
                  return res.status(503).json({ error: target.sideStateReason, failClosedHold: true });
                }
                const blockingMatches = soapRes.matches.filter(
                  (m) => m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List' || m.listSource === 'OFAC SDN List'
                );
                if (blockingMatches.length > 0) {
                  kyc.screeningMatches = [
                    ...kyc.screeningMatches,
                    ...blockingMatches.map((m) => ({
                      id: `scr-g7-${crypto.randomUUID().slice(0, 6)}`,
                      subjectPartyId: m.subjectPartyId,
                      subjectName: m.subjectName,
                      listSource: m.listSource,
                      matchedName: m.matchedName,
                      confidence: m.matchScore,
                      suggestedDisposition: m.suggestedDisposition,
                      evidenceSummary: m.evidenceSummary,
                      disposition: 'unresolved' as const,
                    })),
                  ];
                  updateGateStatus(target, 'G3', 'blocked', user.name, 'G7 auto-recheck detected sanctions match');
                  await saveRequestDb(user, target).catch(() => {});
                  return res.status(400).json({ error: 'G7 Auto-Recheck hard block: Sanctions match detected during opening refresh.' });
                }
              } else {
                for (const subj of subjects) {
                  const resScr = mockBridgerScreening({
                    subjectName: subj.name,
                    subjectPartyId: subj.id,
                    vendorAvailable: true,
                  });
                  const blocking = resScr.matches.some(
                    (m) => m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List'
                  );
                  if (blocking) {
                    kyc.screeningMatches = [
                      ...kyc.screeningMatches,
                      ...resScr.matches.map((m) => ({
                        id: `scr-g7-${crypto.randomUUID().slice(0, 6)}`,
                        subjectPartyId: subj.id,
                        subjectName: subj.name,
                        listSource: m.listSource,
                        matchedName: m.matchedName,
                        confidence: m.confidence,
                        suggestedDisposition: m.suggestedDisposition,
                        evidenceSummary: m.evidenceSummary,
                        disposition: 'unresolved' as const,
                      })),
                    ];
                    updateGateStatus(target, 'G3', 'blocked', user.name, 'G7 auto-recheck detected sanctions match');
                    await saveRequestDb(user, target).catch(() => {});
                    return res.status(400).json({ error: 'G7 Auto-Recheck hard block: Sanctions match detected during opening refresh.' });
                  }
                }
              }
              kyc.lastScreenedAt = nowIso;
            }
            target.lastScreenedAt = nowIso;
            autoRecheckedNote += ' Auto-rechecked Sanctions Screening (clean).';
          }
        }

        // Check ethical wall enforcement BEFORE workspace access (internal RLS walls always active)
        const wall = state.ethicalWalls.find((w) => w.requestId === target.id);
        if (iManageEnabledG7 && wall && !wall.imanageEnforced) {
          wall.imanageEnforced = true;
          wall.enforcementVerifiedAt = new Date().toISOString();
          wall.imanageVerificationReceipt = `IMG-WALL-VERIFIED-${Math.floor(10000 + Math.random() * 90000)}`;
        }

        target.threeEClientNumber = target.threeEClientNumber ?? `3E-CLI-${Math.floor(10000 + Math.random() * 89999)}`;
        target.threeEMatterNumber = target.threeEMatterNumber ?? `M-2026-${Math.floor(1000 + Math.random() * 8999)}`;
        if (iManageEnabledG7) {
          target.imanageWorkspaceId = target.imanageWorkspaceId ?? `IMG-WS-${Math.floor(10000 + Math.random() * 89999)}`;
        }
        const clientPartyG7 = state.parties.find(
          (p) => p.id === target.parties.find((l) => l.relationship === 'client')?.partyId
        );
        const g7Pool = getActiveDbPool();
        if (clientPartyG7 && !clientPartyG7.nbiArchiveCode) {
          await assignNbiArchiveCodeIdempotent(clientPartyG7, g7Pool, state.parties);
        }
        const g7ArcCode = clientPartyG7?.nbiArchiveCode || target.nbiArchiveCode || 'NBI-Arc 001';
        const g7Year = new Date().getUTCFullYear();
        const oldPendingToken = `PENDING-${target.referenceNumber}`;
        const reconciledFolderPath = buildNbiSharePointFolderPath({
          nbiArchiveCode: g7ArcCode,
          clientNo: target.threeEClientNumber,
          requestCode: target.referenceNumber,
          year: g7Year,
        });
        let reconciledItemId = target.sharePointItemId;
        let reconciledWebUrl = buildSharePointFolderWebUrl(reconciledFolderPath);
        const spCfgG7 = getSharePointConfigStatus();
        if (spCfgG7.configured) {
          const moved = await reconcilePendingSharePointFolder({
            nbiArchiveCode: g7ArcCode,
            requestCode: target.referenceNumber,
            clientNo: target.threeEClientNumber,
            year: g7Year,
          }).catch(() => null);
          if (moved && moved.ok) {
            reconciledItemId = moved.folderId ?? reconciledItemId;
            reconciledWebUrl = moved.webUrl ?? reconciledWebUrl;
          }
        }
        target.nbiArchiveCode = g7ArcCode;
        target.sharePointFolderPath = reconciledFolderPath;
        target.sharePointItemId = reconciledItemId;
        target.sharePointFolderUrl = reconciledWebUrl ?? `https://sharepoint-synthetic/sites/nbi${reconciledFolderPath}`;
        if (clientPartyG7) {
          clientPartyG7.threeEPartyId = clientPartyG7.threeEPartyId ?? target.threeEClientNumber;
          clientPartyG7.sharePointFolderPath = reconciledFolderPath;
          clientPartyG7.sharePointItemId = reconciledItemId;
          clientPartyG7.sharePointFolderUrl = target.sharePointFolderUrl;
          await upsertPartyDb(user, clientPartyG7).catch(() => {});
        }
        // Reconcile any in-memory renewal requests for this intake from PENDING-{ref} to {client_no}
        for (const dr of state.documentRenewalRequests) {
          if (dr.requestId === target.id && dr.sharepointFolderPath?.includes(`/${oldPendingToken}/`)) {
            dr.sharepointFolderPath = dr.sharepointFolderPath.replace(`/${oldPendingToken}/`, `/${target.threeEClientNumber}/`);
            dr.sharepointUrl = buildSharePointFolderWebUrl(dr.sharepointFolderPath) ?? dr.sharepointUrl;
            dr.updatedAt = new Date().toISOString();
          }
        }
        if (g7Pool) {
          await reconcileRequestDocsSharePointPathDb(g7Pool, {
            requestId: target.id,
            partyId: clientPartyG7?.id,
            nbiArchiveCode: g7ArcCode,
            oldPendingToken,
            newClientNo: target.threeEClientNumber,
            newFolderPath: reconciledFolderPath,
            newFolderItemId: reconciledItemId,
            newFolderUrl: target.sharePointFolderUrl,
          }).catch(() => {});
        }
        target.state = 'Open';
        target.sideState = undefined;
        target.retentionAnchorDate = new Date().toISOString();

        const g7Keys = buildUnifiedG7IdempotencyKeys(target.id);
        const mappedPayloads = buildUnifiedG7OutboundPayloads(target, clientPartyG7);

        enqueueIntegrationJob(state.integrationJobs, {
          system: 'Elite 3E',
          operation: 'CreateApprovedMatterViaAPI',
          requestRef: target.referenceNumber,
          idempotencyKey: g7Keys.elite3e,
          legacyIdempotencyKeys: g7Keys.legacyElite3e,
          payload: {
            categoryVersionId: mappedPayloads.versionId,
            versionLabel: mappedPayloads.versionLabel,
            mapped: mappedPayloads.systems.elite_3e,
            proposedFieldUpdates: mappedPayloads.proposedFieldUpdates,
          },
          vendorAvailable: true,
        });
        if (iManageEnabledG7) {
          enqueueIntegrationJob(state.integrationJobs, {
            system: 'iManage',
            operation: 'ProvisionWorkspaceAndVerifyWall',
            requestRef: target.referenceNumber,
            idempotencyKey: g7Keys.iManage,
            legacyIdempotencyKeys: g7Keys.legacyIManage,
            payload: {
              categoryVersionId: mappedPayloads.versionId,
              versionLabel: mappedPayloads.versionLabel,
              mapped: mappedPayloads.systems.imanage,
            },
            vendorAvailable: true,
          });
        }
        enqueueIntegrationJob(state.integrationJobs, {
          system: 'SharePoint',
          operation: 'ArchiveEngagementAndKycPack',
          requestRef: target.referenceNumber,
          idempotencyKey: g7Keys.sharePoint,
          legacyIdempotencyKeys: g7Keys.legacySharePoint,
          payload: {
            categoryVersionId: mappedPayloads.versionId,
            versionLabel: mappedPayloads.versionLabel,
            mapped: mappedPayloads.systems.sharepoint,
          },
          vendorAvailable: state.vendorStatus.sharePointAvailable,
        });

        updateGateStatus(
          target,
          'G7',
          'passed',
          user.name,
          `3E ${target.threeEMatterNumber} reconciled; ${iManageEnabledG7 ? `iManage ${target.imanageWorkspaceId}` : 'iManage deferred (internal RLS walls active)'} (${mappedPayloads.mappedFieldCount} mapped fields via ${mappedPayloads.versionLabel ?? 'legacy'}).${autoRecheckedNote}`
        );
        updateGateStatus(target, 'G8', 'in_progress', 'Compliance', '30-day post-opening & periodic review scheduled');
      } else if (action === 'complete_post_opening_g8') {
        updateGateStatus(target, 'G8', 'passed', user.name, 'All conditions satisfied, wall acknowledgements collected & monitoring active');
      }
    } else if (action === 'return_info_requested') {
      if (!reason?.trim()) {
        return res.status(400).json({ error: 'Returning request for Information Requested requires a reason.' });
      }
      target.sideState = 'Information requested';
      target.sideStateReason = reason;
      updateGateStatus(target, 'G1', 'blocked', user.name, `Returned: ${reason}`);
    } else if (action === 'set_side_state') {
      if (!['On hold', 'Withdrawn', 'Information requested'].includes(req.body.sideState)) {
        return res.status(400).json({ error: 'Invalid side state.' });
      }
      if (!reason?.trim()) {
        return res.status(400).json({ error: `Setting side state "${req.body.sideState}" requires a documented reason.` });
      }
      target.sideState = req.body.sideState;
      target.sideStateReason = reason;
    } else if (action === 'clear_side_state') {
      target.sideState = undefined;
      target.sideStateReason = undefined;
    }

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: `WORKFLOW_${String(action).toUpperCase()}`,
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      beforeValue: prevState,
      afterValue: `${target.state}${target.sideState ? ` (${target.sideState})` : ''}`,
      reason: reason ?? 'Workflow transition',
    });

    res.json(sanitizeRequestForRole(user, target));
  });

  // -------------------------------------------------------------------------
  // Phase 4: Conflicts Search List, Snapshots, 8-Step Review, Waivers & Report
  // -------------------------------------------------------------------------

  app.get('/api/requests/:id/conflicts/search-list', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const items = compileRequestSearchList({
      request: target,
      allParties: state.parties,
      partyRelationships: state.partyRelationships,
      lateralDisclosures: state.lateralHires,
      personalInterests: state.personalInterests,
    });
    res.json({
      items,
      synonymLibraryVersion: `syn-v${Math.max(1, ...state.synonyms.map((s) => s.version ?? 1))}`,
      activeSynonymCount: state.synonyms.filter((s) => s.active).length,
    });
  });

  app.post('/api/requests/:id/conflicts/run', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    if (!userHasAnyRole(user, ['conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Only a Conflicts Analyst, Conflicts Counsel, Compliance/MLRO, or GC may execute conflicts searches.',
      });
    }

    const searchListConfirmed = req.body?.searchListConfirmed !== false;
    if (req.body?.requireConfirmation && !searchListConfirmed) {
      return res.status(400).json({ error: 'Conflicts Analyst must confirm the compiled Search List before running the search.' });
    }

    const diffOnly = Boolean(req.body?.diffOnly);
    const compiledList = Array.isArray(req.body?.searchList)
      ? req.body.searchList
      : compileRequestSearchList({
          request: target,
          allParties: state.parties,
          partyRelationships: state.partyRelationships,
          lateralDisclosures: state.lateralHires,
          personalInterests: state.personalInterests,
        });

    const searchTerms: string[] = Array.isArray(req.body?.searchTerms) && req.body.searchTerms.length > 0
      ? req.body.searchTerms.map((s: unknown) => String(s).trim()).filter(Boolean)
      : compiledList.filter((i: { included?: boolean; term?: string }) => i.included !== false && i.term).map((i: { term: string }) => i.term);

    if (searchTerms.length === 0) {
      return res.status(400).json({ error: 'Search list must contain at least one confirmed search term.' });
    }

    const startedAt = Date.now();
    const runId = `crun-${crypto.randomUUID().slice(0, 6)}`;
    const prevHash = target.conflictRun?.snapshotHash;
    const synonymLibraryVersion = `syn-v${Math.max(1, ...state.synonyms.map((s) => s.version ?? 1))}`;

    const { hits: rawHits, synonymsUsed, snapshotHash } = runConflictsSearchEngine({
      request: target,
      searchTerms,
      allParties: state.parties,
      allRequests: state.requests,
      ethicalWalls: state.ethicalWalls,
      lateralDisclosures: state.lateralHires,
      personalInterests: state.personalInterests,
      synonyms: state.synonyms,
      existingHits: target.conflictRun?.hits,
      searchRunId: runId,
    });

    // Apply ethical wall masking contract via conflicts-search-proxy helper
    const hits = rawHits.map((h) => {
      if (!h.isWalledMasked) return h;
      const canSeeWall = !isUserWalledOutOfRecordId(user, h.matchedRecordId, state.ethicalWalls, state.breakGlassRequests);
      const masked = maskWalledConflictHit(
        {
          matchedRecordId: h.matchedRecordId,
          matchedNameEn: h.matchedNameEn,
          matchedNameAr: h.matchedNameAr,
          matchReason: h.suggestionReason,
          isWalledMasked: h.isWalledMasked,
          conflictsCounselContact: h.maskedContactPerson,
        },
        canSeeWall && userHasRole(user, 'conflicts_counsel')
      );
      return {
        ...h,
        matchedNameEn: masked.matchedNameEn,
        matchedNameAr: masked.matchedNameAr,
        suggestionReason: masked.matchReason,
        maskedContactPerson: masked.conflictsCounselContact,
      };
    });

    const executionMs = Math.max(1, Date.now() - startedAt);
    const dataSnapshotAt = new Date().toISOString();

    target.conflictRun = {
      id: runId,
      requestId: target.id,
      runAt: dataSnapshotAt,
      runBy: user.name,
      dataSnapshotAt,
      synonymLibraryVersion,
      executionMs,
      searchTerms,
      compiledSearchList: compiledList,
      searchListConfirmedBy: user.name,
      searchListConfirmedAt: dataSnapshotAt,
      synonymsUsed,
      snapshotHash,
      previousSnapshotHash: prevHash,
      isDiffRerun: diffOnly && Boolean(prevHash),
      hits,
      lawyerQueries: target.conflictRun?.lawyerQueries ?? [],
      waiversAndConditions: target.conflictRun?.waiversAndConditions ?? [],
      counselEscalated: target.conflictRun?.counselEscalated ?? false,
      escalationLevel: target.conflictRun?.escalationLevel ?? 'analyst',
    };
    target.lastConflictsRunAt = dataSnapshotAt;

    const pendingHits = hits.filter((h) => h.disposition === 'pending').length;
    const awaitingQueries = target.conflictRun.lawyerQueries.some((q) => q.status === 'awaiting_reply');
    updateGateStatus(
      target,
      'G2',
      hits.length === 0 || (pendingHits === 0 && !awaitingQueries) ? 'passed' : 'in_progress',
      user.name,
      diffOnly
        ? `Diff rerun (${hits.filter((h) => h.deltaNew).length} delta hits) in ${executionMs}ms`
        : `${hits.length} conflict hits identified in ${executionMs}ms`
    );

    await insertConflictSnapshotDb(user, {
      id: `csnap-${crypto.randomUUID().slice(0, 8)}`,
      requestId: target.id,
      dataSnapshotAt,
      searchList: compiledList,
      synonymsUsed,
      synonymLibraryVersion,
      rawHits: hits,
      snapshotHash,
      executionMs,
      isDiffRerun: diffOnly && Boolean(prevHash),
    }).catch((e) => console.error('insertConflictSnapshotDb error:', e?.message ?? e));

    if (hits.some((h) => h.isWalledMasked)) {
      await recordAudit(req, user, {
        action: 'CONFLICTS_MASKED_WALLED_HIT_ACCESSED',
        objectType: 'ConflictSearchRun',
        objectId: target.referenceNumber,
        afterValue: `Returned masked Walled Matter Hit notice without exposing walled matter details`,
        reason: 'Narrow audited SECURITY DEFINER proxy search',
      });
    }

    await recordAudit(req, user, {
      action: diffOnly ? 'CONFLICTS_DIFF_RERUN_EXECUTED' : 'CONFLICTS_SEARCH_EXECUTED',
      objectType: 'ConflictSearchRun',
      objectId: target.referenceNumber,
      afterValue: `${hits.length} hits (${hits.filter((h) => h.deltaNew).length} delta) | ${executionMs}ms | ${synonymLibraryVersion} | Snapshot ${snapshotHash}`,
      reason: `Terms: ${searchTerms.join(', ')}`,
    });

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/disposition', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    const sod = checkSegregationOfDuties(user, target, 'disposition_conflict');
    if (!sod.allowed) {
      await recordAudit(req, user, {
        action: 'SOD_VIOLATION_BLOCKED',
        objectType: 'ConflictHit',
        objectId: target.referenceNumber,
        reason: sod.reason,
      });
      return res.status(403).json({ error: sod.reason });
    }

    if (
      state.complianceSettings.fourEyesReviewEnabled &&
      target.conflictRun.runBy === user.name &&
      !userHasRole(user, 'conflicts_counsel')
    ) {
      return res.status(403).json({
        error: `Four-Eyes Review Active: ${user.name} executed this conflicts search and cannot also disposition its hits.`,
      });
    }

    const { hitIds, disposition, issueClassification, reason, outcome } = req.body as {
      hitIds: string[];
      disposition: HitDisposition;
      issueClassification?: IssueClassification;
      reason: string;
      outcome?: 'clear' | 'clear_with_conditions' | 'waiver_required' | 'decline';
    };

    if (!Array.isArray(hitIds) || hitIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one conflict hit to disposition.' });
    }
    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Every conflict disposition requires a documented reason.' });
    }

    // Enforce Bulk Disposition ONLY within a single suggestedGroup
    if (hitIds.length > 1) {
      const selectedHits = target.conflictRun.hits.filter((h) => hitIds.includes(h.id));
      const groups = new Set(selectedHits.map((h) => h.suggestedGroup));
      if (groups.size > 1) {
        return res.status(400).json({
          error: `Bulk Disposition blocked: Selected hits span multiple suggested groups (${Array.from(groups).join(', ')}). Filter and bulk-disposition one group at a time.`,
        });
      }
    }

    const now = new Date().toISOString();
    for (const hit of target.conflictRun.hits) {
      if (hitIds.includes(hit.id)) {
        hit.disposition = disposition;
        hit.dispositionReason = reason;
        hit.issueClassification = issueClassification;
        hit.reviewedBy = user.id;
        hit.reviewedByName = user.name;
        hit.reviewedAt = now;

        await recordAudit(req, user, {
          action: hitIds.length > 1 ? 'CONFLICT_HIT_BULK_DISPOSITIONED' : 'CONFLICT_HIT_DISPOSITIONED',
          objectType: 'ConflictHit',
          objectId: `${target.referenceNumber}/${hit.id}`,
          afterValue: `${disposition}${issueClassification ? ` (${issueClassification})` : ''} [Group: ${hit.suggestedGroup}]`,
          reason,
        });
      }
    }

    const allDispositioned = target.conflictRun.hits.every((h) => h.disposition !== 'pending');
    const unresolvedQueries = target.conflictRun.lawyerQueries.some((q) => q.status === 'awaiting_reply');

    if (allDispositioned && !unresolvedQueries && outcome) {
      target.conflictRun.outcome = outcome;
      target.conflictRun.clearanceReportId = `CLR-${target.referenceNumber.slice(-4)}-${Date.now().toString().slice(-3)}`;
      updateGateStatus(
        target,
        'G2',
        outcome === 'decline' ? 'blocked' : 'passed',
        user.name,
        `All hits dispositioned (${outcome}); Clearance ${target.conflictRun.clearanceReportId}`
      );
    } else if (disposition === 'issue_confirmed' || disposition === 'waiver_required') {
      target.conflictRun.counselEscalated = true;
      target.conflictRun.escalationLevel = target.conflictRun.escalationLevel === 'gc_committee' ? 'gc_committee' : 'conflicts_counsel';
    }

    target.updatedAt = now;
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/query', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    if (req.body.queryId) {
      const q = target.conflictRun.lawyerQueries.find((x) => x.id === req.body.queryId);
      if (!q) return res.status(404).json({ error: 'Query not found' });
      if (!req.body.reply?.trim()) {
        return res.status(400).json({ error: 'Reply text is required — no reply never counts as clearance.' });
      }
      q.status = 'replied';
      q.reply = req.body.reply.trim();
      q.repliedAt = new Date().toISOString();
      await recordAudit(req, user, {
        action: 'CONFLICT_LAWYER_QUERY_REPLIED',
        objectType: 'LawyerQuery',
        objectId: `${target.referenceNumber}/${q.id}`,
        afterValue: q.reply,
      });
    } else {
      if (!req.body.question?.trim()) {
        return res.status(400).json({ error: 'Question text is required.' });
      }
      const targetLawyer = state.personas.find((u) => u.id === req.body.targetUserId) ?? state.personas[2];
      const slaHours = Math.max(4, Number(req.body.slaHours ?? 24));
      const sentAt = new Date().toISOString();
      const dueAt = new Date(Date.now() + slaHours * 3600 * 1000).toISOString();
      target.conflictRun.lawyerQueries.push({
        id: `lq-${crypto.randomUUID().slice(0, 6)}`,
        requestId: target.id,
        targetUserId: targetLawyer.id,
        targetUserName: targetLawyer.name,
        question: req.body.question.trim(),
        sentAt,
        slaHours,
        dueAt,
        status: 'awaiting_reply',
      });
      // Enforce rule: open lawyer query keeps G2 from being marked passed
      const g2 = target.gates.find((g) => g.gate === 'G2');
      if (g2 && g2.status === 'passed') {
        updateGateStatus(target, 'G2', 'in_progress', user.name, 'Awaiting lawyer circular reply (no reply never counts as clearance)');
      }
      await recordAudit(req, user, {
        action: 'CONFLICT_LAWYER_QUERY_SENT',
        objectType: 'LawyerQuery',
        objectId: target.referenceNumber,
        afterValue: `To ${targetLawyer.name} (SLA ${slaHours}h): ${req.body.question.trim()}`,
      });
    }

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/escalate', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const { level, reason } = req.body as {
      level: 'conflicts_counsel' | 'gc_committee';
      reason: string;
    };
    if (!reason?.trim() || !['conflicts_counsel', 'gc_committee'].includes(level)) {
      return res.status(400).json({ error: 'Escalation requires target level (conflicts_counsel or gc_committee) and reason.' });
    }
    target.conflictRun.counselEscalated = true;
    target.conflictRun.escalationLevel = level;
    target.conflictRun.escalatedBy = user.name;
    target.conflictRun.escalatedAt = new Date().toISOString();
    target.conflictRun.escalationReason = reason.trim();
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'CONFLICTS_ESCALATED',
      objectType: 'ConflictSearchRun',
      objectId: target.referenceNumber,
      afterValue: `Escalated to ${level === 'gc_committee' ? 'GC / Management Committee' : 'Conflicts Counsel'}`,
      reason: reason.trim(),
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/outcome', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (!userHasAnyRole(user, ['conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Conflicts/Compliance/GC may record the formal conflicts outcome.' });
    }
    const { outcome, reason } = req.body as {
      outcome: 'clear' | 'clear_with_conditions' | 'waiver_required' | 'decline';
      reason?: string;
    };
    const pendingHits = target.conflictRun.hits.filter((h) => h.disposition === 'pending').length;
    const awaitingQueries = target.conflictRun.lawyerQueries.filter((q) => q.status === 'awaiting_reply').length;
    if (outcome !== 'decline' && pendingHits > 0) {
      return res.status(400).json({ error: `Cannot finalize outcome: ${pendingHits} hit(s) remain pending disposition.` });
    }
    if (outcome === 'clear' && awaitingQueries > 0) {
      return res.status(400).json({ error: `Rule enforced: "No reply never counts as clearance." ${awaitingQueries} lawyer query/queries awaiting reply.` });
    }
    target.conflictRun.outcome = outcome;
    target.conflictRun.clearanceReportId = `CLR-${target.referenceNumber.slice(-4)}-${Date.now().toString().slice(-3)}`;
    if (outcome === 'decline') {
      target.sideState = 'Rejected';
      target.sideStateReason = reason?.trim() || 'Declined due to unwaivable conflict.';
      updateGateStatus(target, 'G2', 'blocked', user.name, `Declined: ${target.sideStateReason}`);
    } else {
      updateGateStatus(target, 'G2', 'passed', user.name, `Outcome: ${outcome.replace(/_/g, ' ')} (${target.conflictRun.clearanceReportId})`);
    }
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'CONFLICTS_OUTCOME_RECORDED',
      objectType: 'ConflictSearchRun',
      objectId: target.referenceNumber,
      afterValue: `${outcome.toUpperCase()} (${target.conflictRun.clearanceReportId})`,
      reason: reason?.trim() || 'Formal G2 conflicts outcome recorded',
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/waiver', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'approve_waivers', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. Your role or user override does not allow recording conflict waivers.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (!req.body.title?.trim()) {
      return res.status(400).json({ error: 'Waiver / consent title is required.' });
    }

    const w = {
      id: `wv-${crypto.randomUUID().slice(0, 6)}`,
      kind: (req.body.kind ?? 'waiver') as 'waiver' | 'consent_letter' | 'condition',
      title: String(req.body.title).trim(),
      consentingParty: req.body.consentingParty ? String(req.body.consentingParty).trim() : undefined,
      wording: req.body.wording ? String(req.body.wording).trim() : undefined,
      scope: String(req.body.scope || 'Specific non-contentious scope').trim(),
      issueDate: req.body.issueDate || new Date().toISOString().slice(0, 10),
      ownerId: user.id,
      ownerName: user.name,
      dueDate: req.body.dueDate || new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10),
      expiryDate: req.body.expiryDate || undefined,
      status: (req.body.status ?? 'pending') as 'pending' | 'satisfied' | 'overdue' | 'declined',
      consequenceIfMissed: String(req.body.consequenceIfMissed || 'Block G7 opening & billing'),
    };
    target.conflictRun.waiversAndConditions.push(w);
    target.updatedAt = new Date().toISOString();
    await saveConflictWaiverDb(user, target.id, w).catch(() => {});
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'WAIVER_OR_CONDITION_RECORDED',
      objectType: 'WaiverOrCondition',
      objectId: `${target.referenceNumber}/${w.id}`,
      afterValue: `${w.kind}: ${w.title} (${w.status})`,
      reason: w.scope,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/conflicts/waiver/:waiverId/upload-signed', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.conflictRun) return res.status(404).json({ error: 'Conflict run not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const w = target.conflictRun.waiversAndConditions.find((x) => x.id === req.params.waiverId);
    if (!w) return res.status(404).json({ error: 'Waiver or consent record not found' });

    const rawName = String(req.body?.fileName ?? 'signed-waiver.pdf');
    const safeBase = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'signed-waiver.pdf';
    const ext = path.extname(safeBase).toLowerCase();
    if (!['.pdf', '.docx', '.doc', '.png', '.jpg', '.jpeg', '.txt'].includes(ext)) {
      return res.status(400).json({ error: 'Allowed signed waiver formats: PDF, DOCX, DOC, PNG, JPG, TXT.' });
    }

    const privateDir = path.join(resolvePrivateStorageRoot(), 'waivers');
    fs.mkdirSync(privateDir, { recursive: true });
    const storedName = `${target.id}-${w.id}-${Date.now()}-${safeBase}`;
    const fullPath = path.resolve(privateDir, storedName);
    if (!fullPath.startsWith(privateDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid upload file path.' });
    }
    const contentBuf = req.body?.contentBase64
      ? Buffer.from(String(req.body.contentBase64).slice(0, 1_500_000), 'base64')
      : Buffer.from(`Signed consent reference recorded by ${user.name} at ${new Date().toISOString()} for ${w.title}\n`, 'utf8');
    writeEncryptedBufferFileAtomic(fullPath, contentBuf);

    w.signedFileName = safeBase;
    w.signedCopyRef = safeBase;
    w.signedStoragePath = `private://waivers/${storedName}`;
    w.signedUploadedBy = user.name;
    w.signedUploadedAt = new Date().toISOString();
    w.status = 'satisfied';
    target.updatedAt = new Date().toISOString();

    await saveConflictWaiverDb(user, target.id, w).catch(() => {});
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'WAIVER_SIGNED_UPLOADED',
      objectType: 'WaiverOrCondition',
      objectId: `${target.referenceNumber}/${w.id}`,
      afterValue: `Satisfied via private upload: ${safeBase}`,
      reason: `Consenting party: ${w.consentingParty ?? 'On file'}`,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.get('/api/requests/:id/conflicts/clearance-report', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const html = buildWallFilteredClearanceReportHtml({
      request: target,
      viewer: user,
      ethicalWalls: state.ethicalWalls,
      breakGlassRequests: state.breakGlassRequests,
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="clearance-report-${target.referenceNumber.replace(/[^a-zA-Z0-9_-]/g, '')}.html"`
      );
    }
    res.send(html);
  });

  app.post('/api/requests/:id/kyc/screen', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (
      !userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel']) &&
      !canUserAccessMlroStore(user, state.delegations, state.personas)
    ) {
      return res.status(403).json({ error: 'Only KYC Analyst, Compliance/MLRO, or General Counsel may run Bridger screening.' });
    }

    const kyc = target.kycRecords[0];
    if (!kyc) return res.status(400).json({ error: 'No KYC record attached' });
    if (kyc.screeningCompletedAndLocked) {
      return res.status(409).json({
        error: `Screening has already been completed and finalized by ${kyc.screeningLockedBy || kyc.screeningDecisionBy || 'the Compliance team'} (${kyc.lastScreeningMode ? kyc.lastScreeningMode.replace(/_/g, ' ') : 'saved source'}${kyc.screeningDecisionLabel ? ` · ${kyc.screeningDecisionLabel}` : ''}). Re-screening is locked to preserve the Compliance decision.`,
      });
    }

    // Screen client, UBOs, directors, linked related/joint/adverse parties, and party relationships via shared collector
    const subjects = collectRequestKycSubjects(
      target,
      state.parties,
      state.partyRelationships
    ).map((s) => ({
      partyId: s.partyId,
      name: s.name,
      role: s.role,
    }));

    const rawMode = String(req.body?.screeningMode ?? '').trim();
    const effectiveMode: 'hybrid' | 'bridger_only' | 'local_lists_only' =
      rawMode === 'bridger_only' || rawMode === 'local_lists_only' || rawMode === 'hybrid'
        ? rawMode
        : state.complianceSettings.screeningMode ?? 'hybrid';

    const includeAdverseMedia =
      target.riskAssessment?.effectiveBand === 'High' ||
      kyc.inAmlScope ||
      req.body?.includeAdverseMedia === true;

    const corrId = `corr-scr-${crypto.randomUUID().slice(0, 8)}`;
    const listsCheckedSet = new Set<string>();
    const combinedMatches: Array<{
      id: string;
      subjectPartyId: string;
      subjectName: string;
      listSource: 'UAE Local Terrorist List' | 'UN Consolidated List' | 'OFAC SDN List' | 'PEP Watchlist' | 'Adverse Media';
      matchedName: string;
      confidence: number;
      suggestedDisposition: 'false_positive' | 'true_match' | 'unresolved';
      evidenceSummary: string;
      aiRelevanceSummary?: string;
      disposition: 'unresolved';
      details?: import('./src/types/domain.ts').ScreeningHitDetails;
    }> = [];

    // 1. Bridger Insight XG Screening (Live SOAP 1.1 API 12.1 when configured; fail-closed on outage/missing prod config)
    if (effectiveMode === 'hybrid' || effectiveMode === 'bridger_only') {
      const soapStatus = getBridgerSoapConfigStatus(state.bridgerEnvironment);
      const useLiveBridgerSoap =
        state.vendorStatus.bridgerAvailable && soapStatus.screeningConfigured;

      if (useLiveBridgerSoap) {
        const soapEntities: BridgerSearchEntityInput[] = subjects.map((s, idx) => {
          const matchedParty = state.parties.find((p) => p.id === s.partyId);
          const isIndividual =
            s.role === 'ubo' ||
            s.role === 'director' ||
            matchedParty?.partyType === 'individual';
          return {
            partyId: s.partyId,
            recordId: idx + 1,
            name: s.name,
            entityType: isIndividual ? 'Individual' : 'Business',
            role: s.role,
            country: matchedParty?.country,
          };
        });

        const effectiveWriteDb =
          typeof req.body?.writeResultsToDatabase === 'boolean'
            ? req.body.writeResultsToDatabase
            : getCachedIntegrationSettings().bridgerWriteResultsDefault;
        const savedOverride = getCachedBridgerSearchOverride(state.bridgerEnvironment);

        const soapRes = await screenEntitiesViaBridgerSoap({
          entities: soapEntities,
          correlationId: corrId,
          clientReference: target.referenceNumber,
          writeResultsToDatabase: effectiveWriteDb,
          environment: state.bridgerEnvironment,
          searchNameOverride: savedOverride || undefined,
        });

        await recordBridgerScreeningRun({
          correlationId: corrId,
          environment: state.bridgerEnvironment,
          operation: 'ISearch/Search (Intake KYC)',
          requestId: target.id,
          searchName: soapRes.searchNameUsed,
          writeResultsToDb: soapRes.writeResultsToDatabase,
          recordsProcessed: soapRes.recordsProcessed,
          matchCount: soapRes.matches.length,
          resultIds: soapRes.recordStatuses.map((rs) => rs.resultId || '').filter(Boolean),
          runIds: soapRes.recordStatuses.map((rs) => rs.runId || '').filter(Boolean),
          rateLimitLimit: soapRes.rateLimit?.limit ?? null,
          rateLimitRemaining: soapRes.rateLimit?.remaining ?? null,
          rateLimitReset: soapRes.rateLimit?.reset ?? null,
          ok: soapRes.ok,
          errorCode: soapRes.errorCode,
          createdBy: user.name,
        });

        enqueueIntegrationJob(state.integrationJobs, {
          system: 'Bridger Insight XG',
          operation: `SOAP 12.1 ISearch (${soapEntities.length} entities) [${effectiveMode}]`,
          requestRef: target.referenceNumber,
          idempotencyKey: `idem-bridger-soap-${target.id}-${Date.now()}`,
          vendorAvailable: soapRes.ok,
          bridgerEnv: state.bridgerEnvironment,
        });

        if (!soapRes.ok) {
          target.sideState = 'On hold';
          target.sideStateReason =
            soapRes.error ?? 'Bridger Insight XG SOAP 12.1 unavailable — request placed On Hold (fail-closed policy).';
          updateGateStatus(target, 'G3', 'blocked', user.name, `Bridger SOAP hold (${soapRes.errorCode || 'error'})`);
          target.updatedAt = new Date().toISOString();
          await recordAudit(req, user, {
            action: 'BRIDGER_SCREENING_FAILED',
            objectType: 'KycCddRecord',
            objectId: target.referenceNumber,
            afterValue: `code=${soapRes.errorCode || 'error'} | fail-closed hold applied`,
            correlationId: corrId,
          });
          await saveRequestDb(user, target).catch(() => {});
          return res.status(503).json({ error: target.sideStateReason, failClosedHold: true, errorCode: soapRes.errorCode });
        }

        listsCheckedSet.add('Bridger Insight XG 12.1 (Live SOAP)');
        for (const m of soapRes.matches) {
          combinedMatches.push({
            id: `scr-${crypto.randomUUID().slice(0, 6)}`,
            subjectPartyId: m.subjectPartyId,
            subjectName: m.subjectName,
            listSource: m.listSource,
            matchedName: m.matchedName,
            confidence: m.matchScore,
            suggestedDisposition: m.suggestedDisposition,
            evidenceSummary: m.evidenceSummary,
            disposition: 'unresolved' as const,
            details: {
              resultId: m.resultId,
              runId: m.runId,
              recordId: m.recordId,
              entityUniqueId: m.entityUniqueId,
              listName: m.listName,
              listPublishedDate: m.listPublishedDate,
              entityType: m.entityType,
              bestNameScore: m.bestNameScore,
              autoFalsePositive: m.autoFalsePositive,
              categories: m.categories,
              reasonListed: m.reasonListed,
              country: m.country,
              identifiers: m.identifiers,
              aliases: m.aliases,
              addresses: m.addresses,
              datesOfBirth: m.datesOfBirth,
              sanctionsPrograms: m.sanctionsPrograms,
              pepPositions: m.pepPositions,
              adverseMediaItems: m.adverseMediaItems,
              enforcementItems: m.enforcementItems,
              comments: m.comments,
              additionalFields: m.additionalFields,
              dossier: m.dossier,
            },
          });
        }
      } else if (state.bridgerEnvironment === 'production' && state.vendorStatus.bridgerAvailable && !soapStatus.screeningConfigured) {
        // Production fail-closed: do not silently fall back to synthetic data if required SOAP env vars are missing
        const msg = `Bridger Production SOAP 12.1 missing required configuration: ${soapStatus.missingForScreening.join(', ')}. Request placed On Hold (fail-closed).`;
        target.sideState = 'On hold';
        target.sideStateReason = msg;
        updateGateStatus(target, 'G3', 'blocked', user.name, 'Bridger PROD config missing (fail-closed)');
        target.updatedAt = new Date().toISOString();
        await saveRequestDb(user, target).catch(() => {});
        return res.status(503).json({ error: msg, failClosedHold: true, missingConfig: soapStatus.missingForScreening });
      } else {
        const adapterRes = executeBridgerScreeningAdapter({
          subjects,
          vendorAvailable: state.vendorStatus.bridgerAvailable,
          includeAdverseMedia,
          correlationId: corrId,
        });

        enqueueIntegrationJob(state.integrationJobs, {
          system: 'Bridger Insight XG',
          operation: `Screen(${adapterRes.listsChecked.join(', ')}) [${effectiveMode}]`,
          requestRef: target.referenceNumber,
          idempotencyKey: `idem-bridger-${target.id}-${Date.now()}`,
          vendorAvailable: state.vendorStatus.bridgerAvailable,
          bridgerEnv: state.bridgerEnvironment,
        });

        if (!adapterRes.ok) {
          target.sideState = 'On hold';
          target.sideStateReason = adapterRes.error ?? 'Bridger Insight XG unavailable — request placed On Hold (fail-closed policy).';
          updateGateStatus(target, 'G3', 'blocked', user.name, 'Bridger outage hold (fail-closed)');
          target.updatedAt = new Date().toISOString();
          await saveRequestDb(user, target).catch(() => {});
          return res.status(503).json({ error: target.sideStateReason, failClosedHold: true });
        }

        for (const l of adapterRes.listsChecked) listsCheckedSet.add(l);
        for (const m of adapterRes.matches) {
          combinedMatches.push({
            id: `scr-${crypto.randomUUID().slice(0, 6)}`,
            subjectPartyId: subjects[0]?.partyId ?? kyc.clientPartyId,
            subjectName: m.matchedName.split(' (')[0] || kyc.clientName,
            listSource: m.listSource,
            matchedName: m.matchedName,
            confidence: m.confidence,
            suggestedDisposition: m.suggestedDisposition,
            evidenceSummary: m.evidenceSummary,
            aiRelevanceSummary: m.aiRelevanceSummary,
            disposition: 'unresolved' as const,
          });
        }
      }
    }

    // 2. Nightly-synced Local Sanctions Lists (UN Consolidated XML + UAE Local EOCN + OFAC SDN)
    if (effectiveMode === 'hybrid' || effectiveMode === 'local_lists_only') {
      const overview = await getSanctionsOverview(state.complianceSettings);
      const includeOfac = state.complianceSettings.includeOfacInLocal !== false;
      const activeSources = overview.sources.filter(
        (s) => s.activeCount > 0 && (s.source !== 'ofac_sdn' || includeOfac)
      );
      const totalSynced = activeSources.reduce((sum, s) => sum + s.activeCount, 0);
      if (effectiveMode === 'local_lists_only' && totalSynced === 0) {
        target.sideState = 'On hold';
        target.sideStateReason =
          'Local sanctions lists are empty. Sync UN Consolidated XML, UAE EOCN, or OFAC SDN before using Local Lists Only screening (fail-closed).';
        updateGateStatus(target, 'G3', 'blocked', user.name, 'Local sanctions DB empty (fail-closed)');
        target.updatedAt = new Date().toISOString();
        await saveRequestDb(user, target).catch(() => {});
        return res.status(503).json({ error: target.sideStateReason, failClosedHold: true });
      }

      const threshold = state.complianceSettings.sanctionsMatchThreshold ?? 82;
      const ofacThreshold = state.complianceSettings.ofacMatchThreshold ?? 88;
      const allowedSourceKeys = activeSources.map((s) => s.source);
      for (const s of activeSources) {
        listsCheckedSet.add(
          s.source === 'uae_local'
            ? 'UAE Local Terrorist List (Local DB)'
            : s.source === 'ofac_sdn'
              ? 'OFAC SDN List (Local DB)'
              : 'UN Consolidated List (Local DB)'
        );
      }

      const seenLocalHitKeys = new Set<string>();
      for (const subj of subjects) {
        const localHits = await searchSanctionsEntries({
          query: subj.name,
          sources: allowedSourceKeys,
          threshold,
          ofacThreshold,
          limit: 5,
        });
        for (const h of localHits) {
          const dedupeKey = `${subj.partyId}:${h.entryId}`;
          if (seenLocalHitKeys.has(dedupeKey)) continue;
          seenLocalHitKeys.add(dedupeKey);
          const listLabel: 'UAE Local Terrorist List' | 'UN Consolidated List' | 'OFAC SDN List' =
            h.source === 'uae_local'
              ? 'UAE Local Terrorist List'
              : h.source === 'ofac_sdn'
                ? 'OFAC SDN List'
                : 'UN Consolidated List';
          const addressPart = h.addresses && h.addresses.length > 0 ? ` Address: ${h.addresses[0]}.` : '';
          combinedMatches.push({
            id: `scr-${crypto.randomUUID().slice(0, 6)}`,
            subjectPartyId: subj.partyId,
            subjectName: subj.name,
            listSource: listLabel,
            matchedName: `${h.primaryNameEn}${h.primaryNameAr ? ` / ${h.primaryNameAr}` : ''} (Ref: ${h.referenceNumber || h.externalId})`,
            confidence: h.score,
            suggestedDisposition: h.score >= 92 ? 'true_match' : 'unresolved',
            evidenceSummary: `Synced Local DB Match — ${h.matchReason}. Alias: "${h.matchedAlias}".${h.nationality ? ` Nationality: ${h.nationality}.` : ''}${h.listedOn ? ` Listed: ${h.listedOn}.` : ''}${addressPart}`,
            disposition: 'unresolved' as const,
            details: {
              entityUniqueId: h.externalId,
              listName: h.sourceLabel,
              listType: h.listType,
              listedOn: h.listedOn,
              referenceNumber: h.referenceNumber,
              entityType: h.entityType,
              primaryNameAr: h.primaryNameAr,
              matchedAlias: h.matchedAlias,
              nationality: h.nationality,
              dobOrIncorporation: h.dobOrIncorporation,
              identifiers: h.idNumbers,
              addresses: h.addresses,
              matchReason: h.matchReason,
            },
          });
        }
      }
    }

    const screenedAt = new Date().toISOString();
    const listsChecked = [...listsCheckedSet];
    kyc.screeningMatches = combinedMatches;
    kyc.lastScreenedAt = screenedAt;
    kyc.lastScreenedBy = user.name;
    kyc.lastScreeningMode = effectiveMode;
    kyc.lastScreeningEnvironment = state.bridgerEnvironment;
    kyc.lastScreeningListsChecked = listsChecked;
    kyc.lastScreeningSubjectsCount = subjects.length;
    kyc.lastScreeningHitCount = combinedMatches.length;
    kyc.lastScreeningCorrelationId = corrId;
    target.lastScreenedAt = screenedAt;

    if (combinedMatches.length === 0) {
      kyc.screeningDecision = 'clear';
      kyc.screeningDecisionLabel = 'No Matches Found — Screened Clear';
      kyc.screeningDecisionAt = screenedAt;
      kyc.screeningDecisionBy = user.name;
      kyc.screeningDecisionByRole = user.roleLabel;
      kyc.screeningDecisionReason = `Completed via ${effectiveMode.replace(/_/g, ' ')} across ${subjects.length} subject(s) with zero candidate matches.`;
      kyc.screeningCompletedAndLocked = true;
      kyc.screeningLockedAt = screenedAt;
      kyc.screeningLockedBy = user.name;
      if (kyc.cddStatus === 'verified') {
        updateGateStatus(target, 'G3', 'passed', user.name, `Screening clear (${effectiveMode}) + CDD verified`);
      }
    } else {
      kyc.screeningDecision = undefined;
      kyc.screeningDecisionLabel = undefined;
      kyc.screeningDecisionAt = undefined;
      kyc.screeningDecisionBy = undefined;
      kyc.screeningDecisionByRole = undefined;
      kyc.screeningDecisionReason = undefined;
      kyc.screeningCompletedAndLocked = false;
      kyc.screeningLockedAt = undefined;
      kyc.screeningLockedBy = undefined;
    }

    await recordAudit(req, user, {
      action: 'BRIDGER_SCREENING_EXECUTED',
      objectType: 'KycCddRecord',
      objectId: target.referenceNumber,
      afterValue: `mode=${effectiveMode} | ${combinedMatches.length} hit(s) across ${subjects.length} subjects [${listsChecked.join(', ')}]${combinedMatches.length === 0 ? ' | LOCKED=CLEAR' : ''}`,
    });

    target.updatedAt = screenedAt;
    await saveRequestDb(user, target).catch(() => {});
    saveLocalRequestsSnapshot(state.requests);
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/kyc/disposition', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (
      !userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'general_counsel']) &&
      !canUserAccessMlroStore(user, state.delegations, state.personas)
    ) {
      return res.status(403).json({ error: 'Only KYC Analyst, Compliance/MLRO, or General Counsel may disposition screening hits.' });
    }

    const { matchId, disposition, reason } = req.body;
    const kyc = target.kycRecords.find((k) => k.screeningMatches.some((m) => m.id === matchId));
    const match = kyc?.screeningMatches.find((m) => m.id === matchId);
    if (!kyc || !match) return res.status(404).json({ error: 'Screening match not found' });

    // Four-Eyes enforcement on screening match disposition
    if (
      state.complianceSettings.fourEyesReviewEnabled &&
      kyc.lastScreenedBy &&
      kyc.lastScreenedBy === user.name &&
      !canUserAccessMlroStore(user, state.delegations, state.personas)
    ) {
      return res.status(403).json({
        error: `Four-Eyes Review Active: ${user.name} ran this Bridger screening and cannot self-disposition its hits. A second KYC/Compliance officer must review.`,
      });
    }

    match.disposition = disposition;
    match.dispositionReason = reason;
    match.reviewedBy = user.name;
    match.reviewedAt = new Date().toISOString();

    const isSanctionsList =
      match.listSource === 'UAE Local Terrorist List' || match.listSource === 'UN Consolidated List';

    if (disposition === 'true_match' && isSanctionsList) {
      // Automatically place request On Hold without revealing STR/MLRO details to standard users
      target.sideState = 'On hold';
      target.sideStateReason = 'Awaiting Compliance Review — Progress Blocked';
      target.legalHold = true;
      updateGateStatus(target, 'G3', 'blocked', user.name, 'Sanctions match routed to MLRO');

      // Create private MLRO case if none exists and persist to isolated PG store
      if (!state.mlroCases.some((c) => c.linkedRequestId === target.id)) {
        const mc = {
          id: `mlro-${String(state.mlroCases.length + 1).padStart(3, '0')}`,
          linkedRequestId: target.id,
          linkedRequestRef: target.referenceNumber,
          subjectPartyName: `${match.subjectName} (${kyc.clientName})`,
          triggerType: 'confirmed_sanctions_match' as const,
          status: 'freezing_measures_active' as const,
          legalProfessionalSecrecyAssessment: '',
          goAmlDraftSummary: `Triggered by ${match.listSource} true match (${match.matchedName}).`,
          freezingOrderNotes: 'Onboarding blocked; business override prohibited.',
          assignedMlroId: 'usr-mlro-01',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        state.mlroCases.unshift(mc);
        const pool = getActiveDbPool();
        if (pool) await upsertMlroCaseDb(pool, mc).catch(() => {});
      }
      kyc.tippingOffNeutralStatus = true;
      const lockedAt = new Date().toISOString();
      kyc.screeningDecision = 'escalated_mlro';
      kyc.screeningDecisionLabel = 'Action Completed — Under Compliance Review';
      kyc.screeningDecisionAt = lockedAt;
      kyc.screeningDecisionBy = user.name;
      kyc.screeningDecisionByRole = user.roleLabel;
      kyc.screeningDecisionReason = 'Escalated for restricted Compliance review.';
      kyc.screeningCompletedAndLocked = true;
      kyc.screeningLockedAt = lockedAt;
      kyc.screeningLockedBy = user.name;

      await recordAudit(req, user, {
        action: 'SANCTIONS_TRUE_MATCH_MLRO_REFERRAL',
        objectType: 'MlroRestrictedCase',
        objectId: target.referenceNumber,
        afterValue: 'Escalated to MLRO restricted store | LOCKED',
        reason,
        restrictedStore: true,
      });
    } else {
      await recordAudit(req, user, {
        action: 'SCREENING_MATCH_DISPOSITIONED',
        objectType: 'ScreeningMatch',
        objectId: `${target.referenceNumber}/${match.id}`,
        afterValue: disposition,
        reason,
      });
    }

    // Re-evaluate risk assessment
    const model = state.riskModels.find((m) => m.version === target.pinnedVersions.riskModelVersion) ?? getPublishedRiskModel();
    target.riskAssessment = evaluateRiskAssessment({
      request: target,
      parties: state.parties,
      model,
      rules: state.processRules,
      existingAssessment: target.riskAssessment,
    });

    const allMatchesDispositioned =
      kyc.screeningMatches.length > 0 &&
      kyc.screeningMatches.every((m) => m.disposition !== 'unresolved');
    if (allMatchesDispositioned && !kyc.screeningCompletedAndLocked) {
      const hasTrueMatch = kyc.screeningMatches.some((m) => m.disposition === 'true_match');
      const lockedAt = new Date().toISOString();
      kyc.screeningDecision = hasTrueMatch ? 'true_match_non_sanctions' : 'false_positive_resolved';
      kyc.screeningDecisionLabel = hasTrueMatch
        ? 'All Hits Reviewed — Non-Sanctions True Match Recorded'
        : 'All Hits Reviewed — Cleared as False Positive';
      kyc.screeningDecisionAt = lockedAt;
      kyc.screeningDecisionBy = user.name;
      kyc.screeningDecisionByRole = user.roleLabel;
      kyc.screeningDecisionReason = typeof reason === 'string' && reason.trim() ? reason.trim() : undefined;
      kyc.screeningCompletedAndLocked = true;
      kyc.screeningLockedAt = lockedAt;
      kyc.screeningLockedBy = user.name;
    }

    const allResolvedClear = target.kycRecords.every((k) =>
      k.screeningMatches.every((m) => m.disposition === 'false_positive' || (m.disposition === 'true_match' && m.listSource !== 'UAE Local Terrorist List' && m.listSource !== 'UN Consolidated List'))
    );
    if (allResolvedClear && kyc.cddStatus === 'verified') {
      updateGateStatus(target, 'G3', 'passed', user.name, 'All screening matches resolved & CDD verified');
    }

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    saveLocalRequestsSnapshot(state.requests);
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/kyc/update', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot modify KYC records.' });
    }

    const kyc = target.kycRecords[0];
    if (!kyc) return res.status(400).json({ error: 'No KYC record' });

    if (
      state.complianceSettings.fourEyesReviewEnabled &&
      req.body.cddStatus === 'verified' &&
      kyc.lastScreenedAt &&
      target.kycRecords[0].screeningMatches.some((m) => m.reviewedBy === user.name)
    ) {
      return res.status(403).json({
        error: `Four-Eyes Review Active: ${user.name} performed screening review on this KYC record; a second Compliance/KYC officer must verify completion.`,
      });
    }

    Object.assign(kyc, {
      ...(req.body.cddStatus !== undefined ? { cddStatus: req.body.cddStatus } : {}),
      ...(req.body.uboVerified !== undefined ? { uboVerified: req.body.uboVerified } : {}),
      ...(req.body.seniorOfficialFallbackUsed !== undefined ? { seniorOfficialFallbackUsed: req.body.seniorOfficialFallbackUsed } : {}),
      ...(req.body.sofVerified !== undefined ? { sofVerified: req.body.sofVerified } : {}),
      ...(req.body.eddCompleted !== undefined ? { eddCompleted: req.body.eddCompleted } : {}),
      ...(req.body.eddNotes !== undefined ? { eddNotes: req.body.eddNotes } : {}),
      ...(req.body.externalPortalStatus !== undefined ? { externalPortalStatus: req.body.externalPortalStatus } : {}),
      ...(req.body.sourceOfFunds !== undefined ? { sourceOfFunds: req.body.sourceOfFunds } : {}),
      ...(req.body.sourceOfWealth !== undefined ? { sourceOfWealth: req.body.sourceOfWealth } : {}),
      ...(req.body.inAmlScope !== undefined ? { inAmlScope: Boolean(req.body.inAmlScope) } : {}),
      ...(req.body.amlScopeRationale !== undefined ? { amlScopeRationale: String(req.body.amlScopeRationale) } : {}),
      ...(req.body.documentExpiryDate !== undefined ? { documentExpiryDate: String(req.body.documentExpiryDate) } : {}),
      ...(req.body.jointRetainerConsentSigned !== undefined ? { jointRetainerConsentSigned: req.body.jointRetainerConsentSigned } : {}),
    });

    // Automated renewal alert if document expired or expiring within 30 days
    if (kyc.documentExpiryDate) {
      const daysToExpiry = (new Date(kyc.documentExpiryDate).getTime() - Date.now()) / (1000 * 3600 * 24);
      if (daysToExpiry <= 30 && !state.monitoringAlerts.some((a) => a.requestId === target.id && a.alertType === 'document_expiring' && a.status === 'open')) {
        state.monitoringAlerts.unshift({
          id: `alt-exp-${crypto.randomUUID().slice(0, 6)}`,
          requestId: target.id,
          matterNumber: target.threeEMatterNumber,
          clientName: kyc.clientName,
          alertType: 'document_expiring',
          severity: daysToExpiry <= 0 ? 'high' : 'medium',
          description: `KYC identity/trade license document ${daysToExpiry <= 0 ? 'EXPIRED' : `expiring in ${Math.ceil(daysToExpiry)} days`} (${kyc.documentExpiryDate}). Renewal required.`,
          triggeredAt: new Date().toISOString(),
          dueDate: kyc.documentExpiryDate,
          status: 'open',
        });
      }
    }

    if (kyc.externalPortalStatus === 'awaiting_client' && !kyc.externalPortalToken) {
      kyc.externalPortalToken = `PORTAL-${target.referenceNumber.slice(-4)}-${Math.floor(1000 + Math.random() * 8999)}`;
      kyc.externalPortalExpiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    }

    const model = state.riskModels.find((m) => m.version === target.pinnedVersions.riskModelVersion) ?? getPublishedRiskModel();
    target.riskAssessment = evaluateRiskAssessment({
      request: target,
      parties: state.parties,
      model,
      rules: state.processRules,
      existingAssessment: target.riskAssessment,
    });

    const hasBlockingSanctions = kyc.screeningMatches.some(
      (m) =>
        (m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List') &&
        m.disposition !== 'false_positive'
    );
    const hasUnresolvedMatches = kyc.screeningMatches.some((m) => m.disposition === 'unresolved');

    if (kyc.cddStatus === 'verified' && kyc.uboVerified && !hasBlockingSanctions && !hasUnresolvedMatches) {
      updateGateStatus(target, 'G3', 'passed', user.name, 'Identity, UBO & screening verified');
    }

    await recordAudit(req, user, {
      action: 'KYC_CDD_UPDATED',
      objectType: 'KycCddRecord',
      objectId: target.referenceNumber,
      afterValue: `CDD: ${kyc.cddStatus} | UBO Verified: ${kyc.uboVerified} | Portal: ${kyc.externalPortalStatus}`,
    });

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/risk/override', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target || !target.riskAssessment) return res.status(404).json({ error: 'Risk assessment not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot override risk scores.' });
    }
    if (
      userHasRole(user, 'executive_assistant') &&
      !userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'conflicts_counsel', 'kyc_analyst'])
    ) {
      return res.status(403).json({ error: 'Governance guardrail: Executive Assistants cannot override risk scores.' });
    }

    const { action, requestedBand, reason } = req.body as {
      action: 'request_override' | 'approve_override' | 'reject_override';
      requestedBand?: RiskBand;
      reason?: string;
    };

    const hasConfirmedSanctions = target.kycRecords.some((k) =>
      k.screeningMatches.some(
        (m) =>
          (m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List') &&
          m.disposition === 'true_match'
      )
    );

    if (hasConfirmedSanctions) {
      return res.status(400).json({ error: 'Manual override cannot remove a confirmed sanctions block.' });
    }

    if (action === 'request_override') {
      if (!reason?.trim() || !requestedBand) {
        return res.status(400).json({ error: 'Override requires target risk band and documented reason.' });
      }
      target.riskAssessment.manualOverride = {
        requestedBand,
        reason,
        requestedBy: user.name,
        status: 'pending_second_approval',
      };
      await recordAudit(req, user, {
        action: 'RISK_OVERRIDE_REQUESTED',
        objectType: 'RiskAssessment',
        objectId: target.referenceNumber,
        afterValue: `Requested ${requestedBand} (pending 2nd approval)`,
        reason,
      });
    } else if (action === 'approve_override' && target.riskAssessment.manualOverride) {
      if (target.riskAssessment.manualOverride.requestedBy === user.name) {
        return res.status(403).json({ error: 'Second approval must be performed by a different Compliance/GC officer.' });
      }
      target.riskAssessment.manualOverride.status = 'approved';
      target.riskAssessment.manualOverride.approvedBy = user.name;
      target.riskAssessment.manualOverride.approvedAt = new Date().toISOString();
      const model = state.riskModels.find((m) => m.version === target.pinnedVersions.riskModelVersion) ?? getPublishedRiskModel();
      target.riskAssessment = evaluateRiskAssessment({
        request: target,
        parties: state.parties,
        model,
        rules: state.processRules,
        existingAssessment: target.riskAssessment,
      });
      await recordAudit(req, user, {
        action: 'RISK_OVERRIDE_APPROVED',
        objectType: 'RiskAssessment',
        objectId: target.referenceNumber,
        afterValue: `Effective band: ${target.riskAssessment.effectiveBand}`,
        reason: target.riskAssessment.manualOverride?.reason,
      });
    } else if (action === 'reject_override' && target.riskAssessment.manualOverride) {
      target.riskAssessment.manualOverride.status = 'rejected';
      target.riskAssessment.manualOverride.approvedBy = user.name;
      target.riskAssessment.manualOverride.approvedAt = new Date().toISOString();
      await recordAudit(req, user, {
        action: 'RISK_OVERRIDE_REJECTED',
        objectType: 'RiskAssessment',
        objectId: target.referenceNumber,
        afterValue: 'Override rejected',
        reason: reason || 'Rejected on second review',
      });
    }

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/approvals', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      await recordAudit(req, user, {
        action: 'SECURITY_WALL_APPROVAL_DENIED',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        reason: 'Attempted approval on walled/unauthorized request',
      });
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }

    const { decision, reason, isUrgentOpening } = req.body as {
      decision: 'approved' | 'conditionally_approved' | 'rejected';
      reason: string;
      isUrgentOpening?: boolean;
    };

    const sod = checkSegregationOfDuties(user, target, isUrgentOpening ? 'approve_urgent_opening' : 'approve_request');
    if (!sod.allowed) {
      await recordAudit(req, user, {
        action: 'SOD_APPROVAL_BLOCKED',
        objectType: 'ApprovalDecision',
        objectId: target.referenceNumber,
        reason: sod.reason,
      });
      return res.status(403).json({ error: sod.reason });
    }

    if (!reason?.trim()) {
      return res.status(400).json({ error: 'Approval decision requires a documented reason.' });
    }

    // Never conditionally approve an unresolved sanctions match or incomplete required CDD
    if (decision === 'conditionally_approved') {
      const unresolvedSanctions = target.kycRecords.reduce(
        (sum, k) => sum + k.screeningMatches.filter((m) => m.disposition === 'unresolved').length,
        0
      );
      const confirmedSanctions = target.kycRecords.reduce(
        (sum, k) =>
          sum +
          k.screeningMatches.filter((m) => m.disposition === 'true_match' && m.listSource.includes('List')).length,
        0
      );
      const incompleteRequiredCdd = target.kycRecords.filter((k) => k.inAmlScope && k.cddStatus !== 'verified').length;

      const condGateCheck = evaluateGateTransition({
        requestId: target.id,
        action: 'conditionally_approve_g5',
        gateStatuses: Object.fromEntries(target.gates.map((g) => [g.gate, g.status])),
        hasAdverseOrConfirmedNone: true,
        duplicateChecked: true,
        unresolvedSanctionsCount: unresolvedSanctions,
        confirmedSanctionsCount: confirmedSanctions,
        incompleteMandatoryCddCount: incompleteRequiredCdd,
        jointClientsMissingConsentCount: 0,
        engagementSignedOrUrgentApproved: false,
        isUrgentOpening: Boolean(isUrgentOpening),
        recheckAgeLimitDays: 30,
        openConditionsCount: 0,
        wallAcksMissingCount: 0,
      });
      if (!condGateCheck.allowed) {
        return res.status(400).json({ error: condGateCheck.reason });
      }

      const rawCond = req.body?.condition as {
        title?: string;
        ownerId?: string;
        dueDate?: string;
        evidenceRequired?: string;
        missedConsequence?: StructuredCondition['missedConsequence'];
      } | undefined;
      if (!rawCond || !rawCond.title?.trim() || !rawCond.ownerId || !rawCond.dueDate || !rawCond.evidenceRequired?.trim() || !rawCond.missedConsequence) {
        return res.status(400).json({
          error: 'Conditional approval requires a structured condition with title, owner, due date, evidence required, and missed consequence.',
        });
      }
      const ownerUser = state.personas.find((p) => p.id === rawCond.ownerId) ?? user;
      const cond: StructuredCondition = {
        id: `cond-${crypto.randomUUID().slice(0, 8)}`,
        title: rawCond.title.trim(),
        ownerId: ownerUser.id,
        ownerName: ownerUser.name,
        dueDate: rawCond.dueDate,
        evidenceRequired: rawCond.evidenceRequired.trim(),
        missedConsequence: rawCond.missedConsequence,
        status: 'open',
        createdAt: new Date().toISOString(),
      };
      target.structuredConditions = [...(target.structuredConditions ?? []), cond];
      await saveRequestConditionDb(user, target.id, cond).catch(() => {});
    }

    const urgentCap = state.complianceSettings.urgentOpeningHoursCap || 72;
    target.approvals.push({
      id: `app-${crypto.randomUUID().slice(0, 6)}`,
      roleRequired: user.role,
      approverId: user.id,
      approverName: user.name,
      decision,
      reason,
      decidedAt: new Date().toISOString(),
      isUrgentOpening,
      urgentExpiryAt: isUrgentOpening ? new Date(Date.now() + urgentCap * 3600 * 1000).toISOString() : undefined,
    });

    if (decision === 'rejected') {
      target.sideState = 'Rejected';
      target.sideStateReason = reason;
    } else {
      if (isUrgentOpening) {
        target.urgentOpening.requested = true;
        target.urgentOpening.approved = true;
        target.urgentOpening.approverId = user.id;
        target.urgentOpening.approverName = user.name;
        target.urgentOpening.expiresAt = new Date(Date.now() + urgentCap * 3600 * 1000).toISOString();
        target.urgentOpening.timeEntryCapped = true;
        target.urgentOpening.billingBlocked = true;
        target.urgentOpening.autoSuspended = false;
      }
      if (decision === 'conditionally_approved') {
        target.sideState = 'Conditionally approved';
        target.sideStateReason = reason;
      }
      updateGateStatus(target, 'G5', 'passed', user.name, `${decision} by ${user.name}`);
      target.state = 'Engagement letter';
      updateGateStatus(target, 'G6', 'in_progress', target.responsiblePartnerName);
    }

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: `MATTER_ACCEPTANCE_${decision.toUpperCase()}`,
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `${decision}${isUrgentOpening ? ` (Urgent Opening ${state.complianceSettings.urgentOpeningHoursCap}h cap)` : ''}`,
      reason,
    });

    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/engagement', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot modify engagement records.' });
    }

    const { action, outsideCounselGuidelines, feeArrangement, retainerAmountAed } = req.body ?? {};
    if (action === 'mark_signed') {
      target.engagement.status = 'signed';
      target.engagement.signedAt = new Date().toISOString();
      updateGateStatus(target, 'G6', 'passed', user.name, `Engagement letter signed (${target.engagement.templateName})`);
      target.state = 'Opening';
      updateGateStatus(target, 'G7', 'in_progress', 'Finance and IT');
    } else if (action === 'finance_validate_billing') {
      if (!userHasAnyRole(user, ['finance', 'general_counsel', 'compliance_mlro', 'it_admin'])) {
        return res.status(403).json({ error: 'Only Finance, General Counsel, Compliance/MLRO, or IT Admin can validate 3E billing rules.' });
      }
      target.engagement.threeEBillingRulesValidatedByFinance = true;
      target.engagement.financeValidatorName = user.name;
    } else {
      if (outsideCounselGuidelines !== undefined) target.engagement.outsideCounselGuidelines = outsideCounselGuidelines;
      if (feeArrangement !== undefined) target.engagement.feeArrangement = feeArrangement;
      if (retainerAmountAed !== undefined) target.engagement.retainerAmountAed = Number(retainerAmountAed);
      target.engagement.status = 'sent_for_signature';
    }

    await recordAudit(req, user, {
      action: `ENGAGEMENT_${String(action ?? 'UPDATED').toUpperCase()}`,
      objectType: 'EngagementRecord',
      objectId: target.referenceNumber,
      afterValue: `Status: ${target.engagement.status} | 3E Billing Validated: ${target.engagement.threeEBillingRulesValidatedByFinance}`,
    });

    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/material-change', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot submit material change requests.' });
    }

    const {
      newPartyNameEn,
      newPartyNameAr,
      relationship,
      changeDescription,
      changeType = 'party',
      newJurisdiction,
      newScopeSummary,
    } = req.body ?? {};

    const reopenedGates: GateId[] = ['G2'];
    if (changeType === 'jurisdiction' && newJurisdiction) {
      target.jurisdiction = newJurisdiction;
      reopenedGates.push('G3', 'G4');
    } else if (changeType === 'scope' && newScopeSummary) {
      target.scopeSummary = String(newScopeSummary);
      reopenedGates.push('G4');
    } else if (changeType === 'owner') {
      reopenedGates.push('G3', 'G4');
    }

    if (newPartyNameEn) {
      const p: PartyRecord = {
        id: `pty-${String(state.parties.length + 1).padStart(3, '0')}`,
        nameEn: String(newPartyNameEn).trim(),
        nameAr: newPartyNameAr ? String(newPartyNameAr).trim() : undefined,
        aliases: [],
        formerNames: [],
        partyType: 'company',
        identifiers: {},
        country: 'UAE',
        industry: 'Commercial',
        industryRisk: 'elevated',
        countryRisk: 'standard',
        ownershipComplexity: 'private_layered',
        ownersAndDirectors: [],
        lastUpdatedAt: new Date().toISOString(),
        lastUpdatedBy: user.name,
        source: `Material Change on ${target.referenceNumber}`,
      };
      state.parties.push(p);
      target.parties.push({
        partyId: p.id,
        relationship: relationship ?? 'adverse',
        addedAt: new Date().toISOString(),
        addedBy: user.name,
      });
      if (relationship === 'client' || relationship === 'joint_client') {
        reopenedGates.push('G3', 'G4');
      }
    }

    const g5Status = target.gates.find((g) => g.gate === 'G5')?.status;
    if (g5Status === 'passed') {
      reopenedGates.push('G5');
    }

    if (target.fastTrackActive) {
      target.fastTrackActive = false;
      target.fastTrackRevokedReason = `Automatically revoked due to material ${changeType} change.`;
    }

    target.state = 'Conflicts review';
    for (const gid of Array.from(new Set(reopenedGates))) {
      updateGateStatus(target, gid, gid === 'G2' || gid === 'G3' ? 'in_progress' : 'pending', user.name, `Reopened by material ${changeType} change`);
    }

    target.materialChangeHistory = [
      ...(target.materialChangeHistory ?? []),
      {
        id: `mchg-${crypto.randomUUID().slice(0, 6)}`,
        changedAt: new Date().toISOString(),
        changedBy: user.name,
        changeType,
        summary: changeDescription || (newPartyNameEn ? `Added party ${newPartyNameEn}` : `Updated ${changeType}`),
        reopenedGates: Array.from(new Set(reopenedGates)),
      },
    ];

    // Run delta-only conflicts check
    const reqParties = target.parties
      .map((l) => state.parties.find((p) => p.id === l.partyId))
      .filter((p): p is PartyRecord => Boolean(p));
    const searchTerms = reqParties.flatMap((p) => [p.nameEn, ...(p.nameAr ? [p.nameAr] : [])]);
    const runId = `crun-${crypto.randomUUID().slice(0, 6)}`;
    const { hits, synonymsUsed, snapshotHash } = runConflictsSearchEngine({
      request: target,
      searchTerms,
      allParties: state.parties,
      allRequests: state.requests,
      ethicalWalls: state.ethicalWalls,
      lateralDisclosures: state.lateralHires,
      personalInterests: state.personalInterests,
      synonyms: state.synonyms,
      existingHits: target.conflictRun?.hits,
      searchRunId: runId,
    });

    target.conflictRun = {
      id: runId,
      requestId: target.id,
      runAt: new Date().toISOString(),
      runBy: user.name,
      searchTerms,
      synonymsUsed,
      snapshotHash,
      hits,
      lawyerQueries: target.conflictRun?.lawyerQueries ?? [],
      waiversAndConditions: target.conflictRun?.waiversAndConditions ?? [],
      counselEscalated: target.conflictRun?.counselEscalated ?? false,
    };
    target.lastConflictsRunAt = new Date().toISOString();

    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'MATERIAL_CHANGE_REOPENED_CHECKS',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `Reopened ${Array.from(new Set(reopenedGates)).join(', ')} (${hits.filter((h) => h.deltaNew).length} delta hits)`,
      reason: changeDescription || `Material ${changeType} change`,
    });

    res.json(sanitizeRequestForRole(user, target));
  });

  app.get('/api/requests/:id/evidence-pack', async (req: Request, res: Response, next) => {
    if (req.query.format !== 'json') return next();
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'export_evidence_pack', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. Your role or user override does not allow exporting evidence packs.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Ethical Wall / RLS policy' });
    }

    const mlroAllowed = canUserAccessMlroStore(user, state.delegations, state.personas);
    const sanitized = sanitizeRequestForRole(user, target, mlroAllowed);
    const relatedAudit = state.auditLog.filter(
      (e) => e.objectId.includes(target.referenceNumber) && (!e.restrictedStore || mlroAllowed)
    );

    await recordAudit(req, user, {
      action: 'EVIDENCE_PACK_EXPORTED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `Exported ${relatedAudit.length} audit events & rule versions ${JSON.stringify(target.pinnedVersions)}`,
    });

    res.json({
      generatedAtUtc: new Date().toISOString(),
      generatedBy: user.name,
      regulatoryFramework: 'UAE Federal Decree-Law No. 10 of 2025 & Cabinet Resolution No. 134 of 2025',
      retentionPolicy: `${target.retentionYears} years from ${target.retentionAnchorDate ?? 'matter closure'} (Legal Hold: ${target.legalHold})`,
      request: sanitized,
      auditEvents: relatedAudit,
    });
  });

  // -------------------------------------------------------------------------
  // Compliance Versioned Settings (Risk Factors, Backtest, Process Rules, Synonyms)
  // -------------------------------------------------------------------------

  app.post('/api/config/risk-model/draft', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Compliance / GC roles can draft risk scoring settings.' });
    }
    const { factors, bands, changeReason } = req.body as {
      factors: RiskModelVersion['factors'];
      bands: RiskModelVersion['bands'];
      changeReason: string;
    };

    const existingDraftIdx = state.riskModels.findIndex((m) => m.status === 'draft');
    const draft: RiskModelVersion = {
      version: `v1.${state.riskModels.length}-draft`,
      status: 'draft',
      effectiveDate: new Date().toISOString(),
      createdBy: user.name,
      changeReason: changeReason || 'Compliance scoring update',
      bands,
      factors,
    };
    if (existingDraftIdx >= 0) {
      state.riskModels[existingDraftIdx] = draft;
    } else {
      state.riskModels.push(draft);
    }
    const pool = getActiveDbPool();
    if (pool) await saveRiskModelDb(pool, draft).catch((e) => console.error('saveRiskModelDb:', e.message));

    await recordAudit(req, user, {
      action: 'RISK_MODEL_DRAFT_SAVED',
      objectType: 'RiskModelVersion',
      objectId: draft.version,
      afterValue: `Bands: Low <=${bands.lowMax}, Med <=${bands.mediumMax}`,
      reason: draft.changeReason,
    });
    res.json(draft);
  });

  app.post('/api/config/risk-model/backtest', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC, GC, Management Committee, or Auditor can run risk model backtests.' });
    }
    const draft = state.riskModels.find((m) => m.status === 'draft') ?? getPublishedRiskModel();
    const published = getPublishedRiskModel();

    const comparisons = state.requests
      .filter((r) => canUserAccessRequest(user, r, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests))
      .map((r) => {
        const currentEval = evaluateRiskAssessment({
          request: r,
          parties: state.parties,
          model: published,
          rules: state.processRules,
        });
        const draftEval = evaluateRiskAssessment({
          request: r,
          parties: state.parties,
          model: draft,
          rules: state.processRules,
        });
        return {
          referenceNumber: r.referenceNumber,
          title: r.title,
          currentScore: currentEval.rawScore,
          currentBand: currentEval.effectiveBand,
          draftScore: draftEval.rawScore,
          draftBand: draftEval.effectiveBand,
          changed: currentEval.effectiveBand !== draftEval.effectiveBand || currentEval.rawScore !== draftEval.rawScore,
        };
      });

    res.json({ draftVersion: draft.version, publishedVersion: published.version, comparisons });
  });

  app.post('/api/config/risk-model/publish', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'management_committee'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, General Counsel, or Management Committee may publish risk models.' });
    }
    const draft = state.riskModels.find((m) => m.status === 'draft');
    if (!draft) return res.status(404).json({ error: 'No draft risk model found to publish.' });
    if (draft.createdBy === user.name) {
      return res.status(403).json({
        error: `Maker-Checker Control: ${user.name} drafted ${draft.version} and cannot approve/publish their own configuration change.`,
      });
    }

    for (const m of state.riskModels) {
      if (m.status === 'published') m.status = 'retired';
    }
    draft.status = 'published';
    draft.version = draft.version.replace('-draft', '');
    draft.approvedBy = user.name;
    draft.effectiveDate = new Date().toISOString();
    const pool = getActiveDbPool();
    if (pool) {
      await retirePublishedRiskModelsDb(pool).catch(() => {});
      await saveRiskModelDb(pool, draft).catch((e) => console.error('saveRiskModelDb publish:', e.message));
    }

    await recordAudit(req, user, {
      action: 'RISK_MODEL_PUBLISHED',
      objectType: 'RiskModelVersion',
      objectId: draft.version,
      afterValue: `Approved by ${user.name} (Maker: ${draft.createdBy})`,
      reason: draft.changeReason,
    });
    res.json(draft);
  });

  app.post('/api/config/synonyms', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'manage_synonyms', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. You do not have permission to modify the Synonym Library.' });
    }
    if (!String(req.body?.term ?? '').trim()) {
      return res.status(400).json({ error: 'Synonym base term is required.' });
    }
    const maxVersion = Math.max(1, ...state.synonyms.map((s) => s.version ?? 1));
    const entry: SynonymEntry = {
      id: `syn-${String(state.synonyms.length + 1).padStart(2, '0')}-${crypto.randomUUID().slice(0, 3)}`,
      version: maxVersion + 1,
      term: String(req.body.term).trim(),
      variants: String(req.body.variants ?? '').split(',').map((s: string) => s.trim()).filter(Boolean),
      category: req.body.category ?? 'arabic_transliteration',
      approvedBy: user.name,
      active: true,
      updatedAt: new Date().toISOString(),
    };
    state.synonyms.push(entry);
    await upsertSynonymDb(user, entry).catch(() => {});
    await recordAudit(req, user, {
      action: 'SYNONYM_ADDED',
      objectType: 'SynonymEntry',
      objectId: entry.id,
      afterValue: `v${entry.version}: ${entry.term} -> [${entry.variants.join(', ')}]`,
    });
    res.status(201).json(entry);
  });

  app.patch('/api/config/synonyms/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'manage_synonyms', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. You do not have permission to modify the Synonym Library.' });
    }
    const entry = state.synonyms.find((s) => s.id === req.params.id);
    if (!entry) return res.status(404).json({ error: 'Synonym entry not found' });
    if (typeof req.body?.active === 'boolean') entry.active = req.body.active;
    if (req.body?.variants !== undefined) {
      entry.variants = Array.isArray(req.body.variants)
        ? req.body.variants.map((v: unknown) => String(v).trim()).filter(Boolean)
        : String(req.body.variants).split(',').map((s: string) => s.trim()).filter(Boolean);
    }
    entry.version = (entry.version ?? 1) + 1;
    entry.approvedBy = user.name;
    entry.updatedAt = new Date().toISOString();
    await upsertSynonymDb(user, entry).catch(() => {});
    await recordAudit(req, user, {
      action: 'SYNONYM_VERSION_UPDATED',
      objectType: 'SynonymEntry',
      objectId: entry.id,
      afterValue: `v${entry.version}: active=${entry.active} -> [${entry.variants.join(', ')}]`,
    });
    res.json(entry);
  });

  // -------------------------------------------------------------------------
  // Ethical Walls, MLRO Vault, Monitoring & Integrations
  // -------------------------------------------------------------------------

  app.post('/api/walls', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['conflicts_counsel', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Conflicts Counsel, Compliance/MLRO, or General Counsel may establish Ethical Walls.' });
    }
    const nowIso = new Date().toISOString();
    const wall: EthicalWall = {
      id: `wall-${String(state.ethicalWalls.length + 1).padStart(3, '0')}`,
      requestId: req.body.requestId,
      matterNumber: req.body.matterNumber,
      title: req.body.title,
      wallType: req.body.wallType ?? 'exclusionary',
      reason: req.body.reason,
      status: 'active',
      memberUserIds: req.body.memberUserIds ?? [],
      excludedUserIds: req.body.excludedUserIds ?? [],
      startDate: nowIso.slice(0, 10),
      endDate: req.body.endDate || undefined,
      enforcementVerifiedAt: nowIso,
      acknowledgements: [],
      imanageEnforced: isIManageIntegrationEnabled() && state.vendorStatus.iManageAvailable,
      imanageVerificationReceipt:
        isIManageIntegrationEnabled() && state.vendorStatus.iManageAvailable
          ? `IMG-WALL-VERIFIED-${Math.floor(10000 + Math.random() * 90000)}`
          : undefined,
      approvedBy: user.name,
    };
    state.ethicalWalls.push(wall);
    await saveEthicalWallDb(user, wall).catch(() => {});
    await recordAudit(req, user, {
      action: 'ETHICAL_WALL_CREATED',
      objectType: 'EthicalWall',
      objectId: wall.id,
      afterValue: `${wall.wallType} wall on ${wall.requestId} | Internal RLS Wall Active | iManage: ${isIManageIntegrationEnabled() ? (wall.imanageEnforced ? 'Verified' : 'Pending') : 'Deactivated (deferred)'}`,
      reason: wall.reason,
    });
    res.status(201).json(wall);
  });

  app.post('/api/walls/:id/acknowledge', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const wall = state.ethicalWalls.find((w) => w.id === req.params.id);
    if (!wall) return res.status(404).json({ error: 'Ethical wall not found' });
    const ip = req.ip || '10.24.18.42';
    if (!wall.acknowledgements.some((a) => a.userId === user.id)) {
      wall.acknowledgements.push({
        userId: user.id,
        userName: user.name,
        acknowledgedAt: new Date().toISOString(),
        acknowledgementIp: ip,
      });
    }
    await acknowledgeWallDb(user, wall.id, ip).catch(() => {});
    await recordAudit(req, user, {
      action: 'ETHICAL_WALL_ACKNOWLEDGED',
      objectType: 'EthicalWall',
      objectId: wall.id,
      afterValue: `Acknowledged from IP ${ip}`,
    });
    res.json(wall);
  });

  app.post('/api/mlro/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canUserAccessMlroStore(user, state.delegations, state.personas)) {
      await recordAudit(req, user, {
        action: 'MLRO_STORE_ACCESS_DENIED',
        objectType: 'MlroRestrictedCase',
        objectId: req.params.id,
        reason: 'Non-MLRO attempted restricted store mutation',
        restrictedStore: true,
      });
      return res.status(403).json({ error: 'Strictly restricted to MLRO and designated MLRO delegates.' });
    }
    const c = state.mlroCases.find((x) => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: 'MLRO case not found' });
    const nextSecrecy = req.body.legalProfessionalSecrecyAssessment !== undefined
      ? String(req.body.legalProfessionalSecrecyAssessment).trim()
      : c.legalProfessionalSecrecyAssessment.trim();
    if ((req.body.status === 'goaml_prepared' || req.body.status === 'goaml_submitted_manual') && !nextSecrecy) {
      return res.status(400).json({
        error: 'Legal Professional Secrecy Exemption Assessment is mandatory before preparing or recording a goAML report.',
      });
    }
    if (req.body.status) c.status = req.body.status;
    if (req.body.legalProfessionalSecrecyAssessment !== undefined) {
      c.legalProfessionalSecrecyAssessment = String(req.body.legalProfessionalSecrecyAssessment);
    }
    if (req.body.goAmlDraftSummary !== undefined) c.goAmlDraftSummary = String(req.body.goAmlDraftSummary);
    if (req.body.freezingOrderNotes !== undefined) c.freezingOrderNotes = String(req.body.freezingOrderNotes);
    c.updatedAt = new Date().toISOString();
    const pool = getActiveDbPool();
    if (pool) await upsertMlroCaseDb(pool, c).catch((e) => console.error('upsertMlroCaseDb:', e.message));

    await recordAudit(req, user, {
      action: 'MLRO_CASE_UPDATED',
      objectType: 'MlroRestrictedCase',
      objectId: c.id,
      afterValue: `Status: ${c.status}`,
      restrictedStore: true,
    });
    res.json(c);
  });

  app.post('/api/monitoring/alerts/:id/triage', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'kyc_analyst', 'conflicts_counsel', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, KYC, Conflicts Counsel, or GC can triage monitoring alerts.' });
    }
    const alert = state.monitoringAlerts.find((a) => a.id === req.params.id);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    const alertParent = state.requests.find((r) => r.id === alert.requestId);
    if (alertParent && !canUserAccessRequest(user, alertParent, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Ethical Wall / RLS policy.' });
    }

    const { action } = req.body;
    if (action === 'reopen') {
      alert.status = 'triaged_reopened';
      const parent = state.requests.find((r) => r.id === alert.requestId);
      if (parent && parent.fastTrackActive) {
        parent.fastTrackActive = false;
        parent.fastTrackRevokedReason = `Monitoring alert ${alert.id} (${alert.alertType}) automatically removed Fast Track.`;
      }
      if (parent) {
        parent.state = 'KYC review';
        updateGateStatus(parent, 'G3', 'in_progress', user.name, `Reopened from monitoring alert: ${alert.description}`);
      }
    } else {
      alert.status = 'resolved';
    }
    await recordAudit(req, user, {
      action: `MONITORING_ALERT_${String(action).toUpperCase()}`,
      objectType: 'MonitoringAlert',
      objectId: alert.id,
      afterValue: alert.status,
    });
    res.json(alert);
  });

  app.post('/api/monitoring/personal-interest', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const pid: PersonalInterestDeclaration = {
      id: `pid-${String(state.personalInterests.length + 1).padStart(3, '0')}`,
      userId: user.id,
      userName: user.name,
      entityNameEn: req.body.entityNameEn,
      entityNameAr: req.body.entityNameAr,
      relationship: req.body.relationship,
      declaredAt: new Date().toISOString(),
      annualCycle: '2026',
      status: 'active',
    };
    state.personalInterests.push(pid);
    await recordAudit(req, user, {
      action: 'PERSONAL_INTEREST_DECLARED',
      objectType: 'PersonalInterestDeclaration',
      objectId: pid.id,
      afterValue: pid.entityNameEn,
    });
    res.status(201).json(pid);
  });

  app.post('/api/monitoring/lateral-hire', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditors cannot submit lateral hire disclosures.' });
    }
    const lat: LateralHireDisclosure = {
      id: `lat-${String(state.lateralHires.length + 1).padStart(3, '0')}`,
      candidateName: req.body.candidateName,
      targetPractice: req.body.targetPractice,
      targetOffice: req.body.targetOffice,
      disclosedClientsAndMatters: String(req.body.disclosedClientsAndMatters ?? '').split(',').map((s: string) => s.trim()).filter(Boolean),
      disclosedAdverseMatters: String(req.body.disclosedAdverseMatters ?? '').split(',').map((s: string) => s.trim()).filter(Boolean),
      restrictedReviewStatus: 'pending_review',
      submittedAt: new Date().toISOString(),
    };
    state.lateralHires.push(lat);
    await recordAudit(req, user, {
      action: 'LATERAL_HIRE_DISCLOSURE_SUBMITTED',
      objectType: 'LateralHireDisclosure',
      objectId: lat.id,
      afterValue: lat.candidateName,
    });
    res.status(201).json(lat);
  });

  app.post('/api/integrations/toggle-vendor', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, or GC can toggle vendor adapter availability.' });
    }
    const { key } = req.body as { key: keyof VendorStatusState };
    if (key in state.vendorStatus) {
      state.vendorStatus[key] = !state.vendorStatus[key];
      await updatePersistedIntegrationSettings(
        { vendorStatus: { [key]: state.vendorStatus[key] } },
        user.name
      );
      await recordAudit(req, user, {
        action: 'VENDOR_MOCK_AVAILABILITY_TOGGLED',
        objectType: 'VendorAdapter',
        objectId: key,
        afterValue: String(state.vendorStatus[key]),
      });
    }
    res.json(state.vendorStatus);
  });

  app.post('/api/integrations/bridger/environment', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, or GC can switch Bridger environments.' });
    }
    const nextEnv: 'test' | 'production' = req.body?.environment === 'production' ? 'production' : 'test';
    state.bridgerEnvironment = nextEnv;
    await updatePersistedIntegrationSettings({ bridgerEnvironment: nextEnv }, user.name);
    await recordAudit(req, user, {
      action: 'BRIDGER_ENVIRONMENT_SWITCHED',
      objectType: 'BridgerConnectorProfile',
      objectId: getBridgerSoapConfigStatus(nextEnv).clientId,
      afterValue: nextEnv.toUpperCase(),
      reason: `Persisted Bridger Insight XG active environment to ${nextEnv}`,
    });
    res.json(getBridgerConnectorProfile(state.bridgerEnvironment));
  });

  app.get('/api/integrations/settings', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to inspect integration settings.' });
    }
    res.json({
      settings: getCachedIntegrationSettings(),
      bridgerConfig: getBridgerConnectorProfile(state.bridgerEnvironment),
      rateLimit: getLastBridgerRateLimitInfo(state.bridgerEnvironment),
      recentRuns: getRecentBridgerRuns(25),
      vendorStatus: state.vendorStatus,
    });
  });

  app.post('/api/integrations/bridger/settings', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, or GC can update Bridger API controls.' });
    }
    const body = (req.body ?? {}) as {
      writeResultsToDatabaseDefault?: boolean;
      testSearchNameOverride?: string;
      prodSearchNameOverride?: string;
    };
    const testOvr = typeof body.testSearchNameOverride === 'string' ? body.testSearchNameOverride.trim() : undefined;
    const prodOvr = typeof body.prodSearchNameOverride === 'string' ? body.prodSearchNameOverride.trim() : undefined;
    if ((testOvr && !/^[A-Za-z0-9 _().-]{1,100}$/.test(testOvr)) || (prodOvr && !/^[A-Za-z0-9 _().-]{1,100}$/.test(prodOvr))) {
      return res.status(400).json({ error: 'Search profile override contains unsupported characters.' });
    }
    const updated = await updatePersistedIntegrationSettings(
      {
        ...(typeof body.writeResultsToDatabaseDefault === 'boolean'
          ? { bridgerWriteResultsDefault: body.writeResultsToDatabaseDefault }
          : {}),
        ...(testOvr !== undefined ? { bridgerTestSearchNameOverride: testOvr } : {}),
        ...(prodOvr !== undefined ? { bridgerProdSearchNameOverride: prodOvr } : {}),
      },
      user.name
    );
    await recordAudit(req, user, {
      action: 'BRIDGER_CONTROLS_UPDATED',
      objectType: 'BridgerConnectorProfile',
      objectId: state.bridgerEnvironment,
      afterValue: `WriteDBDefault=${updated.bridgerWriteResultsDefault} · TestProfile=${updated.bridgerTestSearchNameOverride || 'env'} · ProdProfile=${updated.bridgerProdSearchNameOverride || 'env'}`,
      reason: 'Saved Bridger XG 12.1 API controls persistently',
    });
    res.json({
      settings: updated,
      bridgerConfig: getBridgerConnectorProfile(state.bridgerEnvironment),
    });
  });

  app.post('/api/integrations/bridger/ack-password-rotation', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, or GC can acknowledge credential rotation.' });
    }
    const now = new Date().toISOString();
    const updated = await updatePersistedIntegrationSettings(
      {
        bridgerPreviewPasswordRotatedAt: now,
        bridgerPreviewPasswordRotatedBy: user.name,
      },
      user.name
    );
    await recordAudit(req, user, {
      action: 'BRIDGER_PREVIEW_PASSWORD_ROTATION_ACK',
      objectType: 'BridgerConnectorProfile',
      objectId: 'test',
      afterValue: `Rotated at ${now} by ${user.name}`,
      reason: 'Test 10 gate: confirmed exposed Preview password rotated',
    });
    res.json({
      settings: updated,
      bridgerConfig: getBridgerConnectorProfile(state.bridgerEnvironment),
    });
  });

  app.get('/api/integrations/bridger/wsdl', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to run Bridger WSDL checks.' });
    }
    const result = await checkBridgerWsdl(state.bridgerEnvironment);
    await recordAudit(req, user, {
      action: 'BRIDGER_WSDL_CHECK_EXECUTED',
      objectType: 'BridgerConnectorProfile',
      objectId: state.bridgerEnvironment,
      afterValue: result.ok
        ? `HTTP ${result.httpStatus} · ${result.byteSize}B · v=${result.xg5Version ?? 'unknown'} · ${result.interfacesFound.join(',')}`
        : `Failed (${result.error || result.httpStatus || 'error'})`,
      reason: 'Tests 01 & 02 read-only ?singleWsdl contract check',
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/integrations/bridger/stored-results', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to query stored Bridger results.' });
    }
    const body = (req.body ?? {}) as { fullName?: string; position?: number; numberToReturn?: number };
    const result = await searchBridgerResultRecords({
      environment: state.bridgerEnvironment,
      fullName: typeof body.fullName === 'string' ? body.fullName : undefined,
      position: body.position !== undefined ? Number(body.position) : 0,
      numberToReturn: body.numberToReturn !== undefined ? Number(body.numberToReturn) : 10,
    });
    await recordAudit(req, user, {
      action: 'BRIDGER_STORED_RESULTS_QUERIED',
      objectType: 'BridgerResults',
      objectId: state.bridgerEnvironment,
      afterValue: result.ok
        ? `Total=${result.totalNumRecords}, IDs=${result.recordIds.length}, pos=${result.position}, take=${result.numberToReturn}`
        : `Failed (${result.errorCode || 'error'})`,
      reason: result.fullNameFilter ? 'Test 07A filtered IResults/SearchResultRecords' : 'Test 07B unfiltered IResults/SearchResultRecords',
    });
    res.status(result.ok ? 200 : result.errorCode === 'InvalidPagination' ? 400 : 502).json(result);
  });

  app.post('/api/integrations/bridger/alert-details', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to inspect Bridger alert details.' });
    }
    const rawIds = Array.isArray(req.body?.resultIds)
      ? req.body.resultIds.map((x: unknown) => String(x ?? '').trim())
      : typeof req.body?.resultId === 'string'
        ? req.body.resultId.split(/[,\s]+/).map((x: string) => x.trim()).filter(Boolean)
        : [];
    const result = await getBridgerResultRecords({
      environment: state.bridgerEnvironment,
      resultIds: rawIds,
    });
    await recordAudit(req, user, {
      action: 'BRIDGER_ALERT_DETAILS_VIEWED',
      objectType: 'BridgerResults',
      objectId: result.requestedIds.join(',').slice(0, 64) || state.bridgerEnvironment,
      afterValue: result.ok
        ? result.notFound
          ? 'Test 09C empty/not found (not treated as clearance)'
          : `${result.records.length} record metadata summary(ies)`
        : `Failed (${result.errorCode || 'error'})`,
      reason: 'Tests 07C/08 read-only IResults/GetResultRecords check (no clearance mutation)',
    });
    res.status(result.ok ? 200 : result.errorCode === 'InvalidResultIds' ? 400 : 502).json(result);
  });

  app.post('/api/integrations/bridger/run-validation', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, GC, or Auditor can run Bridger validation checks.' });
    }
    const persisted = getCachedIntegrationSettings();
    const report = await runBridgerValidationSuite({
      environment: state.bridgerEnvironment,
      passwordRotatedAt: persisted.bridgerPreviewPasswordRotatedAt,
      writeResultsDefault: persisted.bridgerWriteResultsDefault,
    });
    await recordAudit(req, user, {
      action: 'BRIDGER_VALIDATION_SUITE_EXECUTED',
      objectType: 'BridgerConnectorProfile',
      objectId: state.bridgerEnvironment,
      afterValue: `${report.cases.filter((c) => c.status === 'pass').length}/${report.cases.length} passed · Test10Ready=${report.readyForTest10SignOff}`,
      reason: 'Read-only Tests 01–09G contract & controls check',
    });
    res.json(report);
  });

  app.get('/api/requests/:id/kyc/bridger-subjects', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor', 'responsible_partner', 'conflicts_counsel', 'conflicts_analyst'])) {
      return res.status(403).json({ error: 'Not authorized to inspect KYC screening subjects for this request.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found.' });
    if (isUserWalledOut(user, target, state.ethicalWalls)) {
      await recordAudit(req, user, {
        action: 'DENIED_ACCESS_WALLED_MATTER',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        reason: 'Ethical wall blocked KYC subject list lookup',
      });
      return res.status(403).json({ error: 'Access denied by Ethical Wall.' });
    }
    const subjects = collectRequestKycSubjects(
      target,
      state.parties,
      state.partyRelationships
    );
    res.json({
      requestId: target.id,
      environment: state.bridgerEnvironment,
      subjects,
      recentAppRuns: getRecentBridgerRuns(10, target.id),
    });
  });

  app.get('/api/requests/:id/kyc/bridger-stored-results', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to inspect stored Bridger results for this request.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found.' });
    if (isUserWalledOut(user, target, state.ethicalWalls)) {
      await recordAudit(req, user, {
        action: 'DENIED_ACCESS_WALLED_MATTER',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        reason: 'Ethical wall blocked stored Bridger lookup',
      });
      return res.status(403).json({ error: 'Access denied by Ethical Wall.' });
    }

    const availableSubjects = collectRequestKycSubjects(
      target,
      state.parties,
      state.partyRelationships
    );
    const requestedPartyId =
      typeof req.query.partyId === 'string' && req.query.partyId.trim()
        ? req.query.partyId.trim()
        : '';
    const requestedFullName =
      typeof req.query.fullName === 'string' && req.query.fullName.trim()
        ? req.query.fullName.trim()
        : '';
    const matchedSubject =
      (requestedPartyId
        ? availableSubjects.find(
            (s) => s.partyId === requestedPartyId || s.id === requestedPartyId
          )
        : undefined) ??
      (requestedFullName
        ? availableSubjects.find((s) => s.name.toLowerCase() === requestedFullName.toLowerCase())
        : undefined) ??
      (!requestedFullName ? availableSubjects[0] : undefined);

    const requestedName = requestedFullName || matchedSubject?.name || target.title;

    const searchRes = await searchBridgerResultRecords({
      environment: state.bridgerEnvironment,
      fullName: requestedName,
      position: 0,
      numberToReturn: 10,
    });
    const alerts =
      searchRes.ok && searchRes.recordIds.length > 0
        ? await getBridgerResultRecords({
            environment: state.bridgerEnvironment,
            resultIds: searchRes.recordIds.slice(0, 10),
          })
        : null;

    await recordAudit(req, user, {
      action: 'BRIDGER_REQUEST_STORED_LOOKUP',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: searchRes.ok
        ? `Subject="${requestedName}" (${matchedSubject?.roleLabel ?? 'Custom'}) · Total=${searchRes.totalNumRecords}, Alerts=${alerts?.records.length ?? 0}`
        : `Subject="${requestedName}" · Failed (${searchRes.errorCode || 'error'})`,
      reason: 'Read-only IResults lookup from Phase 5 KYC panel',
    });

    res.status(searchRes.ok ? 200 : 502).json({
      queryName: requestedName,
      selectedSubject: matchedSubject ?? null,
      availableSubjects,
      environment: state.bridgerEnvironment,
      search: searchRes,
      alerts: alerts?.records ?? [],
      recentAppRuns: getRecentBridgerRuns(10, target.id),
    });
  });

  app.get('/api/integrations/bridger/health', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, GC, or Auditor can run Bridger connection tests.' });
    }
    const report = await probeBridgerConnectivity(state.bridgerEnvironment);
    await recordAudit(req, user, {
      action: 'BRIDGER_CONNECTION_TEST_EXECUTED',
      objectType: 'BridgerConnectorProfile',
      objectId: report.profile.clientId,
      afterValue: report.connected
        ? `Verified (SOAP 1.1 / 12.1) · Password expires in ${report.passwordExpiresInDays ?? 'unknown'} day(s)`
        : `Failed (${report.errorCode || 'unknown'})`,
      reason: 'Read-only IAccount/GetDaysUntilPasswordExpires check',
    });
    res.json(report);
  });

  app.get('/api/integrations/bridger/data-files', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Not authorized to inspect Bridger watchlist data files.' });
    }
    const result = await getBridgerDataFileList(state.bridgerEnvironment);
    await recordAudit(req, user, {
      action: 'BRIDGER_DATA_FILES_CHECKED',
      objectType: 'BridgerConnectorProfile',
      objectId: getBridgerSoapConfigStatus(state.bridgerEnvironment).clientId,
      afterValue: result.ok ? `${result.files.length} data file(s) returned` : `Failed (${result.errorCode || 'error'})`,
      reason: `Read-only ISearch/GetDataFileList check (${state.bridgerEnvironment})`,
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/integrations/bridger/live-screen', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, KYC Analyst, or GC can run live Bridger screening.' });
    }

    const body = (req.body ?? {}) as {
      subjectName?: string;
      entityType?: 'Individual' | 'Business';
      role?: BridgerEntityRole;
      country?: string;
      writeResultsToDatabase?: boolean;
      searchNameOverride?: string;
      entities?: Array<{
        partyId?: string;
        name?: string;
        entityType?: 'Individual' | 'Business';
        role?: BridgerEntityRole;
        country?: string;
        idNumber?: string;
        dateOfBirth?: string;
      }>;
    };

    const allowedRoles = new Set<BridgerEntityRole>([
      'individual', 'company', 'client', 'joint_client', 'related', 'shareholder', 'director', 'ubo', 'adverse',
    ]);

    const entities: BridgerSearchEntityInput[] =
      Array.isArray(body.entities) && body.entities.length > 0
        ? body.entities
            .filter((e) => typeof e?.name === 'string' && e.name.trim().length > 0)
            .slice(0, 25)
            .map((e, idx) => ({
              partyId: String(e.partyId || `live-${idx + 1}`).slice(0, 64),
              recordId: idx + 1,
              name: String(e.name).trim().slice(0, 200),
              entityType: e.entityType === 'Business' ? 'Business' : 'Individual',
              role: e.role && allowedRoles.has(e.role) ? e.role : 'client',
              country: e.country ? String(e.country).trim().slice(0, 64) : undefined,
              idNumber: e.idNumber ? String(e.idNumber).trim().slice(0, 64) : undefined,
              dateOfBirth: e.dateOfBirth ? String(e.dateOfBirth).trim().slice(0, 32) : undefined,
            }))
        : body.subjectName && String(body.subjectName).trim().length > 0
          ? [
              {
                partyId: `live-${Date.now()}`,
                recordId: 1,
                name: String(body.subjectName).trim().slice(0, 200),
                entityType: body.entityType === 'Business' ? 'Business' : 'Individual',
                role: body.role && allowedRoles.has(body.role) ? body.role : body.entityType === 'Business' ? 'company' : 'individual',
                country: body.country ? String(body.country).trim().slice(0, 64) : undefined,
              },
            ]
          : [];

    if (entities.length === 0) {
      return res.status(400).json({ error: 'Provide at least one entity name for Bridger live screening.' });
    }

    const rawOverride = typeof body.searchNameOverride === 'string' ? body.searchNameOverride.trim() : '';
    if (rawOverride && !/^[A-Za-z0-9 _().-]{1,100}$/.test(rawOverride)) {
      return res.status(400).json({ error: 'Search profile override contains unsupported characters.' });
    }
    const savedOverride = getCachedBridgerSearchOverride(state.bridgerEnvironment);
    const effectiveWriteDb =
      typeof body.writeResultsToDatabase === 'boolean'
        ? body.writeResultsToDatabase
        : getCachedIntegrationSettings().bridgerWriteResultsDefault;

    const corrId = `corr-brg-${crypto.randomUUID().slice(0, 8)}`;
    const result = await screenEntitiesViaBridgerSoap({
      entities,
      correlationId: corrId,
      clientReference: corrId,
      writeResultsToDatabase: effectiveWriteDb,
      environment: state.bridgerEnvironment,
      searchNameOverride: rawOverride || savedOverride || undefined,
    });

    await recordBridgerScreeningRun({
      correlationId: corrId,
      environment: state.bridgerEnvironment,
      operation: `ISearch/Search (${entities.length})`,
      searchName: result.searchNameUsed,
      writeResultsToDb: result.writeResultsToDatabase,
      recordsProcessed: result.recordsProcessed,
      matchCount: result.matches.length,
      resultIds: result.recordStatuses.map((rs) => rs.resultId || '').filter(Boolean),
      runIds: result.recordStatuses.map((rs) => rs.runId || '').filter(Boolean),
      rateLimitLimit: result.rateLimit?.limit ?? null,
      rateLimitRemaining: result.rateLimit?.remaining ?? null,
      rateLimitReset: result.rateLimit?.reset ?? null,
      ok: result.ok,
      errorCode: result.errorCode,
      createdBy: user.name,
    });

    const job = enqueueIntegrationJob(state.integrationJobs, {
      system: 'Bridger Insight XG',
      operation: `LiveSOAP12.1Search (${entities.length} entit${entities.length === 1 ? 'y' : 'ies'})`,
      requestRef: 'LIVE-SOAP-TEST',
      idempotencyKey: `idem-live-bridger-${corrId}`,
      vendorAvailable: result.ok,
      bridgerEnv: state.bridgerEnvironment,
    });

    await recordAudit(req, user, {
      action: 'BRIDGER_LIVE_SCREEN_EXECUTED',
      objectType: 'BridgerSearchRun',
      objectId: corrId,
      afterValue: result.ok
        ? `${result.recordsProcessed} record(s), ${result.matches.length} match(es), WriteDB=${result.writeResultsToDatabase}`
        : `Failed (${result.errorCode || 'error'})`,
      reason: `SOAP 1.1 API 12.1 | SearchProfile: ${result.searchNameUsed || 'unset'} | AuditRef: ${result.auditStoredRef || 'none'}`,
      correlationId: corrId,
    });

    res.status(result.ok ? 200 : 502).json({ ...result, job });
  });

  app.post('/api/integrations/bridger/test-screen', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, KYC Analyst, or GC can run Bridger test screens.' });
    }
    const subjectName = String(req.body?.subjectName ?? '').trim();
    if (!subjectName) {
      return res.status(400).json({ error: 'Subject name is required for Bridger test screening.' });
    }
    const rawMode = String(req.body?.screeningMode ?? '').trim();
    const effectiveMode: 'hybrid' | 'bridger_only' | 'local_lists_only' =
      rawMode === 'bridger_only' || rawMode === 'local_lists_only' || rawMode === 'hybrid'
        ? rawMode
        : state.complianceSettings.screeningMode ?? 'hybrid';

    const listsCheckedSet = new Set<string>();
    const combinedMatches: Array<{
      id: string;
      subjectName: string;
      listSource: string;
      matchedName: string;
      confidence: number;
      evidenceSummary: string;
      aiRelevanceSummary?: string;
      suggestedDisposition?: 'unresolved' | 'false_positive' | 'true_match';
      details?: Record<string, unknown>;
    }> = [];

    if (effectiveMode === 'hybrid' || effectiveMode === 'bridger_only') {
      const result = mockBridgerScreening({
        subjectName,
        subjectPartyId: `test-${Date.now()}`,
        vendorAvailable: state.vendorStatus.bridgerAvailable,
      });
      if (!result.ok) {
        const job = enqueueIntegrationJob(state.integrationJobs, {
          system: 'Bridger Insight XG',
          operation: `TestSandboxScreen (${subjectName})`,
          requestRef: 'TEST-SANDBOX',
          idempotencyKey: `idem-test-bridger-${subjectName}-${Date.now()}`,
          vendorAvailable: false,
          bridgerEnv: state.bridgerEnvironment,
        });
        await recordAudit(req, user, {
          action: 'BRIDGER_TEST_SCREEN_EXECUTED',
          objectType: 'BridgerTestRun',
          objectId: job.correlationId,
          afterValue: 'Held (Bridger unavailable)',
          reason: `Env: ${state.bridgerEnvironment} | Mode: ${effectiveMode} | Subject: ${subjectName}`,
        });
        return res.status(503).json({ error: result.error, job });
      }
      listsCheckedSet.add('Bridger Test Sandbox (PEP/Sanctions)');
      for (const m of result.matches) {
        combinedMatches.push({
          id: `tst-${crypto.randomUUID().slice(0, 6)}`,
          subjectName,
          listSource: m.listSource,
          matchedName: m.matchedName,
          confidence: m.confidence,
          evidenceSummary: m.evidenceSummary,
          details: {
            listName: 'Bridger Test Sandbox',
          },
        });
      }
    }

    const warnings: string[] = [];
    if (effectiveMode === 'hybrid' || effectiveMode === 'local_lists_only') {
      try {
        const overview = await getSanctionsOverview(state.complianceSettings);
        const includeOfac = state.complianceSettings.includeOfacInLocal !== false;
        const activeSources = overview.sources.filter(
          (s) => s.activeCount > 0 && (s.source !== 'ofac_sdn' || includeOfac)
        );
        for (const s of activeSources) {
          listsCheckedSet.add(
            s.source === 'uae_local'
              ? 'UAE Local Terrorist List (Local DB)'
              : s.source === 'ofac_sdn'
                ? 'OFAC SDN List (Local DB)'
                : 'UN Consolidated List (Local DB)'
          );
        }
        if (activeSources.length > 0) {
          const localHits = await searchSanctionsEntries({
            query: subjectName,
            sources: activeSources.map((s) => s.source),
            threshold: state.complianceSettings.sanctionsMatchThreshold ?? 82,
            ofacThreshold: state.complianceSettings.ofacMatchThreshold ?? 88,
            limit: 8,
          });
          for (const h of localHits) {
            const listLabel =
              h.source === 'uae_local'
                ? 'UAE Local Terrorist List'
                : h.source === 'ofac_sdn'
                  ? 'OFAC SDN List'
                  : 'UN Consolidated List';
            const addr = h.addresses && h.addresses.length > 0 ? ` · Address: ${h.addresses[0]}` : '';
            combinedMatches.push({
              id: `loc-${crypto.randomUUID().slice(0, 6)}`,
              subjectName,
              listSource: listLabel,
              matchedName: `${h.primaryNameEn}${h.primaryNameAr ? ` / ${h.primaryNameAr}` : ''} (Ref: ${h.referenceNumber || h.externalId})`,
              confidence: h.score,
              suggestedDisposition: h.score >= 92 ? 'true_match' : 'unresolved',
              evidenceSummary: `Synced Local DB — ${h.matchReason}. Alias: "${h.matchedAlias}"${h.nationality ? ` · Nationality: ${h.nationality}` : ''}${addr}`,
              details: {
                entityUniqueId: h.externalId,
                listName: h.sourceLabel,
                listType: h.listType,
                listedOn: h.listedOn,
                referenceNumber: h.referenceNumber,
                entityType: h.entityType,
                primaryNameAr: h.primaryNameAr,
                matchedAlias: h.matchedAlias,
                nationality: h.nationality,
                dobOrIncorporation: h.dobOrIncorporation,
                identifiers: h.idNumbers,
                addresses: h.addresses,
                matchReason: h.matchReason,
              },
            });
          }
        }
      } catch (err) {
        warnings.push(`Local sanctions DB lookup failed: ${(err as Error).message}`);
      }
    }

    const listsChecked = [...listsCheckedSet];
    const job = enqueueIntegrationJob(state.integrationJobs, {
      system: 'Bridger Insight XG',
      operation: `TestSandboxScreen (${subjectName}) [${effectiveMode}]`,
      requestRef: 'TEST-SANDBOX',
      idempotencyKey: `idem-test-bridger-${subjectName}-${Date.now()}`,
      vendorAvailable: state.vendorStatus.bridgerAvailable,
      bridgerEnv: state.bridgerEnvironment,
    });
    await recordAudit(req, user, {
      action: 'BRIDGER_TEST_SCREEN_EXECUTED',
      objectType: 'BridgerTestRun',
      objectId: job.correlationId,
      afterValue: `${combinedMatches.length} match(es) returned [${listsChecked.join(', ')}]`,
      reason: `Env: ${state.bridgerEnvironment} | Mode: ${effectiveMode} | Subject: ${subjectName}`,
    });
    res.json({
      environment: state.bridgerEnvironment,
      screeningMode: effectiveMode,
      listsChecked,
      profile: getBridgerConnectorProfile(state.bridgerEnvironment),
      warnings,
      job,
      matches: combinedMatches,
    });
  });

  app.get('/api/integrations/supabase/health', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, GC, or Auditor can inspect database connectivity health.' });
    }
    const status = await checkSupabaseConnectivity();
    res.json(status);
  });

  app.post('/api/integrations/supabase/reconnect', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only IT Admin, Compliance/MLRO, or GC can trigger a database reconnect.' });
    }
    const ok = await runDbReconnectAttempt();
    res.status(ok ? 200 : 503).json({ ok, ...getDbStatus() });
  });

  app.get('/api/integrations/imanage/health', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
        'finance',
        'conflicts_analyst',
        'conflicts_counsel',
        'read_only_auditor',
      ])
    ) {
      return res.status(403).json({ error: 'Not authorized to probe iManage Cloud connectivity.' });
    }
    const report = await probeIManageCloudConnectivity();
    res.json(report);
  });

  app.get('/api/integrations/sharepoint/health', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
        'finance',
        'conflicts_analyst',
        'conflicts_counsel',
        'read_only_auditor',
      ])
    ) {
      return res.status(403).json({ error: 'Not authorized to probe SharePoint Online connectivity.' });
    }
    const report = await probeSharePointConnectivity();
    res.json(report);
  });

  app.post('/api/delegations', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const toUser = state.personas.find((u) => u.id === req.body.toUserId);
    if (!toUser) return res.status(404).json({ error: 'Delegate user not found' });
    if (toUser.id === user.id) return res.status(400).json({ error: 'Cannot delegate authority to yourself.' });

    const startsAt = req.body.startsAt
      ? new Date(req.body.startsAt).toISOString()
      : new Date().toISOString();
    const expiresAt = req.body.expiresAt
      ? new Date(req.body.expiresAt).toISOString()
      : new Date(Date.now() + 7 * 86400 * 1000).toISOString();
    if (new Date(expiresAt).getTime() <= new Date(startsAt).getTime()) {
      return res.status(400).json({ error: 'Delegation expiry must be after start date.' });
    }

    const rule: DelegationRule = {
      id: `del-${String(state.delegations.length + 1).padStart(3, '0')}`,
      fromUserId: user.id,
      fromUserName: user.name,
      toUserId: toUser.id,
      toUserName: toUser.name,
      scope: String(req.body.scope || 'Approvals & Reviews'),
      reason: req.body.reason || 'Temporary coverage delegation',
      startsAt,
      expiresAt,
      active: true,
    };
    state.delegations.unshift(rule);
    await saveDelegationDb(user, rule).catch(() => {});
    await recordAudit(req, user, {
      action: 'DELEGATION_CREATED',
      objectType: 'DelegationRule',
      objectId: rule.id,
      afterValue: `${user.name} -> ${toUser.name} (${rule.startsAt} to ${rule.expiresAt})`,
      reason: rule.reason,
    });
    res.status(201).json(rule);
  });

  // -------------------------------------------------------------------------
  // Phase 1 Governance Routes: Queue Claiming, Settings, Break-Glass, Audit Verify, Recertification
  // -------------------------------------------------------------------------

  app.post('/api/requests/:id/claim', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!state.complianceSettings.personalTaskClaimingEnabled) {
      return res.status(400).json({ error: 'Personal Task Claiming is currently disabled in Compliance Settings.' });
    }
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Ethical Wall / RLS policy.' });
    }
    if (target.claimedByUserId && target.claimedByUserId !== user.id && !userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'conflicts_counsel'])) {
      return res.status(409).json({ error: `Already claimed by ${target.claimedByName}.` });
    }

    const now = new Date().toISOString();
    target.claimedByUserId = user.id;
    target.claimedByName = user.name;
    target.claimedAt = now;
    await updateRequestClaimDb(user, target.id, user.id, user.name, now).catch(() => {});
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'QUEUE_TASK_CLAIMED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `Claimed by ${user.name} (${user.roleLabel})`,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/release', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    if (target.claimedByUserId && target.claimedByUserId !== user.id && !userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'conflicts_counsel'])) {
      return res.status(403).json({ error: 'Only the claiming analyst or Compliance/GC supervisor can release this item.' });
    }

    const prevOwner = target.claimedByName;
    target.claimedByUserId = undefined;
    target.claimedByName = undefined;
    target.claimedAt = undefined;
    await updateRequestClaimDb(user, target.id, null, null, null).catch(() => {});
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'QUEUE_TASK_RELEASED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      beforeValue: prevOwner,
      afterValue: 'Unassigned in shared queue',
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/settings/compliance', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'manage_compliance_settings', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. You do not have permission to modify global governance toggles.' });
    }
    const prev = { ...state.complianceSettings };
    const next: ComplianceSettings = {
      fourEyesReviewEnabled:
        typeof req.body?.fourEyesReviewEnabled === 'boolean'
          ? req.body.fourEyesReviewEnabled
          : prev.fourEyesReviewEnabled,
      personalTaskClaimingEnabled:
        typeof req.body?.personalTaskClaimingEnabled === 'boolean'
          ? req.body.personalTaskClaimingEnabled
          : prev.personalTaskClaimingEnabled,
      urgentOpeningHoursCap:
        typeof req.body?.urgentOpeningHoursCap === 'number' && req.body.urgentOpeningHoursCap > 0
          ? req.body.urgentOpeningHoursCap
          : prev.urgentOpeningHoursCap,
      strictMlroIsolation:
        typeof req.body?.strictMlroIsolation === 'boolean'
          ? req.body.strictMlroIsolation
          : prev.strictMlroIsolation,
      showArabicFields:
        typeof req.body?.showArabicFields === 'boolean'
          ? req.body.showArabicFields
          : Boolean(prev.showArabicFields),
      screeningMode: prev.screeningMode ?? 'hybrid',
      sanctionsMatchThreshold: prev.sanctionsMatchThreshold ?? 82,
      ofacMatchThreshold: prev.ofacMatchThreshold ?? 88,
      includeOfacInLocal: prev.includeOfacInLocal ?? true,
      sanctionsMaxStaleHours: prev.sanctionsMaxStaleHours ?? 48,
      sanctionsAutoSyncEnabled: prev.sanctionsAutoSyncEnabled ?? true,
      sanctionsAutoSyncHourGst: prev.sanctionsAutoSyncHourGst ?? 2,
      sanctionsFeedUrls: prev.sanctionsFeedUrls,
      updatedBy: user.name,
      updatedAt: new Date().toISOString(),
    };
    state.complianceSettings = next;
    await saveComplianceSettingsDb(user, next).catch(() => {});
    await recordAudit(req, user, {
      action: 'COMPLIANCE_GOVERNANCE_SETTINGS_UPDATED',
      objectType: 'ComplianceSettings',
      objectId: 'default',
      beforeValue: `Four-Eyes: ${prev.fourEyesReviewEnabled} | Queue Claiming: ${prev.personalTaskClaimingEnabled} | Arabic UI: ${Boolean(prev.showArabicFields)}`,
      afterValue: `Four-Eyes: ${next.fourEyesReviewEnabled} | Queue Claiming: ${next.personalTaskClaimingEnabled} | Arabic UI: ${Boolean(next.showArabicFields)}`,
      reason: req.body?.reason || 'Global compliance governance configuration update',
    });
    res.json(next);
  });

  // ---------------------------------------------------------------------------
  // Local Sanctions Lists (UN Consolidated XML + UAE Local EOCN) & Overnight Sync
  // ---------------------------------------------------------------------------
  app.get('/api/sanctions/status', async (req: Request, res: Response) => {
    getActiveUser(req);
    const overview = await getSanctionsOverview(state.complianceSettings);
    res.json(overview);
  });

  app.post('/api/admin/sanctions/settings', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, General Counsel, or IT Admin may change screening rules.' });
    }
    const prev = { ...state.complianceSettings };
    const rawMode = String(req.body?.screeningMode ?? prev.screeningMode ?? 'hybrid');
    const screeningMode: 'hybrid' | 'bridger_only' | 'local_lists_only' =
      rawMode === 'bridger_only' || rawMode === 'local_lists_only' || rawMode === 'hybrid'
        ? rawMode
        : 'hybrid';
    const nextThreshold = Number(req.body?.matchThreshold);
    const nextOfacThreshold = Number(req.body?.ofacMatchThreshold);
    const nextStale = Number(req.body?.maxStaleHours);
    const nextHour = Number(req.body?.autoSyncHourGst);

    const next: ComplianceSettings = {
      ...prev,
      screeningMode,
      sanctionsMatchThreshold:
        Number.isFinite(nextThreshold) && nextThreshold >= 60 && nextThreshold <= 100
          ? Math.round(nextThreshold)
          : (prev.sanctionsMatchThreshold ?? 82),
      ofacMatchThreshold:
        Number.isFinite(nextOfacThreshold) && nextOfacThreshold >= 60 && nextOfacThreshold <= 100
          ? Math.round(nextOfacThreshold)
          : (prev.ofacMatchThreshold ?? 88),
      includeOfacInLocal:
        typeof req.body?.includeOfacInLocal === 'boolean'
          ? req.body.includeOfacInLocal
          : (prev.includeOfacInLocal ?? true),
      sanctionsMaxStaleHours:
        Number.isFinite(nextStale) && nextStale >= 12 && nextStale <= 720
          ? Math.round(nextStale)
          : (prev.sanctionsMaxStaleHours ?? 48),
      sanctionsAutoSyncEnabled:
        typeof req.body?.autoSyncEnabled === 'boolean'
          ? req.body.autoSyncEnabled
          : (prev.sanctionsAutoSyncEnabled ?? true),
      sanctionsAutoSyncHourGst:
        Number.isFinite(nextHour) && nextHour >= 0 && nextHour <= 23
          ? Math.floor(nextHour)
          : (prev.sanctionsAutoSyncHourGst ?? 2),
      updatedBy: user.name,
      updatedAt: new Date().toISOString(),
    };
    state.complianceSettings = next;
    await saveComplianceSettingsDb(user, next).catch(() => {});
    await recordAudit(req, user, {
      action: 'SANCTIONS_SCREENING_RULE_UPDATED',
      objectType: 'ComplianceSettings',
      objectId: 'sanctions-rule',
      beforeValue: `mode=${prev.screeningMode ?? 'hybrid'} threshold=${prev.sanctionsMatchThreshold ?? 82} ofac=${prev.ofacMatchThreshold ?? 88}/${prev.includeOfacInLocal ?? true} autoSync=${prev.sanctionsAutoSyncEnabled ?? true}@${prev.sanctionsAutoSyncHourGst ?? 2}GST`,
      afterValue: `mode=${next.screeningMode} threshold=${next.sanctionsMatchThreshold} ofac=${next.ofacMatchThreshold}/${next.includeOfacInLocal} autoSync=${next.sanctionsAutoSyncEnabled}@${next.sanctionsAutoSyncHourGst}GST`,
    });
    res.json(await getSanctionsOverview(next));
  });

  app.post('/api/admin/sanctions/urls', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({
        error: 'Only Compliance/MLRO, General Counsel, or IT Admin may edit sanctions feed URLs.',
      });
    }
    const ALLOWED_KEYS = ['unConsolidated', 'uaeLocal', 'ofacSdn', 'ofacAlt', 'ofacAdd'] as const;
    const rawUrls = (req.body?.urls ?? {}) as Record<string, unknown>;
    const prevUrls = { ...(state.complianceSettings.sanctionsFeedUrls ?? {}) };
    const nextUrls: Record<string, string | undefined> = { ...prevUrls };

    const changedDescriptions: string[] = [];
    for (const key of ALLOWED_KEYS) {
      if (!(key in rawUrls)) continue;
      const val = rawUrls[key];
      if (val === null || val === undefined || String(val).trim() === '') {
        if (nextUrls[key]) {
          delete nextUrls[key];
          changedDescriptions.push(`${key}=default`);
        }
        continue;
      }
      const checked = await validateSanctionsFeedUrl(String(val));
      if (!checked.ok) {
        return res.status(400).json({ error: `${key}: ${checked.error}` });
      }
      if (nextUrls[key] !== checked.url) {
        nextUrls[key] = checked.url;
        changedDescriptions.push(`${key}=${checked.url}`);
      }
    }

    const next: ComplianceSettings = {
      ...state.complianceSettings,
      sanctionsFeedUrls: Object.keys(nextUrls).length > 0 ? nextUrls : undefined,
      updatedBy: user.name,
      updatedAt: new Date().toISOString(),
    };
    state.complianceSettings = next;
    await saveComplianceSettingsDb(user, next).catch(() => {});
    if (changedDescriptions.length > 0) {
      await recordAudit(req, user, {
        action: 'SANCTIONS_FEED_URL_UPDATED',
        objectType: 'ComplianceSettings',
        objectId: 'sanctions-feed-urls',
        beforeValue: JSON.stringify(prevUrls),
        afterValue: changedDescriptions.join(' | '),
      });
    }
    res.json(await getSanctionsOverview(next));
  });

  app.post('/api/admin/sanctions/sync', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin', 'kyc_analyst'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC Analyst, GC, or IT Admin may run sanctions list sync.' });
    }
    const rawSrc = String(req.body?.source ?? '');
    const source: 'un_consolidated' | 'uae_local' | 'ofac_sdn' =
      rawSrc === 'uae_local' || rawSrc === 'ofac_sdn' ? rawSrc : 'un_consolidated';
    const force = Boolean(req.body?.force);
    const run = await syncSanctionsFromUrl({
      source,
      triggerMode: 'manual',
      triggeredBy: user.name,
      force,
      settings: state.complianceSettings,
    });
    await recordAudit(req, user, {
      action: 'SANCTIONS_LIST_SYNCED',
      objectType: 'SanctionsList',
      objectId: source,
      afterValue: `status=${run.status} active=${run.activeTotal} +${run.addedCount}/~${run.updatedCount}/-${run.removedCount}${run.errorMessage ? ` err=${run.errorMessage.slice(0, 120)}` : ''}`,
    });
    res.status(run.status === 'failed' ? 502 : 200).json({
      ...(run.status === 'failed'
        ? { error: run.errorMessage || `Failed to sync ${source} feed.` }
        : {}),
      run,
      overview: await getSanctionsOverview(state.complianceSettings),
    });
  });

  app.post('/api/admin/sanctions/upload', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin', 'kyc_analyst'])) {
      return res.status(403).json({ error: 'Only Compliance, KYC Analyst, GC, or IT Admin may upload sanctions list files.' });
    }
    const rawSrc = String(req.body?.source ?? '');
    const source: 'un_consolidated' | 'uae_local' | 'ofac_sdn' =
      rawSrc === 'un_consolidated' || rawSrc === 'ofac_sdn' ? rawSrc : 'uae_local';
    const fileName = String(req.body?.fileName ?? 'eocn-list.xlsx');
    const contentBase64 = String(req.body?.contentBase64 ?? '');
    const allowLargeDrop = Boolean(req.body?.allowLargeDrop);
    const run = await syncSanctionsFromUpload({
      source,
      fileName,
      contentBase64,
      triggeredBy: user.name,
      allowLargeDrop,
    });
    await recordAudit(req, user, {
      action: 'SANCTIONS_LIST_UPLOADED',
      objectType: 'SanctionsList',
      objectId: `${source}:${fileName}`,
      afterValue: `status=${run.status} active=${run.activeTotal} +${run.addedCount}/~${run.updatedCount}/-${run.removedCount}`,
    });
    res.status(run.status === 'failed' ? 400 : 200).json({
      ...(run.status === 'failed'
        ? { error: run.errorMessage || `Failed to parse uploaded file "${fileName}".` }
        : {}),
      run,
      overview: await getSanctionsOverview(state.complianceSettings),
    });
  });

  // Machine-to-machine webhook enabling automated nightly UAE EOCN PDF pushes from a UAE-region server/PC
  // Protected by server-side SANCTIONS_PUSH_TOKEN checked with constant-time comparison (fail-closed).
  app.post(
    '/api/integrations/sanctions/uae-push',
    express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '12mb' }),
    async (req: Request, res: Response) => {
      const configuredToken = (process.env.SANCTIONS_PUSH_TOKEN || '').trim();
      if (!configuredToken) {
        return res.status(503).json({
          error: 'Automated UAE push webhook is not configured. Set SANCTIONS_PUSH_TOKEN in server environment secrets first.',
        });
      }
      const providedHeader = String(req.headers['x-sanctions-push-token'] ?? '').trim();
      const expectedBuf = Buffer.from(configuredToken, 'utf8');
      const providedBuf = Buffer.from(providedHeader, 'utf8');
      if (
        expectedBuf.length === 0 ||
        providedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return res.status(401).json({ error: 'Invalid or missing X-Sanctions-Push-Token header.' });
      }

      let fileName = String(req.headers['x-file-name'] ?? 'uae-eocn-list.pdf');
      let contentBase64 = '';
      let allowLargeDrop = false;

      if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        contentBase64 = req.body.toString('base64');
      } else if (req.body && typeof req.body === 'object') {
        const b = req.body as { fileName?: unknown; contentBase64?: unknown; allowLargeDrop?: unknown };
        if (typeof b.fileName === 'string' && b.fileName.trim()) fileName = b.fileName.trim();
        if (typeof b.contentBase64 === 'string') contentBase64 = b.contentBase64;
        allowLargeDrop = Boolean(b.allowLargeDrop);
      }

      if (!contentBase64) {
        return res.status(400).json({ error: 'Send raw PDF bytes (application/pdf) or JSON { fileName, contentBase64 }.' });
      }

      const run = await syncSanctionsFromUpload({
        source: 'uae_local',
        fileName,
        contentBase64,
        triggeredBy: 'Automated UAE Push Webhook',
        triggerMode: 'nightly',
        skipIfHashMatches: true,
        allowLargeDrop,
      });

      const systemActor: UserPersona = {
        id: 'usr-uae-push-webhook',
        name: 'Automated UAE Push Webhook',
        email: 'sanctions-sync@system.local',
        role: 'it_admin',
        roleLabel: 'IT Admin (System Webhook)',
        department: 'Compliance Automation',
        practice: 'Firm Operations',
        office: 'Dubai',
        entraObjectId: 'system-uae-push-webhook',
        mfaVerified: true,
        active: true,
      };
      await recordAudit(req, systemActor, {
        action: 'SANCTIONS_LIST_AUTO_PUSHED',
        objectType: 'SanctionsList',
        objectId: `uae_local:${fileName}`,
        afterValue: `status=${run.status} active=${run.activeTotal} +${run.addedCount}/~${run.updatedCount}/-${run.removedCount}`,
      });

      res.status(run.status === 'failed' ? 400 : 200).json({
        ...(run.status === 'failed'
          ? { error: run.errorMessage || 'Failed to parse pushed UAE EOCN file.' }
          : {}),
        run,
        overview: await getSanctionsOverview(state.complianceSettings),
      });
    }
  );

  app.post('/api/admin/sanctions/search', async (req: Request, res: Response) => {
    getActiveUser(req);
    const query = String(req.body?.query ?? '').trim();
    const rawSource = String(req.body?.source ?? '');
    const source =
      rawSource === 'uae_local' || rawSource === 'un_consolidated' || rawSource === 'ofac_sdn'
        ? rawSource
        : undefined;
    const threshold =
      Number.isFinite(Number(req.body?.threshold))
        ? Number(req.body.threshold)
        : (state.complianceSettings.sanctionsMatchThreshold ?? 82);
    const ofacThreshold =
      Number.isFinite(Number(req.body?.ofacThreshold))
        ? Number(req.body.ofacThreshold)
        : (state.complianceSettings.ofacMatchThreshold ?? 88);
    const hits = await searchSanctionsEntries({ query, source, threshold, ofacThreshold, limit: 15 });
    res.json({ query, threshold, ofacThreshold, hits });
  });

  startSanctionsNightlyScheduler(() => state.complianceSettings);

  app.post('/api/break-glass', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const { targetRequestId, reason, durationMinutes } = req.body ?? {};
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ error: 'Break-Glass access requires a documented emergency justification.' });
    }
    const target = state.requests.find((r) => r.id === targetRequestId);
    if (!target) return res.status(404).json({ error: 'Target intake request not found.' });

    const walled = isUserWalledOut(user, target, state.ethicalWalls, state.breakGlassRequests);
    const bg: BreakGlassRequest = {
      id: `bg-${String(state.breakGlassRequests.length + 1).padStart(3, '0')}`,
      requesterId: user.id,
      requesterName: user.name,
      requesterRole: user.role,
      targetRequestId: target.id,
      targetReference: target.referenceNumber,
      reason: String(reason).trim(),
      durationMinutes: Number(durationMinutes || 120),
      status: 'pending_second_approval',
      requiresGcForWall: walled,
      gcApproved: false,
      highPriorityAlertSent: true,
      createdAt: new Date().toISOString(),
    };
    state.breakGlassRequests.unshift(bg);
    await saveBreakGlassDb(user, bg, true).catch(() => {});

    // Generate high-priority alert to Compliance
    state.monitoringAlerts.unshift({
      id: `mon-bg-${Date.now().toString().slice(-4)}`,
      requestId: target.id,
      matterNumber: target.threeEMatterNumber ?? target.referenceNumber,
      clientName: target.title,
      alertType: 'adverse_media',
      severity: 'high',
      description: `HIGH-PRIORITY BREAK-GLASS REQUEST by ${user.name} (${user.roleLabel})${walled ? ' [ETHICAL WALL OVERRIDE — GC REQUIRED]' : ''}: ${bg.reason}`,
      triggeredAt: bg.createdAt,
      dueDate: bg.createdAt.slice(0, 10),
      status: 'open',
    });

    await recordAudit(req, user, {
      action: 'BREAK_GLASS_REQUESTED',
      objectType: 'BreakGlassRequest',
      objectId: `${bg.id} (${target.referenceNumber})`,
      afterValue: `Duration ${bg.durationMinutes}m | Ethical Wall Blocked: ${walled}`,
      reason: bg.reason,
    });
    res.status(201).json(bg);
  });

  app.post('/api/break-glass/:id/decide', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const bg = state.breakGlassRequests.find((b) => b.id === req.params.id);
    if (!bg) return res.status(404).json({ error: 'Break-Glass request not found.' });

    if (bg.requesterId === user.id) {
      return res.status(403).json({ error: 'Second-person control: Requester cannot approve their own Break-Glass request.' });
    }

    const decision = req.body?.decision === 'reject' ? 'rejected' : 'approved_active';
    if (decision === 'approved_active') {
      if (bg.requiresGcForWall && !userHasRole(user, 'general_counsel')) {
        await recordAudit(req, user, {
          action: 'BREAK_GLASS_WALL_OVERRIDE_BLOCKED',
          objectType: 'BreakGlassRequest',
          objectId: bg.id,
          reason: `${user.roleLabel} attempted to approve Break-Glass over an active legal Ethical Wall (requires General Counsel).`,
        });
        return res.status(403).json({
          error: 'Programmatic Wall Guard: Break-Glass cannot override a legal Ethical Wall without General Counsel approval.',
        });
      }
      if (!userHasAnyRole(user, ['general_counsel', 'compliance_mlro'])) {
        return res.status(403).json({ error: 'Only General Counsel or Compliance Officer / MLRO can approve Break-Glass access.' });
      }
    }

    const now = new Date();
    bg.status = decision;
    bg.approverId = user.id;
    bg.approverName = user.name;
    bg.approverRole = user.role;
    bg.approvedAt = now.toISOString();
    if (decision === 'approved_active') {
      bg.expiresAt = new Date(now.getTime() + bg.durationMinutes * 60 * 1000).toISOString();
      bg.gcApproved = userHasRole(user, 'general_counsel');
    }
    await saveBreakGlassDb(user, bg, false).catch(() => {});
    await recordAudit(req, user, {
      action: decision === 'approved_active' ? 'BREAK_GLASS_APPROVED' : 'BREAK_GLASS_REJECTED',
      objectType: 'BreakGlassRequest',
      objectId: `${bg.id} (${bg.targetReference})`,
      afterValue: decision === 'approved_active' ? `Active until ${bg.expiresAt}` : 'Rejected',
      reason: req.body?.reason || bg.reason,
    });
    res.json(bg);
  });

  app.post('/api/audit/verify', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const dbResult = await verifyAuditChainDb(user);
    const memResult = verifyAuditChain(state.auditLog);
    const result = dbResult ?? { ...memResult, source: 'memory' as const };
    res.json({
      ...result,
      verifiedAtUtc: new Date().toISOString(),
    });
  });

  app.post('/api/security/rls-probe', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, GC, IT Admin, or Auditor can run live PostgreSQL RLS verification.' });
    }
    const probe = await runRlsSelfTestDb(state.personas);
    await recordAudit(req, user, {
      action: 'POSTGRES_RLS_VERIFICATION_EXECUTED',
      objectType: 'SecurityPolicy',
      objectId: 'supabase-rls',
      afterValue: probe.ok ? 'All PostgreSQL RLS & immutability checks passed' : `Issue detected: ${probe.error}`,
    });
    res.json(probe);
  });

  app.post('/api/security/recertifications/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Only Compliance/MLRO, General Counsel, or IT Admin can record Quarterly Access Recertification.' });
    }
    const rec = state.accessRecertifications.find((r) => r.id === req.params.id);
    if (!rec) return res.status(404).json({ error: 'Recertification record not found.' });

    const nextStatus = req.body?.status === 'revoked_flagged' ? 'revoked_flagged' : 'certified';
    rec.status = nextStatus;
    rec.reviewerId = user.id;
    rec.reviewerName = user.name;
    rec.notes = req.body?.notes || (nextStatus === 'certified' ? 'Access & wall compliance confirmed.' : 'Access flagged for removal.');
    rec.reviewedAt = new Date().toISOString();

    await updateRecertificationDb(user, rec).catch(() => {});
    await recordAudit(req, user, {
      action: 'ACCESS_RECERTIFICATION_RECORDED',
      objectType: 'AccessRecertification',
      objectId: `${rec.quarter}/${rec.userId}`,
      afterValue: `${rec.userName} (${rec.userRole}) -> ${rec.status}`,
      reason: rec.notes,
    });
    res.json(rec);
  });

  // -------------------------------------------------------------------------
  // Phase 2: Canonical Parties, Corporate Tree, Dedup Queue & 3E Sync Endpoints
  // -------------------------------------------------------------------------

  app.post('/api/parties', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditor cannot create canonical party records.' });
    }
    const body = req.body as {
      nameEn?: string;
      nameAr?: string;
      clientType?: PartyRecord['clientType'];
      country?: string;
      nationalityOrIncorporation?: string;
      industry?: string;
      aliases?: string[];
      formerNames?: string[];
      tradingNames?: string[];
      transliterationVariants?: string[];
      emiratesId?: string;
      passportNumber?: string;
      tradeLicense?: string;
      lei?: string;
      duns?: string;
      issuingJurisdiction?: string;
      threeEPartyId?: string;
      ownershipComplexity?: PartyRecord['ownershipComplexity'];
    };

    if (!body.nameEn?.trim()) {
      return res.status(400).json({ error: 'English party name (nameEn) is required.' });
    }

    const clientType = body.clientType ?? 'private_company';
    const mappedPartyType: PartyRecord['partyType'] =
      clientType === 'individual'
        ? 'individual'
        : clientType === 'government'
          ? 'government'
          : clientType === 'trust_foundation_layered'
            ? 'trust_foundation'
            : 'company';

    const newParty: PartyRecord = {
      id: `pty-${String(state.parties.length + 1).padStart(3, '0')}-${crypto.randomUUID().slice(0, 4)}`,
      threeEPartyId: body.threeEPartyId?.trim() || undefined,
      nameEn: body.nameEn.trim(),
      nameAr: body.nameAr?.trim() || undefined,
      aliases: (body.aliases ?? []).map((x) => x.trim()).filter(Boolean),
      formerNames: (body.formerNames ?? []).map((x) => x.trim()).filter(Boolean),
      tradingNames: (body.tradingNames ?? []).map((x) => x.trim()).filter(Boolean),
      transliterationVariants: (body.transliterationVariants ?? []).map((x) => x.trim()).filter(Boolean),
      partyType: mappedPartyType,
      clientType,
      identifiers: {
        emiratesId: body.emiratesId?.trim() || undefined,
        emiratesIdOrNationalId: body.emiratesId?.trim() || undefined,
        passportNumber: body.passportNumber?.trim() || undefined,
        tradeLicense: body.tradeLicense?.trim() || undefined,
        tradeLicenseOrPassport: body.tradeLicense?.trim() || body.passportNumber?.trim() || undefined,
        lei: body.lei?.trim() || undefined,
        duns: body.duns?.trim() || undefined,
        issuingJurisdiction: body.issuingJurisdiction?.trim() || undefined,
      },
      country: body.country?.trim() || 'UAE (Onshore)',
      nationalityOrIncorporation: body.nationalityOrIncorporation?.trim() || body.country?.trim() || 'UAE',
      industry: body.industry?.trim() || 'General Commercial',
      industryRisk: 'standard',
      countryRisk: 'standard',
      ownersAndDirectors: [],
      ownershipComplexity: body.ownershipComplexity ?? (clientType === 'trust_foundation_layered' ? 'trust_nominee' : 'simple'),
      lastUpdatedAt: new Date().toISOString(),
      lastUpdatedBy: user.name,
      source: 'Canonical Parties Directory',
    };

    state.parties.push(newParty);
    await assignNbiArchiveCodeIdempotent(newParty, getActiveDbPool(), state.parties);
    const partyFolderPath = buildNbiSharePointFolderPath({
      nbiArchiveCode: newParty.nbiArchiveCode!,
      clientNo: newParty.threeEPartyId || null,
      requestCode: newParty.id,
      year: new Date().getUTCFullYear(),
    });
    newParty.sharePointFolderPath = partyFolderPath;
    newParty.sharePointFolderUrl = buildSharePointFolderWebUrl(partyFolderPath);
    await upsertPartyDb(user, newParty).catch((e) => console.error('upsertPartyDb:', e));
    await recordAudit(req, user, {
      action: 'PARTY_RECORD_CREATED',
      objectType: 'Party',
      objectId: newParty.id,
      afterValue: `${newParty.nbiArchiveCode} · ${newParty.nameEn}${newParty.nameAr ? ` (${newParty.nameAr})` : ''} · ${clientType} · ${newParty.country} · ${partyFolderPath}`,
      reason: 'Canonical bilingual party entry added with sequential NBI-Arc folder code',
    });

    res.status(201).json(newParty);
  });

  app.post('/api/parties/:id/relationships', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (isReadOnlyAuditorOnly(user)) {
      return res.status(403).json({ error: 'Read-only auditor cannot modify corporate family graphs.' });
    }
    const subjectParty = state.parties.find((p) => p.id === req.params.id);
    if (!subjectParty) {
      return res.status(404).json({ error: 'Subject party not found.' });
    }

    const body = req.body as {
      relatedPartyId?: string;
      relatedNameEn?: string;
      relatedNameAr?: string;
      relationshipRole?: PartyRelationship['relationshipRole'];
      ownershipPct?: number;
      nationalityOrJurisdiction?: string;
      effectiveFrom?: string;
      verificationStatus?: PartyRelationship['verificationStatus'];
      verificationSource?: PartyRelationship['verificationSource'];
      pepStatus?: PartyRelationship['pepStatus'];
      supersedeExisting?: boolean;
    };

    if (!body.relatedNameEn?.trim() || !body.relationshipRole) {
      return res.status(400).json({ error: 'relatedNameEn and relationshipRole are required.' });
    }

    const existingForSame = state.partyRelationships.filter(
      (r) =>
        r.subjectPartyId === subjectParty.id &&
        !r.isHistorical &&
        r.relatedNameEn.toLowerCase() === body.relatedNameEn!.trim().toLowerCase() &&
        r.relationshipRole === body.relationshipRole
    );

    const supersededIds: string[] = [];
    let nextVersion = 1;
    if (existingForSame.length > 0) {
      nextVersion = Math.max(...existingForSame.map((e) => e.version)) + 1;
      if (body.supersedeExisting !== false) {
        const today = new Date().toISOString().slice(0, 10);
        for (const old of existingForSame) {
          old.isHistorical = true;
          old.effectiveTo = old.effectiveTo ?? today;
          supersededIds.push(old.id);
        }
      }
    }

    const pct = body.ownershipPct !== undefined && body.ownershipPct !== null && !Number.isNaN(Number(body.ownershipPct))
      ? Number(body.ownershipPct)
      : undefined;
    const isUboAbove25 =
      (pct !== undefined && pct >= 25) || body.relationshipRole === 'beneficial_owner';
    const isFallback = body.relationshipRole === 'senior_managing_official';
    const verStatus = body.verificationStatus ?? 'unverified';

    const newRel: PartyRelationship = {
      id: `prel-${crypto.randomUUID().slice(0, 8)}`,
      subjectPartyId: subjectParty.id,
      relatedPartyId: body.relatedPartyId || undefined,
      relatedNameEn: body.relatedNameEn.trim(),
      relatedNameAr: body.relatedNameAr?.trim() || undefined,
      relationshipRole: body.relationshipRole,
      ownershipPct: pct,
      isUboAbove25Threshold: isUboAbove25,
      isSeniorOfficialFallback: isFallback,
      nationalityOrJurisdiction: body.nationalityOrJurisdiction?.trim() || 'UAE',
      effectiveFrom: body.effectiveFrom || new Date().toISOString().slice(0, 10),
      version: nextVersion,
      isHistorical: false,
      verificationStatus: verStatus,
      verificationSource: body.verificationSource ?? 'Intake_Form',
      reviewerId: verStatus === 'verified' ? user.id : undefined,
      reviewerName: verStatus === 'verified' ? user.name : undefined,
      reviewedAt: verStatus === 'verified' ? new Date().toISOString() : undefined,
      pepStatus: body.pepStatus ?? 'none',
    };

    state.partyRelationships.push(newRel);
    subjectParty.ownersAndDirectors.push({
      id: `own-${crypto.randomUUID().slice(0, 6)}`,
      nameEn: newRel.relatedNameEn,
      nameAr: newRel.relatedNameAr,
      ownershipPct: newRel.ownershipPct,
      role:
        newRel.relationshipRole === 'senior_managing_official'
          ? 'senior_official_fallback'
          : newRel.relationshipRole === 'director'
            ? 'director'
            : newRel.relationshipRole === 'parent_company'
              ? 'parent_company'
              : newRel.relationshipRole === 'subsidiary'
                ? 'subsidiary'
                : 'ubo',
      nationalityOrCountry: newRel.nationalityOrJurisdiction,
      verified: newRel.verificationStatus === 'verified',
      pepStatus: newRel.pepStatus,
    });
    subjectParty.lastUpdatedAt = new Date().toISOString();
    subjectParty.lastUpdatedBy = user.name;

    await insertPartyRelationshipDb(user, newRel, supersededIds).catch((e) => console.error('insertPartyRelationshipDb:', e));
    await upsertPartyDb(user, subjectParty).catch((e) => console.error('upsertPartyDb:', e));
    await recordAudit(req, user, {
      action: 'PARTY_RELATIONSHIP_ADDED',
      objectType: 'PartyRelationship',
      objectId: `${subjectParty.id}/${newRel.id}`,
      afterValue: `${newRel.relatedNameEn} (${newRel.relationshipRole}${pct !== undefined ? ` ${pct}%` : ''}) · v${newRel.version} · ${newRel.verificationSource}`,
      reason: 'Corporate family & UBO ownership graph updated',
    });

    res.status(201).json(newRel);
  });

  app.post('/api/parties/:id/relationships/:relId/verify', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['kyc_analyst', 'compliance_mlro', 'conflicts_analyst', 'conflicts_counsel', 'general_counsel'])) {
      return res.status(403).json({ error: 'Only KYC/Compliance/Conflicts personnel can verify ownership links.' });
    }
    const rel = state.partyRelationships.find(
      (r) => r.id === req.params.relId && r.subjectPartyId === req.params.id
    );
    if (!rel) {
      return res.status(404).json({ error: 'Party relationship not found.' });
    }

    const body = req.body as {
      verificationStatus?: PartyRelationship['verificationStatus'];
      verificationSource?: PartyRelationship['verificationSource'];
    };
    const before = `${rel.verificationStatus} (${rel.verificationSource})`;
    rel.verificationStatus = body.verificationStatus ?? 'verified';
    if (body.verificationSource) {
      rel.verificationSource = body.verificationSource;
    }
    rel.reviewerId = user.id;
    rel.reviewerName = user.name;
    rel.reviewedAt = new Date().toISOString();

    await insertPartyRelationshipDb(user, rel).catch((e) => console.error('verify rel db:', e));
    await recordAudit(req, user, {
      action: 'PARTY_OWNERSHIP_VERIFICATION_UPDATED',
      objectType: 'PartyRelationship',
      objectId: rel.id,
      beforeValue: before,
      afterValue: `${rel.verificationStatus} (${rel.verificationSource})`,
      reason: `Reviewed by ${user.name}`,
    });

    res.json(rel);
  });

  app.post('/api/parties/dedup/:id/decide', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['conflicts_analyst', 'conflicts_counsel', 'kyc_analyst', 'compliance_mlro', 'general_counsel', 'it_admin'])) {
      return res.status(403).json({ error: 'Insufficient role to adjudicate duplicate party records.' });
    }

    const body = req.body as {
      decision: 'merge' | 'dismiss';
      survivorPartyId?: string;
      notes?: string;
    };

    const allCandidates = detectDuplicatePartyCandidates(state.parties, state.dedupReviews);
    const candidate = allCandidates.find((c) => c.id === req.params.id);
    if (!candidate) {
      return res.status(404).json({ error: 'Duplicate candidate pair not found.' });
    }

    const now = new Date().toISOString();
    if (body.decision === 'dismiss') {
      candidate.status = 'dismissed';
      candidate.reviewedBy = user.name;
      candidate.reviewedAt = now;
      candidate.notes = body.notes?.trim() || 'Confirmed distinct legal/natural persons.';

      const idx = state.dedupReviews.findIndex((d) => d.id === candidate.id);
      if (idx >= 0) state.dedupReviews[idx] = candidate;
      else state.dedupReviews.unshift(candidate);

      await saveDedupDecisionDb(user, candidate).catch((e) => console.error('saveDedupDecisionDb:', e));
      await recordAudit(req, user, {
        action: 'PARTY_DEDUP_DISMISSED',
        objectType: 'DuplicatePartyCandidate',
        objectId: candidate.id,
        afterValue: `${candidate.partyAId} vs ${candidate.partyBId} -> dismissed`,
        reason: candidate.notes,
      });

      return res.json({ candidate });
    }

    // Merge action: preserve all aliases, former names, Arabic variants, relationships & matter links
    const survivorId = body.survivorPartyId === candidate.partyBId ? candidate.partyBId : candidate.partyAId;
    const absorbedId = survivorId === candidate.partyAId ? candidate.partyBId : candidate.partyAId;
    const survivor = state.parties.find((p) => p.id === survivorId);
    const absorbed = state.parties.find((p) => p.id === absorbedId);
    if (!survivor || !absorbed) {
      return res.status(404).json({ error: 'Party records for merge could not be resolved.' });
    }

    const beforeSummary = `Survivor=${survivor.nameEn} (${survivor.id}), Absorbed=${absorbed.nameEn} (${absorbed.id})`;

    const dedupList = (arr: string[]) => Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean)));
    survivor.aliases = dedupList([
      ...survivor.aliases,
      absorbed.nameEn,
      ...(absorbed.nameAr ? [absorbed.nameAr] : []),
      ...absorbed.aliases,
    ]);
    survivor.formerNames = dedupList([...survivor.formerNames, ...absorbed.formerNames]);
    survivor.tradingNames = dedupList([...(survivor.tradingNames ?? []), ...(absorbed.tradingNames ?? [])]);
    survivor.transliterationVariants = dedupList([
      ...(survivor.transliterationVariants ?? []),
      ...(absorbed.transliterationVariants ?? []),
    ]);
    if (!survivor.nameAr && absorbed.nameAr) survivor.nameAr = absorbed.nameAr;
    if (!survivor.threeEPartyId && absorbed.threeEPartyId) survivor.threeEPartyId = absorbed.threeEPartyId;
    if (!survivor.identifiers.lei && absorbed.identifiers.lei) survivor.identifiers.lei = absorbed.identifiers.lei;
    if (!survivor.identifiers.duns && absorbed.identifiers.duns) survivor.identifiers.duns = absorbed.identifiers.duns;
    if (!survivor.identifiers.emiratesId && absorbed.identifiers.emiratesId) {
      survivor.identifiers.emiratesId = absorbed.identifiers.emiratesId;
      survivor.identifiers.emiratesIdOrNationalId = absorbed.identifiers.emiratesId;
    }
    survivor.lastUpdatedAt = now;
    survivor.lastUpdatedBy = user.name;

    absorbed.isMerged = true;
    absorbed.mergedIntoPartyId = survivor.id;
    absorbed.lastUpdatedAt = now;
    absorbed.lastUpdatedBy = user.name;

    // Re-link relationships & request party links to survivor
    for (const rel of state.partyRelationships) {
      if (rel.subjectPartyId === absorbed.id) rel.subjectPartyId = survivor.id;
      if (rel.relatedPartyId === absorbed.id) rel.relatedPartyId = survivor.id;
    }
    for (const reqItem of state.requests) {
      let updated = false;
      for (const link of reqItem.parties) {
        if (link.partyId === absorbed.id) {
          link.partyId = survivor.id;
          updated = true;
        }
      }
      if (updated) {
        await saveRequestDb(user, reqItem).catch(() => {});
      }
    }

    candidate.status = 'merged';
    candidate.reviewedBy = user.name;
    candidate.reviewedAt = now;
    candidate.notes = body.notes?.trim() || `Merged ${absorbed.id} into canonical ${survivor.id}`;

    const idx = state.dedupReviews.findIndex((d) => d.id === candidate.id);
    if (idx >= 0) state.dedupReviews[idx] = candidate;
    else state.dedupReviews.unshift(candidate);

    await mergePartiesDb(user, survivor, absorbed).catch((e) => console.error('mergePartiesDb:', e));
    await saveDedupDecisionDb(user, candidate).catch((e) => console.error('saveDedupDecisionDb:', e));
    await recordAudit(req, user, {
      action: 'PARTY_RECORDS_MERGED',
      objectType: 'Party',
      objectId: survivor.id,
      beforeValue: beforeSummary,
      afterValue: `Canonical ${survivor.nameEn} preserved ${survivor.aliases.length} aliases; ${absorbed.id} archived`,
      reason: candidate.notes,
    });

    res.json({ candidate, survivor, absorbed });
  });

  interface ThreeESyncSummaryPayload {
    runRecord: ThreeESyncRunRecord;
    newlyImportedParties: number;
    discoveredEntitySets?: string[];
    liveFallbackReason?: string;
    syncType: 'full' | 'delta';
    localSyncMeta: ReturnType<typeof getLocalElite3ESyncMeta>;
    deltaStats?: {
      clientsInserted: number;
      clientsUpdated: number;
      mattersInserted: number;
      mattersUpdated: number;
      partiesInserted: number;
      partiesUpdated: number;
      timekeepersInserted: number;
      arInserted: number;
    };
    fetchedCounts: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    counts: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    syncResponse: {
      mode: string;
      warnings?: string[];
      error?: string;
      correlationId: string;
      syncedAtUtc: string;
    };
    linkedTables?: {
      listing: {
        ok: boolean;
        clients: number;
        persons: number;
        organizations: number;
        dbSaved: boolean;
        error?: string;
      };
      businessIntel: {
        ok: boolean;
        invoicesCommitted: number;
        matters: number;
        payors: number;
        sites: number;
        addresses: number;
        receipts: number;
        timecards: number;
        timecardEntityUsed?: string | null;
        error?: string;
      };
    };
    job: IntegrationJob;
  }

  const THREE_E_SYNC_ROLES: Role[] = [
    'it_admin',
    'compliance_mlro',
    'general_counsel',
    'finance',
    'conflicts_analyst',
    'conflicts_counsel',
    'kyc_analyst',
    'responsible_partner',
  ];

  const threeESyncStatus: {
    running: boolean;
    stage: 'catalog' | 'linked_tables' | 'completed' | null;
    syncType: 'full' | 'delta' | null;
    correlationId: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    triggeredBy: string | null;
    lastError: string | null;
    lastResult: ThreeESyncSummaryPayload | null;
  } = {
    running: false,
    stage: null,
    syncType: null,
    correlationId: null,
    startedAt: null,
    finishedAt: null,
    triggeredBy: null,
    lastError: null,
    lastResult: null,
  };

  async function executeThreeECatalogSync(params: {
    req: Request;
    user: UserPersona;
    idempotencyKey: string;
    correlationId: string;
    scope?: string;
    sinceUtc?: string;
    mode?: 'auto' | 'delta' | 'full';
  }): Promise<{ ok: true; statusCode: 200; summary: ThreeESyncSummaryPayload; fullCatalog: ThreeESyncResponse & { discoveredEntitySets?: string[] } } | { ok: false; statusCode: number; error: string; body: Record<string, unknown> }> {
    const { req, user, idempotencyKey, correlationId, scope, sinceUtc, mode } = params;
    const readiness = getElite3EPreviewReadiness();
    const useLiveODataPreview = state.vendorStatus.threeEAvailable && readiness.ready;
    const liveFallbackReason = !useLiveODataPreview
      ? !state.vendorStatus.threeEAvailable
        ? 'Elite 3E availability toggle is disabled.'
        : readiness.reason || 'Elite 3E OData Preview is not configured. Configure it in Audit, Security & Monitoring → Elite 3E Management.'
      : undefined;

    const priorLocalSnapshot = loadLocalElite3ECatalog();
    const priorLocalMeta = priorLocalSnapshot?.meta ?? getLocalElite3ESyncMeta();
    const effectiveSyncType: 'full' | 'delta' =
      mode === 'full' || !priorLocalMeta.hasLocalSnapshot ? 'full' : 'delta';

    threeESyncStatus.syncType = effectiveSyncType;
    threeESyncStatus.stage = 'catalog';

    if (!useLiveODataPreview) {
      const heldError =
        liveFallbackReason ||
        'Elite 3E OData Preview is not ready. Configure it in Audit, Security & Monitoring → Elite 3E Management.';
      const heldSyncResponse = {
        ok: false as const,
        mode: 'held_vendor_unavailable' as const,
        idempotencyKey,
        correlationId,
        syncedAtUtc: new Date().toISOString(),
        clients: [],
        matters: [],
        parties: [],
        timekeepers: [],
        offices: [],
        practices: [],
        arBilling: [],
        error: heldError,
      };
      const job = enqueueIntegrationJob(state.integrationJobs, {
        system: 'Elite 3E',
        operation: 'ReadSyncCatalog [held_vendor_unavailable] (Clients/Matters/Parties/Timekeepers/AR)',
        idempotencyKey,
        vendorAvailable: false,
      });
      const runRecord: ThreeESyncRunRecord = {
        id: `3esync-${crypto.randomUUID().slice(0, 8)}`,
        correlationId,
        idempotencyKey,
        resourceScope: `${effectiveSyncType}:${scope || 'clients,matters,parties,timekeepers,offices,practices,ar_billing'}`,
        status: 'held_vendor_unavailable',
        recordsSynced: 0,
        createdBy: user.name,
        createdAt: heldSyncResponse.syncedAtUtc,
      };
      state.threeESyncRuns.unshift(runRecord);
      await saveThreeESyncRunDb(user, runRecord, heldSyncResponse).catch((e) => console.error('saveThreeESyncRunDb:', e));
      await recordAudit(req, user, {
        action: 'INTEGRATION_3E_SYNC_HELD',
        objectType: 'IntegrationJob',
        objectId: job.id,
        afterValue: heldError,
        reason: 'Fail-closed policy applied (held_vendor_unavailable)',
        correlationId,
      });
      return {
        ok: false,
        statusCode: 503,
        error: heldError,
        body: { error: heldError, syncResponse: heldSyncResponse, runRecord, job },
      };
    }

    const rawSyncResponse = await syncFromElite3EODataPreview({
      idempotencyKey,
      correlationId,
      actorName: user.name,
      syncType: effectiveSyncType,
      sinceUtc,
      existingWatermarks: priorLocalMeta.watermarks,
      existingDeltaFields: priorLocalMeta.deltaFields,
      existingCatalog: priorLocalSnapshot
        ? {
            clients: priorLocalSnapshot.catalog.clients,
            matters: priorLocalSnapshot.catalog.matters,
            timekeepers: priorLocalSnapshot.catalog.timekeepers,
          }
        : undefined,
      existingIndexMaps: priorLocalSnapshot?.indexMaps,
    });

    const fetchedCounts = {
      clients: rawSyncResponse.clients.length,
      matters: rawSyncResponse.matters.length,
      parties: rawSyncResponse.parties.length,
      timekeepers: rawSyncResponse.timekeepers.length,
      offices: rawSyncResponse.offices.length,
      practices: rawSyncResponse.practices.length,
      arBilling: rawSyncResponse.arBilling.length,
    };

    const fetchedTotal =
      fetchedCounts.clients +
      fetchedCounts.matters +
      fetchedCounts.parties +
      fetchedCounts.timekeepers +
      fetchedCounts.arBilling;

    const job = enqueueIntegrationJob(state.integrationJobs, {
      system: 'Elite 3E',
      operation: `ReadSyncCatalog [${rawSyncResponse.mode}/${effectiveSyncType}] (Clients/Matters/Parties/Timekeepers/AR)`,
      idempotencyKey,
      vendorAvailable: rawSyncResponse.ok,
    });

    const runRecord: ThreeESyncRunRecord = {
      id: `3esync-${crypto.randomUUID().slice(0, 8)}`,
      correlationId: rawSyncResponse.correlationId,
      idempotencyKey: rawSyncResponse.idempotencyKey,
      resourceScope: `${effectiveSyncType}:${scope || 'clients,matters,parties,timekeepers,offices,practices,ar_billing'}`,
      status: rawSyncResponse.ok ? 'completed' : 'held_vendor_unavailable',
      recordsSynced: rawSyncResponse.ok ? fetchedTotal : 0,
      createdBy: user.name,
      createdAt: rawSyncResponse.syncedAtUtc,
    };
    state.threeESyncRuns.unshift(runRecord);
    const dbPayload =
      fetchedTotal > 2000
        ? {
            mode: rawSyncResponse.mode,
            syncType: effectiveSyncType,
            correlationId: rawSyncResponse.correlationId,
            syncedAtUtc: rawSyncResponse.syncedAtUtc,
            fetchedCounts,
            warnings: rawSyncResponse.warnings,
            storedLocally: true,
          }
        : rawSyncResponse;
    await saveThreeESyncRunDb(user, runRecord, dbPayload).catch((e) => console.error('saveThreeESyncRunDb:', e));

    if (!rawSyncResponse.ok) {
      await recordAudit(req, user, {
        action: 'INTEGRATION_3E_SYNC_HELD',
        objectType: 'IntegrationJob',
        objectId: job.id,
        afterValue: rawSyncResponse.error,
        reason: `Fail-closed policy applied (${rawSyncResponse.mode})`,
        correlationId: rawSyncResponse.correlationId,
      });
      return {
        ok: false,
        statusCode: 503,
        error: rawSyncResponse.error || 'Elite 3E sync returned unavailable status.',
        body: { error: rawSyncResponse.error, syncResponse: rawSyncResponse, runRecord, job },
      };
    }

    let syncResponse: ThreeESyncResponse & { discoveredEntitySets?: string[] } = rawSyncResponse;
    let localSyncMeta = priorLocalMeta;
    let deltaStats: ThreeESyncSummaryPayload['deltaStats'];

    if (useLiveODataPreview) {
      const liveExtras = rawSyncResponse as typeof rawSyncResponse & {
        detectedDeltaFields?: Record<string, string | undefined>;
        newWatermarks?: Record<string, string | undefined>;
        indexMaps?: import('./src/server/elite3eLocalStore.ts').Elite3EIndexMaps;
      };
      const merged = mergeAndSaveElite3ECatalog({
        syncType: effectiveSyncType,
        incoming: rawSyncResponse,
        detectedDeltaFields: liveExtras.detectedDeltaFields,
        newWatermarks: liveExtras.newWatermarks,
        indexMaps: liveExtras.indexMaps,
      });
      syncResponse = merged.mergedCatalog;
      localSyncMeta = merged.meta;
      deltaStats = merged.stats;
      const syncPool = getActiveDbPool();
      if (syncPool) {
        await saveElite3ECatalogSnapshotToDb(syncPool, {
          catalog: merged.mergedCatalog,
          meta: merged.meta,
          indexMaps: liveExtras.indexMaps,
          updatedBy: user.name,
        });
      }
    }

    state.threeECatalog = syncResponse;
    const sourceLabel = useLiveODataPreview
      ? `Elite 3E OData Preview (${effectiveSyncType === 'delta' ? 'Delta' : 'Full'} · Local)`
      : `Elite 3E OData (${syncResponse.environment ?? 'preview'})`;

    // Non-destructive read-merge of 3E staged parties into canonical directory (never writes back to 3E DB)
    const existingThreeEIds = new Set<string>();
    const existingNamesLower = new Set<string>();
    for (const p of state.parties) {
      if (p.threeEPartyId) existingThreeEIds.add(p.threeEPartyId.toLowerCase());
      if (p.nameEn) existingNamesLower.add(p.nameEn.toLowerCase());
    }
    const partiesToPersist: PartyRecord[] = [];
    let newlyImportedParties = 0;
    const MAX_BULK_DB_UPSERTS = 500;
    for (const tp of rawSyncResponse.parties) {
      const idKey = tp.threeEPartyId.toLowerCase();
      const nameKey = tp.nameEn.toLowerCase();
      if (existingThreeEIds.has(idKey) || existingNamesLower.has(nameKey)) continue;
      existingThreeEIds.add(idKey);
      existingNamesLower.add(nameKey);
      const imported: PartyRecord = {
        id: `pty-3e-${idKey}`,
        threeEPartyId: tp.threeEPartyId,
        nameEn: tp.nameEn,
        nameAr: tp.nameAr,
        aliases: [],
        formerNames: [],
        tradingNames: [],
        transliterationVariants: [],
        partyType: tp.partyType,
        clientType: tp.partyType === 'government' ? 'government' : tp.partyType === 'individual' ? 'individual' : 'private_company',
        identifiers: {
          tradeLicense: tp.tradeLicenseOrPassport,
          tradeLicenseOrPassport: tp.tradeLicenseOrPassport,
          issuingJurisdiction: tp.jurisdiction,
        },
        country: tp.country,
        nationalityOrIncorporation: tp.country,
        industry: 'Synced from Elite 3E',
        industryRisk: 'standard',
        countryRisk: 'standard',
        ownersAndDirectors: [],
        ownershipComplexity: 'simple',
        lastUpdatedAt: syncResponse.syncedAtUtc,
        lastUpdatedBy: 'Elite 3E Read/Sync Adapter',
        source: sourceLabel,
      };
      state.parties.push(imported);
      newlyImportedParties++;
      if (newlyImportedParties <= MAX_BULK_DB_UPSERTS) {
        partiesToPersist.push(imported);
      }
    }
    // Batch PostgreSQL upserts in parallel chunks instead of 500 sequential round-trips
    const UPSERT_CHUNK = 20;
    for (let i = 0; i < partiesToPersist.length; i += UPSERT_CHUNK) {
      await Promise.all(
        partiesToPersist.slice(i, i + UPSERT_CHUNK).map((p) => upsertPartyDb(user, p).catch(() => {}))
      );
    }

    // Orchestrate linked local Elite 3E tables (Client Listing KYC/PEP + Billing & Activity BI)
    // in parallel with isolated error handling so one failing entity never blocks the other stores.
    threeESyncStatus.stage = 'linked_tables';
    const combinedWarnings: string[] = [...(syncResponse.warnings ?? [])];
    let linkedTables: ThreeESyncSummaryPayload['linkedTables'];

    if (useLiveODataPreview) {
      const activePool = getActiveDbPool();
      const [listingOutcome, biOutcome] = await Promise.all([
        (async (): Promise<NonNullable<ThreeESyncSummaryPayload['linkedTables']>['listing']> => {
          try {
            const listingRes = await syncElite3EListingFromPreview({
              mode: effectiveSyncType,
              existingMeta: getListingMeta(),
              actorName: user.name,
            });
            if (!listingRes.ok) {
              const errMsg = listingRes.error ?? 'Elite 3E client listing sync failed.';
              combinedWarnings.push(`Client Listing: ${errMsg}`);
              return { ok: false, clients: 0, persons: 0, organizations: 0, dbSaved: false, error: errMsg };
            }
            const persisted = applyAndSaveListingSync({
              mode: effectiveSyncType,
              protocolUsed: listingRes.protocolUsed ?? 'odata',
              clients: listingRes.clients,
              persons: listingRes.persons,
              organizations: listingRes.organizations,
            });
            const dbSaved = await saveListingToDb(activePool, {
              mode: effectiveSyncType,
              clients: persisted.clients,
              entities: persisted.entities,
            }).catch(() => false);
            for (const w of listingRes.warnings ?? []) {
              combinedWarnings.push(`Client Listing: ${w}`);
            }
            return {
              ok: true,
              clients: listingRes.clients.length,
              persons: listingRes.persons.length,
              organizations: listingRes.organizations.length,
              dbSaved,
            };
          } catch (err) {
            const errMsg = redactAllSecrets((err as Error)?.message || 'Client listing sync failed.');
            combinedWarnings.push(`Client Listing: ${errMsg}`);
            return { ok: false, clients: 0, persons: 0, organizations: 0, dbSaved: false, error: errMsg };
          }
        })(),
        (async (): Promise<NonNullable<ThreeESyncSummaryPayload['linkedTables']>['businessIntel']> => {
          try {
            const biRes = await syncVerifiedBusinessIntelligenceFromPreview({
              pool: activePool,
              actorName: user.name,
              mode: effectiveSyncType,
            });
            for (const w of biRes.warnings ?? []) {
              combinedWarnings.push(`Billing & Activity BI: ${w}`);
            }
            return {
              ok: biRes.ok,
              invoicesCommitted: biRes.counts.invoicesCommitted,
              matters: biRes.counts.matters,
              payors: biRes.counts.payors,
              sites: biRes.counts.sites,
              addresses: biRes.counts.addresses,
              receipts: biRes.counts.receipts,
              timecards: biRes.counts.timecards,
              timecardEntityUsed: biRes.timecardEntityUsed,
              error: !biRes.ok && biRes.warnings.length > 0 ? biRes.warnings[0] : undefined,
            };
          } catch (err) {
            const errMsg = redactAllSecrets((err as Error)?.message || 'Billing & Activity BI sync failed.');
            combinedWarnings.push(`Billing & Activity BI: ${errMsg}`);
            return {
              ok: false,
              invoicesCommitted: 0,
              matters: 0,
              payors: 0,
              sites: 0,
              addresses: 0,
              receipts: 0,
              timecards: 0,
              error: errMsg,
            };
          }
        })(),
      ]);
      linkedTables = { listing: listingOutcome, businessIntel: biOutcome };
    }

    threeESyncStatus.stage = 'completed';

    const linkedAuditSuffix = linkedTables
      ? ` · Listing(ok=${linkedTables.listing.ok}): ${linkedTables.listing.clients} clients, ${linkedTables.listing.persons} persons, ${linkedTables.listing.organizations} orgs · BI(ok=${linkedTables.businessIntel.ok}): ${linkedTables.businessIntel.invoicesCommitted} inv, ${linkedTables.businessIntel.matters} matters, ${linkedTables.businessIntel.payors} payors, ${linkedTables.businessIntel.sites} sites, ${linkedTables.businessIntel.addresses} addr, ${linkedTables.businessIntel.receipts} rcpt, ${linkedTables.businessIntel.timecards} tc`
      : '';

    await recordAudit(req, user, {
      action: 'INTEGRATION_3E_SYNC_COMPLETED',
      objectType: 'ThreeESyncRun',
      objectId: runRecord.id,
      afterValue: `[${syncResponse.mode}/${effectiveSyncType}] Fetched ${fetchedCounts.clients} clients, ${fetchedCounts.matters} matters, ${fetchedCounts.parties} parties (${newlyImportedParties} new), ${fetchedCounts.timekeepers} timekeepers, ${fetchedCounts.arBilling} AR · Saved locally: ${localSyncMeta.totalRecords} total${linkedAuditSuffix}`,
      reason: `${sourceLabel} (Idempotency: ${runRecord.idempotencyKey})${combinedWarnings.length ? ` · Warnings: ${combinedWarnings.join('; ')}` : ''}`,
      correlationId: syncResponse.correlationId,
    });

    const summary: ThreeESyncSummaryPayload = {
      runRecord,
      newlyImportedParties,
      discoveredEntitySets: syncResponse.discoveredEntitySets,
      liveFallbackReason,
      syncType: effectiveSyncType,
      localSyncMeta,
      deltaStats,
      fetchedCounts,
      counts: {
        clients: syncResponse.clients.length,
        matters: syncResponse.matters.length,
        parties: syncResponse.parties.length,
        timekeepers: syncResponse.timekeepers.length,
        offices: syncResponse.offices.length,
        practices: syncResponse.practices.length,
        arBilling: syncResponse.arBilling.length,
      },
      syncResponse: {
        mode: syncResponse.mode,
        warnings: combinedWarnings.length > 0 ? combinedWarnings : undefined,
        error: syncResponse.error,
        correlationId: syncResponse.correlationId,
        syncedAtUtc: syncResponse.syncedAtUtc,
      },
      linkedTables,
      job,
    };

    return { ok: true, statusCode: 200, summary, fullCatalog: syncResponse };
  }

  app.get('/api/integrations/3e-sync/status', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, THREE_E_SYNC_ROLES)) {
      return res.status(403).json({ error: 'Not authorized to view Elite 3E catalog sync status.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...threeESyncStatus });
  });

  app.get('/api/integrations/3e-sync/overview', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, THREE_E_SYNC_ROLES)) {
      return res.status(403).json({ error: 'Not authorized to view unified Elite 3E sync overview.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    const readiness = getElite3EPreviewReadiness();
    const masterMeta = getLocalElite3ESyncMeta();
    const listingMeta = getListingMeta();
    const biOverview = await getBusinessIntelligenceOverview(getActiveDbPool()).catch(() => null);
    res.json({
      sourceOfTruth: 'Parties & Ethical Walls → Elite 3E Read/Sync Adapter (/api/integrations/3e-sync)',
      threeEAvailable: state.vendorStatus.threeEAvailable,
      previewReady: readiness.ready,
      previewReason: readiness.ready ? null : readiness.reason ?? null,
      syncStatus: { ...threeESyncStatus },
      masterCatalog: {
        hasData: masterMeta.hasLocalSnapshot,
        totalRecords: masterMeta.totalRecords,
        counts: masterMeta.counts,
        lastFullSyncAt: masterMeta.lastFullSyncAt,
        lastDeltaSyncAt: masterMeta.lastDeltaSyncAt,
        syncedAtUtc: masterMeta.syncedAtUtc,
      },
      listing: {
        hasData: listingMeta.hasData,
        clientsCount: listingMeta.clientsCount,
        personsCount: listingMeta.personsCount,
        organizationsCount: listingMeta.organizationsCount,
        lastFullSyncAt: listingMeta.lastFullSyncAt,
        lastDeltaSyncAt: listingMeta.lastDeltaSyncAt,
        lastProtocolUsed: listingMeta.lastProtocolUsed,
      },
      businessIntel: biOverview
        ? {
            hasData: biOverview.hasData,
            lastSyncedAt: biOverview.lastSyncedAt,
            invoiceSource: biOverview.invoiceSource,
            mattersSource: biOverview.mattersSource,
            timecardEntityUsed: biOverview.timecardEntityUsed,
            counts: biOverview.counts,
          }
        : null,
      linkedPages: [
        'Lifecycle, Risk & Tests',
        'Document Renewal Queue',
        'Conflicts Workbench',
        'NEXL Company Overlays',
        'Elite 3E Table Inspector',
        'Pilot Governance',
      ],
    });
  });

  app.post('/api/integrations/3e-sync', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'run_3e_sync', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Not authorized to trigger Elite 3E catalog sync.' });
    }
    const body = (req.body ?? {}) as {
      idempotencyKey?: string;
      scope?: string;
      sinceUtc?: string;
      mode?: 'auto' | 'delta' | 'full';
      async?: boolean;
    };
    const idempotencyKey = body.idempotencyKey?.trim() || `idem-3e-sync-${Date.now()}`;
    const correlationId = `corr-${crypto.randomUUID().slice(0, 8)}`;

    if (threeESyncStatus.running) {
      return res.status(202).json({
        accepted: true,
        alreadyRunning: true,
        status: { ...threeESyncStatus },
      });
    }

    const priorLocalMeta = getLocalElite3ESyncMeta();
    const plannedType: 'full' | 'delta' =
      body.mode === 'full' || !priorLocalMeta.hasLocalSnapshot ? 'full' : 'delta';

    if (body.async === true) {
      threeESyncStatus.running = true;
      threeESyncStatus.stage = 'catalog';
      threeESyncStatus.syncType = plannedType;
      threeESyncStatus.correlationId = correlationId;
      threeESyncStatus.startedAt = new Date().toISOString();
      threeESyncStatus.finishedAt = null;
      threeESyncStatus.triggeredBy = user.name;
      threeESyncStatus.lastError = null;
      threeESyncStatus.lastResult = null;

      void (async () => {
        try {
          const outcome = await executeThreeECatalogSync({
            req,
            user,
            idempotencyKey,
            correlationId,
            scope: body.scope,
            sinceUtc: body.sinceUtc,
            mode: body.mode,
          });
          if (outcome.ok) {
            threeESyncStatus.lastResult = outcome.summary;
            threeESyncStatus.lastError = null;
          } else {
            threeESyncStatus.lastError = outcome.error;
            threeESyncStatus.lastResult = null;
          }
        } catch (err) {
          const msg = redactAllSecrets((err as Error)?.message || 'Unexpected error during Elite 3E sync.');
          console.error('[Elite 3E Sync] Background sync failed:', msg);
          threeESyncStatus.lastError = msg;
          threeESyncStatus.lastResult = null;
        } finally {
          threeESyncStatus.running = false;
          threeESyncStatus.finishedAt = new Date().toISOString();
        }
      })();

      return res.status(202).json({
        accepted: true,
        status: { ...threeESyncStatus },
      });
    }

    threeESyncStatus.running = true;
    threeESyncStatus.stage = 'catalog';
    threeESyncStatus.syncType = plannedType;
    threeESyncStatus.correlationId = correlationId;
    threeESyncStatus.startedAt = new Date().toISOString();
    threeESyncStatus.finishedAt = null;
    threeESyncStatus.triggeredBy = user.name;
    threeESyncStatus.lastError = null;
    threeESyncStatus.lastResult = null;

    try {
      const outcome = await executeThreeECatalogSync({
        req,
        user,
        idempotencyKey,
        correlationId,
        scope: body.scope,
        sinceUtc: body.sinceUtc,
        mode: body.mode,
      });
      if (!outcome.ok) {
        threeESyncStatus.lastError = outcome.error;
        return res.status(outcome.statusCode).json(outcome.body);
      }
      threeESyncStatus.lastResult = outcome.summary;
      const fetchedTotal =
        outcome.summary.fetchedCounts.clients +
        outcome.summary.fetchedCounts.matters +
        outcome.summary.fetchedCounts.parties +
        outcome.summary.fetchedCounts.timekeepers +
        outcome.summary.fetchedCounts.arBilling;
      return res.json({
        ...outcome.summary,
        // Keep HTTP responses bounded when syncing large catalogs
        syncResponse: fetchedTotal > 500 ? outcome.summary.syncResponse : outcome.fullCatalog,
      });
    } catch (err) {
      const msg = redactAllSecrets((err as Error)?.message || 'Unexpected error during Elite 3E sync.');
      console.error('[Elite 3E Sync] Synchronous sync failed:', msg);
      threeESyncStatus.lastError = msg;
      return res.status(502).json({ error: msg, correlationId });
    } finally {
      threeESyncStatus.running = false;
      threeESyncStatus.finishedAt = new Date().toISOString();
    }
  });

  // -------------------------------------------------------------------------
  // Phase 3 Routes: Dynamic Form Builder, SLA Config, Conditions, Bulk Reassign
  // -------------------------------------------------------------------------

  app.post('/api/config/forms', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'manage_forms_workflows', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. You do not have permission to edit Form Configs.' });
    }
    const body = req.body as Partial<FormConfigVersion>;
    if (!body.name?.trim() || !Array.isArray(body.sections)) {
      return res.status(400).json({ error: 'Form name and sections array are required.' });
    }
    const existingById = body.id ? state.formConfigs.find((f) => f.id === body.id) : undefined;
    const nextNum = state.formConfigs.length + 2;
    const version = existingById?.version || body.version?.trim() || `form-v2.${nextNum}`;
    const fc: FormConfigVersion = {
      id: existingById?.id || `fcfg-${crypto.randomUUID().slice(0, 6)}`,
      version,
      name: body.name.trim(),
      status: body.status === 'draft' ? 'draft' : 'published',
      description: body.description?.trim() || existingById?.description || 'Versioned conditional intake form configuration',
      sections: body.sections,
      createdBy: existingById?.createdBy || user.name,
      updatedAt: new Date().toISOString(),
    };
    if (fc.status === 'published') {
      for (const existing of state.formConfigs) {
        if (existing.status === 'published' && existing.id !== fc.id) existing.status = 'retired';
      }
    }
    if (existingById) {
      Object.assign(existingById, fc);
    } else {
      state.formConfigs.unshift(fc);
    }
    await saveFormConfigDb(user, fc).catch((e) => console.error('saveFormConfigDb:', e));
    await recordAudit(req, user, {
      action: fc.status === 'published' ? 'FORM_CONFIG_PUBLISHED' : 'FORM_CONFIG_DRAFT_SAVED',
      objectType: 'FormConfigVersion',
      objectId: fc.version,
      afterValue: `${fc.sections.length} conditional sections`,
      reason: existingById ? 'Promoted/updated existing form config version' : 'Dynamic form builder update (zero code deploy)',
    });
    res.json(fc);
  });

  app.post('/api/config/workflow-slas', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!canAccessFunction(user, 'manage_forms_workflows', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. You do not have permission to edit Workflow SLA Configs.' });
    }
    const active = state.workflowConfigs.find((w) => w.status === 'published') ?? state.workflowConfigs[0];
    const body = req.body as Partial<WorkflowConfigVersion>;
    if (body.recheckAgeLimitDays !== undefined) {
      active.recheckAgeLimitDays = Math.max(1, Number(body.recheckAgeLimitDays));
    }
    if (body.autoSuspendUrgentOpening !== undefined) {
      active.autoSuspendUrgentOpening = Boolean(body.autoSuspendUrgentOpening);
    }
    if (Array.isArray(body.gateSlas) && body.gateSlas.length > 0) {
      active.gateSlas = body.gateSlas;
    }
    active.updatedBy = user.name;
    active.updatedAt = new Date().toISOString();
    await saveWorkflowConfigDb(user, active).catch((e) => console.error('saveWorkflowConfigDb:', e));
    await recordAudit(req, user, {
      action: 'WORKFLOW_SLA_CONFIG_UPDATED',
      objectType: 'WorkflowConfigVersion',
      objectId: active.version,
      afterValue: `Recheck Age Limit: ${active.recheckAgeLimitDays}d | Auto-Suspend Urgent: ${active.autoSuspendUrgentOpening}`,
      reason: 'Business-hour SLA configuration update',
    });
    res.json(active);
  });

  app.post('/api/requests/:id/conditions/:condId/satisfy', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const cond = target.structuredConditions?.find((c) => c.id === req.params.condId);
    if (!cond) return res.status(404).json({ error: 'Condition not found' });
    cond.status = 'satisfied';
    cond.evidenceNote = String(req.body?.evidenceNote ?? 'Evidence verified and uploaded').trim();
    cond.satisfiedBy = user.name;
    cond.satisfiedAt = new Date().toISOString();
    target.updatedAt = new Date().toISOString();
    await saveRequestConditionDb(user, target.id, cond).catch(() => {});
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'CONDITION_SATISFIED',
      objectType: 'StructuredCondition',
      objectId: `${target.referenceNumber}:${cond.id}`,
      afterValue: `Satisfied: ${cond.title}`,
      reason: cond.evidenceNote,
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/:id/joint-consent', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const target = state.requests.find((r) => r.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'Request not found' });
    if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) {
      return res.status(403).json({ error: 'Access denied by Row-Level Security / Ethical Wall policy.' });
    }
    const { partyId, signed = true, notes } = req.body ?? {};
    const consent = target.jointClientConsents?.find((jc) => jc.partyId === partyId);
    if (!consent) return res.status(404).json({ error: 'Joint client consent record not found' });
    consent.consentSigned = Boolean(signed);
    consent.signedAt = signed ? new Date().toISOString() : undefined;
    consent.signedBy = signed ? user.name : undefined;
    consent.notes = notes;
    const kyc = target.kycRecords.find((k) => k.clientPartyId === partyId);
    if (kyc) kyc.jointRetainerConsentSigned = Boolean(signed);
    target.updatedAt = new Date().toISOString();
    await saveRequestDb(user, target).catch(() => {});
    await recordAudit(req, user, {
      action: 'JOINT_CLIENT_CONSENT_UPDATED',
      objectType: 'IntakeRequest',
      objectId: target.referenceNumber,
      afterValue: `${consent.partyName}: ${signed ? 'Signed' : 'Pending'}`,
      reason: notes ?? 'Joint-retainer conflict & CDD consent tracked',
    });
    res.json(sanitizeRequestForRole(user, target));
  });

  app.post('/api/requests/bulk-reassign', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, ['responsible_partner', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'management_committee', 'it_admin'])
    ) {
      return res.status(403).json({ error: 'Bulk reassignment requires a manager, counsel, partner, or admin role.' });
    }
    const { requestIds, assigneeUserId, reason } = req.body ?? {};
    if (!Array.isArray(requestIds) || requestIds.length === 0 || !assigneeUserId) {
      return res.status(400).json({ error: 'Select at least one request and an assignee.' });
    }
    const assignee = state.personas.find((p) => p.id === assigneeUserId);
    if (!assignee) return res.status(404).json({ error: 'Assignee user not found' });

    let reassigned = 0;
    for (const rid of requestIds) {
      const target = state.requests.find((r) => r.id === rid);
      if (!target) continue;
      if (!canUserAccessRequest(user, target, state.ethicalWalls, state.breakGlassRequests, state.partnerEaMappings, state.documentRenewalRequests)) continue;
      const prevOwner = target.claimedByName ?? 'Unclaimed';
      target.claimedByUserId = assignee.id;
      target.claimedByName = assignee.name;
      target.claimedAt = new Date().toISOString();
      target.assignedReviewerId = assignee.id;
      target.assignedReviewerName = assignee.name;
      target.updatedAt = new Date().toISOString();
      await updateRequestClaimDb(user, target.id, assignee.id, assignee.name, target.claimedAt).catch(() => {});
      await recordAudit(req, user, {
        action: 'BULK_REASSIGNED',
        objectType: 'IntakeRequest',
        objectId: target.referenceNumber,
        beforeValue: prevOwner,
        afterValue: assignee.name,
        reason: reason || 'Manager queue rebalancing',
      });
      reassigned++;
    }
    res.json({ ok: true, reassigned, assigneeName: assignee.name });
  });

  const sweepExpiredUrgentOpenings = async (actor: UserPersona, req?: Request): Promise<string[]> => {
    const activeWf = state.workflowConfigs.find((w) => w.status === 'published') ?? state.workflowConfigs[0];
    if (activeWf && !activeWf.autoSuspendUrgentOpening) return [];
    const now = Date.now();
    const suspendedRefs: string[] = [];
    for (const r of state.requests) {
      if (
        r.urgentOpening.approved &&
        !r.urgentOpening.autoSuspended &&
        r.engagement.status !== 'signed' &&
        r.urgentOpening.expiresAt &&
        new Date(r.urgentOpening.expiresAt).getTime() < now
      ) {
        r.urgentOpening.autoSuspended = true;
        r.urgentOpening.billingBlocked = true;
        r.sideState = 'On hold';
        r.sideStateReason = 'Urgent Opening deadline expired — auto-suspended pending engagement letter & regularization.';
        r.updatedAt = new Date().toISOString();
        suspendedRefs.push(r.referenceNumber);
        await saveRequestDb(actor, r).catch(() => {});
        const evt = appendAuditEvent(state.auditLog, {
          actor,
          ipAddress: req?.ip ?? '127.0.0.1',
          deviceInfo: 'Workflow Auto-Suspend Scheduler',
          action: 'URGENT_OPENING_AUTO_SUSPENDED',
          objectType: 'IntakeRequest',
          objectId: r.referenceNumber,
          afterValue: 'Auto-suspended & billing blocked',
          reason: 'Exceeded time-limited urgent opening expiry deadline',
        });
        await insertAuditEventDb({
          actor,
          action: evt.action,
          objectType: evt.objectType,
          objectId: evt.objectId,
          afterValue: evt.afterValue,
          reason: evt.reason,
          ipAddress: evt.ipAddress,
          deviceInfo: evt.device,
        }).catch(() => {});
      }
    }
    return suspendedRefs;
  };

  app.post('/api/workflow/check-urgent-expiries', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const suspendedRefs = await sweepExpiredUrgentOpenings(user, req);
    res.json({ ok: true, suspendedCount: suspendedRefs.length, suspendedRefs });
  });

  // Periodic background sweep for expired urgent openings (every 5 minutes)
  const urgentSweepTimer = setInterval(() => {
    const systemActor = state.personas.find((p) => p.role === 'compliance_mlro') ?? state.personas[0];
    if (systemActor && dbHydrated) {
      void sweepExpiredUrgentOpenings(systemActor);
    }
  }, 5 * 60 * 1000);
  urgentSweepTimer.unref?.();

  // -------------------------------------------------------------------------
  // Elite 3E Dual Independent Integration Management (OData + REST, Preview + Locked Production)
  // -------------------------------------------------------------------------
  app.get('/api/admin/elite3e/connections', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, General Counsel, or Auditor may view Elite 3E integration configurations.',
      });
    }
    res.json(getElite3EOverview());
  });

  app.put('/api/admin/elite3e/connections/:id', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, or General Counsel may modify Elite 3E configurations.',
      });
    }
    const rawId = String(req.params.id ?? '');
    if (!isValidElite3EConnectionId(rawId)) {
      return res.status(404).json({ error: 'Unknown Elite 3E connection identifier.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await updateElite3EConnectionConfig(
      rawId,
      {
        assignedAppReg: typeof body.assignedAppReg === 'string' ? body.assignedAppReg : undefined,
        clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
        tenantId: typeof body.tenantId === 'string' ? body.tenantId : undefined,
        tokenUrl: typeof body.tokenUrl === 'string' ? body.tokenUrl : undefined,
        apiResourceAudience: typeof body.apiResourceAudience === 'string' ? body.apiResourceAudience : undefined,
        scope: typeof body.scope === 'string' ? body.scope : undefined,
        baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
        integrationApiUrl: typeof body.integrationApiUrl === 'string' ? body.integrationApiUrl : undefined,
        instanceId: typeof body.instanceId === 'string' ? body.instanceId : undefined,
        restTestPath: typeof body.restTestPath === 'string' ? body.restTestPath : undefined,
        timeoutMs: body.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined,
      },
      user.name
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    await recordAudit(req, user, {
      action: 'ELITE3E_CONNECTION_CONFIG_UPDATED',
      objectType: 'Elite3EConnection',
      objectId: rawId,
      afterValue: `appReg=${result.connection.assignedAppReg} clientId=${result.connection.clientId || 'unset'} scope=${result.connection.scope || 'unset'} baseUrl=${result.connection.baseUrl || 'unset'}`,
      reason: 'Updated non-secret Elite 3E connection configuration (secrets remain server-side only).',
    });
    res.json({ connection: result.connection, overview: getElite3EOverview() });
  });

  app.post('/api/admin/elite3e/connections/:id/test', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, or General Counsel may test Elite 3E connections.',
      });
    }
    const rawId = String(req.params.id ?? '');
    if (!isValidElite3EConnectionId(rawId)) {
      return res.status(404).json({ error: 'Unknown Elite 3E connection identifier.' });
    }
    if (rawId === 'odata_production' || rawId === 'rest_production') {
      const blocked = await testElite3EConnection(rawId, user.name);
      await recordAudit(req, user, {
        action: 'ELITE3E_PRODUCTION_TEST_BLOCKED',
        objectType: 'Elite3EConnection',
        objectId: rawId,
        afterValue: 'BLOCKED (Placeholder Only)',
        reason: 'Production placeholders are disabled until explicitly authorized.',
      });
      return res.status(403).json({
        error: 'Production connections are disabled placeholders and cannot be tested until explicitly authorized.',
        ...blocked,
      });
    }
    const report = await testElite3EConnection(rawId, user.name);
    await recordAudit(req, user, {
      action: 'ELITE3E_CONNECTION_TESTED',
      objectType: 'Elite3EConnection',
      objectId: rawId,
      afterValue: `auth=${report.connection.authStatus} api=${report.connection.apiStatus}`,
      reason: report.ok
        ? 'Read-only authenticated connection test succeeded.'
        : report.connection.lastError ?? 'Connection test did not complete.',
    });
    res.json({ ...report, overview: getElite3EOverview() });
  });

  app.get('/api/admin/elite3e/connections/:id/logs', (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, General Counsel, or Auditor may view Elite 3E diagnostic logs.',
      });
    }
    const rawId = String(req.params.id ?? '');
    if (!isValidElite3EConnectionId(rawId)) {
      return res.status(404).json({ error: 'Unknown Elite 3E connection identifier.' });
    }
    res.json({ connectionId: rawId, logs: getElite3EConnectionLogs(rawId) });
  });

  app.post('/api/admin/elite3e/connections/odata_preview/query', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, or General Counsel may run read-only OData Preview queries.',
      });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const entitySet = String(body.entitySet ?? '').trim();
    const result = await executeODataPreviewGet({
      entitySet,
      filter: typeof body.filter === 'string' ? body.filter : undefined,
      select: typeof body.select === 'string' ? body.select : undefined,
      top: body.top !== undefined ? Number(body.top) : 10,
      skip: body.skip !== undefined ? Number(body.skip) : 0,
      actorName: user.name,
    });
    await recordAudit(req, user, {
      action: 'ELITE3E_ODATA_PREVIEW_READ',
      objectType: 'Elite3EConnection',
      objectId: 'odata_preview',
      afterValue: `entity=${entitySet} status=${result.status}`,
      reason: 'Read-only OData Preview GET query (write operations prohibited).',
    });
    res.status(result.ok ? 200 : result.status).json(result);
  });

  app.post('/api/admin/elite3e/connections/odata_preview/person-profile', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, or General Counsel may run Elite 3E full person profile lookups.',
      });
    }
    const query = String((req.body ?? {}).query ?? '').trim().slice(0, 100);
    const result = await lookupElite3EFullPersonProfile({ query, actorName: user.name });
    await recordAudit(req, user, {
      action: 'ELITE3E_ODATA_PERSON_PROFILE_READ',
      objectType: 'Elite3EConnection',
      objectId: 'odata_preview',
      afterValue: `queryLen=${query.length} status=${result.status} steps=${result.steps.length}`,
      reason: 'Read-only linked OData Preview lookup (Entity -> Timekeeper -> TkprDate -> Site -> Address).',
    });
    res.status(result.ok ? 200 : result.status).json(result);
  });

  app.get('/api/admin/elite3e/connections/odata_preview/metadata-sets', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'])) {
      return res.status(403).json({
        error: 'Only IT Admin, Compliance/MLRO, General Counsel, or Auditor may discover Elite 3E OData EntitySets.',
      });
    }
    const result = await discoverODataPreviewEntitySets(user.name);
    await recordAudit(req, user, {
      action: 'ELITE3E_ODATA_METADATA_DISCOVERED',
      objectType: 'Elite3EConnection',
      objectId: 'odata_preview',
      afterValue: result.ok
        ? `${result.entitySets.length} EntitySet(s) discovered`
        : `Discovery failed: ${result.error ?? 'Unknown error'}`,
      reason: 'Read-only OData Preview $metadata EntitySet discovery.',
    });
    res.status(result.ok ? 200 : result.httpStatus ?? 502).json(result);
  });

  app.post('/api/admin/elite3e/listing-sync', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
        'finance',
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'responsible_partner',
      ])
    ) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EListing',
        objectId: 'listing-sync',
        reason: 'Role not permitted to trigger Elite 3E listing sync.',
      });
      return res.status(403).json({
        error: 'You do not have permission to trigger an Elite 3E listing sync.',
      });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode: 'full' | 'delta' = body.mode === 'delta' ? 'delta' : 'full';
    if (threeESyncStatus.running) {
      return res.status(409).json({
        ok: false,
        error: 'A unified Elite 3E sync is already running via Parties & Ethical Walls → Elite 3E Read/Sync Adapter.',
        status: { ...threeESyncStatus },
      });
    }
    const idempotencyKey = `idem-3e-listing-compat-${mode}-${Date.now()}`;
    const correlationId = `corr-${crypto.randomUUID().slice(0, 8)}`;
    threeESyncStatus.running = true;
    threeESyncStatus.stage = 'catalog';
    threeESyncStatus.syncType = mode;
    threeESyncStatus.correlationId = correlationId;
    threeESyncStatus.startedAt = new Date().toISOString();
    threeESyncStatus.finishedAt = null;
    threeESyncStatus.triggeredBy = user.name;
    threeESyncStatus.lastError = null;
    threeESyncStatus.lastResult = null;
    try {
      const outcome = await executeThreeECatalogSync({
        req,
        user,
        idempotencyKey,
        correlationId,
        mode,
      });
      if (!outcome.ok) {
        threeESyncStatus.lastError = outcome.error;
        return res.status(outcome.statusCode).json({
          ok: false,
          error: outcome.error,
          warnings: [outcome.error],
        });
      }
      threeESyncStatus.lastResult = outcome.summary;
      const l = outcome.summary.linkedTables?.listing;
      const meta = getListingMeta();
      return res.json({
        ok: l ? l.ok : true,
        mode: outcome.summary.syncType,
        protocolUsed: meta.lastProtocolUsed ?? 'odata',
        dbSaved: l?.dbSaved ?? false,
        sourceOfTruth: 'Parties & Ethical Walls → Elite 3E Read/Sync Adapter (/api/integrations/3e-sync)',
        counts: {
          clients: l?.clients ?? meta.clientsCount,
          persons: l?.persons ?? meta.personsCount,
          organizations: l?.organizations ?? meta.organizationsCount,
          skippedClients: 0,
          skippedPersons: 0,
          skippedOrganizations: 0,
          deletedClients: 0,
          deletedEntities: 0,
        },
        warnings: outcome.summary.syncResponse.warnings ?? [],
        meta,
      });
    } catch (err) {
      const msg = redactAllSecrets(err instanceof Error ? err.message : String(err));
      threeESyncStatus.lastError = msg;
      return res.status(502).json({ ok: false, error: msg, warnings: [msg] });
    } finally {
      threeESyncStatus.running = false;
      threeESyncStatus.finishedAt = new Date().toISOString();
    }
  });

  app.get('/api/admin/elite3e/table-inspector', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3ETableInspector',
        objectId: String(req.query.table ?? 'unknown'),
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({
        error: 'Access denied. The Elite 3E Table Columns & Records Inspector is restricted to IT Admin only.',
      });
    }

    if (!getListingMeta().hasData) {
      const pool = getActiveDbPool();
      if (pool) {
        await loadListingFromDb(pool);
      }
    }

    const rawTable = String(req.query.table ?? 'persons').toLowerCase().trim();
    const table: 'clients' | 'persons' | 'organizations' =
      rawTable === 'clients' || rawTable === 'organizations' || rawTable === 'persons'
        ? rawTable
        : 'persons';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 25;

    const result = inspectListingTable({ table, q, page, pageSize });

    await recordAudit(req, user, {
      action: 'ELITE3E_TABLE_SCHEMA_INSPECTED',
      objectType: 'Elite3ETableInspector',
      objectId: table,
      afterValue: `totalRows=${result.totalRows} filteredRows=${result.filteredRows} columns=${result.columns.length} page=${result.page}`,
      reason: 'IT Admin inspected Elite 3E table columns and raw records for field mapping verification.',
    });

    res.json(result);
  });

  app.get('/api/admin/elite3e/table-inspector/export-schema', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3ETableInspector',
        objectId: 'export-schema',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({
        error: 'Access denied. Schema export is restricted to IT Admin only.',
      });
    }

    const rawTable = String(req.query.table ?? 'persons').toLowerCase().trim();
    const table: 'clients' | 'persons' | 'organizations' =
      rawTable === 'clients' || rawTable === 'organizations' || rawTable === 'persons'
        ? rawTable
        : 'persons';

    const result = inspectListingTable({ table, page: 1, pageSize: 10 });
    const header = [
      'Table',
      'Column Name',
      'Data Type',
      'Populated Rows',
      'Total Rows',
      'Mapped Listing Target',
      'Date / Expiry Candidate',
      'Sample Values',
    ]
      .map(csvCell)
      .join(',');

    const lines = [header];
    for (const col of result.columns) {
      lines.push(
        [
          table,
          col.columnName,
          col.dataType,
          col.populatedCount,
          col.totalRows,
          col.mappedTo ?? '',
          col.looksLikeExpiryOrDate ? 'Yes' : 'No',
          col.sampleValues.join(' | '),
        ]
          .map(csvCell)
          .join(',')
      );
    }

    await recordAudit(req, user, {
      action: 'ELITE3E_TABLE_SCHEMA_EXPORTED',
      objectType: 'Elite3ETableInspector',
      objectId: table,
      afterValue: `columns=${result.columns.length}`,
      reason: 'IT Admin exported Elite 3E table column schema CSV.',
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="elite3e-${table}-columns-${new Date().toISOString().slice(0, 10)}.csv"`
    );
    res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  // -------------------------------------------------------------------------
  // Elite 3E Preview Pilot (Tests 65A–65H), TimeStamp Observer & Token Hygiene
  // Strictly IT Admin Only — fail-closed with audit logging
  // -------------------------------------------------------------------------
  app.get('/api/admin/elite3e/pilot/status', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'status',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const status = await getPilotGovernanceStatus(getActiveDbPool());
    res.json(status);
  });

  app.post('/api/admin/elite3e/pilot/run-tests', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'run-tests',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    try {
      const run = await runTests65Ato65H({
        pool: getActiveDbPool(),
        actorName: user.name,
      });
      await recordAudit(req, user, {
        action: 'ELITE3E_PILOT_TESTS_EXECUTED',
        objectType: 'Elite3EPilotGovernance',
        objectId: run.id,
        afterValue: `allPassed=${run.allPassed} mode=${run.storageMode} passed=${run.cases?.filter((c) => c.passed).length ?? 0}/${run.cases?.length ?? 8}`,
        reason: 'Executed Elite 3E Preview Tests 65A–65H pilot suite.',
      });
      res.json({ run });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/elite3e/pilot/sync-invoices', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'sync-invoices',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const rawTop = Number((req.body as { top?: unknown } | undefined)?.top);
    const top = Number.isFinite(rawTop) ? Math.min(Math.max(Math.trunc(rawTop), 1), 100) : 25;
    const result = await syncInvMasterBatchFromPreview({
      pool: getActiveDbPool(),
      actorName: user.name,
      top,
    });
    await recordAudit(req, user, {
      action: 'ELITE3E_INVOICE_PILOT_BATCH',
      objectType: 'Elite3EPilotGovernance',
      objectId: 'InvMaster',
      afterValue: `ok=${result.ok} fetched=${result.rowsFetched} committed=${result.rowsCommitted} obs=${result.observationsAdded} refreshed401=${result.refreshedAfter401}`,
      reason: 'Triggered bounded compound-cursor InvMaster Preview batch sync.',
    });
    res.json(result);
  });

  app.post('/api/admin/elite3e/pilot/observe-invoice', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'observe-invoice',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const invIndex = Number((req.body as { invIndex?: unknown } | undefined)?.invIndex);
    if (!Number.isInteger(invIndex) || invIndex <= 0) {
      return res.status(400).json({ error: 'invIndex must be a positive integer.' });
    }
    const result = await observeWatchInvoiceFromPreview({
      pool: getActiveDbPool(),
      invIndex,
      actorName: user.name,
    });
    await recordAudit(req, user, {
      action: 'ELITE3E_TIMESTAMP_OBSERVED',
      objectType: 'Elite3EPilotGovernance',
      objectId: `InvIndex:${invIndex}`,
      afterValue: `ok=${result.ok} silentAdvance=${result.observation?.silentAdvance ?? false} reversalChanged=${result.observation?.reversalChanged ?? false}`,
      reason: 'Probed Preview InvMaster watch record for TimeStamp mutation coverage.',
    });
    res.json(result);
  });

  app.post('/api/admin/elite3e/pilot/hygiene-audit', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'hygiene-audit',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const scrubLogs = Boolean((req.body as { scrubLogs?: unknown } | undefined)?.scrubLogs);
    const result = runTokenHygieneAudit({ scrubLogs });
    await recordAudit(req, user, {
      action: scrubLogs ? 'ELITE3E_LOGS_SCRUBBED' : 'ELITE3E_TOKEN_HYGIENE_SCANNED',
      objectType: 'Elite3EPilotGovernance',
      objectId: 'token-hygiene',
      afterValue: `status=${result.report.overallStatus} findings=${result.report.totalPatternFindings} encryption=${result.report.encryptionAtRestEnabled}`,
      reason: scrubLogs
        ? 'IT Admin scrubbed legacy Elite 3E logs and re-verified zero sensitive pattern matches.'
        : 'IT Admin ran token hygiene scan across Elite 3E logs and snapshots.',
    });
    res.json(result);
  });

  app.post('/api/admin/elite3e/pilot/acknowledge-rotation', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'acknowledge-rotation',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const ack = acknowledgeTokenRotation(user.name);
    await recordAudit(req, user, {
      action: 'ELITE3E_TOKEN_ROTATION_ACKNOWLEDGED',
      objectType: 'Elite3EPilotGovernance',
      objectId: 'token-rotation',
      afterValue: `acknowledgedAt=${ack.rotationAckAt}`,
      reason: 'IT Admin acknowledged rotation/expiration of tokens referenced in historical Preview Postman console logs.',
    });
    res.json(ack);
  });

  app.get('/api/admin/elite3e/pilot/export-report', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasRole(user, 'it_admin')) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EPilotGovernance',
        objectId: 'export-report',
        reason: 'Strictly restricted to it_admin role.',
      });
      return res.status(403).json({ error: 'Access denied. IT Admin role required.' });
    }
    const format = String(req.query.format ?? 'json').toLowerCase() === 'csv' ? 'csv' : 'json';
    const status = await getPilotGovernanceStatus(getActiveDbPool());
    await recordAudit(req, user, {
      action: 'ELITE3E_READINESS_REPORT_EXPORTED',
      objectType: 'Elite3EPilotGovernance',
      objectId: `export-${format}`,
      afterValue: `format=${format} findings=${status.hygiene.totalPatternFindings}`,
      reason: 'IT Admin exported sanitized Elite 3E Preview readiness report (no secrets included).',
    });
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
      const lines = [
        ['Section', 'ID', 'Status', 'Title / Question', 'Evidence / Detail'].map(csvCell).join(','),
      ];
      for (const c of status.latestPilotRun?.cases ?? []) {
        lines.push(['Tests 65A-65H', c.id, c.passed ? 'PASS' : 'FAIL', c.title, c.detail].map(csvCell).join(','));
      }
      for (const q of status.adminChecklist) {
        lines.push(['TimeStamp Checklist', q.id, q.status, q.question, q.evidenceRef].map(csvCell).join(','));
      }
      for (const r of status.hygiene.rotationChecklist) {
        lines.push(['Token Hygiene', r.id, r.verified ? 'VERIFIED' : 'OPEN', r.label, r.detail].map(csvCell).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="elite3e-readiness-report-${stamp}.csv"`);
      return res.send(`\uFEFF${lines.join('\r\n')}`);
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="elite3e-readiness-report-${stamp}.json"`);
    res.send(JSON.stringify(status, null, 2));
  });

  // -------------------------------------------------------------------------
  // Elite 3E Verified Business Intelligence Endpoints (Section B Recommendations)
  // -------------------------------------------------------------------------
  app.get('/api/elite3e/intelligence/overview', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
        'finance',
        'conflicts_analyst',
        'conflicts_counsel',
        'responsible_partner',
      ])
    ) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const overview = await getBusinessIntelligenceOverview(getActiveDbPool());
    // Enforce Ethical Wall hygiene on third-party payor list (redact names for walled clients)
    const walledClientNums = new Set<string>();
    const walledMatterNums = new Set<string>();
    for (const r of state.requests) {
      if (isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)) {
        if (r.threeEClientNumber) walledClientNums.add(r.threeEClientNumber.toLowerCase());
        if (r.threeEMatterNumber) walledMatterNums.add(r.threeEMatterNumber.toLowerCase());
      }
    }
    const safeThirdParty = overview.thirdPartyPayors.map((tp) => {
      const leadWalled = tp.leadClientNumber ? walledClientNums.has(tp.leadClientNumber.toLowerCase()) : false;
      const payorWalled = tp.payorClientNumber ? walledClientNums.has(tp.payorClientNumber.toLowerCase()) : false;
      if (!leadWalled && !payorWalled) return tp;
      return {
        ...tp,
        leadClientName: leadWalled ? '[Restricted Walled Record]' : tp.leadClientName,
        leadClientNumber: leadWalled ? null : tp.leadClientNumber,
        payorName: payorWalled ? '[Restricted Walled Record]' : tp.payorName,
        payorClientNumber: payorWalled ? null : tp.payorClientNumber,
        reason: 'Third-party payor relationship flagged (walled party details masked).',
      };
    });
    const safeDormantMatters = overview.dormantMattersSample.filter(
      (m) => !m.matterNumber || !walledMatterNums.has(m.matterNumber.toLowerCase())
    );
    res.json({
      ...overview,
      thirdPartyPayors: safeThirdParty,
      dormantMattersSample: safeDormantMatters,
    });
  });

  app.post('/api/admin/elite3e/intelligence/sync', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (!userHasAnyRole(user, ['it_admin', 'compliance_mlro', 'general_counsel'])) {
      await recordAudit(req, user, {
        action: 'ACCESS_DENIED',
        objectType: 'Elite3EBusinessIntelligence',
        objectId: 'sync',
        reason: 'Restricted to IT Admin, Compliance MLRO, or General Counsel.',
      });
      return res.status(403).json({ error: 'Access denied.' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode: 'auto' | 'full' | 'delta' =
      body.mode === 'full' ? 'full' : body.mode === 'delta' ? 'delta' : 'auto';
    if (threeESyncStatus.running) {
      return res.status(409).json({
        ok: false,
        configured: getElite3EPreviewReadiness().ready,
        error: 'A unified Elite 3E sync is already running via Parties & Ethical Walls → Elite 3E Read/Sync Adapter.',
        warnings: ['A unified Elite 3E sync is already running.'],
      });
    }
    const idempotencyKey = `idem-3e-intel-compat-${mode}-${Date.now()}`;
    const correlationId = `corr-${crypto.randomUUID().slice(0, 8)}`;
    const priorLocalMeta = getLocalElite3ESyncMeta();
    const plannedType: 'full' | 'delta' =
      mode === 'full' || !priorLocalMeta.hasLocalSnapshot ? 'full' : 'delta';
    threeESyncStatus.running = true;
    threeESyncStatus.stage = 'catalog';
    threeESyncStatus.syncType = plannedType;
    threeESyncStatus.correlationId = correlationId;
    threeESyncStatus.startedAt = new Date().toISOString();
    threeESyncStatus.finishedAt = null;
    threeESyncStatus.triggeredBy = user.name;
    threeESyncStatus.lastError = null;
    threeESyncStatus.lastResult = null;
    try {
      const outcome = await executeThreeECatalogSync({
        req,
        user,
        idempotencyKey,
        correlationId,
        mode,
      });
      if (!outcome.ok) {
        threeESyncStatus.lastError = outcome.error;
        return res.status(outcome.statusCode).json({
          ok: false,
          configured: getElite3EPreviewReadiness().ready,
          error: outcome.error,
          warnings: [outcome.error],
        });
      }
      threeESyncStatus.lastResult = outcome.summary;
      const b = outcome.summary.linkedTables?.businessIntel;
      return res.json({
        ok: b ? b.ok : true,
        configured: true,
        mode: outcome.summary.syncType,
        sourceOfTruth: 'Parties & Ethical Walls → Elite 3E Read/Sync Adapter (/api/integrations/3e-sync)',
        warnings: outcome.summary.syncResponse.warnings ?? [],
        counts: {
          invoicesCommitted: b?.invoicesCommitted ?? 0,
          matters: b?.matters ?? 0,
          payors: b?.payors ?? 0,
          sites: b?.sites ?? 0,
          addresses: b?.addresses ?? 0,
          receipts: b?.receipts ?? 0,
          timecards: b?.timecards ?? 0,
        },
        timecardEntityUsed: b?.timecardEntityUsed ?? null,
        lastSyncedAt: outcome.summary.syncResponse.syncedAtUtc,
      });
    } catch (err) {
      const msg = redactAllSecrets(err instanceof Error ? err.message : String(err));
      threeESyncStatus.lastError = msg;
      console.error('[elite3e/intelligence/sync] unexpected error:', msg);
      return res.status(500).json({
        ok: false,
        configured: true,
        error: msg || 'Elite 3E intelligence sync failed unexpectedly.',
        warnings: [msg || 'Elite 3E intelligence sync failed unexpectedly.'],
      });
    } finally {
      threeESyncStatus.running = false;
      threeESyncStatus.finishedAt = new Date().toISOString();
    }
  });

  app.get('/api/elite3e/intelligence/client-summary', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const clientNumber = typeof req.query.clientNumber === 'string' ? req.query.clientNumber.trim() : undefined;
    const rawEntity = typeof req.query.entityNo === 'string' ? req.query.entityNo.trim() : '';
    const entityNo = /^\d+$/.test(rawEntity) ? Number.parseInt(rawEntity, 10) : undefined;

    // Enforce Ethical Wall: deny client-level financial/address details if user is walled out of any matching request
    if (clientNumber) {
      const walledMatch = state.requests.find(
        (r) =>
          (r.threeEClientNumber ?? '').toLowerCase() === clientNumber.toLowerCase() &&
          isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)
      );
      if (walledMatch) {
        await recordAudit(req, user, {
          action: 'ACCESS_DENIED',
          objectType: 'Elite3EClientIntel',
          objectId: clientNumber,
          reason: 'Ethical Wall override blocked client intelligence lookup.',
        });
        return res.status(403).json({ error: 'Access denied by Ethical Wall.' });
      }
    }

    const summary = await getClientBusinessIntelSummary({
      pool: getActiveDbPool(),
      clientNumber: clientNumber || null,
      entityNo: entityNo ?? null,
    });
    res.json(summary);
  });

  app.get('/api/elite3e/intelligence/conflicts-affiliations', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    if (
      !userHasAnyRole(user, [
        'conflicts_analyst',
        'conflicts_counsel',
        'compliance_mlro',
        'general_counsel',
        'it_admin',
      ])
    ) {
      return res.status(403).json({ error: 'Conflicts or Compliance role required.' });
    }
    const clientNumber = typeof req.query.clientNumber === 'string' ? req.query.clientNumber.trim() : undefined;
    const rawEntity = typeof req.query.entityNo === 'string' ? req.query.entityNo.trim() : '';
    const entityNo = /^\d+$/.test(rawEntity) ? Number.parseInt(rawEntity, 10) : undefined;
    const requestId = typeof req.query.requestId === 'string' ? req.query.requestId.trim() : undefined;

    if (requestId) {
      const targetReq = state.requests.find((r) => r.id === requestId);
      if (targetReq && isUserWalledOut(user, targetReq, state.ethicalWalls, state.breakGlassRequests)) {
        await recordAudit(req, user, {
          action: 'ACCESS_DENIED',
          objectType: 'ConflictsAffiliations',
          objectId: requestId,
          reason: 'Ethical Wall override blocked 3E affiliation lookup for walled request.',
        });
        return res.status(403).json({ error: 'Access denied by Ethical Wall.' });
      }
    }

    const walledClientNumbers = new Set<string>();
    const walledEntityNumbers = new Set<number>();
    for (const r of state.requests) {
      if (!isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)) continue;
      if (r.threeEClientNumber) walledClientNumbers.add(r.threeEClientNumber.toLowerCase());
      for (const link of r.parties ?? []) {
        const entParty = state.parties.find((p) => p.id === link.partyId);
        if (entParty?.threeEPartyId && /^\d+$/.test(entParty.threeEPartyId.trim())) {
          walledEntityNumbers.add(Number.parseInt(entParty.threeEPartyId.trim(), 10));
        }
      }
    }

    const candidates: Array<{ clientNumber?: string; entityNo?: number }> = [];
    const seenCand = new Set<string>();
    const pushCand = (cn?: string, en?: number) => {
      const cleanCn = cn?.trim() || undefined;
      if (!cleanCn && en === undefined) return;
      const key = `${(cleanCn ?? '').toLowerCase()}|${en ?? ''}`;
      if (seenCand.has(key)) return;
      seenCand.add(key);
      candidates.push({ clientNumber: cleanCn, entityNo: en });
    };
    pushCand(clientNumber, entityNo);

    if (requestId) {
      const targetReq = state.requests.find((r) => r.id === requestId);
      if (targetReq) {
        if (targetReq.threeEClientNumber) pushCand(targetReq.threeEClientNumber, undefined);
        for (const link of targetReq.parties ?? []) {
          const p = state.parties.find((pt) => pt.id === link.partyId);
          if (!p?.threeEPartyId) continue;
          const rawId = p.threeEPartyId.trim();
          if (/^\d+$/.test(rawId)) {
            pushCand(undefined, Number.parseInt(rawId, 10));
          } else {
            pushCand(rawId, undefined);
          }
        }
      }
    }

    const primaryResult =
      candidates.length > 0
        ? findSharedAffiliationSignalsWithStatus({
            clientNumber: candidates[0].clientNumber,
            entityNo: candidates[0].entityNo,
            walledClientNumbers,
            walledEntityNumbers,
          })
        : findSharedAffiliationSignalsWithStatus({
            clientNumber,
            entityNo,
            walledClientNumbers,
            walledEntityNumbers,
          });

    const combinedSignals = [...primaryResult.signals];
    const seenKeys = new Set(combinedSignals.map((s) => s.matchKey));
    let resolvedClient = primaryResult.resolvedClient;
    let status = primaryResult.status;
    let message = primaryResult.message;

    if (primaryResult.status !== 'not_synced' && candidates.length > 1) {
      for (let i = 1; i < candidates.length; i++) {
        const resI = findSharedAffiliationSignalsWithStatus({
          clientNumber: candidates[i].clientNumber,
          entityNo: candidates[i].entityNo,
          walledClientNumbers,
          walledEntityNumbers,
        });
        if (!resolvedClient && resI.resolvedClient) resolvedClient = resI.resolvedClient;
        if (status !== 'ok' && resI.status === 'ok') status = 'ok';
        for (const sig of resI.signals) {
          if (seenKeys.has(sig.matchKey)) continue;
          seenKeys.add(sig.matchKey);
          combinedSignals.push(sig);
        }
      }
      if (status === 'ok') {
        message =
          combinedSignals.length > 0
            ? `Found ${combinedSignals.length} shared 3E affiliation signal${combinedSignals.length === 1 ? '' : 's'} (${combinedSignals.filter((s) => s.masked).length} masked by Ethical Wall).`
            : 'No shared 3E address or billing payor links found across currently synced records.';
      }
    }

    await recordAudit(req, user, {
      action: 'ELITE3E_AFFILIATION_SEARCH',
      objectType: 'ConflictsAffiliations',
      objectId: requestId || clientNumber || String(entityNo ?? 'none'),
      afterValue: `status=${status} total=${combinedSignals.length} masked=${combinedSignals.filter((s) => s.masked).length} sites=${primaryResult.intelStats.sites}`,
      reason: 'Ran Ethical Wall-filtered shared Site→Address and Payor affiliation lookup.',
    });

    res.json({
      status,
      message,
      intelStats: primaryResult.intelStats,
      resolvedClient,
      checkedIdentifiersCount: candidates.length,
      signals: combinedSignals,
    });
  });

  app.get('/api/elite3e/intelligence/matter-activity', async (req: Request, res: Response) => {
    const user = getActiveUser(req);
    const overview = await getBusinessIntelligenceOverview(getActiveDbPool());
    const walledMatterNums = new Set<string>();
    for (const r of state.requests) {
      if (isUserWalledOut(user, r, state.ethicalWalls, state.breakGlassRequests)) {
        if (r.threeEMatterNumber) walledMatterNums.add(r.threeEMatterNumber.toLowerCase());
      }
    }
    const safeDormantMatters = overview.dormantMattersSample.filter(
      (m) => !m.matterNumber || !walledMatterNums.has(m.matterNumber.toLowerCase())
    );
    res.json({
      hasData: overview.counts.timecards > 0 || overview.counts.matters > 0,
      timecardEntityUsed: overview.timecardEntityUsed,
      dormantMattersCount: overview.counts.dormantMatters,
      dormantMattersSample: safeDormantMatters,
      activeTimekeepersByIndex: overview.activeTimekeepersByIndex,
    });
  });

  registerPhase567Routes(app, {
    state,
    extra: phase567Extra,
    getActiveUser,
    getPublishedRiskModel,
    recordAudit,
  });

  registerUserGroupRoutes(app, {
    state,
    getActiveUser,
    recordAudit,
  });

  registerNexlRoutes(app, {
    state,
    getActiveUser,
    recordAudit,
  });

  registerProposalRoutes(app, {
    state,
    getActiveUser,
    recordAudit: (entry) => {
      void recordAudit(null, entry.actor, {
        action: entry.action,
        objectType: entry.entityType,
        objectId: entry.entityId,
        reason: entry.summary,
      });
    },
  });

  registerNbiControlPlaneRoutes(app, {
    state,
    getActiveUser,
    recordAudit,
  });

  registerElite3EPartyRelationshipRoutes(app, {
    state,
    getActiveUser,
  });

  registerElite3ECountryRoutes(app, {
    state,
    getActiveUser,
  });

  app.post('/api/admin/requests/purge-seeded', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!canAccessFunction(actor, 'purge_intakes', getCachedAccessMatrix())) {
      return res.status(403).json({
        error: 'Access denied. You do not have permission to delete seeded intake requests.',
      });
    }
    const seedIds = ['req-001', 'req-002', 'req-003', 'req-004', 'req-005'];
    const seedRefs = ['NBI-2026-0104', 'NBI-2026-0105', 'NBI-2026-0106', 'NBI-2026-0107', 'NBI-2026-0108'];
    const seedSyntheticUserIds = [
      'usr-req-01',
      'usr-fe-01',
      'usr-rp-01',
      'usr-rp-02',
      'usr-ca-01',
      'usr-cc-01',
      'usr-kyc-01',
      'usr-mlro-01',
      'usr-fin-01',
      'usr-gc-01',
      'usr-mc-01',
      'usr-it-01',
      'usr-aud-01',
      'usr-ea-01',
      'usr-ea-02',
      'usr-ea-03',
    ];
    const seedTitlePrefixes = [
      'al madar holding',
      'gulf horizon logistics',
      'crescent dune real estate',
      'sovereign digital infrastructure fund',
      'confidential diac arbitration — oasis sovereign',
    ];
    const seedSet = new Set(seedIds);
    const seedRefSet = new Set(seedRefs);
    const seedUserSet = new Set(seedSyntheticUserIds);
    const isSeededIntake = (r: IntakeRequest): boolean => {
      if (seedSet.has(r.id)) return true;
      if (seedRefSet.has(r.referenceNumber)) return true;
      if (seedUserSet.has(r.requesterId) || seedUserSet.has(r.responsiblePartnerId)) return true;
      if ((r.requesterEmail || '').trim().toLowerCase().endsWith('@hourani-synthetic.ae')) return true;
      const tLow = (r.title || '').trim().toLowerCase();
      if (seedTitlePrefixes.some((p) => tLow.startsWith(p))) return true;
      return false;
    };

    const matchedMemIds = state.requests.filter(isSeededIntake).map((r) => r.id);
    const pool = getActiveDbPool();
    const matchedDbIds: string[] = [];

    let deletedRequestsDb = 0;
    let deletedRenewalsDb = 0;
    let deletedMlroDb = 0;
    let deletedBridgerDb = 0;
    let dbSaved = false;

    let dbError: string | null = null;
    const isMissingTableErr = (err: unknown): boolean =>
      Boolean(err && typeof err === 'object' && (err as { code?: string }).code === '42P01');

    if (pool) {
      const client = await pool.connect().catch((err) => {
        dbError = (err as Error).message;
        return null;
      });
      if (client) {
        try {
          await client.query('BEGIN');
          await client.query(
            `SELECT set_config('app.current_user_id', $1, true),
                    set_config('app.current_user_role', $2, true),
                    set_config('app.current_user_practice', $3, true),
                    set_config('app.allow_admin_intake_purge', 'true', true)`,
            [actor.id, actor.role, actor.practice]
          );
          const found = await client.query<{ id: string }>(
            `SELECT id FROM public.requests
             WHERE id = ANY($1::text[])
                OR reference_number = ANY($2::text[])
                OR requester_id = ANY($3::text[])
                OR responsible_partner_id = ANY($3::text[])
                OR LOWER(COALESCE(payload_jsonb->>'requesterEmail', '')) LIKE '%@hourani-synthetic.ae'
                OR LOWER(title) LIKE 'al madar holding%'
                OR LOWER(title) LIKE 'gulf horizon logistics%'
                OR LOWER(title) LIKE 'crescent dune real estate%'
                OR LOWER(title) LIKE 'sovereign digital infrastructure fund%'
                OR LOWER(title) LIKE 'confidential diac arbitration — oasis sovereign%'`,
            [seedIds, seedRefs, seedSyntheticUserIds]
          );
          for (const row of found.rows) {
            if (row.id) matchedDbIds.push(row.id);
          }
          const targetIds = Array.from(new Set([...seedIds, ...matchedMemIds, ...matchedDbIds]));
          const execSafeDelete = async (sql: string, params: unknown[]): Promise<number> => {
            await client.query('SAVEPOINT sp_del');
            try {
              const r = await client.query(sql, params);
              await client.query('RELEASE SAVEPOINT sp_del');
              return r.rowCount ?? 0;
            } catch (e) {
              await client.query('ROLLBACK TO SAVEPOINT sp_del');
              if (isMissingTableErr(e)) return 0;
              throw e;
            }
          };
          deletedBridgerDb = await execSafeDelete(
            `DELETE FROM public.bridger_screening_runs WHERE request_id = ANY($1::text[])`,
            [targetIds]
          );
          deletedRenewalsDb = await execSafeDelete(
            `DELETE FROM public.document_renewal_requests WHERE request_id = ANY($1::text[])`,
            [targetIds]
          );
          await execSafeDelete(`DELETE FROM public.kyc_document_reviews WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.conflict_waivers WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.conflict_search_snapshots WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.client_portal_sessions WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.ocg_obligations WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.periodic_reviews WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.process_rule_evaluations WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.request_conditions WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.request_documents WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.request_parties WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.comments WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.documents WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.matter_parties WHERE request_id = ANY($1::text[])`, [targetIds]);
          deletedMlroDb = await execSafeDelete(
            `DELETE FROM public.mlro_restricted_cases WHERE linked_request_id = ANY($1::text[])`,
            [targetIds]
          );
          await execSafeDelete(`DELETE FROM public.mlro_cases WHERE linked_request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.monitoring_alerts WHERE request_id = ANY($1::text[])`, [targetIds]);
          await execSafeDelete(`DELETE FROM public.ethical_walls WHERE request_id = ANY($1::text[])`, [targetIds]);
          const rDel = await client.query(`DELETE FROM public.requests WHERE id = ANY($1::text[])`, [targetIds]);
          deletedRequestsDb = rDel.rowCount ?? 0;
          await client.query('COMMIT');
          dbSaved = true;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          dbError = (err as Error).message;
          console.warn('[purge-seeded] PostgreSQL delete failed:', dbError);
        } finally {
          client.release();
        }
      }
    }

    if ((pool && !dbSaved) || (isPostgresOnlyMode() && !dbSaved)) {
      return res.status(pool ? 500 : 503).json({
        error: `Could not delete seeded intakes from PostgreSQL: ${dbError || 'database disconnected'}`,
        code: isPostgresOnlyMode() ? 'POSTGRESQL_REQUIRED' : 'POSTGRESQL_DELETE_FAILED',
      });
    }

    const purgeSet = new Set([...seedIds, ...matchedMemIds, ...matchedDbIds]);

    const beforeReq = state.requests.length;
    state.requests = state.requests.filter((r) => !purgeSet.has(r.id) && !isSeededIntake(r));
    const removedRequestsMem = beforeReq - state.requests.length;

    const beforeWalls = state.ethicalWalls.length;
    state.ethicalWalls = state.ethicalWalls.filter((w) => !purgeSet.has(w.requestId));
    const removedWallsMem = beforeWalls - state.ethicalWalls.length;

    const beforeMlro = state.mlroCases.length;
    state.mlroCases = state.mlroCases.filter((m) => !purgeSet.has(m.linkedRequestId));
    const removedMlroMem = beforeMlro - state.mlroCases.length;

    const beforeRenewals = state.documentRenewalRequests.length;
    state.documentRenewalRequests = state.documentRenewalRequests.filter(
      (dr) => !dr.requestId || !purgeSet.has(dr.requestId)
    );
    const removedRenewalsMem = beforeRenewals - state.documentRenewalRequests.length;

    state.monitoringAlerts = state.monitoringAlerts.filter(
      (a) => !a.requestId || !purgeSet.has(a.requestId)
    );
    phase567Extra.ocgObligations = phase567Extra.ocgObligations.filter((o) => !purgeSet.has(o.requestId));
    phase567Extra.periodicReviews = phase567Extra.periodicReviews.filter((p) => !purgeSet.has(p.requestId));
    phase567Extra.processRuleEvaluations = phase567Extra.processRuleEvaluations.filter(
      (e) => !purgeSet.has(e.requestId)
    );

    lastRequestsDbSyncAt = Date.now();
    if (!isPostgresOnlyMode()) {
      saveLocalRequestsSnapshot(state.requests);
      saveLocalTable('requests', state.requests);
      saveLocalTable('ethical_walls', state.ethicalWalls);
      saveLocalTable('mlro_cases', state.mlroCases);
      saveLocalTable('document_renewal_requests', state.documentRenewalRequests);
      saveLocalTable('monitoring_alerts', state.monitoringAlerts);
      saveLocalTable('ocg_obligations', phase567Extra.ocgObligations);
      saveLocalTable('periodic_reviews', phase567Extra.periodicReviews);
      saveLocalTable('process_rule_evaluations', phase567Extra.processRuleEvaluations);
    }

    let dbRemainingCount: number | null = null;
    if (pool && dbSaved) {
      const cntRes = await pool
        .query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.requests`)
        .catch(() => null);
      if (cntRes?.rows[0]) dbRemainingCount = Number(cntRes.rows[0].cnt);
    }

    const remainingPreview = state.requests.slice(0, 10).map((r) => ({
      id: r.id,
      referenceNumber: r.referenceNumber,
      title: r.title,
      requesterId: r.requesterId,
      responsiblePartnerId: r.responsiblePartnerId,
    }));

    await recordAudit(req, actor, {
      action: 'SEEDED_INTAKES_PURGED',
      objectType: 'IntakeRequest',
      objectId: Array.from(purgeSet).join(','),
      afterValue: `removedMem=${removedRequestsMem} deletedDb=${deletedRequestsDb} wallsRemoved=${removedWallsMem} mlroRemoved=${Math.max(removedMlroMem, deletedMlroDb)} renewalsRemoved=${Math.max(removedRenewalsMem, deletedRenewalsDb)} bridgerRemoved=${deletedBridgerDb} remainingRequests=${dbRemainingCount ?? state.requests.length}`,
      reason: 'Deleted old seeded demo intake requests and any intakes associated with removed synthetic users.',
    });

    res.json({
      ok: true,
      dbSaved,
      removedRequests: Math.max(removedRequestsMem, deletedRequestsDb),
      removedWalls: removedWallsMem,
      removedMlroCases: Math.max(removedMlroMem, deletedMlroDb),
      removedRenewals: Math.max(removedRenewalsMem, deletedRenewalsDb),
      removedBridgerRuns: deletedBridgerDb,
      remainingRequests: dbRemainingCount ?? state.requests.length,
      remainingPreview,
    });
  });

  app.get('/api/admin/access-matrix', (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!canAccessPage(actor, 'users_groups', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. Users & Groups permission is required to view the Access Matrix.' });
    }
    res.json({
      matrix: getCachedAccessMatrix(),
      canEdit: canAccessFunction(actor, 'manage_access_matrix', getCachedAccessMatrix()),
    });
  });

  app.put('/api/admin/access-matrix', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!canAccessFunction(actor, 'manage_access_matrix', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. Only IT Administrator or General Counsel may edit the Access Matrix.' });
    }
    try {
      const prev = getCachedAccessMatrix();
      const { matrix, dbSaved } = await saveAccessMatrix(getActiveDbPool(), req.body?.matrix ?? req.body, actor.name);
      await recordAudit(req, actor, {
        action: 'ACCESS_MATRIX_UPDATED',
        objectType: 'AccessMatrixConfig',
        objectId: 'default',
        beforeValue: `overrides=${Object.keys(prev.userOverrides).length}`,
        afterValue: `overrides=${Object.keys(matrix.userOverrides).length}`,
        reason: typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Role and user access matrix update',
      });
      res.json({ ok: true, matrix, dbSaved });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/access-matrix/reset', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!canAccessFunction(actor, 'manage_access_matrix', getCachedAccessMatrix())) {
      return res.status(403).json({ error: 'Access denied. Only IT Administrator or General Counsel may reset the Access Matrix.' });
    }
    try {
      const defaults = buildDefaultAccessMatrix();
      const { matrix, dbSaved } = await saveAccessMatrix(getActiveDbPool(), defaults, actor.name);
      await recordAudit(req, actor, {
        action: 'ACCESS_MATRIX_RESET',
        objectType: 'AccessMatrixConfig',
        objectId: 'default',
        afterValue: 'Reset to default role matrix (0 user overrides)',
        reason: 'Administrator reset Access Matrix to defaults',
      });
      res.json({ ok: true, matrix, dbSaved });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/requests/purge-all', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!canAccessFunction(actor, 'purge_intakes', getCachedAccessMatrix())) {
      return res.status(403).json({
        error: 'Access denied. You do not have permission to archive or manage bulk intake retention.',
      });
    }
    const { archiveOnly, reason } = (req.body ?? {}) as {
      archiveOnly?: boolean;
      reason?: string;
    };

    // Hard deletion is prohibited by migration 0030 retention triggers (UAE AML 5-year rolling retention + Legal Hold).
    if (!archiveOnly) {
      await recordAudit(req, actor, {
        action: 'HARD_DELETE_PURGE_BLOCKED',
        objectType: 'IntakeRequest',
        objectId: 'ALL',
        afterValue: '409 Conflict - retention compliance enforced',
        reason: 'Attempted bulk hard delete blocked by no-hard-delete retention guardrail.',
      });
      return res.status(409).json({
        error:
          'Hard deletion of intake records is prohibited for UAE AML/CFT retention compliance (5-year rolling retention + Legal Hold). Pass { archiveOnly: true, reason: "..." } to soft-archive non-legal-hold requests.',
        code: 'RETENTION_NO_HARD_DELETE',
      });
    }

    const archiveReason = String(reason ?? '').trim();
    if (archiveReason.length < 5) {
      return res.status(400).json({
        error: 'A clear archive reason (minimum 5 characters) is required for soft-archiving.',
      });
    }

    const now = new Date().toISOString();
    const pool = getActiveDbPool();
    let archivedDb = 0;
    let skippedLegalHoldDb = 0;
    let dbSaved = false;

    if (pool) {
      const client = await pool.connect().catch(() => null);
      if (client) {
        try {
          await client.query('BEGIN');
          await client.query(
            `SELECT set_config('app.current_user_id', $1, true),
                    set_config('app.current_user_role', $2, true),
                    set_config('app.current_user_practice', $3, true)`,
            [actor.id, actor.role, actor.practice]
          );
          const archRes = await client.query(
            `UPDATE public.requests
                SET is_archived = TRUE,
                    archived_at = $1::timestamptz,
                    archived_by = $2,
                    archive_reason = $3
              WHERE COALESCE(is_archived, FALSE) = FALSE
                AND COALESCE(legal_hold, FALSE) = FALSE`,
            [now, actor.id, archiveReason]
          );
          archivedDb = archRes.rowCount ?? 0;
          const holdRes = await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
               FROM public.requests
              WHERE COALESCE(is_archived, FALSE) = FALSE
                AND COALESCE(legal_hold, FALSE) = TRUE`
          );
          skippedLegalHoldDb = Number(holdRes.rows[0]?.cnt ?? 0);
          await client.query('COMMIT');
          dbSaved = true;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          console.warn('[purge-all/soft-archive] PostgreSQL update failed:', (err as Error).message);
          return res.status(500).json({
            error: `Soft-archive failed in PostgreSQL: ${(err as Error).message}`,
            code: 'POSTGRESQL_ARCHIVE_FAILED',
          });
        } finally {
          client.release();
        }
      }
    }

    if (isPostgresOnlyMode() && !dbSaved) {
      return res.status(503).json({
        error: 'PostgreSQL is required to soft-archive intake requests.',
        code: 'POSTGRESQL_REQUIRED',
      });
    }

    let archivedMem = 0;
    let skippedLegalHoldMem = 0;
    for (const r of state.requests) {
      if (r.isArchived) continue;
      if (r.legalHold) {
        skippedLegalHoldMem += 1;
        continue;
      }
      r.isArchived = true;
      r.archivedAt = now;
      r.archivedBy = actor.id;
      r.archiveReason = archiveReason;
      archivedMem += 1;
    }

    lastRequestsDbSyncAt = Date.now();
    if (!isPostgresOnlyMode()) {
      saveLocalRequestsSnapshot(state.requests);
      saveLocalTable('requests', state.requests);
    }

    await recordAudit(req, actor, {
      action: 'ALL_INTAKES_SOFT_ARCHIVED',
      objectType: 'IntakeRequest',
      objectId: 'ALL',
      afterValue: `archivedMem=${archivedMem} archivedDb=${archivedDb} skippedLegalHold=${Math.max(skippedLegalHoldMem, skippedLegalHoldDb)}`,
      reason: archiveReason,
    });

    res.json({
      ok: true,
      mode: 'soft_archive',
      dbSaved,
      archivedRequests: Math.max(archivedMem, archivedDb),
      skippedLegalHold: Math.max(skippedLegalHoldMem, skippedLegalHoldDb),
      removedRequests: 0,
      remainingRequests: state.requests.filter((r) => !r.isArchived).length,
    });
  });

  async function purgeHouraniSyntheticUsers(pool: ReturnType<typeof getActiveDbPool>) {
    const isSyntheticDomain = (email?: string | null) =>
      (email || '').trim().toLowerCase().endsWith('@hourani-synthetic.ae');

    const memIds = state.personas
      .filter((u) => isSyntheticDomain(u.email))
      .map((u) => u.id);
    const dbIds: string[] = [];
    let deletedUsersDb = 0;
    let deletedMembershipsDb = 0;
    let deletedMappingsDb = 0;
    let dbSaved = false;

    if (pool) {
      try {
        const found = await pool.query<{ id: string }>(
          `SELECT id FROM public.users WHERE LOWER(email) LIKE '%@hourani-synthetic.ae'`
        );
        for (const row of found.rows) {
          if (row.id) dbIds.push(row.id);
        }
        const allIds = Array.from(new Set([...memIds, ...dbIds]));
        if (allIds.length > 0) {
          await pool
            .query(`UPDATE public.users SET manager_id = NULL WHERE manager_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`UPDATE public.entra_synced_users SET local_user_id = NULL WHERE local_user_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`UPDATE public.elite3e_partners SET linked_user_id = NULL WHERE linked_user_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`UPDATE public.document_renewal_requests SET assigned_ea_id = NULL WHERE assigned_ea_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`UPDATE public.document_renewal_requests SET uploaded_by_ea_id = NULL WHERE uploaded_by_ea_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`UPDATE public.break_glass_requests SET approver_id = NULL WHERE approver_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`DELETE FROM public.break_glass_requests WHERE requester_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`DELETE FROM public.delegations WHERE from_user_id = ANY($1::text[]) OR to_user_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`DELETE FROM public.ethical_wall_members WHERE user_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          await pool
            .query(`DELETE FROM public.access_recertifications WHERE user_id = ANY($1::text[])`, [allIds])
            .catch(() => null);
          const mapDel = await pool
            .query(`DELETE FROM public.partner_ea_mappings WHERE partner_user_id = ANY($1::text[]) OR ea_user_id = ANY($1::text[])`, [allIds])
            .catch(() => ({ rowCount: 0 }));
          deletedMappingsDb = mapDel.rowCount ?? 0;
          const memDel = await pool
            .query(`DELETE FROM public.user_group_memberships WHERE user_id = ANY($1::text[])`, [allIds])
            .catch(() => ({ rowCount: 0 }));
          deletedMembershipsDb = memDel.rowCount ?? 0;
          const uDel = await pool.query(`DELETE FROM public.users WHERE id = ANY($1::text[])`, [allIds]);
          deletedUsersDb = uDel.rowCount ?? 0;
        }
        await pool
          .query(`DELETE FROM public.entra_synced_users WHERE LOWER(email) LIKE '%@hourani-synthetic.ae'`)
          .catch(() => null);
        dbSaved = true;
      } catch (err) {
        console.warn('[purge-synthetic] PostgreSQL delete warning:', (err as Error).message);
      }
    }

    const rmSet = new Set([...memIds, ...dbIds]);
    const beforeUsers = state.personas.length;
    state.personas = state.personas
      .filter((u) => !rmSet.has(u.id) && !isSyntheticDomain(u.email))
      .map((u) => (u.managerId && rmSet.has(u.managerId) ? { ...u, managerId: undefined } : u));
    const removedUsersMem = beforeUsers - state.personas.length;

    const beforeMem = state.userGroupMemberships.length;
    state.userGroupMemberships = state.userGroupMemberships.filter((m) => !rmSet.has(m.userId));
    const removedMem = beforeMem - state.userGroupMemberships.length;

    const beforeMaps = state.partnerEaMappings.length;
    state.partnerEaMappings = state.partnerEaMappings.filter(
      (m) => !rmSet.has(m.eaUserId) && (!m.partnerUserId || !rmSet.has(m.partnerUserId))
    );
    const removedMaps = beforeMaps - state.partnerEaMappings.length;

    state.delegations = state.delegations.filter(
      (d) => !rmSet.has(d.fromUserId) && !rmSet.has(d.toUserId)
    );
    state.breakGlassRequests = state.breakGlassRequests.filter((bg) => !rmSet.has(bg.requesterId));
    state.accessRecertifications = state.accessRecertifications.filter((r) => !rmSet.has(r.userId));
    state.ethicalWalls = state.ethicalWalls.map((w) => ({
      ...w,
      excludedUserIds: w.excludedUserIds.filter((uid) => !rmSet.has(uid)),
      memberUserIds: w.memberUserIds.filter((uid) => !rmSet.has(uid)),
      acknowledgements: w.acknowledgements.filter((a) => !rmSet.has(a.userId)),
    }));
    state.documentRenewalRequests = state.documentRenewalRequests.map((dr) => ({
      ...dr,
      assignedEaId: dr.assignedEaId && rmSet.has(dr.assignedEaId) ? undefined : dr.assignedEaId,
      uploadedByEaId: dr.uploadedByEaId && rmSet.has(dr.uploadedByEaId) ? undefined : dr.uploadedByEaId,
    }));
    for (const p of state.elite3ePartners) {
      if (p.linkedUserId && rmSet.has(p.linkedUserId)) {
        p.linkedUserId = null;
      }
    }

    if (removedUsersMem > 0 || removedMem > 0) {
      saveLocalUsersSnapshot({
        users: state.personas,
        groups: state.securityGroups,
        memberships: state.userGroupMemberships,
      });
    }
    if (removedMaps > 0) {
      saveLocalPartnerEaMappingsSnapshot(state.partnerEaMappings);
    }

    return {
      dbSaved,
      removedUsers: Math.max(removedUsersMem, deletedUsersDb),
      removedMemberships: Math.max(removedMem, deletedMembershipsDb),
      removedMappings: Math.max(removedMaps, deletedMappingsDb),
      remainingUsers: state.personas.length,
    };
  }

  app.post('/api/admin/users/purge-synthetic', async (req: Request, res: Response) => {
    const actor = getActiveUser(req);
    if (!userHasAnyRole(actor, ['it_admin', 'general_counsel'])) {
      return res.status(403).json({
        error: 'Access denied. Only IT Administrator or General Counsel can remove @hourani-synthetic.ae users.',
      });
    }
    const pool = getActiveDbPool();
    const result = await purgeHouraniSyntheticUsers(pool);
    await recordAudit(req, actor, {
      action: 'SYNTHETIC_DOMAIN_USERS_PURGED',
      objectType: 'User',
      objectId: '*@hourani-synthetic.ae',
      afterValue: `removedUsers=${result.removedUsers} removedMemberships=${result.removedMemberships} removedMappings=${result.removedMappings} remainingUsers=${result.remainingUsers} dbSaved=${result.dbSaved}`,
      reason: 'Removed all @hourani-synthetic.ae users and dependent references across the platform.',
    });
    res.json({ ok: true, ...result });
  });

  // Ensure unmatched /api/* routes always return JSON 404 (never fall through to SPA index.html)
  app.all('/api/*', (req: Request, res: Response) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.path}`,
    });
  });

  // -------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Production Dist
  // -------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  // Global error handler — never expose internal stack traces to clients
  app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err.message);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Internal server error' });
  });

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
});
}

startServer();
