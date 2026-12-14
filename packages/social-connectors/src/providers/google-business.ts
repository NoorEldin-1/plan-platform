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
import { TargetSelectionError, baseValidation, result, str, type PublishCtx } from './common.js';
import { GoogleAdapter } from './google.js';

const ACCOUNTS = 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts';
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1';
const V4 = 'https://mybusiness.googleapis.com/v4';
const SCOPE = 'https://www.googleapis.com/auth/business.manage';

/**
 * Google Business Profile local posts. One connection is the first location the Google account manages;
 * location selection is a follow-up. The API requires an approved Business Profile API project.
 */
export class GoogleBusinessAdapter extends GoogleAdapter {
  readonly id = 'google_business' as const;
  readonly defaultScopes = [SCOPE] as const;

  private async location(
    get: (url: string) => Promise<{ json: any }>, // eslint-disable-line @typescript-eslint/no-explicit-any
  ): Promise<{ name: string; title: string }> {
    const acc = await get(`${ACCOUNTS}`);
    if ((acc.json?.accounts?.length ?? 0) > 1)
      throw new TargetSelectionError('Business Profile account');
    const account = str(acc.json?.accounts?.[0]?.name);
    if (!account) throw new ProviderError('invalid', 'No Business Profile account was found');
    const loc = await get(`${INFO}/${account}/locations?readMask=name,title&pageSize=2`);
    if ((loc.json?.locations?.length ?? 0) > 1 || str(loc.json?.nextPageToken))
      throw new TargetSelectionError('Business Profile location');
    const l = loc.json?.locations?.[0];
    const name = str(l?.name);
    if (!name) throw new ProviderError('invalid', 'No Business Profile location was found');
    return { name: `${account}/${name}`, title: str(l.title) ?? name };
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const tokens = await this.googleExchange(input);
    const loc = await this.location((u) =>
      this.api(u, { headers: this.bearer(tokens.accessToken) }),
    );
    return {
      tokens,
      identity: { providerAccountId: loc.name, displayName: loc.title, accountType: 'location' },
    };
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, SCOPE, req, {
      maxText: 1500,
      maxMedia: 1,
      kinds: ['image'],
    });
    if (accountType !== 'location')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if (req.text.trim().length === 0)
      issues.push({ code: 'text_required', message: 'A local post needs text' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx: PublishCtx) => {
      const loc = await this.location((u) => ctx.step(u, { headers: this.bearer(accessToken) }));
      const m = req.media[0];
      const r = await ctx.final(
        `${V4}/${loc.name}/localPosts`,
        this.json(accessToken, {
          languageCode: this.opts.extra?.languageCode ?? 'en',
          summary: req.text,
          topicType: 'STANDARD',
          ...(m ? { media: [{ mediaFormat: 'PHOTO', sourceUrl: m.url }] } : {}),
        }),
      );
      const id = str(r.json?.name);
      if (!id) throw new Error('no post name');
      return {
        status: 'published',
        providerPostId: id,
        ...(str(r.json?.searchUrl) ? { url: r.json.searchUrl } : {}),
      };
    });
  }

  private authed(token: string) {
    return (u: string, init: RequestInit = {}) =>
      this.api(u, { ...init, headers: { ...this.bearer(token), ...(init.headers as object) } });
  }

  /** Insights of the location's local posts (the post id is the local post resource name). */
  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const get = this.authed(accessToken);
    const loc = await this.location(get);
    const list = await get(
      `${V4}/${loc.name}/localPosts?${new URLSearchParams({
        pageSize: '25',
        ...(cursor ? { pageToken: cursor } : {}),
      })}`,
    );
    const names: string[] = (list.json?.localPosts ?? [])
      .map((p: { name?: string }) => str(p.name))
      .filter((n: string | undefined): n is string => !!n);
    const items: MetricPoint[] = [];
    if (names.length > 0) {
      const ins = await get(`${V4}/${loc.name}/localPosts:reportInsights`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          localPostNames: names,
          basicRequest: { metricRequests: [{ metric: 'ALL' }] },
        }),
      });
      const at = new Date().toISOString();
      for (const m of ins.json?.localPostMetrics ?? []) {
        const post = str(m.localPostName);
        if (!post) continue;
        for (const v of m.metricValues ?? []) {
          const value = Number(v.totalValue?.value ?? 0);
          const metric = str(v.metric);
          if (metric && Number.isFinite(value))
            items.push({
              providerPostId: post,
              metric: metric.toLowerCase(),
              value,
              collectedAt: at,
            });
        }
      }
    }
    const next = str(list.json?.nextPageToken);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /** Customer reviews of the location are the community inbox of Business Profile (kind `comment`). */
  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const get = this.authed(accessToken);
    const loc = await this.location(get);
    const r = await get(
      `${V4}/${loc.name}/reviews?${new URLSearchParams({
        pageSize: '25',
        orderBy: 'updateTime desc',
        ...(cursor ? { pageToken: cursor } : {}),
      })}`,
    );
    const items: InboxEvent[] = [];
    for (const rv of r.json?.reviews ?? []) {
      const id = str(rv.reviewId) ?? str(rv.name);
      if (!id) continue;
      items.push({
        id,
        kind: 'comment',
        from: str(rv.reviewer?.displayName) ?? 'unknown',
        text: str(rv.comment) ?? str(rv.starRating) ?? '',
        at: str(rv.updateTime) ?? str(rv.createTime) ?? new Date().toISOString(),
      });
    }
    const next = str(r.json?.nextPageToken);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
}
