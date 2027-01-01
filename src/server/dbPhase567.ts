import fs from 'fs';
import path from 'path';
import type { Pool, PoolClient } from 'pg';
import type {
  EngagementTemplate,
  IntegrationJob,
  KycDocExtractionStatus,
  KycDocReviewStatus,
  KycDocType,
  KycDocumentReview,
  OcgObligation,
  PeriodicReviewItem,
  ProcessRuleEvaluationLog,
  ProcessTriggerRule,
  RiskModelVersion,
  UserPersona,
} from '../types/domain.ts';
import {
  buildEncryptedIdEnvelope,
  decryptFieldValue,
  isEncryptedText,
} from './cryptoVault.ts';

export const DEFAULT_ENGAGEMENT_TEMPLATES: EngagementTemplate[] = [
  {
    id: 'tpl-eng-std',
    version: 'v3.2',
    kind: 'engagement',
    name: 'Standard Commercial Engagement Letter (UAE)',
    jurisdiction: 'All',
    bodyTemplate: [
      'ENGAGEMENT LETTER - {{REFERENCE}}',
      'Date: {{DATE}}',
      'Client: {{CLIENT_NAME}}',
      'Matter: {{TITLE}} ({{PRACTICE}} / {{JURISDICTION}})',
      '',
      '1. Scope of Representation',
      '{{SCOPE}}',
      '',
      '2. Fee Arrangement & Retainer',
      'Fee Basis: {{FEE_ARRANGEMENT}} | Retainer: AED {{RETAINER_AED}}',
      '',
      '3. Outside Counsel Guidelines & Billing Terms',
      '{{OCG_SUMMARY}}',
      '',
      '4. AML/CFT & Regulatory Compliance',
      'This engagement is governed by UAE Federal Decree-Law No. 10 of 2025 and Cabinet Resolution No. 134 of 2025. Client confirms ongoing cooperation with CDD/UBO refresh obligations.',
      '',
      'Responsible Partner: {{PARTNER_NAME}}',
    ].join('\n'),
    active: true,
    updatedBy: 'General Counsel',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'tpl-eng-joint',
    version: 'v2.0',
    kind: 'joint_engagement',
    name: 'Joint Client Representation & Consent Addendum',
    jurisdiction: 'All',
    bodyTemplate: [
      'JOINT CLIENT ENGAGEMENT LETTER - {{REFERENCE}}',
      'Date: {{DATE}}',
      'Joint Clients: {{CLIENT_NAME}}',
      'Matter: {{TITLE}} ({{PRACTICE}} / {{JURISDICTION}})',
      '',
      '1. Joint Retainer & No-Confidentiality-Between-Clients Clause',
      'Each joint client expressly consents to shared representation and acknowledges that material information cannot be withheld from co-clients on this mandate. Should a conflict arise, Hourani Partners reserves the right to withdraw.',
      '',
      '2. Scope & Fees',
      '{{SCOPE}} | Fee Basis: {{FEE_ARRANGEMENT}} | Retainer: AED {{RETAINER_AED}}',
      '',
      '3. Outside Counsel Guidelines',
      '{{OCG_SUMMARY}}',
    ].join('\n'),
    active: true,
    updatedBy: 'General Counsel',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'tpl-non-eng',
    version: 'v1.4',
    kind: 'non_engagement',
    name: 'Formal Non-Engagement / Declination Letter',
    jurisdiction: 'All',
    bodyTemplate: [
      'NON-ENGAGEMENT LETTER - {{REFERENCE}}',
      'Date: {{DATE}}',
      'Addressee: {{CLIENT_NAME}}',
      'Re: {{TITLE}}',
      '',
      'Thank you for considering Hourani Partners. Please be advised that we are unable to accept this engagement and no solicitor-client relationship has been formed.',
      'Reason on internal record: Declination recorded per firm risk and conflicts governance. Please note any applicable statutory limitation deadlines and consider retaining alternative counsel promptly.',
    ].join('\n'),
    active: true,
    updatedBy: 'General Counsel',
    updatedAt: new Date().toISOString(),
  },
];

export async function runPhase567Migration(p: Pool) {
  const migRes = await p.query<{ has_p567: boolean }>(
    `SELECT to_regclass('public.client_portal_sessions') IS NOT NULL
        AND to_regclass('public.risk_models') IS NOT NULL
        AND to_regclass('public.process_trigger_rules') IS NOT NULL
        AND to_regclass('public.integration_jobs') IS NOT NULL
        AND to_regclass('public.periodic_reviews') IS NOT NULL AS has_p567`
  );
  if (!migRes.rows[0]?.has_p567) {
    const migPath = path.resolve(
      process.cwd(),
      'supabase/migrations/0005_phase5_6_7_aml_engagements_lifecycle.sql'
    );
    if (fs.existsSync(migPath)) {
      await p.query(fs.readFileSync(migPath, 'utf8'));
    }
  }

  // Idempotently apply Phase 8 security & RLS hardening (replaces permissive 0005 policies)
  const rlsHardeningCheck = await p.query<{ applied: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = 'client_portal_sessions'
         AND policyname = 'p_portal_read_restricted'
     ) AS applied`
  );
  if (!rlsHardeningCheck.rows[0]?.applied) {
    const mig6Path = path.resolve(
      process.cwd(),
      'supabase/migrations/0006_security_rls_hardening.sql'
    );
    if (fs.existsSync(mig6Path)) {
      await p.query(fs.readFileSync(mig6Path, 'utf8'));
    }
  }

  // Idempotently apply Phase 9 user & security group management migration
  const ugMigCheck = await p.query<{ has_ug: boolean }>(
    `SELECT to_regclass('public.security_groups') IS NOT NULL
        AND to_regclass('public.user_group_memberships') IS NOT NULL AS has_ug`
  );
  if (!ugMigCheck.rows[0]?.has_ug) {
    const mig7Path = path.resolve(
      process.cwd(),
      'supabase/migrations/0007_user_group_management.sql'
    );
    if (fs.existsSync(mig7Path)) {
      await p.query(fs.readFileSync(mig7Path, 'utf8'));
    }
  }

  // Idempotently apply Phase 10 Entra synced users mirror & run history migration (with strict RLS)
  try {
    const entraSyncMigCheck = await p.query<{ has_entra_tables: boolean }>(
      `SELECT to_regclass('public.entra_synced_users') IS NOT NULL
          AND to_regclass('public.entra_sync_runs') IS NOT NULL AS has_entra_tables`
    );
    if (!entraSyncMigCheck.rows[0]?.has_entra_tables) {
      const mig8Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0008_entra_synced_users_rls.sql'
      );
      if (fs.existsSync(mig8Path)) {
        await p.query(fs.readFileSync(mig8Path, 'utf8'));
      }
    }
  } catch (err) {
    console.warn('Migration 0008 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply Phase 11 KYC document review & preview migration (with strict RLS)
  try {
    const kycDocMigCheck = await p.query<{ has_kyc_docs: boolean }>(
      `SELECT to_regclass('public.kyc_document_reviews') IS NOT NULL AS has_kyc_docs`
    );
    if (!kycDocMigCheck.rows[0]?.has_kyc_docs) {
      const mig9Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0009_kyc_document_reviews_rls.sql'
      );
      if (fs.existsSync(mig9Path)) {
        await p.query(fs.readFileSync(mig9Path, 'utf8'));
      }
    }
  } catch (err) {
    console.warn('Migration 0009 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply Phase 12 non-recursive RLS policy fix (eliminates "stack depth limit exceeded")
  try {
    const rlsFixCheck = await p.query<{ needs_fix: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename = 'requests'
           AND policyname = 'p_requests_select'
           AND qual LIKE '%fn_can_access_request%'
       ) OR EXISTS (
         SELECT 1 FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename = 'ethical_walls'
           AND policyname = 'p_walls_select'
           AND qual LIKE '%fn_is_walled_out%'
       ) OR EXISTS (
         SELECT 1 FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename = 'users'
           AND policyname = 'p_users_admin_write'
           AND qual LIKE '%fn_current_user_role%'
       ) AS needs_fix`
    );
    if (rlsFixCheck.rows[0]?.needs_fix) {
      const mig10Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0010_fix_rls_recursion.sql'
      );
      if (fs.existsSync(mig10Path)) {
        await p.query(fs.readFileSync(mig10Path, 'utf8'));
        console.info('[DB] Applied 0010_fix_rls_recursion.sql (non-recursive RLS policies active).');
      }
    }
  } catch (err) {
    console.warn('Migration 0010 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply Phase 13 durable KYC document binary storage (strictly RLS-protected)
  try {
    const blobTableCheck = await p.query<{ exists: boolean }>(
      `SELECT to_regclass('public.kyc_document_blobs') IS NOT NULL AS exists`
    );
    if (!blobTableCheck.rows[0]?.exists) {
      const mig11Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0011_kyc_document_blobs_rls.sql'
      );
      if (fs.existsSync(mig11Path)) {
        await p.query(fs.readFileSync(mig11Path, 'utf8'));
        console.info('[DB] Applied 0011_kyc_document_blobs_rls.sql (durable KYC file storage active).');
      }
    }
  } catch (err) {
    console.warn('Migration 0011 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply Phase 14 client_email column on client_portal_sessions
  try {
    const colCheck = await p.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'client_portal_sessions'
           AND column_name = 'client_email'
       ) AS exists`
    );
    if (!colCheck.rows[0]?.exists) {
      const mig12Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0012_portal_client_email.sql'
      );
      if (fs.existsSync(mig12Path)) {
        await p.query(fs.readFileSync(mig12Path, 'utf8'));
        console.info('[DB] Applied 0012_portal_client_email.sql (portal client_email active).');
      }
    }
  } catch (err) {
    console.warn('Migration 0012 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply Phase 16 NBI-Arc folder structure, executive_assistant role & Partner-EA mapping
  try {
    const mig16Check = await p.query<{ ready: boolean }>(
      `SELECT to_regclass('public.partner_ea_mappings') IS NOT NULL
          AND to_regclass('public.document_renewal_requests') IS NOT NULL
          AND to_regclass('public.nbi_archive_seq') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'parties' AND column_name = 'nbi_archive_code'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'role_manually_overridden'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'audit_events' AND column_name = 'delegate_for_user_id'
          ) AS ready`
    );
    if (!mig16Check.rows[0]?.ready) {
      const mig16Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0016_nbi_arc_ea_partner_mapping.sql'
      );
      if (fs.existsSync(mig16Path)) {
        await p.query(fs.readFileSync(mig16Path, 'utf8'));
        console.info('[DB] Applied 0016_nbi_arc_ea_partner_mapping.sql (NBI-Arc, EA role & Partner-EA mappings active).');
      }
    }
  } catch (err) {
    console.warn('Migration 0016 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure public.security_groups.default_role permits 'executive_assistant' & 'none' and grp-executive-assistants exists
  try {
    const sgCheck = await p.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM pg_constraint
          WHERE conrelid = 'public.security_groups'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%default_role%'
            AND pg_get_constraintdef(oid) ILIKE '%''executive_assistant''%'
       ) AND EXISTS (
         SELECT 1 FROM public.security_groups WHERE id = 'grp-executive-assistants'
       ) AS ok`
    );
    if (!sgCheck.rows[0]?.ok) {
      const mig23Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0023_fix_security_groups_ea_role_check.sql'
      );
      if (fs.existsSync(mig23Path)) {
        await p.query(fs.readFileSync(mig23Path, 'utf8'));
        console.info('[DB] Applied 0023_fix_security_groups_ea_role_check.sql (Executive Assistants group enabled).');
      }
    }
  } catch (err) {
    console.warn('Migration 0023 warning (continuing with core DB):', (err as Error).message);
  }

  // NOTE: Migration 0024 (admin intake purge bypass) has been superseded by
  // Migration 0030 which enforces strict no-hard-delete retention guardrails.

  // Idempotently add global UI toggle for showing/hiding Arabic fields (default FALSE)
  try {
    const colCheck = await p.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'compliance_settings'
            AND column_name = 'show_arabic_fields'
       ) AS ok`
    );
    if (!colCheck.rows[0]?.ok) {
      const mig25Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0025_compliance_show_arabic_fields.sql'
      );
      if (fs.existsSync(mig25Path)) {
        await p.query(fs.readFileSync(mig25Path, 'utf8'));
        console.info('[DB] Applied 0025_compliance_show_arabic_fields.sql (show_arabic_fields toggle added, default false).');
      } else {
        await p.query(
          `ALTER TABLE public.compliance_settings ADD COLUMN IF NOT EXISTS show_arabic_fields BOOLEAN NOT NULL DEFAULT FALSE;`
        );
      }
    }
  } catch (err) {
    console.warn('Migration 0025 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure configurable Page & Function Access Matrix table + RLS exist
  try {
    const amCheck = await p.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = 'access_matrix_config'
       ) AS ok`
    );
    if (!amCheck.rows[0]?.ok) {
      const mig26Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0026_access_matrix.sql'
      );
      if (fs.existsSync(mig26Path)) {
        await p.query(fs.readFileSync(mig26Path, 'utf8'));
        console.info('[DB] Applied 0026_access_matrix.sql (access_matrix_config table with RLS).');
      }
    }
  } catch (err) {
    console.warn('Migration 0026 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure Proposal Pricer core tables, RLS, triggers, rate cards & approved named-user roles exist
  try {
    const propCheck = await p.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = 'proposals'
       ) AS ok`
    );
    if (!propCheck.rows[0]?.ok) {
      const mig27Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0027_proposal_pricer_core.sql'
      );
      if (fs.existsSync(mig27Path)) {
        await p.query(fs.readFileSync(mig27Path, 'utf8'));
        console.info('[DB] Applied 0027_proposal_pricer_core.sql (11 Proposal Pricer tables with RLS & immutable triggers).');
      }
    }
  } catch (err) {
    console.warn('Migration 0027 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure migration 0028 (existing/new client intake, initial risk assessment & verified SharePoint Precedent Proposals path)
  try {
    const colCheck = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'proposals' AND column_name = 'initial_risk_jsonb'
      ) AS ok
    `);
    const spCheck = await p.query<{ folder: string | null }>(`
      SELECT proposal_sharepoint_base_folder AS folder FROM public.integration_settings WHERE id = 'default' LIMIT 1
    `).catch(() => ({ rows: [] as Array<{ folder: string | null }> }));
    const curFolder = (spCheck.rows[0]?.folder ?? '').trim();
    if (!colCheck.rows[0]?.ok || !curFolder || curFolder === 'Proposals' || curFolder === 'Precedent Proposals') {
      const mig28Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0028_proposal_client_intake_and_sp_path.sql'
      );
      if (fs.existsSync(mig28Path)) {
        await p.query(fs.readFileSync(mig28Path, 'utf8'));
        console.info('[DB] Applied 0028_proposal_client_intake_and_sp_path.sql.');
      }
    }
  } catch (err) {
    console.warn('Migration 0028 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure migration 0029 (configurable Proposal Risk Assessment Matrix)
  try {
    const rmColCheck = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'integration_settings' AND column_name = 'proposal_risk_matrix_jsonb'
      ) AS ok
    `);
    if (!rmColCheck.rows[0]?.ok) {
      const mig29Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0029_proposal_risk_matrix.sql'
      );
      if (fs.existsSync(mig29Path)) {
        await p.query(fs.readFileSync(mig29Path, 'utf8'));
        console.info('[DB] Applied 0029_proposal_risk_matrix.sql (configurable Proposal Risk Matrix).');
      }
    }
  } catch (err) {
    console.warn('Migration 0029 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure migration 0030 (normalized intake tables, encrypted ID columns, retention policy & no-hard-delete triggers)
  try {
    const m30Check = await p.query<{ ok: boolean }>(`
      SELECT (
        to_regclass('public.client_individuals') IS NOT NULL
        AND to_regclass('public.client_entities') IS NOT NULL
        AND to_regclass('public.proposed_matters') IS NOT NULL
        AND to_regclass('public.intake_screening_results') IS NOT NULL
        AND to_regclass('public.intake_conflict_hits') IS NOT NULL
        AND to_regclass('public.intake_risk_assessments') IS NOT NULL
        AND to_regclass('public.intake_approvals') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM pg_proc
          WHERE pronamespace = 'public'::regnamespace
            AND proname = 'fn_block_snapshot_mutation'
            AND pg_get_functiondef(oid) NOT ILIKE '%allow_admin_intake_purge%'
        )
      ) AS ok
    `);
    if (!m30Check.rows[0]?.ok) {
      const mig30Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0030_intake_schema_encryption_retention.sql'
      );
      if (fs.existsSync(mig30Path)) {
        await p.query(fs.readFileSync(mig30Path, 'utf8'));
        console.info('[DB] Applied 0030_intake_schema_encryption_retention.sql (normalized intake tables, encryption columns & retention guardrails).');
      }
    }
  } catch (err) {
    console.warn('Migration 0030 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure migration 0031 (NBI Control Plane wf-v2.2, Maker-Checker constraint & Integration Column Mapper)
  try {
    const m31Check = await p.query<{ ok: boolean }>(`
      SELECT (
        to_regclass('public.nbi_intake_categories') IS NOT NULL
        AND to_regclass('public.nbi_category_versions') IS NOT NULL
        AND to_regclass('public.nbi_field_definitions') IS NOT NULL
        AND to_regclass('public.nbi_category_fields') IS NOT NULL
        AND to_regclass('public.nbi_category_rules') IS NOT NULL
        AND to_regclass('public.nbi_category_gates') IS NOT NULL
        AND to_regclass('public.nbi_category_approvals') IS NOT NULL
        AND to_regclass('public.external_system_columns') IS NOT NULL
        AND to_regclass('public.nbi_category_mappings') IS NOT NULL
        AND to_regclass('public.nbi_category_permissions') IS NOT NULL
      ) AS ok
    `);
    if (!m31Check.rows[0]?.ok) {
      const mig31Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0031_nbi_control_plane.sql'
      );
      if (fs.existsSync(mig31Path)) {
        await p.query(fs.readFileSync(mig31Path, 'utf8'));
        console.info('[DB] Applied 0031_nbi_control_plane.sql (10 NBI Control Plane tables, Maker-Checker DB constraint, non-recursive RLS & audit triggers).');
      }
    }
  } catch (err) {
    console.warn('Migration 0031 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply 0032_nbi_single_admin_publish.sql when Maker-Checker is toggled off
  if (process.env.NBI_REQUIRE_MAKER_CHECKER !== 'true') {
    try {
      const m32Check = await p.query<{ has_mc: boolean; has_pa: boolean }>(`
        SELECT
          EXISTS (
            SELECT 1
              FROM pg_constraint con
              JOIN pg_class rel ON rel.oid = con.conrelid
              JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
             WHERE nsp.nspname = 'public'
               AND rel.relname = 'nbi_category_versions'
               AND con.conname = 'chk_nbi_ver_maker_checker'
          ) AS has_mc,
          EXISTS (
            SELECT 1
              FROM pg_constraint con
              JOIN pg_class rel ON rel.oid = con.conrelid
              JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
             WHERE nsp.nspname = 'public'
               AND rel.relname = 'nbi_category_versions'
               AND con.conname = 'chk_nbi_ver_publish_actors'
          ) AS has_pa
      `);
      if (m32Check.rows[0]?.has_mc) {
        const mig32Path = path.resolve(
          process.cwd(),
          'supabase/migrations/0032_nbi_single_admin_publish.sql'
        );
        if (!m32Check.rows[0]?.has_pa && fs.existsSync(mig32Path)) {
          await p.query(fs.readFileSync(mig32Path, 'utf8'));
          console.info('[DB] Applied 0032_nbi_single_admin_publish.sql (single-admin publish enabled; Maker-Checker off).');
        } else {
          await p.query(
            'ALTER TABLE public.nbi_category_versions DROP CONSTRAINT IF EXISTS chk_nbi_ver_maker_checker;'
          );
          console.info('[DB] Dropped legacy chk_nbi_ver_maker_checker constraint (Maker-Checker off).');
        }
      }
    } catch (err) {
      console.warn('Migration 0032 warning (continuing with core DB):', (err as Error).message);
    }
  }

  // Idempotently apply 0035_nbi_timekeeper_picker.sql (adds timekeeper_picker field type)
  try {
    const m35Check = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1
          FROM pg_constraint con
          JOIN pg_class rel ON rel.oid = con.conrelid
          JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
         WHERE nsp.nspname = 'public'
           AND rel.relname = 'nbi_field_definitions'
           AND con.contype = 'c'
           AND pg_get_constraintdef(con.oid) ILIKE '%timekeeper_picker%'
      ) AS ok
    `);
    if (!m35Check.rows[0]?.ok) {
      const mig35Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0035_nbi_timekeeper_picker.sql'
      );
      if (fs.existsSync(mig35Path)) {
        await p.query(fs.readFileSync(mig35Path, 'utf8'));
        console.info('[DB] Applied 0035_nbi_timekeeper_picker.sql (added timekeeper_picker field type).');
      }
    }
  } catch (err) {
    console.warn('Migration 0035 warning (continuing with core DB):', (err as Error).message);
  }
  // Idempotently apply 0038_nbi_country_picker.sql (adds country_picker field type)
  try {
    const m38Check = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1
          FROM pg_constraint con
          JOIN pg_class rel ON rel.oid = con.conrelid
          JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
         WHERE nsp.nspname = 'public'
           AND rel.relname = 'nbi_field_definitions'
           AND con.contype = 'c'
           AND pg_get_constraintdef(con.oid) ILIKE '%country_picker%'
      ) AS ok
    `);
    if (!m38Check.rows[0]?.ok) {
      const mig38Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0038_nbi_country_picker.sql'
      );
      if (fs.existsSync(mig38Path)) {
        await p.query(fs.readFileSync(mig38Path, 'utf8'));
        console.info('[DB] Applied 0038_nbi_country_picker.sql (added country_picker field type).');
      }
    }
  } catch (err) {
    console.warn('Migration 0038 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply 0036_nbi_field_wizard_step.sql (adds wizard_step column on nbi_category_fields)
  try {
    const m36Check = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'nbi_category_fields'
           AND column_name = 'wizard_step'
      ) AS ok
    `);
    if (!m36Check.rows[0]?.ok) {
      const mig36Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0036_nbi_field_wizard_step.sql'
      );
      if (fs.existsSync(mig36Path)) {
        await p.query(fs.readFileSync(mig36Path, 'utf8'));
        console.info('[DB] Applied 0036_nbi_field_wizard_step.sql (added wizard_step column on nbi_category_fields).');
      }
    }
  } catch (err) {
    console.warn('Migration 0036 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently apply 0037_nbi_wizard_steps.sql (customizable wizard_steps_jsonb & custom step keys)
  try {
    const m37Check = await p.query<{ ok: boolean }>(`
      SELECT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'nbi_category_versions'
           AND column_name = 'wizard_steps_jsonb'
      ) AS ok
    `);
    if (!m37Check.rows[0]?.ok) {
      const mig37Path = path.resolve(
        process.cwd(),
        'supabase/migrations/0037_nbi_wizard_steps.sql'
      );
      if (fs.existsSync(mig37Path)) {
        await p.query(fs.readFileSync(mig37Path, 'utf8'));
        console.info('[DB] Applied 0037_nbi_wizard_steps.sql (added wizard_steps_jsonb and custom step keys).');
      }
    }
  } catch (err) {
    console.warn('Migration 0037 warning (continuing with core DB):', (err as Error).message);
  }

  // Idempotently ensure normalized NEXL CRM & BD tables, RLS, and delta checkpoint columns exist
  try {
    const { ensureNexlTablesPg } = await import('./nexlPgSync.ts');
    await ensureNexlTablesPg(p);
  } catch (err) {
    console.warn('Migration 0021 (NEXL tables) warning:', (err as Error).message);
  }

  // Idempotently ensure Elite 3E invoice sync (0020) and business intelligence (0021) tables + RLS exist
  try {
    const { ensureElite3EInvoiceTablesPg } = await import('./elite3eInvoicePilot.ts');
    await ensureElite3EInvoiceTablesPg(p);
  } catch (err) {
    console.warn('Migration 0020 (Elite 3E invoice sync) warning:', (err as Error).message);
  }
  try {
    const { ensureElite3EBusinessIntelTablesPg } = await import('./elite3eBusinessIntelligence.ts');
    await ensureElite3EBusinessIntelTablesPg(p);
  } catch (err) {
    console.warn('Migration 0021 (Elite 3E business intelligence) warning:', (err as Error).message);
  }
}

export async function seedAndHydratePhase567(
  p: Pool,
  defaults: {
    riskModels: RiskModelVersion[];
    processRules: ProcessTriggerRule[];
    integrationJobs: IntegrationJob[];
  }
) {
  // Seed risk models if empty
  const rmCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.risk_models');
  if (Number(rmCnt.rows[0]?.cnt ?? 0) === 0) {
    for (const m of defaults.riskModels) {
      await p.query(
        `INSERT INTO public.risk_models (version, status, effective_date, created_by, approved_by, change_reason, bands_jsonb, factors_jsonb)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (version) DO NOTHING`,
        [m.version, m.status, m.effectiveDate, m.createdBy, m.approvedBy ?? null, m.changeReason, JSON.stringify(m.bands), JSON.stringify(m.factors)]
      );
    }
  }

  // Seed process trigger rules if empty
  const prCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.process_trigger_rules');
  if (Number(prCnt.rows[0]?.cnt ?? 0) === 0) {
    for (const r of defaults.processRules) {
      await p.query(
        `INSERT INTO public.process_trigger_rules (id, version, process_name, runs_when, exit_condition, owner_role, exception_route, active, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.version, r.processName, r.runsWhen, r.exitCondition, r.ownerRole, r.exceptionRoute, r.active, r.approvedBy]
      );
    }
  }

  // Seed engagement templates if empty
  const etCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.engagement_templates');
  if (Number(etCnt.rows[0]?.cnt ?? 0) === 0) {
    for (const t of DEFAULT_ENGAGEMENT_TEMPLATES) {
      await p.query(
        `INSERT INTO public.engagement_templates (id, version, kind, name, jurisdiction, body_template, active, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
        [t.id, t.version, t.kind, t.name, t.jurisdiction, t.bodyTemplate, t.active, t.updatedBy, t.updatedAt]
      );
    }
  }

  // Seed integration jobs if empty
  const ijCnt = await p.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.integration_jobs');
  if (Number(ijCnt.rows[0]?.cnt ?? 0) === 0) {
    for (const j of defaults.integrationJobs) {
      await p.query(
        `INSERT INTO public.integration_jobs (id, idempotency_key, correlation_id, target_system, operation, request_ref, payload_jsonb, receipt_jsonb, status, retry_count, mock_note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          j.id,
          j.idempotencyKey,
          j.correlationId,
          j.system,
          j.operation,
          j.requestRef ?? null,
          JSON.stringify(j.payload ?? {}),
          j.receipt ? JSON.stringify(j.receipt) : null,
          j.status,
          j.attempts,
          j.mockNote,
          j.createdAt,
        ]
      );
    }
  }

  // Hydrate all Phase 5-7 collections
  const [rmRes, prRes, etRes, ijRes, ocgRes, revRes, evRes] = await Promise.all([
    p.query('SELECT * FROM public.risk_models ORDER BY effective_date ASC'),
    p.query('SELECT * FROM public.process_trigger_rules ORDER BY id ASC'),
    p.query('SELECT * FROM public.engagement_templates ORDER BY id ASC'),
    p.query('SELECT * FROM public.integration_jobs ORDER BY created_at DESC LIMIT 200'),
    p.query('SELECT * FROM public.ocg_obligations ORDER BY due_date ASC'),
    p.query('SELECT * FROM public.periodic_reviews ORDER BY next_due_date ASC'),
    p.query('SELECT * FROM public.process_rule_evaluations ORDER BY evaluated_at DESC LIMIT 250'),
  ]);

  const riskModels: RiskModelVersion[] = rmRes.rows.map((row) => ({
    version: row.version,
    status: row.status,
    effectiveDate: new Date(row.effective_date).toISOString(),
    createdBy: row.created_by,
    approvedBy: row.approved_by ?? undefined,
    changeReason: row.change_reason ?? '',
    bands: row.bands_jsonb,
    factors: row.factors_jsonb,
  }));

  const processRules: ProcessTriggerRule[] = prRes.rows.map((row) => ({
    id: row.id,
    version: row.version,
    processName: row.process_name,
    runsWhen: row.runs_when,
    exitCondition: row.exit_condition,
    ownerRole: row.owner_role,
    exceptionRoute: row.exception_route,
    active: row.active,
    approvedBy: row.approved_by,
  }));

  const engagementTemplates: EngagementTemplate[] = etRes.rows.map((row) => ({
    id: row.id,
    version: row.version,
    kind: row.kind,
    name: row.name,
    jurisdiction: row.jurisdiction,
    bodyTemplate: row.body_template,
    active: row.active,
    updatedBy: row.updated_by,
    updatedAt: new Date(row.updated_at).toISOString(),
  }));

  const integrationJobs: IntegrationJob[] = ijRes.rows.map((row) => ({
    id: row.id,
    idempotencyKey: row.idempotency_key,
    correlationId: row.correlation_id,
    system: row.target_system,
    operation: row.operation,
    requestRef: row.request_ref ?? undefined,
    payload: row.payload_jsonb ?? undefined,
    receipt: row.receipt_jsonb ?? undefined,
    status: row.status,
    attempts: Number(row.retry_count ?? 1),
    deadLetterReason: row.dead_letter_reason ?? undefined,
    lastError: row.dead_letter_reason ?? undefined,
    mockNote: row.mock_note ?? '',
    createdAt: new Date(row.created_at).toISOString(),
  }));

  const ocgObligations: OcgObligation[] = ocgRes.rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    referenceNumber: row.reference_number,
    clientName: row.client_name,
    obligation: row.obligation,
    category: row.category,
    dueDate: String(row.due_date).slice(0, 10),
    status: row.status,
    ownerName: row.owner_name,
    updatedAt: new Date(row.updated_at).toISOString(),
  }));

  const periodicReviews: PeriodicReviewItem[] = revRes.rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    referenceNumber: row.reference_number,
    clientName: row.client_name,
    riskBand: row.risk_band,
    cadenceMonths: Number(row.cadence_months),
    nextDueDate: String(row.next_due_date).slice(0, 10),
    status: row.status,
    outcome: row.outcome ?? undefined,
    outcomeNotes: row.outcome_notes ?? undefined,
    reviewedBy: row.reviewed_by ?? undefined,
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : undefined,
  }));

  const processRuleEvaluations: ProcessRuleEvaluationLog[] = evRes.rows.map((row) => ({
    id: row.id,
    requestId: row.request_id,
    ruleId: row.rule_id,
    ruleVersion: row.rule_version,
    processName: row.process_name,
    inputs: row.inputs_jsonb ?? {},
    outcome: row.outcome,
    reason: row.reason,
    evaluatedAt: new Date(row.evaluated_at).toISOString(),
  }));

  return {
    riskModels,
    processRules,
    engagementTemplates,
    integrationJobs,
    ocgObligations,
    periodicReviews,
    processRuleEvaluations,
  };
}

export async function saveRiskModelDb(
  p: Pool,
  m: RiskModelVersion
) {
  await p.query(
    `INSERT INTO public.risk_models (version, status, effective_date, created_by, approved_by, change_reason, bands_jsonb, factors_jsonb, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
     ON CONFLICT (version) DO UPDATE SET
       status = EXCLUDED.status,
       effective_date = EXCLUDED.effective_date,
       approved_by = EXCLUDED.approved_by,
       change_reason = EXCLUDED.change_reason,
       bands_jsonb = EXCLUDED.bands_jsonb,
       factors_jsonb = EXCLUDED.factors_jsonb,
       updated_at = now()`,
    [m.version, m.status, m.effectiveDate, m.createdBy, m.approvedBy ?? null, m.changeReason, JSON.stringify(m.bands), JSON.stringify(m.factors)]
  );
}

export async function retirePublishedRiskModelsDb(p: Pool) {
  await p.query(`UPDATE public.risk_models SET status = 'retired', updated_at = now() WHERE status = 'published'`);
}

export async function deleteDraftRiskModelDb(p: Pool, version: string) {
  await p.query(`DELETE FROM public.risk_models WHERE version = $1 AND status = 'draft'`, [version]);
}

export async function upsertProcessRuleDb(p: Pool, r: ProcessTriggerRule) {
  await p.query(
    `INSERT INTO public.process_trigger_rules (id, version, process_name, runs_when, exit_condition, owner_role, exception_route, active, approved_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     ON CONFLICT (id) DO UPDATE SET
       version = EXCLUDED.version,
       process_name = EXCLUDED.process_name,
       runs_when = EXCLUDED.runs_when,
       exit_condition = EXCLUDED.exit_condition,
       owner_role = EXCLUDED.owner_role,
       exception_route = EXCLUDED.exception_route,
       active = EXCLUDED.active,
       approved_by = EXCLUDED.approved_by,
       updated_at = now()`,
    [r.id, r.version, r.processName, r.runsWhen, r.exitCondition, r.ownerRole, r.exceptionRoute, r.active, r.approvedBy]
  );
}

export async function insertProcessRuleEvaluationDb(p: Pool, log: ProcessRuleEvaluationLog) {
  await p.query(
    `INSERT INTO public.process_rule_evaluations (id, request_id, rule_id, rule_version, process_name, inputs_jsonb, outcome, reason, evaluated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO NOTHING`,
    [log.id, log.requestId, log.ruleId, log.ruleVersion, log.processName, JSON.stringify(log.inputs), log.outcome, log.reason, log.evaluatedAt]
  );
}

export async function upsertMlroCaseDb(
  clientOrPool: Pool | PoolClient,
  c: {
    id: string;
    linkedRequestId: string;
    linkedRequestRef: string;
    subjectPartyName: string;
    triggerType: string;
    status: string;
    legalProfessionalSecrecyAssessment: string;
    goAmlDraftSummary: string;
    freezingOrderNotes: string;
    assignedMlroId: string;
    createdAt: string;
    updatedAt: string;
  }
) {
  await clientOrPool.query(
    `INSERT INTO public.mlro_restricted_cases (
       id, linked_request_id, linked_request_ref, subject_party_name, trigger_type, status,
       legal_professional_secrecy_assessment, goaml_draft_summary, freezing_order_notes,
       assigned_mlro_id, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       legal_professional_secrecy_assessment = EXCLUDED.legal_professional_secrecy_assessment,
       goaml_draft_summary = EXCLUDED.goaml_draft_summary,
       freezing_order_notes = EXCLUDED.freezing_order_notes,
       updated_at = EXCLUDED.updated_at`,
    [
      c.id,
      c.linkedRequestId,
      c.linkedRequestRef,
      c.subjectPartyName,
      c.triggerType,
      c.status,
      c.legalProfessionalSecrecyAssessment,
      c.goAmlDraftSummary,
      c.freezingOrderNotes,
      c.assignedMlroId,
      c.createdAt,
      c.updatedAt,
    ]
  );
}

export async function upsertPortalSessionDb(
  p: Pool,
  s: {
    token: string;
    requestId: string;
    kycId: string;
    clientName: string;
    clientEmail?: string;
    status: string;
    expiresAt: string;
    uaePassVerified?: boolean;
    uaePassRef?: string;
    submission?: Record<string, unknown>;
    uploadedFiles?: Array<Record<string, unknown>>;
    submittedAt?: string;
    createdBy: string;
  }
) {
  await p.query(
    `INSERT INTO public.client_portal_sessions (
       token, request_id, kyc_id, client_name, client_email, status, expires_at,
       uae_pass_verified, uae_pass_ref, submission_jsonb, uploaded_files_jsonb, submitted_at, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (token) DO UPDATE SET
       client_email = COALESCE(EXCLUDED.client_email, public.client_portal_sessions.client_email),
       status = EXCLUDED.status,
       uae_pass_verified = EXCLUDED.uae_pass_verified,
       uae_pass_ref = EXCLUDED.uae_pass_ref,
       submission_jsonb = EXCLUDED.submission_jsonb,
       uploaded_files_jsonb = EXCLUDED.uploaded_files_jsonb,
       submitted_at = EXCLUDED.submitted_at`,
    [
      s.token,
      s.requestId,
      s.kycId,
      s.clientName,
      s.clientEmail ?? null,
      s.status,
      s.expiresAt,
      Boolean(s.uaePassVerified),
      s.uaePassRef ?? null,
      JSON.stringify(s.submission ?? {}),
      JSON.stringify(s.uploadedFiles ?? []),
      s.submittedAt ?? null,
      s.createdBy,
    ]
  );
}

export async function updatePortalSessionEmailDb(
  p: Pool,
  token: string,
  clientEmail: string
): Promise<void> {
  await p.query(
    `UPDATE public.client_portal_sessions
        SET client_email = $2
      WHERE token = $1`,
    [token, clientEmail]
  );
}

export async function getPortalSessionDb(p: Pool, token: string) {
  const res = await p.query('SELECT * FROM public.client_portal_sessions WHERE token = $1', [token]);
  return res.rows[0] ?? null;
}

export async function upsertIntegrationJobDb(p: Pool, j: IntegrationJob) {
  await p.query(
    `INSERT INTO public.integration_jobs (
       id, idempotency_key, correlation_id, target_system, operation, request_ref,
       payload_jsonb, receipt_jsonb, status, retry_count, dead_letter_reason, mock_note, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
     ON CONFLICT (idempotency_key) DO UPDATE SET
       status = EXCLUDED.status,
       retry_count = EXCLUDED.retry_count,
       dead_letter_reason = EXCLUDED.dead_letter_reason,
       receipt_jsonb = COALESCE(EXCLUDED.receipt_jsonb, public.integration_jobs.receipt_jsonb),
       updated_at = now()`,
    [
      j.id,
      j.idempotencyKey,
      j.correlationId,
      j.system,
      j.operation,
      j.requestRef ?? null,
      JSON.stringify(j.payload ?? {}),
      j.receipt ? JSON.stringify(j.receipt) : null,
      j.status,
      j.attempts,
      j.deadLetterReason ?? j.lastError ?? null,
      j.mockNote,
      j.createdAt,
    ]
  );
}

export async function upsertOcgObligationDb(p: Pool, o: OcgObligation) {
  await p.query(
    `INSERT INTO public.ocg_obligations (id, request_id, reference_number, client_name, obligation, category, due_date, status, owner_name, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       due_date = EXCLUDED.due_date,
       obligation = EXCLUDED.obligation,
       updated_at = now()`,
    [o.id, o.requestId, o.referenceNumber, o.clientName, o.obligation, o.category, o.dueDate, o.status, o.ownerName]
  );
}

export async function upsertPeriodicReviewDb(p: Pool, r: PeriodicReviewItem) {
  await p.query(
    `INSERT INTO public.periodic_reviews (id, request_id, reference_number, client_name, risk_band, cadence_months, next_due_date, status, outcome, outcome_notes, reviewed_by, reviewed_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       outcome = EXCLUDED.outcome,
       outcome_notes = EXCLUDED.outcome_notes,
       reviewed_by = EXCLUDED.reviewed_by,
       reviewed_at = EXCLUDED.reviewed_at,
       next_due_date = EXCLUDED.next_due_date,
       updated_at = now()`,
    [
      r.id,
      r.requestId,
      r.referenceNumber,
      r.clientName,
      r.riskBand,
      r.cadenceMonths,
      r.nextDueDate,
      r.status,
      r.outcome ?? null,
      r.outcomeNotes ?? null,
      r.reviewedBy ?? null,
      r.reviewedAt ?? null,
    ]
  );
}

export async function savePersonalInterestDb(p: Pool, pi: {
  id: string;
  userId: string;
  userName: string;
  entityNameEn: string;
  entityNameAr?: string;
  relationship: string;
  declaredAt: string;
  annualCycle: string;
  status: string;
}) {
  // Stored safely via compliance_settings or dedicated JSON payload fallback if table absent
  const chk = await p.query(`SELECT to_regclass('public.personal_interest_declarations') IS NOT NULL AS ok`);
  if (chk.rows[0]?.ok) {
    await p.query(
      `INSERT INTO public.personal_interest_declarations (id, user_id, user_name, entity_name_en, entity_name_ar, relationship, declared_at, annual_cycle, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [pi.id, pi.userId, pi.userName, pi.entityNameEn, pi.entityNameAr ?? null, pi.relationship, pi.declaredAt, pi.annualCycle, pi.status]
    );
  }
}

export function isActorMlro(user: UserPersona): boolean {
  return user.role === 'compliance_mlro';
}

export interface KycDocumentReviewRow extends KycDocumentReview {
  privateStorageKey?: string;
}

function mapKycDocRow(r: Record<string, unknown>): KycDocumentReviewRow {
  const privKey = r.private_storage_key ? String(r.private_storage_key) : undefined;
  const encDocNo = r.document_number_enc ? String(r.document_number_enc) : null;
  const legacyDocNo = r.document_number ? String(r.document_number) : null;
  const decryptedDocNo = encDocNo
    ? decryptFieldValue(encDocNo)
    : legacyDocNo && isEncryptedText(legacyDocNo)
      ? decryptFieldValue(legacyDocNo)
      : legacyDocNo;
  const docLast4 = r.document_number_last4 ? String(r.document_number_last4) : undefined;
  return {
    id: String(r.id),
    requestId: String(r.request_id),
    kycId: String(r.kyc_id),
    fileName: String(r.file_name),
    mimeType: String(r.mime_type ?? 'application/octet-stream'),
    sizeBytes: Number(r.size_bytes ?? 0),
    sha256: String(r.sha256 ?? ''),
    source: (String(r.source) === 'client_portal' ? 'client_portal' : 'internal'),
    privateStorageKey: privKey,
    sharepointUrl: r.sharepoint_url ? String(r.sharepoint_url) : undefined,
    sharepointDrivePath: r.sharepoint_drive_path ? String(r.sharepoint_drive_path) : undefined,
    nbiArchiveCode: r.nbi_archive_code ? String(r.nbi_archive_code) : undefined,
    sharepointFolderPath: r.sharepoint_folder_path ? String(r.sharepoint_folder_path) : undefined,
    sharepointItemId: r.sharepoint_item_id ? String(r.sharepoint_item_id) : undefined,
    uploadedByEaId: r.uploaded_by_ea_id ? String(r.uploaded_by_ea_id) : undefined,
    archiveYear: r.archive_year !== null && r.archive_year !== undefined ? Number(r.archive_year) : undefined,
    hasLocalPreview: Boolean(privKey || r.sharepoint_drive_path),
    docType: String(r.doc_type ?? 'other') as KycDocType,
    holderName: r.holder_name ? String(r.holder_name) : undefined,
    documentNumber: decryptedDocNo ?? undefined,
    documentNumberLast4: docLast4,
    issueDate: r.issue_date ? String(r.issue_date) : undefined,
    expiryDate: r.expiry_date ? String(r.expiry_date) : undefined,
    issuingCountry: r.issuing_country ? String(r.issuing_country) : undefined,
    extractionStatus: String(r.extraction_status ?? 'manual') as KycDocExtractionStatus,
    extractionNote: r.extraction_note ? String(r.extraction_note) : undefined,
    extractedJson:
      r.extracted_json && typeof r.extracted_json === 'object'
        ? (r.extracted_json as Record<string, unknown>)
        : {},
    reviewStatus: String(r.review_status ?? 'pending_review') as KycDocReviewStatus,
    complianceNotes: r.compliance_notes ? String(r.compliance_notes) : undefined,
    uploadedBy: String(r.uploaded_by ?? 'Unknown'),
    uploadedAt: r.uploaded_at instanceof Date ? r.uploaded_at.toISOString() : String(r.uploaded_at ?? ''),
    reviewedBy: r.reviewed_by ? String(r.reviewed_by) : undefined,
    reviewedAt: r.reviewed_at instanceof Date ? r.reviewed_at.toISOString() : r.reviewed_at ? String(r.reviewed_at) : undefined,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at ?? ''),
    version: r.version !== null && r.version !== undefined ? Number(r.version) : 1,
    isArchived: Boolean(r.is_archived),
    archivedAt: r.archived_at instanceof Date ? r.archived_at.toISOString() : r.archived_at ? String(r.archived_at) : undefined,
    archivedBy: r.archived_by ? String(r.archived_by) : undefined,
    archiveReason: r.archive_reason ? String(r.archive_reason) : undefined,
    retentionUntil: r.retention_until instanceof Date ? r.retention_until.toISOString() : r.retention_until ? String(r.retention_until) : undefined,
  };
}

export async function listKycDocumentReviewsDb(
  p: Pool,
  requestId: string,
  opts?: { includeArchived?: boolean }
): Promise<KycDocumentReviewRow[]> {
  const res = opts?.includeArchived
    ? await p.query(
        `SELECT * FROM public.kyc_document_reviews WHERE request_id = $1 ORDER BY uploaded_at DESC`,
        [requestId]
      )
    : await p.query(
        `SELECT * FROM public.kyc_document_reviews WHERE request_id = $1 AND COALESCE(is_archived, FALSE) = FALSE ORDER BY uploaded_at DESC`,
        [requestId]
      );
  return (res.rows as Array<Record<string, unknown>>).map(mapKycDocRow);
}

export async function getKycDocumentReviewDb(
  p: Pool,
  requestId: string,
  docId: string
): Promise<KycDocumentReviewRow | null> {
  const res = await p.query(
    `SELECT * FROM public.kyc_document_reviews WHERE request_id = $1 AND id = $2 LIMIT 1`,
    [requestId, docId]
  );
  if (!res.rows[0]) return null;
  return mapKycDocRow(res.rows[0] as Record<string, unknown>);
}

export async function upsertKycDocumentReviewDb(p: Pool, doc: KycDocumentReviewRow): Promise<void> {
  const idEnv = buildEncryptedIdEnvelope(doc.documentNumber);
  // Store masked value in legacy document_number when encryption is active to prevent plaintext leaks
  const legacyColValue = idEnv.enc && isEncryptedText(idEnv.enc) ? idEnv.masked : (doc.documentNumber ?? null);
  await p.query(
    `INSERT INTO public.kyc_document_reviews (
       id, request_id, kyc_id, file_name, mime_type, size_bytes, sha256, source,
       private_storage_key, sharepoint_url, sharepoint_drive_path,
       nbi_archive_code, sharepoint_folder_path, sharepoint_item_id, uploaded_by_ea_id, archive_year,
       doc_type, holder_name, document_number, document_number_enc, document_number_last4, document_number_hash,
       issue_date, expiry_date, issuing_country,
       extraction_status, extraction_note, extracted_json,
       review_status, compliance_notes, uploaded_by, uploaded_at, reviewed_by, reviewed_at,
       version, is_archived, archived_at, archived_by, archive_reason, retention_until, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,
       $9,$10,$11,
       $12,$13,$14,$15,$16,
       $17,$18,$19,$20,$21,$22,
       $23,$24,$25,
       $26,$27,$28::jsonb,
       $29,$30,$31,$32,$33,$34,
       $35,$36,$37,$38,$39,$40, timezone('utc', now())
     )
     ON CONFLICT (id) DO UPDATE SET
       doc_type = EXCLUDED.doc_type,
       holder_name = EXCLUDED.holder_name,
       document_number = EXCLUDED.document_number,
       document_number_enc = COALESCE(EXCLUDED.document_number_enc, public.kyc_document_reviews.document_number_enc),
       document_number_last4 = COALESCE(EXCLUDED.document_number_last4, public.kyc_document_reviews.document_number_last4),
       document_number_hash = COALESCE(EXCLUDED.document_number_hash, public.kyc_document_reviews.document_number_hash),
       issue_date = EXCLUDED.issue_date,
       expiry_date = EXCLUDED.expiry_date,
       issuing_country = EXCLUDED.issuing_country,
       extraction_status = EXCLUDED.extraction_status,
       extraction_note = EXCLUDED.extraction_note,
       extracted_json = EXCLUDED.extracted_json,
       review_status = EXCLUDED.review_status,
       compliance_notes = EXCLUDED.compliance_notes,
       reviewed_by = EXCLUDED.reviewed_by,
       reviewed_at = EXCLUDED.reviewed_at,
       sharepoint_url = COALESCE(EXCLUDED.sharepoint_url, public.kyc_document_reviews.sharepoint_url),
       sharepoint_drive_path = COALESCE(EXCLUDED.sharepoint_drive_path, public.kyc_document_reviews.sharepoint_drive_path),
       nbi_archive_code = COALESCE(EXCLUDED.nbi_archive_code, public.kyc_document_reviews.nbi_archive_code),
       sharepoint_folder_path = COALESCE(EXCLUDED.sharepoint_folder_path, public.kyc_document_reviews.sharepoint_folder_path),
       sharepoint_item_id = COALESCE(EXCLUDED.sharepoint_item_id, public.kyc_document_reviews.sharepoint_item_id),
       uploaded_by_ea_id = COALESCE(public.kyc_document_reviews.uploaded_by_ea_id, EXCLUDED.uploaded_by_ea_id),
       archive_year = COALESCE(EXCLUDED.archive_year, public.kyc_document_reviews.archive_year),
       version = COALESCE(EXCLUDED.version, public.kyc_document_reviews.version),
       retention_until = COALESCE(EXCLUDED.retention_until, public.kyc_document_reviews.retention_until),
       updated_at = timezone('utc', now())`,
    [
      doc.id,
      doc.requestId,
      doc.kycId,
      doc.fileName,
      doc.mimeType,
      doc.sizeBytes,
      doc.sha256,
      doc.source,
      doc.privateStorageKey ?? null,
      doc.sharepointUrl ?? null,
      doc.sharepointDrivePath ?? null,
      doc.nbiArchiveCode ?? null,
      doc.sharepointFolderPath ?? null,
      doc.sharepointItemId ?? null,
      doc.uploadedByEaId ?? null,
      doc.archiveYear ?? null,
      doc.docType,
      doc.holderName ?? null,
      legacyColValue,
      idEnv.enc,
      idEnv.last4,
      idEnv.hash,
      doc.issueDate ?? null,
      doc.expiryDate ?? null,
      doc.issuingCountry ?? null,
      doc.extractionStatus,
      doc.extractionNote ?? null,
      JSON.stringify(doc.extractedJson ?? {}),
      doc.reviewStatus,
      doc.complianceNotes ?? null,
      doc.uploadedBy,
      doc.uploadedAt,
      doc.reviewedBy ?? null,
      doc.reviewedAt ?? null,
      doc.version ?? 1,
      Boolean(doc.isArchived),
      doc.archivedAt ?? null,
      doc.archivedBy ?? null,
      doc.archiveReason ?? null,
      doc.retentionUntil ?? null,
    ]
  );
}

export async function upsertKycDocumentBlobDb(
  p: Pool,
  blob: {
    docId: string;
    requestId: string;
    mimeType: string;
    sizeBytes: number;
    content: Buffer;
  }
): Promise<void> {
  await p.query(
    `INSERT INTO public.kyc_document_blobs (
       doc_id, request_id, mime_type, size_bytes, content_bytes, updated_at
     ) VALUES ($1, $2, $3, $4, $5, timezone('utc', now()))
     ON CONFLICT (doc_id) DO UPDATE SET
       mime_type = EXCLUDED.mime_type,
       size_bytes = EXCLUDED.size_bytes,
       content_bytes = EXCLUDED.content_bytes,
       updated_at = timezone('utc', now())`,
    [blob.docId, blob.requestId, blob.mimeType, blob.sizeBytes, blob.content]
  );
}

export async function getKycDocumentBlobDb(
  p: Pool,
  docId: string
): Promise<{ content: Buffer; mimeType: string; sizeBytes: number } | null> {
  const res = await p.query<{
    content_bytes: Buffer;
    mime_type: string;
    size_bytes: number;
  }>(
    `SELECT content_bytes, mime_type, size_bytes
       FROM public.kyc_document_blobs
      WHERE doc_id = $1
      LIMIT 1`,
    [docId]
  );
  const row = res.rows[0];
  if (!row || !row.content_bytes) return null;
  return {
    content: Buffer.isBuffer(row.content_bytes)
      ? row.content_bytes
      : Buffer.from(row.content_bytes),
    mimeType: String(row.mime_type ?? 'application/octet-stream'),
    sizeBytes: Number(row.size_bytes ?? 0),
  };
}

export async function archiveKycDocumentReviewDb(
  p: Pool,
  requestId: string,
  docId: string,
  archivedBy: string,
  reason = 'Archived by user'
): Promise<void> {
  await p.query(
    `UPDATE public.kyc_document_reviews
        SET is_archived = TRUE,
            archived_at = timezone('utc', now()),
            archived_by = $3,
            archive_reason = $4,
            updated_at = timezone('utc', now())
      WHERE request_id = $1 AND id = $2`,
    [requestId, docId, archivedBy, reason]
  );
}

/**
 * Retained for backward compatibility; performs soft-archive instead of hard delete
 * in compliance with Phase 1 retention guardrails.
 */
export async function deleteKycDocumentReviewDb(
  p: Pool,
  requestId: string,
  docId: string,
  archivedBy = 'System'
): Promise<void> {
  await archiveKycDocumentReviewDb(p, requestId, docId, archivedBy, 'Soft-archived via legacy remove endpoint');
}
