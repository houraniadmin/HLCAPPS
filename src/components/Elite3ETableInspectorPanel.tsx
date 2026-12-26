import {
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, fetchApiBlob, formatGstDateTime } from '../lib/api';

type InspectorTableName = 'clients' | 'persons' | 'organizations';

interface InspectedColumnMeta {
  columnName: string;
  dataType: 'date' | 'number' | 'boolean' | 'object' | 'string' | 'empty';
  populatedCount: number;
  totalRows: number;
  sampleValues: string[];
  mappedTo: string | null;
  looksLikeExpiryOrDate: boolean;
}

interface Elite3EListingMeta {
  hasData: boolean;
  lastFullSyncAt: string | null;
  lastDeltaSyncAt: string | null;
  lastProtocolUsed: 'rest' | 'odata' | null;
  clientsCount: number;
  personsCount: number;
  organizationsCount: number;
  clientsWatermark: string | null;
  personsWatermark: string | null;
  organizationsWatermark: string | null;
}

interface InspectorResponse {
  table: InspectorTableName;
  totalRows: number;
  filteredRows: number;
  page: number;
  pageSize: number;
  columns: InspectedColumnMeta[];
  allColumnNames: string[];
  rows: Record<string, unknown>[];
  meta: Elite3EListingMeta;
}

interface Elite3ETableInspectorPanelProps {
  activeUserId: string;
}

const TABLE_LABELS: Record<
  InspectorTableName,
  { label: string; endpoint: string; pagedBy: string; range: string }
> = {
  clients: {
    label: 'Clients',
    endpoint: '/client',
    pagedBy: 'ClientIndex',
    range: '300',
  },
  persons: {
    label: 'Persons',
    endpoint: '/entity/person',
    pagedBy: 'EntIndex',
    range: '5,000',
  },
  organizations: {
    label: 'Organizations',
    endpoint: '/entity/organization',
    pagedBy: 'EntIndex',
    range: '500',
  },
};

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'object') {
    const s = JSON.stringify(val);
    return s.length > 64 ? `${s.slice(0, 64)}…` : s;
  }
  const s = String(val);
  return s.length > 64 ? `${s.slice(0, 64)}…` : s;
}

export function Elite3ETableInspectorPanel({
  activeUserId,
}: Elite3ETableInspectorPanelProps) {
  const [table, setTable] = useState<InspectorTableName>('persons');
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);
  const [onlyCandidates, setOnlyCandidates] = useState(false);

  const [payload, setPayload] = useState<InspectorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncingMode, setSyncingMode] = useState<'full' | 'delta' | null>(null);
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<Record<string, unknown> | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        table,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (appliedQuery.trim()) qs.set('q', appliedQuery.trim());
      const res = await apiRequest<InspectorResponse>(
        `/api/admin/elite3e/table-inspector?${qs.toString()}`,
        activeUserId
      );
      setPayload(res);
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, [activeUserId, table, page, pageSize, appliedQuery]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSync = async (mode: 'full' | 'delta') => {
    setSyncingMode(mode);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        mode: string;
        protocolUsed: string | null;
        dbSaved: boolean;
        counts: {
          clients: number;
          persons: number;
          organizations: number;
          skippedClients: number;
          skippedPersons: number;
          skippedOrganizations: number;
          deletedClients: number;
          deletedEntities: number;
        };
        warnings?: string[];
      }>('/api/admin/elite3e/listing-sync', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      const warnSuffix =
        res.warnings && res.warnings.length > 0 ? ` Warnings: ${res.warnings.join(' | ')}` : '';
      setFeedback({
        type: 'success',
        msg: `${mode === 'full' ? 'Full re-check' : 'Delta refresh'} (${(res.protocolUsed ?? 'odata').toUpperCase()}) completed: ${res.counts.clients.toLocaleString()} client(s), ${res.counts.persons.toLocaleString()} person(s), ${res.counts.organizations.toLocaleString()} organization(s). Saved to local store${res.dbSaved ? ' and PostgreSQL' : ''}.${warnSuffix}`,
      });
      setPage(1);
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSyncingMode(null);
    }
  };

  const handleExportColumnsCsv = async () => {
    setExporting(true);
    setFeedback(null);
    try {
      const { blob } = await fetchApiBlob(
        `/api/admin/elite3e/table-inspector/export-schema?table=${encodeURIComponent(table)}`,
        activeUserId
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `elite3e-${table}-columns-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        msg: `Exported ${table} column schema CSV and logged the action in the audit trail.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setExporting(false);
    }
  };

  const meta = payload?.meta;
  const columns = (payload?.columns ?? []).filter((c) =>
    onlyCandidates ? c.looksLikeExpiryOrDate || Boolean(c.mappedTo) : true
  );
  const rows = payload?.rows ?? [];
  const totalPages = Math.max(1, Math.ceil((payload?.filteredRows ?? 0) / pageSize));
  const tableInfo = TABLE_LABELS[table];

  // Show mapped columns first, then remaining columns in raw record table (cap at 14 columns inline; full JSON on click)
  const visibleRecordColumns = (payload?.columns ?? []).slice(0, 14).map((c) => c.columnName);

  return (
    <div className="space-y-5">
      {/* Header & IT-Only Banner */}
      <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Database className="w-4 h-4 text-stone-700 dark:text-slate-300" />
              <h2 className="text-sm font-semibold text-stone-900 dark:text-slate-100">
                Elite 3E Table Columns &amp; Records Inspector
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                <Lock className="w-3 h-3" />
                IT Admin Only
              </span>
            </div>
            <p className="text-xs text-stone-500 dark:text-slate-400">
              Inspect every column, data type, populated count, and record stored from Elite 3E bounded index-range reads to confirm exact field mappings for Expiring Documents. All views and exports are audit-logged.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingMode !== null}
              onClick={() => void handleSync('delta')}
              className="px-3 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-stone-800 dark:text-slate-200 hover:bg-stone-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {syncingMode === 'delta' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Delta Refresh (TimeStamp)
            </button>
            <button
              type="button"
              disabled={syncingMode !== null}
              onClick={() => void handleSync('full')}
              className="px-3 py-1.5 rounded bg-stone-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {syncingMode === 'full' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Database className="w-3.5 h-3.5" />
              )}
              Full Re-check Sync
            </button>
            <button
              type="button"
              disabled={exporting || !payload || payload.columns.length === 0}
              onClick={() => void handleExportColumnsCsv()}
              className="px-3 py-1.5 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-stone-800 dark:text-slate-200 hover:bg-stone-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {exporting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Export Columns CSV
            </button>
          </div>
        </div>

        {/* Table Switcher & Sync Spec Strip */}
        <div className="pt-2 border-t border-stone-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-md border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-slate-950 p-0.5">
            {(['clients', 'persons', 'organizations'] as const).map((t) => {
              const count =
                t === 'clients'
                  ? meta?.clientsCount ?? 0
                  : t === 'persons'
                    ? meta?.personsCount ?? 0
                    : meta?.organizationsCount ?? 0;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTable(t);
                    setPage(1);
                    setSelectedRecord(null);
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    table === t
                      ? 'bg-white dark:bg-slate-900 text-stone-900 dark:text-slate-100 shadow-sm border border-stone-200 dark:border-slate-700'
                      : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-slate-100'
                  }`}
                >
                  {TABLE_LABELS[t].label} ({count.toLocaleString()})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-stone-500 dark:text-slate-400 font-mono">
            <span>
              Endpoint: <strong className="text-stone-800 dark:text-slate-200">{tableInfo.endpoint}</strong>
            </span>
            <span>
              Paged by: <strong className="text-stone-800 dark:text-slate-200">{tableInfo.pagedBy}</strong> (range {tableInfo.range})
            </span>
            {meta?.lastFullSyncAt && (
              <span>Last Full: {formatGstDateTime(meta.lastFullSyncAt)}</span>
            )}
            {meta?.lastDeltaSyncAt && (
              <span>Last Delta: {formatGstDateTime(meta.lastDeltaSyncAt)}</span>
            )}
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded border text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Column Inventory Table */}
      <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Table2 className="w-4 h-4 text-stone-600 dark:text-slate-400" />
            <h3 className="text-xs font-semibold text-stone-900 dark:text-slate-100">
              Discovered Columns — {tableInfo.label} ({payload?.columns.length ?? 0} total)
            </h3>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-stone-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyCandidates}
              onChange={(e) => setOnlyCandidates(e.target.checked)}
            />
            Show only mapped fields, dates, expiry &amp; custom (<span className="font-mono">_ccc</span>) columns
          </label>
        </div>

        {loading && !payload ? (
          <div className="p-10 flex items-center justify-center gap-2 text-xs text-stone-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading column schema…
          </div>
        ) : columns.length === 0 ? (
          <div className="p-10 text-center text-xs text-stone-500 dark:text-slate-400 space-y-2">
            <div>
              No synced records found yet in <span className="font-mono">{tableInfo.label}</span>.
            </div>
            <div>
              Run <strong>Full Re-check Sync</strong> above once Elite 3E Preview credentials are active to populate{' '}
              <span className="font-mono">elite3e_listing_clients</span> and{' '}
              <span className="font-mono">elite3e_listing_entities</span> and inspect all returned columns.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[420px]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#FAF9F7] dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800 text-left text-[11px] font-medium text-stone-600 dark:text-slate-400">
                <tr>
                  <th className="py-2 px-4">3E Column Name</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">Populated</th>
                  <th className="py-2 px-3">Mapped Local Field</th>
                  <th className="py-2 px-4">Sample Values</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200 dark:divide-slate-800">
                {columns.map((col) => (
                  <tr
                    key={col.columnName}
                    className={
                      col.looksLikeExpiryOrDate
                        ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/70'
                        : 'hover:bg-stone-50/70 dark:hover:bg-slate-800/40'
                    }
                  >
                    <td className="py-2 px-4 font-mono text-[11px] font-semibold text-stone-900 dark:text-slate-100 whitespace-nowrap">
                      {col.columnName}
                      {col.looksLikeExpiryOrDate && (
                        <span className="ml-2 px-1.5 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-[9px] font-sans font-semibold text-amber-800 dark:text-amber-300">
                          Date / UDF
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-stone-600 dark:text-slate-400">
                      {col.dataType}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] tabular-nums text-stone-700 dark:text-slate-300 whitespace-nowrap">
                      {col.populatedCount.toLocaleString()} / {col.totalRows.toLocaleString()}
                    </td>
                    <td className="py-2 px-3 text-[11px]">
                      {col.mappedTo ? (
                        <span className="px-1.5 py-0.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 font-mono text-emerald-800 dark:text-emerald-300">
                          {col.mappedTo}
                        </span>
                      ) : (
                        <span className="text-stone-400">Unmapped</span>
                      )}
                    </td>
                    <td className="py-2 px-4 font-mono text-[11px] text-stone-600 dark:text-slate-300 max-w-md truncate">
                      {col.sampleValues.length > 0 ? col.sampleValues.join(' · ') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Raw Records Table */}
      <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-stone-900 dark:text-slate-100">
            Stored Records — {tableInfo.label} ({(payload?.filteredRows ?? 0).toLocaleString()} matching)
            <span className="ml-2 font-normal text-stone-500">
              Click any row to inspect the full JSON payload.
            </span>
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setAppliedQuery(queryInput);
            }}
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Search any column value…"
                className="pl-8 pr-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-56"
              />
            </div>
            <button
              type="submit"
              className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-stone-50"
            >
              Search
            </button>
            {appliedQuery && (
              <button
                type="button"
                onClick={() => {
                  setQueryInput('');
                  setAppliedQuery('');
                  setPage(1);
                }}
                className="px-2 py-1 text-xs text-stone-500 hover:text-stone-900"
              >
                Clear
              </button>
            )}
          </form>
        </div>

        {rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-stone-400">
            No records to display.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#FAF9F7] dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800 text-left text-[11px] font-medium text-stone-600 dark:text-slate-400">
                    {visibleRecordColumns.map((colName) => (
                      <th key={colName} className="py-2 px-3 whitespace-nowrap font-mono">
                        {colName}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 dark:divide-slate-800">
                  {rows.map((row, idx) => (
                    <tr
                      key={idx}
                      onClick={() => setSelectedRecord(row)}
                      className="cursor-pointer hover:bg-stone-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      {visibleRecordColumns.map((colName) => (
                        <td
                          key={colName}
                          className="py-2 px-3 font-mono text-[11px] text-stone-700 dark:text-slate-300 whitespace-nowrap max-w-[240px] truncate"
                          title={typeof row[colName] === 'object' ? JSON.stringify(row[colName]) : String(row[colName] ?? '')}
                        >
                          {formatCellValue(row[colName])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-2.5 border-t border-stone-200 dark:border-slate-800 bg-[#FAF9F7] dark:bg-slate-950 flex items-center justify-between text-xs text-stone-600 dark:text-slate-400">
              <span className="tabular-nums">
                Showing {((page - 1) * pageSize + 1).toLocaleString()}–
                {Math.min(page * pageSize, payload?.filteredRows ?? 0).toLocaleString()} of{' '}
                {(payload?.filteredRows ?? 0).toLocaleString()}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </button>
                <span className="px-2 tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 rounded border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Full Record JSON Drawer / Modal */}
      {selectedRecord && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setSelectedRecord(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[82vh] bg-white dark:bg-slate-900 rounded-lg border border-stone-200 dark:border-slate-800 shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-stone-200 dark:border-slate-800 flex items-center justify-between">
              <div className="text-xs font-semibold text-stone-900 dark:text-slate-100">
                Full Raw Record ({Object.keys(selectedRecord).length} columns) — {tableInfo.label}
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="p-1 rounded border border-stone-300 dark:border-slate-700 hover:bg-stone-50"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              <pre className="text-[11px] font-mono text-stone-800 dark:text-slate-200 whitespace-pre-wrap break-all">
                {JSON.stringify(selectedRecord, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
