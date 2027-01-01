import type { GateId, RequestType, RiskBand, Role } from './domain.ts';

export type NbiCategoryStatus = 'active' | 'disabled_new_only' | 'archived';

export type NbiVersionStatus = 'draft' | 'pending_approval' | 'published' | 'retired';

export type NbiFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'currency'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'toggle'
  | 'email'
  | 'phone'
  | 'url'
  | 'file'
  | 'party_picker'
  | 'partner_picker'
  | 'timekeeper_picker'
  | 'office_picker'
  | 'practice_picker'
  | 'country_picker'
  | 'client_picker'
  | 'json';

export type NbiRuleType =
  | 'field_visibility'
  | 'field_mandatory'
  | 'gate_skip'
  | 'fast_track'
  | 'edd_trigger'
  | 'approval_routing'
  | 'hard_block';

export type NbiExternalSystem = 'elite_3e' | 'bridger' | 'sharepoint' | 'imanage' | 'nexl';

export type NbiMappingDirection = 'inbound_prefill' | 'outbound_write' | 'bidirectional';

export interface NbiFieldOption {
  value: string;
  label: string;
  labelAr?: string;
}

export interface NbiFieldDefinition {
  id: string;
  fieldKey: string;
  labelEn: string;
  labelAr?: string;
  fieldType: NbiFieldType;
  options: NbiFieldOption[];
  validation: {
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    patternMessage?: string;
  };
  placeholder?: string;
  helpText?: string;
  isSensitivePii: boolean;
  isArabicField: boolean;
  sourceHint?: string;
  defaultThreeEColumn?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type NbiWizardStep = 'step1' | 'step2' | 'step3' | 'step4' | (string & {});

export interface NbiWizardStepConfig {
  stepKey: NbiWizardStep;
  title: string;
  subtitle?: string;
  displayOrder: number;
  isCore?: boolean;
}

export interface NbiCategoryFieldConfig {
  id: string;
  categoryVersionId: string;
  fieldId: string;
  fieldKey: string;
  sectionKey: string;
  sectionTitle: string;
  wizardStep?: NbiWizardStep;
  displayOrder: number;
  isVisible: boolean;
  isMandatory: boolean;
  isReadonlySynced: boolean;
  allowProposeUpdate: boolean;
  defaultValue?: unknown;
  overrideLabelEn?: string;
  overrideLabelAr?: string;
  overrideHelpText?: string;
}

export type NbiRuleOperator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'exists'
  | 'not_exists'
  | 'contains'
  | 'is_true'
  | 'is_false';

export interface NbiRuleLeafCondition {
  source: 'form' | 'threeE' | 'context';
  field: string;
  operator: NbiRuleOperator;
  value?: unknown;
}

export interface NbiRuleConditionGroup {
  all?: Array<NbiRuleLeafCondition | NbiRuleConditionGroup>;
  any?: Array<NbiRuleLeafCondition | NbiRuleConditionGroup>;
}

export interface NbiRuleActions {
  fieldKeys?: string[];
  visible?: boolean;
  mandatory?: boolean;
  skipGates?: GateId[];
  highlightGates?: GateId[];
  gateSkipReason?: string;
  fastTrackEligible?: boolean;
  revokeFastTrack?: boolean;
  triggerEdd?: boolean;
  requireSofSow?: boolean;
  addApproverRoles?: Role[];
  restrictToRoles?: Role[];
  hardBlock?: boolean;
  message?: string;
  severity?: 'info' | 'warning' | 'blocker';
}

export interface NbiCategoryRule {
  id: string;
  categoryVersionId: string;
  ruleKey: string;
  name: string;
  description: string;
  ruleType: NbiRuleType;
  priority: number;
  conditions: NbiRuleConditionGroup;
  actions: NbiRuleActions;
  isActive: boolean;
}

export interface NbiCategoryGateConfig {
  id: string;
  categoryVersionId: string;
  gateId: GateId;
  name: string;
  ownerRole: string;
  isEnabled: boolean;
  isSkippable: boolean;
  defaultHours: number;
  highRiskHours: number;
  urgentHours: number;
  exitCondition: string;
  displayOrder: number;
}

export interface NbiCategoryApprovalConfig {
  id: string;
  categoryVersionId: string;
  stageCode: string;
  label: string;
  approverRole: Role;
  riskBandFilter: RiskBand[];
  minApprovals: number;
  disallowSelfApproval: boolean;
  requireReason: boolean;
  isActive: boolean;
  displayOrder: number;
}

export interface ExternalSystemColumn {
  id: string;
  systemName: NbiExternalSystem;
  objectName: string;
  columnName: string;
  dataType: string;
  isMandatory: boolean;
  isReadOnly: boolean;
  description: string;
  mappedHint?: string;
  sampleValues: string[];
  lastSyncedAt: string;
}

export interface NbiCategoryMapping {
  id: string;
  categoryVersionId: string;
  fieldKey: string;
  systemName: NbiExternalSystem;
  objectName: string;
  columnName: string;
  direction: NbiMappingDirection;
  transformRule?: string;
  isLocked3eSync: boolean;
  allowProposeUpdate: boolean;
  isRequiredByTarget: boolean;
}

export interface NbiCategoryPermission {
  id: string;
  categoryId: string;
  role: Role;
  canInitiate: boolean;
  canView: boolean;
  canEditDraft: boolean;
  canSubmit: boolean;
  canApprove: boolean;
  canManageConfig: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface NbiCategoryVersion {
  id: string;
  categoryId: string;
  versionNumber: number;
  versionLabel: string;
  workflowVersion: string;
  status: NbiVersionStatus;
  notes: string;
  draftedBy: string;
  draftedByName: string;
  submittedBy?: string;
  submittedByName?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  rejectionReason?: string;
  publishedAt?: string;
  retiredAt?: string;
  createdAt: string;
  updatedAt: string;
  wizardSteps?: NbiWizardStepConfig[];
  fields: NbiCategoryFieldConfig[];
  rules: NbiCategoryRule[];
  gates: NbiCategoryGateConfig[];
  approvals: NbiCategoryApprovalConfig[];
  mappings: NbiCategoryMapping[];
}

export interface NbiIntakeCategory {
  id: string;
  code: RequestType | string;
  name: string;
  description: string;
  icon: string;
  status: NbiCategoryStatus;
  displayOrder: number;
  isSystem: boolean;
  activeVersionId?: string;
  disabledReason?: string;
  statusChangedBy?: string;
  statusChangedAt?: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface NbiControlPlaneStoreSnapshot {
  version: number;
  updatedAt: string;
  categories: NbiIntakeCategory[];
  versions: NbiCategoryVersion[];
  fieldDefinitions: NbiFieldDefinition[];
  externalColumns: ExternalSystemColumn[];
  permissions: NbiCategoryPermission[];
}

export interface EvaluatedRuleTrace {
  ruleId: string;
  ruleKey: string;
  name: string;
  ruleType: NbiRuleType;
  matched: boolean;
  summary: string;
  evaluatedAt: string;
}

export interface NbiEvaluationInput {
  form: Record<string, unknown>;
  threeE?: Record<string, unknown>;
  context?: {
    riskBand?: RiskBand;
    office?: string;
    practice?: string;
    userRole?: Role;
    userRoles?: Role[];
    showArabicFields?: boolean;
    hasOpenMonitoringAlert?: boolean;
  };
}

export interface NbiEvaluationResult {
  visibleFieldKeys: string[];
  hiddenFieldKeys: string[];
  mandatoryFieldKeys: string[];
  optionalFieldKeys: string[];
  gates: Array<{
    gateId: GateId;
    name: string;
    ownerRole: string;
    status: 'active' | 'skipped' | 'highlighted' | 'disabled';
    reason?: string;
    defaultHours: number;
    highRiskHours: number;
    urgentHours: number;
    exitCondition: string;
  }>;
  fastTrackEligible: boolean;
  fastTrackReasons: string[];
  eddRequired: boolean;
  sofSowRequired: boolean;
  eddReasons: string[];
  requiredApproverRoles: Role[];
  restrictedToRoles: Role[];
  hardBlocks: Array<{ ruleKey: string; name: string; message: string }>;
  warnings: Array<{ ruleKey: string; name: string; message: string }>;
  evaluatedRulesLog: EvaluatedRuleTrace[];
}
