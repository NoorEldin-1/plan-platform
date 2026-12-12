import { ProviderError } from '../types.js';
import type {
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  ReconcileOutcome,
  TokenSet,
  ValidationResult,
} from '../types.js';
import {
  RealAdapter,
  asBody,
  baseValidation,
  result,
  str,
  type FailureHint,
  type OAuthSpec,
} from './common.js';

const API = 'https://open.tiktokapis.com';
const CHUNK = 10 * 1024 * 1024; // TikTok accepts chunks of 5 to 64 MB; the last one may be larger

/** TikTok error.code values (Content Posting API) mapped onto the contract's classes. */
const tiktokHint: FailureHint = (r) => {
  const code = r.json?.error?.code;
  if (typeof code !== 'string' || code === 'ok') return undefined;
  if (['access_token_invalid', 'access_token_expired'].includes(code)) return 'revoked';
  if (['rate_limit_exceeded', 'spam_risk_too_many_posts'].includes(code)) return 'rate_limited';
  if (['internal_error', 'service_unavailable'].includes(code)) return 'transient';
  return 'invalid';
};

/**
 * TikTok Content Posting API (Direct Post, PULL_FROM_URL). Until the app passes the TikTok audit, posts can only
 * be private, so the privacy level defaults to SELF_ONLY and must be raised explicitly via config.
 */
export class TikTokAdapter extends RealAdapter {
  readonly id = 'tiktok' as const;
  /** TikTok documents PKCE for desktop and mobile apps; web server apps authenticate with the client secret. */
  readonly usesPkce = false;
  readonly defaultScopes = [
    'user.info.basic',
    'video.publish',
    'video.upload',
    'video.list',
  ] as const;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://www.tiktok.com/v2/auth/authorize/',
    tokenUrl: `${API}/v2/oauth/token/`,
    revokeUrl: `${API}/v2/oauth/revoke/`,
    scopeSeparator: ',',
    clientIdParam: 'client_key',
    clientAuth: 'body',
  };
  protected override hint = tiktokHint;

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const { tokens, raw } = await this.tokenCall(
      this.oauth.tokenUrl,
      { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri },
      'exchange',
    );
    const r = await this.api(`${API}/v2/user/info/?fields=open_id,display_name,username`, {
      headers: this.bearer(tokens.accessToken),
    });
    const u = r.json?.data?.user;
    const id = str(u?.open_id) ?? str(raw?.open_id);
    if (!id) throw new ProviderError('invalid', 'The provider identity could not be read');
    return {
      tokens,
      identity: {
        providerAccountId: id,
        displayName: str(u?.display_name) ?? id,
        ...(str(u?.username) ? { handle: u.username } : {}),
        accountType: 'creator',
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
    const issues = baseValidation(scopes, 'video.publish', req, {
      maxText: 2200,
      maxMedia: 1,
      minMedia: 1,
      kinds: ['video'],
    });
    if (accountType !== 'creator' && accountType !== 'business')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const m = req.media[0];
      if (!m) throw new Error('no media');
      const wanted = this.opts.extra?.privacyLevel ?? 'SELF_ONLY';
      const info = await ctx.step(
        `${API}/v2/post/publish/creator_info/query/`,
        this.json(accessToken, {}),
      );
      const options: unknown = info.json?.data?.privacy_level_options;
      if (Array.isArray(options) && !options.includes(wanted))
        return {
          status: 'invalid_content',
          code: 'privacy_level_unavailable',
          message: `The account does not allow ${wanted} posts`,
        };
      // PULL_FROM_URL only works for URLs under a prefix verified with TikTok; everything else is uploaded.
      const prefix = this.opts.extra?.verifiedUrlPrefix;
      const pull = Boolean(prefix) && m.url.startsWith(prefix as string);
      const source = pull ? undefined : await ctx.http.open(m.url, m.sizeBytes);
      try {
        const size = source?.size ?? 0;
        const chunkSize = size > CHUNK ? CHUNK : size;
        const count = source ? Math.max(1, Math.floor(size / chunkSize)) : 0;
        const r = await ctx.final(
          `${API}/v2/post/publish/video/init/`,
          this.json(accessToken, {
            post_info: { title: req.text, privacy_level: wanted },
            source_info: source
              ? {
                  source: 'FILE_UPLOAD',
                  video_size: size,
                  chunk_size: chunkSize,
                  total_chunk_count: count,
                }
              : { source: 'PULL_FROM_URL', video_url: m.url },
          }),
        );
        const code = r.json?.error?.code;
        if (typeof code === 'string' && code !== 'ok')
          return {
            status: 'invalid_content',
            code,
            message: str(r.json?.error?.message) ?? 'Rejected by the provider',
          };
        const id = str(r.json?.data?.publish_id);
        if (!id) throw new Error('no publish id');
        const uploadUrl = str(r.json?.data?.upload_url);
        if (source && uploadUrl) {
          try {
            let offset = 0;
            for (let i = 0; i < count; i += 1) {
              const chunk = await source.take(i === count - 1 ? size - offset : chunkSize);
              const up = await ctx.http.upload(uploadUrl, {
                method: 'PUT',
                headers: {
                  'content-type': m.mimeType,
                  'content-length': String(chunk.byteLength),
                  'content-range': `bytes ${offset}-${offset + chunk.byteLength - 1}/${size}`,
                },
                body: asBody(chunk),
              });
              if (!up.ok) throw new Error(`chunk ${i} answered ${up.status}`);
              offset += chunk.byteLength;
            }
          } catch {
            // The job exists; reconcile reads its status and a stalled upload ends as FAILED (retryable).
            return { status: 'pending', providerJobId: id };
          }
        }
        return { status: 'pending', providerJobId: id };
      } finally {
        await source?.close();
      }
    });
  }

  override async reconcile(
    accessToken: string,
    input: { idempotencyKey: string; providerJobId?: string },
  ): Promise<ReconcileOutcome> {
    if (!input.providerJobId) return { status: 'unknown' };
    try {
      const r = await this.http.send(
        `${API}/v2/post/publish/status/fetch/`,
        this.json(accessToken, { publish_id: input.providerJobId }),
      );
      if (r.status === 401) return { status: 'revoked' };
      if (!r.ok) return { status: 'unknown' };
      const st = r.json?.data?.status;
      if (st === 'PUBLISH_COMPLETE') {
        // TikTok spells this field `publicaly_available_post_id`.
        const ids: unknown[] =
          r.json.data.publicaly_available_post_id ?? r.json.data.publicly_available_post_id ?? [];
        return { status: 'published', providerPostId: String(ids[0] ?? input.providerJobId) };
      }
      if (st === 'FAILED') return { status: 'not_found' };
      if (typeof st === 'string' && (st.startsWith('PROCESSING') || st === 'SEND_TO_USER_INBOX'))
        return { status: 'pending', providerJobId: input.providerJobId };
      return { status: 'unknown' };
    } catch {
      return { status: 'unknown' };
    }
  }
}
