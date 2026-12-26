// Supabase Edge Function Contract: conflicts-search-proxy
// Executes SECURITY DEFINER proxy conflicts search across parties, historical requests,
// declines, lateral disclosures, and personal interests with strict Ethical Wall masking.

export interface ProxyConflictsHit {
  matchedRecordId: string;
  matchedNameEn: string;
  matchedNameAr?: string;
  matchReason: string;
  isWalledMasked: boolean;
  conflictsCounselContact?: string;
}

export interface ProxyConflictsRequest {
  requestId: string;
  viewerUserId: string;
  viewerRole: string;
  searchTerms: string[];
  synonymLibraryVersion: string;
  diffOnly?: boolean;
}

export interface ProxyConflictsResponse {
  snapshotId: string;
  snapshotHash: string;
  dataSnapshotAt: string;
  executionMs: number;
  hits: ProxyConflictsHit[];
  targetSlaMs: number;
  withinSla: boolean;
}

export function maskWalledConflictHit(
  hit: ProxyConflictsHit,
  viewerCanAccessWalledMatter: boolean
): ProxyConflictsHit {
  if (!hit.isWalledMasked || viewerCanAccessWalledMatter) {
    return hit;
  }
  return {
    matchedRecordId: hit.matchedRecordId,
    matchedNameEn: 'Walled Matter Hit',
    matchedNameAr: undefined,
    matchReason: 'Intersection with active Ethical Wall matter (details masked).',
    isWalledMasked: true,
    conflictsCounselContact: hit.conflictsCounselContact ?? 'Claire Vance (Conflicts Counsel)',
  };
}
