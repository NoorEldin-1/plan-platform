/** The `stage` value that means "tasks that belong to no stage". */
export const NO_STAGE = 'none';
const STAGE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

export function parseStage(value: string | null | undefined): string | undefined {
  return value && STAGE.test(value) ? value : undefined;
}

/** A task created while a stage is open joins it; "all" and "no stage" leave the field empty. */
export const stageForNewTask = (stage: string | null | undefined): string | null =>
  stage && stage !== NO_STAGE ? stage : null;

export const inStage = (task: { stageCode?: string | null }, stage: string | undefined): boolean =>
  !stage || (stage === NO_STAGE ? !task.stageCode : task.stageCode === stage);

export interface StageCount {
  done: number;
  total: number;
}

/** Done and total tasks per stage code (`none` for tasks without one). Cancelled tasks do not count. */
export function countByStage(
  tasks: readonly { stageCode?: string | null; status: string }[],
): Record<string, StageCount> {
  const out: Record<string, StageCount> = {};
  for (const t of tasks) {
    if (t.status === 'cancelled') continue;
    const c = (out[t.stageCode || NO_STAGE] ??= { done: 0, total: 0 });
    c.total += 1;
    if (t.status === 'completed') c.done += 1;
  }
  return out;
}
