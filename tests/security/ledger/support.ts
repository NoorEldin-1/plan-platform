import type { Outcome } from './expect.js';
import { HTTP_LEDGER } from './http.js';

/**
 * THE SUPPORT COLUMN: a platform operator, no member of Org A, holding an active grant for `audit.read` there.
 * Everything not listed here is 403: changes are refused (read-only), a permission outside the grant is refused, and a
 * route without a permission is for members. A new line needs `@SupportReadable()` on the route and a reason.
 */
const OPEN_TO_SUPPORT: Readonly<Record<string, Outcome>> = {
  'GET /audit-logs': 200, // the granted permission
  'GET /organizations/{id}': 200, // name and locale of the organization
  'GET /settings/feature-flags': 200, // which features are on
  'GET /support-access/active': 200, // the banner
};

export const SUPPORT_LINES: readonly string[] = Object.keys(OPEN_TO_SUPPORT);

/** Public and identity-only operations never look at the organization: they answer as they do to any outsider. */
export function supportOutcome(key: string): Outcome {
  const open = OPEN_TO_SUPPORT[key];
  if (open !== undefined) return open;
  const outsider = HTTP_LEDGER[key]?.foreignMember;
  return outsider === undefined || outsider === 403 ? 403 : outsider;
}
