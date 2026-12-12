import { ProviderError } from '../types.js';
import type {
  InboxEvent,
  MetricPoint,
  Page,
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  TokenSet,
  ValidationResult,
} from '../types.js';
import {
  TargetSelectionError,
  RealAdapter,
  baseValidation,
  result,
  str,
  type OAuthSpec,
} from './common.js';
import { graphHint } from './meta.js';

/** Meta retires Graph versions after about two years: override with SOCIAL_FACEBOOK_API_VERSION. */
export const DEFAULT_FACEBOOK_VERSION = 'v24.0';

/** Facebook Pages via the Graph API. Personal profiles cannot be published to through the API. */
export class FacebookAdapter extends RealAdapter {
  readonly id = 'facebook' as const;
  readonly usesPkce = false;
  readonly defaultScopes = [
    'pages_show_list',
    'pages_manage_posts',
    'pages_read_engagement',
    'pages_read_user_content',
    'pages_manage_engagement',
    'pages_messaging',
    'read_insights',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: `https://www.facebook.com/${this.ver}/dialog/oauth`,
    tokenUrl: `${this.graph}/oauth/access_token`,
    scopeSeparator: ',',
    clientIdParam: 'client_id',
    clientAuth: 'body',
  };
  protected override hint = graphHint;

  private get ver(): string {
    return this.opts.extra?.apiVersion ?? DEFAULT_FACEBOOK_VERSION;
  }

  private get graph(): string {
    return `https://graph.facebook.com/${this.ver}`;
  }

  private longLived(token: string): Promise<{ tokens: TokenSet; raw: unknown }> {
    return this.tokenCall(
      this.oauth.tokenUrl,
      { grant_type: 'fb_exchange_token', fb_exchange_token: token },
      'refresh',
    );
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const short = await this.tokenCall(
      this.oauth.tokenUrl,
      { code: input.code, redirect_uri: input.redirectUri },
      'exchange',
    );
    const long = await this.longLived(short.tokens.accessToken);
    const user = long.tokens.accessToken;
    const [pages, perms] = await Promise.all([
      this.api(`${this.graph}/me/accounts?fields=id,name,username,access_token`, {
        headers: this.bearer(user),
      }),
      this.api(`${this.graph}/me/permissions`, { headers: this.bearer(user) }),
    ]);
    // One connection is one Page: the first Page the user granted. Page selection is a UI follow-up.
    const list: unknown[] = pages.json?.data ?? [];
    if (list.length > 1) throw new TargetSelectionError('Facebook Page');
    const page = pages.json?.data?.[0];
    const token = str(page?.access_token);
    if (!page || !token || !str(page.id))
      throw new ProviderError('invalid', 'No Facebook Page was granted');
    const scopes: string[] = (perms.json?.data ?? [])
      .filter((p: { status?: string }) => p.status === 'granted')
      .map((p: { permission: string }) => p.permission);
    return {
      // A Page token derived from a long-lived user token does not expire.
      tokens: { accessToken: token, scopes },
      identity: {
        providerAccountId: String(page.id),
        displayName: str(page.name) ?? String(page.id),
        ...(str(page.username) ? { handle: page.username } : {}),
        accountType: 'page',
      },
    };
  }

  async refresh(token: string): Promise<TokenSet> {
    return (await this.longLived(token)).tokens;
  }

  override async revoke(token: string): Promise<void> {
    await this.http
      .send(`${this.graph}/me/permissions`, { method: 'DELETE', headers: this.bearer(token) })
      .catch(() => undefined);
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, 'pages_manage_posts', req, {
      maxText: 63_206,
      maxMedia: 10,
    });
    if (accountType !== 'page')
      issues.push({ code: 'account_type_unsupported', message: 'Only Pages can be published to' });
    const videos = req.media.filter((m) => m.kind === 'video').length;
    if (videos > 1 || (videos === 1 && req.media.length > 1))
      issues.push({ code: 'media_mix', message: 'One video per post, and not mixed with images' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const me = await ctx.step(`${this.graph}/me?fields=id`, {
        headers: this.bearer(accessToken),
      });
      const pageId = str(me.json?.id);
      if (!pageId) throw new Error('no page id');
      const post = (id: string): PublishOutcome => ({
        status: 'published',
        providerPostId: id,
        url: `https://www.facebook.com/${id}`,
      });
      const media = req.media;
      if (media.length === 1 && media[0]) {
        const m = media[0];
        const r =
          m.kind === 'video'
            ? await ctx.final(
                `${this.graph}/${pageId}/videos`,
                this.json(accessToken, { file_url: m.url, description: req.text }),
              )
            : await ctx.final(
                `${this.graph}/${pageId}/photos`,
                this.json(accessToken, { url: m.url, caption: req.text, published: true }),
              );
        const id = str(r.json?.post_id) ?? str(r.json?.id);
        if (!id) throw new Error('no id');
        return post(id);
      }
      const attached: { media_fbid: string }[] = [];
      for (const m of media) {
        const r = await ctx.step(
          `${this.graph}/${pageId}/photos`,
          this.json(accessToken, { url: m.url, published: false }),
        );
        const id = str(r.json?.id);
        if (!id) throw new Error('no photo id');
        attached.push({ media_fbid: id });
      }
      const r = await ctx.final(
        `${this.graph}/${pageId}/feed`,
        this.json(accessToken, {
          message: req.text,
          ...(attached.length ? { attached_media: attached } : {}),
        }),
      );
      const id = str(r.json?.id);
      if (!id) throw new Error('no id');
      return post(id);
    });
  }

  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const q = new URLSearchParams({
      fields: 'id,likes.summary(true).limit(0),comments.summary(true).limit(0),shares',
      limit: '25',
      ...(cursor ? { after: cursor } : {}),
    });
    const r = await this.api(`${this.graph}/me/posts?${q}`, { headers: this.bearer(accessToken) });
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const p of r.json?.data ?? []) {
      const m = (metric: string, value: unknown): void => {
        if (typeof value === 'number')
          items.push({ providerPostId: p.id, metric, value, collectedAt: at });
      };
      m('likes', p.likes?.summary?.total_count);
      m('comments', p.comments?.summary?.total_count);
      m('shares', p.shares?.count ?? 0);
    }
    const next = r.json?.paging?.next ? str(r.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const q = new URLSearchParams({
      fields: 'id,comments.limit(25){id,message,from,created_time}',
      limit: '10',
      ...(cursor ? { after: cursor } : {}),
    });
    const r = await this.api(`${this.graph}/me/posts?${q}`, { headers: this.bearer(accessToken) });
    const items: InboxEvent[] = [];
    for (const p of r.json?.data ?? [])
      for (const c of p.comments?.data ?? [])
        items.push({
          id: String(c.id),
          kind: 'comment',
          from: str(c.from?.name) ?? 'unknown',
          text: str(c.message) ?? '',
          at: str(c.created_time) ?? new Date().toISOString(),
        });
    const next = r.json?.paging?.next ? str(r.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
}
