/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON bodies are untrusted and validated field by field */
import {
  ProviderError,
  type AuthorizationRequest,
  type InboxEvent,
  type MetricPoint,
  type Page,
  type ProviderAdapter,
  type ProviderId,
  type ProviderIdentity,
  type PublishOutcome,
  type PublishRequest,
  type ReconcileOutcome,
  type TokenSet,
  type ValidationIssue,
  type ValidationResult,
} from '../types.js';

/** Construction options shared by every real provider adapter. No defaults point at a real credential. */
export interface RealProviderOptions {
  clientId: string;
  clientSecret: string;
  /** Test double hook: every network call goes through this. */
  fetchImpl?: typeof fetch;
  /** Per-request timeout. A timeout after the final publish call left is an uncertain result. */
  timeoutMs?: number;
  /** Timeout for one upload call (a media chunk or whole-file PUT). Defaults to 10 minutes. */
  uploadTimeoutMs?: number;
  /** Largest media file held in memory (images, Pinterest video). Defaults to 100 MiB. */
  maxBufferedBytes?: number;
  /** Largest media file the adapter will transfer. Defaults to 1 GiB. */
  maxMediaBytes?: number;
  /** Test double hook for polling waits. */
  sleep?: (ms: number) => Promise<void>;
  /** Provider specific, e.g. TikTok `privacyLevel`, YouTube `privacyStatus`, Pinterest sandbox base URL. */
  extra?: Record<string, string>;
}

export class NetworkError extends Error {
  constructor() {
    super('The provider could not be reached');
    this.name = 'NetworkError';
  }
}

export interface HttpResult {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  /** Parsed JSON body, or undefined when the body is empty or not JSON. */
  json: any;
}

export class MediaReadError extends ProviderError {
  constructor() {
    super('transient', 'The media could not be read from its source');
  }
}

/** Forward-only reader over a media download: bytes are never buffered beyond what `take` asks for. */
export class ByteSource {
  private pending: Uint8Array[] = [];
  private pendingLen = 0;
  constructor(
    readonly size: number,
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  /** Up to `n` bytes (fewer only at the end of the file). */
  async take(n: number): Promise<Uint8Array> {
    while (this.pendingLen < n) {
      let r: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>;
      try {
        r = await this.reader.read();
      } catch {
        throw new MediaReadError();
      }
      if (r.done) break;
      this.pending.push(r.value);
      this.pendingLen += r.value.byteLength;
    }
    const out = new Uint8Array(Math.min(n, this.pendingLen));
    let off = 0;
    while (off < out.byteLength) {
      const head = this.pending[0]!;
      const need = out.byteLength - off;
      if (head.byteLength <= need) {
        out.set(head, off);
        off += head.byteLength;
        this.pending.shift();
      } else {
        out.set(head.subarray(0, need), off);
        this.pending[0] = head.subarray(need);
        off += need;
      }
    }
    this.pendingLen -= out.byteLength;
    return out;
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

export class Http {
  constructor(
    private readonly doFetch: typeof fetch,
    private readonly timeoutMs: number,
    private readonly uploadTimeoutMs = 600_000,
    readonly maxMediaBytes = 1024 ** 3,
    private readonly maxBufferedBytes = 100 * 1024 ** 2,
  ) {}

  /** `timeoutMs` overrides the default for uploads. */
  async send(url: string, init: RequestInit = {}, timeoutMs?: number): Promise<HttpResult> {
    let res: Response;
    try {
      res = await this.doFetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      });
    } catch {
      throw new NetworkError();
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new NetworkError();
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, ok: res.ok, headers: res.headers, text, json };
  }

  /** Upload call with the (long) upload timeout. */
  upload(url: string, init: RequestInit = {}): Promise<HttpResult> {
    return this.send(url, init, this.uploadTimeoutMs);
  }

  private async fetchMedia(
    url: string,
    sizeHint?: number,
    cap = this.maxMediaBytes,
  ): Promise<{ res: Response; size: number }> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new ProviderError('invalid', 'The media URL is not valid');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:')
      throw new ProviderError('invalid', 'The media URL must be http(s)');
    let res: Response;
    try {
      res = await this.doFetch(url, { signal: AbortSignal.timeout(this.uploadTimeoutMs) });
    } catch {
      throw new MediaReadError();
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429)
      throw new ProviderError('transient', `The media host answered ${res.status}`);
    if (!res.ok) throw new ProviderError('invalid', `The media could not be read (${res.status})`);
    const len = Number(res.headers.get('content-length'));
    const size = Number.isFinite(len) && len > 0 ? len : (sizeHint ?? 0);
    if (size > cap) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError('invalid', `The media exceeds the ${cap} byte limit`);
    }
    return { res, size };
  }

  /** Small media (images) held in memory. */
  async download(url: string, sizeHint?: number): Promise<Uint8Array> {
    const cap = Math.min(this.maxBufferedBytes, this.maxMediaBytes);
    const { res } = await this.fetchMedia(url, sizeHint, cap);
    try {
      const b = new Uint8Array(await res.arrayBuffer());
      if (b.byteLength > cap)
        throw new ProviderError('invalid', 'The media exceeds the size limit');
      return b;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new MediaReadError();
    }
  }

  /** Large media streamed through {@link ByteSource}. Needs a known size (Content-Length or the media record). */
  async open(url: string, sizeHint?: number): Promise<ByteSource> {
    const { res, size } = await this.fetchMedia(url, sizeHint);
    if (!res.body || size <= 0) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError('invalid', 'The media size is unknown');
    }
    return new ByteSource(size, res.body.getReader());
  }
}

export type FailureKind = 'revoked' | 'rate_limited' | 'invalid' | 'transient' | 'uncertain';
/** Provider specific error-body knowledge; returning undefined falls back to the status mapping. */
export type FailureHint = (r: HttpResult) => FailureKind | undefined;

export const MAX_RETRY_AFTER_MS = 3_600_000;

/** Seconds from `Retry-After`, or from an epoch-seconds reset header such as X's `x-rate-limit-reset`. */
export function retryAfterMs(r: HttpResult, fallback = 60_000, resetHeader?: string): number {
  const raw = r.headers.get('retry-after');
  const s = raw ? Number(raw) : NaN;
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, MAX_RETRY_AFTER_MS);
  if (resetHeader) {
    const epoch = Number(r.headers.get(resetHeader));
    if (Number.isFinite(epoch) && epoch > 0)
      return Math.min(Math.max(epoch * 1000 - Date.now(), 1000), MAX_RETRY_AFTER_MS);
  }
  return fallback;
}

export function classify(r: HttpResult, hint?: FailureHint): FailureKind {
  const h = hint?.(r);
  if (h) return h;
  if (r.status === 401) return 'revoked';
  if (r.status === 429) return 'rate_limited';
  if (r.status === 408 || r.status === 504) return 'uncertain';
  if (r.status >= 500) return 'transient';
  if (r.status >= 400 && r.status < 500) return 'invalid';
  return 'transient';
}

export function errorMessage(r: HttpResult): string {
  const j = r.json;
  const m =
    j?.error?.message ??
    j?.error_description ??
    j?.message ??
    (typeof j?.error === 'string' ? j.error : undefined) ??
    j?.detail ??
    j?.error?.errors?.[0]?.message;
  return typeof m === 'string' && m ? m.slice(0, 300) : 'Rejected by the provider';
}

/** The grant covers several Pages/locations/boards and nothing says which one the connection is for. */
export class TargetSelectionError extends ProviderError {
  constructor(what: string) {
    super(
      'invalid',
      `target_selection_required: the grant covers more than one ${what}; grant exactly one`,
    );
  }
}

/** Thrown inside a publish flow to stop it with a classified outcome. */
class Abort extends Error {
  constructor(readonly outcome: PublishOutcome) {
    super('publish aborted');
  }
}

/**
 * One publish attempt. Calls before {@link final} are safe to repeat (nothing is visible on the provider yet), so
 * their failures never become `uncertain`. A network failure or timeout once the final call left is `uncertain`.
 */
export class PublishCtx {
  sent = false;
  constructor(
    readonly http: Http,
    private readonly hint: FailureHint | undefined,
    private readonly resetHeader: string | undefined,
  ) {}

  private outcome(r: HttpResult, isFinal: boolean, hint?: FailureHint): PublishOutcome {
    const kind = classify(r, hint ?? this.hint);
    switch (kind) {
      case 'revoked':
        return { status: 'revoked' };
      case 'rate_limited':
        return {
          status: 'rate_limited',
          retryAfterMs: retryAfterMs(r, 60_000, this.resetHeader),
        };
      case 'invalid':
        return {
          status: 'invalid_content',
          code: `http_${r.status}`,
          message: errorMessage(r),
        };
      case 'uncertain':
        return isFinal
          ? { status: 'uncertain' }
          : { status: 'transient_failure', code: `http_${r.status}` };
      default: {
        // A 5xx after the create call left may still have created the post: never retry blindly.
        if (isFinal) return { status: 'uncertain' };
        const hintMs = retryAfterMs(r, 0);
        return {
          status: 'transient_failure',
          code: `http_${r.status}`,
          ...(hintMs > 0 ? { retryAfterMs: hintMs } : {}),
        };
      }
    }
  }

  /** Stops the flow with the classified outcome of a failed final-phase response. */
  fail(r: HttpResult, hint?: FailureHint): never {
    throw new Abort(this.outcome(r, true, hint));
  }

  /** A repeatable call. Non-2xx stops the flow. */
  async step(
    url: string,
    init: RequestInit = {},
    hint?: FailureHint,
    upload = false,
  ): Promise<HttpResult> {
    const r = await (upload ? this.http.upload(url, init) : this.http.send(url, init));
    if (!r.ok) throw new Abort(this.outcome(r, false, hint));
    return r;
  }

  /** The call that creates the post (or the job that will). */
  async final(
    url: string,
    init: RequestInit = {},
    hint?: FailureHint,
    opts: { upload?: boolean; okStatuses?: number[] } = {},
  ): Promise<HttpResult> {
    this.sent = true;
    const r = await (opts.upload ? this.http.upload(url, init) : this.http.send(url, init));
    if (!r.ok && !opts.okStatuses?.includes(r.status)) throw new Abort(this.outcome(r, true, hint));
    return r;
  }

  static async run(
    http: Http,
    hint: FailureHint | undefined,
    resetHeader: string | undefined,
    fn: (ctx: PublishCtx) => Promise<PublishOutcome>,
  ): Promise<PublishOutcome> {
    const ctx = new PublishCtx(http, hint, resetHeader);
    try {
      return await fn(ctx);
    } catch (e) {
      if (e instanceof Abort) return e.outcome;
      if (e instanceof NetworkError)
        return ctx.sent
          ? { status: 'uncertain' }
          : { status: 'transient_failure', code: 'network' };
      if (e instanceof TargetSelectionError)
        return { status: 'invalid_content', code: 'target_selection_required', message: e.message };
      if (e instanceof ProviderError) {
        if (e.kind === 'invalid')
          return { status: 'invalid_content', code: 'media_unreadable', message: e.message };
        if (e.kind === 'revoked') return { status: 'revoked' };
        return { status: 'transient_failure', code: 'provider_error' };
      }
      // A malformed success body after the final call means we cannot know what was created.
      if (ctx.sent) return { status: 'uncertain' };
      return { status: 'transient_failure', code: 'malformed_response' };
    }
  }
}

export interface OAuthSpec {
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  scopeSeparator: string;
  /** Name of the client id parameter (TikTok uses `client_key`). */
  clientIdParam: string;
  /** `basic`: HTTP Basic client auth. `body`: client credentials as form fields. */
  clientAuth: 'basic' | 'body';
  extraAuthParams?: Record<string, string>;
}

export function scopesOf(raw: unknown): string[] {
  return typeof raw === 'string' ? raw.split(/[ ,]+/).filter(Boolean) : [];
}

/** Template: standard OAuth2 code flow with the provider-specific pieces supplied by subclasses. */
export abstract class RealAdapter implements ProviderAdapter {
  abstract readonly id: ProviderId;
  abstract readonly usesPkce: boolean;
  abstract readonly defaultScopes: readonly string[];
  protected abstract readonly oauth: OAuthSpec;
  protected readonly http: Http;
  protected readonly sleep: (ms: number) => Promise<void>;
  /** Header carrying an epoch-seconds rate-limit reset, if the provider has one. */
  protected resetHeader: string | undefined;

  constructor(protected readonly opts: RealProviderOptions) {
    if (!opts.clientId || !opts.clientSecret)
      throw new Error('clientId and clientSecret are required');
    this.http = new Http(
      opts.fetchImpl ?? fetch,
      opts.timeoutMs ?? 15_000,
      opts.uploadTimeoutMs,
      opts.maxMediaBytes,
      opts.maxBufferedBytes,
    );
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Provider-specific error body mapping for publish and reads. */
  protected hint: FailureHint | undefined;

  protected publishRun(fn: (ctx: PublishCtx) => Promise<PublishOutcome>): Promise<PublishOutcome> {
    return PublishCtx.run(this.http, this.hint, this.resetHeader, fn);
  }

  buildAuthorizationUrl(req: AuthorizationRequest): string {
    const u = new URL(this.oauth.authorizeUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set(this.oauth.clientIdParam, this.opts.clientId);
    u.searchParams.set('redirect_uri', req.redirectUri);
    u.searchParams.set('state', req.state);
    u.searchParams.set('scope', req.scopes.join(this.oauth.scopeSeparator));
    if (this.usesPkce) {
      u.searchParams.set('code_challenge', req.codeChallenge);
      u.searchParams.set('code_challenge_method', 'S256');
    }
    for (const [k, v] of Object.entries(this.oauth.extraAuthParams ?? {})) u.searchParams.set(k, v);
    return u.toString();
  }

  /** Turns a token endpoint body into a {@link TokenSet}; subclasses override for non-standard shapes. */
  protected parseTokens(b: any, fallbackScopes: string[] = []): TokenSet {
    const token = b?.access_token ?? b?.data?.access_token;
    if (typeof token !== 'string') throw new ProviderError('invalid', 'Malformed token response');
    const refresh = b.refresh_token;
    const exp = typeof b.expires_in === 'number' ? b.expires_in : Number(b.expires_in);
    const scopes = scopesOf(b.scope);
    return {
      accessToken: token,
      ...(typeof refresh === 'string' && refresh ? { refreshToken: refresh } : {}),
      ...(Number.isFinite(exp) && exp > 0 ? { expiresAt: new Date(Date.now() + exp * 1000) } : {}),
      scopes: scopes.length ? scopes : fallbackScopes,
    };
  }

  /** Maps a failed token call to a ProviderError. `grant` failures are revoked on refresh, invalid on exchange. */
  protected tokenFailure(r: HttpResult, mode: 'exchange' | 'refresh'): ProviderError {
    if (r.status === 429)
      return new ProviderError('rate_limited', 'Rate limited', retryAfterMs(r, 60_000));
    if (r.status >= 500) return new ProviderError('transient', `Provider answered ${r.status}`);
    return mode === 'refresh'
      ? new ProviderError('revoked', 'The provider rejected the grant')
      : new ProviderError('invalid', 'The authorization code was rejected');
  }

  protected async tokenCall(
    url: string,
    params: Record<string, string>,
    mode: 'exchange' | 'refresh',
  ): Promise<{ tokens: TokenSet; raw: any }> {
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    const body = new URLSearchParams(params);
    if (this.oauth.clientAuth === 'basic') {
      headers.authorization = `Basic ${Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString('base64')}`;
    } else {
      body.set(this.oauth.clientIdParam, this.opts.clientId);
      body.set('client_secret', this.opts.clientSecret);
    }
    let r: HttpResult;
    try {
      r = await this.http.send(url, { method: 'POST', headers, body });
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    // Some providers (TikTok) report grant errors in an error field of the body.
    const bodyError =
      typeof r.json?.error === 'string' && r.json.error !== 'ok' && !r.json.access_token;
    if (!r.ok || bodyError) throw this.tokenFailure(r, mode);
    return { tokens: this.parseTokens(r.json), raw: r.json };
  }

  /** GET/POST helper for non-publish calls: maps failures to ProviderError. */
  protected async api(
    url: string,
    init: RequestInit = {},
    hint?: FailureHint,
  ): Promise<HttpResult> {
    let r: HttpResult;
    try {
      r = await this.http.send(url, init);
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    if (r.ok) return r;
    const kind = classify(r, hint ?? this.hint);
    if (kind === 'revoked') throw new ProviderError('revoked', 'Access revoked');
    if (kind === 'rate_limited')
      throw new ProviderError(
        'rate_limited',
        'Rate limited',
        retryAfterMs(r, 60_000, this.resetHeader),
      );
    if (kind === 'invalid') throw new ProviderError('invalid', errorMessage(r));
    throw new ProviderError('transient', `Provider answered ${r.status}`);
  }

  protected bearer(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${token}`, ...extra };
  }

  protected json(token: string, body: unknown, extra: Record<string, string> = {}): RequestInit {
    return {
      method: 'POST',
      headers: this.bearer(token, { 'content-type': 'application/json', ...extra }),
      body: JSON.stringify(body),
    };
  }

  abstract exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }>;
  abstract refresh(refreshToken: string): Promise<TokenSet>;
  abstract validate(
    accountType: string,
    scopes: readonly string[],
    req: PublishRequest,
  ): ValidationResult;
  abstract publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome>;

  /** Standard RFC 7009 revoke; best effort, a local disconnect never depends on the provider. */
  async revoke(token: string): Promise<void> {
    if (!this.oauth.revokeUrl) return;
    await this.tokenCall(this.oauth.revokeUrl, { token }, 'refresh').catch(() => undefined);
  }

  /** Default: the provider offers no idempotent lookup, so the post can never be proven absent. */
  async reconcile(
    _accessToken: string,
    _input: { idempotencyKey: string; providerJobId?: string },
  ): Promise<ReconcileOutcome> {
    return { status: 'unknown' };
  }

  async fetchMetrics(_accessToken: string, _cursor?: string): Promise<Page<MetricPoint>> {
    throw new ProviderError('unsupported', 'Metrics are not implemented for this provider yet');
  }

  async fetchInbox(_accessToken: string, _cursor?: string): Promise<Page<InboxEvent>> {
    throw new ProviderError('unsupported', 'The inbox is not implemented for this provider yet');
  }
}

/** Shared pre-flight checks. Each provider adds its own limits. */
export function baseValidation(
  scopes: readonly string[],
  requiredScope: string | readonly string[],
  req: PublishRequest,
  limits: { maxText: number; maxMedia: number; minMedia?: number; kinds?: ('image' | 'video')[] },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const need = typeof requiredScope === 'string' ? [requiredScope] : requiredScope;
  for (const s of need)
    if (!scopes.includes(s))
      issues.push({ code: 'scope_missing', message: `The ${s} scope was not granted` });
  const min = limits.minMedia ?? 0;
  if (min === 0 && req.text.trim().length === 0 && req.media.length === 0)
    issues.push({ code: 'empty_post', message: 'A post needs text or media' });
  if (req.text.length > limits.maxText)
    issues.push({
      code: 'text_too_long',
      message: `Text exceeds ${limits.maxText} characters`,
    });
  if (req.media.length < min)
    issues.push({ code: 'media_required', message: `At least ${min} media item is required` });
  if (req.media.length > limits.maxMedia)
    issues.push({
      code: 'too_many_media',
      message:
        limits.maxMedia === 0 ? 'Media is not supported' : `At most ${limits.maxMedia} media items`,
    });
  if (limits.kinds)
    for (const m of req.media)
      if (!limits.kinds.includes(m.kind))
        issues.push({ code: 'media_kind_unsupported', message: `${m.kind} is not supported here` });
  return issues;
}

export const result = (issues: ValidationIssue[]): ValidationResult =>
  issues.length ? { ok: false, issues } : { ok: true };

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

/** Typed bridges from raw bytes to fetch bodies (the Node lib typings do not expose BodyInit/BlobPart). */
export const asBody = (b: Uint8Array): NonNullable<RequestInit['body']> =>
  b as unknown as NonNullable<RequestInit['body']>;
export const asBlob = (b: Uint8Array): Blob =>
  new Blob([
    b as unknown as ConstructorParameters<typeof Blob>[0] extends (infer U)[] | undefined
      ? U
      : never,
  ]);
