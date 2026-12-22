import { describe, expect, it } from 'vitest';
import { BUILTIN_PROCEDURES, PROCEDURE_WEIGHTS, withExtras } from './builtins.js';
import { procedureDefinition, validateForPublish } from './definition.js';

const CODES = ['MASTER', 'T1', 'T2', 'T3', 'T4'] as const;
// PDF p.13, copied independently of builtins.ts. Version 2 adds C1 and M1 with 2 points each, taken from S7.
const TABLE: Record<string, number[]> = {
  S1: [5, 5, 6, 5, 5],
  S2: [5, 5, 6, 5, 5],
  S3: [8, 8, 10, 8, 10],
  S4: [7, 7, 5, 6, 10],
  S5: [5, 8, 4, 5, 7],
  S6: [5, 4, 4, 4, 4],
  S7: [31, 26, 31, 30, 26],
  S8: [10, 10, 12, 12, 10],
  S9: [5, 4, 4, 5, 5],
  C1: [2, 2, 2, 2, 2],
  S10: [7, 10, 6, 6, 6],
  M1: [2, 2, 2, 2, 2],
  S11: [5, 6, 5, 7, 5],
  S12: [3, 3, 3, 3, 3],
};

describe('built-in procedures', () => {
  it.each(CODES)('%s parses and is publishable', (code) => {
    const d = BUILTIN_PROCEDURES[code].definition;
    expect(procedureDefinition.safeParse(d).success).toBe(true);
    expect(validateForPublish(d)).toEqual({ ok: true });
    expect(d.stages).toHaveLength(14);
    expect(d.gates.map((g) => g.code)).toEqual(['G1', 'G2', 'G3']);
  });
  it('uses the weights of version 2', () => {
    CODES.forEach((code, col) => {
      for (const [stage, weights] of Object.entries(TABLE)) {
        const s = BUILTIN_PROCEDURES[code].definition.stages.find((x) => x.code === stage);
        expect(s?.weight, `${code} ${stage}`).toBe(weights[col]);
      }
    });
    expect(Object.keys(PROCEDURE_WEIGHTS)).toEqual(Object.keys(TABLE));
  });
  it('assigns owners from the roles page', () => {
    const owners = Object.fromEntries(
      BUILTIN_PROCEDURES.MASTER.definition.stages.map((s) => [s.code, s.ownerRole]),
    );
    expect(owners).toMatchObject({
      S1: 'project_owner',
      S2: 'project_owner',
      S6: 'project_owner',
      S10: 'project_owner',
      S3: 'tech_lead',
      S4: 'tech_lead',
      S7: 'tech_lead',
      S9: 'tech_lead',
      S11: 'tech_lead',
      S5: 'qa',
      S8: 'qa',
      S12: 'marketing',
      C1: 'checklist',
    });
    expect(
      BUILTIN_PROCEDURES.MASTER.definition.gates.every((g) => g.approverRole === 'management'),
    ).toBe(true);
  });
  it('folds template extras into stages', () => {
    const s3 = withExtras(BUILTIN_PROCEDURES.T1.definition).stages.find((s) => s.code === 'S3');
    expect(s3?.outputs.map((o) => o.key)).toContain('agent_spec');
  });
});

describe('validateForPublish', () => {
  const master = () => structuredClone(BUILTIN_PROCEDURES.MASTER.definition);
  it('rejects a missing required stage', () => {
    const d = master();
    const s8 = d.stages.find((s) => s.code === 'S8')!;
    d.stages = d.stages.filter((s) => s.code !== 'S8');
    d.stages.find((s) => s.code === 'S7')!.weight += s8.weight;
    d.rules = [];
    const r = validateForPublish(d);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors).toContain('required stage S8 missing');
  });
  it('rejects weights that do not sum to 100', () => {
    const d = master();
    d.stages[0]!.weight -= 1;
    const r = validateForPublish(d);
    expect(!r.ok && r.errors).toContain('weights must sum to 100 (got 99)');
  });
  it('rejects an unknown owner role', () => {
    const d = master() as unknown as { stages: { ownerRole: string }[] };
    d.stages[0]!.ownerRole = 'ceo';
    expect(procedureDefinition.safeParse(d).success).toBe(false);
  });
  it('rejects a gate blocking an unknown stage', () => {
    const d = master();
    d.gates[0]!.blocks.stagesUntilApproved.push('S99');
    const r = validateForPublish(d);
    expect(!r.ok && r.errors).toContain('gate G1 blocks unknown stage S99');
  });
});
