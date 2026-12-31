import crypto from 'crypto';
import { userHasAnyRole, userHasRole } from '../lib/roles.ts';
import { canRoleViewSensitiveIds, maskIdentifierValue } from './cryptoVault.ts';
import type {
  AuditEvent,
  BreakGlassRequest,
  ConflictHit,
  DelegationRule,
  DocumentRenewalRequest,
  EaTaskScope,
  EthicalWall,
  GateId,
  IntakeRequest,
  LateralHireDisclosure,
  MlroRestrictedCase,
  PartnerEaMapping,
  PartyRecord,
  PartyRelationship,
  PersonalInterestDeclaration,
  ProcessTriggerRule,
  RiskAssessment,
  RiskBand,
  RiskFactorEvaluation,
  RiskModelVersion,
  SearchListItem,
  SynonymEntry,
  UserPersona,
} from '../types/domain.ts';

// ---------------------------------------------------------------------------
// 1. Arabic Normalization, Transliteration & Phonetic/Fuzzy Conflicts Engine
// ---------------------------------------------------------------------------

const ARABIC_TO_LATIN: Record<string, string> = {
  ا: 'a',
  أ: 'a',
  إ: 'i',
  آ: 'a',
  ب: 'b',
  ت: 't',
  ث: 'th',
  ج: 'j',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'dh',
  ر: 'r',
  ز: 'z',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'd',
  ط: 't',
  ظ: 'z',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  ه: 'h',
  ة: 'a',
  و: 'w',
  ي: 'y',
  ى: 'a',
  ئ: 'y',
  ؤ: 'w',
};

export function normalizeArabic(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip harakat
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

export function transliterateToPhonetic(input: string): string {
  const normalized = normalizeArabic(input.toLowerCase());
  let out = '';
  for (const ch of normalized) {
    if (ARABIC_TO_LATIN[ch]) {
      out += ARABIC_TO_LATIN[ch];
    } else if (/[a-z0-9\s]/.test(ch)) {
      out += ch;
    } else {
      out += ' ';
    }
  }
  return out
    .replace(/\b(al|el|bin|ben|ibn)\b/g, ' $1 ')
    .replace(/ou|oo|u+/g, 'u')
    .replace(/ee|ie|i+/g, 'i')
    .replace(/aa|a+/g, 'a')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/moham+ad|muham+ad|moham+ed/g, 'mhmd')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccardAndDice(a: string, b: string): number {
  const tokensA = new Set(a.split(/\s+/).filter((t) => t.length > 1));
  const tokensB = new Set(b.split(/\s+/).filter((t) => t.length > 1));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return Math.round(((2 * overlap) / (tokensA.size + tokensB.size)) * 100);
}

export function runConflictsSearchEngine(params: {
  request: IntakeRequest;
  searchTerms: string[];
  allParties: PartyRecord[];
  allRequests: IntakeRequest[];
  ethicalWalls: EthicalWall[];
  lateralDisclosures: LateralHireDisclosure[];
  personalInterests: PersonalInterestDeclaration[];
  synonyms: SynonymEntry[];
  existingHits?: ConflictHit[];
  searchRunId: string;
}): { hits: ConflictHit[]; synonymsUsed: string[]; snapshotHash: string } {
  const {
    request,
    searchTerms,
    allParties,
    allRequests,
    ethicalWalls,
    lateralDisclosures,
    personalInterests,
    synonyms,
    existingHits = [],
    searchRunId,
  } = params;

  const activeSynonyms = synonyms.filter((s) => s.active);
  const synonymsUsed = new Set<string>();

  const expandedTerms = searchTerms.map((term) => {
    const extra: string[] = [];
    for (const syn of activeSynonyms) {
      const allForms = [syn.term, ...syn.variants];
      if (allForms.some((f) => term.toLowerCase().includes(f.toLowerCase()))) {
        synonymsUsed.add(`${syn.id} (${syn.term})`);
        for (const variant of allForms) {
          extra.push(variant);
        }
      }
    }
    return {
      raw: term,
      phonetic: transliterateToPhonetic(term),
      synonyms: extra,
    };
  });

  const hits: ConflictHit[] = [];
  const seenKeys = new Set<string>();
  const requestPartyIds = new Set(request.parties.map((p) => p.partyId));

  // Search against all parties (excluding the exact same request-only self match)
  for (const party of allParties) {
    const partyCandidates = [
      party.nameEn,
      party.nameAr ?? '',
      ...party.aliases,
      ...party.formerNames,
    ].filter(Boolean);

    for (const termObj of expandedTerms) {
      for (const candidate of partyCandidates) {
        const isSelfSameParty = requestPartyIds.has(party.id) && party.nameEn === termObj.raw;
        if (isSelfSameParty) continue;

        const exact = candidate.toLowerCase() === termObj.raw.toLowerCase();
        const candPhonetic = transliterateToPhonetic(candidate);
        const phoneticScore = tokenJaccardAndDice(termObj.phonetic, candPhonetic);
        const isArabicCrossScript =
          /[\u0600-\u06FF]/.test(termObj.raw) !== /[\u0600-\u06FF]/.test(candidate);

        if (exact || phoneticScore >= 55) {
          // Check if this party sits exclusively inside a walled matter
          const linkedWalledReq = allRequests.find(
            (r) =>
              r.id !== request.id &&
              r.parties.some((rp) => rp.partyId === party.id) &&
              ethicalWalls.some((w) => w.requestId === r.id)
          );
          const wall = linkedWalledReq
            ? ethicalWalls.find((w) => w.requestId === linkedWalledReq.id)
            : undefined;

          const dedupKey = `${party.id}-${termObj.raw}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);

          const priorHit = existingHits.find(
            (h) => h.matchedRecordId === party.id && h.queriedPartyName === termObj.raw
          );

          const confidence = exact ? 99 : Math.min(96, Math.max(60, phoneticScore + 15));
          const matchType: ConflictHit['matchType'] = exact
            ? 'exact'
            : isArabicCrossScript
              ? 'arabic_transliteration'
              : termObj.synonyms.length > 0
                ? 'synonym'
                : 'fuzzy';

          hits.push({
            id: priorHit?.id ?? `hit-${crypto.randomUUID().slice(0, 8)}`,
            searchRunId,
            queriedPartyName: termObj.raw,
            matchedRecordId: wall ? linkedWalledReq!.id : party.id,
            matchedNameEn: wall ? 'Walled Matter Hit' : party.nameEn,
            matchedNameAr: wall ? undefined : party.nameAr,
            matchedContext: wall
              ? 'Active Ethical Wall - Details Masked'
              : `${party.source} (${party.country})`,
            matchType,
            confidence,
            suggestedGroup: confidence >= 85 || wall ? 'issue' : confidence >= 65 ? 'uncertain' : 'no_issue',
            suggestionReason: wall
              ? 'Match Reason: Active Ethical Wall matter intersection (details masked).'
              : isArabicCrossScript
                ? `Cross-script Arabic/Latin transliteration match (${confidence}% phonetic overlap). Suggestion only.`
                : `Token & synonym similarity match (${confidence}%). Suggestion only.`,
            disposition: priorHit?.disposition ?? 'pending',
            dispositionReason: priorHit?.dispositionReason,
            issueClassification: priorHit?.issueClassification,
            reviewedBy: priorHit?.reviewedBy,
            reviewedByName: priorHit?.reviewedByName,
            reviewedAt: priorHit?.reviewedAt,
            isWalledMasked: Boolean(wall),
            maskedContactPerson: wall ? `${wall.approvedBy} (Conflicts Counsel)` : undefined,
            deltaNew: existingHits.length > 0 && !priorHit,
          });
        }
      }
    }
  }

  // Search Lateral Hire Disclosures
  for (const lat of lateralDisclosures) {
    for (const disclosed of [...lat.disclosedClientsAndMatters, ...lat.disclosedAdverseMatters]) {
      const dispPhonetic = transliterateToPhonetic(disclosed);
      for (const termObj of expandedTerms) {
        const score = tokenJaccardAndDice(termObj.phonetic, dispPhonetic);
        if (score >= 50) {
          const dedupKey = `lat-${lat.id}-${disclosed}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          hits.push({
            id: `hit-${crypto.randomUUID().slice(0, 8)}`,
            searchRunId,
            queriedPartyName: termObj.raw,
            matchedRecordId: lat.id,
            matchedNameEn: `${disclosed} [Lateral Hire Disclosure]`,
            matchedContext: `Lateral Candidate: ${lat.candidateName} (${lat.targetPractice})`,
            matchType: 'fuzzy',
            confidence: Math.min(92, score + 15),
            suggestedGroup: 'issue',
            suggestionReason: 'Matches incoming lateral hire conflict declaration; review wall coverage.',
            disposition: 'pending',
            isWalledMasked: false,
            deltaNew: existingHits.length > 0,
          });
        }
      }
    }
  }

  // Search Personal Interest Declarations
  for (const pid of personalInterests) {
    const pidPhonetic = transliterateToPhonetic(`${pid.entityNameEn} ${pid.entityNameAr ?? ''}`);
    for (const termObj of expandedTerms) {
      const score = tokenJaccardAndDice(termObj.phonetic, pidPhonetic);
      if (score >= 50) {
        const dedupKey = `pid-${pid.id}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        hits.push({
          id: `hit-${crypto.randomUUID().slice(0, 8)}`,
          searchRunId,
          queriedPartyName: termObj.raw,
          matchedRecordId: pid.id,
          matchedNameEn: `${pid.entityNameEn} [Personal Interest]`,
          matchedNameAr: pid.entityNameAr,
          matchedContext: `Declared by ${pid.userName} (${pid.relationship})`,
          matchType: 'fuzzy',
          confidence: Math.min(90, score + 15),
          suggestedGroup: 'issue',
          suggestionReason: 'Personal interest declaration overlap - classify as personal_interest if relevant.',
          disposition: 'pending',
          isWalledMasked: false,
          deltaNew: existingHits.length > 0,
        });
      }
    }
  }

  // Search Historical Requests & Declines
  for (const histReq of allRequests) {
    if (histReq.id === request.id) continue;
    const reqWall = ethicalWalls.find((w) => w.requestId === histReq.id && w.status === 'active');
    const histPhonetic = transliterateToPhonetic(histReq.title);
    for (const termObj of expandedTerms) {
      const score = tokenJaccardAndDice(termObj.phonetic, histPhonetic);
      if (score >= 58) {
        const dedupKey = `reqhist-${histReq.id}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        const priorHit = existingHits.find((h) => h.matchedRecordId === histReq.id);
        const isDecline = histReq.sideState === 'Rejected' || histReq.conflictRun?.outcome === 'decline';
        hits.push({
          id: priorHit?.id ?? `hit-${crypto.randomUUID().slice(0, 8)}`,
          searchRunId,
          queriedPartyName: termObj.raw,
          matchedRecordId: histReq.id,
          matchedNameEn: reqWall ? 'Walled Matter Hit' : `${histReq.referenceNumber}: ${histReq.title}`,
          matchedContext: reqWall
            ? 'Active Ethical Wall - Details Masked'
            : isDecline
              ? `Historical Declined Mandate (${histReq.practice})`
              : `Historical Request - ${histReq.state} (${histReq.practice})`,
          matchType: 'fuzzy',
          confidence: Math.min(92, score + 10),
          suggestedGroup: reqWall || isDecline ? 'issue' : 'uncertain',
          suggestionReason: reqWall
            ? 'Match Reason: Active Ethical Wall matter intersection (details masked).'
            : isDecline
              ? `Prior declined matter title overlap (${score}%). Suggestion only.`
              : `Historical mandate overlap (${score}%). Suggestion only.`,
          disposition: priorHit?.disposition ?? 'pending',
          dispositionReason: priorHit?.dispositionReason,
          issueClassification: priorHit?.issueClassification,
          reviewedBy: priorHit?.reviewedBy,
          reviewedByName: priorHit?.reviewedByName,
          reviewedAt: priorHit?.reviewedAt,
          isWalledMasked: Boolean(reqWall),
          maskedContactPerson: reqWall ? `${reqWall.approvedBy} (Conflicts Counsel)` : undefined,
          deltaNew: existingHits.length > 0 && !priorHit,
        });
      }
    }
  }

  const snapshotHash =
    'sha256:' +
    crypto
      .createHash('sha256')
      .update(JSON.stringify({ searchTerms, hitIds: hits.map((h) => h.matchedRecordId) }))
      .digest('hex')
      .slice(0, 32);

  return {
    hits,
    synonymsUsed: Array.from(synonymsUsed),
    snapshotHash,
  };
}

// ---------------------------------------------------------------------------
// 2. Explainable Risk Scoring & Process Trigger Evaluation
// ---------------------------------------------------------------------------

export function evaluateRiskAssessment(params: {
  request: IntakeRequest;
  parties: PartyRecord[];
  model: RiskModelVersion;
  rules: ProcessTriggerRule[];
  existingAssessment?: RiskAssessment;
}): RiskAssessment {
  const { request, parties, model, rules, existingAssessment } = params;

  const clientParties = request.parties
    .filter((l) => l.relationship === 'client' || l.relationship === 'joint_client')
    .map((l) => parties.find((p) => p.id === l.partyId))
    .filter((p): p is PartyRecord => Boolean(p));

  const primaryClient = clientParties[0];
  const allOwners = clientParties.flatMap((p) => p.ownersAndDirectors);
  const allScreeningMatches = request.kycRecords.flatMap((k) => k.screeningMatches);

  const pickOption = (
    factorId: string,
    targetLabelPrefix: string | null,
    note?: string
  ): RiskFactorEvaluation => {
    const factor = model.factors.find((f) => f.id === factorId)!;
    const activeOptions = factor.options.filter((o) => !o.retired);
    if (!targetLabelPrefix) {
      // Missing or unknown answer scores highest points until resolved
      const maxOpt = activeOptions.reduce((a, b) => (b.points > a.points ? b : a), activeOptions[0]);
      return {
        factorId: factor.id,
        factorName: factor.name,
        selectedOptionId: null,
        selectedLabel: `Missing / Unknown (defaults to max: ${maxOpt.label})`,
        points: maxOpt.points,
        maxPoints: factor.maxPoints,
        missingOrUnknown: true,
        complianceNote: note ?? 'Awaiting input - highest risk points applied until resolved.',
      };
    }
    const matched =
      activeOptions.find((o) => o.label.toLowerCase().startsWith(targetLabelPrefix.toLowerCase())) ??
      activeOptions[activeOptions.length - 1];
    return {
      factorId: factor.id,
      factorName: factor.name,
      selectedOptionId: matched.id,
      selectedLabel: matched.label,
      points: matched.points,
      maxPoints: factor.maxPoints,
      missingOrUnknown: false,
      complianceNote: note,
    };
  };

  // Factor 1: Country
  const hasHighCountry =
    request.jurisdiction === 'other' ||
    clientParties.some((p) => p.countryRisk === 'high') ||
    allOwners.some((o) => o.nationalityOrCountry.toLowerCase().includes('high-risk'));
  const hasElevCountry =
    request.jurisdiction === 'KSA' || clientParties.some((p) => p.countryRisk === 'elevated');
  const countryEval = pickOption(
    'f_country',
    !primaryClient ? null : hasHighCountry ? 'High-risk' : hasElevCountry ? 'Elevated' : 'Standard'
  );

  // Factor 2: Client type & structure
  const clientTypeEval = pickOption(
    'f_client_type',
    !primaryClient
      ? null
      : primaryClient.ownershipComplexity === 'trust_nominee' || primaryClient.partyType === 'trust_foundation'
        ? 'Trust, foundation'
        : primaryClient.partyType === 'company'
          ? 'Private company'
          : 'Individual, listed'
  );

  // Factor 3: Beneficial ownership
  const anyKyc = request.kycRecords[0];
  const uboEval = pickOption(
    'f_ubo',
    !anyKyc
      ? null
      : anyKyc.uboVerified
        ? 'Fully verified'
        : primaryClient?.ownershipComplexity === 'trust_nominee' || anyKyc.cddStatus === 'incomplete_refer_mlro'
          ? 'Unclear or nominee'
          : 'Partly verified'
  );

  // Factor 4: PEP exposure
  const hasCurrentPep =
    allOwners.some((o) => o.pepStatus === 'current_pep_or_family') ||
    allScreeningMatches.some((m) => m.listSource === 'PEP Watchlist' && m.disposition === 'true_match');
  const hasFormerPep = allOwners.some((o) => o.pepStatus === 'former_or_associate_low');
  const pepEval = pickOption(
    'f_pep',
    !primaryClient ? null : hasCurrentPep ? 'Current PEP' : hasFormerPep ? 'Former or associate' : 'None'
  );

  // Factor 5: Adverse media
  const adverseEval = pickOption(
    'f_adverse',
    request.adverseMediaLevel === 'serious_recent'
      ? 'Serious or recent'
      : request.adverseMediaLevel === 'minor_dated'
        ? 'Minor or dated'
        : 'None'
  );

  // Factor 6: Service type
  const serviceEval = pickOption(
    'f_service',
    request.serviceComplexity === 'in_scope_complex'
      ? 'In scope, complex'
      : request.serviceComplexity === 'in_scope_routine'
        ? 'In scope, routine'
        : 'Outside AML scope'
  );

  // Factor 7: Funds and transaction
  const fundsEval = pickOption(
    'f_funds',
    request.fundsType === 'client_money_or_unclear'
      ? 'Client money'
      : request.fundsType === 'transaction_clear'
        ? 'Transaction'
        : 'Fees only'
  );

  // Factor 8: Delivery channel
  const channelEval = pickOption(
    'f_channel',
    request.deliveryChannel === 'intermediary_no_direct'
      ? 'Through an intermediary'
      : request.deliveryChannel === 'remote_verified'
        ? 'Remote'
        : 'Met and verified'
  );

  // Factor 9: Industry
  const industryEval = pickOption(
    'f_industry',
    !primaryClient
      ? null
      : primaryClient.industryRisk === 'high'
        ? 'High risk'
        : primaryClient.industryRisk === 'elevated'
          ? 'Elevated'
          : 'Standard'
  );

  const factorBreakdown = [
    countryEval,
    clientTypeEval,
    uboEval,
    pepEval,
    adverseEval,
    serviceEval,
    fundsEval,
    channelEval,
    industryEval,
  ];

  // Preserve manual compliance notes if present
  if (existingAssessment) {
    for (const item of factorBreakdown) {
      const prev = existingAssessment.factorBreakdown.find((x) => x.factorId === item.factorId);
      if (prev?.complianceNote && !item.missingOrUnknown) {
        item.complianceNote = prev.complianceNote;
        item.evidenceRef = prev.evidenceRef;
      }
    }
  }

  const rawScore = Math.min(
    100,
    factorBreakdown.reduce((sum, f) => sum + f.points, 0)
  );

  let computedBand: RiskBand =
    rawScore <= model.bands.lowMax
      ? 'Low'
      : rawScore <= model.bands.mediumMax
        ? 'Medium'
        : 'High';

  const triggeredOverrides: string[] = [];
  const hasConfirmedSanctions = allScreeningMatches.some(
    (m) =>
      (m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List') &&
      (m.disposition === 'true_match' || m.disposition === 'unresolved')
  );

  if (hasConfirmedSanctions) {
    triggeredOverrides.push('SANCTIONS_BLOCK_MLRO: Sanctions match blocks request and routes to MLRO regardless of score.');
    computedBand = 'High';
  }
  if (hasCurrentPep || hasHighCountry) {
    triggeredOverrides.push('HIGH_RISK_FLOOR: Current PEP or High-Risk Country sets minimum rating of High.');
    computedBand = 'High';
  }
  if (factorBreakdown.some((f) => f.missingOrUnknown)) {
    triggeredOverrides.push('MISSING_ANSWER_MAX: Missing/unknown answers score maximum factor points until resolved.');
  }

  let effectiveBand: RiskBand = computedBand;
  const manualOverride = existingAssessment?.manualOverride;
  if (manualOverride?.status === 'approved' && !hasConfirmedSanctions) {
    effectiveBand = manualOverride.requestedBand;
    triggeredOverrides.push(`MANUAL_OVERRIDE_APPROVED: Adjusted to ${effectiveBand} (${manualOverride.reason}).`);
  }

  // Evaluate Process Trigger Rules
  const hasUnresolvedConflict =
    Boolean(request.conflictRun?.hits.some((h) => h.disposition === 'issue_confirmed' || h.disposition === 'waiver_required')) ||
    Boolean(request.conflictRun?.counselEscalated);
  const inAmlScope = request.serviceComplexity !== 'outside_aml' || request.kycRecords.some((k) => k.inAmlScope);
  const hasEthicalWallNeed =
    request.confidentialityLevel === 'highly_confidential' ||
    Boolean(request.conflictRun?.hits.some((h) => h.isWalledMasked));
  const needsWaiver = Boolean(
    request.conflictRun?.hits.some((h) => h.disposition === 'waiver_required') ||
      request.conflictRun?.waiversAndConditions.some((w) => w.kind === 'waiver' || w.kind === 'consent_letter')
  );

  const missingCriticalInputs = !primaryClient || request.kycRecords.length === 0;
  const triggeredProcesses = rules
    .filter((r) => r.active)
    .map((rule) => {
      let required = false;
      let reason = '';
      switch (rule.processName) {
        case 'Conflicts search':
          required = true;
          reason = 'Mandatory for every new client, matter, or party.';
          break;
        case 'Sanctions screening':
          required = true;
          reason = 'Mandatory UAE Local & UN Consolidated screening for every client and required related party.';
          break;
        case 'Full CDD and beneficial ownership':
          required = inAmlScope || missingCriticalInputs;
          reason = missingCriticalInputs
            ? 'Stricter route applied: missing client/KYC input defaults Full CDD to required.'
            : inAmlScope
              ? 'Matter is in AML scope (Cabinet Resolution No. 134 of 2025).'
              : 'Outside AML scope and firm fast-track/simplified exemption applies.';
          break;
        case 'Enhanced due diligence':
          required =
            missingCriticalInputs ||
            hasCurrentPep ||
            hasHighCountry ||
            primaryClient?.ownershipComplexity === 'trust_nominee' ||
            effectiveBand === 'High';
          reason = missingCriticalInputs
            ? 'Stricter route applied: missing/ambiguous client data triggers EDD until resolved.'
            : required
              ? 'Triggered by PEP exposure, high-risk jurisdiction, layered/trust structure, or High risk rating.'
              : 'Not triggered: standard/medium risk without PEP or high-risk country.';
          break;
        case 'Source of funds and wealth':
          required = missingCriticalInputs || effectiveBand === 'High' || request.fundsType !== 'fees_only_clear';
          reason = missingCriticalInputs
            ? 'Stricter route applied: missing funds/client verification triggers SoF/SoW.'
            : required
              ? 'Triggered by High risk rating, transaction funding, or client money handling.'
              : 'Fees-only clear source on non-High risk matter.';
          break;
        case 'Committee or GC approval':
          required = effectiveBand === 'High' || hasUnresolvedConflict || request.confidentialityLevel !== 'standard';
          reason = required
            ? 'Triggered by High risk, conflict escalation, or restricted/sensitive mandate.'
            : 'Standard Partner approval / Fast Track eligible.';
          break;
        case 'Ethical wall':
          required = hasEthicalWallNeed;
          reason = required
            ? 'Triggered by confidentiality classification or walled conflict intersection.'
            : 'No ethical wall condition identified.';
          break;
        case 'Waiver or consent':
          required = needsWaiver;
          reason = required
            ? 'Conflicts Counsel requires signed client waiver/consent letter.'
            : 'No waiver or consent letter required.';
          break;
        default:
          required = true;
          reason = 'Policy baseline.';
      }
      return {
        processName: rule.processName,
        status: required ? ('required' as const) : ('not_applicable' as const),
        ruleId: `${rule.id} (${rule.version})`,
        reason,
      };
    });

  return {
    modelVersion: model.version,
    evaluatedAt: new Date().toISOString(),
    factorBreakdown,
    rawScore,
    computedBand,
    effectiveBand,
    triggeredOverrides,
    triggeredProcesses,
    manualOverride,
  };
}

// ---------------------------------------------------------------------------
// 3. Row-Level Security (RLS) & Ethical Wall Access Policy Enforcement
// ---------------------------------------------------------------------------

export function hasActiveBreakGlassForRequest(
  userId: string,
  requestId: string,
  wallExists: boolean,
  breakGlassRequests: BreakGlassRequest[] = []
): boolean {
  const now = Date.now();
  return breakGlassRequests.some(
    (bg) =>
      bg.requesterId === userId &&
      bg.targetRequestId === requestId &&
      bg.status === 'approved_active' &&
      Boolean(bg.expiresAt && new Date(bg.expiresAt).getTime() > now) &&
      (!wallExists || bg.gcApproved)
  );
}

export function isUserWalledOut(
  user: UserPersona,
  request: IntakeRequest,
  ethicalWalls: EthicalWall[],
  breakGlassRequests: BreakGlassRequest[] = []
): boolean {
  const today = new Date().toISOString().slice(0, 10);
  const walls = ethicalWalls.filter(
    (w) =>
      w.requestId === request.id &&
      w.status === 'active' &&
      w.startDate <= today &&
      (!w.endDate || w.endDate >= today)
  );
  if (walls.length === 0) return false;
  for (const wall of walls) {
    const blockedByWall =
      (wall.wallType === 'exclusionary' && wall.excludedUserIds.includes(user.id)) ||
      (wall.wallType === 'inclusionary' && !wall.memberUserIds.includes(user.id));
    if (blockedByWall && !hasActiveBreakGlassForRequest(user.id, request.id, true, breakGlassRequests)) {
      return true;
    }
  }
  return false;
}

export function isUserWalledOutOfRecordId(
  user: UserPersona,
  recordId: string,
  ethicalWalls: EthicalWall[],
  breakGlassRequests: BreakGlassRequest[] = []
): boolean {
  const today = new Date().toISOString().slice(0, 10);
  const walls = ethicalWalls.filter(
    (w) =>
      w.requestId === recordId &&
      w.status === 'active' &&
      w.startDate <= today &&
      (!w.endDate || w.endDate >= today)
  );
  if (walls.length === 0) return false;
  for (const wall of walls) {
    const blockedByWall =
      (wall.wallType === 'exclusionary' && wall.excludedUserIds.includes(user.id)) ||
      (wall.wallType === 'inclusionary' && !wall.memberUserIds.includes(user.id));
    if (blockedByWall && !hasActiveBreakGlassForRequest(user.id, recordId, true, breakGlassRequests)) {
      return true;
    }
  }
  return false;
}

export function getActiveEaMappingForPartner(
  eaUserId: string,
  partnerUserId: string,
  partnerEaMappings: PartnerEaMapping[] = []
): PartnerEaMapping | undefined {
  const now = Date.now();
  return partnerEaMappings.find((m) => {
    if (m.status !== 'active') return false;
    if (!m.partnerUserId || m.eaUserId !== eaUserId || m.partnerUserId !== partnerUserId) return false;
    if (m.effectiveTo && new Date(m.effectiveTo).getTime() < now) return false;
    return true;
  });
}

export function canEaPerformTask(
  user: UserPersona,
  request: IntakeRequest,
  requiredScope: EaTaskScope,
  ethicalWalls: EthicalWall[],
  breakGlassRequests: BreakGlassRequest[] = [],
  partnerEaMappings: PartnerEaMapping[] = [],
  documentRenewalRequests: DocumentRenewalRequest[] = []
): boolean {
  // Ethical Wall Supremacy: ALWAYS deny if walled out
  if (isUserWalledOut(user, request, ethicalWalls, breakGlassRequests)) return false;
  if (!userHasRole(user, 'executive_assistant')) return false;
  const mapping = getActiveEaMappingForPartner(user.id, request.responsiblePartnerId, partnerEaMappings);
  if (mapping && mapping.taskScopes.includes(requiredScope)) return true;
  // Direct renewal / rejected re-upload routing override (scoped only to expiry_renewals)
  if (requiredScope === 'expiry_renewals') {
    return documentRenewalRequests.some(
      (dr) =>
        dr.requestId === request.id &&
        (dr.assignedEaId === user.id || dr.uploadedByEaId === user.id) &&
        ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)
    );
  }
  return false;
}

export function canUserAccessRequest(
  user: UserPersona,
  request: IntakeRequest,
  ethicalWalls: EthicalWall[],
  breakGlassRequests: BreakGlassRequest[] = [],
  partnerEaMappings: PartnerEaMapping[] = [],
  documentRenewalRequests: DocumentRenewalRequest[] = []
): boolean {
  // 1. Ethical wall exclusion always wins (deny by default; overrides it_admin, management_committee, AND EA mappings)
  if (isUserWalledOut(user, request, ethicalWalls, breakGlassRequests)) {
    return false;
  }

  // 2. Role + attribute access checks (multi-role aware)
  if (
    userHasAnyRole(user, [
      'conflicts_analyst',
      'conflicts_counsel',
      'kyc_analyst',
      'compliance_mlro',
      'general_counsel',
      'management_committee',
      'read_only_auditor',
    ])
  ) {
    return true;
  }

  if (userHasRole(user, 'finance') && ['Engagement letter', 'Opening', 'Open'].includes(request.state)) {
    return true;
  }

  if (
    userHasRole(user, 'it_admin') &&
    (request.confidentialityLevel !== 'highly_confidential' ||
      hasActiveBreakGlassForRequest(user.id, request.id, false, breakGlassRequests))
  ) {
    return true;
  }

  // Executive Assistant scoped access (ONLY mapped Partner with active scopes OR directly assigned renewal/rejection)
  if (userHasRole(user, 'executive_assistant')) {
    const mapping = getActiveEaMappingForPartner(user.id, request.responsiblePartnerId, partnerEaMappings);
    if (mapping && mapping.taskScopes.length > 0) return true;
    const hasAssignedRenewal = documentRenewalRequests.some(
      (dr) =>
        dr.requestId === request.id &&
        (dr.assignedEaId === user.id || dr.uploadedByEaId === user.id) &&
        ['pending', 'rejected_reupload', 'uploaded'].includes(dr.status)
    );
    if (hasAssignedRenewal) return true;
    // Do NOT allow practice-wide fallback for EAs
    if (request.requesterId === user.id) return true;
    if (hasActiveBreakGlassForRequest(user.id, request.id, false, breakGlassRequests)) return true;
    return false;
  }

  // Requester / Fee Earner / Responsible Partner: own requests or same practice/office if standard confidentiality
  const normalizedUserEmail = (user.email ?? '').trim().toLowerCase();
  const isParticipant =
    request.requesterId === user.id ||
    (Boolean(normalizedUserEmail) &&
      Boolean(request.requesterEmail) &&
      request.requesterEmail!.trim().toLowerCase() === normalizedUserEmail) ||
    request.responsiblePartnerId === user.id ||
    request.feeEarnerIds.includes(user.id);
  if (isParticipant) return true;

  if (
    request.confidentialityLevel === 'standard' &&
    Boolean(request.practice) &&
    request.practice === user.practice &&
    userHasAnyRole(user, ['requester', 'fee_earner', 'responsible_partner'])
  ) {
    return true;
  }

  if (hasActiveBreakGlassForRequest(user.id, request.id, false, breakGlassRequests)) {
    return true;
  }

  return false;
}

export function sanitizePartyForRole(user: UserPersona, party: PartyRecord): PartyRecord {
  const canViewIds = canRoleViewSensitiveIds(user.roles?.length ? user.roles : [user.role]);
  if (canViewIds) return party;
  const ids = party.identifiers ?? {};
  return {
    ...party,
    identifiers: {
      ...ids,
      emiratesIdOrNationalId: maskIdentifierValue(ids.emiratesIdOrNationalId),
      emiratesId: maskIdentifierValue(ids.emiratesId),
      passportNumber: maskIdentifierValue(ids.passportNumber),
      tradeLicenseOrPassport: maskIdentifierValue(ids.tradeLicenseOrPassport),
      tradeLicense: maskIdentifierValue(ids.tradeLicense),
    },
  };
}

export function sanitizeRequestForRole(
  user: UserPersona,
  request: IntakeRequest,
  mlroOverride = false
): IntakeRequest {
  // Never reveal MLRO suspicious activity / freezing internals to non-MLRO roles
  const isMlro = userHasRole(user, 'compliance_mlro') || mlroOverride;
  const isKycOrCompliance =
    isMlro || userHasAnyRole(user, ['kyc_analyst', 'read_only_auditor']);
  const canViewIds =
    mlroOverride || canRoleViewSensitiveIds(user.roles?.length ? user.roles : [user.role]);

  return {
    ...request,
    kycRecords: request.kycRecords.map((k) => ({
      ...k,
      // Field-level protection for Source of Wealth & detailed screening evidence for non-KYC/MLRO roles
      sourceOfWealth: isKycOrCompliance ? k.sourceOfWealth : '[Field-Level Protected - KYC/Compliance Only]',
      sourceOfFunds: isKycOrCompliance || userHasRole(user, 'finance') ? k.sourceOfFunds : '[Protected]',
      screeningMatches: isKycOrCompliance
        ? k.screeningMatches
        : k.screeningMatches.map((m) => ({
            ...m,
            evidenceSummary: '[Restricted - Screening Team Only]',
            details: undefined,
            matchedName: m.listSource === 'UAE Local Terrorist List' || m.listSource === 'UN Consolidated List'
              ? '[Compliance Screening Match - Details Restricted]'
              : m.matchedName,
          })),
      ...(canViewIds
        ? {}
        : {
            uaePassRef: k.uaePassRef ? maskIdentifierValue(k.uaePassRef) : k.uaePassRef,
            externalPortalToken: undefined,
            eddNotes: k.eddNotes
              ? k.eddNotes.replace(/\b\d{3}-\d{4}-\d{7}-\d\b/g, '784-****-*******-*')
              : k.eddNotes,
            sofExtractionSummary: k.sofExtractionSummary
              ? k.sofExtractionSummary.replace(/\b\d{3}-\d{4}-\d{7}-\d\b/g, '784-****-*******-*')
              : k.sofExtractionSummary,
          }),
    })),
  };
}

export function canUserAccessMlroStore(
  user: UserPersona,
  delegations: DelegationRule[] = [],
  personas: UserPersona[] = []
): boolean {
  if (userHasRole(user, 'compliance_mlro')) return true;
  const now = Date.now();
  return delegations.some((d) => {
    if (!d.active || d.toUserId !== user.id) return false;
    if (new Date(d.startsAt).getTime() > now || new Date(d.expiresAt).getTime() < now) return false;
    const principal = personas.find((p) => p.id === d.fromUserId);
    return userHasRole(principal, 'compliance_mlro');
  });
}

export function checkSegregationOfDuties(
  user: UserPersona,
  request: IntakeRequest,
  action: 'approve_request' | 'disposition_conflict' | 'approve_urgent_opening'
): { allowed: boolean; reason?: string } {
  // Hard Governance Guardrail: Partner-EA mapping NEVER grants approval or conflict clearance inheritance
  if (
    userHasRole(user, 'executive_assistant') &&
    !userHasAnyRole(user, ['conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'management_committee'])
  ) {
    return {
      allowed: false,
      reason: `Governance guardrail: ${user.name} (Executive Assistant) cannot perform ${action.replace(/_/g, ' ')}. Partner–EA mapping never grants approval or conflict clearance inheritance.`,
    };
  }
  const isRequesterOrRp =
    request.requesterId === user.id || request.responsiblePartnerId === user.id;

  if (isRequesterOrRp) {
    return {
      allowed: false,
      reason: `Segregation of Duties violation: ${user.name} (${user.roleLabel}) is Requester or Responsible Partner on ${request.referenceNumber} and cannot perform ${action.replace(/_/g, ' ')}.`,
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// 4. Append-Only SHA-256 Hash-Chained Audit Trail
// ---------------------------------------------------------------------------

export function appendAuditEvent(
  auditLog: AuditEvent[],
  params: {
    actor: UserPersona;
    action: string;
    objectType: string;
    objectId: string;
    beforeValue?: string;
    afterValue?: string;
    reason?: string;
    correlationId?: string;
    restrictedStore?: boolean;
    delegateId?: string;
    delegateName?: string;
    delegateFor?: string;
    delegateForUserId?: string;
    ipAddress?: string;
    deviceInfo?: string;
  }
): AuditEvent {
  const prev = auditLog[auditLog.length - 1];
  const prevHash = prev ? prev.hash : '0000000000000000000000000000000000000000000000000000000000000000';
  const sequence = prev ? prev.sequence + 1 : 1;
  const timestampUtc = new Date().toISOString();
  const correlationId = params.correlationId ?? `corr-${crypto.randomUUID().slice(0, 8)}`;

  const payloadForHash = JSON.stringify({
    sequence,
    timestampUtc,
    actorId: params.actor.id,
    delegateId: params.delegateId ?? null,
    action: params.action,
    objectType: params.objectType,
    objectId: params.objectId,
    beforeValue: params.beforeValue ?? null,
    afterValue: params.afterValue ?? null,
    reason: params.reason ?? null,
    correlationId,
    prevHash,
  });

  const hash = crypto.createHash('sha256').update(payloadForHash).digest('hex');

  const event: AuditEvent = {
    id: `aud-${String(sequence).padStart(5, '0')}`,
    sequence,
    timestampUtc,
    actorId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    delegateId: params.delegateId,
    delegateName: params.delegateName,
    delegateFor: params.delegateFor ?? params.delegateName,
    delegateForUserId: params.delegateForUserId,
    ipAddress: params.ipAddress ?? '10.24.18.42',
    device: params.deviceInfo ?? 'Entra-Managed Workstation',
    action: params.action,
    objectType: params.objectType,
    objectId: params.objectId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    reason: params.reason,
    correlationId,
    restrictedStore: Boolean(params.restrictedStore),
    prevHash,
    hash,
  };

  auditLog.push(event);
  return event;
}

export function verifyAuditChain(auditLog: AuditEvent[]): {
  valid: boolean;
  checkedCount: number;
  brokenAtSequence?: number;
} {
  let expectedPrev = '0000000000000000000000000000000000000000000000000000000000000000';
  for (const ev of auditLog) {
    if (ev.prevHash !== expectedPrev) {
      return { valid: false, checkedCount: ev.sequence, brokenAtSequence: ev.sequence };
    }
    const payloadForHash = JSON.stringify({
      sequence: ev.sequence,
      timestampUtc: ev.timestampUtc,
      actorId: ev.actorId,
      delegateId: ev.delegateId ?? null,
      action: ev.action,
      objectType: ev.objectType,
      objectId: ev.objectId,
      beforeValue: ev.beforeValue ?? null,
      afterValue: ev.afterValue ?? null,
      reason: ev.reason ?? null,
      correlationId: ev.correlationId,
      prevHash: ev.prevHash,
    });
    const recomputed = crypto.createHash('sha256').update(payloadForHash).digest('hex');
    if (recomputed !== ev.hash) {
      return { valid: false, checkedCount: ev.sequence, brokenAtSequence: ev.sequence };
    }
    expectedPrev = ev.hash;
  }
  return { valid: true, checkedCount: auditLog.length };
}

export function updateGateStatus(
  request: IntakeRequest,
  gateId: GateId,
  status: 'pending' | 'in_progress' | 'passed' | 'blocked' | 'skipped_na',
  actorName: string,
  evidenceSummary?: string
) {
  const g = request.gates.find((x) => x.gate === gateId);
  if (!g) return;
  g.status = status;
  if (status === 'passed' || status === 'skipped_na') {
    g.completedAt = new Date().toISOString();
    g.completedBy = actorName;
  }
  if (evidenceSummary) {
    g.evidenceSummary = evidenceSummary;
  }
}

export function scorePartySearchMatch(party: PartyRecord, rawQuery: string): number {
  const q = rawQuery.trim();
  if (!q) return 100;
  const qLower = q.toLowerCase();
  const qNormAr = normalizeArabic(q);
  const qPhonetic = transliterateToPhonetic(q);

  const fields = [
    party.nameEn,
    party.nameAr ?? '',
    ...party.aliases,
    ...party.formerNames,
    ...(party.tradingNames ?? []),
    ...(party.transliterationVariants ?? []),
    party.threeEPartyId ?? '',
    party.identifiers.tradeLicense ?? '',
    party.identifiers.tradeLicenseOrPassport ?? '',
    party.identifiers.emiratesId ?? '',
    party.identifiers.emiratesIdOrNationalId ?? '',
    party.identifiers.passportNumber ?? '',
    party.identifiers.lei ?? '',
    party.identifiers.duns ?? '',
    party.country,
  ].filter(Boolean);

  let best = 0;
  for (const field of fields) {
    const fLower = field.toLowerCase();
    if (fLower === qLower || normalizeArabic(field) === qNormAr) return 100;
    if (fLower.includes(qLower) || normalizeArabic(field).includes(qNormAr)) {
      best = Math.max(best, 88);
      continue;
    }
    const fPhonetic = transliterateToPhonetic(field);
    if (fPhonetic.includes(qPhonetic) && qPhonetic.length >= 3) {
      best = Math.max(best, 82);
    }
    const dice = tokenJaccardAndDice(qPhonetic, fPhonetic);
    if (dice >= 45) {
      best = Math.max(best, Math.min(92, dice + 15));
    }
  }
  return best;
}

const DEDUP_STOP_TOKENS = new Set([
  'al', 'el', 'the', 'and', 'of', 'for', 'in', 'at', 'by', 'to', 'bin', 'ben', 'ibn',
  'co', 'company', 'corp', 'corporation', 'inc', 'incorporated', 'ltd', 'limited',
  'llc', 'llp', 'plc', 'pjsc', 'psc', 'fz', 'fze', 'fzc', 'fzco', 'dmcc', 'difc', 'adgm',
  'group', 'holding', 'holdings', 'partners', 'partnership', 'ventures', 'capital',
  'international', 'global', 'services', 'service', 'trading', 'trade', 'general',
  'management', 'investment', 'investments', 'fund', 'trust', 'foundation', 'est',
  'establishment', 'sh', 'mm', 'shrka', 'shrk', 'dmm', 'mjmuaa', 'almjmwaa',
]);

const MAX_TOKEN_BUCKET_SIZE = 35;
const MAX_NEW_DEDUP_CANDIDATES = 250;

export function detectDuplicatePartyCandidates(
  parties: PartyRecord[],
  existingDecisions: Array<{
    id: string;
    partyAId: string;
    partyBId: string;
    matchScore: number;
    matchReasons: string[];
    status: 'pending' | 'merged' | 'dismissed';
    reviewedBy?: string;
    reviewedAt?: string;
    notes?: string;
  }>
) {
  const active = parties.filter((p) => !p.isMerged);
  const existingOut = [...existingDecisions];

  const pairKey = (a: string, b: string) => (a < b ? `${a}::${b}` : `${b}::${a}`);
  const seen = new Set(existingOut.map((r) => pairKey(r.partyAId, r.partyBId)));

  // Precompute phonetic strings, distinctive tokens, and identifiers once per party - O(N)
  const pre = active.map((p) => {
    const phonEn = transliterateToPhonetic(p.nameEn || '');
    const phonAr = p.nameAr ? transliterateToPhonetic(p.nameAr) : '';
    const tokensEn = phonEn
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !DEDUP_STOP_TOKENS.has(t) && !/^\d+$/.test(t));
    const tokensAr = phonAr
      ? phonAr
          .split(/\s+/)
          .filter((t) => t.length >= 3 && !DEDUP_STOP_TOKENS.has(t) && !/^\d+$/.test(t))
      : [];
    const ids = [
      p.identifiers?.tradeLicense,
      p.identifiers?.tradeLicenseOrPassport,
      p.identifiers?.emiratesId,
      p.identifiers?.lei,
      p.identifiers?.duns,
    ].filter((x): x is string => Boolean(x && x.trim().length >= 3));
    return {
      party: p,
      phonEn,
      phonAr,
      indexTokens: Array.from(new Set([...tokensEn, ...tokensAr])),
      ids,
      idSet: new Set(ids),
    };
  });

  // Build inverted indices for official identifiers and distinctive tokens
  const idBuckets = new Map<string, number[]>();
  const tokenBuckets = new Map<string, number[]>();
  for (let i = 0; i < pre.length; i++) {
    for (const idVal of pre[i].ids) {
      let arr = idBuckets.get(idVal);
      if (!arr) {
        arr = [];
        idBuckets.set(idVal, arr);
      }
      arr.push(i);
    }
    for (const tok of pre[i].indexTokens) {
      let arr = tokenBuckets.get(tok);
      if (!arr) {
        arr = [];
        tokenBuckets.set(tok, arr);
      }
      arr.push(i);
    }
  }

  // Collect candidate pairs sharing an official identifier or a rare meaningful token
  const candidatePairs = new Set<string>();
  const pairIndices: Array<[number, number]> = [];
  const addPair = (i: number, j: number) => {
    const a = i < j ? i : j;
    const b = i < j ? j : i;
    const idxKey = `${a}:${b}`;
    if (candidatePairs.has(idxKey)) return;
    candidatePairs.add(idxKey);
    pairIndices.push([a, b]);
  };

  for (const bucket of idBuckets.values()) {
    if (bucket.length < 2 || bucket.length > 50) continue;
    for (let x = 0; x < bucket.length; x++) {
      for (let y = x + 1; y < bucket.length; y++) {
        addPair(bucket[x], bucket[y]);
      }
    }
  }
  for (const bucket of tokenBuckets.values()) {
    if (bucket.length < 2 || bucket.length > MAX_TOKEN_BUCKET_SIZE) continue;
    for (let x = 0; x < bucket.length; x++) {
      for (let y = x + 1; y < bucket.length; y++) {
        addPair(bucket[x], bucket[y]);
      }
    }
  }

  const newCandidates: Array<{
    id: string;
    partyAId: string;
    partyBId: string;
    matchScore: number;
    matchReasons: string[];
    status: 'pending' | 'merged' | 'dismissed';
    reviewedBy?: string;
    reviewedAt?: string;
    notes?: string;
  }> = [];

  for (const [i, j] of pairIndices) {
    const A = pre[i];
    const B = pre[j];
    const key = pairKey(A.party.id, B.party.id);
    if (seen.has(key)) continue;

    const reasons: string[] = [];
    let score = 0;

    if (A.phonEn && B.phonEn) {
      const enOverlap = tokenJaccardAndDice(A.phonEn, B.phonEn);
      if (enOverlap >= 55) {
        score = Math.max(score, Math.min(96, enOverlap + 12));
        reasons.push(`English fuzzy/phonetic overlap (${enOverlap}%)`);
      }
    }

    if (A.phonAr && B.phonAr) {
      const arOverlap = tokenJaccardAndDice(A.phonAr, B.phonAr);
      if (arOverlap >= 50) {
        score = Math.max(score, Math.min(98, arOverlap + 18));
        reasons.push(`Arabic script similarity (${arOverlap}%)`);
      }
    }

    const crossAB = A.phonAr && B.phonEn ? tokenJaccardAndDice(A.phonAr, B.phonEn) : 0;
    const crossBA = B.phonAr && A.phonEn ? tokenJaccardAndDice(A.phonEn, B.phonAr) : 0;
    const crossMax = Math.max(crossAB, crossBA);
    if (crossMax >= 55) {
      score = Math.max(score, Math.min(94, crossMax + 14));
      reasons.push(`Arabic-to-English transliteration match (${crossMax}%)`);
    }

    if (A.ids.some((x) => B.idSet.has(x))) {
      score = Math.max(score, 99);
      reasons.push('Shared official identifier (License / Emirates ID / LEI)');
    }

    if (score >= 65 && reasons.length > 0) {
      seen.add(key);
      newCandidates.push({
        id: `dup-${A.party.id}-${B.party.id}`,
        partyAId: A.party.id,
        partyBId: B.party.id,
        matchScore: score,
        matchReasons: reasons,
        status: 'pending',
      });
    }
  }

  newCandidates.sort((a, b) => b.matchScore - a.matchScore);
  return [...existingOut, ...newCandidates.slice(0, MAX_NEW_DEDUP_CANDIDATES)];
}

// ---------------------------------------------------------------------------
// Phase 4: Search List Compiler & Wall-Filtered Clearance Report Generator
// ---------------------------------------------------------------------------

export function compileRequestSearchList(params: {
  request: IntakeRequest;
  allParties: PartyRecord[];
  partyRelationships: PartyRelationship[];
  lateralDisclosures: LateralHireDisclosure[];
  personalInterests: PersonalInterestDeclaration[];
}): SearchListItem[] {
  const { request, allParties, partyRelationships, lateralDisclosures, personalInterests } = params;
  const items: SearchListItem[] = [];
  const seen = new Set<string>();

  const add = (term: string | undefined, sourceType: SearchListItem['sourceType'], sourceLabel: string) => {
    const clean = term?.trim();
    if (!clean || clean.length < 2) return;
    const key = `${sourceType}:${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      id: `sl-${items.length + 1}`,
      term: clean,
      sourceType,
      sourceLabel,
      included: true,
    });
  };

  const reqPartyIds = new Set(request.parties.map((p) => p.partyId));

  for (const link of request.parties) {
    const pt = allParties.find((p) => p.id === link.partyId);
    if (!pt) continue;
    add(pt.nameEn, 'party', `${link.relationship} (EN)`);
    add(pt.nameAr, 'party', `${link.relationship} (AR)`);
    for (const fn of pt.formerNames) add(fn, 'former_name', `Former name of ${pt.nameEn}`);
    for (const al of pt.aliases) add(al, 'alias', `Alias of ${pt.nameEn}`);
    for (const o of pt.ownersAndDirectors) {
      const kind: SearchListItem['sourceType'] =
        o.role === 'director' ? 'director' : 'ubo';
      add(o.nameEn, kind, `${o.role.toUpperCase()} of ${pt.nameEn}`);
      add(o.nameAr, kind, `${o.role.toUpperCase()} (AR) of ${pt.nameEn}`);
    }
  }

  // Include parent/subsidiary/shareholder corporate tree links
  for (const rel of partyRelationships) {
    if (rel.isHistorical) continue;
    if (reqPartyIds.has(rel.subjectPartyId)) {
      const other = rel.relatedPartyId ? allParties.find((p) => p.id === rel.relatedPartyId) : undefined;
      add(other?.nameEn ?? rel.relatedNameEn, 'parent_subsidiary', `${rel.relationshipRole} of linked party`);
      add(other?.nameAr ?? rel.relatedNameAr, 'parent_subsidiary', `${rel.relationshipRole} (AR)`);
    }
    if (rel.relatedPartyId && reqPartyIds.has(rel.relatedPartyId)) {
      const other = allParties.find((p) => p.id === rel.subjectPartyId);
      if (other) {
        add(other.nameEn, 'parent_subsidiary', `${rel.relationshipRole} link`);
        add(other.nameAr, 'parent_subsidiary', `${rel.relationshipRole} (AR)`);
      }
    }
  }

  // Surface matching lateral hire / personal interest references as optional context
  for (const lat of lateralDisclosures) {
    if (lat.targetPractice === request.practice) {
      for (const m of [...lat.disclosedClientsAndMatters, ...lat.disclosedAdverseMatters].slice(0, 2)) {
        add(m, 'lateral_hire', `Lateral Hire: ${lat.candidateName}`);
      }
    }
  }
  for (const pid of personalInterests) {
    if (pid.userId === request.responsiblePartnerId || pid.userId === request.requesterId) {
      add(pid.entityNameEn, 'personal_interest', `Declared interest: ${pid.userName}`);
    }
  }

  return items;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildWallFilteredClearanceReportHtml(params: {
  request: IntakeRequest;
  viewer: UserPersona;
  ethicalWalls: EthicalWall[];
  breakGlassRequests: BreakGlassRequest[];
}): string {
  const { request, viewer, ethicalWalls, breakGlassRequests } = params;
  const run = request.conflictRun;
  const generatedAt = new Date().toISOString();

  const hitRows = (run?.hits ?? [])
    .map((h) => {
      const masked = h.isWalledMasked && isUserWalledOutOfRecordId(viewer, h.matchedRecordId, ethicalWalls, breakGlassRequests);
      const name = masked ? 'Walled Matter Hit (Ethical Wall Masked)' : `${h.matchedNameEn}${h.matchedNameAr ? ` (${h.matchedNameAr})` : ''}`;
      const detail = masked
        ? `Match Reason: Active Ethical Wall intersection. Contact: ${h.maskedContactPerson ?? 'Conflicts Counsel'}`
        : `${h.matchedContext} - ${h.suggestionReason}`;
      return `<tr>
        <td>${escapeHtml(h.queriedPartyName)}</td>
        <td><strong>${escapeHtml(name)}</strong><div class="sub">${escapeHtml(detail)}</div></td>
        <td>${escapeHtml(h.matchType)} (${escapeHtml(h.confidence)}%)</td>
        <td>${escapeHtml(h.disposition.replace(/_/g, ' '))}${h.issueClassification ? ` / ${escapeHtml(h.issueClassification)}` : ''}</td>
        <td>${escapeHtml(h.dispositionReason ?? '-')}</td>
        <td>${escapeHtml(h.reviewedByName ?? 'Pending')}</td>
      </tr>`;
    })
    .join('');

  const waiverRows = (run?.waiversAndConditions ?? [])
    .map(
      (w) => `<tr>
        <td>${escapeHtml(w.kind.toUpperCase())}: ${escapeHtml(w.title)}</td>
        <td>${escapeHtml(w.consentingParty ?? '-')}</td>
        <td>${escapeHtml(w.scope)}</td>
        <td>${escapeHtml(w.issueDate ?? '-')} / ${escapeHtml(w.expiryDate ?? w.dueDate)}</td>
        <td>${escapeHtml(w.status.toUpperCase())}${w.signedFileName ? ` (${escapeHtml(w.signedFileName)})` : ''}</td>
      </tr>`
    )
    .join('');

  const queryRows = (run?.lawyerQueries ?? [])
    .map(
      (q) => `<tr>
        <td>${escapeHtml(q.targetUserName)}</td>
        <td>${escapeHtml(q.question)}</td>
        <td>${escapeHtml(q.status.replace(/_/g, ' '))}</td>
        <td>${escapeHtml(q.reply ?? 'No reply - does not count as clearance')}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Conflicts Clearance Report - ${escapeHtml(request.referenceNumber)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; margin: 32px; line-height: 1.45; }
  h1 { font-size: 20px; margin: 0 0 4px; color: #1E3A5F; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: #334155; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; margin: 22px 0 10px; }
  .meta { font-size: 12px; color: #475569; margin-bottom: 16px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px; border-radius: 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; }
  .sub { color: #64748b; font-size: 10px; margin-top: 2px; }
  .note { margin-top: 18px; font-size: 10px; color: #64748b; }
  @media print { body { margin: 12px; } }
</style>
</head>
<body>
  <h1>Hourani Partners - Conflicts Clearance Report</h1>
  <div class="meta">
    Clearance ID: <strong>${escapeHtml(run?.clearanceReportId ?? 'DRAFT')}</strong> ·
    Request: <strong>${escapeHtml(request.referenceNumber)}</strong> ·
    Viewer: <strong>${escapeHtml(viewer.name)} (${escapeHtml(viewer.roleLabel)})</strong> ·
    Generated: ${escapeHtml(generatedAt)}
  </div>
  <div class="grid">
    <div><strong>Matter Title:</strong><br/>${escapeHtml(request.title)}</div>
    <div><strong>Outcome:</strong><br/>${escapeHtml((run?.outcome ?? 'pending').replace(/_/g, ' ').toUpperCase())}</div>
    <div><strong>Snapshot Hash:</strong><br/><code>${escapeHtml(run?.snapshotHash ?? 'N/A')}</code></div>
    <div><strong>Executed By:</strong><br/>${escapeHtml(run?.runBy ?? '-')} (${escapeHtml(run?.runAt ?? '-')})</div>
    <div><strong>Synonym Version:</strong><br/>${escapeHtml(run?.synonymLibraryVersion ?? 'syn-v1')}</div>
    <div><strong>Escalation Level:</strong><br/>${escapeHtml((run?.escalationLevel ?? 'analyst').replace(/_/g, ' ').toUpperCase())}</div>
  </div>

  <h2>Search Terms &amp; Synonyms Applied</h2>
  <p style="font-size:11px;"><strong>Terms:</strong> ${escapeHtml((run?.searchTerms ?? []).join(' · '))}</p>
  <p style="font-size:11px;"><strong>Synonyms/Transliterations:</strong> ${escapeHtml((run?.synonymsUsed ?? []).join(', ') || 'None')}</p>

  <h2>Conflict Hits &amp; Dispositions (Wall-Filtered)</h2>
  <table>
    <thead><tr><th>Query</th><th>Matched Record</th><th>Match</th><th>Disposition / Type</th><th>Reason</th><th>Reviewer</th></tr></thead>
    <tbody>${hitRows || '<tr><td colspan="6">Zero conflict hits recorded.</td></tr>'}</tbody>
  </table>

  <h2>Lawyer Circulars / Queries</h2>
  <table>
    <thead><tr><th>Recipient</th><th>Question</th><th>Status</th><th>Response</th></tr></thead>
    <tbody>${queryRows || '<tr><td colspan="4">No lawyer queries issued.</td></tr>'}</tbody>
  </table>

  <h2>Waivers &amp; Consents</h2>
  <table>
    <thead><tr><th>Item</th><th>Consenting Party</th><th>Scope</th><th>Issue / Expiry</th><th>Status</th></tr></thead>
    <tbody>${waiverRows || '<tr><td colspan="5">No waivers or consents recorded.</td></tr>'}</tbody>
  </table>

  <div class="note">
    This report is automatically scrubbed of restricted Ethical Wall matter details according to the viewer's permissions (${escapeHtml(viewer.role)}). Use browser Print → Save as PDF to export as PDF.
  </div>
</body>
</html>`;
}


