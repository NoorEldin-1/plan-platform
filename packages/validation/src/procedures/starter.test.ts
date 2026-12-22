import { describe, expect, it } from 'vitest';
import { BUILTIN_PROCEDURES } from './builtins.js';
import { validateForPublish } from './definition.js';
import { buildStarterPlan, scheduleStages, starterSprints } from './starter.js';

const def = BUILTIN_PROCEDURES.T1.definition;
const input = {
  locale: 'en' as const,
  startDate: '2026-12-22',
  targetDate: '2027-01-27',
  brief: 'An AI powered solution for clinics',
  stages: def.stages.map((s) => ({ code: s.code, phaseId: s.phaseKey, weight: s.weight })),
  phases: def.phases.map((p) => ({ id: p.key, name: p.name, nameAr: p.nameAr })),
};

describe('starter plan', () => {
  it('gives every built-in stage tasks inside the project dates', () => {
    const plan = buildStarterPlan(input);
    expect(new Set(plan.tasks.map((t) => t.stageCode))).toEqual(
      new Set(def.stages.map((s) => s.code)),
    );
    for (const t of plan.tasks) {
      expect(t.startDate >= input.startDate && t.dueDate <= input.targetDate).toBe(true);
      expect(t.startDate <= t.dueDate).toBe(true);
    }
    expect(plan.milestones).toHaveLength(def.phases.length);
    expect(plan.tasks.filter((t) => t.stageCode === 'S1').map((t) => t.title)).toContainEqual(
      expect.stringContaining('statement of issue'),
    );
  });
  it('picks risks from the brief, without matching "ai" inside other words', () => {
    const titles = (brief: string) =>
      buildStarterPlan({ ...input, brief }).risks.map((r) => r.title);
    expect(titles('An AI tool for clinics')).toEqual(
      expect.arrayContaining(['AI answers are wrong or costly', 'Health data is exposed']),
    );
    expect(titles('Email campaign')).not.toContain('AI answers are wrong or costly');
  });
  it('survives a one-day project', () => {
    const plan = buildStarterPlan({ ...input, targetDate: input.startDate });
    expect(plan.tasks.every((t) => t.dueDate === input.startDate)).toBe(true);
    expect(plan.sprints).toEqual([
      { name: 'Sprint 1', startDate: input.startDate, endDate: input.startDate },
    ]);
  });
  it('makes sprints that touch but never overlap, at most twelve', () => {
    const s = starterSprints('2026-01-01', '2027-12-31', 'en');
    expect(s.length).toBeLessThanOrEqual(12);
    expect(s.at(-1)!.endDate).toBe('2027-12-31');
    for (let i = 1; i < s.length; i++) expect(s[i]!.startDate > s[i - 1]!.endDate).toBe(true);
  });
  it('schedules stages in order', () => {
    const s = scheduleStages(input.stages, input.startDate, input.targetDate);
    expect(s[0]!.startDate).toBe(input.startDate);
    expect(s.at(-1)!.endDate).toBe(input.targetDate);
  });
  it('keeps every built-in definition publishable', () => {
    for (const b of Object.values(BUILTIN_PROCEDURES)) {
      expect(validateForPublish(b.definition)).toEqual({ ok: true });
    }
  });
});
