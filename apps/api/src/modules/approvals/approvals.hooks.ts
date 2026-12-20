import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { ResourceHookRegistry, type ResourceTransitionHook } from '@plan/workflow-engine';

/** A resource module's hook, bound to the Prisma transaction type of this API. */
export type ApprovalResourceHook = ResourceTransitionHook<Tx>;

/**
 * How an approval screen names the resource of a request, in both UI languages: `title` is what is approved (a
 * project name), `detail` the part of it (a gate), `link` the page that shows the resource.
 */
export interface ApprovalSubject {
  title: string;
  titleAr: string;
  detail: string;
  detailAr: string;
  link: string;
}

/** Names resources of one type; ids it cannot resolve are left out. Runs in the caller's tenant transaction. */
export type ApprovalDescriber = (
  tx: Tx,
  organizationId: string,
  resourceIds: string[],
) => Promise<Map<string, ApprovalSubject>>;

/**
 * Registry of resource-transition hooks (tasks 2.3, timesheets, ...). A module injects it and calls
 * `register()` once, e.g. in `onModuleInit`. The engine invokes hooks INSIDE the decision's database
 * transaction: see `ResourceTransitionHook` in `@plan/workflow-engine`.
 */
@Injectable()
export class ApprovalHooks extends ResourceHookRegistry<Tx> {
  private readonly trustedOnly = new Set<string>();
  private readonly describers = new Map<string, ApprovalDescriber>();

  /**
   * Resource types whose requests only their owning module may open (it chooses the approvers itself): the public
   * approvals API refuses to submit them.
   */
  reserveForOwner(resourceType: string): void {
    this.trustedOnly.add(resourceType);
  }

  isReservedForOwner(resourceType: string): boolean {
    return this.trustedOnly.has(resourceType);
  }

  /** Lets the approval screens name requests of `resourceType` instead of showing its raw type and id. */
  registerDescriber(resourceType: string, describer: ApprovalDescriber): void {
    this.describers.set(resourceType, describer);
  }

  /** Subjects of the given resources, keyed `${resourceType}:${resourceId}`; types without a describer are skipped. */
  async describe(
    tx: Tx,
    organizationId: string,
    refs: { resourceType: string; resourceId: string }[],
  ): Promise<Map<string, ApprovalSubject>> {
    const out = new Map<string, ApprovalSubject>();
    const byType = new Map<string, Set<string>>();
    for (const r of refs) {
      if (!this.describers.has(r.resourceType)) continue;
      const ids = byType.get(r.resourceType) ?? new Set<string>();
      ids.add(r.resourceId);
      byType.set(r.resourceType, ids);
    }
    for (const [type, ids] of byType) {
      const found = await this.describers.get(type)!(tx, organizationId, [...ids]);
      for (const [id, s] of found) out.set(`${type}:${id}`, s);
    }
    return out;
  }
}
