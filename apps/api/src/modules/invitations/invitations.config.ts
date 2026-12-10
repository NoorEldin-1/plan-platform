import { Logger } from '@nestjs/common';
import { loadInvitationDeliveryConfig, type InvitationDeliveryConfig } from '@plan/notifications';
import { DEFAULT_TTL_DAYS, MAX_TTL_DAYS, MIN_TTL_DAYS } from './invitation-token.js';

export const INVITATIONS_CONFIG = Symbol.for('plan:invitations-config');
export const INVITATIONS_CLOCK = Symbol.for('plan:invitations-clock');
export const INVITE_RATE_LIMITER = Symbol.for('plan:invite-rate-limiter');

export interface InvitationsConfig extends InvitationDeliveryConfig {
  /** Default invitation lifetime. */
  ttlDays: number;
  /** Requests per minute per client on the token endpoints (preview, accept). */
  rateLimitPerMinute: number;
}

export type Clock = () => Date;

const DEV_APP_URL = 'http://localhost:3000';
const DEV_SEAL_SECRET = 'plan-dev-only-invitation-seal-secret-do-not-use-in-production';

/**
 * Production fails fast on a missing `APP_URL` / `INVITATION_SEAL_KEY` (or `SESSION_SECRET`).
 * Outside production the documented local defaults apply, so a plain `pnpm dev` works.
 */
export function loadInvitationsConfig(
  env: Record<string, string | undefined> = process.env,
): InvitationsConfig {
  const production = env.NODE_ENV === 'production';
  let delivery: InvitationDeliveryConfig;
  if (production) {
    delivery = loadInvitationDeliveryConfig(env);
  } else {
    const missing =
      !env.APP_URL?.trim() || !(env.INVITATION_SEAL_KEY?.trim() || env.SESSION_SECRET?.trim());
    if (missing && env.NODE_ENV !== 'test') {
      new Logger('Invitations').warn(
        'APP_URL / INVITATION_SEAL_KEY not set: using local development defaults',
      );
    }
    delivery = loadInvitationDeliveryConfig({
      ...env,
      APP_URL: env.APP_URL?.trim() || DEV_APP_URL,
      ...(env.INVITATION_SEAL_KEY?.trim() || env.SESSION_SECRET?.trim()
        ? {}
        : { INVITATION_SEAL_KEY: DEV_SEAL_SECRET }),
    });
  }

  const ttlDays =
    env.INVITATION_TTL_DAYS === undefined ? DEFAULT_TTL_DAYS : Number(env.INVITATION_TTL_DAYS);
  if (!Number.isInteger(ttlDays) || ttlDays < MIN_TTL_DAYS || ttlDays > MAX_TTL_DAYS) {
    throw new Error(
      `INVITATION_TTL_DAYS must be an integer between ${MIN_TTL_DAYS} and ${MAX_TTL_DAYS}`,
    );
  }
  const limit =
    env.INVITE_RATE_LIMIT_PER_MINUTE === undefined ? 30 : Number(env.INVITE_RATE_LIMIT_PER_MINUTE);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('INVITE_RATE_LIMIT_PER_MINUTE must be a positive integer');
  }
  return { ...delivery, ttlDays, rateLimitPerMinute: limit };
}
