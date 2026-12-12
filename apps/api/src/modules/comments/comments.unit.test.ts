import 'reflect-metadata';
import type { PrismaClient, Tx } from '@plan/database';
import { describe, expect, it, vi } from 'vitest';
import { ResourceAuthorizers } from '../../realtime/resource-authorizers.js';
import { CommentTargets, type LoadedTarget } from './comment-targets.js';
import { splitMentions } from './mention-eligibility.js';

const ORG = '99999999-9999-4999-8999-999999999999';
const u = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;

/** A fake tx whose memberships carry one role each; `ro` may read, everybody else may not. */
function fakeTx(rows: { userId: string; status: string; role: string }[]): Tx {
  return {
    membership: {
      findMany: vi.fn(async ({ where }: { where: { userId: { in: string[] }; status: string } }) =>
        rows
          .filter((r) => where.userId.in.includes(r.userId) && r.status === where.status)
          .map((r) => ({
            id: `m-${r.userId}`,
            organizationId: ORG,
            userId: r.userId,
            status: r.status,
            grants: [
              {
                id: 'g',
                scopeType: 'organization',
                scopeId: null,
                role: { key: r.role, name: r.role, isSystem: false, permissions: [] },
              },
            ],
          })),
      ),
    },
  } as unknown as Tx;
}

const target = (canRead: (membershipId: string) => boolean): LoadedTarget => ({
  projectId: 'p',
  title: 'P',
  link: '/projects/p',
  archived: false,
  canRead: (s) => canRead(s.membershipId),
  canModerate: () => false,
});

describe('splitMentions', () => {
  const tx = fakeTx([
    { userId: u(1), status: 'active', role: 'a' },
    { userId: u(2), status: 'active', role: 'b' },
    { userId: u(3), status: 'suspended', role: 'a' },
  ]);

  it('keeps active members who can read, drops the rest and the author', async () => {
    const r = await splitMentions(
      tx,
      ORG,
      target((m) => m === `m-${u(1)}`),
      [u(1), u(2), u(3), u(4)],
    );
    expect(r.eligible).toEqual([u(1)]);
    expect(r.ineligible).toEqual([u(2), u(3), u(4)]);
    const self = await splitMentions(
      tx,
      ORG,
      target(() => true),
      [u(1), u(2)],
      u(1),
    );
    expect(self.eligible).toEqual([u(2)]);
    expect(self.ineligible).toEqual([]);
  });

  it('never queries without ids and treats every unknown id as ineligible', async () => {
    const empty = await splitMentions(
      tx,
      ORG,
      target(() => true),
      [],
    );
    expect(empty).toEqual({ eligible: [], ineligible: [] });
    const unknown = await splitMentions(
      tx,
      ORG,
      target(() => true),
      [u(7)],
    );
    expect(unknown).toEqual({ eligible: [], ineligible: [u(7)] });
  });
});

describe('CommentTargets', () => {
  const make = () => {
    const authorizers = new ResourceAuthorizers();
    return { authorizers, targets: new CommentTargets({} as PrismaClient, authorizers) };
  };
  const load = async () => null;

  it('registers a type once, validates its shape and plugs realtime in', () => {
    const { targets, authorizers } = make();
    targets.register({ type: 'task', load });
    expect(targets.get('task')).toBeDefined();
    expect(authorizers.get('task')).toBeDefined();
    expect(targets.types()).toEqual(['task']);
    expect(() => targets.register({ type: 'task', load })).toThrow(/already registered/);
    expect(() => targets.register({ type: 'Bad-Type', load })).toThrow(/lower_snake_case/);
    expect(targets.get('unknown')).toBeUndefined();
  });

  it('keeps an authorizer another module registered first', () => {
    const { targets, authorizers } = make();
    const own = async () => true;
    authorizers.register('project', own);
    targets.register({ type: 'project', load });
    expect(authorizers.get('project')).toBe(own);
  });
});
