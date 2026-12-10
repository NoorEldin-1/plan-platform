import { expect } from 'vitest';
import type { ActingClient, ApiClient, ApiResponse } from './api-client.js';
import type { UserHandle } from './factories.js';

type ResponseLike = Response | ApiResponse<unknown>;

const statusOf = (r: ResponseLike): number => r.status;

async function describeResponse(r: ResponseLike): Promise<string> {
  const text =
    'text' in r && typeof r.text === 'string' ? r.text : await (r as Response).clone().text();
  return `HTTP ${r.status} ${text.slice(0, 300)}`;
}

/** Asserts HTTP 403. Returns the response for further checks. */
export async function expectForbidden<R extends ResponseLike>(res: R): Promise<R> {
  expect(statusOf(res), await describeResponse(res)).toBe(403);
  return res;
}

/** Asserts HTTP 404 (the tenant-safe answer for another tenant's resource). */
export async function expectNotFound<R extends ResponseLike>(res: R): Promise<R> {
  expect(statusOf(res), await describeResponse(res)).toBe(404);
  return res;
}

/** Asserts HTTP 401. */
export async function expectUnauthorized<R extends ResponseLike>(res: R): Promise<R> {
  expect(statusOf(res), await describeResponse(res)).toBe(401);
  return res;
}

function isEmptyPayload(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const k of ['items', 'data', 'results', 'rows']) {
      if (k in o) return isEmptyPayload(o[k]);
    }
    return Object.keys(o).length === 0;
  }
  return false;
}

/**
 * Runs `fn` as a foreign tenant / actor and asserts it reads nothing. `fn` may
 * return plain data (null, undefined, [], `{ items: [] }` all count as "nothing"),
 * an ApiResponse, or a fetch Response. HTTP 403/404 counts as nothing; any other
 * response must carry an empty payload. A thrown error is NOT swallowed: it
 * propagates as a test failure (a crash is not a denial).
 */
export async function expectNoCrossTenantRead(fn: () => Promise<unknown>): Promise<void> {
  const result = await fn();
  if (result instanceof Response) {
    if (result.status === 403 || result.status === 404) return;
    expect(result.ok, await describeResponse(result)).toBe(true);
    const text = await result.clone().text();
    expect(
      isEmptyPayload(text ? JSON.parse(text) : null),
      `cross-tenant data leaked: ${text.slice(0, 300)}`,
    ).toBe(true);
    return;
  }
  if (
    typeof result === 'object' &&
    result !== null &&
    'status' in result &&
    'body' in result &&
    'res' in result
  ) {
    const r = result as ApiResponse<unknown>;
    if (r.status === 403 || r.status === 404) return;
    expect(r.ok, await describeResponse(r)).toBe(true);
    expect(isEmptyPayload(r.body), `cross-tenant data leaked: ${r.text.slice(0, 300)}`).toBe(true);
    return;
  }
  expect(
    isEmptyPayload(result),
    `cross-tenant data leaked: ${JSON.stringify(result)?.slice(0, 300)}`,
  ).toBe(true);
}

// ---------------------------------------------------------------------------
// crossTenantMatrix
// ---------------------------------------------------------------------------

export interface MatrixResource {
  /** Label for test titles, e.g. 'project'. */
  name: string;
  /** Organization that owns the resource. */
  orgId: string;
  /** Path of the resource, e.g. `/projects/${id}`. */
  path: string;
  /** Default GET. */
  method?: string;
  body?: unknown;
}

export interface MatrixActor {
  name: string;
  user: UserHandle;
  /** The organization this actor legitimately belongs to. */
  orgId: string;
}

export type MatrixExpectation = 'not_found' | 'forbidden';

export interface MatrixCase {
  title: string;
  resource: MatrixResource;
  actor: MatrixActor;
  /** Value sent in X-Org-Id. */
  orgHeader: string;
  /** 'own-org-header': actor acts in their own org and asks for a foreign id (must look absent).
   *  'foreign-org-header': actor claims an org they do not belong to (must be refused). */
  kind: 'own-org-header' | 'foreign-org-header';
  expected: MatrixExpectation;
  /** Performs the request as this actor. */
  run(api: ApiClient): Promise<ApiResponse<unknown>>;
  /** run() then asserts the expected status. */
  check(api: ApiClient): Promise<void>;
}

/**
 * Generates every cross-tenant attempt: each actor against each resource owned by
 * a DIFFERENT org, twice (own org header and foreign org header). Use with
 * `it.each([...crossTenantMatrix(resources, actors)])(title, ...)`.
 */
export function* crossTenantMatrix(
  resources: readonly MatrixResource[],
  actors: readonly MatrixActor[],
): Generator<MatrixCase> {
  for (const resource of resources) {
    for (const actor of actors) {
      if (actor.orgId === resource.orgId) continue;
      const variants: {
        kind: MatrixCase['kind'];
        orgHeader: string;
        expected: MatrixExpectation;
      }[] = [
        { kind: 'own-org-header', orgHeader: actor.orgId, expected: 'not_found' },
        { kind: 'foreign-org-header', orgHeader: resource.orgId, expected: 'forbidden' },
      ];
      for (const v of variants) {
        const run = (api: ApiClient): Promise<ApiResponse<unknown>> => {
          const client: ActingClient = api.as(actor.user, v.orgHeader);
          return client.request(resource.method ?? 'GET', resource.path, {
            ...(resource.body !== undefined ? { body: resource.body } : {}),
          });
        };
        yield {
          title: `${actor.name} -> ${resource.name} (${v.kind}) => ${v.expected}`,
          resource,
          actor,
          orgHeader: v.orgHeader,
          kind: v.kind,
          expected: v.expected,
          run,
          async check(api) {
            const res = await run(api);
            if (v.expected === 'not_found') await expectNotFound(res);
            else await expectForbidden(res);
          },
        };
      }
    }
  }
}
