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

export interface AccountTypeCapabilities {
  accountType: string;
  capabilities: Record<CapabilityKey, CapabilityState>;
  /** Allowed media for publishing; empty when publishing is unsupported. */
  allowedMedia: ('image' | 'video' | 'text')[];
}

export interface ProviderCapabilities {
  provider: ProviderId;
  /** True only for the in-repo test double: results are simulated. */
  testMode: boolean;
  accountTypes: AccountTypeCapabilities[];
}

type Caps = Partial<Record<CapabilityKey, CapabilityState>>;

function entry(
  accountType: string,
  media: AccountTypeCapabilities['allowedMedia'],
  planned: Caps,
  base: CapabilityState = 'not_verified',
): AccountTypeCapabilities {
  const capabilities = {} as Record<CapabilityKey, CapabilityState>;
  for (const k of CAPABILITY_KEYS) capabilities[k] = planned[k] ?? base;
  return { accountType, capabilities, allowedMedia: media };
}

const U: Caps = { messages: 'unsupported', comments: 'unsupported' };

/**
 * Every real-provider capability is `not_verified` or `unsupported` until task 3.5 / the readiness register
 * (live check per account type) flips it. Never mark a real provider `verified` from a mock run.
 */
const REAL: ProviderCapabilities[] = [
  {
    provider: 'facebook',
    testMode: false,
    accountTypes: [
      entry('page', ['text', 'image', 'video'], {}),
      entry('profile', [], {
        publish: 'unsupported',
        media: 'unsupported',
        analytics: 'unsupported',
        messages: 'unsupported',
        comments: 'unsupported',
      }),
    ],
  },
  {
    provider: 'instagram',
    testMode: false,
    accountTypes: [
      entry('business', ['image', 'video'], {}),
      entry('creator', ['image', 'video'], {}),
    ],
  },
  {
    provider: 'linkedin',
    testMode: false,
    accountTypes: [
      entry('organization', ['text', 'image', 'video'], { messages: 'unsupported' }),
      entry('member', ['text', 'image', 'video'], {
        analytics: 'unsupported',
        messages: 'unsupported',
      }),
    ],
  },
  {
    provider: 'tiktok',
    testMode: false,
    accountTypes: [
      entry('creator', ['video'], { messages: 'unsupported' }),
      entry('business', ['video'], {}),
    ],
  },
  {
    provider: 'x',
    testMode: false,
    accountTypes: [entry('profile', ['text', 'image', 'video'], { messages: 'unsupported' })],
  },
  {
    provider: 'youtube',
    testMode: false,
    accountTypes: [entry('channel', ['video'], { messages: 'unsupported' })],
  },
  {
    provider: 'threads',
    testMode: false,
    accountTypes: [entry('profile', ['text', 'image', 'video'], { messages: 'unsupported' })],
  },
  {
    provider: 'pinterest',
    testMode: false,
    accountTypes: [entry('business', ['image', 'video'], { ...U })],
  },
  {
    provider: 'google_business',
    testMode: false,
    accountTypes: [entry('location', ['text', 'image'], { messages: 'unsupported' })],
  },
];

const MOCK: ProviderCapabilities = {
  provider: 'mock',
  testMode: true,
  accountTypes: [entry('test', ['text', 'image', 'video'], {}, 'verified')],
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
