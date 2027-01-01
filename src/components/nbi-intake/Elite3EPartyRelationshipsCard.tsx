import { useEffect, useState } from 'react';
import { GitBranch, Loader2 } from 'lucide-react';
import { apiRequest } from '../../lib/api';

interface PartyRelationshipRow {
  id: string;
  relatedEntityId?: string;
  name: string;
  roleCode?: string;
  roleLabel: string;
  relationshipType?: string;
  ownershipPct?: number;
  isPrimary?: boolean;
  source: '3e_live' | 'local_directory';
}

interface PartyRelationshipsResponse {
  ok: boolean;
  source: '3e_live' | 'local_directory' | '3e_live_and_local' | 'none';
  entitySetUsed?: string;
  warning?: string;
  relationships: PartyRelationshipRow[];
}

interface Elite3EPartyRelationshipsCardProps {
  activeUserId: string;
  entityId?: string | null;
  clientNumber?: string | null;
  partyId?: string | null;
  name?: string | null;
}

const SOURCE_LABEL: Record<PartyRelationshipsResponse['source'], string> = {
  '3e_live': 'Live 3E',
  local_directory: 'Local Directory',
  '3e_live_and_local': 'Live 3E + Local',
  none: 'No Matches',
};

export function Elite3EPartyRelationshipsCard({
  activeUserId,
  entityId,
  clientNumber,
  partyId,
  name,
}: Elite3EPartyRelationshipsCardProps) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PartyRelationshipsResponse | null>(null);

  const cleanEntityId = (entityId ?? '').trim();
  const cleanClientNumber = (clientNumber ?? '').trim();
  const cleanPartyId = (partyId ?? '').trim();
  const cleanName = (name ?? '').trim();

  useEffect(() => {
    if (!cleanEntityId && !cleanClientNumber && !cleanPartyId) {
      setData(null);
      return;
    }

    let cancelled = false;
    const qp = new URLSearchParams();
    if (cleanEntityId) qp.set('entityId', cleanEntityId);
    if (cleanClientNumber) qp.set('clientNumber', cleanClientNumber);
    if (cleanPartyId) qp.set('partyId', cleanPartyId);
    if (cleanName) qp.set('name', cleanName);

    setLoading(true);
    apiRequest<PartyRelationshipsResponse>(`/api/3e/party-relationships?${qp.toString()}`, activeUserId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) {
          setData({
            ok: false,
            source: 'none',
            warning: 'Could not load 3E party relationships right now.',
            relationships: [],
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeUserId, cleanEntityId, cleanClientNumber, cleanPartyId, cleanName]);

  if (!cleanEntityId && !cleanClientNumber && !cleanPartyId) return null;

  const relationships = data?.relationships ?? [];
  const sourceText = data ? SOURCE_LABEL[data.source] : '';

  return (
    <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          <GitBranch className="w-3.5 h-3.5 text-[#1E3A5F] dark:text-sky-400" />
          <span>3E Party Roles &amp; Relationships</span>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-slate-500 dark:text-slate-400">
          {loading ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              Checking 3E...
            </span>
          ) : (
            data && (
              <span>
                {sourceText}
                {data.entitySetUsed ? ` · ${data.entitySetUsed}` : ''}
              </span>
            )
          )}
        </div>
      </div>

      {data?.warning && (
        <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/60 rounded px-2 py-1">
          {data.warning}
        </div>
      )}

      {!loading && relationships.length === 0 && !data?.warning && (
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          No related parties or roles found for this party.
        </div>
      )}

      {relationships.length > 0 && (
        <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
          {relationships.map((rel) => (
            <div
              key={rel.id}
              className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            >
              <div className="min-w-0">
                <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                  {rel.name}
                  {rel.relatedEntityId && (
                    <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                      #{rel.relatedEntityId}
                    </span>
                  )}
                  {rel.isPrimary && (
                    <span className="ml-1.5 text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                      Primary
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-[10px] text-slate-600 dark:text-slate-300">
                {typeof rel.ownershipPct === 'number' && (
                  <span className="font-mono text-slate-500">{rel.ownershipPct}%</span>
                )}
                <span className="font-medium text-[#1E3A5F] dark:text-sky-300">
                  {rel.roleLabel}
                </span>
                <span className="text-slate-400">
                  {rel.source === '3e_live' ? '3E' : 'Local'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
