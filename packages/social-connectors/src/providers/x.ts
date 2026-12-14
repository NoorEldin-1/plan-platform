import { asBlob } from './common.js';
import { ProviderError } from '../types.js';
import type {
  CompetitorSnapshot,
  InboxEvent,
  MediaRef,
  MetricPoint,
  Page,
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  TokenSet,
  ValidationResult,
} from '../types.js';
import {
  RealAdapter,
  baseValidation,
  result,
  str,
  type FailureHint,
  type OAuthSpec,
  type PublishCtx,
} from './common.js';

const API = 'https://api.x.com/2';
const CHUNK = 4 * 1024 * 1024;

/** X counts every URL as 23 characters regardless of its length. */
export function xWeightedLength(text: string): number {
  return text.replace(/https?:\/\/\S+/g, 'x'.repeat(23)).length;
}

/** 402 means the API credits are exhausted: nothing is wrong with the post, retry later. */
const xHint: FailureHint = (r) => (r.status === 402 ? 'rate_limited' : undefined);

/** X (Twitter) API v2 with OAuth 2.0 PKCE. */
export class XAdapter extends RealAdapter {
  readonly id = 'x' as const;
  readonly usesPkce = true;
  readonly defaultScopes = [
    'tweet.read',
    'tweet.write',
    'users.read',
    'offline.access',
    'media.write',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://x.com/i/oauth2/authorize',
    tokenUrl: `${API}/oauth2/token`,
    revokeUrl: `${API}/oauth2/revoke`,
    scopeSeparator: ' ',
    clientIdParam: 'client_id',
    clientAuth: 'basic',
  };
  protected override hint = xHint;
  protected override resetHeader = 'x-rate-limit-reset';

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const { tokens } = await this.tokenCall(
      this.oauth.tokenUrl,
      {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      },
      'exchange',
    );
    const me = await this.api(`${API}/users/me?user.fields=username,name`, {
      headers: this.bearer(tokens.accessToken),
    });
    const u = me.json?.data;
    const id = str(u?.id);
    if (!id) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      tokens,
      identity: {
        providerAccountId: id,
        displayName: str(u.name) ?? id,
        ...(str(u.username) ? { handle: u.username } : {}),
        accountType: 'profile',
      },
    };
  }

  /** X rotates the refresh token on every use: the caller must persist the new pair. */
  async refresh(refreshToken: string): Promise<TokenSet> {
    return (
      await this.tokenCall(
        this.oauth.tokenUrl,
        { grant_type: 'refresh_token', refresh_token: refreshToken },
        'refresh',
      )
    ).tokens;
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, ['tweet.write'], req, { maxText: Infinity, maxMedia: 4 });
    if (accountType !== 'profile')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if (xWeightedLength(req.text) > 280)
      issues.push({ code: 'text_too_long', message: 'Text exceeds 280 characters' });
    const videos = req.media.filter((m) => m.kind === 'video').length;
    if (videos > 1 || (videos === 1 && req.media.length > 1))
      issues.push({ code: 'media_mix', message: 'One video per post, and not mixed with images' });
    if (req.media.length > 0 && !scopes.includes('media.write'))
      issues.push({ code: 'scope_missing', message: 'The media.write scope was not granted' });
    return result(issues);
  }

  private form(bytes: Uint8Array, fields: Record<string, string>): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    f.set('media', asBlob(bytes));
    return f;
  }

  private async uploadMedia(ctx: PublishCtx, token: string, m: MediaRef): Promise<string> {
    const auth = { headers: this.bearer(token) };
    if (m.kind === 'image') {
      const bytes = await ctx.http.download(m.url, m.sizeBytes);
      const r = await ctx.step(
        `${API}/media/upload`,
        {
          method: 'POST',
          ...auth,
          body: this.form(bytes, { media_category: 'tweet_image', media_type: m.mimeType }),
        },
        undefined,
        true,
      );
      const id = str(r.json?.data?.id);
      if (!id) throw new Error('no media id');
      return id;
    }
    const source = await ctx.http.open(m.url, m.sizeBytes);
    try {
      const init = await ctx.step(
        `${API}/media/upload/initialize`,
        this.json(token, {
          media_type: m.mimeType,
          total_bytes: source.size,
          media_category: 'tweet_video',
        }),
      );
      const id = str(init.json?.data?.id);
      if (!id) throw new Error('no media id');
      for (let i = 0, off = 0; off < source.size; i += 1) {
        const chunk = await source.take(CHUNK);
        if (chunk.byteLength === 0) break;
        await ctx.step(
          `${API}/media/upload/${id}/append`,
          {
            method: 'POST',
            ...auth,
            body: this.form(chunk, { segment_index: String(i) }),
          },
          undefined,
          true,
        );
        off += chunk.byteLength;
      }
      let fin = await ctx.step(`${API}/media/upload/${id}/finalize`, { method: 'POST', ...auth });
      for (let polls = 0; polls < 5; polls += 1) {
        const p = fin.json?.data?.processing_info;
        if (!p || p.state === 'succeeded') return id;
        if (p.state === 'failed')
          throw new ProviderError('invalid', str(p.error?.message) ?? 'Video processing failed');
        await this.sleep(Math.min(Number(p.check_after_secs) || 2, 10) * 1000);
        fin = await ctx.step(`${API}/media/upload?command=STATUS&media_id=${id}`, auth);
      }
      // Nothing is posted yet, so a later attempt is safe.
      throw new ProviderError('transient', 'The video is still processing');
    } finally {
      await source.close();
    }
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const ids: string[] = [];
      for (const m of req.media) ids.push(await this.uploadMedia(ctx, accessToken, m));
      const r = await ctx.final(
        `${API}/tweets`,
        this.json(accessToken, {
          text: req.text,
          ...(ids.length ? { media: { media_ids: ids } } : {}),
        }),
      );
      const id = str(r.json?.data?.id);
      if (!id) throw new Error('no tweet id');
      return { status: 'published', providerPostId: id, url: `https://x.com/i/status/${id}` };
    });
  }

  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const me = await this.api(`${API}/users/me`, { headers: this.bearer(accessToken) });
    const uid = str(me.json?.data?.id);
    if (!uid) throw new ProviderError('invalid', 'The provider identity could not be read');
    const q = new URLSearchParams({
      'tweet.fields': 'public_metrics,created_at',
      max_results: '25',
      ...(cursor ? { pagination_token: cursor } : {}),
    });
    const r = await this.api(`${API}/users/${uid}/tweets?${q}`, {
      headers: this.bearer(accessToken),
    });
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const t of r.json?.data ?? [])
      for (const [metric, value] of Object.entries(t.public_metrics ?? {}))
        if (typeof value === 'number')
          items.push({ providerPostId: t.id, metric, value, collectedAt: at });
    const next = str(r.json?.meta?.next_token);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /** Posts that mention the account. Direct messages need the `dm.read` scope and are not offered. */
  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const me = await this.api(`${API}/users/me`, { headers: this.bearer(accessToken) });
    const uid = str(me.json?.data?.id);
    if (!uid) throw new ProviderError('invalid', 'The provider identity could not be read');
    const q = new URLSearchParams({
      'tweet.fields': 'created_at,author_id',
      expansions: 'author_id',
      'user.fields': 'username',
      max_results: '25',
      ...(cursor ? { pagination_token: cursor } : {}),
    });
    const r = await this.api(`${API}/users/${uid}/mentions?${q}`, {
      headers: this.bearer(accessToken),
    });
    const handles = new Map<string, string>(
      (r.json?.includes?.users ?? []).map((u: { id: string; username: string }) => [
        u.id,
        `@${u.username}`,
      ]),
    );
    const items: InboxEvent[] = [];
    for (const t of r.json?.data ?? []) {
      const id = str(t.id);
      if (!id) continue;
      items.push({
        id,
        kind: 'mention',
        from: handles.get(String(t.author_id)) ?? 'unknown',
        text: str(t.text) ?? '',
        at: str(t.created_at) ?? new Date().toISOString(),
      });
    }
    const next = str(r.json?.meta?.next_token);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /** Public figures of another account from the user lookup (`public_metrics`). Per-post counts are not read. */
  async fetchCompetitor(accessToken: string, handle: string): Promise<CompetitorSnapshot> {
    const name = handle.replace(/[^A-Za-z0-9_]/g, '');
    const r = await this.api(
      `${API}/users/by/username/${encodeURIComponent(name)}?user.fields=public_metrics,name`,
      { headers: this.bearer(accessToken) },
    );
    const u = r.json?.data;
    const id = str(u?.id);
    if (!id) throw new ProviderError('invalid', 'The account was not found');
    const m = u.public_metrics ?? {};
    return {
      providerProfileId: id,
      displayName: str(u.name) ?? name,
      followers: typeof m.followers_count === 'number' ? m.followers_count : null,
      mediaCount: typeof m.tweet_count === 'number' ? m.tweet_count : null,
      avgLikes: null,
      avgComments: null,
      sampledPosts: 0,
    };
  }
}
