import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import { redactAllSecrets } from './cryptoVault.ts';
import type {
  NexlActivityRecord,
  NexlCollectionName,
  NexlCompanyRecord,
  NexlContactRecord,
  NexlEmployeeRecord,
  NexlMeetingRecord,
  NexlOpportunityRecord,
  NexlProjectRecord,
  NexlRelationshipPartnerRecord,
  NexlSyncCheckpoint,
} from './nexlStore.ts';

let tablesEnsured = false;

function toDecimalString(cents: string | null, exponent: number): string | null {
  if (!cents || !/^-?\d+$/.test(cents.trim())) return null;
  const neg = cents.trim().startsWith('-');
  const digits = neg ? cents.trim().slice(1) : cents.trim();
  const exp = Math.max(0, Math.min(6, exponent));
  if (exp === 0) return `${neg ? '-' : ''}${digits}`;
  const padded = digits.padStart(exp + 1, '0');
  const intPart = padded.slice(0, padded.length - exp);
  const fracPart = padded.slice(padded.length - exp);
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export async function ensureNexlTablesPg(pool: Pool): Promise<boolean> {
  if (tablesEnsured) return true;
  try {
    const check = await pool.query<{ ok: boolean }>(
      `SELECT to_regclass('public.nexl_companies') IS NOT NULL
          AND to_regclass('public.nexl_opportunities') IS NOT NULL
          AND to_regclass('public.nexl_sync_checkpoints') IS NOT NULL AS ok`
    );
    if (!check.rows[0]?.ok) {
      const migPath = path.resolve(process.cwd(), 'supabase/migrations/0021_nexl_crm_bd_intelligence.sql');
      if (fs.existsSync(migPath)) {
        await pool.query(fs.readFileSync(migPath, 'utf8'));
        console.info('[NEXL] Applied 0021_nexl_crm_bd_intelligence.sql normalized tables with RLS.');
      }
    }

    // Ensure delta-tracking checkpoint columns & relationship partners table + RLS exist
    await pool.query(`
      ALTER TABLE public.nexl_sync_checkpoints
        ADD COLUMN IF NOT EXISTS high_watermark_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS last_total_entries INTEGER,
        ADD COLUMN IF NOT EXISTS last_synced_mode TEXT,
        ADD COLUMN IF NOT EXISTS last_delta_new_or_updated INTEGER,
        ADD COLUMN IF NOT EXISTS last_delta_run_at TIMESTAMPTZ;

      CREATE TABLE IF NOT EXISTS public.nexl_relationship_partners (
        id TEXT PRIMARY KEY,
        company_id TEXT,
        company_name TEXT,
        company_domain TEXT,
        employee_id TEXT,
        employee_name TEXT,
        employee_email TEXT,
        employee_title TEXT,
        interactions_total INTEGER,
        last_interaction_at TIMESTAMPTZ,
        discarded_at TIMESTAMPTZ,
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      );

      ALTER TABLE public.nexl_relationship_partners ENABLE ROW LEVEL SECURITY;

      ALTER TABLE public.nexl_contacts
        ADD COLUMN IF NOT EXISTS company_names_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS contact_types_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS extra_json JSONB NOT NULL DEFAULT '{}'::jsonb;

      ALTER TABLE public.nexl_activities
        ADD COLUMN IF NOT EXISTS contacts_involved_count INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS involved_company_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS involved_company_names_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS extra_json JSONB NOT NULL DEFAULT '{}'::jsonb;

      ALTER TABLE public.nexl_projects
        ADD COLUMN IF NOT EXISTS extra_json JSONB NOT NULL DEFAULT '{}'::jsonb;

      ALTER TABLE public.nexl_meetings
        ADD COLUMN IF NOT EXISTS associated_contacts_count INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS associated_company_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS associated_company_names_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS extra_json JSONB NOT NULL DEFAULT '{}'::jsonb;

      CREATE TABLE IF NOT EXISTS public.nexl_who_knows (
        id TEXT PRIMARY KEY,
        target_entity TEXT NOT NULL CHECK (target_entity IN ('contact', 'company')),
        target_id TEXT NOT NULL,
        contact_uid TEXT,
        company_uid TEXT,
        connection_category TEXT NOT NULL CHECK (connection_category IN ('EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY')),
        entry_id TEXT NOT NULL,
        person_name TEXT,
        person_email TEXT,
        person_title TEXT,
        company_name TEXT,
        interactions_count INTEGER,
        last_interaction_at TIMESTAMPTZ,
        raw_fields_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      );

      CREATE INDEX IF NOT EXISTS idx_nexl_who_knows_target
        ON public.nexl_who_knows (target_entity, target_id, connection_category);

      ALTER TABLE public.nexl_who_knows ENABLE ROW LEVEL SECURITY;

      CREATE OR REPLACE VIEW public.v_nexl_pipeline_by_currency AS
      SELECT
        COALESCE(currency_code, 'No Currency') AS currency_code,
        COALESCE(status_name, 'Unspecified') AS status_name,
        COALESCE(status_outcome, 'unspecified') AS status_outcome,
        COUNT(*) AS opportunity_count,
        SUM(COALESCE(proposed_fee_amount, 0)) AS total_proposed_fee
      FROM public.nexl_opportunities
      WHERE sync_status = 'active'
      GROUP BY COALESCE(currency_code, 'No Currency'), COALESCE(status_name, 'Unspecified'), COALESCE(status_outcome, 'unspecified');
    `);
    tablesEnsured = true;
    return true;
  } catch (err) {
    console.warn('[nexlPgSync] ensureNexlTablesPg warning:', redactAllSecrets((err as Error).message));
    return false;
  }
}

export async function upsertNexlCompaniesBatchPg(pool: Pool, rows: NexlCompanyRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 9;
      vals.push(
        r.id,
        r.name,
        r.domain,
        r.openOpportunityCount,
        r.website,
        r.description,
        r.numberOfEmployees,
        r.linkedinUrl,
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 9})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_companies
        (id, name, domain, open_opportunity_count, website, description, number_of_employees, linkedin_url, last_seen_at, updated_at)
       VALUES ${tuples.join(',')}
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         domain = COALESCE(EXCLUDED.domain, public.nexl_companies.domain),
         open_opportunity_count = COALESCE(EXCLUDED.open_opportunity_count, public.nexl_companies.open_opportunity_count),
         website = COALESCE(EXCLUDED.website, public.nexl_companies.website),
         description = COALESCE(EXCLUDED.description, public.nexl_companies.description),
         number_of_employees = COALESCE(EXCLUDED.number_of_employees, public.nexl_companies.number_of_employees),
         linkedin_url = COALESCE(EXCLUDED.linkedin_url, public.nexl_companies.linkedin_url),
         last_seen_at = EXCLUDED.last_seen_at,
         updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlEmployeesBatchPg(pool: Pool, rows: NexlEmployeeRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 9;
      vals.push(r.id, r.email, r.displayName, r.firstName, r.lastName, r.jobTitle, r.departmentName, r.officeName, r.lastSeenAt);
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 9})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_employees
        (id, email, display_name, first_name, last_name, job_title, department_name, office_name, last_seen_at, updated_at)
       VALUES ${tuples.join(',')}
       ON CONFLICT (id) DO UPDATE SET
         email = COALESCE(EXCLUDED.email, public.nexl_employees.email),
         display_name = COALESCE(EXCLUDED.display_name, public.nexl_employees.display_name),
         first_name = COALESCE(EXCLUDED.first_name, public.nexl_employees.first_name),
         last_name = COALESCE(EXCLUDED.last_name, public.nexl_employees.last_name),
         job_title = COALESCE(EXCLUDED.job_title, public.nexl_employees.job_title),
         department_name = COALESCE(EXCLUDED.department_name, public.nexl_employees.department_name),
         office_name = COALESCE(EXCLUDED.office_name, public.nexl_employees.office_name),
         last_seen_at = EXCLUDED.last_seen_at,
         updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlContactsBatchPg(pool: Pool, rows: NexlContactRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 17;
      vals.push(
        r.id,
        r.personId,
        r.primaryEmail,
        r.displayName,
        r.firstName,
        r.lastName,
        r.jobTitle,
        r.department,
        r.office,
        r.linkedinUrl,
        r.isArchived,
        r.isKeyContact,
        JSON.stringify(r.companyIds ?? []),
        JSON.stringify(r.companyNames ?? []),
        JSON.stringify(r.contactTypes ?? []),
        r.sourceCreatedAt,
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13}::jsonb,$${b + 14}::jsonb,$${b + 15}::jsonb,$${b + 16},$${b + 17},$${b + 17})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_contacts
        (id, person_id, primary_email, display_name, first_name, last_name, job_title, department, office, linkedin_url,
         is_archived, is_key_contact, company_ids_json, company_names_json, contact_types_json, source_created_at, last_seen_at, updated_at)
       VALUES ${tuples.join(',')}
       ON CONFLICT (id) DO UPDATE SET
         person_id = EXCLUDED.person_id,
         primary_email = EXCLUDED.primary_email,
         display_name = EXCLUDED.display_name,
         first_name = EXCLUDED.first_name,
         last_name = EXCLUDED.last_name,
         job_title = EXCLUDED.job_title,
         department = EXCLUDED.department,
         office = EXCLUDED.office,
         linkedin_url = EXCLUDED.linkedin_url,
         is_archived = EXCLUDED.is_archived,
         is_key_contact = EXCLUDED.is_key_contact,
         company_ids_json = EXCLUDED.company_ids_json,
         company_names_json = EXCLUDED.company_names_json,
         contact_types_json = EXCLUDED.contact_types_json,
         source_created_at = EXCLUDED.source_created_at,
         last_seen_at = EXCLUDED.last_seen_at,
         updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlOpportunitiesBatchPg(pool: Pool, rows: NexlOpportunityRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const exp = typeof r.currencyExponent === 'number' && r.currencyExponent >= 0 && r.currencyExponent <= 6 ? r.currencyExponent : 2;
      const numVal = toDecimalString(r.proposedFeeCents, exp);
      const b = idx * 25;
      vals.push(
        r.id,
        r.trackingNumber,
        r.title,
        r.date,
        r.createdAt,
        r.updatedAt,
        r.companyId,
        r.companyName,
        r.companyDomain,
        r.assignedToId,
        r.assignedToName,
        r.assignedToEmail,
        r.proposedFeeCents,
        r.proposedFeeFormatted,
        r.currencyCode,
        r.currencyName,
        r.currencySymbol,
        r.currencyExponent,
        numVal,
        r.statusId,
        r.statusName,
        r.statusOutcome,
        r.statusPosition,
        r.statusStarting,
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18},$${b + 19},$${b + 20},$${b + 21},$${b + 22},$${b + 23},$${b + 24},$${b + 25},$${b + 25})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_opportunities (
        id, tracking_number, title, opp_date, source_created_at, source_updated_at,
        company_id, company_name, company_domain, assigned_to_id, assigned_to_name, assigned_to_email,
        proposed_fee_cents, proposed_fee_formatted, currency_code, currency_name, currency_symbol, currency_exponent,
        proposed_fee_amount, status_id, status_name, status_outcome, status_position, status_starting, last_seen_at, updated_at
      ) VALUES ${tuples.join(',')}
      ON CONFLICT (id) DO UPDATE SET
        tracking_number = EXCLUDED.tracking_number,
        title = EXCLUDED.title,
        opp_date = EXCLUDED.opp_date,
        source_updated_at = EXCLUDED.source_updated_at,
        company_id = EXCLUDED.company_id,
        company_name = EXCLUDED.company_name,
        company_domain = EXCLUDED.company_domain,
        assigned_to_id = EXCLUDED.assigned_to_id,
        assigned_to_name = EXCLUDED.assigned_to_name,
        assigned_to_email = EXCLUDED.assigned_to_email,
        proposed_fee_cents = EXCLUDED.proposed_fee_cents,
        proposed_fee_formatted = EXCLUDED.proposed_fee_formatted,
        currency_code = EXCLUDED.currency_code,
        currency_name = EXCLUDED.currency_name,
        currency_symbol = EXCLUDED.currency_symbol,
        currency_exponent = EXCLUDED.currency_exponent,
        proposed_fee_amount = EXCLUDED.proposed_fee_amount,
        status_id = EXCLUDED.status_id,
        status_name = EXCLUDED.status_name,
        status_outcome = EXCLUDED.status_outcome,
        status_position = EXCLUDED.status_position,
        status_starting = EXCLUDED.status_starting,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlActivitiesBatchPg(pool: Pool, rows: NexlActivityRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 13;
      vals.push(
        r.id,
        r.activityTitle,
        r.category,
        r.description,
        r.interactionOn,
        r.contactsInvolvedCount,
        JSON.stringify(r.contactsInvolvedNames ?? []),
        JSON.stringify(r.involvedCompanyIds ?? []),
        JSON.stringify(r.involvedCompanyNames ?? []),
        JSON.stringify(r.involvedCompanyNames ?? []),
        JSON.stringify(r.staffInvolvedNames ?? []),
        JSON.stringify(r.dataQualityFlags ?? []),
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7}::jsonb,$${b + 8}::jsonb,$${b + 9}::jsonb,$${b + 10}::jsonb,$${b + 11}::jsonb,$${b + 12}::jsonb,$${b + 13},$${b + 13})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_activities (
        id, activity_title, category, description, interaction_on,
        contacts_involved_count, contacts_involved_json,
        involved_company_ids_json, involved_company_names_json, companies_involved_json,
        staff_involved_json, data_quality_flags, last_seen_at, updated_at
      ) VALUES ${tuples.join(',')}
      ON CONFLICT (id) DO UPDATE SET
        activity_title = EXCLUDED.activity_title,
        category = EXCLUDED.category,
        description = EXCLUDED.description,
        interaction_on = EXCLUDED.interaction_on,
        contacts_involved_count = EXCLUDED.contacts_involved_count,
        contacts_involved_json = EXCLUDED.contacts_involved_json,
        involved_company_ids_json = EXCLUDED.involved_company_ids_json,
        involved_company_names_json = EXCLUDED.involved_company_names_json,
        companies_involved_json = EXCLUDED.companies_involved_json,
        staff_involved_json = EXCLUDED.staff_involved_json,
        data_quality_flags = EXCLUDED.data_quality_flags,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlProjectsBatchPg(pool: Pool, rows: NexlProjectRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 18;
      vals.push(
        r.id,
        r.title,
        r.workspaceTypeLabel,
        r.teamMembersCount,
        r.namedMemberCount,
        r.firmWide,
        r.apiEnabled,
        r.readOnly,
        r.nexlApps,
        r.primaryOwnerId,
        r.primaryOwnerName,
        r.createdById,
        r.createdByEmail,
        r.createdByName,
        r.createdByTitle,
        r.createdAt,
        r.updatedAt,
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18},$${b + 18})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_projects (
        id, title, workspace_type_label, team_members_count, named_member_count,
        firm_wide, api_enabled, read_only, nexl_apps, primary_owner_id, primary_owner_name,
        created_by_id, created_by_email, created_by_name, created_by_title,
        source_created_at, source_updated_at, last_seen_at, updated_at
      ) VALUES ${tuples.join(',')}
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        workspace_type_label = EXCLUDED.workspace_type_label,
        team_members_count = EXCLUDED.team_members_count,
        named_member_count = EXCLUDED.named_member_count,
        firm_wide = EXCLUDED.firm_wide,
        api_enabled = EXCLUDED.api_enabled,
        read_only = EXCLUDED.read_only,
        nexl_apps = EXCLUDED.nexl_apps,
        primary_owner_id = EXCLUDED.primary_owner_id,
        primary_owner_name = EXCLUDED.primary_owner_name,
        created_by_id = EXCLUDED.created_by_id,
        created_by_email = EXCLUDED.created_by_email,
        created_by_name = EXCLUDED.created_by_name,
        created_by_title = EXCLUDED.created_by_title,
        source_created_at = EXCLUDED.source_created_at,
        source_updated_at = EXCLUDED.source_updated_at,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlMeetingsBatchPg(pool: Pool, rows: NexlMeetingRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 16;
      vals.push(
        r.id,
        r.title,
        r.displayTitle,
        r.startTime,
        r.endTime,
        r.isCancelled,
        r.sourceEventRefHash,
        r.organizerId,
        r.organizerEmail,
        r.organizerName,
        r.organizerTitle,
        r.associatedContactsCount,
        JSON.stringify(r.associatedContactNames ?? []),
        JSON.stringify(r.associatedCompanyIds ?? []),
        JSON.stringify(r.associatedCompanyNames ?? []),
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13}::jsonb,$${b + 14}::jsonb,$${b + 15}::jsonb,$${b + 15}::jsonb,$${b + 16},$${b + 16})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_meetings (
        id, title, display_title, start_time, end_time, is_cancelled, source_event_ref_enc,
        organizer_id, organizer_email, organizer_name, organizer_title,
        associated_contacts_count, associated_contacts_json,
        associated_company_ids_json, associated_company_names_json, associated_companies_json,
        last_seen_at, updated_at
      ) VALUES ${tuples.join(',')}
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        display_title = EXCLUDED.display_title,
        start_time = EXCLUDED.start_time,
        end_time = EXCLUDED.end_time,
        is_cancelled = EXCLUDED.is_cancelled,
        source_event_ref_enc = EXCLUDED.source_event_ref_enc,
        organizer_id = EXCLUDED.organizer_id,
        organizer_email = EXCLUDED.organizer_email,
        organizer_name = EXCLUDED.organizer_name,
        organizer_title = EXCLUDED.organizer_title,
        associated_contacts_count = EXCLUDED.associated_contacts_count,
        associated_contacts_json = EXCLUDED.associated_contacts_json,
        associated_company_ids_json = EXCLUDED.associated_company_ids_json,
        associated_company_names_json = EXCLUDED.associated_company_names_json,
        associated_companies_json = EXCLUDED.associated_companies_json,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlRelationshipPartnersBatchPg(
  pool: Pool,
  rows: NexlRelationshipPartnerRecord[]
): Promise<void> {
  if (rows.length === 0) return;
  await ensureNexlTablesPg(pool);
  const CHUNK = 100;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const tuples = slice.map((r, idx) => {
      const b = idx * 12;
      vals.push(
        r.id,
        r.companyId,
        r.companyName,
        r.companyDomain,
        r.employeeId,
        r.employeeName,
        r.employeeEmail,
        r.employeeTitle,
        r.interactionsTotal,
        r.lastInteractionAt,
        r.discardedAt,
        r.lastSeenAt
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 12})`;
    });
    await pool.query(
      `INSERT INTO public.nexl_relationship_partners (
        id, company_id, company_name, company_domain, employee_id, employee_name, employee_email, employee_title,
        interactions_total, last_interaction_at, discarded_at, last_seen_at, updated_at
      ) VALUES ${tuples.join(',')}
      ON CONFLICT (id) DO UPDATE SET
        company_id = EXCLUDED.company_id,
        company_name = EXCLUDED.company_name,
        company_domain = EXCLUDED.company_domain,
        employee_id = EXCLUDED.employee_id,
        employee_name = EXCLUDED.employee_name,
        employee_email = EXCLUDED.employee_email,
        employee_title = EXCLUDED.employee_title,
        interactions_total = EXCLUDED.interactions_total,
        last_interaction_at = EXCLUDED.last_interaction_at,
        discarded_at = EXCLUDED.discarded_at,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = EXCLUDED.updated_at`,
      vals
    );
  }
}

export async function upsertNexlCheckpointFullPg(pool: Pool, cp: NexlSyncCheckpoint): Promise<void> {
  await ensureNexlTablesPg(pool);
  await pool.query(
    `INSERT INTO public.nexl_sync_checkpoints (
      entity_name, status, last_page_synced, total_pages, total_entries, rows_stored,
      last_request_id, last_error, last_synced_at,
      high_watermark_at, last_total_entries, last_synced_mode, last_delta_new_or_updated, last_delta_run_at,
      updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, timezone('utc', now()))
    ON CONFLICT (entity_name) DO UPDATE SET
      status = EXCLUDED.status,
      last_page_synced = EXCLUDED.last_page_synced,
      total_pages = EXCLUDED.total_pages,
      total_entries = EXCLUDED.total_entries,
      rows_stored = EXCLUDED.rows_stored,
      last_request_id = EXCLUDED.last_request_id,
      last_error = EXCLUDED.last_error,
      last_synced_at = EXCLUDED.last_synced_at,
      high_watermark_at = COALESCE(EXCLUDED.high_watermark_at, public.nexl_sync_checkpoints.high_watermark_at),
      last_total_entries = COALESCE(EXCLUDED.last_total_entries, public.nexl_sync_checkpoints.last_total_entries),
      last_synced_mode = COALESCE(EXCLUDED.last_synced_mode, public.nexl_sync_checkpoints.last_synced_mode),
      last_delta_new_or_updated = COALESCE(EXCLUDED.last_delta_new_or_updated, public.nexl_sync_checkpoints.last_delta_new_or_updated),
      last_delta_run_at = COALESCE(EXCLUDED.last_delta_run_at, public.nexl_sync_checkpoints.last_delta_run_at),
      updated_at = EXCLUDED.updated_at`,
    [
      cp.entityName,
      cp.status,
      cp.lastPageSynced,
      cp.totalPages,
      cp.totalEntries,
      cp.rowsStored,
      cp.lastRequestId,
      cp.lastError,
      cp.lastSyncedAt,
      cp.highWatermarkAt ?? null,
      cp.lastTotalEntries ?? null,
      cp.lastSyncedMode ?? null,
      cp.lastDeltaNewOrUpdated ?? null,
      cp.lastDeltaRunAt ?? null,
    ]
  );
}

function isoOrNull(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim();
  return s || null;
}

function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
}

export async function loadNexlTablesFromDb(pool: Pool): Promise<{
  companies: NexlCompanyRecord[];
  employees: NexlEmployeeRecord[];
  contacts: NexlContactRecord[];
  opportunities: NexlOpportunityRecord[];
  activities: NexlActivityRecord[];
  projects: NexlProjectRecord[];
  meetings: NexlMeetingRecord[];
  relationshipPartners: NexlRelationshipPartnerRecord[];
  checkpoints: Partial<Record<NexlCollectionName, NexlSyncCheckpoint>>;
}> {
  await ensureNexlTablesPg(pool);
  const [compRes, empRes, contRes, oppRes, actRes, projRes, mtgRes, relRes, cpRes] = await Promise.all([
    pool.query('SELECT * FROM public.nexl_companies'),
    pool.query('SELECT * FROM public.nexl_employees'),
    pool.query('SELECT * FROM public.nexl_contacts'),
    pool.query('SELECT * FROM public.nexl_opportunities'),
    pool.query('SELECT * FROM public.nexl_activities'),
    pool.query('SELECT * FROM public.nexl_projects'),
    pool.query('SELECT * FROM public.nexl_meetings'),
    pool.query('SELECT * FROM public.nexl_relationship_partners'),
    pool.query('SELECT * FROM public.nexl_sync_checkpoints'),
  ]);

  const companies: NexlCompanyRecord[] = compRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    domain: r.domain ? String(r.domain) : null,
    openOpportunityCount: typeof r.open_opportunity_count === 'number' ? r.open_opportunity_count : null,
    website: r.website ? String(r.website) : null,
    description: r.description ? String(r.description) : null,
    numberOfEmployees: typeof r.number_of_employees === 'number' ? r.number_of_employees : null,
    linkedinUrl: r.linkedin_url ? String(r.linkedin_url) : null,
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const employees: NexlEmployeeRecord[] = empRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    email: r.email ? String(r.email) : null,
    displayName: r.display_name ? String(r.display_name) : null,
    firstName: r.first_name ? String(r.first_name) : null,
    lastName: r.last_name ? String(r.last_name) : null,
    jobTitle: r.job_title ? String(r.job_title) : null,
    departmentName: r.department_name ? String(r.department_name) : null,
    officeName: r.office_name ? String(r.office_name) : null,
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const contacts: NexlContactRecord[] = contRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    personId: r.person_id ? String(r.person_id) : null,
    primaryEmail: r.primary_email ? String(r.primary_email) : null,
    displayName: r.display_name ? String(r.display_name) : null,
    firstName: r.first_name ? String(r.first_name) : null,
    lastName: r.last_name ? String(r.last_name) : null,
    jobTitle: r.job_title ? String(r.job_title) : null,
    department: r.department ? String(r.department) : null,
    office: r.office ? String(r.office) : null,
    linkedinUrl: r.linkedin_url ? String(r.linkedin_url) : null,
    isArchived: Boolean(r.is_archived),
    isKeyContact: Boolean(r.is_key_contact),
    companyIds: strArr(r.company_ids_json),
    companyNames: strArr(r.company_names_json),
    contactTypes: strArr(r.contact_types_json),
    sourceCreatedAt: isoOrNull(r.source_created_at),
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const opportunities: NexlOpportunityRecord[] = oppRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    trackingNumber: r.tracking_number ? String(r.tracking_number) : null,
    title: r.title ? String(r.title) : null,
    date: isoOrNull(r.opp_date),
    createdAt: isoOrNull(r.source_created_at),
    updatedAt: isoOrNull(r.source_updated_at),
    companyId: r.company_id ? String(r.company_id) : null,
    companyName: r.company_name ? String(r.company_name) : null,
    companyDomain: r.company_domain ? String(r.company_domain) : null,
    assignedToId: r.assigned_to_id ? String(r.assigned_to_id) : null,
    assignedToName: r.assigned_to_name ? String(r.assigned_to_name) : null,
    assignedToEmail: r.assigned_to_email ? String(r.assigned_to_email) : null,
    assignedToTitle: null,
    proposedFeeCents: r.proposed_fee_cents ? String(r.proposed_fee_cents) : null,
    proposedFeeFormatted: r.proposed_fee_formatted ? String(r.proposed_fee_formatted) : null,
    currencyCode: r.currency_code ? String(r.currency_code) : null,
    currencyName: r.currency_name ? String(r.currency_name) : null,
    currencySymbol: r.currency_symbol ? String(r.currency_symbol) : null,
    currencyExponent: typeof r.currency_exponent === 'number' ? r.currency_exponent : null,
    statusId: r.status_id ? String(r.status_id) : null,
    statusName: r.status_name ? String(r.status_name) : null,
    statusOutcome: r.status_outcome ? String(r.status_outcome) : null,
    statusPosition: typeof r.status_position === 'number' ? r.status_position : null,
    statusStarting: typeof r.status_starting === 'boolean' ? r.status_starting : null,
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const activities: NexlActivityRecord[] = actRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    activityTitle: r.activity_title ? String(r.activity_title) : null,
    category: r.category ? String(r.category) : null,
    description: r.description ? String(r.description) : null,
    interactionOn: isoOrNull(r.interaction_on),
    contactsInvolvedCount:
      typeof r.contacts_involved_count === 'number' && r.contacts_involved_count > 0
        ? r.contacts_involved_count
        : strArr(r.contacts_involved_json).length,
    contactsInvolvedNames: strArr(r.contacts_involved_json),
    involvedCompanyIds: strArr(r.involved_company_ids_json),
    involvedCompanyNames:
      strArr(r.involved_company_names_json).length > 0
        ? strArr(r.involved_company_names_json)
        : strArr(r.companies_involved_json),
    staffInvolvedNames: strArr(r.staff_involved_json),
    dataQualityFlags: strArr(r.data_quality_flags),
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const projects: NexlProjectRecord[] = projRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    title: String(r.title ?? r.id),
    workspaceTypeLabel: r.workspace_type_label ? String(r.workspace_type_label) : null,
    teamMembersCount: typeof r.team_members_count === 'number' ? r.team_members_count : null,
    namedMemberCount: typeof r.named_member_count === 'number' ? r.named_member_count : null,
    firmWide: typeof r.firm_wide === 'boolean' ? r.firm_wide : null,
    apiEnabled: typeof r.api_enabled === 'boolean' ? r.api_enabled : null,
    readOnly: typeof r.read_only === 'boolean' ? r.read_only : null,
    nexlApps: typeof r.nexl_apps === 'boolean' ? r.nexl_apps : null,
    primaryOwnerId: r.primary_owner_id ? String(r.primary_owner_id) : null,
    primaryOwnerName: r.primary_owner_name ? String(r.primary_owner_name) : null,
    createdById: r.created_by_id ? String(r.created_by_id) : null,
    createdByEmail: r.created_by_email ? String(r.created_by_email) : null,
    createdByName: r.created_by_name ? String(r.created_by_name) : null,
    createdByTitle: r.created_by_title ? String(r.created_by_title) : null,
    createdAt: isoOrNull(r.source_created_at),
    updatedAt: isoOrNull(r.source_updated_at),
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const meetings: NexlMeetingRecord[] = mtgRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    title: r.title ? String(r.title) : null,
    displayTitle: r.display_title ? String(r.display_title) : null,
    startTime: isoOrNull(r.start_time),
    endTime: isoOrNull(r.end_time),
    isCancelled: Boolean(r.is_cancelled),
    sourceEventRefHash: r.source_event_ref_enc ? String(r.source_event_ref_enc) : null,
    organizerId: r.organizer_id ? String(r.organizer_id) : null,
    organizerEmail: r.organizer_email ? String(r.organizer_email) : null,
    organizerName: r.organizer_name ? String(r.organizer_name) : null,
    organizerTitle: r.organizer_title ? String(r.organizer_title) : null,
    associatedContactsCount:
      typeof r.associated_contacts_count === 'number' && r.associated_contacts_count > 0
        ? r.associated_contacts_count
        : strArr(r.associated_contacts_json).length,
    associatedContactNames: strArr(r.associated_contacts_json),
    associatedCompanyIds: strArr(r.associated_company_ids_json),
    associatedCompanyNames:
      strArr(r.associated_company_names_json).length > 0
        ? strArr(r.associated_company_names_json)
        : strArr(r.associated_companies_json),
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const relationshipPartners: NexlRelationshipPartnerRecord[] = relRes.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    companyId: r.company_id ? String(r.company_id) : null,
    companyName: r.company_name ? String(r.company_name) : null,
    companyDomain: r.company_domain ? String(r.company_domain) : null,
    employeeId: r.employee_id ? String(r.employee_id) : null,
    employeeName: r.employee_name ? String(r.employee_name) : null,
    employeeEmail: r.employee_email ? String(r.employee_email) : null,
    employeeTitle: r.employee_title ? String(r.employee_title) : null,
    interactionsTotal: typeof r.interactions_total === 'number' ? r.interactions_total : null,
    lastInteractionAt: isoOrNull(r.last_interaction_at),
    discardedAt: isoOrNull(r.discarded_at),
    lastSeenAt: isoOrNull(r.last_seen_at) ?? new Date().toISOString(),
  }));

  const checkpoints: Partial<Record<NexlCollectionName, NexlSyncCheckpoint>> = {};
  for (const r of cpRes.rows as Array<Record<string, unknown>>) {
    const name = String(r.entity_name) as NexlCollectionName;
    checkpoints[name] = {
      entityName: name,
      status: String(r.status ?? 'idle') as NexlSyncCheckpoint['status'],
      lastPageSynced: typeof r.last_page_synced === 'number' ? r.last_page_synced : 0,
      totalPages: typeof r.total_pages === 'number' ? r.total_pages : null,
      totalEntries: typeof r.total_entries === 'number' ? r.total_entries : null,
      rowsStored: typeof r.rows_stored === 'number' ? r.rows_stored : 0,
      lastRequestId: r.last_request_id ? String(r.last_request_id) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      lastSyncedAt: isoOrNull(r.last_synced_at),
      highWatermarkAt: isoOrNull(r.high_watermark_at),
      lastTotalEntries: typeof r.last_total_entries === 'number' ? r.last_total_entries : null,
      lastSyncedMode: r.last_synced_mode === 'delta' ? 'delta' : r.last_synced_mode === 'full' ? 'full' : undefined,
      lastDeltaNewOrUpdated: typeof r.last_delta_new_or_updated === 'number' ? r.last_delta_new_or_updated : null,
      lastDeltaRunAt: isoOrNull(r.last_delta_run_at),
    };
  }

  return {
    companies,
    employees,
    contacts,
    opportunities,
    activities,
    projects,
    meetings,
    relationshipPartners,
    checkpoints,
  };
}

export type NexlDetailEntityType =
  | 'company'
  | 'contact'
  | 'opportunity'
  | 'project'
  | 'activity'
  | 'meeting';

const DETAIL_TABLE_MAP: Record<NexlDetailEntityType, { table: string; jsonCol: string }> = {
  company: { table: 'public.nexl_companies', jsonCol: 'meta_json' },
  contact: { table: 'public.nexl_contacts', jsonCol: 'extra_json' },
  opportunity: { table: 'public.nexl_opportunities', jsonCol: 'extra_json' },
  project: { table: 'public.nexl_projects', jsonCol: 'extra_json' },
  activity: { table: 'public.nexl_activities', jsonCol: 'extra_json' },
  meeting: { table: 'public.nexl_meetings', jsonCol: 'extra_json' },
};

export async function saveNexlDetailEnrichmentPg(
  pool: Pool,
  entity: NexlDetailEntityType,
  id: string,
  enrichment: {
    enrichedAt: string;
    sourceQuery: string | null;
    fields: Record<string, unknown>;
  }
): Promise<boolean> {
  const cfg = DETAIL_TABLE_MAP[entity];
  if (!cfg || !id) return false;
  await ensureNexlTablesPg(pool);
  const res = await pool.query(
    `UPDATE ${cfg.table}
        SET ${cfg.jsonCol} = COALESCE(${cfg.jsonCol}, '{}'::jsonb) || $2::jsonb,
            updated_at = timezone('utc', now())
      WHERE id = $1`,
    [
      id,
      JSON.stringify({
        detailEnrichment: {
          enrichedAt: enrichment.enrichedAt,
          sourceQuery: enrichment.sourceQuery,
          fields: enrichment.fields,
        },
      }),
    ]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function loadNexlDetailEnrichmentPg(
  pool: Pool,
  entity: NexlDetailEntityType,
  id: string
): Promise<{
  enrichedAt: string | null;
  sourceQuery: string | null;
  fields: Record<string, unknown>;
} | null> {
  const cfg = DETAIL_TABLE_MAP[entity];
  if (!cfg || !id) return null;
  await ensureNexlTablesPg(pool);
  const res = await pool.query<{ payload: Record<string, unknown> | null }>(
    `SELECT ${cfg.jsonCol} AS payload FROM ${cfg.table} WHERE id = $1 LIMIT 1`,
    [id]
  );
  const raw = res.rows[0]?.payload;
  if (!raw || typeof raw !== 'object') return null;
  const de = (raw as Record<string, unknown>).detailEnrichment;
  if (!de || typeof de !== 'object') return null;
  const obj = de as Record<string, unknown>;
  return {
    enrichedAt: isoOrNull(obj.enrichedAt),
    sourceQuery: obj.sourceQuery ? String(obj.sourceQuery) : null,
    fields: obj.fields && typeof obj.fields === 'object' ? (obj.fields as Record<string, unknown>) : {},
  };
}

export interface NexlWhoKnowsDbRow {
  id: string;
  targetEntity: 'contact' | 'company';
  targetId: string;
  contactUid: string | null;
  companyUid: string | null;
  connectionCategory: 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY';
  entryId: string;
  personName: string | null;
  personEmail: string | null;
  personTitle: string | null;
  companyName: string | null;
  interactionsCount: number | null;
  lastInteractionAt: string | null;
  rawFields: Record<string, unknown>;
  fetchedAt: string;
}

export async function replaceNexlWhoKnowsForTargetPg(
  pool: Pool,
  targetEntity: 'contact' | 'company',
  targetId: string,
  connectionCategory: 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY',
  rows: NexlWhoKnowsDbRow[]
): Promise<void> {
  await ensureNexlTablesPg(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM public.nexl_who_knows
        WHERE target_entity = $1 AND target_id = $2 AND connection_category = $3`,
      [targetEntity, targetId, connectionCategory]
    );
    const CHUNK = 100;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const slice = rows.slice(i, i + CHUNK);
      const vals: unknown[] = [];
      const tuples = slice.map((r, idx) => {
        const b = idx * 15;
        vals.push(
          r.id,
          r.targetEntity,
          r.targetId,
          r.contactUid,
          r.companyUid,
          r.connectionCategory,
          r.entryId,
          r.personName,
          r.personEmail,
          r.personTitle,
          r.companyName,
          r.interactionsCount,
          r.lastInteractionAt,
          JSON.stringify(r.rawFields ?? {}),
          r.fetchedAt
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13},$${b + 14}::jsonb,$${b + 15},$${b + 15})`;
      });
      await client.query(
        `INSERT INTO public.nexl_who_knows (
          id, target_entity, target_id, contact_uid, company_uid, connection_category, entry_id,
          person_name, person_email, person_title, company_name, interactions_count, last_interaction_at,
          raw_fields_json, fetched_at, updated_at
        ) VALUES ${tuples.join(',')}
        ON CONFLICT (id) DO UPDATE SET
          person_name = EXCLUDED.person_name,
          person_email = EXCLUDED.person_email,
          person_title = EXCLUDED.person_title,
          company_name = EXCLUDED.company_name,
          interactions_count = EXCLUDED.interactions_count,
          last_interaction_at = EXCLUDED.last_interaction_at,
          raw_fields_json = EXCLUDED.raw_fields_json,
          fetched_at = EXCLUDED.fetched_at,
          updated_at = EXCLUDED.updated_at`,
        vals
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function loadNexlWhoKnowsPg(
  pool: Pool,
  targetEntity: 'contact' | 'company',
  targetId: string,
  connectionCategory?: 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY'
): Promise<NexlWhoKnowsDbRow[]> {
  await ensureNexlTablesPg(pool);
  const res = connectionCategory
    ? await pool.query(
        `SELECT * FROM public.nexl_who_knows
          WHERE target_entity = $1 AND target_id = $2 AND connection_category = $3
          ORDER BY COALESCE(interactions_count, 0) DESC, last_interaction_at DESC NULLS LAST, person_name ASC NULLS LAST`,
        [targetEntity, targetId, connectionCategory]
      )
    : await pool.query(
        `SELECT * FROM public.nexl_who_knows
          WHERE target_entity = $1 AND target_id = $2
          ORDER BY connection_category ASC, COALESCE(interactions_count, 0) DESC, last_interaction_at DESC NULLS LAST`,
        [targetEntity, targetId]
      );
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    targetEntity: (r.target_entity === 'company' ? 'company' : 'contact') as 'contact' | 'company',
    targetId: String(r.target_id),
    contactUid: r.contact_uid ? String(r.contact_uid) : null,
    companyUid: r.company_uid ? String(r.company_uid) : null,
    connectionCategory: (['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'].includes(String(r.connection_category))
      ? String(r.connection_category)
      : 'EMPLOYEES') as 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY',
    entryId: String(r.entry_id),
    personName: r.person_name ? String(r.person_name) : null,
    personEmail: r.person_email ? String(r.person_email) : null,
    personTitle: r.person_title ? String(r.person_title) : null,
    companyName: r.company_name ? String(r.company_name) : null,
    interactionsCount: typeof r.interactions_count === 'number' ? r.interactions_count : null,
    lastInteractionAt: isoOrNull(r.last_interaction_at),
    rawFields: r.raw_fields_json && typeof r.raw_fields_json === 'object' ? (r.raw_fields_json as Record<string, unknown>) : {},
    fetchedAt: isoOrNull(r.fetched_at) ?? new Date().toISOString(),
  }));
}

export async function countNexlWhoKnowsPg(pool: Pool): Promise<number> {
  await ensureNexlTablesPg(pool);
  const res = await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM public.nexl_who_knows`);
  return typeof res.rows[0]?.c === 'number' ? res.rows[0].c : 0;
}
