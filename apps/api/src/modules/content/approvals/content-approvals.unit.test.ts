import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { explicitMembershipResolver } from './client-approvers.js';
import { ContentApprovalHook } from './content-approvals.hook.js';
import { putApprovalSettingsBody, summariesQuery } from './content-approvals.schemas.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const base = {
  templateKey: null,
  brandApprovalRequired: false,
  clientApprovalRequired: false,
};

describe('putApprovalSettingsBody', () => {
  it('accepts the plain default route and fills empty lists', () => {
    const r = putApprovalSettingsBody.parse(base);
    expect(r).toMatchObject({ brandApproverMembershipIds: [], clientRecipientIds: [] });
  });

  it('needs approvers when brand approval is required and recipients when client approval is', () => {
    expect(
      putApprovalSettingsBody.safeParse({ ...base, brandApprovalRequired: true }).success,
    ).toBe(false);
    expect(
      putApprovalSettingsBody.safeParse({ ...base, clientApprovalRequired: true }).success,
    ).toBe(false);
    expect(
      putApprovalSettingsBody.safeParse({
        ...base,
        brandApprovalRequired: true,
        brandApproverMembershipIds: [A],
        clientApprovalRequired: true,
        clientRecipientIds: [B.toUpperCase()],
      }),
    ).toMatchObject({ success: true, data: { clientRecipientIds: [B] } });
  });

  it('rejects unknown fields, malformed keys and ids, and oversized lists', () => {
    expect(putApprovalSettingsBody.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(putApprovalSettingsBody.safeParse({ ...base, templateKey: 'Bad Key' }).success).toBe(
      false,
    );
    expect(
      putApprovalSettingsBody.safeParse({ ...base, brandApproverMembershipIds: ['nope'] }).success,
    ).toBe(false);
    expect(
      putApprovalSettingsBody.safeParse({
        ...base,
        brandApproverMembershipIds: Array.from({ length: 21 }, () => A),
      }).success,
    ).toBe(false);
  });
});

describe('summariesQuery', () => {
  it('splits, trims and lowercases ids; needs between one and fifty', () => {
    expect(summariesQuery.parse({ requestIds: `${A.toUpperCase()}, ${B}` }).requestIds).toEqual([
      A,
      B,
    ]);
    expect(summariesQuery.safeParse({ requestIds: '' }).success).toBe(false);
    expect(summariesQuery.safeParse({ requestIds: 'x' }).success).toBe(false);
    expect(
      summariesQuery.safeParse({ requestIds: Array.from({ length: 51 }, () => A).join(',') })
        .success,
    ).toBe(false);
  });
});

describe('the default client approver resolver', () => {
  it('has nothing to look up for an empty recipient list', async () => {
    const tx = {} as never;
    const ctx = { organizationId: A, brandId: B, postId: A, versionId: B, recipientIds: [] };
    expect(await explicitMembershipResolver.resolve(tx, ctx)).toEqual([]);
    expect(await explicitMembershipResolver.invalidRecipients(tx, ctx)).toEqual([]);
  });
});

describe('the outcome hook protects the frozen version', () => {
  const orgId = '33333333-3333-4333-8333-333333333333';
  const postId = '44444444-4444-4444-8444-444444444444';
  const versionId = '55555555-5555-4555-8555-555555555555';
  const membershipId = '66666666-6666-4666-8666-666666666666';
  const codeOf = (e: unknown): string | undefined =>
    e instanceof HttpException ? (e.getResponse() as { code?: string }).code : undefined;

  const world = (version: Record<string, unknown>) => ({
    contentPost: {
      findFirst: async () => ({
        id: postId,
        status: 'in_review',
        revision: 3,
        currentVersionId: versionId,
      }),
    },
    contentVersion: { findFirst: async () => version },
    membership: { findFirstOrThrow: async () => ({ userId: 'u1' }) },
  });
  const ctx = (tx: unknown, outcome: string) =>
    ({
      tx,
      organizationId: orgId,
      requestId: 'r1',
      resourceType: 'content_post',
      resourceId: postId,
      resourceRevision: 3,
      outcome,
      actorMembershipId: membershipId,
      data: { versionId, contentHash: 'frozen-hash' },
    }) as never;

  it('refuses to approve when the stored version no longer hashes to what was frozen', async () => {
    const engineTransition = vi.fn();
    const hook = new ContentApprovalHook(
      {} as never,
      { engineTransition } as never,
      {
        current: {},
      } as never,
    );
    const tx = world({
      postId,
      revision: 3,
      contentHash: 'frozen-hash',
      snapshot: { tampered: true },
    });
    const err = await hook.resourceHook.onOutcome!(ctx(tx, 'approved')).catch((e: unknown) => e);
    expect(codeOf(err)).toBe('CONTENT_APPROVAL_VERSION_MISMATCH');
    expect((err as HttpException).getStatus()).toBe(409);
    expect(engineTransition).not.toHaveBeenCalled();
  });

  it('reports a post that moved under the decision as a stale version, not a bare invalid transition', async () => {
    const invalid = new HttpException({ code: 'CONTENT_INVALID_TRANSITION', message: 'no' }, 409);
    const engineTransition = vi.fn().mockRejectedValue(invalid);
    const hook = new ContentApprovalHook(
      {} as never,
      { engineTransition } as never,
      {
        current: {},
      } as never,
    );
    const tx = world({ postId, revision: 3, contentHash: 'frozen-hash', snapshot: {} });
    for (const outcome of ['changes_requested', 'rejected']) {
      const err = await hook.resourceHook.onOutcome!(ctx(tx, outcome)).catch((e: unknown) => e);
      expect(codeOf(err), outcome).toBe('CONTENT_VERSION_STALE');
    }
  });
});
