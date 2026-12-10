import type { UserHandle } from './factories.js';
import type { MintClaims, MintOptions, TestIssuer } from './issuer.js';

/** Header the API reads to select the acting organization. */
export const ORG_HEADER = 'X-Org-Id';

export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Parsed JSON body, or undefined when the body is empty or not JSON. */
  body: T;
  /** Raw body text. */
  text: string;
  /** Underlying fetch response (body already consumed). */
  res: Response;
}

export interface RequestOptions {
  /** JSON-serialised unless it is a string / FormData / Buffer. */
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
}

export interface ActingClient {
  readonly user: UserHandle | undefined;
  readonly orgId: string | null;
  /** Raw fetch with auth + org headers applied; path is relative to baseUrl. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  request<T = unknown>(
    method: string,
    path: string,
    options?: RequestOptions,
  ): Promise<ApiResponse<T>>;
  get<T = unknown>(path: string, options?: RequestOptions): Promise<ApiResponse<T>>;
  post<T = unknown>(
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<ApiResponse<T>>;
  put<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>>;
  patch<T = unknown>(
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<ApiResponse<T>>;
  delete<T = unknown>(path: string, options?: RequestOptions): Promise<ApiResponse<T>>;
}

export interface AsOptions {
  /** Token minting overrides (e.g. { expiresIn: -10 }). */
  mint?: MintOptions;
  /** Extra claims on the token. */
  claims?: Record<string, unknown>;
  /** Use this exact token instead of minting one. */
  token?: string;
}

export interface ApiClient {
  readonly baseUrl: string;
  /** Authenticated as `user`, acting in `orgId` (X-Org-Id). Pass null to omit the header. */
  as(user: UserHandle, orgId: string | null, options?: AsOptions): ActingClient;
  /** Arbitrary bearer token (e.g. one of the issuer's bad-token variants). */
  withToken(token: string, orgId?: string | null): ActingClient;
  /** No Authorization header. */
  anonymous(orgId?: string | null): ActingClient;
}

export interface ApiClientOptions {
  /** Test issuer that mints the bearer tokens. Required for `as()`. */
  issuer?: TestIssuer;
  fetch?: typeof fetch;
}

function buildUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  for (const [k, v] of Object.entries(query ?? {}))
    if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

function withQuery(path: string, query?: RequestOptions['query']): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return path;
  const qs = new URLSearchParams(
    entries.map(([k, v]) => [k, String(v)] as [string, string]),
  ).toString();
  return `${path}${path.includes('?') ? '&' : '?'}${qs}`;
}

/** Fetch-like client for black-box API tests. */
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}): ApiClient {
  const doFetch = options.fetch ?? fetch;

  function acting(
    user: UserHandle | undefined,
    orgId: string | null,
    getToken: () => Promise<string | undefined>,
  ): ActingClient {
    let tokenPromise: Promise<string | undefined> | undefined;
    const rawFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
      tokenPromise ??= getToken();
      const token = await tokenPromise;
      const headers = new Headers(init.headers);
      if (token && !headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
      if (orgId && !headers.has(ORG_HEADER)) headers.set(ORG_HEADER, orgId);
      return doFetch(buildUrl(baseUrl, path), { ...init, headers });
    };

    const request = async <T>(
      method: string,
      path: string,
      o: RequestOptions = {},
    ): Promise<ApiResponse<T>> => {
      const headers = new Headers(o.headers);
      let body: NonNullable<RequestInit['body']> | undefined;
      if (o.body !== undefined) {
        if (
          typeof o.body === 'string' ||
          o.body instanceof FormData ||
          o.body instanceof Uint8Array
        ) {
          body = o.body as NonNullable<RequestInit['body']>;
        } else {
          body = JSON.stringify(o.body);
          if (!headers.has('content-type')) headers.set('content-type', 'application/json');
        }
      }
      if (!headers.has('accept')) headers.set('accept', 'application/json');
      const res = await rawFetch(withQuery(path, o.query), {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
      });
      const text = await res.text();
      let parsed: unknown;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
      }
      return { status: res.status, ok: res.ok, headers: res.headers, body: parsed as T, text, res };
    };

    return {
      user,
      orgId,
      fetch: rawFetch,
      request,
      get: (p, o) => request('GET', p, o),
      post: (p, body, o) => request('POST', p, { ...o, body }),
      put: (p, body, o) => request('PUT', p, { ...o, body }),
      patch: (p, body, o) => request('PATCH', p, { ...o, body }),
      delete: (p, o) => request('DELETE', p, o),
    };
  }

  return {
    baseUrl,
    as(user, orgId, o = {}) {
      return acting(user, orgId, async () => {
        if (o.token) return o.token;
        if (!options.issuer) throw new Error('createApiClient: pass { issuer } to use as()');
        const claims: MintClaims = {
          ...o.claims,
          sub: user.sub,
          email: user.email,
          name: user.displayName,
        };
        return options.issuer.mint(claims, o.mint);
      });
    },
    withToken: (token, orgId = null) => acting(undefined, orgId, async () => token),
    anonymous: (orgId = null) => acting(undefined, orgId, async () => undefined),
  };
}
