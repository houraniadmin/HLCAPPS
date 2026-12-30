import { BookOpenCheck, Plus, ToggleLeft, ToggleRight } from 'lucide-react';
import { useState } from 'react';
import { userHasAnyRole } from '../lib/roles';
import { apiRequest, BootstrapPayload } from '../lib/api';
import type { SynonymEntry } from '../types/domain';

interface SynonymLibraryModuleProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

export function SynonymLibraryModule({ data, onRefresh }: SynonymLibraryModuleProps) {
  const canEdit = userHasAnyRole(data.activeUser, [
    'conflicts_analyst',
    'conflicts_counsel',
    'compliance_mlro',
    'general_counsel',
    'it_admin',
  ]);

  const showArabicFields = Boolean(data.complianceSettings.showArabicFields);
  const [term, setTerm] = useState('');
  const [variants, setVariants] = useState('');
  const [category, setCategory] = useState<SynonymEntry['category']>(
    showArabicFields ? 'arabic_transliteration' : 'entity_alias'
  );
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const maxVer = Math.max(1, ...data.synonyms.map((s) => s.version ?? 1));

  async function addSynonym() {
    setFeedback(null);
    setBusy(true);
    try {
      await apiRequest('/api/config/synonyms', data.activeUser.id, {
        method: 'POST',
        body: JSON.stringify({ term, variants, category }),
      });
      setTerm('');
      setVariants('');
      setFeedback({ type: 'success', msg: 'Added versioned synonym entry to PostgreSQL.' });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(syn: SynonymEntry) {
    setFeedback(null);
    setBusy(true);
    try {
      await apiRequest(`/api/config/synonyms/${syn.id}`, data.activeUser.id, {
        method: 'PATCH',
        body: JSON.stringify({ active: !syn.active }),
      });
      setFeedback({ type: 'success', msg: `Updated ${syn.term} (version incremented).` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', msg: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <BookOpenCheck className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <span>
              {showArabicFields
                ? 'Versioned Synonym, Abbreviation & Arabic Transliteration Library'
                : 'Versioned Synonym & Abbreviation Library'}
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Library Version: <span className="font-mono font-semibold">syn-v{maxVer}</span> · Every conflicts snapshot logs exact synonyms applied.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-3 py-2 text-xs rounded border ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-300 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {canEdit && (
        <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
          <input
            type="text"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Base term (e.g. Al Maktoum)"
            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
          />
          <input
            type="text"
            value={variants}
            onChange={(e) => setVariants(e.target.value)}
            placeholder={
              showArabicFields
                ? 'Variants comma-separated (المكتوم, Almaktoum)'
                : 'Variants comma-separated (e.g. Almaktoum, Al-Maktoum)'
            }
            className="md:col-span-2 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
          />
          <div className="flex gap-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as SynonymEntry['category'])}
              className="flex-1 px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
            >
              {showArabicFields && (
                <option value="arabic_transliteration">Arabic Transliteration</option>
              )}
              <option value="abbreviation">Abbreviation</option>
              <option value="legal_suffix">Legal Suffix</option>
              <option value="entity_alias">Entity Alias</option>
            </select>
            <button
              type="button"
              disabled={busy || !term.trim()}
              onClick={addSynonym}
              className="px-3 py-1.5 bg-[#1E3A5F] text-white rounded font-medium flex items-center gap-1 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
            <tr>
              <th className="py-2 pr-3">Term</th>
              <th className="py-2 pr-3">{showArabicFields ? 'Approved Variants / Arabic' : 'Approved Variants'}</th>
              <th className="py-2 pr-3">Category</th>
              <th className="py-2 pr-3">Ver</th>
              <th className="py-2 pr-3">Approved By</th>
              <th className="py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {data.synonyms.map((s) => (
              <tr key={s.id} className={!s.active ? 'opacity-50' : ''}>
                <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100">{s.term}</td>
                <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-300">
                  {(showArabicFields ? s.variants : s.variants.filter((v) => !/[\u0600-\u06FF]/.test(v))).join(' · ') || '—'}
                </td>
                <td className="py-2.5 pr-3 font-mono text-[11px]">
                  {!showArabicFields && s.category === 'arabic_transliteration'
                    ? 'transliteration'
                    : s.category.replace(/_/g, ' ')}
                </td>
                <td className="py-2.5 pr-3 font-mono">v{s.version ?? 1}</td>
                <td className="py-2.5 pr-3 text-slate-500">{s.approvedBy}</td>
                <td className="py-2.5">
                  <button
                    type="button"
                    disabled={!canEdit || busy}
                    onClick={() => toggleActive(s)}
                    className="flex items-center gap-1 text-[11px] font-medium disabled:opacity-50"
                  >
                    {s.active ? (
                      <>
                        <ToggleRight className="w-4 h-4 text-emerald-600" />
                        <span className="text-emerald-700 dark:text-emerald-400">Active</span>
                      </>
                    ) : (
                      <>
                        <ToggleLeft className="w-4 h-4 text-slate-400" />
                        <span className="text-slate-500">Retired</span>
                      </>
                    )}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
