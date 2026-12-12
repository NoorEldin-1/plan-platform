// The mapping lives in @plan/permissions so the background worker builds the SAME principal the API does
// (scheduled reports re-evaluate access at run time). This module keeps the API's import path stable.
export {
  toPrincipal,
  toRoleDefinition,
  type GrantRecord,
  type MembershipRecord,
  type RoleRecord,
} from '@plan/permissions';
