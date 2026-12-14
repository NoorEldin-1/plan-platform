import { ProviderError } from '../types.js';
import type {
  CompetitorSnapshot,
  InboxEvent,
  MetricPoint,
  Page,
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  ReconcileInput,
  ReconcileOutcome,
  ValidationResult,
} from '../types.js';
import { baseValidation, result, str, type OAuthSpec, PublishCtx } from './common.js';
import { LongLivedGraphAdapter, matchRecentPost } from './meta.js';

/** Meta retires Graph versions after about two years: override with SOCIAL_INSTAGRAM_API_VERSION. */
export const DEFAULT_INSTAGRAM_VERSION = 'v24.0';

/** Instagram professional accounts via Instagram API with Instagram Login (content publishing flow). */
export class InstagramAdapter extends LongLivedGraphAdapter {
  readonly id = 'instagram' as const;
  readonly usesPkce = false;
  readonly defaultScopes = [
    'instagram_business_basic',
    'instagram_business_content_publish',
    'instagram_business_manage_comments',
    'instagram_business_manage_messages',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://www.instagram.com/oauth/authorize',
    tokenUrl: 'https://api.instagram.com/oauth/access_token',
    scopeSeparator: ',',
    clientIdParam: 'client_id',
    clientAuth: 'body',
    extraAuthParams: { enable_fb_login: '0', force_authentication: '1' },
  };
  protected readonly longLivedUrl = 'https://graph.instagram.com/access_token';
  protected readonly refreshUrl = 'https://graph.instagram.com/refresh_access_token';
  protected readonly exchangeGrant = 'ig_exchange_token';
  protected readonly refreshGrant = 'ig_refresh_token';

  private get g(): string {
    return `https://graph.instagram.com/${this.opts.extra?.apiVersion ?? DEFAULT_INSTAGRAM_VERSION}`;
  }

  protected async identityOf(token: string): Promise<ProviderIdentity> {
    const r = await this.api(`${this.g}/me?fields=user_id,username,name,account_type`, {
      headers: this.bearer(token),
    });
    const id = str(r.json?.user_id) ?? (r.json?.user_id ? String(r.json.user_id) : undefined);
    if (!id) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      providerAccountId: id,
      displayName: str(r.json?.name) ?? str(r.json?.username) ?? id,
      ...(str(r.json?.username) ? { handle: r.json.username } : {}),
      accountType: r.json?.account_type === 'MEDIA_CREATOR' ? 'creator' : 'business',
    };
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, 'instagram_business_content_publish', req, {
      maxText: 2200,
      maxMedia: 1,
      minMedia: 1,
    });
    if (accountType !== 'business' && accountType !== 'creator')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if ((req.text.match(/#/g) ?? []).length > 30)
      issues.push({ code: 'too_many_hashtags', message: 'At most 30 hashtags' });
    return result(issues);
  }

  private async userId(ctx: PublishCtx, token: string): Promise<string> {
    const me = await ctx.step(`${this.g}/me?fields=user_id`, { headers: this.bearer(token) });
    const id = me.json?.user_id ? String(me.json.user_id) : undefined;
    if (!id) throw new Error('no user id');
    return id;
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const m = req.media[0];
      if (!m) throw new Error('no media');
      const ig = await this.userId(ctx, accessToken);
      const container = await ctx.step(
        `${this.g}/${ig}/media`,
        this.json(
          accessToken,
          m.kind === 'video'
            ? { media_type: 'REELS', video_url: m.url, caption: req.text }
            : { image_url: m.url, caption: req.text },
        ),
      );
      const cid = str(container.json?.id);
      if (!cid) throw new Error('no container id');
      // Videos are processed asynchronously; publishing happens from reconcile once FINISHED.
      if (m.kind === 'video') return { status: 'pending', providerJobId: cid };
      const done = await ctx.final(
        `${this.g}/${ig}/media_publish`,
        this.json(accessToken, { creation_id: cid }),
      );
      const id = str(done.json?.id);
      if (!id) throw new Error('no media id');
      return { status: 'published', providerPostId: id };
    });
  }

  /**
   * The container is live but its media id is not exposed by the API. Match it against recent posts; with no
   * unique match report published WITHOUT an id (metrics link pending) rather than guessing.
   */
  private async publishedOutcome(
    accessToken: string,
    input: ReconcileInput,
  ): Promise<ReconcileOutcome> {
    try {
      const r = await this.http.send(`${this.g}/me/media?fields=id,caption,timestamp&limit=25`, {
        headers: this.bearer(accessToken),
      });
      if (r.ok) {
        const items = ((r.json?.data ?? []) as Record<string, string>[]).map((p) => ({
          id: String(p.id),
          ...(p.caption ? { text: p.caption } : {}),
          ...(p.timestamp ? { timestamp: p.timestamp } : {}),
        }));
        const id = matchRecentPost(
          items,
          input,
          Number(this.opts.extra?.reconcileWindowMs) || undefined,
        );
        if (id) return { status: 'published', providerPostId: id };
      }
    } catch {
      // fall through to the unlinked result
    }
    return { status: 'published', metricsLinkPending: true };
  }

  override async reconcile(accessToken: string, input: ReconcileInput): Promise<ReconcileOutcome> {
    // Without a container id there is no lookup that can prove absence.
    if (!input.providerJobId) return { status: 'unknown' };
    const jobId = input.providerJobId;
    try {
      const st = await this.http.send(`${this.g}/${encodeURIComponent(jobId)}?fields=status_code`, {
        headers: this.bearer(accessToken),
      });
      if (st.status === 401) return { status: 'revoked' };
      if (!st.ok) return { status: 'unknown' };
      const code = st.json?.status_code;
      if (code === 'IN_PROGRESS') return { status: 'pending', providerJobId: jobId };
      if (code === 'ERROR' || code === 'EXPIRED') return { status: 'not_found' };
      if (code === 'PUBLISHED') return this.publishedOutcome(accessToken, input);
      if (code !== 'FINISHED') return { status: 'unknown' };
      const me = await this.http.send(`${this.g}/me?fields=user_id`, {
        headers: this.bearer(accessToken),
      });
      const ig = me.json?.user_id ? String(me.json.user_id) : undefined;
      if (!me.ok || !ig) return { status: 'unknown' };
      const pub = await this.http.send(
        `${this.g}/${ig}/media_publish`,
        this.json(accessToken, { creation_id: jobId }),
      );
      if (pub.status === 401) return { status: 'revoked' };
      const id = str(pub.json?.id);
      return pub.ok && id ? { status: 'published', providerPostId: id } : { status: 'unknown' };
    } catch {
      return { status: 'unknown' };
    }
  }

  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const q = new URLSearchParams({
      fields: 'id,like_count,comments_count',
      limit: '25',
      ...(cursor ? { after: cursor } : {}),
    });
    const r = await this.api(`${this.g}/me/media?${q}`, { headers: this.bearer(accessToken) });
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const p of r.json?.data ?? []) {
      if (typeof p.like_count === 'number')
        items.push({ providerPostId: p.id, metric: 'likes', value: p.like_count, collectedAt: at });
      if (typeof p.comments_count === 'number')
        items.push({
          providerPostId: p.id,
          metric: 'comments',
          value: p.comments_count,
          collectedAt: at,
        });
    }
    const next = r.json?.paging?.next ? str(r.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const q = new URLSearchParams({
      fields: 'id,comments.limit(25){id,text,username,timestamp}',
      limit: '10',
      ...(cursor ? { after: cursor } : {}),
    });
    const r = await this.api(`${this.g}/me/media?${q}`, { headers: this.bearer(accessToken) });
    const items: InboxEvent[] = [];
    for (const p of r.json?.data ?? [])
      for (const c of p.comments?.data ?? [])
        items.push({
          id: String(c.id),
          kind: 'comment',
          from: str(c.username) ?? 'unknown',
          text: str(c.text) ?? '',
          at: str(c.timestamp) ?? new Date().toISOString(),
        });
    const next = r.json?.paging?.next ? str(r.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /**
   * Public figures of another professional account through Business Discovery (the connected account's token is the
   * lens). Personal accounts are not discoverable: the provider rejects them and that is reported as `invalid`.
   */
  async fetchCompetitor(accessToken: string, handle: string): Promise<CompetitorSnapshot> {
    const me = await this.api(`${this.g}/me?fields=user_id`, { headers: this.bearer(accessToken) });
    const uid = str(me.json?.user_id) ?? (me.json?.user_id ? String(me.json.user_id) : undefined);
    if (!uid) throw new ProviderError('invalid', 'The provider identity could not be read');
    const name = handle.replace(/[^A-Za-z0-9._]/g, '');
    const fields = `business_discovery.username(${name}){id,username,name,followers_count,media_count,media.limit(12){like_count,comments_count}}`;
    const r = await this.api(`${this.g}/${uid}?${new URLSearchParams({ fields })}`, {
      headers: this.bearer(accessToken),
    });
    const bd = r.json?.business_discovery;
    const id = str(bd?.id) ?? (bd?.id ? String(bd.id) : undefined);
    if (!id)
      throw new ProviderError(
        'invalid',
        'The account was not found or is not a professional account',
      );
    const media: { like_count?: number; comments_count?: number }[] = bd.media?.data ?? [];
    const avg = (key: 'like_count' | 'comments_count'): number | null => {
      const v = media.map((m) => m[key]).filter((n): n is number => typeof n === 'number');
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    return {
      providerProfileId: id,
      displayName: str(bd.name) ?? str(bd.username) ?? name,
      followers: typeof bd.followers_count === 'number' ? bd.followers_count : null,
      mediaCount: typeof bd.media_count === 'number' ? bd.media_count : null,
      avgLikes: avg('like_count'),
      avgComments: avg('comments_count'),
      sampledPosts: media.length,
    };
  }
}
