import { ProviderError } from '../types.js';
import type {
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
import { baseValidation, result, str, type OAuthSpec } from './common.js';
import { LongLivedGraphAdapter, matchRecentPost } from './meta.js';

/** Override with SOCIAL_THREADS_API_VERSION. */
export const DEFAULT_THREADS_VERSION = 'v1.0';

/** Threads profiles via the Threads API (create container, then publish). */
export class ThreadsAdapter extends LongLivedGraphAdapter {
  readonly id = 'threads' as const;
  readonly usesPkce = false;
  readonly defaultScopes = [
    'threads_basic',
    'threads_content_publish',
    'threads_manage_replies',
    'threads_read_replies',
    'threads_manage_insights',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://threads.net/oauth/authorize',
    tokenUrl: 'https://graph.threads.net/oauth/access_token',
    scopeSeparator: ',',
    clientIdParam: 'client_id',
    clientAuth: 'body',
  };
  protected readonly longLivedUrl = 'https://graph.threads.net/access_token';
  protected readonly refreshUrl = 'https://graph.threads.net/refresh_access_token';
  protected readonly exchangeGrant = 'th_exchange_token';
  protected readonly refreshGrant = 'th_refresh_token';

  private get g(): string {
    return `https://graph.threads.net/${this.opts.extra?.apiVersion ?? DEFAULT_THREADS_VERSION}`;
  }

  protected async identityOf(token: string): Promise<ProviderIdentity> {
    const r = await this.api(`${this.g}/me?fields=id,username,name`, {
      headers: this.bearer(token),
    });
    const id = r.json?.id ? String(r.json.id) : undefined;
    if (!id) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      providerAccountId: id,
      displayName: str(r.json?.name) ?? str(r.json?.username) ?? id,
      ...(str(r.json?.username) ? { handle: r.json.username } : {}),
      accountType: 'profile',
    };
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, 'threads_content_publish', req, {
      maxText: 500,
      maxMedia: 1,
    });
    if (accountType !== 'profile')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const me = await ctx.step(`${this.g}/me?fields=id`, { headers: this.bearer(accessToken) });
      const user = str(me.json?.id);
      if (!user) throw new Error('no user id');
      const m = req.media[0];
      const body = m
        ? m.kind === 'video'
          ? { media_type: 'VIDEO', video_url: m.url, text: req.text }
          : { media_type: 'IMAGE', image_url: m.url, text: req.text }
        : { media_type: 'TEXT', text: req.text };
      const c = await ctx.step(`${this.g}/${user}/threads`, this.json(accessToken, body));
      const cid = str(c.json?.id);
      if (!cid) throw new Error('no container id');
      // Media containers need processing time; publishing then happens from reconcile.
      if (m) return { status: 'pending', providerJobId: cid };
      const done = await ctx.final(
        `${this.g}/${user}/threads_publish`,
        this.json(accessToken, { creation_id: cid }),
      );
      const id = str(done.json?.id);
      if (!id) throw new Error('no post id');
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
      const r = await this.http.send(`${this.g}/me/threads?fields=id,text,timestamp&limit=25`, {
        headers: this.bearer(accessToken),
      });
      if (r.ok) {
        const items = ((r.json?.data ?? []) as Record<string, string>[]).map((p) => ({
          id: String(p.id),
          ...(p.text ? { text: p.text } : {}),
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
    if (!input.providerJobId) return { status: 'unknown' };
    const jobId = input.providerJobId;
    try {
      const st = await this.http.send(`${this.g}/${encodeURIComponent(jobId)}?fields=status`, {
        headers: this.bearer(accessToken),
      });
      if (st.status === 401) return { status: 'revoked' };
      if (!st.ok) return { status: 'unknown' };
      const s = st.json?.status;
      if (s === 'IN_PROGRESS') return { status: 'pending', providerJobId: jobId };
      if (s === 'ERROR' || s === 'EXPIRED') return { status: 'not_found' };
      if (s === 'PUBLISHED') return this.publishedOutcome(accessToken, input);
      if (s !== 'FINISHED') return { status: 'unknown' };
      const me = await this.http.send(`${this.g}/me?fields=id`, {
        headers: this.bearer(accessToken),
      });
      const user = str(me.json?.id);
      if (!me.ok || !user) return { status: 'unknown' };
      const pub = await this.http.send(
        `${this.g}/${user}/threads_publish`,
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
      fields: 'id',
      limit: '25',
      ...(cursor ? { after: cursor } : {}),
    });
    const list = await this.api(`${this.g}/me/threads?${q}`, { headers: this.bearer(accessToken) });
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const p of list.json?.data ?? []) {
      const ins = await this.api(
        `${this.g}/${p.id}/insights?metric=views,likes,replies,reposts,quotes`,
        { headers: this.bearer(accessToken) },
      );
      for (const m of ins.json?.data ?? []) {
        const v = m.values?.[0]?.value;
        if (typeof v === 'number')
          items.push({ providerPostId: p.id, metric: String(m.name), value: v, collectedAt: at });
      }
    }
    const next = list.json?.paging?.next ? str(list.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /** Replies to the account's recent threads (needs `threads_read_replies`). */
  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const list = await this.api(
      `${this.g}/me/threads?${new URLSearchParams({
        fields: 'id',
        limit: '10',
        ...(cursor ? { after: cursor } : {}),
      })}`,
      { headers: this.bearer(accessToken) },
    );
    const items: InboxEvent[] = [];
    for (const p of list.json?.data ?? []) {
      const r = await this.api(
        `${this.g}/${p.id}/replies?fields=id,text,username,timestamp&limit=25`,
        { headers: this.bearer(accessToken) },
      );
      for (const c of r.json?.data ?? []) {
        const id = str(c.id);
        if (!id) continue;
        items.push({
          id,
          kind: 'comment',
          from: str(c.username) ?? 'unknown',
          text: str(c.text) ?? '',
          at: str(c.timestamp) ?? new Date().toISOString(),
        });
      }
    }
    const next = list.json?.paging?.next ? str(list.json?.paging?.cursors?.after) : undefined;
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
}
