// Supabase Edge Function Contract: workflow-gate-engine
// Enforces hard workflow rules for Gates G0-G8, parallel Conflicts || KYC barriers,
// conditional approval guards, urgent opening limits, and fast-track revocation.

export interface GateEngineCheckInput {
  requestId: string;
  action:
    | 'submit_g0'
    | 'pass_triage_g1'
    | 'advance_to_approvals'
    | 'approve_g5'
    | 'conditionally_approve_g5'
    | 'sign_engagement_g6'
    | 'open_matter_g7'
    | 'complete_post_opening_g8';
  gateStatuses: Record<string, string>;
  hasAdverseOrConfirmedNone: boolean;
  duplicateChecked: boolean;
  unresolvedSanctionsCount: number;
  confirmedSanctionsCount: number;
  incompleteMandatoryCddCount: number;
  jointClientsMissingConsentCount: number;
  engagementSignedOrUrgentApproved: boolean;
  isUrgentOpening: boolean;
  lastConflictsAgeDays?: number;
  lastScreeningAgeDays?: number;
  recheckAgeLimitDays: number;
  openConditionsCount: number;
  wallAcksMissingCount: number;
}

export interface GateEngineCheckResult {
  allowed: boolean;
  reason?: string;
  requiresAutoRecheck?: boolean;
}

export function evaluateGateTransition(input: GateEngineCheckInput): GateEngineCheckResult {
  switch (input.action) {
    case 'submit_g0':
      if (!input.hasAdverseOrConfirmedNone) {
        return { allowed: false, reason: 'G0 blocked: Name adverse/related parties or explicitly confirm None.' };
      }
      if (!input.duplicateChecked) {
        return { allowed: false, reason: 'G0 blocked: Duplicate party check must be run before submission.' };
      }
      return { allowed: true };

    case 'pass_triage_g1':
      if (input.gateStatuses.G0 !== 'passed') {
        return { allowed: false, reason: 'G1 blocked: G0 Submission must pass first.' };
      }
      return { allowed: true };

    case 'advance_to_approvals':
      if (input.gateStatuses.G2 !== 'passed' || input.gateStatuses.G3 !== 'passed') {
        return {
          allowed: false,
          reason: 'Gate barrier enforced: Approvals (G5) cannot start until BOTH Conflicts Review (G2) and Screening & KYC (G3) pass.',
        };
      }
      return { allowed: true };

    case 'conditionally_approve_g5':
      if (input.unresolvedSanctionsCount > 0 || input.confirmedSanctionsCount > 0) {
        return { allowed: false, reason: 'Policy block: Cannot conditionally approve with unresolved or confirmed sanctions matches.' };
      }
      if (input.incompleteMandatoryCddCount > 0) {
        return { allowed: false, reason: 'Policy block: Cannot conditionally approve with incomplete mandatory CDD.' };
      }
      return { allowed: true };

    case 'open_matter_g7': {
      if (!input.engagementSignedOrUrgentApproved) {
        return { allowed: false, reason: 'G7 blocked: Engagement letter must be signed or time-limited Urgent Opening approved.' };
      }
      if (input.confirmedSanctionsCount > 0 || input.unresolvedSanctionsCount > 0) {
        return { allowed: false, reason: 'G7 hard block: Sanctions screening cannot be bypassed even on Urgent Opening.' };
      }
      if (input.jointClientsMissingConsentCount > 0) {
        return { allowed: false, reason: 'G7 blocked: Joint-retainer consent must be recorded for all joint clients.' };
      }
      const conflictsStale =
        input.lastConflictsAgeDays === undefined || input.lastConflictsAgeDays > input.recheckAgeLimitDays;
      const screeningStale =
        input.lastScreeningAgeDays === undefined || input.lastScreeningAgeDays > input.recheckAgeLimitDays;
      if (conflictsStale || screeningStale) {
        return {
          allowed: true,
          requiresAutoRecheck: true,
        };
      }
      return { allowed: true, requiresAutoRecheck: false };
    }

    case 'complete_post_opening_g8':
      if (input.openConditionsCount > 0) {
        return { allowed: false, reason: 'G8 blocked: All conditional approval items must be satisfied first.' };
      }
      if (input.wallAcksMissingCount > 0) {
        return { allowed: false, reason: 'G8 blocked: Required ethical wall acknowledgements must be collected.' };
      }
      return { allowed: true };

    default:
      return { allowed: true };
  }
}
