import { describe, expect, it } from 'vitest';
import {
  clientDecisionBody,
  contentDecisionBody,
  grantBody,
  requestApprovalBody,
  shareBody,
} from './portal.schemas.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('portal schemas', () => {
  it('share: milestones, deliverables and comments only; a revision only for deliverables', () => {
    expect(shareBody.safeParse({ resourceType: 'milestone', resourceId: ID }).success).toBe(true);
    expect(
      shareBody.safeParse({ resourceType: 'deliverable', resourceId: ID, revision: 2 }).success,
    ).toBe(true);
    for (const bad of [
      { resourceType: 'task', resourceId: ID },
      { resourceType: 'content_version', resourceId: ID },
      { resourceType: 'milestone', resourceId: ID, revision: 1 },
      { resourceType: 'comment', resourceId: ID, revision: 1 },
      { resourceType: 'deliverable', resourceId: ID, revision: 0 },
      { resourceType: 'deliverable', resourceId: 'nope' },
      { resourceType: 'deliverable', resourceId: ID, extra: true },
    ]) {
      expect(shareBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('grant: the expiry must lie in the future', () => {
    expect(grantBody.safeParse({ membershipId: ID }).success).toBe(true);
    expect(
      grantBody.safeParse({ membershipId: ID, expiresAt: '2000-01-01T00:00:00Z' }).success,
    ).toBe(false);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(grantBody.safeParse({ membershipId: ID, expiresAt: future }).success).toBe(true);
    expect(grantBody.safeParse({ membershipId: ID, role: 'owner' }).success).toBe(false);
  });

  it('decision: only the three engine decisions, the reviewed revision is mandatory, nothing else', () => {
    const ok = { decision: 'approve', resourceRevision: 1 };
    expect(clientDecisionBody.safeParse(ok).success).toBe(true);
    expect(clientDecisionBody.safeParse({ ...ok, decision: 'cancel' }).success).toBe(false);
    expect(clientDecisionBody.safeParse({ decision: 'approve' }).success).toBe(false);
    // A client can never decide on behalf of somebody else or name a step.
    expect(clientDecisionBody.safeParse({ ...ok, onBehalfOf: ID }).success).toBe(false);
    expect(clientDecisionBody.safeParse({ ...ok, stepId: ID }).success).toBe(false);
  });

  it('request approval: a deliverable id', () => {
    expect(requestApprovalBody.safeParse({ deliverableId: ID }).success).toBe(true);
    expect(requestApprovalBody.safeParse({}).success).toBe(false);
  });
});

describe('shareBody audience', () => {
  const base = { resourceType: 'milestone', resourceId: '3b241101-e2bb-4255-8caf-4136c566a962' };
  const who = '5f8a2a40-6a8f-4b6e-8f36-0d6c4b2f9c11';
  it('defaults to every client, and rejects a stray recipient list', () => {
    expect(shareBody.parse(base).audience).toBe('all');
    expect(shareBody.safeParse({ ...base, audience: 'all', membershipIds: [who] }).success).toBe(
      false,
    );
  });
  it('a named share needs at least one named client', () => {
    expect(shareBody.safeParse({ ...base, audience: 'named' }).success).toBe(false);
    expect(shareBody.safeParse({ ...base, audience: 'named', membershipIds: [] }).success).toBe(
      false,
    );
    expect(
      shareBody.parse({ ...base, audience: 'named', membershipIds: [who] }).membershipIds,
    ).toEqual([who]);
  });
});

describe('content decision body (task 3.3b)', () => {
  const ok = { decision: 'approve', resourceRevision: 3 };
  it('approve needs no comment; request_changes needs one', () => {
    expect(contentDecisionBody.safeParse(ok).success).toBe(true);
    expect(
      contentDecisionBody.safeParse({ decision: 'request_changes', resourceRevision: 3 }).success,
    ).toBe(false);
    expect(
      contentDecisionBody.safeParse({
        decision: 'request_changes',
        resourceRevision: 3,
        reason: '   ',
      }).success,
    ).toBe(false);
    expect(
      contentDecisionBody.safeParse({
        decision: 'request_changes',
        resourceRevision: 3,
        reason: 'Fix the logo',
      }).success,
    ).toBe(true);
  });
  it('a client cannot reject, name a step or decide for someone else', () => {
    expect(contentDecisionBody.safeParse({ ...ok, decision: 'reject' }).success).toBe(false);
    expect(contentDecisionBody.safeParse({ ...ok, stepId: ID }).success).toBe(false);
    expect(contentDecisionBody.safeParse({ ...ok, onBehalfOf: ID }).success).toBe(false);
    expect(contentDecisionBody.safeParse({ decision: 'approve' }).success).toBe(false);
  });
  it('staff can never share a content version through the project share API', () => {
    expect(shareBody.safeParse({ resourceType: 'content_version', resourceId: ID }).success).toBe(
      false,
    );
  });
});
