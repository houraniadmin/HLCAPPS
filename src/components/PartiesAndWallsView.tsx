import { BookOpen, CheckCircle2, Lock, Plus, Shield } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, BootstrapPayload, formatGstDateTime } from '../lib/api';
import { PartiesDirectoryModule } from './PartiesDirectoryModule';

interface PartiesAndWallsViewProps {
  data: BootstrapPayload;
  onRefresh: () => void;
}

export function PartiesAndWallsView({ data, onRefresh }: PartiesAndWallsViewProps) {
  const showArabicFields = Boolean(data.complianceSettings.showArabicFields);
  type PartiesSubTab = 'parties' | 'walls' | 'synonyms';
  const [subTab, setSubTab] = useState<PartiesSubTab>(() => {
    try {
      const saved = window.localStorage.getItem('intake_parties_subtab') as PartiesSubTab | null;
      return saved === 'parties' || saved === 'walls' || saved === 'synonyms' ? saved : 'parties';
    } catch {
      return 'parties';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('intake_parties_subtab', subTab);
    } catch {
      // ignore
    }
  }, [subTab]);
  const [feedback, setFeedback] = useState<string | null>(null);

  // New Synonym
  const [synTerm, setSynTerm] = useState('');
  const [synVariants, setSynVariants] = useState('');

  // New Ethical Wall
  const [wallTitle, setWallTitle] = useState('');
  const [wallRequestId, setWallRequestId] = useState(data.requests[0]?.id ?? 'req-001');
  const [wallType, setWallType] = useState<'exclusionary' | 'inclusionary'>('exclusionary');
  const [wallReason, setWallReason] = useState('');
  const [wallEndDate, setWallEndDate] = useState('');
  const [excludedUserId, setExcludedUserId] = useState('usr-rp-01');

  async function handleAckWall(wallId: string) {
    await apiRequest(`/api/walls/${wallId}/acknowledge`, data.activeUser.id, { method: 'POST' });
    setFeedback('Ethical wall acknowledgement and client IP recorded in audit log.');
    onRefresh();
  }

  async function handleCreateWall() {
    await apiRequest('/api/walls', data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({
        requestId: wallRequestId,
        title: wallTitle,
        wallType,
        reason: wallReason,
        endDate: wallEndDate || undefined,
        excludedUserIds: wallType === 'exclusionary' ? [excludedUserId] : [],
        memberUserIds: wallType === 'inclusionary' ? [data.activeUser.id, excludedUserId] : [],
      }),
    });
    setWallTitle('');
    setWallReason('');
    setWallEndDate('');
    setFeedback(
      data.iManageConfig?.mode === 'deactivated'
        ? 'Ethical wall created and enforced via PostgreSQL RLS (external iManage sync deferred).'
        : 'Ethical wall created and enforcement verified in PostgreSQL RLS & iManage.'
    );
    onRefresh();
  }

  async function handleAddSynonym() {
    await apiRequest('/api/config/synonyms', data.activeUser.id, {
      method: 'POST',
      body: JSON.stringify({
        term: synTerm,
        variants: synVariants,
        category: showArabicFields ? 'arabic_transliteration' : 'entity_alias',
      }),
    });
    setSynTerm('');
    setSynVariants('');
    setFeedback('Approved synonym / transliteration added to Conflicts Library.');
    onRefresh();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Parties, Ethical Walls & Synonym Library
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {showArabicFields
              ? 'Canonical bilingual party records, UBO trees (≥25% + senior official fallback), PostgreSQL RLS & iManage-enforced barriers, and Arabic transliteration library.'
              : 'Canonical party records, UBO trees (≥25% + senior official fallback), PostgreSQL RLS & iManage-enforced barriers, and synonym library.'}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              ['parties', `Parties & Corporate Trees (${data.parties.filter((p) => !p.isMerged).length})`],
              ['walls', `Ethical Walls (${data.ethicalWalls.length})`],
              ['synonyms', `Synonym Library (${data.synonyms.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                subTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded text-xs text-emerald-800 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {subTab === 'parties' && (
        <PartiesDirectoryModule
          data={data}
          onRefresh={onRefresh}
          onFeedback={(msg) => setFeedback(msg)}
        />
      )}

      {subTab === 'walls' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-4">
            {data.ethicalWalls.map((wall) => (
              <div
                key={wall.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                      <h3 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                        {wall.title}
                      </h3>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      Type: <strong className="uppercase">{wall.wallType}</strong> · Status:{' '}
                      <strong className="uppercase text-emerald-700 dark:text-emerald-400">{wall.status}</strong> · Approved by {wall.approvedBy}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400 font-mono">
                      Window: {wall.startDate} → {wall.endDate ?? 'Open-ended'}
                      {wall.enforcementVerifiedAt && ` · Verified: ${formatGstDateTime(wall.enforcementVerifiedAt)}`}
                    </div>
                  </div>
                  <span className="text-xs font-mono text-emerald-700 dark:text-emerald-400 flex items-center gap-1 shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {wall.imanageEnforced
                        ? wall.imanageVerificationReceipt
                        : data.iManageConfig?.mode === 'deactivated'
                          ? 'RLS Enforced (iManage Deferred)'
                          : 'Pending Sync'}
                    </span>
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300">{wall.reason}</p>

                <div className="text-xs text-slate-500 space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap gap-4">
                    <div>
                      Excluded Users ({wall.excludedUserIds.length}):{' '}
                      <span className="font-medium text-red-600 dark:text-red-400">
                        {wall.excludedUserIds
                          .map((id) => data.personas.find((u) => u.id === id)?.name ?? id)
                          .join(', ') || 'None'}
                      </span>
                    </div>
                    {wall.memberUserIds.length > 0 && (
                      <div>
                        Included Team ({wall.memberUserIds.length}):{' '}
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">
                          {wall.memberUserIds
                            .map((id) => data.personas.find((u) => u.id === id)?.name ?? id)
                            .join(', ')}
                        </span>
                      </div>
                    )}
                  </div>
                  <div>
                    Acknowledgements ({wall.acknowledgements.length}):{' '}
                    {wall.acknowledgements.length === 0
                      ? 'None yet'
                      : wall.acknowledgements
                          .map(
                            (a) =>
                              `${a.userName} (${formatGstDateTime(a.acknowledgedAt)}${a.acknowledgementIp ? ` · IP ${a.acknowledgementIp}` : ''})`
                          )
                          .join('; ')}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => handleAckWall(wall.id)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Record My Wall Acknowledgement
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 h-fit">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Lock className="w-4 h-4" />
              <span>Create Ethical Wall</span>
            </h3>
            <p className="text-xs text-slate-500">
              Exclusionary walls override every role including IT Admin and Management Committee via PostgreSQL RLS.
            </p>
            <input
              type="text"
              value={wallTitle}
              onChange={(e) => setWallTitle(e.target.value)}
              placeholder="Wall title"
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
            <select
              value={wallRequestId}
              onChange={(e) => setWallRequestId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              {data.requests.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.referenceNumber} - {r.title.slice(0, 35)}
                </option>
              ))}
            </select>
            <select
              value={wallType}
              onChange={(e) => setWallType(e.target.value as 'exclusionary' | 'inclusionary')}
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              <option value="exclusionary">Exclusionary (Block listed users)</option>
              <option value="inclusionary">Inclusionary (Allow only team)</option>
            </select>
            <select
              value={excludedUserId}
              onChange={(e) => setExcludedUserId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            >
              {data.personas.map((u) => (
                <option key={u.id} value={u.id}>
                  {wallType === 'exclusionary' ? 'Exclude' : 'Include'}: {u.name} ({u.roleLabel})
                </option>
              ))}
            </select>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Optional End Date</label>
              <input
                type="date"
                value={wallEndDate}
                onChange={(e) => setWallEndDate(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
              />
            </div>
            <textarea
              rows={2}
              value={wallReason}
              onChange={(e) => setWallReason(e.target.value)}
              placeholder="Reason & legal conflict basis..."
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
            <button
              type="button"
              disabled={!wallTitle.trim() || !wallReason.trim()}
              onClick={handleCreateWall}
              className="w-full py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded"
            >
              Enforce & Verify Wall
            </button>
          </div>
        </div>
      )}

      {subTab === 'synonyms' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
            {data.synonyms.map((syn) => (
              <div key={syn.id} className="p-4 flex items-center justify-between gap-4 text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <BookOpen className="w-3.5 h-3.5 text-slate-400" />
                    <span>{syn.term}</span>
                    <span className="font-mono text-slate-400">({syn.category})</span>
                  </div>
                  <div className="mt-1 text-slate-600 dark:text-slate-300">
                    Variants: {(showArabicFields ? syn.variants : syn.variants.filter((v) => !/[\u0600-\u06FF]/.test(v))).join(' · ') || '-'}
                  </div>
                </div>
                <span className="text-slate-500">Approved: {syn.approvedBy}</span>
              </div>
            ))}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 h-fit">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Plus className="w-4 h-4" />
              <span>Add Approved Synonym / Transliteration</span>
            </h3>
            <input
              type="text"
              value={synTerm}
              onChange={(e) => setSynTerm(e.target.value)}
              placeholder="Canonical term (e.g. Al Noor)"
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
            <input
              type="text"
              value={synVariants}
              onChange={(e) => setSynVariants(e.target.value)}
              placeholder={showArabicFields ? 'Comma variants (e.g. Al-Noor, النور)' : 'Comma variants (e.g. Al-Noor, ANCP)'}
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
            />
            <button
              type="button"
              disabled={!synTerm.trim() || !synVariants.trim()}
              onClick={handleAddSynonym}
              className="w-full py-2 text-xs font-medium bg-[#1E3A5F] text-white rounded"
            >
              Add to Conflicts Library
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
