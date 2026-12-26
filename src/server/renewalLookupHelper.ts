import type { ThreeESyncResponse } from '../../supabase/functions/integration-3e-sync/index.ts';
import { userHasRole } from '../lib/roles.ts';
import type {
  BreakGlassRequest,
  DocumentRenewalRequest,
  EthicalWall,
  IntakeRequest,
  KycDocReviewStatus,
  KycDocType,
  PartyRecord,
  UserPersona,
} from '../types/domain.ts';
import { isUserWalledOut } from './engine.ts';

export type DocumentExpiryStatus = 'expired' | 'expiring_soon' | 'valid' | 'no_expiry';

export interface ExpiryClassification {
  expiryStatus: DocumentExpiryStatus;
  daysUntilExpiry: number | null;
}

export function classifyDocumentExpiry(
  expiryDate?: string | null,
  soonThresholdDays = 30
): ExpiryClassification {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}/.test(expiryDate.trim())) {
    return { expiryStatus: 'no_expiry', daysUntilExpiry: null };
  }
  const isoDate = expiryDate.trim().slice(0, 10);
  const expMs = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(expMs)) {
    return { expiryStatus: 'no_expiry', daysUntilExpiry: null };
  }
  const now = new Date();
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.round((expMs - todayUtcMs) / 86_400_000);
  if (days < 0) return { expiryStatus: 'expired', daysUntilExpiry: days };
  if (days <= soonThresholdDays) return { expiryStatus: 'expiring_soon', daysUntilExpiry: days };
  return { expiryStatus: 'valid', daysUntilExpiry: days };
}

export interface ApplicableDocTemplate {
  docType: KycDocType;
  documentName: string;
  required: boolean;
  rationale: string;
}

export function getApplicableDocChecklistForPartyType(
  partyType: PartyRecord['partyType'] | undefined
): ApplicableDocTemplate[] {
  if (partyType === 'individual') {
    return [
      { docType: 'passport', documentName: 'Passport Copy (Valid ≥6 months)', required: true, rationale: 'Mandatory identity verification' },
      { docType: 'emirates_id', documentName: 'Emirates ID (Front & Back)', required: true, rationale: 'UAE resident identification' },
      { docType: 'visa', documentName: 'UAE Residence Visa', required: false, rationale: 'Required for expatriate residents' },
      { docType: 'sof_statement', documentName: 'Source of Funds / Wealth Statement', required: true, rationale: 'AML/CTF financial origin verification' },
    ];
  }
  if (partyType === 'government') {
    return [
      { docType: 'trade_license_cr', documentName: 'Establishing Decree / Government Charter', required: true, rationale: 'Legal existence & authority proof' },
      { docType: 'passport', documentName: 'Authorized Signatory Passport / ID', required: true, rationale: 'Signatory mandate verification' },
      { docType: 'other', documentName: 'Delegation of Authority / Board Resolution', required: true, rationale: 'Signing power confirmation' },
    ];
  }
  if (partyType === 'trust_foundation') {
    return [
      { docType: 'trade_license_cr', documentName: 'Trust Deed / Foundation Registration Certificate', required: true, rationale: 'Constitutional existence proof' },
      { docType: 'ubo_chart', documentName: 'Beneficiaries, Settlor, Protector & Trustee Chart', required: true, rationale: 'Layered ownership transparency' },
      { docType: 'passport', documentName: 'Trustee / Authorized Signatory Passport', required: true, rationale: 'Identity verification' },
      { docType: 'emirates_id', documentName: 'Trustee / Signatory Emirates ID', required: false, rationale: 'Required if UAE resident' },
      { docType: 'sof_statement', documentName: 'Source of Funds & Wealth Declaration', required: true, rationale: 'Enhanced due diligence (EDD)' },
    ];
  }
  // Default: company / legal entity
  return [
    { docType: 'trade_license_cr', documentName: 'Commercial Trade License / CR', required: true, rationale: 'Annual renewal required' },
    { docType: 'moa_aoa', documentName: 'Memorandum & Articles of Association (MOA/AOA)', required: true, rationale: 'Constitutional & signatory powers' },
    { docType: 'ubo_chart', documentName: 'UBO Structure Chart (≥25% Threshold)', required: true, rationale: 'Cabinet Resolution No. 134 of 2025' },
    { docType: 'passport', documentName: 'Authorized Signatory / UBO Passport', required: true, rationale: 'Identity & PEP/sanctions screening' },
    { docType: 'emirates_id', documentName: 'Authorized Signatory Emirates ID', required: false, rationale: 'Required if UAE resident' },
    { docType: 'visa', documentName: 'Authorized Signatory UAE Visa', required: false, rationale: 'Required for expatriate signatories' },
    { docType: 'sof_statement', documentName: 'Source of Funds / Wealth Statement', required: true, rationale: 'AML/CTF financial origin verification' },
  ];
}

export function resolvePartnerPersonaForTimekeeper(
  tkName: string | undefined,
  tkId: string | undefined,
  personas: UserPersona[],
  existingPartnerId?: string
): UserPersona | undefined {
  if (existingPartnerId) {
    const byId = personas.find((p) => p.id === existingPartnerId);
    if (byId) return byId;
  }
  const partners = personas.filter((p) => userHasRole(p, 'responsible_partner'));
  if (tkName) {
    const needle = tkName.trim().toLowerCase();
    const exact = partners.find((p) => p.name.toLowerCase() === needle);
    if (exact) return exact;
    const partial = partners.find(
      (p) =>
        p.name.toLowerCase().includes(needle) ||
        needle.includes(p.name.toLowerCase().split(' ')[0] ?? '')
    );
    if (partial) return partial;
  }
  if (tkId) {
    const byTk = partners.find((p) => p.id.toLowerCase() === tkId.toLowerCase());
    if (byTk) return byTk;
  }
  return partners[0];
}

export function collectWalledOutClientKeys(
  user: UserPersona,
  requests: IntakeRequest[],
  parties: PartyRecord[],
  ethicalWalls: EthicalWall[],
  breakGlassRequests: BreakGlassRequest[]
): {
  walledPartyIds: Set<string>;
  walledThreeEIds: Set<string>;
  walledNames: Set<string>;
} {
  const walledPartyIds = new Set<string>();
  const walledThreeEIds = new Set<string>();
  const walledNames = new Set<string>();
  for (const r of requests) {
    if (!isUserWalledOut(user, r, ethicalWalls, breakGlassRequests)) continue;
    if (r.threeEClientNumber) walledThreeEIds.add(r.threeEClientNumber.toLowerCase());
    for (const k of r.kycRecords) {
      if (k.clientName) walledNames.add(k.clientName.toLowerCase());
    }
    for (const link of r.parties) {
      walledPartyIds.add(link.partyId);
      const p = parties.find((x) => x.id === link.partyId);
      if (p?.threeEPartyId) walledThreeEIds.add(p.threeEPartyId.toLowerCase());
      if (p?.nameEn) walledNames.add(p.nameEn.toLowerCase());
    }
  }
  return { walledPartyIds, walledThreeEIds, walledNames };
}

export interface TrackedRenewalDocument {
  id: string;
  sourceKind: 'stored_doc' | 'checklist_missing';
  requestId?: string;
  referenceNumber?: string;
  clientName: string;
  threeEClientNumber?: string;
  nbiArchiveCode?: string;
  responsiblePartnerId?: string;
  responsiblePartnerName?: string;
  assignedEaId?: string;
  uploadedByEaId?: string;
  docId?: string;
  docType: KycDocType;
  documentName: string;
  fileName?: string;
  holderName?: string;
  documentNumber?: string;
  expiryDate?: string;
  daysUntilExpiry: number | null;
  expiryStatus: DocumentExpiryStatus | 'missing';
  reviewStatus?: KycDocReviewStatus;
  sharepointFolderPath?: string;
  sharepointUrl?: string;
  required?: boolean;
  rationale?: string;
  activeRenewalId?: string;
  activeRenewalStatus?: DocumentRenewalRequest['status'];
}

export function buildThreeEClientAggregate(
  catalog: ThreeESyncResponse | null | undefined,
  clientNumber: string
) {
  const key = clientNumber.trim().toLowerCase();
  const client = catalog?.clients?.find((c) => c.clientNumber.toLowerCase() === key);
  const matters = (catalog?.matters ?? []).filter((m) => m.clientNumber.toLowerCase() === key);
  const arRows = (catalog?.arBilling ?? []).filter((a) => a.clientNumber.toLowerCase() === key);
  const arSummary = arRows.reduce(
    (acc, a) => ({
      unbilledWipAed: acc.unbilledWipAed + (Number(a.unbilledWipAed) || 0),
      arBalanceAed: acc.arBalanceAed + (Number(a.arBalanceAed) || 0),
      overdueDays: Math.max(acc.overdueDays, Number(a.overdueDays) || 0),
      creditHold: acc.creditHold || Boolean(a.creditHold),
    }),
    {
      unbilledWipAed: 0,
      arBalanceAed: 0,
      overdueDays: 0,
      creditHold: client?.status === 'OnHold',
    }
  );
  const timekeeper = client?.responsibleTimekeeperId
    ? catalog?.timekeepers?.find(
        (t) => t.timekeeperId.toLowerCase() === client.responsibleTimekeeperId.toLowerCase()
      )
    : undefined;
  const party3E =
    catalog?.parties?.find((p) => p.threeEPartyId.toLowerCase() === key) ??
    (client
      ? catalog?.parties?.find((p) => p.nameEn.toLowerCase() === client.nameEn.toLowerCase())
      : undefined);

  return { client, matters, arSummary, timekeeper, party3E };
}

export type CalendarExpiryStatus =
  | 'expired'
  | 'this_month'
  | 'next_month'
  | 'valid'
  | 'no_expiry';

/**
 * Classifies a YYYY-MM-DD document expiry date against the current UTC calendar month
 * (Expired / This Month / Next Month / Valid / No expiry date).
 */
export function classifyCalendarExpiry(
  expiryDate?: string | null,
  refDate: Date = new Date()
): { status: CalendarExpiryStatus; daysUntilExpiry: number | null } {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}/.test(expiryDate.trim())) {
    return { status: 'no_expiry', daysUntilExpiry: null };
  }
  const iso = expiryDate.trim().slice(0, 10);
  const expMs = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(expMs)) return { status: 'no_expiry', daysUntilExpiry: null };

  const curYear = refDate.getUTCFullYear();
  const curMonth = refDate.getUTCMonth(); // 0..11
  const todayUtcMs = Date.UTC(curYear, curMonth, refDate.getUTCDate());
  const daysUntilExpiry = Math.round((expMs - todayUtcMs) / 86_400_000);

  if (expMs < todayUtcMs) {
    return { status: 'expired', daysUntilExpiry };
  }
  const expDate = new Date(expMs);
  const expYear = expDate.getUTCFullYear();
  const expMonth = expDate.getUTCMonth();

  if (expYear === curYear && expMonth === curMonth) {
    return { status: 'this_month', daysUntilExpiry };
  }
  const nextMonthYear = curMonth === 11 ? curYear + 1 : curYear;
  const nextMonthIdx = curMonth === 11 ? 0 : curMonth + 1;
  if (expYear === nextMonthYear && expMonth === nextMonthIdx) {
    return { status: 'next_month', daysUntilExpiry };
  }
  return { status: 'valid', daysUntilExpiry };
}

/**
 * Escapes a CSV cell and neutralizes spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function csvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}
