import { useMemo, useState } from 'react';
import { ArrowRight, Copy, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { apiRequest, formatGstDateTime } from '../../lib/api';
import type { NbiCategoryStatus } from '../../types/nbiControlPlane';
import { formatCategoryStatusLabel, type CategorySummaryItem } from './types';

interface CategoryRegistryDashboardProps {
  userId: string;
  categories: CategorySummaryItem[];
  canManage: boolean;
  loading: boolean;
  makerCheckerRequired?: boolean;
  onRefresh: () => void;
  onOpenCategory: (categoryId: string) => void;
  onFeedback: (fb: { type: 'success' | 'error'; msg: string } | null) => void;
}

export function CategoryRegistryDashboard({
  userId,
  categories,
  canManage,
  loading,
  makerCheckerRequired = false,
  onRefresh,
  onOpenCategory,
  onFeedback,
}: CategoryRegistryDashboardProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | NbiCategoryStatus>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [cloneFromId, setCloneFromId] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [busy, setBusy] = useState(false);

  const [statusTarget, setStatusTarget] = useState<{
    category: CategorySummaryItem;
    nextStatus: NbiCategoryStatus;
  } | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<CategorySummaryItem | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return categories.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
  }, [categories, search, statusFilter]);

  const counts = useMemo(() => {
    let active = 0;
    let disabled = 0;
    let archived = 0;
    let inFlight = 0;
    let unmapped = 0;
    for (const c of categories) {
      if (c.status === 'active') active += 1;
      else if (c.status === 'disabled_new_only') disabled += 1;
      else archived += 1;
      inFlight += c.inFlightCount;
      unmapped += c.unmappedRequiredCount;
    }
    return { total: categories.length, active, disabled, archived, inFlight, unmapped };
  }, [categories]);

  function openCloneModal(cat: CategorySummaryItem) {
    setCloneFromId(cat.id);
    setNewCode(`${cat.code}_copy`);
    setNewName(`${cat.name} (Copy)`);
    setNewDesc(cat.description);
    setShowCreateModal(true);
  }

  async function handleCreateCategory() {
    if (!newCode.trim() || newName.trim().length < 3) {
      onFeedback({ type: 'error', msg: 'Enter a unique category code and name (minimum 3 characters).' });
      return;
    }
    setBusy(true);
    onFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; category: { id: string; name: string } }>(
        '/api/nbi-control-plane/categories',
        userId,
        {
          method: 'POST',
          body: JSON.stringify({
            code: newCode.trim(),
            name: newName.trim(),
            description: newDesc.trim(),
            cloneFromCategoryId: cloneFromId || undefined,
          }),
        }
      );
      const wasClone = Boolean(cloneFromId);
      setShowCreateModal(false);
      setCloneFromId('');
      setNewCode('');
      setNewName('');
      setNewDesc('');
      onFeedback({
        type: 'success',
        msg: wasClone
          ? makerCheckerRequired
            ? `Cloned intake category "${res.category.name}" as a draft (Disabled until activated). Edit fields/rules, submit for approval, and switch status to Active when ready.`
            : `Cloned intake category "${res.category.name}" as a draft (Disabled until activated). Walk through steps 1-7 to publish and activate it.`
          : makerCheckerRequired
            ? `Created draft intake category "${res.category.name}". Complete configuration and submit for Maker-Checker approval to activate.`
            : `Created draft intake category "${res.category.name}". Walk through steps 1-7 to configure, test, publish, and activate it.`,
      });
      onRefresh();
      onOpenCategory(res.category.id);
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmStatusChange() {
    if (!statusTarget) return;
    if (statusReason.trim().length < 5) {
      onFeedback({ type: 'error', msg: 'Provide an audit reason of at least 5 characters.' });
      return;
    }
    setBusy(true);
    onFeedback(null);
    try {
      await apiRequest(
        `/api/nbi-control-plane/categories/${encodeURIComponent(statusTarget.category.id)}/status`,
        userId,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: statusTarget.nextStatus,
            reason: statusReason.trim(),
          }),
        }
      );
      onFeedback({
        type: 'success',
        msg: `Updated "${statusTarget.category.name}" to ${formatCategoryStatusLabel(statusTarget.nextStatus)}. Existing in-flight requests continue unaffected.`,
      });
      setStatusTarget(null);
      setStatusReason('');
      onRefresh();
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDeleteCategory() {
    if (!deleteTarget) return;
    if (deleteReason.trim().length < 5) {
      onFeedback({ type: 'error', msg: 'Provide an audit reason of at least 5 characters.' });
      return;
    }
    setBusy(true);
    onFeedback(null);
    try {
      await apiRequest(
        `/api/nbi-control-plane/categories/${encodeURIComponent(deleteTarget.id)}`,
        userId,
        {
          method: 'DELETE',
          body: JSON.stringify({ reason: deleteReason.trim() }),
        }
      );
      onFeedback({
        type: 'success',
        msg: `Deleted unpublished draft category "${deleteTarget.name}".`,
      });
      setDeleteTarget(null);
      setDeleteReason('');
      onRefresh();
    } catch (err) {
      onFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Compact metrics strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Intake categories</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {counts.active}
            <span className="ml-1.5 text-sm font-normal text-slate-500">/ {counts.total} active</span>
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">In-flight requests</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {counts.inFlight}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Disabled or archived</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {counts.disabled + counts.archived}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Unmapped required columns</div>
          <div
            className={`mt-1 text-2xl font-semibold tabular-nums ${
              counts.unmapped > 0
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {counts.unmapped}
          </div>
        </div>
      </div>

      {/* Toolbar: search, segmented filter, refresh & create */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter categories by name or code..."
              className="w-full pl-8 pr-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/30"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
            {(
              [
                ['all', 'All'],
                ['active', 'Active'],
                ['disabled_new_only', 'Disabled'],
                ['archived', 'Archived'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === val
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="px-3 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setCloneFromId('');
                setNewCode('');
                setNewName('');
                setNewDesc('');
                setShowCreateModal(true);
              }}
              className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Category</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Table (single-elevation, hairline dividers, zero pill clutter) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {loading && categories.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No intake categories match this filter
            </div>
            <p className="text-xs text-slate-500">
              Clear the search filter or create a new custom intake category.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Category</th>
                  <th className="py-3 px-3 font-medium whitespace-nowrap">Version</th>
                  <th className="py-3 px-3 font-medium text-right whitespace-nowrap">In-Flight</th>
                  <th className="py-3 px-3 font-medium text-right whitespace-nowrap">Unmapped Req.</th>
                  <th className="py-3 px-3 font-medium whitespace-nowrap">Status</th>
                  <th className="py-3 px-3 font-medium whitespace-nowrap">Updated</th>
                  <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((cat) => (
                  <tr
                    key={cat.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 max-w-md">
                      <button
                        type="button"
                        onClick={() => onOpenCategory(cat.id)}
                        className="text-left group focus:outline-none focus-visible:underline"
                      >
                        <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover:text-[#1E3A5F] dark:group-hover:text-sky-400">
                          {cat.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-sm">
                          <span className="font-mono">{cat.code}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{cat.isSystem ? 'Standard workflow' : 'Custom category'}</span>
                        </div>
                      </button>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                      <div className="font-mono tabular-nums">
                        {cat.publishedVersionLabel ?? 'Unpublished'}
                      </div>
                      {cat.draftStatus && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-400">
                          {cat.draftStatus === 'pending_approval' ? 'Pending approval' : 'Draft open'}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {cat.inFlightCount}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums ${
                        cat.unmappedRequiredCount > 0
                          ? 'text-amber-700 dark:text-amber-400 font-semibold'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {cat.unmappedRequiredCount}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {canManage ? (
                        <select
                          aria-label={`Status for ${cat.name}`}
                          value={cat.status}
                          onChange={(e) => {
                            const next = e.target.value as NbiCategoryStatus;
                            if (next === cat.status) return;
                            setStatusTarget({ category: cat, nextStatus: next });
                            setStatusReason('');
                          }}
                          className={`px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium ${
                            cat.status === 'active'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : cat.status === 'disabled_new_only'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <option value="active">Active</option>
                          <option value="disabled_new_only">Disabled (New Only)</option>
                          <option value="archived">Archived</option>
                        </select>
                      ) : (
                        <span
                          className={
                            cat.status === 'active'
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : cat.status === 'disabled_new_only'
                                ? 'text-amber-700 dark:text-amber-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {formatCategoryStatusLabel(cat.status)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                      {formatGstDateTime(cat.updatedAt)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => openCloneModal(cat)}
                            title={`Clone ${cat.name} into a new draft category`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Clone</span>
                          </button>
                        )}
                        {canManage &&
                          !cat.isSystem &&
                          !cat.publishedVersionLabel &&
                          cat.inFlightCount === 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteTarget(cat);
                                setDeleteReason('');
                              }}
                              title={`Delete unpublished draft category ${cat.name}`}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-md whitespace-nowrap shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={() => onOpenCategory(cat.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A5F] dark:text-sky-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0"
                        >
                          <span>Configure</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Custom Category Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {cloneFromId ? 'Clone Existing Intake Category' : 'Create Custom Intake Category'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Clone from existing category (optional)</span>
                <select
                  value={cloneFromId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCloneFromId(nextId);
                    const src = categories.find((c) => c.id === nextId);
                    if (src && !newCode) setNewCode(`${src.code}_copy`);
                    if (src && !newName) setNewName(`${src.name} (Copy)`);
                    if (src && !newDesc) setNewDesc(src.description);
                  }}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                >
                  <option value="">Start from blank template</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Category code</span>
                <input
                  type="text"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  placeholder="e.g. escrow_release_review"
                  className="w-full px-3 py-2 font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Display name</span>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Escrow Release Review"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Description</span>
                <textarea
                  rows={3}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Purpose and governance rules for this intake workflow."
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
                />
              </label>
              <p className="text-[11px] text-slate-500">
                {cloneFromId
                  ? 'Copies all fields, rules, gates, approvals, 3E column mappings, and role permissions into a new draft category. Starts as Disabled (New Only) until you customize, publish via Maker-Checker approval, and activate it.'
                  : 'New categories start as Disabled (New Only) with an editable draft until published through independent Maker-Checker approval.'}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !newCode.trim() || newName.trim().length < 3}
                onClick={handleCreateCategory}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50"
              >
                {busy ? 'Saving...' : cloneFromId ? 'Clone & Edit Draft' : 'Create Draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory Audit Reason Modal for Status Toggle */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Confirm Status Change
              </h3>
              <button
                type="button"
                onClick={() => setStatusTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Change <strong>{statusTarget.category.name}</strong> from{' '}
              <strong>{formatCategoryStatusLabel(statusTarget.category.status)}</strong> to{' '}
              <strong>{formatCategoryStatusLabel(statusTarget.nextStatus)}</strong>.
              {statusTarget.nextStatus !== 'active' &&
                ' Disabling or archiving blocks new submissions while allowing in-flight requests to finish normally.'}
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Audit reason (required, min 5 characters)
              </span>
              <textarea
                rows={3}
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="Record business or compliance rationale for the immutable audit log..."
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </label>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setStatusTarget(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || statusReason.trim().length < 5}
                onClick={handleConfirmStatusChange}
                className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Confirm Change'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Unpublished Draft Category Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Delete Unpublished Category
              </h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Permanently delete unpublished draft category <strong>{deleteTarget.name}</strong> (
              <span className="font-mono">{deleteTarget.code}</span>) and all its draft versions. This action is recorded in the audit log.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Audit reason (required, min 5 characters)
              </span>
              <textarea
                rows={3}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Explain why this unused draft category is being deleted..."
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
              />
            </label>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || deleteReason.trim().length < 5}
                onClick={() => void handleConfirmDeleteCategory()}
                className="px-4 py-2 text-xs font-medium bg-red-700 text-white rounded-md hover:bg-red-800 disabled:opacity-50"
              >
                {busy ? 'Deleting...' : 'Delete Category'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
