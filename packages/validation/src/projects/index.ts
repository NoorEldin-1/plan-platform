import { z } from 'zod';
import { listQuery, uuid } from '../org/index.js';
import { createProjectProcedure } from '../procedures/api.js';

// ---------------------------------------------------------------------------
// Lifecycle (task 2.1). Pure rules shared by the API and the dev-tools mock.
// ---------------------------------------------------------------------------

export const PROJECT_STATUSES = ['draft', 'active', 'on_hold', 'delivered', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/**
 * Draft -> Active -> (On Hold <-> Active) -> Delivered -> Archived, plus archiving from any non-delivered state
 * and restoring an archived project to Active. A status never "transitions" to itself.
 */
const TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
  draft: ['active', 'archived'],
  active: ['on_hold', 'delivered', 'archived'],
  on_hold: ['active', 'archived'],
  delivered: ['archived'],
  archived: ['active'],
};

export function availableTransitions(from: ProjectStatus): readonly ProjectStatus[] {
  return TRANSITIONS[from];
}

export function canTransition(from: ProjectStatus, to: ProjectStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Archived projects are read-only: nothing inside them may change until they are restored. */
export function isReadOnlyStatus(status: ProjectStatus): boolean {
  return status === 'archived';
}

export type ProjectTransitionPermission = 'project.archive' | 'project.deliver' | 'project.update';

/** The permission (held on the project) that authorizes a transition. */
export function permissionForTransition(
  from: ProjectStatus,
  to: ProjectStatus,
): ProjectTransitionPermission {
  if (to === 'archived' || from === 'archived') return 'project.archive';
  if (to === 'delivered') return 'project.deliver';
  return 'project.update';
}

export interface DeliveryBlocker {
  code: 'REQUIRED_DELIVERABLES_OUTSTANDING' | 'PROCEDURE_GATES_PENDING' | 'REQUIRED_STAGES_OPEN';
  count: number;
  /** The gates or stages in the way (G3, S11), for a project that follows a procedure. */
  codes?: string[];
}

/**
 * What stops a project from being marked Delivered: required deliverables that are not done and, for a project that
 * follows a procedure, gates that are not approved and required stages that are not finished.
 */
export function deliveryBlockers(input: {
  requiredPending: number;
  optionalPending: number;
  pendingGates?: readonly string[];
  openRequiredStages?: readonly string[];
}): DeliveryBlocker[] {
  const { requiredPending, pendingGates = [], openRequiredStages = [] } = input;
  const out: DeliveryBlocker[] = [];
  if (requiredPending > 0)
    out.push({ code: 'REQUIRED_DELIVERABLES_OUTSTANDING', count: requiredPending });
  if (pendingGates.length)
    out.push({
      code: 'PROCEDURE_GATES_PENDING',
      count: pendingGates.length,
      codes: [...pendingGates],
    });
  if (openRequiredStages.length)
    out.push({
      code: 'REQUIRED_STAGES_OPEN',
      count: openRequiredStages.length,
      codes: [...openRequiredStages],
    });
  return out;
}

// ---------------------------------------------------------------------------
// Field building blocks
// ---------------------------------------------------------------------------

export const PROJECT_VISIBILITIES = ['members', 'org', 'portal'] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

export const PROJECT_MEMBER_ROLES = [
  'manager',
  'contributor',
  'reviewer',
  'approver',
  'viewer',
  'client_guest',
] as const;
export type ProjectMemberRole = (typeof PROJECT_MEMBER_ROLES)[number];

const text = (max: number) => z.string().trim().min(1, 'required').max(max);
const optionalText = (max: number) => z.string().trim().max(max);
const dateOnly = z.iso.date();
/** Exact decimal money as a string (never a float): up to 16 integer digits and 2 decimals. */
export const moneyAmount = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,2})?$/, 'expected a non-negative amount with at most 2 decimals');
export const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'expected a 3-letter upper-case currency code');
export const projectCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,5}$/, '2-6 letters or digits, starting with a letter');
const expectedVersion = z.number().int().min(1);

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const templatePhase = z.object({ name: text(120), nameAr: optionalText(120).optional() }).strict();
const templateMilestone = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    offsetDays: z.number().int().min(0).max(3650),
    phaseIndex: z.number().int().min(0).optional(),
  })
  .strict();
const templateDeliverable = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    required: z.boolean().default(true),
  })
  .strict();

export const templateDefinition = z
  .object({
    phases: z.array(templatePhase).max(30).default([]),
    milestones: z.array(templateMilestone).max(60).default([]),
    deliverables: z.array(templateDeliverable).max(100).default([]),
  })
  .strict()
  .superRefine((d, ctx) => {
    d.milestones.forEach((m, i) => {
      if (m.phaseIndex !== undefined && m.phaseIndex >= d.phases.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['milestones', i, 'phaseIndex'],
          message: 'phaseIndex must point at a listed phase',
        });
      }
    });
  });
export type TemplateDefinition = z.output<typeof templateDefinition>;

export const createProjectTemplate = z
  .object({
    name: text(120),
    nameAr: optionalText(120).optional(),
    description: optionalText(500).optional(),
    definition: templateDefinition,
  })
  .strict();
export type CreateProjectTemplateInput = z.infer<typeof createProjectTemplate>;

export interface BuiltinTemplate {
  key: string;
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  definition: TemplateDefinition;
}

const T = (
  key: string,
  name: string,
  nameAr: string,
  description: string,
  descriptionAr: string,
  phases: [string, string][],
  milestones: [string, string, number, number?][],
  deliverables: [string, string, boolean][],
): BuiltinTemplate => ({
  key,
  name,
  nameAr,
  description,
  descriptionAr,
  definition: {
    phases: phases.map(([n, a]) => ({ name: n, nameAr: a })),
    milestones: milestones.map(([n, a, d, p]) => ({
      name: n,
      nameAr: a,
      offsetDays: d,
      ...(p !== undefined ? { phaseIndex: p } : {}),
    })),
    deliverables: deliverables.map(([n, a, r]) => ({ name: n, nameAr: a, required: r })),
  },
});

/** Built-in templates (the blank project needs none). Organizations add their own in `project_templates`. */
export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  T(
    'website',
    'Website build',
    'بناء موقع',
    '5 phases, 3 milestones, handover documents.',
    '5 مراحل و3 معالم ووثائق التسليم.',
    [
      ['Discovery', 'الاستكشاف'],
      ['Design', 'التصميم'],
      ['Development', 'التطوير'],
      ['QA', 'الجودة'],
      ['Launch', 'الإطلاق'],
    ],
    [
      ['Design approved', 'اعتماد التصميم', 30, 1],
      ['Staging ready', 'جاهزية بيئة الاختبار', 75, 3],
      ['Public launch', 'الإطلاق العام', 100, 4],
    ],
    [
      ['Final design package', 'حزمة التصميم النهائية', true],
      ['QA test report', 'تقرير اختبار الجودة', true],
      ['Handover documentation', 'وثائق التسليم', true],
    ],
  ),
  T(
    'campaign',
    'Marketing campaign',
    'حملة تسويقية',
    'Plan, create, launch, measure.',
    'تخطيط وإنتاج وإطلاق وقياس.',
    [
      ['Plan', 'التخطيط'],
      ['Create', 'الإنتاج'],
      ['Launch', 'الإطلاق'],
      ['Measure', 'القياس'],
    ],
    [
      ['Creative approved', 'اعتماد الأفكار', 25, 1],
      ['Go live', 'بدء الحملة', 60, 2],
      ['Report delivered', 'تسليم التقرير', 100, 3],
    ],
    [
      ['Creative brief', 'موجز الأفكار', true],
      ['Campaign report', 'تقرير الحملة', true],
    ],
  ),
  T(
    'mobile',
    'Mobile release',
    'إصدار تطبيق جوال',
    'Sprints, beta and store release.',
    'سبرنتات ونسخة تجريبية ونشر على المتاجر.',
    [
      ['Scoping', 'تحديد النطاق'],
      ['Build', 'البناء'],
      ['Beta', 'التجريبي'],
      ['Store release', 'النشر'],
    ],
    [
      ['Beta build', 'نسخة تجريبية', 60, 2],
      ['Store submission', 'الإرسال للمتاجر', 90, 3],
    ],
    [['Beta test summary', 'ملخص الاختبار التجريبي', true]],
  ),
];

export interface ExpandedPlan {
  phases: { name: string; nameAr?: string }[];
  milestones: { name: string; nameAr?: string; dueDate: string; phaseIndex?: number }[];
  deliverables: { name: string; nameAr?: string; required: boolean }[];
}

const DAY_MS = 86_400_000;
const addDays = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Turns a template into concrete phases/milestones/deliverables for a project (dates clamped to the target date). */
export function expandTemplate(
  definition: Pick<TemplateDefinition, 'phases' | 'milestones' | 'deliverables'>,
  startDate: string,
  targetDate: string,
): ExpandedPlan {
  return {
    phases: definition.phases.map((p) => ({
      name: p.name,
      ...(p.nameAr ? { nameAr: p.nameAr } : {}),
    })),
    milestones: definition.milestones.map((m) => {
      const due = addDays(startDate, m.offsetDays);
      return {
        name: m.name,
        ...(m.nameAr ? { nameAr: m.nameAr } : {}),
        dueDate: due > targetDate ? targetDate : due,
        ...(m.phaseIndex !== undefined ? { phaseIndex: m.phaseIndex } : {}),
      };
    }),
    deliverables: definition.deliverables.map((d) => ({
      name: d.name,
      ...(d.nameAr ? { nameAr: d.nameAr } : {}),
      required: d.required,
    })),
  };
}

// ---------------------------------------------------------------------------
// Project bodies
// ---------------------------------------------------------------------------

const memberEntry = z.object({ membershipId: uuid, role: z.enum(PROJECT_MEMBER_ROLES) }).strict();
const planPhase = z.object({ name: text(120), nameAr: optionalText(120).optional() }).strict();
const planMilestone = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    dueDate: dateOnly,
    phaseIndex: z.number().int().min(0).optional(),
  })
  .strict();
const planDeliverable = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    required: z.boolean().default(true),
  })
  .strict();

export const createProject = z
  .object({
    title: text(200),
    titleAr: optionalText(200).optional(),
    code: projectCode,
    ownerMembershipId: uuid,
    workspaceId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    clientReference: optionalText(200).optional(),
    objective: optionalText(2000).optional(),
    scope: optionalText(8000).optional(),
    startDate: dateOnly,
    targetDate: dateOnly,
    visibility: z.enum(PROJECT_VISIBILITIES).default('members'),
    budget: moneyAmount.optional(),
    currency: currencyCode.optional(),
    /** Built-in template key. Its phases/milestones/deliverables apply unless the body lists its own. */
    templateKey: z.string().trim().min(1).max(40).optional(),
    /** Organization template id (same rule as `templateKey`; the two are mutually exclusive). */
    templateId: uuid.optional(),
    members: z.array(memberEntry).max(200).optional(),
    phases: z.array(planPhase).max(30).optional(),
    milestones: z.array(planMilestone).max(60).optional(),
    deliverables: z.array(planDeliverable).max(100).optional(),
    /** Delivery procedure (v1.2): the project follows a procedure template (phases come from the procedure). */
    procedure: createProjectProcedure.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.procedure &&
      (v.templateKey !== undefined || v.templateId !== undefined || v.phases?.length)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['procedure'],
        message: 'a project with a delivery procedure takes its phases from the procedure',
      });
    }
    if (v.targetDate < v.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetDate'],
        message: 'target date must be on or after the start date',
      });
    }
    if ((v.budget === undefined) !== (v.currency === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [v.budget === undefined ? 'budget' : 'currency'],
        message: 'budget and currency must be given together',
      });
    }
    if (v.templateKey !== undefined && v.templateId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['templateId'],
        message: 'use either templateKey or templateId',
      });
    }
    v.milestones?.forEach((m, i) => {
      if (m.dueDate < v.startDate || m.dueDate > v.targetDate) {
        ctx.addIssue({
          code: 'custom',
          path: ['milestones', i, 'dueDate'],
          message: 'a milestone must fall between the start and target dates',
        });
      }
      if (m.phaseIndex !== undefined && m.phaseIndex >= (v.phases?.length ?? 0)) {
        ctx.addIssue({
          code: 'custom',
          path: ['milestones', i, 'phaseIndex'],
          message: 'phaseIndex must point at a listed phase',
        });
      }
    });
    const seen = new Set<string>();
    v.members?.forEach((m, i) => {
      if (seen.has(m.membershipId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['members', i, 'membershipId'],
          message: 'a member can be listed only once',
        });
      }
      seen.add(m.membershipId);
    });
  });
export type CreateProjectInput = z.output<typeof createProject>;

/** `code`, `status` and the owner are deliberately not editable here (see transitions). */
export const updateProject = z
  .object({
    title: text(200).optional(),
    /** The new owner: an active member; joins the team as a manager. */
    ownerMembershipId: uuid.optional(),
    titleAr: optionalText(200).nullable().optional(),
    workspaceId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    clientReference: optionalText(200).nullable().optional(),
    objective: optionalText(2000).nullable().optional(),
    scope: optionalText(8000).nullable().optional(),
    startDate: dateOnly.optional(),
    targetDate: dateOnly.optional(),
    visibility: z.enum(PROJECT_VISIBILITIES).optional(),
    budget: moneyAmount.nullable().optional(),
    currency: currencyCode.nullable().optional(),
    expectedVersion,
  })
  .strict()
  .superRefine((v, ctx) => {
    const { expectedVersion: _v, ...changes } = v;
    if (Object.values(changes).every((x) => x === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'at least one field must change' });
    }
    if (v.startDate && v.targetDate && v.targetDate < v.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetDate'],
        message: 'target date must be on or after the start date',
      });
    }
  });
export type UpdateProjectInput = z.output<typeof updateProject>;

export const transitionProject = z
  .object({
    to: z.enum(PROJECT_STATUSES),
    expectedVersion: expectedVersion.optional(),
    reason: optionalText(500).optional(),
  })
  .strict();
export type TransitionProjectInput = z.output<typeof transitionProject>;

// ---------------------------------------------------------------------------
// Project health: calculated from the schedule, risks and budget; a manual override replaces it until reset and
// always carries a reason (and, on the server, who set it and when).
// ---------------------------------------------------------------------------

export const PROJECT_HEALTH_VALUES = ['on_track', 'at_risk', 'off_track'] as const;
export type ProjectHealthValue = (typeof PROJECT_HEALTH_VALUES)[number];
export const HEALTH_OVERRIDE_REASON_MAX = 500;

export const setProjectHealthOverride = z
  .object({
    value: z.enum(PROJECT_HEALTH_VALUES),
    reason: text(HEALTH_OVERRIDE_REASON_MAX),
    expectedVersion,
  })
  .strict();
export type SetProjectHealthOverrideInput = z.output<typeof setProjectHealthOverride>;

export const resetProjectHealthOverrideQuery = z.object({
  expectedVersion: z.coerce.number().int().min(1),
});
export type ResetProjectHealthOverrideQuery = z.output<typeof resetProjectHealthOverrideQuery>;

export const projectListQuery = listQuery.extend({
  /** Omitted: every project except archived ones. `all` includes archived. */
  status: z.enum([...PROJECT_STATUSES, 'all']).optional(),
  ownerMembershipId: uuid.optional(),
  departmentId: uuid.optional(),
});
export type ProjectListQuery = z.output<typeof projectListQuery>;

export const addProjectMember = memberEntry;
export type AddProjectMemberInput = z.output<typeof addProjectMember>;
export const updateProjectMember = z.object({ role: z.enum(PROJECT_MEMBER_ROLES) }).strict();
export type UpdateProjectMemberInput = z.output<typeof updateProjectMember>;

export const createPhase = z
  .object({ name: text(120), nameAr: optionalText(120).optional() })
  .strict();
export type CreatePhaseInput = z.output<typeof createPhase>;
export const updatePhase = z
  .object({
    name: text(120).optional(),
    nameAr: optionalText(120).nullable().optional(),
    position: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field must change');
export type UpdatePhaseInput = z.output<typeof updatePhase>;

export const createMilestone = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    dueDate: dateOnly,
    phaseId: uuid.nullable().optional(),
  })
  .strict();
export type CreateMilestoneInput = z.output<typeof createMilestone>;
export const updateMilestone = z
  .object({
    name: text(160).optional(),
    nameAr: optionalText(160).nullable().optional(),
    dueDate: dateOnly.optional(),
    phaseId: uuid.nullable().optional(),
    status: z.enum(['open', 'achieved']).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field must change');
export type UpdateMilestoneInput = z.output<typeof updateMilestone>;

export const createDeliverable = z
  .object({
    name: text(160),
    nameAr: optionalText(160).optional(),
    required: z.boolean().default(true),
    dueDate: dateOnly.nullable().optional(),
    milestoneId: uuid.nullable().optional(),
  })
  .strict();
export type CreateDeliverableInput = z.output<typeof createDeliverable>;
export const updateDeliverable = z
  .object({
    name: text(160).optional(),
    nameAr: optionalText(160).nullable().optional(),
    required: z.boolean().optional(),
    dueDate: dateOnly.nullable().optional(),
    milestoneId: uuid.nullable().optional(),
    status: z.enum(['pending', 'done']).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field must change');
export type UpdateDeliverableInput = z.output<typeof updateDeliverable>;
