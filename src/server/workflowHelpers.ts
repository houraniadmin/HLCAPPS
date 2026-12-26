import crypto from 'crypto';
import type {
  DynamicFormSectionConfig,
  FormConfigVersion,
  GateCheckpoint,
  GateId,
  IntakeRequest,
  Jurisdiction,
  MonitoringAlert,
  ParsedSuggestionField,
  PartyClientType,
  PartyRecord,
  PartyRelationship,
  RequestType,
  RiskBand,
  SlaEscalationAlert,
  WorkflowConfigVersion,
} from '../types/domain.ts';

export function computeSlaDueAt(startIso: string, hours: number): string {
  const d = new Date(startIso);
  // UAE business hours heuristic: 8 business hours per working day (Sun-Thu/Mon-Fri generic skip weekends)
  let remaining = Math.max(1, hours);
  while (remaining > 0) {
    d.setTime(d.getTime() + 60 * 60 * 1000);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  return d.toISOString();
}

export function buildInitialGates(params: {
  workflowConfig: WorkflowConfigVersion;
  riskBand: RiskBand;
  isUrgent: boolean;
  startIso: string;
  submitNow: boolean;
  submittedBy: string;
}): GateCheckpoint[] {
  const { workflowConfig, riskBand, isUrgent, startIso, submitNow, submittedBy } = params;
  return workflowConfig.gateSlas.map((rule) => {
    const targetHours = isUrgent
      ? rule.urgentHours
      : riskBand === 'High'
        ? rule.highRiskHours
        : rule.defaultHours;

    let status: GateCheckpoint['status'] = 'pending';
    if (rule.gate === 'G0') {
      status = submitNow ? 'passed' : 'in_progress';
    } else if (rule.gate === 'G1' && submitNow) {
      status = 'in_progress';
    }

    return {
      gate: rule.gate,
      name: rule.name,
      exitCondition: rule.exitCondition,
      ownerRole: rule.ownerRole,
      targetSlaHours: targetHours,
      status,
      completedAt: rule.gate === 'G0' && submitNow ? startIso : undefined,
      completedBy: rule.gate === 'G0' && submitNow ? submittedBy : undefined,
      slaDueAt: computeSlaDueAt(startIso, targetHours),
    };
  });
}

export function computeSlaEscalationAlerts(requests: IntakeRequest[]): SlaEscalationAlert[] {
  const now = Date.now();
  const alerts: SlaEscalationAlert[] = [];

  for (const r of requests) {
    if (r.state === 'Open' || r.sideState === 'Rejected' || r.sideState === 'Withdrawn') continue;

    for (const g of r.gates) {
      if (g.status !== 'in_progress' && g.status !== 'blocked') continue;
      const dueMs = new Date(g.slaDueAt).getTime();
      if (Number.isNaN(dueMs)) continue;
      const diffHours = (now - dueMs) / (1000 * 60 * 60);
      if (diffHours > 0) {
        alerts.push({
          id: `sla-${r.id}-${g.gate}`,
          requestId: r.id,
          referenceNumber: r.referenceNumber,
          gate: g.gate,
          ownerRole: g.ownerRole,
          dueAt: g.slaDueAt,
          hoursOverdue: Math.round(diffHours),
          severity: 'breached',
          message: `${r.referenceNumber} ${g.gate} (${g.name}) breached SLA by ${Math.round(diffHours)}h — Escalate to ${g.ownerRole} manager.`,
        });
      } else if (diffHours > -Math.max(1, g.targetSlaHours * 0.25)) {
        alerts.push({
          id: `sla-warn-${r.id}-${g.gate}`,
          requestId: r.id,
          referenceNumber: r.referenceNumber,
          gate: g.gate,
          ownerRole: g.ownerRole,
          dueAt: g.slaDueAt,
          hoursOverdue: 0,
          severity: 'warning',
          message: `${r.referenceNumber} ${g.gate} (${g.name}) approaching SLA deadline (${Math.abs(Math.round(diffHours))}h remaining).`,
        });
      }
    }
  }

  return alerts;
}

export function shouldRevokeFastTrack(
  request: IntakeRequest,
  monitoringAlerts: MonitoringAlert[]
): string | null {
  if (!request.fastTrackActive) return null;
  if (request.riskAssessment?.effectiveBand !== 'Low') {
    return `Risk band is ${request.riskAssessment?.effectiveBand ?? 'elevated'} (Fast Track requires Low risk).`;
  }
  const hasOpenAlert = monitoringAlerts.some(
    (a) => a.requestId === request.id && a.status === 'open'
  );
  if (hasOpenAlert) {
    return 'Open monitoring alert exists on linked client/matter.';
  }
  if (request.serviceComplexity !== 'outside_aml') {
    const expiredOrMissingCdd = request.kycRecords.some(
      (k) =>
        !k.reusedFrom3E ||
        (k.reusedValidUntil && new Date(k.reusedValidUntil).getTime() < Date.now())
    );
    if (expiredOrMissingCdd) {
      return 'Existing client CDD is expired or missing — full KYC required.';
    }
  }
  return null;
}

export function sectionMatchesContext(
  section: DynamicFormSectionConfig,
  ctx: {
    requestType: RequestType;
    jurisdiction: Jurisdiction;
    practice: string;
    clientType: PartyClientType;
    riskBand?: RiskBand;
  }
): boolean {
  const cond = section.condition;
  if (!cond) return true;
  if (cond.requestTypes?.length && !cond.requestTypes.includes(ctx.requestType)) return false;
  if (cond.jurisdictions?.length && !cond.jurisdictions.includes(ctx.jurisdiction)) return false;
  if (cond.practices?.length && !cond.practices.includes(ctx.practice)) return false;
  if (cond.clientTypes?.length && cond.clientTypes.includes(ctx.clientType)) return true;
  if (cond.riskBands?.length && ctx.riskBand && cond.riskBands.includes(ctx.riskBand)) return true;
  if (cond.clientTypes?.length || cond.riskBands?.length) return false;
  return true;
}

export function getActiveFormConfig(formConfigs: FormConfigVersion[]): FormConfigVersion {
  return formConfigs.find((f) => f.status === 'published') ?? formConfigs[0];
}

export function parseBriefTextToSuggestions(rawText: string, fileName?: string): {
  suggestions: ParsedSuggestionField[];
  excerpt: string;
} {
  const clean = rawText
    .replace(/\u0000/g, ' ')
    .replace(/[^\x20-\x7E\u0600-\u06FF\r\n\t]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const subjectMatch = clean.match(/(?:subject|re|matter|title)\s*[:\-]\s*([^\n]{4,120})/i);
  const clientMatch = clean.match(/(?:client|company|entity|party|buyer|borrower)\s*[:\-]\s*([^\n,;]{3,120})/i);
  const arabicMatch = clean.match(/([\u0600-\u06FF][\u0600-\u06FF\s]{3,100})/);
  const adverseMatch = clean.match(/(?:adverse|counterparty|opposing|seller|defendant|claimant)\s*[:\-]\s*([^\n,;]{3,120})/i);
  const feeMatch = clean.match(/(?:fee|budget|estimate|retainer|aed|usd)\s*[:\-]?\s*(?:AED|USD)?\s*([\d,]{4,12})/i);
  const uboMatch = clean.match(/(?:ubo|beneficial owner|owner|shareholder)\s*[:\-]\s*([^\n,;]{3,100})/i);
  const matterNumMatch = clean.match(/\b(M-202\d-\d{3,5})\b/i);

  let jurisdiction: Jurisdiction = 'onshore';
  let jurConf = 68;
  if (/\bDIFC\b|\bDFSA\b/i.test(clean)) {
    jurisdiction = 'DIFC';
    jurConf = 94;
  } else if (/\bADGM\b|\bFSRA\b/i.test(clean)) {
    jurisdiction = 'ADGM';
    jurConf = 94;
  } else if (/\bKSA\b|\bRiyadh\b|\bSaudi\b/i.test(clean)) {
    jurisdiction = 'KSA';
    jurConf = 90;
  } else if (/\bUK\b|\bLondon\b|\bLCIA\b|\bBVI\b|\bCayman\b/i.test(clean)) {
    jurisdiction = 'other';
    jurConf = 86;
  }

  let requestType: RequestType = 'new_client';
  if (/lateral\s+hire|candidate|prior\s+firm/i.test(clean)) requestType = 'lateral_hire_screening';
  else if (/reopen|re-open/i.test(clean)) requestType = 'matter_reopening';
  else if (/clos(e|ure)\s+matter|archive/i.test(clean)) requestType = 'matter_closure';
  else if (/new\s+party|add\s+party|additional\s+party/i.test(clean)) requestType = 'new_party_added';
  else if (/scope\s+change|ownership\s+change/i.test(clean)) requestType = 'change_scope_ownership';
  else if (/periodic\s+kyc|annual\s+review/i.test(clean)) requestType = 'periodic_kyc_review';
  else if (/existing\s+client|new\s+matter/i.test(clean)) requestType = 'new_matter_existing_client';

  let practice = 'Corporate M&A';
  if (/arbitrat|dispute|litigat|court|diac|claim/i.test(clean)) practice = 'Disputes & Arbitration';
  else if (/facility|loan|syndicat|bank|murabaha|sukuk|finance/i.test(clean)) practice = 'Banking & Finance';
  else if (/lease|real estate|property|land|developer|plot/i.test(clean)) practice = 'Real Estate';

  const suggestions: ParsedSuggestionField[] = [];
  const push = (key: string, label: string, value: string | undefined, confidence: number, snippet: string) => {
    if (!value || !value.trim()) return;
    suggestions.push({
      key,
      label,
      value: value.trim(),
      confidence,
      sourceSnippet: snippet.slice(0, 110),
      confirmed: false,
      rejected: false,
    });
  };

  push(
    'title',
    'Matter Title',
    subjectMatch?.[1] ?? (fileName ? fileName.replace(/\.[^.]+$/, '') : lines[0]?.slice(0, 90)),
    subjectMatch ? 91 : 72,
    subjectMatch?.[0] ?? lines[0] ?? 'Header line'
  );
  push('requestType', 'Request Type', requestType, 84, `Detected from wording in ${fileName ?? 'brief'}`);
  push('jurisdiction', 'Jurisdiction', jurisdiction, jurConf, `Matched jurisdiction keyword (${jurisdiction})`);
  push('practice', 'Practice Group', practice, 82, `Matched practice terms (${practice})`);
  if (clientMatch?.[1]) {
    push('clientNameEn', 'Client Name (English)', clientMatch[1], 92, clientMatch[0]);
  }
  if (arabicMatch?.[1]) {
    push('clientNameAr', 'Client Name (Arabic)', arabicMatch[1], 88, arabicMatch[0]);
  }
  if (adverseMatch?.[1]) {
    push('adverseNameEn', 'Adverse / Counterparty Name', adverseMatch[1], 90, adverseMatch[0]);
  }
  if (feeMatch?.[1]) {
    push('estimatedFeeAed', 'Estimated Fee (AED)', feeMatch[1].replace(/,/g, ''), 86, feeMatch[0]);
  }
  if (uboMatch?.[1]) {
    push('uboNameEn', 'Beneficial Owner (UBO)', uboMatch[1], 80, uboMatch[0]);
  }
  if (matterNumMatch?.[1]) {
    push('existingMatterNumber', 'Existing 3E Matter Ref', matterNumMatch[1].toUpperCase(), 95, matterNumMatch[0]);
  }

  return {
    suggestions,
    excerpt: clean.slice(0, 600),
  };
}

export function generateDocumentId(): string {
  return `doc-${crypto.randomUUID().slice(0, 8)}`;
}

export function getGateLabel(gate: GateId): string {
  const map: Record<GateId, string> = {
    G0: 'Submission',
    G1: 'Triage',
    G2: 'Conflicts',
    G3: 'Screening & KYC',
    G4: 'Risk Assessment',
    G5: 'Acceptance',
    G6: 'Engagement',
    G7: 'Opening',
    G8: 'Post-Opening',
  };
  return map[gate];
}

export type KycSubjectRole = 'client' | 'joint_client' | 'ubo' | 'director' | 'related' | 'adverse';

export interface KycSubjectOption {
  id: string;
  partyId: string;
  name: string;
  role: KycSubjectRole;
  roleLabel: string;
  entityType: 'Individual' | 'Business';
  source: 'primary_kyc' | 'request_party' | 'owner_director' | 'party_relationship';
  ownershipPct?: number;
  country?: string;
}

/**
 * Canonical deduplicated subject list shared by Phase 5 live Bridger screening
 * and the read-only IResults stored-results picker.
 */
export function collectRequestKycSubjects(
  request: IntakeRequest,
  parties: PartyRecord[],
  partyRelationships: PartyRelationship[] = []
): KycSubjectOption[] {
  const seen = new Set<string>();
  const out: KycSubjectOption[] = [];

  const roleLabels: Record<KycSubjectRole, string> = {
    client: 'Client',
    joint_client: 'Joint Client',
    ubo: 'UBO / Owner',
    director: 'Director / Officer',
    related: 'Related Party',
    adverse: 'Adverse Party',
  };

  const push = (item: Omit<KycSubjectOption, 'id' | 'roleLabel'>) => {
    const cleanName = item.name.trim();
    if (!cleanName) return;
    const dedupeKey = `${item.partyId}:${cleanName}`.toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({
      ...item,
      id: `${item.partyId}:${item.role}:${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`,
      name: cleanName,
      roleLabel:
        item.ownershipPct !== undefined && item.ownershipPct > 0
          ? `${roleLabels[item.role]} (${item.ownershipPct}%)`
          : roleLabels[item.role],
    });
  };

  const byPartyId = new Map<string, PartyRecord>();
  for (const p of parties) {
    byPartyId.set(p.id, p);
  }

  const kyc = request.kycRecords[0];
  if (kyc && kyc.clientName) {
    const pt = byPartyId.get(kyc.clientPartyId);
    push({
      partyId: kyc.clientPartyId,
      name: kyc.clientName,
      role: 'client',
      entityType: pt?.partyType === 'individual' ? 'Individual' : 'Business',
      source: 'primary_kyc',
      country: pt?.country,
    });
  }

  const linkedPartyIds = new Set<string>();
  if (kyc?.clientPartyId) linkedPartyIds.add(kyc.clientPartyId);

  for (const link of request.parties) {
    const pt = byPartyId.get(link.partyId);
    if (!pt) continue;
    linkedPartyIds.add(pt.id);
    const mappedRole: KycSubjectRole =
      link.relationship === 'joint_client'
        ? 'joint_client'
        : link.relationship === 'adverse'
          ? 'adverse'
          : link.relationship === 'client'
            ? 'client'
            : 'related';
    push({
      partyId: pt.id,
      name: pt.nameEn,
      role: mappedRole,
      entityType: pt.partyType === 'individual' ? 'Individual' : 'Business',
      source: 'request_party',
      country: pt.country,
    });
    for (const o of pt.ownersAndDirectors ?? []) {
      const ownerRole: KycSubjectRole = o.role === 'director' ? 'director' : 'ubo';
      push({
        partyId: o.id,
        name: o.nameEn,
        role: ownerRole,
        entityType: o.role === 'parent_company' || o.role === 'subsidiary' ? 'Business' : 'Individual',
        source: 'owner_director',
        ownershipPct: o.ownershipPct,
        country: o.nationalityOrCountry,
      });
    }
  }

  // Also include directly connected entities from partyRelationships (active only)
  for (const rel of partyRelationships) {
    if (rel.isHistorical) continue;
    const touchesSubject = linkedPartyIds.has(rel.subjectPartyId);
    const touchesRelated = Boolean(rel.relatedPartyId && linkedPartyIds.has(rel.relatedPartyId));
    if (!touchesSubject && !touchesRelated) continue;
    const otherId = touchesSubject ? rel.relatedPartyId ?? rel.id : rel.subjectPartyId;
    const other = byPartyId.get(otherId);
    const displayName = other?.nameEn || rel.relatedNameEn;
    if (!displayName) continue;
    const mappedRole: KycSubjectRole =
      rel.relationshipRole === 'director'
        ? 'director'
        : rel.relationshipRole === 'shareholder' ||
            rel.relationshipRole === 'beneficial_owner' ||
            rel.relationshipRole === 'senior_managing_official'
          ? 'ubo'
          : 'related';
    push({
      partyId: other?.id ?? otherId,
      name: displayName,
      role: mappedRole,
      entityType:
        other?.partyType === 'individual' ||
        rel.relationshipRole === 'director' ||
        rel.relationshipRole === 'beneficial_owner' ||
        rel.relationshipRole === 'senior_managing_official'
          ? 'Individual'
          : 'Business',
      source: 'party_relationship',
      ownershipPct: rel.ownershipPct,
      country: other?.country ?? rel.nationalityOrJurisdiction,
    });
  }

  return out;
}
