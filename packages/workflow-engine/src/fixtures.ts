import { ApprovalEngine, type DecideInput, type StartInput } from './engine.js';
import { InMemoryDirectory } from './testing.js';
import type {
  ApproverSpec,
  DelegationContext,
  ExceptionOwnerSpec,
  GroupRule,
  RequestState,
  StepDefinition,
  TemplateDefinition,
} from './types.js';

export const T0 = new Date('2026-12-12T09:00:00.000Z');

export const person = (membershipId: string): ExceptionOwnerSpec => ({
  type: 'person',
  membershipId,
});
export const role = (roleKey: string): ExceptionOwnerSpec => ({ type: 'role', roleKey });

export function step(
  key: string,
  approvers: ApproverSpec[],
  extra: Partial<StepDefinition> = {},
): StepDefinition {
  return { key, name: key, approvers, rule: { mode: 'all' }, ...extra };
}

export function template(
  steps: StepDefinition[],
  extra: Partial<TemplateDefinition> = {},
): TemplateDefinition {
  return {
    steps,
    exceptionOwner: person('boss'),
    separationOfDuties: true,
    ...extra,
  };
}

export const rule = {
  all: { mode: 'all' } as GroupRule,
  any: { mode: 'any' } as GroupRule,
  quorum: (required: number): GroupRule => ({ mode: 'quorum', required }),
};

/** A directory with a submitter, a reporting line (sub -> mgr -> dir -> ceo) and a few approvers. */
export function makeDirectory(): InMemoryDirectory {
  const dir = new InMemoryDirectory();
  dir.addMember('sub', { departmentId: 'eng', reportsToId: 'mgr' });
  dir.addMember('mgr', { departmentId: 'eng', reportsToId: 'dir' });
  dir.addMember('dir', { departmentId: 'eng', reportsToId: 'ceo' });
  dir.addMember('ceo', { departmentId: 'exec' });
  dir.addMember('boss', { departmentId: 'exec' });
  for (const id of ['a', 'b', 'c', 'd']) dir.addMember(id, { departmentId: 'ops' });
  dir.addMember('fin1', { departmentId: 'fin' });
  dir.addMember('fin2', { departmentId: 'fin' });
  dir.grantOrgRole('finance', 'fin1', 'fin2');
  dir.setManager('eng', 'mgr');
  return dir;
}

export interface Harness {
  dir: InMemoryDirectory;
  engine: ApprovalEngine;
  clock: { now: Date };
  start(def: TemplateDefinition, extra?: Partial<StartInput>): Promise<RequestState>;
  decide(
    state: RequestState,
    input: Partial<DecideInput> & { actorId: string },
  ): Promise<RequestState>;
}

export function makeHarness(dir: InMemoryDirectory = makeDirectory()): Harness {
  const clock = { now: new Date(T0) };
  const engine = new ApprovalEngine(dir, () => new Date(clock.now));
  return {
    dir,
    engine,
    clock,
    async start(def, extra = {}) {
      const { state } = await engine.start({
        id: 'req-1',
        resourceType: 'purchase',
        resourceRevision: 1,
        submitterId: 'sub',
        data: {},
        definition: def,
        ...extra,
      });
      return state;
    },
    async decide(state, input) {
      const { state: next } = await engine.decide(state, {
        resourceRevision: state.resourceRevision,
        decision: 'approve',
        ...input,
      });
      return next;
    },
  };
}

export const delegation = (extra: Partial<DelegationContext> = {}): DelegationContext => ({
  id: 'del-1',
  delegatorId: 'a',
  delegateId: 'd',
  startsAt: new Date('2026-12-01T00:00:00.000Z'),
  endsAt: new Date('2026-12-31T00:00:00.000Z'),
  revokedAt: null,
  resourceTypes: [],
  ...extra,
});
