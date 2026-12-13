import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { decidingMemberships } from './approver-eligibility.js';

export interface ClientApproverContext {
  organizationId: string;
  brandId: string;
  postId: string;
  versionId: string;
  /** The brand's explicit client recipient list (opaque ids the resolver understands). */
  recipientIds: readonly string[];
}

/**
 * The client approval step is pluggable. The content module asks the resolver which MEMBERSHIPS may approve the
 * frozen version as the client; the approval engine then treats them like any other approver of the step.
 *
 * The default resolver (below) reads the explicit recipient list as membership ids. The client portal (task 3.11)
 * replaces it with one keyed on its access grants and named-client shares, so that a client can only be asked to
 * approve what was explicitly shared with them:
 *
 * ```ts
 * constructor(private readonly clientApprovers: ClientApprovers) {}
 * onModuleInit() { this.clientApprovers.use(portalClientApproverResolver); }
 * ```
 */
export interface ClientApproverResolver {
  /** Must be repeatable: asked in the pre-submit check and again when the request freezes its data.
   *  Active memberships that may approve for the client. Empty = nobody (the submission is then refused). */
  resolve(tx: Tx, ctx: ClientApproverContext): Promise<string[]>;
  /** Recipient ids that cannot be used for this brand (checked when the brand settings are saved). */
  invalidRecipients(
    tx: Tx,
    ctx: Pick<ClientApproverContext, 'organizationId' | 'brandId' | 'recipientIds'>,
  ): Promise<string[]>;
  /**
   * Optional: a request for this frozen version is being opened in this transaction (it rolls back with it) and
   * these clients will be asked once it reaches the client step. The portal shares the frozen version here.
   */
  onRequestOpened?(tx: Tx, ctx: ClientRequestOpened): Promise<void>;
  /** Optional: the request was withdrawn or superseded (the frozen version is no longer up for approval). */
  onRequestEnded?(tx: Tx, ctx: ClientRequestEnded): Promise<void>;
  /** Optional: the brand's recipient list was replaced (same transaction as the settings change). */
  onRecipientsChanged?(tx: Tx, ctx: ClientRecipientsChanged): Promise<void>;
}

export interface ClientRecipientsChanged {
  organizationId: string;
  brandId: string;
  recipientIds: readonly string[];
  actorMembershipId: string;
}

export interface ClientRequestOpened {
  organizationId: string;
  postId: string;
  versionId: string;
  versionNo: number;
  /** The member whose action opened the request. */
  actorMembershipId: string;
  clientApproverIds: readonly string[];
}

export interface ClientRequestEnded {
  organizationId: string;
  requestId: string;
  versionId: string;
  actorMembershipId: string;
  /** Why: a decision closes the version for the client, a withdrawal or staff unshare removes it. */
  reason?: 'decided' | 'withdrawn' | 'unshared';
}

/**
 * Recipients are membership ids of ACTIVE members of the organization who hold `approval.decide` (the engine
 * refuses everyone else, so anyone else could never satisfy the step). A portal resolver (3.11) replaces this and
 * decides for itself which identities may approve; its client principals decide through the portal path, not here.
 */
export const explicitMembershipResolver: ClientApproverResolver = {
  async resolve(tx, ctx) {
    return decidingMemberships(tx, ctx.organizationId, ctx.recipientIds);
  },
  async invalidRecipients(tx, ctx) {
    const wanted = [...new Set(ctx.recipientIds)];
    if (wanted.length === 0) return [];
    const active = await explicitMembershipResolver.resolve(tx, {
      ...ctx,
      postId: '',
      versionId: '',
    });
    return wanted.filter((id) => !active.includes(id));
  },
};

@Injectable()
export class ClientApprovers {
  private resolver: ClientApproverResolver = explicitMembershipResolver;

  /** Installs the resolver of the client portal. The last one wins. */
  use(resolver: ClientApproverResolver): void {
    this.resolver = resolver;
  }

  get current(): ClientApproverResolver {
    return this.resolver;
  }
}
