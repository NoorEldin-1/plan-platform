import {
  ProviderError,
  type AuthorizationRequest,
  type CompetitorSnapshot,
  type InboxEvent,
  type MetricPoint,
  type Page,
  type ProviderAdapter,
  type ProviderIdentity,
  type PublishOutcome,
  type PublishRequest,
  type ReconcileOutcome,
  type TokenSet,
  type ValidationIssue,
  type ValidationResult,
} from '../types.js';
import { TargetSelectionError } from './common.js';

export interface MockProviderOptions {
  /** Base URL of the mock provider server (test mode only). */
  baseUrl: string;
  clientId?: string;
  clientSecret?: string;
  /** Per-request timeout; a timeout AFTER a publish was sent is an uncertain result. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const MAX_TEXT = 5000;

function retryAfterMs(res: Response, fallback = 30_000): number {
  const raw = res.headers.get('retry-after');
  const s = raw ? Number(raw) : NaN;
  return Number.isFinite(s) && s >= 0 ? Math.min(s * 1000, 3_600_000) : fallback;
}

/** Adapter for the in-repo mock provider. Nothing here talks to a real network. */
export class MockProviderAdapter implements ProviderAdapter {
  readonly id = 'mock' as const;
  readonly usesPkce = true;
  readonly defaultScopes = ['profile', 'publish', 'analytics'] as const;
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor(private readonly opts: MockProviderOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  private call(path: string, init: RequestInit = {}): Promise<Response> {
    return this.doFetch(`${this.base}${path}`, {
      ...init,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  buildAuthorizationUrl(req: AuthorizationRequest): string {
    const u = new URL(`${this.base}/oauth/authorize`);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', this.opts.clientId ?? 'mock-client');
    u.searchParams.set('redirect_uri', req.redirectUri);
    u.searchParams.set('state', req.state);
    u.searchParams.set('scope', req.scopes.join(' '));
    u.searchParams.set('code_challenge', req.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    if (req.loginHint) u.searchParams.set('mock_account', req.loginHint);
    return u.toString();
  }

  private toTokens(b: Record<string, unknown>): TokenSet {
    if (typeof b.access_token !== 'string')
      throw new ProviderError('invalid', 'Malformed token response');
    return {
      accessToken: b.access_token,
      ...(typeof b.refresh_token === 'string' ? { refreshToken: b.refresh_token } : {}),
      ...(typeof b.expires_in === 'number'
        ? { expiresAt: new Date(Date.now() + b.expires_in * 1000) }
        : {}),
      scopes: typeof b.scope === 'string' ? b.scope.split(' ').filter(Boolean) : [],
    };
  }

  private async token(body: Record<string, string>): Promise<TokenSet> {
    let res: Response;
    try {
      res = await this.call('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.opts.clientId ?? 'mock-client',
          ...(this.opts.clientSecret ? { client_secret: this.opts.clientSecret } : {}),
          ...body,
        }),
      });
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    if (res.status === 400 || res.status === 401)
      throw new ProviderError('revoked', 'The provider rejected the grant');
    if (res.status === 429)
      throw new ProviderError('rate_limited', 'Rate limited', retryAfterMs(res));
    if (!res.ok) throw new ProviderError('transient', `Provider answered ${res.status}`);
    return this.toTokens((await res.json()) as Record<string, unknown>);
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    let tokens: TokenSet;
    try {
      tokens = await this.token({
        grant_type: 'authorization_code',
        code: input.code,
        code_verifier: input.codeVerifier,
        redirect_uri: input.redirectUri,
      });
    } catch (e) {
      // A bad or replayed code is an invalid request, not a revoked account.
      if (e instanceof ProviderError && e.kind === 'revoked')
        throw new ProviderError('invalid', 'The authorization code was rejected');
      throw e;
    }
    const res = await this.call('/v1/me', {
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    }).catch(() => {
      throw new ProviderError('transient', 'The provider could not be reached');
    });
    if (!res.ok) throw new ProviderError('invalid', 'The provider identity could not be read');
    const me = (await res.json()) as { id: string; name: string; handle?: string; type: string };
    // Test double of a grant that covers several Pages: accounts named `multi-*` need a target selection.
    if (me.id.startsWith('multi-')) throw new TargetSelectionError('Page');
    return {
      tokens,
      identity: {
        providerAccountId: me.id,
        displayName: me.name,
        ...(me.handle ? { handle: me.handle } : {}),
        accountType: me.type,
      },
    };
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async revoke(token: string): Promise<void> {
    await this.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined); // best effort: local disconnect never depends on the provider
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues: ValidationIssue[] = [];
    if (accountType !== 'test' && accountType !== 'metrics_unverified')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if (!scopes.includes('publish'))
      issues.push({ code: 'scope_missing', message: 'The publish scope was not granted' });
    if (req.text.trim().length === 0 && req.media.length === 0)
      issues.push({ code: 'empty_post', message: 'A post needs text or media' });
    if (req.text.length > MAX_TEXT)
      issues.push({ code: 'text_too_long', message: `Text exceeds ${MAX_TEXT} characters` });
    if (req.media.length > 10)
      issues.push({ code: 'too_many_media', message: 'At most 10 media items' });
    return issues.length ? { ok: false, issues } : { ok: true };
  }

  async publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    let res: Response;
    try {
      res = await this.call('/v1/posts', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': req.idempotencyKey,
        },
        body: JSON.stringify({ text: req.text, media: req.media }),
      });
    } catch {
      // The request may have reached the provider: never report this as a clean failure.
      return { status: 'uncertain' };
    }
    if (res.status === 200 || res.status === 201) {
      const b = (await res.json()) as { id: string; url?: string };
      return { status: 'published', providerPostId: b.id, ...(b.url ? { url: b.url } : {}) };
    }
    if (res.status === 202) {
      const b = (await res.json()) as { job_id: string };
      return { status: 'pending', providerJobId: b.job_id };
    }
    if (res.status === 401) return { status: 'revoked' };
    if (res.status === 429) return { status: 'rate_limited', retryAfterMs: retryAfterMs(res) };
    if (res.status === 400 || res.status === 422) {
      const b = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      return {
        status: 'invalid_content',
        code: b.error ?? 'invalid_content',
        message: b.message ?? 'Rejected by the provider',
      };
    }
    if (res.status === 504) return { status: 'uncertain' };
    const hint = retryAfterMs(res, 0);
    return {
      status: 'transient_failure',
      code: `http_${res.status}`,
      ...(hint > 0 ? { retryAfterMs: hint } : {}),
    };
  }

  async reconcile(
    accessToken: string,
    input: { idempotencyKey: string; providerJobId?: string },
  ): Promise<ReconcileOutcome> {
    try {
      const path = input.providerJobId
        ? `/v1/jobs/${encodeURIComponent(input.providerJobId)}`
        : `/v1/posts?idempotency_key=${encodeURIComponent(input.idempotencyKey)}`;
      const res = await this.call(path, { headers: { authorization: `Bearer ${accessToken}` } });
      if (res.status === 401) return { status: 'revoked' };
      if (res.status === 404) return { status: 'not_found' };
      if (!res.ok) return { status: 'unknown' };
      const b = (await res.json()) as {
        id?: string;
        url?: string;
        status?: string;
        job_id?: string;
      };
      if (b.status === 'processing' && b.job_id)
        return { status: 'pending', providerJobId: b.job_id };
      if (b.id)
        return { status: 'published', providerPostId: b.id, ...(b.url ? { url: b.url } : {}) };
      return { status: 'unknown' };
    } catch {
      return { status: 'unknown' };
    }
  }

  private async list<T>(
    path: string,
    accessToken: string,
    cursor: string | undefined,
    map: (b: Record<string, unknown>) => T[],
  ): Promise<Page<T>> {
    const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    let res: Response;
    try {
      res = await this.call(`${path}${q}`, { headers: { authorization: `Bearer ${accessToken}` } });
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    if (res.status === 401) throw new ProviderError('revoked', 'Access revoked');
    if (res.status === 429)
      throw new ProviderError('rate_limited', 'Rate limited', retryAfterMs(res));
    if (!res.ok) throw new ProviderError('transient', `Provider answered ${res.status}`);
    const b = (await res.json()) as Record<string, unknown>;
    return {
      items: map(b),
      ...(typeof b.next_cursor === 'string' ? { nextCursor: b.next_cursor } : {}),
    };
  }

  fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    return this.list('/v1/metrics', accessToken, cursor, (b) => b.items as MetricPoint[]);
  }

  fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    return this.list('/v1/inbox', accessToken, cursor, (b) => b.items as InboxEvent[]);
  }

  async fetchCompetitor(accessToken: string, handle: string): Promise<CompetitorSnapshot> {
    let res: Response;
    try {
      res = await this.call(`/v1/competitors/${encodeURIComponent(handle)}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    if (res.status === 401) throw new ProviderError('revoked', 'Access revoked');
    if (res.status === 404) throw new ProviderError('invalid', 'The account was not found');
    if (res.status === 429)
      throw new ProviderError('rate_limited', 'Rate limited', retryAfterMs(res));
    if (!res.ok) throw new ProviderError('transient', `Provider answered ${res.status}`);
    return (await res.json()) as CompetitorSnapshot;
  }
}
