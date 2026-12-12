import { can, orgResource, type Principal } from '@plan/permissions';

/**
 * Brand and campaign managers act organization-wide. Everyone else with `social.read` only sees the brands they
 * are a member of (and the campaigns of those brands).
 */
export function seesAllBrands(principal: Principal): boolean {
  const org = orgResource(principal.organizationId);
  return (
    can(principal, 'social.manage_brand', org) || can(principal, 'social.manage_campaign', org)
  );
}
