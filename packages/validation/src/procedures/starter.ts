import { z } from 'zod';

// ---------------------------------------------------------------------------
// Starter plan: the tasks, risks, sprints and milestones a procedure project begins with. They are ordinary records
// once created, so people edit or delete them freely. Pure module: the API writes what this returns.
// ---------------------------------------------------------------------------

export const starterPlanRequest = z.object({ locale: z.enum(['en', 'ar']) }).strict();
export type StarterPlanRequest = z.infer<typeof starterPlanRequest>;

type Priority = 'low' | 'normal' | 'high';
type Seed = readonly [en: string, ar: string, priority: Priority];

const TASKS: Record<string, readonly Seed[]> = {
  S1: [
    ['Interview the client and write down the problem', 'مقابلة العميل وتدوين المشكلة', 'high'],
    [
      'Write the statement of issue: what is wrong, who it affects and what it costs',
      'كتابة بيان المشكلة (Statement of Issue): ما المشكلة، ومن يتأثر بها، وما تكلفتها',
      'high',
    ],
    ['List the users and what each one needs', 'تحديد المستخدمين واحتياج كل منهم', 'normal'],
    [
      'Agree on what is in scope and what is not',
      'الاتفاق على ما يدخل في النطاق وما يخرج منه',
      'high',
    ],
    ['Choose the measures of success', 'اختيار مقاييس النجاح', 'normal'],
  ],
  S2: [
    ['Describe the solution in plain words', 'وصف الحل بكلمات بسيطة', 'high'],
    ['Estimate time, team and cost', 'تقدير الوقت والفريق والتكلفة', 'high'],
    ['Draw the main user flow', 'رسم المسار الأساسي للمستخدم', 'normal'],
    ['Review the solution with the client', 'مراجعة الحل مع العميل', 'normal'],
  ],
  S3: [
    ['Design the main screens', 'تصميم الشاشات الأساسية', 'high'],
    ['Define the modules and how they connect', 'تحديد الوحدات وطريقة ربطها', 'normal'],
    ['Collect feedback on the design', 'جمع الملاحظات على التصميم', 'normal'],
  ],
  S4: [
    ['Choose the technologies and record why', 'اختيار التقنيات وتسجيل السبب', 'high'],
    ['Design the data model', 'تصميم نموذج البيانات', 'high'],
    ['Decide how access and secrets are protected', 'تحديد طريقة حماية الوصول والمفاتيح', 'high'],
  ],
  S5: [
    ['Write the acceptance scenarios', 'كتابة سيناريوهات القبول', 'high'],
    ['Prepare the test data and accounts', 'تجهيز بيانات الاختبار وحساباته', 'normal'],
    ['Agree on when testing is complete', 'الاتفاق على شروط اكتمال الاختبار', 'normal'],
  ],
  S6: [
    ['Break the build into tasks with owners', 'تقسيم البناء إلى مهام لكل منها مسؤول', 'high'],
    ['Order the tasks and mark dependencies', 'ترتيب المهام وتحديد ما يعتمد على غيره', 'normal'],
  ],
  S7: [
    ['Set up the repository, environments and CI', 'إعداد المستودع والبيئات والفحص الآلي', 'high'],
    ['Build the data layer and the API', 'بناء طبقة البيانات والواجهة البرمجية', 'high'],
    ['Build the main screens', 'بناء الشاشات الأساسية', 'high'],
    ['Connect the external services', 'ربط الخدمات الخارجية', 'normal'],
    ['Handle empty, loading and error states', 'معالجة حالات الفراغ والتحميل والخطأ', 'normal'],
  ],
  S8: [
    ['Run the acceptance scenarios', 'تنفيذ سيناريوهات القبول', 'high'],
    ['Fix the defects found in testing', 'إصلاح العيوب المكتشفة في الاختبار', 'high'],
    ['Check speed, security and accessibility', 'فحص السرعة والأمان وسهولة الوصول', 'normal'],
  ],
  S9: [
    ['Set up backups and test a restore', 'إعداد النسخ الاحتياطي وتجربة الاسترجاع', 'high'],
    ['Turn on monitoring and alerts', 'تفعيل المراقبة والتنبيهات', 'normal'],
    ['Write the rollback steps', 'كتابة خطوات التراجع', 'high'],
  ],
  C1: [
    ['Check every page on phone and desktop', 'فحص كل الصفحات على الهاتف والحاسوب', 'high'],
    ['Check texts, links and translations', 'فحص النصوص والروابط والترجمة', 'normal'],
    ['Check production settings, domain and email', 'فحص إعدادات الإنتاج والنطاق والبريد', 'high'],
    ['Give every open item an owner', 'تحديد مسؤول لكل بند مفتوح', 'normal'],
  ],
  S10: [
    ['Prepare the demo environment', 'تجهيز بيئة العرض', 'normal'],
    ['Run the demo with the customer', 'تقديم العرض للعميل', 'high'],
    ['Sort the feedback into now and later', 'تصنيف الملاحظات إلى الآن ولاحقًا', 'normal'],
  ],
  M1: [
    ['Define the audience and the main message', 'تحديد الجمهور والرسالة الأساسية', 'high'],
    ['Choose the channels and launch dates', 'اختيار القنوات ومواعيد الإطلاق', 'normal'],
    ['Prepare the launch images and designs', 'تجهيز صور الإطلاق وتصميماته', 'normal'],
  ],
  S11: [
    ['Take a backup before the release', 'أخذ نسخة احتياطية قبل الإصدار', 'high'],
    ['Release to production', 'النشر على بيئة الإنتاج', 'high'],
    ['Check the live version', 'فحص النسخة المنشورة', 'high'],
  ],
  S12: [
    ['Write the case study', 'كتابة دراسة الحالة', 'normal'],
    ['File the project record', 'حفظ سجل المشروع', 'low'],
    ['Hold a lessons-learned session', 'عقد جلسة الدروس المستفادة', 'low'],
  ],
};

interface RiskSeed {
  /** Words in the project's text that make the risk relevant; empty = every project. */
  when: readonly string[];
  title: readonly [string, string];
  response: readonly [string, string];
  probability: number;
  impact: number;
}

const RISKS: readonly RiskSeed[] = [
  {
    when: [],
    title: ['Scope grows after approval', 'اتساع النطاق بعد الاعتماد'],
    response: [
      'Send every new request through a change request.',
      'تمرير كل طلب جديد عبر طلب تغيير.',
    ],
    probability: 3,
    impact: 4,
  },
  {
    when: [],
    title: ['Client feedback arrives late', 'تأخر ملاحظات العميل'],
    response: [
      'Agree on a review date for each stage and follow up before it.',
      'الاتفاق على موعد مراجعة لكل مرحلة والمتابعة قبله.',
    ],
    probability: 3,
    impact: 3,
  },
  {
    when: ['ai', 'llm', 'agent', 'chatbot', 'ذكاء', 'وكيل'],
    title: ['AI answers are wrong or costly', 'إجابات الذكاء الاصطناعي خاطئة أو مكلفة'],
    response: [
      'Test with real examples and set a spending limit.',
      'الاختبار بأمثلة حقيقية ووضع حد للإنفاق.',
    ],
    probability: 3,
    impact: 4,
  },
  {
    when: ['integrat', 'api', 'sync', 'crm', 'erp', 'mcp', 'تكامل', 'ربط'],
    title: ['An external system changes or is unavailable', 'تغير نظام خارجي أو توقفه'],
    response: [
      'Test the connection early and handle its failures.',
      'اختبار الربط مبكرًا ومعالجة حالات فشله.',
    ],
    probability: 3,
    impact: 4,
  },
  {
    when: ['clinic', 'patient', 'health', 'medical', 'عيادة', 'عيادات', 'مريض', 'طبي'],
    title: ['Health data is exposed', 'تسرب بيانات صحية'],
    response: [
      'Limit access, encrypt the data and record who opens it.',
      'تقييد الوصول وتشفير البيانات وتسجيل من يفتحها.',
    ],
    probability: 2,
    impact: 5,
  },
  {
    when: ['payment', 'checkout', 'invoice', 'دفع', 'فاتورة', 'فواتير'],
    title: ['A payment fails or is taken twice', 'فشل عملية دفع أو تكرارها'],
    response: [
      'Use the provider test mode and make repeated requests safe.',
      'استخدام الوضع التجريبي للمزود وتأمين الطلبات المكررة.',
    ],
    probability: 2,
    impact: 5,
  },
  {
    when: ['ios', 'android', 'mobile', 'app store', 'تطبيق', 'موبايل'],
    title: ['The app store rejects or delays the release', 'رفض المتجر للإصدار أو تأخيره'],
    response: [
      'Check the store rules early and submit ahead of the launch date.',
      'مراجعة شروط المتجر مبكرًا والإرسال قبل موعد الإطلاق.',
    ],
    probability: 2,
    impact: 4,
  },
  {
    when: ['migrat', 'import', 'legacy', 'نقل', 'ترحيل'],
    title: ['Data is lost or changed while moving', 'فقد البيانات أو تغيرها أثناء النقل'],
    response: [
      'Rehearse on a copy and compare totals before the switch.',
      'تجربة النقل على نسخة ومقارنة الأعداد قبل التحويل.',
    ],
    probability: 3,
    impact: 5,
  },
];
const TIGHT: RiskSeed = {
  when: [],
  title: ['The schedule is tight', 'الجدول الزمني ضيق'],
  response: [
    'Agree on what can move to a second release.',
    'الاتفاق على ما يمكن تأجيله إلى إصدار ثانٍ.',
  ],
  probability: 4,
  impact: 4,
};
const TIGHT_DAYS = 28;

const DAY = 86_400_000;
const parse = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface StarterInput {
  locale: 'en' | 'ar';
  startDate: string;
  targetDate: string;
  /** Title, objective and scope of the project: decides which risks are relevant. */
  brief: string;
  /** In delivery order, without merged stages. */
  stages: readonly { code: string; phaseId: string; weight: number }[];
  phases: readonly { id: string; name: string; nameAr: string | null }[];
}

export interface StarterPlan {
  tasks: {
    stageCode: string;
    phaseId: string;
    title: string;
    priority: Priority;
    startDate: string;
    dueDate: string;
  }[];
  risks: { title: string; response: string; probability: number; impact: number }[];
  sprints: { name: string; startDate: string; endDate: string }[];
  milestones: { phaseId: string; name: string; nameAr: string | null; dueDate: string }[];
}

/** Cuts the project's days between its stages by weight; every range stays inside the project dates. */
export function scheduleStages<T extends { code: string; weight: number }>(
  stages: readonly T[],
  startDate: string,
  targetDate: string,
): (T & { startDate: string; endDate: string })[] {
  const start = parse(startDate);
  const days = Math.max(1, Math.round((parse(targetDate) - start) / DAY) + 1);
  const total = stages.reduce((n, s) => n + s.weight, 0) || 1;
  let before = 0;
  return stages.map((s) => {
    const from = Math.min(days - 1, Math.floor((before / total) * days));
    before += s.weight;
    const to = Math.max(from, Math.min(days - 1, Math.ceil((before / total) * days) - 1));
    return { ...s, startDate: day(start + from * DAY), endDate: day(start + to * DAY) };
  });
}

/** Back-to-back sprints over the whole project: two weeks each, longer when that would make more than 12. */
export function starterSprints(
  startDate: string,
  targetDate: string,
  locale: 'en' | 'ar',
): StarterPlan['sprints'] {
  const start = parse(startDate);
  const days = Math.max(1, Math.round((parse(targetDate) - start) / DAY) + 1);
  const length = Math.max(14, Math.ceil(days / 12 / 7) * 7);
  const out: StarterPlan['sprints'] = [];
  for (let at = 0; at < days; at += length) {
    out.push({
      name: `${locale === 'ar' ? 'سبرنت' : 'Sprint'} ${out.length + 1}`,
      startDate: day(start + at * DAY),
      endDate: day(start + Math.min(days, at + length) * DAY - DAY),
    });
  }
  return out;
}

export function buildStarterPlan(input: StarterInput): StarterPlan {
  const i = input.locale === 'ar' ? 1 : 0;
  const stages = scheduleStages(input.stages, input.startDate, input.targetDate);
  const words = input.brief.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const text = ` ${words.join(' ')}`;
  const mentions = (term: string) =>
    // Two-letter terms ("ai") match whole words only; the rest match from the start of a word.
    term.length <= 2 ? words.includes(term) : text.includes(` ${term}`);
  const days = Math.round((parse(input.targetDate) - parse(input.startDate)) / DAY) + 1;
  const risks = RISKS.filter((r) => !r.when.length || r.when.some(mentions));
  if (days < TIGHT_DAYS) risks.push(TIGHT);
  return {
    tasks: stages.flatMap((s) => {
      const seeds = TASKS[s.code] ?? [];
      const from = parse(s.startDate);
      const length = Math.round((parse(s.endDate) - from) / DAY) + 1;
      return seeds.map((t, k) => {
        const a = Math.min(length - 1, Math.floor((k / seeds.length) * length));
        const b = Math.max(a, Math.ceil(((k + 1) / seeds.length) * length) - 1);
        return {
          stageCode: s.code,
          phaseId: s.phaseId,
          title: t[i],
          priority: t[2],
          startDate: day(from + a * DAY),
          dueDate: day(from + b * DAY),
        };
      });
    }),
    risks: risks.map((r) => ({
      title: r.title[i],
      response: r.response[i],
      probability: r.probability,
      impact: r.impact,
    })),
    sprints: starterSprints(input.startDate, input.targetDate, input.locale),
    milestones: input.phases.flatMap((p) => {
      const last = stages.filter((s) => s.phaseId === p.id).at(-1);
      return last
        ? [
            {
              phaseId: p.id,
              name: `${p.name}: complete`,
              nameAr: p.nameAr ? `اكتمال: ${p.nameAr}` : null,
              dueDate: last.endDate,
            },
          ]
        : [];
    }),
  };
}
