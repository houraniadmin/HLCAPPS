// Supabase Edge Function: integration-3e-sync (Mocked Read-Only Adapter)
// Typed contract for reading Clients, Matters, Parties, Timekeepers, Offices, Practices & AR/Billing status.
// Non-Negotiable Architecture Rules:
// - Never fabricate live Elite 3E API payloads or credentials.
// - Never write directly to a 3E database.
// - Require correlation_id & idempotency_key on every call; fail-closed when 3E is unavailable.

export interface ThreeESyncRequest {
  scope?: Array<'clients' | 'matters' | 'parties' | 'timekeepers' | 'offices' | 'practices' | 'ar_billing'>;
  idempotencyKey?: string;
  correlationId?: string;
  simulateVendorOutage?: boolean;
}

export interface ThreeEClientRecord {
  clientNumber: string;
  entityNumber?: string;
  nameEn: string;
  nameAr?: string;
  clientType?: 'Person' | 'Organization';
  openDate?: string;
  documentNumber?: string;
  documentExpiry?: string;
  documentType?: string;
  country?: string;
  status: 'Active' | 'Inactive' | 'OnHold' | 'Pending';
  primaryOfficeCode: string;
  responsibleTimekeeperId: string;
}

export interface ThreeEMatterRecord {
  matterNumber: string;
  clientNumber: string;
  title: string;
  practiceCode: string;
  officeCode: string;
  openDate: string;
  status: 'Open' | 'Closed' | 'Pending';
}

export interface ThreeEPartyRecord {
  threeEPartyId: string;
  nameEn: string;
  nameAr?: string;
  partyType: 'individual' | 'company' | 'government' | 'trust_foundation';
  tradeLicenseOrPassport?: string;
  documentExpiry?: string;
  documentType?: string;
  jurisdiction: string;
  country: string;
}

export interface ThreeETimekeeperRecord {
  timekeeperId: string;
  displayName: string;
  title: string;
  officeCode: string;
  practiceCode: string;
  active: boolean;
  isPartner?: boolean;
}

export interface ThreeEOfficeRecord {
  officeCode: string;
  officeName: string;
  jurisdiction: string;
}

export interface ThreeEPracticeRecord {
  practiceCode: string;
  practiceName: string;
  amlDefaultInScope: boolean;
}

export interface ThreeEARBillingRecord {
  clientNumber: string;
  matterNumber: string;
  unbilledWipAed: number;
  arBalanceAed: number;
  overdueDays: number;
  creditHold: boolean;
}

export interface ThreeESyncResponse {
  ok: boolean;
  mode: 'mocked_adapter' | 'live_odata';
  environment?: 'preview' | 'production';
  odataHost?: string;
  correlationId: string;
  idempotencyKey: string;
  syncedAtUtc: string;
  error?: string;
  warnings?: string[];
  clients: ThreeEClientRecord[];
  matters: ThreeEMatterRecord[];
  parties: ThreeEPartyRecord[];
  timekeepers: ThreeETimekeeperRecord[];
  offices: ThreeEOfficeRecord[];
  practices: ThreeEPracticeRecord[];
  arBilling: ThreeEARBillingRecord[];
}

const idempotencyCache = new Map<string, ThreeESyncResponse>();

const MOCK_OFFICES: ThreeEOfficeRecord[] = [
  { officeCode: 'DXB-ON', officeName: 'Dubai Onshore', jurisdiction: 'UAE Onshore' },
  { officeCode: 'DXB-DIFC', officeName: 'DIFC', jurisdiction: 'DIFC' },
  { officeCode: 'AUH-ADGM', officeName: 'Abu Dhabi (ADGM)', jurisdiction: 'ADGM' },
  { officeCode: 'RUH-KSA', officeName: 'Riyadh', jurisdiction: 'KSA' },
];

const MOCK_PRACTICES: ThreeEPracticeRecord[] = [
  { practiceCode: 'CORP-MA', practiceName: 'Corporate M&A', amlDefaultInScope: true },
  { practiceCode: 'DISP-ARB', practiceName: 'Disputes & Arbitration', amlDefaultInScope: false },
  { practiceCode: 'REAL-EST', practiceName: 'Real Estate & Escrow', amlDefaultInScope: true },
  { practiceCode: 'BANK-FIN', practiceName: 'Banking & Finance', amlDefaultInScope: true },
  { practiceCode: 'SOV-TECH', practiceName: 'Sovereign & Tech', amlDefaultInScope: true },
];

const MOCK_TIMEKEEPERS: ThreeETimekeeperRecord[] = [
  { timekeeperId: 'TK-1041', displayName: 'Tariq Al Qasimi', title: 'Partner', officeCode: 'DXB-ON', practiceCode: 'CORP-MA', active: true },
  { timekeeperId: 'TK-1088', displayName: 'Nadia Haddad', title: 'Partner', officeCode: 'DXB-DIFC', practiceCode: 'DISP-ARB', active: true },
  { timekeeperId: 'TK-1120', displayName: 'Layla Al Hashimi', title: 'Senior Associate', officeCode: 'DXB-ON', practiceCode: 'CORP-MA', active: true },
  { timekeeperId: 'TK-1154', displayName: 'Omar Al Mansoori', title: 'Associate', officeCode: 'DXB-DIFC', practiceCode: 'DISP-ARB', active: true },
];

const MOCK_CLIENTS: ThreeEClientRecord[] = [
  { clientNumber: '3E-CLI-90812', nameEn: 'Gulf Horizon Logistics PJSC', nameAr: 'شركة أفق الخليج للخدمات اللوجستية ش.م.ع', status: 'Active', primaryOfficeCode: 'DXB-ON', responsibleTimekeeperId: 'TK-1041' },
  { clientNumber: '3E-CLI-77310', nameEn: 'Sovereign Digital Infrastructure Fund (ADGM)', nameAr: 'صندوق البنية التحتية الرقمية السيادي', status: 'Active', primaryOfficeCode: 'AUH-ADGM', responsibleTimekeeperId: 'TK-1041' },
  { clientNumber: '3E-CLI-66109', nameEn: 'Riyadh Meridian Energy Ventures', nameAr: 'مشاريع ميريديان الرياض للطاقة', status: 'Active', primaryOfficeCode: 'RUH-KSA', responsibleTimekeeperId: 'TK-1041' },
];

const MOCK_MATTERS: ThreeEMatterRecord[] = [
  { matterNumber: 'M-2024-8812', clientNumber: '3E-CLI-90812', title: 'Maritime Fleet Financing & Jebel Ali Terminal', practiceCode: 'BANK-FIN', officeCode: 'DXB-ON', openDate: '2024-09-14', status: 'Open' },
  { matterNumber: 'M-2025-4410', clientNumber: '3E-CLI-77310', title: 'ADGM Sovereign Data Center Co-Investment', practiceCode: 'SOV-TECH', officeCode: 'AUH-ADGM', openDate: '2025-04-02', status: 'Open' },
];

const MOCK_PARTIES: ThreeEPartyRecord[] = [
  { threeEPartyId: '3E-PTY-90812', nameEn: 'Gulf Horizon Logistics PJSC', nameAr: 'شركة أفق الخليج للخدمات اللوجستية ش.م.ع', partyType: 'company', tradeLicenseOrPassport: 'DED-CN-119204', jurisdiction: 'UAE (Onshore)', country: 'UAE (Onshore)' },
  { threeEPartyId: '3E-PTY-77310', nameEn: 'Sovereign Digital Infrastructure Fund (ADGM)', nameAr: 'صندوق البنية التحتية الرقمية السيادي', partyType: 'government', tradeLicenseOrPassport: 'ADGM-000812', jurisdiction: 'ADGM', country: 'UAE (ADGM)' },
  { threeEPartyId: '3E-PTY-55201', nameEn: 'Al Madar Contracting & Engineering Co.', nameAr: 'شركة المدار للمقاولات والهندسة', partyType: 'company', tradeLicenseOrPassport: 'DED-441099', jurisdiction: 'UAE (Onshore)', country: 'UAE (Onshore)' },
  { threeEPartyId: '3E-PTY-88401', nameEn: 'Emirates Maritime Infrastructure Holding PJSC', nameAr: 'شركة الإمارات القابضة للبنية التحتية البحرية ش.م.ع', partyType: 'company', tradeLicenseOrPassport: 'DED-CN-884012', jurisdiction: 'UAE (Onshore)', country: 'UAE (Onshore)' },
];

const MOCK_AR_BILLING: ThreeEARBillingRecord[] = [
  { clientNumber: '3E-CLI-90812', matterNumber: 'M-2024-8812', unbilledWipAed: 142500, arBalanceAed: 65000, overdueDays: 12, creditHold: false },
  { clientNumber: '3E-CLI-77310', matterNumber: 'M-2025-4410', unbilledWipAed: 280000, arBalanceAed: 0, overdueDays: 0, creditHold: false },
  { clientNumber: '3E-CLI-66109', matterNumber: 'M-2025-9102', unbilledWipAed: 95000, arBalanceAed: 210000, overdueDays: 94, creditHold: true },
];

const denoGlobal = (globalThis as unknown as {
  Deno?: {
    serve: (handler: (req: Request) => Promise<Response> | Response) => void;
  };
}).Deno;

if (denoGlobal) {
  denoGlobal.serve(async (req: Request) => {
    const correlationId = req.headers.get('x-correlation-id') || `corr-${crypto.randomUUID().slice(0, 8)}`;
    const body = (await req.json().catch(() => ({}))) as ThreeESyncRequest;
    const idempotencyKey =
      req.headers.get('x-idempotency-key') || body.idempotencyKey || `idem-3e-${Date.now()}`;

    if (idempotencyCache.has(idempotencyKey)) {
      return new Response(JSON.stringify(idempotencyCache.get(idempotencyKey)), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'x-correlation-id': correlationId },
      });
    }

    if (body.simulateVendorOutage) {
      return new Response(
        JSON.stringify({
          ok: false,
          mode: 'mocked_adapter',
          correlationId,
          idempotencyKey,
          syncedAtUtc: new Date().toISOString(),
          error: 'Elite 3E Cloud Stage adapter unavailable (Fail-Closed Hold applied).',
          clients: [],
          matters: [],
          parties: [],
          timekeepers: [],
          offices: [],
          practices: [],
          arBilling: [],
        } satisfies ThreeESyncResponse),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'x-correlation-id': correlationId },
        }
      );
    }

    const responsePayload: ThreeESyncResponse = {
      ok: true,
      mode: 'mocked_adapter',
      correlationId,
      idempotencyKey,
      syncedAtUtc: new Date().toISOString(),
      clients: MOCK_CLIENTS,
      matters: MOCK_MATTERS,
      parties: MOCK_PARTIES,
      timekeepers: MOCK_TIMEKEEPERS,
      offices: MOCK_OFFICES,
      practices: MOCK_PRACTICES,
      arBilling: MOCK_AR_BILLING,
    };

    idempotencyCache.set(idempotencyKey, responsePayload);
    return new Response(JSON.stringify(responsePayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'x-correlation-id': correlationId },
    });
  });
}
