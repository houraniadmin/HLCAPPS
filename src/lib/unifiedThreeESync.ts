export type UnifiedThreeESyncStage = 'catalog' | 'linked_tables' | 'completed' | null;

export interface UnifiedThreeELinkedTables {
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
}

export interface UnifiedThreeESyncStatus {
  running: boolean;
  stage?: UnifiedThreeESyncStage;
  syncType?: 'full' | 'delta' | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  correlationId?: string | null;
  lastError?: string | null;
}

export interface UnifiedThreeEOverview {
  sourceOfTruth: string;
  threeEAvailable: boolean;
  previewReady: boolean;
  previewReason: string | null;
  syncStatus: UnifiedThreeESyncStatus;
  masterCatalog: {
    hasData: boolean;
    totalRecords: number;
    counts: {
      clients: number;
      matters: number;
      parties: number;
      timekeepers: number;
      offices: number;
      practices: number;
      arBilling: number;
    };
    lastFullSyncAt: string | null;
    lastDeltaSyncAt: string | null;
    syncedAtUtc: string | null;
  };
  listing: {
    hasData: boolean;
    clientsCount: number;
    personsCount: number;
    organizationsCount: number;
    lastFullSyncAt: string | null;
    lastDeltaSyncAt: string | null;
    lastProtocolUsed: string | null;
  };
  businessIntel: {
    hasData: boolean;
    lastSyncedAt: string | null;
    invoiceSource?: 'invmaster' | 'master_ar_billing' | 'none';
    mattersSource?: 'bi_sync' | 'master_catalog' | 'none';
    timecardEntityUsed: string | null;
    counts: {
      invoices: number;
      reversedExcluded: number;
      thirdPartyPayorFlags: number;
      matters: number;
      dormantMatters: number;
      payors: number;
      sites: number;
      addresses: number;
      receipts: number;
      timecards: number;
    };
  } | null;
  linkedPages: string[];
}

export const UNIFIED_3E_SOURCE_LABEL =
  'Single source: Parties & Ethical Walls → Elite 3E Read/Sync Adapter (Full / Delta Sync)';
