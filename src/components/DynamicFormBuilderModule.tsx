import { Clock, FileCode2, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { userHasAnyRole } from '../lib/roles';
import {
  DynamicFormSectionConfig,
  FormConfigVersion,
  GateSlaRule,
  Jurisdiction,
  RequestType,
} from '../types/domain';

interface DynamicFormBuilderModuleProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

const ALL_REQUEST_TYPES: Array<[RequestType, string]> = [
  ['new_client', 'New Client'],
  ['new_matter_existing_client', 'New Matter (Existing)'],
  ['new_party_added', 'New Party Added'],
  ['change_scope_ownership', 'Scope / Ownership Change'],
  ['matter_reopening', 'Matter Reopening'],
  ['lateral_hire_screening', 'Lateral Hire Screening'],
  ['periodic_kyc_review', 'Periodic KYC Review'],
  ['matter_closure', 'Matter Closure'],
];

const ALL_JURISDICTIONS: Array<[Jurisdiction, string]> = [
  ['onshore', 'UAE Onshore'],
  ['DIFC', 'DIFC'],
  ['ADGM', 'ADGM'],
  ['KSA', 'KSA'],
  ['other', 'Foreign / Other'],
];

export function DynamicFormBuilderModule({ data, onRefresh }: DynamicFormBuilderModuleProps) {
  const activeForm = data.formConfigs.find((f) => f.status === 'published') ?? data.formConfigs[0];
  const activeWf = data.workflowConfigs.find((w) => w.status === 'published') ?? data.workflowConfigs[0];

  const [formName, setFormName] = useState(activeForm?.name ?? 'Hourani Partners Master NBI Dynamic Form');
  const [formDesc, setFormDesc] = useState(activeForm?.description ?? '');
  const [sections, setSections] = useState<DynamicFormSectionConfig[]>(() =>
    structuredClone(activeForm?.sections ?? [])
  );

  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [newSectionJur, setNewSectionJur] = useState<Jurisdiction | 'any'>('any');
  const [newSectionType, setNewSectionType] = useState<RequestType | 'any'>('any');
  const [newFieldLabel, setNewFieldLabel] = useState('');

  // Workflow SLA config editor
  const [gateSlas, setGateSlas] = useState<GateSlaRule[]>(() => structuredClone(activeWf?.gateSlas ?? []));
  const [recheckAgeLimitDays, setRecheckAgeLimitDays] = useState(activeWf?.recheckAgeLimitDays ?? 30);
  const [autoSuspendUrgent, setAutoSuspendUrgent] = useState(activeWf?.autoSuspendUrgentOpening ?? true);

  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const canEdit = userHasAnyRole(data.activeUser, ['it_admin', 'compliance_mlro', 'general_counsel']);

  function addSection() {
    if (!newSectionTitle.trim()) return;
    const id = `sec-${Date.now().toString(36)}`;
    const fieldKey = (newFieldLabel || newSectionTitle)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    setSections((prev) => [
      ...prev,
      {
        id,
        title: newSectionTitle.trim(),
        description: 'Custom admin-configured conditional section (no code deploy).',
        order: prev.length + 1,
        condition: {
          ...(newSectionJur !== 'any' ? { jurisdictions: [newSectionJur] } : {}),
          ...(newSectionType !== 'any' ? { requestTypes: [newSectionType] } : {}),
        },
        fields: [
          {
            id: `fld-${Date.now().toString(36)}`,
            key: fieldKey || 'custom_detail',
            label: newFieldLabel.trim() || `${newSectionTitle.trim()} Details`,
            type: 'text',
            required: false,
            placeholder: 'Enter compliance or matter details...',
          },
        ],
      },
    ]);
    setNewSectionTitle('');
    setNewFieldLabel('');
  }

  function removeSection(sectionId: string) {
    setSections((prev) => prev.filter((s) => s.id !== sectionId));
  }

  function toggleFieldRequired(sectionId: string, fieldId: string) {
    setSections((prev) =>
      prev.map((s) =>
        s.id === sectionId
          ? {
              ...s,
              fields: s.fields.map((f) => (f.id === fieldId ? { ...f, required: !f.required } : f)),
            }
          : s
      )
    );
  }

  async function publishFormConfig(status: 'draft' | 'published') {
    setFeedback(null);
    setBusy(true);
    try {
      const nextVer = `form-v2.${data.formConfigs.length + 1}`;
      await apiRequest('/api/config/forms', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          version: nextVer,
          name: formName,
          description: formDesc,
          status,
          sections,
        }),
      });
      setFeedback({
        type: 'success',
        msg: `Saved ${nextVer} (${status}) to PostgreSQL. Running requests stay pinned to their original version.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function promoteDraft(fc: FormConfigVersion) {
    setFeedback(null);
    setBusy(true);
    try {
      await apiRequest('/api/config/forms', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          id: fc.id,
          version: fc.version,
          name: fc.name,
          description: fc.description,
          status: 'published',
          sections: fc.sections,
        }),
      });
      setFeedback({
        type: 'success',
        msg: `Promoted ${fc.version} to Published. Prior running requests remain pinned to their original version.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function saveWorkflowSlas() {
    setFeedback(null);
    setBusy(true);
    try {
      await apiRequest('/api/config/workflow-slas', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({
          recheckAgeLimitDays,
          autoSuspendUrgentOpening: autoSuspendUrgent,
          gateSlas,
        }),
      });
      setFeedback({ type: 'success', msg: 'Updated G0–G8 SLA targets and G7 recheck age limit in PostgreSQL.' });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function runUrgentSweep() {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ suspendedCount: number; suspendedRefs: string[] }>(
        '/api/workflow/check-urgent-expiries',
        data.activeUser.id,
        { method: 'POST' }
      );
      setFeedback({
        type: 'success',
        msg:
          res.suspendedCount > 0
            ? `Auto-suspended ${res.suspendedCount} overdue Urgent Opening request(s): ${res.suspendedRefs.join(', ')}`
            : 'Checked all Urgent Openings — none past regularization deadline.',
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  function updateGateSla(gate: string, field: 'defaultHours' | 'highRiskHours' | 'urgentHours', val: number) {
    setGateSlas((prev) =>
      prev.map((g) => (g.gate === gate ? { ...g, [field]: Math.max(1, val) } : g))
    );
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {!canEdit && (
        <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-md text-xs text-amber-800 dark:text-amber-300">
          Read-only preview for role <strong>{data.activeUser.roleLabel}</strong>. Switch to IT Admin, Compliance/MLRO, or General Counsel to publish form or SLA updates.
        </div>
      )}

      {/* Versioned Dynamic Form Builder */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <FileCode2 className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Versioned Dynamic Form Builder (Zero Code Deploy)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Active published version: <span className="font-mono font-semibold">{activeForm?.version}</span> · {data.formConfigs.length} version(s) stored in PostgreSQL · Updated {formatGstDateTime(activeForm?.updatedAt)}
            </p>
          </div>
          {canEdit && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => publishFormConfig('draft')}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Save Draft Version
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => publishFormConfig('published')}
                className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47] flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Publish New Version</span>
              </button>
            </div>
          )}
        </div>

        {data.formConfigs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
            <span className="text-slate-500 font-medium">Versions:</span>
            {data.formConfigs.map((fc) => (
              <div
                key={fc.id}
                className="flex items-center gap-1.5 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{fc.version}</span>
                <span className={fc.status === 'published' ? 'text-emerald-700 dark:text-emerald-400' : fc.status === 'draft' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'}>
                  {fc.status}
                </span>
                {canEdit && fc.status === 'draft' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => promoteDraft(fc)}
                    className="ml-1 px-1.5 py-0.5 bg-[#1E3A5F] text-white rounded hover:bg-[#162b47]"
                  >
                    Publish
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="text"
            value={formName}
            disabled={!canEdit}
            onChange={(e) => setFormName(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
          />
          <input
            type="text"
            value={formDesc}
            disabled={!canEdit}
            onChange={(e) => setFormDesc(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md"
          />
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
          {sections.map((sec) => (
            <div key={sec.id} className="p-3.5 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{sec.title}</div>
                  <div className="text-[11px] text-slate-500">{sec.description}</div>
                  <div className="mt-1 flex flex-wrap gap-2 text-[10px] font-mono text-sky-700 dark:text-sky-400">
                    {sec.condition?.requestTypes?.length ? (
                      <span>Types: {sec.condition.requestTypes.join(', ')}</span>
                    ) : null}
                    {sec.condition?.jurisdictions?.length ? (
                      <span>Jurisdictions: {sec.condition.jurisdictions.join(', ')}</span>
                    ) : null}
                    {sec.condition?.practices?.length ? (
                      <span>Practices: {sec.condition.practices.join(', ')}</span>
                    ) : null}
                    {sec.condition?.clientTypes?.length ? (
                      <span>Client Types: {sec.condition.clientTypes.join(', ')}</span>
                    ) : null}
                    {sec.condition?.riskBands?.length ? (
                      <span>Risk: {sec.condition.riskBands.join(', ')}</span>
                    ) : null}
                  </div>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => removeSection(sec.id)}
                    className="p-1 text-slate-400 hover:text-red-600"
                    title="Remove section"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {sec.fields.map((fld) => (
                  <div
                    key={fld.id}
                    className="flex items-center justify-between px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-800 dark:text-slate-200">{fld.label}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-400">({fld.type})</span>
                    </div>
                    <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 shrink-0 ml-2">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={fld.required}
                        onChange={() => toggleFieldRequired(sec.id, fld.id)}
                      />
                      <span>Required</span>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {canEdit && (
          <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md grid grid-cols-1 md:grid-cols-5 gap-2 items-center">
            <input
              type="text"
              value={newSectionTitle}
              onChange={(e) => setNewSectionTitle(e.target.value)}
              placeholder="New conditional section title..."
              className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded md:col-span-2"
            />
            <select
              value={newSectionJur}
              onChange={(e) => setNewSectionJur(e.target.value as Jurisdiction | 'any')}
              className="px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="any">Any Jurisdiction</option>
              {ALL_JURISDICTIONS.map(([k, lbl]) => (
                <option key={k} value={k}>{lbl}</option>
              ))}
            </select>
            <select
              value={newSectionType}
              onChange={(e) => setNewSectionType(e.target.value as RequestType | 'any')}
              className="px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="any">Any Request Type</option>
              {ALL_REQUEST_TYPES.map(([k, lbl]) => (
                <option key={k} value={k}>{lbl}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={addSection}
              disabled={!newSectionTitle.trim()}
              className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Section</span>
            </button>
          </div>
        )}
      </div>

      {/* Configurable G0-G8 SLA Matrix & Urgent Opening Rules */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Workflow Gates (G0–G8) SLA Configuration & Auto-Recheck Rules</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pinned workflow version: <span className="font-mono font-semibold">{activeWf?.version}</span> · Business-hour SLA targets by risk & urgency.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={runUrgentSweep}
              className="px-3 py-1.5 text-xs font-medium border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 rounded-md flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Check Urgent Expiries</span>
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={busy}
                onClick={saveWorkflowSlas}
                className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-md flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save SLA Config</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-xs">
          <label className="flex items-center gap-2">
            <span className="text-slate-600 dark:text-slate-300 font-medium">G7 Auto-Recheck Age Limit (days):</span>
            <input
              type="number"
              min={1}
              max={180}
              disabled={!canEdit}
              value={recheckAgeLimitDays}
              onChange={(e) => setRecheckAgeLimitDays(Number(e.target.value) || 30)}
              className="w-20 px-2 py-1 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded"
            />
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={autoSuspendUrgent}
              onChange={(e) => setAutoSuspendUrgent(e.target.checked)}
            />
            <span className="text-slate-700 dark:text-slate-300">Auto-suspend overdue Urgent Opening matters & block 3E billing</span>
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Gate</th>
                <th className="py-2 pr-3">Owner Role</th>
                <th className="py-2 pr-3">Exit Condition</th>
                <th className="py-2 px-2 text-right">Default (hrs)</th>
                <th className="py-2 px-2 text-right">High Risk (hrs)</th>
                <th className="py-2 pl-2 text-right">Urgent (hrs)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {gateSlas.map((g) => (
                <tr key={g.gate}>
                  <td className="py-2.5 pr-3 font-mono font-semibold whitespace-nowrap">
                    {g.gate} · {g.name}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{g.ownerRole}</td>
                  <td className="py-2.5 pr-3 text-slate-500 max-w-md">{g.exitCondition}</td>
                  <td className="py-2 px-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!canEdit}
                      value={g.defaultHours}
                      onChange={(e) => updateGateSla(g.gate, 'defaultHours', Number(e.target.value))}
                      className="w-16 px-1.5 py-1 text-right font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2 px-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!canEdit}
                      value={g.highRiskHours}
                      onChange={(e) => updateGateSla(g.gate, 'highRiskHours', Number(e.target.value))}
                      className="w-16 px-1.5 py-1 text-right font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                  <td className="py-2 pl-2 text-right">
                    <input
                      type="number"
                      min={1}
                      disabled={!canEdit}
                      value={g.urgentHours}
                      onChange={(e) => updateGateSla(g.gate, 'urgentHours', Number(e.target.value))}
                      className="w-16 px-1.5 py-1 text-right font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
