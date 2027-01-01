import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { GateId, RequestType, Role } from '../types/domain.ts';
import type {
  ExternalSystemColumn,
  NbiCategoryApprovalConfig,
  NbiCategoryFieldConfig,
  NbiCategoryGateConfig,
  NbiCategoryMapping,
  NbiCategoryPermission,
  NbiCategoryRule,
  NbiCategoryStatus,
  NbiCategoryVersion,
  NbiControlPlaneStoreSnapshot,
  NbiExternalSystem,
  NbiFieldDefinition,
  NbiIntakeCategory,
  NbiWizardStepConfig,
} from '../types/nbiControlPlane.ts';
import {
  readEncryptedTextFile,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import { isPostgresOnlyMode } from './db.ts';
import { getListingMeta, inspectListingTable, loadListingFromDb } from './elite3eListingStore.ts';
import { loadLocalElite3ECatalog } from './elite3eLocalStore.ts';
import { loadLocalElite3EOfficesSnapshot } from './elite3eOfficeStore.ts';
import { loadLocalElite3EPracticesSnapshot } from './elite3ePracticeStore.ts';
import { loadLocalElite3EPartnersSnapshot } from './elite3ePartnerStore.ts';

const LOCAL_STORE_PATH = path.join(resolvePrivateStorageRoot(), 'nbi-control-plane.json');
const SEED_DRAFTER_ID = 'system-seed-architect';
const SEED_APPROVER_ID = 'system-bootstrap-gc';
const SEED_NOW = '2026-12-01T08:00:00.000Z';

const ALL_ROLES: Role[] = [
  'requester',
  'fee_earner',
  'executive_assistant',
  'responsible_partner',
  'conflicts_analyst',
  'conflicts_counsel',
  'kyc_analyst',
  'compliance_mlro',
  'finance',
  'general_counsel',
  'management_committee',
  'it_admin',
  'read_only_auditor',
];

const STANDARD_INITIATORS = new Set<Role>([
  'requester',
  'fee_earner',
  'executive_assistant',
  'responsible_partner',
  'conflicts_analyst',
  'conflicts_counsel',
  'kyc_analyst',
  'compliance_mlro',
  'general_counsel',
  'it_admin',
]);

const CONFIG_MANAGERS = new Set<Role>(['it_admin', 'general_counsel', 'compliance_mlro', 'conflicts_counsel']);

const APPROVER_ROLES = new Set<Role>([
  'responsible_partner',
  'conflicts_counsel',
  'compliance_mlro',
  'general_counsel',
  'management_committee',
]);

let cachedStore: NbiControlPlaneStoreSnapshot | null = null;
let cachedStorageMode: 'postgres' | 'local_preview' = 'local_preview';
let cachedStorageError: string | null = null;
let rehydrateInFlight: Promise<NbiControlPlaneStoreSnapshot> | null = null;
let lastRehydrateAttemptAt = 0;

export async function ensureNbiControlPlaneHydrated(
  pool: Pool | null,
  force = false
): Promise<NbiControlPlaneStoreSnapshot> {
  if (pool && (force || cachedStorageMode !== 'postgres')) {
    const now = Date.now();
    if (rehydrateInFlight) return rehydrateInFlight;
    if (force || now - lastRehydrateAttemptAt > 2000) {
      lastRehydrateAttemptAt = now;
      rehydrateInFlight = hydrateNbiControlPlane(pool).finally(() => {
        rehydrateInFlight = null;
      });
      return rehydrateInFlight;
    }
  }
  return getNbiControlPlaneSnapshot();
}

export function getNbiControlPlaneStorageStatus(): {
  storageMode: 'postgres' | 'local_preview';
  migrationFile: string;
  migrationSlotNote: string;
  warning: string | null;
} {
  return {
    storageMode: cachedStorageMode,
    migrationFile: '0031_nbi_control_plane.sql',
    migrationSlotNote: '0030 is used by 0030_intake_schema_encryption_retention.sql',
    warning: cachedStorageError,
  };
}

function uid(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

// ---------------------------------------------------------------------------
// 1. Master Field Catalog Seed
// ---------------------------------------------------------------------------

function buildSeedFieldDefinitions(): NbiFieldDefinition[] {
  const now = SEED_NOW;
  const base = (
    fieldKey: string,
    labelEn: string,
    fieldType: NbiFieldDefinition['fieldType'],
    extra: Partial<NbiFieldDefinition> = {}
  ): NbiFieldDefinition => ({
    id: `fld-${fieldKey.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`,
    fieldKey,
    labelEn,
    fieldType,
    options: extra.options ?? [],
    validation: extra.validation ?? {},
    placeholder: extra.placeholder,
    helpText: extra.helpText,
    isSensitivePii: extra.isSensitivePii ?? false,
    isArabicField: extra.isArabicField ?? false,
    sourceHint: extra.sourceHint,
    defaultThreeEColumn: extra.defaultThreeEColumn,
    labelAr: extra.labelAr,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  return [
    base('client_lookup', 'Existing Elite 3E Client', 'client_picker', {
      sourceHint: 'elite_3e.Clients.ClientIndex',
      defaultThreeEColumn: 'ClientIndex',
      helpText: 'Auto-detected from live Elite 3E client directory when applicable.',
    }),
    base('matter_title', 'Matter Title', 'text', {
      labelAr: 'عنوان المسألة',
      placeholder: 'Concise matter title',
      validation: { minLength: 3, maxLength: 180 },
      defaultThreeEColumn: 'DisplayName',
    }),
    base('matter_description', 'Short Scope / Matter Description', 'textarea', {
      labelAr: 'وصف النطاق',
      placeholder: 'Brief summary of mandate scope and deliverables',
    }),
    base('client_type', 'Client Type', 'select', {
      options: [
        { value: 'individual', label: 'Individual' },
        { value: 'private_company', label: 'Private Company' },
        { value: 'listed', label: 'Listed Entity' },
        { value: 'trust_foundation_layered', label: 'Trust / Foundation / Layered' },
        { value: 'government', label: 'Government / Sovereign' },
      ],
    }),
    base('client_name_en', 'Client Legal Name (English)', 'text', {
      defaultThreeEColumn: 'DisplayName',
      validation: { minLength: 2, maxLength: 200 },
    }),
    base('client_name_ar', 'Client Legal Name (Arabic)', 'text', {
      labelAr: 'الاسم القانوني للعميل',
      isArabicField: true,
      placeholder: 'الاسم القانوني الكامل',
    }),
    base('responsible_partner_id', 'Responsible Partner', 'partner_picker', {
      sourceHint: 'elite_3e.Timekeeper',
      defaultThreeEColumn: 'OpenTkprRel.DisplayName',
    }),
    base('office', 'Billing / Lead Office', 'office_picker', {
      sourceHint: 'elite_3e.Office',
      defaultThreeEColumn: 'Office',
    }),
    base('practice_area', 'Practice Group', 'practice_picker', {
      sourceHint: 'elite_3e.PracticeGroup',
      defaultThreeEColumn: 'PracGroup',
    }),
    base('jurisdiction', 'Jurisdiction', 'select', {
      options: [
        { value: 'onshore', label: 'UAE Onshore' },
        { value: 'DIFC', label: 'DIFC' },
        { value: 'ADGM', label: 'ADGM' },
        { value: 'KSA', label: 'KSA' },
        { value: 'other', label: 'Other Foreign' },
      ],
    }),
    base('currency', 'Billing Currency', 'select', {
      options: [
        { value: 'AED', label: 'AED' },
        { value: 'USD', label: 'USD' },
        { value: 'SAR', label: 'SAR' },
        { value: 'GBP', label: 'GBP' },
        { value: 'EUR', label: 'EUR' },
      ],
      defaultThreeEColumn: 'Currency',
    }),
    base('estimated_fee_aed', 'Estimated Fee (AED)', 'currency', {
      validation: { min: 0 },
    }),
    base('urgency_flag', 'Urgent Opening Requested', 'toggle'),
    base('urgency_reason', 'Urgency Business Justification', 'textarea', {
      helpText: 'Mandatory when urgent opening is requested.',
    }),
    base('regulator_license_ref', 'DFSA / FSRA / DED Licence Ref', 'text', {
      labelAr: 'رقم الرخصة أو التسجيل',
      defaultThreeEColumn: 'DUNSNumber',
      isSensitivePii: false,
    }),
    base('emirates_id', 'Emirates ID / National ID', 'text', {
      isSensitivePii: true,
      defaultThreeEColumn: 'SSNumber',
      helpText: 'Encrypted at rest and masked for unauthorized roles.',
    }),
    base('passport_number', 'Passport Number', 'text', {
      isSensitivePii: true,
      defaultThreeEColumn: 'SSNumber',
      helpText: 'Encrypted at rest and masked for unauthorized roles.',
    }),
    base('trade_license_expiry', 'Trade Licence / ID Expiry Date', 'date', {
      defaultThreeEColumn: 'TradeLicCRExpDt_CCC',
    }),
    base('requires_arabic_court_docs', 'Requires Certified Arabic Court / Notary Filings', 'checkbox', {
      isArabicField: true,
    }),
    base('aml_in_scope', 'Service In Scope of UAE AML/CFT', 'toggle'),
    base('handles_escrow_or_client_funds', 'Handles Escrow / Client Funds / Real Estate Conveyance', 'toggle', {
      helpText: 'Triggers mandatory AML/SoF/EDD checks.',
    }),
    base('source_of_funds', 'Source of Funds (SoF)', 'textarea', {
      isSensitivePii: true,
    }),
    base('source_of_wealth', 'Source of Wealth (SoW)', 'textarea', {
      isSensitivePii: true,
    }),
    base('adverse_parties', 'Adverse / Counterparties', 'party_picker'),
    base('new_party_role', 'Party Role on Matter', 'select', {
      options: [
        { value: 'co_client', label: 'Co-Client' },
        { value: 'adverse', label: 'Adverse / Counterparty' },
        { value: 'witness', label: 'Witness' },
        { value: 'related', label: 'Related Party' },
        { value: 'beneficial_owner', label: 'Beneficial Owner (UBO)' },
        { value: 'intermediary', label: 'Intermediary' },
      ],
    }),
    base('new_party_name', 'Added Party Legal Name', 'text'),
    base('new_party_name_ar', 'Added Party Name (Arabic)', 'text', {
      isArabicField: true,
    }),
    base('existing_matter_number', 'Existing 3E Matter Number', 'text', {
      defaultThreeEColumn: 'Matter.Number',
    }),
    base('change_type', 'Change Category', 'select', {
      options: [
        { value: 'scope_expansion', label: 'Scope Expansion' },
        { value: 'ownership_ubo_change', label: 'Ownership / UBO Change' },
        { value: 'jurisdiction_change', label: 'Jurisdiction Change' },
        { value: 'escrow_added', label: 'Escrow / Client Funds Added' },
      ],
    }),
    base('current_snapshot_summary', 'Current 3E / Matter Snapshot', 'textarea', {
      helpText: 'Read-only synced state from Elite 3E.',
    }),
    base('proposed_change_summary', 'Proposed Change & Diff Summary', 'textarea'),
    base('reopen_reason', 'Reason for Matter Reopening', 'textarea'),
    base('prior_closure_date', 'Prior Closure Date', 'date', {
      defaultThreeEColumn: 'CloseDate',
    }),
    base('candidate_full_name', 'Candidate Full Legal Name', 'text', {
      isSensitivePii: true,
    }),
    base('prior_firm_name', 'Prior Law Firm / Employer', 'text'),
    base('target_join_date', 'Proposed Start Date', 'date'),
    base('portable_matters_csv', 'Portable Matters & Prior Clients CSV', 'file', {
      helpText: 'Upload CSV of prior matters/clients for lateral conflicts screening.',
    }),
    base('kyc_review_cycle', 'KYC Periodic Review Cycle', 'select', {
      options: [
        { value: 'annual', label: 'Annual (High Risk)' },
        { value: 'biennial', label: 'Biennial (Medium Risk)' },
        { value: 'triennial', label: 'Triennial (Low Risk)' },
      ],
    }),
    base('nbi_archive_code', 'SharePoint NBI-Arc Code', 'text', {
      defaultThreeEColumn: 'NBIArchiveCode',
      helpText: 'Immutable SharePoint archive folder identifier.',
    }),
    base('ea_renewal_requested', 'Assign Renewal Chase to Mapped EA', 'toggle'),
    base('trust_balance_aed', 'Current Trust / Client Account Balance (AED)', 'currency', {
      defaultThreeEColumn: 'TrustBalance',
      helpText: 'Must be 0.00 AED before a matter can close.',
    }),
    base('unbilled_wip_aed', 'Unbilled WIP Balance (AED)', 'currency', {
      defaultThreeEColumn: 'UnbilledWIP',
    }),
    base('overdue_ar_aed', 'Overdue AR Balance (AED)', 'currency', {
      defaultThreeEColumn: 'OverdueAR',
    }),
    base('closure_reason', 'Matter Closure Reason', 'select', {
      options: [
        { value: 'completed', label: 'Mandate Completed' },
        { value: 'withdrawn_by_client', label: 'Withdrawn by Client' },
        { value: 'conflict_withdrawal', label: 'Withdrawal Due to Conflict' },
        { value: 'dormant_cleanup', label: 'Dormant Matter Cleanup' },
      ],
    }),
    base('legal_hold_active', 'Legal Hold Active (Prevents Purge / Archive)', 'toggle'),
    base('aml_retention_years', 'AML Retention Period (Years)', 'number', {
      validation: { min: 5, max: 50 },
    }),
    base('finance_wip_ar_signoff', 'Finance WIP / AR Zero-Writeoff Sign-Off', 'checkbox'),
  ];
}

// ---------------------------------------------------------------------------
// 2. External System Columns (Live 3E Discovery + Canonical Connectors)
// ---------------------------------------------------------------------------

export function discoverExternalSystemColumns(): ExternalSystemColumn[] {
  const now = new Date().toISOString();
  const cols: ExternalSystemColumn[] = [];
  const seen = new Set<string>();

  const push = (col: Omit<ExternalSystemColumn, 'id' | 'lastSyncedAt'>) => {
    const k = `${col.systemName}:${col.objectName}:${col.columnName}`.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    cols.push({
      ...col,
      id: `ext-${col.systemName}-${col.objectName}-${col.columnName}`
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-'),
      lastSyncedAt: now,
    });
  };

  // 1. Discover live Elite 3E listing columns from elite3eListingStore (Clients / Persons / Organizations)
  for (const table of ['clients', 'persons', 'organizations'] as const) {
    try {
      const inspected = inspectListingTable({ table, page: 1, pageSize: 1 });
      const objectName =
        table === 'clients' ? 'Clients' : table === 'persons' ? 'Persons' : 'Organizations';
      for (const c of inspected.columns) {
        push({
          systemName: 'elite_3e',
          objectName,
          columnName: c.columnName,
          dataType: c.dataType,
          isMandatory: ['DisplayName', 'Number', 'ClientIndex', 'EntIndex'].includes(c.columnName),
          isReadOnly: ['ClientIndex', 'EntIndex', 'TimeStamp', 'Number'].includes(c.columnName),
          description: c.mappedTo
            ? `Live synced · ${objectName} field mapped to ${c.mappedTo}`
            : `Live synced · Elite 3E ${objectName} column`,
          mappedHint: c.mappedTo ?? undefined,
          sampleValues: c.sampleValues.slice(0, 3),
        });
      }
    } catch {
      // Listing store may be empty on cold start
    }
  }

  // 2. Discover live keys from local Elite 3E catalog snapshot (matters, clients, parties, timekeepers, arBilling)
  try {
    const localCat = loadLocalElite3ECatalog();
    if (localCat?.catalog) {
      const domains: Array<[string, Array<Record<string, unknown>>]> = [
        ['Clients', (localCat.catalog.clients ?? []) as unknown as Array<Record<string, unknown>>],
        ['Matters', (localCat.catalog.matters ?? []) as unknown as Array<Record<string, unknown>>],
        ['Persons', (localCat.catalog.parties ?? []) as unknown as Array<Record<string, unknown>>],
        ['Timekeepers', (localCat.catalog.timekeepers ?? []) as unknown as Array<Record<string, unknown>>],
        ['Financials', (localCat.catalog.arBilling ?? []) as unknown as Array<Record<string, unknown>>],
      ];
      for (const [objName, rows] of domains) {
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const sampleKeys = new Map<string, { type: string; samples: Set<string> }>();
        for (const r of rows.slice(0, 40)) {
          if (!r || typeof r !== 'object') continue;
          for (const [rk, rv] of Object.entries(r)) {
            if (rk === 'raw' || rk === 'rawJson') continue;
            if (!sampleKeys.has(rk)) sampleKeys.set(rk, { type: 'string', samples: new Set() });
            const entry = sampleKeys.get(rk)!;
            if (rv !== null && rv !== undefined && rv !== '') {
              entry.type =
                typeof rv === 'number'
                  ? 'number'
                  : typeof rv === 'boolean'
                    ? 'boolean'
                    : typeof rv === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rv)
                      ? 'date'
                      : 'string';
              if (entry.samples.size < 3 && (typeof rv === 'string' || typeof rv === 'number')) {
                entry.samples.add(String(rv).slice(0, 40));
              }
            }
          }
        }
        for (const [rk, meta] of sampleKeys.entries()) {
          push({
            systemName: 'elite_3e',
            objectName: objName,
            columnName: rk,
            dataType: meta.type,
            isMandatory: false,
            isReadOnly: false,
            description: `Live synced · Cached Elite 3E ${objName} attribute`,
            sampleValues: [...meta.samples],
          });
        }
      }
    }
  } catch {
    // Local catalog may not be synced yet
  }

  // 3. Comprehensive Canonical Elite 3E Schema Catalog across all core objects
  const officeCount = loadLocalElite3EOfficesSnapshot().offices.length;
  const practiceCount = loadLocalElite3EPracticesSnapshot().practices.length;
  const partnerCount = loadLocalElite3EPartnersSnapshot().partners.length;

  const canonical3E: Array<[string, string, string, boolean, boolean, string, string?]> = [
    // Clients
    ['Clients', 'ClientIndex', 'number', true, true, 'Unique Elite 3E client internal key', 'client_lookup'],
    ['Clients', 'Number', 'string', true, true, 'Formatted Elite 3E client number', 'client_lookup'],
    ['Clients', 'DisplayName', 'string', true, false, 'Legal client display name', 'client_name_en'],
    ['Clients', 'AltNumber', 'string', false, false, 'Legacy or alternate client reference number'],
    ['Clients', 'SortString', 'string', false, false, 'Client alphabetical sort name'],
    ['Clients', 'Entity', 'number', false, true, 'Linked master Entity index'],
    ['Clients', 'CliType', 'string', true, false, 'Client type (Individual / Corporate / Government / Trust)', 'client_type'],
    ['Clients', 'CliStatusType', 'string', false, true, 'Client status code (Active / Inactive / Hold / Closed)', 'current_snapshot_summary'],
    ['Clients', 'OpenDate', 'date', false, true, 'Date client was opened in Elite 3E'],
    ['Clients', 'CloseDate', 'date', false, false, 'Date client was closed'],
    ['Clients', 'OpenTkpr', 'string', true, false, `Opening partner (${partnerCount} synced)`, 'responsible_partner_id'],
    ['Clients', 'OpenTkprRel.DisplayName', 'string', true, false, 'Opening / responsible partner display name', 'responsible_partner_id'],
    ['Clients', 'BillTkpr', 'string', false, false, 'Billing partner'],
    ['Clients', 'SpvTkpr', 'string', false, false, 'Supervising partner'],
    ['Clients', 'Office', 'string', true, false, `Primary client office (${officeCount} synced)`, 'office'],
    ['Clients', 'Currency', 'string', true, false, 'Default client billing currency', 'currency'],
    ['Clients', 'CreditLimit', 'number', false, false, 'Approved client credit limit'],
    ['Clients', 'TaxArea', 'string', false, false, 'Client tax / VAT jurisdiction'],
    ['Clients', 'InvoiceSite', 'string', false, false, 'Primary billing address site'],
    ['Clients', 'StmtSite', 'string', false, false, 'Statement delivery address site'],
    ['Clients', 'ReferralSource', 'string', false, false, 'Originating referral source'],
    ['Clients', 'Narrative', 'string', false, false, 'Internal client narrative / notes'],
    ['Clients', 'IsPayor', 'boolean', false, false, 'Indicates whether client acts as payor'],
    ['Clients', 'ConflictStatus', 'string', false, true, 'Latest conflicts clearance status'],
    ['Clients', 'KYCExpiryDate_CCC', 'date', false, false, 'Client KYC / CDD renewal expiry date'],
    ['Clients', 'ArabicName_CCC', 'string', false, false, 'Official Arabic client legal name', 'client_name_ar'],
    ['Clients', 'Industry_CCC', 'string', false, false, 'Client industry / business sector'],
    ['Clients', 'GroupParent_CCC', 'string', false, false, 'Ultimate parent / corporate group name'],

    // Matters
    ['Matters', 'MattIndex', 'number', true, true, 'Unique Elite 3E matter internal key'],
    ['Matters', 'Number', 'string', true, true, 'Assigned matter number', 'existing_matter_number'],
    ['Matters', 'DisplayName', 'string', true, false, 'Matter title in Elite 3E', 'matter_title'],
    ['Matters', 'AltNumber', 'string', false, false, 'Legacy or client-side matter reference'],
    ['Matters', 'Description', 'string', true, false, 'Detailed matter description / scope of work', 'scope_summary'],
    ['Matters', 'Client', 'number', true, true, 'Linked Elite 3E client index'],
    ['Matters', 'ClientNumber', 'string', true, true, 'Formatted parent client number', 'client_lookup'],
    ['Matters', 'OpenDate', 'date', false, true, 'Matter opening date'],
    ['Matters', 'CloseDate', 'date', false, false, 'Matter close date', 'prior_closure_date'],
    ['Matters', 'MattStatus', 'string', false, true, 'Matter status code (Open / Closed / Hold / Inactive)'],
    ['Matters', 'MattType', 'string', false, false, 'Matter type / engagement classification'],
    ['Matters', 'MattCategory', 'string', false, false, 'Matter category / billing arrangement'],
    ['Matters', 'Office', 'string', true, false, `Billing office (${officeCount} synced)`, 'office'],
    ['Matters', 'Department', 'string', false, false, 'Firm department code'],
    ['Matters', 'Section', 'string', false, false, 'Sub-practice section code'],
    ['Matters', 'PracGroup', 'string', true, false, `Practice group (${practiceCount} synced)`, 'practice_area'],
    ['Matters', 'OpenTkpr', 'string', true, false, `Responsible partner (${partnerCount} synced)`, 'responsible_partner_id'],
    ['Matters', 'BillTkpr', 'string', false, false, 'Billing timekeeper'],
    ['Matters', 'SpvTkpr', 'string', false, false, 'Supervising partner'],
    ['Matters', 'RspTkpr', 'string', false, false, 'Originating / relationship partner'],
    ['Matters', 'Currency', 'string', true, false, 'Matter billing currency', 'currency'],
    ['Matters', 'BillingInstruc', 'string', false, false, 'Special billing / OCG instructions'],
    ['Matters', 'IsProBono', 'boolean', false, false, 'Pro bono matter flag'],
    ['Matters', 'IsFeeCap', 'boolean', false, false, 'Fee cap / fixed-fee indicator'],
    ['Matters', 'FeeCapAmount', 'number', false, false, 'Approved fee cap or retainer amount'],
    ['Matters', 'EstimatedValue', 'number', false, false, 'Estimated matter / fee value (AED)', 'estimated_value_aed'],
    ['Matters', 'TimeTaxCode', 'string', false, false, 'VAT / tax code applied to time entries'],
    ['Matters', 'CostTaxCode', 'string', false, false, 'VAT / tax code applied to disbursements'],
    ['Matters', 'BillSite', 'string', false, false, 'Matter billing address site'],
    ['Matters', 'Language', 'string', false, false, 'Billing / invoice language (EN / AR)'],
    ['Matters', 'ConflictCheckDate', 'date', false, true, 'Last cleared conflicts check date'],
    ['Matters', 'EngagementLetterDt', 'date', false, false, 'Executed engagement letter date'],
    ['Matters', 'Jurisdiction_CCC', 'string', false, false, 'Governing jurisdiction (DIFC / ADGM / Onshore / KSA)', 'jurisdiction'],
    ['Matters', 'SourceOfFunds_CCC', 'string', false, false, 'AML source of funds declaration'],
    ['Matters', 'SourceOfWealth_CCC', 'string', false, false, 'AML source of wealth declaration'],
    ['Matters', 'MatterRiskBand_CCC', 'string', false, true, 'Calculated AML risk band (Low / Medium / High)'],
    ['Matters', 'Narrative', 'string', false, false, 'Internal matter narrative / notes'],

    // Entities (Base master entity table underlying Persons & Organizations in Elite 3E)
    ['Entities', 'EntIndex', 'number', false, true, 'Unique Elite 3E master entity index'],
    ['Entities', 'DisplayName', 'string', false, false, 'Master entity display / legal name', 'client_name_en'],
    ['Entities', 'EntityType', 'string', false, false, 'Entity archetype / classification (Person / Organization)', 'client_type'],
    ['Entities', 'ArchetypeCode', 'string', false, true, 'Elite 3E base archetype code (EntityPerson / EntityOrg)'],
    ['Entities', 'AltName', 'string', false, false, 'Alternate name, trading name, or alias'],
    ['Entities', 'SortString', 'string', false, false, 'Alphabetical sort string for entity lookup'],
    ['Entities', 'DefaultSite', 'string', false, false, 'Default primary address / site reference'],
    ['Entities', 'PrimaryEmail', 'string', false, false, 'Primary contact email address'],
    ['Entities', 'PrimaryPhone', 'string', false, false, 'Primary contact phone / mobile number'],
    ['Entities', 'PrimaryCountry', 'string', false, false, 'Primary country / jurisdiction', 'jurisdiction'],
    ['Entities', 'EntityStatus_CCC', 'string', false, true, 'Entity lifecycle status (Active / Inactive / Hold)'],
    ['Entities', 'EntityRiskBand_CCC', 'string', false, true, 'AML entity risk band (Low / Medium / High)'],
    ['Entities', 'IsPEP_CCC', 'boolean', false, false, 'Politically Exposed Person / linked PEP flag'],
    ['Entities', 'IsSanctioned_CCC', 'boolean', false, true, 'Sanctions match / screening alert flag'],
    ['Entities', 'ScreeningDate_CCC', 'date', false, true, 'Last Bridger sanctions screening date'],
    ['Entities', 'KYCStatus_CCC', 'string', false, true, 'Entity KYC / CDD verification status'],
    ['Entities', 'KYCRenewalDate_CCC', 'date', false, true, 'Next scheduled KYC renewal date'],
    ['Entities', 'Comment', 'string', false, false, 'Internal compliance or intake notes'],
    ['Entities', 'LoadSource', 'string', false, true, 'Originating source system (e.g. NBI / 3E)'],
    ['Entities', 'TimeStamp', 'date', false, true, 'Last modified timestamp in Elite 3E'],

    // Persons (Individuals)
    ['Persons', 'EntIndex', 'number', true, true, 'Unique Elite 3E entity index for individual'],
    ['Persons', 'DisplayName', 'string', true, false, 'Individual full legal name', 'client_name_en'],
    ['Persons', 'FirstName', 'string', false, false, 'Individual given / first name'],
    ['Persons', 'MiddleName', 'string', false, false, 'Individual middle name'],
    ['Persons', 'LastName', 'string', false, false, 'Individual surname / family name'],
    ['Persons', 'Prefix', 'string', false, false, 'Salutation / title (Mr, Ms, Dr, HE)'],
    ['Persons', 'BirthDate', 'date', false, false, 'Date of birth (KYC mandatory for individuals)'],
    ['Persons', 'PlaceOfBirth_CCC', 'string', false, false, 'Country / city of birth'],
    ['Persons', 'Nationality_CCC', 'string', false, false, 'Primary nationality / citizenship'],
    ['Persons', 'ResidenceCountry_CCC', 'string', false, false, 'Country of current residence'],
    ['Persons', 'Occupation_CCC', 'string', false, false, 'Occupation / principal employment'],
    ['Persons', 'SSNumber', 'string', false, false, 'Emirates ID / National ID / Passport number', 'emirates_id'],
    ['Persons', 'ID_PassportExpDt_CCC', 'date', false, false, 'Individual ID / Passport expiry date', 'trade_license_expiry'],
    ['Persons', 'TaxID', 'string', false, false, 'Personal tax identification number'],
    ['Persons', 'ClientPEP_CCC', 'boolean', false, false, 'Politically Exposed Person (PEP) flag'],
    ['Persons', 'EmailAddr', 'string', false, false, 'Primary individual email address'],
    ['Persons', 'PhoneNumber', 'string', false, false, 'Primary individual phone / mobile'],
    ['Persons', 'ArabicName_CCC', 'string', false, false, 'Individual full name in Arabic', 'client_name_ar'],
    ['Persons', 'RiskScore_CCC', 'number', false, true, 'AML individual risk score'],

    // Organizations (Companies / Trusts / Government)
    ['Organizations', 'EntIndex', 'number', true, true, 'Unique Elite 3E entity index for organization'],
    ['Organizations', 'DisplayName', 'string', true, false, 'Registered legal entity name', 'client_name_en'],
    ['Organizations', 'AltName', 'string', false, false, 'Trading name / former name / alias'],
    ['Organizations', 'ArabicName_CCC', 'string', false, false, 'Registered legal entity name in Arabic', 'client_name_ar'],
    ['Organizations', 'OrganizationType', 'string', false, false, 'Entity classification (LLC, PJSC, Trust, Gov)'],
    ['Organizations', 'LegalForm_CCC', 'string', false, false, 'Legal form / corporate vehicle type'],
    ['Organizations', 'DunBNumber', 'string', false, false, 'Trade licence / commercial registration (CR) number', 'regulator_license_ref'],
    ['Organizations', 'IssuingAuthority_CCC', 'string', false, false, 'Licensing / free-zone authority (DED, DIFC, ADGM)'],
    ['Organizations', 'IncorporationDate_CCC', 'date', false, false, 'Date of incorporation / establishment'],
    ['Organizations', 'TradeLicCRExpDt_CCC', 'date', false, false, 'Trade licence / CR expiry date', 'trade_license_expiry'],
    ['Organizations', 'TaxID', 'string', false, false, 'Tax Registration Number (TRN / VAT ID)'],
    ['Organizations', 'CountryOfIncorp_CCC', 'string', false, false, 'Country of incorporation'],
    ['Organizations', 'Industry_CCC', 'string', false, false, 'Primary industry / business activity'],
    ['Organizations', 'ParentEntity_CCC', 'string', false, false, 'Immediate or ultimate parent company'],
    ['Organizations', 'AuthSignatory_CCC', 'string', false, false, 'Authorized signatory full name'],
    ['Organizations', 'UBOVerified_CCC', 'boolean', false, false, 'UBO (25%+) verification complete flag'],
    ['Organizations', 'Website', 'string', false, false, 'Official company website URL'],
    ['Organizations', 'RiskScore_CCC', 'number', false, true, 'AML organization risk score'],

    // Sites & Addresses
    ['Sites', 'SiteIndex', 'number', false, true, 'Unique address site internal index'],
    ['Sites', 'Description', 'string', false, false, 'Address label (Registered / Billing / Branch)'],
    ['Sites', 'Street', 'string', false, false, 'Registered / billing street address'],
    ['Sites', 'City', 'string', false, false, 'City / Emirate'],
    ['Sites', 'State', 'string', false, false, 'State / Province / Free Zone'],
    ['Sites', 'ZipCode', 'string', false, false, 'Postal / PO Box code'],
    ['Sites', 'Country', 'string', false, false, 'Country ISO code'],
    ['Sites', 'EmailAddr', 'string', false, false, 'Billing contact email address'],
    ['Sites', 'Phone', 'string', false, false, 'Office / billing telephone'],
    ['Sites', 'IsBilling', 'boolean', false, false, 'Default billing address indicator'],
    ['Sites', 'IsRegistered', 'boolean', false, false, 'Registered legal address indicator'],

    // Financials (AR / WIP / Trust)
    ['Financials', 'TrustBalance', 'number', false, true, 'Live client trust account balance (AED)', 'trust_balance_aed'],
    ['Financials', 'UnbilledWIP', 'number', false, true, 'Live unbilled WIP amount (AED)', 'unbilled_wip_aed'],
    ['Financials', 'UnbilledHours', 'number', false, true, 'Total unbilled time hours'],
    ['Financials', 'OverdueAR', 'number', false, true, 'Live overdue AR balance (AED)', 'overdue_ar_aed'],
    ['Financials', 'CurrentAR', 'number', false, true, 'Current (0-30 days) AR balance (AED)'],
    ['Financials', 'AR30Plus', 'number', false, true, 'Aged AR 31-60 days (AED)'],
    ['Financials', 'AR60Plus', 'number', false, true, 'Aged AR 61-90 days (AED)'],
    ['Financials', 'AR90Plus', 'number', false, true, 'Aged AR 90+ days (AED)'],
    ['Financials', 'TotalBilledYTD', 'number', false, true, 'Total billed amount year-to-date (AED)'],
    ['Financials', 'TotalCollectedYTD', 'number', false, true, 'Total collections year-to-date (AED)'],
    ['Financials', 'CreditHold', 'boolean', false, true, 'Active Elite 3E credit hold status'],
    ['Financials', 'LastInvoiceDate', 'date', false, true, 'Most recent posted invoice date'],

    // Timekeepers / Partners
    ['Timekeepers', 'TkprIndex', 'number', false, true, 'Unique Elite 3E timekeeper key'],
    ['Timekeepers', 'Number', 'string', false, true, 'Timekeeper code / number'],
    ['Timekeepers', 'DisplayName', 'string', false, true, 'Timekeeper full display name'],
    ['Timekeepers', 'EmailAddr', 'string', false, true, 'Timekeeper firm email address'],
    ['Timekeepers', 'Title', 'string', false, true, 'Role / title (Partner, Counsel, Associate)'],
    ['Timekeepers', 'Office', 'string', false, true, 'Assigned home office code'],
    ['Timekeepers', 'PracticeGroup', 'string', false, true, 'Assigned practice group'],
    ['Timekeepers', 'IsPartner', 'boolean', false, true, 'Partner-level indicator'],

    // Offices & Practice Groups
    ['Offices', 'OfficeCode', 'string', true, true, 'Elite 3E office code (DXB, AUH, RUH, etc.)', 'office'],
    ['Offices', 'OfficeName', 'string', false, true, 'Office full display name'],
    ['Offices', 'Jurisdiction', 'string', false, true, 'Governing office jurisdiction'],
    ['Offices', 'Currency', 'string', false, true, 'Office base currency'],
    ['PracticeGroups', 'PracticeCode', 'string', true, true, 'Elite 3E practice group code', 'practice_area'],
    ['PracticeGroups', 'PracticeName', 'string', false, true, 'Practice group display name'],
    ['PracticeGroups', 'AmlDefaultInScope', 'boolean', false, true, 'Default AML in-scope classification'],
  ];

  for (const [obj, col, dt, mand, ro, desc, hint] of canonical3E) {
    push({
      systemName: 'elite_3e',
      objectName: obj,
      columnName: col,
      dataType: dt,
      isMandatory: mand,
      isReadOnly: ro,
      description: desc,
      mappedHint: hint,
      sampleValues: [],
    });
  }

  // 4. Canonical Bridger, SharePoint (NBI-Arc), iManage (Paused), NEXL columns
  const extras: Array<[NbiExternalSystem, string, string, string, boolean, boolean, string, string?]> = [
    ['bridger', 'EntitySearch', 'FullName', 'string', true, false, 'Screened legal/individual name', 'client_name_en'],
    ['bridger', 'EntitySearch', 'EntityType', 'string', true, false, 'Individual or Business', 'client_type'],
    ['bridger', 'EntitySearch', 'IDNumber', 'string', false, false, 'Passport / Emirates ID for exact match', 'passport_number'],
    ['bridger', 'EntitySearch', 'Country', 'string', false, false, 'Jurisdiction / nationality', 'jurisdiction'],
    ['sharepoint', 'NBI-Arc', 'ArchiveCode', 'string', true, true, 'Immutable NBI-Arc sequential folder code', 'nbi_archive_code'],
    ['sharepoint', 'NBI-Arc', 'ClientNumber', 'string', true, true, '3E client number subfolder', 'client_lookup'],
    ['sharepoint', 'NBI-Arc', 'KYCFolderPath', 'string', true, false, '/{nbi_archive_code}/{client_no}/KYC/{YYYY}/', 'nbi_archive_code'],
    ['sharepoint', 'NBI-Arc', 'DocumentExpiryDate', 'date', false, false, 'Document expiry metadata', 'trade_license_expiry'],
    ['imanage', 'Workspace', 'WorkspaceName', 'string', false, false, 'Provisioned iManage workspace name (paused)', 'matter_title'],
    ['imanage', 'Workspace', 'ClientId', 'string', false, false, 'Linked 3E client ID (paused)', 'client_lookup'],
    ['imanage', 'Workspace', 'MatterId', 'string', false, false, 'Linked 3E matter ID (paused)', 'existing_matter_number'],
    ['imanage', 'Workspace', 'EthicalWallGroup', 'string', false, false, 'Deny-list ethical wall security group (paused)', 'adverse_parties'],
    ['nexl', 'Opportunity', 'CompanyName', 'string', false, true, 'Originating NEXL CRM company', 'client_name_en'],
    ['nexl', 'Opportunity', 'RelationshipPartner', 'string', false, true, 'Originating partner in NEXL', 'responsible_partner_id'],
  ];
  for (const [sys, obj, col, dt, mand, ro, desc, hint] of extras) {
    push({
      systemName: sys,
      objectName: obj,
      columnName: col,
      dataType: dt,
      isMandatory: mand,
      isReadOnly: ro,
      description: desc,
      mappedHint: hint,
      sampleValues: [],
    });
  }

  return cols;
}

// ---------------------------------------------------------------------------
// 3. Seed All 8 Intake Categories, Versions, Rules, Gates, Approvals & Mappings
// ---------------------------------------------------------------------------

const LEGACY_COMPLIANCE_OWNER_ROLES = new Set([
  'intake team',
  'conflicts analyst / counsel',
  'conflicts analyst',
  'conflicts counsel',
  'kyc analyst',
]);

function normalizeComplianceOwnerRole(ownerRole: string): string {
  const clean = (ownerRole ?? '').trim();
  if (LEGACY_COMPLIANCE_OWNER_ROLES.has(clean.toLowerCase())) {
    return 'Compliance';
  }
  return clean;
}

function makeStandardGates(
  versionId: string,
  overrides: Partial<Record<GateId, Partial<NbiCategoryGateConfig>>> = {}
): NbiCategoryGateConfig[] {
  const base: Array<{
    gateId: GateId;
    name: string;
    ownerRole: string;
    defaultHours: number;
    highRiskHours: number;
    urgentHours: number;
    exitCondition: string;
    isSkippable: boolean;
  }> = [
    { gateId: 'G0', name: 'Submission', ownerRole: 'Requester', defaultHours: 4, highRiskHours: 4, urgentHours: 2, isSkippable: false, exitCondition: 'Mandatory fields complete, duplicate check reviewed, adverse/related parties listed.' },
    { gateId: 'G1', name: 'Triage', ownerRole: 'Compliance', defaultHours: 4, highRiskHours: 2, urgentHours: 1, isSkippable: false, exitCondition: 'Request type, urgency, AML scope, and reviewers confirmed.' },
    { gateId: 'G2', name: 'Conflicts', ownerRole: 'Compliance', defaultHours: 8, highRiskHours: 6, urgentHours: 3, isSkippable: true, exitCondition: 'Every conflict hit dispositioned; waivers and walls recorded.' },
    { gateId: 'G3', name: 'Screening & KYC', ownerRole: 'Compliance', defaultHours: 16, highRiskHours: 12, urgentHours: 6, isSkippable: true, exitCondition: 'All required parties screened, matches resolved, ID and UBO verified.' },
    { gateId: 'G4', name: 'Risk Assessment', ownerRole: 'Compliance', defaultHours: 8, highRiskHours: 6, urgentHours: 3, isSkippable: true, exitCondition: 'Score calculated, overrides approved, EDD complete if triggered.' },
    { gateId: 'G5', name: 'Acceptance', ownerRole: 'Partner / GC / Committee', defaultHours: 8, highRiskHours: 8, urgentHours: 2, isSkippable: false, exitCondition: 'Decisions recorded with reasons and structured conditions.' },
    { gateId: 'G6', name: 'Engagement', ownerRole: 'Responsible Partner', defaultHours: 40, highRiskHours: 40, urgentHours: 24, isSkippable: true, exitCondition: 'Engagement letter signed or exception approved; OCG terms recorded.' },
    { gateId: 'G7', name: 'Opening', ownerRole: 'Finance & IT', defaultHours: 4, highRiskHours: 4, urgentHours: 2, isSkippable: false, exitCondition: 'Ethical walls active, 3E/SharePoint reconciled idempotently.' },
    { gateId: 'G8', name: 'Post-Opening', ownerRole: 'Compliance', defaultHours: 240, highRiskHours: 160, urgentHours: 72, isSkippable: true, exitCondition: 'Conditions cleared, monitoring scheduled, wall acknowledgements collected.' },
  ];

  return base.map((b, idx) => ({
    id: `${versionId}-gate-${b.gateId}`,
    categoryVersionId: versionId,
    gateId: b.gateId,
    name: b.name,
    ownerRole: b.ownerRole,
    isEnabled: true,
    isSkippable: b.isSkippable,
    defaultHours: b.defaultHours,
    highRiskHours: b.highRiskHours,
    urgentHours: b.urgentHours,
    exitCondition: b.exitCondition,
    displayOrder: idx,
    ...(overrides[b.gateId] ?? {}),
  }));
}

function makeFieldPlacements(
  versionId: string,
  defsByKey: Map<string, NbiFieldDefinition>,
  specs: Array<{
    key: string;
    sectionKey: string;
    sectionTitle: string;
    mandatory?: boolean;
    readonlySynced?: boolean;
    allowProposeUpdate?: boolean;
    visible?: boolean;
  }>
): NbiCategoryFieldConfig[] {
  const out: NbiCategoryFieldConfig[] = [];
  specs.forEach((s, idx) => {
    const def = defsByKey.get(s.key);
    if (!def) return;
    out.push({
      id: `${versionId}-fld-${s.key}`,
      categoryVersionId: versionId,
      fieldId: def.id,
      fieldKey: s.key,
      sectionKey: s.sectionKey,
      sectionTitle: s.sectionTitle,
      displayOrder: (idx + 1) * 10,
      isVisible: s.visible ?? true,
      isMandatory: s.mandatory ?? false,
      isReadonlySynced: s.readonlySynced ?? false,
      allowProposeUpdate: s.allowProposeUpdate ?? false,
    });
  });
  return out;
}

function makePermissions(
  categoryId: string,
  code: string
): NbiCategoryPermission[] {
  const isLateral = code === 'lateral_hire_screening';
  const isClosure = code === 'matter_closure';
  return ALL_ROLES.map((role) => {
    let canInitiate = STANDARD_INITIATORS.has(role);
    let canView = role !== 'none';
    if (isLateral) {
      canInitiate = ['general_counsel', 'conflicts_counsel', 'conflicts_analyst', 'it_admin', 'responsible_partner'].includes(role);
      canView = ['general_counsel', 'conflicts_counsel', 'conflicts_analyst', 'compliance_mlro', 'management_committee', 'it_admin', 'read_only_auditor'].includes(role);
    } else if (isClosure) {
      canInitiate = ['responsible_partner', 'finance', 'executive_assistant', 'general_counsel', 'compliance_mlro', 'it_admin'].includes(role);
    }
    return {
      id: `${categoryId}-perm-${role}`,
      categoryId,
      role,
      canInitiate,
      canView,
      canEditDraft: canInitiate,
      canSubmit: canInitiate,
      canApprove: APPROVER_ROLES.has(role),
      canManageConfig: CONFIG_MANAGERS.has(role),
      updatedBy: SEED_APPROVER_ID,
      updatedAt: SEED_NOW,
    };
  });
}

function buildSeedSnapshot(): NbiControlPlaneStoreSnapshot {
  const fieldDefinitions = buildSeedFieldDefinitions();
  const defsByKey = new Map(fieldDefinitions.map((f) => [f.fieldKey, f]));
  const externalColumns = discoverExternalSystemColumns();

  const catDefs: Array<{
    code: RequestType;
    name: string;
    description: string;
    icon: string;
    displayOrder: number;
    fields: Array<{
      key: string;
      sectionKey: string;
      sectionTitle: string;
      mandatory?: boolean;
      readonlySynced?: boolean;
      allowProposeUpdate?: boolean;
    }>;
    rules: (verId: string) => NbiCategoryRule[];
    gateOverrides?: Partial<Record<GateId, Partial<NbiCategoryGateConfig>>>;
    approvals: (verId: string) => NbiCategoryApprovalConfig[];
    mappings: (verId: string) => NbiCategoryMapping[];
  }> = [
    {
      code: 'new_client',
      name: 'New Client & Matter',
      description: 'Full onboarding of a brand-new client including conflicts, Bridger sanctions screening, KYC/UBO, risk scoring, and 3E/SharePoint opening.',
      icon: 'user-plus',
      displayOrder: 10,
      fields: [
        { key: 'client_type', sectionKey: 'client', sectionTitle: 'Client Profile', mandatory: true },
        { key: 'client_name_en', sectionKey: 'client', sectionTitle: 'Client Profile', mandatory: true },
        { key: 'client_name_ar', sectionKey: 'client', sectionTitle: 'Client Profile' },
        { key: 'emirates_id', sectionKey: 'identity', sectionTitle: 'Identity & Licences' },
        { key: 'passport_number', sectionKey: 'identity', sectionTitle: 'Identity & Licences' },
        { key: 'regulator_license_ref', sectionKey: 'identity', sectionTitle: 'Identity & Licences' },
        { key: 'trade_license_expiry', sectionKey: 'identity', sectionTitle: 'Identity & Licences' },
        { key: 'matter_title', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'matter_description', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'office', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'practice_area', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'jurisdiction', sectionKey: 'matter', sectionTitle: 'Matter Details', mandatory: true },
        { key: 'currency', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency', mandatory: true },
        { key: 'estimated_fee_aed', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency', mandatory: true },
        { key: 'urgency_flag', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency' },
        { key: 'urgency_reason', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency' },
        { key: 'aml_in_scope', sectionKey: 'aml', sectionTitle: 'AML & Screening' },
        { key: 'handles_escrow_or_client_funds', sectionKey: 'aml', sectionTitle: 'AML & Screening' },
        { key: 'source_of_funds', sectionKey: 'aml', sectionTitle: 'AML & Screening' },
        { key: 'source_of_wealth', sectionKey: 'aml', sectionTitle: 'AML & Screening' },
        { key: 'adverse_parties', sectionKey: 'parties', sectionTitle: 'Parties & Conflicts' },
        { key: 'requires_arabic_court_docs', sectionKey: 'matter', sectionTitle: 'Matter Details' },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-urgency`,
          categoryVersionId: verId,
          ruleKey: 'require_urgency_reason',
          name: 'Require Justification for Urgent Opening',
          description: 'Makes urgency_reason mandatory when urgency_flag is enabled.',
          ruleType: 'field_mandatory',
          priority: 10,
          conditions: { all: [{ source: 'form', field: 'urgency_flag', operator: 'is_true' }] },
          actions: { fieldKeys: ['urgency_reason'], visible: true, mandatory: true },
          isActive: true,
        },
        {
          id: `${verId}-r-escrow-edd`,
          categoryVersionId: verId,
          ruleKey: 'escrow_triggers_edd',
          name: 'Escrow / Client Funds Trigger AML, SoF & EDD',
          description: 'Client funds or escrow mandates require Source of Funds, Source of Wealth, and EDD.',
          ruleType: 'edd_trigger',
          priority: 20,
          conditions: { all: [{ source: 'form', field: 'handles_escrow_or_client_funds', operator: 'is_true' }] },
          actions: {
            fieldKeys: ['source_of_funds', 'source_of_wealth'],
            visible: true,
            mandatory: true,
            triggerEdd: true,
            requireSofSow: true,
            highlightGates: ['G3', 'G4'],
            addApproverRoles: ['compliance_mlro'],
            message: 'Escrow or client funds handling triggers mandatory AML, SoF/SoW, and EDD review.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-indiv-id`,
          categoryVersionId: verId,
          ruleKey: 'individual_id_fields',
          name: 'Show Individual ID Fields',
          description: 'Shows Emirates ID & Passport for Individual clients and hides Trade Licence Ref.',
          ruleType: 'field_visibility',
          priority: 30,
          conditions: { all: [{ source: 'form', field: 'client_type', operator: 'eq', value: 'individual' }] },
          actions: { fieldKeys: ['emirates_id', 'passport_number'], visible: true },
          isActive: true,
        },
        {
          id: `${verId}-r-onshore-ar`,
          categoryVersionId: verId,
          ruleKey: 'uae_freezone_licence_ref',
          name: 'UAE Regulatory Filing Ref',
          description: 'Displays regulator licence ref for onshore, DIFC, and ADGM matters.',
          ruleType: 'field_visibility',
          priority: 40,
          conditions: { all: [{ source: 'form', field: 'jurisdiction', operator: 'in', value: ['onshore', 'DIFC', 'ADGM'] }] },
          actions: { fieldKeys: ['regulator_license_ref', 'requires_arabic_court_docs'], visible: true },
          isActive: true,
        },
      ],
      approvals: (verId) => [
        { id: `${verId}-a-rp`, categoryVersionId: verId, stageCode: 'PARTNER_ACCEPT', label: 'Responsible Partner Acceptance', approverRole: 'responsible_partner', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-mlro`, categoryVersionId: verId, stageCode: 'MLRO_HIGH_RISK', label: 'MLRO High-Risk Sign-Off', approverRole: 'compliance_mlro', riskBandFilter: ['High'], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
        { id: `${verId}-a-gc`, categoryVersionId: verId, stageCode: 'GC_HIGH_RISK', label: 'General Counsel Acceptance', approverRole: 'general_counsel', riskBandFilter: ['High'], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 30 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'client_name_en', systemName: 'elite_3e', objectName: 'Clients', columnName: 'DisplayName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'matter_title', systemName: 'elite_3e', objectName: 'Matters', columnName: 'DisplayName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-3`, categoryVersionId: verId, fieldKey: 'office', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Office', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-4`, categoryVersionId: verId, fieldKey: 'practice_area', systemName: 'elite_3e', objectName: 'Matters', columnName: 'PracGroup', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-5`, categoryVersionId: verId, fieldKey: 'responsible_partner_id', systemName: 'elite_3e', objectName: 'Matters', columnName: 'OpenTkpr', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-6`, categoryVersionId: verId, fieldKey: 'currency', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Currency', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-7`, categoryVersionId: verId, fieldKey: 'client_name_en', systemName: 'bridger', objectName: 'EntitySearch', columnName: 'FullName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-8`, categoryVersionId: verId, fieldKey: 'matter_title', systemName: 'imanage', objectName: 'Workspace', columnName: 'WorkspaceName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
      ],
    },
    {
      code: 'new_matter_existing_client',
      name: 'New Matter (Existing Client)',
      description: 'Merged smart intake for existing Elite 3E clients with locked 3E-synced prefill, Propose Update diff mode, and Fast-Track eligibility when CDD is valid and risk is Low.',
      icon: 'folder-plus',
      displayOrder: 20,
      fields: [
        { key: 'client_lookup', sectionKey: 'client', sectionTitle: '3E Client Selection', mandatory: true },
        { key: 'client_name_en', sectionKey: 'client', sectionTitle: '3E Client Selection', mandatory: true, readonlySynced: true, allowProposeUpdate: true },
        { key: 'client_type', sectionKey: 'client', sectionTitle: '3E Client Selection', mandatory: true, readonlySynced: true, allowProposeUpdate: true },
        { key: 'trade_license_expiry', sectionKey: 'client', sectionTitle: '3E Client Selection', readonlySynced: true, allowProposeUpdate: true },
        { key: 'matter_title', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'matter_description', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'office', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'practice_area', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'jurisdiction', sectionKey: 'matter', sectionTitle: 'New Matter Details', mandatory: true },
        { key: 'currency', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency', mandatory: true },
        { key: 'estimated_fee_aed', sectionKey: 'commercial', sectionTitle: 'Commercial & Urgency', mandatory: true },
        { key: 'handles_escrow_or_client_funds', sectionKey: 'aml', sectionTitle: 'AML Delta Check' },
        { key: 'adverse_parties', sectionKey: 'parties', sectionTitle: 'Adverse & Related Parties' },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-ft`,
          categoryVersionId: verId,
          ruleKey: 'fast_track_low_risk_valid_kyc',
          name: 'Fast-Track Eligible (Low Risk + Valid 3E KYC)',
          description: 'Allows skipping G3 full KYC refresh when client is Low risk and 3E KYC is unexpired.',
          ruleType: 'fast_track',
          priority: 10,
          conditions: {
            all: [
              { source: 'threeE', field: 'riskBand', operator: 'eq', value: 'Low' },
              { source: 'threeE', field: 'kycExpired', operator: 'is_false' },
              { source: 'form', field: 'handles_escrow_or_client_funds', operator: 'neq', value: true },
            ],
          },
          actions: {
            fastTrackEligible: true,
            skipGates: ['G3'],
            gateSkipReason: 'Existing 3E client KYC is current and risk band is Low (Fast-Track).',
            message: 'Eligible for Fast-Track using verified Elite 3E KYC snapshot.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-ft-revoke-expired`,
          categoryVersionId: verId,
          ruleKey: 'revoke_ft_kyc_expired',
          name: 'Revoke Fast-Track on Expired KYC or Escrow',
          description: 'Forces full G3 KYC refresh when 3E KYC is expired or escrow is added.',
          ruleType: 'edd_trigger',
          priority: 20,
          conditions: {
            any: [
              { source: 'threeE', field: 'kycExpired', operator: 'is_true' },
              { source: 'form', field: 'handles_escrow_or_client_funds', operator: 'is_true' },
            ],
          },
          actions: {
            revokeFastTrack: true,
            highlightGates: ['G3', 'G4'],
            triggerEdd: true,
            message: 'Fast-Track revoked: expired KYC or escrow handling requires fresh review.',
          },
          isActive: true,
        },
      ],
      approvals: (verId) => [
        { id: `${verId}-a-rp`, categoryVersionId: verId, stageCode: 'PARTNER_ACCEPT', label: 'Responsible Partner Acceptance', approverRole: 'responsible_partner', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-mlro`, categoryVersionId: verId, stageCode: 'MLRO_HIGH_RISK', label: 'MLRO Review (High Risk)', approverRole: 'compliance_mlro', riskBandFilter: ['High'], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'client_lookup', systemName: 'elite_3e', objectName: 'Clients', columnName: 'ClientIndex', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'client_name_en', systemName: 'elite_3e', objectName: 'Clients', columnName: 'DisplayName', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: true, isRequiredByTarget: false },
        { id: `${verId}-m-3`, categoryVersionId: verId, fieldKey: 'matter_title', systemName: 'elite_3e', objectName: 'Matters', columnName: 'DisplayName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-4`, categoryVersionId: verId, fieldKey: 'office', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Office', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-5`, categoryVersionId: verId, fieldKey: 'practice_area', systemName: 'elite_3e', objectName: 'Matters', columnName: 'PracGroup', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-6`, categoryVersionId: verId, fieldKey: 'responsible_partner_id', systemName: 'elite_3e', objectName: 'Matters', columnName: 'OpenTkpr', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-7`, categoryVersionId: verId, fieldKey: 'currency', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Currency', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
      ],
    },
    {
      code: 'new_party_added',
      name: 'New Party Added',
      description: 'Adds an Adverse, Witness, Co-Client, or UBO party to an existing matter with diff-only G2 Conflicts checks and conditional G3 screening.',
      icon: 'users',
      displayOrder: 30,
      fields: [
        { key: 'existing_matter_number', sectionKey: 'matter', sectionTitle: 'Linked Matter', mandatory: true },
        { key: 'new_party_role', sectionKey: 'party', sectionTitle: 'Added Party Details', mandatory: true },
        { key: 'new_party_name', sectionKey: 'party', sectionTitle: 'Added Party Details', mandatory: true },
        { key: 'new_party_name_ar', sectionKey: 'party', sectionTitle: 'Added Party Details' },
        { key: 'jurisdiction', sectionKey: 'party', sectionTitle: 'Added Party Details', mandatory: true },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'Linked Matter', mandatory: true },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-adverse-skip-g3`,
          categoryVersionId: verId,
          ruleKey: 'adverse_witness_diff_g2_only',
          name: 'Adverse / Witness Diff-Only G2 (Skip KYC)',
          description: 'Adverse parties and witnesses run diff-only G2 Conflicts and skip full client G3 KYC.',
          ruleType: 'gate_skip',
          priority: 10,
          conditions: { all: [{ source: 'form', field: 'new_party_role', operator: 'in', value: ['adverse', 'witness'] }] },
          actions: {
            skipGates: ['G3', 'G6'],
            highlightGates: ['G2'],
            gateSkipReason: 'Adverse/witness addition requires diff-only G2 Conflicts clearance without full client KYC.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-coclient-full`,
          categoryVersionId: verId,
          ruleKey: 'coclient_ubo_requires_kyc',
          name: 'Co-Client / UBO Requires Full G2 + G3',
          description: 'Highlights G2 Conflicts and G3 Screening/KYC for co-clients and beneficial owners.',
          ruleType: 'edd_trigger',
          priority: 20,
          conditions: { all: [{ source: 'form', field: 'new_party_role', operator: 'in', value: ['co_client', 'beneficial_owner'] }] },
          actions: {
            highlightGates: ['G2', 'G3', 'G4'],
            addApproverRoles: ['compliance_mlro'],
            message: 'Co-client or UBO addition triggers full conflicts, Bridger screening, and KYC verification.',
          },
          isActive: true,
        },
      ],
      gateOverrides: {
        G6: { isEnabled: false },
      },
      approvals: (verId) => [
        { id: `${verId}-a-conf`, categoryVersionId: verId, stageCode: 'CONFLICTS_CLEAR', label: 'Conflicts Counsel Sign-Off', approverRole: 'conflicts_counsel', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'existing_matter_number', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Number', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'new_party_name', systemName: 'bridger', objectName: 'EntitySearch', columnName: 'FullName', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
      ],
    },
    {
      code: 'change_scope_ownership',
      name: 'Change of Scope / Ownership',
      description: 'Side-by-side Current vs Proposed diff workflow for scope expansion, UBO restructuring, jurisdiction shift, or newly introduced escrow funds.',
      icon: 'git-compare',
      displayOrder: 40,
      fields: [
        { key: 'existing_matter_number', sectionKey: 'matter', sectionTitle: 'Existing Matter', mandatory: true },
        { key: 'change_type', sectionKey: 'change', sectionTitle: 'Current vs Proposed Diff', mandatory: true },
        { key: 'current_snapshot_summary', sectionKey: 'change', sectionTitle: 'Current vs Proposed Diff', readonlySynced: true },
        { key: 'proposed_change_summary', sectionKey: 'change', sectionTitle: 'Current vs Proposed Diff', mandatory: true },
        { key: 'handles_escrow_or_client_funds', sectionKey: 'aml', sectionTitle: 'AML Impact Assessment' },
        { key: 'source_of_funds', sectionKey: 'aml', sectionTitle: 'AML Impact Assessment' },
        { key: 'source_of_wealth', sectionKey: 'aml', sectionTitle: 'AML Impact Assessment' },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'Existing Matter', mandatory: true },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-escrow-aml`,
          categoryVersionId: verId,
          ruleKey: 'change_escrow_triggers_edd',
          name: 'Escrow Addition Triggers AML / SoF / EDD',
          description: 'When change_type is escrow_added or escrow toggle is true, force SoF/SoW and MLRO EDD.',
          ruleType: 'edd_trigger',
          priority: 10,
          conditions: {
            any: [
              { source: 'form', field: 'change_type', operator: 'eq', value: 'escrow_added' },
              { source: 'form', field: 'handles_escrow_or_client_funds', operator: 'is_true' },
            ],
          },
          actions: {
            fieldKeys: ['source_of_funds', 'source_of_wealth'],
            visible: true,
            mandatory: true,
            triggerEdd: true,
            requireSofSow: true,
            highlightGates: ['G3', 'G4'],
            addApproverRoles: ['compliance_mlro'],
            message: 'Adding escrow or client funds triggers mandatory AML, Source of Funds, and EDD.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-ubo-recheck`,
          categoryVersionId: verId,
          ruleKey: 'ownership_ubo_recheck',
          name: 'Ownership Change Resets Screening & G3',
          description: 'Highlights G2/G3/G4 when ownership or UBO structure changes.',
          ruleType: 'edd_trigger',
          priority: 20,
          conditions: { all: [{ source: 'form', field: 'change_type', operator: 'eq', value: 'ownership_ubo_change' }] },
          actions: {
            highlightGates: ['G2', 'G3', 'G4'],
            triggerEdd: true,
            message: 'Ownership/UBO change resets prior screening and requires refreshed CDD.',
          },
          isActive: true,
        },
      ],
      approvals: (verId) => [
        { id: `${verId}-a-rp`, categoryVersionId: verId, stageCode: 'PARTNER_ACCEPT', label: 'Responsible Partner Review', approverRole: 'responsible_partner', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-mlro`, categoryVersionId: verId, stageCode: 'MLRO_CHANGE', label: 'MLRO Approval (Ownership/Escrow)', approverRole: 'compliance_mlro', riskBandFilter: ['Medium', 'High'], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'existing_matter_number', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Number', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'current_snapshot_summary', systemName: 'elite_3e', objectName: 'Clients', columnName: 'CliStatusType', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: false },
      ],
    },
    {
      code: 'matter_reopening',
      name: 'Matter Reopening',
      description: 'Reopens a closed Elite 3E matter with Closed-Matter Inspector context and mandatory full G2 Conflicts re-run.',
      icon: 'rotate-ccw',
      displayOrder: 50,
      fields: [
        { key: 'existing_matter_number', sectionKey: 'matter', sectionTitle: 'Closed Matter Lookup', mandatory: true },
        { key: 'prior_closure_date', sectionKey: 'matter', sectionTitle: 'Closed Matter Lookup', readonlySynced: true },
        { key: 'reopen_reason', sectionKey: 'matter', sectionTitle: 'Reopening Justification', mandatory: true },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'Reopening Justification', mandatory: true },
        { key: 'office', sectionKey: 'matter', sectionTitle: 'Reopening Justification', mandatory: true },
        { key: 'adverse_parties', sectionKey: 'parties', sectionTitle: 'New / Updated Adverse Parties' },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-full-g2`,
          categoryVersionId: verId,
          ruleKey: 'reopen_requires_full_g2',
          name: 'Mandatory Full G2 Conflicts Re-Check',
          description: 'Reopening a closed matter always highlights full G2 Conflicts and G3 currency check.',
          ruleType: 'edd_trigger',
          priority: 10,
          conditions: { all: [{ source: 'form', field: 'existing_matter_number', operator: 'exists' }] },
          actions: {
            highlightGates: ['G2', 'G3'],
            message: 'Reopening requires full G2 Conflicts clearance and KYC expiry verification.',
          },
          isActive: true,
        },
      ],
      approvals: (verId) => [
        { id: `${verId}-a-conf`, categoryVersionId: verId, stageCode: 'CONFLICTS_REOPEN', label: 'Conflicts Counsel Reopen Approval', approverRole: 'conflicts_counsel', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-rp`, categoryVersionId: verId, stageCode: 'PARTNER_REOPEN', label: 'Responsible Partner Approval', approverRole: 'responsible_partner', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'existing_matter_number', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Number', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'prior_closure_date', systemName: 'elite_3e', objectName: 'Matters', columnName: 'CloseDate', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: false },
      ],
    },
    {
      code: 'lateral_hire_screening',
      name: 'Lateral Hire Screening',
      description: 'Strictly restricted HR / Conflicts / GC lateral candidate intake supporting Portable Matters CSV import and G7 ethical-walls-only provisioning.',
      icon: 'shield-alert',
      displayOrder: 60,
      fields: [
        { key: 'candidate_full_name', sectionKey: 'candidate', sectionTitle: 'Restricted Candidate Profile', mandatory: true },
        { key: 'prior_firm_name', sectionKey: 'candidate', sectionTitle: 'Restricted Candidate Profile', mandatory: true },
        { key: 'target_join_date', sectionKey: 'candidate', sectionTitle: 'Restricted Candidate Profile', mandatory: true },
        { key: 'practice_area', sectionKey: 'candidate', sectionTitle: 'Restricted Candidate Profile', mandatory: true },
        { key: 'office', sectionKey: 'candidate', sectionTitle: 'Restricted Candidate Profile', mandatory: true },
        { key: 'portable_matters_csv', sectionKey: 'portable', sectionTitle: 'Portable Matters Import' },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-lat-lock`,
          categoryVersionId: verId,
          ruleKey: 'lateral_restricted_walls_only',
          name: 'Restricted HR / Conflicts / GC & Walls-Only G7',
          description: 'Restricts visibility to HR/Conflicts/GC, skips KYC/Engagement gates, and runs G7 for Ethical Walls only.',
          ruleType: 'gate_skip',
          priority: 10,
          conditions: {},
          actions: {
            skipGates: ['G3', 'G4', 'G6', 'G8'],
            highlightGates: ['G2', 'G7'],
            restrictToRoles: ['general_counsel', 'conflicts_counsel', 'conflicts_analyst', 'management_committee'],
            gateSkipReason: 'Lateral hire screening runs G2 portable-matter conflicts and G7 ethical wall provisioning only.',
          },
          isActive: true,
        },
      ],
      gateOverrides: {
        G3: { isEnabled: false },
        G4: { isEnabled: false },
        G6: { isEnabled: false },
        G8: { isEnabled: false },
      },
      approvals: (verId) => [
        { id: `${verId}-a-conf`, categoryVersionId: verId, stageCode: 'CONFLICTS_LATERAL', label: 'Conflicts Counsel Lateral Clearance', approverRole: 'conflicts_counsel', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-gc`, categoryVersionId: verId, stageCode: 'GC_LATERAL', label: 'General Counsel Wall Approval', approverRole: 'general_counsel', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'candidate_full_name', systemName: 'imanage', objectName: 'Workspace', columnName: 'EthicalWallGroup', direction: 'outbound_write', isLocked3eSync: false, allowProposeUpdate: false, isRequiredByTarget: true },
      ],
    },
    {
      code: 'periodic_kyc_review',
      name: 'Periodic KYC Review',
      description: 'Ongoing CDD refresh driven by SharePoint NBI-Arc document expiry matrix with automated Executive Assistant renewal chase trigger.',
      icon: 'refresh-cw',
      displayOrder: 70,
      fields: [
        { key: 'client_lookup', sectionKey: 'client', sectionTitle: 'Client & NBI-Arc Context', mandatory: true },
        { key: 'nbi_archive_code', sectionKey: 'client', sectionTitle: 'Client & NBI-Arc Context', readonlySynced: true },
        { key: 'trade_license_expiry', sectionKey: 'client', sectionTitle: 'Client & NBI-Arc Context', readonlySynced: true },
        { key: 'kyc_review_cycle', sectionKey: 'review', sectionTitle: 'Review Schedule', mandatory: true },
        { key: 'ea_renewal_requested', sectionKey: 'review', sectionTitle: 'Review Schedule' },
        { key: 'responsible_partner_id', sectionKey: 'review', sectionTitle: 'Review Schedule', mandatory: true },
        { key: 'source_of_funds', sectionKey: 'edd', sectionTitle: 'Refreshed SoF / SoW' },
        { key: 'source_of_wealth', sectionKey: 'edd', sectionTitle: 'Refreshed SoF / SoW' },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-skip-g2-g6`,
          categoryVersionId: verId,
          ruleKey: 'periodic_kyc_skip_conflicts_el',
          name: 'Skip Conflicts & Engagement Letter',
          description: 'Periodic KYC refresh focuses on G3 Screening/KYC and G4 Risk Re-assessment.',
          ruleType: 'gate_skip',
          priority: 10,
          conditions: {},
          actions: {
            skipGates: ['G2', 'G6', 'G7'],
            highlightGates: ['G3', 'G4'],
            gateSkipReason: 'Periodic KYC review refreshes G3/G4 without re-opening conflicts or engagement letter.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-high-risk-edd`,
          categoryVersionId: verId,
          ruleKey: 'periodic_high_risk_edd',
          name: 'Annual High-Risk Cycle Requires SoF/SoW',
          description: 'Triggers mandatory SoF/SoW refresh on annual/high-risk clients.',
          ruleType: 'edd_trigger',
          priority: 20,
          conditions: {
            any: [
              { source: 'form', field: 'kyc_review_cycle', operator: 'eq', value: 'annual' },
              { source: 'threeE', field: 'riskBand', operator: 'eq', value: 'High' },
            ],
          },
          actions: {
            fieldKeys: ['source_of_funds', 'source_of_wealth'],
            visible: true,
            mandatory: true,
            triggerEdd: true,
            requireSofSow: true,
            message: 'Annual / High-Risk periodic review requires refreshed SoF/SoW verification.',
          },
          isActive: true,
        },
      ],
      gateOverrides: {
        G2: { isEnabled: false },
        G6: { isEnabled: false },
        G7: { isEnabled: false },
      },
      approvals: (verId) => [
        { id: `${verId}-a-kyc`, categoryVersionId: verId, stageCode: 'KYC_REFRESH', label: 'KYC Analyst Review', approverRole: 'kyc_analyst', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-mlro`, categoryVersionId: verId, stageCode: 'MLRO_REFRESH', label: 'MLRO High-Risk Sign-Off', approverRole: 'compliance_mlro', riskBandFilter: ['High'], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'nbi_archive_code', systemName: 'sharepoint', objectName: 'NBI-Arc', columnName: 'ArchiveCode', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'trade_license_expiry', systemName: 'sharepoint', objectName: 'NBI-Arc', columnName: 'DocumentExpiryDate', direction: 'bidirectional', isLocked3eSync: false, allowProposeUpdate: true, isRequiredByTarget: false },
      ],
    },
    {
      code: 'matter_closure',
      name: 'Matter Closure',
      description: 'Controlled matter closure with unbypassable Hard Block when Trust Balance > 0.00 AED, WIP/AR Finance sign-off, 5-year UAE AML retention, and Legal Hold guard.',
      icon: 'archive',
      displayOrder: 80,
      fields: [
        { key: 'existing_matter_number', sectionKey: 'matter', sectionTitle: 'Matter Financial Snapshot', mandatory: true },
        { key: 'trust_balance_aed', sectionKey: 'matter', sectionTitle: 'Matter Financial Snapshot', readonlySynced: true },
        { key: 'unbilled_wip_aed', sectionKey: 'matter', sectionTitle: 'Matter Financial Snapshot', readonlySynced: true },
        { key: 'overdue_ar_aed', sectionKey: 'matter', sectionTitle: 'Matter Financial Snapshot', readonlySynced: true },
        { key: 'closure_reason', sectionKey: 'closure', sectionTitle: 'Closure & Retention', mandatory: true },
        { key: 'finance_wip_ar_signoff', sectionKey: 'closure', sectionTitle: 'Closure & Retention', mandatory: true },
        { key: 'aml_retention_years', sectionKey: 'closure', sectionTitle: 'Closure & Retention', mandatory: true },
        { key: 'legal_hold_active', sectionKey: 'closure', sectionTitle: 'Closure & Retention' },
        { key: 'responsible_partner_id', sectionKey: 'matter', sectionTitle: 'Matter Financial Snapshot', mandatory: true },
      ],
      rules: (verId) => [
        {
          id: `${verId}-r-trust-block`,
          categoryVersionId: verId,
          ruleKey: 'hard_block_trust_balance_positive',
          name: 'Hard Block: Trust Balance > 0.00 AED',
          description: 'Unbypassable compliance/finance block preventing matter closure while client trust funds remain.',
          ruleType: 'hard_block',
          priority: 1,
          conditions: {
            any: [
              { source: 'threeE', field: 'trustBalance', operator: 'gt', value: 0 },
              { source: 'form', field: 'trust_balance_aed', operator: 'gt', value: 0 },
            ],
          },
          actions: {
            hardBlock: true,
            severity: 'blocker',
            message: 'HARD BLOCK: Matter cannot be closed while Trust / Client Account Balance is greater than 0.00 AED. Reconcile or disburse client funds first.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-legal-hold-warn`,
          categoryVersionId: verId,
          ruleKey: 'legal_hold_retention_warning',
          name: 'Legal Hold Retention Preservation Notice',
          description: 'Highlights Legal Hold so archive/purge workflows cannot destroy records.',
          ruleType: 'hard_block',
          priority: 5,
          conditions: { all: [{ source: 'form', field: 'legal_hold_active', operator: 'is_true' }] },
          actions: {
            hardBlock: false,
            severity: 'warning',
            message: 'Legal Hold active: records are locked against purge beyond the 5-year UAE AML retention floor.',
          },
          isActive: true,
        },
        {
          id: `${verId}-r-skip-onboarding-gates`,
          categoryVersionId: verId,
          ruleKey: 'closure_skip_onboarding_gates',
          name: 'Skip Onboarding Gates G2/G3/G4/G6',
          description: 'Matter closure skips onboarding gates and routes directly through Finance & Partner sign-off.',
          ruleType: 'gate_skip',
          priority: 20,
          conditions: {},
          actions: {
            skipGates: ['G2', 'G3', 'G4', 'G6'],
            gateSkipReason: 'Matter closure does not re-run onboarding screening or engagement letter gates.',
          },
          isActive: true,
        },
      ],
      gateOverrides: {
        G2: { isEnabled: false },
        G3: { isEnabled: false },
        G4: { isEnabled: false },
        G6: { isEnabled: false },
      },
      approvals: (verId) => [
        { id: `${verId}-a-fin`, categoryVersionId: verId, stageCode: 'FINANCE_CLOSURE', label: 'Finance WIP / AR / Trust Clearance', approverRole: 'finance', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 10 },
        { id: `${verId}-a-rp`, categoryVersionId: verId, stageCode: 'PARTNER_CLOSURE', label: 'Responsible Partner Closure Approval', approverRole: 'responsible_partner', riskBandFilter: [], minApprovals: 1, disallowSelfApproval: true, requireReason: true, isActive: true, displayOrder: 20 },
      ],
      mappings: (verId) => [
        { id: `${verId}-m-1`, categoryVersionId: verId, fieldKey: 'existing_matter_number', systemName: 'elite_3e', objectName: 'Matters', columnName: 'Number', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: true },
        { id: `${verId}-m-2`, categoryVersionId: verId, fieldKey: 'trust_balance_aed', systemName: 'elite_3e', objectName: 'Matters', columnName: 'TrustBalance', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: false },
        { id: `${verId}-m-3`, categoryVersionId: verId, fieldKey: 'unbilled_wip_aed', systemName: 'elite_3e', objectName: 'Matters', columnName: 'UnbilledWIP', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: false },
        { id: `${verId}-m-4`, categoryVersionId: verId, fieldKey: 'overdue_ar_aed', systemName: 'elite_3e', objectName: 'Matters', columnName: 'OverdueAR', direction: 'inbound_prefill', isLocked3eSync: true, allowProposeUpdate: false, isRequiredByTarget: false },
      ],
    },
  ];

  const categories: NbiIntakeCategory[] = [];
  const versions: NbiCategoryVersion[] = [];
  const permissions: NbiCategoryPermission[] = [];

  for (const def of catDefs) {
    const catId = `cat-${def.code}`;
    const verId = `cver-${def.code}-v1`;
    categories.push({
      id: catId,
      code: def.code,
      name: def.name,
      description: def.description,
      icon: def.icon,
      status: 'active',
      displayOrder: def.displayOrder,
      isSystem: true,
      activeVersionId: verId,
      createdBy: SEED_DRAFTER_ID,
      updatedBy: SEED_APPROVER_ID,
      createdAt: SEED_NOW,
      updatedAt: SEED_NOW,
    });

    versions.push({
      id: verId,
      categoryId: catId,
      versionNumber: 1,
      versionLabel: 'v1.0',
      workflowVersion: 'wf-v2.2',
      status: 'published',
      notes: 'Baseline wf-v2.2 published configuration seeded from Hourani NBI governance rules.',
      draftedBy: SEED_DRAFTER_ID,
      draftedByName: 'NBI Architecture Seed',
      submittedBy: SEED_DRAFTER_ID,
      submittedByName: 'NBI Architecture Seed',
      submittedAt: SEED_NOW,
      approvedBy: SEED_APPROVER_ID,
      approvedByName: 'General Counsel Bootstrap',
      approvedAt: SEED_NOW,
      publishedAt: SEED_NOW,
      createdAt: SEED_NOW,
      updatedAt: SEED_NOW,
      fields: makeFieldPlacements(verId, defsByKey, def.fields),
      rules: def.rules(verId),
      gates: makeStandardGates(verId, def.gateOverrides),
      approvals: def.approvals(verId),
      mappings: def.mappings(verId),
    });

    permissions.push(...makePermissions(catId, def.code));
  }

  return {
    version: 1,
    updatedAt: SEED_NOW,
    categories,
    versions,
    fieldDefinitions,
    externalColumns,
    permissions,
  };
}

// ---------------------------------------------------------------------------
// 4. Local Encrypted Snapshot & PostgreSQL Hydration / Persistence
// ---------------------------------------------------------------------------

function saveLocalSnapshot(snap: NbiControlPlaneStoreSnapshot): void {
  if (isPostgresOnlyMode()) return;
  try {
    writeEncryptedTextFileAtomic(LOCAL_STORE_PATH, JSON.stringify(snap));
  } catch (err) {
    console.warn('[nbiControlPlane] Local save warning:', (err as Error).message);
  }
}

function loadLocalSnapshot(): NbiControlPlaneStoreSnapshot | null {
  try {
    if (!fs.existsSync(LOCAL_STORE_PATH)) return null;
    const raw = readEncryptedTextFile(LOCAL_STORE_PATH);
    const parsed = JSON.parse(raw) as NbiControlPlaneStoreSnapshot;
    if (!parsed || !Array.isArray(parsed.categories) || parsed.categories.length === 0) return null;
    return parsed;
  } catch (err) {
    console.warn('[nbiControlPlane] Local load warning:', (err as Error).message);
    return null;
  }
}

async function applySessionActorGucs(
  client: PoolClient,
  actor?: { id: string; role: string; practice?: string }
): Promise<void> {
  const id = actor?.id || 'system';
  const role = actor?.role || 'it_admin';
  const practice = actor?.practice || 'Firmwide';
  await client.query(
    `SELECT set_config('app.current_user_id', $1, true),
            set_config('app.current_user_role', $2, true),
            set_config('app.current_user_practice', $3, true)`,
    [id, role, practice]
  );
}

const CORE_STEP_DEFAULTS: NbiWizardStepConfig[] = [
  { stepKey: 'step1', title: 'Scope & Jurisdiction', subtitle: 'Core fields', displayOrder: 10, isCore: true },
  { stepKey: 'step2', title: 'Client & Parties', subtitle: 'Core fields', displayOrder: 20, isCore: true },
  { stepKey: 'step3', title: 'Dynamic Fields & AML', subtitle: 'Custom & 3E fields', displayOrder: 30, isCore: true },
  { stepKey: 'step4', title: 'Review & Submit', subtitle: 'Summary & G0', displayOrder: 40, isCore: true },
];
const CORE_STEP_KEYS = new Set(['step1', 'step2', 'step3', 'step4']);

function normalizeWizardStep(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9_]{1,39}$/.test(clean)) return clean;
  return undefined;
}

function normalizeWizardSteps(raw: unknown): NbiWizardStepConfig[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const byKey = new Map<string, NbiWizardStepConfig>();
  raw.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const obj = item as Partial<NbiWizardStepConfig>;
    const key = normalizeWizardStep(obj.stepKey);
    if (!key || byKey.has(key)) return;
    const fallbackCore = CORE_STEP_DEFAULTS.find((c) => c.stepKey === key);
    const title = String(obj.title ?? fallbackCore?.title ?? key).trim().slice(0, 60);
    if (!title) return;
    byKey.set(key, {
      stepKey: key,
      title,
      subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim().slice(0, 80) : fallbackCore?.subtitle,
      displayOrder: Number.isFinite(Number(obj.displayOrder)) ? Number(obj.displayOrder) : (idx + 1) * 10,
      isCore: CORE_STEP_KEYS.has(key),
    });
  });
  if (byKey.size === 0) return undefined;
  for (const core of CORE_STEP_DEFAULTS) {
    if (!byKey.has(core.stepKey)) {
      byKey.set(core.stepKey, { ...core });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.displayOrder - b.displayOrder);
}

async function upsertVersionChildrenPg(client: PoolClient, v: NbiCategoryVersion): Promise<void> {
  await client.query(`DELETE FROM public.nbi_category_fields WHERE category_version_id = $1`, [v.id]);
  for (const f of v.fields) {
    await client.query(
      `INSERT INTO public.nbi_category_fields (
         id, category_version_id, field_id, section_key, section_title, wizard_step, display_order,
         is_visible, is_mandatory, is_readonly_synced, allow_propose_update,
         default_value_jsonb, override_label_en, override_label_ar, override_help_text
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)
       ON CONFLICT (category_version_id, field_id) DO NOTHING`,
      [
        f.id,
        v.id,
        f.fieldId,
        f.sectionKey,
        f.sectionTitle,
        normalizeWizardStep(f.wizardStep) ?? null,
        f.displayOrder,
        f.isVisible,
        f.isMandatory,
        f.isReadonlySynced,
        f.allowProposeUpdate,
        f.defaultValue !== undefined ? JSON.stringify(f.defaultValue) : null,
        f.overrideLabelEn ?? null,
        f.overrideLabelAr ?? null,
        f.overrideHelpText ?? null,
      ]
    );
  }

  await client.query(`DELETE FROM public.nbi_category_rules WHERE category_version_id = $1`, [v.id]);
  for (const r of v.rules) {
    await client.query(
      `INSERT INTO public.nbi_category_rules (
         id, category_version_id, rule_key, name, description, rule_type,
         priority, conditions_jsonb, actions_jsonb, is_active
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10)
       ON CONFLICT (category_version_id, rule_key) DO NOTHING`,
      [
        r.id,
        v.id,
        r.ruleKey,
        r.name,
        r.description,
        r.ruleType,
        r.priority,
        JSON.stringify(r.conditions ?? {}),
        JSON.stringify(r.actions ?? {}),
        r.isActive,
      ]
    );
  }

  await client.query(`DELETE FROM public.nbi_category_gates WHERE category_version_id = $1`, [v.id]);
  for (const g of v.gates) {
    await client.query(
      `INSERT INTO public.nbi_category_gates (
         id, category_version_id, gate_id, name, owner_role, is_enabled, is_skippable,
         default_hours, high_risk_hours, urgent_hours, exit_condition, display_order
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (category_version_id, gate_id) DO NOTHING`,
      [
        g.id,
        v.id,
        g.gateId,
        g.name,
        g.ownerRole,
        g.isEnabled,
        g.isSkippable,
        g.defaultHours,
        g.highRiskHours,
        g.urgentHours,
        g.exitCondition,
        g.displayOrder,
      ]
    );
  }

  await client.query(`DELETE FROM public.nbi_category_approvals WHERE category_version_id = $1`, [v.id]);
  for (const a of v.approvals) {
    await client.query(
      `INSERT INTO public.nbi_category_approvals (
         id, category_version_id, stage_code, label, approver_role, risk_band_filter,
         min_approvals, disallow_self_approval, require_reason, is_active, display_order
       ) VALUES ($1,$2,$3,$4,$5,$6::text[],$7,$8,$9,$10,$11)
       ON CONFLICT (category_version_id, stage_code) DO NOTHING`,
      [
        a.id,
        v.id,
        a.stageCode,
        a.label,
        a.approverRole,
        a.riskBandFilter,
        a.minApprovals,
        a.disallowSelfApproval,
        a.requireReason,
        a.isActive,
        a.displayOrder,
      ]
    );
  }

  await client.query(`DELETE FROM public.nbi_category_mappings WHERE category_version_id = $1`, [v.id]);
  for (const m of v.mappings) {
    await client.query(
      `INSERT INTO public.nbi_category_mappings (
         id, category_version_id, field_key, system_name, object_name, column_name,
         direction, transform_rule, is_locked_3e_sync, allow_propose_update, is_required_by_target
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (category_version_id, field_key, system_name, object_name, column_name) DO NOTHING`,
      [
        m.id,
        v.id,
        m.fieldKey,
        m.systemName,
        m.objectName,
        m.columnName,
        m.direction,
        m.transformRule ?? null,
        m.isLocked3eSync,
        m.allowProposeUpdate,
        m.isRequiredByTarget,
      ]
    );
  }
}

async function seedSnapshotIntoPg(pool: Pool, snap: NbiControlPlaneStoreSnapshot): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await applySessionActorGucs(client, { id: SEED_DRAFTER_ID, role: 'it_admin' });

    for (const def of snap.fieldDefinitions) {
      await client.query(
        `INSERT INTO public.nbi_field_definitions (
           id, field_key, label_en, label_ar, field_type, options_jsonb, validation_jsonb,
           placeholder, help_text, is_sensitive_pii, is_arabic_field, source_hint,
           default_three_e_column, is_active, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
         ON CONFLICT (field_key) DO NOTHING`,
        [
          def.id,
          def.fieldKey,
          def.labelEn,
          def.labelAr ?? null,
          def.fieldType,
          JSON.stringify(def.options),
          JSON.stringify(def.validation),
          def.placeholder ?? null,
          def.helpText ?? null,
          def.isSensitivePii,
          def.isArabicField,
          def.sourceHint ?? null,
          def.defaultThreeEColumn ?? null,
          def.isActive,
          def.createdAt,
          def.updatedAt,
        ]
      );
    }

    for (const col of snap.externalColumns) {
      await client.query(
        `INSERT INTO public.external_system_columns (
           id, system_name, object_name, column_name, data_type, is_mandatory,
           is_read_only, description, mapped_hint, sample_values_jsonb, last_synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz)
         ON CONFLICT (system_name, object_name, column_name) DO NOTHING`,
        [
          col.id,
          col.systemName,
          col.objectName,
          col.columnName,
          col.dataType,
          col.isMandatory,
          col.isReadOnly,
          col.description,
          col.mappedHint ?? null,
          JSON.stringify(col.sampleValues),
          col.lastSyncedAt,
        ]
      );
    }

    for (const cat of snap.categories) {
      await client.query(
        `INSERT INTO public.nbi_intake_categories (
           id, code, name, description, icon, status, display_order, is_system,
           active_version_id, disabled_reason, status_changed_by, status_changed_at,
           created_by, updated_by, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13,$14,$15::timestamptz,$16::timestamptz)
         ON CONFLICT (code) DO NOTHING`,
        [
          cat.id,
          cat.code,
          cat.name,
          cat.description,
          cat.icon,
          cat.status,
          cat.displayOrder,
          cat.isSystem,
          cat.activeVersionId ?? null,
          cat.disabledReason ?? null,
          cat.statusChangedBy ?? null,
          cat.statusChangedAt ?? null,
          cat.createdBy,
          cat.updatedBy,
          cat.createdAt,
          cat.updatedAt,
        ]
      );
    }

    for (const v of snap.versions) {
      await client.query(
        `INSERT INTO public.nbi_category_versions (
           id, category_id, version_number, version_label, workflow_version, status, notes,
           drafted_by, drafted_by_name, submitted_by, submitted_by_name, submitted_at,
           approved_by, approved_by_name, approved_at, rejection_reason, published_at,
           retired_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13,$14,$15::timestamptz,$16,$17::timestamptz,$18::timestamptz,$19::timestamptz,$20::timestamptz)
         ON CONFLICT (category_id, version_number) DO NOTHING`,
        [
          v.id,
          v.categoryId,
          v.versionNumber,
          v.versionLabel,
          v.workflowVersion,
          v.status,
          v.notes,
          v.draftedBy,
          v.draftedByName,
          v.submittedBy ?? null,
          v.submittedByName ?? null,
          v.submittedAt ?? null,
          v.approvedBy ?? null,
          v.approvedByName ?? null,
          v.approvedAt ?? null,
          v.rejectionReason ?? null,
          v.publishedAt ?? null,
          v.retiredAt ?? null,
          v.createdAt,
          v.updatedAt,
        ]
      );
      await upsertVersionChildrenPg(client, v);
    }

    for (const p of snap.permissions) {
      await client.query(
        `INSERT INTO public.nbi_category_permissions (
           id, category_id, role, can_initiate, can_view, can_edit_draft,
           can_submit, can_approve, can_manage_config, updated_by, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)
         ON CONFLICT (category_id, role) DO NOTHING`,
        [
          p.id,
          p.categoryId,
          p.role,
          p.canInitiate,
          p.canView,
          p.canEditDraft,
          p.canSubmit,
          p.canApprove,
          p.canManageConfig,
          p.updatedBy,
          p.updatedAt,
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function loadSnapshotFromPg(pool: Pool): Promise<NbiControlPlaneStoreSnapshot | null> {
  const catCnt = await pool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM public.nbi_intake_categories`
  );
  if (Number(catCnt.rows[0]?.cnt ?? 0) === 0) return null;

  const [
    catsRes,
    versRes,
    defsRes,
    catFieldsRes,
    rulesRes,
    gatesRes,
    apprsRes,
    extRes,
    mapsRes,
    permsRes,
  ] = await Promise.all([
    pool.query(`SELECT * FROM public.nbi_intake_categories ORDER BY display_order ASC, name ASC`),
    pool.query(`SELECT * FROM public.nbi_category_versions ORDER BY category_id ASC, version_number DESC`),
    pool.query(`SELECT * FROM public.nbi_field_definitions ORDER BY field_key ASC`),
    pool.query(`SELECT * FROM public.nbi_category_fields ORDER BY display_order ASC`),
    pool.query(`SELECT * FROM public.nbi_category_rules ORDER BY priority ASC`),
    pool.query(`SELECT * FROM public.nbi_category_gates ORDER BY display_order ASC`),
    pool.query(`SELECT * FROM public.nbi_category_approvals ORDER BY display_order ASC`),
    pool.query(`SELECT * FROM public.external_system_columns ORDER BY system_name ASC, object_name ASC, column_name ASC`),
    pool.query(`SELECT * FROM public.nbi_category_mappings ORDER BY system_name ASC, object_name ASC, column_name ASC`),
    pool.query(`SELECT * FROM public.nbi_category_permissions ORDER BY category_id ASC, role ASC`),
  ]);

  const fieldDefinitions: NbiFieldDefinition[] = defsRes.rows.map((r) => ({
    id: r.id,
    fieldKey: r.field_key,
    labelEn: r.label_en,
    labelAr: r.label_ar ?? undefined,
    fieldType: r.field_type,
    options: Array.isArray(r.options_jsonb) ? r.options_jsonb : [],
    validation: r.validation_jsonb && typeof r.validation_jsonb === 'object' ? r.validation_jsonb : {},
    placeholder: r.placeholder ?? undefined,
    helpText: r.help_text ?? undefined,
    isSensitivePii: Boolean(r.is_sensitive_pii),
    isArabicField: Boolean(r.is_arabic_field),
    sourceHint: r.source_hint ?? undefined,
    defaultThreeEColumn: r.default_three_e_column ?? undefined,
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
  const defKeyById = new Map(fieldDefinitions.map((d) => [d.id, d.fieldKey]));

  const fieldsByVer = new Map<string, NbiCategoryFieldConfig[]>();
  for (const r of catFieldsRes.rows) {
    const arr = fieldsByVer.get(r.category_version_id) ?? [];
    arr.push({
      id: r.id,
      categoryVersionId: r.category_version_id,
      fieldId: r.field_id,
      fieldKey: defKeyById.get(r.field_id) ?? r.field_id,
      sectionKey: r.section_key,
      sectionTitle: r.section_title,
      wizardStep: normalizeWizardStep(r.wizard_step),
      displayOrder: Number(r.display_order),
      isVisible: Boolean(r.is_visible),
      isMandatory: Boolean(r.is_mandatory),
      isReadonlySynced: Boolean(r.is_readonly_synced),
      allowProposeUpdate: Boolean(r.allow_propose_update),
      defaultValue: r.default_value_jsonb ?? undefined,
      overrideLabelEn: r.override_label_en ?? undefined,
      overrideLabelAr: r.override_label_ar ?? undefined,
      overrideHelpText: r.override_help_text ?? undefined,
    });
    fieldsByVer.set(r.category_version_id, arr);
  }

  const rulesByVer = new Map<string, NbiCategoryRule[]>();
  for (const r of rulesRes.rows) {
    const arr = rulesByVer.get(r.category_version_id) ?? [];
    arr.push({
      id: r.id,
      categoryVersionId: r.category_version_id,
      ruleKey: r.rule_key,
      name: r.name,
      description: r.description ?? '',
      ruleType: r.rule_type,
      priority: Number(r.priority),
      conditions: r.conditions_jsonb ?? {},
      actions: r.actions_jsonb ?? {},
      isActive: Boolean(r.is_active),
    });
    rulesByVer.set(r.category_version_id, arr);
  }

  const gatesByVer = new Map<string, NbiCategoryGateConfig[]>();
  for (const r of gatesRes.rows) {
    const arr = gatesByVer.get(r.category_version_id) ?? [];
    arr.push({
      id: r.id,
      categoryVersionId: r.category_version_id,
      gateId: r.gate_id,
      name: r.name,
      ownerRole: normalizeComplianceOwnerRole(r.owner_role),
      isEnabled: Boolean(r.is_enabled),
      isSkippable: Boolean(r.is_skippable),
      defaultHours: Number(r.default_hours),
      highRiskHours: Number(r.high_risk_hours),
      urgentHours: Number(r.urgent_hours),
      exitCondition: (r.exit_condition ?? '').replace('3E/iManage/SharePoint', '3E/SharePoint'),
      displayOrder: Number(r.display_order),
    });
    gatesByVer.set(r.category_version_id, arr);
  }

  const apprsByVer = new Map<string, NbiCategoryApprovalConfig[]>();
  for (const r of apprsRes.rows) {
    const arr = apprsByVer.get(r.category_version_id) ?? [];
    arr.push({
      id: r.id,
      categoryVersionId: r.category_version_id,
      stageCode: r.stage_code,
      label: r.label,
      approverRole: r.approver_role,
      riskBandFilter: Array.isArray(r.risk_band_filter) ? r.risk_band_filter : [],
      minApprovals: Number(r.min_approvals),
      disallowSelfApproval: Boolean(r.disallow_self_approval),
      requireReason: Boolean(r.require_reason),
      isActive: Boolean(r.is_active),
      displayOrder: Number(r.display_order),
    });
    apprsByVer.set(r.category_version_id, arr);
  }

  const mapsByVer = new Map<string, NbiCategoryMapping[]>();
  for (const r of mapsRes.rows) {
    const arr = mapsByVer.get(r.category_version_id) ?? [];
    arr.push({
      id: r.id,
      categoryVersionId: r.category_version_id,
      fieldKey: r.field_key,
      systemName: r.system_name,
      objectName: r.object_name,
      columnName: r.column_name,
      direction: r.direction,
      transformRule: r.transform_rule ?? undefined,
      isLocked3eSync: Boolean(r.is_locked_3e_sync),
      allowProposeUpdate: Boolean(r.allow_propose_update),
      isRequiredByTarget: Boolean(r.is_required_by_target),
    });
    mapsByVer.set(r.category_version_id, arr);
  }

  const categories: NbiIntakeCategory[] = catsRes.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    description: (r.description ?? '').replace('3E/iManage/SharePoint', '3E/SharePoint'),
    icon: r.icon ?? 'file-text',
    status: r.status,
    displayOrder: Number(r.display_order),
    isSystem: Boolean(r.is_system),
    activeVersionId: r.active_version_id ?? undefined,
    disabledReason: r.disabled_reason ?? undefined,
    statusChangedBy: r.status_changed_by ?? undefined,
    statusChangedAt: r.status_changed_at ? new Date(r.status_changed_at).toISOString() : undefined,
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));

  const versions: NbiCategoryVersion[] = versRes.rows.map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    versionNumber: Number(r.version_number),
    versionLabel: r.version_label,
    workflowVersion: r.workflow_version ?? 'wf-v2.2',
    status: r.status,
    notes: r.notes ?? '',
    draftedBy: r.drafted_by,
    draftedByName: r.drafted_by_name ?? '',
    submittedBy: r.submitted_by ?? undefined,
    submittedByName: r.submitted_by_name ?? undefined,
    submittedAt: r.submitted_at ? new Date(r.submitted_at).toISOString() : undefined,
    approvedBy: r.approved_by ?? undefined,
    approvedByName: r.approved_by_name ?? undefined,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : undefined,
    rejectionReason: r.rejection_reason ?? undefined,
    publishedAt: r.published_at ? new Date(r.published_at).toISOString() : undefined,
    retiredAt: r.retired_at ? new Date(r.retired_at).toISOString() : undefined,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    wizardSteps: normalizeWizardSteps(r.wizard_steps_jsonb),
    fields: fieldsByVer.get(r.id) ?? [],
    rules: rulesByVer.get(r.id) ?? [],
    gates: gatesByVer.get(r.id) ?? [],
    approvals: apprsByVer.get(r.id) ?? [],
    mappings: mapsByVer.get(r.id) ?? [],
  }));

  const externalColumns: ExternalSystemColumn[] = extRes.rows.map((r) => ({
    id: r.id,
    systemName: r.system_name,
    objectName: r.object_name,
    columnName: r.column_name,
    dataType: r.data_type ?? 'string',
    isMandatory: String(r.system_name).toLowerCase().trim() === 'imanage' ? false : Boolean(r.is_mandatory),
    isReadOnly: Boolean(r.is_read_only),
    description: r.description ?? '',
    mappedHint: r.mapped_hint ?? undefined,
    sampleValues: Array.isArray(r.sample_values_jsonb) ? r.sample_values_jsonb : [],
    lastSyncedAt: new Date(r.last_synced_at).toISOString(),
  }));

  const permissions: NbiCategoryPermission[] = permsRes.rows.map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    role: r.role,
    canInitiate: Boolean(r.can_initiate),
    canView: Boolean(r.can_view),
    canEditDraft: Boolean(r.can_edit_draft),
    canSubmit: Boolean(r.can_submit),
    canApprove: Boolean(r.can_approve),
    canManageConfig: Boolean(r.can_manage_config),
    updatedBy: r.updated_by,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    categories,
    versions,
    fieldDefinitions,
    externalColumns,
    permissions,
  };
}

export async function hydrateNbiControlPlane(pool: Pool | null): Promise<NbiControlPlaneStoreSnapshot> {
  if (pool) {
    try {
      const existing = await loadSnapshotFromPg(pool);
      if (existing) {
        cachedStore = existing;
        cachedStorageMode = 'postgres';
        cachedStorageError = null;
        saveLocalSnapshot(existing);
        return existing;
      }
      const seeded = buildSeedSnapshot();
      await seedSnapshotIntoPg(pool, seeded);
      const reloaded = (await loadSnapshotFromPg(pool)) ?? seeded;
      cachedStore = reloaded;
      cachedStorageMode = 'postgres';
      cachedStorageError = null;
      saveLocalSnapshot(reloaded);
      console.info(`[nbiControlPlane] Seeded ${reloaded.categories.length} intake categories & ${reloaded.externalColumns.length} external columns into PostgreSQL.`);
      return reloaded;
    } catch (err) {
      cachedStorageMode = 'local_preview';
      cachedStorageError = (err as Error).message;
      console.warn('[nbiControlPlane] PostgreSQL hydration warning:', (err as Error).message);
    }
  }

  cachedStorageMode = 'local_preview';
  if (!isPostgresOnlyMode()) {
    const local = loadLocalSnapshot();
    if (local) {
      cachedStore = local;
      return local;
    }
  }

  const seeded = buildSeedSnapshot();
  cachedStore = seeded;
  saveLocalSnapshot(seeded);
  return seeded;
}

export function getNbiControlPlaneSnapshot(): NbiControlPlaneStoreSnapshot {
  if (!cachedStore) {
    cachedStore = loadLocalSnapshot() ?? buildSeedSnapshot();
  }
  for (const c of cachedStore.categories) {
    if (c.description && c.description.includes('3E/iManage/SharePoint')) {
      c.description = c.description.replace('3E/iManage/SharePoint', '3E/SharePoint');
    }
  }
  for (const v of cachedStore.versions) {
    for (const g of v.gates) {
      if (g.gateId === 'G1' || g.gateId === 'G2' || g.gateId === 'G3') {
        g.ownerRole = normalizeComplianceOwnerRole(g.ownerRole);
      }
      if (g.gateId === 'G7' && g.exitCondition.includes('3E/iManage/SharePoint')) {
        g.exitCondition = g.exitCondition.replace('3E/iManage/SharePoint', '3E/SharePoint');
      }
    }
  }
  for (const c of cachedStore.externalColumns) {
    if (String(c.systemName).toLowerCase().trim() === 'imanage') {
      c.isMandatory = false;
    }
  }
  const hasEntitiesObject = cachedStore.externalColumns.some(
    (c) => c.systemName === 'elite_3e' && c.objectName === 'Entities'
  );
  if (!hasEntitiesObject) {
    const discoveredEntities = discoverExternalSystemColumns().filter(
      (c) => c.systemName === 'elite_3e' && c.objectName === 'Entities'
    );
    cachedStore.externalColumns.push(...discoveredEntities);
  }
  return cachedStore;
}

function commitCache(snap: NbiControlPlaneStoreSnapshot): void {
  snap.updatedAt = new Date().toISOString();
  cachedStore = snap;
  saveLocalSnapshot(snap);
}

// ---------------------------------------------------------------------------
// 5. Domain Mutation Helpers (PG + Cache + Maker-Checker + No-Hard-Delete)
// ---------------------------------------------------------------------------

export function getPublishedVersionForCategoryCode(code: string): {
  category: NbiIntakeCategory;
  version: NbiCategoryVersion;
} | null {
  const snap = getNbiControlPlaneSnapshot();
  const category = snap.categories.find((c) => c.code === code || c.id === code);
  if (!category) return null;
  const version =
    snap.versions.find((v) => v.id === category.activeVersionId) ??
    snap.versions.find((v) => v.categoryId === category.id && v.status === 'published');
  if (!version) return null;
  return { category, version };
}

export function canUserRolesInitiateCategory(categoryId: string, roles: Role[]): boolean {
  const snap = getNbiControlPlaneSnapshot();
  const cat = snap.categories.find((c) => c.id === categoryId || c.code === categoryId);
  if (!cat || cat.status !== 'active') return false;
  return snap.permissions.some(
    (p) => p.categoryId === cat.id && roles.includes(p.role) && p.canInitiate
  );
}

export async function createCustomCategory(
  pool: Pool | null,
  params: {
    code: string;
    name: string;
    description?: string;
    icon?: string;
    cloneFromCategoryId?: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<{ category: NbiIntakeCategory; version: NbiCategoryVersion }> {
  const snap = getNbiControlPlaneSnapshot();
  const cleanCode = params.code.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleanCode || cleanCode.length < 3) {
    throw new Error('Category code must be at least 3 alphanumeric/underscore characters.');
  }
  if (snap.categories.some((c) => c.code === cleanCode)) {
    throw new Error(`Category code "${cleanCode}" already exists.`);
  }

  const sourceCat = params.cloneFromCategoryId
    ? snap.categories.find(
        (c) => c.id === params.cloneFromCategoryId || c.code === params.cloneFromCategoryId
      )
    : undefined;
  if (params.cloneFromCategoryId && !sourceCat) {
    throw new Error('Source category to clone was not found.');
  }
  const sourceVersions = sourceCat
    ? snap.versions
        .filter((v) => v.categoryId === sourceCat.id)
        .sort((a, b) => b.versionNumber - a.versionNumber)
    : [];
  const sourceVer = sourceCat
    ? sourceVersions.find((v) => v.id === sourceCat.activeVersionId) ?? sourceVersions[0]
    : undefined;

  const now = new Date().toISOString();
  const catId = `cat-${cleanCode}`;
  const verId = `cver-${cleanCode}-v1`;
  const maxOrder = Math.max(0, ...snap.categories.map((c) => c.displayOrder));

  const category: NbiIntakeCategory = {
    id: catId,
    code: cleanCode,
    name: params.name.trim(),
    description: (params.description ?? sourceCat?.description ?? '').trim(),
    icon: params.icon?.trim() || sourceCat?.icon || 'file-text',
    status: 'disabled_new_only',
    displayOrder: maxOrder + 10,
    isSystem: false,
    createdBy: params.actor.id,
    updatedBy: params.actor.id,
    createdAt: now,
    updatedAt: now,
  };

  const defsByKey = new Map(snap.fieldDefinitions.map((f) => [f.fieldKey, f]));
  const version: NbiCategoryVersion = sourceVer
    ? {
        id: verId,
        categoryId: catId,
        versionNumber: 1,
        versionLabel: 'v1.0-draft',
        workflowVersion: sourceVer.workflowVersion || 'wf-v2.2',
        status: 'draft',
        notes: `Cloned from ${sourceCat?.name ?? sourceCat?.code} (${sourceVer.versionLabel}). Edit and submit for Maker-Checker approval to activate.`,
        draftedBy: params.actor.id,
        draftedByName: params.actor.name,
        createdAt: now,
        updatedAt: now,
        fields: sourceVer.fields.map((f) => ({ ...f, id: uid('cf'), categoryVersionId: verId })),
        rules: sourceVer.rules.map((r) => ({ ...r, id: uid('cr'), categoryVersionId: verId })),
        gates: sourceVer.gates.length
          ? sourceVer.gates.map((g) => ({ ...g, id: uid('cg'), categoryVersionId: verId }))
          : makeStandardGates(verId),
        approvals: sourceVer.approvals.map((a) => ({ ...a, id: uid('ca'), categoryVersionId: verId })),
        mappings: sourceVer.mappings.map((m) => ({ ...m, id: uid('cm'), categoryVersionId: verId })),
      }
    : {
        id: verId,
        categoryId: catId,
        versionNumber: 1,
        versionLabel: 'v1.0-draft',
        workflowVersion: 'wf-v2.2',
        status: 'draft',
        notes: 'Initial draft for custom intake category.',
        draftedBy: params.actor.id,
        draftedByName: params.actor.name,
        createdAt: now,
        updatedAt: now,
        fields: makeFieldPlacements(verId, defsByKey, [
          { key: 'matter_title', sectionKey: 'general', sectionTitle: 'General Details', mandatory: true },
          { key: 'responsible_partner_id', sectionKey: 'general', sectionTitle: 'General Details', mandatory: true },
          { key: 'office', sectionKey: 'general', sectionTitle: 'General Details', mandatory: true },
          { key: 'practice_area', sectionKey: 'general', sectionTitle: 'General Details', mandatory: true },
        ]),
        rules: [],
        gates: makeStandardGates(verId),
        approvals: [
          {
            id: `${verId}-a-rp`,
            categoryVersionId: verId,
            stageCode: 'PARTNER_ACCEPT',
            label: 'Responsible Partner Acceptance',
            approverRole: 'responsible_partner',
            riskBandFilter: [],
            minApprovals: 1,
            disallowSelfApproval: true,
            requireReason: true,
            isActive: true,
            displayOrder: 10,
          },
        ],
        mappings: [],
      };

  const sourcePerms = sourceCat
    ? snap.permissions.filter((p) => p.categoryId === sourceCat.id)
    : [];
  const perms = sourcePerms.length
    ? sourcePerms.map((p) => ({
        ...p,
        id: `${catId}-perm-${p.role}`,
        categoryId: catId,
        updatedBy: params.actor.id,
        updatedAt: now,
      }))
    : makePermissions(catId, cleanCode);

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `INSERT INTO public.nbi_intake_categories (
           id, code, name, description, icon, status, display_order, is_system,
           created_by, updated_by, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12::timestamptz)`,
        [category.id, category.code, category.name, category.description, category.icon, category.status, category.displayOrder, false, category.createdBy, category.updatedBy, now, now]
      );
      await client.query(
        `INSERT INTO public.nbi_category_versions (
           id, category_id, version_number, version_label, workflow_version, status, notes,
           drafted_by, drafted_by_name, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz)`,
        [version.id, version.categoryId, version.versionNumber, version.versionLabel, version.workflowVersion, version.status, version.notes, version.draftedBy, version.draftedByName, now, now]
      );
      await upsertVersionChildrenPg(client, version);
      for (const p of perms) {
        await client.query(
          `INSERT INTO public.nbi_category_permissions (
             id, category_id, role, can_initiate, can_view, can_edit_draft,
             can_submit, can_approve, can_manage_config, updated_by, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)`,
          [p.id, p.categoryId, p.role, p.canInitiate, p.canView, p.canEditDraft, p.canSubmit, p.canApprove, p.canManageConfig, params.actor.id, now]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to create intake categories.');
  }

  snap.categories.push(category);
  snap.versions.unshift(version);
  snap.permissions.push(...perms);
  commitCache(snap);
  return { category, version };
}

export async function updateCategoryStatus(
  pool: Pool | null,
  params: {
    categoryId: string;
    status: NbiCategoryStatus;
    reason: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiIntakeCategory> {
  const snap = getNbiControlPlaneSnapshot();
  const cat = snap.categories.find((c) => c.id === params.categoryId || c.code === params.categoryId);
  if (!cat) throw new Error('Category not found.');
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    throw new Error('A clear audit reason (minimum 5 characters) is required when changing category status.');
  }
  const now = new Date().toISOString();

  if (params.status === 'active' && !cat.activeVersionId) {
    throw new Error('Cannot activate a category without a published version (Maker-Checker required).');
  }

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `UPDATE public.nbi_intake_categories
            SET status = $1,
                disabled_reason = $2,
                status_changed_by = $3,
                status_changed_at = $4::timestamptz,
                updated_by = $3,
                updated_at = $4::timestamptz
          WHERE id = $5`,
        [params.status, cleanReason, params.actor.id, now, cat.id]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to update category status.');
  }

  cat.status = params.status;
  cat.disabledReason = cleanReason;
  cat.statusChangedBy = params.actor.id;
  cat.statusChangedAt = now;
  cat.updatedBy = params.actor.id;
  cat.updatedAt = now;
  commitCache(snap);
  return cat;
}

export async function createDraftVersionFromExisting(
  pool: Pool | null,
  params: {
    categoryId: string;
    sourceVersionId?: string;
    notes?: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiCategoryVersion> {
  if (pool && cachedStorageMode !== 'postgres') {
    await ensureNbiControlPlaneHydrated(pool, true);
  }
  const snap = getNbiControlPlaneSnapshot();
  const cat = snap.categories.find((c) => c.id === params.categoryId || c.code === params.categoryId);
  if (!cat) throw new Error('Category not found.');

  const catVersions = snap.versions.filter((v) => v.categoryId === cat.id);
  const existingDraft = catVersions.find((v) => v.status === 'draft' || v.status === 'pending_approval');
  if (existingDraft) {
    return existingDraft;
  }

  const source =
    (params.sourceVersionId ? catVersions.find((v) => v.id === params.sourceVersionId) : undefined) ??
    catVersions.find((v) => v.id === cat.activeVersionId) ??
    catVersions.sort((a, b) => b.versionNumber - a.versionNumber)[0];

  const cachedMax = Math.max(0, ...catVersions.map((v) => v.versionNumber));
  let nextNum = cachedMax + 1;
  const now = new Date().toISOString();
  let verId = `cver-${cat.code}-v${nextNum}-${crypto.randomUUID().slice(0, 4)}`;

  const buildCloned = (vNum: number, id: string): NbiCategoryVersion => ({
    id,
    categoryId: cat.id,
    versionNumber: vNum,
    versionLabel: `v${vNum}.0`,
    workflowVersion: 'wf-v2.2',
    status: 'draft',
    notes: (params.notes ?? `Draft cloned from ${source?.versionLabel ?? 'blank'}`).trim(),
    draftedBy: params.actor.id,
    draftedByName: params.actor.name,
    createdAt: now,
    updatedAt: now,
    wizardSteps: source?.wizardSteps ? source.wizardSteps.map((s) => ({ ...s })) : undefined,
    fields: (source?.fields ?? []).map((f) => ({ ...f, id: uid('cf'), categoryVersionId: id })),
    rules: (source?.rules ?? []).map((r) => ({ ...r, id: uid('cr'), categoryVersionId: id })),
    gates: source?.gates.length
      ? source.gates.map((g) => ({ ...g, id: uid('cg'), categoryVersionId: id }))
      : makeStandardGates(id),
    approvals: (source?.approvals ?? []).map((a) => ({ ...a, id: uid('ca'), categoryVersionId: id })),
    mappings: (source?.mappings ?? []).map((m) => ({ ...m, id: uid('cm'), categoryVersionId: id })),
  });

  let cloned = buildCloned(nextNum, verId);

  if (pool) {
    const client = await pool.connect();
    let pgExistingDraftId: string | null = null;
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      const pgVersRes = await client.query<{ id: string; version_number: number; status: string }>(
        `SELECT id, version_number, status
           FROM public.nbi_category_versions
          WHERE category_id = $1
          ORDER BY version_number DESC`,
        [cat.id]
      );
      const pgDraft = pgVersRes.rows.find((r) => r.status === 'draft' || r.status === 'pending_approval');
      if (pgDraft) {
        pgExistingDraftId = pgDraft.id;
        await client.query('ROLLBACK');
      } else {
        const pgMax = Number(pgVersRes.rows[0]?.version_number ?? 0);
        if (pgMax >= nextNum) {
          nextNum = Math.max(cachedMax, pgMax) + 1;
          verId = `cver-${cat.code}-v${nextNum}-${crypto.randomUUID().slice(0, 4)}`;
          cloned = buildCloned(nextNum, verId);
        }
        await client.query(
          `INSERT INTO public.nbi_category_versions (
             id, category_id, version_number, version_label, workflow_version, status, notes,
             wizard_steps_jsonb, drafted_by, drafted_by_name, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11::timestamptz,$12::timestamptz)`,
          [
            cloned.id,
            cloned.categoryId,
            cloned.versionNumber,
            cloned.versionLabel,
            cloned.workflowVersion,
            cloned.status,
            cloned.notes,
            cloned.wizardSteps ? JSON.stringify(cloned.wizardSteps) : null,
            cloned.draftedBy,
            cloned.draftedByName,
            now,
            now,
          ]
        );
        await upsertVersionChildrenPg(client, cloned);
        await client.query('COMMIT');
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (pgExistingDraftId) {
      const refreshed = await hydrateNbiControlPlane(pool);
      const found = refreshed.versions.find((v) => v.id === pgExistingDraftId);
      if (found) return found;
      throw new Error('An active draft already exists in PostgreSQL. Please refresh the page.');
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to create a draft version.');
  }

  snap.versions.unshift(cloned);
  commitCache(snap);
  return cloned;
}

export async function updateDraftVersion(
  pool: Pool | null,
  params: {
    versionId: string;
    patch: {
      notes?: string;
      wizardSteps?: NbiWizardStepConfig[];
      fields?: NbiCategoryFieldConfig[];
      rules?: NbiCategoryRule[];
      gates?: NbiCategoryGateConfig[];
      approvals?: NbiCategoryApprovalConfig[];
      mappings?: NbiCategoryMapping[];
    };
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiCategoryVersion> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === params.versionId);
  if (!ver) throw new Error('Category version not found.');
  if (ver.status !== 'draft') {
    throw new Error(`Only draft versions can be edited (current status: ${ver.status}). Clone a new draft instead.`);
  }

  const now = new Date().toISOString();
  const next: NbiCategoryVersion = {
    ...ver,
    notes: params.patch.notes !== undefined ? String(params.patch.notes) : ver.notes,
    wizardSteps:
      params.patch.wizardSteps !== undefined
        ? normalizeWizardSteps(params.patch.wizardSteps)
        : ver.wizardSteps,
    fields: params.patch.fields
      ? params.patch.fields.map((f, i) => ({
          ...f,
          id: f.id || uid('cf'),
          categoryVersionId: ver.id,
          wizardStep: normalizeWizardStep(f.wizardStep),
          displayOrder: Number.isFinite(f.displayOrder) ? f.displayOrder : (i + 1) * 10,
        }))
      : ver.fields,
    rules: params.patch.rules
      ? params.patch.rules.map((r) => ({ ...r, id: r.id || uid('cr'), categoryVersionId: ver.id }))
      : ver.rules,
    gates: params.patch.gates
      ? params.patch.gates.map((g, i) => ({
          ...g,
          id: g.id || uid('cg'),
          categoryVersionId: ver.id,
          displayOrder: Number.isFinite(g.displayOrder) ? g.displayOrder : i,
        }))
      : ver.gates,
    approvals: params.patch.approvals
      ? params.patch.approvals.map((a, i) => ({
          ...a,
          id: a.id || uid('ca'),
          categoryVersionId: ver.id,
          displayOrder: Number.isFinite(a.displayOrder) ? a.displayOrder : (i + 1) * 10,
        }))
      : ver.approvals,
    mappings: params.patch.mappings
      ? params.patch.mappings.map((m) => ({ ...m, id: m.id || uid('cm'), categoryVersionId: ver.id }))
      : ver.mappings,
    updatedAt: now,
  };

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `UPDATE public.nbi_category_versions
            SET notes = $1,
                wizard_steps_jsonb = $2::jsonb,
                updated_at = $3::timestamptz
          WHERE id = $4 AND status = 'draft'`,
        [next.notes, next.wizardSteps ? JSON.stringify(next.wizardSteps) : null, now, ver.id]
      );
      await upsertVersionChildrenPg(client, next);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to save draft version.');
  }

  const idx = snap.versions.findIndex((v) => v.id === ver.id);
  snap.versions[idx] = next;
  commitCache(snap);
  return next;
}

export async function submitVersionForApproval(
  pool: Pool | null,
  params: {
    versionId: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiCategoryVersion> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === params.versionId);
  if (!ver) throw new Error('Category version not found.');
  if (ver.status !== 'draft') {
    throw new Error(`Only draft versions can be submitted for approval (current status: ${ver.status}).`);
  }
  const now = new Date().toISOString();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `UPDATE public.nbi_category_versions
            SET status = 'pending_approval',
                submitted_by = $1,
                submitted_by_name = $2,
                submitted_at = $3::timestamptz,
                rejection_reason = NULL,
                updated_at = $3::timestamptz
          WHERE id = $4`,
        [params.actor.id, params.actor.name, now, ver.id]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to submit version for approval.');
  }

  ver.status = 'pending_approval';
  ver.submittedBy = params.actor.id;
  ver.submittedByName = params.actor.name;
  ver.submittedAt = now;
  ver.rejectionReason = undefined;
  ver.updatedAt = now;
  commitCache(snap);
  return ver;
}

export function isMakerCheckerRequired(): boolean {
  return process.env.NBI_REQUIRE_MAKER_CHECKER === 'true';
}

export async function approveAndPublishVersion(
  pool: Pool | null,
  params: {
    versionId: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<{ category: NbiIntakeCategory; version: NbiCategoryVersion }> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === params.versionId);
  if (!ver) throw new Error('Category version not found.');
  if (ver.status !== 'pending_approval') {
    throw new Error(`Only pending_approval versions can be published (current status: ${ver.status}).`);
  }
  // Maker-Checker Segregation of Duties (toggled via NBI_REQUIRE_MAKER_CHECKER=true)
  if (isMakerCheckerRequired() && ver.draftedBy === params.actor.id) {
    const err = new Error('Maker-Checker violation: the user who drafted this version cannot approve and publish it.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  const cat = snap.categories.find((c) => c.id === ver.categoryId);
  if (!cat) throw new Error('Parent category not found.');

  const now = new Date().toISOString();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `UPDATE public.nbi_category_versions
            SET status = 'retired',
                retired_at = $1::timestamptz,
                updated_at = $1::timestamptz
          WHERE category_id = $2 AND status = 'published' AND id <> $3`,
        [now, cat.id, ver.id]
      );
      await client.query(
        `UPDATE public.nbi_category_versions
            SET status = 'published',
                approved_by = $1,
                approved_by_name = $2,
                approved_at = $3::timestamptz,
                published_at = $3::timestamptz,
                updated_at = $3::timestamptz
          WHERE id = $4`,
        [params.actor.id, params.actor.name, now, ver.id]
      );
      await client.query(
        `UPDATE public.nbi_intake_categories
            SET active_version_id = $1,
                updated_by = $2,
                updated_at = $3::timestamptz
          WHERE id = $4`,
        [ver.id, params.actor.id, now, cat.id]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const msg = (err as Error)?.message ?? '';
      if (msg.includes('chk_nbi_ver_maker_checker')) {
        const hint = new Error(
          'Database constraint chk_nbi_ver_maker_checker is still active. Run supabase/migrations/0032_nbi_single_admin_publish.sql in Supabase SQL Editor to enable single-admin publishing.'
        );
        (hint as Error & { statusCode?: number }).statusCode = 409;
        throw hint;
      }
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to publish version.');
  }

  for (const existing of snap.versions) {
    if (existing.categoryId === cat.id && existing.status === 'published' && existing.id !== ver.id) {
      existing.status = 'retired';
      existing.retiredAt = now;
      existing.updatedAt = now;
    }
  }
  ver.status = 'published';
  ver.approvedBy = params.actor.id;
  ver.approvedByName = params.actor.name;
  ver.approvedAt = now;
  ver.publishedAt = now;
  ver.updatedAt = now;
  cat.activeVersionId = ver.id;
  cat.updatedBy = params.actor.id;
  cat.updatedAt = now;
  commitCache(snap);
  return { category: cat, version: ver };
}

export async function rejectPendingVersion(
  pool: Pool | null,
  params: {
    versionId: string;
    reason: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiCategoryVersion> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === params.versionId);
  if (!ver) throw new Error('Category version not found.');
  if (ver.status !== 'pending_approval') {
    throw new Error(`Only pending_approval versions can be returned to draft (current status: ${ver.status}).`);
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    throw new Error('A clear rejection reason (minimum 5 characters) is required.');
  }
  const now = new Date().toISOString();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `UPDATE public.nbi_category_versions
            SET status = 'draft',
                rejection_reason = $1,
                updated_at = $2::timestamptz
          WHERE id = $3`,
        [cleanReason, now, ver.id]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to return version to draft.');
  }

  ver.status = 'draft';
  ver.rejectionReason = cleanReason;
  ver.updatedAt = now;
  commitCache(snap);
  return ver;
}

export async function rollbackToRetiredVersion(
  pool: Pool | null,
  params: {
    sourceVersionId: string;
    reason: string;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<{
  category: NbiIntakeCategory;
  version: NbiCategoryVersion;
  sourceVersionLabel: string;
  previousActiveVersionLabel: string | null;
  mode: 'published' | 'pending_approval';
}> {
  if (pool && cachedStorageMode !== 'postgres') {
    await ensureNbiControlPlaneHydrated(pool, true);
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    const err = new Error('A clear rollback audit reason (minimum 5 characters) is required.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const snap = getNbiControlPlaneSnapshot();
  const source = snap.versions.find((v) => v.id === params.sourceVersionId);
  if (!source) {
    const err = new Error('Source category version not found.');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  if (source.status !== 'retired' || (source.rejectionReason ?? '').startsWith('[DELETED_DRAFT]')) {
    const err = new Error(
      `Only previously published (retired) versions can be restored via rollback (current status: ${source.status}).`
    );
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const cat = snap.categories.find((c) => c.id === source.categoryId);
  if (!cat) {
    const err = new Error('Parent category not found.');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const existingStaged = snap.versions.find(
    (v) =>
      v.categoryId === cat.id &&
      (v.status === 'draft' || v.status === 'pending_approval')
  );
  if (existingStaged) {
    const err = new Error(
      `Cannot rollback while ${existingStaged.versionLabel} is in "${existingStaged.status}" status. Publish, return, or delete it first.`
    );
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const prevActive = snap.versions.find((v) => v.id === cat.activeVersionId) ?? null;
  const previousActiveVersionLabel = prevActive?.versionLabel ?? null;

  const newDraft = await createDraftVersionFromExisting(pool, {
    categoryId: cat.id,
    sourceVersionId: source.id,
    notes: `Rollback to ${source.versionLabel}: ${cleanReason}`,
    actor: params.actor,
  });

  await submitVersionForApproval(pool, {
    versionId: newDraft.id,
    actor: params.actor,
  });

  if (isMakerCheckerRequired()) {
    const latestSnap = getNbiControlPlaneSnapshot();
    const updatedCat = latestSnap.categories.find((c) => c.id === cat.id) ?? cat;
    const submittedVer = latestSnap.versions.find((v) => v.id === newDraft.id) ?? newDraft;
    return {
      category: updatedCat,
      version: submittedVer,
      sourceVersionLabel: source.versionLabel,
      previousActiveVersionLabel,
      mode: 'pending_approval',
    };
  }

  const published = await approveAndPublishVersion(pool, {
    versionId: newDraft.id,
    actor: params.actor,
  });
  return {
    category: published.category,
    version: published.version,
    sourceVersionLabel: source.versionLabel,
    previousActiveVersionLabel,
    mode: 'published',
  };
}

export async function deleteDraftVersion(
  pool: Pool | null,
  params: {
    versionId: string;
    reason: string;
    linkedRequestCount: number;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<{ deletedVersionId: string; categoryId: string; versionLabel: string }> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === params.versionId);
  if (!ver) {
    const err = new Error('Category version not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }
  if (ver.status !== 'draft') {
    const err = new Error(
      `Only draft versions can be deleted (current status: ${ver.status}). Published versions remain immutable for audit history.`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  const cat = snap.categories.find((c) => c.id === ver.categoryId);
  if (cat && cat.activeVersionId === ver.id) {
    const err = new Error('Cannot delete the active version of a category.') as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  if (params.linkedRequestCount > 0) {
    const err = new Error(
      `Cannot delete draft ${ver.versionLabel}: ${params.linkedRequestCount} request(s) reference this version.`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    const err = new Error('A clear audit reason (minimum 5 characters) is required to delete a draft.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  let deleteMode: 'hard' | 'soft_retired' = 'hard';
  const now = new Date().toISOString();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(`DELETE FROM public.nbi_category_fields WHERE category_version_id = $1`, [ver.id]);
      await client.query(`DELETE FROM public.nbi_category_rules WHERE category_version_id = $1`, [ver.id]);
      await client.query(`DELETE FROM public.nbi_category_gates WHERE category_version_id = $1`, [ver.id]);
      await client.query(`DELETE FROM public.nbi_category_approvals WHERE category_version_id = $1`, [ver.id]);
      await client.query(`DELETE FROM public.nbi_category_mappings WHERE category_version_id = $1`, [ver.id]);
      await client.query(`DELETE FROM public.nbi_category_versions WHERE id = $1 AND status = 'draft'`, [ver.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const msg = (err as Error)?.message ?? '';
      if (msg.includes('Hard delete is prohibited')) {
        // Fallback when DB trigger 0031 is active (0033 not yet applied): soft-retire with audit trail
        deleteMode = 'soft_retired';
        const fallbackClient = await pool.connect();
        try {
          await fallbackClient.query('BEGIN');
          await applySessionActorGucs(fallbackClient, params.actor);
          await fallbackClient.query(
            `UPDATE public.nbi_category_versions
                SET status = 'retired',
                    rejection_reason = $1,
                    retired_at = $2::timestamptz,
                    updated_at = $2::timestamptz
              WHERE id = $3 AND status = 'draft'`,
            [`[DELETED_DRAFT] ${cleanReason}`, now, ver.id]
          );
          await fallbackClient.query('COMMIT');
        } catch (fallbackErr) {
          await fallbackClient.query('ROLLBACK').catch(() => {});
          throw fallbackErr;
        } finally {
          fallbackClient.release();
        }
      } else {
        throw err;
      }
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to delete a draft version.');
  }

  if (deleteMode === 'hard') {
    snap.versions = snap.versions.filter((v) => v.id !== ver.id);
  } else {
    ver.status = 'retired';
    ver.rejectionReason = `[DELETED_DRAFT] ${cleanReason}`;
    ver.retiredAt = now;
    ver.updatedAt = now;
  }
  commitCache(snap);
  return { deletedVersionId: ver.id, categoryId: ver.categoryId, versionLabel: ver.versionLabel };
}

export async function deleteUnusedCustomCategory(
  pool: Pool | null,
  params: {
    categoryId: string;
    reason: string;
    linkedRequestCount: number;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<{ deletedCategoryId: string; code: string; name: string }> {
  const snap = getNbiControlPlaneSnapshot();
  const cat = snap.categories.find((c) => c.id === params.categoryId || c.code === params.categoryId);
  if (!cat) {
    const err = new Error('Category not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }
  if (cat.isSystem) {
    const err = new Error(
      'Built-in system categories cannot be deleted. Change status to Archived instead.'
    ) as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }
  const hasPublishedOrRetired = snap.versions.some(
    (v) =>
      v.categoryId === cat.id &&
      (v.status === 'published' ||
        (v.status === 'retired' && !(v.rejectionReason ?? '').startsWith('[DELETED_DRAFT]')))
  );
  if (cat.activeVersionId || hasPublishedOrRetired) {
    const err = new Error(
      `Only unpublished draft categories can be deleted. "${cat.name}" has a published version — change its status to Archived instead.`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  if (params.linkedRequestCount > 0) {
    const err = new Error(
      `Cannot delete "${cat.name}": ${params.linkedRequestCount} request(s) reference this category. Archive it instead to preserve retention history.`
    ) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    const err = new Error('A clear audit reason (minimum 5 characters) is required to delete a category.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const versionIds = snap.versions.filter((v) => v.categoryId === cat.id).map((v) => v.id);
  let deleteMode: 'hard' | 'soft_archived' = 'hard';
  const now = new Date().toISOString();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      for (const vid of versionIds) {
        await client.query(`DELETE FROM public.nbi_category_fields WHERE category_version_id = $1`, [vid]);
        await client.query(`DELETE FROM public.nbi_category_rules WHERE category_version_id = $1`, [vid]);
        await client.query(`DELETE FROM public.nbi_category_gates WHERE category_version_id = $1`, [vid]);
        await client.query(`DELETE FROM public.nbi_category_approvals WHERE category_version_id = $1`, [vid]);
        await client.query(`DELETE FROM public.nbi_category_mappings WHERE category_version_id = $1`, [vid]);
      }
      await client.query(`DELETE FROM public.nbi_category_permissions WHERE category_id = $1`, [cat.id]);
      await client.query(`UPDATE public.nbi_intake_categories SET active_version_id = NULL WHERE id = $1`, [cat.id]);
      await client.query(`DELETE FROM public.nbi_category_versions WHERE category_id = $1`, [cat.id]);
      await client.query(`DELETE FROM public.nbi_intake_categories WHERE id = $1 AND is_system = false`, [cat.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const msg = (err as Error)?.message ?? '';
      if (msg.includes('Hard delete is prohibited')) {
        // Fallback when DB trigger 0031 is active (0033 not yet applied): soft-archive category + retire its drafts
        deleteMode = 'soft_archived';
        const fallbackClient = await pool.connect();
        try {
          await fallbackClient.query('BEGIN');
          await applySessionActorGucs(fallbackClient, params.actor);
          await fallbackClient.query(
            `UPDATE public.nbi_category_versions
                SET status = 'retired',
                    rejection_reason = $1,
                    retired_at = $2::timestamptz,
                    updated_at = $2::timestamptz
              WHERE category_id = $3 AND status IN ('draft', 'pending_approval')`,
            [`[DELETED_DRAFT] ${cleanReason}`, now, cat.id]
          );
          await fallbackClient.query(
            `UPDATE public.nbi_intake_categories
                SET status = 'archived',
                    disabled_reason = $1,
                    status_changed_by = $2,
                    status_changed_at = $3::timestamptz,
                    updated_by = $2,
                    updated_at = $3::timestamptz
              WHERE id = $4 AND is_system = false`,
            [`[DELETED_UNUSED] ${cleanReason}`, params.actor.id, now, cat.id]
          );
          await fallbackClient.query('COMMIT');
        } catch (fallbackErr) {
          await fallbackClient.query('ROLLBACK').catch(() => {});
          throw fallbackErr;
        } finally {
          fallbackClient.release();
        }
      } else {
        throw err;
      }
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to delete a custom category.');
  }

  if (deleteMode === 'hard') {
    snap.versions = snap.versions.filter((v) => v.categoryId !== cat.id);
    snap.permissions = snap.permissions.filter((p) => p.categoryId !== cat.id);
    snap.categories = snap.categories.filter((c) => c.id !== cat.id);
  } else {
    for (const v of snap.versions) {
      if (v.categoryId === cat.id && (v.status === 'draft' || v.status === 'pending_approval')) {
        v.status = 'retired';
        v.rejectionReason = `[DELETED_DRAFT] ${cleanReason}`;
        v.retiredAt = now;
        v.updatedAt = now;
      }
    }
    cat.status = 'archived';
    cat.disabledReason = `[DELETED_UNUSED] ${cleanReason}`;
    cat.statusChangedBy = params.actor.id;
    cat.statusChangedAt = now;
    cat.updatedAt = now;
  }
  commitCache(snap);
  return { deletedCategoryId: cat.id, code: cat.code, name: cat.name };
}

export async function updateCategoryPermissions(
  pool: Pool | null,
  params: {
    categoryId: string;
    rows: Array<{
      role: Role;
      canInitiate: boolean;
      canView: boolean;
      canEditDraft: boolean;
      canSubmit: boolean;
      canApprove: boolean;
      canManageConfig: boolean;
    }>;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiCategoryPermission[]> {
  const snap = getNbiControlPlaneSnapshot();
  const cat = snap.categories.find((c) => c.id === params.categoryId || c.code === params.categoryId);
  if (!cat) throw new Error('Category not found.');
  const now = new Date().toISOString();

  const updatedRows: NbiCategoryPermission[] = params.rows.map((r) => ({
    id: `${cat.id}-perm-${r.role}`,
    categoryId: cat.id,
    role: r.role,
    canInitiate: Boolean(r.canInitiate),
    canView: Boolean(r.canView),
    canEditDraft: Boolean(r.canEditDraft),
    canSubmit: Boolean(r.canSubmit),
    canApprove: Boolean(r.canApprove),
    canManageConfig: Boolean(r.canManageConfig),
    updatedBy: params.actor.id,
    updatedAt: now,
  }));

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      for (const p of updatedRows) {
        await client.query(
          `INSERT INTO public.nbi_category_permissions (
             id, category_id, role, can_initiate, can_view, can_edit_draft,
             can_submit, can_approve, can_manage_config, updated_by, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)
           ON CONFLICT (category_id, role) DO UPDATE
             SET can_initiate = EXCLUDED.can_initiate,
                 can_view = EXCLUDED.can_view,
                 can_edit_draft = EXCLUDED.can_edit_draft,
                 can_submit = EXCLUDED.can_submit,
                 can_approve = EXCLUDED.can_approve,
                 can_manage_config = EXCLUDED.can_manage_config,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = EXCLUDED.updated_at`,
          [p.id, p.categoryId, p.role, p.canInitiate, p.canView, p.canEditDraft, p.canSubmit, p.canApprove, p.canManageConfig, params.actor.id, now]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to update category permissions.');
  }

  snap.permissions = snap.permissions
    .filter((p) => p.categoryId !== cat.id)
    .concat(updatedRows);
  commitCache(snap);
  return updatedRows;
}

export async function upsertMasterFieldDefinition(
  pool: Pool | null,
  params: {
    field: Omit<NbiFieldDefinition, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiFieldDefinition> {
  const snap = getNbiControlPlaneSnapshot();
  const cleanKey = params.field.fieldKey.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  if (!cleanKey) throw new Error('Valid fieldKey is required.');
  const now = new Date().toISOString();
  const existing = snap.fieldDefinitions.find((f) => f.fieldKey === cleanKey);

  const def: NbiFieldDefinition = {
    id: existing?.id ?? params.field.id ?? `fld-${cleanKey.replace(/_/g, '-')}`,
    fieldKey: cleanKey,
    labelEn: params.field.labelEn.trim(),
    labelAr: params.field.labelAr?.trim() || undefined,
    fieldType: params.field.fieldType,
    options: Array.isArray(params.field.options) ? params.field.options : [],
    validation: params.field.validation ?? {},
    placeholder: params.field.placeholder?.trim() || undefined,
    helpText: params.field.helpText?.trim() || undefined,
    isSensitivePii: Boolean(params.field.isSensitivePii),
    isArabicField: Boolean(params.field.isArabicField),
    sourceHint: params.field.sourceHint?.trim() || undefined,
    defaultThreeEColumn: params.field.defaultThreeEColumn?.trim() || undefined,
    isActive: params.field.isActive !== false,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, params.actor);
      await client.query(
        `INSERT INTO public.nbi_field_definitions (
           id, field_key, label_en, label_ar, field_type, options_jsonb, validation_jsonb,
           placeholder, help_text, is_sensitive_pii, is_arabic_field, source_hint,
           default_three_e_column, is_active, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
         ON CONFLICT (field_key) DO UPDATE
           SET label_en = EXCLUDED.label_en,
               label_ar = EXCLUDED.label_ar,
               field_type = EXCLUDED.field_type,
               options_jsonb = EXCLUDED.options_jsonb,
               validation_jsonb = EXCLUDED.validation_jsonb,
               placeholder = EXCLUDED.placeholder,
               help_text = EXCLUDED.help_text,
               is_sensitive_pii = EXCLUDED.is_sensitive_pii,
               is_arabic_field = EXCLUDED.is_arabic_field,
               source_hint = EXCLUDED.source_hint,
               default_three_e_column = EXCLUDED.default_three_e_column,
               is_active = EXCLUDED.is_active,
               updated_at = EXCLUDED.updated_at`,
        [
          def.id, def.fieldKey, def.labelEn, def.labelAr ?? null, def.fieldType,
          JSON.stringify(def.options), JSON.stringify(def.validation),
          def.placeholder ?? null, def.helpText ?? null,
          def.isSensitivePii, def.isArabicField, def.sourceHint ?? null,
          def.defaultThreeEColumn ?? null, def.isActive, def.createdAt, def.updatedAt,
        ]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to save field definitions.');
  }

  if (existing) {
    const idx = snap.fieldDefinitions.findIndex((f) => f.id === existing.id);
    snap.fieldDefinitions[idx] = def;
  } else {
    snap.fieldDefinitions.push(def);
  }
  commitCache(snap);
  return def;
}

export async function batchUpsertMasterFieldDefinitions(
  pool: Pool | null,
  params: {
    fields: Array<Omit<NbiFieldDefinition, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }>;
    actor: { id: string; name: string; role: Role; practice?: string };
  }
): Promise<NbiFieldDefinition[]> {
  const results: NbiFieldDefinition[] = [];
  for (const field of params.fields) {
    const saved = await upsertMasterFieldDefinition(pool, { field, actor: params.actor });
    results.push(saved);
  }
  return results;
}

export async function syncExternalSystemColumns(
  pool: Pool | null,
  actor: { id: string; name: string; role: Role; practice?: string }
): Promise<{ syncedCount: number; liveListingAvailable: boolean; columns: ExternalSystemColumn[] }> {
  if (pool && !getListingMeta().hasData) {
    try {
      await loadListingFromDb(pool);
    } catch {
      // Proceed with canonical + cached schema
    }
  }
  const liveListingAvailable = getListingMeta().hasData;
  const discovered = discoverExternalSystemColumns();
  const snap = getNbiControlPlaneSnapshot();

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await applySessionActorGucs(client, actor);
      for (const col of discovered) {
        await client.query(
          `INSERT INTO public.external_system_columns (
             id, system_name, object_name, column_name, data_type, is_mandatory,
             is_read_only, description, mapped_hint, sample_values_jsonb, last_synced_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz)
           ON CONFLICT (system_name, object_name, column_name) DO UPDATE
             SET data_type = EXCLUDED.data_type,
                 is_mandatory = EXCLUDED.is_mandatory,
                 is_read_only = EXCLUDED.is_read_only,
                 description = EXCLUDED.description,
                 mapped_hint = COALESCE(EXCLUDED.mapped_hint, public.external_system_columns.mapped_hint),
                 sample_values_jsonb = EXCLUDED.sample_values_jsonb,
                 last_synced_at = EXCLUDED.last_synced_at`,
          [
            col.id, col.systemName, col.objectName, col.columnName, col.dataType,
            col.isMandatory, col.isReadOnly, col.description, col.mappedHint ?? null,
            JSON.stringify(col.sampleValues), col.lastSyncedAt,
          ]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else if (isPostgresOnlyMode()) {
    throw new Error('PostgreSQL is required to sync external system columns.');
  }

  snap.externalColumns = discovered;
  commitCache(snap);
  return { syncedCount: discovered.length, liveListingAvailable, columns: discovered };
}

export function findUnmappedRequiredColumns(versionId: string): ExternalSystemColumn[] {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === versionId);
  if (!ver) return [];
  const mappedSet = new Set(
    ver.mappings
      .filter((m) => m.direction === 'outbound_write' || m.direction === 'bidirectional')
      .map((m) => `${m.systemName}:${m.objectName}:${m.columnName}`.toLowerCase())
  );
  const activeSystems = new Set<NbiExternalSystem>(ver.mappings.map((m) => m.systemName));
  return snap.externalColumns.filter(
    (c) =>
      String(c.systemName).toLowerCase().trim() !== 'imanage' &&
      c.isMandatory &&
      !c.isReadOnly &&
      activeSystems.has(c.systemName) &&
      !mappedSet.has(`${c.systemName}:${c.objectName}:${c.columnName}`.toLowerCase())
  );
}

/**
 * Helper used in G7 outbound payload generation (Phase D) to construct mapped
 * system payloads from a pinned category_version_id without hardcoded mappings.
 */
export function buildCategoryPayloadForRequest(
  versionId: string,
  systemName: NbiExternalSystem,
  values: Record<string, unknown>
): Record<string, Record<string, unknown>> {
  const snap = getNbiControlPlaneSnapshot();
  const ver = snap.versions.find((v) => v.id === versionId);
  if (!ver) return {};
  const payload: Record<string, Record<string, unknown>> = {};
  for (const m of ver.mappings) {
    if (m.systemName !== systemName) continue;
    if (m.direction !== 'outbound_write' && m.direction !== 'bidirectional') continue;
    const rawVal = values[m.fieldKey];
    if (rawVal === undefined) continue;
    if (!payload[m.objectName]) payload[m.objectName] = {};
    payload[m.objectName][m.columnName] = rawVal;
  }
  return payload;
}

export interface UnifiedG7IdempotencyKeys {
  elite3e: string;
  iManage: string;
  sharePoint: string;
  legacyElite3e: string[];
  legacyIManage: string[];
  legacySharePoint: string[];
}

/**
 * Single canonical G7 idempotency key contract shared across workflow transition
 * (`server.ts`) and `/api/integrations/g7-orchestrate/:requestId` (`phase567Routes.ts`),
 * with legacy fallback keys to guarantee pre-existing completed jobs never double-open.
 */
export function buildUnifiedG7IdempotencyKeys(requestId: string): UnifiedG7IdempotencyKeys {
  return {
    elite3e: `idem-g7-3e-${requestId}`,
    iManage: `idem-g7-im-${requestId}`,
    sharePoint: `idem-g7-sp-${requestId}`,
    legacyElite3e: [`idem-3e-open-${requestId}`, `idem-3e-${requestId}`],
    legacyIManage: [`idem-img-open-${requestId}`, `idem-im-${requestId}`],
    legacySharePoint: [`idem-sp-open-${requestId}`, `idem-sp-${requestId}`],
  };
}

export function findCompletedG7JobByKeys<T extends { idempotencyKey: string; status: string }>(
  jobs: T[],
  canonicalKey: string,
  legacyKeys: string[]
): T | undefined {
  const byCanonical = jobs.find((j) => j.idempotencyKey === canonicalKey && j.status === 'completed');
  if (byCanonical) return byCanonical;
  const legacySet = new Set(legacyKeys);
  return jobs.find((j) => legacySet.has(j.idempotencyKey) && j.status === 'completed');
}

export interface UnifiedG7OutboundPayloadsResult {
  versionId: string | null;
  versionLabel: string | null;
  workflowVersion: string | null;
  systems: Record<NbiExternalSystem, Record<string, Record<string, unknown>>>;
  mappedFieldCount: number;
  proposedFieldUpdates: Record<string, { currentValue: unknown; proposedValue: unknown; reason?: string }>;
}

/**
 * Builds outbound integration payloads for G7 using the request's pinned
 * `categoryVersionId` (never silently migrating in-flight requests to newer drafts).
 * Falls back to the published version for `requestType` only when a legacy request
 * predates Control Plane pinning.
 */
export function buildUnifiedG7OutboundPayloads(
  request: {
    id: string;
    referenceNumber: string;
    title: string;
    requestType: string;
    jurisdiction: string;
    office: string;
    practice: string;
    estimatedFeeAed?: number;
    responsiblePartnerName?: string;
    scopeSummary?: string;
    threeEClientNumber?: string;
    threeEMatterNumber?: string;
    imanageWorkspaceId?: string;
    nbiArchiveCode?: string;
    sharePointFolderPath?: string;
    categoryVersionId?: string;
    dynamicFields?: Record<string, unknown>;
    dynamicValues?: Record<string, unknown>;
    proposedFieldUpdates?: Record<string, { currentValue: unknown; proposedValue: unknown; reason?: string }>;
  },
  clientParty?: {
    nameEn?: string;
    nameAr?: string;
    clientType?: string;
    country?: string;
    nbiArchiveCode?: string;
  } | null
): UnifiedG7OutboundPayloadsResult {
  const snap = getNbiControlPlaneSnapshot();
  const resolvedVer =
    (request.categoryVersionId
      ? snap.versions.find((v) => v.id === request.categoryVersionId)
      : undefined) ?? getPublishedVersionForCategoryCode(request.requestType)?.version;

  const mergedValues: Record<string, unknown> = {
    request_id: request.id,
    reference_number: request.referenceNumber,
    matter_title: request.title,
    request_type: request.requestType,
    jurisdiction: request.jurisdiction,
    office: request.office,
    practice: request.practice,
    estimated_fee_aed: request.estimatedFeeAed ?? null,
    responsible_partner_name: request.responsiblePartnerName ?? null,
    scope_summary: request.scopeSummary ?? null,
    three_e_client_number: request.threeEClientNumber ?? null,
    three_e_matter_number: request.threeEMatterNumber ?? null,
    imanage_workspace_id: request.imanageWorkspaceId ?? null,
    nbi_arc_code: request.nbiArchiveCode ?? clientParty?.nbiArchiveCode ?? null,
    sharepoint_folder_path: request.sharePointFolderPath ?? null,
    client_name_en: clientParty?.nameEn ?? null,
    client_name_ar: clientParty?.nameAr ?? null,
    client_type: clientParty?.clientType ?? null,
    country: clientParty?.country ?? null,
    ...(request.dynamicFields ?? {}),
    ...(request.dynamicValues ?? {}),
  };

  const targetSystems: NbiExternalSystem[] = ['elite_3e', 'bridger', 'sharepoint', 'imanage', 'nexl'];
  const systems: Record<NbiExternalSystem, Record<string, Record<string, unknown>>> = {
    elite_3e: {},
    bridger: {},
    sharepoint: {},
    imanage: {},
    nexl: {},
  };

  let mappedFieldCount = 0;
  if (resolvedVer) {
    for (const sys of targetSystems) {
      const built = buildCategoryPayloadForRequest(resolvedVer.id, sys, mergedValues);
      systems[sys] = built;
      for (const cols of Object.values(built)) {
        mappedFieldCount += Object.keys(cols).length;
      }
    }
  }

  return {
    versionId: resolvedVer?.id ?? null,
    versionLabel: resolvedVer?.versionLabel ?? null,
    workflowVersion: resolvedVer?.workflowVersion ?? null,
    systems,
    mappedFieldCount,
    proposedFieldUpdates: request.proposedFieldUpdates ?? {},
  };
}

