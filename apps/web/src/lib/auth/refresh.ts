import { OidcClientError, type OidcClient } from '@plan/auth';
import type { SessionData, SessionStore } from './session-store';

/** Refresh when the access token has less than this many seconds left. */
export const REFRESH_SKEW_SECONDS = 30;

export type RefreshOutcome =
  | { kind: 'fresh'; session: SessionData }
  /** Tokens were renewed: the caller must persist `session`. */
  | { kind: 'refreshed'; session: SessionData }
  /** The IdP rejected the refresh token (revoked, expired, SSO session ended): the user is signed out. */
  | { kind: 'ended' }
  /** The IdP could not be reached; keep the current session and try again later. */
  | { kind: 'unavailable'; session: SessionData };

/**
 * Keeps the access token usable. Pure orchestration over the OIDC client so it can be unit-tested;
 * persistence of the new tokens is the caller's job (route handler or proxy).
 */
export async function refreshIfNeeded(
  session: SessionData,
  oidc: Pick<OidcClient, 'refresh'>,
  store: Pick<SessionStore, 'withTokens'>,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<RefreshOutcome> {
  if (session.atExp - nowSeconds > REFRESH_SKEW_SECONDS) return { kind: 'fresh', session };
  if (!session.rt || (session.rtExp !== undefined && session.rtExp <= nowSeconds))
    return { kind: 'ended' };
  try {
    const tokens = await oidc.refresh(session.rt);
    if (tokens.identity.subject !== session.sub) return { kind: 'ended' }; // never swap identities mid-session
    return { kind: 'refreshed', session: store.withTokens(session, tokens) };
  } catch (error) {
    if (error instanceof OidcClientError && error.code === 'provider_unavailable') {
      return { kind: 'unavailable', session };
    }
    return { kind: 'ended' };
  }
}
