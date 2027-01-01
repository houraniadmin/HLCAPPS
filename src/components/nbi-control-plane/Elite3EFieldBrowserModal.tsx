import { useMemo, useState } from 'react';
import { CheckSquare, Database, Plus, RefreshCw, Search, Square, X } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  ExternalSystemColumn,
  NbiCategoryFieldConfig,
  NbiCategoryMapping,
  NbiFieldDefinition,
  NbiFieldType,
  NbiMappingDirection,
} from '../../types/nbiControlPlane';

interface Elite3EFieldBrowserModalProps {
  userId: string;
  versionId: string;
  externalColumns: ExternalSystemColumn[];
  existingFieldKeys: Set<string>;
  existingSections: string[];
  onClose: () => void;
  onExternalColumnsSynced: (cols: ExternalSystemColumn[]) => void;
  onFieldsAdded: (params: {
    newDefinitions: NbiFieldDefinition[];
    newCategoryFields: NbiCategoryFieldConfig[];
    newMappings: NbiCategoryMapping[];
  }) => void;
  onFeedback: (fb: { type: 'success' | 'error'; msg: string } | null) => void;
}

const SECTION_PRESETS = [
  'Client Identity',
  'Individual / KYC Details',
  'Organization / Entity Details',
  'Matter Scope & Engagement',
  'Addresses & Billing',
  'Financials & Trust',
  'Governance & Risk',
];

function humanizeColumnName(colName: string): string {
  return colName
    .replace(/_CCC$/i, '')
    .replace(/_ccc$/g, '')
    .replace(/\./g, ' ')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (ch) => ch.toUpperCase());
}

function suggestFieldKey(col: ExternalSystemColumn): string {
  const prefix =
    col.objectName === 'Entities'
      ? 'entity'
      : col.objectName === 'Persons'
        ? 'person'
        : col.objectName === 'Organizations'
        ? 'org'
        : col.objectName === 'Matters'
          ? 'matter'
          : col.objectName === 'Sites'
            ? 'site'
            : col.objectName === 'Financials'
              ? 'fin'
              : col.objectName === 'Timekeepers'
                ? 'tkpr'
                : col.objectName === 'Offices'
                  ? 'office'
                  : col.objectName === 'PracticeGroups'
                    ? 'practice'
                    : 'client';
  const cleanCol = col.columnName
    .replace(/_CCC$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
  if (col.mappedHint) return col.mappedHint.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  return cleanCol.startsWith(`${prefix}_`) ? cleanCol : `${prefix}_${cleanCol}`;
}

function suggestFieldType(col: ExternalSystemColumn): NbiFieldType {
  const dt = col.dataType.toLowerCase();
  const nm = col.columnName.toLowerCase();
  if (dt === 'date' || nm.includes('date') || nm.includes('expdt') || nm.includes('dob') || nm.includes('birth')) {
    return 'date';
  }
  if (dt === 'boolean' || nm.startsWith('is') || nm.includes('pep') || nm.includes('hold')) {
    return 'checkbox';
  }
  if (nm.includes('email')) return 'email';
  if (nm.includes('phone') || nm.includes('tel')) return 'phone';
  if (nm.includes('website') || nm.includes('url')) return 'url';
  if (nm.includes('balance') || nm.includes('wip') || nm.includes('ar') || nm.includes('value') || nm.includes('amount') || nm.includes('limit') || nm.includes('billed') || nm.includes('collected')) {
    return 'currency';
  }
  if (dt === 'number' || nm.includes('score') || nm.includes('index') || nm.includes('hours')) {
    return 'number';
  }
  if (nm.includes('narrative') || nm.includes('description')) return 'textarea';
  return 'text';
}

function looksSensitivePii(col: ExternalSystemColumn): boolean {
  const nm = col.columnName.toLowerCase();
  return (
    nm.includes('ssnumber') ||
    nm.includes('passport') ||
    nm.includes('emirates') ||
    nm.includes('taxid') ||
    nm.includes('trn') ||
    nm.includes('birthdate') ||
    nm.includes('dob') ||
    nm.includes('pep')
  );
}

export function Elite3EFieldBrowserModal({
  userId,
  versionId,
  externalColumns,
  existingFieldKeys,
  existingSections,
  onClose,
  onExternalColumnsSynced,
  onFieldsAdded,
  onFeedback,
}: Elite3EFieldBrowserModalProps) {
  const [search, setSearch] = useState('');
  const [objectFilter, setObjectFilter] = useState<string>('ALL');
  const [liveOnly, setLiveOnly] = useState(false);
  const [hideAdded, setHideAdded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [targetSection, setTargetSection] = useState(existingSections[0] || 'Client Identity');
  const [bindingMode, setBindingMode] = useState<'readonly_prefill' | 'bidirectional' | 'outbound_write'>('readonly_prefill');
  const [markMandatory, setMarkMandatory] = useState(false);
  const [allowProposeUpdate, setAllowProposeUpdate] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);

  const threeECols = useMemo(
    () => externalColumns.filter((c) => c.systemName === 'elite_3e'),
    [externalColumns]
  );

  const objectNames = useMemo(() => {
    const set = new Set<string>();
    for (const c of threeECols) set.add(c.objectName);
    return Array.from(set).sort();
  }, [threeECols]);

  const filteredCols = useMemo(() => {
    const q = search.trim().toLowerCase();
    return threeECols.filter((c) => {
      if (c.columnName.toLowerCase().includes('arabic')) return false;
      if (objectFilter !== 'ALL' && c.objectName !== objectFilter) return false;
      const isLive = c.description.toLowerCase().startsWith('live synced');
      if (liveOnly && !isLive) return false;
      const key = suggestFieldKey(c);
      if (hideAdded && existingFieldKeys.has(key)) return false;
      if (!q) return true;
      return (
        c.columnName.toLowerCase().includes(q) ||
        c.objectName.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        key.includes(q)
      );
    });
  }, [threeECols, objectFilter, liveOnly, hideAdded, existingFieldKeys, search]);

  const sectionOptions = useMemo(
    () => Array.from(new Set([...existingSections, ...SECTION_PRESETS])).filter(Boolean),
    [existingSections]
  );

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSyncLive() {
    setSyncing(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        syncedCount: number;
        liveListingAvailable?: boolean;
        columns: ExternalSystemColumn[];
      }>('/api/nbi-control-plane/external-columns/sync', userId, { method: 'POST' });
      onExternalColumnsSynced(res.columns);
      onFeedback({
        type: 'success',
        msg: res.liveListingAvailable
          ? `Synced ${res.syncedCount} columns including live Elite 3E preview tables.`
          : `Synced ${res.syncedCount} standard Elite 3E & connector schema columns (live 3E listing cache is currently empty).`,
      });
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSyncing(false);
    }
  }

  async function handleAddSelected() {
    const picked = threeECols.filter((c) => selectedIds.has(c.id));
    if (picked.length === 0) return;

    setAdding(true);
    try {
      const payloadFields = picked.map((col) => {
        const key = suggestFieldKey(col);
        const isArabic = col.columnName.toLowerCase().includes('arabic');
        return {
          fieldKey: key,
          labelEn: humanizeColumnName(col.columnName),
          fieldType: suggestFieldType(col),
          isSensitivePii: looksSensitivePii(col),
          isArabicField: isArabic,
          sourceHint: `Elite 3E ${col.objectName}.${col.columnName}`,
          defaultThreeEColumn: `${col.objectName}.${col.columnName}`,
          helpText: col.description.replace(/^Live synced ·\s*/i, ''),
        };
      });

      const res = await apiRequest<{ ok: boolean; fields: NbiFieldDefinition[] }>(
        '/api/nbi-control-plane/fields/batch',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({ fields: payloadFields }),
        }
      );

      const savedByKey = new Map(res.fields.map((f) => [f.fieldKey, f]));
      const sectionTitle = targetSection.trim() || 'Client Identity';
      const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'general';
      const nowToken = Date.now().toString(36);

      const newCategoryFields: NbiCategoryFieldConfig[] = [];
      const newMappings: NbiCategoryMapping[] = [];
      const direction: NbiMappingDirection =
        bindingMode === 'readonly_prefill'
          ? 'inbound_prefill'
          : bindingMode === 'bidirectional'
            ? 'bidirectional'
            : 'outbound_write';

      picked.forEach((col, idx) => {
        const key = suggestFieldKey(col);
        const def = savedByKey.get(key);
        if (!def) return;
        if (!existingFieldKeys.has(key)) {
          newCategoryFields.push({
            id: `cf-3e-${nowToken}-${idx}`,
            categoryVersionId: versionId,
            fieldId: def.id,
            fieldKey: key,
            sectionKey,
            sectionTitle,
            displayOrder: 500 + idx * 10,
            isVisible: true,
            isMandatory: markMandatory && bindingMode !== 'readonly_prefill',
            isReadonlySynced: bindingMode === 'readonly_prefill',
            allowProposeUpdate: bindingMode === 'readonly_prefill' && allowProposeUpdate,
          });
        }
        newMappings.push({
          id: `cm-3e-${nowToken}-${idx}`,
          categoryVersionId: versionId,
          fieldKey: key,
          systemName: 'elite_3e',
          objectName: col.objectName,
          columnName: col.columnName,
          direction,
          isLocked3eSync: bindingMode === 'readonly_prefill',
          allowProposeUpdate: bindingMode === 'readonly_prefill' && allowProposeUpdate,
          isRequiredByTarget: col.isMandatory,
        });
      });

      onFieldsAdded({
        newDefinitions: res.fields,
        newCategoryFields,
        newMappings,
      });
      onFeedback({
        type: 'success',
        msg: `Added ${newCategoryFields.length} Elite 3E field(s) to "${sectionTitle}" and wired ${newMappings.length} column mapping(s). Remember to click Save Draft.`,
      });
      onClose();
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Elite 3E Field Catalog</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select fields across Entities, Clients, Matters, Persons, Organizations, Sites, Financials, Timekeepers, Offices, and Practice Groups to add and auto-map into your draft.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncLive()}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Sync Live 3E Columns'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              aria-label="Close Elite 3E field browser"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search 3E field name, description, or object..."
                className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 px-2 py-1">
              <input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
              <span>Live synced only</span>
            </label>
            <label className="inline-flex items-center gap-1.5 px-2 py-1">
              <input type="checkbox" checked={hideAdded} onChange={(e) => setHideAdded(e.target.checked)} />
              <span>Hide already added</span>
            </label>
            <span className="text-[11px] font-mono text-slate-500 ml-auto">
              {filteredCols.length} / {threeECols.length} fields
            </span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setObjectFilter('ALL')}
              className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap ${
                objectFilter === 'ALL'
                  ? 'bg-[#1E3A5F] text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              All ({threeECols.length})
            </button>
            {objectNames.map((obj) => {
              const cnt = threeECols.filter((c) => c.objectName === obj).length;
              return (
                <button
                  key={obj}
                  type="button"
                  onClick={() => setObjectFilter(obj)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap ${
                    objectFilter === obj
                      ? 'bg-[#1E3A5F] text-white'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {obj} ({cnt})
                </button>
              );
            })}
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950 sticky top-0 z-10 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="py-2 px-4 w-10">Sel</th>
                <th className="py-2 px-3 font-medium">3E Object &amp; Column</th>
                <th className="py-2 px-3 font-medium">Suggested Key</th>
                <th className="py-2 px-3 font-medium">Type</th>
                <th className="py-2 px-3 font-medium">Source &amp; Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredCols.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500">
                    No Elite 3E fields match your current search or filter.
                  </td>
                </tr>
              ) : (
                filteredCols.map((col) => {
                  const key = suggestFieldKey(col);
                  const alreadyInDraft = existingFieldKeys.has(key);
                  const checked = selectedIds.has(col.id);
                  const isLive = col.description.toLowerCase().startsWith('live synced');
                  return (
                    <tr
                      key={col.id}
                      onClick={() => toggleOne(col.id)}
                      className={`cursor-pointer transition-colors ${
                        checked
                          ? 'bg-sky-50/70 dark:bg-sky-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2 px-4">
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400" />
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          <span className="text-slate-500">{col.objectName}.</span>
                          {col.columnName}
                        </div>
                        <div className="flex flex-wrap gap-2 mt-0.5 text-[10px]">
                          {col.isMandatory && <span className="text-amber-700 dark:text-amber-400">Required in 3E</span>}
                          {col.isReadOnly && <span className="text-slate-500">Read-only</span>}
                          {alreadyInDraft && <span className="text-emerald-700 dark:text-emerald-400 font-medium">Already in draft</span>}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {key}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500">
                        {col.dataType}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex items-start gap-2">
                          <span
                            className={`text-[10px] font-medium shrink-0 mt-0.5 ${
                              isLive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
                            }`}
                          >
                            {isLive ? 'Live' : '3E Std'}
                          </span>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            {col.description.replace(/^Live synced ·\s*/i, '')}
                            {col.sampleValues.length > 0 && (
                              <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate max-w-xs">
                                Samples: {col.sampleValues.join(' | ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Bottom Config & Commit Bar */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 space-y-2.5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">Target Form Section</span>
              <input
                list="nbi-3e-section-presets"
                value={targetSection}
                onChange={(e) => setTargetSection(e.target.value)}
                placeholder="Section title..."
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              />
              <datalist id="nbi-3e-section-presets">
                {sectionOptions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">3E Data Binding Mode</span>
              <select
                value={bindingMode}
                onChange={(e) =>
                  setBindingMode(e.target.value as 'readonly_prefill' | 'bidirectional' | 'outbound_write')
                }
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md"
              >
                <option value="readonly_prefill">3E Synced (Read-Only Prefill)</option>
                <option value="bidirectional">Editable Prefill &amp; Write-Back</option>
                <option value="outbound_write">Outbound Write on Matter Open (G7)</option>
              </select>
            </label>

            <div className="flex flex-wrap items-end gap-4 pb-1.5">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={markMandatory}
                  disabled={bindingMode === 'readonly_prefill'}
                  onChange={(e) => setMarkMandatory(e.target.checked)}
                />
                <span>Mandatory</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowProposeUpdate}
                  disabled={bindingMode !== 'readonly_prefill'}
                  onChange={(e) => setAllowProposeUpdate(e.target.checked)}
                />
                <span>Allow Propose Update</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-slate-500">
              {selectedIds.size} Elite 3E field(s) selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-white dark:hover:bg-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0 || adding}
                onClick={() => void handleAddSelected()}
                className="px-4 py-1.5 bg-[#1E3A5F] text-white font-medium rounded-md hover:bg-[#162b47] disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{adding ? 'Adding...' : `Add ${selectedIds.size} Field(s) to Draft`}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
