import type {
  ExternalSystemColumn,
  NbiCategoryPermission,
  NbiCategoryStatus,
  NbiCategoryVersion,
  NbiEvaluationResult,
  NbiFieldDefinition,
  NbiIntakeCategory,
  NbiVersionStatus,
} from '../../types/nbiControlPlane';

export interface CategorySummaryItem extends NbiIntakeCategory {
  inFlightCount: number;
  publishedVersionLabel: string | null;
  workflowVersion: string;
  draftStatus: NbiVersionStatus | null;
  draftVersionId: string | null;
  unmappedRequiredCount: number;
}

export interface CategoriesListResponse {
  ok: boolean;
  canManage: boolean;
  showArabicFields: boolean;
  makerCheckerRequired?: boolean;
  categories: CategorySummaryItem[];
  updatedAt: string;
  storageMode?: 'postgres' | 'local_preview';
  migrationFile?: string;
  storageWarning?: string | null;
}

export interface CategoryDetailResponse {
  ok: boolean;
  canManage: boolean;
  showArabicFields: boolean;
  makerCheckerRequired?: boolean;
  category: NbiIntakeCategory & { inFlightCount: number };
  versions: NbiCategoryVersion[];
  permissions: NbiCategoryPermission[];
  fieldDefinitions: NbiFieldDefinition[];
  externalColumns: ExternalSystemColumn[];
}

export interface SimulateVersionResponse {
  ok: boolean;
  versionId: string;
  versionLabel: string;
  evaluation: NbiEvaluationResult;
}

export interface UnmappedRequiredResponse {
  ok: boolean;
  count: number;
  unmapped: ExternalSystemColumn[];
}

export function formatCategoryStatusLabel(status: NbiCategoryStatus): string {
  if (status === 'active') return 'Active';
  if (status === 'disabled_new_only') return 'Disabled (New Only)';
  return 'Archived';
}

export function formatVersionStatusLabel(status: NbiVersionStatus): string {
  if (status === 'draft') return 'Draft';
  if (status === 'pending_approval') return 'Pending Approval';
  if (status === 'published') return 'Published';
  return 'Retired';
}

export const ROLE_DISPLAY_LABELS: Record<string, string> = {
  requester: 'Requester',
  fee_earner: 'Fee Earner',
  executive_assistant: 'Executive Assistant',
  responsible_partner: 'Responsible Partner',
  conflicts_analyst: 'Compliance (Conflicts Analyst)',
  conflicts_counsel: 'Compliance (Conflicts Counsel)',
  kyc_analyst: 'Compliance (KYC Analyst)',
  compliance_mlro: 'Compliance / MLRO (STR Isolated)',
  finance: 'Finance',
  general_counsel: 'General Counsel',
  management_committee: 'Management Committee',
  it_admin: 'IT Admin',
  read_only_auditor: 'Read-Only Auditor',
};
