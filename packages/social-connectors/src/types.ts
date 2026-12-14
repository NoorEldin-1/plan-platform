/** Providers in scope. `mock` is the in-repo test double and the only one that is ever `verified`. */
export const PROVIDER_IDS = [
  'facebook',
  'instagram',
  'linkedin',
  'tiktok',
  'x',
  'youtube',
  'threads',
  'pinterest',
  'google_business',
  'mock',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const isProviderId = (v: unknown): v is ProviderId =>
  typeof v === 'string' && (PROVIDER_IDS as readonly string[]).includes(v);

export interface TokenSet {
  accessToken: string;
  /** Absent when the provider issues no refresh token (or did not rotate it on refresh). */
  refreshToken?: string;
  /** Absolute expiry; absent for non-expiring tokens. */
  expiresAt?: Date;
  scopes: string[];
}

export interface ProviderIdentity {
  providerAccountId: string;
  displayName: string;
  handle?: string;
  accountType: string;
}

export interface AuthorizationRequest {
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: string[];
  /** Test-double only: which provider-side account the consent screen should pick. */
  loginHint?: string;
}

export interface MediaRef {
  kind: 'image' | 'video';
  url: string;
  mimeType: string;
  sizeBytes?: number;
  /**
   * Stable identity of the bytes (for example `assetVersionId:sha256`). The URL is usually a short-lived signed link
   * that differs on every run, so the payload hash uses this identity when present, never a signed URL.
   */
  identity?: string;
}

export interface PublishRequest {
  /** Stable per (schedule, approved revision, account). Passed to providers that support it. */
  idempotencyKey: string;
  text: string;
  media: MediaRef[];
}

export type ValidationIssue = { code: string; message: string };
export type ValidationResult = { ok: true } | { ok: false; issues: ValidationIssue[] };

/**
 * Result of one publish attempt. Network failure AFTER the request left is `uncertain`, never `failed`:
 * the provider may have created the post.
 */
export type PublishOutcome =
  | { status: 'published'; providerPostId: string; url?: string }
  | { status: 'pending'; providerJobId: string }
  | { status: 'transient_failure'; retryAfterMs?: number; code: string }
  | { status: 'rate_limited'; retryAfterMs: number }
  | { status: 'invalid_content'; code: string; message: string }
  | { status: 'revoked' }
  | { status: 'uncertain' };

export type ReconcileOutcome =
  /**
   * `providerPostId` is absent when the post is provably live but its id could not be resolved without guessing;
   * `metricsLinkPending` then marks that metrics and inbox cannot be linked to it yet.
   */
  | { status: 'published'; providerPostId?: string; url?: string; metricsLinkPending?: true }
  | { status: 'pending'; providerJobId: string }
  /** The provider positively reports that nothing was created for this key. */
  | { status: 'not_found' }
  | { status: 'revoked' }
  /** The lookup itself failed or is unsupported: stay in reconciliation. */
  | { status: 'unknown' };

export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export interface MetricPoint {
  providerPostId: string;
  metric: string;
  value: number;
  collectedAt: string;
}

export interface InboxEvent {
  /** Provider event id: the deduplication key across API polling and webhooks. */
  id: string;
  kind: 'comment' | 'message' | 'mention';
  from: string;
  text: string;
  at: string;
}

/**
 * Public figures of ANOTHER account, read through the official API with a connected account's token (competitor
 * tracking). Only what the provider and the connected account permit; nothing is scraped. `null` = not exposed.
 */
export interface CompetitorSnapshot {
  providerProfileId: string;
  displayName: string;
  followers: number | null;
  mediaCount: number | null;
  /** Averages over `sampledPosts` recent posts, when the provider exposes per-post counts. */
  avgLikes: number | null;
  avgComments: number | null;
  sampledPosts: number;
}

/** A provider-side failure of a non-publish call. */
export class ProviderError extends Error {
  constructor(
    readonly kind: 'transient' | 'rate_limited' | 'revoked' | 'invalid' | 'unsupported',
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** What a reconcile lookup may use. `text` and `attemptedAt` let an adapter match a post it cannot look up by id. */
export interface ReconcileInput {
  idempotencyKey: string;
  providerJobId?: string;
  /** The text that was sent, when the caller still has it. */
  text?: string;
  /** When the send was attempted. */
  attemptedAt?: Date;
}

/** The adapter contract every provider implements (spec: authorize, refresh, validate, publish, reconcile, metrics, inbox). */
export interface ProviderAdapter {
  readonly id: ProviderId;
  /** PKCE is used whenever the provider supports it. */
  readonly usesPkce: boolean;
  readonly defaultScopes: readonly string[];

  buildAuthorizationUrl(req: AuthorizationRequest): string;
  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }>;
  /** Throws {@link ProviderError} `revoked` when the grant is gone, `transient` for retryable failures. */
  refresh(refreshToken: string): Promise<TokenSet>;
  revoke(token: string): Promise<void>;

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult;
  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome>;
  reconcile(accessToken: string, input: ReconcileInput): Promise<ReconcileOutcome>;
  fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>>;
  fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>>;
  /**
   * Public figures of the account with this handle, through the official API (competitor tracking). Absent where the
   * provider offers no such API. Throws {@link ProviderError} `invalid` when the handle does not exist or is not
   * readable (for example a personal account).
   */
  fetchCompetitor?(accessToken: string, handle: string): Promise<CompetitorSnapshot>;
}
