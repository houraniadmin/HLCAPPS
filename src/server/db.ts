import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { normalizeUserRoles } from '../lib/roles.ts';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}
import {
  buildEncryptedIdEnvelope,
  decryptFieldValue,
  isEncryptedText,
  readEncryptedTextFile,
  redactAllSecrets,
  resolvePrivateStorageRoot,
  writeEncryptedTextFileAtomic,
} from './cryptoVault.ts';
import type {
  AccessRecertificationRecord,
  AuditEvent,
  BreakGlassRequest,
  ComplianceSettings,
  DelegationRule,
  DuplicatePartyCandidate,
  EthicalWall,
  FormConfigVersion,
  IntakeRequest,
  MlroRestrictedCase,
  PartyRecord,
  PartyRelationship,
  RequestBriefDocument,
  Role,
  StructuredCondition,
  SynonymEntry,
  ThreeESyncRunRecord,
  UserPersona,
  WaiverOrCondition,
  WorkflowConfigVersion,
} from '../types/domain.ts';
import { runPhase567Migration } from './dbPhase567.ts';

function cleanEnvValue(val?: string): string {
  let trimmed = (val ?? '').trim();
  trimmed = trimmed.replace(/^DATABASE_URL\s*=\s*/i, '').trim();
  trimmed = trimmed.replace(/^psql\s+/i, '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

let pool: Pool | null = null;
let dbConnected = false;
let dbLastError: string | null = null;
let dbDiagnostics: {
  matchedUri: boolean;
  startsWithPostgresScheme?: boolean;
  hasAtSign?: boolean;
  hasWhitespace?: boolean;
  user?: string;
  host?: string;
  port?: number;
  database?: string;
} | null = null;

function formatConnectionTargetHint(): string {
  if (!dbDiagnostics?.host) return '';
  const target = `${dbDiagnostics.host}:${dbDiagnostics.port ?? 5432}`;
  const isSupabaseDirect = /^db\.[^.]+\.supabase\.co$/i.test(dbDiagnostics.host);
  return isSupabaseDirect
    ? ` [target ${target} - Supabase direct host may require IPv6; use the IPv4 Session Pooler URL from Supabase Connect]`
    : ` [target ${target}]`;
}

export async function resetDbPool(): Promise<void> {
  if (!pool) return;
  const old = pool;
  pool = null;
  await old.end().catch(() => {});
}

export function getDbPool(): Pool | null {
  if (pool) return pool;
  const connStr = cleanEnvValue(process.env.DATABASE_URL);
  if (!connStr) return null;

  const rawTimeout = Number(process.env.PG_CONNECT_TIMEOUT_MS);
  const connectionTimeoutMillis =
    Number.isFinite(rawTimeout) && rawTimeout >= 3000 ? rawTimeout : 20000;

  const isSupabasePooler = /pooler\.supabase\.com/i.test(connStr);
  const rawMax = Number(process.env.PG_POOL_MAX);
  const poolMax =
    Number.isFinite(rawMax) && rawMax >= 1 && rawMax <= 20
      ? Math.floor(rawMax)
      : isSupabasePooler
        ? 4
        : 5;
  const idleTimeoutMillis = 10000;

  // Defensively parse postgresql://user:password@host:port/db even when password contains unencoded #, @, ?, /
  const schemeMatch = connStr.match(
    /^postgres(?:ql)?:\/\/([^:/@\s]+):(.+)@([^:@/?\s]+)(?::(\d+))?(?:\/([^?\s]*))?(?:\?(.*))?$/i
  );
  if (schemeMatch) {
    const user = decodeURIComponent(schemeMatch[1]);
    let rawPass = schemeMatch[2];
    try {
      rawPass = decodeURIComponent(rawPass);
    } catch {
      // Keep raw string if already unencoded and contains %
    }
    const host = schemeMatch[3];
    const port = schemeMatch[4] ? Number(schemeMatch[4]) : 5432;
    const database = schemeMatch[5] || 'postgres';
    dbDiagnostics = { matchedUri: true, user, host, port, database };
    pool = new Pool({
      user,
      password: rawPass,
      host,
      port,
      database,
      ssl: { rejectUnauthorized: false },
      keepAlive: true,
      max: poolMax,
      idleTimeoutMillis,
      allowExitOnIdle: true,
      connectionTimeoutMillis,
    });
  } else {
    dbDiagnostics = {
      matchedUri: false,
      startsWithPostgresScheme: /^postgres(?:ql)?:\/\//i.test(connStr),
      hasAtSign: connStr.includes('@'),
      hasWhitespace: /\s/.test(connStr),
    };
    pool = new Pool({
      connectionString: connStr,
      ssl: { rejectUnauthorized: false },
      keepAlive: true,
      max: poolMax,
      idleTimeoutMillis,
      allowExitOnIdle: true,
      connectionTimeoutMillis,
    });
  }

  pool.on('error', (err) => {
    dbLastError = `${err.message}${formatConnectionTargetHint()}`;
  });
  return pool;
}

export function isPostgresOnlyMode(): boolean {
  if (process.env.ALLOW_LOCAL_STORE_FALLBACK === 'true') return false;
  if (process.env.REQUIRE_POSTGRESQL === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

export function getDbStatus() {
  return {
    connected: dbConnected,
    lastError: dbLastError,
    diagnostics: dbDiagnostics,
    postgresOnly: isPostgresOnlyMode(),
  };
}

export async function withRlsContext<T>(
  user: UserPersona,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const p = getDbPool();
  if (!p) throw new Error('DATABASE_URL not configured');
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE authenticated');
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_user_role', $2, true),
              set_config('app.current_user_practice', $3, true)`,
      [user.id, user.role, user.practice]
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function initSupabaseDatabase(seed: {
  personas: UserPersona[];
  parties: PartyRecord[];
  partyRelationships: PartyRelationship[];
  requests: IntakeRequest[];
  ethicalWalls: EthicalWall[];
  delegations: DelegationRule[];
  mlroCases: MlroRestrictedCase[];
  settings: ComplianceSettings;
  breakGlassRequests: BreakGlassRequest[];
  recertifications: AccessRecertificationRecord[];
  formConfigs?: FormConfigVersion[];
  workflowConfigs?: WorkflowConfigVersion[];
  synonyms?: SynonymEntry[];
}) {
  const p = getDbPool();
  if (!p) {
    dbConnected = false;
    dbLastError = 'DATABASE_URL missing';
    return { ok: false, seeded: false, hydrated: null };
  }

  try {
    const schemaRes = await p.query<{ has_p1: boolean; has_p2: boolean; has_p3: boolean; has_p4: boolean }>(
      `SELECT to_regclass('public.audit_events') IS NOT NULL AS has_p1,
              to_regclass('public.three_e_sync_runs') IS NOT NULL AS has_p2,
              to_regclass('public.form_configs') IS NOT NULL AS has_p3,
              to_regclass('public.conflict_search_snapshots') IS NOT NULL AS has_p4`
    );
    const { has_p1, has_p2, has_p3, has_p4 } = schemaRes.rows[0] ?? { has_p1: false, has_p2: false, has_p3: false, has_p4: false };

    if (!has_p1) {
      const migration1Path = path.resolve(process.cwd(), 'supabase/migrations/0001_phase1_identity_walls_audit.sql');
      const sql1 = fs.readFileSync(migration1Path, 'utf8');
      await p.query(sql1);
    }

    if (!has_p2) {
      const migration2Path = path.resolve(process.cwd(), 'supabase/migrations/0002_phase2_parties_tree_3e_sync.sql');
      if (fs.existsSync(migration2Path)) {
        const sql2 = fs.readFileSync(migration2Path, 'utf8');
        await p.query(sql2);
      }
    }

    if (!has_p3) {
      const migration3Path = path.resolve(process.cwd(), 'supabase/migrations/0003_phase3_forms_workflow_gates.sql');
      if (fs.existsSync(migration3Path)) {
        const sql3 = fs.readFileSync(migration3Path, 'utf8');
        await p.query(sql3);
      }
    }

    if (!has_p4) {
      const migration4Path = path.resolve(process.cwd(), 'supabase/migrations/0004_phase4_conflicts_waivers.sql');
      if (fs.existsSync(migration4Path)) {
        const sql4 = fs.readFileSync(migration4Path, 'utf8');
        await p.query(sql4);
      }
    }

    dbConnected = true;
    dbLastError = null;

    await runPhase567Migration(p);

    // Idempotent multi-role support: add roles TEXT[] and backfill from primary role
    await p.query(`
      ALTER TABLE public.users
        ADD COLUMN IF NOT EXISTS roles TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
    `);
    await p.query(`
      UPDATE public.users
         SET roles = ARRAY[role]
       WHERE array_length(roles, 1) IS NULL
         AND role <> 'none';
    `);

    // Idempotently permit role = 'none' (unassigned / pending admin activation)
    await p.query(`
      DO $$
      DECLARE
        c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
            FROM pg_constraint
           WHERE conrelid = 'public.users'::regclass
             AND contype = 'c'
             AND pg_get_constraintdef(oid) ILIKE '%role%'
             AND pg_get_constraintdef(oid) NOT ILIKE '%''none''%'
        LOOP
          EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', c.conname);
        END LOOP;
        IF NOT EXISTS (
          SELECT 1
            FROM pg_constraint
           WHERE conrelid = 'public.users'::regclass
             AND contype = 'c'
             AND pg_get_constraintdef(oid) ILIKE '%role%'
             AND pg_get_constraintdef(oid) ILIKE '%''none''%'
        ) THEN
          ALTER TABLE public.users
            ADD CONSTRAINT users_role_check CHECK (role IN (
              'none',
              'requester',
              'fee_earner',
              'responsible_partner',
              'conflicts_analyst',
              'conflicts_counsel',
              'kyc_analyst',
              'compliance_mlro',
              'finance',
              'general_counsel',
              'management_committee',
              'it_admin',
              'read_only_auditor'
            ));
        END IF;
      END $$;
    `);

    const settingsCountRes = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.compliance_settings');
    const needsSeed = Number(settingsCountRes.rows[0]?.cnt ?? 0) === 0;

    if (needsSeed) {
      for (const u of seed.personas) {
        const normalizedRoles = normalizeUserRoles(u.role, u.roles);
        await p.query(
          `INSERT INTO public.users (id, name, email, role, roles, role_label, office, practice, department, manager_id, entra_object_id, mfa_verified, active)
           VALUES ($1,$2,$3,$4,$5::text[],$6,$7,$8,$9,NULL,$10,$11,$12)
           ON CONFLICT (id) DO NOTHING`,
          [u.id, u.name, u.email, u.role, normalizedRoles, u.roleLabel, u.office, u.practice, u.department, u.entraObjectId, u.mfaVerified, u.active]
        );
      }
      for (const u of seed.personas) {
        if (u.managerId) {
          await p.query(
            `UPDATE public.users SET manager_id = $2 WHERE id = $1 AND manager_id IS DISTINCT FROM $2`,
            [u.id, u.managerId]
          );
        }
      }

      await p.query(
        `INSERT INTO public.compliance_settings (id, four_eyes_review_enabled, personal_task_claiming_enabled, urgent_opening_hours_cap, strict_mlro_isolation, updated_by, updated_at)
         VALUES ('default', $1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          seed.settings.fourEyesReviewEnabled,
          seed.settings.personalTaskClaimingEnabled,
          seed.settings.urgentOpeningHoursCap,
          seed.settings.strictMlroIsolation,
          seed.settings.updatedBy,
          seed.settings.updatedAt,
        ]
      );

      for (const d of seed.delegations) {
        await p.query(
          `INSERT INTO public.delegations (id, from_user_id, from_user_name, to_user_id, to_user_name, scope, reason, starts_at, expires_at, active)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
           WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $2)
             AND EXISTS (SELECT 1 FROM public.users WHERE id = $4)
           ON CONFLICT (id) DO NOTHING`,
          [d.id, d.fromUserId, d.fromUserName, d.toUserId, d.toUserName, d.scope, d.reason, d.startsAt, d.expiresAt, d.active]
        );
      }

      for (const pt of seed.parties) {
        await p.query(
          `INSERT INTO public.parties (id, three_e_party_id, name_en, name_ar, party_type, country, payload_jsonb, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [pt.id, pt.threeEPartyId ?? null, pt.nameEn, pt.nameAr ?? null, pt.partyType, pt.country, JSON.stringify(pt), pt.lastUpdatedAt]
        );
      }

      for (const r of seed.requests) {
        await p.query(
          `INSERT INTO public.requests (id, reference_number, title, request_type, jurisdiction, office, practice, state, side_state, requester_id, responsible_partner_id, fee_earner_ids, confidentiality_level, claimed_by_user_id, claimed_by_name, claimed_at, payload_jsonb, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
           ON CONFLICT (id) DO NOTHING`,
          [
            r.id,
            r.referenceNumber,
            r.title,
            r.requestType,
            r.jurisdiction,
            r.office,
            r.practice,
            r.state,
            r.sideState ?? null,
            r.requesterId,
            r.responsiblePartnerId,
            r.feeEarnerIds,
            r.confidentialityLevel,
            r.claimedByUserId ?? null,
            r.claimedByName ?? null,
            r.claimedAt ?? null,
            JSON.stringify(r),
            r.createdAt,
            r.updatedAt,
          ]
        );

        for (const link of r.parties) {
          await p.query(
            `INSERT INTO public.request_parties (id, request_id, party_id, relationship, added_by, added_at)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
            [`rp-${r.id}-${link.partyId}`, r.id, link.partyId, link.relationship, link.addedBy, link.addedAt]
          );
        }
      }

      for (const w of seed.ethicalWalls) {
        await p.query(
          `INSERT INTO public.ethical_walls (id, request_id, matter_number, title, wall_type, reason, start_date, end_date, status, enforcement_verified_at, imanage_enforced, imanage_verification_receipt, approved_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING`,
          [
            w.id,
            w.requestId,
            w.matterNumber ?? null,
            w.title,
            w.wallType,
            w.reason,
            w.startDate,
            w.endDate ?? null,
            w.status,
            w.enforcementVerifiedAt ?? null,
            w.imanageEnforced,
            w.imanageVerificationReceipt ?? null,
            w.approvedBy,
          ]
        );

        for (const uid of w.excludedUserIds) {
          const ack = w.acknowledgements.find((a) => a.userId === uid);
          await p.query(
            `INSERT INTO public.ethical_wall_members (id, wall_id, user_id, member_role, acknowledged_at, acknowledgement_ip)
             SELECT $1,$2,$3,'excluded',$4,$5
             WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $3)
             ON CONFLICT (wall_id, user_id, member_role) DO NOTHING`,
            [`wm-${w.id}-ex-${uid}`, w.id, uid, ack?.acknowledgedAt ?? null, ack?.acknowledgementIp ?? null]
          );
        }
        for (const uid of w.memberUserIds) {
          const ack = w.acknowledgements.find((a) => a.userId === uid);
          await p.query(
            `INSERT INTO public.ethical_wall_members (id, wall_id, user_id, member_role, acknowledged_at, acknowledgement_ip)
             SELECT $1,$2,$3,'included',$4,$5
             WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $3)
             ON CONFLICT (wall_id, user_id, member_role) DO NOTHING`,
            [`wm-${w.id}-in-${uid}`, w.id, uid, ack?.acknowledgedAt ?? null, ack?.acknowledgementIp ?? null]
          );
        }
      }

      for (const bg of seed.breakGlassRequests) {
        await p.query(
          `INSERT INTO public.break_glass_requests (id, requester_id, requester_name, requester_role, target_request_id, target_reference, reason, duration_minutes, status, requires_gc_for_wall, gc_approved, high_priority_alert_sent, created_at)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
           WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $2)
           ON CONFLICT (id) DO NOTHING`,
          [
            bg.id,
            bg.requesterId,
            bg.requesterName,
            bg.requesterRole,
            bg.targetRequestId,
            bg.targetReference,
            bg.reason,
            bg.durationMinutes,
            bg.status,
            bg.requiresGcForWall,
            bg.gcApproved,
            bg.highPriorityAlertSent,
            bg.createdAt,
          ]
        );
      }

      for (const mc of seed.mlroCases) {
        await p.query(
          `INSERT INTO public.mlro_restricted_cases (id, linked_request_id, linked_request_ref, subject_party_name, trigger_type, status, legal_professional_secrecy_assessment, goaml_draft_summary, freezing_order_notes, assigned_mlro_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
          [
            mc.id,
            mc.linkedRequestId,
            mc.linkedRequestRef,
            mc.subjectPartyName,
            mc.triggerType,
            mc.status,
            mc.legalProfessionalSecrecyAssessment,
            mc.goAmlDraftSummary,
            mc.freezingOrderNotes,
            mc.assignedMlroId,
            mc.createdAt,
            mc.updatedAt,
          ]
        );
      }

      for (const rec of seed.recertifications) {
        await p.query(
          `INSERT INTO public.access_recertifications (id, quarter, user_id, user_name, user_role, office, practice, entra_object_id, mfa_verified, status, reviewer_id, reviewer_name, notes, reviewed_at)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
           WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $3)
           ON CONFLICT (quarter, user_id) DO NOTHING`,
          [
            rec.id,
            rec.quarter,
            rec.userId,
            rec.userName,
            rec.userRole,
            rec.office,
            rec.practice,
            rec.entraObjectId,
            rec.mfaVerified,
            rec.status,
            rec.reviewerId ?? null,
            rec.reviewerName ?? null,
            rec.notes ?? null,
            rec.reviewedAt ?? null,
          ]
        );
      }

      // Seed initial hash-chained audit events in PostgreSQL
      const mlro = seed.personas.find((u) => u.role === 'compliance_mlro') ?? seed.personas[0];
      const cc = seed.personas.find((u) => u.role === 'conflicts_counsel') ?? seed.personas[0];
      await insertAuditEventDb({
        actor: mlro,
        action: 'SYSTEM_CONFIG_PUBLISHED',
        objectType: 'RiskModelVersion',
        objectId: 'v1.0-draft-approved',
        afterValue: 'Published 9-factor scoring model (0-100) & 8 process trigger rules',
        reason: 'Initial baseline compliance governance approval',
      });
      await insertAuditEventDb({
        actor: cc,
        action: 'ETHICAL_WALL_ENFORCED',
        objectType: 'EthicalWall',
        objectId: 'wall-001',
        afterValue: 'Exclusionary wall active & verified in iManage (IMG-WALL-VERIFIED-99210)',
        reason: 'DIAC Arbitration confidentiality & prior representation exclusion',
      });
      await insertAuditEventDb({
        actor: mlro,
        action: 'MLRO_RESTRICTED_CASE_OPENED',
        objectType: 'MlroRestrictedCase',
        objectId: 'mlro-001',
        afterValue: 'Freezing measures & goAML draft initiated',
        reason: 'Confirmed synthetic UAE Local Terrorist List match',
        restrictedStore: true,
      });

      return { ok: true, seeded: true, hydrated: await ensurePhase2SeedAndHydrate(p, seed) };
    }

    // Idempotently ensure firm-wide admin account and MLRO delegation exist without overwriting saved edits
    const superAdmin = seed.personas.find((u) => u.id === 'usr-sjamal-01');
    if (superAdmin) {
      await p.query(
        `INSERT INTO public.users (id, name, email, role, role_label, office, practice, department, manager_id, entra_object_id, mfa_verified, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10,$11)
         ON CONFLICT (id) DO NOTHING`,
        [
          superAdmin.id,
          superAdmin.name,
          superAdmin.email,
          superAdmin.role,
          superAdmin.roleLabel,
          superAdmin.office,
          superAdmin.practice,
          superAdmin.department,
          superAdmin.entraObjectId,
          superAdmin.mfaVerified,
          superAdmin.active,
        ]
      );
    }

    const mlroAdminDelegation = seed.delegations.find((d) => d.id === 'del-mlro-sjamal');
    if (mlroAdminDelegation) {
      await p.query(
        `INSERT INTO public.delegations (id, from_user_id, from_user_name, to_user_id, to_user_name, scope, reason, starts_at, expires_at, active)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
         WHERE EXISTS (SELECT 1 FROM public.users WHERE id = $2)
           AND EXISTS (SELECT 1 FROM public.users WHERE id = $4)
         ON CONFLICT (id) DO NOTHING`,
        [
          mlroAdminDelegation.id,
          mlroAdminDelegation.fromUserId,
          mlroAdminDelegation.fromUserName,
          mlroAdminDelegation.toUserId,
          mlroAdminDelegation.toUserName,
          mlroAdminDelegation.scope,
          mlroAdminDelegation.reason,
          mlroAdminDelegation.startsAt,
          mlroAdminDelegation.expiresAt,
          mlroAdminDelegation.active,
        ]
      );
    }

    return { ok: true, seeded: false, hydrated: await ensurePhase2SeedAndHydrate(p, seed) };
  } catch (err) {
    dbConnected = false;
    const rawMsg = (err as Error).message || 'Unknown PostgreSQL connection error';
    const isTimeout = /timeout|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED/i.test(rawMsg);
    dbLastError = `${rawMsg}${isTimeout ? formatConnectionTargetHint() : ''}`;
    console.error(
      isPostgresOnlyMode()
        ? 'PostgreSQL DB init error (PostgreSQL-only mode - local fallback disabled):'
        : 'Supabase DB init warning (falling back safely to in-memory store):',
      dbLastError
    );
    await resetDbPool();
    return { ok: false, seeded: false, hydrated: null };
  }
}

async function ensurePhase2SeedAndHydrate(
  p: Pool,
  seed: {
    parties: PartyRecord[];
    partyRelationships: PartyRelationship[];
    requests: IntakeRequest[];
    formConfigs?: FormConfigVersion[];
    workflowConfigs?: WorkflowConfigVersion[];
    synonyms?: SynonymEntry[];
  }
) {
  // Phase 3 idempotent seed for form_configs and workflow_configs
  if (seed.formConfigs && seed.formConfigs.length > 0) {
    const fcCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.form_configs');
    if (Number(fcCnt.rows[0]?.cnt ?? 0) === 0) {
      for (const fc of seed.formConfigs) {
        await p.query(
          `INSERT INTO public.form_configs (id, version, name, status, description, sections_jsonb, created_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [fc.id, fc.version, fc.name, fc.status, fc.description, JSON.stringify(fc.sections), fc.createdBy, fc.updatedAt]
        );
      }
    }
  }

  if (seed.workflowConfigs && seed.workflowConfigs.length > 0) {
    const wcCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.workflow_configs');
    if (Number(wcCnt.rows[0]?.cnt ?? 0) === 0) {
      for (const wc of seed.workflowConfigs) {
        await p.query(
          `INSERT INTO public.workflow_configs (id, version, status, recheck_age_limit_days, auto_suspend_urgent_opening, gate_slas_jsonb, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [wc.id, wc.version, wc.status, wc.recheckAgeLimitDays, wc.autoSuspendUrgentOpening, JSON.stringify(wc.gateSlas), wc.updatedBy, wc.updatedAt]
        );
      }
    }
  }

  // Phase 4 idempotent seed for versioned conflict synonyms library
  if (seed.synonyms && seed.synonyms.length > 0) {
    const synCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.conflict_synonyms');
    if (Number(synCnt.rows[0]?.cnt ?? 0) === 0) {
      for (const syn of seed.synonyms) {
        await p.query(
          `INSERT INTO public.conflict_synonyms (id, version, term, variants_jsonb, category, approved_by, active, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [syn.id, syn.version ?? 1, syn.term, JSON.stringify(syn.variants), syn.category, syn.approvedBy, syn.active, syn.updatedAt ?? new Date().toISOString()]
        );
      }
    }
  }

  const relCountRes = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.party_relationships');
  const needsPhase2Seed = Number(relCountRes.rows[0]?.cnt ?? 0) === 0;

  if (needsPhase2Seed) {
    for (const pt of seed.parties) {
      await p.query(
        `INSERT INTO public.parties (
           id, three_e_party_id, name_en, name_ar, party_type, client_type, country,
           nationality_or_incorporation, industry, trading_names, former_names, aliases,
           transliteration_variants, emirates_id, passport_number, trade_license, lei, duns,
           issuing_jurisdiction, source, last_updated_by, payload_jsonb, updated_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
         ON CONFLICT (id) DO UPDATE SET
           three_e_party_id = COALESCE(EXCLUDED.three_e_party_id, public.parties.three_e_party_id),
           client_type = EXCLUDED.client_type,
           nationality_or_incorporation = EXCLUDED.nationality_or_incorporation,
           industry = EXCLUDED.industry,
           trading_names = EXCLUDED.trading_names,
           former_names = EXCLUDED.former_names,
           aliases = EXCLUDED.aliases,
           transliteration_variants = EXCLUDED.transliteration_variants,
           emirates_id = EXCLUDED.emirates_id,
           passport_number = EXCLUDED.passport_number,
           trade_license = EXCLUDED.trade_license,
           lei = EXCLUDED.lei,
           duns = EXCLUDED.duns,
           issuing_jurisdiction = EXCLUDED.issuing_jurisdiction,
           payload_jsonb = EXCLUDED.payload_jsonb`,
        [
          pt.id,
          pt.threeEPartyId ?? null,
          pt.nameEn,
          pt.nameAr ?? null,
          pt.partyType,
          pt.clientType ?? 'private_company',
          pt.country,
          pt.nationalityOrIncorporation ?? pt.country,
          pt.industry,
          pt.tradingNames ?? [],
          pt.formerNames ?? [],
          pt.aliases ?? [],
          pt.transliterationVariants ?? [],
          pt.identifiers.emiratesId ?? pt.identifiers.emiratesIdOrNationalId ?? null,
          pt.identifiers.passportNumber ?? null,
          pt.identifiers.tradeLicense ?? pt.identifiers.tradeLicenseOrPassport ?? null,
          pt.identifiers.lei ?? null,
          pt.identifiers.duns ?? null,
          pt.identifiers.issuingJurisdiction ?? null,
          pt.source,
          pt.lastUpdatedBy,
          JSON.stringify(pt),
          pt.lastUpdatedAt,
        ]
      );
    }

    for (const rel of seed.partyRelationships) {
      await p.query(
        `INSERT INTO public.party_relationships (
           id, subject_party_id, related_party_id, related_name_en, related_name_ar,
           relationship_role, ownership_pct, is_ubo_25, is_senior_official_fallback,
           nationality_or_jurisdiction, effective_from, effective_to, version, is_historical,
           verification_status, verification_source, reviewer_id, reviewer_name, reviewed_at, pep_status
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (id) DO NOTHING`,
        [
          rel.id,
          rel.subjectPartyId,
          rel.relatedPartyId ?? null,
          rel.relatedNameEn,
          rel.relatedNameAr ?? null,
          rel.relationshipRole,
          rel.ownershipPct ?? null,
          rel.isUboAbove25Threshold,
          rel.isSeniorOfficialFallback,
          rel.nationalityOrJurisdiction,
          rel.effectiveFrom,
          rel.effectiveTo ?? null,
          rel.version,
          rel.isHistorical,
          rel.verificationStatus,
          rel.verificationSource,
          rel.reviewerId ?? null,
          rel.reviewerName ?? null,
          rel.reviewedAt ?? null,
          rel.pepStatus,
        ]
      );
    }

    for (const r of seed.requests) {
      for (const link of r.parties) {
        await p.query(
          `INSERT INTO public.matter_parties (id, request_id, party_id, matter_number, relationship, added_by, added_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (request_id, party_id, relationship) DO NOTHING`,
          [
            `mp-${r.id}-${link.partyId}-${link.relationship}`,
            r.id,
            link.partyId,
            r.threeEMatterNumber ?? r.referenceNumber,
            link.relationship,
            link.addedBy,
            link.addedAt,
          ]
        );
      }
    }
  }

  return loadHydratedPhase1State(p);
}

async function loadHydratedPhase1State(p: Pool) {
  const safeQuery = async (label: string, sql: string, params?: unknown[]) => {
    try {
      return await p.query(sql, params);
    } catch (err) {
      console.warn(`[DB] Hydration query warning (${label}):`, (err as Error).message);
      return { rows: [] as Record<string, any>[] };
    }
  };

  const [
    settingsRes,
    delegationsRes,
    wallsRes,
    wallMembersRes,
    breakGlassRes,
    recertRes,
    claimsRes,
    auditRes,
    usersRes,
    partiesRes,
    partyRelRes,
    dedupRes,
    syncRunsRes,
    formConfigsRes,
    workflowConfigsRes,
    conditionsRes,
    documentsRes,
    synonymsRes,
    waiversRes,
  ] = await Promise.all([
    safeQuery('compliance_settings', 'SELECT * FROM public.compliance_settings WHERE id = $1', ['default']),
    safeQuery('delegations', 'SELECT * FROM public.delegations ORDER BY created_at DESC'),
    safeQuery('ethical_walls', 'SELECT * FROM public.ethical_walls ORDER BY created_at DESC'),
    safeQuery('ethical_wall_members', 'SELECT m.*, u.name AS user_name FROM public.ethical_wall_members m LEFT JOIN public.users u ON u.id = m.user_id'),
    safeQuery('break_glass_requests', 'SELECT * FROM public.break_glass_requests ORDER BY created_at DESC'),
    safeQuery('access_recertifications', 'SELECT * FROM public.access_recertifications ORDER BY id ASC'),
    p.query('SELECT * FROM public.requests ORDER BY created_at DESC'),
    safeQuery('audit_events', 'SELECT * FROM public.audit_events ORDER BY sequence ASC'),
    p.query('SELECT * FROM public.users ORDER BY created_at ASC, id ASC'),
    safeQuery('parties', 'SELECT * FROM public.parties ORDER BY id ASC'),
    safeQuery('party_relationships', 'SELECT * FROM public.party_relationships ORDER BY is_historical ASC, version DESC, created_at ASC'),
    safeQuery('party_dedup_reviews', 'SELECT * FROM public.party_dedup_reviews ORDER BY created_at DESC'),
    safeQuery('three_e_sync_runs', 'SELECT * FROM public.three_e_sync_runs ORDER BY created_at DESC LIMIT 25'),
    safeQuery('form_configs', 'SELECT * FROM public.form_configs ORDER BY updated_at DESC'),
    safeQuery('workflow_configs', 'SELECT * FROM public.workflow_configs ORDER BY updated_at DESC'),
    safeQuery('request_conditions', 'SELECT * FROM public.request_conditions ORDER BY created_at DESC'),
    safeQuery('request_documents', 'SELECT * FROM public.request_documents ORDER BY uploaded_at DESC'),
    safeQuery('conflict_synonyms', 'SELECT * FROM public.conflict_synonyms ORDER BY id ASC'),
    safeQuery('conflict_waivers', 'SELECT * FROM public.conflict_waivers ORDER BY created_at DESC'),
  ]);

  const settingsRow = settingsRes.rows[0];
  const settings: ComplianceSettings | null = settingsRow
    ? {
        fourEyesReviewEnabled: Boolean(settingsRow.four_eyes_review_enabled),
        personalTaskClaimingEnabled: Boolean(settingsRow.personal_task_claiming_enabled),
        urgentOpeningHoursCap: Number(settingsRow.urgent_opening_hours_cap),
        strictMlroIsolation: Boolean(settingsRow.strict_mlro_isolation),
        showArabicFields: Boolean(settingsRow.show_arabic_fields),
        intakeRetentionYears:
          settingsRow.intake_retention_years !== null && settingsRow.intake_retention_years !== undefined
            ? Number(settingsRow.intake_retention_years)
            : 5,
        eddRetentionYears:
          settingsRow.edd_retention_years !== null && settingsRow.edd_retention_years !== undefined
            ? Number(settingsRow.edd_retention_years)
            : 7,
        auditRetentionYears:
          settingsRow.audit_retention_years !== null && settingsRow.audit_retention_years !== undefined
            ? Number(settingsRow.audit_retention_years)
            : 10,
        rejectedIntakeRetentionYears:
          settingsRow.rejected_intake_retention_years !== null && settingsRow.rejected_intake_retention_years !== undefined
            ? Number(settingsRow.rejected_intake_retention_years)
            : 5,
        allowSoftArchiveOnly:
          settingsRow.allow_soft_archive_only !== undefined
            ? Boolean(settingsRow.allow_soft_archive_only)
            : true,
        updatedBy: settingsRow.updated_by,
        updatedAt: new Date(settingsRow.updated_at).toISOString(),
      }
    : null;

  const delegations: DelegationRule[] = delegationsRes.rows.map((r) => ({
    id: r.id,
    fromUserId: r.from_user_id,
    fromUserName: r.from_user_name,
    toUserId: r.to_user_id,
    toUserName: r.to_user_name,
    scope: r.scope,
    reason: r.reason,
    startsAt: new Date(r.starts_at).toISOString(),
    expiresAt: new Date(r.expires_at).toISOString(),
    active: Boolean(r.active),
  }));

  const ethicalWalls: EthicalWall[] = wallsRes.rows.map((w) => {
    const members = wallMembersRes.rows.filter((m) => m.wall_id === w.id);
    return {
      id: w.id,
      requestId: w.request_id,
      matterNumber: w.matter_number ?? undefined,
      title: w.title,
      wallType: w.wall_type,
      reason: w.reason,
      status: w.status,
      memberUserIds: members.filter((m) => m.member_role === 'included').map((m) => m.user_id),
      excludedUserIds: members.filter((m) => m.member_role === 'excluded').map((m) => m.user_id),
      startDate: new Date(w.start_date).toISOString().slice(0, 10),
      endDate: w.end_date ? new Date(w.end_date).toISOString().slice(0, 10) : undefined,
      enforcementVerifiedAt: w.enforcement_verified_at
        ? new Date(w.enforcement_verified_at).toISOString()
        : undefined,
      acknowledgements: members
        .filter((m) => Boolean(m.acknowledged_at))
        .map((m) => ({
          userId: m.user_id,
          userName: m.user_name ?? m.user_id,
          acknowledgedAt: new Date(m.acknowledged_at).toISOString(),
          acknowledgementIp: m.acknowledgement_ip ?? undefined,
        })),
      imanageEnforced: Boolean(w.imanage_enforced),
      imanageVerificationReceipt: w.imanage_verification_receipt ?? undefined,
      approvedBy: w.approved_by,
    };
  });

  const breakGlassRequests: BreakGlassRequest[] = breakGlassRes.rows.map((b) => ({
    id: b.id,
    requesterId: b.requester_id,
    requesterName: b.requester_name,
    requesterRole: b.requester_role as Role,
    targetRequestId: b.target_request_id,
    targetReference: b.target_reference,
    reason: b.reason,
    durationMinutes: Number(b.duration_minutes),
    status: b.status,
    requiresGcForWall: Boolean(b.requires_gc_for_wall),
    gcApproved: Boolean(b.gc_approved),
    approverId: b.approver_id ?? undefined,
    approverName: b.approver_name ?? undefined,
    approverRole: (b.approver_role as Role) ?? undefined,
    approvedAt: b.approved_at ? new Date(b.approved_at).toISOString() : undefined,
    expiresAt: b.expires_at ? new Date(b.expires_at).toISOString() : undefined,
    highPriorityAlertSent: Boolean(b.high_priority_alert_sent),
    createdAt: new Date(b.created_at).toISOString(),
  }));

  const recertifications: AccessRecertificationRecord[] = recertRes.rows.map((r) => {
    const u = usersRes.rows.find((x) => x.id === r.user_id);
    return {
      id: r.id,
      quarter: r.quarter,
      userId: r.user_id,
      userName: r.user_name,
      userRole: r.user_role as Role,
      office: r.office,
      practice: r.practice,
      entraObjectId: r.entra_object_id,
      mfaVerified: u ? Boolean(u.mfa_verified) : Boolean(r.mfa_verified),
      status: r.status,
      reviewerId: r.reviewer_id ?? undefined,
      reviewerName: r.reviewer_name ?? undefined,
      notes: r.notes ?? undefined,
      reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : undefined,
    };
  });

  const userEmailById = new Map<string, string>();
  for (const u of usersRes.rows) {
    if (u.id && u.email) {
      userEmailById.set(String(u.id), String(u.email).trim().toLowerCase());
    }
  }

  const claimsByRequestId = new Map<string, { claimedByUserId?: string; claimedByName?: string; claimedAt?: string }>();
  const requests: IntakeRequest[] = [];
  for (const c of claimsRes.rows) {
    const claimed = c.claimed_by_user_id
      ? {
          claimedByUserId: c.claimed_by_user_id as string,
          claimedByName: c.claimed_by_name as string,
          claimedAt: c.claimed_at ? new Date(c.claimed_at).toISOString() : undefined,
        }
      : null;
    if (claimed) {
      claimsByRequestId.set(c.id, claimed);
    }
    if (c.payload_jsonb && typeof c.payload_jsonb === 'object' && c.payload_jsonb.id) {
      const hydratedReq = c.payload_jsonb as IntakeRequest;
      if (c.requester_id && hydratedReq.requesterId !== c.requester_id) {
        hydratedReq.requesterId = String(c.requester_id);
      }
      if (!hydratedReq.requesterEmail) {
        const resolvedEmail = userEmailById.get(hydratedReq.requesterId);
        if (resolvedEmail) hydratedReq.requesterEmail = resolvedEmail;
      }
      if (claimed) {
        hydratedReq.claimedByUserId = claimed.claimedByUserId;
        hydratedReq.claimedByName = claimed.claimedByName;
        hydratedReq.claimedAt = claimed.claimedAt;
      }
      if (c.submitted_at) hydratedReq.submittedAt = new Date(c.submitted_at).toISOString();
      if (c.urgency_reason) hydratedReq.urgencyReason = String(c.urgency_reason);
      if (c.is_archived !== undefined) hydratedReq.isArchived = Boolean(c.is_archived);
      if (c.archived_at) hydratedReq.archivedAt = new Date(c.archived_at).toISOString();
      if (c.archived_by) hydratedReq.archivedBy = String(c.archived_by);
      if (c.archive_reason) hydratedReq.archiveReason = String(c.archive_reason);
      if (c.retention_until) hydratedReq.retentionUntil = new Date(c.retention_until).toISOString();
      if (c.retention_years !== undefined && c.retention_years !== null) {
        hydratedReq.retentionYears = Number(c.retention_years);
      }
      if (c.category_id) hydratedReq.categoryId = String(c.category_id);
      if (c.category_version_id) hydratedReq.categoryVersionId = String(c.category_version_id);
      if (c.dynamic_values && typeof c.dynamic_values === 'object' && !Array.isArray(c.dynamic_values)) {
        hydratedReq.dynamicValues = c.dynamic_values as Record<string, unknown>;
      }
      if (Array.isArray(c.evaluated_rules_log)) {
        hydratedReq.evaluatedRulesLog = c.evaluated_rules_log as IntakeRequest['evaluatedRulesLog'];
      }
      requests.push(hydratedReq);
    }
  }

  const auditLog: AuditEvent[] = auditRes.rows.map((a) => ({
    id: a.id,
    sequence: Number(a.sequence),
    timestampUtc: new Date(a.created_at_utc).toISOString(),
    actorId: a.actor_id,
    actorName: a.actor_name,
    actorRole: a.actor_role as Role,
    delegateId: a.delegate_id ?? undefined,
    delegateName: a.delegate_name ?? undefined,
    delegateFor: a.delegate_name ?? undefined,
    delegateForUserId: a.delegate_for_user_id ?? undefined,
    ipAddress: a.ip_address,
    device: a.device_info,
    action: a.action,
    objectType: a.object_type,
    objectId: a.object_id,
    beforeValue: a.before_json ? (a.before_json.summary ?? JSON.stringify(a.before_json)) : undefined,
    afterValue: a.after_json ? (a.after_json.summary ?? JSON.stringify(a.after_json)) : undefined,
    reason: a.reason ?? undefined,
    correlationId: a.correlation_id,
    restrictedStore: Boolean(a.restricted_store),
    prevHash: a.prev_hash,
    hash: a.event_hash,
  }));

  const resolveDecryptedId = (encVal: unknown, legacyVal: unknown, fallback?: string): string | undefined => {
    const enc = encVal ? String(encVal) : null;
    if (enc) {
      const dec = decryptFieldValue(enc);
      if (dec) return dec;
    }
    const leg = legacyVal ? String(legacyVal) : null;
    if (leg) {
      if (isEncryptedText(leg)) {
        const dec = decryptFieldValue(leg);
        if (dec) return dec;
      } else if (!leg.startsWith('****')) {
        return leg;
      }
    }
    return fallback;
  };

  const parties: PartyRecord[] = partiesRes.rows.map((row) => {
    const payload = (row.payload_jsonb ?? {}) as Partial<PartyRecord>;
    const emiratesId = resolveDecryptedId(row.emirates_id_enc, row.emirates_id, payload.identifiers?.emiratesId);
    const passportNumber = resolveDecryptedId(row.passport_number_enc, row.passport_number, payload.identifiers?.passportNumber);
    const tradeLicense = resolveDecryptedId(row.trade_license_enc, row.trade_license, payload.identifiers?.tradeLicense);
    return {
      ...payload,
      id: row.id,
      threeEPartyId: row.three_e_party_id ?? payload.threeEPartyId,
      nameEn: row.name_en,
      nameAr: row.name_ar ?? payload.nameAr,
      aliases: row.aliases ?? payload.aliases ?? [],
      formerNames: row.former_names ?? payload.formerNames ?? [],
      tradingNames: row.trading_names ?? payload.tradingNames ?? [],
      transliterationVariants: row.transliteration_variants ?? payload.transliterationVariants ?? [],
      partyType: (row.party_type ?? payload.partyType ?? 'company') as PartyRecord['partyType'],
      clientType: (row.client_type ?? payload.clientType ?? 'private_company') as PartyRecord['clientType'],
      identifiers: {
        ...(payload.identifiers ?? {}),
        emiratesId,
        passportNumber,
        tradeLicense,
        lei: row.lei ?? payload.identifiers?.lei,
        duns: row.duns ?? payload.identifiers?.duns,
        issuingJurisdiction: row.issuing_jurisdiction ?? payload.identifiers?.issuingJurisdiction,
        tradeLicenseOrPassport:
          tradeLicense ?? passportNumber ?? payload.identifiers?.tradeLicenseOrPassport,
        emiratesIdOrNationalId: emiratesId ?? payload.identifiers?.emiratesIdOrNationalId,
      },
      country: row.country,
      nationalityOrIncorporation: row.nationality_or_incorporation ?? payload.nationalityOrIncorporation ?? row.country,
      industry: row.industry ?? payload.industry ?? 'Unspecified',
      industryRisk: payload.industryRisk ?? 'standard',
      countryRisk: payload.countryRisk ?? 'standard',
      ownersAndDirectors: payload.ownersAndDirectors ?? [],
      ownershipComplexity: payload.ownershipComplexity ?? 'simple',
      isMerged: Boolean(row.is_merged),
      mergedIntoPartyId: row.merged_into_party_id ?? undefined,
      lastUpdatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
      lastUpdatedBy: row.last_updated_by ?? payload.lastUpdatedBy ?? 'System',
      source: row.source ?? payload.source ?? 'Intake Form',
      nbiArchiveCode: row.nbi_archive_code ?? payload.nbiArchiveCode ?? undefined,
      sharePointFolderPath: row.sharepoint_folder_path ?? payload.sharePointFolderPath ?? undefined,
      sharePointItemId: row.sharepoint_item_id ?? payload.sharePointItemId ?? undefined,
      sharePointFolderUrl: payload.sharePointFolderUrl ?? undefined,
      registeredAddress: row.registered_address ?? payload.registeredAddress ?? undefined,
      email: row.email ?? payload.email ?? undefined,
      phone: row.phone ?? payload.phone ?? undefined,
      billingAddress: row.billing_address ?? payload.billingAddress ?? undefined,
      billingContact: row.billing_contact ?? payload.billingContact ?? undefined,
      groupParentName: row.group_parent_name ?? payload.groupParentName ?? undefined,
      groupParentPartyId: row.group_parent_party_id ?? payload.groupParentPartyId ?? undefined,
      referralSource: row.referral_source ?? payload.referralSource ?? undefined,
    };
  });

  const partyRelationships: PartyRelationship[] = partyRelRes.rows.map((r) => ({
    id: r.id,
    subjectPartyId: r.subject_party_id,
    relatedPartyId: r.related_party_id ?? undefined,
    relatedNameEn: r.related_name_en,
    relatedNameAr: r.related_name_ar ?? undefined,
    relationshipRole: r.relationship_role,
    ownershipPct: r.ownership_pct !== null && r.ownership_pct !== undefined ? Number(r.ownership_pct) : undefined,
    isUboAbove25Threshold: Boolean(r.is_ubo_25),
    isSeniorOfficialFallback: Boolean(r.is_senior_official_fallback),
    nationalityOrJurisdiction: r.nationality_or_jurisdiction,
    effectiveFrom: new Date(r.effective_from).toISOString().slice(0, 10),
    effectiveTo: r.effective_to ? new Date(r.effective_to).toISOString().slice(0, 10) : undefined,
    version: Number(r.version),
    isHistorical: Boolean(r.is_historical),
    verificationStatus: r.verification_status,
    verificationSource: r.verification_source,
    reviewerId: r.reviewer_id ?? undefined,
    reviewerName: r.reviewer_name ?? undefined,
    reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : undefined,
    pepStatus: r.pep_status,
    requestId: r.request_id ?? undefined,
    partyType: r.party_type ?? undefined,
    controlBasis: r.control_basis ?? undefined,
    isActive: r.is_active !== undefined ? Boolean(r.is_active) : !Boolean(r.is_historical),
    supersededAt: r.superseded_at ? new Date(r.superseded_at).toISOString() : undefined,
  }));

  const dedupReviews: DuplicatePartyCandidate[] = dedupRes.rows.map((d) => ({
    id: d.id,
    partyAId: d.party_a_id,
    partyBId: d.party_b_id,
    matchScore: Number(d.match_score),
    matchReasons: d.match_reasons ?? [],
    status: d.status,
    reviewedBy: d.reviewed_by ?? undefined,
    reviewedAt: d.reviewed_at ? new Date(d.reviewed_at).toISOString() : undefined,
    notes: d.notes ?? undefined,
  }));

  const threeESyncRuns: ThreeESyncRunRecord[] = syncRunsRes.rows.map((s) => ({
    id: s.id,
    correlationId: s.correlation_id,
    idempotencyKey: s.idempotency_key,
    resourceScope: s.resource_scope,
    status: s.status,
    recordsSynced: Number(s.records_synced),
    createdBy: s.created_by,
    createdAt: new Date(s.created_at).toISOString(),
  }));

  const formConfigs: FormConfigVersion[] = formConfigsRes.rows.map((fc) => ({
    id: fc.id,
    version: fc.version,
    name: fc.name,
    status: fc.status,
    description: fc.description,
    sections: fc.sections_jsonb ?? [],
    createdBy: fc.created_by,
    updatedAt: new Date(fc.updated_at).toISOString(),
  }));

  const workflowConfigs: WorkflowConfigVersion[] = workflowConfigsRes.rows.map((wc) => ({
    id: wc.id,
    version: wc.version,
    status: wc.status,
    recheckAgeLimitDays: Number(wc.recheck_age_limit_days),
    autoSuspendUrgentOpening: Boolean(wc.auto_suspend_urgent_opening),
    gateSlas: wc.gate_slas_jsonb ?? [],
    updatedBy: wc.updated_by,
    updatedAt: new Date(wc.updated_at).toISOString(),
  }));

  const conditionsByRequestId = new Map<string, StructuredCondition[]>();
  for (const c of conditionsRes.rows) {
    const arr = conditionsByRequestId.get(c.request_id) ?? [];
    arr.push({
      id: c.id,
      title: c.title,
      ownerId: c.owner_id,
      ownerName: c.owner_name,
      dueDate: new Date(c.due_date).toISOString().slice(0, 10),
      evidenceRequired: c.evidence_required,
      missedConsequence: c.missed_consequence,
      status: c.status,
      evidenceNote: c.evidence_note ?? undefined,
      satisfiedBy: c.satisfied_by ?? undefined,
      satisfiedAt: c.satisfied_at ? new Date(c.satisfied_at).toISOString() : undefined,
      createdAt: new Date(c.created_at).toISOString(),
    });
    conditionsByRequestId.set(c.request_id, arr);
  }

  const documentsByRequestId = new Map<string, RequestBriefDocument[]>();
  for (const d of documentsRes.rows) {
    if (!d.request_id) continue;
    const arr = documentsByRequestId.get(d.request_id) ?? [];
    arr.push({
      id: d.id,
      fileName: d.file_name,
      fileType: d.file_type,
      uploadedBy: d.uploaded_by,
      uploadedAt: new Date(d.uploaded_at).toISOString(),
      rawExcerpt: d.raw_excerpt,
      parsedSuggestions: d.parsed_suggestions_jsonb ?? [],
    });
    documentsByRequestId.set(d.request_id, arr);
  }

  const synonyms: SynonymEntry[] = synonymsRes.rows.map((s) => ({
    id: s.id,
    version: Number(s.version ?? 1),
    term: s.term,
    variants: Array.isArray(s.variants_jsonb) ? s.variants_jsonb : [],
    category: s.category,
    approvedBy: s.approved_by,
    active: Boolean(s.active),
    updatedAt: s.updated_at ? new Date(s.updated_at).toISOString() : undefined,
  }));

  const waiversByRequestId = new Map<string, WaiverOrCondition[]>();
  for (const w of waiversRes.rows) {
    const arr = waiversByRequestId.get(w.request_id) ?? [];
    arr.push({
      id: w.id,
      kind: w.kind,
      title: w.title,
      consentingParty: w.consenting_party ?? undefined,
      wording: w.approved_wording ?? undefined,
      scope: w.scope,
      issueDate: w.issue_date ? new Date(w.issue_date).toISOString().slice(0, 10) : undefined,
      ownerId: w.owner_id,
      ownerName: w.owner_name,
      dueDate: new Date(w.due_date).toISOString().slice(0, 10),
      expiryDate: w.expiry_date ? new Date(w.expiry_date).toISOString().slice(0, 10) : undefined,
      signedCopyRef: w.signed_file_name ?? undefined,
      signedFileName: w.signed_file_name ?? undefined,
      signedStoragePath: w.signed_storage_path ?? undefined,
      signedUploadedBy: w.signed_uploaded_by ?? undefined,
      signedUploadedAt: w.signed_uploaded_at ? new Date(w.signed_uploaded_at).toISOString() : undefined,
      status: w.status,
      consequenceIfMissed: w.consequence_if_missed,
    });
    waiversByRequestId.set(w.request_id, arr);
  }

  const users: UserPersona[] = usersRes.rows.map((u) => {
    const primaryRole = u.role as Role;
    const roles = normalizeUserRoles(primaryRole, Array.isArray(u.roles) ? u.roles : []);
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: primaryRole,
      roles,
      roleLabel: u.role_label,
      office: u.office,
      practice: u.practice,
      department: u.department,
      managerId: u.manager_id ?? undefined,
      entraObjectId: u.entra_object_id,
      jobTitle: u.job_title ?? undefined,
      roleManuallyOverridden: Boolean(u.role_manually_overridden),
      mfaVerified: Boolean(u.mfa_verified),
      active: Boolean(u.active),
    };
  });

  return {
    users,
    settings,
    delegations,
    ethicalWalls,
    breakGlassRequests,
    recertifications,
    claimsByRequestId,
    requests,
    auditLog,
    parties,
    partyRelationships,
    dedupReviews,
    threeESyncRuns,
    formConfigs,
    workflowConfigs,
    conditionsByRequestId,
    documentsByRequestId,
    synonyms,
    waiversByRequestId,
  };
}

export async function insertAuditEventDb(params: {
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
  delegateForUserId?: string;
  ipAddress?: string;
  deviceInfo?: string;
}): Promise<AuditEvent | null> {
  if (!dbConnected) return null;
  const p = getDbPool();
  if (!p) return null;

  const id = `aud-${crypto.randomUUID().slice(0, 12)}`;
  const correlationId = params.correlationId ?? `corr-${crypto.randomUUID().slice(0, 8)}`;

  try {
    const res = await withRlsContext(params.actor, async (client) => {
      return client.query(
        `INSERT INTO public.audit_events
         (id, actor_id, actor_name, actor_role, delegate_id, delegate_name, delegate_for_user_id, action, object_type, object_id, before_json, after_json, reason, ip_address, device_info, correlation_id, restricted_store)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          id,
          params.actor.id,
          params.actor.name,
          params.actor.role,
          params.delegateId ?? null,
          params.delegateName ?? null,
          params.delegateForUserId ?? null,
          params.action,
          params.objectType,
          params.objectId,
          params.beforeValue ? JSON.stringify({ summary: params.beforeValue }) : null,
          params.afterValue ? JSON.stringify({ summary: params.afterValue }) : null,
          params.reason ?? null,
          params.ipAddress ?? '10.24.18.42',
          params.deviceInfo ?? 'Entra-Managed Workstation',
          correlationId,
          Boolean(params.restrictedStore),
        ]
      );
    });
    const a = res.rows[0];
    if (!a) return null;
    return {
      id: a.id,
      sequence: Number(a.sequence),
      timestampUtc: new Date(a.created_at_utc).toISOString(),
      actorId: a.actor_id,
      actorName: a.actor_name,
      actorRole: a.actor_role as Role,
      delegateId: a.delegate_id ?? undefined,
      delegateName: a.delegate_name ?? undefined,
      delegateFor: a.delegate_name ?? undefined,
      delegateForUserId: a.delegate_for_user_id ?? undefined,
      ipAddress: a.ip_address,
      device: a.device_info,
      action: a.action,
      objectType: a.object_type,
      objectId: a.object_id,
      beforeValue: params.beforeValue,
      afterValue: params.afterValue,
      reason: a.reason ?? undefined,
      correlationId: a.correlation_id,
      restrictedStore: Boolean(a.restricted_store),
      prevHash: a.prev_hash,
      hash: a.event_hash,
    };
  } catch (err) {
    console.error('insertAuditEventDb error:', (err as Error).message);
    return null;
  }
}

export async function verifyAuditChainDb(actor: UserPersona) {
  if (!dbConnected) return null;
  try {
    return await withRlsContext(actor, async (client) => {
      const r = await client.query<{
        valid: boolean;
        checked_count: string;
        broken_at_sequence: string | null;
      }>('SELECT * FROM public.fn_verify_audit_chain()');
      const row = r.rows[0];
      return {
        valid: Boolean(row?.valid),
        checkedCount: Number(row?.checked_count ?? 0),
        brokenAtSequence: row?.broken_at_sequence ? Number(row.broken_at_sequence) : undefined,
        source: 'postgresql' as const,
      };
    });
  } catch (err) {
    console.error('verifyAuditChainDb error:', (err as Error).message);
    return null;
  }
}

export async function saveComplianceSettingsDb(actor: UserPersona, settings: ComplianceSettings) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `UPDATE public.compliance_settings
       SET four_eyes_review_enabled = $1,
           personal_task_claiming_enabled = $2,
           urgent_opening_hours_cap = $3,
           strict_mlro_isolation = $4,
           show_arabic_fields = $5,
           updated_by = $6,
           updated_at = $7
       WHERE id = 'default'`,
      [
        settings.fourEyesReviewEnabled,
        settings.personalTaskClaimingEnabled,
        settings.urgentOpeningHoursCap,
        settings.strictMlroIsolation,
        Boolean(settings.showArabicFields),
        settings.updatedBy,
        settings.updatedAt,
      ]
    );
    await client.query('SAVEPOINT sp_ret_settings');
    try {
      await client.query(
        `UPDATE public.compliance_settings
         SET intake_retention_years = COALESCE($1, intake_retention_years),
             edd_retention_years = COALESCE($2, edd_retention_years),
             audit_retention_years = COALESCE($3, audit_retention_years),
             rejected_intake_retention_years = COALESCE($4, rejected_intake_retention_years),
             allow_soft_archive_only = COALESCE($5, allow_soft_archive_only)
         WHERE id = 'default'`,
        [
          settings.intakeRetentionYears ?? null,
          settings.eddRetentionYears ?? null,
          settings.auditRetentionYears ?? null,
          settings.rejectedIntakeRetentionYears ?? null,
          settings.allowSoftArchiveOnly ?? null,
        ]
      );
      await client.query('RELEASE SAVEPOINT sp_ret_settings');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_ret_settings');
    }
  });
}

export async function saveDelegationDb(actor: UserPersona, d: DelegationRule) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.delegations (id, from_user_id, from_user_name, to_user_id, to_user_name, scope, reason, starts_at, expires_at, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [d.id, d.fromUserId, d.fromUserName, d.toUserId, d.toUserName, d.scope, d.reason, d.startsAt, d.expiresAt, d.active]
    );
  });
}

export async function saveBreakGlassDb(actor: UserPersona, bg: BreakGlassRequest, isInsert: boolean) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    if (isInsert) {
      await client.query(
        `INSERT INTO public.break_glass_requests (id, requester_id, requester_name, requester_role, target_request_id, target_reference, reason, duration_minutes, status, requires_gc_for_wall, gc_approved, high_priority_alert_sent, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          bg.id,
          bg.requesterId,
          bg.requesterName,
          bg.requesterRole,
          bg.targetRequestId,
          bg.targetReference,
          bg.reason,
          bg.durationMinutes,
          bg.status,
          bg.requiresGcForWall,
          bg.gcApproved,
          bg.highPriorityAlertSent,
          bg.createdAt,
        ]
      );
    } else {
      await client.query(
        `UPDATE public.break_glass_requests
         SET status = $1,
             gc_approved = $2,
             approver_id = $3,
             approver_name = $4,
             approver_role = $5,
             approved_at = $6,
             expires_at = $7
         WHERE id = $8`,
        [
          bg.status,
          bg.gcApproved,
          bg.approverId ?? null,
          bg.approverName ?? null,
          bg.approverRole ?? null,
          bg.approvedAt ?? null,
          bg.expiresAt ?? null,
          bg.id,
        ]
      );
    }
  });
}

export async function saveEthicalWallDb(actor: UserPersona, w: EthicalWall) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.ethical_walls (id, request_id, matter_number, title, wall_type, reason, start_date, end_date, status, enforcement_verified_at, imanage_enforced, imanage_verification_receipt, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        w.id,
        w.requestId,
        w.matterNumber ?? null,
        w.title,
        w.wallType,
        w.reason,
        w.startDate,
        w.endDate ?? null,
        w.status,
        w.enforcementVerifiedAt ?? null,
        w.imanageEnforced,
        w.imanageVerificationReceipt ?? null,
        w.approvedBy,
      ]
    );
    for (const uid of w.excludedUserIds) {
      await client.query(
        `INSERT INTO public.ethical_wall_members (id, wall_id, user_id, member_role)
         VALUES ($1,$2,$3,'excluded') ON CONFLICT (wall_id, user_id, member_role) DO NOTHING`,
        [`wm-${w.id}-ex-${uid}`, w.id, uid]
      );
    }
    for (const uid of w.memberUserIds) {
      await client.query(
        `INSERT INTO public.ethical_wall_members (id, wall_id, user_id, member_role)
         VALUES ($1,$2,$3,'included') ON CONFLICT (wall_id, user_id, member_role) DO NOTHING`,
        [`wm-${w.id}-in-${uid}`, w.id, uid]
      );
    }
  });
}

export async function acknowledgeWallDb(actor: UserPersona, wallId: string, ip: string) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    const res = await client.query(
      `UPDATE public.ethical_wall_members
       SET acknowledged_at = timezone('utc', now()), acknowledgement_ip = $1
       WHERE wall_id = $2 AND user_id = $3`,
      [ip, wallId, actor.id]
    );
    if ((res.rowCount ?? 0) === 0) {
      await client.query(
        `INSERT INTO public.ethical_wall_members (id, wall_id, user_id, member_role, acknowledged_at, acknowledgement_ip)
         VALUES ($1,$2,$3,'included',timezone('utc', now()),$4)
         ON CONFLICT (wall_id, user_id, member_role) DO UPDATE SET acknowledged_at = EXCLUDED.acknowledged_at, acknowledgement_ip = EXCLUDED.acknowledgement_ip`,
        [`wm-${wallId}-in-${actor.id}`, wallId, actor.id, ip]
      );
    }
  });
}

export async function updateRequestClaimDb(
  actor: UserPersona,
  requestId: string,
  claimedByUserId: string | null,
  claimedByName: string | null,
  claimedAt: string | null
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `UPDATE public.requests
       SET claimed_by_user_id = $1, claimed_by_name = $2, claimed_at = $3, updated_at = timezone('utc', now())
       WHERE id = $4`,
      [claimedByUserId, claimedByName, claimedAt, requestId]
    );
  });
}

export async function saveRequestDb(actor: UserPersona, r: IntakeRequest) {
  if (!dbConnected) {
    console.warn(`[DB] saveRequestDb skipped (database not connected) for request ${r.id}; relying on local snapshot backup.`);
    return;
  }
  await withRlsContext(actor, async (client) => {
    const upd = await client.query(
      `UPDATE public.requests
       SET title = $2,
           state = $3,
           side_state = $4,
           claimed_by_user_id = $5,
           claimed_by_name = $6,
           claimed_at = $7,
           payload_jsonb = $8,
           updated_at = $9
       WHERE id = $1`,
      [
        r.id,
        r.title,
        r.state,
        r.sideState ?? null,
        r.claimedByUserId ?? null,
        r.claimedByName ?? null,
        r.claimedAt ?? null,
        JSON.stringify(r),
        r.updatedAt,
      ]
    );
    if ((upd.rowCount ?? 0) === 0) {
      await client.query(
        `INSERT INTO public.requests (id, reference_number, title, request_type, jurisdiction, office, practice, state, side_state, requester_id, responsible_partner_id, fee_earner_ids, confidentiality_level, claimed_by_user_id, claimed_by_name, claimed_at, payload_jsonb, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          r.id,
          r.referenceNumber,
          r.title,
          r.requestType,
          r.jurisdiction,
          r.office,
          r.practice,
          r.state,
          r.sideState ?? null,
          r.requesterId,
          r.responsiblePartnerId,
          r.feeEarnerIds,
          r.confidentialityLevel,
          r.claimedByUserId ?? null,
          r.claimedByName ?? null,
          r.claimedAt ?? null,
          JSON.stringify(r),
          r.createdAt,
          r.updatedAt,
        ]
      );
    }

    // Phase 1 dual-write: normalized request retention/archive fields + proposed_matters
    await client.query('SAVEPOINT sp_p1_req');
    try {
      await client.query(
        `UPDATE public.requests
         SET submitted_at = COALESCE($2, submitted_at),
             urgency_reason = COALESCE($3, urgency_reason),
             is_archived = COALESCE($4, is_archived),
             archived_at = COALESCE($5, archived_at),
             archived_by = COALESCE($6, archived_by),
             archive_reason = COALESCE($7, archive_reason),
             legal_hold = COALESCE($8, legal_hold),
             retention_years = COALESCE($9, retention_years),
             retention_until = COALESCE($10, retention_until)
         WHERE id = $1`,
        [
          r.id,
          r.submittedAt ?? (r.state !== 'Draft' ? r.createdAt : null),
          r.urgencyReason ?? r.urgentOpeningReason ?? null,
          Boolean(r.isArchived),
          r.archivedAt ?? null,
          r.archivedBy ?? null,
          r.archiveReason ?? null,
          Boolean(r.legalHold),
          r.retentionYears ?? 5,
          r.retentionUntil ?? null,
        ]
      );
      await client.query(
        `INSERT INTO public.proposed_matters (
           request_id, description, practice_area, service_type, jurisdiction,
           estimated_value, currency, fee_arrangement, updated_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, timezone('utc', now()))
         ON CONFLICT (request_id) DO UPDATE SET
           description = COALESCE(EXCLUDED.description, public.proposed_matters.description),
           practice_area = EXCLUDED.practice_area,
           service_type = EXCLUDED.service_type,
           jurisdiction = EXCLUDED.jurisdiction,
           estimated_value = EXCLUDED.estimated_value,
           currency = EXCLUDED.currency,
           fee_arrangement = COALESCE(EXCLUDED.fee_arrangement, public.proposed_matters.fee_arrangement),
           updated_at = timezone('utc', now())`,
        [
          r.id,
          r.scopeSummary ?? r.title,
          r.practice,
          r.requestType,
          r.jurisdiction,
          Number.isFinite(r.estimatedFeeAed) ? r.estimatedFeeAed : null,
          r.engagement?.billingCurrency ?? 'AED',
          r.engagement?.feeArrangement ?? null,
        ]
      );
      await client.query('RELEASE SAVEPOINT sp_p1_req');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_p1_req');
    }

    // Phase C dual-write: Control Plane pinned category/version, dynamic_values, evaluated_rules_log
    await client.query('SAVEPOINT sp_p3_cp_req');
    try {
      await client.query(
        `UPDATE public.requests
         SET category_id = COALESCE($2, category_id),
             category_version_id = COALESCE($3, category_version_id),
             dynamic_values = COALESCE($4::jsonb, dynamic_values),
             evaluated_rules_log = COALESCE($5::jsonb, evaluated_rules_log)
         WHERE id = $1`,
        [
          r.id,
          r.categoryId ?? null,
          r.categoryVersionId ?? null,
          r.dynamicValues ? JSON.stringify(r.dynamicValues) : null,
          r.evaluatedRulesLog ? JSON.stringify(r.evaluatedRulesLog) : null,
        ]
      );
      await client.query('RELEASE SAVEPOINT sp_p3_cp_req');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_p3_cp_req');
    }
  });
}

/**
 * Generates collision-free request ID, reference number, and party sequence base
 * across both in-memory state and Postgres (including rows hidden by RLS from a requester).
 */
export async function allocateNextRequestIdentifiers(
  existingRequests: Array<{ id: string; referenceNumber: string }>,
  existingParties: Array<{ id: string }>
): Promise<{ requestId: string; referenceNumber: string; nextPartyNum: number }> {
  let maxReqNum = 0;
  let maxRefNum = 103;
  let maxPartyNum = 0;

  for (const r of existingRequests) {
    const reqMatch = r.id.match(/^req-(\d+)$/);
    if (reqMatch) maxReqNum = Math.max(maxReqNum, Number(reqMatch[1]));
    const refMatch = r.referenceNumber.match(/^NBI-\d{4}-(\d+)$/);
    if (refMatch) maxRefNum = Math.max(maxRefNum, Number(refMatch[1]));
  }
  for (const pt of existingParties) {
    const ptMatch = pt.id.match(/^pty-(\d+)$/);
    if (ptMatch) maxPartyNum = Math.max(maxPartyNum, Number(ptMatch[1]));
  }

  const p = getDbPool();
  if (dbConnected && p) {
    const [reqMaxRes, partyMaxRes] = await Promise.all([
      p.query<{ max_req: string | null; max_ref: string | null }>(
        `SELECT
           MAX(CASE WHEN id ~ '^req-[0-9]+$' THEN substring(id from '^req-([0-9]+)$')::int END)::text AS max_req,
           MAX(CASE WHEN reference_number ~ '^NBI-[0-9]{4}-[0-9]+$' THEN substring(reference_number from '^NBI-[0-9]{4}-([0-9]+)$')::int END)::text AS max_ref
         FROM public.requests`
      ),
      p.query<{ max_pty: string | null }>(
        `SELECT MAX(CASE WHEN id ~ '^pty-[0-9]+$' THEN substring(id from '^pty-([0-9]+)$')::int END)::text AS max_pty
         FROM public.parties`
      ),
    ]);
    if (reqMaxRes.rows[0]?.max_req) maxReqNum = Math.max(maxReqNum, Number(reqMaxRes.rows[0].max_req));
    if (reqMaxRes.rows[0]?.max_ref) maxRefNum = Math.max(maxRefNum, Number(reqMaxRes.rows[0].max_ref));
    if (partyMaxRes.rows[0]?.max_pty) maxPartyNum = Math.max(maxPartyNum, Number(partyMaxRes.rows[0].max_pty));
  }

  const year = new Date().getUTCFullYear();
  return {
    requestId: `req-${String(maxReqNum + 1).padStart(3, '0')}`,
    referenceNumber: `NBI-${year}-${String(maxRefNum + 1).padStart(4, '0')}`,
    nextPartyNum: maxPartyNum + 1,
  };
}

export async function updateRecertificationDb(
  actor: UserPersona,
  rec: AccessRecertificationRecord
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `UPDATE public.access_recertifications
       SET status = $1, reviewer_id = $2, reviewer_name = $3, notes = $4, reviewed_at = $5
       WHERE id = $6`,
      [
        rec.status,
        rec.reviewerId ?? null,
        rec.reviewerName ?? null,
        rec.notes ?? null,
        rec.reviewedAt ?? null,
        rec.id,
      ]
    );
  });
}

export async function runRlsSelfTestDb(personas: UserPersona[]) {
  if (!dbConnected) {
    return { ok: false, error: 'Database not connected', checks: [] };
  }
  const rpWalled = personas.find((u) => u.id === 'usr-rp-01') ?? personas[0];
  const itAdmin = personas.find((u) => u.role === 'it_admin') ?? personas[0];
  const auditor = personas.find((u) => u.role === 'read_only_auditor') ?? personas[0];
  const mlro = personas.find((u) => u.role === 'compliance_mlro') ?? personas[0];

  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
  try {
    const rpReqRes = await withRlsContext(rpWalled, (c) =>
      c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.requests WHERE id = 'req-005'`)
    );
    const rpSeesWalled = Number(rpReqRes.rows[0]?.cnt ?? 0);
    checks.push({
      name: 'Exclusionary Ethical Wall blocks Partner (req-005)',
      passed: rpSeesWalled === 0,
      detail: `PostgreSQL returned ${rpSeesWalled} row(s) for walled partner`,
    });

    const itReqRes = await withRlsContext(itAdmin, (c) =>
      c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.requests WHERE id = 'req-005'`)
    );
    const itSeesWalled = Number(itReqRes.rows[0]?.cnt ?? 0);
    checks.push({
      name: 'Exclusionary Ethical Wall overrides IT Admin (req-005)',
      passed: itSeesWalled === 0,
      detail: `PostgreSQL returned ${itSeesWalled} row(s) for it_admin`,
    });

    const audMlroRes = await withRlsContext(auditor, (c) =>
      c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.mlro_restricted_cases`)
    );
    const audSeesMlro = Number(audMlroRes.rows[0]?.cnt ?? 0);
    checks.push({
      name: 'MLRO Restricted Store blocks Read-Only Auditor',
      passed: audSeesMlro === 0,
      detail: `PostgreSQL returned ${audSeesMlro} restricted row(s) for auditor`,
    });

    const mlroRes = await withRlsContext(mlro, (c) =>
      c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.mlro_restricted_cases`)
    );
    const mlroSees = Number(mlroRes.rows[0]?.cnt ?? 0);
    checks.push({
      name: 'MLRO Restricted Store permits Compliance Officer / MLRO',
      passed: mlroSees >= 1,
      detail: `PostgreSQL returned ${mlroSees} restricted row(s) for compliance_mlro`,
    });

    // Verify audit_events UPDATE triggers permission error under authenticated role
    let immutableBlocked = false;
    let immutableMsg = '';
    try {
      await withRlsContext(itAdmin, (c) =>
        c.query(`UPDATE public.audit_events SET action = 'TAMPER_ATTEMPT' WHERE sequence = 1`)
      );
    } catch (err) {
      immutableBlocked = true;
      immutableMsg = (err as Error).message;
    }
    checks.push({
      name: 'Append-Only Audit Immutability (UPDATE blocked)',
      passed: immutableBlocked,
      detail: immutableBlocked ? `Blocked: ${immutableMsg}` : 'WARNING: UPDATE succeeded',
    });

    return {
      ok: checks.every((c) => c.passed),
      error: null,
      checks,
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message, checks };
  }
}

export async function upsertPartyDb(actor: UserPersona, pt: PartyRecord) {
  if (!dbConnected) return;
  const rawEid = pt.identifiers.emiratesId ?? pt.identifiers.emiratesIdOrNationalId ?? null;
  const rawPass = pt.identifiers.passportNumber ?? null;
  const rawTl = pt.identifiers.tradeLicense ?? pt.identifiers.tradeLicenseOrPassport ?? null;
  const eidEnv = buildEncryptedIdEnvelope(rawEid);
  const passEnv = buildEncryptedIdEnvelope(rawPass);
  const tlEnv = buildEncryptedIdEnvelope(rawTl);

  // Store masked values in legacy columns when encryption is active so plaintext IDs don't leak
  const legEid = eidEnv.enc && isEncryptedText(eidEnv.enc) ? eidEnv.masked : rawEid;
  const legPass = passEnv.enc && isEncryptedText(passEnv.enc) ? passEnv.masked : rawPass;
  const legTl = tlEnv.enc && isEncryptedText(tlEnv.enc) ? tlEnv.masked : rawTl;

  // Redact plaintext IDs from payload_jsonb when encryption is active
  const payloadCopy: PartyRecord =
    (eidEnv.enc && isEncryptedText(eidEnv.enc)) ||
    (passEnv.enc && isEncryptedText(passEnv.enc)) ||
    (tlEnv.enc && isEncryptedText(tlEnv.enc))
      ? {
          ...pt,
          identifiers: {
            ...pt.identifiers,
            emiratesId: legEid ?? undefined,
            emiratesIdOrNationalId: legEid ?? undefined,
            passportNumber: legPass ?? undefined,
            tradeLicense: legTl ?? undefined,
            tradeLicenseOrPassport: legTl ?? legPass ?? undefined,
          },
        }
      : pt;

  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.parties (
         id, three_e_party_id, name_en, name_ar, party_type, client_type, country,
         nationality_or_incorporation, industry, trading_names, former_names, aliases,
         transliteration_variants, emirates_id, passport_number, trade_license, lei, duns,
         issuing_jurisdiction, is_merged, merged_into_party_id, source, last_updated_by, payload_jsonb, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
       ON CONFLICT (id) DO UPDATE SET
         three_e_party_id = EXCLUDED.three_e_party_id,
         name_en = EXCLUDED.name_en,
         name_ar = EXCLUDED.name_ar,
         party_type = EXCLUDED.party_type,
         client_type = EXCLUDED.client_type,
         country = EXCLUDED.country,
         nationality_or_incorporation = EXCLUDED.nationality_or_incorporation,
         industry = EXCLUDED.industry,
         trading_names = EXCLUDED.trading_names,
         former_names = EXCLUDED.former_names,
         aliases = EXCLUDED.aliases,
         transliteration_variants = EXCLUDED.transliteration_variants,
         emirates_id = EXCLUDED.emirates_id,
         passport_number = EXCLUDED.passport_number,
         trade_license = EXCLUDED.trade_license,
         lei = EXCLUDED.lei,
         duns = EXCLUDED.duns,
         issuing_jurisdiction = EXCLUDED.issuing_jurisdiction,
         is_merged = EXCLUDED.is_merged,
         merged_into_party_id = EXCLUDED.merged_into_party_id,
         source = EXCLUDED.source,
         last_updated_by = EXCLUDED.last_updated_by,
         payload_jsonb = EXCLUDED.payload_jsonb,
         updated_at = EXCLUDED.updated_at`,
      [
        pt.id,
        pt.threeEPartyId ?? null,
        pt.nameEn,
        pt.nameAr ?? null,
        pt.partyType,
        pt.clientType ?? 'private_company',
        pt.country,
        pt.nationalityOrIncorporation ?? pt.country,
        pt.industry,
        pt.tradingNames ?? [],
        pt.formerNames ?? [],
        pt.aliases ?? [],
        pt.transliterationVariants ?? [],
        legEid,
        legPass,
        legTl,
        pt.identifiers.lei ?? null,
        pt.identifiers.duns ?? null,
        pt.identifiers.issuingJurisdiction ?? null,
        Boolean(pt.isMerged),
        pt.mergedIntoPartyId ?? null,
        pt.source,
        pt.lastUpdatedBy,
        JSON.stringify(payloadCopy),
        pt.lastUpdatedAt,
      ]
    );

    // Phase 1 dual-write: contact/billing/group/referral + encrypted ID columns
    await client.query('SAVEPOINT sp_p1_party');
    try {
      await client.query(
        `UPDATE public.parties
         SET registered_address = COALESCE($2, registered_address),
             email = COALESCE($3, email),
             phone = COALESCE($4, phone),
             billing_address = COALESCE($5, billing_address),
             billing_contact = COALESCE($6, billing_contact),
             group_parent_name = COALESCE($7, group_parent_name),
             group_parent_party_id = COALESCE($8, group_parent_party_id),
             referral_source = COALESCE($9, referral_source),
             emirates_id_enc = COALESCE($10, emirates_id_enc),
             emirates_id_last4 = COALESCE($11, emirates_id_last4),
             emirates_id_hash = COALESCE($12, emirates_id_hash),
             passport_number_enc = COALESCE($13, passport_number_enc),
             passport_number_last4 = COALESCE($14, passport_number_last4),
             passport_number_hash = COALESCE($15, passport_number_hash),
             trade_license_enc = COALESCE($16, trade_license_enc),
             trade_license_last4 = COALESCE($17, trade_license_last4),
             trade_license_hash = COALESCE($18, trade_license_hash)
         WHERE id = $1`,
        [
          pt.id,
          pt.registeredAddress ?? null,
          pt.email ?? null,
          pt.phone ?? null,
          pt.billingAddress ?? null,
          pt.billingContact ?? null,
          pt.groupParentName ?? null,
          pt.groupParentPartyId ?? null,
          pt.referralSource ?? null,
          eidEnv.enc,
          eidEnv.last4,
          eidEnv.hash,
          passEnv.enc,
          passEnv.last4,
          passEnv.hash,
          tlEnv.enc,
          tlEnv.last4,
          tlEnv.hash,
        ]
      );
      await client.query('RELEASE SAVEPOINT sp_p1_party');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_p1_party');
    }
  });
}

export async function insertPartyRelationshipDb(
  actor: UserPersona,
  rel: PartyRelationship,
  supersededRelationshipIds: string[] = []
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    for (const oldId of supersededRelationshipIds) {
      await client.query(
        `UPDATE public.party_relationships
         SET is_historical = TRUE, effective_to = COALESCE(effective_to, CURRENT_DATE)
         WHERE id = $1`,
        [oldId]
      );
    }
    await client.query(
      `INSERT INTO public.party_relationships (
         id, subject_party_id, related_party_id, related_name_en, related_name_ar,
         relationship_role, ownership_pct, is_ubo_25, is_senior_official_fallback,
         nationality_or_jurisdiction, effective_from, effective_to, version, is_historical,
         verification_status, verification_source, reviewer_id, reviewer_name, reviewed_at, pep_status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (id) DO UPDATE SET
         verification_status = EXCLUDED.verification_status,
         verification_source = EXCLUDED.verification_source,
         reviewer_id = EXCLUDED.reviewer_id,
         reviewer_name = EXCLUDED.reviewer_name,
         reviewed_at = EXCLUDED.reviewed_at,
         is_historical = EXCLUDED.is_historical,
         effective_to = EXCLUDED.effective_to`,
      [
        rel.id,
        rel.subjectPartyId,
        rel.relatedPartyId ?? null,
        rel.relatedNameEn,
        rel.relatedNameAr ?? null,
        rel.relationshipRole,
        rel.ownershipPct ?? null,
        rel.isUboAbove25Threshold,
        rel.isSeniorOfficialFallback,
        rel.nationalityOrJurisdiction,
        rel.effectiveFrom,
        rel.effectiveTo ?? null,
        rel.version,
        rel.isHistorical,
        rel.verificationStatus,
        rel.verificationSource,
        rel.reviewerId ?? null,
        rel.reviewerName ?? null,
        rel.reviewedAt ?? null,
        rel.pepStatus,
      ]
    );
    await client.query('SAVEPOINT sp_p1_rel');
    try {
      await client.query(
        `UPDATE public.party_relationships
         SET request_id = COALESCE($2, request_id),
             party_type = COALESCE($3, party_type),
             control_basis = COALESCE($4, control_basis),
             is_active = COALESCE($5, is_active),
             superseded_at = COALESCE($6, superseded_at)
         WHERE id = $1`,
        [
          rel.id,
          rel.requestId ?? null,
          rel.partyType ?? null,
          rel.controlBasis ?? null,
          rel.isActive ?? !rel.isHistorical,
          rel.supersededAt ?? null,
        ]
      );
      await client.query('RELEASE SAVEPOINT sp_p1_rel');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_p1_rel');
    }
  });
}

export async function saveDedupDecisionDb(actor: UserPersona, cand: DuplicatePartyCandidate) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.party_dedup_reviews (
         id, party_a_id, party_b_id, match_score, match_reasons, status, reviewed_by, reviewed_at, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (party_a_id, party_b_id) DO UPDATE SET
         status = EXCLUDED.status,
         reviewed_by = EXCLUDED.reviewed_by,
         reviewed_at = EXCLUDED.reviewed_at,
         notes = EXCLUDED.notes`,
      [
        cand.id,
        cand.partyAId,
        cand.partyBId,
        cand.matchScore,
        cand.matchReasons,
        cand.status,
        cand.reviewedBy ?? actor.name,
        cand.reviewedAt ?? new Date().toISOString(),
        cand.notes ?? null,
      ]
    );
  });
}

export async function mergePartiesDb(
  actor: UserPersona,
  survivor: PartyRecord,
  absorbed: PartyRecord
) {
  if (!dbConnected) return;
  await upsertPartyDb(actor, survivor);
  await upsertPartyDb(actor, absorbed);
  await withRlsContext(actor, async (client) => {
    await client.query(
      `UPDATE public.party_relationships SET subject_party_id = $1 WHERE subject_party_id = $2`,
      [survivor.id, absorbed.id]
    );
    await client.query(
      `UPDATE public.party_relationships SET related_party_id = $1 WHERE related_party_id = $2`,
      [survivor.id, absorbed.id]
    );
    await client.query(
      `UPDATE public.request_parties SET party_id = $1 WHERE party_id = $2`,
      [survivor.id, absorbed.id]
    );
    await client.query(
      `INSERT INTO public.matter_parties (id, request_id, party_id, matter_number, relationship, added_by, added_at)
       SELECT 'mp-' || request_id || '-' || $1 || '-' || relationship, request_id, $1, matter_number, relationship, added_by, added_at
       FROM public.matter_parties WHERE party_id = $2
       ON CONFLICT (request_id, party_id, relationship) DO NOTHING`,
      [survivor.id, absorbed.id]
    );
    await client.query(`DELETE FROM public.matter_parties WHERE party_id = $1`, [absorbed.id]);
  });
}

export async function saveThreeESyncRunDb(
  actor: UserPersona,
  run: ThreeESyncRunRecord,
  payloadJson: unknown
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.three_e_sync_runs (id, correlation_id, idempotency_key, resource_scope, status, records_synced, payload_jsonb, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        run.id,
        run.correlationId,
        run.idempotencyKey,
        run.resourceScope,
        run.status,
        run.recordsSynced,
        JSON.stringify(payloadJson),
        run.createdBy,
        run.createdAt,
      ]
    );
  });
}

// ---------------------------------------------------------------------------
// Phase 3 Persistence Helpers
// ---------------------------------------------------------------------------

export async function saveFormConfigDb(actor: UserPersona, fc: FormConfigVersion) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    if (fc.status === 'published') {
      await client.query(`UPDATE public.form_configs SET status = 'retired' WHERE status = 'published' AND id <> $1`, [fc.id]);
    }
    await client.query(
      `INSERT INTO public.form_configs (id, version, name, status, description, sections_jsonb, created_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         status = EXCLUDED.status,
         description = EXCLUDED.description,
         sections_jsonb = EXCLUDED.sections_jsonb,
         updated_at = EXCLUDED.updated_at`,
      [fc.id, fc.version, fc.name, fc.status, fc.description, JSON.stringify(fc.sections), fc.createdBy, fc.updatedAt]
    );
  });
}

export async function saveWorkflowConfigDb(actor: UserPersona, wc: WorkflowConfigVersion) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.workflow_configs (id, version, status, recheck_age_limit_days, auto_suspend_urgent_opening, gate_slas_jsonb, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         recheck_age_limit_days = EXCLUDED.recheck_age_limit_days,
         auto_suspend_urgent_opening = EXCLUDED.auto_suspend_urgent_opening,
         gate_slas_jsonb = EXCLUDED.gate_slas_jsonb,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at`,
      [wc.id, wc.version, wc.status, wc.recheckAgeLimitDays, wc.autoSuspendUrgentOpening, JSON.stringify(wc.gateSlas), wc.updatedBy, wc.updatedAt]
    );
  });
}

export async function saveRequestConditionDb(
  actor: UserPersona,
  requestId: string,
  cond: StructuredCondition
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.request_conditions (
         id, request_id, title, owner_id, owner_name, due_date, evidence_required,
         missed_consequence, status, evidence_note, satisfied_by, satisfied_at, created_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         evidence_note = EXCLUDED.evidence_note,
         satisfied_by = EXCLUDED.satisfied_by,
         satisfied_at = EXCLUDED.satisfied_at`,
      [
        cond.id,
        requestId,
        cond.title,
        cond.ownerId,
        cond.ownerName,
        cond.dueDate,
        cond.evidenceRequired,
        cond.missedConsequence,
        cond.status,
        cond.evidenceNote ?? null,
        cond.satisfiedBy ?? null,
        cond.satisfiedAt ?? null,
        cond.createdAt,
      ]
    );
  });
}

export async function saveRequestDocumentDb(
  actor: UserPersona,
  requestId: string | null,
  doc: RequestBriefDocument
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.request_documents (
         id, request_id, file_name, file_type, uploaded_by, raw_excerpt, parsed_suggestions_jsonb, uploaded_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         request_id = EXCLUDED.request_id,
         parsed_suggestions_jsonb = EXCLUDED.parsed_suggestions_jsonb`,
      [
        doc.id,
        requestId,
        doc.fileName,
        doc.fileType,
        doc.uploadedBy,
        doc.rawExcerpt,
        JSON.stringify(doc.parsedSuggestions),
        doc.uploadedAt,
      ]
    );
  });
}

// ---------------------------------------------------------------------------
// Phase 4 Persistence Helpers (Synonyms, Immutable Snapshots, Waivers)
// ---------------------------------------------------------------------------

export async function upsertSynonymDb(actor: UserPersona, syn: SynonymEntry) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.conflict_synonyms (id, version, term, variants_jsonb, category, approved_by, active, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         version = EXCLUDED.version,
         term = EXCLUDED.term,
         variants_jsonb = EXCLUDED.variants_jsonb,
         category = EXCLUDED.category,
         approved_by = EXCLUDED.approved_by,
         active = EXCLUDED.active,
         updated_at = EXCLUDED.updated_at`,
      [syn.id, syn.version ?? 1, syn.term, JSON.stringify(syn.variants), syn.category, syn.approvedBy, syn.active, syn.updatedAt ?? new Date().toISOString()]
    );
  });
}

export async function insertConflictSnapshotDb(
  actor: UserPersona,
  params: {
    id: string;
    requestId: string;
    dataSnapshotAt: string;
    searchList: unknown[];
    synonymsUsed: string[];
    synonymLibraryVersion: string;
    rawHits: unknown[];
    snapshotHash: string;
    executionMs: number;
    isDiffRerun: boolean;
  }
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.conflict_search_snapshots (
         id, request_id, run_by, run_by_id, data_snapshot_at, search_list_jsonb,
         synonyms_used_jsonb, synonym_library_version, raw_hits_jsonb, snapshot_hash,
         execution_ms, is_diff_rerun
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        params.id,
        params.requestId,
        actor.name,
        actor.id,
        params.dataSnapshotAt,
        JSON.stringify(params.searchList),
        JSON.stringify(params.synonymsUsed),
        params.synonymLibraryVersion,
        JSON.stringify(params.rawHits),
        params.snapshotHash,
        params.executionMs,
        params.isDiffRerun,
      ]
    );
  });
}

export async function saveConflictWaiverDb(
  actor: UserPersona,
  requestId: string,
  w: WaiverOrCondition
) {
  if (!dbConnected) return;
  await withRlsContext(actor, async (client) => {
    await client.query(
      `INSERT INTO public.conflict_waivers (
         id, request_id, kind, title, consenting_party, approved_wording, scope,
         issue_date, due_date, expiry_date, signed_file_name, signed_storage_path,
         signed_uploaded_by, signed_uploaded_at, status, consequence_if_missed, owner_id, owner_name
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (id) DO UPDATE SET
         consenting_party = EXCLUDED.consenting_party,
         approved_wording = EXCLUDED.approved_wording,
         scope = EXCLUDED.scope,
         issue_date = EXCLUDED.issue_date,
         expiry_date = EXCLUDED.expiry_date,
         signed_file_name = EXCLUDED.signed_file_name,
         signed_storage_path = EXCLUDED.signed_storage_path,
         signed_uploaded_by = EXCLUDED.signed_uploaded_by,
         signed_uploaded_at = EXCLUDED.signed_uploaded_at,
         status = EXCLUDED.status`,
      [
        w.id,
        requestId,
        w.kind,
        w.title,
        w.consentingParty ?? null,
        w.wording ?? null,
        w.scope,
        w.issueDate ?? null,
        w.dueDate,
        w.expiryDate ?? null,
        w.signedFileName ?? null,
        w.signedStoragePath ?? null,
        w.signedUploadedBy ?? null,
        w.signedUploadedAt ?? null,
        w.status,
        w.consequenceIfMissed,
        w.ownerId,
        w.ownerName,
      ]
    );
  });
}

export function getActiveDbPool(): Pool | null {
  return dbConnected ? getDbPool() : null;
}

/**
 * Direct read-through lookup against public.users used by SSO verification
 * if a user is not found in the in-memory state.personas cache (e.g. cold start or post-restart).
 */
export async function findUserInDb(
  email: string,
  candidateOids: string[] = []
): Promise<UserPersona | null> {
  const p = getDbPool();
  if (!p) return null;
  const cleanEmail = email.trim().toLowerCase();
  const cleanOids = candidateOids
    .map((o) => o.trim().toLowerCase())
    .filter((o) => o && !o.startsWith('entra-obj-'));
  try {
    const res = cleanOids.length > 0
      ? await p.query(
          `SELECT id, name, email, role, roles, role_label, office, practice, department, manager_id, entra_object_id, mfa_verified, active
             FROM public.users
            WHERE lower(entra_object_id) = ANY($2::text[])
               OR lower(email) = $1
            ORDER BY CASE WHEN lower(entra_object_id) = ANY($2::text[]) THEN 0 ELSE 1 END
            LIMIT 1`,
          [cleanEmail, cleanOids]
        )
      : await p.query(
          `SELECT id, name, email, role, roles, role_label, office, practice, department, manager_id, entra_object_id, mfa_verified, active
             FROM public.users
            WHERE lower(email) = $1
            LIMIT 1`,
          [cleanEmail]
        );
    const u = res.rows[0] as Record<string, unknown> | undefined;
    if (!u) return null;
    const primaryRole = String(u.role) as Role;
    const roles = normalizeUserRoles(primaryRole, Array.isArray(u.roles) ? u.roles : []);
    return {
      id: String(u.id),
      name: String(u.name),
      email: String(u.email),
      role: primaryRole,
      roles,
      roleLabel: String(u.role_label),
      office: String(u.office),
      practice: String(u.practice),
      department: String(u.department),
      managerId: u.manager_id ? String(u.manager_id) : undefined,
      entraObjectId: String(u.entra_object_id ?? ''),
      mfaVerified: Boolean(u.mfa_verified),
      active: Boolean(u.active),
    };
  } catch (err) {
    console.warn('findUserInDb warning:', (err as Error).message);
    return null;
  }
}

const LOCAL_REQUESTS_SNAPSHOT_PATH = path.join(
  resolvePrivateStorageRoot(),
  'requests-snapshot.json'
);

export interface LocalRequestsSnapshot {
  savedAt: string;
  requests: IntakeRequest[];
}

export function saveLocalRequestsSnapshot(requests: IntakeRequest[]): void {
  if (isPostgresOnlyMode()) return;
  try {
    const payload: LocalRequestsSnapshot = {
      savedAt: new Date().toISOString(),
      requests,
    };
    writeEncryptedTextFileAtomic(LOCAL_REQUESTS_SNAPSHOT_PATH, JSON.stringify(payload));
  } catch (err) {
    console.warn('saveLocalRequestsSnapshot warning:', redactAllSecrets((err as Error).message));
  }
}

export function loadLocalRequestsSnapshot(): LocalRequestsSnapshot | null {
  try {
    if (!fs.existsSync(LOCAL_REQUESTS_SNAPSHOT_PATH)) return null;
    const raw = readEncryptedTextFile(LOCAL_REQUESTS_SNAPSHOT_PATH);
    const parsed = JSON.parse(raw) as Partial<LocalRequestsSnapshot>;
    if (!parsed || !Array.isArray(parsed.requests)) return null;
    return {
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      requests: parsed.requests.filter(
        (r): r is IntakeRequest => Boolean(r && typeof r === 'object' && typeof r.id === 'string')
      ),
    };
  } catch (err) {
    console.warn('loadLocalRequestsSnapshot warning:', redactAllSecrets((err as Error).message));
    return null;
  }
}

/**
 * Lightweight read-through query for public.requests used to keep in-memory state
 * synchronized with PostgreSQL across cold starts, sign-out/sign-in, and restarts.
 */
export async function loadRequestsFromDb(): Promise<IntakeRequest[] | null> {
  const p = getDbPool();
  if (!p) return null;
  try {
    const [reqRes, usersRes] = await Promise.all([
      p.query(
        'SELECT id, requester_id, payload_jsonb, claimed_by_user_id, claimed_by_name, claimed_at FROM public.requests ORDER BY created_at DESC'
      ),
      p.query('SELECT id, email FROM public.users').catch(() => ({ rows: [] as Record<string, any>[] })),
    ]);
    const emailById = new Map<string, string>();
    for (const u of usersRes.rows) {
      if (u.id && u.email) {
        emailById.set(String(u.id), String(u.email).trim().toLowerCase());
      }
    }
    const out: IntakeRequest[] = [];
    for (const c of reqRes.rows) {
      if (c.payload_jsonb && typeof c.payload_jsonb === 'object' && c.payload_jsonb.id) {
        const hydratedReq = c.payload_jsonb as IntakeRequest;
        if (c.requester_id && hydratedReq.requesterId !== c.requester_id) {
          hydratedReq.requesterId = String(c.requester_id);
        }
        if (!hydratedReq.requesterEmail) {
          const resolvedEmail = emailById.get(hydratedReq.requesterId);
          if (resolvedEmail) hydratedReq.requesterEmail = resolvedEmail;
        }
        if (c.claimed_by_user_id) {
          hydratedReq.claimedByUserId = String(c.claimed_by_user_id);
          hydratedReq.claimedByName = c.claimed_by_name ? String(c.claimed_by_name) : undefined;
          hydratedReq.claimedAt = c.claimed_at ? new Date(c.claimed_at).toISOString() : undefined;
        }
        if (c.category_id) hydratedReq.categoryId = String(c.category_id);
        if (c.category_version_id) hydratedReq.categoryVersionId = String(c.category_version_id);
        if (c.dynamic_values && typeof c.dynamic_values === 'object' && !Array.isArray(c.dynamic_values)) {
          hydratedReq.dynamicValues = c.dynamic_values as Record<string, unknown>;
        }
        if (Array.isArray(c.evaluated_rules_log)) {
          hydratedReq.evaluatedRulesLog = c.evaluated_rules_log as IntakeRequest['evaluatedRulesLog'];
        }
        out.push(hydratedReq);
      }
    }
    return out;
  } catch (err) {
    console.warn('loadRequestsFromDb warning:', (err as Error).message);
    return null;
  }
}
