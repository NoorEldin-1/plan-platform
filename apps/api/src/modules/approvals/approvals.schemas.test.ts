import { describe, expect, it } from 'vitest';
import {
  cancelBody,
  createDelegationBody,
  createTemplateBody,
  createVersionBody,
  decideBody,
  delegationListQuery,
  inboxQuery,
  requestListQuery,
  submitBody,
  templateListQuery,
} from './approvals.schemas.js';

const id = '8f14e45f-ceea-467f-a0e6-b1f0f3a4c111';
const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  s.safeParse(v).success;

describe('createTemplateBody', () => {
  const base = { key: 'expense-1', name: 'Expense', resourceType: 'expense', definition: {} };
  it('accepts a valid body', () => expect(ok(createTemplateBody, base)).toBe(true));
  it.each(['Bad Key', '-x', '', 'a'.repeat(65), 'UPPER'])('rejects key %j', (key) =>
    expect(ok(createTemplateBody, { ...base, key })).toBe(false),
  );
  it('rejects unknown fields and blank names', () => {
    expect(ok(createTemplateBody, { ...base, extra: 1 })).toBe(false);
    expect(ok(createTemplateBody, { ...base, name: '   ' })).toBe(false);
  });
});

describe('createVersionBody', () => {
  it('accepts an optional expected version', () => {
    expect(ok(createVersionBody, { definition: {}, expectedLatestVersion: 2 })).toBe(true);
    expect(ok(createVersionBody, { definition: {}, expectedLatestVersion: 0 })).toBe(false);
    expect(ok(createVersionBody, { definition: {}, x: 1 })).toBe(false);
  });
});

describe('submitBody', () => {
  const base = { resourceType: 'doc', resourceId: id, resourceRevision: 1 };
  it('defaults data to an empty object', () => {
    const r = submitBody.parse(base);
    expect(r.data).toEqual({});
  });
  it('rejects both templateId and templateKey', () => {
    expect(ok(submitBody, { ...base, templateId: id, templateKey: 'k' })).toBe(false);
    expect(ok(submitBody, { ...base, templateId: id })).toBe(true);
    expect(ok(submitBody, { ...base, templateKey: 'k' })).toBe(true);
  });
  it.each([0, -1, 1.5, 2_147_483_648])('rejects revision %s', (resourceRevision) =>
    expect(ok(submitBody, { ...base, resourceRevision })).toBe(false),
  );
  it('rejects a malformed resource id and oversized data', () => {
    expect(ok(submitBody, { ...base, resourceId: 'nope' })).toBe(false);
    expect(ok(submitBody, { ...base, data: { blob: 'x'.repeat(40_000) } })).toBe(false);
  });
  it('rejects unknown fields', () =>
    expect(ok(submitBody, { ...base, status: 'approved' })).toBe(false));
});

describe('decideBody', () => {
  const base = { decision: 'approve', resourceRevision: 1 };
  it('accepts the three decisions only', () => {
    for (const decision of ['approve', 'reject', 'request_changes'])
      expect(ok(decideBody, { ...base, decision })).toBe(true);
    expect(ok(decideBody, { ...base, decision: 'maybe' })).toBe(false);
  });
  it('requires the revision and validates optional ids', () => {
    expect(ok(decideBody, { decision: 'approve' })).toBe(false);
    expect(ok(decideBody, { ...base, stepId: 'x' })).toBe(false);
    expect(ok(decideBody, { ...base, stepId: id, onBehalfOf: id })).toBe(true);
  });
  it('bounds the reason', () =>
    expect(ok(decideBody, { ...base, reason: 'x'.repeat(2001) })).toBe(false));
});

describe('cancelBody', () => {
  it('trims and bounds the reason', () => {
    expect(cancelBody.parse({ reason: '  hi  ' }).reason).toBe('hi');
    expect(ok(cancelBody, { reason: '   ' })).toBe(false);
    expect(ok(cancelBody, {})).toBe(true);
  });
});

describe('list queries', () => {
  it('request list defaults to my own requests, 25 per page', () => {
    expect(requestListQuery.parse({})).toMatchObject({ scope: 'mine', limit: 25 });
  });
  it('coerces numeric strings and bounds them', () => {
    expect(requestListQuery.parse({ limit: '10' }).limit).toBe(10);
    expect(ok(requestListQuery, { limit: '101' })).toBe(false);
    expect(ok(requestListQuery, { limit: '0' })).toBe(false);
  });
  it('rejects unknown scopes, statuses and fields', () => {
    expect(ok(requestListQuery, { scope: 'everyone' })).toBe(false);
    expect(ok(requestListQuery, { status: 'weird' })).toBe(false);
    expect(ok(requestListQuery, { nope: 1 })).toBe(false);
  });
  it('parses boolean strings', () => {
    expect(templateListQuery.parse({ includeArchived: 'true' }).includeArchived).toBe(true);
    expect(ok(templateListQuery, { includeArchived: 'yes' })).toBe(false);
  });
  it('inbox includes delegated items by default', () => {
    expect(inboxQuery.parse({}).includeDelegated).toBe(true);
    expect(inboxQuery.parse({ includeDelegated: 'false' }).includeDelegated).toBe(false);
    expect(inboxQuery.parse({ overdue: 'true' }).overdue).toBe(true);
  });
  it('delegation list defaults to mine', () => {
    expect(delegationListQuery.parse({}).scope).toBe('mine');
    expect(ok(delegationListQuery, { scope: 'all', activeOnly: 'true' })).toBe(true);
  });
});

describe('createDelegationBody', () => {
  const base = { delegateMembershipId: id, endsAt: '2027-01-01T00:00:00Z' };
  it('accepts a minimal body and defaults resource types', () => {
    expect(createDelegationBody.parse(base).resourceTypes).toEqual([]);
  });
  it('requires ISO date-times and a valid delegate', () => {
    expect(ok(createDelegationBody, { ...base, endsAt: 'tomorrow' })).toBe(false);
    expect(ok(createDelegationBody, { ...base, delegateMembershipId: 'x' })).toBe(false);
    expect(ok(createDelegationBody, { ...base, startsAt: '2026-12-12T00:00:00+02:00' })).toBe(true);
  });
  it('bounds the resource type list', () => {
    expect(
      ok(createDelegationBody, {
        ...base,
        resourceTypes: Array.from({ length: 21 }, (_, i) => `t${i}`),
      }),
    ).toBe(false);
  });
});
