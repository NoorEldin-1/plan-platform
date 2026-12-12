import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { ResourceHookRegistry, type ResourceTransitionHook } from '@plan/workflow-engine';

/** A resource module's hook, bound to the Prisma transaction type of this API. */
export type ApprovalResourceHook = ResourceTransitionHook<Tx>;

/**
 * Registry of resource-transition hooks (tasks 2.3, timesheets, ...). A module injects it and calls
 * `register()` once, e.g. in `onModuleInit`. The engine invokes hooks INSIDE the decision's database
 * transaction: see `ResourceTransitionHook` in `@plan/workflow-engine`.
 */
@Injectable()
export class ApprovalHooks extends ResourceHookRegistry<Tx> {}
