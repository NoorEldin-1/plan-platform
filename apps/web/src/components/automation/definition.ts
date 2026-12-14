/**
 * The builder's model of a workflow definition (task 4.2) and its mapping to and from the API's definition JSON
 * (`trigger` + `conditions` + `actions`, task 4.1) and to the React Flow graph. Pure: no React, no Next.
 *
 * A draft may be incomplete; the API validates it fully on `validate` and `publish`. Reading is tolerant (unknown
 * shapes become empty defaults) so a hand-edited or partial draft always opens in the builder.
 */

export const TRIGGER_TYPES = ['event', 'schedule', 'at', 'webhook'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const CONDITION_OPS = ['eq', 'neq', 'in', 'exists'] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export type TriggerDraft =
  | { type: 'event'; event: string }
  | { type: 'schedule'; cron: string }
  | { type: 'at'; at: string }
  | { type: 'webhook'; hookId: string };

export interface ConditionDraft {
  id: string;
  path: string;
  op: ConditionOp;
  /** As typed: one value for eq/neq, a comma-separated list for `in`, ignored for `exists`. */
  value: string;
}

export interface ActionDraft {
  id: string;
  key: string;
  input: Record<string, unknown>;
}

export interface BuilderState {
  trigger: TriggerDraft;
  conditions: ConditionDraft[];
  actions: ActionDraft[];
}

export type StepKind = 'trigger' | 'condition' | 'action';
export const TRIGGER_ID = 'trigger';

let seq = 0;
/** Client-side step id (never sent to the API). */
export const newStepId = (prefix: 'c' | 'a'): string => `${prefix}${++seq}`;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function emptyTrigger(type: TriggerType): TriggerDraft {
  switch (type) {
    case 'event':
      return { type, event: '' };
    case 'schedule':
      return { type, cron: '' };
    case 'at':
      return { type, at: '' };
    case 'webhook':
      return { type, hookId: '' };
  }
}

function readTrigger(raw: unknown): TriggerDraft {
  if (!isRecord(raw)) return emptyTrigger('event');
  switch (raw.type) {
    case 'schedule':
      return { type: 'schedule', cron: str(raw.cron) };
    case 'at':
      return { type: 'at', at: str(raw.at) };
    case 'webhook':
      return { type: 'webhook', hookId: str(raw.hookId) };
    default:
      return { type: 'event', event: str(raw.event) };
  }
}

/** A scalar condition value as the author typed it ("true" / "3" / "submitted"). */
export function scalarToText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/** Typed text back to a scalar: booleans and plain numbers are read as such, everything else stays text. */
export function textToScalar(text: string): string | number | boolean {
  const s = text.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s) && s.length <= 15) return Number(s);
  return s;
}

function readCondition(raw: unknown): ConditionDraft {
  const c = isRecord(raw) ? raw : {};
  const op = (CONDITION_OPS as readonly string[]).includes(str(c.op))
    ? (c.op as ConditionOp)
    : 'eq';
  const value = Array.isArray(c.value)
    ? c.value.map(scalarToText).join(', ')
    : scalarToText(c.value);
  return { id: newStepId('c'), path: str(c.path), op, value };
}

function readAction(raw: unknown): ActionDraft {
  const a = isRecord(raw) ? raw : {};
  return { id: newStepId('a'), key: str(a.key), input: isRecord(a.input) ? { ...a.input } : {} };
}

/** API definition JSON (possibly partial) -> builder state. */
export function fromDefinition(raw: unknown): BuilderState {
  const d = isRecord(raw) ? raw : {};
  return {
    trigger: readTrigger(d.trigger),
    conditions: Array.isArray(d.conditions) ? d.conditions.map(readCondition) : [],
    actions: Array.isArray(d.actions) ? d.actions.map(readAction) : [],
  };
}

function writeCondition(c: ConditionDraft): Record<string, unknown> {
  const base = { path: c.path.trim(), op: c.op };
  if (c.op === 'exists') return base;
  if (c.op === 'in')
    return {
      ...base,
      value: c.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map(textToScalar),
    };
  return { ...base, value: textToScalar(c.value) };
}

/** Builder state -> the API's definition JSON (the draft the API stores, validates and publishes). */
export function toDefinition(s: BuilderState): Record<string, unknown> {
  return {
    trigger: { ...s.trigger },
    conditions: s.conditions.map(writeCondition),
    actions: s.actions.map((a) => ({ key: a.key, input: a.input })),
  };
}

// ---- editing (immutable updates) --------------------------------------------------------------------------------

export function addCondition(s: BuilderState): { state: BuilderState; id: string } {
  const c: ConditionDraft = { id: newStepId('c'), path: '', op: 'eq', value: '' };
  return { state: { ...s, conditions: [...s.conditions, c] }, id: c.id };
}

export function addAction(s: BuilderState, key: string): { state: BuilderState; id: string } {
  const a: ActionDraft = { id: newStepId('a'), key, input: {} };
  return { state: { ...s, actions: [...s.actions, a] }, id: a.id };
}

export function removeStep(s: BuilderState, id: string): BuilderState {
  return {
    ...s,
    conditions: s.conditions.filter((c) => c.id !== id),
    actions: s.actions.filter((a) => a.id !== id),
  };
}

function move<T extends { id: string }>(list: T[], id: string, delta: number): T[] {
  const i = list.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** Moves a condition or action one place up (-1) or down (+1) within its own group. */
export function moveStep(s: BuilderState, id: string, delta: -1 | 1): BuilderState {
  return { ...s, conditions: move(s.conditions, id, delta), actions: move(s.actions, id, delta) };
}

/** True when the step can move that way (for disabling the buttons). */
export function canMove(s: BuilderState, id: string, delta: -1 | 1): boolean {
  for (const list of [s.conditions, s.actions] as { id: string }[][]) {
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) return i + delta >= 0 && i + delta < list.length;
  }
  return false;
}

/** Reorders a group to match the given ids (used after dragging nodes on the canvas). */
export function reorder(
  s: BuilderState,
  kind: 'condition' | 'action',
  ids: string[],
): BuilderState {
  const pick = <T extends { id: string }>(list: T[]): T[] => {
    const byId = new Map(list.map((x) => [x.id, x]));
    const ordered = ids.map((id) => byId.get(id)).filter((x): x is T => !!x);
    return ordered.length === list.length ? ordered : list;
  };
  return kind === 'condition'
    ? { ...s, conditions: pick(s.conditions) }
    : { ...s, actions: pick(s.actions) };
}

export function updateCondition(
  s: BuilderState,
  id: string,
  patch: Partial<Omit<ConditionDraft, 'id'>>,
): BuilderState {
  return { ...s, conditions: s.conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

export function updateAction(
  s: BuilderState,
  id: string,
  patch: Partial<Omit<ActionDraft, 'id'>>,
): BuilderState {
  return { ...s, actions: s.actions.map((a) => (a.id === id ? { ...a, ...patch } : a)) };
}

// ---- steps and the canvas graph ---------------------------------------------------------------------------------

export type StepRef = {
  id: string;
  kind: StepKind;
  /** Position within its own group (0-based). */
  index: number;
};

/** Every step in execution order: trigger, then the conditions (all must hold), then the actions. */
export function stepsOf(s: BuilderState): StepRef[] {
  return [
    { id: TRIGGER_ID, kind: 'trigger', index: 0 },
    ...s.conditions.map((c, index) => ({ id: c.id, kind: 'condition' as const, index })),
    ...s.actions.map((a, index) => ({ id: a.id, kind: 'action' as const, index })),
  ];
}

export const NODE_GAP_Y = 110;

export interface GraphNode {
  id: string;
  type: 'step';
  position: { x: number; y: number };
  data: StepRef;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
}

/** The React Flow graph of a definition: one column, trigger -> conditions -> actions, each linked to the next. */
export function toGraph(s: BuilderState): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const steps = stepsOf(s);
  const nodes = steps.map((step, i) => ({
    id: step.id,
    type: 'step' as const,
    position: { x: 0, y: i * NODE_GAP_Y },
    data: step,
  }));
  const edges = steps.slice(1).map((step, i) => ({
    id: `${steps[i]!.id}->${step.id}`,
    source: steps[i]!.id,
    target: step.id,
  }));
  return { nodes, edges };
}

/**
 * After a node was dragged on the canvas: the new order of its group, read from the vertical positions of that
 * group's nodes (a node can only move within its own group; the trigger always stays first).
 */
export function orderFromPositions(
  s: BuilderState,
  movedId: string,
  positions: Record<string, number>,
): BuilderState {
  const kind = s.conditions.some((c) => c.id === movedId)
    ? 'condition'
    : s.actions.some((a) => a.id === movedId)
      ? 'action'
      : null;
  if (!kind) return s;
  const list = kind === 'condition' ? s.conditions : s.actions;
  const ids = [...list]
    .map((x, i) => ({ id: x.id, y: positions[x.id] ?? i }))
    .sort((a, b) => a.y - b.y)
    .map((x) => x.id);
  return reorder(s, kind, ids);
}

/**
 * Maps a validation issue path from the API (`actions.1.input.title`, `trigger.cron`, `conditions.0.value`) to the
 * builder step it belongs to, so the builder can point at it.
 */
export function stepOfIssue(s: BuilderState, path: string): string | null {
  const [head, index] = path.split('.');
  if (head === 'trigger') return TRIGGER_ID;
  const i = Number(index);
  if (head === 'conditions' && Number.isInteger(i)) return s.conditions[i]?.id ?? null;
  if (head === 'actions' && Number.isInteger(i)) return s.actions[i]?.id ?? null;
  return null;
}
