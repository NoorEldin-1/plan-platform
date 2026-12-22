export * from './scope.js';
export * from './catalog.js';
export * from './types.js';
export * from './roles.js';
export {
  can,
  explain,
  effectivePermissions,
  orgResource,
  normalizeResource,
  grantCoversResource,
  isGrantExpired,
  type NormalizedResource,
} from './evaluate.js';
export * from './delegation.js';
export * from './owners.js';
export * from './matrix.js';
export * from './principal.js';
export * from './project-access.js';
export * from './project-lead.js';

export const packageName = '@plan/permissions' as const;
