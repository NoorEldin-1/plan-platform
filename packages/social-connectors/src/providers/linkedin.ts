import { asBody } from './common.js';
import { ProviderError } from '../types.js';
import type {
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
  type OAuthSpec,
  type PublishCtx,
} from './common.js';

const API = 'https://api.linkedin.com';
/** LinkedIn supports each monthly version for about a year: override with SOCIAL_LINKEDIN_API_VERSION. */
export const DEFAULT_LINKEDIN_VERSION = '202601';

/** LinkedIn text uses a reserved-character markup; unescaped characters truncate the post. */
export function escapeLinkedInText(s: string): string {
  return s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
}

/**
 * LinkedIn member profiles via the Posts API. Organization pages need the Community Management product and an
 * organization picker; the adapter publishes as the connected member until that is built.
 */
export class LinkedInAdapter extends RealAdapter {
  readonly id = 'linkedin' as const;
  readonly usesPkce = false;
  /**
   * Organization analytics and comments need the Community Management product (`r_organization_social` and
   * `r_organization_admin`); an app without it cannot even authorize those scopes. They are requested only when
   * `SOCIAL_LINKEDIN_COMMUNITY_MANAGEMENT=true` (readiness register: enable after LinkedIn approves the product).
   */
  readonly defaultScopes: readonly string[] =
    this.opts.extra?.communityManagement === 'true'
      ? ['openid', 'profile', 'w_member_social', 'r_organization_social', 'r_organization_admin']
      : ['openid', 'profile', 'w_member_social'];
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    revokeUrl: 'https://www.linkedin.com/oauth/v2/revoke',
    scopeSeparator: ' ',
    clientIdParam: 'client_id',
    clientAuth: 'body',
  };

  private rest(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return this.bearer(token, {
      'linkedin-version': this.opts.extra?.apiVersion ?? DEFAULT_LINKEDIN_VERSION,
      'x-restli-protocol-version': '2.0.0',
      ...extra,
    });
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const { tokens } = await this.tokenCall(
      this.oauth.tokenUrl,
      { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri },
      'exchange',
    );
    const me = await this.api(`${API}/v2/userinfo`, { headers: this.bearer(tokens.accessToken) });
    const sub = str(me.json?.sub);
    if (!sub) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      tokens,
      identity: {
        providerAccountId: sub,
        displayName: str(me.json?.name) ?? sub,
        accountType: 'member',
      },
    };
  }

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
    const issues = baseValidation(scopes, 'w_member_social', req, { maxText: 3000, maxMedia: 20 });
    if (accountType !== 'member')
      issues.push({
        code: 'account_type_unsupported',
        message: 'Only member profiles can be published to for now',
      });
    const videos = req.media.filter((m) => m.kind === 'video').length;
    if (videos > 1 || (videos === 1 && req.media.length > 1))
      issues.push({ code: 'media_mix', message: 'One video per post, and not mixed with images' });
    return result(issues);
  }

  private async uploadImage(ctx: PublishCtx, token: string, owner: string, m: MediaRef) {
    const init = await ctx.step(`${API}/rest/images?action=initializeUpload`, {
      method: 'POST',
      headers: this.rest(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ initializeUploadRequest: { owner } }),
    });
    const url = str(init.json?.value?.uploadUrl);
    const urn = str(init.json?.value?.image);
    if (!url || !urn) throw new Error('bad upload init');
    const bytes = await ctx.http.download(m.url, m.sizeBytes);
    await ctx.step(
      url,
      {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        body: asBody(bytes),
      },
      undefined,
      true,
    );
    return urn;
  }

  private async uploadVideo(ctx: PublishCtx, token: string, owner: string, m: MediaRef) {
    const source = await ctx.http.open(m.url, m.sizeBytes);
    try {
      const init = await ctx.step(`${API}/rest/videos?action=initializeUpload`, {
        method: 'POST',
        headers: this.rest(token, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          initializeUploadRequest: {
            owner,
            fileSizeBytes: source.size,
            uploadCaptions: false,
            uploadThumbnail: false,
          },
        }),
      });
      const urn = str(init.json?.value?.video);
      const uploadToken =
        typeof init.json?.value?.uploadToken === 'string' ? init.json.value.uploadToken : '';
      const parts: { uploadUrl: string; firstByte: number; lastByte: number }[] =
        init.json?.value?.uploadInstructions ?? [];
      if (!urn || parts.length === 0) throw new Error('bad upload init');
      const etags: string[] = [];
      for (const p of parts) {
        const chunk = await source.take(p.lastByte - p.firstByte + 1);
        const up = await ctx.step(
          p.uploadUrl,
          {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body: asBody(chunk),
          },
          undefined,
          true,
        );
        const etag = up.headers.get('etag');
        if (!etag) throw new Error('missing etag');
        etags.push(etag);
      }
      await ctx.step(`${API}/rest/videos?action=finalizeUpload`, {
        method: 'POST',
        headers: this.rest(token, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          finalizeUploadRequest: { video: urn, uploadToken, uploadedPartIds: etags },
        }),
      });
      return urn;
    } finally {
      await source.close();
    }
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const me = await ctx.step(`${API}/v2/userinfo`, { headers: this.bearer(accessToken) });
      const sub = str(me.json?.sub);
      if (!sub) throw new Error('no member id');
      const author = `urn:li:person:${sub}`;
      let content: unknown;
      const first = req.media[0];
      if (first?.kind === 'video') {
        content = { media: { id: await this.uploadVideo(ctx, accessToken, author, first) } };
      } else if (req.media.length === 1 && first) {
        content = { media: { id: await this.uploadImage(ctx, accessToken, author, first) } };
      } else if (req.media.length > 1) {
        const images = [];
        for (const m of req.media)
          images.push({ id: await this.uploadImage(ctx, accessToken, author, m) });
        content = { multiImage: { images } };
      }
      const r = await ctx.final(`${API}/rest/posts`, {
        method: 'POST',
        headers: this.rest(accessToken, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          author,
          commentary: escapeLinkedInText(req.text),
          visibility: 'PUBLIC',
          distribution: {
            feedDistribution: 'MAIN_FEED',
            targetEntities: [],
            thirdPartyDistributionChannels: [],
          },
          ...(content ? { content } : {}),
          lifecycleState: 'PUBLISHED',
          isReshareDisabledByAuthor: false,
        }),
      });
      const id = r.headers.get('x-restli-id') ?? str(r.json?.id);
      if (!id) throw new Error('no post id');
      return {
        status: 'published',
        providerPostId: id,
        url: `https://www.linkedin.com/feed/update/${id}`,
      };
    });
  }

  /** The first organization page the member administers (Community Management), or undefined for a plain member. */
  private async organizationUrn(token: string): Promise<string | undefined> {
    const r = await this.api(
      `${API}/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=1`,
      { headers: this.rest(token) },
    );
    return str(r.json?.elements?.[0]?.organization);
  }

  /**
   * Share statistics of the organization page, one point per metric per post. Member profiles have no analytics API,
   * so a connection without an administered page is `unsupported` (never an empty success).
   */
  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const org = await this.organizationUrn(accessToken);
    if (!org)
      throw new ProviderError(
        'unsupported',
        'LinkedIn member profiles have no analytics API; connect an organization page',
      );
    const start = Number(cursor) || 0;
    const q = new URLSearchParams({
      q: 'organizationalEntity',
      organizationalEntity: org,
      count: '25',
      start: String(start),
    });
    const r = await this.api(`${API}/rest/organizationalEntityShareStatistics?${q}`, {
      headers: this.rest(accessToken),
    });
    const names: Record<string, string> = {
      impressionCount: 'impressions',
      uniqueImpressionsCount: 'reach',
      clickCount: 'clicks',
      likeCount: 'likes',
      commentCount: 'comments',
      shareCount: 'shares',
    };
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const e of r.json?.elements ?? []) {
      const post = str(e.share) ?? str(e.ugcPost);
      if (!post) continue;
      for (const [field, metric] of Object.entries(names)) {
        const value = e.totalShareStatistics?.[field];
        if (typeof value === 'number')
          items.push({ providerPostId: post, metric, value, collectedAt: at });
      }
    }
    const total = Number(r.json?.paging?.total);
    const count = Array.isArray(r.json?.elements) ? r.json.elements.length : 0;
    const next = start + count;
    return { items, ...(count > 0 && next < total ? { nextCursor: String(next) } : {}) };
  }

  /** Comments on the author's recent posts (organization page when administered, otherwise the member). */
  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const author = (await this.organizationUrn(accessToken)) ?? (await this.memberUrn(accessToken));
    const start = Number(cursor) || 0;
    const posts = await this.api(
      `${API}/rest/posts?${new URLSearchParams({
        q: 'author',
        author,
        count: '10',
        start: String(start),
      })}`,
      { headers: this.rest(accessToken) },
    );
    const items: InboxEvent[] = [];
    for (const p of posts.json?.elements ?? []) {
      const urn = str(p.id);
      if (!urn) continue;
      const cs = await this.api(
        `${API}/rest/socialActions/${encodeURIComponent(urn)}/comments?count=25`,
        { headers: this.rest(accessToken) },
      );
      for (const c of cs.json?.elements ?? []) {
        const id = str(c['$URN']) ?? str(c.id);
        if (!id) continue;
        const time = Number(c.created?.time);
        items.push({
          id,
          kind: 'comment',
          from: str(c.actor) ?? 'unknown',
          text: str(c.message?.text) ?? '',
          at:
            Number.isFinite(time) && time > 0
              ? new Date(time).toISOString()
              : new Date().toISOString(),
        });
      }
    }
    const count = Array.isArray(posts.json?.elements) ? posts.json.elements.length : 0;
    const total = Number(posts.json?.paging?.total);
    const next = start + count;
    return { items, ...(count > 0 && next < total ? { nextCursor: String(next) } : {}) };
  }

  private async memberUrn(token: string): Promise<string> {
    const me = await this.api(`${API}/v2/userinfo`, { headers: this.bearer(token) });
    const sub = str(me.json?.sub);
    if (!sub) throw new ProviderError('invalid', 'The provider identity could not be read');
    return `urn:li:person:${sub}`;
  }
}
