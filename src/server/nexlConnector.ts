import { redactAllSecrets } from './cryptoVault.ts';

/**
 * NEXL GraphQL Read-Only Connector
 * Source: NEXL Postman Integration Reference (Tests 01-53, 25-26 Dec 2026)
 *
 * Security rules:
 *  - Server-side secrets only: NEXL_BASE_URL & NEXL_API_KEY (preserved as entered).
 *  - Strictly read-only GraphQL queries (mutations explicitly rejected).
 *  - Redacts Authorization / Bearer / API key values from all errors and logs.
 *  - Allows HTTPS to verified *.nexl.cloud hosts (prevents SSRF).
 */

const DEFAULT_NEXL_BASE_URL = 'https://eu.nexl.cloud/api/graphql';
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_RETRIES = 3;

function cleanEnv(val?: string): string {
  const t = (val ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function getNormalizedNexlApiKey(): string {
  const raw = cleanEnv(process.env.NEXL_API_KEY);
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function getNormalizedNexlBaseUrl(): string {
  const raw = cleanEnv(process.env.NEXL_BASE_URL) || DEFAULT_NEXL_BASE_URL;
  try {
    const parsed = new URL(raw);
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/api/graphql';
      return parsed.toString();
    }
  } catch {
    // Keep raw for hostAllowed check to fail closed
  }
  return raw;
}

export function getNexlConfigStatus(): {
  configured: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  hostAllowed: boolean;
  regionNote: string;
} {
  const rawUrl = getNormalizedNexlBaseUrl();
  const apiKey = getNormalizedNexlApiKey();
  let hostAllowed = false;
  try {
    const parsed = new URL(rawUrl);
    hostAllowed =
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'nexl.cloud' || parsed.hostname.endsWith('.nexl.cloud'));
  } catch {
    hostAllowed = false;
  }
  return {
    configured: Boolean(apiKey) && hostAllowed,
    baseUrl: rawUrl,
    hasApiKey: Boolean(apiKey),
    hostAllowed,
    regionNote: rawUrl.includes('eu.nexl.cloud')
      ? 'EU tenancy (eu.nexl.cloud) — UAE PDPL cross-border safeguards apply'
      : 'Configured NEXL GraphQL endpoint',
  };
}

export interface NexlGraphQlResult<T = Record<string, unknown>> {
  ok: boolean;
  httpStatus: number;
  requestId: string | null;
  executionTimeSec: number | null;
  timestampUtc: string;
  data?: T;
  errorMessage?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertReadOnlyQuery(query: string): void {
  const stripped = query.replace(/#.*$/gm, '').trim();
  if (/\bmutation\b/i.test(stripped) || /\bsubscription\b/i.test(stripped)) {
    throw new Error('Blocked non-read-only GraphQL operation. NEXL connector permits queries only.');
  }
}

export async function executeNexlQuery<T = Record<string, unknown>>(params: {
  query: string;
  variables?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<NexlGraphQlResult<T>> {
  assertReadOnlyQuery(params.query);
  const cfg = getNexlConfigStatus();
  const apiKey = getNormalizedNexlApiKey();
  const timestampUtc = new Date().toISOString();

  if (!cfg.hostAllowed) {
    return {
      ok: false,
      httpStatus: 0,
      requestId: null,
      executionTimeSec: null,
      timestampUtc,
      errorMessage: 'NEXL_BASE_URL must use https:// and point to an allowed *.nexl.cloud host.',
    };
  }
  if (!apiKey) {
    return {
      ok: false,
      httpStatus: 0,
      requestId: null,
      executionTimeSec: null,
      timestampUtc,
      errorMessage: 'NEXL_API_KEY is not configured in server secrets.',
    };
  }

  let lastResult: NexlGraphQlResult<T> = {
    ok: false,
    httpStatus: 0,
    requestId: null,
    executionTimeSec: null,
    timestampUtc,
    errorMessage: 'Request failed before execution.',
  };

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(cfg.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query: params.query,
          ...(params.variables ? { variables: params.variables } : {}),
        }),
        signal: controller.signal,
      });

      const requestId = res.headers.get('x-request-id') || null;
      const rawText = await res.text();
      let parsed: {
        data?: T;
        errors?: Array<{ message?: string }>;
        meta?: { execution_time?: number };
      } | null = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }

      const executionTimeSec =
        typeof parsed?.meta?.execution_time === 'number' ? parsed.meta.execution_time : null;
      const gqlError =
        Array.isArray(parsed?.errors) && parsed.errors.length > 0
          ? parsed.errors.map((e) => e.message || 'GraphQL error').join(' | ')
          : null;

      if (res.ok && !gqlError && parsed?.data !== undefined) {
        return {
          ok: true,
          httpStatus: res.status,
          requestId,
          executionTimeSec,
          timestampUtc: new Date().toISOString(),
          data: parsed.data,
        };
      }

      const msg = redactAllSecrets(
        gqlError || `NEXL HTTP ${res.status}${parsed ? '' : ' (non-JSON response)'}`,
        [apiKey]
      );
      lastResult = {
        ok: false,
        httpStatus: res.status,
        requestId,
        executionTimeSec,
        timestampUtc: new Date().toISOString(),
        errorMessage: msg,
      };

      // Retry only transient rate-limit / gateway statuses
      if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < MAX_RETRIES - 1) {
        const retryAfter = Number.parseInt(res.headers.get('retry-after') || '', 10);
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : 1200 * (attempt + 1);
        await sleep(waitMs);
        continue;
      }
      return lastResult;
    } catch (err) {
      const safeErr = redactAllSecrets((err as Error).message || 'Network timeout', [apiKey]);
      lastResult = {
        ok: false,
        httpStatus: 0,
        requestId: null,
        executionTimeSec: null,
        timestampUtc: new Date().toISOString(),
        errorMessage: safeErr,
      };
      if (attempt < MAX_RETRIES - 1) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return lastResult;
}

export async function testNexlConnection(): Promise<NexlGraphQlResult<{ __typename?: string; _typename?: string }>> {
  const primary = await executeNexlQuery<{ __typename?: string; _typename?: string }>({
    query: 'query { __typename }',
    timeoutMs: 12_000,
  });
  if (primary.ok || !primary.errorMessage || !/__typename/i.test(primary.errorMessage)) {
    return primary;
  }
  return executeNexlQuery<{ __typename?: string; _typename?: string }>({
    query: 'query { _typename }',
    timeoutMs: 12_000,
  });
}

/**
 * Ready-to-run vendor probe for `whoKnows` (Tests 52 & 53 currently return HTTP 500).
 * Keeps the API ready so IT Admin can verify with 1 click once NEXL fixes the resolver.
 */
export async function probeNexlWhoKnows(): Promise<NexlGraphQlResult<{ whoKnows: { __typename?: string; pageInfo?: { totalEntries?: number; totalPages?: number } } }>> {
  const primary = await executeNexlQuery<{ whoKnows: { __typename?: string; pageInfo?: { totalEntries?: number; totalPages?: number } } }>({
    query: 'query { whoKnows(page: 1, perPage: 1) { __typename pageInfo { totalEntries totalPages } } }',
    timeoutMs: 12_000,
  });
  if (primary.ok || !primary.errorMessage || !/__typename/i.test(primary.errorMessage)) {
    return primary;
  }
  return executeNexlQuery({
    query: 'query { whoKnows(page: 1, perPage: 1) { _typename pageInfo { totalEntries totalPages } } }',
    timeoutMs: 12_000,
  });
}

export async function fetchNexlContactsPage(page: number, perPage: number) {
  return executeNexlQuery<{
    contacts: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      contacts(page: $page, perPage: $perPage) {
        entries {
          id
          personId
          primaryEmail
          isArchived
          isKeyContact
          createdAt
          info {
            displayName
            firstName
            lastName
            jobTitle
            department
            office
            linkedinUrl
          }
          companies {
            id
            domain
            openOpportunityCount
            info {
              name
              website
              description
              numberOfEmployees
              linkedinUrl
            }
          }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}

export async function fetchNexlActivitiesPage(page: number, perPage: number) {
  return executeNexlQuery<{
    keyActivities: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      keyActivities(page: $page, perPage: $perPage) {
        entries {
          id
          activityTitle
          category
          description
          interactionOn
          contactsInvolved {
            id
            primaryEmail
            info { displayName jobTitle }
          }
          involvedCompanies {
            id
            domain
            info { name }
          }
          staffInvolved {
            id
            email
            info { displayName jobTitle department office }
          }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}

export async function fetchNexlOpportunitiesPage(page: number, perPage: number) {
  return executeNexlQuery<{
    opportunitiesForGrid: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      opportunitiesForGrid(page: $page, perPage: $perPage) {
        entries {
          id
          trackingNumber
          title
          date
          createdAt
          updatedAt
          company {
            id
            name
            domain
          }
          assignedTo {
            id
            firstName
            lastName
            email
            jobTitle
            departmentName
            officeName
          }
          proposedFeeAmount {
            cents
            format
            currency {
              isoCode
              name
              symbol
              exponent
            }
          }
          customStatus {
            id
            name
            outcome
            position
            startingStatus
          }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}

export async function fetchNexlProjectsPage(page: number, perPage: number) {
  return executeNexlQuery<{
    projects: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      projects(page: $page, perPage: $perPage) {
        entries {
          id
          title
          createdAt
          updatedAt
          workspaceTypeLabel
          teamMembersCount
          namedMemberCount
          firmWide
          apiEnabled
          readOnly
          nexlApps
          primaryOwner {
            id
            email
            info { displayName jobTitle }
          }
          createdBy {
            id
            email
            info { displayName jobTitle department office }
          }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}

export async function fetchNexlMeetingsPage(page: number, perPage: number) {
  return executeNexlQuery<{
    meetings: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      meetings(ownership: ALL, timeScope: ALL, order: START_TIME_DESC, page: $page, perPage: $perPage) {
        entries {
          id
          title
          displayTitle
          startTime
          endTime
          isCancelled
          sourceEventReference
          meetingOrganizer {
            id
            primaryEmail
            info { displayName jobTitle }
          }
          contacts {
            id
            primaryEmail
            info { displayName jobTitle }
          }
          companies {
            id
            domain
            info { name }
          }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}

// ---------------------------------------------------------------------------
// Relationship Intelligence Diagnostics & companyRelationshipPartners Support
// ---------------------------------------------------------------------------

/**
 * Diagnostic probe for whoKnows using a real contact email + explicit filter: {}
 * (official NEXL docs describe contactUid as ID or email).
 */
export async function probeNexlWhoKnowsWithEmail(contactEmail: string): Promise<
  NexlGraphQlResult<{
    whoKnows: {
      __typename?: string;
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>
> {
  const email = contactEmail.trim();
  const primary = await executeNexlQuery<{
    whoKnows: {
      __typename?: string;
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>({
    query: `query($contactUid: String) {
      whoKnows(contactUid: $contactUid, filter: {}, page: 1, perPage: 5) {
        pageInfo { totalEntries totalPages }
        entries { id numberOfInteractions lastInteraction }
      }
    }`,
    variables: { contactUid: email },
    timeoutMs: 12_000,
  });
  if (primary.ok || primary.httpStatus === 500 || (primary.errorMessage && /something has gone wrong/i.test(primary.errorMessage))) {
    return primary;
  }
  // Fallback minimal selection in case nested entry field names differ on tenant
  return executeNexlQuery({
    query: `query($contactUid: String) {
      whoKnows(contactUid: $contactUid, filter: {}, page: 1, perPage: 1) {
        __typename
        pageInfo { totalEntries totalPages }
      }
    }`,
    variables: { contactUid: email },
    timeoutMs: 12_000,
  });
}

let cachedPartnerSubfields: {
  checked: boolean;
  lastAtsFields: string[];
  totalsFields: string[];
} = { checked: false, lastAtsFields: [], totalsFields: [] };

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function introspectRelationshipPartnerSubfields(): Promise<{
  lastAtsFields: string[];
  totalsFields: string[];
}> {
  if (cachedPartnerSubfields.checked) {
    return {
      lastAtsFields: cachedPartnerSubfields.lastAtsFields,
      totalsFields: cachedPartnerSubfields.totalsFields,
    };
  }
  cachedPartnerSubfields.checked = true;
  try {
    const res = await executeNexlQuery<{
      __type?: {
        fields?: Array<{
          name?: string;
          type?: {
            name?: string;
            kind?: string;
            ofType?: { name?: string; kind?: string };
          };
        }>;
      };
    }>({
      query: `query {
        __type(name: "RelationshipPartner") {
          fields {
            name
            type { name kind ofType { name kind } }
          }
        }
      }`,
      timeoutMs: 8_000,
    });
    const fields = res.data?.__type?.fields ?? [];
    const pickTypeName = (fieldName: string): string | null => {
      const f = fields.find((x) => x.name === fieldName);
      return f?.type?.name || f?.type?.ofType?.name || null;
    };
    const fetchScalars = async (typeName: string | null): Promise<string[]> => {
      if (!typeName || !SAFE_FIELD_NAME.test(typeName)) return [];
      const tRes = await executeNexlQuery<{
        __type?: {
          fields?: Array<{
            name?: string;
            type?: { kind?: string; ofType?: { kind?: string } };
          }>;
        };
      }>({
        query: `query($name: String!) {
          __type(name: $name) {
            fields {
              name
              type { kind ofType { kind } }
            }
          }
        }`,
        variables: { name: typeName },
        timeoutMs: 8_000,
      });
      return (tRes.data?.__type?.fields ?? [])
        .filter((f) => {
          const kind = f.type?.kind === 'NON_NULL' ? f.type?.ofType?.kind : f.type?.kind;
          return (kind === 'SCALAR' || kind === 'ENUM') && f.name && SAFE_FIELD_NAME.test(f.name);
        })
        .map((f) => f.name as string)
        .slice(0, 12);
    };
    cachedPartnerSubfields.lastAtsFields = await fetchScalars(pickTypeName('interactionsLast'));
    cachedPartnerSubfields.totalsFields = await fetchScalars(pickTypeName('interactionsTotal'));
  } catch {
    // Non-fatal: caller falls back cleanly to core RelationshipPartner fields
  }
  return {
    lastAtsFields: cachedPartnerSubfields.lastAtsFields,
    totalsFields: cachedPartnerSubfields.totalsFields,
  };
}

export async function probeNexlRelationshipPartners(): Promise<
  NexlGraphQlResult<{
    companyRelationshipPartners: {
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>
> {
  const primary = await executeNexlQuery<{
    companyRelationshipPartners: {
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>({
    query: `query {
      companyRelationshipPartners(page: 1, perPage: 5) {
        pageInfo { totalEntries totalPages }
        entries {
          id
          discardedAt
          company { id name domain }
          employee { id email info { displayName jobTitle } }
        }
      }
    }`,
    timeoutMs: 12_000,
  });
  if (primary.ok || primary.httpStatus === 500 || (primary.errorMessage && /something has gone wrong/i.test(primary.errorMessage))) {
    return primary;
  }
  // Minimal fallback if nested field names differ on tenant schema
  return executeNexlQuery({
    query: `query {
      companyRelationshipPartners(page: 1, perPage: 1) {
        pageInfo { totalEntries totalPages }
      }
    }`,
    timeoutMs: 12_000,
  });
}

export async function fetchNexlRelationshipPartnersPage(page: number, perPage: number) {
  const sub = await introspectRelationshipPartnerSubfields();
  const lastSel = sub.lastAtsFields.length > 0 ? `interactionsLast { ${sub.lastAtsFields.join(' ')} }` : '';
  const totalSel = sub.totalsFields.length > 0 ? `interactionsTotal { ${sub.totalsFields.join(' ')} }` : '';
  const primary = await executeNexlQuery<{
    companyRelationshipPartners: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      companyRelationshipPartners(page: $page, perPage: $perPage) {
        entries {
          id
          discardedAt
          company { id name domain }
          employee { id email info { displayName jobTitle } }
          ${lastSel}
          ${totalSel}
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
  if (primary.ok || (!lastSel && !totalSel)) return primary;
  // Retry once without optional introspected interaction blocks if validation rejects one
  return executeNexlQuery<{
    companyRelationshipPartners: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      companyRelationshipPartners(page: $page, perPage: $perPage) {
        entries {
          id
          discardedAt
          company { id name domain }
          employee { id email info { displayName jobTitle } }
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
}
