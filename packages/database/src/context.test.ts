import { describe, expect, it } from 'vitest';
import { assertUuid, buildContextStatements, TENANT_SETTING } from './context.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

describe('assertUuid', () => {
  it('accepts a canonical uuid and normalises case', () => {
    expect(assertUuid(ORG.toUpperCase(), 'orgId')).toBe(ORG);
  });

  it.each([
    '',
    ' ',
    'not-a-uuid',
    `${ORG}x`,
    `${ORG}'; DROP TABLE users; --`,
    '11111111111141118111111111111111',
    null,
    undefined,
    42,
  ])('rejects %j', (value) => {
    expect(() => assertUuid(value, 'orgId')).toThrow(/orgId/);
  });
});

describe('buildContextStatements', () => {
  it('sets org and user as transaction-local settings, parameterised', () => {
    const stmts = buildContextStatements({ orgId: ORG, userId: USER });
    expect(stmts).toEqual([
      { name: TENANT_SETTING.orgId, value: ORG },
      { name: TENANT_SETTING.userId, value: USER },
    ]);
  });

  it('omits settings that were not provided', () => {
    expect(buildContextStatements({ userId: USER })).toEqual([
      { name: TENANT_SETTING.userId, value: USER },
    ]);
    expect(buildContextStatements({ inviteTokenHash: 'a'.repeat(64) })).toEqual([
      { name: TENANT_SETTING.inviteTokenHash, value: 'a'.repeat(64) },
    ]);
  });

  it('rejects an invitation hash that is not 64 hex chars', () => {
    expect(() => buildContextStatements({ inviteTokenHash: 'abc' })).toThrow(/inviteTokenHash/);
    expect(buildContextStatements({ mcpTokenHash: 'B'.repeat(64) })).toEqual([
      { name: TENANT_SETTING.mcpTokenHash, value: 'b'.repeat(64) },
    ]);
    expect(() => buildContextStatements({ mcpTokenHash: 'abc' })).toThrow(/mcpTokenHash/);
  });

  it('rejects an invalid org id before any SQL can be built', () => {
    expect(() => buildContextStatements({ orgId: 'x', userId: USER })).toThrow(/orgId/);
  });
});
