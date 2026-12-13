export const packageName = '@plan/workflow-engine' as const;

export * from './types.js';
export { EngineError, ENGINE_ERROR, type EngineErrorCode } from './errors.js';
export {
  parseTemplateDefinition,
  templateDefinitionSchema,
  approverSpecSchema,
  exceptionOwnerSchema,
  conditionSchema,
} from './schema.js';
export {
  evaluateCondition,
  isStepRequired,
  compareDecimals,
  parseDecimal,
  readPath,
} from './conditions.js';
export { evaluateGroup, groupMembers, requiredApprovals } from './group.js';
export { excludedFromData, resolveApproverSpec, scopeFromData } from './resolve.js';
export {
  isDelegationEffective,
  findEffectiveDelegation,
  type DelegationQuery,
} from './delegation.js';
export { ApprovalEngine, type StartInput, type DecideInput } from './engine.js';
export {
  ResourceHookRegistry,
  type ResourceTransitionHook,
  type ResourceRef,
  type ResourceSnapshot,
  type SubmissionContext,
  type OutcomeContext,
} from './hooks.js';
