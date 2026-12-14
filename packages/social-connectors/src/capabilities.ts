import type { ProviderId } from './types.js';

/**
 * `verified`: implemented, configured AND checked live for this account type.
 * `not_verified`: planned for this account type, never checked against the real provider (readiness register).
 * `unsupported`: the provider/account type does not offer it.
 */
export type CapabilityState = 'verified' | 'not_verified' | 'unsupported';

export const CAPABILITY_KEYS = [
  'connect',
  'publish',
  'media',
  'analytics',
  'messages',
  'comments',
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

/**
 * Platform limits for one post. `null` means "no documented limit known". Values come from the providers' public
 * documentation and are NOT verified against the live API (`verified` is true only for the in-repo test double);
 * they are checked before a post is submitted or scheduled so a known violation never reaches the provider.
 */
export interface ChannelLimits {
  /** Maximum characters of the post text (counted in Unicode code points). */
  maxTextLength: number | null;
  /** Maximum media files in one post. */
  maxMedia: number;
  maxImageBytes: number | null;
  maxVideoBytes: number | null;
  maxVideoSeconds: number | null;
  verified: boolean;
}

export interface AccountTypeCapabilities {
  accountType: string;
  capabilities: Record<CapabilityKey, CapabilityState>;
  /** Allowed media for publishing; empty when publishing is unsupported. */
  allowedMedia: ('image' | 'video' | 'text')[];
  limits: ChannelLimits;
}

export interface ProviderCapabilities {
  provider: ProviderId;
  /** True only for the in-repo test double: results are simulated. */
  testMode: boolean;
  accountTypes: AccountTypeCapabilities[];
}

type Caps = Partial<Record<CapabilityKey, CapabilityState>>;

const MB = 1024 * 1024;
const GB = 1024 * MB;

function limits(
  maxTextLength: number | null,
  maxMedia: number,
  rest: Partial<Omit<ChannelLimits, 'maxTextLength' | 'maxMedia' | 'verified'>> = {},
  verified = false,
): ChannelLimits {
  return {
    maxTextLength,
    maxMedia,
    maxImageBytes: rest.maxImageBytes ?? null,
    maxVideoBytes: rest.maxVideoBytes ?? null,
    maxVideoSeconds: rest.maxVideoSeconds ?? null,
    verified,
  };
}

function entry(
  accountType: string,
  media: AccountTypeCapabilities['allowedMedia'],
  planned: Caps,
  lim: ChannelLimits,
  base: CapabilityState = 'not_verified',
): AccountTypeCapabilities {
  const capabilities = {} as Record<CapabilityKey, CapabilityState>;
  for (const k of CAPABILITY_KEYS) capabilities[k] = planned[k] ?? base;
  return { accountType, capabilities, allowedMedia: media, limits: lim };
}

// Public-documentation values (not verified live). Where a provider documents no hard number, the field is null.
const L_FACEBOOK = limits(63206, 10, {
  maxImageBytes: 4 * MB,
  maxVideoBytes: 10 * GB,
  maxVideoSeconds: 14400,
});
const L_INSTAGRAM = limits(2200, 10, {
  maxImageBytes: 8 * MB,
  maxVideoBytes: 1 * GB,
  maxVideoSeconds: 900,
});
const L_LINKEDIN = limits(3000, 9, {
  maxImageBytes: 10 * MB,
  maxVideoBytes: 5 * GB,
  maxVideoSeconds: 600,
});
const L_TIKTOK = limits(2200, 1, { maxVideoBytes: 4 * GB, maxVideoSeconds: 600 });
const L_X = limits(280, 4, {
  maxImageBytes: 5 * MB,
  maxVideoBytes: 512 * MB,
  maxVideoSeconds: 140,
});
const L_YOUTUBE = limits(5000, 1, { maxVideoBytes: 256 * GB });
const L_THREADS = limits(500, 10, {
  maxImageBytes: 8 * MB,
  maxVideoBytes: 1 * GB,
  maxVideoSeconds: 300,
});
const L_PINTEREST = limits(500, 1, {
  maxImageBytes: 20 * MB,
  maxVideoBytes: 2 * GB,
  maxVideoSeconds: 900,
});
const L_GBP = limits(1500, 1, { maxImageBytes: 5 * MB });
const L_NONE = limits(null, 1);

/**
 * Every real-provider capability is `not_verified` or `unsupported` until task 3.5 / the readiness register
 * (live check per account type) flips it. Never mark a real provider `verified` from a mock run.
 */
const REAL: ProviderCapabilities[] = [
  {
    provider: 'facebook',
    testMode: false,
    accountTypes: [
      entry('page', ['text', 'image', 'video'], {}, L_FACEBOOK),
      entry(
        'profile',
        [],
        {
          publish: 'unsupported',
          media: 'unsupported',
          analytics: 'unsupported',
          messages: 'unsupported',
          comments: 'unsupported',
        },
        L_NONE,
      ),
    ],
  },
  {
    provider: 'instagram',
    testMode: false,
    accountTypes: [
      entry('business', ['image', 'video'], {}, L_INSTAGRAM),
      entry('creator', ['image', 'video'], {}, L_INSTAGRAM),
    ],
  },
  {
    provider: 'linkedin',
    testMode: false,
    accountTypes: [
      entry('organization', ['text', 'image', 'video'], { messages: 'unsupported' }, L_LINKEDIN),
      entry(
        'member',
        ['text', 'image', 'video'],
        { analytics: 'unsupported', messages: 'unsupported' },
        L_LINKEDIN,
      ),
    ],
  },
  {
    provider: 'tiktok',
    testMode: false,
    accountTypes: [
      entry('creator', ['video'], { messages: 'unsupported' }, L_TIKTOK),
      entry('business', ['video'], {}, L_TIKTOK),
    ],
  },
  {
    provider: 'x',
    testMode: false,
    accountTypes: [entry('profile', ['text', 'image', 'video'], { messages: 'unsupported' }, L_X)],
  },
  {
    provider: 'youtube',
    testMode: false,
    accountTypes: [entry('channel', ['video'], { messages: 'unsupported' }, L_YOUTUBE)],
  },
  {
    provider: 'threads',
    testMode: false,
    accountTypes: [
      entry('profile', ['text', 'image', 'video'], { messages: 'unsupported' }, L_THREADS),
    ],
  },
  {
    provider: 'pinterest',
    testMode: false,
    accountTypes: [
      // Comments are planned (no public Pinterest endpoint is documented yet, so they stay not_verified); there is
      // no messaging API.
      entry('business', ['image', 'video'], { messages: 'unsupported' }, L_PINTEREST),
    ],
  },
  {
    provider: 'google_business',
    testMode: false,
    accountTypes: [entry('location', ['text', 'image'], { messages: 'unsupported' }, L_GBP)],
  },
];

const MOCK: ProviderCapabilities = {
  provider: 'mock',
  testMode: true,
  accountTypes: [
    entry('test', ['text', 'image', 'video'], {}, limits(5000, 10, {}, true), 'verified'),
    // An account whose metrics are not verified (the mock login hint `unverified-metrics-*`): everything works except
    // collecting metrics, so the not-verified path of the metrics pull can be driven through the real connect flow.
    entry(
      'metrics_unverified',
      ['text'],
      { analytics: 'not_verified' },
      limits(5000, 10, {}, true),
      'verified',
    ),
  ],
};

export const CAPABILITY_MATRIX: readonly ProviderCapabilities[] = Object.freeze([...REAL, MOCK]);

export function capabilitiesFor(
  provider: ProviderId,
  accountType: string,
): AccountTypeCapabilities | undefined {
  return CAPABILITY_MATRIX.find((p) => p.provider === provider)?.accountTypes.find(
    (a) => a.accountType === accountType,
  );
}

export function providerCapabilities(provider: ProviderId): ProviderCapabilities | undefined {
  return CAPABILITY_MATRIX.find((p) => p.provider === provider);
}

/** A capability is usable only when `verified` for that exact provider and account type. */
export function isCapabilityAvailable(
  provider: ProviderId,
  accountType: string,
  key: CapabilityKey,
): boolean {
  return capabilitiesFor(provider, accountType)?.capabilities[key] === 'verified';
}

/**
 * Competitor tracking (spec: "competitor tracking use data the platform and account permit; show blocked and
 * unavailable capabilities in context"). Separate from the capability matrix above because it reads ANOTHER account's
 * public figures. `reason` explains an unsupported state to the user.
 */
export type CompetitorReason =
  'no_public_api' | 'requires_platform_review' | 'business_accounts_only';

export interface CompetitorSupport {
  provider: ProviderId;
  accountType: string;
  state: CapabilityState;
  reason?: CompetitorReason;
}

const cs = (
  provider: ProviderId,
  accountType: string,
  state: CapabilityState,
  reason?: CompetitorReason,
): CompetitorSupport => ({ provider, accountType, state, ...(reason ? { reason } : {}) });

export const COMPETITOR_SUPPORT: readonly CompetitorSupport[] = Object.freeze([
  // Implemented against the official API, never checked live.
  cs('instagram', 'business', 'not_verified'),
  cs('instagram', 'creator', 'not_verified'),
  cs('x', 'profile', 'not_verified'),
  cs('youtube', 'channel', 'not_verified'),
  // The provider offers no way to read another account's figures with the permissions an app can obtain.
  cs('facebook', 'page', 'unsupported', 'requires_platform_review'),
  cs('facebook', 'profile', 'unsupported', 'no_public_api'),
  cs('linkedin', 'organization', 'unsupported', 'no_public_api'),
  cs('linkedin', 'member', 'unsupported', 'no_public_api'),
  cs('tiktok', 'creator', 'unsupported', 'no_public_api'),
  cs('tiktok', 'business', 'unsupported', 'no_public_api'),
  cs('threads', 'profile', 'unsupported', 'no_public_api'),
  cs('pinterest', 'business', 'unsupported', 'no_public_api'),
  cs('google_business', 'location', 'unsupported', 'no_public_api'),
  // The in-repo test double (the only verified one).
  cs('mock', 'test', 'verified'),
  cs('mock', 'metrics_unverified', 'verified'),
]);

export function competitorSupport(
  provider: ProviderId,
  accountType: string,
): CompetitorSupport | undefined {
  return COMPETITOR_SUPPORT.find((c) => c.provider === provider && c.accountType === accountType);
}

/** A provider with at least one account type that can read competitors (so a competitor of it can be tracked). */
export function providerSupportsCompetitors(provider: ProviderId): boolean {
  return COMPETITOR_SUPPORT.some((c) => c.provider === provider && c.state !== 'unsupported');
}

/** The reason a provider offers no competitor tracking, or undefined when it does. */
export function competitorUnsupportedReason(provider: ProviderId): CompetitorReason | undefined {
  if (providerSupportsCompetitors(provider)) return undefined;
  return COMPETITOR_SUPPORT.find((c) => c.provider === provider)?.reason ?? 'no_public_api';
}

/** Normalizes a handle: no `@`, trimmed, lower case; undefined when it cannot be a handle. */
export function normalizeCompetitorHandle(raw: string): string | undefined {
  const h = raw.trim().replace(/^@+/, '').toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(h) ? h : undefined;
}
