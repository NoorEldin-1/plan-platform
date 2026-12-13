export { AutomationModule } from './automation.module.js';
export {
  AutomationService,
  type WorkflowDto,
  type RunDto,
  type StepDto,
} from './automation.service.js';
export { AutomationRunner, type RunnerTickResult } from './engine/runner.js';
export { AutomationExecutor, type RunOutcome } from './engine/executor.js';
export { AutomationRegistry } from './actions/registry.js';
export type { AutomationAction, ActionContext } from './actions/types.js';
export { AUTOMATION_FEATURE, type AutomationFeature } from './automation.config.js';
export { AUTOMATION_ERROR, RUN_ERROR } from './automation.errors.js';
export { ENGINE_LIMITS } from './engine/guards.js';
export { signPayload, SIGNATURE_HEADER, TIMESTAMP_HEADER, DELIVERY_HEADER } from './hmac.js';
