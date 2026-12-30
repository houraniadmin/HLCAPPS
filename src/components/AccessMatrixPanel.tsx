import { Lock, RotateCcw, Save, Search, ShieldCheck, UserCog } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  buildDefaultAccessMatrix,
  CONFIGURABLE_ROLES,
  FUNCTION_PERMISSIONS,
  PAGE_PERMISSIONS,
  type AccessMatrixConfig,
  type FunctionPermissionKey,
  type PagePermissionKey,
} from '../lib/accessControl';
import { apiRequest, formatGstDateTime } from '../lib/api';
import { getUserRoles } from '../lib/roles';
import type { Role, UserPersona } from '../types/domain';

interface AccessMatrixPanelProps {
  activeUserId: string;
  personas: UserPersona[];
  onChanged: () => void;
}

type MatrixMode = 'roles' | 'users';
type OverrideValue = 'inherit' | 'allow' | 'deny';

export function AccessMatrixPanel({ activeUserId, personas, onChanged }: AccessMatrixPanelProps) {
  const [matrix, setMatrix] = useState<AccessMatrixConfig>(() => buildDefaultAccessMatrix());
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<MatrixMode>('roles');
  const [selectedUserId, setSelectedUserId] = useState<string>(personas[0]?.id ?? '');
  const [userSearch, setUserSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiRequest<{ matrix: AccessMatrixConfig; canEdit: boolean }>(
      '/api/admin/access-matrix',
      activeUserId
    )
      .then((res) => {
        if (!active) return;
        setMatrix(res.matrix);
        setCanEdit(res.canEdit);
      })
      .catch((err) => {
        if (active) setFeedback({ type: 'error', msg: (err as Error).message });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeUserId]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return personas
      .filter((u) => {
        if (!q) return true;
        return `${u.name} ${u.email} ${u.roleLabel} ${u.role}`.toLowerCase().includes(q);
      })
      .slice(0, 100);
  }, [personas, userSearch]);

  const selectedUser = useMemo(
    () => personas.find((u) => u.id === selectedUserId) ?? filteredUsers[0] ?? personas[0] ?? null,
    [personas, filteredUsers, selectedUserId]
  );

  function toggleRolePage(pageKey: PagePermissionKey, role: Exclude<Role, 'none'>) {
    if (!canEdit) return;
    if (pageKey === 'users_groups' && (role === 'it_admin' || role === 'general_counsel')) return;
    setMatrix((prev) => {
      const current = prev.pages[pageKey] ?? [];
      const next = current.includes(role)
        ? current.filter((r) => r !== role)
        : [...current, role];
      return { ...prev, pages: { ...prev.pages, [pageKey]: next } };
    });
  }

  function toggleRoleFunction(fnKey: FunctionPermissionKey, role: Exclude<Role, 'none'>) {
    if (!canEdit) return;
    if (fnKey === 'manage_access_matrix') return;
    setMatrix((prev) => {
      const current = prev.functions[fnKey] ?? [];
      const next = current.includes(role)
        ? current.filter((r) => r !== role)
        : [...current, role];
      return { ...prev, functions: { ...prev.functions, [fnKey]: next } };
    });
  }

  function setUserPageOverride(userId: string, pageKey: PagePermissionKey, value: OverrideValue) {
    if (!canEdit) return;
    setMatrix((prev) => {
      const existing = { ...(prev.userOverrides[userId] ?? {}) };
      const pages = { ...(existing.pages ?? {}) };
      if (value === 'inherit') {
        delete pages[pageKey];
      } else {
        pages[pageKey] = value === 'allow';
      }
      const nextOverrides = { ...prev.userOverrides };
      const hasPages = Object.keys(pages).length > 0;
      const hasFns = Object.keys(existing.functions ?? {}).length > 0;
      if (!hasPages && !hasFns) {
        delete nextOverrides[userId];
      } else {
        nextOverrides[userId] = {
          ...(hasPages ? { pages } : {}),
          ...(hasFns ? { functions: existing.functions } : {}),
        };
      }
      return { ...prev, userOverrides: nextOverrides };
    });
  }

  function setUserFunctionOverride(userId: string, fnKey: FunctionPermissionKey, value: OverrideValue) {
    if (!canEdit || fnKey === 'manage_access_matrix') return;
    setMatrix((prev) => {
      const existing = { ...(prev.userOverrides[userId] ?? {}) };
      const functions = { ...(existing.functions ?? {}) };
      if (value === 'inherit') {
        delete functions[fnKey];
      } else {
        functions[fnKey] = value === 'allow';
      }
      const nextOverrides = { ...prev.userOverrides };
      const hasPages = Object.keys(existing.pages ?? {}).length > 0;
      const hasFns = Object.keys(functions).length > 0;
      if (!hasPages && !hasFns) {
        delete nextOverrides[userId];
      } else {
        nextOverrides[userId] = {
          ...(hasPages ? { pages: existing.pages } : {}),
          ...(hasFns ? { functions } : {}),
        };
      }
      return { ...prev, userOverrides: nextOverrides };
    });
  }

  async function handleSave() {
    if (!canEdit) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; matrix: AccessMatrixConfig; dbSaved: boolean }>(
        '/api/admin/access-matrix',
        activeUserId,
        {
          method: 'PUT',
          body: JSON.stringify({ matrix }),
        }
      );
      setMatrix(res.matrix);
      setFeedback({
        type: 'success',
        msg: `Access Matrix saved${res.dbSaved ? ' to PostgreSQL' : ' locally'} and audit-logged.`,
      });
      onChanged();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    if (!canEdit) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; matrix: AccessMatrixConfig; dbSaved: boolean }>(
        '/api/admin/access-matrix/reset',
        activeUserId,
        { method: 'POST' }
      );
      setMatrix(res.matrix);
      setFeedback({
        type: 'success',
        msg: 'Access Matrix reset to default role permissions and audit-logged.',
      });
      onChanged();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const overrideUserCount = Object.keys(matrix.userOverrides).length;

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Page &amp; Function Access Matrix</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Control sidebar page visibility and key actions by role or individual user override. Last updated by{' '}
              <span className="font-medium text-slate-700 dark:text-slate-300">{matrix.updatedBy}</span> on{' '}
              {formatGstDateTime(matrix.updatedAt)}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-md text-xs">
              <button
                type="button"
                onClick={() => setMode('roles')}
                className={`px-3 py-1 rounded font-medium ${
                  mode === 'roles'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                By Role (13)
              </button>
              <button
                type="button"
                onClick={() => setMode('users')}
                className={`px-3 py-1 rounded font-medium flex items-center gap-1 ${
                  mode === 'users'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <UserCog className="w-3.5 h-3.5" />
                <span>User Overrides ({overrideUserCount})</span>
              </button>
            </div>

            {canEdit && (
              <>
                <button
                  type="button"
                  disabled={saving || loading}
                  onClick={handleReset}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Defaults</span>
                </button>
                <button
                  type="button"
                  disabled={saving || loading}
                  onClick={handleSave}
                  className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving…' : 'Save Access Matrix'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] text-slate-600 dark:text-slate-400 flex items-start gap-2">
          <Lock className="w-3.5 h-3.5 mt-0.5 text-slate-500 shrink-0" />
          <span>
            <strong className="text-slate-800 dark:text-slate-200">Locked security floors:</strong> MLRO Restricted Vault isolation (RLS), Four-Eyes / Maker-Checker checks, append-only Audit Log, unassigned (<span className="font-mono">none</span>) zero-access, and IT Admin / General Counsel access to this matrix cannot be weakened here.
            {!canEdit && ' You are viewing in read-only mode.'}
          </span>
        </div>

        {feedback && (
          <div
            className={`px-3 py-2 rounded border text-xs ${
              feedback.type === 'error'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {feedback.msg}
          </div>
        )}
      </div>

      {loading ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-10 text-center text-xs text-slate-500">
          Loading access matrix…
        </div>
      ) : mode === 'roles' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="py-2.5 px-4 text-left font-medium min-w-[240px] sticky left-0 bg-slate-50 dark:bg-slate-950 z-10 border-r border-slate-200 dark:border-slate-800">
                    Page / Function
                  </th>
                  {CONFIGURABLE_ROLES.map((r) => (
                    <th
                      key={r.role}
                      title={r.label}
                      className="py-2.5 px-2 text-center font-mono text-[11px] font-medium min-w-[54px]"
                    >
                      {r.short}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                <tr className="bg-slate-100/70 dark:bg-slate-800/50">
                  <td
                    colSpan={CONFIGURABLE_ROLES.length + 1}
                    className="py-1.5 px-4 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300"
                  >
                    Sidebar Pages ({PAGE_PERMISSIONS.length})
                  </td>
                </tr>
                {PAGE_PERMISSIONS.map((pg) => (
                  <tr key={pg.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-200 dark:border-slate-800">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{pg.label}</div>
                      <div className="text-[11px] text-slate-500">{pg.description}</div>
                    </td>
                    {CONFIGURABLE_ROLES.map((r) => {
                      const locked = Boolean(
                        pg.lockedForAdminRoles && (r.role === 'it_admin' || r.role === 'general_counsel')
                      );
                      const checked = locked || (matrix.pages[pg.key] ?? []).includes(r.role);
                      return (
                        <td key={r.role} className="py-2.5 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!canEdit || locked}
                            onChange={() => toggleRolePage(pg.key, r.role)}
                            title={locked ? `${r.label} - Locked ON (lockout protection)` : `${pg.label} · ${r.label}`}
                            className="h-4 w-4 accent-[#1E3A5F] disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}

                <tr className="bg-slate-100/70 dark:bg-slate-800/50">
                  <td
                    colSpan={CONFIGURABLE_ROLES.length + 1}
                    className="py-1.5 px-4 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300"
                  >
                    Function-Level Actions ({FUNCTION_PERMISSIONS.length})
                  </td>
                </tr>
                {FUNCTION_PERMISSIONS.map((fn) => (
                  <tr key={fn.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-200 dark:border-slate-800">
                      <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <span>{fn.label}</span>
                        {fn.adminOnlyFloor && <Lock className="w-3 h-3 text-slate-400" />}
                        {fn.explicitOptInOnly && (
                          <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300">
                            Explicit opt-in only
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{fn.description}</div>
                    </td>
                    {CONFIGURABLE_ROLES.map((r) => {
                      const isAdminRole = r.role === 'it_admin' || r.role === 'general_counsel';
                      const locked = Boolean(fn.adminOnlyFloor);
                      const checked = fn.adminOnlyFloor
                        ? isAdminRole
                        : (matrix.functions[fn.key] ?? []).includes(r.role);
                      return (
                        <td key={r.role} className="py-2.5 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!canEdit || locked}
                            onChange={() => toggleRoleFunction(fn.key, r.role)}
                            title={locked ? `${fn.label} - Locked to IT Admin & GC` : `${fn.label} · ${r.label}`}
                            className="h-4 w-4 accent-[#1E3A5F] disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
            {CONFIGURABLE_ROLES.map((r) => (
              <span key={r.role}>
                <strong className="font-mono text-slate-700 dark:text-slate-300">{r.short}</strong> = {r.label}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex flex-col max-h-[640px]">
            <div className="p-3 border-b border-slate-200 dark:border-slate-800">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search user name, email, or role..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                />
              </div>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 overflow-y-auto flex-1">
              {filteredUsers.map((u) => {
                const ov = matrix.userOverrides[u.id];
                const ovCount =
                  Object.keys(ov?.pages ?? {}).length + Object.keys(ov?.functions ?? {}).length;
                const active = selectedUser?.id === u.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setSelectedUserId(u.id)}
                    className={`w-full text-left px-3.5 py-2.5 text-xs transition-colors ${
                      active
                        ? 'bg-sky-50 dark:bg-sky-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {u.name}
                      </span>
                      {ovCount > 0 && (
                        <span className="font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                          {ovCount} ovr
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {getUserRoles(u).join(', ') || 'none'} · {u.email}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
            {selectedUser ? (
              <>
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {selectedUser.name}
                  </div>
                  <div className="text-xs text-slate-500">
                    {selectedUser.email} · Roles:{' '}
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {getUserRoles(selectedUser).join(', ') || 'none (no access)'}
                    </span>
                  </div>
                </div>

                {getUserRoles(selectedUser).length === 0 ? (
                  <div className="p-4 rounded border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-300">
                    Unassigned users (<span className="font-mono">role=none</span>) always have zero platform access. Assign a role in Users Directory first.
                  </div>
                ) : (
                  <div className="space-y-5 text-xs">
                    <div>
                      <div className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wide text-[11px] mb-2">
                        Page Visibility Overrides
                      </div>
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                        {PAGE_PERMISSIONS.map((pg) => {
                          const userRoles = getUserRoles(selectedUser);
                          const isAdminFloor =
                            pg.lockedForAdminRoles &&
                            (userRoles.includes('it_admin') || userRoles.includes('general_counsel'));
                          const inherited = userRoles.some((r) =>
                            (matrix.pages[pg.key] ?? []).includes(r as Exclude<Role, 'none'>)
                          );
                          const rawOv = matrix.userOverrides[selectedUser.id]?.pages?.[pg.key];
                          const ovVal: OverrideValue =
                            rawOv === true ? 'allow' : rawOv === false ? 'deny' : 'inherit';
                          const effective = isAdminFloor ? true : rawOv ?? inherited;
                          return (
                            <div key={pg.key} className="px-3 py-2 flex items-center justify-between gap-3">
                              <div>
                                <div className="font-medium text-slate-900 dark:text-slate-100">{pg.label}</div>
                                <div className="text-[11px] text-slate-500">
                                  Role default: {inherited ? 'Allow' : 'Deny'} · Effective:{' '}
                                  <strong className={effective ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                                    {effective ? 'Allowed' : 'Denied'}
                                  </strong>
                                </div>
                              </div>
                              {isAdminFloor ? (
                                <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1">
                                  <Lock className="w-3 h-3" /> Locked ON
                                </span>
                              ) : (
                                <select
                                  disabled={!canEdit}
                                  value={ovVal}
                                  onChange={(e) =>
                                    setUserPageOverride(selectedUser.id, pg.key, e.target.value as OverrideValue)
                                  }
                                  className="px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-60"
                                >
                                  <option value="inherit">Inherit ({inherited ? 'Allow' : 'Deny'})</option>
                                  <option value="allow">Force Allow</option>
                                  <option value="deny">Force Deny</option>
                                </select>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wide text-[11px] mb-2">
                        Function Permission Overrides
                      </div>
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                        {FUNCTION_PERMISSIONS.map((fn) => {
                          const userRoles = getUserRoles(selectedUser);
                          const isAdminUser =
                            userRoles.includes('it_admin') || userRoles.includes('general_counsel');
                          const inherited = userRoles.some((r) =>
                            (matrix.functions[fn.key] ?? []).includes(r as Exclude<Role, 'none'>)
                          );
                          const rawOv = matrix.userOverrides[selectedUser.id]?.functions?.[fn.key];
                          const ovVal: OverrideValue =
                            rawOv === true ? 'allow' : rawOv === false ? 'deny' : 'inherit';
                          const effective = fn.adminOnlyFloor ? isAdminUser : rawOv ?? inherited;
                          return (
                            <div key={fn.key} className="px-3 py-2 flex items-center justify-between gap-3">
                              <div>
                                <div className="font-medium text-slate-900 dark:text-slate-100">{fn.label}</div>
                                <div className="text-[11px] text-slate-500">
                                  Role default: {inherited ? 'Allow' : 'Deny'} · Effective:{' '}
                                  <strong className={effective ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                                    {effective ? 'Allowed' : 'Denied'}
                                  </strong>
                                </div>
                              </div>
                              {fn.adminOnlyFloor ? (
                                <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1">
                                  <Lock className="w-3 h-3" /> {isAdminUser ? 'Locked ON' : 'Locked OFF'}
                                </span>
                              ) : (
                                <select
                                  disabled={!canEdit}
                                  value={ovVal}
                                  onChange={(e) =>
                                    setUserFunctionOverride(selectedUser.id, fn.key, e.target.value as OverrideValue)
                                  }
                                  className="px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-60"
                                >
                                  <option value="inherit">Inherit ({inherited ? 'Allow' : 'Deny'})</option>
                                  <option value="allow">Force Allow</option>
                                  <option value="deny">Force Deny</option>
                                </select>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-slate-500">Select a user to configure overrides.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
