import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Layers,
  X,
} from 'lucide-react';
import type {
  NbiCategoryFieldConfig,
  NbiCategoryVersion,
  NbiFieldDefinition,
} from '../../types/nbiControlPlane';
import {
  normalizeSectionTitleKey,
  resolveSectionKeyForTitle,
} from '../nbi-intake/ControlPlaneFieldsRenderer';

interface ManageSectionsModalProps {
  draft: NbiCategoryVersion;
  fieldDefinitions: NbiFieldDefinition[];
  isEditable: boolean;
  showArabicFields: boolean;
  extraSections: string[];
  onAddExtraSection: (title: string) => void;
  onDraftChange: (updater: (prev: NbiCategoryVersion) => NbiCategoryVersion) => void;
  onFeedback: (fb: { type: 'success' | 'error'; msg: string } | null) => void;
  onClose: () => void;
}

interface SectionBucket {
  titleKey: string;
  sectionKey: string;
  title: string;
  fields: NbiCategoryFieldConfig[];
  visibleFields: NbiCategoryFieldConfig[];
}

function buildSectionBuckets(
  fields: NbiCategoryFieldConfig[],
  defByKey: Map<string, NbiFieldDefinition>,
  showArabicFields: boolean
): SectionBucket[] {
  const ordered = [...fields].sort((a, b) => a.displayOrder - b.displayOrder);
  const byTitle = new Map<string, SectionBucket>();

  for (const fc of ordered) {
    const title = (fc.sectionTitle || 'General Details').trim() || 'General Details';
    const titleKey = normalizeSectionTitleKey(title);
    const fallbackKey =
      fc.sectionKey ||
      titleKey.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') ||
      'general';
    const isHiddenArabic = !showArabicFields && Boolean(defByKey.get(fc.fieldKey)?.isArabicField);
    const existing = byTitle.get(titleKey);
    if (existing) {
      existing.fields.push(fc);
      if (!isHiddenArabic) existing.visibleFields.push(fc);
    } else {
      byTitle.set(titleKey, {
        titleKey,
        sectionKey: fallbackKey,
        title,
        fields: [fc],
        visibleFields: isHiddenArabic ? [] : [fc],
      });
    }
  }

  return Array.from(byTitle.values());
}

function flattenBuckets(buckets: SectionBucket[]): NbiCategoryFieldConfig[] {
  const out: NbiCategoryFieldConfig[] = [];
  for (const bucket of buckets) {
    for (const f of bucket.fields) {
      out.push(f);
    }
  }
  return out.map((f, idx) => ({ ...f, displayOrder: (idx + 1) * 10 }));
}

export function ManageSectionsModal({
  draft,
  fieldDefinitions,
  isEditable,
  showArabicFields,
  extraSections,
  onAddExtraSection,
  onDraftChange,
  onFeedback,
  onClose,
}: ManageSectionsModalProps) {
  const defByKey = useMemo(() => {
    const map = new Map<string, NbiFieldDefinition>();
    for (const d of fieldDefinitions) map.set(d.fieldKey, d);
    return map;
  }, [fieldDefinitions]);

  const buckets = useMemo(
    () => buildSectionBuckets(draft.fields, defByKey, showArabicFields),
    [draft.fields, defByKey, showArabicFields]
  );

  const emptyCustomSections = useMemo(() => {
    const usedKeys = new Set(buckets.map((b) => b.titleKey));
    const seen = new Set<string>();
    return extraSections
      .map((t) => t.trim())
      .filter((t) => {
        if (!t) return false;
        const k = normalizeSectionTitleKey(t);
        if (usedKeys.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }, [extraSections, buckets]);

  const allSectionTitles = useMemo(
    () => [...buckets.map((b) => b.title), ...emptyCustomSections],
    [buckets, emptyCustomSections]
  );

  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(buckets.slice(0, 2).map((b) => b.titleKey))
  );
  const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({});
  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [newSectionFieldKey, setNewSectionFieldKey] = useState('');

  const availableVisibleFields = useMemo(
    () =>
      [...draft.fields]
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .filter((f) => showArabicFields || !defByKey.get(f.fieldKey)?.isArabicField),
    [draft.fields, defByKey, showArabicFields]
  );

  function toggleExpand(titleKey: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(titleKey)) next.delete(titleKey);
      else next.add(titleKey);
      return next;
    });
  }

  function moveSection(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= buckets.length) return;
    const copy = [...buckets];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    const reordered = flattenBuckets(copy);
    onDraftChange((prev) => ({ ...prev, fields: reordered }));
  }

  function renameSection(bucket: SectionBucket) {
    const nextTitle = (renameDrafts[bucket.titleKey] ?? bucket.title).trim();
    if (!nextTitle) {
      onFeedback({ type: 'error', msg: 'Section title cannot be empty.' });
      return;
    }
    const nextNorm = normalizeSectionTitleKey(nextTitle);
    if (nextTitle === bucket.title) return;

    const otherFields = draft.fields.filter(
      (f) => normalizeSectionTitleKey(f.sectionTitle || 'General Details') !== bucket.titleKey
    );
    const mergedIntoExisting = otherFields.some(
      (f) => normalizeSectionTitleKey(f.sectionTitle || 'General Details') === nextNorm
    );
    const nextSectionKey = resolveSectionKeyForTitle(otherFields, nextTitle);

    onDraftChange((prev) => {
      const updated = prev.fields.map((f) => {
        if (normalizeSectionTitleKey(f.sectionTitle || 'General Details') !== bucket.titleKey) {
          return f;
        }
        return {
          ...f,
          sectionTitle: nextTitle,
          sectionKey: nextSectionKey,
        };
      });
      const nextBuckets = buildSectionBuckets(updated, defByKey, showArabicFields);
      return { ...prev, fields: flattenBuckets(nextBuckets) };
    });

    setRenameDrafts((prev) => {
      const copy = { ...prev };
      delete copy[bucket.titleKey];
      return copy;
    });
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      next.delete(bucket.titleKey);
      next.add(nextNorm);
      return next;
    });
    onFeedback({
      type: 'success',
      msg: mergedIntoExisting
        ? `Merged "${bucket.title}" into "${nextTitle}". Remember to click Save Draft.`
        : `Renamed section "${bucket.title}" to "${nextTitle}". Remember to click Save Draft.`,
    });
  }

  function moveFieldToSection(fieldId: string, targetTitle: string) {
    const cleanTitle = targetTitle.trim() || 'General Details';
    const targetNorm = normalizeSectionTitleKey(cleanTitle);

    onDraftChange((prev) => {
      const field = prev.fields.find((f) => f.id === fieldId);
      if (!field) return prev;
      const currentNorm = normalizeSectionTitleKey(field.sectionTitle || 'General Details');
      if (currentNorm === targetNorm) return prev;

      const otherFields = prev.fields.filter((f) => f.id !== fieldId);
      const nextSectionKey = resolveSectionKeyForTitle(otherFields, cleanTitle);
      const nextBuckets = buildSectionBuckets(otherFields, defByKey, showArabicFields);
      const updatedField: NbiCategoryFieldConfig = {
        ...field,
        sectionTitle: cleanTitle,
        sectionKey: nextSectionKey,
      };
      const existingBucket = nextBuckets.find((b) => b.titleKey === targetNorm);
      if (existingBucket) {
        existingBucket.fields.push(updatedField);
      } else {
        nextBuckets.push({
          titleKey: targetNorm,
          sectionKey: nextSectionKey,
          title: cleanTitle,
          fields: [updatedField],
          visibleFields: [updatedField],
        });
      }
      return { ...prev, fields: flattenBuckets(nextBuckets) };
    });

    setExpandedKeys((prev) => new Set(prev).add(targetNorm));
  }

  function moveFieldWithinSection(bucketIdx: number, fieldId: string, delta: -1 | 1) {
    const copyBuckets = buckets.map((b) => ({ ...b, fields: [...b.fields] }));
    const bucket = copyBuckets[bucketIdx];
    if (!bucket) return;
    const visIdx = bucket.visibleFields.findIndex((f) => f.id === fieldId);
    const visTarget = visIdx + delta;
    if (visIdx < 0 || visTarget < 0 || visTarget >= bucket.visibleFields.length) return;

    const aId = bucket.visibleFields[visIdx].id;
    const bId = bucket.visibleFields[visTarget].id;
    const fullA = bucket.fields.findIndex((f) => f.id === aId);
    const fullB = bucket.fields.findIndex((f) => f.id === bId);
    if (fullA < 0 || fullB < 0) return;
    [bucket.fields[fullA], bucket.fields[fullB]] = [bucket.fields[fullB], bucket.fields[fullA]];
    onDraftChange((prev) => ({ ...prev, fields: flattenBuckets(copyBuckets) }));
  }

  function handleAddSection() {
    const title = newSectionTitle.trim();
    if (!title) {
      onFeedback({ type: 'error', msg: 'Enter a name for the new section.' });
      return;
    }
    const norm = normalizeSectionTitleKey(title);
    onAddExtraSection(title);

    if (newSectionFieldKey) {
      const targetField = draft.fields.find((f) => f.fieldKey === newSectionFieldKey);
      if (targetField) {
        moveFieldToSection(targetField.id, title);
        onFeedback({
          type: 'success',
          msg: `Created section "${title}" and moved "${defByKey.get(newSectionFieldKey)?.labelEn ?? newSectionFieldKey}" into it. Remember to click Save Draft.`,
        });
      }
    } else if (!buckets.some((b) => b.titleKey === norm)) {
      onFeedback({
        type: 'success',
        msg: `Added section "${title}" to your suggestions — move a field into it or select it when adding fields so it appears in Preview.`,
      });
    }

    setExpandedKeys((prev) => new Set(prev).add(norm));
    setNewSectionTitle('');
    setNewSectionFieldKey('');
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
              <span>Manage Form Sections ({buckets.length})</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Rename entire sections, reorder how tabs appear in Preview, add new sections, or move fields between sections.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Close Manage Sections"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {buckets.length === 0 ? (
            <div className="p-6 text-center text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded-lg">
              No fields in this draft yet. Add fields in <strong>1. Fields</strong> or via <strong>Browse All 3E Fields</strong>.
            </div>
          ) : (
            <div className="space-y-2.5">
              {buckets.map((bucket, sIdx) => {
                const isExpanded = expandedKeys.has(bucket.titleKey);
                const draftRename = renameDrafts[bucket.titleKey] ?? bucket.title;
                const isDirtyRename = draftRename.trim() !== '' && draftRename.trim() !== bucket.title;

                return (
                  <div
                    key={bucket.titleKey}
                    className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/40 dark:bg-slate-950/30 overflow-hidden"
                  >
                    <div className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
                      <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                        <button
                          type="button"
                          onClick={() => toggleExpand(bucket.titleKey)}
                          className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          aria-label={isExpanded ? 'Collapse section' : 'Expand section'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                        <span className="text-[11px] font-mono font-semibold text-slate-400 w-5">
                          {sIdx + 1}.
                        </span>
                        <input
                          type="text"
                          disabled={!isEditable}
                          value={draftRename}
                          onChange={(e) =>
                            setRenameDrafts((prev) => ({
                              ...prev,
                              [bucket.titleKey]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && isEditable && isDirtyRename) {
                              e.preventDefault();
                              renameSection(bucket);
                            }
                          }}
                          className="flex-1 min-w-[160px] px-2 py-1 text-xs font-medium text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded disabled:opacity-70"
                        />
                        {isEditable && isDirtyRename && (
                          <button
                            type="button"
                            onClick={() => renameSection(bucket)}
                            className="px-2.5 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] shrink-0"
                          >
                            Apply
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-slate-500 font-mono">
                          {bucket.visibleFields.length} field{bucket.visibleFields.length === 1 ? '' : 's'}
                        </span>
                        {isEditable && (
                          <div className="flex items-center border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
                            <button
                              type="button"
                              disabled={sIdx === 0}
                              onClick={() => moveSection(sIdx, -1)}
                              className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                              title="Move section up"
                              aria-label={`Move ${bucket.title} up`}
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={sIdx === buckets.length - 1}
                              onClick={() => moveSection(sIdx, 1)}
                              className="p-1 text-slate-500 border-l border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                              title="Move section down"
                              aria-label={`Move ${bucket.title} down`}
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
                        {bucket.visibleFields.length === 0 ? (
                          <div className="px-4 py-2.5 text-[11px] text-slate-400">
                            No visible fields in this section.
                          </div>
                        ) : (
                          bucket.visibleFields.map((f, fIdx) => {
                            const lbl = f.overrideLabelEn || defByKey.get(f.fieldKey)?.labelEn || f.fieldKey;
                            return (
                              <div
                                key={f.id}
                                className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                              >
                                <div className="flex items-center gap-2 min-w-[180px] flex-1">
                                  {isEditable && (
                                    <div className="flex items-center gap-0.5 text-slate-400">
                                      <button
                                        type="button"
                                        disabled={fIdx === 0}
                                        onClick={() => moveFieldWithinSection(sIdx, f.id, -1)}
                                        className="p-0.5 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-25"
                                        title="Move field up"
                                      >
                                        <ArrowUp className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={fIdx === bucket.visibleFields.length - 1}
                                        onClick={() => moveFieldWithinSection(sIdx, f.id, 1)}
                                        className="p-0.5 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-25"
                                        title="Move field down"
                                      >
                                        <ArrowDown className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                                      {lbl}
                                    </div>
                                    <div className="text-[10px] font-mono text-slate-400">
                                      {f.fieldKey}
                                    </div>
                                  </div>
                                </div>

                                <label className="flex items-center gap-1.5 text-[11px] text-slate-500 shrink-0">
                                  <span>Section</span>
                                  <select
                                    disabled={!isEditable}
                                    value={bucket.title}
                                    onChange={(e) => moveFieldToSection(f.id, e.target.value)}
                                    className="px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 max-w-[200px] disabled:opacity-60"
                                  >
                                    {allSectionTitles.map((st) => (
                                      <option key={st} value={st}>
                                        {st}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {emptyCustomSections.map((title) => (
                <div
                  key={`empty-${normalizeSectionTitleKey(title)}`}
                  className="px-3 py-2.5 border border-dashed border-slate-300 dark:border-slate-700 rounded-lg bg-slate-50/50 dark:bg-slate-950/20 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500"
                >
                  <div>
                    <span className="font-medium text-slate-700 dark:text-slate-300">{title}</span>
                    <span className="ml-2 text-slate-400">(0 fields — hidden in Preview until a field is moved here)</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add New Section */}
          {isEditable && (
            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-2.5">
              <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <FolderPlus className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
                <span>Add New Section</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">New Section Name</span>
                  <input
                    type="text"
                    value={newSectionTitle}
                    onChange={(e) => setNewSectionTitle(e.target.value)}
                    placeholder="e.g. Tax & UBO Details"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddSection();
                      }
                    }}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">Move Field Into It (Optional)</span>
                  <select
                    value={newSectionFieldKey}
                    onChange={(e) => setNewSectionFieldKey(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                  >
                    <option value="">Leave empty for now</option>
                    {availableVisibleFields.map((f) => (
                      <option key={f.id} value={f.fieldKey}>
                        {(f.overrideLabelEn || defByKey.get(f.fieldKey)?.labelEn || f.fieldKey)} ({f.sectionTitle})
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={handleAddSection}
                  className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47] whitespace-nowrap"
                >
                  Add Section
                </button>
              </div>
              <p className="text-[10px] text-slate-500">
                Empty sections are saved as suggestions while editing and appear in Preview once at least one field is placed inside them.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs bg-slate-50/70 dark:bg-slate-950/40">
          <span className="text-slate-500">
            Changes update your current draft immediately. Click <strong>Save Draft</strong> when finished.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 font-medium bg-[#1E3A5F] text-white rounded-md hover:bg-[#162b47]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
