import { describe, expect, it } from 'vitest';
import { BUILTIN_PROCEDURES } from './builtins.js';
import { validateForPublish } from './definition.js';
import { applyTailoring, canOpen, missingForDone, portalVisible } from './rules.js';

const T1 = BUILTIN_PROCEDURES.T1.definition;

describe('missingForDone', () => {
  it('lists unchecked criteria and unlinked required outputs', () => {
    expect(
      missingForDone({
        criteria: [
          { key: 'a', checked: true },
          { key: 'b', checked: false },
        ],
        outputs: [
          { key: 'x', required: true, linked: false },
          { key: 'y', required: false, linked: false },
          { key: 'z', required: true, linked: true },
        ],
      }),
    ).toEqual(['criterion:b', 'output:x']);
  });
  it('is empty when ready', () => {
    expect(missingForDone({ criteria: [], outputs: [] })).toEqual([]);
  });
});

describe('canOpen', () => {
  it('honours gate blocks', () => {
    expect(canOpen('S3', { definition: T1, statuses: { G1: 'pending' } })).toEqual({
      ok: false,
      blockedBy: 'G1',
    });
    expect(canOpen('S3', { definition: T1, statuses: { G1: 'approved' } })).toEqual({ ok: true });
    expect(canOpen('S7', { definition: T1, statuses: { G1: 'approved', G2: 'locked' } })).toEqual({
      ok: false,
      blockedBy: 'G2',
    });
  });
  it('honours stageRequiresStage (S10 needs S8 done)', () => {
    const statuses = { G1: 'approved', G2: 'approved', S8: 'in_progress' } as const;
    expect(canOpen('S10', { definition: T1, statuses })).toEqual({ ok: false, blockedBy: 'S8' });
    expect(canOpen('S10', { definition: T1, statuses: { ...statuses, S8: 'done' } })).toEqual({
      ok: true,
    });
  });
  it('hides the portal until S8 is done', () => {
    expect(portalVisible({ definition: T1, statuses: {} })).toBe(false);
    expect(portalVisible({ definition: T1, statuses: { S8: 'done' } })).toBe(true);
  });
});

describe('applyTailoring', () => {
  it('merges S4 into S3 and moves the weight to S7', () => {
    const d = applyTailoring(T1, [{ kind: 'merge', from: 'S4', to: 'S3' }]);
    const s4 = d.stages.find((s) => s.code === 'S4')!;
    expect(s4.weight).toBe(0);
    expect(s4.mergedInto).toBe('S3');
    expect(d.stages.find((s) => s.code === 'S7')!.weight).toBe(33);
    expect(validateForPublish(d)).toEqual({ ok: true });
    expect(T1.stages.find((s) => s.code === 'S4')!.weight).toBe(7);
  });
  it('turns S10 into an internal demo', () => {
    const d = applyTailoring(T1, [{ kind: 'merge', from: 'S10', to: 'internal_demo' }]);
    expect(d.stages.find((s) => s.code === 'S7')!.weight).toBe(36);
  });
  it.each(['S1', 'S2', 'S8', 'S11', 'G1', 'G2', 'G3'])('refuses to merge required %s', (code) => {
    expect(() => applyTailoring(T1, [{ kind: 'merge', from: code, to: 'S3' }])).toThrow(
      `STAGE_REQUIRED:${code}`,
    );
  });
  it('refuses merges the PDF does not allow', () => {
    expect(() => applyTailoring(T1, [{ kind: 'merge', from: 'S5', to: 'S3' }])).toThrow(
      'MERGE_NOT_ALLOWED',
    );
  });
  it('adds hybrid tracks and extras from a second template', () => {
    const T3 = BUILTIN_PROCEDURES.T3.definition;
    const d = applyTailoring(T1, [
      { kind: 'add_hybrid_track', fromCode: 'T3', tracks: T3.tracks, extras: T3.extras },
    ]);
    expect(d.tracks).toEqual(['agent', 'backend', 'web', 'mobile']);
    expect(d.extras.some((e) => e.outputs.some((o) => o.key === 'store_listing'))).toBe(true);
  });
});
