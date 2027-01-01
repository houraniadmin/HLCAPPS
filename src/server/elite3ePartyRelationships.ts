import type { Express, Request, Response } from 'express';
import type {
  BreakGlassRequest,
  EthicalWall,
  IntakeRequest,
  PartyRecord,
  PartyRelationship,
  UserPersona,
} from '../types/domain.ts';
import {
  discoverODataPreviewEntitySets,
  executeODataPreviewGet,
  getElite3EPreviewReadiness,
} from './elite3eManager.ts';
import { isUserWalledOut } from './engine.ts';

export interface ThreeEPartyRoleOption {
  value: string;
  label: string;
  source: '3e_live' | 'local_relationships' | 'standard_fallback';
}

export interface ThreeEPartyRelationshipItem {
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

export interface EthicalWallFilterSets {
  walledOutPartyIds: Set<string>;
  walledOutThreeEIds: Set<string>;
  walledOutNames: Set<string>;
}

export interface Elite3EPartyRelationshipRouteDeps {
  state: {
    requests: IntakeRequest[];
    parties: PartyRecord[];
    partyRelationships: PartyRelationship[];
    ethicalWalls: EthicalWall[];
    breakGlassRequests: BreakGlassRequest[];
    vendorStatus?: { threeEAvailable?: boolean };
  };
  getActiveUser: (req: Request) => UserPersona;
}

const ROLE_CACHE_TTL_MS = 10 * 60_000;

const ROLE_ENTITY_SET_CANDIDATES = [
  'EntityRelType',
  'RelType',
  'RelateType',
  'PartyRole',
  'PartyRoles',
  'MatterPartyRole',
  'RoleType',
  'NxRelateType',
];

const FALLBACK_REL_ENTITY_SETS = [
  'EntityRelates',
  'RelatedParties',
  'Relates',
  'MatterParties',
  'MatterParty',
];

export const FALLBACK_LEGAL_PARTY_ROLES: Array<{ value: string; label: string }> = [
  { value: 'client', label: 'Client' },
  { value: 'adverse_party', label: 'Adverse Party' },
  { value: 'opposing_counsel', label: 'Opposing Counsel' },
  { value: 'co_client', label: 'Co-Client / Joint Client' },
  { value: 'ubo', label: 'UBO / Beneficial Owner' },
  { value: 'director', label: 'Director / Officer' },
  { value: 'shareholder', label: 'Shareholder' },
  { value: 'parent_company', label: 'Parent Company' },
  { value: 'subsidiary', label: 'Subsidiary' },
  { value: 'guarantor', label: 'Guarantor' },
  { value: 'third_party_payor', label: 'Third-Party Payor' },
  { value: 'counterparty', label: 'Counterparty' },
  { value: 'related_entity', label: 'Related Entity' },
  { value: 'witness', label: 'Witness' },
];

interface CachedRolesState {
  fetchedAtMs: number;
  entitySetUsed?: string;
  source: '3e_live' | 'standard_fallback';
  roles: ThreeEPartyRoleOption[];
  warning?: string;
}

let cachedRoles: CachedRolesState | null = null;

function sanitizeText(raw: unknown, maxLen = 120): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function escapeODataStringLiteral(val: string): string {
  return sanitizeText(val, 120).replace(/'/g, "''");
}

export function buildSafeEntityFilter(params: {
  entityId?: string;
  name?: string;
}): { filter: string; mode: 'ent_index' | 'entity_id' | 'display_name' } | null {
  const rawId = sanitizeText(params.entityId, 60);
  if (rawId) {
    if (/^\d{1,12}$/.test(rawId)) {
      return { filter: `EntIndex eq ${rawId}`, mode: 'ent_index' };
    }
    if (/^[A-Za-z0-9._-]{1,60}$/.test(rawId)) {
      const escaped = escapeODataStringLiteral(rawId);
      return { filter: `EntIndex eq '${escaped}'`, mode: 'entity_id' };
    }
  }
  const rawName = sanitizeText(params.name, 100);
  if (rawName.length >= 2) {
    const escaped = escapeODataStringLiteral(rawName);
    return { filter: `contains(DisplayName,'${escaped}')`, mode: 'display_name' };
  }
  return null;
}

function extractRowsFromODataPayload(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.value)) {
    return obj.value.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
  }
  const d = obj.d;
  if (d && typeof d === 'object') {
    const dObj = d as Record<string, unknown>;
    if (Array.isArray(dObj.results)) {
      return dObj.results.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    }
    if (Array.isArray(dObj)) {
      return dObj.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    }
  }
  if (Array.isArray(payload)) {
    return payload.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
  }
  return [];
}

function pickFirstStr(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = row[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' || typeof val === 'number') {
      const cleaned = sanitizeText(val, 160);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function humanizeRoleCode(raw: string): string {
  const cleaned = sanitizeText(raw, 80);
  if (!cleaned) return 'Related Party';
  if (cleaned.includes(' ')) return cleaned;
  return cleaned
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

export function extractRolesFromRows(
  rows: Array<Record<string, unknown>>,
  source: ThreeEPartyRoleOption['source'] = '3e_live'
): ThreeEPartyRoleOption[] {
  const seen = new Set<string>();
  const out: ThreeEPartyRoleOption[] = [];
  for (const row of rows) {
    if (row.IsActive === false || row.Active === false) continue;
    const code = pickFirstStr(row, ['Code', 'RelTypeCode', 'RoleCode', 'NxRelateType', 'ID', 'Id', 'Key']);
    const label = pickFirstStr(row, ['Description', 'DisplayName', 'Name', 'RelTypeDesc', 'RoleName', 'Label']);
    const value = code || label;
    const finalLabel = label || humanizeRoleCode(code);
    if (!value) continue;
    const norm = value.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push({ value, label: finalLabel, source });
  }
  return out;
}

export function mergePartyRoleOptions(
  liveRoles: ThreeEPartyRoleOption[],
  localRoles: string[] = []
): ThreeEPartyRoleOption[] {
  const seen = new Set<string>();
  const merged: ThreeEPartyRoleOption[] = [];

  const pushUnique = (opt: ThreeEPartyRoleOption) => {
    const val = sanitizeText(opt.value, 80);
    const lbl = sanitizeText(opt.label, 120);
    if (!val) return;
    const normVal = val.toLowerCase();
    const normLbl = (lbl || val).toLowerCase();
    if (seen.has(normVal) || seen.has(normLbl)) return;
    seen.add(normVal);
    seen.add(normLbl);
    merged.push({ value: val, label: lbl || humanizeRoleCode(val), source: opt.source });
  };

  for (const r of liveRoles) pushUnique(r);
  for (const roleStr of localRoles) {
    const cleaned = sanitizeText(roleStr, 80);
    if (!cleaned) continue;
    pushUnique({
      value: cleaned,
      label: humanizeRoleCode(cleaned),
      source: 'local_relationships',
    });
  }
  for (const f of FALLBACK_LEGAL_PARTY_ROLES) {
    pushUnique({ value: f.value, label: f.label, source: 'standard_fallback' });
  }

  return merged.sort((a, b) => a.label.localeCompare(b.label));
}

export function getCachedThreeEPartyRoles(localRoles: string[] = []): {
  source: '3e_live' | 'standard_fallback';
  entitySetUsed?: string;
  warning?: string;
  roles: ThreeEPartyRoleOption[];
} {
  const isFresh = cachedRoles && Date.now() - cachedRoles.fetchedAtMs < ROLE_CACHE_TTL_MS;
  if (isFresh && cachedRoles) {
    return {
      source: cachedRoles.source,
      entitySetUsed: cachedRoles.entitySetUsed,
      warning: cachedRoles.warning,
      roles: mergePartyRoleOptions(cachedRoles.roles, localRoles),
    };
  }
  return {
    source: 'standard_fallback',
    roles: mergePartyRoleOptions([], localRoles),
  };
}

function findMatchingEntitySet(availableSets: string[], candidates: string[]): string | null {
  const byLower = new Map<string, string>();
  for (const s of availableSets) byLower.set(s.toLowerCase(), s);
  for (const c of candidates) {
    const exact = byLower.get(c.toLowerCase());
    if (exact) return exact;
  }
  return null;
}

export async function refreshThreeEPartyRolesCache(params: {
  actorName: string;
  localRoles?: string[];
  force?: boolean;
}): Promise<{
  ok: boolean;
  source: '3e_live' | 'standard_fallback';
  entitySetUsed?: string;
  warning?: string;
  roles: ThreeEPartyRoleOption[];
}> {
  const localRoles = params.localRoles ?? [];
  if (!params.force && cachedRoles && Date.now() - cachedRoles.fetchedAtMs < ROLE_CACHE_TTL_MS) {
    return {
      ok: true,
      source: cachedRoles.source,
      entitySetUsed: cachedRoles.entitySetUsed,
      warning: cachedRoles.warning,
      roles: mergePartyRoleOptions(cachedRoles.roles, localRoles),
    };
  }

  const readiness = getElite3EPreviewReadiness();
  if (!readiness.ready) {
    cachedRoles = {
      fetchedAtMs: Date.now(),
      source: 'standard_fallback',
      roles: [],
      warning: readiness.reason ?? 'Elite 3E OData Preview is not configured.',
    };
    return {
      ok: true,
      source: 'standard_fallback',
      warning: cachedRoles.warning,
      roles: mergePartyRoleOptions([], localRoles),
    };
  }

  const disc = await discoverODataPreviewEntitySets(params.actorName);
  const discoveredSets = disc.ok ? disc.entitySets : [];
  const candidateSet =
    findMatchingEntitySet(discoveredSets, ROLE_ENTITY_SET_CANDIDATES) ??
    discoveredSets.find((s) => /(rel(ate|ation)?.*type|party.*role|role.*type)/i.test(s)) ??
    ROLE_ENTITY_SET_CANDIDATES[0];

  const queryRes = await executeODataPreviewGet({
    entitySet: candidateSet,
    top: 50,
    actorName: params.actorName,
  });

  if (queryRes.ok) {
    const rows = extractRowsFromODataPayload(queryRes.data);
    const extracted = extractRolesFromRows(rows, '3e_live');
    if (extracted.length > 0) {
      cachedRoles = {
        fetchedAtMs: Date.now(),
        source: '3e_live',
        entitySetUsed: candidateSet,
        roles: extracted,
      };
      return {
        ok: true,
        source: '3e_live',
        entitySetUsed: candidateSet,
        roles: mergePartyRoleOptions(extracted, localRoles),
      };
    }
  }

  cachedRoles = {
    fetchedAtMs: Date.now(),
    source: 'standard_fallback',
    entitySetUsed: queryRes.ok ? candidateSet : undefined,
    roles: [],
    warning: queryRes.ok
      ? `Entity set ${candidateSet} returned no role rows; showing standard legal party roles.`
      : `Could not read 3E party roles (${candidateSet}: HTTP ${queryRes.status}). Showing standard legal party roles.`,
  };
  return {
    ok: true,
    source: 'standard_fallback',
    entitySetUsed: cachedRoles.entitySetUsed,
    warning: cachedRoles.warning,
    roles: mergePartyRoleOptions([], localRoles),
  };
}

export function extractRelationshipsFromEntityRow(
  entityRow: Record<string, unknown>,
  subjectEntityId?: string
): ThreeEPartyRelationshipItem[] {
  const relsRaw = entityRow.Relates;
  if (!Array.isArray(relsRaw)) return [];
  const out: ThreeEPartyRelationshipItem[] = [];

  for (let i = 0; i < relsRaw.length; i += 1) {
    const rel = relsRaw[i];
    if (!rel || typeof rel !== 'object') continue;
    const rec = rel as Record<string, unknown>;

    const targetObj =
      rec.RelatedEntity && typeof rec.RelatedEntity === 'object'
        ? (rec.RelatedEntity as Record<string, unknown>)
        : rec.TargetEntity && typeof rec.TargetEntity === 'object'
          ? (rec.TargetEntity as Record<string, unknown>)
          : null;

    const relatedEntityId =
      pickFirstStr(rec, ['RelateEntity', 'RelatedEntIndex', 'TargetEntity', 'Entity', 'EntIndex', 'RelatedPartyId']) ||
      (targetObj ? pickFirstStr(targetObj, ['EntIndex', 'EntityNo', 'Number', 'Id']) : '');

    if (subjectEntityId && relatedEntityId && relatedEntityId.toLowerCase() === subjectEntityId.toLowerCase()) {
      // Self-reference row used purely as address container — skip if it has no distinct relationship label
      const hasRole = Boolean(pickFirstStr(rec, ['RelType', 'RelateType', 'RoleCode', 'Role', 'Relationship']));
      if (!hasRole) continue;
    }

    const name =
      pickFirstStr(rec, [
        'RelatedPartyName',
        'RelateDisplayName',
        'DisplayName',
        'RelatedName',
        'Name',
        'Description',
        'OrgName',
      ]) ||
      (targetObj ? pickFirstStr(targetObj, ['DisplayName', 'Name', 'OrgName']) : '');

    const roleCode = pickFirstStr(rec, ['RelType', 'RelateType', 'RoleCode', 'Role', 'RelateCode']);
    const relationshipType = pickFirstStr(rec, ['Relationship', 'RelationshipType', 'RelTypeDesc', 'RoleName', 'Type']);
    const roleLabel = relationshipType || humanizeRoleCode(roleCode || 'Related Party');

    // If a Relates row only holds sites/addresses with no related entity name or ID, omit it.
    if (!name && !relatedEntityId) continue;

    const displayName = name || (relatedEntityId ? `3E Entity #${relatedEntityId}` : '');
    if (!displayName) continue;

    const pctRaw = rec.OwnershipPct ?? rec.Percent ?? rec.SharePct;
    const ownershipPct =
      typeof pctRaw === 'number' && Number.isFinite(pctRaw) && pctRaw >= 0 && pctRaw <= 100
        ? pctRaw
        : undefined;

    out.push({
      id: sanitizeText(rec.RelIndex ?? rec.Id ?? `3e-rel-${relatedEntityId || i}`, 80),
      relatedEntityId: relatedEntityId || undefined,
      name: displayName,
      roleCode: roleCode || undefined,
      roleLabel,
      relationshipType: relationshipType || undefined,
      ownershipPct,
      isPrimary: Boolean(rec.IsDefault || rec.IsPrimary),
      source: '3e_live',
    });
  }

  return out;
}

function extractRelationshipsFromFlatRows(
  rows: Array<Record<string, unknown>>,
  subjectEntityId?: string
): ThreeEPartyRelationshipItem[] {
  const out: ThreeEPartyRelationshipItem[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const rec = rows[i];
    const relatedEntityId = pickFirstStr(rec, [
      'RelatedEntIndex',
      'RelateEntity',
      'TargetEntity',
      'RelatedPartyId',
      'EntIndex',
    ]);
    if (subjectEntityId && relatedEntityId && relatedEntityId.toLowerCase() === subjectEntityId.toLowerCase()) {
      continue;
    }
    const name = pickFirstStr(rec, [
      'RelatedPartyName',
      'RelateDisplayName',
      'RelatedName',
      'DisplayName',
      'Name',
      'Description',
    ]);
    if (!name && !relatedEntityId) continue;
    const roleCode = pickFirstStr(rec, ['RelType', 'RelateType', 'RoleCode', 'Role', 'PartyRole']);
    const relationshipType = pickFirstStr(rec, ['Relationship', 'RelationshipType', 'RelTypeDesc', 'RoleName']);
    out.push({
      id: sanitizeText(rec.RelIndex ?? rec.Id ?? `3e-flat-${relatedEntityId || i}`, 80),
      relatedEntityId: relatedEntityId || undefined,
      name: name || `3E Entity #${relatedEntityId}`,
      roleCode: roleCode || undefined,
      roleLabel: relationshipType || humanizeRoleCode(roleCode || 'Related Party'),
      relationshipType: relationshipType || undefined,
      isPrimary: Boolean(rec.IsDefault || rec.IsPrimary),
      source: '3e_live',
    });
  }
  return out;
}

export function filterWalledRelationships(
  items: ThreeEPartyRelationshipItem[],
  walls: EthicalWallFilterSets
): ThreeEPartyRelationshipItem[] {
  return items.filter((item) => {
    const idLower = (item.relatedEntityId ?? '').trim().toLowerCase();
    const nameLower = item.name.trim().toLowerCase();
    if (idLower && (walls.walledOutPartyIds.has(idLower) || walls.walledOutThreeEIds.has(idLower))) {
      return false;
    }
    if (nameLower && walls.walledOutNames.has(nameLower)) {
      return false;
    }
    return true;
  });
}

function buildEthicalWallSets(
  user: UserPersona,
  state: Elite3EPartyRelationshipRouteDeps['state']
): EthicalWallFilterSets {
  const walledOutPartyIds = new Set<string>();
  const walledOutThreeEIds = new Set<string>();
  const walledOutNames = new Set<string>();

  for (const reqItem of state.requests) {
    if (!isUserWalledOut(user, reqItem, state.ethicalWalls, state.breakGlassRequests)) continue;
    for (const link of reqItem.parties) {
      walledOutPartyIds.add(link.partyId.toLowerCase());
      const p = state.parties.find((item) => item.id === link.partyId);
      if (p?.threeEPartyId) walledOutThreeEIds.add(p.threeEPartyId.toLowerCase());
      if (p?.nameEn) walledOutNames.add(p.nameEn.toLowerCase());
    }
  }
  return { walledOutPartyIds, walledOutThreeEIds, walledOutNames };
}

function collectLocalRelationships(params: {
  partyId?: string;
  entityId?: string;
  clientNumber?: string;
  name?: string;
  parties: PartyRecord[];
  partyRelationships: PartyRelationship[];
}): ThreeEPartyRelationshipItem[] {
  const idLower = sanitizeText(params.partyId, 80).toLowerCase();
  const threeELower = sanitizeText(params.entityId || params.clientNumber, 80).toLowerCase();
  const nameLower = sanitizeText(params.name, 120).toLowerCase();

  const matchedParties = params.parties.filter((p) => {
    if (idLower && p.id.toLowerCase() === idLower) return true;
    if (threeELower && (p.threeEPartyId ?? '').toLowerCase() === threeELower) return true;
    if (nameLower && nameLower.length >= 2 && p.nameEn.toLowerCase() === nameLower) return true;
    return false;
  });

  const matchedPartyIds = new Set(matchedParties.map((p) => p.id.toLowerCase()));
  if (idLower) matchedPartyIds.add(idLower);

  const items: ThreeEPartyRelationshipItem[] = [];

  for (const rel of params.partyRelationships) {
    if (rel.isHistorical || rel.isActive === false) continue;
    if (!matchedPartyIds.has(rel.subjectPartyId.toLowerCase())) continue;
    items.push({
      id: `local-rel-${rel.id}`,
      relatedEntityId: rel.relatedPartyId,
      name: rel.relatedNameEn,
      roleCode: rel.relationshipRole,
      roleLabel: humanizeRoleCode(rel.relationshipRole),
      ownershipPct: rel.ownershipPct,
      source: 'local_directory',
    });
  }

  for (const party of matchedParties) {
    for (const owner of party.ownersAndDirectors ?? []) {
      if (!owner.nameEn) continue;
      items.push({
        id: `local-owner-${party.id}-${owner.id || owner.nameEn.toLowerCase()}`,
        name: owner.nameEn,
        roleCode: owner.role,
        roleLabel: humanizeRoleCode(owner.role),
        ownershipPct: owner.ownershipPct,
        source: 'local_directory',
      });
    }
  }

  return items;
}

function dedupeRelationships(items: ThreeEPartyRelationshipItem[]): ThreeEPartyRelationshipItem[] {
  const seen = new Set<string>();
  const out: ThreeEPartyRelationshipItem[] = [];
  for (const item of items) {
    const key = `${item.name.trim().toLowerCase()}|${(item.roleCode || item.roleLabel).trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function fetchThreeEPartyRelationships(params: {
  entityId?: string;
  clientNumber?: string;
  partyId?: string;
  name?: string;
  actorName: string;
  threeEAvailable?: boolean;
  localParties: PartyRecord[];
  localPartyRelationships: PartyRelationship[];
  walls: EthicalWallFilterSets;
}): Promise<{
  ok: boolean;
  source: '3e_live' | 'local_directory' | '3e_live_and_local' | 'none';
  entitySetUsed?: string;
  warning?: string;
  relationships: ThreeEPartyRelationshipItem[];
}> {
  const subjectIdLower = sanitizeText(params.partyId, 80).toLowerCase();
  const subjectThreeELower = sanitizeText(params.entityId || params.clientNumber, 80).toLowerCase();
  const subjectNameLower = sanitizeText(params.name, 120).toLowerCase();

  // Ethical Wall guard on the queried subject party itself
  if (
    (subjectIdLower && params.walls.walledOutPartyIds.has(subjectIdLower)) ||
    (subjectThreeELower && params.walls.walledOutThreeEIds.has(subjectThreeELower)) ||
    (subjectNameLower && params.walls.walledOutNames.has(subjectNameLower))
  ) {
    return { ok: true, source: 'none', relationships: [] };
  }

  const localItems = collectLocalRelationships({
    partyId: params.partyId,
    entityId: params.entityId,
    clientNumber: params.clientNumber,
    name: params.name,
    parties: params.localParties,
    partyRelationships: params.localPartyRelationships,
  });

  let liveItems: ThreeEPartyRelationshipItem[] = [];
  let entitySetUsed: string | undefined;
  let warning: string | undefined;

  const readiness = getElite3EPreviewReadiness();
  const safeFilter = buildSafeEntityFilter({
    entityId: params.entityId || params.clientNumber,
    name: params.name,
  });

  if (params.threeEAvailable !== false && readiness.ready && safeFilter) {
    const primaryRes = await executeODataPreviewGet({
      entitySet: 'Entity',
      filter: safeFilter.filter,
      expand: 'Relates',
      top: 1,
      actorName: params.actorName,
    });

    if (primaryRes.ok) {
      entitySetUsed = 'Entity($expand=Relates)';
      const rows = extractRowsFromODataPayload(primaryRes.data);
      if (rows[0]) {
        liveItems = extractRelationshipsFromEntityRow(rows[0], params.entityId || params.clientNumber);
      }
    } else if (safeFilter.mode === 'ent_index') {
      // Fallback: check discovered relationship entity sets on this 3E tenant
      const disc = await discoverODataPreviewEntitySets(params.actorName);
      const fallbackSet = disc.ok
        ? findMatchingEntitySet(disc.entitySets, FALLBACK_REL_ENTITY_SETS)
        : null;
      if (fallbackSet) {
        const fbRes = await executeODataPreviewGet({
          entitySet: fallbackSet,
          filter: safeFilter.filter,
          top: 25,
          actorName: params.actorName,
        });
        if (fbRes.ok) {
          entitySetUsed = fallbackSet;
          liveItems = extractRelationshipsFromFlatRows(
            extractRowsFromODataPayload(fbRes.data),
            params.entityId || params.clientNumber
          );
        } else {
          warning = `Live 3E relationship lookup unavailable (${fallbackSet}: HTTP ${fbRes.status}).`;
        }
      } else {
        warning = `Live 3E relationship lookup unavailable (Entity: HTTP ${primaryRes.status}).`;
      }
    } else {
      warning = `Live 3E relationship lookup unavailable (Entity: HTTP ${primaryRes.status}).`;
    }
  } else if (!readiness.ready && (params.entityId || params.clientNumber)) {
    warning = 'Live Elite 3E OData Preview not configured; showing local directory relationships only.';
  }

  const filteredLive = filterWalledRelationships(liveItems, params.walls);
  const filteredLocal = filterWalledRelationships(localItems, params.walls);
  const merged = dedupeRelationships([...filteredLive, ...filteredLocal]);

  const source: '3e_live' | 'local_directory' | '3e_live_and_local' | 'none' =
    filteredLive.length > 0 && filteredLocal.length > 0
      ? '3e_live_and_local'
      : filteredLive.length > 0
        ? '3e_live'
        : filteredLocal.length > 0
          ? 'local_directory'
          : 'none';

  return {
    ok: true,
    source,
    entitySetUsed,
    warning,
    relationships: merged,
  };
}

export function collectDistinctLocalRoles(partyRelationships: PartyRelationship[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rel of partyRelationships) {
    if (!rel.relationshipRole) continue;
    const key = rel.relationshipRole.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(rel.relationshipRole.trim());
  }
  return out;
}

export function registerElite3EPartyRelationshipRoutes(
  app: Express,
  deps: Elite3EPartyRelationshipRouteDeps
): void {
  app.get('/api/3e/party-roles', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const localRoles = collectDistinctLocalRoles(deps.state.partyRelationships);
    try {
      const result = await refreshThreeEPartyRolesCache({
        actorName: actor.name,
        localRoles,
        force,
      });
      res.json(result);
    } catch (err) {
      res.json({
        ok: true,
        source: 'standard_fallback',
        warning: (err as Error)?.message || 'Live 3E party roles unavailable.',
        roles: mergePartyRoleOptions([], localRoles),
      });
    }
  });

  app.get('/api/3e/party-relationships', async (req: Request, res: Response) => {
    const actor = deps.getActiveUser(req);
    if (!actor || actor.role === 'none') {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const entityId = sanitizeText(req.query.entityId, 60) || undefined;
    const clientNumber = sanitizeText(req.query.clientNumber, 60) || undefined;
    const partyId = sanitizeText(req.query.partyId, 80) || undefined;
    const name = sanitizeText(req.query.name, 120) || undefined;

    if (!entityId && !clientNumber && !partyId && !name) {
      return res.json({ ok: true, source: 'none', relationships: [] });
    }

    const walls = buildEthicalWallSets(actor, deps.state);
    try {
      const result = await fetchThreeEPartyRelationships({
        entityId,
        clientNumber,
        partyId,
        name,
        actorName: actor.name,
        threeEAvailable: deps.state.vendorStatus?.threeEAvailable,
        localParties: deps.state.parties,
        localPartyRelationships: deps.state.partyRelationships,
        walls,
      });
      res.json(result);
    } catch (err) {
      const localOnly = filterWalledRelationships(
        collectLocalRelationships({
          partyId,
          entityId,
          clientNumber,
          name,
          parties: deps.state.parties,
          partyRelationships: deps.state.partyRelationships,
        }),
        walls
      );
      res.json({
        ok: true,
        source: localOnly.length > 0 ? 'local_directory' : 'none',
        warning: (err as Error)?.message || 'Live 3E relationship lookup unavailable.',
        relationships: dedupeRelationships(localOnly),
      });
    }
  });
}
