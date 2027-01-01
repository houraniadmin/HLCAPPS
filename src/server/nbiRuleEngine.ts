import type { GateId, RiskBand, Role } from '../types/domain.ts';
import type {
  EvaluatedRuleTrace,
  NbiCategoryVersion,
  NbiEvaluationInput,
  NbiEvaluationResult,
  NbiFieldDefinition,
  NbiRuleConditionGroup,
  NbiRuleLeafCondition,
} from '../types/nbiControlPlane.ts';

function isLeafCondition(
  node: NbiRuleLeafCondition | NbiRuleConditionGroup
): node is NbiRuleLeafCondition {
  return 'field' in node && 'operator' in node;
}

function readNestedValue(obj: Record<string, unknown> | undefined, dotPath: string): unknown {
  if (!obj || !dotPath) return undefined;
  const parts = dotPath.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function toNumeric(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const cleaned = val.replace(/[,_\s]/g, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isPresent(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

const CLIENT_TYPE_ALIASES: Record<string, string> = {
  individual: 'individual',
  'individual (person)': 'individual',
  person: 'individual',
  private_company: 'private_company',
  'private company': 'private_company',
  'private company (organization)': 'private_company',
  'organization / private company': 'private_company',
  'organization - private company': 'private_company',
  listed: 'listed',
  'listed entity': 'listed',
  'listed entity (organization)': 'listed',
  'organization / listed entity': 'listed',
  'organization - listed entity': 'listed',
  'public company': 'listed',
  trust_foundation_layered: 'trust_foundation_layered',
  'trust / foundation': 'trust_foundation_layered',
  'trust/foundation': 'trust_foundation_layered',
  trust: 'trust_foundation_layered',
  foundation: 'trust_foundation_layered',
  government: 'government',
  'government entity': 'government',
};

function normalizeRuleValue(field: string, raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (field === 'client_type') {
    if (CLIENT_TYPE_ALIASES[s]) return CLIENT_TYPE_ALIASES[s];
    const underscored = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (CLIENT_TYPE_ALIASES[underscored]) return CLIENT_TYPE_ALIASES[underscored];
  }
  return s;
}

export function evaluateLeafCondition(
  leaf: NbiRuleLeafCondition,
  input: NbiEvaluationInput
): boolean {
  const bucket =
    leaf.source === 'threeE'
      ? input.threeE
      : leaf.source === 'context'
        ? (input.context as Record<string, unknown> | undefined)
        : input.form;

  const actual = readNestedValue(bucket, leaf.field);
  const expected = leaf.value;

  switch (leaf.operator) {
    case 'is_true':
      return actual === true || String(actual).trim().toLowerCase() === 'true' || actual === 1 || String(actual).trim() === '1';
    case 'is_false':
      return (
        actual === false ||
        actual === undefined ||
        actual === null ||
        actual === '' ||
        String(actual).trim().toLowerCase() === 'false' ||
        actual === 0 ||
        String(actual).trim() === '0'
      );
    case 'exists':
      return isPresent(actual);
    case 'not_exists':
      return !isPresent(actual);
    case 'eq':
      if (actual === undefined || actual === null) {
        return expected === null || expected === undefined || expected === '';
      }
      return normalizeRuleValue(leaf.field, actual) === normalizeRuleValue(leaf.field, expected);
    case 'neq':
      if (actual === undefined || actual === null) {
        return expected !== null && expected !== undefined && expected !== '';
      }
      return normalizeRuleValue(leaf.field, actual) !== normalizeRuleValue(leaf.field, expected);
    case 'in': {
      const list = Array.isArray(expected)
        ? expected.map((v) => normalizeRuleValue(leaf.field, v)).filter(Boolean)
        : typeof expected === 'string'
          ? expected.split(',').map((v) => normalizeRuleValue(leaf.field, v)).filter(Boolean)
          : expected !== undefined && expected !== null
            ? [normalizeRuleValue(leaf.field, expected)].filter(Boolean)
            : [];
      if (list.length === 0) return false;
      if (Array.isArray(actual)) {
        return actual.some((a) => list.includes(normalizeRuleValue(leaf.field, a)));
      }
      return list.includes(normalizeRuleValue(leaf.field, actual));
    }
    case 'not_in': {
      const list = Array.isArray(expected)
        ? expected.map((v) => normalizeRuleValue(leaf.field, v)).filter(Boolean)
        : typeof expected === 'string'
          ? expected.split(',').map((v) => normalizeRuleValue(leaf.field, v)).filter(Boolean)
          : expected !== undefined && expected !== null
            ? [normalizeRuleValue(leaf.field, expected)].filter(Boolean)
            : [];
      if (list.length === 0) return true;
      if (Array.isArray(actual)) {
        return !actual.some((a) => list.includes(normalizeRuleValue(leaf.field, a)));
      }
      return !list.includes(normalizeRuleValue(leaf.field, actual));
    }
    case 'contains': {
      const needle = String(expected ?? '').trim().toLowerCase();
      if (!needle) return false;
      if (Array.isArray(actual)) {
        return actual.some((item) => String(item).toLowerCase().includes(needle));
      }
      return String(actual ?? '').toLowerCase().includes(needle);
    }
    case 'gt': {
      const a = toNumeric(actual);
      const e = toNumeric(expected);
      return a !== null && e !== null && a > e;
    }
    case 'gte': {
      const a = toNumeric(actual);
      const e = toNumeric(expected);
      return a !== null && e !== null && a >= e;
    }
    case 'lt': {
      const a = toNumeric(actual);
      const e = toNumeric(expected);
      return a !== null && e !== null && a < e;
    }
    case 'lte': {
      const a = toNumeric(actual);
      const e = toNumeric(expected);
      return a !== null && e !== null && a <= e;
    }
    default:
      return false;
  }
}

export function evaluateConditionGroup(
  group: NbiRuleConditionGroup | undefined,
  input: NbiEvaluationInput
): boolean {
  if (!group) return true;
  const hasAll = Array.isArray(group.all) && group.all.length > 0;
  const hasAny = Array.isArray(group.any) && group.any.length > 0;
  if (!hasAll && !hasAny) return true;

  const allOk = hasAll
    ? group.all!.every((node) =>
        isLeafCondition(node) ? evaluateLeafCondition(node, input) : evaluateConditionGroup(node, input)
      )
    : true;

  const anyOk = hasAny
    ? group.any!.some((node) =>
        isLeafCondition(node) ? evaluateLeafCondition(node, input) : evaluateConditionGroup(node, input)
      )
    : true;

  return allOk && anyOk;
}

/**
 * Shared pure rule evaluator for Control Plane drafts, Dry-Run Simulator,
 * Dynamic Intake Wizard preview, and server-side POST /api/requests validation.
 */
export function evaluateCategoryVersion(
  version: NbiCategoryVersion,
  fieldDefinitions: NbiFieldDefinition[],
  input: NbiEvaluationInput
): NbiEvaluationResult {
  const evaluatedAt = new Date().toISOString();
  const fieldDefByKey = new Map<string, NbiFieldDefinition>();
  for (const def of fieldDefinitions) {
    fieldDefByKey.set(def.fieldKey, def);
  }

  const showArabicFields = input.context?.showArabicFields !== false;

  const visibleSet = new Set<string>();
  const hiddenSet = new Set<string>();
  const mandatorySet = new Set<string>();

  const orderedRules = [...version.rules]
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority);

  // Fields targeted by at least one active SHOW rule (visible: true) are
  // conditionally visible: hidden by default unless a matching rule shows them.
  const conditionallyShownFields = new Set<string>();
  for (const r of orderedRules) {
    if (r.actions.visible === true && Array.isArray(r.actions.fieldKeys)) {
      for (const fk of r.actions.fieldKeys) {
        conditionallyShownFields.add(fk);
      }
    }
  }

  for (const fc of version.fields) {
    const def = fieldDefByKey.get(fc.fieldKey);
    const isHiddenByArabicToggle = Boolean(def?.isArabicField && !showArabicFields);
    const isDeferredToShowRule = conditionallyShownFields.has(fc.fieldKey);
    if (fc.isVisible && !isHiddenByArabicToggle && !isDeferredToShowRule) {
      visibleSet.add(fc.fieldKey);
    } else {
      hiddenSet.add(fc.fieldKey);
    }
    if (fc.isMandatory && !isHiddenByArabicToggle && !isDeferredToShowRule) {
      mandatorySet.add(fc.fieldKey);
    }
  }

  const gateStateMap = new Map<
    GateId,
    { status: 'active' | 'skipped' | 'highlighted' | 'disabled'; reason?: string }
  >();
  for (const g of version.gates) {
    gateStateMap.set(g.gateId, {
      status: g.isEnabled ? 'active' : 'disabled',
      reason: g.isEnabled ? undefined : 'Disabled for this intake category',
    });
  }

  let fastTrackEligible = false;
  let fastTrackRevoked = false;
  const fastTrackReasons: string[] = [];
  let eddRequired = false;
  let sofSowRequired = false;
  const eddReasons: string[] = [];
  const approverRoleSet = new Set<Role>();
  const restrictedRoleSet = new Set<Role>();
  const hardBlocks: Array<{ ruleKey: string; name: string; message: string }> = [];
  const warnings: Array<{ ruleKey: string; name: string; message: string }> = [];
  const evaluatedRulesLog: EvaluatedRuleTrace[] = [];

  const riskBand: RiskBand | undefined =
    input.context?.riskBand ??
    (typeof input.threeE?.riskBand === 'string'
      ? (input.threeE.riskBand as RiskBand)
      : undefined);

  // Baseline approvals from version.approvals matching current riskBand (or empty filter = always)
  for (const appr of version.approvals) {
    if (!appr.isActive) continue;
    if (
      appr.riskBandFilter.length === 0 ||
      (riskBand && appr.riskBandFilter.includes(riskBand))
    ) {
      approverRoleSet.add(appr.approverRole);
    }
  }

  for (const rule of orderedRules) {
    const matched = evaluateConditionGroup(rule.conditions, input);
    const traceParts: string[] = [];

    if (matched) {
      const a = rule.actions;

      if (a.fieldKeys && a.fieldKeys.length > 0) {
        for (const fk of a.fieldKeys) {
          const def = fieldDefByKey.get(fk);
          if (def?.isArabicField && !showArabicFields) continue;
          if (a.visible === true) {
            visibleSet.add(fk);
            hiddenSet.delete(fk);
            traceParts.push(`show:${fk}`);
          } else if (a.visible === false) {
            visibleSet.delete(fk);
            hiddenSet.add(fk);
            mandatorySet.delete(fk);
            traceParts.push(`hide:${fk}`);
          }
          if (a.mandatory === true && visibleSet.has(fk)) {
            mandatorySet.add(fk);
            traceParts.push(`require:${fk}`);
          } else if (a.mandatory === false) {
            mandatorySet.delete(fk);
            traceParts.push(`optional:${fk}`);
          }
        }
      }

      if (a.skipGates && a.skipGates.length > 0) {
        for (const rawGid of a.skipGates) {
          const gid = String(rawGid).trim().toUpperCase() as GateId;
          const cfg = version.gates.find((g) => g.gateId === gid);
          if (cfg && cfg.isSkippable) {
            gateStateMap.set(gid, {
              status: 'skipped',
              reason: a.gateSkipReason || a.message || `Skipped by rule: ${rule.name}`,
            });
            traceParts.push(`skip_gate:${gid}`);
          }
        }
      }

      if (a.highlightGates && a.highlightGates.length > 0) {
        for (const rawGid of a.highlightGates) {
          const gid = String(rawGid).trim().toUpperCase() as GateId;
          gateStateMap.set(gid, {
            status: 'highlighted',
            reason: a.message || `Triggered by rule: ${rule.name}`,
          });
          traceParts.push(`highlight_gate:${gid}`);
        }
      }

      if (a.fastTrackEligible === true) {
        fastTrackEligible = true;
        fastTrackReasons.push(a.message || `${rule.name}: eligible for Fast-Track`);
        traceParts.push('fast_track:eligible');
      }

      if (a.revokeFastTrack === true) {
        fastTrackRevoked = true;
        fastTrackReasons.push(a.message || `${rule.name}: Fast-Track revoked`);
        traceParts.push('fast_track:revoked');
      }

      if (a.triggerEdd === true) {
        eddRequired = true;
        eddReasons.push(a.message || rule.name);
        traceParts.push('edd:required');
      }

      if (a.requireSofSow === true) {
        sofSowRequired = true;
        traceParts.push('sof_sow:required');
      }

      if (a.addApproverRoles && a.addApproverRoles.length > 0) {
        for (const role of a.addApproverRoles) {
          approverRoleSet.add(role);
          traceParts.push(`approver:${role}`);
        }
      }

      if (a.restrictToRoles && a.restrictToRoles.length > 0) {
        for (const role of a.restrictToRoles) {
          restrictedRoleSet.add(role);
          traceParts.push(`restrict:${role}`);
        }
      }

      if (a.hardBlock === true || rule.ruleType === 'hard_block') {
        hardBlocks.push({
          ruleKey: rule.ruleKey,
          name: rule.name,
          message: a.message || `Blocked by policy rule: ${rule.name}`,
        });
        traceParts.push('hard_block');
      } else if (a.severity === 'warning' && a.message) {
        warnings.push({
          ruleKey: rule.ruleKey,
          name: rule.name,
          message: a.message,
        });
      }
    }

    evaluatedRulesLog.push({
      ruleId: rule.id,
      ruleKey: rule.ruleKey,
      name: rule.name,
      ruleType: rule.ruleType,
      matched,
      summary: matched ? traceParts.join(', ') || 'Matched' : 'Not matched',
      evaluatedAt,
    });
  }

  // Automatic Fast-Track compliance floor: never allow Fast-Track if open alert or elevated risk
  if (fastTrackEligible && !fastTrackRevoked) {
    if (riskBand && riskBand !== 'Low') {
      fastTrackRevoked = true;
      fastTrackReasons.push(`Auto-revoked: risk band is ${riskBand} (Fast-Track requires Low risk).`);
    }
    if (input.context?.hasOpenMonitoringAlert === true) {
      fastTrackRevoked = true;
      fastTrackReasons.push('Auto-revoked: open monitoring alert exists on client/matter.');
    }
    if (input.threeE?.kycExpired === true) {
      fastTrackRevoked = true;
      fastTrackReasons.push('Auto-revoked: existing Elite 3E KYC / CDD record is expired.');
    }
  }

  const finalFastTrack = fastTrackEligible && !fastTrackRevoked;

  const orderedGates = [...version.gates]
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((g) => {
      const state = gateStateMap.get(g.gateId) ?? {
        status: g.isEnabled ? 'active' : 'disabled',
      };
      return {
        gateId: g.gateId,
        name: g.name,
        ownerRole: g.ownerRole,
        status: state.status,
        reason: state.reason,
        defaultHours: g.defaultHours,
        highRiskHours: g.highRiskHours,
        urgentHours: g.urgentHours,
        exitCondition: g.exitCondition,
      };
    });

  const visibleFieldKeys = [...visibleSet];
  const hiddenFieldKeys = [...hiddenSet];
  const mandatoryFieldKeys = [...mandatorySet];
  const optionalFieldKeys = visibleFieldKeys.filter((k) => !mandatorySet.has(k));

  return {
    visibleFieldKeys,
    hiddenFieldKeys,
    mandatoryFieldKeys,
    optionalFieldKeys,
    gates: orderedGates,
    fastTrackEligible: finalFastTrack,
    fastTrackReasons,
    eddRequired,
    sofSowRequired,
    eddReasons,
    requiredApproverRoles: [...approverRoleSet],
    restrictedToRoles: [...restrictedRoleSet],
    hardBlocks,
    warnings,
    evaluatedRulesLog,
  };
}
