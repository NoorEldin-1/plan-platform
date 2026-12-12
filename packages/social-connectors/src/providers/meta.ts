/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON bodies are untrusted and validated field by field */
import type { FailureHint } from './common.js';
import { ProviderError } from '../types.js';
import type { ProviderIdentity, TokenSet } from '../types.js';
import { RealAdapter, scopesOf } from './common.js';

/** Graph API errors (Facebook, Instagram, Threads) put the class in `error.code`, usually with HTTP 400. */
export const graphHint: FailureHint = (r) => {
  const e = r.json?.error;
  const code = Number(e?.code);
  if (!Number.isFinite(code)) return undefined;
  // 190: access token invalid/expired/revoked, 102: session expired, 467: invalid access token.
  if (code === 190 || code === 102 || code === 467) return 'revoked';
  // 4, 17, 32, 613: call/rate limits; 80001-80014: business use case limits; 368: temporarily blocked.
  if ([4, 17, 32, 613, 368].includes(code) || (code >= 80001 && code <= 80014))
    return 'rate_limited';
  // 1, 2: unknown / temporary service error.
  if (code === 1 || code === 2) return 'transient';
  // 10, 200-299: permissions; 100: invalid parameter; 9004/36000 etc: media problems.
  if (
    code === 10 ||
    code === 100 ||
    (code >= 200 && code <= 299) ||
    code === 9004 ||
    code === 36000
  )
    return 'invalid';
  return undefined;
};

/** Seconds to wait on the container-status loop between polls. */
export const POLL_MS = 2000;

/**
 * Instagram Login and Threads share one token model: a short-lived code token, exchanged for a 60-day token that
 * is refreshed with ITSELF (there is no refresh token). The access token is therefore stored as the refresh token,
 * which is what lets the shared token manager refresh it under the per-account lock.
 */
export abstract class LongLivedGraphAdapter extends RealAdapter {
  protected abstract readonly longLivedUrl: string;
  protected abstract readonly refreshUrl: string;
  protected abstract readonly exchangeGrant: string;
  protected abstract readonly refreshGrant: string;
  protected override hint = graphHint;

  protected abstract identityOf(token: string): Promise<ProviderIdentity>;

  protected override parseTokens(b: any): TokenSet {
    // Instagram wraps the token response in `data[0]` on some versions.
    const body = Array.isArray(b?.data) ? b.data[0] : b;
    const t = super.parseTokens(body, []);
    const scopes = scopesOf(body?.permissions);
    return { ...t, scopes: t.scopes.length ? t.scopes : scopes };
  }

  private withSelfRefresh(t: TokenSet, fallbackScopes: readonly string[]): TokenSet {
    return {
      ...t,
      refreshToken: t.accessToken,
      scopes: t.scopes.length ? t.scopes : [...fallbackScopes],
    };
  }

  private async getTokens(url: string, params: Record<string, string>): Promise<TokenSet> {
    let r;
    try {
      r = await this.http.send(`${url}?${new URLSearchParams(params)}`, {
        headers: { accept: 'application/json' },
      });
    } catch {
      throw new ProviderError('transient', 'The provider could not be reached');
    }
    if (!r.ok) throw this.tokenFailure(r, 'refresh');
    return this.parseTokens(r.json);
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const short = await this.tokenCall(
      this.oauth.tokenUrl,
      {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
      },
      'exchange',
    );
    let long: TokenSet;
    try {
      long = await this.getTokens(this.longLivedUrl, {
        grant_type: this.exchangeGrant,
        client_secret: this.opts.clientSecret,
        access_token: short.tokens.accessToken,
      });
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'revoked')
        throw new ProviderError('invalid', 'The token exchange was rejected');
      throw e;
    }
    const tokens = this.withSelfRefresh(long, this.defaultScopes);
    return { tokens, identity: await this.identityOf(tokens.accessToken) };
  }

  async refresh(token: string): Promise<TokenSet> {
    const t = await this.getTokens(this.refreshUrl, {
      grant_type: this.refreshGrant,
      access_token: token,
    });
    return this.withSelfRefresh(t, this.defaultScopes);
  }
}

/** How long after the attempt a matching post may appear (override: SOCIAL_<P>_RECONCILE_WINDOW_MS). */
export const DEFAULT_MATCH_WINDOW_MS = 3_600_000;

/**
 * Finds the one recent post that matches an attempt: published inside the attempt's time window and, when the
 * caller still has the text, carrying exactly that text. Zero or several candidates return undefined: the caller
 * must never guess between them.
 */
export function matchRecentPost(
  items: { id: string; text?: string; timestamp?: string }[],
  input: { text?: string; attemptedAt?: Date },
  windowMs = DEFAULT_MATCH_WINDOW_MS,
): string | undefined {
  // Time alone never links: a post the customer published by hand would match. The text is required.
  if (!input.attemptedAt || input.text === undefined) return undefined;
  // A caption-less (media-only) post would match every other caption-less post: treat it as no text.
  if (input.text.replace(/\r\n/g, '\n').trim() === '') return undefined;
  const from = input.attemptedAt.getTime() - 60_000;
  const to = input.attemptedAt.getTime() + windowMs;
  const norm = (s: string): string => s.replace(/\r\n/g, '\n').trim();
  const hits = items.filter((i) => {
    const t = i.timestamp ? Date.parse(i.timestamp) : NaN;
    if (!Number.isFinite(t) || t < from || t > to) return false;
    return norm(i.text ?? '') === norm(input.text as string);
  });
  return hits.length === 1 ? hits[0]!.id : undefined;
}
