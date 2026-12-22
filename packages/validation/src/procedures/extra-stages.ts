import { z } from 'zod';
import { roleKey } from './definition.js';

// ---------------------------------------------------------------------------
// Extra stages: stages a project adds to its own procedure after it was created. The suggestions come from the AI or
// from the rules below; either way nothing is added until a person picks them and sends `addStagesBody`.
// ---------------------------------------------------------------------------

const label = z.string().trim().min(1).max(200);
const stageCode = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);

export const EXTRA_STAGE_LIMITS = { perRequest: 5, perProject: 12, weight: 3, buildFloor: 10 };

export const extraStage = z.strictObject({
  name: label,
  nameAr: label,
  /** The stage this one comes right after; it joins that stage's phase. */
  afterCode: stageCode,
  ownerRole: roleKey.default('project_owner'),
  criteria: z
    .array(z.strictObject({ text: label, textAr: label }))
    .min(1)
    .max(8),
  outputs: z
    .array(z.strictObject({ name: label, nameAr: label, required: z.boolean().default(false) }))
    .max(5)
    .default([]),
  /** Tasks created inside the stage. */
  tasks: z.array(label).max(10).default([]),
});
export type ExtraStageInput = z.output<typeof extraStage>;

export const addStagesBody = z.strictObject({
  stages: z.array(extraStage).min(1).max(EXTRA_STAGE_LIMITS.perRequest),
  reason: z.string().trim().max(1000).optional(),
});
export type AddStagesInput = z.output<typeof addStagesBody>;

export const suggestStagesBody = z.strictObject({
  locale: z.enum(['en', 'ar']).default('en'),
  /** Anything the person wants the suggestions to cover. */
  prompt: z.string().trim().max(1000).optional(),
});
export type SuggestStagesInput = z.output<typeof suggestStagesBody>;

export interface StageSuggestion extends ExtraStageInput {
  /** Why this project needs the stage, in the caller's language. */
  reason: string;
}

interface Rule {
  match: RegExp;
  /** Preferred place, first match wins. */
  after: readonly string[];
  en: string;
  ar: string;
  why: readonly [en: string, ar: string];
  owner: ExtraStageInput['ownerRole'];
  criteria: readonly (readonly [en: string, ar: string])[];
  output: readonly [en: string, ar: string];
  tasks: readonly (readonly [en: string, ar: string])[];
}

const RULES: readonly Rule[] = [
  {
    match:
      /\b(pay|payment|payments|checkout|subscription|billing|stripe|paymob)\b|دفع|اشتراك|فواتير/iu,
    after: ['S7'],
    en: 'Payment setup and testing',
    ar: 'إعداد الدفع واختباره',
    why: [
      'The project mentions payments, which need their own accounts and tests.',
      'يتضمن المشروع مدفوعات، وهي تحتاج حسابات واختبارات خاصة بها.',
    ],
    owner: 'tech_lead',
    criteria: [
      ['Payment account is approved and live', 'حساب الدفع معتمد وشغال'],
      ['Success, failure and refund are tested', 'تم اختبار النجاح والفشل والاسترجاع'],
    ],
    output: ['Payment test results', 'نتائج اختبار الدفع'],
    tasks: [
      ['Open and verify the payment provider account', 'فتح حساب مزود الدفع وتوثيقه'],
      ['Test a successful, a failed and a refunded payment', 'اختبار دفعة ناجحة وفاشلة ومسترجعة'],
    ],
  },
  {
    match:
      /\b(migrat\w*|import|legacy|existing (data|system)|old system)\b|ترحيل|نقل البيانات|النظام القديم/iu,
    after: ['S7'],
    en: 'Data migration',
    ar: 'نقل البيانات',
    why: [
      'Existing data has to move safely before people switch over.',
      'توجد بيانات قائمة يجب نقلها بأمان قبل بدء العمل على النظام الجديد.',
    ],
    owner: 'tech_lead',
    criteria: [
      ['A trial migration matches the source counts', 'تجربة النقل مطابقة لأعداد المصدر'],
      ['There is a tested way back', 'توجد خطة رجوع مجربة'],
    ],
    output: ['Migration report', 'تقرير نقل البيانات'],
    tasks: [
      ['Map the old fields to the new ones', 'مطابقة الحقول القديمة بالجديدة'],
      ['Run a trial migration and compare the counts', 'تشغيل نقل تجريبي ومقارنة الأعداد'],
    ],
  },
  {
    match: /\b(mobile|ios|android|app store|google play)\b|موبايل|تطبيق جوال|أندرويد|آيفون/iu,
    after: ['S8', 'S9', 'S7'],
    en: 'App store release',
    ar: 'النشر على متاجر التطبيقات',
    why: [
      'Store review takes days and can be refused, so it needs its own time.',
      'مراجعة المتاجر تستغرق أياما وقد ترفض النسخة، لذلك تحتاج وقتا مستقلا.',
    ],
    owner: 'tech_lead',
    criteria: [
      ['Store listings are complete in every language', 'صفحات المتجر مكتملة بكل اللغات'],
      ['Both stores approved the build', 'المتجران وافقا على النسخة'],
    ],
    output: ['Store links', 'روابط المتاجر'],
    tasks: [
      ['Prepare the store text and screenshots', 'تجهيز نصوص وصور المتجر'],
      ['Submit the build for review', 'إرسال النسخة للمراجعة'],
    ],
  },
  {
    match:
      /\b(clinic|medical|health|patient|bank|personal data|gdpr|privacy|compliance|government)\b|عيادة|طبي|مرضى|صحي|بنك|خصوصية|حكوم/iu,
    after: ['S8', 'S7'],
    en: 'Security and privacy review',
    ar: 'مراجعة الأمان والخصوصية',
    why: [
      'The project handles sensitive data and should be reviewed before launch.',
      'يتعامل المشروع مع بيانات حساسة وتلزم مراجعته قبل الإطلاق.',
    ],
    owner: 'tech_lead',
    criteria: [
      ['Access to personal data is limited and logged', 'الوصول للبيانات الشخصية محدود ومسجل'],
      ['High-risk findings are fixed', 'تم إصلاح الملاحظات عالية الخطورة'],
    ],
    output: ['Review findings', 'نتائج المراجعة'],
    tasks: [
      ['List the personal data and who can see it', 'حصر البيانات الشخصية ومن يراها'],
      ['Run a security check and fix the findings', 'إجراء فحص أمان وإصلاح الملاحظات'],
    ],
  },
  {
    match:
      /\b(ai|chatbot|assistant|machine learning|llm|model)\b|ذكاء اصطناعي|شات ?بوت|مساعد ذكي/iu,
    after: ['S7'],
    en: 'AI answer review',
    ar: 'مراجعة إجابات الذكاء الاصطناعي',
    why: [
      'AI answers need checking against real questions before clients rely on them.',
      'يجب اختبار إجابات الذكاء الاصطناعي على أسئلة حقيقية قبل أن يعتمد عليها العملاء.',
    ],
    owner: 'qa',
    criteria: [
      ['Agreed test questions pass', 'أسئلة الاختبار المتفق عليها ناجحة'],
      ['The monthly AI cost is known and capped', 'تكلفة الذكاء الاصطناعي الشهرية معروفة ولها حد'],
    ],
    output: ['Test questions and results', 'أسئلة الاختبار ونتائجها'],
    tasks: [
      ['Collect real questions with the right answers', 'جمع أسئلة حقيقية مع إجاباتها الصحيحة'],
      ['Test the answers and correct the weak ones', 'اختبار الإجابات وتصحيح الضعيف منها'],
    ],
  },
  {
    match: /\b(integrat\w*|api|erp|crm|third[- ]party|whatsapp)\b|تكامل|ربط مع|واتساب/iu,
    after: ['S7'],
    en: 'Integration testing',
    ar: 'اختبار التكامل',
    why: [
      'The project depends on other systems that can fail in their own ways.',
      'يعتمد المشروع على أنظمة أخرى قد تتعطل لأسبابها الخاصة.',
    ],
    owner: 'qa',
    criteria: [
      ['Every connection works with real accounts', 'كل ربط يعمل بحسابات حقيقية'],
      ['A failed connection shows a clear message', 'تعطل الربط يظهر رسالة واضحة'],
    ],
    output: ['Integration checklist', 'قائمة فحص التكامل'],
    tasks: [
      [
        'Get access and test accounts for every system',
        'الحصول على صلاحيات وحسابات تجريبية لكل نظام',
      ],
      ['Test each connection when it works and when it fails', 'اختبار كل ربط عند النجاح والفشل'],
    ],
  },
  {
    match: /./su,
    after: ['S10', 'S9', 'S8'],
    en: 'User training',
    ar: 'تدريب المستخدمين',
    why: [
      'People use a new system sooner when they are shown how.',
      'يعتاد الناس النظام الجديد أسرع عند تدريبهم عليه.',
    ],
    owner: 'project_owner',
    criteria: [
      ['Every user group had a session', 'كل فئة من المستخدمين حضرت جلسة'],
      ['A short guide is available', 'يوجد دليل مختصر متاح'],
    ],
    output: ['Training guide', 'دليل التدريب'],
    tasks: [
      ['Write a short guide with pictures', 'كتابة دليل مختصر بالصور'],
      ['Hold a training session and collect the questions', 'عقد جلسة تدريب وجمع الأسئلة'],
    ],
  },
  {
    match: /./su,
    after: ['S12', 'S11', 'S10'],
    en: 'After-launch follow-up',
    ar: 'متابعة ما بعد الإطلاق',
    why: [
      'The first weeks show what real use needs.',
      'تكشف الأسابيع الأولى ما يحتاجه الاستخدام الحقيقي.',
    ],
    owner: 'project_owner',
    criteria: [
      ['Problems found in the first two weeks are handled', 'تم التعامل مع مشاكل أول أسبوعين'],
      ['The success measures were checked', 'تمت مراجعة مقاييس النجاح'],
    ],
    output: ['Follow-up report', 'تقرير المتابعة'],
    tasks: [
      ['Collect user feedback every week', 'جمع ملاحظات المستخدمين كل أسبوع'],
      ['Compare the results with the success measures', 'مقارنة النتائج بمقاييس النجاح'],
    ],
  },
];

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

export interface SuggestContext {
  locale: 'en' | 'ar';
  brief: string;
  /** Existing stages of the project. */
  stages: readonly { code: string; name: string; nameAr: string }[];
  /** Codes a new stage may follow (their phase is not closed), in order. */
  openCodes: readonly string[];
}

/** Drops suggestions that repeat a stage, and moves one placed in a closed phase to the last open place. */
export function placeSuggestions(
  items: readonly StageSuggestion[],
  ctx: SuggestContext,
): StageSuggestion[] {
  const last = ctx.openCodes.at(-1);
  if (!last) return [];
  const seen = new Set(ctx.stages.flatMap((s) => [norm(s.name), norm(s.nameAr)]));
  const out: StageSuggestion[] = [];
  for (const s of items) {
    if (seen.has(norm(s.name)) || seen.has(norm(s.nameAr))) continue;
    seen.add(norm(s.name));
    seen.add(norm(s.nameAr));
    out.push({ ...s, afterCode: ctx.openCodes.includes(s.afterCode) ? s.afterCode : last });
  }
  return out.slice(0, EXTRA_STAGE_LIMITS.perRequest);
}

/** Suggestions without AI: a small library matched against the project's own words. */
export function suggestStagesByRules(ctx: SuggestContext): StageSuggestion[] {
  const at = ctx.locale === 'ar' ? 1 : 0;
  const items = RULES.filter((r) => r.match.test(ctx.brief || ' ')).map((r) => ({
    name: r.en,
    nameAr: r.ar,
    afterCode: r.after.find((c) => ctx.openCodes.includes(c)) ?? r.after[0]!,
    ownerRole: r.owner,
    criteria: r.criteria.map(([text, textAr]) => ({ text, textAr })),
    outputs: [{ name: r.output[0], nameAr: r.output[1], required: false }],
    tasks: r.tasks.map((t) => t[at]),
    reason: r.why[at],
  }));
  return placeSuggestions(items, ctx).slice(0, 4);
}

/** The next free `X<n>` codes of a project. */
export function extraStageCodes(existing: readonly string[], count: number): string[] {
  const used = existing.flatMap((c) => (/^X\d+$/.test(c) ? [Number(c.slice(1))] : []));
  const first = Math.max(0, ...used) + 1;
  return Array.from({ length: count }, (_, i) => `X${first + i}`);
}
