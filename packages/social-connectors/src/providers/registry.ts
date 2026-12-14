import type { ProviderAdapter, ProviderId } from '../types.js';
import type { RealProviderOptions } from './common.js';
import { FacebookAdapter } from './facebook.js';
import { GoogleBusinessAdapter } from './google-business.js';
import { InstagramAdapter } from './instagram.js';
import { LinkedInAdapter } from './linkedin.js';
import { PinterestAdapter } from './pinterest.js';
import { ThreadsAdapter } from './threads.js';
import { TikTokAdapter } from './tiktok.js';
import { XAdapter } from './x.js';
import { YouTubeAdapter } from './youtube.js';

export type RealProviderId = Exclude<ProviderId, 'mock'>;

type Factory = (o: RealProviderOptions) => ProviderAdapter;

export const REAL_PROVIDERS: Readonly<Record<RealProviderId, Factory>> = {
  facebook: (o) => new FacebookAdapter(o),
  instagram: (o) => new InstagramAdapter(o),
  linkedin: (o) => new LinkedInAdapter(o),
  tiktok: (o) => new TikTokAdapter(o),
  x: (o) => new XAdapter(o),
  youtube: (o) => new YouTubeAdapter(o),
  threads: (o) => new ThreadsAdapter(o),
  pinterest: (o) => new PinterestAdapter(o),
  google_business: (o) => new GoogleBusinessAdapter(o),
};

/** Env prefix per provider: `SOCIAL_FACEBOOK_CLIENT_ID`, `SOCIAL_GOOGLE_BUSINESS_CLIENT_SECRET`, ... */
export const envPrefix = (id: RealProviderId): string => `SOCIAL_${id.toUpperCase()}`;

/** Provider specific optional settings read from env, passed to the adapter as `extra`. */
const EXTRA_ENV: Partial<Record<RealProviderId, Record<string, string>>> = {
  facebook: { apiVersion: 'API_VERSION' },
  instagram: { apiVersion: 'API_VERSION', reconcileWindowMs: 'RECONCILE_WINDOW_MS' },
  threads: { apiVersion: 'API_VERSION', reconcileWindowMs: 'RECONCILE_WINDOW_MS' },
  linkedin: { apiVersion: 'API_VERSION', communityManagement: 'COMMUNITY_MANAGEMENT' },
  tiktok: {
    privacyLevel: 'PRIVACY_LEVEL',
    verifiedUrlPrefix: 'VERIFIED_URL_PREFIX',
    businessApiUrl: 'BUSINESS_API_URL',
  },
  youtube: { privacyStatus: 'PRIVACY_STATUS', uploadChunkBytes: 'UPLOAD_CHUNK_BYTES' },
  pinterest: {
    baseUrl: 'BASE_URL',
    videoCoverUrl: 'VIDEO_COVER_URL',
    boardId: 'BOARD_ID',
  },
  google_business: { languageCode: 'LANGUAGE_CODE' },
};

export class ProviderNotConfiguredError extends Error {
  constructor(readonly provider: string) {
    super(`The ${provider} provider is not configured in this deployment`);
    this.name = 'ProviderNotConfiguredError';
  }
}

/**
 * Builds the adapters whose credentials are configured. A provider with neither id nor secret is simply absent
 * (requesting it is refused cleanly); a provider with only one of the two is a deployment error and throws, so a
 * half-configured production never starts. Nothing here is read from a file and nothing has a default credential.
 */
export function loadRealAdapters(
  env: Record<string, string | undefined> = process.env,
  overrides: Pick<RealProviderOptions, 'fetchImpl' | 'timeoutMs' | 'sleep'> = {},
): Map<ProviderId, ProviderAdapter> {
  const out = new Map<ProviderId, ProviderAdapter>();
  for (const id of Object.keys(REAL_PROVIDERS) as RealProviderId[]) {
    const prefix = envPrefix(id);
    const clientId = env[`${prefix}_CLIENT_ID`]?.trim();
    const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim();
    if (!clientId && !clientSecret) continue;
    if (!clientId || !clientSecret)
      throw new Error(`${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET must be set together`);
    const extra: Record<string, string> = {};
    for (const [key, suffix] of Object.entries(EXTRA_ENV[id] ?? {})) {
      const v = env[`${prefix}_${suffix}`]?.trim();
      if (v) extra[key] = v;
    }
    const num = (suffix: string): number | undefined => {
      const raw = env[`${prefix}_${suffix}`]?.trim();
      if (!raw) return undefined;
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0)
        throw new Error(`${prefix}_${suffix} must be a positive integer`);
      return n;
    };
    const maxMediaBytes = num('MAX_MEDIA_BYTES');
    const uploadTimeoutMs = num('UPLOAD_TIMEOUT_MS');
    const maxBufferedBytes = num('MAX_BUFFERED_BYTES');
    out.set(
      id,
      REAL_PROVIDERS[id]({
        clientId,
        clientSecret,
        extra,
        ...(maxMediaBytes ? { maxMediaBytes } : {}),
        ...(uploadTimeoutMs ? { uploadTimeoutMs } : {}),
        ...(maxBufferedBytes ? { maxBufferedBytes } : {}),
        ...overrides,
      }),
    );
  }
  return out;
}

/** The adapter for a provider, or {@link ProviderNotConfiguredError}. */
export function requireAdapter(
  adapters: ReadonlyMap<ProviderId, ProviderAdapter>,
  id: string,
): ProviderAdapter {
  const a = adapters.get(id as ProviderId);
  if (!a) throw new ProviderNotConfiguredError(id);
  return a;
}
