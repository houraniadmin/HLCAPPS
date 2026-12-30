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
      ? 'EU tenancy (eu.nexl.cloud) - UAE PDPL cross-border safeguards apply'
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

export type NexlWhoKnowsCategory = 'EMPLOYEES' | 'COLLEAGUES' | 'THIRD_PARTY';

/**
 * NEXL team confirmed (28 Dec 2026): `whoKnows` requires `filter: { connectionCategory: EMPLOYEES | COLLEAGUES | THIRD_PARTY }`.
 * `portfolioDetailsColleagues` is unavailable (Portfolio feature disabled on tenant) and
 * `myContacts` returns 0 for integration accounts without personal contacts/emails.
 */
export async function probeNexlWhoKnows(
  category: NexlWhoKnowsCategory = 'EMPLOYEES'
): Promise<NexlGraphQlResult<{ whoKnows: { __typename?: string; pageInfo?: { totalEntries?: number; totalPages?: number } } }>> {
  const safeCategory: NexlWhoKnowsCategory = ['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'].includes(category)
    ? category
    : 'EMPLOYEES';
  const primary = await executeNexlQuery<{ whoKnows: { __typename?: string; pageInfo?: { totalEntries?: number; totalPages?: number } } }>({
    query: `query { whoKnows(filter: { connectionCategory: ${safeCategory} }, page: 1, perPage: 1) { __typename pageInfo { totalEntries totalPages } } }`,
    timeoutMs: 12_000,
  });
  if (primary.ok || !primary.errorMessage || !/__typename/i.test(primary.errorMessage)) {
    return primary;
  }
  return executeNexlQuery({
    query: `query { whoKnows(filter: { connectionCategory: ${safeCategory} }, page: 1, perPage: 1) { _typename pageInfo { totalEntries totalPages } } }`,
    timeoutMs: 12_000,
  });
}

let cachedContactTypeMeta: {
  checkedAt: number;
  fields: string[];
  selection: string;
} | null = null;

const CONTACT_TYPE_FIELD_RE =
  /(contactType|contact_type|^type$|^types$|categor|tag|tags|^list$|^lists$|contactList|segment|label|group|classification|relationshipType|tier|bucket|folder|collection|contactRole|source)/i;
const CONTACT_TYPE_SKIP_RE =
  /^(id|personId|primaryEmail|isArchived|isKeyContact|createdAt|updatedAt|company|companies|info|meetings|activities|keyActivities|opportunities|projects|whoKnows|__typename)$/i;

export function getCachedContactTypeFields(): string[] {
  return cachedContactTypeMeta?.fields ?? [];
}

async function introspectContactClassificationSelection(): Promise<{ fields: string[]; selection: string }> {
  if (cachedContactTypeMeta && Date.now() - cachedContactTypeMeta.checkedAt < 30 * 60_000) {
    return { fields: cachedContactTypeMeta.fields, selection: cachedContactTypeMeta.selection };
  }
  try {
    const { fields } = await introspectTypeFields('Contact');
    const discovered: string[] = [];
    const selectionParts: string[] = [];
    for (const f of fields) {
      if (!SAFE_FIELD_NAME.test(f.name) || EXCLUDED_DETAIL_FIELD_RE.test(f.name) || f.name.startsWith('__')) continue;
      if (CONTACT_TYPE_SKIP_RE.test(f.name) || !CONTACT_TYPE_FIELD_RE.test(f.name)) continue;
      if ((f.args ?? []).length > 0) continue;
      const u = unwrapNamedType(f.type);
      if (u.kind === 'SCALAR' || u.kind === 'ENUM') {
        discovered.push(f.name);
        selectionParts.push(f.name);
      } else if (u.name && (u.kind === 'OBJECT' || u.kind === 'INTERFACE')) {
        const sub = await introspectTypeFields(u.name);
        const subScalars = sub.fields
          .filter(
            (sf) =>
              SAFE_FIELD_NAME.test(sf.name) &&
              !EXCLUDED_DETAIL_FIELD_RE.test(sf.name) &&
              (sf.args ?? []).length === 0 &&
              /^(id|name|label|title|displayName|value|slug|category|type)$/i.test(sf.name) &&
              ['SCALAR', 'ENUM'].includes(unwrapNamedType(sf.type).kind ?? '')
          )
          .map((sf) => sf.name);
        if (subScalars.length > 0) {
          discovered.push(f.name);
          selectionParts.push(`${f.name} { ${subScalars.join(' ')} }`);
        }
      }
      if (selectionParts.length >= 12) break;
    }
    const selection = selectionParts.join('\n          ');
    cachedContactTypeMeta = { checkedAt: Date.now(), fields: discovered, selection };
    return { fields: discovered, selection };
  } catch {
    return { fields: [], selection: '' };
  }
}

export async function fetchNexlContactsPage(page: number, perPage: number) {
  const { selection: extraSelection } = await introspectContactClassificationSelection();
  const primary = await executeNexlQuery<{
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
          company {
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
          }${extraSelection ? `\n          ${extraSelection}` : ''}
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
  if (primary.ok || primary.httpStatus === 401 || primary.httpStatus === 403 || primary.httpStatus === 429) {
    return primary;
  }
  const msg = primary.errorMessage ?? '';
  if (!/field|cannot query|unknown|doesn't exist|validation/i.test(msg)) {
    return primary;
  }
  if (extraSelection) cachedContactTypeMeta = null;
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
          }
          company {
            id
            domain
            info {
              name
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
  const primary = await executeNexlQuery<{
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
  if (primary.ok) return primary;

  // Retry with lighter scalar fields if nested organizer/attendee expansions trigger HTTP 500 on integration accounts
  const scalarWithArgs = await executeNexlQuery<{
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
        }
        pageInfo {
          totalEntries
          totalPages
        }
      }
    }`,
    variables: { page, perPage },
  });
  if (scalarWithArgs.ok) return scalarWithArgs;

  // Final fallback without ownership/timeScope filters
  return executeNexlQuery<{
    meetings: {
      entries: Array<Record<string, unknown>>;
      pageInfo: { totalEntries?: number; totalPages?: number };
    };
  }>({
    query: `query($page: Int!, $perPage: Int!) {
      meetings(page: $page, perPage: $perPage) {
        entries {
          id
          title
          displayTitle
          startTime
          endTime
          isCancelled
          sourceEventReference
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
 * Diagnostic probe for whoKnows using a real contact email + required connectionCategory.
 * Official tenant behavior confirmed by NEXL (28 Dec 2026): filter.connectionCategory must be
 * EMPLOYEES, COLLEAGUES, or THIRD_PARTY.
 */
export async function probeNexlWhoKnowsWithEmail(
  contactEmail: string,
  category: NexlWhoKnowsCategory = 'EMPLOYEES'
): Promise<
  NexlGraphQlResult<{
    whoKnows: {
      __typename?: string;
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>
> {
  const email = contactEmail.trim();
  const safeCategory: NexlWhoKnowsCategory = ['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'].includes(category)
    ? category
    : 'EMPLOYEES';
  const primary = await executeNexlQuery<{
    whoKnows: {
      __typename?: string;
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>({
    query: `query($contactUid: String) {
      whoKnows(contactUid: $contactUid, filter: { connectionCategory: ${safeCategory} }, page: 1, perPage: 5) {
        pageInfo { totalEntries totalPages }
        entries { id }
      }
    }`,
    variables: { contactUid: email },
    timeoutMs: 12_000,
  });
  if (primary.ok || primary.httpStatus === 500 || (primary.errorMessage && /something has gone wrong/i.test(primary.errorMessage))) {
    return primary;
  }
  return executeNexlQuery({
    query: `query($contactUid: String) {
      whoKnows(contactUid: $contactUid, filter: { connectionCategory: ${safeCategory} }, page: 1, perPage: 1) {
        pageInfo { totalEntries totalPages }
      }
    }`,
    variables: { contactUid: email },
    timeoutMs: 12_000,
  });
}

let cachedWhoKnowsEntrySelection: { checkedAt: number; selection: string; scalarSelection: string } | null = null;

interface IntrospectedField {
  name: string;
  args?: Array<{ name: string }>;
  type?: Record<string, unknown>;
}

const WK_IDENTITY_FIELD_RE = /^(id|uid|name|displayName|fullName|firstName|lastName|email|primaryEmail|jobTitle|title|department|office|domain|label|role|category|connectionCategory|type|kind)$/i;
const WK_METRIC_FIELD_RE = /^(count|total|all|emails|meetings|activities|opportunities|interactions|numberOfInteractions|interactionsCount|totalInteractions|lastInteraction|lastInteractionAt|lastActivity|lastActivityAt|lastEmail|lastMeeting|last|strength|score|relationshipStrength|connectionStrength|updatedAt|createdAt)$/i;
const WK_NESTED_OBJ_RE = /^(info|contact|employee|company|person|colleague|member|connection|target|source|user|profile|subject|owner|interaction|interactions|interactionsTotal|interactionsLast|interactionStats|stats|metrics|activity|lastActivity|totals|lastAts|emails|relationships)$/i;

function fieldPriority(name: string): number {
  if (/^(id|name|displayName|fullName|firstName|lastName|primaryEmail|email)$/i.test(name)) return 0;
  if (/^(jobTitle|title|department|office|domain|label)$/i.test(name)) return 1;
  if (WK_METRIC_FIELD_RE.test(name)) return 2;
  if (WK_IDENTITY_FIELD_RE.test(name)) return 3;
  return 4;
}

async function introspectTypeFields(typeName: string): Promise<{ fields: IntrospectedField[]; possibleTypes: string[] }> {
  const res = await executeNexlQuery<{
    __type?: {
      fields?: IntrospectedField[] | null;
      possibleTypes?: Array<{ name?: string | null }> | null;
    };
  }>({
    query: `query($name: String!) {
      __type(name: $name) {
        fields {
          name
          args { name }
          type { kind name ofType { kind name ofType { kind name } } }
        }
        possibleTypes { name }
      }
    }`,
    variables: { name: typeName },
    timeoutMs: 8_000,
  });
  return {
    fields: Array.isArray(res.data?.__type?.fields) ? res.data!.__type!.fields! : [],
    possibleTypes: (res.data?.__type?.possibleTypes ?? [])
      .map((pt) => (typeof pt?.name === 'string' ? pt.name : ''))
      .filter((n) => Boolean(n) && SAFE_FIELD_NAME.test(n)),
  };
}

async function buildDynamicObjectSelection(typeName: string, depth: number, maxDepth: number, visited: Set<string>): Promise<string> {
  if (depth > maxDepth || !SAFE_FIELD_NAME.test(typeName) || visited.has(typeName)) return '';
  const nextVisited = new Set(visited);
  nextVisited.add(typeName);
  const { fields } = await introspectTypeFields(typeName);
  const scalarCandidates: IntrospectedField[] = [];
  const objCandidates: IntrospectedField[] = [];

  for (const f of fields) {
    if (!SAFE_FIELD_NAME.test(f.name) || EXCLUDED_DETAIL_FIELD_RE.test(f.name) || f.name.startsWith('__')) continue;
    if ((f.args ?? []).length > 0) continue;
    const u = unwrapNamedType(f.type);
    if (u.kind === 'SCALAR' || u.kind === 'ENUM') {
      scalarCandidates.push(f);
    } else if (depth < maxDepth && u.name && (u.kind === 'OBJECT' || u.kind === 'INTERFACE') && WK_NESTED_OBJ_RE.test(f.name)) {
      objCandidates.push(f);
    }
  }

  scalarCandidates.sort((a, b) => fieldPriority(a.name) - fieldPriority(b.name));
  const selectedScalars = scalarCandidates
    .slice(0, depth === 0 ? 20 : 14)
    .map((f) => f.name);

  const objParts: string[] = [];
  for (const f of objCandidates.slice(0, depth === 0 ? 10 : 3)) {
    const u = unwrapNamedType(f.type);
    if (!u.name) continue;
    const inner = await buildDynamicObjectSelection(u.name, depth + 1, maxDepth, nextVisited);
    if (inner) objParts.push(`${f.name} { ${inner} }`);
  }

  return [...selectedScalars, ...objParts].join(' ');
}

async function introspectWhoKnowsEntrySelection(): Promise<{ selection: string; scalarSelection: string }> {
  if (cachedWhoKnowsEntrySelection && Date.now() - cachedWhoKnowsEntrySelection.checkedAt < 30 * 60_000) {
    return {
      selection: cachedWhoKnowsEntrySelection.selection,
      scalarSelection: cachedWhoKnowsEntrySelection.scalarSelection,
    };
  }
  try {
    let entryTypeName = 'WhoKnows';
    let info = await introspectTypeFields(entryTypeName);
    if (info.fields.length === 0 && info.possibleTypes.length === 0) {
      const listInfo = await introspectTypeFields('WhoKnowsList');
      const entriesField = listInfo.fields.find((f) => f.name === 'entries');
      const resolved = entriesField ? unwrapNamedType(entriesField.type).name : null;
      if (resolved) {
        entryTypeName = resolved;
        info = await introspectTypeFields(entryTypeName);
      }
    }

    const parts: string[] = [];
    const scalarParts: string[] = [];

    if (info.fields.length > 0) {
      const sortedFields = [...info.fields].sort((a, b) => fieldPriority(a.name) - fieldPriority(b.name));
      for (const f of sortedFields) {
        if (!SAFE_FIELD_NAME.test(f.name) || EXCLUDED_DETAIL_FIELD_RE.test(f.name) || f.name.startsWith('__')) continue;
        if ((f.args ?? []).length > 0) continue;
        const u = unwrapNamedType(f.type);
        if (u.kind === 'SCALAR' || u.kind === 'ENUM') {
          if (scalarParts.length < 20) scalarParts.push(f.name);
          if (parts.length < 20) parts.push(f.name);
        } else if (u.name && (u.kind === 'OBJECT' || u.kind === 'INTERFACE') && WK_NESTED_OBJ_RE.test(f.name)) {
          const inner = await buildDynamicObjectSelection(u.name, 1, 2, new Set([entryTypeName]));
          if (inner) parts.push(`${f.name} { ${inner} }`);
        }
      }
    }

    if (info.possibleTypes.length > 0) {
      for (const ptName of info.possibleTypes.slice(0, 6)) {
        const inner = await buildDynamicObjectSelection(ptName, 0, 2, new Set([entryTypeName]));
        if (inner) parts.push(`... on ${ptName} { ${inner} }`);
      }
    }

    const selection = parts.length > 0 ? parts.join('\n          ') : 'id';
    const scalarSelection = scalarParts.length > 0 ? scalarParts.join(' ') : 'id';
    if (selection !== 'id') {
      cachedWhoKnowsEntrySelection = { checkedAt: Date.now(), selection, scalarSelection };
    }
    return { selection, scalarSelection };
  } catch (err) {
    console.warn('[NEXL whoKnows] Introspection failed:', redactAllSecrets((err as Error).message));
    return { selection: 'id', scalarSelection: 'id' };
  }
}

export async function fetchNexlWhoKnows(params: {
  contactUid?: string | null;
  companyUid?: string | null;
  connectionCategory: NexlWhoKnowsCategory;
  page?: number;
  perPage?: number;
}): Promise<
  NexlGraphQlResult<{
    whoKnows: {
      pageInfo?: { totalEntries?: number; totalPages?: number };
      entries?: Array<Record<string, unknown>>;
    };
  }>
> {
  const safeCategory: NexlWhoKnowsCategory = ['EMPLOYEES', 'COLLEAGUES', 'THIRD_PARTY'].includes(
    params.connectionCategory
  )
    ? params.connectionCategory
    : 'EMPLOYEES';
  const page = Math.max(1, params.page ?? 1);
  const perPage = Math.max(1, Math.min(50, params.perPage ?? 25));
  const contactUid = params.contactUid?.trim() || null;
  const companyUid = params.companyUid?.trim() || null;

  const { selection: entrySelection, scalarSelection } = await introspectWhoKnowsEntrySelection();
  const varDefs: string[] = ['$page: Int!', '$perPage: Int!'];
  const variables: Record<string, unknown> = { page, perPage };
  const filterParts: string[] = [`connectionCategory: ${safeCategory}`];
  const rootArgs: string[] = [];

  if (contactUid) {
    varDefs.push('$contactUid: String');
    variables.contactUid = contactUid;
    rootArgs.push('contactUid: $contactUid');
  }
  if (companyUid) {
    varDefs.push('$companyUid: ID');
    variables.companyUid = companyUid;
    filterParts.push('companyUid: $companyUid');
  }
  rootArgs.push(`filter: { ${filterParts.join(', ')} }`);
  rootArgs.push('page: $page', 'perPage: $perPage');

  const runWithSelection = (sel: string, timeoutMs: number) =>
    executeNexlQuery<{
      whoKnows: {
        pageInfo?: { totalEntries?: number; totalPages?: number };
        entries?: Array<Record<string, unknown>>;
      };
    }>({
      query: `query(${varDefs.join(', ')}) {
        whoKnows(${rootArgs.join(', ')}) {
          pageInfo { totalEntries totalPages }
          entries {
            ${sel}
          }
        }
      }`,
      variables,
      timeoutMs,
    });

  const primary = await runWithSelection(entrySelection, 18_000);
  if (primary.ok || entrySelection === 'id') return primary;

  console.warn(
    `[NEXL whoKnows] Primary selection failed for ${safeCategory}: ${redactAllSecrets(primary.errorMessage ?? `HTTP ${primary.httpStatus}`)}`
  );
  cachedWhoKnowsEntrySelection = null;

  if (scalarSelection && scalarSelection !== 'id' && scalarSelection !== entrySelection) {
    const scalarRetry = await runWithSelection(scalarSelection, 15_000);
    if (scalarRetry.ok) return scalarRetry;
  }

  return runWithSelection('id', 15_000);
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
          company { id domain info { name } }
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
          company { id domain info { name } }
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
          company { id domain info { name } }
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

// ---------------------------------------------------------------------------
// Single-Record Live Enrichment (Read-Only + Schema Introspection Safe)
// ---------------------------------------------------------------------------

export type NexlConnectorEntityType =
  | 'company'
  | 'contact'
  | 'opportunity'
  | 'project'
  | 'activity'
  | 'meeting';

export interface NexlEntityDetailFetchResult {
  ok: boolean;
  sourceQuery: string | null;
  requestId: string | null;
  timestampUtc: string;
  fields: Record<string, unknown>;
  rawNested: Record<string, unknown>;
  note: string;
}

const EXCLUDED_DETAIL_FIELD_RE = /sourceeventreference|password|secret|token|apikey|authorization|privatekey|rawpayload/i;

const ENTITY_QUERY_CANDIDATES: Record<NexlConnectorEntityType, string[]> = {
  company: ['company', 'companyById'],
  contact: ['contact', 'contactById', 'person'],
  opportunity: ['opportunity', 'opportunityById'],
  project: ['project', 'projectById'],
  activity: ['keyActivity', 'activity', 'keyActivityById'],
  meeting: ['meeting', 'meetingById'],
};

interface IntrospectedQueryField {
  queryName: string;
  argName: string;
  argType: string;
  returnTypeName: string;
  scalarFields: string[];
  nestedInfoFields: string[];
  nestedObjects: Array<{ name: string; fields: string[] }>;
}

const detailSchemaCache = new Map<string, { expiresAt: number; info: IntrospectedQueryField | null }>();

function unwrapNamedType(t: Record<string, unknown> | null | undefined): {
  name: string | null;
  kind: string | null;
  argTypeStr: string;
} {
  if (!t) return { name: null, kind: null, argTypeStr: 'ID!' };
  let cur: Record<string, unknown> | null | undefined = t;
  let isNonNull = false;
  while (cur && (cur.kind === 'NON_NULL' || cur.kind === 'LIST')) {
    if (cur.kind === 'NON_NULL') isNonNull = true;
    cur = cur.ofType as Record<string, unknown> | null | undefined;
  }
  const name = typeof cur?.name === 'string' ? cur.name : null;
  const kind = typeof cur?.kind === 'string' ? cur.kind : null;
  return {
    name,
    kind,
    argTypeStr: `${name || 'ID'}${isNonNull ? '!' : ''}`,
  };
}

async function introspectSingleEntityQuery(
  entity: NexlConnectorEntityType
): Promise<IntrospectedQueryField | null> {
  const cached = detailSchemaCache.get(entity);
  if (cached && cached.expiresAt > Date.now()) return cached.info;

  const qRes = await executeNexlQuery<{
    __schema?: {
      queryType?: {
        fields?: Array<{
          name: string;
          args?: Array<{ name: string; type?: Record<string, unknown> }>;
          type?: Record<string, unknown>;
        }>;
      };
    };
  }>({
    query: `query {
      __schema {
        queryType {
          fields {
            name
            args {
              name
              type {
                kind
                name
                ofType { kind name ofType { kind name } }
              }
            }
            type {
              kind
              name
              ofType { kind name ofType { kind name } }
            }
          }
        }
      }
    }`,
    timeoutMs: 10_000,
  });

  if (!qRes.ok || !qRes.data?.__schema?.queryType?.fields) {
    detailSchemaCache.set(entity, { expiresAt: Date.now() + 5 * 60_000, info: null });
    return null;
  }

  const candidates = ENTITY_QUERY_CANDIDATES[entity];
  const allFields = qRes.data.__schema.queryType.fields;
  let match = allFields.find((f) => candidates.includes(f.name) && (f.args ?? []).length > 0);
  if (!match) {
    match = allFields.find((f) => candidates.some((c) => f.name.toLowerCase() === c.toLowerCase()) && (f.args ?? []).length > 0);
  }
  if (!match) {
    detailSchemaCache.set(entity, { expiresAt: Date.now() + 30 * 60_000, info: null });
    return null;
  }

  const idArg =
    (match.args ?? []).find((a) => ['id', 'uid', 'uuid', 'companyid', 'contactid', 'opportunityid', 'projectid', 'activityid', 'meetingid'].includes(a.name.toLowerCase())) ??
    (match.args ?? [])[0];
  if (!idArg) {
    detailSchemaCache.set(entity, { expiresAt: Date.now() + 30 * 60_000, info: null });
    return null;
  }

  const ret = unwrapNamedType(match.type);
  const argUnwrapped = unwrapNamedType(idArg.type);
  if (!ret.name) {
    detailSchemaCache.set(entity, { expiresAt: Date.now() + 30 * 60_000, info: null });
    return null;
  }

  const typeRes = await executeNexlQuery<{
    __type?: {
      fields?: Array<{
        name: string;
        args?: Array<{ name: string }>;
        type?: {
          kind?: string;
          name?: string;
          ofType?: { kind?: string; name?: string; ofType?: { kind?: string; name?: string } };
        };
      }>;
    };
  }>({
    query: `query($name: String!) {
      __type(name: $name) {
        fields {
          name
          args { name }
          type {
            kind
            name
            ofType { kind name ofType { kind name } }
          }
        }
      }
    }`,
    variables: { name: ret.name },
    timeoutMs: 10_000,
  });

  const typeFields = typeRes.data?.__type?.fields ?? [];
  const scalarFields: string[] = [];
  let nestedInfoTypeName: string | null = null;
  const nestedCandidates: Array<{ name: string; typeName: string }> = [];

  for (const tf of typeFields) {
    if (EXCLUDED_DETAIL_FIELD_RE.test(tf.name) || tf.name.startsWith('__')) continue;
    if ((tf.args ?? []).length > 0) continue;
    const u = unwrapNamedType(tf.type as Record<string, unknown>);
    if (u.kind === 'SCALAR' || u.kind === 'ENUM') {
      scalarFields.push(tf.name);
    } else if (u.kind === 'OBJECT' && u.name) {
      if (tf.name === 'info') {
        nestedInfoTypeName = u.name;
      } else if (
        ['address', 'headquarters', 'location', 'industry', 'revenue', 'primaryOwner', 'createdBy', 'assignedTo', 'customStatus', 'proposedFeeAmount', 'meetingOrganizer', 'company'].includes(
          tf.name
        )
      ) {
        nestedCandidates.push({ name: tf.name, typeName: u.name });
      }
    }
  }

  const inspectSubScalars = async (typeName: string, limit = 16): Promise<string[]> => {
    const r = await executeNexlQuery<{
      __type?: {
        fields?: Array<{
          name: string;
          args?: Array<{ name: string }>;
          type?: Record<string, unknown>;
        }>;
      };
    }>({
      query: `query($name: String!) {
        __type(name: $name) {
          fields {
            name
            args { name }
            type { kind name ofType { kind name } }
          }
        }
      }`,
      variables: { name: typeName },
      timeoutMs: 8_000,
    });
    const out: string[] = [];
    for (const sf of r.data?.__type?.fields ?? []) {
      if (EXCLUDED_DETAIL_FIELD_RE.test(sf.name) || sf.name.startsWith('__')) continue;
      if ((sf.args ?? []).length > 0) continue;
      const su = unwrapNamedType(sf.type);
      if (su.kind === 'SCALAR' || su.kind === 'ENUM') out.push(sf.name);
      if (out.length >= limit) break;
    }
    return out;
  };

  const nestedInfoFields = nestedInfoTypeName ? await inspectSubScalars(nestedInfoTypeName, 24) : [];
  const nestedObjects: Array<{ name: string; fields: string[] }> = [];
  for (const nc of nestedCandidates.slice(0, 6)) {
    const nf = await inspectSubScalars(nc.typeName, 12);
    if (nf.length > 0) nestedObjects.push({ name: nc.name, fields: nf });
  }

  const info: IntrospectedQueryField = {
    queryName: match.name,
    argName: idArg.name,
    argType: argUnwrapped.argTypeStr,
    returnTypeName: ret.name,
    scalarFields: scalarFields.slice(0, 32),
    nestedInfoFields,
    nestedObjects,
  };
  detailSchemaCache.set(entity, { expiresAt: Date.now() + 30 * 60_000, info });
  return info;
}

function flattenSafeFields(
  obj: Record<string, unknown>,
  prefix = '',
  out: Record<string, unknown> = {},
  depth = 0
): Record<string, unknown> {
  if (depth > 2) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (EXCLUDED_DETAIL_FIELD_RE.test(k) || k.startsWith('__')) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[key] = v;
    } else if (Array.isArray(v)) {
      const scalars = v.filter((item) => ['string', 'number', 'boolean'].includes(typeof item));
      if (scalars.length > 0) out[key] = scalars.join(', ');
    } else if (typeof v === 'object') {
      flattenSafeFields(v as Record<string, unknown>, key, out, depth + 1);
    }
  }
  return out;
}

export async function fetchNexlEntityDetail(
  entity: NexlConnectorEntityType,
  id: string
): Promise<NexlEntityDetailFetchResult> {
  const nowIso = new Date().toISOString();
  const cfg = getNexlConfigStatus();
  if (!cfg.configured) {
    return {
      ok: false,
      sourceQuery: null,
      requestId: null,
      timestampUtc: nowIso,
      fields: {},
      rawNested: {},
      note: 'NEXL API credentials are not configured; showing PostgreSQL stored record.',
    };
  }

  const schemaInfo = await introspectSingleEntityQuery(entity);
  if (!schemaInfo) {
    if (entity === 'meeting') {
      for (let p = 1; p <= 4; p++) {
        const listRes = await fetchNexlMeetingsPage(p, 50);
        if (!listRes.ok) break;
        const entries = listRes.data?.meetings?.entries ?? [];
        const match = entries.find((e) => String(e?.id ?? '') === id);
        if (match) {
          return {
            ok: true,
            sourceQuery: 'meetings',
            requestId: listRes.requestId,
            timestampUtc: listRes.timestampUtc,
            fields: flattenSafeFields(match as unknown as Record<string, unknown>),
            rawNested: {
              title: match.title ?? null,
              startTime: match.startTime ?? match.startAt ?? null,
              endTime: match.endTime ?? match.endAt ?? null,
            },
            note: 'Refreshed from live NEXL meetings list (no standalone meeting(id) endpoint in NEXL schema).',
          };
        }
        const totalPages = listRes.data?.meetings?.pageInfo?.totalPages ?? null;
        if (entries.length === 0 || (totalPages !== null && p >= totalPages)) break;
      }
      return {
        ok: false,
        sourceQuery: null,
        requestId: null,
        timestampUtc: nowIso,
        fields: {},
        rawNested: {},
        note: 'This meeting was not found in the latest live NEXL meetings pages; showing synced PostgreSQL record.',
      };
    }
    return {
      ok: false,
      sourceQuery: null,
      requestId: null,
      timestampUtc: nowIso,
      fields: {},
      rawNested: {},
      note: `NEXL GraphQL schema does not expose a standalone ${entity}(id) query; showing synced PostgreSQL table data.`,
    };
  }

  const selectionParts: string[] = [...schemaInfo.scalarFields];
  if (schemaInfo.nestedInfoFields.length > 0) {
    selectionParts.push(`info { ${schemaInfo.nestedInfoFields.join(' ')} }`);
  }
  for (const no of schemaInfo.nestedObjects) {
    selectionParts.push(`${no.name} { ${no.fields.join(' ')} }`);
  }
  if (selectionParts.length === 0) {
    selectionParts.push('id');
  }

  const query = `query($id: ${schemaInfo.argType}) {
    ${schemaInfo.queryName}(${schemaInfo.argName}: $id) {
      ${selectionParts.join('\n      ')}
    }
  }`;

  const res = await executeNexlQuery<Record<string, Record<string, unknown> | null>>({
    query,
    variables: { id },
    timeoutMs: 12_000,
  });

  if (!res.ok) {
    return {
      ok: false,
      sourceQuery: schemaInfo.queryName,
      requestId: res.requestId,
      timestampUtc: res.timestampUtc,
      fields: {},
      rawNested: {},
      note: res.errorMessage || 'NEXL returned an error for this record; kept existing PostgreSQL data.',
    };
  }

  const entry = res.data?.[schemaInfo.queryName];
  if (!entry || typeof entry !== 'object') {
    return {
      ok: false,
      sourceQuery: schemaInfo.queryName,
      requestId: res.requestId,
      timestampUtc: res.timestampUtc,
      fields: {},
      rawNested: {},
      note: 'Record was not returned by NEXL API; kept existing PostgreSQL data.',
    };
  }

  const flat = flattenSafeFields(entry);
  return {
    ok: true,
    sourceQuery: schemaInfo.queryName,
    requestId: res.requestId,
    timestampUtc: res.timestampUtc,
    fields: flat,
    rawNested: entry,
    note: `Fetched ${Object.keys(flat).length} field(s) from NEXL (${schemaInfo.queryName}) and saved to PostgreSQL.`,
  };
}

