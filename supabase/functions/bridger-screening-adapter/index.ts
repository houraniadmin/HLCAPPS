// Supabase Edge Function contract: bridger-screening-adapter
// Fail-closed screening adapter covering UAE Local Terrorist List, UN Consolidated List,
// PEP Watchlist, and Adverse Media (mandatory for High Risk).

export type BridgerListSource =
  | 'UAE Local Terrorist List'
  | 'UN Consolidated List'
  | 'PEP Watchlist'
  | 'Adverse Media';

export interface BridgerSubjectInput {
  partyId: string;
  name: string;
  role: 'client' | 'joint_client' | 'ubo' | 'director' | 'related' | 'adverse';
}

export interface BridgerMatchHit {
  listSource: BridgerListSource;
  matchedName: string;
  confidence: number;
  suggestedDisposition: 'false_positive' | 'true_match' | 'unresolved';
  evidenceSummary: string;
  aiRelevanceSummary?: string;
}

export interface BridgerScreeningResponse {
  ok: boolean;
  failClosedHold: boolean;
  error?: string;
  correlationId: string;
  listsChecked: BridgerListSource[];
  matches: BridgerMatchHit[];
  screenedAt: string;
}

export function executeBridgerScreeningAdapter(params: {
  subjects: BridgerSubjectInput[];
  vendorAvailable: boolean;
  includeAdverseMedia: boolean;
  correlationId: string;
}): BridgerScreeningResponse {
  const listsChecked: BridgerListSource[] = [
    'UAE Local Terrorist List',
    'UN Consolidated List',
    'PEP Watchlist',
    ...(params.includeAdverseMedia ? (['Adverse Media'] as const) : []),
  ];

  if (!params.vendorAvailable) {
    return {
      ok: false,
      failClosedHold: true,
      error: 'Bridger Insight XG adapter unavailable (timeout/500 simulation) — request placed On Hold (fail-closed policy). Never treats missing check as clear.',
      correlationId: params.correlationId,
      listsChecked,
      matches: [],
      screenedAt: new Date().toISOString(),
    };
  }

  const matches: BridgerMatchHit[] = [];
  for (const subj of params.subjects) {
    const lower = subj.name.toLowerCase();
    if (lower.includes('barakat') || lower.includes('sanction')) {
      matches.push({
        listSource: 'UAE Local Terrorist List',
        matchedName: `${subj.name} (UAE EOCN Local List Synthetic Entry)`,
        confidence: 97,
        suggestedDisposition: 'true_match',
        evidenceSummary: 'Bridger UAE Local Terrorist List synthetic match — immediate MLRO freeze & reporting obligations.',
      });
    }
    if (lower.includes('embargo') || lower.includes('un-listed') || lower.includes('al-qaeda')) {
      matches.push({
        listSource: 'UN Consolidated List',
        matchedName: `${subj.name} (UNSC Consolidated Synthetic Entry)`,
        confidence: 96,
        suggestedDisposition: 'true_match',
        evidenceSummary: 'Bridger UN Consolidated List match — mandatory sanctions block; route directly to MLRO.',
      });
    }
    if (lower.includes('falasi') || lower.includes('ameri') || lower.includes('minister') || lower.includes('sheikh')) {
      matches.push({
        listSource: 'PEP Watchlist',
        matchedName: `${subj.name} (Domestic/Foreign Public Official)`,
        confidence: 91,
        suggestedDisposition: 'true_match',
        evidenceSummary: 'Bridger PEP screening hit — verify domestic/foreign PEP exposure and obtain senior management approval.',
      });
    }
    if (
      params.includeAdverseMedia &&
      (lower.includes('horizon') || lower.includes('offshore') || lower.includes('trust') || lower.includes('dispute') || lower.includes('trading'))
    ) {
      matches.push({
        listSource: 'Adverse Media',
        matchedName: `${subj.name} (Historical Press Coverage)`,
        confidence: 68,
        suggestedDisposition: 'false_positive',
        evidenceSummary: 'Adverse media scan surfaced 2021 commercial litigation press mention.',
        aiRelevanceSummary: 'AI Relevance Summary (Placeholder — Analyst Must Verify): Reported civil supplier dispute settled in 2022; no financial crime, bribery, or sanctions nexus identified.',
      });
    }
  }

  return {
    ok: true,
    failClosedHold: false,
    correlationId: params.correlationId,
    listsChecked,
    matches,
    screenedAt: new Date().toISOString(),
  };
}
