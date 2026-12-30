import {
  AlertTriangle,
  Award,
  CheckCircle2,
  FileText,
  FolderSearch,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';

interface SpItem {
  id: string;
  name: string;
  isFolder: boolean;
  sizeBytes: number;
  webUrl?: string;
  lastModifiedDateTime?: string;
  folderPath: string;
}

interface ProposalSummary {
  id: string;
  referenceNumber: string;
  title: string;
  clientName: string;
  practiceArea: string;
  currency: string;
  status: string;
  calculation?: { totalEffectiveFee: number | null };
  updatedAt: string;
}

export function ProposalPrecedentsView({ activeUserId }: { activeUserId: string }) {
  const [query, setQuery] = useState('');
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [spItems, setSpItems] = useState<SpItem[]>([]);
  const [approvedFolders, setApprovedFolders] = useState<string[]>([]);
  const [baseFolder, setBaseFolder] = useState('Proposal Templates & Toolkit/Precedent Proposals');
  const [activeFolder, setActiveFolder] = useState('');
  const [spNotice, setSpNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadPrecedents = useCallback(async (q?: string, folder?: string) => {
    setLoading(true);
    setSpNotice(null);
    try {
      const [pRes, spRes] = await Promise.all([
        apiRequest<{ proposals: ProposalSummary[] }>(
          `/api/proposals?filter=precedents${q ? `&q=${encodeURIComponent(q)}` : ''}`,
          activeUserId
        ),
        q
          ? apiRequest<{ ok: boolean; items: SpItem[]; baseFolder?: string; error?: string }>(
              `/api/proposal-sharepoint/search?q=${encodeURIComponent(q)}${folder ? `&path=${encodeURIComponent(folder)}` : ''}`,
              activeUserId
            )
          : apiRequest<{ ok: boolean; items: SpItem[]; baseFolder?: string; approvedFolders?: string[]; error?: string }>(
              `/api/proposal-sharepoint/browse${folder ? `?path=${encodeURIComponent(folder)}` : ''}`,
              activeUserId
            ),
      ]);
      setProposals(pRes.proposals ?? []);
      setSpItems(spRes.items ?? []);
      if (spRes.baseFolder) setBaseFolder(spRes.baseFolder);
      if ('approvedFolders' in spRes && Array.isArray(spRes.approvedFolders)) {
        setApprovedFolders(spRes.approvedFolders);
      }
      if (!spRes.ok && spRes.error) setSpNotice(spRes.error);
    } catch (err) {
      setSpNotice((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeUserId]);

  useEffect(() => {
    void loadPrecedents();
  }, [loadPrecedents]);

  const crumbs = activeFolder ? activeFolder.split('/').filter(Boolean) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Proposal Precedents</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Search historical fee proposals and SharePoint library (<span className="font-mono">{baseFolder}</span>).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void loadPrecedents(query, activeFolder)}
              placeholder="Search proposals or SharePoint..."
              className="pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-72"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadPrecedents(query, activeFolder)}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#1E3A5F] text-white hover:bg-[#162b47] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Search</span>
          </button>
        </div>
      </div>

      {/* Breadcrumb bar when browsing subfolders */}
      {crumbs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
          <button
            type="button"
            onClick={() => { setActiveFolder(''); setQuery(''); void loadPrecedents('', ''); }}
            className="text-sky-700 dark:text-sky-400 hover:underline font-medium"
          >
            Precedent Proposals
          </button>
          {crumbs.map((seg, idx) => {
            const targetPath = crumbs.slice(0, idx + 1).join('/');
            return (
              <span key={targetPath} className="inline-flex items-center gap-1.5">
                <span>/</span>
                <button
                  type="button"
                  onClick={() => { setActiveFolder(targetPath); setQuery(''); void loadPrecedents('', targetPath); }}
                  className={idx === crumbs.length - 1 ? 'font-semibold text-slate-900 dark:text-slate-100' : 'text-sky-700 dark:text-sky-400 hover:underline'}
                >
                  {seg}
                </button>
              </span>
            );
          })}
        </div>
      )}

      {approvedFolders.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => { setActiveFolder(''); setQuery(''); void loadPrecedents('', ''); }}
            className={`px-2.5 py-1 text-xs rounded-md border ${
              !activeFolder
                ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
            }`}
          >
            All Folders
          </button>
          {approvedFolders.slice(0, 18).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => { setActiveFolder(f); setQuery(''); void loadPrecedents('', f); }}
              className={`px-2.5 py-1 text-xs rounded-md border ${
                activeFolder === f || activeFolder.startsWith(`${f}/`)
                  ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <FileText className="w-4 h-4 text-[#B8934A]" />
            <span>Historical Fee Proposals ({proposals.length})</span>
          </div>
          {proposals.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No matching historical proposals yet.</p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-96 overflow-y-auto">
              {proposals.map((p) => (
                <div key={p.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {p.referenceNumber} · {p.title}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {p.clientName} · {p.practiceArea} · {p.status.toUpperCase()}
                    </div>
                  </div>
                  <div className="text-xs font-mono text-slate-700 dark:text-slate-300 shrink-0">
                    {p.calculation?.totalEffectiveFee !== null && p.calculation?.totalEffectiveFee !== undefined
                      ? `${p.currency} ${Math.round(p.calculation.totalEffectiveFee).toLocaleString('en-US')}`
                      : 'Restricted'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <FolderSearch className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <span>SharePoint Proposal Library ({spItems.length})</span>
          </div>
          {spNotice && (
            <div className="p-2.5 rounded border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{spNotice}</span>
            </div>
          )}
          {spItems.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No SharePoint precedent files found for this filter.</p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-96 overflow-y-auto">
              {spItems.map((it) => (
                <div key={it.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {it.isFolder ? '📁 ' : '📄 '}{it.name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{it.folderPath}</div>
                  </div>
                  {it.isFolder ? (
                    <button
                      type="button"
                      onClick={() => {
                        const next = activeFolder ? `${activeFolder}/${it.name}` : it.name;
                        setActiveFolder(next);
                        void loadPrecedents('', next);
                      }}
                      className="text-[11px] text-sky-700 dark:text-sky-400 hover:underline shrink-0"
                    >
                      Open
                    </button>
                  ) : it.webUrl ? (
                    <a
                      href={it.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-sky-700 dark:text-sky-400 hover:underline shrink-0"
                    >
                      View
                    </a>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface CredentialItem {
  id: string;
  format: 'named_case_study' | 'anonymized_case_study' | 'named_short_form' | 'anonymized_short_form';
  title: string;
  clientName: string | null;
  clientDisclosureConfirmed: boolean;
  practiceArea: string;
  jurisdiction: string;
  matterValue: string | null;
  yearCompleted: number | null;
  contentBody: string;
  status: string;
  aiAssisted: boolean;
  createdByName: string;
  approvedByName: string | null;
}

export function ExperienceCredentialsView({ activeUserId }: { activeUserId: string }) {
  const [items, setItems] = useState<CredentialItem[]>([]);
  const [canReview, setCanReview] = useState(false);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [format, setFormat] = useState<CredentialItem['format']>('anonymized_case_study');
  const [title, setTitle] = useState('');
  const [clientName, setClientName] = useState('');
  const [disclosureOk, setDisclosureOk] = useState(false);
  const [practiceArea, setPracticeArea] = useState('Corporate');
  const [jurisdiction, setJurisdiction] = useState('UAE');
  const [summaryInput, setSummaryInput] = useState('');
  const [contentBody, setContentBody] = useState('');
  const [aiDrafted, setAiDrafted] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ credentials: CredentialItem[]; canReview: boolean }>(
        `/api/credentials${search ? `?q=${encodeURIComponent(search)}` : ''}`,
        activeUserId
      );
      setItems(res.credentials ?? []);
      setCanReview(Boolean(res.canReview));
    } catch (err) {
      setFeedback((err as Error).message);
    }
  }, [activeUserId, search]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAiDraft() {
    if (!summaryInput.trim()) {
      setFeedback('Enter a brief matter summary first for AI drafting.');
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ draft: { title: string; contentBody: string; reviewNotice: string } }>(
        '/api/credentials/ai-draft',
        activeUserId,
        {
          method: 'POST',
          body: JSON.stringify({ format, practiceArea, jurisdiction, clientName, matterSummary: summaryInput }),
        }
      );
      setTitle(res.draft.title);
      setContentBody(res.draft.contentBody);
      setAiDrafted(true);
      setFeedback(res.draft.reviewNotice);
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveCredential(submitForReview: boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest('/api/credentials', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          format,
          title,
          clientName,
          clientDisclosureConfirmed: disclosureOk,
          practiceArea,
          jurisdiction,
          contentBody,
          aiAssisted: aiDrafted,
          submitForReview,
        }),
      });
      setShowForm(false);
      setTitle('');
      setContentBody('');
      setSummaryInput('');
      setClientName('');
      setDisclosureOk(false);
      setAiDrafted(false);
      setFeedback(submitForReview ? 'Submitted for reviewer approval.' : 'Saved as draft.');
      await load();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reviewItem(id: string, decision: 'approved' | 'returned') {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/credentials/${id}/review`, activeUserId, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setFeedback(`Credential marked ${decision}.`);
      await load();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Experience &amp; Credentials</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Named and anonymized case studies with AI drafting assist and immutable reviewer approvals.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter credentials..."
            className="px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-52"
          />
          <button
            type="button"
            onClick={() => setShowForm((s) => !s)}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#1E3A5F] text-white hover:bg-[#162b47]"
          >
            {showForm ? 'Close Form' : 'New Credential'}
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-md border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-xs text-sky-900 dark:text-sky-200">
          {feedback}
        </div>
      )}

      {showForm && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">Format</label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as CredentialItem['format'])}
                className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="anonymized_case_study">Anonymized Case Study</option>
                <option value="named_case_study">Named Case Study</option>
                <option value="anonymized_short_form">Anonymized Short Form</option>
                <option value="named_short_form">Named Short Form</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">Practice Area</label>
              <input
                value={practiceArea}
                onChange={(e) => setPracticeArea(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">Jurisdiction</label>
              <input
                value={jurisdiction}
                onChange={(e) => setJurisdiction(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          {format.startsWith('named') && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
              <input
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Client Name (only with confirmed consent)"
                className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={disclosureOk}
                  onChange={(e) => setDisclosureOk(e.target.checked)}
                />
                <span>Explicit client disclosure permission confirmed</span>
              </label>
            </div>
          )}

          <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Matter Summary (for optional AI draft assist)
            </label>
            <textarea
              value={summaryInput}
              onChange={(e) => setSummaryInput(e.target.value)}
              rows={2}
              placeholder="Briefly describe the transaction/dispute without confidential staff costs..."
              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAiDraft()}
              className="px-3 py-1.5 text-xs font-medium rounded border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Draft with AI</span>
            </button>
          </div>

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Credential Title"
            className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
          <textarea
            value={contentBody}
            onChange={(e) => setContentBody(e.target.value)}
            rows={4}
            placeholder="Final case study / short-form copy..."
            className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveCredential(false)}
              className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700"
            >
              Save Draft
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveCredential(true)}
              className="px-3 py-1.5 text-xs font-medium rounded bg-[#1E3A5F] text-white"
            >
              Submit for Approval
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {items.length === 0 ? (
          <div className="col-span-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-xs text-slate-500">
            No Experience &amp; Credentials records yet. Create your first draft above.
          </div>
        ) : (
          items.map((it) => (
            <div key={it.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Award className="w-3.5 h-3.5 text-[#B8934A]" />
                    <span>{it.title}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {it.format.replace(/_/g, ' ')} · {it.practiceArea} · {it.jurisdiction}
                  </div>
                </div>
                <span className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded ${
                  it.status === 'approved'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : it.status === 'pending_review'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}>
                  {it.status.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{it.contentBody}</p>
              <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500">
                <span>By {it.createdByName}{it.approvedByName ? ` · Approved by ${it.approvedByName}` : ''}</span>
                {canReview && it.status === 'pending_review' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reviewItem(it.id, 'returned')}
                      className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px]"
                    >
                      Return
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reviewItem(it.id, 'approved')}
                      className="px-2 py-1 rounded bg-emerald-700 text-white text-[11px] flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Approve</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
