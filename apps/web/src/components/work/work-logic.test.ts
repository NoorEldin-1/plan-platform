import { describe, expect, it } from 'vitest';
import { countByStage, inStage, parseStage, stageForNewTask } from './work-logic';

describe('work stages', () => {
  it('drops malformed stage values', () => {
    expect(parseStage('S1')).toBe('S1');
    expect(parseStage('none')).toBe('none');
    expect(parseStage('../x')).toBeUndefined();
    expect(parseStage(null)).toBeUndefined();
  });
  it('filters by stage, and by "no stage"', () => {
    expect(inStage({ stageCode: 'S1' }, undefined)).toBe(true);
    expect(inStage({ stageCode: 'S1' }, 'S1')).toBe(true);
    expect(inStage({ stageCode: 'S2' }, 'S1')).toBe(false);
    expect(inStage({ stageCode: null }, 'none')).toBe(true);
    expect(inStage({ stageCode: 'S1' }, 'none')).toBe(false);
  });
  it('counts done and total without cancelled tasks', () => {
    expect(
      countByStage([
        { stageCode: 'S1', status: 'completed' },
        { stageCode: 'S1', status: 'todo' },
        { stageCode: 'S1', status: 'cancelled' },
        { stageCode: null, status: 'todo' },
      ]),
    ).toEqual({ S1: { done: 1, total: 2 }, none: { done: 0, total: 1 } });
  });
  it('puts a new task in the open stage only', () => {
    expect(stageForNewTask('S3')).toBe('S3');
    expect(stageForNewTask('none')).toBeNull();
    expect(stageForNewTask(null)).toBeNull();
  });
});
