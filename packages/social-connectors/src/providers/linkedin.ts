import { asBody } from './common.js';
import { ProviderError } from '../types.js';
import type {
  MediaRef,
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
  readonly defaultScopes = ['openid', 'profile', 'w_member_social'] as const;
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
}
