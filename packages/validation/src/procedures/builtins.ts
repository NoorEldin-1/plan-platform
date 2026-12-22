import type {
  BuiltinProcedureCode,
  ProcedureCriterion,
  ProcedureDefinition,
  ProcedureExtra,
  ProcedureOutput,
  ProcedureSignal,
  ProcedureStage,
  RoleKey,
} from './definition.js';

// ---------------------------------------------------------------------------
// The five built-in procedures from "Adaptive project delivery procedure" (PDF pp.5-7, 9, 12, 13).
// ---------------------------------------------------------------------------

const PHASES: ProcedureDefinition['phases'] = [
  { key: 'understand', name: 'Understand and approve', nameAr: 'الفهم والاعتماد', position: 0 },
  { key: 'docs', name: 'Technical docs', nameAr: 'الوثائق التقنية', position: 1 },
  { key: 'build', name: 'Build and ship', nameAr: 'البناء والتسليم', position: 2 },
  { key: 'golive', name: 'Go live and showcase', nameAr: 'الإطلاق والعرض', position: 3 },
];

interface StageSeed {
  code: string;
  phaseKey: string;
  name: string;
  nameAr: string;
  ownerRole: RoleKey;
  required: boolean;
  mergeableInto?: string;
  output: [string, string, string];
  criterion: [string, string, string];
  profileSections?: ProcedureStage['profileSections'];
}

const STAGES: StageSeed[] = [
  {
    code: 'S1',
    phaseKey: 'understand',
    name: 'Idea and scope',
    nameAr: 'الفكرة والنطاق',
    ownerRole: 'project_owner',
    required: true,
    output: [
      'idea_brief',
      'Idea brief: problem, users, success measures, scope in and out',
      'موجز الفكرة: المشكلة والمستخدمون ومقاييس النجاح والنطاق داخله وخارجه',
    ],
    criterion: [
      'brief_published',
      'The brief is on the docs platform and linked in the project',
      'الموجز منشور على منصة الوثائق ومربوط بالمشروع',
    ],
  },
  {
    code: 'S2',
    phaseKey: 'understand',
    name: 'Solution definition',
    nameAr: 'تعريف الحل',
    ownerRole: 'project_owner',
    required: true,
    output: [
      'build_plan',
      'Plain-words build plan, timeline, team, cost and flow map',
      'خطة بناء بلغة بسيطة مع الجدول الزمني والفريق والتكلفة وخريطة التدفق',
    ],
    criterion: [
      'plan_reviewed',
      'Plan and flow map are published and reviewed',
      'الخطة وخريطة التدفق منشورتان ومراجعتان',
    ],
  },
  {
    code: 'S3',
    phaseKey: 'docs',
    name: 'High-level design',
    nameAr: 'التصميم عالي المستوى',
    ownerRole: 'tech_lead',
    required: false,
    output: [
      'architecture_map',
      'Map of architecture and flows, graph of the data model',
      'خريطة المعمارية والتدفقات ومخطط نموذج البيانات',
    ],
    criterion: ['matches_scope', 'Both match the approved scope', 'كلاهما مطابق للنطاق المعتمد'],
    profileSections: ['structure'],
  },
  {
    code: 'S4',
    phaseKey: 'docs',
    name: 'Architecture and framework',
    nameAr: 'المعمارية وإطار العمل',
    ownerRole: 'tech_lead',
    required: false,
    mergeableInto: 'S3',
    output: [
      'stack_and_sop',
      'Stack and reasons, code structure, SOP for branches and releases',
      'التقنيات وأسباب اختيارها وهيكل الكود وإجراءات الفروع والإصدارات',
    ],
    criterion: [
      'ready_to_start',
      'A dev or an agent can start without asking',
      'يستطيع مطور أو وكيل البدء دون أن يسأل',
    ],
    profileSections: ['structure', 'logic'],
  },
  {
    code: 'S5',
    phaseKey: 'docs',
    name: 'Test plan',
    nameAr: 'خطة الاختبار',
    ownerRole: 'qa',
    required: false,
    output: [
      'test_plan',
      'What we test and how, CI rules, acceptance criteria',
      'ما نختبره وكيف وقواعد التكامل المستمر ومعايير القبول',
    ],
    criterion: [
      'plan_published',
      'The plan is published and CI rules are defined',
      'الخطة منشورة وقواعد التكامل المستمر محددة',
    ],
  },
  {
    code: 'S6',
    phaseKey: 'build',
    name: 'Work plan',
    nameAr: 'خطة العمل',
    ownerRole: 'project_owner',
    required: false,
    output: [
      'work_plan',
      'Issues and cycles, each with an owner and a due date',
      'المهام والدورات ولكل منها مسؤول وتاريخ استحقاق',
    ],
    criterion: [
      'owners_and_dates',
      'Every build task has an owner and a date',
      'لكل مهمة بناء مسؤول وتاريخ',
    ],
  },
  {
    code: 'S7',
    phaseKey: 'build',
    name: 'Build',
    nameAr: 'البناء',
    ownerRole: 'tech_lead',
    required: false,
    output: [
      'code_repository',
      "Code built from the docs, in the template's build tracks",
      'الكود مبني من الوثائق ضمن مسارات البناء الخاصة بالقالب',
    ],
    criterion: [
      'issues_closed_ci_green',
      'All build issues are closed and CI is green on dev',
      'كل مهام البناء مغلقة والتكامل المستمر ناجح على بيئة التطوير',
    ],
  },
  {
    code: 'S8',
    phaseKey: 'build',
    name: 'Quality check',
    nameAr: 'فحص الجودة',
    ownerRole: 'qa',
    required: true,
    output: [
      'staging_checklist',
      'Checklist on staging: functional tests, UX review, template checks',
      'قائمة فحص على بيئة الاختبار: اختبارات وظيفية ومراجعة تجربة المستخدم وفحوص القالب',
    ],
    criterion: [
      'checklist_passed',
      'Every checklist item has passed on staging',
      'كل بنود القائمة نجحت على بيئة الاختبار',
    ],
  },
  {
    code: 'S9',
    phaseKey: 'build',
    name: 'Release readiness',
    nameAr: 'جاهزية الإصدار',
    ownerRole: 'tech_lead',
    required: false,
    output: [
      'readiness_checklist',
      'Backups set up, monitoring on, docs updated, rollback path ready',
      'النسخ الاحتياطي مُعد والمراقبة مفعلة والوثائق محدثة ومسار التراجع جاهز',
    ],
    criterion: [
      'final_checklist_signed',
      'The final checklist is signed off',
      'القائمة النهائية معتمدة',
    ],
    profileSections: ['environments'],
  },
  {
    code: 'C1',
    phaseKey: 'build',
    name: 'Pre-launch checklist',
    nameAr: 'قائمة ما قبل الإطلاق',
    ownerRole: 'checklist',
    required: false,
    output: [
      'prelaunch_checklist',
      'Pre-launch checklist: every item checked, with an owner for what is left',
      'قائمة ما قبل الإطلاق: كل بند مفحوص ولكل متبقٍ مسؤول',
    ],
    criterion: [
      'prelaunch_items_closed',
      'Every blocking item on the checklist is closed',
      'كل البنود المانعة في القائمة مغلقة',
    ],
  },
  {
    code: 'S10',
    phaseKey: 'build',
    name: 'Customer POC',
    nameAr: 'إثبات المفهوم مع العميل',
    ownerRole: 'project_owner',
    required: false,
    mergeableInto: 'internal_demo',
    output: [
      'feedback_log',
      'Customer demo or pilot on staging, with a feedback log',
      'عرض أو تجربة للعميل على بيئة الاختبار مع سجل الملاحظات',
    ],
    criterion: ['feedback_triaged', 'Feedback is logged and triaged', 'الملاحظات مسجلة ومصنفة'],
  },
  {
    code: 'M1',
    phaseKey: 'golive',
    name: 'Go-to-market plan',
    nameAr: 'خطة الطرح في السوق',
    ownerRole: 'marketing',
    required: false,
    output: [
      'gtm_plan',
      'Go-to-market plan: audience, message, channels and launch dates',
      'خطة الطرح: الجمهور والرسالة والقنوات ومواعيد الإطلاق',
    ],
    criterion: [
      'launch_assets_ready',
      'The launch images, designs and files are in the project Studio',
      'صور الإطلاق وتصميماته وملفاته موجودة في استوديو المشروع',
    ],
    profileSections: ['marketing'],
  },
  {
    code: 'S11',
    phaseKey: 'golive',
    name: 'Publish',
    nameAr: 'النشر',
    ownerRole: 'tech_lead',
    required: true,
    output: [
      'release_record',
      'Release record with the test results and backup status',
      'سجل الإصدار مع نتائج الاختبار وحالة النسخ الاحتياطي',
    ],
    criterion: ['main_live', 'The main branch is live', 'الفرع الرئيسي يعمل على الإنتاج'],
    profileSections: ['environments'],
  },
  {
    code: 'S12',
    phaseKey: 'golive',
    name: 'Record and showcase',
    nameAr: 'التوثيق والعرض',
    ownerRole: 'marketing',
    required: false,
    output: [
      'case_study',
      'Project record filed, website case study, company profile updated',
      'سجل المشروع محفوظ ودراسة حالة على الموقع وملف الشركة محدث',
    ],
    criterion: [
      'showcase_published',
      'The case study is published and the company profile is updated',
      'دراسة الحالة منشورة وملف الشركة محدث',
    ],
    profileSections: ['marketing'],
  },
];

const GATES: ProcedureDefinition['gates'] = [
  {
    code: 'G1',
    afterPhaseKey: 'understand',
    name: 'Management approval',
    nameAr: 'اعتماد الإدارة',
    approverRole: 'management',
    mode: 'any',
    blocks: { stagesUntilApproved: ['S3', 'S4', 'S5', 'S6', 'S7'] },
  },
  {
    code: 'G2',
    afterPhaseKey: 'docs',
    name: 'Tech review',
    nameAr: 'المراجعة التقنية',
    approverRole: 'management',
    mode: 'any',
    blocks: { stagesUntilApproved: ['S6', 'S7'] },
  },
  {
    code: 'G3',
    afterPhaseKey: 'build',
    name: 'Go-live approval',
    nameAr: 'اعتماد الإطلاق',
    approverRole: 'management',
    mode: 'any',
    blocks: { stagesUntilApproved: ['M1', 'S11', 'S12'] },
  },
];

const RULES: ProcedureDefinition['rules'] = [
  { kind: 'stageRequiresStage', stage: 'S10', requires: 'S8' },
  { kind: 'portalRequiresStage', requires: 'S8' },
];

/**
 * Version of the built-in definitions. Raise it whenever they change: organizations get a new template version and
 * existing projects stay on the one they started with. Version 2 added C1 and M1, their weight taken from S7. Version 3
 * gave C1 its own role, `checklist`.
 */
export const BUILTIN_PROCEDURES_VERSION = 3;

/** Weights per stage, PDF p.13: [MASTER, T1, T2, T3, T4]. */
export const PROCEDURE_WEIGHTS: Record<string, readonly [number, number, number, number, number]> =
  {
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

const out = (key: string, name: string, nameAr: string): ProcedureOutput => ({
  key,
  name,
  nameAr,
  required: false,
});
const crit = (key: string, t: string, tAr: string): ProcedureCriterion => ({
  key,
  text: t,
  textAr: tAr,
});

const EXTRAS: Record<BuiltinProcedureCode, ProcedureExtra[]> = {
  MASTER: [],
  T1: [
    { stage: 'S3', criteria: [], outputs: [out('agent_spec', 'Agent spec', 'مواصفات الوكيل')] },
    {
      stage: 'S5',
      criteria: [crit('guardrails_defined', 'Guardrails are defined', 'الضوابط الوقائية محددة')],
      outputs: [out('evaluation_set', 'Evaluation set', 'مجموعة التقييم')],
    },
  ],
  T2: [
    { stage: 'S2', criteria: [], outputs: [out('sitemap', 'Sitemap', 'خريطة الموقع')] },
    {
      stage: 'S3',
      criteria: [],
      outputs: [
        out('wireframes', 'Wireframes', 'المخططات الهيكلية'),
        out('design_system', 'Design system', 'نظام التصميم'),
      ],
    },
    {
      stage: 'S8',
      criteria: [crit('seo_checked', 'SEO is checked', 'تحسين محركات البحث مفحوص')],
      outputs: [],
    },
  ],
  T3: [
    { stage: 'S3', criteria: [], outputs: [out('screen_flows', 'Screen flows', 'تدفقات الشاشات')] },
    { stage: 'S8', criteria: [], outputs: [out('device_list', 'Device list', 'قائمة الأجهزة')] },
    {
      stage: 'S11',
      criteria: [],
      outputs: [out('store_listing', 'Store listing', 'صفحة المتجر')],
    },
  ],
  T4: [
    {
      stage: 'S3',
      criteria: [],
      outputs: [out('api_contracts', 'API contracts', 'عقود الواجهات البرمجية')],
    },
    {
      stage: 'S4',
      criteria: [],
      outputs: [out('data_mapping', 'Data mapping', 'مطابقة البيانات')],
    },
    {
      stage: 'S5',
      criteria: [
        crit('quality_rules', 'Data quality rules are defined', 'قواعد جودة البيانات محددة'),
      ],
      outputs: [],
    },
  ],
};

const TRACKS: Record<BuiltinProcedureCode, string[]> = {
  MASTER: ['backend', 'frontend'],
  T1: ['agent', 'backend', 'web'],
  T2: ['frontend', 'backend', 'content'],
  T3: ['mobile', 'backend'],
  T4: ['integration', 'data'],
};

const sig = (weight: number, ...terms: string[]): ProcedureSignal[] =>
  terms.map((term) => ({ term, weight }));

/** Deterministic-ranker keywords. Matching is by word start, so stems such as "classif" match "classifies". */
const SIGNALS: Record<BuiltinProcedureCode, ProcedureSignal[]> = {
  MASTER: [],
  T1: [
    ...sig(2, 'agent', 'llm', 'chatbot', 'وكيل', 'ذكاء'),
    ...sig(1, 'ai', 'classif', 'draft', 'automat', 'أتمتة'),
  ],
  T2: [
    ...sig(2, 'website', 'portal', 'dashboard', 'landing', 'موقع', 'بوابة', 'لوحة'),
    ...sig(1, 'page', 'web', 'seo'),
  ],
  T3: [...sig(2, 'ios', 'android', 'mobile', 'app store', 'تطبيق', 'موبايل'), ...sig(1, 'phone')],
  T4: [
    ...sig(2, 'integrat', 'connect', 'mcp', 'sync', 'ربط', 'تكامل'),
    ...sig(1, 'api', 'data', 'crm', 'erp', 'بيانات'),
  ],
};

const NAMES: Record<BuiltinProcedureCode, [string, string]> = {
  MASTER: ['Master procedure', 'الإجراء الرئيسي'],
  T1: ['AI agent and automation', 'وكيل ذكاء اصطناعي وأتمتة'],
  T2: ['Web platform and website', 'منصة ويب وموقع'],
  T3: ['Mobile app', 'تطبيق موبايل'],
  T4: ['Integration, MCP and data', 'التكامل وMCP والبيانات'],
};

function build(code: BuiltinProcedureCode): ProcedureDefinition {
  const column = ['MASTER', 'T1', 'T2', 'T3', 'T4'].indexOf(code);
  return {
    phases: PHASES.map((p) => ({ ...p })),
    stages: STAGES.map((s) => {
      const stage: ProcedureStage = {
        code: s.code,
        phaseKey: s.phaseKey,
        name: s.name,
        nameAr: s.nameAr,
        weight: PROCEDURE_WEIGHTS[s.code]![column]!,
        ownerRole: s.ownerRole,
        required: s.required,
        criteria: [{ key: s.criterion[0], text: s.criterion[1], textAr: s.criterion[2] }],
        outputs: [{ key: s.output[0], name: s.output[1], nameAr: s.output[2], required: true }],
      };
      if (s.mergeableInto) stage.mergeableInto = s.mergeableInto;
      if (s.profileSections) stage.profileSections = [...s.profileSections];
      return stage;
    }),
    gates: GATES.map((g) => ({
      ...g,
      blocks: { stagesUntilApproved: [...g.blocks.stagesUntilApproved] },
    })),
    rules: RULES.map((r) => ({ ...r })),
    extras: EXTRAS[code],
    tracks: TRACKS[code],
    signals: SIGNALS[code],
  };
}

/** Folds a definition's extras into its stages (used when a project is instantiated). */
export function withExtras(d: ProcedureDefinition): ProcedureDefinition {
  return {
    ...d,
    stages: d.stages.map((s) => {
      const extras = d.extras.filter((e) => e.stage === s.code);
      if (!extras.length) return s;
      return {
        ...s,
        criteria: [...s.criteria, ...extras.flatMap((e) => e.criteria)],
        outputs: [...s.outputs, ...extras.flatMap((e) => e.outputs)],
      };
    }),
  };
}

export const BUILTIN_PROCEDURES: Record<
  BuiltinProcedureCode,
  { name: string; nameAr: string; definition: ProcedureDefinition }
> = {
  MASTER: { name: NAMES.MASTER[0], nameAr: NAMES.MASTER[1], definition: build('MASTER') },
  T1: { name: NAMES.T1[0], nameAr: NAMES.T1[1], definition: build('T1') },
  T2: { name: NAMES.T2[0], nameAr: NAMES.T2[1], definition: build('T2') },
  T3: { name: NAMES.T3[0], nameAr: NAMES.T3[1], definition: build('T3') },
  T4: { name: NAMES.T4[0], nameAr: NAMES.T4[1], definition: build('T4') },
};
