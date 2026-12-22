/**
 * The project analysis without a model: the facts of one project and what they plainly say. The AI answer is built on
 * the same facts, so the numbers and the status on the screen never depend on the model.
 */
export type AnalysisStatus = 'not_started' | 'on_track' | 'at_risk' | 'late' | 'done';

export interface LateItem {
  code: string;
  title: string;
  days: number;
}

export interface ProjectFacts {
  title: string;
  projectStatus: string;
  today: string;
  startDate: string;
  targetDate: string;
  /** 0..100, null when nothing measures it yet. */
  progress: number | null;
  /** Share of the project's time already used, 0..100. */
  elapsed: number;
  tasks: {
    total: number;
    done: number;
    overdue: LateItem[];
    blocked: { code: string; title: string }[];
    unassigned: number;
    withoutDueDate: number;
    dueThisWeek: number;
  };
  milestonesLate: { title: string; days: number }[];
  risks: { title: string; score: number; blocking: boolean; overdue: boolean; response: boolean }[];
  stage: { current: string | null; next: string | null; waiting: string[] };
}

export interface AnalysisText {
  headline: string;
  summary: string;
  risks: { title: string; why: string; action: string }[];
  delays: string[];
  nextSteps: string[];
}

export const ANALYSIS_LIMITS = { risks: 3, delays: 5, nextSteps: 5 } as const;

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export function elapsedPercent(start: string, target: string, today: string): number {
  const total = daysBetween(start, target);
  if (total <= 0) return today >= target ? 100 : 0;
  return Math.min(100, Math.max(0, Math.round((daysBetween(start, today) / total) * 100)));
}

export function analysisStatus(f: ProjectFacts): AnalysisStatus {
  if (f.projectStatus === 'completed' || f.progress === 100) return 'done';
  if (f.today > f.targetDate) return 'late';
  const open = f.tasks.total - f.tasks.done;
  const behind = f.progress !== null && f.elapsed - f.progress > 15;
  if (
    behind ||
    f.milestonesLate.length > 0 ||
    f.tasks.blocked.length > 0 ||
    f.risks.some((r) => r.blocking) ||
    (open > 0 && f.tasks.overdue.length / open >= 0.2)
  ) {
    return 'at_risk';
  }
  if (!f.progress && f.tasks.done === 0 && f.today <= f.startDate) return 'not_started';
  return 'on_track';
}

const HEADLINE: Record<AnalysisStatus, readonly [string, string]> = {
  not_started: ['The work has not started yet', 'لم يبدأ العمل بعد'],
  on_track: ['The project is on track', 'المشروع يسير حسب الخطة'],
  at_risk: ['The project needs attention', 'المشروع يحتاج إلى متابعة'],
  late: ['The project is past its end date', 'تجاوز المشروع موعد انتهائه'],
  done: ['The work is finished', 'اكتمل العمل'],
};

export function analyzeByRules(f: ProjectFacts, locale: 'en' | 'ar'): AnalysisText {
  const ar = locale === 'ar';
  const say = (en: string, arabic: string): string => (ar ? arabic : en);
  const { tasks } = f;
  const open = tasks.total - tasks.done;
  const left = daysBetween(f.today, f.targetDate);
  const status = analysisStatus(f);

  const summary = [
    f.progress === null
      ? say('Progress cannot be measured yet.', 'لا يمكن قياس التقدم بعد.')
      : say(
          `Progress is ${f.progress}% and ${f.elapsed}% of the time has passed.`,
          `التقدم ${f.progress}% ومضى ${f.elapsed}% من الوقت.`,
        ),
    say(
      `${tasks.done} of ${tasks.total} tasks are done, ${tasks.overdue.length} are overdue.`,
      `المهام المكتملة ${tasks.done} من ${tasks.total}، والمتأخرة ${tasks.overdue.length}.`,
    ),
    f.stage.current
      ? say(`The current stage is ${f.stage.current}.`, `المرحلة الحالية هي ${f.stage.current}.`)
      : '',
    status === 'done'
      ? ''
      : left >= 0
        ? say(`Days left: ${left}.`, `الأيام المتبقية: ${left}.`)
        : say(`Days past the end date: ${-left}.`, `أيام التأخير عن موعد الانتهاء: ${-left}.`),
  ]
    .filter(Boolean)
    .join(' ');

  const risks: AnalysisText['risks'] = [...f.risks]
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || b.score - a.score)
    .map((r) => ({
      title: r.title,
      why: r.blocking
        ? say('It blocks delivery until it is resolved.', 'يمنع التسليم إلى أن يحل.')
        : say(`Its score is ${r.score} of 25.`, `درجته ${r.score} من 25.`),
      action: r.response
        ? say(
            'Check that the agreed response is under way.',
            'تأكد من بدء تنفيذ الاستجابة المتفق عليها.',
          )
        : say('Write a response and give it a date.', 'اكتب خطة استجابة وحدد لها موعدا.'),
    }));
  if (tasks.unassigned > 0) {
    risks.push({
      title: say('Work without an owner', 'مهام بلا مسؤول'),
      why: say(
        `${tasks.unassigned} open tasks have nobody assigned.`,
        `عدد المهام المفتوحة غير المسندة: ${tasks.unassigned}.`,
      ),
      action: say('Assign each one to a person.', 'أسند كل مهمة إلى شخص.'),
    });
  }
  if (f.progress !== null && f.elapsed - f.progress > 15 && status !== 'done') {
    risks.push({
      title: say('Progress is behind the calendar', 'التقدم أبطأ من الجدول'),
      why: say(
        `${f.elapsed}% of the time is used for ${f.progress}% of the work.`,
        `استهلك ${f.elapsed}% من الوقت لإنجاز ${f.progress}% من العمل.`,
      ),
      action: say('Reduce the scope or move the end date.', 'قلل النطاق أو عدل موعد الانتهاء.'),
    });
  }

  const delays = [
    ...f.milestonesLate.map((m) =>
      say(
        `Milestone "${m.title}" is ${m.days} days late.`,
        `المعلم "${m.title}" متأخر ${m.days} يوم.`,
      ),
    ),
    ...tasks.blocked.map((t) =>
      say(`${t.title} (${t.code}) is blocked.`, `المهمة "${t.title}" (${t.code}) متوقفة.`),
    ),
    ...[...tasks.overdue]
      .sort((a, b) => b.days - a.days)
      .map((t) =>
        say(
          `${t.title} (${t.code}) is ${t.days} days late.`,
          `المهمة "${t.title}" (${t.code}) متأخرة ${t.days} يوم.`,
        ),
      ),
    ...f.stage.waiting,
  ];

  const nextSteps = [
    tasks.blocked.length
      ? say('Unblock the stopped tasks first.', 'ابدأ بحل المهام المتوقفة.')
      : '',
    tasks.overdue.length
      ? say(
          'Finish the overdue tasks or give them new dates.',
          'أنجز المهام المتأخرة أو حدد لها مواعيد جديدة.',
        )
      : '',
    tasks.unassigned
      ? say('Assign the tasks that have no owner.', 'أسند المهام التي ليس لها مسؤول.')
      : '',
    tasks.withoutDueDate
      ? say(
          `Set a due date on ${tasks.withoutDueDate} tasks.`,
          `حدد موعدا للمهام التي بلا موعد وعددها ${tasks.withoutDueDate}.`,
        )
      : '',
    f.stage.current && status !== 'done'
      ? say(
          `Complete the requirements of ${f.stage.current}.`,
          `أكمل متطلبات مرحلة ${f.stage.current}.`,
        )
      : '',
    tasks.total === 0 ? say('Add the first tasks.', 'أضف أول المهام.') : '',
    f.risks.length === 0 && status !== 'done'
      ? say('Record the main risks of the project.', 'سجل المخاطر الرئيسية للمشروع.')
      : '',
    tasks.dueThisWeek
      ? say(
          `Follow the ${tasks.dueThisWeek} tasks due this week.`,
          `تابع المهام المستحقة هذا الأسبوع وعددها ${tasks.dueThisWeek}.`,
        )
      : '',
    open === 0 && tasks.total > 0 && status !== 'done'
      ? say('Every task is done: plan the next stage.', 'كل المهام مكتملة: خطط للمرحلة التالية.')
      : '',
  ].filter(Boolean);

  return {
    headline: HEADLINE[status][ar ? 1 : 0],
    summary,
    risks: risks.slice(0, ANALYSIS_LIMITS.risks),
    delays: delays.slice(0, ANALYSIS_LIMITS.delays),
    nextSteps: nextSteps.slice(0, ANALYSIS_LIMITS.nextSteps),
  };
}
