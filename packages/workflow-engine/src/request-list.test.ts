import { describe, expect, it } from 'vitest';
import { ENGINE_ERROR, EngineError } from './errors.js';
import { makeDirectory, makeHarness, person, step, template } from './fixtures.js';
import { excludedFromData, resolveApproverSpec } from './resolve.js';
import { parseTemplateDefinition } from './schema.js';

// Content approvals (task 3.3): an approver list the resource module writes into the request data, and members the
// resource module excludes from deciding (the author), on top of the submitter rule.
const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = {
  sub: U(1),
  qa: U(2),
  brand: U(3),
  author: U(4),
  client: U(5),
  boss: U(6),
  gone: U(7),
};

function directory() {
  const dir = makeDirectory();
  for (const id of [ids.sub, ids.qa, ids.brand, ids.author, ids.client, ids.boss, ids.gone])
    dir.addMember(id, { departmentId: 'ops' });
  dir.setActive(ids.gone, false);
  return dir;
}
const subInfo = async (dir: ReturnType<typeof directory>) => (await dir.getMember(ids.sub))!;

describe('request_list approver', () => {
  it('resolves the active members named in the request data, sorted and deduplicated', async () => {
    const dir = directory();
    const got = await resolveApproverSpec(
      { type: 'request_list', field: 'brandApproverIds' },
      await subInfo(dir),
      dir,
      {},
      { brandApproverIds: [ids.qa, ids.brand, ids.qa, ids.gone, 'not-a-uuid', 42, U(99)] },
    );
    expect(got).toEqual([ids.qa, ids.brand].sort());
  });

  it('resolves nobody when the field is missing, not a list or inherited', async () => {
    const dir = directory();
    const spec = { type: 'request_list', field: 'brandApproverIds' } as const;
    const sub = await subInfo(dir);
    expect(await resolveApproverSpec(spec, sub, dir, {}, {})).toEqual([]);
    expect(await resolveApproverSpec(spec, sub, dir, {}, { brandApproverIds: ids.qa })).toEqual([]);
    const proto = Object.create({ brandApproverIds: [ids.qa] }) as Record<string, unknown>;
    expect(await resolveApproverSpec(spec, sub, dir, {}, proto)).toEqual([]);
  });

  it('is part of the template schema and rejects odd field names', () => {
    const def = (field: string) => ({
      exceptionOwner: { type: 'role', roleKey: 'owner' },
      separationOfDuties: true,
      steps: [
        {
          key: 's',
          name: 'S',
          rule: { mode: 'any' },
          approvers: [{ type: 'request_list', field }],
        },
      ],
    });
    expect(() => parseTemplateDefinition(def('clientApproverIds'))).not.toThrow();
    for (const bad of ['', 'a.b', '__proto__x y', '1abc', 'x'.repeat(65)])
      expect(() => parseTemplateDefinition(def(bad)), bad).toThrow(EngineError);
  });
});

describe('excludedApproverIds', () => {
  it('reads valid ids only', () => {
    expect([...excludedFromData({ excludedApproverIds: [ids.author, 'x', 3] })]).toEqual([
      ids.author,
    ]);
    expect(excludedFromData({}).size).toBe(0);
    expect(excludedFromData({ excludedApproverIds: 'nope' }).size).toBe(0);
  });

  it('keeps an excluded member off every step, including the exception owner route', async () => {
    const dir = directory();
    const h = makeHarness(dir);
    const state = await h.start(
      template([step('qa', [person(ids.author), person(ids.qa)], { rule: { mode: 'any' } })], {
        exceptionOwner: person(ids.author),
      }),
      { submitterId: ids.sub, data: { excludedApproverIds: [ids.author] } },
    );
    expect(state.steps[0]!.approvers.map((a) => a.membershipId)).toEqual([ids.qa]);

    const onlyAuthor = await h.start(
      template([step('qa', [person(ids.author)])], { exceptionOwner: person(ids.author) }),
      { submitterId: ids.sub, data: { excludedApproverIds: [ids.author] } },
    );
    expect(onlyAuthor.steps[0]!.unroutable).toBe(true);
  });

  it('blocks the excluded member from deciding, directly and as a delegate', async () => {
    const dir = directory();
    const h = makeHarness(dir);
    // a template that (wrongly) lists the author: the request data still wins
    const state = await h.start(template([step('qa', [person(ids.qa)])]), {
      submitterId: ids.sub,
      data: { excludedApproverIds: [ids.author] },
    });
    await expect(h.decide(state, { actorId: ids.author })).rejects.toMatchObject({
      code: ENGINE_ERROR.SELF_APPROVAL,
    });
    const now = new Date('2026-12-12T09:00:00.000Z');
    const del = {
      id: 'd',
      delegatorId: ids.qa,
      delegateId: ids.author,
      startsAt: new Date(now.getTime() - 86_400_000),
      endsAt: new Date(now.getTime() + 86_400_000),
      revokedAt: null,
      resourceTypes: [],
    };
    await expect(
      h.decide(state, { actorId: ids.author, onBehalfOf: ids.qa, delegations: [del] }),
    ).rejects.toMatchObject({ code: ENGINE_ERROR.SELF_APPROVAL });
    const ok = await h.decide(state, { actorId: ids.qa });
    expect(ok.status).toBe('approved');
  });
});
