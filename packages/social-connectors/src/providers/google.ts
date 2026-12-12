import { ProviderError } from '../types.js';
import type { TokenSet } from '../types.js';
import { RealAdapter, type FailureHint, type OAuthSpec } from './common.js';

/** Google API errors carry the cause in `error.errors[].reason` (or `error.status`). */
export const googleHint: FailureHint = (r) => {
  const reasons: string[] = (r.json?.error?.errors ?? []).map(
    (e: { reason?: string }) => e.reason ?? '',
  );
  const status: string = r.json?.error?.status ?? '';
  if (
    reasons.some((x) =>
      [
        'quotaExceeded',
        'rateLimitExceeded',
        'userRateLimitExceeded',
        'dailyLimitExceeded',
        'uploadLimitExceeded',
      ].includes(x),
    ) ||
    status === 'RESOURCE_EXHAUSTED'
  )
    return 'rate_limited';
  if (
    reasons.includes('authError') ||
    reasons.includes('invalidCredentials') ||
    status === 'UNAUTHENTICATED'
  )
    return 'revoked';
  return undefined;
};

/** Google OAuth 2.0 shared by YouTube and Google Business Profile: PKCE, offline access, refresh without rotation. */
export abstract class GoogleAdapter extends RealAdapter {
  readonly usesPkce = true;
  protected readonly oauth: OAuthSpec = {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    scopeSeparator: ' ',
    clientIdParam: 'client_id',
    clientAuth: 'body',
    // offline + consent guarantees a refresh token on every connect.
    extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' },
  };
  protected override hint = googleHint;

  protected async googleExchange(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<TokenSet> {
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
    if (!tokens.refreshToken)
      throw new ProviderError('invalid', 'The provider issued no refresh token');
    return tokens;
  }

  /** Google does not rotate refresh tokens, so none is returned and the stored one stays valid. */
  async refresh(refreshToken: string): Promise<TokenSet> {
    return (
      await this.tokenCall(
        this.oauth.tokenUrl,
        { grant_type: 'refresh_token', refresh_token: refreshToken },
        'refresh',
      )
    ).tokens;
  }
}
