import type { Role, UserPersona } from '../types/domain.ts';
import { getUserRoles, userHasAnyRole } from './roles.ts';

export type PagePermissionKey =
  | 'intake'
  | 'parties_walls'
  | 'compliance'
  | 'nbi_control_plane'
  | 'lifecycle'
  | 'nexl_bd'
  | 'proposals'
  | 'proposal_precedents'
  | 'proposal_credentials'
  | 'pricing_committee'
  | 'proposal_admin'
  | 'users_groups'
  | 'monitoring_audit';

export type FunctionPermissionKey =
  | 'create_intake'
  | 'run_3e_sync'
  | 'manage_synonyms'
  | 'manage_compliance_settings'
  | 'manage_forms_workflows'
  | 'approve_waivers'
  | 'export_evidence_pack'
  | 'manage_users_groups'
  | 'purge_intakes'
  | 'manage_access_matrix'
  | 'proposal_create_edit'
  | 'proposal_calculator_full'
  | 'proposal_view_individual_rates'
  | 'proposal_view_staff_costs'
  | 'proposal_requesting_partner_eligible'
  | 'proposal_pricing_committee'
  | 'proposal_collaborate_share'
  | 'proposal_manage_credentials'
  | 'proposal_manage_rates'
  | 'proposal_manage_risk_matrix'
  | 'proposal_export_sharepoint';

export interface PermissionMeta<K extends string> {
  key: K;
  label: string;
  description: string;
  lockedForAdminRoles?: boolean;
  adminOnlyFloor?: boolean;
  explicitOptInOnly?: boolean;
}

export const CONFIGURABLE_ROLES: ReadonlyArray<{ role: Exclude<Role, 'none'>; label: string; short: string }> = [
  { role: 'it_admin', label: 'IT Admin', short: 'IT' },
  { role: 'general_counsel', label: 'General Counsel', short: 'GC' },
  { role: 'compliance_mlro', label: 'Compliance / MLRO', short: 'MLRO' },
  { role: 'management_committee', label: 'Mgmt Committee', short: 'MC' },
  { role: 'responsible_partner', label: 'Responsible Partner', short: 'RP' },
  { role: 'conflicts_counsel', label: 'Conflicts Counsel', short: 'CC' },
  { role: 'conflicts_analyst', label: 'Conflicts Analyst', short: 'CA' },
  { role: 'kyc_analyst', label: 'KYC Analyst', short: 'KYC' },
  { role: 'finance', label: 'Finance', short: 'Fin' },
  { role: 'fee_earner', label: 'Fee Earner', short: 'FE' },
  { role: 'executive_assistant', label: 'Executive Assistant', short: 'EA' },
  { role: 'requester', label: 'Requester', short: 'Req' },
  { role: 'read_only_auditor', label: 'Read-Only Auditor', short: 'Aud' },
];

export const CONFIGURABLE_ROLE_KEYS = CONFIGURABLE_ROLES.map((r) => r.role);
const VALID_ROLE_SET = new Set<string>(CONFIGURABLE_ROLE_KEYS);

export const PAGE_PERMISSIONS: ReadonlyArray<PermissionMeta<PagePermissionKey>> = [
  {
    key: 'intake',
    label: 'Intake & Conflicts',
    description: 'Home dashboard, intake queue, and request workbench.',
  },
  {
    key: 'parties_walls',
    label: 'Parties & Ethical Walls',
    description: 'Canonical party directory, corporate trees, 3E sync adapter, and ethical walls.',
  },
  {
    key: 'compliance',
    label: 'Compliance & Governance',
    description: 'Governance settings, Form Builder & SLAs, synonyms, risk models, renewals, and MLRO Vault.',
  },
  {
    key: 'nbi_control_plane',
    label: 'NBI Control Plane',
    description: '6-tab category registry, rules engine, gates & SLAs, approvals, Integration Column Mapper, and access controls.',
  },
  {
    key: 'lifecycle',
    label: 'Lifecycle, Risk & Tests',
    description: 'Elite 3E BI & billing views, dormant matters, and lifecycle tests.',
  },
  {
    key: 'nexl_bd',
    label: 'CRM & BD (NEXL)',
    description: 'NEXL company intelligence, contacts, meetings, and relationship graph.',
  },
  {
    key: 'proposals',
    label: 'Fee Proposals & Quick Pricing',
    description: 'My Fee Proposals, New Proposal, 3-stage Proposal Editor, and Quick Pricing calculator.',
  },
  {
    key: 'proposal_precedents',
    label: 'Proposal Precedents',
    description: 'Search historical fee proposals and approved SharePoint precedent folders.',
  },
  {
    key: 'proposal_credentials',
    label: 'Experience & Credentials',
    description: 'Named and anonymized case studies, short forms, AI drafting, and approval workflow.',
  },
  {
    key: 'pricing_committee',
    label: 'Pricing Committee',
    description: 'Review below-minimum-fee proposals and record non-blocking committee decisions.',
  },
  {
    key: 'proposal_admin',
    label: 'Proposal Admin & Rates',
    description: 'Proposal reporting, Individual Rates administration, SharePoint folder settings, and AI toggles.',
  },
  {
    key: 'users_groups',
    label: 'Users & Groups',
    description: 'User directory, security groups, Partner–EA mappings, and Access Matrix.',
    lockedForAdminRoles: true,
  },
  {
    key: 'monitoring_audit',
    label: 'Audit, Security & Monitoring',
    description: 'Monitoring alerts, break-glass requests, recertifications, and audit chain.',
  },
];

export const FUNCTION_PERMISSIONS: ReadonlyArray<PermissionMeta<FunctionPermissionKey>> = [
  {
    key: 'create_intake',
    label: 'Create New Intake',
    description: 'Submit or save new business intake requests.',
  },
  {
    key: 'run_3e_sync',
    label: 'Run Elite 3E Sync',
    description: 'Trigger unified Full or Delta Elite 3E sync jobs.',
  },
  {
    key: 'manage_synonyms',
    label: 'Manage Synonym Library',
    description: 'Add, edit, or retire synonym and transliteration entries.',
  },
  {
    key: 'manage_compliance_settings',
    label: 'Edit Governance Settings',
    description: 'Change global compliance toggles such as Four-Eyes, Queue Claiming, and Show Arabic Fields.',
  },
  {
    key: 'manage_forms_workflows',
    label: 'Edit Forms & Workflow SLAs',
    description: 'Save or publish dynamic intake form versions and gate SLA rules.',
  },
  {
    key: 'approve_waivers',
    label: 'Record Conflict Waivers',
    description: 'Create or record waivers, consent letters, and conflict conditions.',
  },
  {
    key: 'export_evidence_pack',
    label: 'Export Evidence Pack',
    description: 'Download one-click JSON compliance evidence packs.',
  },
  {
    key: 'manage_users_groups',
    label: 'Manage Users & Groups',
    description: 'Update user roles, security groups, and memberships.',
  },
  {
    key: 'purge_intakes',
    label: 'Purge Seeded / All Intakes',
    description: 'Delete seeded demo intakes or purge all intake records.',
  },
  {
    key: 'manage_access_matrix',
    label: 'Edit Access Matrix',
    description: 'Modify role permissions and user overrides (locked to IT Admin & General Counsel).',
    lockedForAdminRoles: true,
    adminOnlyFloor: true,
  },
  {
    key: 'proposal_create_edit',
    label: 'Create & Edit Fee Proposals',
    description: 'Draft, autosave, save, duplicate, and revise fee proposals.',
  },
  {
    key: 'proposal_calculator_full',
    label: 'Full Calculator Visibility',
    description: 'When off, Limited mode hides individual rates and shows totals only with 2+ fee earners having 2+ hours each.',
  },
  {
    key: 'proposal_view_individual_rates',
    label: 'View Individual Lawyer Rates',
    description: 'Inspect individual fee-earner billing rates inside proposals and rate cards.',
  },
  {
    key: 'proposal_view_staff_costs',
    label: 'View Confidential Staff Costs',
    description: 'Explicit opt-in only - NEVER inherited automatically by Admins. Reveals actual staff costs and full margin math.',
    explicitOptInOnly: true,
  },
  {
    key: 'proposal_requesting_partner_eligible',
    label: 'Requesting Partner Eligible',
    description: 'Controls whether a user appears in Requesting Partner selection dropdowns.',
  },
  {
    key: 'proposal_pricing_committee',
    label: 'Pricing Committee Voter',
    description: 'Record Pricing Committee approval decisions on below-minimum-fee proposals.',
  },
  {
    key: 'proposal_collaborate_share',
    label: 'Share & Assign Contributors',
    description: 'Search eligible users and add/remove proposal contributors.',
  },
  {
    key: 'proposal_manage_credentials',
    label: 'Approve Experience & Credentials',
    description: 'Review, approve, or return Experience & Credentials records for publication.',
  },
  {
    key: 'proposal_manage_rates',
    label: 'Manage Individual Rate Cards',
    description: 'Add or update billing rates and grade-average assumptions in Proposal Admin.',
  },
  {
    key: 'proposal_manage_risk_matrix',
    label: 'Manage Proposal Risk Matrix',
    description: 'Create, edit, reorder, and configure Proposal Risk Assessment questions, options, percentages, and cap.',
  },
  {
    key: 'proposal_export_sharepoint',
    label: 'Export PPTX & Save to SharePoint',
    description: 'Generate Short/Mid form PowerPoint proposals and archive them to SharePoint.',
  },
];

export const PAGE_KEYS = PAGE_PERMISSIONS.map((p) => p.key);
export const FUNCTION_KEYS = FUNCTION_PERMISSIONS.map((f) => f.key);
const VALID_PAGE_SET = new Set<string>(PAGE_KEYS);
const VALID_FUNCTION_SET = new Set<string>(FUNCTION_KEYS);

const ADMIN_FLOOR_ROLES: ReadonlyArray<Role> = ['it_admin', 'general_counsel'];

export interface UserAccessOverride {
  pages?: Partial<Record<PagePermissionKey, boolean>>;
  functions?: Partial<Record<FunctionPermissionKey, boolean>>;
}

export interface AccessMatrixConfig {
  pages: Record<PagePermissionKey, Array<Exclude<Role, 'none'>>>;
  functions: Record<FunctionPermissionKey, Array<Exclude<Role, 'none'>>>;
  userOverrides: Record<string, UserAccessOverride>;
  knownPageKeys?: string[];
  knownFunctionKeys?: string[];
  proposalExceptionsSeeded?: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface AccessMatrixReconcileResult {
  matrix: AccessMatrixConfig;
  addedPages: PagePermissionKey[];
  addedFunctions: FunctionPermissionKey[];
  removedStale: boolean;
  changed: boolean;
}

export interface EffectiveAccess {
  pages: Record<PagePermissionKey, boolean>;
  functions: Record<FunctionPermissionKey, boolean>;
}

const ALL_CONFIG_ROLES: Array<Exclude<Role, 'none'>> = [...CONFIGURABLE_ROLE_KEYS];

export function buildDefaultAccessMatrix(): AccessMatrixConfig {
  return {
    pages: {
      intake: [...ALL_CONFIG_ROLES],
      parties_walls: [...ALL_CONFIG_ROLES],
      compliance: [...ALL_CONFIG_ROLES],
      nbi_control_plane: ['it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor'],
      lifecycle: [...ALL_CONFIG_ROLES],
      nexl_bd: [
        'management_committee',
        'general_counsel',
        'responsible_partner',
        'finance',
        'compliance_mlro',
        'conflicts_analyst',
        'conflicts_counsel',
        'it_admin',
        'read_only_auditor',
      ],
      proposals: [
        'it_admin',
        'general_counsel',
        'compliance_mlro',
        'management_committee',
        'responsible_partner',
        'conflicts_counsel',
        'conflicts_analyst',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
        'read_only_auditor',
      ],
      proposal_precedents: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
        'read_only_auditor',
      ],
      proposal_credentials: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
        'read_only_auditor',
      ],
      pricing_committee: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'finance',
        'responsible_partner',
        'read_only_auditor',
      ],
      proposal_admin: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'finance',
      ],
      users_groups: [
        'it_admin',
        'general_counsel',
        'compliance_mlro',
        'management_committee',
        'read_only_auditor',
      ],
      monitoring_audit: [...ALL_CONFIG_ROLES],
    },
    functions: {
      create_intake: [
        'it_admin',
        'general_counsel',
        'compliance_mlro',
        'management_committee',
        'responsible_partner',
        'conflicts_counsel',
        'conflicts_analyst',
        'kyc_analyst',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
      ],
      run_3e_sync: [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
        'finance',
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'responsible_partner',
      ],
      manage_synonyms: [
        'conflicts_analyst',
        'conflicts_counsel',
        'compliance_mlro',
        'general_counsel',
        'it_admin',
      ],
      manage_compliance_settings: [
        'compliance_mlro',
        'general_counsel',
        'it_admin',
      ],
      manage_forms_workflows: [
        'it_admin',
        'compliance_mlro',
        'general_counsel',
      ],
      approve_waivers: [
        'conflicts_counsel',
        'conflicts_analyst',
        'compliance_mlro',
        'general_counsel',
        'responsible_partner',
        'it_admin',
      ],
      export_evidence_pack: [...ALL_CONFIG_ROLES],
      manage_users_groups: ['it_admin', 'general_counsel'],
      purge_intakes: ['it_admin', 'general_counsel'],
      manage_access_matrix: ['it_admin', 'general_counsel'],
      proposal_create_edit: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
      ],
      proposal_calculator_full: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
      ],
      proposal_view_individual_rates: [
        'management_committee',
        'responsible_partner',
        'finance',
      ],
      // Strictly explicit opt-in - NEVER granted automatically to Admin roles
      proposal_view_staff_costs: [],
      proposal_requesting_partner_eligible: [
        'responsible_partner',
        'management_committee',
      ],
      proposal_pricing_committee: [
        'management_committee',
        'general_counsel',
        'finance',
      ],
      proposal_collaborate_share: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
      ],
      proposal_manage_credentials: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
      ],
      proposal_manage_rates: [
        'it_admin',
        'general_counsel',
        'finance',
      ],
      proposal_manage_risk_matrix: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'finance',
      ],
      proposal_export_sharepoint: [
        'it_admin',
        'general_counsel',
        'management_committee',
        'responsible_partner',
        'finance',
        'fee_earner',
        'executive_assistant',
        'requester',
      ],
    },
    userOverrides: {},
    knownPageKeys: [...PAGE_KEYS],
    knownFunctionKeys: [...FUNCTION_KEYS],
    proposalExceptionsSeeded: false,
    updatedBy: 'system',
    updatedAt: '2026-12-30T00:00:00.000Z',
  };
}

function normalizeRoleArray(input: unknown, fallback: Array<Exclude<Role, 'none'>>): Array<Exclude<Role, 'none'>> {
  if (!Array.isArray(input)) return [...fallback];
  const out: Array<Exclude<Role, 'none'>> = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item === 'string' && VALID_ROLE_SET.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item as Exclude<Role, 'none'>);
    }
  }
  return out;
}

/**
 * Validates and normalizes an incoming AccessMatrixConfig, rejecting unknown keys/roles
 * and enforcing hard lockout-prevention floors for IT Admin & General Counsel.
 */
export function sanitizeAccessMatrix(raw: unknown, updatedBy?: string): AccessMatrixConfig {
  const defaults = buildDefaultAccessMatrix();
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawPages = obj.pages && typeof obj.pages === 'object' ? (obj.pages as Record<string, unknown>) : {};
  const rawFunctions = obj.functions && typeof obj.functions === 'object' ? (obj.functions as Record<string, unknown>) : {};
  const rawOverrides = obj.userOverrides && typeof obj.userOverrides === 'object' ? (obj.userOverrides as Record<string, unknown>) : {};

  const pages = { ...defaults.pages };
  for (const key of PAGE_KEYS) {
    const roles = normalizeRoleArray(rawPages[key], defaults.pages[key]);
    if (key === 'users_groups') {
      if (!roles.includes('it_admin')) roles.unshift('it_admin');
      if (!roles.includes('general_counsel')) roles.push('general_counsel');
    }
    pages[key] = roles;
  }

  const functions = { ...defaults.functions };
  for (const key of FUNCTION_KEYS) {
    let roles = normalizeRoleArray(rawFunctions[key], defaults.functions[key]);
    if (key === 'manage_access_matrix') {
      // Strictly locked to IT Admin and General Counsel
      roles = ['it_admin', 'general_counsel'];
    }
    functions[key] = roles;
  }

  const userOverrides: Record<string, UserAccessOverride> = {};
  for (const [userId, ov] of Object.entries(rawOverrides)) {
    const cleanId = userId.trim();
    if (!cleanId || cleanId === '__proto__' || cleanId === 'constructor' || cleanId === 'prototype') continue;
    if (!ov || typeof ov !== 'object') continue;
    const ovObj = ov as Record<string, unknown>;
    const pageOv: Partial<Record<PagePermissionKey, boolean>> = {};
    const fnOv: Partial<Record<FunctionPermissionKey, boolean>> = {};

    if (ovObj.pages && typeof ovObj.pages === 'object') {
      for (const [k, v] of Object.entries(ovObj.pages as Record<string, unknown>)) {
        if (VALID_PAGE_SET.has(k) && typeof v === 'boolean') {
          pageOv[k as PagePermissionKey] = v;
        }
      }
    }
    if (ovObj.functions && typeof ovObj.functions === 'object') {
      for (const [k, v] of Object.entries(ovObj.functions as Record<string, unknown>)) {
        // Never allow user overrides to grant manage_access_matrix to non-admin roles
        if (k === 'manage_access_matrix') continue;
        if (VALID_FUNCTION_SET.has(k) && typeof v === 'boolean') {
          fnOv[k as FunctionPermissionKey] = v;
        }
      }
    }

    if (Object.keys(pageOv).length > 0 || Object.keys(fnOv).length > 0) {
      userOverrides[cleanId] = {
        ...(Object.keys(pageOv).length > 0 ? { pages: pageOv } : {}),
        ...(Object.keys(fnOv).length > 0 ? { functions: fnOv } : {}),
      };
    }
  }

  return {
    pages,
    functions,
    userOverrides,
    knownPageKeys: [...PAGE_KEYS],
    knownFunctionKeys: [...FUNCTION_KEYS],
    proposalExceptionsSeeded: obj.proposalExceptionsSeeded === true,
    updatedBy: updatedBy || (typeof obj.updatedBy === 'string' && obj.updatedBy.trim() ? obj.updatedBy.trim() : defaults.updatedBy),
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : new Date().toISOString(),
  };
}

/**
 * Approved primary-directory named-user exceptions from the Proposal Pricer baseline.
 * Strictly binds to verified @houranipartners.com records (never xx* 3E stubs or external guests).
 */
export const APPROVED_PROPOSAL_NAMED_EXCEPTIONS: ReadonlyArray<{
  userId: string;
  label: string;
  functions: Partial<Record<FunctionPermissionKey, boolean>>;
  pages?: Partial<Record<PagePermissionKey, boolean>>;
}> = [
  {
    userId: 'usr-sjamal-01',
    label: 'Shakir Jamal - Admin with Limited calculator visibility',
    functions: { proposal_calculator_full: false, proposal_view_staff_costs: false },
  },
  {
    userId: 'usr-7ca4abe2',
    label: 'Jeanne-Sophie Niard - Admin without cost visibility',
    functions: { proposal_view_staff_costs: false },
  },
  {
    userId: 'usr-bf73e608',
    label: 'Sonam Shah - Cost visibility disabled',
    functions: { proposal_view_staff_costs: false },
  },
  {
    userId: 'usr-8308b7c5',
    label: 'Rosie Kaissar - Admin with individual-rate visibility',
    functions: { proposal_view_individual_rates: true },
  },
  {
    userId: 'usr-8b401099',
    label: 'Fadi Hourani - Partner access, excluded from Requesting Partner picker',
    functions: { proposal_requesting_partner_eligible: false },
  },
  {
    userId: 'usr-c84bc9dc',
    label: 'Nasser Nubani - Admin and Pricing Committee, excluded from Partner picker',
    functions: { proposal_pricing_committee: true, proposal_requesting_partner_eligible: false },
  },
];

/**
 * Reconciles a persisted Access Matrix with the current code registry of pages & functions.
 * - Newly added pages/functions are automatically seeded with their default roles.
 * - Existing admin role choices and user overrides are preserved untouched.
 * - Removed stale keys are pruned cleanly from pages, functions, and userOverrides.
 * - Applies approved Proposal Pricer named-user exceptions once if not yet seeded.
 */
export function reconcileAccessMatrixWithCatalog(
  raw: unknown,
  fallbackUpdatedBy?: string
): AccessMatrixReconcileResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawPages = obj.pages && typeof obj.pages === 'object' ? (obj.pages as Record<string, unknown>) : {};
  const rawFunctions = obj.functions && typeof obj.functions === 'object' ? (obj.functions as Record<string, unknown>) : {};
  const rawOverrides = obj.userOverrides && typeof obj.userOverrides === 'object' ? (obj.userOverrides as Record<string, unknown>) : {};

  const addedPages = PAGE_KEYS.filter((k) => !Array.isArray(rawPages[k]));
  const addedFunctions = FUNCTION_KEYS.filter((k) => !Array.isArray(rawFunctions[k]));

  let removedStale = false;
  for (const k of Object.keys(rawPages)) {
    if (!VALID_PAGE_SET.has(k)) removedStale = true;
  }
  for (const k of Object.keys(rawFunctions)) {
    if (!VALID_FUNCTION_SET.has(k)) removedStale = true;
  }
  for (const ov of Object.values(rawOverrides)) {
    if (!ov || typeof ov !== 'object') {
      removedStale = true;
      continue;
    }
    const ovObj = ov as Record<string, unknown>;
    if (ovObj.pages && typeof ovObj.pages === 'object') {
      for (const k of Object.keys(ovObj.pages as Record<string, unknown>)) {
        if (!VALID_PAGE_SET.has(k)) removedStale = true;
      }
    }
    if (ovObj.functions && typeof ovObj.functions === 'object') {
      for (const k of Object.keys(ovObj.functions as Record<string, unknown>)) {
        if (!VALID_FUNCTION_SET.has(k) || k === 'manage_access_matrix') removedStale = true;
      }
    }
  }

  const knownPages = Array.isArray(obj.knownPageKeys) ? obj.knownPageKeys : null;
  const knownFns = Array.isArray(obj.knownFunctionKeys) ? obj.knownFunctionKeys : null;
  const metadataMissingOrDrifted =
    !knownPages ||
    !knownFns ||
    knownPages.length !== PAGE_KEYS.length ||
    knownFns.length !== FUNCTION_KEYS.length ||
    PAGE_KEYS.some((k) => !knownPages.includes(k)) ||
    FUNCTION_KEYS.some((k) => !knownFns.includes(k));

  const matrix = sanitizeAccessMatrix(raw, fallbackUpdatedBy);
  let seededExceptions = false;
  if (!matrix.proposalExceptionsSeeded) {
    for (const ex of APPROVED_PROPOSAL_NAMED_EXCEPTIONS) {
      const existing = matrix.userOverrides[ex.userId] ?? {};
      const nextFns: Partial<Record<FunctionPermissionKey, boolean>> = { ...(existing.functions ?? {}) };
      for (const [fnKey, val] of Object.entries(ex.functions)) {
        const k = fnKey as FunctionPermissionKey;
        if (typeof nextFns[k] !== 'boolean' && typeof val === 'boolean') {
          nextFns[k] = val;
        }
      }
      matrix.userOverrides[ex.userId] = {
        ...(existing.pages ? { pages: existing.pages } : {}),
        ...(Object.keys(nextFns).length > 0 ? { functions: nextFns } : {}),
      };
    }
    matrix.proposalExceptionsSeeded = true;
    seededExceptions = true;
  }

  const changed =
    addedPages.length > 0 ||
    addedFunctions.length > 0 ||
    removedStale ||
    metadataMissingOrDrifted ||
    seededExceptions;

  return { matrix, addedPages, addedFunctions, removedStale, changed };
}

type RoleUser = Pick<UserPersona, 'id' | 'role' | 'roles'> | null | undefined;

export function canAccessPage(
  user: RoleUser,
  pageKey: PagePermissionKey,
  matrix?: AccessMatrixConfig | null
): boolean {
  if (!user) return false;
  const roles = getUserRoles(user);
  if (roles.length === 0) return false;
  const cfg = matrix ?? buildDefaultAccessMatrix();

  // Lockout prevention: IT Admin and General Counsel always retain Users & Groups
  if (pageKey === 'users_groups' && userHasAnyRole(user, ADMIN_FLOOR_ROLES)) {
    return true;
  }

  const ov = cfg.userOverrides[user.id]?.pages?.[pageKey];
  if (typeof ov === 'boolean') return ov;

  const allowed = cfg.pages[pageKey] ?? [];
  return roles.some((r) => allowed.includes(r as Exclude<Role, 'none'>));
}

export function canAccessFunction(
  user: RoleUser,
  fnKey: FunctionPermissionKey,
  matrix?: AccessMatrixConfig | null
): boolean {
  if (!user) return false;
  const roles = getUserRoles(user);
  if (roles.length === 0) return false;
  const cfg = matrix ?? buildDefaultAccessMatrix();

  // Hard security floor: Access Matrix editing is always restricted to IT Admin / General Counsel
  if (fnKey === 'manage_access_matrix') {
    return userHasAnyRole(user, ADMIN_FLOOR_ROLES);
  }

  const ov = cfg.userOverrides[user.id]?.functions?.[fnKey];
  if (typeof ov === 'boolean') return ov;

  const allowed = cfg.functions[fnKey] ?? [];
  return roles.some((r) => allowed.includes(r as Exclude<Role, 'none'>));
}

export function computeEffectiveAccess(
  user: RoleUser,
  matrix?: AccessMatrixConfig | null
): EffectiveAccess {
  const pages = {} as Record<PagePermissionKey, boolean>;
  const functions = {} as Record<FunctionPermissionKey, boolean>;
  for (const k of PAGE_KEYS) {
    pages[k] = canAccessPage(user, k, matrix);
  }
  for (const k of FUNCTION_KEYS) {
    functions[k] = canAccessFunction(user, k, matrix);
  }
  return { pages, functions };
}
