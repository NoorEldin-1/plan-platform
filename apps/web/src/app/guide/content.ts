/**
 * The PLAN user guide (public page at /guide), in English and Arabic.
 *
 * RULE: every change to the platform that a user can see (a new page, a renamed button, a new
 * status, a changed permission, a new step in a flow) must update this file in the same PR.
 * `guide.test.ts` fails when a sidebar page has no entry here, as a reminder.
 */

export type Lang = 'en' | 'ar';
export interface L {
  en: string;
  ar: string;
}

export type RoleKey =
  | 'owner'
  | 'executive'
  | 'department_manager'
  | 'project_manager'
  | 'team_lead'
  | 'employee'
  | 'marketing_manager'
  | 'creator_designer'
  | 'publisher'
  | 'client';

export type Tone = 'gray' | 'blue' | 'amber' | 'violet' | 'green' | 'red' | 'teal';

export type Block =
  | { kind: 'p'; text: L; roles?: RoleKey[]; link?: string }
  | { kind: 'steps'; title: L; items: L[]; roles?: RoleKey[]; link?: string }
  | { kind: 'list'; title?: L; items: L[]; roles?: RoleKey[]; link?: string }
  | { kind: 'note'; tone: 'tip' | 'warn'; text: L; roles?: RoleKey[] }
  | { kind: 'flow'; title: L; states: { label: L; tone: Tone; hint: L }[]; roles?: RoleKey[] }
  | { kind: 'pages'; items: PageEntry[] }
  | { kind: 'faq'; items: { q: L; a: L; roles?: RoleKey[] }[] };

export interface PageEntry {
  /** Matches the sidebar item id in lib/nav.ts (checked by guide.test.ts). */
  navId: string;
  name: L;
  where: string;
  what: L;
  who: L;
  roles: RoleKey[];
}

export interface Section {
  id: string;
  title: L;
  intro: L;
  /** Omit = for everyone. */
  roles?: RoleKey[];
  blocks: Block[];
}

export interface RoleInfo {
  key: RoleKey;
  name: L;
  short: L;
  does: L[];
  cannot: L[];
}

export const GUIDE_UPDATED = '2026-12-16';

const STAFF: RoleKey[] = [
  'owner',
  'executive',
  'department_manager',
  'project_manager',
  'team_lead',
  'employee',
  'marketing_manager',
  'creator_designer',
  'publisher',
];
const MANAGERS: RoleKey[] = ['owner', 'department_manager', 'project_manager', 'team_lead'];
const DOERS: RoleKey[] = [
  'employee',
  'creator_designer',
  'team_lead',
  'project_manager',
  'department_manager',
  'marketing_manager',
];

export const UI: Record<string, L> = {
  title: { en: 'PLAN user guide', ar: 'دليل استخدام PLAN' },
  lead: {
    en: 'Everything the team needs to work in PLAN: who does what, every page, and every step of a task from start to finish. Pick your role to see only what applies to you.',
    ar: 'كل ما يحتاجه الفريق للعمل على PLAN: مين بيعمل إيه، كل صفحة، وكل خطوة في التاسك من أولها لآخرها. اختر دورك عشان تشوف اللي يخصك بس.',
  },
  pickRole: { en: 'I am a…', ar: 'أنا…' },
  everyone: { en: 'Show everything', ar: 'اعرض الكل' },
  filtered: {
    en: 'Showing what applies to: ',
    ar: 'معروض اللي يخص: ',
  },
  contents: { en: 'On this page', ar: 'في الصفحة دي' },
  updated: { en: 'Last updated', ar: 'آخر تحديث' },
  openApp: { en: 'Open PLAN', ar: 'افتح PLAN' },
  language: { en: 'العربية', ar: 'English' },
  theme: { en: 'Switch theme', ar: 'تغيير المظهر' },
  does: { en: 'What you do', ar: 'اللي بتعمله' },
  cannot: { en: 'What you can’t do', ar: 'اللي مش من صلاحيتك' },
  where: { en: 'Where', ar: 'المكان' },
  who: { en: 'Who sees it', ar: 'مين بيشوفها' },
  forRoles: { en: 'For', ar: 'لـ' },
  nothing: {
    en: 'Nothing in this section applies to this role.',
    ar: 'مفيش حاجة في القسم ده تخص الدور ده.',
  },
  roleHelp: {
    en: 'Not sure which role you have? Open the menu under your name at the top of PLAN: your role is written under your name.',
    ar: 'مش متأكد دورك إيه؟ دورك مكتوب تحت اسمك فوق على يمين أو شمال الشاشة في PLAN.',
  },
};

export const ROLES: RoleInfo[] = [
  {
    key: 'owner',
    name: { en: 'Owner', ar: 'المالك' },
    short: { en: 'Runs the whole organization.', ar: 'مسؤول عن المؤسسة كلها.' },
    does: [
      { en: 'Has every permission in the organization.', ar: 'معاه كل الصلاحيات في المؤسسة.' },
      {
        en: 'Invites people, creates departments and teams, and gives roles.',
        ar: 'بيدعو الناس، وبيعمل الأقسام والفرق، وبيدّي الأدوار.',
      },
      {
        en: 'Sets organization settings, integrations and AI policy from Admin.',
        ar: 'بيظبط إعدادات المؤسسة والربط مع الأنظمة التانية وسياسة الذكاء الاصطناعي من الإدارة.',
      },
      {
        en: 'Can review and close any task, and sees every report.',
        ar: 'يقدر يراجع ويقفل أي تاسك، وبيشوف كل التقارير.',
      },
    ],
    cannot: [
      {
        en: 'Approve their own request when a workflow forbids self-approval.',
        ar: 'يوافق على طلب هو اللي قدمه، لو الإجراء بيمنع الموافقة على النفس.',
      },
    ],
  },
  {
    key: 'executive',
    name: { en: 'Executive', ar: 'مدير تنفيذي' },
    short: {
      en: 'Follows results and decides on approvals.',
      ar: 'بيتابع النتايج وبياخد قرار في الموافقات.',
    },
    does: [
      {
        en: 'Reads every project, task and file, and comments.',
        ar: 'بيقرا كل المشاريع والتاسكات والملفات، وبيعلّق.',
      },
      {
        en: 'Approves or rejects approval requests.',
        ar: 'بيوافق أو بيرفض طلبات الموافقة.',
      },
      {
        en: 'Opens the Executive dashboard, Reports and Goals, and exports reports.',
        ar: 'بيفتح لوحة المدير التنفيذي والتقارير والأهداف، وبيصدّر التقارير.',
      },
    ],
    cannot: [
      {
        en: 'Create or edit tasks and projects.',
        ar: 'يعمل أو يعدّل تاسكات أو مشاريع.',
      },
      { en: 'Manage members or roles.', ar: 'يدير الأعضاء أو الأدوار.' },
    ],
  },
  {
    key: 'department_manager',
    name: { en: 'Department manager', ar: 'مدير قسم' },
    short: { en: 'Runs one department and its people.', ar: 'مسؤول عن قسم وناسه.' },
    does: [
      {
        en: 'Creates and edits projects, tasks and teams in their department.',
        ar: 'بيعمل ويعدّل المشاريع والتاسكات والفرق في قسمه.',
      },
      {
        en: 'Invites people, changes their department, and gives roles inside the department.',
        ar: 'بيدعو ناس، وبيغيّر قسمهم، وبيدّيهم أدوار جوه القسم.',
      },
      {
        en: 'Reviews submitted work and closes tasks.',
        ar: 'بيراجع الشغل المسلَّم وبيقفل التاسكات.',
      },
      {
        en: 'Approves timesheets and reads the team’s daily reports and workload.',
        ar: 'بيوافق على جداول الوقت، وبيقرا التقارير اليومية للفريق وعبء الشغل.',
      },
    ],
    cannot: [
      {
        en: 'Change organization settings or see the audit log.',
        ar: 'يغيّر إعدادات المؤسسة أو يشوف سجل التدقيق.',
      },
    ],
  },
  {
    key: 'project_manager',
    name: { en: 'Project manager', ar: 'مدير مشروع' },
    short: { en: 'Runs the projects given to them.', ar: 'مسؤول عن المشاريع اللي معاه.' },
    does: [
      {
        en: 'Edits the project, its members, budget and deadline.',
        ar: 'بيعدّل المشروع وأعضاءه وميزانيته وميعاده.',
      },
      {
        en: 'Creates tasks, assigns them, and reviews the work.',
        ar: 'بيعمل التاسكات ويوزعها ويراجع الشغل.',
      },
      {
        en: 'Marks the project as delivered and gives the client access to the portal.',
        ar: 'بيعلّم المشروع إنه اتسلّم، وبيدّي العميل دخول على بوابة العملاء.',
      },
      {
        en: 'Approves timesheets of the project’s people.',
        ar: 'بيوافق على جداول وقت ناس المشروع.',
      },
    ],
    cannot: [
      {
        en: 'Create new projects (a department manager or owner does).',
        ar: 'يعمل مشروع جديد (ده دور مدير القسم أو المالك).',
      },
      { en: 'Manage departments.', ar: 'يدير الأقسام.' },
    ],
  },
  {
    key: 'team_lead',
    name: { en: 'Team lead / QA reviewer', ar: 'قائد فريق / مراجع جودة' },
    short: {
      en: 'Checks the team’s work before it closes.',
      ar: 'بيراجع شغل الفريق قبل ما يتقفل.',
    },
    does: [
      {
        en: 'Creates and assigns tasks, and reviews submitted work.',
        ar: 'بيعمل التاسكات ويوزعها، وبيراجع الشغل المسلَّم.',
      },
      {
        en: 'Completes a task or sends it back with “Request changes”.',
        ar: 'بيقفل التاسك أو بيرجّعه بـ “طلب تعديلات”.',
      },
      {
        en: 'Reads the team’s daily reports and workload.',
        ar: 'بيقرا التقارير اليومية للفريق وعبء الشغل.',
      },
    ],
    cannot: [
      { en: 'Edit project settings or budget.', ar: 'يعدّل إعدادات المشروع أو ميزانيته.' },
      { en: 'Manage members.', ar: 'يدير الأعضاء.' },
    ],
  },
  {
    key: 'employee',
    name: { en: 'Employee', ar: 'موظف' },
    short: { en: 'Does the tasks assigned to them.', ar: 'بيشتغل على التاسكات اللي متوزعة عليه.' },
    does: [
      {
        en: 'Works only on tasks they are assigned to: starts them, uploads the work, and submits for review.',
        ar: 'بيشتغل على التاسكات اللي عليه بس: بيبدأها، وبيرفع الشغل، وبيسلّمه للمراجعة.',
      },
      { en: 'Comments and attaches files.', ar: 'بيعلّق وبيرفع ملفات.' },
      {
        en: 'Logs time, submits a timesheet, and sends the daily report.',
        ar: 'بيسجّل وقته، وبيسلّم جدول الوقت، وبيبعت التقرير اليومي.',
      },
    ],
    cannot: [
      {
        en: 'Close their own task: a reviewer does that.',
        ar: 'يقفل التاسك بتاعه بنفسه: المراجع هو اللي بيقفله.',
      },
      { en: 'Create projects or assign tasks.', ar: 'يعمل مشاريع أو يوزّع تاسكات.' },
      {
        en: 'Edit tasks they are not assigned to.',
        ar: 'يعدّل تاسك مش متوزع عليه.',
      },
    ],
  },
  {
    key: 'marketing_manager',
    name: { en: 'Marketing manager', ar: 'مدير تسويق' },
    short: {
      en: 'Runs brands, campaigns and content.',
      ar: 'مسؤول عن البراندات والحملات والمحتوى.',
    },
    does: [
      {
        en: 'Manages brands, campaigns and connected social accounts in Studio.',
        ar: 'بيدير البراندات والحملات والحسابات المربوطة في الاستوديو.',
      },
      { en: 'Approves or sends back content.', ar: 'بيوافق على المحتوى أو بيرجّعه.' },
      {
        en: 'Creates and assigns tasks, and reads analytics and reports.',
        ar: 'بيعمل التاسكات ويوزعها، وبيقرا الإحصائيات والتقارير.',
      },
    ],
    cannot: [{ en: 'Manage members or departments.', ar: 'يدير الأعضاء أو الأقسام.' }],
  },
  {
    key: 'creator_designer',
    name: { en: 'Creator / designer', ar: 'صانع محتوى / مصمم' },
    short: { en: 'Makes the content and designs.', ar: 'بيعمل المحتوى والتصميمات.' },
    does: [
      {
        en: 'Writes posts and uploads designs in Studio, then sends them for review.',
        ar: 'بيكتب البوستات ويرفع التصميمات في الاستوديو، وبعدها يبعتها للمراجعة.',
      },
      {
        en: 'Works on assigned tasks the same way an employee does.',
        ar: 'بيشتغل على التاسكات اللي عليه بنفس طريقة الموظف.',
      },
    ],
    cannot: [
      { en: 'Approve, schedule or publish content.', ar: 'يوافق على المحتوى أو يجدوله أو ينشره.' },
    ],
  },
  {
    key: 'publisher',
    name: { en: 'Publisher', ar: 'ناشر' },
    short: {
      en: 'Schedules and publishes approved content.',
      ar: 'بيجدول وينشر المحتوى المتوافق عليه.',
    },
    does: [
      {
        en: 'Schedules approved content in the publishing queue and publishes it.',
        ar: 'بيجدول المحتوى المتوافق عليه في قائمة النشر وبينشره.',
      },
      { en: 'Reads analytics of published posts.', ar: 'بيقرا إحصائيات البوستات المنشورة.' },
    ],
    cannot: [{ en: 'Write or approve content.', ar: 'يكتب المحتوى أو يوافق عليه.' }],
  },
  {
    key: 'client',
    name: { en: 'Client / guest', ar: 'عميل / ضيف' },
    short: {
      en: 'Follows their project from the client portal.',
      ar: 'بيتابع مشروعه من بوابة العملاء.',
    },
    does: [
      {
        en: 'Sees only the projects shared with them, in the client portal.',
        ar: 'بيشوف المشاريع اللي اتشاركت معاه بس، من بوابة العملاء.',
      },
      {
        en: 'Opens shared files, comments, and approves or asks for changes.',
        ar: 'بيفتح الملفات المشتركة، وبيعلّق، وبيوافق أو يطلب تعديلات.',
      },
    ],
    cannot: [
      {
        en: 'See internal tasks, people, time or reports.',
        ar: 'يشوف التاسكات الداخلية أو الناس أو الوقت أو التقارير.',
      },
    ],
  },
];

export const SECTIONS: Section[] = [
  {
    id: 'start',
    title: { en: 'Getting started', ar: 'البداية' },
    intro: {
      en: 'How to get in, and the parts of the screen you will use every day.',
      ar: 'إزاي تدخل، وأجزاء الشاشة اللي هتستخدمها كل يوم.',
    },
    blocks: [
      {
        kind: 'steps',
        title: { en: 'First sign-in', ar: 'أول دخول' },
        link: '/dashboard',
        items: [
          {
            en: 'Open the invitation email and press the link. If you have no email, ask your manager to invite you.',
            ar: 'افتح إيميل الدعوة واضغط على اللينك. لو مجالكش إيميل، اطلب من مديرك يبعتلك دعوة.',
          },
          {
            en: 'Create your password, then sign in at plane.autoaimagix.com.',
            ar: 'اعمل الباسورد بتاعك، وبعدها ادخل على plane.autoaimagix.com.',
          },
          {
            en: 'If you belong to more than one organization, pick the one you want to work in.',
            ar: 'لو انت في أكتر من مؤسسة، اختار اللي عايز تشتغل فيها.',
          },
          {
            en: 'You land on Home (/dashboard): it shows what needs your attention today.',
            ar: 'هتوصل للرئيسية: فيها اللي محتاج انتباهك النهارده.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'The screen', ar: 'أجزاء الشاشة' },
        items: [
          {
            en: 'Sidebar (left in English, right in Arabic): the pages you can open. You only see pages your role allows.',
            ar: 'القائمة الجانبية (يمين في العربي وشمال في الإنجليزي): الصفحات اللي تقدر تفتحها. بتشوف بس الصفحات اللي دورك يسمح بيها.',
          },
          {
            en: 'Search bar at the top: find projects, tasks and people. Press Ctrl+K (⌘K on Mac) to jump to it.',
            ar: 'خانة البحث فوق: دوّر على مشروع أو تاسك أو شخص. اضغط Ctrl+K (أو ⌘K على الماك) عشان توصلها بسرعة.',
          },
          {
            en: 'Globe button: switches between Arabic and English. Moon/sun button: switches dark and light theme.',
            ar: 'زرار الكرة الأرضية: بيبدّل بين العربي والإنجليزي. زرار القمر/الشمس: بيبدّل بين المظهر الغامق والفاتح.',
          },
          {
            en: 'Bell: your notifications (a task assigned to you, a review, a comment, an approval).',
            ar: 'الجرس: الإشعارات (تاسك اتوزع عليك، مراجعة، تعليق، موافقة).',
          },
          {
            en: 'Book button: opens this guide at any time.',
            ar: 'زرار الكتاب: بيفتح الدليل ده في أي وقت.',
          },
          {
            en: 'Your name: opens My account, My work, My timesheet, and Sign out.',
            ar: 'اسمك: بيفتح حسابي، وعملي، وجدول وقتي، وتسجيل الخروج.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Your account', ar: 'حسابك' },
        link: '/account',
        items: [
          {
            en: 'Press your name at the top, then “My account”.',
            ar: 'اضغط على اسمك فوق، وبعدها “حسابي”.',
          },
          {
            en: 'You see your name, email, organization and role.',
            ar: 'هتلاقي اسمك وإيميلك ومؤسستك ودورك.',
          },
          {
            en: 'Change password and turn on two-step verification from the same page.',
            ar: 'من نفس الصفحة تقدر تغيّر الباسورد وتفعّل التحقق بخطوتين.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'Your name and email come from your sign-in account. To change them, ask an admin.',
          ar: 'اسمك وإيميلك جايين من حساب الدخول. لو عايز تغيّرهم، كلّم الأدمن.',
        },
      },
    ],
  },
  {
    id: 'roles',
    title: { en: 'Who does what', ar: 'مين بيعمل إيه' },
    intro: {
      en: 'Every person has a role. The role decides which pages you see and which buttons you can press. Pick your role at the top to filter the whole guide.',
      ar: 'كل شخص ليه دور. الدور بيحدد الصفحات اللي بتشوفها والأزرار اللي تقدر تضغطها. اختار دورك فوق عشان الدليل كله يتفلتر عليه.',
    },
    blocks: [],
  },
  {
    id: 'pages',
    title: { en: 'Every page, explained', ar: 'شرح كل صفحة' },
    intro: {
      en: 'What each page in the sidebar is for, and who can open it.',
      ar: 'كل صفحة في القائمة الجانبية بتعمل إيه، ومين يقدر يفتحها.',
    },
    blocks: [
      {
        kind: 'pages',
        items: [
          {
            navId: 'home',
            name: { en: 'Home', ar: 'الرئيسية' },
            where: '/dashboard',
            what: {
              en: 'Your day at a glance: number of projects, active and overdue tasks, what is waiting for you, today’s daily reports, and blocked tasks.',
              ar: 'يومك في نظرة: عدد المشاريع، التاسكات الشغالة والمتأخرة، اللي مستنيك، التقارير اليومية النهارده، والتاسكات المتعطلة.',
            },
            who: { en: 'Everyone', ar: 'الكل' },
            roles: STAFF,
          },
          {
            navId: 'mywork',
            name: { en: 'My work', ar: 'عملي' },
            where: '/me/tasks',
            what: {
              en: 'Every task assigned to you, plus your calendar, daily report, leave and documents. Start your day here.',
              ar: 'كل التاسكات اللي عليك، ومعاها التقويم والتقرير اليومي والإجازات والمستندات. ابدأ يومك من هنا.',
            },
            who: { en: 'Everyone who works on tasks', ar: 'كل اللي بيشتغل على تاسكات' },
            roles: [...DOERS, 'owner', 'executive'],
          },
          {
            navId: 'projects',
            name: { en: 'Projects', ar: 'المشاريع' },
            where: '/projects',
            what: {
              en: 'All projects you can see. Open one to see its board, list, timeline, files, members and budget.',
              ar: 'كل المشاريع اللي تقدر تشوفها. افتح أي مشروع تلاقي اللوحة والقائمة والجدول الزمني والملفات والأعضاء والميزانية.',
            },
            who: { en: 'All staff', ar: 'كل الموظفين' },
            roles: STAFF,
          },
          {
            navId: 'approvals',
            name: { en: 'Approvals', ar: 'الموافقات' },
            where: '/approvals/inbox',
            what: {
              en: 'Requests waiting for your decision (approve or ask for changes), and requests you sent.',
              ar: 'الطلبات اللي مستنية قرارك (موافقة أو طلب تعديل)، والطلبات اللي انت بعتها.',
            },
            who: {
              en: 'Managers, reviewers, executives and assignees',
              ar: 'المديرين والمراجعين والمدير التنفيذي وأصحاب التاسكات',
            },
            roles: [...MANAGERS, 'executive', 'employee', 'marketing_manager'],
          },
          {
            navId: 'time',
            name: { en: 'Time & workload', ar: 'الوقت والأحمال' },
            where: '/me/timesheets',
            what: {
              en: 'Your weekly timesheet: the hours you logged on each task. Submit it at the end of the week.',
              ar: 'جدول وقتك الأسبوعي: الساعات اللي سجلتها على كل تاسك. سلّمه آخر الأسبوع.',
            },
            who: { en: 'Everyone who logs time', ar: 'كل اللي بيسجّل وقت' },
            roles: [...DOERS, 'owner', 'publisher'],
          },
          {
            navId: 'workload',
            name: { en: 'Workload', ar: 'عبء العمل' },
            where: '/workload',
            what: {
              en: 'How busy each person is this week, so work can be moved from busy people to free ones.',
              ar: 'كل شخص مشغول قد إيه الأسبوع ده، عشان الشغل يتنقل من المشغول للفاضي.',
            },
            who: { en: 'Managers and team leads', ar: 'المديرين وقادة الفرق' },
            roles: [...MANAGERS, 'executive'],
          },
          {
            navId: 'studio',
            name: { en: 'Studio', ar: 'الاستوديو' },
            where: '/studio/dashboard',
            what: {
              en: 'The marketing area: brands, campaigns, content, calendar, publishing queue, inbox and analytics.',
              ar: 'منطقة التسويق: البراندات، والحملات، والمحتوى، والتقويم، وقائمة النشر، والرسائل، والإحصائيات.',
            },
            who: { en: 'Marketing team', ar: 'فريق التسويق' },
            roles: ['owner', 'executive', 'marketing_manager', 'creator_designer', 'publisher'],
          },
          {
            navId: 'executive',
            name: { en: 'Executive dashboard', ar: 'لوحة المدير التنفيذي' },
            where: '/executive',
            what: {
              en: 'The big picture: project health, deadlines at risk, and team load across the organization.',
              ar: 'الصورة الكبيرة: حالة المشاريع، والمواعيد اللي في خطر، وحِمل الفرق في المؤسسة كلها.',
            },
            who: { en: 'Anyone with report access', ar: 'أي حد معاه صلاحية التقارير' },
            roles: [
              'owner',
              'executive',
              'department_manager',
              'project_manager',
              'marketing_manager',
            ],
          },
          {
            navId: 'reports',
            name: { en: 'Reports', ar: 'التقارير' },
            where: '/reports',
            what: {
              en: 'Ready reports on projects, time, tasks and campaigns. Filter them and export.',
              ar: 'تقارير جاهزة عن المشاريع والوقت والتاسكات والحملات. فلترها وصدّرها.',
            },
            who: { en: 'Anyone with report access', ar: 'أي حد معاه صلاحية التقارير' },
            roles: [
              'owner',
              'executive',
              'department_manager',
              'project_manager',
              'marketing_manager',
            ],
          },
          {
            navId: 'goals',
            name: { en: 'Goals', ar: 'الأهداف' },
            where: '/goals',
            what: {
              en: 'Organization goals and how far each one has come.',
              ar: 'أهداف المؤسسة ووصلت لفين.',
            },
            who: {
              en: 'Owner, executives, department managers',
              ar: 'المالك والمدير التنفيذي ومديرين الأقسام',
            },
            roles: ['owner', 'executive', 'department_manager'],
          },
          {
            navId: 'knowledge',
            name: { en: 'Knowledge', ar: 'المعرفة' },
            where: '/knowledge',
            what: {
              en: 'Shared pages: how-tos, policies and team notes.',
              ar: 'صفحات مشتركة: طرق الشغل، والسياسات، وملاحظات الفريق.',
            },
            who: { en: 'Managers and executives', ar: 'المديرين والمدير التنفيذي' },
            roles: ['owner', 'executive', 'department_manager', 'marketing_manager'],
          },
          {
            navId: 'files',
            name: { en: 'Files', ar: 'الملفات' },
            where: '/files',
            what: {
              en: 'Every file uploaded across projects and tasks. Every upload is scanned for viruses before anyone can open it.',
              ar: 'كل الملفات المرفوعة في المشاريع والتاسكات. أي ملف بيتفحص من الفيروسات قبل ما حد يقدر يفتحه.',
            },
            who: { en: 'Managers and executives', ar: 'المديرين والمدير التنفيذي' },
            roles: ['owner', 'executive', 'department_manager', 'marketing_manager'],
          },
          {
            navId: 'automation',
            name: { en: 'Automation', ar: 'الأتمتة' },
            where: '/automation',
            what: {
              en: 'Rules that do work for you, for example “when a task is completed, notify the project manager”. Only shown when turned on for the organization.',
              ar: 'قواعد بتعمل الشغل بدالك، زي “لما تاسك يتقفل، ابعت إشعار لمدير المشروع”. بتظهر بس لو متفعّلة للمؤسسة.',
            },
            who: { en: 'Owner and admins', ar: 'المالك والأدمن' },
            roles: ['owner'],
          },
          {
            navId: 'ai',
            name: { en: 'PLAN assistant', ar: 'مساعد PLAN' },
            where: '/ai',
            what: {
              en: 'An assistant that summarizes, drafts and answers questions about your work. Only shown when turned on for the organization.',
              ar: 'مساعد بيلخّص ويكتب مسودات ويجاوب على أسئلة عن شغلك. بيظهر بس لو متفعّل للمؤسسة.',
            },
            who: { en: 'All staff, when on', ar: 'كل الموظفين، لو متفعّل' },
            roles: STAFF.filter((r) => r !== 'publisher'),
          },
          {
            navId: 'organization',
            name: { en: 'Organization', ar: 'المؤسسة' },
            where: '/organization/members',
            what: {
              en: 'Members, departments, teams, roles and work schedules.',
              ar: 'الأعضاء، والأقسام، والفرق، والأدوار، ومواعيد الشغل.',
            },
            who: { en: 'Owner and department managers', ar: 'المالك ومديرين الأقسام' },
            roles: ['owner', 'department_manager'],
          },
          {
            navId: 'admin',
            name: { en: 'Admin', ar: 'الإدارة' },
            where: '/admin/settings',
            what: {
              en: 'Organization settings, integrations and AI policy.',
              ar: 'إعدادات المؤسسة، والربط مع الأنظمة التانية، وسياسة الذكاء الاصطناعي.',
            },
            who: { en: 'Owner', ar: 'المالك' },
            roles: ['owner'],
          },
          {
            navId: 'audit',
            name: { en: 'Audit log', ar: 'سجل التدقيق' },
            where: '/admin/audit',
            what: {
              en: 'Who did what and when, for every important action.',
              ar: 'مين عمل إيه وامتى، لكل حركة مهمة.',
            },
            who: { en: 'Owner', ar: 'المالك' },
            roles: ['owner'],
          },
          {
            navId: 'legal-holds',
            name: { en: 'Legal holds', ar: 'الحجز القانوني' },
            where: '/admin/legal-holds',
            what: {
              en: 'Locks records so they cannot be deleted while a legal case is open.',
              ar: 'بيقفل بيانات معينة عشان متتمسحش طول ما في قضية قانونية مفتوحة.',
            },
            who: { en: 'Owner', ar: 'المالك' },
            roles: ['owner'],
          },
        ],
      },
    ],
  },
  {
    id: 'tasks',
    title: { en: 'A task from start to finish', ar: 'التاسك من أوله لآخره' },
    intro: {
      en: 'Every task moves through the same statuses. The person doing the work and the person reviewing it each have their own steps.',
      ar: 'كل تاسك بيمشي على نفس الحالات. اللي بيشتغل على التاسك واللي بيراجعه كل واحد ليه خطواته.',
    },
    roles: [...DOERS, 'owner', 'executive'],
    blocks: [
      {
        kind: 'flow',
        title: { en: 'Task statuses', ar: 'حالات التاسك' },
        states: [
          {
            label: { en: 'Backlog', ar: 'مؤجل' },
            tone: 'gray',
            hint: { en: 'Written down, not planned yet', ar: 'متسجل ولسه متخططش' },
          },
          {
            label: { en: 'To Do', ar: 'للتنفيذ' },
            tone: 'gray',
            hint: { en: 'Planned and assigned', ar: 'متخطط ومتوزع' },
          },
          {
            label: { en: 'In Progress', ar: 'قيد التنفيذ' },
            tone: 'blue',
            hint: { en: 'Someone is working on it', ar: 'حد شغال عليه' },
          },
          {
            label: { en: 'Submitted', ar: 'تم التسليم' },
            tone: 'violet',
            hint: { en: 'Work handed in with files', ar: 'الشغل اتسلّم بالملفات' },
          },
          {
            label: { en: 'In Review', ar: 'قيد المراجعة' },
            tone: 'amber',
            hint: { en: 'Reviewer is checking it', ar: 'المراجع بيشيك عليه' },
          },
          {
            label: { en: 'Completed', ar: 'مكتمل' },
            tone: 'green',
            hint: { en: 'Accepted and closed', ar: 'اتقبل واتقفل' },
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Side statuses', ar: 'حالات جانبية' },
        items: [
          {
            en: 'Changes Requested: the reviewer sent it back. Read the comment, fix it, and submit again.',
            ar: 'مطلوب تعديلات: المراجع رجّعه. اقرا التعليق، عدّل، وسلّم تاني.',
          },
          {
            en: 'Blocked: something stops the work (waiting for a person, a file, a decision). It shows on Home under “Blockers needing attention”.',
            ar: 'متعطل: في حاجة موقفة الشغل (مستني شخص، أو ملف، أو قرار). بيظهر في الرئيسية تحت “عوائق محتاجة انتباه”.',
          },
          {
            en: 'Pending Approval: waiting for a manager or client to approve.',
            ar: 'في انتظار الموافقة: مستني مدير أو عميل يوافق.',
          },
          { en: 'Cancelled: no longer needed.', ar: 'ملغي: مبقاش مطلوب.' },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'If you do the work', ar: 'لو انت اللي بتشتغل' },
        link: '/me/tasks',
        roles: DOERS,
        items: [
          {
            en: 'Open My work and press the task.',
            ar: 'افتح “عملي” واضغط على التاسك.',
          },
          {
            en: 'Press “Move to” and pick “Start work” so the task becomes In Progress.',
            ar: 'اضغط “نقل إلى” واختار “بدء العمل” عشان التاسك يبقى قيد التنفيذ.',
          },
          {
            en: 'Log the time you spend from the timer on the task.',
            ar: 'سجّل الوقت اللي بتاخده من التايمر اللي في التاسك.',
          },
          {
            en: 'If you get stuck, press “Move to” → “Block” and write why. When it is solved, press “Unblock”.',
            ar: 'لو اتعطلت، اضغط “نقل إلى” ثم “تعليق” واكتب السبب. ولما تتحل اضغط “رفع التعليق”.',
          },
          {
            en: 'When you finish, press “Submit for review”, upload your files, and add a short note.',
            ar: 'لما تخلص، اضغط “تسليم للمراجعة”، وارفع ملفاتك، واكتب ملاحظة قصيرة.',
          },
          {
            en: 'Wait until the file shows as checked. Each submission is saved as a numbered revision.',
            ar: 'استنى لحد ما الملف يظهر إنه اتفحص. كل تسليم بيتحفظ كنسخة مترقّمة.',
          },
          {
            en: 'If it comes back as Changes Requested, read the comment, fix, and submit again.',
            ar: 'لو رجع “مطلوب تعديلات”، اقرا التعليق، وعدّل، وسلّم تاني.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'If you review the work', ar: 'لو انت اللي بتراجع' },
        link: '/approvals/inbox',
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead'],
        items: [
          {
            en: 'Open Approvals or the task from the notification.',
            ar: 'افتح الموافقات، أو افتح التاسك من الإشعار.',
          },
          {
            en: 'Open the submitted files and read the note.',
            ar: 'افتح الملفات المسلّمة واقرا الملاحظة.',
          },
          {
            en: 'Press “Move to” and pick “Start review”: the task becomes In Review.',
            ar: 'اضغط “نقل إلى” واختار “بدء المراجعة”: التاسك يبقى قيد المراجعة.',
          },
          {
            en: 'If it is good, press “Move to” then “Complete task”.',
            ar: 'لو كويس، اضغط “نقل إلى” وبعدها “إكمال المهمة”.',
          },
          {
            en: 'If not, press “Request changes” and write exactly what to fix.',
            ar: 'لو محتاج تعديل، اضغط “طلب تعديلات” واكتب بالظبط إيه اللي يتعدّل.',
          },
          {
            en: 'If the task needs a manager’s or client’s sign-off after your review, pick “Pass review to approval” instead: it becomes Pending Approval and the approver finds it in Approvals.',
            ar: 'لو التاسك محتاج اعتماد من مدير أو عميل بعد مراجعتك، اختار “تمرير المراجعة للاعتماد”: يبقى في انتظار الموافقة، واللي هيعتمده هيلاقيه في الموافقات.',
          },
          {
            en: 'A completed task can be opened again with “Reopen” if something was missed.',
            ar: 'التاسك المكتمل يتفتح تاني بـ “إعادة فتح” لو في حاجة اتنسيت.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        roles: DOERS,
        text: {
          en: 'There is no “Approve” button on a task. Review happens from the “Move to” menu: Start review, then Complete task or Request changes.',
          ar: 'مفيش زرار اسمه “موافقة” على التاسك. المراجعة كلها من قائمة “نقل إلى”: بدء المراجعة، وبعدها إكمال المهمة أو طلب تعديلات.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Creating and assigning a task', ar: 'إزاي تعمل تاسك وتوزعه' },
        link: '/projects',
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead', 'marketing_manager'],
        items: [
          {
            en: 'Open the project, then press “New task” (top of the board or list).',
            ar: 'افتح المشروع، واضغط “مهمة جديدة” (فوق اللوحة أو القائمة).',
          },
          {
            en: 'Write a clear title and what “done” means in the description.',
            ar: 'اكتب عنوان واضح، واكتب في الوصف يعني إيه التاسك خلص.',
          },
          {
            en: 'Pick the assignee, the reviewer, the priority and the due date.',
            ar: 'اختار مين هيشتغل عليه، ومين هيراجعه، والأولوية، والميعاد.',
          },
          {
            en: 'Save. The assignee gets a notification and sees it in My work.',
            ar: 'احفظ. اللي اتوزع عليه هيوصله إشعار ويلاقيه في “عملي”.',
          },
        ],
      },
    ],
  },
  {
    id: 'projects',
    title: { en: 'Projects', ar: 'المشاريع' },
    intro: {
      en: 'A project groups tasks, people, files and a budget under one deadline.',
      ar: 'المشروع بيجمع التاسكات والناس والملفات والميزانية تحت ميعاد واحد.',
    },
    roles: STAFF,
    blocks: [
      {
        kind: 'flow',
        title: { en: 'Project statuses', ar: 'حالات المشروع' },
        states: [
          {
            label: { en: 'Draft', ar: 'مسودة' },
            tone: 'gray',
            hint: { en: 'Being prepared', ar: 'بيتجهز' },
          },
          {
            label: { en: 'Active', ar: 'نشط' },
            tone: 'green',
            hint: { en: 'Work is running', ar: 'الشغل ماشي' },
          },
          {
            label: { en: 'On hold', ar: 'متوقف مؤقتًا' },
            tone: 'amber',
            hint: { en: 'Paused', ar: 'واقف مؤقتًا' },
          },
          {
            label: { en: 'Delivered', ar: 'تم التسليم' },
            tone: 'blue',
            hint: { en: 'Handed to the client', ar: 'اتسلّم للعميل' },
          },
          {
            label: { en: 'Archived', ar: 'مؤرشف' },
            tone: 'gray',
            hint: { en: 'Closed, read-only', ar: 'مقفول، للقراءة بس' },
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Starting a project', ar: 'إزاي تبدأ مشروع' },
        link: '/projects',
        roles: ['owner', 'department_manager'],
        items: [
          {
            en: 'Press “Create project” on Home or Projects.',
            ar: 'اضغط “إنشاء المشروع” من الرئيسية أو المشاريع.',
          },
          {
            en: 'Fill in the name, short code, department, manager, client and deadline.',
            ar: 'املا الاسم، والكود المختصر، والقسم، والمدير، والعميل، والميعاد.',
          },
          {
            en: 'Add members from the project’s Members tab and give each the right role.',
            ar: 'ضيف الأعضاء من تبويب الأعضاء في المشروع، وادّي كل واحد الدور المناسب.',
          },
          {
            en: 'Move it from Draft to Active when work starts.',
            ar: 'حوّله من مسودة لنشط لما الشغل يبدأ.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Inside a project', ar: 'جوه المشروع' },
        items: [
          {
            en: 'Board: tasks as cards in columns by status.',
            ar: 'اللوحة: التاسكات كروت في أعمدة حسب الحالة.',
          },
          {
            en: 'List: the same tasks as a table you can sort and filter.',
            ar: 'القائمة: نفس التاسكات في جدول تقدر ترتبه وتفلتره.',
          },
          {
            en: 'Timeline: tasks on a calendar by date.',
            ar: 'الجدول الزمني: التاسكات على تقويم حسب التاريخ.',
          },
          {
            en: 'Files: everything uploaded to the project.',
            ar: 'الملفات: كل اللي اترفع على المشروع.',
          },
          {
            en: 'Budget: planned against spent (managers only).',
            ar: 'الميزانية: المخطط قصاد المصروف (للمديرين بس).',
          },
        ],
      },
    ],
  },
  {
    id: 'daily',
    title: { en: 'Daily report, time and leave', ar: 'التقرير اليومي والوقت والإجازات' },
    intro: {
      en: 'Small routines that keep managers informed without meetings.',
      ar: 'عادات صغيرة بتخلي المديرين عارفين اللي بيحصل من غير اجتماعات.',
    },
    roles: STAFF.filter((r) => r !== 'executive'),
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Daily report (every working day)', ar: 'التقرير اليومي (كل يوم شغل)' },
        link: '/me/report',
        items: [
          { en: 'Open My work, then “Daily report”.', ar: 'افتح “عملي”، وبعدها “التقرير اليومي”.' },
          {
            en: 'Write what you did today, what you will do tomorrow, and anything blocking you.',
            ar: 'اكتب عملت إيه النهارده، وهتعمل إيه بكرة، وأي حاجة معطلاك.',
          },
          {
            en: 'Submit. Your manager sees on Home who has submitted today.',
            ar: 'سلّم. مديرك بيشوف في الرئيسية مين سلّم النهارده.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Timesheet (every week)', ar: 'جدول الوقت (كل أسبوع)' },
        link: '/me/timesheets',
        items: [
          {
            en: 'Log time on tasks during the week with the timer or by typing hours.',
            ar: 'سجّل وقتك على التاسكات طول الأسبوع بالتايمر أو بكتابة الساعات.',
          },
          {
            en: 'At the end of the week open “My timesheet”, check the hours, and press Submit.',
            ar: 'آخر الأسبوع افتح “جدول وقتي”، راجع الساعات، واضغط تسليم.',
          },
          {
            en: 'Your manager approves it, or returns it with a comment to fix.',
            ar: 'مديرك بيوافق عليه، أو بيرجّعه بتعليق عشان تعدّل.',
          },
        ],
      },
      {
        kind: 'p',
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead', 'marketing_manager'],
        text: {
          en: 'Managers: read the team’s reports from My work → Team reports, and approve timesheets from Approvals.',
          ar: 'للمديرين: اقرا تقارير الفريق من “عملي” ثم “تقارير الفريق”، ووافق على جداول الوقت من الموافقات.',
        },
      },
      {
        kind: 'p',
        text: {
          en: 'Leave: request days off from My work → Leave. Your manager approves it.',
          ar: 'الإجازات: اطلب إجازة من “عملي” ثم “الإجازات”. مديرك بيوافق عليها.',
        },
      },
    ],
  },
  {
    id: 'studio',
    title: { en: 'Studio: content from idea to post', ar: 'الاستوديو: المحتوى من الفكرة للنشر' },
    intro: {
      en: 'How marketing content is written, approved, scheduled and published.',
      ar: 'إزاي محتوى التسويق بيتكتب ويتوافق عليه ويتجدول ويتنشر.',
    },
    roles: ['owner', 'executive', 'marketing_manager', 'creator_designer', 'publisher'],
    blocks: [
      {
        kind: 'flow',
        title: { en: 'Content statuses', ar: 'حالات المحتوى' },
        states: [
          {
            label: { en: 'Draft', ar: 'مسودة' },
            tone: 'gray',
            hint: { en: 'Creator writes it', ar: 'صانع المحتوى بيكتبه' },
          },
          {
            label: { en: 'In review', ar: 'قيد المراجعة' },
            tone: 'amber',
            hint: { en: 'Marketing manager checks', ar: 'مدير التسويق بيراجع' },
          },
          {
            label: { en: 'Approved', ar: 'تمت الموافقة' },
            tone: 'green',
            hint: { en: 'Ready to schedule', ar: 'جاهز للجدولة' },
          },
          {
            label: { en: 'Scheduled', ar: 'مجدول' },
            tone: 'blue',
            hint: { en: 'Publisher set a time', ar: 'الناشر حدد ميعاد' },
          },
          {
            label: { en: 'Published', ar: 'منشور' },
            tone: 'teal',
            hint: { en: 'Live on the account', ar: 'نزل على الحساب' },
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Creator', ar: 'صانع المحتوى' },
        link: '/studio/content',
        roles: ['creator_designer', 'marketing_manager', 'owner'],
        items: [
          { en: 'Open Studio → Content → New.', ar: 'افتح الاستوديو ثم المحتوى ثم جديد.' },
          {
            en: 'Pick the brand and campaign, write the text, and upload the design from Media.',
            ar: 'اختار البراند والحملة، واكتب النص، وارفع التصميم من الميديا.',
          },
          { en: 'Press “Send for review”.', ar: 'اضغط “إرسال للمراجعة”.' },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Marketing manager', ar: 'مدير التسويق' },
        link: '/approvals/content',
        roles: ['marketing_manager', 'owner', 'executive'],
        items: [
          {
            en: 'Open the content from the notification or Studio → Content.',
            ar: 'افتح المحتوى من الإشعار أو من الاستوديو ثم المحتوى.',
          },
          {
            en: 'Approve it, or request changes with a clear comment.',
            ar: 'وافق عليه، أو اطلب تعديلات بتعليق واضح.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Publisher', ar: 'الناشر' },
        link: '/studio/queue',
        roles: ['publisher', 'marketing_manager', 'owner'],
        items: [
          {
            en: 'Open Studio → Queue: approved content waits here.',
            ar: 'افتح الاستوديو ثم قائمة النشر: المحتوى المتوافق عليه بيستنى هنا.',
          },
          {
            en: 'Pick the account and time, then schedule or publish now.',
            ar: 'اختار الحساب والميعاد، وبعدها جدوله أو انشره دلوقتي.',
          },
          {
            en: 'If publishing fails, the post shows the reason. Fix it and try again.',
            ar: 'لو النشر فشل، البوست بيظهر فيه السبب. صلّحه وجرّب تاني.',
          },
        ],
      },
    ],
  },
  {
    id: 'organization',
    title: { en: 'People, departments and roles', ar: 'الناس والأقسام والأدوار' },
    intro: {
      en: 'For whoever manages the team. Read “Department vs. role” carefully: it is the most common mix-up.',
      ar: 'للي بيدير الفريق. اقرا “القسم مقابل الدور” كويس: دي أكتر حاجة بتتلخبط.',
    },
    roles: ['owner', 'department_manager'],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Inviting someone', ar: 'إزاي تدعو حد' },
        link: '/organization/members',
        items: [
          {
            en: 'Open Organization → Members → “Invite member”.',
            ar: 'افتح المؤسسة ثم الأعضاء ثم “دعوة عضو”.',
          },
          { en: 'Type their email and pick a role.', ar: 'اكتب الإيميل واختار الدور.' },
          {
            en: 'They get an email. Until they accept, they show as Invited.',
            ar: 'هيوصلهم إيميل. لحد ما يقبلوا هيظهروا “مدعو”.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Department vs. role: they are two separate settings. The department is where the person belongs (it drives the Department filter and member counts). The role is what they may do. Giving someone a role “in Development” does NOT move them to Development. Use “Change department” for that.',
          ar: 'القسم مقابل الدور: دول إعدادين منفصلين. القسم هو مكان الشخص (وهو اللي بيأثر على فلتر القسم وعدد الأعضاء). الدور هو اللي يقدر يعمله. لما تدّي حد دور “في قسم التطوير” ده مش بينقله لقسم التطوير. عشان تنقله استخدم “تغيير القسم”.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Moving someone to a department', ar: 'إزاي تنقل حد لقسم' },
        link: '/organization/members',
        items: [
          { en: 'Open Organization → Members.', ar: 'افتح المؤسسة ثم الأعضاء.' },
          { en: 'Press the menu (⋯) next to the person.', ar: 'اضغط القائمة (⋯) جنب الشخص.' },
          {
            en: 'Pick “Change department”, choose the department, and save.',
            ar: 'اختار “تغيير القسم”، وحدد القسم، واحفظ.',
          },
          {
            en: 'The filter and the counts update right away.',
            ar: 'الفلتر والعدد بيتحدثوا على طول.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Changing what someone can do', ar: 'إزاي تغيّر صلاحيات حد' },
        link: '/organization/members',
        items: [
          {
            en: 'Open the menu (⋯) next to the person, then “Manage roles”.',
            ar: 'افتح القائمة (⋯) جنب الشخص، وبعدها “إدارة الأدوار”.',
          },
          {
            en: 'Add a role and choose where it applies: the whole organization, a department, or one project.',
            ar: 'ضيف دور واختار هيطبّق فين: المؤسسة كلها، أو قسم، أو مشروع واحد.',
          },
          {
            en: 'Save. The person sees the new pages next time they load PLAN.',
            ar: 'احفظ. الشخص هيشوف الصفحات الجديدة أول ما يفتح PLAN تاني.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Other tabs', ar: 'تبويبات تانية' },
        link: '/organization/departments',
        items: [
          {
            en: 'Departments: create departments and pick each manager.',
            ar: 'الأقسام: اعمل الأقسام واختار مدير كل قسم.',
          },
          {
            en: 'Teams: smaller groups inside a department.',
            ar: 'الفرق: مجموعات أصغر جوه القسم.',
          },
          {
            en: 'Roles: see and edit what every role can do.',
            ar: 'الأدوار: شوف وعدّل كل دور يقدر يعمل إيه.',
          },
          { en: 'Schedules: working days and hours.', ar: 'المواعيد: أيام وساعات الشغل.' },
          {
            en: 'Suspend: stops someone from signing in without deleting their work.',
            ar: 'الإيقاف: بيمنع الشخص يدخل من غير ما يمسح شغله.',
          },
        ],
      },
    ],
  },
  {
    id: 'portal',
    title: { en: 'Client portal', ar: 'بوابة العملاء' },
    intro: {
      en: 'Clients get their own simple view. They never see the inside of the company.',
      ar: 'العملاء ليهم شاشة بسيطة خاصة بيهم. عمرهم ما بيشوفوا الشغل الداخلي للشركة.',
    },
    roles: ['client', 'project_manager', 'owner'],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'For the client', ar: 'للعميل' },
        link: '/portal',
        roles: ['client'],
        items: [
          { en: 'Open the invitation email and sign in.', ar: 'افتح إيميل الدعوة وادخل.' },
          {
            en: 'You see your projects, their progress and shared files.',
            ar: 'هتشوف مشاريعك ووصلت لفين والملفات المشتركة.',
          },
          {
            en: 'When something waits for your approval, open it and press Approve or Request changes.',
            ar: 'لما حاجة تستنى موافقتك، افتحها واضغط موافقة أو طلب تعديلات.',
          },
          { en: 'Use comments to ask questions.', ar: 'استخدم التعليقات عشان تسأل.' },
        ],
      },
      {
        kind: 'p',
        roles: ['project_manager', 'owner'],
        text: {
          en: 'To give a client access, open the project → Members → invite the client by email with the Client role.',
          ar: 'عشان تدّي عميل دخول، افتح المشروع ثم الأعضاء، وادعُ العميل بالإيميل بدور “عميل”.',
        },
      },
    ],
  },
  {
    id: 'faq',
    title: { en: 'Problems and questions', ar: 'مشاكل وأسئلة' },
    intro: { en: 'Quick answers to what people ask most.', ar: 'إجابات سريعة لأكتر الأسئلة.' },
    blocks: [
      {
        kind: 'faq',
        items: [
          {
            q: { en: 'I can’t see a page my colleague sees.', ar: 'مش شايف صفحة زميلي شايفها.' },
            a: {
              en: 'Pages depend on your role. Ask your manager to check your role from Organization → Members → Manage roles.',
              ar: 'الصفحات بتعتمد على دورك. اطلب من مديرك يشيك على دورك من المؤسسة ثم الأعضاء ثم إدارة الأدوار.',
            },
          },
          {
            q: { en: 'I can’t edit a task.', ar: 'مش قادر أعدّل تاسك.' },
            a: {
              en: 'Employees and creators can only edit tasks assigned to them. Ask the task owner to add you.',
              ar: 'الموظف وصانع المحتوى يقدروا يعدّلوا التاسكات اللي عليهم بس. اطلب من صاحب التاسك يضيفك.',
            },
          },
          {
            q: {
              en: 'My uploaded file says “scanning”.',
              ar: 'الملف اللي رفعته مكتوب عليه “بيتفحص”.',
            },
            a: {
              en: 'Every file is checked for viruses first. Wait a few seconds; if it is rejected, the file is unsafe or damaged.',
              ar: 'كل ملف بيتفحص من الفيروسات الأول. استنى ثواني؛ ولو اترفض يبقى الملف مش آمن أو بايظ.',
            },
          },
          {
            q: { en: 'Someone is in the wrong department.', ar: 'حد ظاهر في قسم غلط.' },
            a: {
              en: 'Use “Change department” from the member menu. Changing their role does not move them.',
              ar: 'استخدم “تغيير القسم” من قائمة العضو. تغيير الدور مش بينقله.',
            },
            roles: ['owner', 'department_manager'],
          },
          {
            q: { en: 'I forgot my password.', ar: 'نسيت الباسورد.' },
            a: {
              en: 'On the sign-in page press “Forgot password?” and follow the email.',
              ar: 'في صفحة الدخول اضغط “نسيت كلمة المرور؟” وامشي على الإيميل.',
            },
          },
          {
            q: {
              en: 'The page shows something different from this guide.',
              ar: 'الصفحة شكلها مختلف عن الدليل.',
            },
            a: {
              en: 'Tell your manager. The guide is updated with every change to PLAN, so a difference is a mistake we fix.',
              ar: 'بلّغ مديرك. الدليل بيتحدث مع كل تغيير في PLAN، فأي اختلاف يبقى غلطة هنصلحها.',
            },
          },
        ],
      },
    ],
  },
];

export const tr = (l: L, lang: Lang): string => l[lang];

/** Whether a block (or section) is shown for the selected role; no role selected = everything. */
export function visibleFor(roles: readonly RoleKey[] | undefined, role: RoleKey | null): boolean {
  return !role || !roles || roles.includes(role);
}
