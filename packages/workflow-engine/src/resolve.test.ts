import { describe, expect, it } from 'vitest';
import { makeDirectory } from './fixtures.js';
import { resolveApproverSpec, scopeFromData } from './resolve.js';

const dir = makeDirectory();
const sub = (await dir.getMember('sub'))!;

describe('resolveApproverSpec', () => {
  it('person: the active member, nobody when inactive or unknown', async () => {
    expect(await resolveApproverSpec({ type: 'person', membershipId: 'a' }, sub, dir)).toEqual([
      'a',
    ]);
    expect(await resolveApproverSpec({ type: 'person', membershipId: 'ghost' }, sub, dir)).toEqual(
      [],
    );
    const d = makeDirectory().setActive('a', false);
    expect(await resolveApproverSpec({ type: 'person', membershipId: 'a' }, sub, d)).toEqual([]);
  });

  it('role: active holders, sorted and deduplicated', async () => {
    const d = makeDirectory().grantOrgRole('finance', 'fin1');
    expect(await resolveApproverSpec({ type: 'role', roleKey: 'finance' }, sub, d)).toEqual([
      'fin1',
      'fin2',
    ]);
    d.setActive('fin1', false);
    expect(await resolveApproverSpec({ type: 'role', roleKey: 'finance' }, sub, d)).toEqual([
      'fin2',
    ]);
    expect(await resolveApproverSpec({ type: 'role', roleKey: 'nobody' }, sub, d)).toEqual([]);
  });

  it('role: department scoped grants only apply to the submitter department', async () => {
    const d = makeDirectory()
      .grantDepartmentRole('lead', 'eng', 'a')
      .grantDepartmentRole('lead', 'ops', 'b');
    expect(await resolveApproverSpec({ type: 'role', roleKey: 'lead' }, sub, d)).toEqual(['a']);
  });

  it('reporting_line walks the chain', async () => {
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 1 }, sub, dir)).toEqual([
      'mgr',
    ]);
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 2 }, sub, dir)).toEqual([
      'dir',
    ]);
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 3 }, sub, dir)).toEqual([
      'ceo',
    ]);
  });

  it('reporting_line is unresolved when the line is too short, broken or the target inactive', async () => {
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 4 }, sub, dir)).toEqual([]);
    const gone = makeDirectory();
    gone.members.delete('mgr');
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 1 }, sub, gone)).toEqual([]);
    const off = makeDirectory().setActive('dir', false);
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 2 }, sub, off)).toEqual([]);
  });

  it('reporting_line survives a reporting cycle', async () => {
    const d = makeDirectory();
    d.addMember('x', { reportsToId: 'y' }).addMember('y', { reportsToId: 'x' });
    const x = (await d.getMember('x'))!;
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 1 }, x, d)).toEqual(['y']);
    expect(await resolveApproverSpec({ type: 'reporting_line', level: 2 }, x, d)).toEqual([]);
  });

  it('department_manager', async () => {
    expect(await resolveApproverSpec({ type: 'department_manager' }, sub, dir)).toEqual(['mgr']);
    const noDept = makeDirectory().addMember('lone');
    expect(
      await resolveApproverSpec(
        { type: 'department_manager' },
        (await noDept.getMember('lone'))!,
        noDept,
      ),
    ).toEqual([]);
    const noManager = makeDirectory();
    noManager.managers.clear();
    expect(await resolveApproverSpec({ type: 'department_manager' }, sub, noManager)).toEqual([]);
    const inactive = makeDirectory().setActive('mgr', false);
    expect(await resolveApproverSpec({ type: 'department_manager' }, sub, inactive)).toEqual([]);
    const missing = makeDirectory();
    missing.managers.set('eng', 'ghost');
    expect(await resolveApproverSpec({ type: 'department_manager' }, sub, missing)).toEqual([]);
  });
});

const WS = '11111111-1111-4111-8111-111111111111';
const WS2 = '22222222-2222-4222-8222-222222222222';
const PR = '33333333-3333-4333-8333-333333333333';
const PR2 = '44444444-4444-4444-8444-444444444444';

describe('scopeFromData', () => {
  it('reads workspace and project ids from the data', () => {
    expect(scopeFromData({ workspaceId: WS, projectId: PR })).toEqual({
      workspaceId: WS,
      projectId: PR,
    });
  });

  it.each([undefined, null, '', 'not-a-uuid', 42, {}, ['x']])('ignores %j', (v) => {
    expect(scopeFromData({ workspaceId: v, projectId: v })).toEqual({
      workspaceId: null,
      projectId: null,
    });
  });

  it('only reads own properties', () => {
    const data = Object.create({ projectId: PR }) as Record<string, unknown>;
    expect(scopeFromData(data).projectId).toBeNull();
  });
});

describe('resolveApproverSpec: workspace and project scoped roles', () => {
  const spec = { type: 'role', roleKey: 'lead' } as const;
  const d = makeDirectory()
    .grantWorkspaceRole('lead', WS, 'a')
    .grantWorkspaceRole('lead', WS2, 'b')
    .grantProjectRole('lead', PR, 'c')
    .grantProjectRole('lead', PR2, 'd')
    .grantOrgRole('lead', 'fin1');

  it('counts a grant at the resource workspace, and no other workspace', async () => {
    expect(await resolveApproverSpec(spec, sub, d, { workspaceId: WS })).toEqual(['a', 'fin1']);
  });

  it('counts a grant at the resource project, and no other project', async () => {
    expect(await resolveApproverSpec(spec, sub, d, { projectId: PR })).toEqual(['c', 'fin1']);
  });

  it('counts both when the resource has both, together with organization grants', async () => {
    expect(await resolveApproverSpec(spec, sub, d, { workspaceId: WS, projectId: PR })).toEqual([
      'a',
      'c',
      'fin1',
    ]);
  });

  it('ignores scoped grants when the resource scope is unknown', async () => {
    expect(await resolveApproverSpec(spec, sub, d)).toEqual(['fin1']);
    expect(await resolveApproverSpec(spec, sub, d, { workspaceId: null, projectId: null })).toEqual(
      ['fin1'],
    );
  });

  it('skips inactive holders and deduplicates', async () => {
    const x = makeDirectory()
      .grantProjectRole('lead', PR, 'a', 'b')
      .grantWorkspaceRole('lead', WS, 'a')
      .setActive('b', false);
    expect(await resolveApproverSpec(spec, sub, x, { workspaceId: WS, projectId: PR })).toEqual([
      'a',
    ]);
  });
});
