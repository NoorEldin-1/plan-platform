export { PermissionsGuard } from './guard.js';
export { RequirePermission, SkipPermissionCheck } from './decorators.js';
export { PermissionsModule, type PermissionsModuleAsyncOptions } from './module.js';
export {
  PERMISSIONS_OPTIONS,
  PERMISSION_REQUIREMENTS_KEY,
  SKIP_PERMISSION_CHECK_KEY,
} from './tokens.js';
export type {
  PermissionDecisionEvent,
  PermissionRequirement,
  PermissionsModuleOptions,
  PrincipalResolver,
  ResourceResolver,
  ResourceResolverContext,
} from './types.js';
