import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Maximize2,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatGstDateTime } from '../lib/api';
import type { BridgerHitDossier, ScreeningHitDetails, ScreeningMatchDisposition } from '../types/domain';

export interface ReviewableScreeningHit {
  id: string;
  subjectName?: string;
  matchedName: string;
  listSource: string;
  listName?: string;
  score: number;
  evidenceSummary: string;
  suggestedDisposition?: ScreeningMatchDisposition;
  disposition?: ScreeningMatchDisposition;
  dispositionReason?: string;
  aiRelevanceSummary?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  details?: ScreeningHitDetails;
  groupedCount?: number;
  groupedVariants?: Array<{ id: string; matchedName: string; entityUniqueId?: string; score: number }>;
}

const PAGE_SIZE = 50;

function computeDedupeKey(hit: ReviewableScreeningHit): string {
  const norm = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const listKey = norm(hit.details?.listName || hit.listSource);
  const nameKey = norm(hit.matchedName);
  const countryKey = norm(hit.details?.country || hit.details?.nationality);
  const idKey = norm(hit.details?.entityUniqueId || hit.details?.referenceNumber);
  if (idKey) return `id:${listKey}:${idKey}`;
  return `txt:${norm(hit.subjectName)}:${listKey}:${nameKey}:${countryKey}:${hit.score}:${norm(hit.details?.reasonListed)}`;
}

function buildGroupedHits(hits: ReviewableScreeningHit[]): ReviewableScreeningHit[] {
  const buckets = new Map<string, ReviewableScreeningHit[]>();
  for (const h of hits) {
    const key = computeDedupeKey(h);
    const list = buckets.get(key);
    if (list) list.push(h);
    else buckets.set(key, [h]);
  }
  const out: ReviewableScreeningHit[] = [];
  for (const list of buckets.values()) {
    const sorted = [...list].sort((a, b) => b.score - a.score);
    const primary = sorted[0];
    if (sorted.length === 1) {
      out.push(primary);
    } else {
      out.push({
        ...primary,
        groupedCount: sorted.length,
        groupedVariants: sorted.map((v) => ({
          id: v.id,
          matchedName: v.matchedName,
          entityUniqueId: v.details?.entityUniqueId,
          score: v.score,
        })),
      });
    }
  }
  return out;
}

interface SharedDispositionProps {
  canDisposition?: boolean;
  dispositionBusy?: boolean;
  defaultReason?: string;
  onDisposition?: (
    hit: ReviewableScreeningHit,
    disposition: ScreeningMatchDisposition,
    reason: string
  ) => void;
  onLookupRelatedEntity?: (entityName: string) => Promise<ReviewableScreeningHit[]>;
}

export interface ScreeningHitsReviewMeta {
  title?: string;
  subtitle?: string;
  correlationId?: string;
  environment?: string;
  searchName?: string;
  recordsProcessed?: number;
  writeResultsToDatabase?: boolean;
  listsChecked?: string[];
  auditStoredRef?: string;
}

function scoreTone(score: number, disposition?: ScreeningMatchDisposition) {
  if (disposition === 'false_positive') {
    return {
      bar: 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40',
      scoreText: 'text-slate-600 dark:text-slate-400',
      icon: 'text-slate-400',
    };
  }
  if (disposition === 'true_match' || score >= 90) {
    return {
      bar: 'border-red-200 dark:border-red-900/70 bg-red-50/35 dark:bg-red-950/15',
      scoreText: 'text-red-700 dark:text-red-400',
      icon: 'text-red-600 dark:text-red-400',
    };
  }
  return {
    bar: 'border-amber-200/90 dark:border-amber-900/60 bg-amber-50/25 dark:bg-amber-950/10',
    scoreText: 'text-amber-700 dark:text-amber-400',
    icon: 'text-amber-600 dark:text-amber-400',
  };
}

function formatDispositionLabel(disposition?: ScreeningMatchDisposition): string {
  if (disposition === 'false_positive') return 'False Positive';
  if (disposition === 'true_match') return 'True Match';
  if (disposition === 'unresolved') return 'Unresolved';
  return 'Pending Review';
}

function isSafeHttpUrl(val?: string): boolean {
  return Boolean(val && /^https?:\/\//i.test(val.trim()));
}

function ProfileSilhouette({ imageUrl, alt }: { imageUrl?: string; alt: string }) {
  const safeImg = imageUrl && isSafeHttpUrl(imageUrl) ? imageUrl : undefined;
  return (
    <div className="w-[104px] h-[126px] shrink-0 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 flex items-center justify-center">
      {safeImg ? (
        <img
          src={safeImg}
          alt={alt}
          className="w-full h-full object-cover"
          referrerPolicy="no-referrer"
        />
      ) : (
        <div
          className="w-full h-full bg-slate-200 dark:bg-slate-800 flex items-end justify-center overflow-hidden"
          title="No photo provided by Bridger Insight XG SOAP 12.1 API"
        >
          <svg viewBox="0 0 100 115" className="w-20 h-24 text-slate-500 dark:text-slate-600" fill="currentColor" aria-hidden="true">
            <circle cx="50" cy="36" r="21" />
            <path d="M12 115 C12 80, 29 63, 50 63 C71 63, 88 80, 88 115 Z" />
          </svg>
        </div>
      )}
    </div>
  );
}

function BridgerDossierSection({
  title,
  count,
  defaultOpen = true,
  children,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-[#1E3A5F] dark:hover:text-sky-300"
      >
        <span>
          {title}
          {count !== undefined ? ` (${count})` : ''}
        </span>
        <span className="text-[#2B6CB0] dark:text-sky-400 text-[9px] leading-none">
          {open ? '▼' : '▶'}
        </span>
      </button>
      {open && (
        <div className="overflow-x-auto bg-white dark:bg-slate-950/90">
          {children}
        </div>
      )}
    </div>
  );
}

function extractSourceMatchTokens(sourceText?: string): string[] {
  if (!sourceText) return [];
  const prefixMatch = sourceText.match(/^([A-Z]{2})-/);
  const tokens: string[] = [];
  if (prefixMatch) {
    const code = prefixMatch[1].toLowerCase();
    tokens.push(`.${code}/`, `.${code}?`, `gov.${code}`);
  }
  const words = sourceText
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !['list', 'domestic', 'national', 'ministry', 'affairs', 'information', 'committee'].includes(w));
  tokens.push(...words.slice(0, 6));
  return [...new Set(tokens)];
}

type DrilldownTarget =
  | { kind: 'segment'; segment: NonNullable<BridgerHitDossier['segments']>[number] }
  | { kind: 'relationship'; relationship: NonNullable<BridgerHitDossier['relationships']>[number] };

function DossierDrilldownPopup({
  target,
  parentDossier,
  parentHit,
  onClose,
  onLookupRelatedEntity,
}: {
  target: DrilldownTarget;
  parentDossier: BridgerHitDossier;
  parentHit: ReviewableScreeningHit;
  onClose: () => void;
  onLookupRelatedEntity?: (entityName: string) => Promise<ReviewableScreeningHit[]>;
}) {
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupHits, setLookupHits] = useState<ReviewableScreeningHit[] | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    setLookupHits(null);
    setLookupError(null);
    setLookupBusy(false);
  }, [target]);

  const allSources = parentDossier.recordSources ?? [];
  const matchingSources = useMemo(() => {
    const sourceLabel = target.kind === 'segment' ? target.segment.source : target.relationship.source;
    const countryName = target.kind === 'segment' ? target.segment.country?.toLowerCase() : undefined;
    const tokens = extractSourceMatchTokens(sourceLabel);
    if (tokens.length === 0 && !countryName) return [];
    return allSources.filter((s) => {
      const hay = `${s.uri} ${s.source ?? ''} ${(s.subCategories ?? []).join(' ')}`.toLowerCase();
      if (sourceLabel && s.source && s.source.toLowerCase().includes(sourceLabel.toLowerCase().slice(0, 12))) return true;
      if (countryName && countryName.length >= 4 && hay.includes(countryName)) return true;
      return tokens.some((tok) => hay.includes(tok));
    });
  }, [allSources, target]);

  const sourcesToDisplay = matchingSources.length > 0 ? matchingSources : allSources;
  const headerName =
    target.kind === 'segment'
      ? `${parentDossier.inputName || parentHit.subjectName || parentHit.matchedName}`
      : target.relationship.entityName;

  async function runRelatedLookup(entityName: string) {
    if (!onLookupRelatedEntity) return;
    setLookupBusy(true);
    setLookupError(null);
    try {
      const res = await onLookupRelatedEntity(entityName);
      setLookupHits(res);
    } catch (err) {
      setLookupError((err as Error).message || 'Could not look up related entity in Bridger.');
    } finally {
      setLookupBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/55 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={target.kind === 'segment' ? 'Segment Source Details' : 'Relationship Details'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-slate-900 border-2 border-slate-500 dark:border-slate-600 shadow-2xl w-full max-w-4xl max-h-[86vh] flex flex-col overflow-hidden">
        {/* Bridger-style header bar */}
        <div className="px-3.5 py-2 bg-slate-600 dark:bg-slate-800 text-white flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate">
              {target.kind === 'segment' ? 'List Screening — Source Details' : 'List Screening — Relationship Details'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close detail popup"
            className="p-0.5 rounded hover:bg-white/15 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-3.5 py-1.5 bg-slate-100 dark:bg-slate-950 border-b border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100">
          {headerName}
          {target.kind === 'segment' && target.segment.country ? ` — ${target.segment.country}` : ''}
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-white dark:bg-slate-900 text-[11px]">
          {/* Profile Data summary */}
          <BridgerDossierSection title="Profile Data">
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              <ProfileSilhouette imageUrl={parentDossier.imageUrl} alt={headerName} />
              <table className="flex-1 w-full border-collapse border border-slate-300 dark:border-slate-700 text-[11px]">
                <tbody>
                  {target.kind === 'segment' ? (
                    <>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 w-36">Entity Type</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{parentDossier.entityType || '—'}</td>
                      </tr>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Name</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 space-y-0.5">
                          <div className="font-medium">{parentDossier.bestName || parentDossier.primaryName || parentHit.matchedName}</div>
                          {(parentDossier.akaNames ?? []).slice(0, 8).map((aka, idx) => (
                            <div key={`${aka.name}-${idx}`} dir="auto" className="text-slate-600 dark:text-slate-400">
                              {aka.name}
                              {(aka.scriptType || aka.category) ? ` (${[aka.category, aka.scriptType].filter(Boolean).join(', ')})` : ''}
                            </div>
                          ))}
                        </td>
                      </tr>
                      {parentDossier.ids && parentDossier.ids.length > 0 && (
                        <tr>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">ID Numbers</td>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[10.5px]">
                            {parentDossier.ids.map((i) => `${i.number}${i.label || i.type ? ` (${i.label || i.type})` : ''}`).join(', ')}
                          </td>
                        </tr>
                      )}
                      {parentDossier.addresses && parentDossier.addresses.length > 0 && (
                        <tr>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Address</td>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">
                            {parentDossier.addresses.map((a) => `${a.formatted}${a.type ? ` (${a.type})` : ''}`).join('; ')}
                          </td>
                        </tr>
                      )}
                      {parentDossier.nationalities && parentDossier.nationalities.length > 0 && (
                        <tr>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Nationality</td>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">
                            {parentDossier.nationalities.map((n) => `${n.value}${n.type ? ` (${n.type})` : ''}`).join(', ')}
                          </td>
                        </tr>
                      )}
                    </>
                  ) : (
                    <>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 w-40">Entity Name</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-semibold">{target.relationship.entityName}</td>
                      </tr>
                      {target.relationship.entityId && (
                        <tr>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Related Entity ID</td>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{target.relationship.entityId}</td>
                        </tr>
                      )}
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Relationship Group</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{target.relationship.group || '—'}</td>
                      </tr>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Relationship Type</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{target.relationship.type || '—'}</td>
                      </tr>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Ownership Percentage</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{target.relationship.ownershipPercentage || '—'}</td>
                      </tr>
                      <tr>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Segment</td>
                        <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{target.relationship.segments || '—'}</td>
                      </tr>
                      {target.relationship.source && (
                        <tr>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Source</td>
                          <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{target.relationship.source}</td>
                        </tr>
                      )}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </BridgerDossierSection>

          {/* Screening List */}
          {parentDossier.screeningList && (
            <BridgerDossierSection title="Screening List">
              <table className="w-full border-collapse border border-slate-300 dark:border-slate-700 text-[11px]">
                <tbody>
                  {parentDossier.screeningList.name && (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 w-44">Screening List Name</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{parentDossier.screeningList.name}</td>
                    </tr>
                  )}
                  {parentDossier.screeningList.fileBuild && (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">File Build</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{parentDossier.screeningList.fileBuild}</td>
                    </tr>
                  )}
                  {parentDossier.screeningList.entityCreated && (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Entity Created</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{parentDossier.screeningList.entityCreated}</td>
                    </tr>
                  )}
                  {target.kind === 'segment' && target.segment.dateModified ? (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Entity Last Updated</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{target.segment.dateModified}</td>
                    </tr>
                  ) : parentDossier.screeningList.entityLastUpdated ? (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Entity Last Updated</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono">{parentDossier.screeningList.entityLastUpdated}</td>
                    </tr>
                  ) : null}
                  {parentDossier.screeningList.position && (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Position</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{parentDossier.screeningList.position}</td>
                    </tr>
                  )}
                  {parentDossier.screeningList.entityStatus && (
                    <tr>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400">Entity Status</td>
                      <td className="px-2 py-1 border border-slate-300 dark:border-slate-700">{parentDossier.screeningList.entityStatus}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </BridgerDossierSection>
          )}

          {/* Segment details table */}
          {target.kind === 'segment' && (
            <BridgerDossierSection title="Segments">
              <table className="w-full border-collapse border border-slate-300 dark:border-slate-700 text-[11px]">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 text-left">
                    <th className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-medium w-32">Segment</th>
                    <th className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-medium w-44">Country</th>
                    <th className="px-2 py-1 border border-slate-300 dark:border-slate-700 font-medium">Source</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 align-top font-medium">{target.segment.segment}</td>
                    <td className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 align-top">{target.segment.country || '—'}</td>
                    <td className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 align-top space-y-0.5">
                      {target.segment.source && (
                        isSafeHttpUrl(target.segment.source) ? (
                          <a
                            href={target.segment.source}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#1d4ed8] dark:text-sky-400 underline break-all"
                          >
                            {target.segment.source}
                          </a>
                        ) : (
                          <div className="font-medium">{target.segment.source}</div>
                        )
                      )}
                      {target.segment.detail && <div className="text-slate-600 dark:text-slate-400">{target.segment.detail}</div>}
                      {target.segment.subCategories && target.segment.subCategories.length > 0 && (
                        <div className="text-[10.5px] text-slate-500">Sub-categories: {target.segment.subCategories.join(', ')}</div>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </BridgerDossierSection>
          )}

          {/* Optional live Bridger lookup for related entity */}
          {target.kind === 'relationship' && onLookupRelatedEntity && (
            <BridgerDossierSection title="Bridger Related Entity Lookup">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">
                    Run a live Bridger <code>ISearch/Search</code> query to fetch the full watchlist dossier for <strong>{target.relationship.entityName}</strong>.
                  </span>
                  <button
                    type="button"
                    disabled={lookupBusy}
                    onClick={() => void runRelatedLookup(target.relationship.entityName)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#1E3A5F] text-white text-[11px] font-medium rounded hover:bg-[#162d4b] disabled:opacity-50"
                  >
                    {lookupBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    <span>{lookupBusy ? 'Searching Bridger...' : 'Fetch Related Profile'}</span>
                  </button>
                </div>
                {lookupError && (
                  <div className="p-2 border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
                    {lookupError}
                  </div>
                )}
                {lookupHits && (
                  <ScreeningHitsList
                    hits={lookupHits}
                    emptyMessage={`No live watchlist hits returned for "${target.relationship.entityName}".`}
                    showOverlayButton={false}
                  />
                )}
              </div>
            </BridgerDossierSection>
          )}

          {/* Comments */}
          {parentDossier.comments && target.kind === 'segment' && (
            <BridgerDossierSection title="Comments">
              <div
                dir="auto"
                className="border border-slate-300 dark:border-slate-700 p-2.5 text-[11px] text-slate-800 dark:text-slate-200 whitespace-pre-line leading-relaxed break-words"
              >
                {parentDossier.comments}
              </div>
            </BridgerDossierSection>
          )}

          {/* Record Sources */}
          {sourcesToDisplay.length > 0 && (
            <BridgerDossierSection
              title={matchingSources.length > 0 ? 'Record Sources' : 'Parent Record Sources'}
              count={sourcesToDisplay.length}
            >
              <div className="border border-slate-300 dark:border-slate-700 p-2.5 max-h-56 overflow-y-auto space-y-1.5" dir="ltr">
                {sourcesToDisplay.map((src, idx) => (
                  <div key={`${src.uri}-${idx}`} className="break-all">
                    <a
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#1d4ed8] dark:text-sky-400 hover:underline inline-flex items-start gap-1"
                    >
                      <span>{src.uri}</span>
                      <ExternalLink className="w-3 h-3 shrink-0 mt-0.5 opacity-70" />
                    </a>
                    {src.source && (
                      <span className="ml-1.5 text-[10px] text-slate-500">({src.source})</span>
                    )}
                  </div>
                ))}
              </div>
            </BridgerDossierSection>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function BridgerProfileDossierView({
  dossier,
  hit,
  onLookupRelatedEntity,
}: {
  dossier: BridgerHitDossier;
  hit: ReviewableScreeningHit;
  onLookupRelatedEntity?: (entityName: string) => Promise<ReviewableScreeningHit[]>;
}) {
  const [drilldown, setDrilldown] = useState<DrilldownTarget | null>(null);
  const entityTypeMatches =
    Boolean(dossier.inputEntityType && dossier.entityType) &&
    dossier.inputEntityType!.toLowerCase() === dossier.entityType!.toLowerCase();
  const displayPrimaryName = dossier.bestName || dossier.primaryName || hit.matchedName;
  const akaList = dossier.akaNames ?? [];
  const sl = dossier.screeningList;
  const segments = dossier.segments ?? [];
  const relationships = dossier.relationships ?? [];
  const recordSources = dossier.recordSources ?? [];

  const cellBorder = 'border border-slate-300 dark:border-slate-700';

  return (
    <div className="border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden">
      {/* Top Banner matching Bridger Insight XG */}
      <div className="px-3 py-1.5 bg-slate-100 dark:bg-slate-900 border-b border-slate-300 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          {dossier.inputName || hit.subjectName || displayPrimaryName}
        </div>
        {dossier.profileId && (
          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
            Profile ID: <span className="font-semibold text-slate-800 dark:text-slate-200">{dossier.profileId}</span>
          </div>
        )}
      </div>

      <div className="p-3 space-y-4">
        {/* 1. Profile Data with Portrait Silhouette + Full Bordered Comparison Grid */}
        <BridgerDossierSection title="Profile Data">
          <div className="flex flex-col md:flex-row gap-3 items-start">
            <ProfileSilhouette imageUrl={dossier.imageUrl} alt={displayPrimaryName} />
            <table className="flex-1 w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-left">
                  <th className={`px-2 py-1 font-medium w-28 ${cellBorder}`}></th>
                  <th className={`px-2 py-1 font-medium w-1/4 ${cellBorder}`}>Input Data</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Profile Data</th>
                  <th className={`px-2 py-1 font-medium w-32 ${cellBorder}`}>Search Score Analysis</th>
                </tr>
              </thead>
              <tbody className="text-slate-800 dark:text-slate-200">
                {(dossier.inputEntityType || dossier.entityType) && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Entity Type</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}>{dossier.inputEntityType || ''}</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}>
                      <span className="inline-flex items-center gap-1">
                        {entityTypeMatches && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                        <span>{dossier.entityType || '—'}</span>
                      </span>
                    </td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}>
                      {entityTypeMatches ? 'Match' : ''}
                    </td>
                  </tr>
                )}
                <tr>
                  <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Name</td>
                  <td className={`px-2 py-1 align-top ${cellBorder}`}>{dossier.inputName || hit.subjectName || ''}</td>
                  <td className={`px-2 py-1 align-top space-y-0.5 ${cellBorder}`}>
                    <div className="inline-flex items-start gap-1 font-semibold">
                      <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <span>
                        {displayPrimaryName}
                        {dossier.entityType ? ` (${dossier.entityType})` : ''}
                      </span>
                    </div>
                    {dossier.primaryName &&
                      dossier.bestName &&
                      dossier.primaryName.toLowerCase() !== dossier.bestName.toLowerCase() && (
                        <div className="pl-4 text-slate-700 dark:text-slate-300">
                          {dossier.primaryName} <span className="text-[10px] text-slate-500">(Primary)</span>
                        </div>
                      )}
                    {akaList.map((aka, idx) => (
                      <div key={`${aka.name}-${idx}`} dir="auto" className="pl-4 text-slate-700 dark:text-slate-300">
                        <span>{aka.name}</span>
                        {(aka.category || aka.scriptType || aka.type) && (
                          <span className="ml-1 text-[10px] text-slate-500">
                            ({[aka.category || aka.type, aka.scriptType].filter(Boolean).join(', ')})
                          </span>
                        )}
                      </div>
                    ))}
                  </td>
                  <td className={`px-2 py-1 align-top font-mono font-semibold ${cellBorder}`}>
                    {dossier.nameScore ?? hit.score}
                  </td>
                </tr>
                {dossier.gender && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>Gender</td>
                    <td className={`px-2 py-1 ${cellBorder}`}></td>
                    <td className={`px-2 py-1 ${cellBorder}`}>{dossier.gender}</td>
                    <td className={`px-2 py-1 ${cellBorder}`}></td>
                  </tr>
                )}
                {dossier.ids && dossier.ids.length > 0 && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>ID Numbers</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}>
                      {dossier.ids.map((i) => i.inputValue).filter(Boolean).join(', ')}
                    </td>
                    <td className={`px-2 py-1 align-top space-y-0.5 font-mono text-[10.5px] ${cellBorder}`}>
                      {dossier.ids.map((i, idx) => (
                        <div key={`${i.number}-${idx}`}>
                          {i.number}
                          {(i.label || i.type) && (
                            <span className="font-sans text-slate-500"> ({i.label || i.type})</span>
                          )}
                          {i.issuer && <span className="font-sans text-slate-500"> · {i.issuer}</span>}
                        </div>
                      ))}
                    </td>
                    <td className={`px-2 py-1 align-top font-mono ${cellBorder}`}>
                      {dossier.ids.find((i) => i.score !== undefined)?.score ?? ''}
                    </td>
                  </tr>
                )}
                {dossier.addresses && dossier.addresses.length > 0 && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Address</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}></td>
                    <td className={`px-2 py-1 align-top space-y-0.5 ${cellBorder}`}>
                      {dossier.addresses.map((a, idx) => (
                        <div key={`${a.formatted}-${idx}`}>
                          {a.formatted}
                          {(a.type || a.category) && (
                            <span className="text-[10px] text-slate-500"> ({a.type || a.category})</span>
                          )}
                        </div>
                      ))}
                    </td>
                    <td className={`px-2 py-1 align-top font-mono ${cellBorder}`}>
                      {dossier.addresses.find((a) => a.score !== undefined)?.score ?? ''}
                    </td>
                  </tr>
                )}
                {dossier.nationalities && dossier.nationalities.length > 0 && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Nationality</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}></td>
                    <td className={`px-2 py-1 align-top space-y-0.5 ${cellBorder}`}>
                      {dossier.nationalities.map((n, idx) => (
                        <div key={`${n.value}-${idx}`}>
                          {n.value}
                          {n.type && <span className="text-[10px] text-slate-500"> ({n.type})</span>}
                        </div>
                      ))}
                    </td>
                    <td className={`px-2 py-1 align-top font-mono ${cellBorder}`}>
                      {dossier.nationalities.find((n) => n.score !== undefined)?.score ?? ''}
                    </td>
                  </tr>
                )}
                {dossier.dobs && dossier.dobs.length > 0 && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Date of Birth</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}></td>
                    <td className={`px-2 py-1 align-top space-y-0.5 ${cellBorder}`}>
                      {dossier.dobs.map((d, idx) => (
                        <div key={`${d.value}-${idx}`}>{d.value}</div>
                      ))}
                    </td>
                    <td className={`px-2 py-1 align-top font-mono ${cellBorder}`}>
                      {dossier.dobs.find((d) => d.score !== undefined)?.score ?? ''}
                    </td>
                  </tr>
                )}
                {dossier.phones && dossier.phones.length > 0 && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>Phones</td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}></td>
                    <td className={`px-2 py-1 align-top space-y-0.5 font-mono text-[10.5px] ${cellBorder}`}>
                      {dossier.phones.map((p, idx) => (
                        <div key={`${p.number}-${idx}`}>
                          {p.number}
                          {p.type && <span className="font-sans text-slate-500"> ({p.type})</span>}
                        </div>
                      ))}
                    </td>
                    <td className={`px-2 py-1 align-top ${cellBorder}`}></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {dossier.conflicts && dossier.conflicts.length > 0 && (
            <div className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-400">
              Field conflicts flagged by Bridger: {dossier.conflicts.join(', ')}
            </div>
          )}
        </BridgerDossierSection>

        {/* 2. Screening List (Full bordered table) */}
        {sl && (sl.name || sl.fileBuild || sl.entityCreated || sl.entityLastUpdated || sl.position || sl.entityStatus) && (
          <BridgerDossierSection title="Screening List">
            <table className="w-full text-[11px] border-collapse">
              <tbody className="text-slate-800 dark:text-slate-200">
                {sl.name && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right w-44 ${cellBorder}`}>Screening List Name</td>
                    <td className={`px-2 py-1 font-medium ${cellBorder}`}>{sl.name}</td>
                  </tr>
                )}
                {sl.fileBuild && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>File Build</td>
                    <td className={`px-2 py-1 font-mono ${cellBorder}`}>{sl.fileBuild}</td>
                  </tr>
                )}
                {sl.publishedDate && sl.publishedDate !== sl.fileBuild && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>File Published</td>
                    <td className={`px-2 py-1 font-mono ${cellBorder}`}>{sl.publishedDate}</td>
                  </tr>
                )}
                {sl.entityCreated && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>Entity Created</td>
                    <td className={`px-2 py-1 font-mono ${cellBorder}`}>{sl.entityCreated}</td>
                  </tr>
                )}
                {sl.entityLastUpdated && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>Entity Last Updated</td>
                    <td className={`px-2 py-1 font-mono ${cellBorder}`}>{sl.entityLastUpdated}</td>
                  </tr>
                )}
                {sl.position && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>Position</td>
                    <td className={`px-2 py-1 ${cellBorder}`}>{sl.position}</td>
                  </tr>
                )}
                {sl.entityStatus && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>Entity Status</td>
                    <td className={`px-2 py-1 ${cellBorder}`}>
                      {sl.entityStatus}
                      {dossier.deceasedDate ? ` (${dossier.deceasedDate})` : ''}
                    </td>
                  </tr>
                )}
                {sl.listReferenceNumber && (
                  <tr>
                    <td className={`px-2 py-1 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right ${cellBorder}`}>List Reference #</td>
                    <td className={`px-2 py-1 font-mono ${cellBorder}`}>{sl.listReferenceNumber}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </BridgerDossierSection>
        )}

        {/* 3. Segments (Full bordered table; clicking any Source opens drill-down popup!) */}
        {segments.length > 0 && (
          <BridgerDossierSection title="Segments">
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-left">
                  <th className={`px-2 py-1 font-medium w-28 ${cellBorder}`}></th>
                  <th className={`px-2 py-1 font-medium w-44 ${cellBorder}`}>Country</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Source</th>
                </tr>
              </thead>
              <tbody className="text-slate-800 dark:text-slate-200">
                {segments.map((seg, idx) => (
                  <tr key={`${seg.segment}-${seg.country ?? ''}-${idx}`}>
                    <td className={`px-2 py-1.5 text-slate-600 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50 text-right align-top ${cellBorder}`}>
                      {seg.segment}
                    </td>
                    <td className={`px-2 py-1.5 align-top ${cellBorder}`}>{seg.country || '—'}</td>
                    <td className={`px-2 py-1.5 align-top space-y-0.5 break-words ${cellBorder}`}>
                      {seg.source ? (
                        <button
                          type="button"
                          onClick={() => setDrilldown({ kind: 'segment', segment: seg })}
                          className="text-left text-[#1d4ed8] dark:text-sky-400 hover:underline font-medium"
                        >
                          {seg.source}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setDrilldown({ kind: 'segment', segment: seg })}
                          className="text-left text-[#1d4ed8] dark:text-sky-400 hover:underline"
                        >
                          View details
                        </button>
                      )}
                      {seg.detail && <div className="text-slate-600 dark:text-slate-400">{seg.detail}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </BridgerDossierSection>
        )}

        {/* 4. Relationships (Full bordered 5-column table; clicking Entity Name opens drill-down popup!) */}
        {relationships.length > 0 && (
          <BridgerDossierSection title="Relationships" count={relationships.length}>
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-left">
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Entity Name</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Relationship Group</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Type</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Ownership Percentage</th>
                  <th className={`px-2 py-1 font-medium ${cellBorder}`}>Segment</th>
                </tr>
              </thead>
              <tbody className="text-slate-800 dark:text-slate-200">
                {relationships.map((rel, idx) => (
                  <tr key={`${rel.entityName}-${idx}`}>
                    <td className={`px-2 py-1.5 ${cellBorder}`}>
                      <button
                        type="button"
                        onClick={() => setDrilldown({ kind: 'relationship', relationship: rel })}
                        className="text-left text-[#1d4ed8] dark:text-sky-400 hover:underline font-medium"
                      >
                        {rel.entityName}
                      </button>
                    </td>
                    <td className={`px-2 py-1.5 ${cellBorder}`}>{rel.group || '—'}</td>
                    <td className={`px-2 py-1.5 ${cellBorder}`}>{rel.type || '—'}</td>
                    <td className={`px-2 py-1.5 font-mono ${cellBorder}`}>{rel.ownershipPercentage || ''}</td>
                    <td className={`px-2 py-1.5 ${cellBorder}`}>{rel.segments || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </BridgerDossierSection>
        )}

        {/* 5. Comments (Crisp bordered box, RTL-aware) */}
        {dossier.comments && (
          <BridgerDossierSection title="Comments">
            <div
              dir="auto"
              className="border border-slate-300 dark:border-slate-700 p-2.5 text-[11px] text-slate-800 dark:text-slate-200 whitespace-pre-line leading-relaxed break-words"
            >
              {dossier.comments}
            </div>
          </BridgerDossierSection>
        )}

        {/* 6. Record Sources (Open by default inside bordered scrollable box showing ALL URLs) */}
        {recordSources.length > 0 && (
          <BridgerDossierSection title="Record Sources" count={recordSources.length} defaultOpen={true}>
            <div
              dir="ltr"
              className="border border-slate-300 dark:border-slate-700 p-2.5 max-h-64 overflow-y-auto space-y-1.5 text-[11px]"
            >
              {recordSources.map((src, idx) => (
                <div key={`${src.uri}-${idx}`} className="break-all">
                  <a
                    href={src.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#1d4ed8] dark:text-sky-400 hover:underline"
                  >
                    {src.uri}
                  </a>
                </div>
              ))}
            </div>
          </BridgerDossierSection>
        )}
      </div>

      {drilldown && (
        <DossierDrilldownPopup
          target={drilldown}
          parentDossier={dossier}
          parentHit={hit}
          onClose={() => setDrilldown(null)}
          onLookupRelatedEntity={onLookupRelatedEntity}
        />
      )}
    </div>
  );
}

function DetailField({ label, value, mono = false }: { label: string; value?: string | number | boolean | null; mono?: boolean }) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const display = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </div>
      <div className={`text-xs text-slate-800 dark:text-slate-100 break-words mt-0.5 ${mono ? 'font-mono text-[11px]' : ''}`}>
        {display}
      </div>
    </div>
  );
}

function DetailList({ label, items }: { label: string; items?: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="min-w-0 sm:col-span-2">
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label} ({items.length})
      </div>
      <ul className="mt-1 space-y-0.5 text-xs text-slate-700 dark:text-slate-200 list-disc list-inside">
        {items.map((item, idx) => (
          <li key={`${idx}-${item.slice(0, 24)}`} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function HitCard({
  hit,
  expanded,
  onToggle,
  onOpenOverlay,
  showOverlayIcon,
  canDisposition,
  dispositionBusy,
  defaultReason,
  onDisposition,
  onLookupRelatedEntity,
}: {
  hit: ReviewableScreeningHit;
  expanded: boolean;
  onToggle: () => void;
  onOpenOverlay?: () => void;
  showOverlayIcon?: boolean;
} & SharedDispositionProps) {
  const tone = scoreTone(hit.score, hit.disposition);
  const d = hit.details;
  const categories = d?.categories ?? [];
  const listLabel = hit.listName && hit.listName !== hit.listSource ? `${hit.listSource} · ${hit.listName}` : hit.listSource;
  const [localReason, setLocalReason] = useState(defaultReason ?? '');

  useEffect(() => {
    if (defaultReason !== undefined && defaultReason !== '') {
      setLocalReason(defaultReason);
    }
  }, [defaultReason]);

  const hasStructuredFields = Boolean(
    d &&
      (d.entityUniqueId ||
        d.referenceNumber ||
        d.resultId ||
        d.runId ||
        d.recordId ||
        d.entityType ||
        d.listType ||
        d.listedOn ||
        d.listPublishedDate ||
        d.primaryNameAr ||
        d.matchedAlias ||
        d.country ||
        d.nationality ||
        d.dobOrIncorporation ||
        d.bestNameScore !== undefined ||
        d.autoFalsePositive ||
        d.reasonListed ||
        d.matchReason ||
        d.comments ||
        (d.identifiers && d.identifiers.length > 0) ||
        (d.aliases && d.aliases.length > 0) ||
        (d.datesOfBirth && d.datesOfBirth.length > 0) ||
        (d.addresses && d.addresses.length > 0) ||
        (d.sanctionsPrograms && d.sanctionsPrograms.length > 0) ||
        (d.pepPositions && d.pepPositions.length > 0) ||
        (d.enforcementItems && d.enforcementItems.length > 0) ||
        (d.adverseMediaItems && d.adverseMediaItems.length > 0) ||
        (d.additionalFields && d.additionalFields.length > 0))
  );

  return (
    <div className={`border rounded-md overflow-hidden transition-colors ${tone.bar}`}>
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex-1 min-w-0 px-3 py-2.5 flex items-center gap-2.5 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
        >
          <span className="text-slate-400 shrink-0">
            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </span>
          {hit.disposition === 'false_positive' ? (
            <ShieldCheck className={`w-4 h-4 shrink-0 ${tone.icon}`} />
          ) : (
            <ShieldAlert className={`w-4 h-4 shrink-0 ${tone.icon}`} />
          )}
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 break-words">
                {hit.subjectName ? `${hit.subjectName} → ${hit.matchedName}` : hit.matchedName}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {listLabel}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
              {categories.length > 0 && <span>{categories.join(', ')}</span>}
              {d?.entityUniqueId && <span className="font-mono text-[10px]">ID: {d.entityUniqueId}</span>}
              {d?.referenceNumber && <span className="font-mono text-[10px]">Ref: {d.referenceNumber}</span>}
              {(d?.country || d?.nationality) && <span>{d.country || d.nationality}</span>}
              {d?.reasonListed && (
                <span className="truncate max-w-[260px]" title={d.reasonListed}>
                  {d.reasonListed}
                </span>
              )}
              {hit.groupedCount && hit.groupedCount > 1 && (
                <span className="font-mono text-[10px] font-semibold text-[#1E3A5F] dark:text-sky-300">
                  ×{hit.groupedCount} records
                </span>
              )}
              {d?.autoFalsePositive && (
                <span className="text-amber-700 dark:text-amber-400 font-medium">
                  AutoFP Flag (Review Required)
                </span>
              )}
              {hit.disposition && (
                <span className="uppercase font-mono text-[10px] text-slate-700 dark:text-slate-300">
                  · {formatDispositionLabel(hit.disposition)}
                </span>
              )}
            </div>
          </div>
          <div className="shrink-0 text-right pl-2">
            <div className={`text-xs font-mono font-semibold ${tone.scoreText}`}>{hit.score}%</div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">
              {expanded ? 'Hide' : 'Details'}
            </div>
          </div>
        </button>

        {showOverlayIcon && onOpenOverlay && (
          <button
            type="button"
            onClick={onOpenOverlay}
            title="Open hit in Compliance Review overlay"
            aria-label="Open hit in Compliance Review overlay"
            className="px-2.5 border-l border-slate-200/80 dark:border-slate-800 text-slate-500 hover:text-[#1E3A5F] dark:hover:text-sky-300 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] shrink-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {expanded && (
        <div className="px-3.5 py-3 bg-white dark:bg-slate-950/90 border-t border-slate-200/80 dark:border-slate-800 space-y-3 text-xs">
          {hit.evidenceSummary && (
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Evidence Summary
              </div>
              <div className="mt-0.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed break-words">
                {hit.evidenceSummary}
              </div>
            </div>
          )}

          {hit.aiRelevanceSummary && (
            <div className="p-2.5 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 rounded text-[11px] text-sky-900 dark:text-sky-200">
              {hit.aiRelevanceSummary}
            </div>
          )}

          {hit.groupedVariants && hit.groupedVariants.length > 1 && (
            <div className="p-2.5 bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded text-[11px] space-y-1">
              <div className="font-medium text-slate-700 dark:text-slate-200">
                Grouped {hit.groupedVariants.length} matching Bridger records (toggle &ldquo;Group Duplicates&rdquo; off to inspect each separately)
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-slate-600 dark:text-slate-400 font-mono text-[10px]">
                {hit.groupedVariants.slice(0, 12).map((v) => (
                  <span key={v.id}>
                    {v.matchedName}
                    {v.entityUniqueId ? ` [${v.entityUniqueId}]` : ''} ({v.score}%)
                  </span>
                ))}
                {hit.groupedVariants.length > 12 && (
                  <span>+{hit.groupedVariants.length - 12} more</span>
                )}
              </div>
            </div>
          )}

          {d?.dossier ? (
            <BridgerProfileDossierView dossier={d.dossier} hit={hit} onLookupRelatedEntity={onLookupRelatedEntity} />
          ) : hasStructuredFields && d ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
              <DetailField label="Entity Type" value={d.entityType} />
              <DetailField label="Arabic / Alternate Script" value={d.primaryNameAr} />
              <DetailField label="Matched Alias" value={d.matchedAlias} />
              <DetailField label="Match Reason" value={d.matchReason} />
              <DetailField label="Reason Listed" value={d.reasonListed} />
              <DetailField label="Country" value={d.country} />
              <DetailField label="Nationality" value={d.nationality} />
              <DetailField label="DOB / Incorporation" value={d.dobOrIncorporation} />
              <DetailField label="List Name" value={d.listName} />
              <DetailField label="List Type" value={d.listType} />
              <DetailField label="Listed On" value={d.listedOn} />
              <DetailField label="List Published" value={d.listPublishedDate} />
              <DetailField label="Reference Number" value={d.referenceNumber} mono />
              <DetailField label="Entity Unique ID" value={d.entityUniqueId} mono />
              <DetailField label="Best Name Score" value={d.bestNameScore !== undefined ? `${d.bestNameScore}%` : undefined} mono />
              <DetailField label="Result ID" value={d.resultId} mono />
              <DetailField label="Run ID" value={d.runId} mono />
              <DetailField label="Record ID" value={d.recordId} mono />
              <DetailField label="Bridger AutoFalsePositive" value={d.autoFalsePositive} />
              <DetailField label="Suggested Disposition" value={hit.suggestedDisposition ? formatDispositionLabel(hit.suggestedDisposition) : undefined} />
              {d.additionalFields?.map((f, idx) => (
                <DetailField key={`${f.label}-${idx}`} label={f.label} value={f.value} />
              ))}
              <DetailList label="Identifiers" items={d.identifiers} />
              <DetailList label="Aliases / AKAs" items={d.aliases} />
              <DetailList label="Dates of Birth" items={d.datesOfBirth} />
              <DetailList label="Addresses" items={d.addresses} />
              <DetailList label="Sanctions Programs" items={d.sanctionsPrograms} />
              <DetailList label="PEP Positions" items={d.pepPositions} />
              <DetailList label="Enforcement Actions" items={d.enforcementItems} />
              <DetailList label="Adverse Media" items={d.adverseMediaItems} />
              {d.comments && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Comments / Notes
                  </div>
                  <div className="mt-0.5 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">
                    {d.comments}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {(hit.disposition || hit.reviewedBy || hit.dispositionReason) && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-200">Disposition:</span>{' '}
                <span className="uppercase font-mono">{formatDispositionLabel(hit.disposition)}</span>
                {hit.dispositionReason && ` — ${hit.dispositionReason}`}
              </div>
              {(hit.reviewedBy || hit.reviewedAt) && (
                <div className="font-mono text-[10px] text-slate-500">
                  {hit.reviewedBy ? `Reviewed by ${hit.reviewedBy}` : ''}
                  {hit.reviewedAt ? ` · ${formatGstDateTime(hit.reviewedAt)}` : ''}
                </div>
              )}
            </div>
          )}

          {canDisposition && onDisposition && (
            <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={localReason}
                onChange={(e) => setLocalReason(e.target.value)}
                placeholder="Disposition rationale (optional)..."
                className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={dispositionBusy}
                onClick={() =>
                  onDisposition(
                    hit,
                    'false_positive',
                    localReason.trim() || defaultReason?.trim() || 'Analyst dispositioned False Positive after verification'
                  )
                }
                className="px-2.5 py-1.5 rounded text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                False Positive
              </button>
              <button
                type="button"
                disabled={dispositionBusy}
                onClick={() =>
                  onDisposition(
                    hit,
                    'true_match',
                    localReason.trim() || defaultReason?.trim() || 'Analyst dispositioned Confirm True Match after verification'
                  )
                }
                className="px-2.5 py-1.5 rounded text-xs font-medium border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
              >
                Confirm True Match
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ScreeningHitsList({
  hits,
  emptyMessage,
  onOpenOverlay,
  showOverlayButton = true,
  canDisposition,
  dispositionBusy,
  defaultReason,
  onDisposition,
  onLookupRelatedEntity,
}: {
  hits: ReviewableScreeningHit[];
  emptyMessage?: string;
  onOpenOverlay?: (focusHitId?: string) => void;
  showOverlayButton?: boolean;
} & SharedDispositionProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const groupedHits = useMemo(() => buildGroupedHits(hits), [hits]);
  const hasDuplicates = groupedHits.length < hits.length;
  // Never group by default when inline disposition requires acting on individual persisted match IDs
  const [groupDuplicates, setGroupDuplicates] = useState(() => !canDisposition);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  const hitKeySig = useMemo(() => hits.map((h) => h.id).join('|'), [hits]);
  useEffect(() => {
    // Keep hits collapsed by default whenever a new result set is loaded
    setExpandedIds(new Set());
    setVisibleLimit(PAGE_SIZE);
    setGroupDuplicates(!canDisposition);
  }, [hitKeySig, canDisposition]);

  if (hits.length === 0) {
    return emptyMessage ? (
      <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">{emptyMessage}</div>
    ) : null;
  }

  const displayHits = groupDuplicates && hasDuplicates ? groupedHits : hits;
  const visibleHits = displayHits.slice(0, visibleLimit);
  const remainingCount = displayHits.length - visibleHits.length;
  const allExpanded = visibleHits.length > 0 && visibleHits.every((h) => expandedIds.has(h.id));

  function toggleOne(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allExpanded) setExpandedIds(new Set());
    else setExpandedIds(new Set(visibleHits.map((h) => h.id)));
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
        <span>
          {groupDuplicates && hasDuplicates ? (
            <>
              <strong className="text-slate-800 dark:text-slate-200">{groupedHits.length}</strong> unique{' '}
              <span className="text-slate-500">({hits.length} total raw hits)</span> — click any row for details
            </>
          ) : (
            <>
              <strong className="text-slate-800 dark:text-slate-200">{hits.length}</strong>{' '}
              {hits.length === 1 ? 'hit' : 'hits'} — click any row to expand or collapse details
            </>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {hasDuplicates && !canDisposition && (
            <button
              type="button"
              onClick={() => {
                setGroupDuplicates((v) => !v);
                setVisibleLimit(PAGE_SIZE);
              }}
              className={`px-2 py-0.5 rounded border text-[11px] ${
                groupDuplicates
                  ? 'border-[#1E3A5F]/40 bg-[#1E3A5F]/10 text-[#1E3A5F] dark:text-sky-300 dark:border-sky-700'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {groupDuplicates ? `Show All Raw (${hits.length})` : `Group Duplicates (${groupedHits.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={toggleAll}
            className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {allExpanded ? 'Collapse All' : 'Expand All'}
          </button>
          {showOverlayButton && onOpenOverlay && (
            <button
              type="button"
              onClick={() => onOpenOverlay()}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#1E3A5F] text-white hover:bg-[#162d4b] text-[11px] font-medium"
            >
              <Maximize2 className="w-3 h-3" />
              <span>Review Overlay</span>
            </button>
          )}
        </div>
      </div>
      <div className="space-y-1.5">
        {visibleHits.map((hit) => (
          <HitCard
            key={hit.id}
            hit={hit}
            expanded={expandedIds.has(hit.id)}
            onToggle={() => toggleOne(hit.id)}
            showOverlayIcon={Boolean(onOpenOverlay)}
            onOpenOverlay={onOpenOverlay ? () => onOpenOverlay(hit.id) : undefined}
            canDisposition={canDisposition}
            dispositionBusy={dispositionBusy}
            defaultReason={defaultReason}
            onDisposition={onDisposition}
            onLookupRelatedEntity={onLookupRelatedEntity}
          />
        ))}
      </div>
      {remainingCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-400">
          <span>
            Showing {visibleHits.length} of {displayHits.length} {groupDuplicates && hasDuplicates ? 'unique entities' : 'hits'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Show {Math.min(PAGE_SIZE, remainingCount)} More
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(displayHits.length)}
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Show All ({displayHits.length})
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ScreeningHitsReviewModal({
  open,
  onClose,
  hits,
  meta,
  initialExpandedHitId,
  canDisposition,
  dispositionBusy,
  defaultReason,
  onDisposition,
  onLookupRelatedEntity,
}: {
  open: boolean;
  onClose: () => void;
  hits: ReviewableScreeningHit[];
  meta: ScreeningHitsReviewMeta;
  initialExpandedHitId?: string;
} & SharedDispositionProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [dispositionFilter, setDispositionFilter] = useState<string>('all');
  const [groupDuplicates, setGroupDuplicates] = useState(() => !canDisposition && !initialExpandedHitId);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    if (!open) return;
    setExpandedIds(initialExpandedHitId ? new Set([initialExpandedHitId]) : new Set());
    setSearchQuery('');
    setSourceFilter('all');
    setDispositionFilter('all');
    setGroupDuplicates(!canDisposition && !initialExpandedHitId);
    setVisibleLimit(PAGE_SIZE);
  }, [open, initialExpandedHitId, canDisposition]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const groupedHits = useMemo(() => buildGroupedHits(hits), [hits]);
  const hasDuplicates = groupedHits.length < hits.length;
  const activePool = groupDuplicates && hasDuplicates && !canDisposition ? groupedHits : hits;

  const listSources = useMemo(() => {
    const s = new Set<string>();
    for (const h of hits) s.add(h.listSource);
    return [...s];
  }, [hits]);

  const filteredHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activePool.filter((h) => {
      if (sourceFilter !== 'all' && h.listSource !== sourceFilter) return false;
      if (dispositionFilter !== 'all' && (h.disposition ?? 'unresolved') !== dispositionFilter) return false;
      if (!q) return true;
      const haystack = [
        h.subjectName,
        h.matchedName,
        h.listSource,
        h.listName,
        h.evidenceSummary,
        h.details?.referenceNumber,
        h.details?.entityUniqueId,
        h.details?.primaryNameAr,
        h.details?.country,
        h.details?.nationality,
        h.details?.reasonListed,
        ...(h.details?.identifiers ?? []),
        ...(h.details?.aliases ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [activePool, searchQuery, sourceFilter, dispositionFilter]);

  const visibleHits = filteredHits.slice(0, visibleLimit);
  const remainingCount = filteredHits.length - visibleHits.length;

  const highScoreCount = useMemo(() => hits.filter((h) => h.score >= 90).length, [hits]);
  const unresolvedCount = useMemo(() => hits.filter((h) => (h.disposition ?? 'unresolved') === 'unresolved').length, [hits]);
  const hasDispositions = useMemo(() => hits.some((h) => h.disposition !== undefined), [hits]);
  const allExpanded = visibleHits.length > 0 && visibleHits.every((h) => expandedIds.has(h.id));

  if (!open) return null;

  function toggleOne(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allExpanded) setExpandedIds(new Set());
    else setExpandedIds(new Set(visibleHits.map((h) => h.id)));
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={meta.title || 'Compliance Screening Hit Review'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {meta.title || 'Compliance Screening Hit Review'}
            </h3>
            {meta.subtitle && (
              <p className="text-xs text-slate-600 dark:text-slate-400 break-words">{meta.subtitle}</p>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 pt-0.5">
              {meta.environment && <span>Env: {meta.environment.toUpperCase()}</span>}
              {meta.searchName && <span>Profile: {meta.searchName}</span>}
              {meta.correlationId && <span>Ref: {meta.correlationId}</span>}
              {meta.recordsProcessed !== undefined && <span>Records: {meta.recordsProcessed}</span>}
              {meta.writeResultsToDatabase !== undefined && <span>WriteDB: {String(meta.writeResultsToDatabase)}</span>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close review overlay"
            className="p-1.5 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary & Filter Controls */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5 bg-white dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
              <span>
                Raw Hits: <strong className="font-mono text-slate-900 dark:text-slate-100">{hits.length}</strong>
              </span>
              {hasDuplicates && (
                <span>
                  Unique Entities:{' '}
                  <strong className="font-mono text-[#1E3A5F] dark:text-sky-300">{groupedHits.length}</strong>
                </span>
              )}
              <span>
                High Score (≥90%):{' '}
                <strong className={`font-mono ${highScoreCount > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-200'}`}>
                  {highScoreCount}
                </strong>
              </span>
              {hasDispositions && (
                <span>
                  Unresolved:{' '}
                  <strong className={`font-mono ${unresolvedCount > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {unresolvedCount}
                  </strong>
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {hasDuplicates && !canDisposition && (
                <button
                  type="button"
                  onClick={() => {
                    setGroupDuplicates((v) => !v);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                  className={`px-2.5 py-1 rounded border text-[11px] font-medium ${
                    groupDuplicates
                      ? 'border-[#1E3A5F]/40 bg-[#1E3A5F]/10 text-[#1E3A5F] dark:text-sky-300 dark:border-sky-700'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {groupDuplicates ? `Show All Raw (${hits.length})` : `Group Duplicates (${groupedHits.length})`}
                </button>
              )}
              <button
                type="button"
                onClick={toggleAll}
                disabled={visibleHits.length === 0}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {allExpanded ? 'Collapse All Hits' : 'Expand All Hits'}
              </button>
            </div>
          </div>

          {hits.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                  placeholder="Filter hits by name, alias, reference, ID, or country..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-100"
                />
              </div>
              {listSources.length > 1 && (
                <select
                  value={sourceFilter}
                  onChange={(e) => {
                    setSourceFilter(e.target.value);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-100"
                >
                  <option value="all">All Lists ({activePool.length})</option>
                  {listSources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              )}
              {hasDispositions && (
                <select
                  value={dispositionFilter}
                  onChange={(e) => {
                    setDispositionFilter(e.target.value);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-100"
                >
                  <option value="all">All Statuses</option>
                  <option value="unresolved">Unresolved</option>
                  <option value="true_match">True Match</option>
                  <option value="false_positive">False Positive</option>
                </select>
              )}
            </div>
          )}

          {meta.listsChecked && meta.listsChecked.length > 0 && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Lists checked: {meta.listsChecked.join(', ')}
            </div>
          )}
        </div>

        {/* Scrollable Hits Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2 bg-slate-50/40 dark:bg-slate-950/30">
          {filteredHits.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              {hits.length === 0
                ? 'No watchlist hits returned for this screening run.'
                : 'No hits match the current filter criteria.'}
            </div>
          ) : (
            <>
              {visibleHits.map((hit) => (
                <HitCard
                  key={hit.id}
                  hit={hit}
                  expanded={expandedIds.has(hit.id)}
                  onToggle={() => toggleOne(hit.id)}
                  canDisposition={canDisposition}
                  dispositionBusy={dispositionBusy}
                  defaultReason={defaultReason}
                  onDisposition={onDisposition}
                  onLookupRelatedEntity={onLookupRelatedEntity}
                />
              ))}
              {remainingCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-[11px] text-slate-600 dark:text-slate-400">
                  <span>
                    Showing {visibleHits.length} of {filteredHits.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Show {Math.min(PAGE_SIZE, remainingCount)} More
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleLimit(filteredHits.length)}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Show All ({filteredHits.length})
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400 min-w-0 truncate">
            {meta.auditStoredRef ? (
              <span>
                Encrypted audit XML: <span className="font-mono">{meta.auditStoredRef}</span>
              </span>
            ) : (
              <span>Potential matches are never auto-cleared and require Compliance review.</span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Close Review
          </button>
        </div>
      </div>
    </div>
  );
}
