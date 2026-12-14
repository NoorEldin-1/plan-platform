import { STAFF_PERMISSIONS } from '@plan/permissions';

export const SUPPORT_ACCESS_CONFIG = Symbol.for('plan:support-access-config');
/** Hard ceiling of any grant, also enforced by the database (`support_access_grants_granted_shape`). */
export const SUPPORT_ACCESS_HARD_MAX_HOURS = 72;

export interface SupportAccessConfig {
  /** Longest grant an owner may give (`SUPPORT_ACCESS_MAX_HOURS`, 1-72, default 8). */
  maxHours: number;
  /** Realm role (in the access token's `realm_access.roles`) that marks a platform operator. */
  operatorRole: string;
}

export function loadSupportAccessConfig(
  env: Record<string, string | undefined> = process.env,
): SupportAccessConfig {
  const raw = env.SUPPORT_ACCESS_MAX_HOURS?.trim();
  const maxHours = raw ? Number(raw) : 8;
  if (!Number.isInteger(maxHours) || maxHours < 1 || maxHours > SUPPORT_ACCESS_HARD_MAX_HOURS) {
    throw new Error(
      `SUPPORT_ACCESS_MAX_HOURS must be an integer from 1 to ${SUPPORT_ACCESS_HARD_MAX_HOURS}`,
    );
  }
  const operatorRole = env.SUPPORT_ACCESS_OPERATOR_ROLE?.trim() || 'plan-platform-ops';
  return { maxHours, operatorRole };
}

/**
 * What a grant can ever cover: the staff READ permissions (support access is read-only; every state-changing request
 * under a grant is refused). Administration reads that expose people management or credentials are not offered.
 */
export const SUPPORT_SCOPABLE_PERMISSIONS: readonly string[] = Object.freeze(
  STAFF_PERMISSIONS.filter((p) => /\.read(_[a-z_]+)?$/.test(p)).sort(),
);

/** True when the verified token says the caller is a platform operator. */
export function isPlatformOperator(claims: Record<string, unknown>, role: string): boolean {
  const realm = claims.realm_access as { roles?: unknown } | undefined;
  return Array.isArray(realm?.roles) && realm.roles.includes(role);
}
