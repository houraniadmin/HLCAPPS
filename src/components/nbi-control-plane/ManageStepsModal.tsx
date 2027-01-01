import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  NbiCategoryFieldConfig,
  NbiFieldDefinition,
  NbiWizardStep,
  NbiWizardStepConfig,
} from '../../types/nbiControlPlane';
import {
  DEFAULT_WIZARD_STEPS,
  isCoreFixedWizardField,
  resolveFieldWizardStep,
} from '../nbi-intake/ControlPlaneFieldsRenderer';

interface ManageStepsModalProps {
  categoryCode: string;
  steps: NbiWizardStepConfig[];
  fields: NbiCategoryFieldConfig[];
  fieldDefinitions: NbiFieldDefinition[];
  isEditable: boolean;
  onSaveSteps: (nextSteps: NbiWizardStepConfig[], nextFields: NbiCategoryFieldConfig[]) => void;
  onClose: () => void;
}

function slugifyStepKey(title: string, existingKeys: Set<string>): string {
  const base =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28) || 'custom_step';
  let key = base.startsWith('step') ? base : `step_${base}`;
  if (key.length > 36) key = key.slice(0, 36);
  let i = 2;
  let candidate = key;
  while (existingKeys.has(candidate)) {
    candidate = `${key.slice(0, 32)}_${i}`;
    i += 1;
  }
  return candidate;
}

export function ManageStepsModal({
  categoryCode,
  steps,
  fields,
  fieldDefinitions,
  isEditable,
  onSaveSteps,
  onClose,
}: ManageStepsModalProps) {
  const [draftSteps, setDraftSteps] = useState<NbiWizardStepConfig[]>(() =>
    [...steps].sort((a, b) => a.displayOrder - b.displayOrder)
  );
  const [draftFields, setDraftFields] = useState<NbiCategoryFieldConfig[]>(() =>
    fields.map((f) => ({ ...f }))
  );
  const [newStepTitle, setNewStepTitle] = useState('');
  const [newStepSubtitle, setNewStepSubtitle] = useState('');

  const defByKey = useMemo(() => {
    const m = new Map<string, NbiFieldDefinition>();
    for (const d of fieldDefinitions) m.set(d.fieldKey, d);
    return m;
  }, [fieldDefinitions]);

  const fieldCountByStep = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of draftFields) {
      const sk = resolveFieldWizardStep(f, categoryCode);
      m.set(sk, (m.get(sk) ?? 0) + 1);
    }
    return m;
  }, [draftFields, categoryCode]);

  const movableFields = useMemo(
    () =>
      draftFields.filter((f) => !isCoreFixedWizardField(f.fieldKey, categoryCode)),
    [draftFields, categoryCode]
  );

  function updateStep(stepKey: string, patch: Partial<NbiWizardStepConfig>) {
    setDraftSteps((prev) =>
      prev.map((s) => (s.stepKey === stepKey ? { ...s, ...patch } : s))
    );
  }

  function moveStep(stepKey: string, dir: -1 | 1) {
    setDraftSteps((prev) => {
      const ordered = [...prev].sort((a, b) => a.displayOrder - b.displayOrder);
      const idx = ordered.findIndex((s) => s.stepKey === stepKey);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= ordered.length) return prev;
      // Keep Review & Submit (step4) anchored at the very end for predictable G0 submission
      if (ordered[idx].stepKey === 'step4' || ordered[target].stepKey === 'step4') return prev;
      const copy = [...ordered];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy.map((s, i) => ({ ...s, displayOrder: (i + 1) * 10 }));
    });
  }

  function addStep() {
    const title = newStepTitle.trim();
    if (!title) return;
    const existingKeys = new Set(draftSteps.map((s) => s.stepKey));
    const stepKey = slugifyStepKey(title, existingKeys);
    setDraftSteps((prev) => {
      const ordered = [...prev].sort((a, b) => a.displayOrder - b.displayOrder);
      const reviewIdx = ordered.findIndex((s) => s.stepKey === 'step4');
      const newStep: NbiWizardStepConfig = {
        stepKey,
        title,
        subtitle: newStepSubtitle.trim() || 'Custom step',
        displayOrder: 0,
        isCore: false,
      };
      const copy = [...ordered];
      if (reviewIdx >= 0) copy.splice(reviewIdx, 0, newStep);
      else copy.push(newStep);
      return copy.map((s, i) => ({ ...s, displayOrder: (i + 1) * 10 }));
    });
    setNewStepTitle('');
    setNewStepSubtitle('');
  }

  function removeCustomStep(stepKey: string) {
    setDraftFields((prev) =>
      prev.map((f) =>
        f.wizardStep === stepKey ? { ...f, wizardStep: 'step3' } : f
      )
    );
    setDraftSteps((prev) =>
      prev
        .filter((s) => s.stepKey !== stepKey)
        .map((s, i) => ({ ...s, displayOrder: (i + 1) * 10 }))
    );
  }

  function resetToDefaults() {
    const defaults = DEFAULT_WIZARD_STEPS.map((s) => ({ ...s }));
    setDraftSteps(defaults);
    const validCore = new Set(defaults.map((d) => d.stepKey));
    setDraftFields((prev) =>
      prev.map((f) =>
        f.wizardStep && !validCore.has(f.wizardStep)
          ? { ...f, wizardStep: 'step3' }
          : f
      )
    );
  }

  function moveFieldToStep(fieldId: string, nextStepKey: NbiWizardStep) {
    setDraftFields((prev) =>
      prev.map((f) => (f.id === fieldId ? { ...f, wizardStep: nextStepKey } : f))
    );
  }

  const orderedSteps = [...draftSteps].sort((a, b) => a.displayOrder - b.displayOrder);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Manage Wizard Steps
            </h3>
            <p className="text-[11px] text-slate-500">
              Rename, reorder, or add custom steps for the New Request Wizard. Fields assigned to each step render directly under that step.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Existing Steps */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  {isEditable && <th className="py-2 px-2 text-center w-14">Order</th>}
                  <th className="py-2 px-3 font-medium">Step Title</th>
                  <th className="py-2 px-3 font-medium">Short Description</th>
                  <th className="py-2 px-3 font-medium text-right w-20">Fields</th>
                  {isEditable && <th className="py-2 px-3 font-medium text-right w-20">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {orderedSteps.map((s, idx) => {
                  const isReview = s.stepKey === 'step4';
                  const prevIsReview = idx > 0 && orderedSteps[idx - 1].stepKey === 'step4';
                  const nextIsReview = idx < orderedSteps.length - 1 && orderedSteps[idx + 1].stepKey === 'step4';
                  const count = fieldCountByStep.get(s.stepKey) ?? 0;
                  return (
                    <tr key={s.stepKey}>
                      {isEditable && (
                        <td className="py-2 px-2 text-center">
                          <div className="inline-flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={isReview || idx === 0 || prevIsReview}
                              onClick={() => moveStep(s.stepKey, -1)}
                              className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-25"
                              aria-label={`Move ${s.title} up`}
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isReview || idx === orderedSteps.length - 1 || nextIsReview}
                              onClick={() => moveStep(s.stepKey, 1)}
                              className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-25"
                              aria-label={`Move ${s.title} down`}
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                      )}
                      <td className="py-2 px-3 space-y-1">
                        <input
                          type="text"
                          disabled={!isEditable}
                          value={s.title}
                          onChange={(e) => updateStep(s.stepKey, { title: e.target.value })}
                          className="w-full px-2 py-1 text-xs font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-70"
                        />
                        <div className="text-[10px] font-mono text-slate-400">
                          {idx + 1}. {s.stepKey} {s.isCore ? '· core step' : '· custom step'}
                          {isReview ? ' (pinned last)' : ''}
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          disabled={!isEditable}
                          value={s.subtitle ?? ''}
                          onChange={(e) => updateStep(s.stepKey, { subtitle: e.target.value })}
                          placeholder="Short description..."
                          className="w-full px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded disabled:opacity-70"
                        />
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {count}
                      </td>
                      {isEditable && (
                        <td className="py-2 px-3 text-right">
                          {s.isCore ? (
                            <span className="text-[10px] text-slate-400">Locked</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => removeCustomStep(s.stepKey)}
                              title={
                                count > 0
                                  ? `Delete step (moves ${count} field(s) to Step 3)`
                                  : 'Delete custom step'
                              }
                              className="p-1 text-slate-400 hover:text-red-600"
                              aria-label={`Delete step ${s.title}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Add Custom Step */}
          {isEditable && (
            <div className="p-3.5 border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/70 dark:bg-slate-950/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Add Custom Wizard Step
                </span>
                <button
                  type="button"
                  onClick={resetToDefaults}
                  className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Defaults</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={newStepTitle}
                  onChange={(e) => setNewStepTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addStep();
                    }
                  }}
                  placeholder="Step title (e.g., Commercial & Billing)"
                  className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                />
                <input
                  type="text"
                  value={newStepSubtitle}
                  onChange={(e) => setNewStepSubtitle(e.target.value)}
                  placeholder="Short description (optional)"
                  className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                />
                <button
                  type="button"
                  disabled={!newStepTitle.trim()}
                  onClick={addStep}
                  className="px-3 py-1.5 bg-[#1E3A5F] text-white font-medium rounded hover:bg-[#162b47] disabled:opacity-45 inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Step</span>
                </button>
              </div>
            </div>
          )}

          {/* Quick Field Assignment across Steps */}
          {isEditable && movableFields.length > 0 && (
            <div className="space-y-2">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                Assign Custom Fields to Steps ({movableFields.length})
              </div>
              <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
                {movableFields.map((f) => {
                  const def = defByKey.get(f.fieldKey);
                  const assigned = resolveFieldWizardStep(f, categoryCode);
                  return (
                    <div
                      key={f.id}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {f.overrideLabelEn || def?.labelEn || f.fieldKey}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {f.fieldKey}
                        </div>
                      </div>
                      <select
                        value={assigned}
                        onChange={(e) => moveFieldToStep(f.id, e.target.value)}
                        className="px-2 py-1 text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded"
                      >
                        {orderedSteps.map((s, i) => (
                          <option key={s.stepKey} value={s.stepKey}>
                            {i + 1}. {s.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          {isEditable && (
            <button
              type="button"
              onClick={() => {
                onSaveSteps(orderedSteps, draftFields);
                onClose();
              }}
              className="px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47]"
            >
              Apply Steps
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
