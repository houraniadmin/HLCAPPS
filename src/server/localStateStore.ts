import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';

const TABLES_DIR = path.join(resolvePrivateStorageRoot(), 'tables');

export type LocalTableName =
  | 'personas'
  | 'security_groups'
  | 'user_group_memberships'
  | 'requests'
  | 'parties'
  | 'party_relationships'
  | 'dedup_reviews'
  | 'three_e_sync_runs'
  | 'form_configs'
  | 'workflow_configs'
  | 'synonyms'
  | 'risk_models'
  | 'process_rules'
  | 'ethical_walls'
  | 'mlro_cases'
  | 'monitoring_alerts'
  | 'personal_interests'
  | 'lateral_hires'
  | 'delegations'
  | 'compliance_settings'
  | 'break_glass_requests'
  | 'access_recertifications'
  | 'integration_jobs'
  | 'partner_ea_mappings'
  | 'document_renewal_requests'
  | 'audit_log'
  | 'engagement_templates'
  | 'ocg_obligations'
  | 'periodic_reviews'
  | 'process_rule_evaluations';

interface TableEnvelope<T> {
  table: LocalTableName;
  savedAt: string;
  sha256: string;
  data: T;
}

const lastSavedHashByTable = new Map<LocalTableName, string>();
let lastPersistTimestamp: string | null = null;
let loadedTableCount = 0;

function tablePath(name: LocalTableName): string {
  const safe = name.replace(/[^a-z0-9_]/g, '');
  return path.join(TABLES_DIR, `${safe}.json`);
}

function hashPayload(serialized: string): string {
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

export function getLocalTablesDir(): string {
  return TABLES_DIR;
}

export function getLocalTableStoreStatus() {
  let fileCount = 0;
  try {
    if (fs.existsSync(TABLES_DIR)) {
      fileCount = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json')).length;
    }
  } catch {
    fileCount = 0;
  }
  return {
    active: true,
    dir: '.private-storage/tables',
    persistedTablesCount: Math.max(fileCount, lastSavedHashByTable.size),
    loadedOnBootCount: loadedTableCount,
    lastPersistTimestamp,
  };
}

export function saveLocalTable<T>(name: LocalTableName, data: T): boolean {
  try {
    const serializedData = JSON.stringify(data);
    const sha256 = hashPayload(serializedData);
    if (lastSavedHashByTable.get(name) === sha256) {
      return false;
    }
    fs.mkdirSync(TABLES_DIR, { recursive: true, mode: 0o700 });
    const savedAt = new Date().toISOString();
    const envelope: TableEnvelope<T> = {
      table: name,
      savedAt,
      sha256,
      data,
    };
    writeEncryptedTextFileAtomic(tablePath(name), JSON.stringify(envelope));
    lastSavedHashByTable.set(name, sha256);
    lastPersistTimestamp = savedAt;
    return true;
  } catch (err) {
    console.warn(
      `[localStateStore] Failed saving table "${name}":`,
      redactAllSecrets((err as Error).message)
    );
    return false;
  }
}

export function loadLocalTable<T>(name: LocalTableName): { savedAt: string; data: T } | null {
  try {
    const file = tablePath(name);
    if (!fs.existsSync(file)) return null;
    const raw = readEncryptedTextFile(file);
    const parsed = JSON.parse(raw) as Partial<TableEnvelope<T>>;
    if (!parsed || !('data' in parsed) || parsed.data === undefined) return null;
    const serializedData = JSON.stringify(parsed.data);
    const sha256 = hashPayload(serializedData);
    lastSavedHashByTable.set(name, sha256);
    loadedTableCount += 1;
    if (typeof parsed.savedAt === 'string') {
      if (!lastPersistTimestamp || parsed.savedAt > lastPersistTimestamp) {
        lastPersistTimestamp = parsed.savedAt;
      }
    }
    return {
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      data: parsed.data as T,
    };
  } catch (err) {
    console.warn(
      `[localStateStore] Failed loading table "${name}":`,
      redactAllSecrets((err as Error).message)
    );
    return null;
  }
}

export function hasLocalTable(name: LocalTableName): boolean {
  try {
    return fs.existsSync(tablePath(name));
  } catch {
    return false;
  }
}

/**
 * Merges persisted records over seed records so edits to seeded records always win
 * while any newly introduced records from seed (that were not present earlier) are kept
 * ONLY when requested. By default, persisted full-table snapshots replace matching IDs
 * and preserve deletions cleanly.
 */
export function mergeRecordsById<T extends { id: string }>(
  seedRecords: T[],
  persistedRecords: T[]
): T[] {
  const byId = new Map<string, T>();
  for (const s of seedRecords) {
    byId.set(s.id, s);
  }
  for (const p of persistedRecords) {
    if (p && typeof p === 'object' && typeof p.id === 'string') {
      byId.set(p.id, p);
    }
  }
  // Put persisted order first, then any untouched seed records
  const out: T[] = [];
  const seen = new Set<string>();
  for (const p of persistedRecords) {
    if (p && typeof p === 'object' && typeof p.id === 'string' && !seen.has(p.id)) {
      out.push(p);
      seen.add(p.id);
    }
  }
  for (const s of seedRecords) {
    if (!seen.has(s.id)) {
      out.push(s);
      seen.add(s.id);
    }
  }
  return out;
}

export interface PersistableStateShape {
  personas: unknown[];
  securityGroups: unknown[];
  userGroupMemberships: unknown[];
  requests: unknown[];
  parties: unknown[];
  partyRelationships: unknown[];
  dedupReviews: unknown[];
  threeESyncRuns: unknown[];
  formConfigs: unknown[];
  workflowConfigs: unknown[];
  synonyms: unknown[];
  riskModels: unknown[];
  processRules: unknown[];
  ethicalWalls: unknown[];
  mlroCases: unknown[];
  monitoringAlerts: unknown[];
  personalInterests: unknown[];
  lateralHires: unknown[];
  delegations: unknown[];
  complianceSettings: unknown;
  breakGlassRequests: unknown[];
  accessRecertifications: unknown[];
  integrationJobs: unknown[];
  partnerEaMappings: unknown[];
  documentRenewalRequests: unknown[];
  auditLog: unknown[];
}

export interface PersistableExtraShape {
  engagementTemplates: unknown[];
  ocgObligations: unknown[];
  periodicReviews: unknown[];
  processRuleEvaluations: unknown[];
}

export function hydrateStateFromLocalTables(
  state: Record<string, unknown>,
  extra: PersistableExtraShape
): { tablesRestored: number; names: LocalTableName[] } {
  const mappings: Array<[LocalTableName, keyof PersistableStateShape, boolean]> = [
    ['personas', 'personas', true],
    ['security_groups', 'securityGroups', true],
    ['user_group_memberships', 'userGroupMemberships', true],
    ['requests', 'requests', true],
    ['parties', 'parties', true],
    ['party_relationships', 'partyRelationships', true],
    ['dedup_reviews', 'dedupReviews', true],
    ['three_e_sync_runs', 'threeESyncRuns', true],
    ['form_configs', 'formConfigs', true],
    ['workflow_configs', 'workflowConfigs', true],
    ['synonyms', 'synonyms', true],
    ['risk_models', 'riskModels', true],
    ['process_rules', 'processRules', true],
    ['ethical_walls', 'ethicalWalls', true],
    ['mlro_cases', 'mlroCases', true],
    ['monitoring_alerts', 'monitoringAlerts', true],
    ['personal_interests', 'personalInterests', true],
    ['lateral_hires', 'lateralHires', true],
    ['delegations', 'delegations', true],
    ['compliance_settings', 'complianceSettings', false],
    ['break_glass_requests', 'breakGlassRequests', true],
    ['access_recertifications', 'accessRecertifications', true],
    ['integration_jobs', 'integrationJobs', true],
    ['partner_ea_mappings', 'partnerEaMappings', true],
    ['document_renewal_requests', 'documentRenewalRequests', true],
    ['audit_log', 'auditLog', true],
  ];

  const restored: LocalTableName[] = [];
  for (const [tableName, prop, isArray] of mappings) {
    const loaded = loadLocalTable<unknown>(tableName);
    if (!loaded) continue;
    if (isArray) {
      if (Array.isArray(loaded.data)) {
        // Keep exact persisted array so deletions, edits, and ordering all survive restarts
        if (tableName === 'personas' && loaded.data.length === 0) continue;
        state[prop] = loaded.data;
        restored.push(tableName);
      }
    } else if (loaded.data && typeof loaded.data === 'object') {
      state[prop] = loaded.data;
      restored.push(tableName);
    }
  }

  const extraMappings: Array<[LocalTableName, keyof PersistableExtraShape]> = [
    ['engagement_templates', 'engagementTemplates'],
    ['ocg_obligations', 'ocgObligations'],
    ['periodic_reviews', 'periodicReviews'],
    ['process_rule_evaluations', 'processRuleEvaluations'],
  ];
  for (const [tableName, prop] of extraMappings) {
    const loaded = loadLocalTable<unknown[]>(tableName);
    if (loaded && Array.isArray(loaded.data)) {
      extra[prop] = loaded.data;
      restored.push(tableName);
    }
  }

  return { tablesRestored: restored.length, names: restored };
}

export function persistDirtyLocalTables(
  state: PersistableStateShape,
  extra: PersistableExtraShape,
  opts?: {
    onPersonasChanged?: () => void;
    onRequestsChanged?: () => void;
    onPartnerEaChanged?: () => void;
  }
): LocalTableName[] {
  const saved: LocalTableName[] = [];
  const entries: Array<[LocalTableName, unknown]> = [
    ['personas', state.personas],
    ['security_groups', state.securityGroups],
    ['user_group_memberships', state.userGroupMemberships],
    ['requests', state.requests],
    ['parties', state.parties],
    ['party_relationships', state.partyRelationships],
    ['dedup_reviews', state.dedupReviews],
    ['three_e_sync_runs', state.threeESyncRuns],
    ['form_configs', state.formConfigs],
    ['workflow_configs', state.workflowConfigs],
    ['synonyms', state.synonyms],
    ['risk_models', state.riskModels],
    ['process_rules', state.processRules],
    ['ethical_walls', state.ethicalWalls],
    ['mlro_cases', state.mlroCases],
    ['monitoring_alerts', state.monitoringAlerts],
    ['personal_interests', state.personalInterests],
    ['lateral_hires', state.lateralHires],
    ['delegations', state.delegations],
    ['compliance_settings', state.complianceSettings],
    ['break_glass_requests', state.breakGlassRequests],
    ['access_recertifications', state.accessRecertifications],
    ['integration_jobs', state.integrationJobs],
    ['partner_ea_mappings', state.partnerEaMappings],
    ['document_renewal_requests', state.documentRenewalRequests],
    ['audit_log', state.auditLog],
    ['engagement_templates', extra.engagementTemplates],
    ['ocg_obligations', extra.ocgObligations],
    ['periodic_reviews', extra.periodicReviews],
    ['process_rule_evaluations', extra.processRuleEvaluations],
  ];

  for (const [name, data] of entries) {
    if (saveLocalTable(name, data)) {
      saved.push(name);
      if (name === 'personas' || name === 'security_groups' || name === 'user_group_memberships') {
        opts?.onPersonasChanged?.();
      } else if (name === 'requests') {
        opts?.onRequestsChanged?.();
      } else if (name === 'partner_ea_mappings') {
        opts?.onPartnerEaChanged?.();
      }
    }
  }
  return saved;
}
