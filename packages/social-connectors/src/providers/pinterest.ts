import { asBlob } from './common.js';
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

/**
 * Pinterest API v5. New apps start with Trial access, which only works against the sandbox host: set
 * `extra.baseUrl` to https://api-sandbox.pinterest.com/v5 until Standard access is granted.
 */
export class PinterestAdapter extends RealAdapter {
  readonly id = 'pinterest' as const;
  readonly usesPkce = false;
  readonly defaultScopes = [
    'boards:read',
    'pins:read',
    'pins:write',
    'user_accounts:read',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://www.pinterest.com/oauth/',
    tokenUrl: 'https://api.pinterest.com/v5/oauth/token',
    scopeSeparator: ',',
    clientIdParam: 'client_id',
    clientAuth: 'basic',
  };

  private get base(): string {
    return (this.opts.extra?.baseUrl ?? 'https://api.pinterest.com/v5').replace(/\/+$/, '');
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
    const r = await this.api(`${this.base}/user_account`, {
      headers: this.bearer(tokens.accessToken),
    });
    const boardId = await this.boardId((u) =>
      this.api(u, { headers: this.bearer(tokens.accessToken) }),
    );
    if (!boardId) throw new ProviderError('invalid', 'The account has no board to pin to');
    const username = str(r.json?.username);
    if (!username) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      tokens,
      identity: {
        providerAccountId: str(r.json?.id) ?? username,
        displayName: str(r.json?.business_name) ?? username,
        handle: username,
        accountType: 'business',
      },
    };
  }

  /** Continuous refresh tokens: each refresh may return a new refresh token. */
  async refresh(refreshToken: string): Promise<TokenSet> {
    return (
      await this.tokenCall(
        this.oauth.tokenUrl,
        { grant_type: 'refresh_token', refresh_token: refreshToken },
        'refresh',
      )
    ).tokens;
  }

  override async revoke(): Promise<void> {
    // Pinterest offers no token revocation endpoint: disconnecting is local only.
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, ['pins:write', 'boards:read'], req, {
      maxText: 800,
      maxMedia: 1,
      minMedia: 1,
    });
    if (accountType !== 'business')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    return result(issues);
  }

  /** The one board of the account, or the configured one. Several boards and no configured one is an error. */
  private async boardId(
    get: (url: string) => Promise<{ json?: { items?: { id?: string }[]; bookmark?: string } }>,
  ): Promise<string | undefined> {
    const fixed = this.opts.extra?.boardId;
    if (fixed) return fixed;
    const boards = await get(`${this.base}/boards?page_size=2`);
    const items: { id?: string }[] = boards.json?.items ?? [];
    if (items.length > 1 || str(boards.json?.bookmark)) throw new TargetSelectionError('board');
    return str(items[0]?.id);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const m = req.media[0];
      if (!m) throw new Error('no media');
      // A single board, or the one fixed by SOCIAL_PINTEREST_BOARD_ID: never a guess.
      const boardId = await this.boardId((u) => ctx.step(u, { headers: this.bearer(accessToken) }));
      if (!boardId)
        return { status: 'invalid_content', code: 'no_board', message: 'The account has no board' };
      const title = (req.text.split('\n')[0] ?? '').slice(0, 100);
      let source: Record<string, unknown>;
      if (m.kind === 'image') {
        source = { source_type: 'image_url', url: m.url };
      } else {
        if (!this.opts.extra?.videoCoverUrl)
          return {
            status: 'invalid_content',
            code: 'video_cover_required',
            message: 'Video pins need a cover image',
          };
        const reg = await ctx.step(
          `${this.base}/media`,
          this.json(accessToken, { media_type: 'video' }),
        );
        const mediaId = str(reg.json?.media_id);
        const url = str(reg.json?.upload_url);
        if (!mediaId || !url) throw new Error('bad media registration');
        const bytes = await ctx.http.download(m.url, m.sizeBytes);
        const form = new FormData();
        for (const [k, v] of Object.entries(reg.json?.upload_parameters ?? {}))
          form.set(k, String(v));
        form.set('file', asBlob(bytes));
        await ctx.step(url, { method: 'POST', body: form }, undefined, true);
        let status = 'registered';
        for (let i = 0; i < 5 && status !== 'succeeded'; i += 1) {
          const st = await ctx.step(`${this.base}/media/${mediaId}`, {
            headers: this.bearer(accessToken),
          });
          status = String(st.json?.status);
          if (status === 'failed')
            return {
              status: 'invalid_content',
              code: 'video_failed',
              message: 'Video processing failed',
            };
          if (status !== 'succeeded') await this.sleep(2000);
        }
        // Nothing is visible yet; the whole attempt is safe to repeat.
        if (status !== 'succeeded') throw new ProviderError('transient', 'Video still processing');
        source = {
          source_type: 'video_id',
          media_id: mediaId,
          cover_image_url: this.opts.extra?.videoCoverUrl,
        };
        if (!source.cover_image_url)
          return {
            status: 'invalid_content',
            code: 'video_cover_required',
            message: 'Video pins need a cover image',
          };
      }
      const r = await ctx.final(
        `${this.base}/pins`,
        this.json(accessToken, {
          board_id: boardId,
          title,
          description: req.text,
          media_source: source,
        }),
      );
      const id = str(r.json?.id);
      if (!id) throw new Error('no pin id');
      return {
        status: 'published',
        providerPostId: id,
        url: `https://www.pinterest.com/pin/${id}/`,
      };
    });
  }

  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const q = new URLSearchParams({
      page_size: '25',
      pin_metrics: 'true',
      ...(cursor ? { bookmark: cursor } : {}),
    });
    const r = await this.api(`${this.base}/pins?${q}`, { headers: this.bearer(accessToken) });
    const at = new Date().toISOString();
    const items: MetricPoint[] = [];
    for (const p of r.json?.items ?? [])
      for (const [metric, value] of Object.entries(p.pin_metrics?.['90d'] ?? {}))
        if (typeof value === 'number')
          items.push({ providerPostId: p.id, metric, value, collectedAt: at });
    const next = str(r.json?.bookmark);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  /**
   * Comments on the account's recent pins. Pinterest has not published a public comments endpoint for API v5: this
   * targets the partner shape (`GET /pins/{id}/comments`) and stays `not_verified` until Pinterest confirms the
   * access for the app (readiness register). A refusal (403/404) is reported as `unsupported`, never as an empty inbox.
   */
  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const list = await this.api(
      `${this.base}/pins?${new URLSearchParams({
        page_size: '10',
        ...(cursor ? { bookmark: cursor } : {}),
      })}`,
      { headers: this.bearer(accessToken) },
    );
    const items: InboxEvent[] = [];
    for (const p of list.json?.items ?? []) {
      const pin = str(p.id);
      if (!pin) continue;
      const r = await this.api(
        `${this.base}/pins/${encodeURIComponent(pin)}/comments?page_size=25`,
        { headers: this.bearer(accessToken) },
        (res) => (res.status === 403 || res.status === 404 ? 'invalid' : undefined),
      ).catch((e: unknown) => {
        if (e instanceof ProviderError && e.kind === 'invalid')
          throw new ProviderError('unsupported', 'Pin comments are not available to this app');
        throw e;
      });
      for (const c of r.json?.items ?? []) {
        const id = str(c.id);
        if (!id) continue;
        items.push({
          id,
          kind: 'comment',
          from: str(c.user?.username) ?? 'unknown',
          text: str(c.text) ?? '',
          at: str(c.created_at) ?? new Date().toISOString(),
        });
      }
    }
    const next = str(list.json?.bookmark);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
}
