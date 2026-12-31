export type Role =
  | 'none'
  | 'requester'
  | 'fee_earner'
  | 'executive_assistant'
  | 'responsible_partner'
  | 'conflicts_analyst'
  | 'conflicts_counsel'
  | 'kyc_analyst'
  | 'compliance_mlro'
  | 'finance'
  | 'general_counsel'
  | 'management_committee'
  | 'it_admin'
  | 'read_only_auditor';

export type Jurisdiction = 'onshore' | 'DIFC' | 'ADGM' | 'KSA' | 'other';

export type RequestType =
  | 'new_client'
  | 'new_matter_existing_client'
  | 'new_party_added'
  | 'change_scope_ownership'
  | 'matter_reopening'
  | 'lateral_hire_screening'
  | 'periodic_kyc_review'
  | 'matter_closure';

export type WorkflowState =
  | 'Draft'
  | 'Submitted'
  | 'Triage'
  | 'Conflicts review'
  | 'KYC review'
  | 'Risk assessment'
  | 'Approvals'
  | 'Engagement letter'
  | 'Opening'
  | 'Open';

export type SideState =
  | 'Information requested'
  | 'On hold'
  | 'Rejected'
  | 'Withdrawn'
  | 'Conditionally approved';

export type GateId = 'G0' | 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8';

export type RiskBand = 'Low' | 'Medium' | 'High';

export interface UserPersona {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** All assigned RBAC roles (always includes primary `role` first). */
  roles?: Role[];
  roleLabel: string;
  office: string;
  practice: string;
  department: string;
  managerId?: string;
  entraObjectId: string;
  jobTitle?: string;
  roleManuallyOverridden?: boolean;
  mfaVerified: boolean;
  active: boolean;
}

export type PartyType = 'individual' | 'company' | 'trust_foundation' | 'government';
export type PartyClientType =
  | 'individual'
  | 'listed'
  | 'government'
  | 'private_company'
  | 'trust_foundation_layered';
export type MatterRelationship =
  | 'client'
  | 'joint_client'
  | 'adverse'
  | 'related'
  | 'witness'
  | 'intermediary'
  | 'other';

export interface CorporateOwner {
  id: string;
  nameEn: string;
  nameAr?: string;
  ownershipPct?: number;
  role: 'ubo' | 'senior_official_fallback' | 'director' | 'parent_company' | 'subsidiary';
  nationalityOrCountry: string;
  verified: boolean;
  pepStatus: 'none' | 'former_or_associate_low' | 'current_pep_or_family';
  idExpiryDate?: string;
}

export interface PartyRecord {
  id: string;
  threeEPartyId?: string;
  nameEn: string;
  nameAr?: string;
  aliases: string[];
  formerNames: string[];
  tradingNames?: string[];
  transliterationVariants?: string[];
  partyType: PartyType;
  clientType?: PartyClientType;
  identifiers: {
    tradeLicenseOrPassport?: string;
    emiratesIdOrNationalId?: string;
    emiratesId?: string;
    passportNumber?: string;
    tradeLicense?: string;
    lei?: string;
    duns?: string;
    issuingJurisdiction?: string;
  };
  country: string;
  nationalityOrIncorporation?: string;
  industry: string;
  industryRisk: 'standard' | 'elevated' | 'high';
  countryRisk: 'standard' | 'elevated' | 'high';
  ownersAndDirectors: CorporateOwner[];
  ownershipComplexity: 'simple' | 'private_layered' | 'trust_nominee';
  isMerged?: boolean;
  mergedIntoPartyId?: string;
  lastUpdatedAt: string;
  lastUpdatedBy: string;
  source: string;
  nbiArchiveCode?: string;
  sharePointFolderPath?: string;
  sharePointItemId?: string;
  sharePointFolderUrl?: string;
  // Phase 1 normalized client intake extensions
  registeredAddress?: string;
  email?: string;
  phone?: string;
  billingAddress?: string;
  billingContact?: string;
  groupParentName?: string;
  groupParentPartyId?: string;
  referralSource?: string;
}

export type PartyRelationshipRole =
  | 'parent_company'
  | 'subsidiary'
  | 'shareholder'
  | 'director'
  | 'beneficial_owner'
  | 'senior_managing_official'
  | 'owner'
  | 'signatory'
  | 'affiliate'
  | 'adverse_party';

export type VerificationSource =
  | 'DED'
  | 'DIFC'
  | 'ADGM'
  | 'MOJ'
  | 'Moody_Diligencia_Placeholder'
  | 'Intake_Form'
  | 'Elite_3E';

export interface PartyRelationship {
  id: string;
  subjectPartyId: string;
  relatedPartyId?: string;
  relatedNameEn: string;
  relatedNameAr?: string;
  relationshipRole: PartyRelationshipRole;
  ownershipPct?: number;
  isUboAbove25Threshold: boolean;
  isSeniorOfficialFallback: boolean;
  nationalityOrJurisdiction: string;
  effectiveFrom: string;
  effectiveTo?: string;
  version: number;
  isHistorical: boolean;
  verificationStatus: 'verified' | 'unverified' | 'gap';
  verificationSource: VerificationSource;
  reviewerId?: string;
  reviewerName?: string;
  reviewedAt?: string;
  pepStatus: 'none' | 'former_or_associate_low' | 'current_pep_or_family';
  // Phase 1 extensions
  requestId?: string;
  partyType?: 'individual' | 'company' | 'trust' | 'government' | 'other';
  controlBasis?: string;
  isActive?: boolean;
  supersededAt?: string;
}

export interface DuplicatePartyCandidate {
  id: string;
  partyAId: string;
  partyBId: string;
  matchScore: number;
  matchReasons: string[];
  status: 'pending' | 'merged' | 'dismissed';
  reviewedBy?: string;
  reviewedAt?: string;
  notes?: string;
}

export interface ThreeESyncRunRecord {
  id: string;
  correlationId: string;
  idempotencyKey: string;
  resourceScope: string;
  status: 'completed' | 'held_vendor_unavailable' | 'failed';
  recordsSynced: number;
  createdBy: string;
  createdAt: string;
}

export interface SynonymEntry {
  id: string;
  version?: number;
  term: string;
  variants: string[];
  category: 'abbreviation' | 'arabic_transliteration' | 'legal_suffix' | 'entity_alias';
  approvedBy: string;
  active: boolean;
  updatedAt?: string;
}

export interface SearchListItem {
  id: string;
  term: string;
  sourceType:
    | 'party'
    | 'former_name'
    | 'alias'
    | 'parent_subsidiary'
    | 'ubo'
    | 'director'
    | 'lateral_hire'
    | 'personal_interest'
    | 'manual';
  sourceLabel: string;
  included: boolean;
}

export type HitGroup = 'issue' | 'no_issue' | 'uncertain' | 'excluded';
export type HitDisposition = 'pending' | 'cleared_no_issue' | 'issue_confirmed' | 'waiver_required' | 'excluded_noise';
export type IssueClassification = 'direct' | 'positional' | 'commercial' | 'former_client' | 'personal_interest';

export interface ConflictHit {
  id: string;
  searchRunId: string;
  queriedPartyName: string;
  matchedRecordId: string;
  matchedNameEn: string;
  matchedNameAr?: string;
  matchedContext: string;
  matchType: 'exact' | 'fuzzy' | 'phonetic' | 'arabic_transliteration' | 'synonym';
  confidence: number;
  suggestedGroup: HitGroup;
  suggestionReason: string;
  disposition: HitDisposition;
  dispositionReason?: string;
  issueClassification?: IssueClassification;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  isWalledMasked: boolean;
  maskedContactPerson?: string;
  deltaNew?: boolean;
}

export interface LawyerQuery {
  id: string;
  requestId: string;
  targetUserId: string;
  targetUserName: string;
  question: string;
  sentAt: string;
  slaHours?: number;
  dueAt?: string;
  status: 'awaiting_reply' | 'replied';
  reply?: string;
  repliedAt?: string;
}

export interface WaiverOrCondition {
  id: string;
  kind: 'waiver' | 'consent_letter' | 'condition';
  title: string;
  consentingParty?: string;
  wording?: string;
  scope: string;
  issueDate?: string;
  ownerId: string;
  ownerName: string;
  dueDate: string;
  expiryDate?: string;
  signedCopyRef?: string;
  signedFileName?: string;
  signedStoragePath?: string;
  signedUploadedBy?: string;
  signedUploadedAt?: string;
  status: 'pending' | 'satisfied' | 'overdue' | 'declined';
  consequenceIfMissed: string;
}

export type ConflictsEscalationLevel = 'analyst' | 'conflicts_counsel' | 'gc_committee';

export interface ConflictSearchRun {
  id: string;
  requestId: string;
  runAt: string;
  runBy: string;
  dataSnapshotAt?: string;
  synonymLibraryVersion?: string;
  executionMs?: number;
  searchTerms: string[];
  compiledSearchList?: SearchListItem[];
  searchListConfirmedBy?: string;
  searchListConfirmedAt?: string;
  synonymsUsed: string[];
  snapshotHash: string;
  previousSnapshotHash?: string;
  isDiffRerun?: boolean;
  hits: ConflictHit[];
  lawyerQueries: LawyerQuery[];
  waiversAndConditions: WaiverOrCondition[];
  outcome?: 'clear' | 'clear_with_conditions' | 'waiver_required' | 'decline';
  counselEscalated: boolean;
  escalationLevel?: ConflictsEscalationLevel;
  escalatedBy?: string;
  escalatedAt?: string;
  escalationReason?: string;
  clearanceReportId?: string;
}

export type ScreeningMatchDisposition = 'unresolved' | 'false_positive' | 'true_match';

export interface BridgerHitDossier {
  profileId?: string;
  entityType?: string;
  inputEntityType?: string;
  inputName?: string;
  bestName?: string;
  primaryName?: string;
  nameScore?: number;
  gender?: string;
  entityStatus?: string;
  deceasedDate?: string;
  akaNames?: Array<{ name: string; type?: string; category?: string; scriptType?: string }>;
  ids?: Array<{ number: string; label?: string; type?: string; issuer?: string; score?: number; inputValue?: string }>;
  addresses?: Array<{ formatted: string; type?: string; category?: string; score?: number }>;
  nationalities?: Array<{ value: string; type?: string; score?: number }>;
  dobs?: Array<{ value: string; score?: number }>;
  phones?: Array<{ number: string; type?: string }>;
  screeningList?: {
    name?: string;
    fileBuild?: string;
    publishedDate?: string;
    entityCreated?: string;
    entityLastUpdated?: string;
    position?: string;
    entityStatus?: string;
    listReferenceNumber?: string;
  };
  segments?: Array<{
    segment: string;
    country?: string;
    source?: string;
    detail?: string;
    subCategories?: string[];
    dateModified?: string;
  }>;
  relationships?: Array<{
    entityId?: string;
    entityName: string;
    group?: string;
    type?: string;
    ownershipPercentage?: string;
    segments?: string;
    source?: string;
  }>;
  comments?: string;
  recordSources?: Array<{ uri: string; source?: string; subCategories?: string[] }>;
  conflicts?: string[];
  imageUrl?: string;
}

export interface ScreeningHitDetails {
  resultId?: string;
  runId?: string;
  recordId?: string;
  entityUniqueId?: string;
  listName?: string;
  listPublishedDate?: string;
  listType?: string;
  listedOn?: string;
  referenceNumber?: string;
  entityType?: string;
  bestNameScore?: number;
  autoFalsePositive?: boolean;
  categories?: string[];
  reasonListed?: string;
  primaryNameAr?: string;
  matchedAlias?: string;
  aliases?: string[];
  country?: string;
  nationality?: string;
  dobOrIncorporation?: string;
  datesOfBirth?: string[];
  addresses?: string[];
  identifiers?: string[];
  sanctionsPrograms?: string[];
  pepPositions?: string[];
  adverseMediaItems?: string[];
  enforcementItems?: string[];
  comments?: string;
  matchReason?: string;
  additionalFields?: Array<{ label: string; value: string }>;
  dossier?: BridgerHitDossier;
}

export interface ScreeningMatch {
  id: string;
  subjectPartyId: string;
  subjectName: string;
  listSource: 'UAE Local Terrorist List' | 'UN Consolidated List' | 'OFAC SDN List' | 'PEP Watchlist' | 'Adverse Media';
  matchedName: string;
  confidence: number;
  suggestedDisposition: ScreeningMatchDisposition;
  evidenceSummary: string;
  disposition: ScreeningMatchDisposition;
  dispositionReason?: string;
  aiRelevanceSummary?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  details?: ScreeningHitDetails;
}

export interface KycCddRecord {
  id: string;
  requestId: string;
  clientPartyId: string;
  clientName: string;
  inAmlScope: boolean;
  amlScopeRationale: string;
  cddLevel: 'simplified' | 'standard' | 'enhanced';
  cddStatus: 'not_started' | 'external_sent' | 'evidence_collected' | 'verified' | 'incomplete_refer_mlro';
  uboVerified: boolean;
  seniorOfficialFallbackUsed: boolean;
  sourceOfFunds: string;
  sourceOfWealth: string;
  sofVerified: boolean;
  eddCompleted: boolean;
  eddNotes?: string;
  externalPortalStatus: 'not_sent' | 'awaiting_client' | 'submitted' | 'verified';
  externalPortalToken?: string;
  externalPortalExpiresAt?: string;
  externalPortalClientEmail?: string;
  uaePassVerified?: boolean;
  uaePassRef?: string;
  sofExtractionSummary?: string;
  sofUploadedFiles?: Array<{ docId?: string; fileName: string; storagePath: string; uploadedAt: string }>;
  documentExpiryDate?: string;
  reusedFrom3E?: boolean;
  reusedValidUntil?: string;
  jointRetainerConsentSigned?: boolean;
  tippingOffNeutralStatus?: boolean;
  screeningMatches: ScreeningMatch[];
  lastScreenedAt?: string;
  lastScreenedBy?: string;
  lastScreeningMode?: 'hybrid' | 'bridger_only' | 'local_lists_only';
  lastScreeningEnvironment?: 'test' | 'production';
  lastScreeningListsChecked?: string[];
  lastScreeningSubjectsCount?: number;
  lastScreeningHitCount?: number;
  lastScreeningCorrelationId?: string;
  screeningDecision?: 'clear' | 'escalated_mlro' | 'false_positive_resolved' | 'true_match_non_sanctions';
  screeningDecisionLabel?: string;
  screeningDecisionAt?: string;
  screeningDecisionBy?: string;
  screeningDecisionByRole?: string;
  screeningDecisionReason?: string;
  screeningCompletedAndLocked?: boolean;
  screeningLockedAt?: string;
  screeningLockedBy?: string;
}

export type KycDocType =
  | 'emirates_id'
  | 'passport'
  | 'trade_license_cr'
  | 'visa'
  | 'sof_statement'
  | 'moa_aoa'
  | 'ubo_chart'
  | 'other';

export type KycDocReviewStatus = 'pending_review' | 'verified' | 'rejected';

export type KycDocExtractionStatus = 'extracted' | 'partial' | 'failed' | 'manual' | 'skipped';

export interface KycDocumentReview {
  id: string;
  requestId: string;
  kycId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  source: 'internal' | 'client_portal';
  sharepointUrl?: string;
  sharepointDrivePath?: string;
  nbiArchiveCode?: string;
  sharepointFolderPath?: string;
  sharepointItemId?: string;
  uploadedByEaId?: string;
  archiveYear?: number;
  hasLocalPreview: boolean;
  docType: KycDocType;
  holderName?: string;
  documentNumber?: string;
  issueDate?: string;
  expiryDate?: string;
  issuingCountry?: string;
  extractionStatus: KycDocExtractionStatus;
  extractionNote?: string;
  extractedJson?: Record<string, unknown>;
  reviewStatus: KycDocReviewStatus;
  complianceNotes?: string;
  uploadedBy: string;
  uploadedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  updatedAt: string;
  // Phase 1 retention & ID protection metadata
  documentNumberLast4?: string;
  version?: number;
  isArchived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
  retentionUntil?: string;
}

export interface RiskOption {
  id: string;
  label: string;
  points: number;
  guidance: string;
  requiredEvidence: string;
  triggersProcesses: string[];
  retired: boolean;
}

export interface RiskFactorConfig {
  id: string;
  name: string;
  filledFrom: string;
  maxPoints: number;
  options: RiskOption[];
}

export interface RiskModelVersion {
  version: string;
  status: 'draft' | 'published' | 'retired';
  effectiveDate: string;
  createdBy: string;
  approvedBy?: string;
  changeReason: string;
  bands: {
    lowMax: number;
    mediumMax: number;
    highMax: number;
  };
  factors: RiskFactorConfig[];
}

export interface RiskFactorEvaluation {
  factorId: string;
  factorName: string;
  selectedOptionId: string | null;
  selectedLabel: string;
  points: number;
  maxPoints: number;
  missingOrUnknown: boolean;
  complianceNote?: string;
  evidenceRef?: string;
}

export interface RiskAssessment {
  modelVersion: string;
  evaluatedAt: string;
  factorBreakdown: RiskFactorEvaluation[];
  rawScore: number;
  computedBand: RiskBand;
  effectiveBand: RiskBand;
  triggeredOverrides: string[];
  triggeredProcesses: Array<{
    processName: string;
    status: 'required' | 'not_applicable';
    ruleId: string;
    reason: string;
  }>;
  manualOverride?: {
    requestedBand: RiskBand;
    reason: string;
    requestedBy: string;
    approvedBy?: string;
    approvedAt?: string;
    status: 'pending_second_approval' | 'approved' | 'rejected';
  };
}

export interface ProcessTriggerRule {
  id: string;
  version: string;
  processName: string;
  runsWhen: string;
  exitCondition: string;
  ownerRole: string;
  exceptionRoute: string;
  active: boolean;
  approvedBy: string;
}

export interface GateCheckpoint {
  gate: GateId;
  name: string;
  exitCondition: string;
  ownerRole: string;
  targetSlaHours: number;
  status: 'pending' | 'in_progress' | 'passed' | 'blocked' | 'skipped_na';
  completedAt?: string;
  completedBy?: string;
  evidenceSummary?: string;
  slaDueAt: string;
}

export interface EthicalWallMember {
  id: string;
  wallId: string;
  userId: string;
  userName?: string;
  memberRole: 'excluded' | 'included';
  acknowledgedAt?: string;
  acknowledgementIp?: string;
}

export interface EthicalWall {
  id: string;
  requestId: string;
  matterNumber?: string;
  title: string;
  wallType: 'inclusionary' | 'exclusionary';
  reason: string;
  status: 'active' | 'expired' | 'lifted';
  memberUserIds: string[];
  excludedUserIds: string[];
  startDate: string;
  endDate?: string;
  enforcementVerifiedAt?: string;
  acknowledgements: Array<{
    userId: string;
    userName: string;
    acknowledgedAt: string;
    acknowledgementIp?: string;
  }>;
  imanageEnforced: boolean;
  imanageVerificationReceipt?: string;
  approvedBy: string;
}

export interface ApprovalDecision {
  id: string;
  roleRequired: Role;
  approverId?: string;
  approverName?: string;
  decision: 'pending' | 'approved' | 'conditionally_approved' | 'rejected';
  reason?: string;
  decidedAt?: string;
  isUrgentOpening?: boolean;
  urgentExpiryAt?: string;
}

export interface OcgBillingRules {
  rateCaps: string;
  billingFrequency: 'monthly' | 'quarterly' | 'milestone';
  staffingRestrictions: string;
  ebillingCodes: string;
  renewalDate?: string;
  notes?: string;
}

export interface EngagementRecord {
  templateName: string;
  templateVersion: string;
  status: 'not_started' | 'drafted' | 'sent_for_signature' | 'signed' | 'exception_approved';
  signedAt?: string;
  generatedLetterBody?: string;
  retainerPaymentStatus?: 'not_required' | 'pending' | 'received';
  nonEngagementLetterStatus?: 'none' | 'drafted' | 'approved' | 'sent';
  nonEngagementApprovedBy?: string;
  ocgRules?: OcgBillingRules;
  feeArrangement: string;
  retainerAmountAed: number;
  billingCurrency: 'AED' | 'USD' | 'SAR' | 'GBP';
  clientTermsSummary: string;
  outsideCounselGuidelines: string;
  threeEBillingRulesValidatedByFinance: boolean;
  financeValidatorName?: string;
}

export interface RequestPartyLink {
  partyId: string;
  relationship: MatterRelationship;
  addedAt: string;
  addedBy: string;
}

export interface IntakeRequest {
  id: string;
  referenceNumber: string;
  title: string;
  requestType: RequestType;
  jurisdiction: Jurisdiction;
  office: string;
  practice: string;
  estimatedFeeAed: number;
  serviceComplexity: 'outside_aml' | 'in_scope_routine' | 'in_scope_complex';
  fundsType: 'fees_only_clear' | 'transaction_clear' | 'client_money_or_unclear';
  deliveryChannel: 'met_verified' | 'remote_verified' | 'intermediary_no_direct';
  adverseMediaLevel: 'none' | 'minor_dated' | 'serious_recent';
  state: WorkflowState;
  sideState?: SideState;
  sideStateReason?: string;
  requesterId: string;
  requesterName: string;
  requesterEmail?: string;
  responsiblePartnerId: string;
  responsiblePartnerName: string;
  feeEarnerIds: string[];
  confidentialityLevel: 'standard' | 'restricted' | 'highly_confidential';
  fastTrackEligible: boolean;
  fastTrackActive: boolean;
  fastTrackRevokedReason?: string;
  urgentOpening: {
    requested: boolean;
    approved: boolean;
    approverId?: string;
    approverName?: string;
    expiresAt?: string;
    timeEntryCapped: boolean;
    billingBlocked: boolean;
    autoSuspended: boolean;
  };
  jointClients: boolean;
  adversePartiesConfirmedNone: boolean;
  parties: RequestPartyLink[];
  pinnedVersions: {
    workflowVersion: string;
    riskModelVersion: string;
    rulesVersion: string;
    formVersion?: string;
  };
  gates: GateCheckpoint[];
  conflictRun?: ConflictSearchRun;
  kycRecords: KycCddRecord[];
  riskAssessment?: RiskAssessment;
  approvals: ApprovalDecision[];
  engagement: EngagementRecord;
  threeEClientNumber?: string;
  threeEMatterNumber?: string;
  imanageWorkspaceId?: string;
  sharePointFolderUrl?: string;
  nbiArchiveCode?: string;
  sharePointFolderPath?: string;
  sharePointItemId?: string;
  claimedByUserId?: string;
  claimedByName?: string;
  claimedAt?: string;
  legalHold: boolean;
  retentionAnchorDate?: string;
  retentionYears: number;
  createdAt: string;
  updatedAt: string;
  slaBreached: boolean;
  lastScreenedAt?: string;
  lastConflictsRunAt?: string;
  // Phase 3 extensions
  scopeSummary?: string;
  dynamicFields?: Record<string, string | number | boolean>;
  structuredConditions?: StructuredCondition[];
  briefDocuments?: RequestBriefDocument[];
  jointClientConsents?: JointClientConsent[];
  duplicateCheckCompletedAt?: string;
  triageConfirmed?: boolean;
  triageConfirmedBy?: string;
  urgentOpeningReason?: string;
  assignedReviewerId?: string;
  assignedReviewerName?: string;
  materialChangeHistory?: Array<{
    id: string;
    changedAt: string;
    changedBy: string;
    changeType: 'party' | 'owner' | 'jurisdiction' | 'scope';
    summary: string;
    reopenedGates: GateId[];
  }>;
  // Phase 1 normalized intake & soft-archive fields
  submittedAt?: string;
  urgencyReason?: string;
  isArchived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
  retentionUntil?: string;
  // Phase C (wf-v2.2) Control Plane pinning & rule trace
  categoryId?: string;
  categoryVersionId?: string;
  dynamicValues?: Record<string, unknown>;
  evaluatedRulesLog?: Array<{
    ruleId: string;
    ruleKey: string;
    name: string;
    ruleType: string;
    matched: boolean;
    summary: string;
    evaluatedAt: string;
  }>;
  proposedFieldUpdates?: Record<
    string,
    {
      currentValue: unknown;
      proposedValue: unknown;
      reason?: string;
    }
  >;
}

export interface MlroRestrictedCase {
  id: string;
  linkedRequestId: string;
  linkedRequestRef: string;
  subjectPartyName: string;
  triggerType: 'confirmed_sanctions_match' | 'incomplete_cdd_referral' | 'suspicious_activity';
  status: 'open_investigation' | 'freezing_measures_active' | 'goaml_prepared' | 'closed_no_report' | 'goaml_submitted_manual';
  legalProfessionalSecrecyAssessment: string;
  goAmlDraftSummary: string;
  freezingOrderNotes: string;
  assignedMlroId: string;
  createdAt: string;
  updatedAt: string;
}

export interface MonitoringAlert {
  id: string;
  requestId: string;
  matterNumber?: string;
  clientName: string;
  alertType: 'periodic_review_due' | 'ownership_change' | 'sanctions_list_delta' | 'adverse_media' | 'document_expiring';
  severity: 'low' | 'medium' | 'high';
  description: string;
  triggeredAt: string;
  dueDate: string;
  status: 'open' | 'triaged_reopened' | 'resolved';
  reopenedRequestId?: string;
}

export interface PersonalInterestDeclaration {
  id: string;
  userId: string;
  userName: string;
  entityNameEn: string;
  entityNameAr?: string;
  relationship: string;
  declaredAt: string;
  annualCycle: string;
  status: 'active' | 'cleared';
}

export interface LateralHireDisclosure {
  id: string;
  candidateName: string;
  targetPractice: string;
  targetOffice: string;
  disclosedClientsAndMatters: string[];
  disclosedAdverseMatters: string[];
  restrictedReviewStatus: 'pending_review' | 'walls_configured' | 'cleared_for_access';
  wallId?: string;
  submittedAt: string;
}

export interface IntegrationJob {
  id: string;
  correlationId: string;
  idempotencyKey: string;
  system: 'Elite 3E' | 'Bridger Insight XG' | 'SharePoint' | 'iManage' | 'Entra ID';
  operation: string;
  requestRef?: string;
  status: 'completed' | 'retrying' | 'dead_letter' | 'held_vendor_unavailable';
  attempts: number;
  lastError?: string;
  deadLetterReason?: string;
  payload?: Record<string, unknown>;
  receipt?: Record<string, unknown>;
  createdAt: string;
  mockNote: string;
}

export interface EngagementTemplate {
  id: string;
  version: string;
  kind: 'engagement' | 'joint_engagement' | 'non_engagement';
  name: string;
  jurisdiction: string;
  bodyTemplate: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface OcgObligation {
  id: string;
  requestId: string;
  referenceNumber: string;
  clientName: string;
  obligation: string;
  category: string;
  dueDate: string;
  status: 'active' | 'renewed' | 'completed';
  ownerName: string;
  updatedAt: string;
}

export interface PeriodicReviewItem {
  id: string;
  requestId: string;
  referenceNumber: string;
  clientName: string;
  riskBand: RiskBand;
  cadenceMonths: number;
  nextDueDate: string;
  status: 'scheduled' | 'due' | 'completed';
  outcome?: 're_accept' | 'restrict' | 'exit';
  outcomeNotes?: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface ProcessRuleEvaluationLog {
  id: string;
  requestId: string;
  ruleId: string;
  ruleVersion: string;
  processName: string;
  inputs: Record<string, unknown>;
  outcome: 'required' | 'not_applicable';
  reason: string;
  evaluatedAt: string;
}

export interface AcceptanceTestResult {
  id: string;
  name: string;
  category: string;
  passed: boolean;
  summary: string;
  detail: string;
  durationMs: number;
}

export interface AuditEvent {
  id: string;
  sequence: number;
  timestampUtc: string;
  actorId: string;
  actorName: string;
  actorRole: Role;
  delegateId?: string;
  delegateName?: string;
  delegateFor?: string;
  delegateForUserId?: string;
  ipAddress: string;
  device: string;
  action: string;
  objectType: string;
  objectId: string;
  beforeValue?: string;
  afterValue?: string;
  reason?: string;
  correlationId: string;
  restrictedStore: boolean;
  prevHash: string;
  hash: string;
}

export interface DelegationRule {
  id: string;
  fromUserId: string;
  fromUserName: string;
  toUserId: string;
  toUserName: string;
  scope: string;
  reason: string;
  startsAt: string;
  expiresAt: string;
  active: boolean;
}

export type ScreeningExecutionMode = 'hybrid' | 'bridger_only' | 'local_lists_only';

export type SanctionsListKey = 'un_consolidated' | 'uae_local' | 'ofac_sdn';

export interface SanctionsSyncRunRecord {
  id: string;
  source: SanctionsListKey;
  sourceUrl?: string;
  fileName?: string;
  sha256Hash?: string;
  status: 'success' | 'no_change' | 'failed';
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  activeTotal: number;
  errorMessage?: string;
  triggerMode: 'nightly' | 'manual' | 'upload';
  triggeredBy: string;
  startedAt: string;
  completedAt: string;
}

export type SanctionsFeedUrlKey =
  | 'unConsolidated'
  | 'uaeLocal'
  | 'ofacSdn'
  | 'ofacAlt'
  | 'ofacAdd';

export type SanctionsFeedUrls = Partial<Record<SanctionsFeedUrlKey, string>>;

export interface SanctionsFeedUrlField {
  key: SanctionsFeedUrlKey;
  label: string;
  currentUrl: string;
  defaultUrl: string;
  isCustom: boolean;
}

export interface SanctionsSourceSummary {
  source: SanctionsListKey;
  label: string;
  officialUrl: string;
  isCustomUrl: boolean;
  feedUrls: SanctionsFeedUrlField[];
  formatNote: string;
  activeCount: number;
  aliasCount: number;
  delistedCount: number;
  lastSuccessAt?: string;
  lastHash?: string;
  lastStatus?: 'success' | 'no_change' | 'failed';
  lastError?: string;
  isStale: boolean;
  autoFetchConfigured: boolean;
}

export interface SanctionsSearchHit {
  entryId: string;
  source: SanctionsListKey;
  sourceLabel: string;
  externalId: string;
  entityType: 'individual' | 'entity';
  primaryNameEn: string;
  primaryNameAr?: string;
  matchedAlias: string;
  referenceNumber?: string;
  listType?: string;
  listedOn?: string;
  nationality?: string;
  dobOrIncorporation?: string;
  idNumbers: string[];
  addresses?: string[];
  score: number;
  matchReason: string;
}

export interface SanctionsOverviewPayload {
  screeningMode: ScreeningExecutionMode;
  matchThreshold: number;
  ofacMatchThreshold: number;
  includeOfacInLocal: boolean;
  maxStaleHours: number;
  autoSyncEnabled: boolean;
  autoSyncHourGst: number;
  pushWebhookConfigured?: boolean;
  sources: SanctionsSourceSummary[];
  recentRuns: SanctionsSyncRunRecord[];
}

export interface ComplianceSettings {
  fourEyesReviewEnabled: boolean;
  personalTaskClaimingEnabled: boolean;
  urgentOpeningHoursCap: number;
  strictMlroIsolation: boolean;
  showArabicFields?: boolean;
  screeningMode?: ScreeningExecutionMode;
  sanctionsMatchThreshold?: number;
  ofacMatchThreshold?: number;
  includeOfacInLocal?: boolean;
  sanctionsMaxStaleHours?: number;
  sanctionsAutoSyncEnabled?: boolean;
  sanctionsAutoSyncHourGst?: number;
  sanctionsFeedUrls?: SanctionsFeedUrls;
  // Phase 1 configurable retention policy (years)
  intakeRetentionYears?: number;
  eddRetentionYears?: number;
  auditRetentionYears?: number;
  rejectedIntakeRetentionYears?: number;
  allowSoftArchiveOnly?: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface BreakGlassRequest {
  id: string;
  requesterId: string;
  requesterName: string;
  requesterRole: Role;
  targetRequestId: string;
  targetReference: string;
  reason: string;
  durationMinutes: number;
  status: 'pending_second_approval' | 'approved_active' | 'rejected' | 'expired' | 'revoked';
  requiresGcForWall: boolean;
  gcApproved: boolean;
  approverId?: string;
  approverName?: string;
  approverRole?: Role;
  approvedAt?: string;
  expiresAt?: string;
  highPriorityAlertSent: boolean;
  createdAt: string;
}

export interface AccessRecertificationRecord {
  id: string;
  quarter: string;
  userId: string;
  userName: string;
  userRole: Role;
  office: string;
  practice: string;
  entraObjectId: string;
  mfaVerified: boolean;
  status: 'pending' | 'certified' | 'revoked_flagged';
  reviewerId?: string;
  reviewerName?: string;
  notes?: string;
  reviewedAt?: string;
}

// ---------------------------------------------------------------------------
// Phase 3: Dynamic Forms, Workflow State Machine, Gates G0-G8 & SLAs
// ---------------------------------------------------------------------------

export interface DynamicFormFieldConfig {
  id: string;
  key: string;
  label: string;
  labelAr?: string;
  type: 'text' | 'textarea' | 'select' | 'number' | 'checkbox' | 'date';
  required: boolean;
  placeholder?: string;
  options?: string[];
  helpText?: string;
  condition?: {
    requestTypes?: RequestType[];
    jurisdictions?: Jurisdiction[];
    practices?: string[];
    clientTypes?: PartyClientType[];
    riskBands?: RiskBand[];
  };
}

export interface DynamicFormSectionConfig {
  id: string;
  title: string;
  description: string;
  order: number;
  condition?: {
    requestTypes?: RequestType[];
    jurisdictions?: Jurisdiction[];
    practices?: string[];
    clientTypes?: PartyClientType[];
    riskBands?: RiskBand[];
  };
  fields: DynamicFormFieldConfig[];
}

export interface FormConfigVersion {
  id: string;
  version: string;
  name: string;
  status: 'draft' | 'published' | 'retired';
  description: string;
  sections: DynamicFormSectionConfig[];
  createdBy: string;
  updatedAt: string;
}

export interface GateSlaRule {
  gate: GateId;
  name: string;
  ownerRole: string;
  defaultHours: number;
  highRiskHours: number;
  urgentHours: number;
  exitCondition: string;
}

export interface WorkflowConfigVersion {
  id: string;
  version: string;
  status: 'published' | 'retired';
  recheckAgeLimitDays: number;
  autoSuspendUrgentOpening: boolean;
  gateSlas: GateSlaRule[];
  updatedBy: string;
  updatedAt: string;
}

export interface StructuredCondition {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  dueDate: string;
  evidenceRequired: string;
  missedConsequence: 'block_billing' | 'suspend_matter' | 'escalate_gc' | 'freeze_workspace';
  status: 'open' | 'satisfied' | 'overdue' | 'consequence_triggered';
  evidenceNote?: string;
  satisfiedBy?: string;
  satisfiedAt?: string;
  createdAt: string;
}

export interface ParsedSuggestionField {
  key: string;
  label: string;
  value: string;
  confidence: number;
  sourceSnippet: string;
  confirmed: boolean;
  rejected: boolean;
}

export interface RequestBriefDocument {
  id: string;
  fileName: string;
  fileType: 'email' | 'pdf' | 'docx' | 'text';
  uploadedBy: string;
  uploadedAt: string;
  rawExcerpt: string;
  parsedSuggestions: ParsedSuggestionField[];
}

export interface JointClientConsent {
  partyId: string;
  partyName: string;
  consentSigned: boolean;
  signedAt?: string;
  signedBy?: string;
  notes?: string;
}

export interface SlaEscalationAlert {
  id: string;
  requestId: string;
  referenceNumber: string;
  gate: GateId;
  ownerRole: string;
  dueAt: string;
  hoursOverdue: number;
  severity: 'warning' | 'breached';
  message: string;
}

export type SecurityGroupType =
  | 'security'
  | 'practice'
  | 'office'
  | 'committee'
  | 'compliance'
  | 'ethical_wall';

export type GroupMemberRole = 'member' | 'owner';

export interface SecurityGroup {
  id: string;
  name: string;
  description: string;
  groupType: SecurityGroupType;
  defaultRole?: Role | null;
  entraGroupObjectId?: string | null;
  mfaRequired: boolean;
  restrictedAccess: boolean;
  isSystem: boolean;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserGroupMembership {
  id: string;
  groupId: string;
  userId: string;
  memberRole: GroupMemberRole;
  addedBy: string;
  reason?: string | null;
  createdAt: string;
}

export type EaTaskScope =
  | 'intake_drafting'
  | 'kyc_doc_upload'
  | 'expiry_renewals'
  | 'engagement_chasing'
  | 'client_info_followup';

export interface Elite3EPartnerRecord {
  id: string;
  timekeeperId?: string | null;
  displayName: string;
  email?: string | null;
  title?: string | null;
  officeCode?: string | null;
  practiceCode?: string | null;
  isActive: boolean;
  source: 'timekeeper_api' | 'synced_clients' | 'both';
  linkedUserId?: string | null;
  linkMethod: 'auto_email' | 'manual_admin' | 'unlinked';
  manuallyLinked: boolean;
  e3ChangedAt?: string | null;
  rawJson?: Record<string, unknown>;
  syncedAt: string;
  updatedAt?: string;
}

export interface PartnerEaMapping {
  id: string;
  partnerUserId: string | null;
  elite3ePartnerId?: string | null;
  eaUserId: string;
  isPrimary: boolean;
  taskScopes: EaTaskScope[];
  status: 'active' | 'inactive';
  deactivationReason?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt?: string;
}

export type DocumentRenewalStatus =
  | 'pending'
  | 'uploaded'
  | 'rejected_reupload'
  | 'verified'
  | 'cancelled';

export interface DocumentRenewalRequest {
  id: string;
  requestId: string;
  partyId?: string;
  clientName: string;
  matterNumber?: string;
  responsiblePartnerId: string;
  assignedEaId?: string;
  uploadedByEaId?: string;
  sourceDocId?: string;
  docType: KycDocType;
  documentName: string;
  expiryDate?: string;
  dueDate: string;
  archiveYear: number;
  nbiArchiveCode?: string;
  sharepointFolderPath?: string;
  sharepointItemId?: string;
  sharepointUrl?: string;
  status: DocumentRenewalStatus;
  rejectionReason?: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

