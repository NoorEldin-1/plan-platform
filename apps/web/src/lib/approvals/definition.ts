/**
 * Template builder model: a flat, form-friendly state that converts to and from the engine's TemplateDefinition,
 * plus client-side validation. The server (`parseTemplateDefinition`) stays the authority: this only gives the
 * builder instant, field-level feedback and never replaces the server's answer.
 */
import type {
  ApproverSpec,
  Condition,
  ConditionOp,
  ConditionValue,
  ExceptionOwnerSpec,
  StepDefinition,
  TemplateDefinition,
} from '../api/approvals';

export type RuleMode = 'all' | 'any' | 'quorum';
export const CONDITION_OPS: readonly ConditionOp[] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'nin',
  'exists',
];
export const APPROVER_TYPES = [
  'person',
  'role',
  'reporting_line',
  'department_manager',
  'request_list',
] as const;
export type ApproverType = (typeof APPROVER_TYPES)[number];

/** A step's condition as the builder edits it: one comparison, or an opaque composite kept as is. */
export type EditorCondition =
  | { kind: 'none' }
  | { kind: 'leaf'; field: string; op: ConditionOp; value: string }
  | { kind: 'composite'; raw: Condition };

export interface EditorApprover {
  uid: string;
  type: ApproverType;
  membershipId: string;
  roleKey: string;
  level: string;
  /** `request_list`: the request data field that holds the member ids (written by the resource module). */
  field: string;
}
export interface EditorOwner {
  type: 'person' | 'role';
  membershipId: string;
  roleKey: string;
}
export interface EditorStep {
  uid: string;
  key: string;
  name: string;
  approvers: EditorApprover[];
  mode: RuleMode;
  required: string;
  condition: EditorCondition;
  dueInHours: string;
  remindAfterHours: string;
  escalateAfterHours: string;
  escalateTo: EditorOwner | null;
}
export interface EditorState {
  steps: EditorStep[];
  exceptionOwner: EditorOwner;
  separationOfDuties: boolean;
}

let counter = 0;
export const nextUid = (): string => `u${++counter}`;

export const emptyApprover = (type: ApproverType = 'person'): EditorApprover => ({
  uid: nextUid(),
  type,
  membershipId: '',
  roleKey: '',
  level: '1',
  field: '',
});
export const emptyOwner = (): EditorOwner => ({ type: 'person', membershipId: '', roleKey: '' });

export function newStep(existingKeys: readonly string[]): EditorStep {
  let n = existingKeys.length + 1;
  while (existingKeys.includes(`step-${n}`)) n++;
  return {
    uid: nextUid(),
    key: `step-${n}`,
    name: '',
    approvers: [emptyApprover()],
    mode: 'all',
    required: '2',
    condition: { kind: 'none' },
    dueInHours: '',
    remindAfterHours: '',
    escalateAfterHours: '',
    escalateTo: null,
  };
}

export function emptyEditorState(): EditorState {
  return { steps: [newStep([])], exceptionOwner: emptyOwner(), separationOfDuties: true };
}

// -- definition -> editor -----------------------------------------------------------------------------------

const ownerToEditor = (o: ExceptionOwnerSpec): EditorOwner =>
  o.type === 'person'
    ? { type: 'person', membershipId: o.membershipId, roleKey: '' }
    : { type: 'role', membershipId: '', roleKey: o.roleKey };

function approverToEditor(a: ApproverSpec): EditorApprover {
  const base = emptyApprover(a.type);
  if (a.type === 'person') base.membershipId = a.membershipId;
  else if (a.type === 'role') base.roleKey = a.roleKey;
  else if (a.type === 'reporting_line') base.level = String(a.level);
  else if (a.type === 'request_list') base.field = a.field;
  return base;
}

const valueToText = (v: ConditionValue | undefined): string =>
  v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : String(v);

function conditionToEditor(c: Condition | undefined): EditorCondition {
  if (!c) return { kind: 'none' };
  if ('field' in c) return { kind: 'leaf', field: c.field, op: c.op, value: valueToText(c.value) };
  return { kind: 'composite', raw: c };
}

export function fromDefinition(def: TemplateDefinition): EditorState {
  return {
    separationOfDuties: def.separationOfDuties,
    exceptionOwner: ownerToEditor(def.exceptionOwner),
    steps: def.steps.map((s) => ({
      uid: nextUid(),
      key: s.key,
      name: s.name,
      approvers: s.approvers.map(approverToEditor),
      // A stored step without a rule (older data) means "everyone", the engine's default.
      mode: (s.rule ?? { mode: 'all' }).mode,
      required: s.rule?.mode === 'quorum' ? String(s.rule.required) : '2',
      condition: conditionToEditor(s.condition),
      dueInHours: s.dueInHours === undefined ? '' : String(s.dueInHours),
      remindAfterHours:
        s.escalation?.remindAfterHours === undefined ? '' : String(s.escalation.remindAfterHours),
      escalateAfterHours:
        s.escalation?.escalateAfterHours === undefined
          ? ''
          : String(s.escalation.escalateAfterHours),
      escalateTo: s.escalation?.escalateTo ? ownerToEditor(s.escalation.escalateTo) : null,
    })),
  };
}

// -- editor -> definition -----------------------------------------------------------------------------------

const toInt = (s: string): number | undefined => {
  const t = s.trim();
  return /^\d+$/.test(t) ? Number(t) : undefined;
};

function parseValue(op: ConditionOp, text: string): ConditionValue | undefined {
  const t = text.trim();
  if (op === 'exists') return undefined;
  if (op === 'in' || op === 'nin') {
    return t
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => (p !== '' && Number.isFinite(Number(p)) ? Number(p) : p));
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  return t !== '' && Number.isFinite(Number(t)) ? Number(t) : t;
}

const ownerToSpec = (o: EditorOwner): ExceptionOwnerSpec =>
  o.type === 'person'
    ? { type: 'person', membershipId: o.membershipId }
    : { type: 'role', roleKey: o.roleKey };

function approverToSpec(a: EditorApprover): ApproverSpec {
  if (a.type === 'person') return { type: 'person', membershipId: a.membershipId };
  if (a.type === 'role') return { type: 'role', roleKey: a.roleKey.trim() };
  if (a.type === 'reporting_line') return { type: 'reporting_line', level: toInt(a.level) ?? 1 };
  if (a.type === 'request_list') return { type: 'request_list', field: a.field.trim() };
  return { type: 'department_manager' };
}

export function conditionToSpec(c: EditorCondition): Condition | undefined {
  if (c.kind === 'none') return undefined;
  if (c.kind === 'composite') return c.raw;
  const value = parseValue(c.op, c.value);
  return { field: c.field.trim(), op: c.op, ...(value === undefined ? {} : { value }) };
}

/** Builds the definition to send. Call only when {@link validateEditor} returned no problems. */
export function toDefinition(state: EditorState): TemplateDefinition {
  const steps: StepDefinition[] = state.steps.map((s) => {
    const step: StepDefinition = {
      key: s.key,
      name: s.name.trim(),
      approvers: s.approvers.map(approverToSpec),
      rule:
        s.mode === 'quorum'
          ? { mode: 'quorum', required: toInt(s.required) ?? 1 }
          : { mode: s.mode },
    };
    const condition = conditionToSpec(s.condition);
    if (condition) step.condition = condition;
    const due = toInt(s.dueInHours);
    if (due !== undefined) step.dueInHours = due;
    const remind = toInt(s.remindAfterHours);
    const escalate = toInt(s.escalateAfterHours);
    if (remind !== undefined || escalate !== undefined || s.escalateTo) {
      step.escalation = {
        ...(remind !== undefined ? { remindAfterHours: remind } : {}),
        ...(escalate !== undefined ? { escalateAfterHours: escalate } : {}),
        ...(s.escalateTo ? { escalateTo: ownerToSpec(s.escalateTo) } : {}),
      };
    }
    return step;
  });
  return {
    steps,
    exceptionOwner: ownerToSpec(state.exceptionOwner),
    separationOfDuties: state.separationOfDuties,
  };
}

// -- validation ---------------------------------------------------------------------------------------------

/** A problem the builder can show next to a field. `code` is a message key under approvals.templates.problems. */
export interface Problem {
  /** Step index, or -1 for template-level problems. */
  step: number;
  field: string;
  code:
    | 'stepName'
    | 'approversRequired'
    | 'approverMissing'
    | 'quorumRange'
    | 'quorumExceeds'
    | 'hours'
    | 'conditionField'
    | 'conditionValue'
    | 'escalationNeedsTarget'
    | 'escalationNeedsTime'
    | 'remindAfterEscalate'
    | 'exceptionOwner'
    | 'escalateToMissing'
    | 'duplicateKey';
}

const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const ownerMissing = (o: EditorOwner): boolean =>
  o.type === 'person' ? !o.membershipId : !o.roleKey.trim();

export function validateEditor(state: EditorState): Problem[] {
  const out: Problem[] = [];
  const keys = new Set<string>();
  state.steps.forEach((s, i) => {
    const add = (field: string, code: Problem['code']) => out.push({ step: i, field, code });
    if (!s.name.trim()) add('name', 'stepName');
    if (keys.has(s.key)) add('name', 'duplicateKey');
    keys.add(s.key);
    if (s.approvers.length === 0) add('approvers', 'approversRequired');
    s.approvers.forEach((a, j) => {
      const missing =
        (a.type === 'person' && !a.membershipId) ||
        (a.type === 'role' && !a.roleKey.trim()) ||
        (a.type === 'reporting_line' &&
          !((toInt(a.level) ?? 0) >= 1 && (toInt(a.level) ?? 0) <= 10)) ||
        (a.type === 'request_list' && !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(a.field.trim()));
      if (missing) add(`approver-${j}`, 'approverMissing');
    });
    if (s.mode === 'quorum') {
      const n = toInt(s.required);
      if (n === undefined || n < 1 || n > 50) add('required', 'quorumRange');
      else if (s.approvers.every((a) => a.type === 'person') && n > s.approvers.length)
        add('required', 'quorumExceeds');
    }
    for (const [field, text] of [
      ['dueInHours', s.dueInHours],
      ['remindAfterHours', s.remindAfterHours],
      ['escalateAfterHours', s.escalateAfterHours],
    ] as const) {
      if (text.trim() === '') continue;
      const n = toInt(text);
      if (n === undefined || n < 1 || n > 8760) add(field, 'hours');
    }
    if (s.condition.kind === 'leaf') {
      if (!FIELD_PATH.test(s.condition.field.trim())) add('conditionField', 'conditionField');
      if (s.condition.op !== 'exists' && s.condition.value.trim() === '')
        add('conditionValue', 'conditionValue');
    }
    const remind = toInt(s.remindAfterHours);
    const escalate = toInt(s.escalateAfterHours);
    if (escalate !== undefined && !s.escalateTo) add('escalateTo', 'escalationNeedsTarget');
    if (s.escalateTo && escalate === undefined) add('escalateAfterHours', 'escalationNeedsTime');
    if (s.escalateTo && ownerMissing(s.escalateTo)) add('escalateTo', 'escalateToMissing');
    if (remind !== undefined && escalate !== undefined && remind > escalate)
      add('remindAfterHours', 'remindAfterEscalate');
  });
  if (ownerMissing(state.exceptionOwner))
    out.push({ step: -1, field: 'exceptionOwner', code: 'exceptionOwner' });
  return out;
}

/** True when two definitions are the same to the engine (used to avoid publishing an identical version). */
export function sameDefinition(a: TemplateDefinition, b: TemplateDefinition): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, x]) => [k, canonical(x)]),
    );
  return v;
}

/** Spec ("sequential / parallel") view of a step: a step with several approvers is the parallel part. */
export function isParallel(step: { approvers: readonly unknown[] }): boolean {
  return step.approvers.length > 1;
}
