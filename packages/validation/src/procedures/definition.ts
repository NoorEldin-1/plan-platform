import { z } from 'zod';

// ---------------------------------------------------------------------------
// Delivery procedure definition (spec §3). A procedure template version stores one of these as JSON; projects
// are instantiated from it and keep reading their locked version forever.
// ---------------------------------------------------------------------------

export const ROLE_KEYS = [
  'project_owner',
  'tech_lead',
  'qa',
  'marketing',
  'management',
  /** Owns the pre-launch checklist (C1). */
  'checklist',
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const STAGE_STATUSES = [
  'locked',
  'open',
  'in_progress',
  'awaiting_signoff',
  'done',
  'merged',
] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

export const GATE_STATUSES = ['locked', 'pending', 'approved', 'rejected'] as const;
export type GateStatus = (typeof GATE_STATUSES)[number];

export const PROFILE_SECTIONS = ['structure', 'logic', 'environments', 'marketing'] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export const PROCEDURE_CODES = ['MASTER', 'T1', 'T2', 'T3', 'T4'] as const;
export type BuiltinProcedureCode = (typeof PROCEDURE_CODES)[number];

/** Stages and gates that can never be merged or removed (PDF p.14). */
export const REQUIRED_STAGE_CODES = ['S1', 'S2', 'S8', 'S11'] as const;
export const REQUIRED_GATE_CODES = ['G1', 'G2', 'G3'] as const;

const code = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
const key = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{0,63}$/);
const text = z.string().trim().min(1).max(500);

export const roleKey = z.enum(ROLE_KEYS);

export const procedureCriterion = z.object({ key, text, textAr: text });
export type ProcedureCriterion = z.infer<typeof procedureCriterion>;

export const procedureOutput = z.object({
  key,
  name: text,
  nameAr: text,
  required: z.boolean(),
});
export type ProcedureOutput = z.infer<typeof procedureOutput>;

export const procedurePhase = z.object({
  key,
  name: text,
  nameAr: text,
  position: z.number().int().min(0).max(100),
});
export type ProcedurePhase = z.infer<typeof procedurePhase>;

export const procedureStage = z.object({
  code,
  phaseKey: key,
  name: text,
  nameAr: text,
  weight: z.number().int().min(0).max(100),
  ownerRole: roleKey,
  required: z.boolean(),
  mergeableInto: z.string().trim().max(32).optional(),
  /** Set by tailoring: the stage is merged into this code (its weight already moved to S7). */
  mergedInto: z.string().trim().max(32).optional(),
  criteria: z.array(procedureCriterion).max(50),
  outputs: z.array(procedureOutput).max(50),
  profileSections: z.array(z.enum(PROFILE_SECTIONS)).max(4).optional(),
});
export type ProcedureStage = z.infer<typeof procedureStage>;

export const procedureGate = z.object({
  code,
  afterPhaseKey: key,
  name: text,
  nameAr: text,
  approverRole: roleKey,
  mode: z.enum(['any', 'all']),
  blocks: z.object({ stagesUntilApproved: z.array(code).max(30) }),
});
export type ProcedureGate = z.infer<typeof procedureGate>;

export const procedureRule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stageRequiresStage'), stage: code, requires: code }),
  z.object({ kind: z.literal('portalRequiresStage'), requires: code }),
]);
export type ProcedureRule = z.infer<typeof procedureRule>;

export const procedureExtra = z.object({
  stage: code,
  criteria: z.array(procedureCriterion).max(20).default([]),
  outputs: z.array(procedureOutput).max(20).default([]),
});
export type ProcedureExtra = z.infer<typeof procedureExtra>;

export const procedureSignal = z.object({
  term: z.string().trim().min(2).max(40),
  weight: z.number().min(0.5).max(5),
});
export type ProcedureSignal = z.infer<typeof procedureSignal>;

export const procedureDefinition = z.object({
  phases: z.array(procedurePhase).min(1).max(10),
  stages: z.array(procedureStage).min(1).max(40),
  gates: z.array(procedureGate).max(10),
  rules: z.array(procedureRule).max(20),
  extras: z.array(procedureExtra).max(20),
  tracks: z.array(key).max(10),
  signals: z.array(procedureSignal).max(60),
});
export type ProcedureDefinition = z.infer<typeof procedureDefinition>;

/** Publish-time checks that go beyond the shape: weights, required stages and gates, references. */
export function validateForPublish(
  d: ProcedureDefinition,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const parsed = procedureDefinition.safeParse(d);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join('.') || 'definition'}: ${issue.message}`);
    }
    return { ok: false, errors };
  }
  const stageCodes = new Set<string>();
  for (const s of d.stages) {
    if (stageCodes.has(s.code)) errors.push(`duplicate stage ${s.code}`);
    stageCodes.add(s.code);
  }
  const phaseKeys = new Set(d.phases.map((p) => p.key));
  const total = d.stages.reduce((sum, s) => sum + s.weight, 0);
  if (total !== 100) errors.push(`weights must sum to 100 (got ${total})`);
  for (const c of REQUIRED_STAGE_CODES) {
    const s = d.stages.find((x) => x.code === c);
    if (!s) errors.push(`required stage ${c} missing`);
    else if (!s.required) errors.push(`stage ${c} must be required`);
    else if (s.mergedInto) errors.push(`required stage ${c} cannot be merged`);
  }
  for (const c of REQUIRED_GATE_CODES) {
    if (!d.gates.some((g) => g.code === c)) errors.push(`required gate ${c} missing`);
  }
  for (const s of d.stages) {
    if (!phaseKeys.has(s.phaseKey))
      errors.push(`stage ${s.code} references unknown phase ${s.phaseKey}`);
  }
  for (const g of d.gates) {
    if (!phaseKeys.has(g.afterPhaseKey)) {
      errors.push(`gate ${g.code} references unknown phase ${g.afterPhaseKey}`);
    }
    for (const b of g.blocks.stagesUntilApproved) {
      if (!stageCodes.has(b)) errors.push(`gate ${g.code} blocks unknown stage ${b}`);
    }
  }
  for (const r of d.rules) {
    const refs = r.kind === 'stageRequiresStage' ? [r.stage, r.requires] : [r.requires];
    for (const ref of refs) {
      if (!stageCodes.has(ref)) errors.push(`rule ${r.kind} references unknown stage ${ref}`);
    }
  }
  for (const e of d.extras) {
    if (!stageCodes.has(e.stage)) errors.push(`extra references unknown stage ${e.stage}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
