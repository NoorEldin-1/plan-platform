export const packageName = '@plan/database' as const;

export {
  createDb,
  createSystemDb,
  getDb,
  getSystemDb,
  closeDb,
  type CreateDbOptions,
} from './client.js';
export {
  withTenant,
  withUser,
  withInviteToken,
  withSystem,
  setTenantContext,
  type Tx,
  type TxOptions,
  type SystemOptions,
} from './tenant.js';
export { tenantExtension } from './extension.js';
export {
  TENANT_SETTING,
  assertUuid,
  buildContextStatements,
  type TenantContext,
} from './context.js';
export { roleBootstrapSql, type RoleBootstrapOptions } from './roles.js';
export { SEED, deterministicUuid, roleId, membershipId } from './seed-data.js';
export { seed, DEMO_INVITE_TOKEN, sha256Hex } from './seed.js';
export { Prisma, PrismaClient } from './generated/client/client.js';
export * from './generated/client/enums.js';
export type {
  User,
  Permission,
  Organization,
  Workspace,
  Department,
  Team,
  Membership,
  Role,
  RolePermission,
  MembershipRoleGrant,
  Invitation,
  AuditLog,
  OutboxEvent,
  IdempotencyKey,
} from './generated/client/client.js';
export type {
  Notification,
  NotificationPreference,
  NotificationDelivery,
} from './generated/client/client.js';
export type {
  ApprovalTemplate,
  ApprovalTemplateVersion,
  ApprovalRequest,
  ApprovalRequestStep,
  ApprovalStepApprover,
  ApprovalDecision,
  ApprovalDelegation,
} from './generated/client/client.js';
export type { StoredFile, DeliverableVersion } from './generated/client/client.js';
