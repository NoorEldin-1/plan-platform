import type { L } from '@plan/types/guide';
import { PAGE_ENTRIES } from './guide-help.js';

/**
 * Plane screens below the sidebar pages (which the guide's "Every page, explained" already describes): the record
 * pages and project tabs a user pastes a link to. Paths are the web routes under `apps/web/src/app/(shell)`;
 * `:id` stands for a uuid (or any single segment). `tools` are the MCP tools that do what the screen does.
 */
export interface Screen {
  path: string;
  name: L;
  what: L;
  tools: string[];
  /** Help topic with more detail (get_help_topic). */
  topic: string;
}

const s = (path: string, name: L, what: L, tools: string[], topic: string): Screen => ({
  path,
  name,
  what,
  tools,
  topic,
});

export const SCREENS: readonly Screen[] = [
  s(
    '/projects/:id',
    { en: 'Project', ar: 'المشروع' },
    {
      en: 'One project in tabs: overview, work (stages and tasks), timeline, sprints, risks, budget, files and settings.',
      ar: 'مشروع واحد في تابات: نظرة عامة، العمل (المراحل والتاسكات)، الجدول الزمني، السبرنتات، المخاطر، الميزانية، الملفات والإعدادات.',
    },
    [
      'get_project',
      'update_project',
      'list_tasks',
      'create_task',
      'list_project_members',
      'list_project_activity',
    ],
    'projects',
  ),
  s(
    '/projects/:id/overview',
    { en: 'Project overview', ar: 'نظرة عامة على المشروع' },
    {
      en: 'A summary of every tab, the status, owner, dates, milestones and deliverables, the project analysis and the full report.',
      ar: 'ملخص لكل التابات، وحالة المشروع وصاحبه وتواريخه ومعالمه ومخرجاته، وتحليل المشروع والتقرير الكامل.',
    },
    [
      'get_project',
      'analyze_project',
      'update_project',
      'transition_project',
      'delete_project',
      'create_phase',
      'create_milestone',
      'create_deliverable',
    ],
    'projects',
  ),
  s(
    '/projects/:id/board',
    { en: 'Project board', ar: 'لوحة المشروع' },
    {
      en: 'The tasks of the project as cards by status; move a card to change its status.',
      ar: 'تاسكات المشروع ككروت حسب الحالة؛ حرّك الكارت لتغيير حالته.',
    },
    ['list_tasks', 'create_task', 'transition_task', 'update_task', 'get_task_workflow'],
    'tasks',
  ),
  s(
    '/projects/:id/list',
    { en: 'Project task list', ar: 'قائمة تاسكات المشروع' },
    {
      en: 'The tasks of the project as a sortable, filterable table; edit several at once.',
      ar: 'تاسكات المشروع كجدول تقدر ترتبه وتفلتره، وتعدل كذا تاسك مرة واحدة.',
    },
    ['list_tasks', 'create_task', 'update_task', 'bulk_update_tasks'],
    'tasks',
  ),
  s(
    '/projects/:id/timeline',
    { en: 'Project timeline', ar: 'الجدول الزمني للمشروع' },
    {
      en: 'Tasks, phases and milestones on a calendar bar chart, with dependencies.',
      ar: 'التاسكات والمراحل والمعالم على جدول زمني، مع الاعتماديات بينها.',
    },
    ['get_project_timeline', 'list_task_dependencies', 'add_task_dependency'],
    'projects',
  ),
  s(
    '/projects/:id/calendar',
    { en: 'Project calendar', ar: 'تقويم المشروع' },
    { en: 'Task due dates of the project by day.', ar: 'مواعيد تسليم تاسكات المشروع حسب اليوم.' },
    ['list_tasks'],
    'projects',
  ),
  s(
    '/projects/:id/backlog',
    { en: 'Backlog', ar: 'قائمة الانتظار' },
    {
      en: 'Tasks not yet in a sprint; order them and set story points.',
      ar: 'التاسكات اللي لسه مش في سبرنت؛ رتبها وحدد نقاطها.',
    },
    ['get_backlog', 'move_backlog_task', 'set_story_points'],
    'projects',
  ),
  s(
    '/projects/:id/sprints',
    { en: 'Sprints', ar: 'السبرنتات' },
    {
      en: 'Short periods of work, usually two weeks: put tasks in a sprint from the backlog, start it, then close it and choose where unfinished tasks go.',
      ar: 'فترات شغل قصيرة، غالبًا أسبوعين: حط التاسكات في السبرنت من قائمة الانتظار، ابدأه، وفي الآخر اقفله واختار اللي مخلصش يروح فين.',
    },
    ['list_sprints', 'create_sprint', 'start_sprint', 'close_sprint'],
    'projects',
  ),
  s(
    '/projects/:id/procedure',
    { en: 'Project work', ar: 'عمل المشروع' },
    {
      en: 'The procedure stages (S1..S12, C1, M1 and the project’s own X1, X2...) and gates (G1..G3) beside their tasks: start a stage, tick its criteria, link outputs, complete or reopen it, approve a gate or send it back, or add stages the project needs.',
      ar: 'مراحل الإجراء (S1..S12 وC1 وM1 ومراحل المشروع الخاصة X1 وX2...) والبوابات (G1..G3) جنب تاسكاتها: ابدأ المرحلة، علّم معاييرها، اربط مخرجاتها، اقفلها أو افتحها تاني، اعتمد البوابة أو رجّعها، أو ضيف مراحل المشروع محتاجها.',
    },
    [
      'get_project_procedure',
      'get_project_procedure_progress',
      'start_procedure_stage',
      'check_stage_criterion',
      'link_stage_output',
      'complete_procedure_stage',
      'reopen_procedure_stage',
      'decide_procedure_gate',
      'prepare_project_plan',
      'suggest_procedure_stages',
      'add_procedure_stages',
    ],
    'procedures',
  ),
  s(
    '/projects/:id/profile',
    { en: 'Project profile', ar: 'ملف المشروع' },
    {
      en: 'Environments and their test accounts, and the structure, logic, environment links and marketing of the project: from the stages, or added by hand.',
      ar: 'البيئات وحسابات الاختبار بتاعتها، والهيكل والمنطق وروابط البيئات والتسويق للمشروع: من المراحل أو مضافة يدوي.',
    },
    [
      'get_project_profile',
      'add_profile_item',
      'update_profile_item',
      'remove_profile_item',
      'list_project_environments',
      'create_project_environment',
    ],
    'projects',
  ),
  s(
    '/projects/:id/files',
    { en: 'Project files', ar: 'ملفات المشروع' },
    { en: 'Files and deliverable versions of the project.', ar: 'ملفات المشروع ونسخ المخرجات.' },
    [
      'list_files',
      'get_file',
      'get_file_download_link',
      'list_deliverable_versions',
      'delete_file',
    ],
    'projects',
  ),
  s(
    '/projects/:id/budget',
    { en: 'Project budget', ar: 'ميزانية المشروع' },
    { en: 'Budget lines and expenses of the project.', ar: 'بنود ميزانية المشروع ومصروفاته.' },
    ['get_project_budget', 'create_budget_line', 'log_budget_expense', 'list_budget_expenses'],
    'projects',
  ),
  s(
    '/projects/:id/risks',
    { en: 'Risks and change requests', ar: 'المخاطر وطلبات التغيير' },
    {
      en: 'The risk register and the change requests of the project.',
      ar: 'سجل مخاطر المشروع وطلبات التغيير بتاعته.',
    },
    [
      'list_risks',
      'create_risk',
      'list_change_requests',
      'create_change_request',
      'submit_change_request',
    ],
    'projects',
  ),
  s(
    '/projects/:id/settings',
    { en: 'Project settings', ar: 'إعدادات المشروع' },
    {
      en: 'Members, custom fields and project details.',
      ar: 'الأعضاء والحقول المخصصة وتفاصيل المشروع.',
    },
    ['list_project_members', 'add_project_member', 'list_custom_fields', 'update_project'],
    'projects',
  ),
  s(
    '/projects/:id/report',
    { en: 'Full project report', ar: 'تقرير المشروع الكامل' },
    {
      en: 'Every detail of the project on one page: stages, tasks, milestones, sprints, risks, budget, team and files. Download it as Excel or save it as PDF.',
      ar: 'كل تفاصيل المشروع في صفحة واحدة: المراحل والتاسكات والمعالم والسبرنتات والمخاطر والميزانية والفريق والملفات. نزّله Excel أو احفظه PDF.',
    },
    ['analyze_project', 'get_project', 'list_tasks', 'list_risks', 'get_project_budget'],
    'projects',
  ),
  s(
    '/automation/new',
    { en: 'New automation', ar: 'أتمتة جديدة' },
    {
      en: 'Write what should happen in your own words and AI builds a draft, or build it step by step. Nothing runs until you turn it on.',
      ar: 'اكتب اللي عايزه يحصل بكلامك والذكاء الاصطناعي يبني مسودة، أو ابنيها خطوة بخطوة. مفيش حاجة بتشتغل قبل ما تشغّلها.',
    },
    [
      'describe_automation_workflow',
      'list_automation_actions',
      'create_automation_workflow',
      'publish_automation_workflow',
      'enable_automation_workflow',
    ],
    'page/automation',
  ),
  s(
    '/projects/new',
    { en: 'New project', ar: 'مشروع جديد' },
    {
      en: 'Create a project with its client name and files, optionally from a template; AI can recommend a delivery procedure, and a starting plan can be added.',
      ar: 'اعمل مشروع جديد باسم العميل وملفاته، ممكن من قالب؛ والذكاء الاصطناعي ممكن يرشّح إجراء التسليم، وتقدر تضيف خطة بداية جاهزة.',
    },
    [
      'create_project',
      'list_project_templates',
      'recommend_procedure_templates',
      'prepare_project_plan',
    ],
    'projects',
  ),
  s(
    '/tasks/:id',
    { en: 'Task', ar: 'التاسك' },
    {
      en: 'One task: details, checklist, comments, time, dependencies; submit it for review or move its status.',
      ar: 'تاسك واحد: التفاصيل، الشيك ليست، التعليقات، الوقت، الاعتماديات؛ سلّمه للمراجعة أو غيّر حالته.',
    },
    [
      'get_task',
      'update_task',
      'submit_task',
      'transition_task',
      'list_task_checklist',
      'list_comments',
      'add_comment',
      'log_time',
    ],
    'tasks',
  ),
  s(
    '/approvals/requests/:id',
    { en: 'Approval request', ar: 'طلب الموافقة' },
    {
      en: 'One approval request with its steps; approve, request changes or reject your step.',
      ar: 'طلب موافقة واحد بخطواته؛ وافق أو اطلب تعديلات أو ارفض خطوتك.',
    },
    ['get_approval_request', 'decide_approval', 'cancel_approval_request'],
    'page/approvals',
  ),
  s(
    '/approvals/mine',
    { en: 'My requests', ar: 'طلباتي' },
    { en: 'Approval requests you submitted.', ar: 'طلبات الموافقة اللي انت قدمتها.' },
    ['list_approval_requests', 'request_approval', 'cancel_approval_request'],
    'page/approvals',
  ),
  s(
    '/approvals/delegations',
    { en: 'Delegations', ar: 'التفويضات' },
    {
      en: 'Let someone decide your approvals while you are away.',
      ar: 'خلي حد يقرر موافقاتك وانت مش موجود.',
    },
    ['list_approval_delegations', 'create_approval_delegation', 'revoke_approval_delegation'],
    'page/approvals',
  ),
  s(
    '/approvals/templates/:id',
    { en: 'Approval template', ar: 'قالب الموافقة' },
    {
      en: 'The steps and approvers of one approval template.',
      ar: 'خطوات ومعتمدين قالب موافقة واحد.',
    },
    ['get_approval_template', 'create_approval_template_version'],
    'page/approvals',
  ),
  s(
    '/me/time',
    { en: 'My time', ar: 'وقتي' },
    { en: 'Your timer and time entries.', ar: 'المؤقت بتاعك وتسجيلات الوقت.' },
    ['get_running_timer', 'start_timer', 'stop_timer', 'list_time_entries', 'log_time'],
    'page/time',
  ),
  s(
    '/me/timesheets/:id',
    { en: 'Timesheet', ar: 'جدول الوقت' },
    {
      en: 'One weekly timesheet; submit or withdraw it.',
      ar: 'جدول وقت أسبوعي واحد؛ سلّمه أو اسحبه.',
    },
    ['get_timesheet', 'submit_timesheet', 'withdraw_timesheet'],
    'page/time',
  ),
  s(
    '/me/timesheets/review',
    { en: 'Timesheet review', ar: 'مراجعة جداول الوقت' },
    {
      en: 'Timesheets of your team waiting for review.',
      ar: 'جداول وقت فريقك اللي مستنية مراجعة.',
    },
    ['review_timesheets', 'get_timesheet', 'reopen_timesheet'],
    'page/time',
  ),
  s(
    '/me/report',
    { en: 'My daily report', ar: 'تقريري اليومي' },
    { en: 'Write today’s daily report.', ar: 'اكتب تقرير النهارده.' },
    ['get_my_daily_report', 'save_my_daily_report'],
    'daily',
  ),
  s(
    '/me/team-reports',
    { en: 'Team reports', ar: 'تقارير الفريق' },
    { en: 'Daily reports of your team.', ar: 'التقارير اليومية لفريقك.' },
    ['get_team_daily_reports'],
    'daily',
  ),
  s(
    '/me/projects',
    { en: 'My projects', ar: 'مشاريعي' },
    { en: 'Projects you are a member of.', ar: 'المشاريع اللي انت عضو فيها.' },
    ['list_my_projects'],
    'page/mywork',
  ),
  s(
    '/me/goals',
    { en: 'My goals', ar: 'أهدافي' },
    { en: 'Goals you own or contribute to.', ar: 'الأهداف اللي بتاعتك أو بتشارك فيها.' },
    ['list_my_goals'],
    'page/goals',
  ),
  s(
    '/me/documents',
    { en: 'My documents', ar: 'مستنداتي' },
    { en: 'Documents shared with you.', ar: 'المستندات اللي اتشاركت معاك.' },
    ['list_my_documents'],
    'page/mywork',
  ),
  s(
    '/goals/:id',
    { en: 'Goal', ar: 'الهدف' },
    { en: 'One goal with its key results and progress.', ar: 'هدف واحد بنتائجه الرئيسية وتقدمه.' },
    [],
    'page/goals',
  ),
  s(
    '/knowledge/:id',
    { en: 'Knowledge page', ar: 'صفحة المعرفة' },
    { en: 'One page of the knowledge base.', ar: 'صفحة واحدة من قاعدة المعرفة.' },
    ['search'],
    'page/knowledge',
  ),
  s(
    '/studio/content/:id',
    { en: 'Content post', ar: 'منشور محتوى' },
    {
      en: 'One Studio post: its variants per channel, approval and publishing schedule.',
      ar: 'منشور واحد في الاستوديو: نسخه لكل قناة، الموافقة عليه وموعد نشره.',
    },
    [],
    'studio',
  ),
  s(
    '/studio/brands/:id',
    { en: 'Brand', ar: 'البراند' },
    { en: 'One brand: voice, accounts and content.', ar: 'براند واحد: أسلوبه وحساباته ومحتواه.' },
    [],
    'studio',
  ),
  s(
    '/studio/campaigns/:id',
    { en: 'Campaign', ar: 'الحملة' },
    { en: 'One Studio campaign and its posts.', ar: 'حملة واحدة في الاستوديو ومنشوراتها.' },
    [],
    'studio',
  ),
  s(
    '/studio/plan',
    { en: 'Content plan', ar: 'خطة المحتوى' },
    {
      en: 'The monthly plan of social posts, for the company and per project: table and calendar, publishing marks, rating and numbers.',
      ar: 'الخطة الشهرية لمنشورات التواصل، للشركة ولكل مشروع: جدول وتقويم، وعلامات النشر، والتقييم والأرقام.',
    },
    ['list_content_plan_posts', 'create_content_plan_post', 'update_content_plan_post'],
    'studio',
  ),
  s(
    '/studio/plan/ideas',
    { en: 'Idea bank', ar: 'بنك الأفكار' },
    {
      en: 'Ideas without a date; an idea becomes a post of the content plan.',
      ar: 'أفكار بلا تاريخ، وتتحول الفكرة إلى منشور في خطة المحتوى.',
    },
    ['list_content_plan_ideas', 'create_content_plan_idea', 'convert_content_plan_idea'],
    'studio',
  ),
  s(
    '/studio/plan/import',
    { en: 'Import a sheet', ar: 'استيراد جدول' },
    {
      en: 'Bring posts in from Excel or CSV: match columns, review rows, confirm, undo.',
      ar: 'إدخال المنشورات من Excel أو CSV: مطابقة الأعمدة ومراجعة الصفوف والتأكيد والتراجع.',
    },
    ['start_content_plan_import', 'preview_content_plan_import', 'undo_content_plan_import'],
    'studio',
  ),
  s(
    '/admin/procedures/:id',
    { en: 'Procedure template', ar: 'قالب الإجراء' },
    {
      en: 'Edit a procedure template (stages, gates, criteria) and publish it.',
      ar: 'عدّل قالب إجراء (المراحل، البوابات، المعايير) وانشره.',
    },
    ['get_procedure_template', 'save_procedure_template_draft', 'publish_procedure_template'],
    'procedures',
  ),
];

/** Tools of the sidebar pages (guide page entries, by navId). */
export const PAGE_TOOLS: Readonly<Record<string, string[]>> = {
  home: ['list_my_tasks', 'list_my_approvals', 'get_running_timer'],
  mywork: ['list_my_tasks', 'list_my_projects', 'list_time_entries', 'get_my_daily_report'],
  projects: ['list_projects', 'get_project', 'create_project'],
  approvals: ['list_my_approvals', 'decide_approval', 'list_approval_requests', 'request_approval'],
  time: ['list_my_timesheets', 'get_my_timesheet_period', 'submit_timesheet', 'log_time'],
  knowledge: ['search'],
  files: ['list_files', 'get_file'],
  studio: ['list_files', 'get_file', 'get_file_download_link', 'delete_file'],
  workload: ['get_workload', 'update_task'],
  reports: ['list_report_types', 'run_report', 'export_report'],
  goals: ['list_objectives', 'create_objective', 'update_objective', 'check_in_key_result'],
  automation: [
    'describe_automation_workflow',
    'list_automation_workflows',
    'publish_automation_workflow',
    'enable_automation_workflow',
  ],
  procedures: ['list_procedure_templates', 'get_procedure_template', 'copy_procedure_template'],
};

export interface PageMatch {
  path: string;
  name: L;
  what: L;
  tools: string[];
  topic: string;
  /** Values of the dynamic segments, e.g. `{ id: '...' }`. */
  params: Record<string, string>;
}

/** The path part of a pasted Plane URL or path (`https://plan.example.com/projects/x?tab=1` -> `/projects/x`). */
export function pathOf(urlOrPath: string): string {
  let p = urlOrPath.trim();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) p = new URL(p).pathname;
  } catch {
    // not a URL: treat as a path
  }
  p = p.replace(/[?#].*$/, '');
  p = `/${p.replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
  return p.replace(/^\/api\/v1(?=\/)/, '');
}

function matchPattern(pattern: string, path: string): Record<string, string> | undefined {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const seg = a[i]!;
    if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(b[i]!);
    else if (seg !== b[i]!.toLowerCase()) return undefined;
  }
  return params;
}

/**
 * Which Plane screen a URL or path is: an exact screen (static segments beat dynamic ones), else the guide page entry
 * whose path is the longest prefix of it, else the page entry of the same area (`/studio/queue` -> Studio).
 */
export function matchPage(urlOrPath: string): PageMatch | undefined {
  const path = pathOf(urlOrPath);
  const exact = [...SCREENS]
    .map((sc) => ({ sc, params: matchPattern(sc.path, path) }))
    .filter((m) => m.params)
    .sort((x, y) => Object.keys(x.params!).length - Object.keys(y.params!).length)[0];
  if (exact) return { ...exact.sc, params: exact.params! };
  const lower = path.toLowerCase();
  const first = (p: string): string => p.split('/')[1] ?? '';
  const entry =
    [...PAGE_ENTRIES]
      .filter((p) => lower === p.where || lower.startsWith(`${p.where}/`))
      .sort((x, y) => y.where.length - x.where.length)[0] ??
    // Another tab of the same area (`/studio/queue` -> Studio, `/me/leave` -> My work).
    PAGE_ENTRIES.find((p) => first(p.where) === first(lower));
  if (!entry) return undefined;
  return {
    path: entry.where,
    name: entry.name,
    what: entry.what,
    tools: PAGE_TOOLS[entry.navId] ?? [],
    topic: `page/${entry.navId}`,
    params: {},
  };
}
