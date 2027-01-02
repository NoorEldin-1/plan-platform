/**
 * The Plane user guide (public page at /guide), in English and Arabic.
 * Shared by the web app (`apps/web/src/app/guide`) and the API (MCP help tools and `plan://guide/...` resources).
 * Pure data: no imports.
 *
 *
 * RULE: every change to the platform that a user can see (a new page, a renamed button, a new
 * status, a changed permission, a new step in a flow) must update this file in the same PR.
 * `apps/web/src/app/guide/guide.test.ts` fails when a sidebar page has no entry here, as a reminder.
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

export const GUIDE_UPDATED = '2026-12-28';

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
  title: { en: 'Plane user guide', ar: 'دليل استخدام Plane' },
  lead: {
    en: 'Everything the team needs to work in Plane: who does what, every page, and every step of a task from start to finish. Pick your role to see only what applies to you.',
    ar: 'كل ما يحتاجه الفريق للعمل على Plane: مين بيعمل إيه، كل صفحة، وكل خطوة في التاسك من أولها لآخرها. اختر دورك عشان تشوف اللي يخصك بس.',
  },
  pickRole: { en: 'I am a…', ar: 'أنا…' },
  everyone: { en: 'Show everything', ar: 'اعرض الكل' },
  filtered: {
    en: 'Showing what applies to: ',
    ar: 'معروض اللي يخص: ',
  },
  contents: { en: 'On this page', ar: 'في الصفحة دي' },
  updated: { en: 'Last updated', ar: 'آخر تحديث' },
  openApp: { en: 'Open Plane', ar: 'افتح Plane' },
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
    en: 'Not sure which role you have? Look at the top of Plane: your role is written under your name (on wide screens). You can also find it in My account.',
    ar: 'مش متأكد دورك إيه؟ بص فوق في Plane: دورك مكتوب تحت اسمك (على الشاشات العريضة). وتلاقيه كمان في “حسابي”.',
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
    name: { en: 'Executive (CEO)', ar: 'المدير التنفيذي' },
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
        en: 'Opens the Executive dashboard, Reports and Goals, exports reports, and manages goals. Can also view Studio, Workload, Knowledge, Files and Organization.',
        ar: 'بيفتح لوحة المدير التنفيذي والتقارير والأهداف، وبيصدّر التقارير، وبيدير الأهداف. وكمان بيشوف الاستوديو وعبء العمل والمعرفة والملفات والمؤسسة.',
      },
    ],
    cannot: [
      { en: 'Create or edit tasks and projects.', ar: 'يعمل أو يعدّل تاسكات أو مشاريع.' },
      {
        en: 'Change anything in Organization (view only).',
        ar: 'يغيّر أي حاجة في المؤسسة (بيشوف بس).',
      },
      { en: 'Manage members or roles.', ar: 'يدير الأعضاء أو الأدوار.' },
    ],
  },
  {
    key: 'department_manager',
    name: { en: 'Department manager', ar: 'مدير القسم' },
    short: { en: 'Runs one department and its people.', ar: 'مسؤول عن قسم وناسه.' },
    does: [
      {
        en: 'Creates and edits projects, tasks and teams in their department.',
        ar: 'بيعمل ويعدّل المشاريع والتاسكات والفرق في قسمه.',
      },
      {
        en: 'Invites employees into the department and changes people’s department.',
        ar: 'بيدعو موظفين لقسمه، وبيغيّر قسم الناس.',
      },
      {
        en: 'Reviews submitted work and closes tasks.',
        ar: 'بيراجع الشغل المسلَّم وبيقفل التاسكات.',
      },
      {
        en: 'Creates projects and archives or restores them.',
        ar: 'بيعمل المشاريع وبيأرشفها أو يستعيدها.',
      },
      {
        en: 'Approves timesheets and reads the team’s daily reports and workload.',
        ar: 'بيوافق على جداول الوقت، وبيقرا التقارير اليومية للفريق وعبء الشغل.',
      },
    ],
    cannot: [
      {
        en: 'Change organization settings, see the audit log, or export reports.',
        ar: 'يغيّر إعدادات المؤسسة، أو يشوف سجل التدقيق، أو يصدّر التقارير.',
      },
    ],
  },
  {
    key: 'project_manager',
    name: { en: 'Project manager', ar: 'مدير المشروع' },
    short: { en: 'Runs the projects given to them.', ar: 'مسؤول عن المشاريع اللي معاه.' },
    does: [
      {
        en: 'Edits the project, its members, budget and deadline.',
        ar: 'بيعدّل المشروع وأعضاءه وميزانيته وميعاده.',
      },
      {
        en: 'Creates tasks and assigns them to the project team.',
        ar: 'بيعمل التاسكات ويوزعها على فريق المشروع.',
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
      {
        en: 'Review tasks they are not the reviewer of (Start review, Complete task, Request changes): the task’s reviewer, a team lead or a department manager does.',
        ar: 'يراجع تاسكات هو مش مراجعها (بدء المراجعة، إكمال المهمة، طلب تعديلات): ده شغل مراجع التاسك أو قائد الفريق أو مدير القسم.',
      },
    ],
  },
  {
    key: 'team_lead',
    name: { en: 'Team lead / QA reviewer', ar: 'قائد الفريق / مراجع الجودة' },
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
    name: { en: 'Marketing manager', ar: 'مدير التسويق' },
    short: {
      en: 'Runs brands, campaigns and content.',
      ar: 'مسؤول عن البراندات والحملات والمحتوى.',
    },
    does: [
      {
        en: 'Runs the monthly content plan in Studio: writes posts, imports sheets, marks what went out and rates it.',
        ar: 'بيدير خطة المحتوى الشهرية في الاستوديو: بيكتب المنشورات، وبيستورد الشيتات، وبيعلّم على اللي اتنشر ويقيّمه.',
      },
      {
        en: 'Keeps the marketing images, designs and files of each project in Studio.',
        ar: 'بيجمّع صور وتصميمات وملفات التسويق لكل مشروع في الاستوديو.',
      },
      {
        en: 'Approves, sends back or rejects content (the step after QA review).',
        ar: 'بيوافق على المحتوى أو بيرجّعه أو بيرفضه (الخطوة اللي بعد مراجعة الجودة).',
      },
      {
        en: 'Creates and assigns tasks, and reads analytics and reports.',
        ar: 'بيعمل التاسكات ويوزعها، وبيقرا الإحصائيات والتقارير.',
      },
    ],
    cannot: [
      { en: 'Manage members or departments.', ar: 'يدير الأعضاء أو الأقسام.' },
      {
        en: 'Schedule or publish content: the publisher does.',
        ar: 'يجدول أو ينشر المحتوى: ده شغل الناشر.',
      },
      {
        en: 'Move a task’s status or submit work.',
        ar: 'يغيّر حالة تاسك أو يسلّم شغل.',
      },
    ],
  },
  {
    key: 'creator_designer',
    name: { en: 'Creator / designer', ar: 'منشئ / مصمم' },
    short: { en: 'Makes the content and designs.', ar: 'بيعمل المحتوى والتصميمات.' },
    does: [
      {
        en: 'Writes posts and ideas in the content plan and adds the design links.',
        ar: 'بيكتب المنشورات والأفكار في خطة المحتوى وبيضيف روابط التصميمات.',
      },
      {
        en: 'Uploads images and designs to Studio, under their project.',
        ar: 'بيرفع الصور والتصميمات على الاستوديو تحت المشروع بتاعها.',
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
        en: 'Takes the approved images and files of a project from Studio and publishes them.',
        ar: 'بياخد صور وملفات المشروع المعتمدة من الاستوديو وبينشرها.',
      },
      { en: 'Reads analytics of published posts.', ar: 'بيقرا إحصائيات البوستات المنشورة.' },
    ],
    cannot: [
      { en: 'Write or approve content.', ar: 'يكتب المحتوى أو يوافق عليه.' },
      {
        en: 'Upload files or use AI suggestions.',
        ar: 'يرفع ملفات أو يستخدم اقتراحات الذكاء الاصطناعي.',
      },
    ],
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
        en: 'Downloads shared deliverables, reads shared comments, and approves, requests changes or rejects.',
        ar: 'بينزّل المخرجات المشتركة، وبيقرا التعليقات المشتركة، وبيوافق أو يطلب تعديلات أو يرفض.',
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
            en: 'Open the invitation email and press the link. If you didn’t get one, ask your manager to invite you.',
            ar: 'افتح إيميل الدعوة واضغط على اللينك. لو موصلكش، اطلب من مديرك يبعتلك دعوة.',
          },
          {
            en: 'The page shows the organization, who invited you, your role and when the invitation expires. Press “Sign in to accept”, or, if you have no account, “Create one with this e-mail address”. Use the same e-mail the invitation was sent to.',
            ar: 'الصفحة هتوريك المؤسسة، ومين دعاك، ودورك، وامتى الدعوة تنتهي. اضغط “سجّل الدخول للقبول”، أو لو معندكش حساب “أنشئ حسابًا بهذا البريد”. لازم تستخدم نفس الإيميل اللي الدعوة اتبعتت عليه.',
          },
          {
            en: 'Press “Accept invitation”, then “Open my workspace”. Each invitation link works only once.',
            ar: 'اضغط “قبول الدعوة”، وبعدها “فتح مساحة عملي”. كل لينك دعوة بيشتغل مرة واحدة بس.',
          },
          {
            en: 'If you belong to more than one organization and none is chosen yet, pick the one you want to work in. Later you switch from the organization button at the top (“Switch organization”).',
            ar: 'لو انت في أكتر من مؤسسة ولسه مختارتش، اختار اللي عايز تشتغل فيها. وبعد كده تبدّل من زرار المؤسسة اللي فوق (“تبديل المؤسسة”).',
          },
          {
            en: 'You land on Home (/dashboard). Later you sign in directly at plane.autoaimagix.com.',
            ar: 'هتوصل للرئيسية (/dashboard). وبعد كده بتدخل على طول من plane.autoaimagix.com.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'The screen', ar: 'أجزاء الشاشة' },
        items: [
          {
            en: 'Sidebar (left in English, right in Arabic): the pages you can open. You only see pages your role allows. The “[” key or the button at its bottom collapses it; on mobile it becomes a bar at the bottom.',
            ar: 'القائمة الجانبية (يمين في العربي وشمال في الإنجليزي): الصفحات اللي تقدر تفتحها. بتشوف بس الصفحات اللي دورك يسمح بيها. زرار “[” أو الزرار اللي تحتها بيصغّرها، وعلى الموبايل بتبقى شريط تحت.',
          },
          {
            en: 'Search bar at the top: find projects, tasks and people. Press Ctrl+K (⌘K on Mac) to jump to it.',
            ar: 'خانة البحث فوق: دوّر على مشروع أو تاسك أو شخص. اضغط Ctrl+K (أو ⌘K على الماك) عشان توصلها بسرعة.',
          },
          {
            en: 'Globe button: switches between Arabic and English. Moon/sun button: switches dark and light theme. On a phone both, and this guide, are in your account menu.',
            ar: 'زرار الكرة الأرضية: بيبدّل بين العربي والإنجليزي. زرار القمر/الشمس: بيبدّل بين المظهر الغامق والفاتح. على الموبايل هتلاقيهم هم ودليل الاستخدام في قايمة حسابك.',
          },
          {
            en: 'Bell: your notifications (a task assigned to you, a review, a comment, an approval).',
            ar: 'الجرس: الإشعارات (تاسك اتوزع عليك، مراجعة، تعليق، موافقة).',
          },
          {
            en: '“User guide” button (book icon): opens this guide in a new tab.',
            ar: 'زرار “دليل الاستخدام” (أيقونة الكتاب): بيفتح الدليل ده في تاب جديدة.',
          },
          {
            en: 'Your name: opens My account, My work, My timesheet, and Sign out (it asks you to confirm).',
            ar: 'اسمك: بيفتح “حسابي”، و“عملي”، و“جدول وقتي”، وتسجيل الخروج (بيسألك تأكد).',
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
            en: 'You see your name, email and title (your role), and the organizations you belong to with your role in each.',
            ar: 'هتلاقي اسمك وإيميلك والمسمى (دورك)، والمؤسسات اللي انت فيها ودورك في كل واحدة.',
          },
          {
            en: 'Press “Change password” or “Set up two-step verification”: you finish it on the secure sign-in page, then come back. “Notification settings” is on the same page.',
            ar: 'اضغط “تغيير كلمة المرور” أو “إعداد التحقق بخطوتين”: هتكمّل في صفحة الدخول الآمنة وبعدها ترجع. و“إعدادات الإشعارات” في نفس الصفحة.',
          },
          {
            en: 'Too many emails? Press “Stop e-mails of this kind” at the bottom of a notification email, then “Stop these e-mails”. No sign-in needed, and you can turn them on again in Notifications → Preferences.',
            ar: 'الإيميلات كتير؟ اضغط “إيقاف هذا النوع من الرسائل” تحت في إيميل الإشعار، وبعدها “إيقاف هذه الرسائل”. مش محتاج تسجّل دخول، وتقدر ترجّعها من الإشعارات ← التفضيلات.',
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
              en: 'What needs you today; it depends on your role. Owners and department/project managers see projects, active and overdue tasks, what waits for them, today’s daily reports and blocked tasks. Executives see the “Executive overview”. Everyone else sees tasks due today, overdue, blocked and waiting for review, what is coming up, their timer and their day.',
              ar: 'اللي محتاجك النهارده، وبيختلف حسب دورك. المالك ومدير القسم ومدير المشروع بيشوفوا المشاريع، والتاسكات الشغالة والمتأخرة، واللي مستنيهم، والتقارير اليومية، والتاسكات المعطلة. المدير التنفيذي بيشوف “نظرة تنفيذية”. الباقي بيشوف المطلوب النهارده، والمتأخر، والمعطل، واللي مستني مراجعة، واللي جاي، والمؤقت، ويومه.',
            },
            who: { en: 'Everyone', ar: 'الكل' },
            roles: STAFF,
          },
          {
            navId: 'mywork',
            name: { en: 'My work', ar: 'عملي' },
            where: '/me/tasks',
            what: {
              en: 'Your workspace, in tabs: My tasks, Calendar, Projects, Time, Leave, Timesheets and Daily report. Managers also get Approvals and Team reports; some roles also see Goals and Documents. You only see the tabs your role allows.',
              ar: 'مساحة شغلك في تابات: “مهامي”، “التقويم”، “المشاريع”، “الوقت”، “الإجازات”، “جداول الوقت”، “التقرير اليومي”. المديرين كمان عندهم “الموافقات” و“تقارير الفريق”، وفي أدوار بتشوف “الأهداف” و“المستندات”. بتشوف بس التابات اللي دورك يسمح بيها.',
            },
            who: { en: 'All staff', ar: 'كل الموظفين' },
            roles: STAFF,
          },
          {
            navId: 'chat',
            name: { en: 'Chat', ar: 'الشات' },
            where: '/chat',
            what: {
              en: 'Talk to your team inside Plane: a channel for every project you are in, a channel for everyone, channels you create, and direct messages. Shown when the organization has turned Chat on.',
              ar: 'كلّم فريقك من جوه Plane: قناة لكل مشروع انت فيه، وقناة للكل، وقنوات بتعملها انت، ورسايل خاصة. بتظهر لما المؤسسة تشغّل الشات.',
            },
            who: { en: 'Everyone except clients', ar: 'الكل ماعدا العملاء' },
            roles: STAFF,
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
              en: 'Requests waiting for your decision (leave, timesheets, content, tasks under an approval policy): “Approve”, “Request changes” or “Reject”. Tabs: Inbox, My requests, Templates, Delegations. Submitted tasks are NOT here: they come as notifications.',
              ar: 'الطلبات اللي مستنية قرارك (إجازات، جداول وقت، محتوى، تاسكات عليها سياسة اعتماد): “موافقة” أو “طلب تعديلات” أو “رفض”. التابات: “الوارد”، “طلباتي”، “القوالب”، “التفويضات”. التاسكات المسلّمة مش هنا: بتوصل كإشعارات.',
            },
            who: {
              en: 'Owner, executives, department and project managers, team leads and marketing managers',
              ar: 'المالك والمدير التنفيذي ومدير القسم ومدير المشروع وقائد الفريق ومدير التسويق',
            },
            roles: [...MANAGERS, 'executive', 'marketing_manager'],
          },
          {
            navId: 'time',
            name: { en: 'Time & workload', ar: 'الوقت والأحمال' },
            where: '/me/timesheets',
            what: {
              en: 'Your timesheet: the time you logged on tasks in each period (week or month). Submit it after the period ends.',
              ar: 'جدول وقتك: الوقت اللي سجلته على التاسكات في كل فترة (أسبوع أو شهر). سلّمه بعد ما الفترة تخلص.',
            },
            who: { en: 'Everyone who logs time', ar: 'كل اللي بيسجّل وقت' },
            roles: [...DOERS, 'owner', 'publisher'],
          },
          {
            navId: 'workload',
            name: { en: 'Workload', ar: 'عبء العمل' },
            where: '/workload',
            what: {
              en: 'How busy people are, week by week: free hours, planned work and overdue work that still has to be done. Open a person to see their tasks and change the estimate, the dates or who does them. Managers see the people they manage; everyone else sees only their own load.',
              ar: 'كل شخص مشغول قد إيه أسبوع بأسبوع: الساعات الفاضية، والشغل المخطط، والمتأخر اللي لسه مطلوب. افتح أي شخص تشوف تاسكاته وتغيّر التقدير أو المواعيد أو المسؤول. المدير بيشوف الناس اللي تحته، والباقي بيشوف حِمله هو بس.',
            },
            who: { en: 'All staff', ar: 'كل الموظفين' },
            roles: STAFF,
          },
          {
            navId: 'studio',
            name: { en: 'Studio', ar: 'الاستوديو' },
            where: '/studio',
            what: {
              en: 'The monthly content plan of the company and of each project, the idea bank, and the images, designs and files of each project.',
              ar: 'خطة المحتوى الشهرية للشركة ولكل مشروع، وبنك الأفكار، وصور وتصميمات وملفات كل مشروع.',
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
              en: 'Ready reports with charts: progress, overdue tasks, team performance, risks, time and more. Filter them, export them, or download the full report of one project (Excel or PDF).',
              ar: 'تقارير جاهزة برسوم بيانية: التقدم، والتاسكات المتأخرة، وأداء الفريق، والمخاطر، والوقت وغيرهم. فلترها وصدّرها، أو نزّل التقرير الكامل لمشروع واحد (Excel أو PDF).',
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
              en: 'Organization goals and how far each one has come. Link a goal to projects and its progress follows them; a goal that falls behind its dates is marked late.',
              ar: 'أهداف المؤسسة ووصلت لفين. اربط الهدف بمشاريع وتقدمه هيمشي معاها، والهدف اللي بيتأخر عن مواعيده بيظهر عليه إنه متأخر.',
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
            who: {
              en: 'Owner, executives, department managers and marketing managers',
              ar: 'المالك والمدير التنفيذي ومدير القسم ومدير التسويق',
            },
            roles: ['owner', 'executive', 'department_manager', 'marketing_manager'],
          },
          {
            navId: 'files',
            name: { en: 'Files', ar: 'الملفات' },
            where: '/files',
            what: {
              en: 'Files attached to the Knowledge pages you can read. Project files are in each project’s Files tab. Every upload is scanned for viruses before it can be used.',
              ar: 'الملفات المرفقة بصفحات المعرفة اللي تقدر تقراها. ملفات المشاريع في تبويب “الملفات” جوه كل مشروع. أي ملف بيتفحص من الفيروسات قبل ما يتستخدم.',
            },
            who: {
              en: 'Owner, executives, department managers and marketing managers',
              ar: 'المالك والمدير التنفيذي ومدير القسم ومدير التسويق',
            },
            roles: ['owner', 'executive', 'department_manager', 'marketing_manager'],
          },
          {
            navId: 'automation',
            name: { en: 'Automation', ar: 'الأتمتة' },
            where: '/automation',
            what: {
              en: 'Rules that do work for you. Press “New workflow”, write what should happen in your own words (“When a task is completed, notify me”), and AI builds it. Read the steps it shows, then turn it on; nothing runs before that. A notification can go to people you name, to whoever is assigned to the task, or to the project owner. You can also build it step by step. The owner can turn automation off for the organization.',
              ar: 'قواعد بتعمل الشغل بدالك. اضغط “مسار عمل جديد” واكتب اللي عايزه يحصل بكلامك (“لما تاسك يخلص ابعتلي إشعار”) والذكاء الاصطناعي بيبنيه. اقرا الخطوات اللي هتظهر وبعدها شغّله؛ مفيش حاجة بتشتغل قبل كده. وتقدر كمان تبنيه خطوة بخطوة. والإشعار ممكن يروح لناس تسميهم، أو للي التاسك عليه، أو لصاحب المشروع. والمالك يقدر يقفل الأتمتة للمؤسسة.',
            },
            who: { en: 'Owner and admins', ar: 'المالك والأدمن' },
            roles: ['owner'],
          },
          {
            navId: 'ai',
            name: { en: 'AI suggestions', ar: 'اقتراحات الذكاء الاصطناعي' },
            where: '/ai',
            what: {
              en: 'Suggestions that summarize, draft and answer questions about your work (for a chat that can also act for you, see Plane Assistant). On by default; the owner can turn it off for the organization.',
              ar: 'اقتراحات بتلخّص وبتكتب مسودات وبتجاوب على أسئلة عن شغلك. متفعّل من الأول، والمالك يقدر يقفله للمؤسسة.',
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
            who: {
              en: 'Owner, executives (view only) and department managers',
              ar: 'المالك والمدير التنفيذي (عرض بس) ومدير القسم',
            },
            roles: ['owner', 'executive', 'department_manager'],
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
              en: 'Who did what and when, for every important action. Actions made through Claude or another MCP client show “via …”, actions made by the Plane Assistant show “via Assistant”.',
              ar: 'مين عمل إيه وامتى، لكل حركة مهمة. الحركات اللي اتعملت من Claude أو أي برنامج MCP تاني بيظهر جنبها “عبر …”، واللي عملها مساعد Plane بيظهر جنبها “عبر المساعد”.',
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
          {
            navId: 'procedures',
            name: { en: 'Delivery procedures', ar: 'إجراءات التسليم' },
            where: '/admin/procedures',
            what: {
              en: 'The procedure templates (Master, T1–T4 and your copies) that IT projects are created from: phases, stages, gates and weights. “Copy” makes an editable copy; “Publish” makes a new version for new projects only. “Role defaults” sets who fills each procedure role.',
              ar: 'قوالب الإجراءات (الرئيسي وT1 لحد T4 والنسخ بتاعتكم) اللي مشاريع الـIT بتتعمل منها: المراحل الكبيرة والمراحل والبوابات والأوزان. “نسخ” بيعمل نسخة تقدر تعدلها، و“نشر” بيعمل إصدار جديد للمشاريع الجديدة بس. “الأدوار الافتراضية” بتحدد مين بيمسك كل دور.',
            },
            who: {
              en: 'Everyone can view; the owner edits and publishes',
              ar: 'الكل يقدر يشوف، والمالك بس اللي بيعدل وينشر',
            },
            roles: [...STAFF],
          },
        ],
      },
    ],
  },
  {
    id: 'procedures',
    title: { en: 'Delivery procedures', ar: 'إجراءات التسليم' },
    intro: {
      en: 'IT projects can follow a delivery procedure: four phases, fourteen stages (S1–S12, plus the C1 checklist before S10 and the M1 go-to-market plan before S11) and three gates (G1–G3). A project can also add stages of its own (X1, X2…). Each stage has a weight; the weights always add up to 100.',
      ar: 'مشاريع الـIT ممكن تمشي على إجراء تسليم: أربع مراحل كبيرة، و14 مرحلة (S1 لحد S12، ومعاهم قائمة المراجعة C1 قبل S10 وخطة التسويق M1 قبل S11)، و3 بوابات (G1 لحد G3). والمشروع يقدر يضيف مراحل خاصة بيه (X1 وX2…). كل مرحلة ليها وزن، ومجموع الأوزان دايمًا 100.',
    },
    roles: [...STAFF],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Change a procedure template', ar: 'تعديل قالب إجراء' },
        link: '/admin/procedures',
        roles: ['owner'],
        items: [
          {
            en: 'Open Admin → Delivery procedures and click “Copy” on the template you want to start from (or “Edit” to change the template itself).',
            ar: 'افتح الإدارة ← إجراءات التسليم ودوس “نسخ” على القالب اللي عايز تبدأ منه (أو “تعديل” عشان تعدل القالب نفسه).',
          },
          {
            en: 'Change the weights, the “Done when” criteria, the outputs and the gate approvers. The “Total” chip turns red while the weights do not add up to 100.',
            ar: 'غير الأوزان وشروط “تعتبر خلصانة لما” والمخرجات والمعتمدين في البوابات. خانة “الإجمالي” بتبقى حمرا طول ما مجموع الأوزان مش 100.',
          },
          {
            en: '“Save draft” keeps your changes without publishing. “Publish” is disabled until the procedure is valid, and the reason is shown under the buttons.',
            ar: '“حفظ المسودة” بيحفظ تعديلاتك من غير نشر. زرار “نشر” بيفضل مقفول لحد ما الإجراء يبقى سليم، والسبب بيظهر تحت الزراير.',
          },
          {
            en: 'After “Publish” a new version appears. Projects that already started stay on the version they started with.',
            ar: 'بعد “نشر” بيظهر إصدار جديد. المشاريع اللي بدأت قبل كده بتفضل على الإصدار اللي بدأت بيه.',
          },
        ],
      },
      {
        kind: 'p',
        link: '/admin/procedures/roles',
        roles: ['owner'],
        text: {
          en: 'Role defaults: choose the person (or team) for Project owner, Tech lead, QA, Marketing, Management and Checklist (who owns the C1 pre-launch checklist), then “Save role defaults”. New projects start with these people; when Project owner is not set, it is the person who creates the project.',
          ar: 'الأدوار الافتراضية: اختار الشخص (أو الفريق) لصاحب المشروع، والقائد التقني، والجودة، والتسويق، والإدارة، وقائمة الفحص (المسؤول عن قائمة ما قبل الإطلاق C1)، وبعدين دوس “حفظ الأدوار الافتراضية”. المشاريع الجديدة بتبدأ بالناس دول، ولو صاحب المشروع مش متحدد بيبقى اللي عمل المشروع.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Create a project with a delivery procedure', ar: 'اعمل مشروع بإجراء تسليم' },
        link: '/projects/new',
        roles: ['owner', 'department_manager'],
        items: [
          {
            en: 'Open Projects → New project and turn on “Use delivery procedure”.',
            ar: 'افتح المشاريع ← مشروع جديد وشغل “استخدم إجراء التسليم”.',
          },
          {
            en: 'Fill in the details and the team as usual. The “Delivery procedure” step comes instead of the plan.',
            ar: 'املا التفاصيل والفريق زي العادي. خطوة “إجراء التسليم” بتيجي مكان الخطة.',
          },
          {
            en: 'Write the brief and click “Suggest templates”: the three best templates are ranked with a fit score, the reasons and suggested tailoring (click a suggestion to turn it on). The ranking uses AI when it is on, keyword rules otherwise; the reasons and the template descriptions are in your interface language. When nothing scores 60 or more, “No strong fit” offers a hybrid of the top two.',
            ar: 'اكتب الموجز ودوس “اقترح قوالب”: أحسن تلات قوالب بيترتبوا بدرجة ملاءمة، والأسباب، وتخصيص مقترح (دوس على الاقتراح عشان يتفعل). الترتيب بيستخدم الذكاء الاصطناعي لو شغال، وإلا الكلمات المفتاحية؛ والأسباب ووصف القوالب بيظهروا بلغة الواجهة. لو مفيش قالب جاب 60 أو أكتر، بيظهر “لا يوجد تطابق قوي” وبيقترح دمج أول قالبين.',
          },
          {
            en: 'Pick a template and say why in “Why this template”. The role holders are prefilled from the role defaults; change them if needed.',
            ar: 'اختار قالب، وقول السبب في “ليه القالب ده”. أصحاب الأدوار متعبيين من الأدوار الافتراضية، وتقدر تغيرهم.',
          },
          {
            en: 'Tailoring: a small site can merge S4 into S3, an internal project can turn S10 into an internal demo. Each change needs a reason, and the merged weight moves to S7 Build.',
            ar: 'التخصيص: الموقع الصغير يقدر يدمج S4 في S3، والمشروع الداخلي يقدر يخلي S10 عرض داخلي. كل تغيير محتاج سبب، والوزن المدموج بيروح لـS7 البناء.',
          },
          {
            en: '“Create project”: phase 1 (S1, S2) opens, everything else waits behind the gates. Keep “Prepare a starting plan” on to begin with tasks for every stage plus risks, sprints and milestones; you can edit all of them. The project keeps this template version even if the template changes later.',
            ar: '“إنشاء المشروع”: المرحلة الأولى (S1 وS2) بتفتح، والباقي بيستنى ورا البوابات. سيب “تجهيز خطة بداية” متفعّلة عشان تبدأ بتاسكات لكل مرحلة ومعاها مخاطر وسبرنتات ومعالم، وكلها تقدر تعدلها. المشروع بيفضل على إصدار القالب ده حتى لو القالب اتغير بعدين.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Work through the stages', ar: 'اشتغل على المراحل' },
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead', 'employee'],
        items: [
          {
            en: 'Open the project and its “Work” tab. The stages are at the side, by phase, with the gate that closes each phase. Pick a stage to see only its tasks as a board, list, backlog or calendar; drag a task onto a stage to move it there.',
            ar: 'افتح المشروع وتبويب “العمل”. المراحل على الجنب مقسومة ومعاها البوابة اللي بتقفل كل جزء. اختار مرحلة تشوف تاسكاتها بس كلوحة أو قائمة أو متأخرات أو تقويم، واسحب أي تاسك على مرحلة عشان تنقله ليها.',
          },
          {
            en: 'With a stage picked, press “Requirements”: the panel says how many are left. Tick the exit criteria and link the outputs (a https address, or a knowledge page or project file picked by name; a new file can be uploaded there). “Mark done” appears once nothing is missing.',
            ar: 'وانت مختار المرحلة اضغط “المتطلبات”: اللوحة بتقولك فاضل كام. علّم على معايير الخروج واربط المخرجات (عنوان https، أو صفحة معرفة أو ملف من المشروع تختاره بالاسم، وتقدر ترفع ملف جديد من هناك). “تحديد كمكتمل” بيظهر لما ميبقاش فيه حاجة ناقصة.',
          },
          {
            en: 'Need more stages? Press “Suggest extra stages” under the list. Plane reads the project’s details and suggests stages with their requirements and tasks; pick the ones you want, rename or move them, or write your own, then confirm. For those who manage the project.',
            ar: 'محتاج مراحل زيادة؟ اضغط “اقتراح مراحل إضافية” تحت القائمة. Plane بيقرا تفاصيل المشروع ويقترح مراحل بمتطلباتها وتاسكاتها؛ اختار اللي يناسبك، وغيّر اسمها أو مكانها، أو اكتب مرحلة بنفسك، وبعدها أكّد. ده للي بيدير المشروع.',
          },
          {
            en: 'Only the stage owner (or someone who may edit the project) can start it and mark it done. For anyone else “Start” and “Mark done” stay disabled and the drawer says who owns the stage. A locked stage says which gate or stage it waits for; S10 waits for S8.',
            ar: 'صاحب المرحلة بس (أو حد يقدر يعدل المشروع) هو اللي يقدر يبدأها ويقفلها. لأي حد تاني “بدء” و“تحديد كمكتمل” بيفضلوا مقفولين، واللوحة بتقول مين صاحب المرحلة. المرحلة المقفولة بتقول هي مستنية أنهي بوابة أو مرحلة؛ وS10 بتستنى S8.',
          },
          {
            en: 'When the last stage of a phase is done, its gate asks for approval. The project’s owner and managers press the gate (G1, G2 or G3) in the list of stages and choose “Approve”, or “Send back” with a reason. The Management holder can decide there too, or in Approvals. Whoever finished a stage of that phase cannot decide its gate, the owner included: somebody else has to approve it. The inbox card shows the project and the gate (for example “HRSD Portal · G1 Management approval”), and “Open in project” goes to the Work tab. Approved: the next stages open. Sent back: the last stage goes back to “In progress” with the reason. A tailoring request shows the same way (“HRSD Portal · Tailoring request · merge S4 into S3”). A draft project becomes active as soon as its first stage starts.',
            ar: 'لما آخر مرحلة في المرحلة الكبيرة تخلص، البوابة بتطلب اعتماد. صاحب المشروع ومديرينه يضغطوا على البوابة (G1 أو G2 أو G3) في قائمة المراحل ويختاروا “اعتماد”، أو “إعادة” مع السبب. وصاحب دور الإدارة يقدر يقرر من نفس المكان أو من الاعتمادات. واللي خلّص مرحلة من المراحل دي مايقدرش يعتمد بوابتها، حتى لو المالك: لازم حد تاني يعتمدها. كارت الوارد بيعرض المشروع والبوابة (مثلًا “HRSD Portal · G1 اعتماد الإدارة”)، و“فتح في المشروع” بيوديك لتبويب العمل. لو اتعتمدت: المراحل اللي بعدها بتفتح. لو رجعت: آخر مرحلة بترجع “قيد التنفيذ” مع السبب. طلب التكييف بيظهر بنفس الشكل (“HRSD Portal · طلب تكييف · دمج S4 في S3”). والمشروع اللي لسه مسودة بيبقى نشط أول ما أول مرحلة تبدأ.',
          },
          {
            en: 'Management can reopen a finished stage with a reason; later gates must be passed again (an approval that was waiting is cancelled), and the stages behind them lock until then. What was ticked and linked stays.',
            ar: 'الإدارة تقدر تعيد فتح مرحلة خلصانة بسبب؛ البوابات اللي بعدها لازم تتعدي من جديد (ولو كان فيه اعتماد مستني بيتلغي)، والمراحل اللي وراها بتتقفل لحد ما ده يحصل. واللي اتعلّم واتربط بيفضل زي ما هو.',
          },
        ],
      },
      {
        kind: 'p',
        roles: ['owner', 'department_manager', 'project_manager', 'executive'],
        text: {
          en: 'Progress of a procedure project is calculated: the weights of finished stages, plus S7 Build in proportion to its closed build tasks (tasks with stage S7), and it never passes the first gate that is not approved yet. The overview shows it with the status line (“… is 42% complete. Current stage: … Next: … Blockers: …”); “Copy status line” puts it on the clipboard.',
          ar: 'تقدم مشروع الإجراء بيتحسب: أوزان المراحل اللي خلصت، وكمان S7 البناء على قد تاسكات البناء اللي اتقفلت (التاسكات اللي مرحلتها S7)، ومبيعديش أول بوابة لسه متعتمدتش. صفحة النظرة العامة بتعرضه مع سطر الحالة (“… مكتمل بنسبة 42%. المرحلة الحالية: … التالي: … العوائق: …”)، و“نسخ سطر الحالة” بينسخه.',
        },
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'Clients in the portal see the project’s deliverables only after S8 (Quality check) is done. Until then the project’s Client access page says which stage unlocks sharing and the current stage, and the client’s project page says the work will appear after the quality check.',
          ar: 'العملاء في البوابة مبيشوفوش مخرجات المشروع غير بعد ما S8 (فحص الجودة) يخلص. لحد كده صفحة وصول العميل في المشروع بتقول أنهي مرحلة بتفتح المشاركة والمرحلة الحالية، وصفحة المشروع عند العميل بتقول إن الشغل هيظهر بعد اجتياز فحص الجودة.',
        },
      },
      {
        kind: 'p',
        roles: ['owner', 'department_manager', 'project_manager'],
        text: {
          en: 'To tailor a running project, use “Request tailoring” in the Work tab: pick the merge (S4 into S3 for a small site, S10 into an internal demo for an internal project) and give the reason. It becomes a change request decided in Approvals; the stages change only once it is approved, the merged stage’s weight moves to S7, and the tailoring log records it in words (“Merged S10 into an internal demo”) with a link to the change request. A required stage, or one already done, cannot be merged.',
          ar: 'علشان تكيّف مشروع شغال، استخدم “طلب تكييف” في تبويب العمل: اختار الدمج (S4 في S3 لموقع صغير، أو S10 في عرض داخلي لمشروع داخلي) واكتب السبب. الطلب بيبقى طلب تغيير بيتقرر في الاعتمادات؛ المراحل مبتتغيرش غير بعد اعتماده، ووزن المرحلة المدموجة بيروح لـS7، وسجل التكييف بيكتبه بالكلام (“دمج S10 في عرض داخلي”) ويربط طلب التغيير. المرحلة الإلزامية أو اللي خلصت مينفعش تتدمج.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Keep the project profile', ar: 'حافظ على الملف التعريفي للمشروع' },
        roles: ['owner', 'department_manager', 'project_manager'],
        items: [
          {
            en: 'Open the project and its “Profile” tab. Click “Add environment”: pick the kind (staging, production, demo, docs, other), give it a name and an https:// address, and say whether it needs a login.',
            ar: 'افتح المشروع وتبويب “الملف التعريفي”. دوس “إضافة بيئة”: اختار النوع (تجريبية، إنتاج، عرض، توثيق، أخرى)، واكتب اسم وعنوان https://، وحدد لو محتاجة تسجيل دخول.',
          },
          {
            en: 'Under an environment, “Add test account” stores a name, a username and the password. The password is encrypted and shown as ••••••. Test accounts only — never production admin credentials.',
            ar: 'تحت أي بيئة، “إضافة حساب اختبار” بيحفظ اسم واسم مستخدم وكلمة المرور. كلمة المرور بتتشفر وبتظهر كده ••••••. حسابات اختبار بس — ممنوع بيانات دخول مدير الإنتاج.',
          },
          {
            en: 'Project members who may reveal secrets click “Reveal” (it hides again after 30 seconds) or “Copy”. Every reveal is recorded in the audit log, without the password.',
            ar: 'أعضاء المشروع اللي مسموح لهم يكشفوا الأسرار بيدوسوا “إظهار” (بتستخبى تاني بعد 30 ثانية) أو “نسخ”. كل إظهار بيتسجل في سجل التدقيق، من غير كلمة المرور.',
          },
          {
            en: 'Structure, Logic, Environment links and Marketing: click “Add” on a section, write a title, and attach a link, a project file or just a note. The pencil and the bin next to an item change or remove it. The project’s owner and managers, and organization owners, do this. Outputs linked on the procedure stages (S3–S4, S9 and S11, S12) also show up there by themselves, marked with their stage. Marketing members outside the project see the marketing material only.',
            ar: 'الهيكل والمنطق وروابط البيئات والتسويق: اضغط “إضافة” على القسم، واكتب عنوان، وأرفق رابط أو ملف من المشروع أو ملاحظة بس. القلم والسلة اللي جنب العنصر بيعدّلوه أو يحذفوه. ده لمالك المشروع ومديريه ومالكي المؤسسة. والمخرجات المربوطة على مراحل الإجراء (S3–S4، وS9 وS11، وS12) بتظهر هناك لوحدها كمان، ومكتوب عليها مرحلتها. أعضاء التسويق اللي برّه المشروع بيشوفوا المواد التسويقية بس.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'S1, S2, S8, S11 and the three gates are required in every procedure and can never be removed.',
          ar: 'S1 وS2 وS8 وS11 والتلات بوابات مطلوبين في أي إجراء ومينفعش يتشالوا.',
        },
      },
    ],
  },
  {
    id: 'tasks',
    title: { en: 'A task from start to finish', ar: 'التاسك من أوله لآخره' },
    intro: {
      en: 'Every task moves through the same statuses. All status changes are made from the “Move to” menu on the task page, except handing in the work, which has its own dark button: “Submit for review”.',
      ar: 'كل تاسك بيمشي على نفس الحالات. كل تغيير في الحالة بيتعمل من قائمة “نقل إلى” في صفحة التاسك، ما عدا تسليم الشغل، ليه زرار غامق لوحده اسمه “تسليم للمراجعة”.',
    },
    roles: [...DOERS, 'owner', 'executive'],
    blocks: [
      {
        kind: 'flow',
        title: { en: 'Task statuses (main path)', ar: 'حالات التاسك (المسار الأساسي)' },
        states: [
          {
            label: { en: 'Backlog', ar: 'قيد الانتظار' },
            tone: 'gray',
            hint: { en: 'Written down, not planned yet', ar: 'متسجل ولسه متخططش' },
          },
          {
            label: { en: 'To Do', ar: 'للتنفيذ' },
            tone: 'gray',
            hint: { en: 'Planned, ready to start', ar: 'متخطط وجاهز يبدأ' },
          },
          {
            label: { en: 'In Progress', ar: 'قيد التنفيذ' },
            tone: 'blue',
            hint: { en: 'Someone is working on it', ar: 'حد شغال عليه' },
          },
          {
            label: { en: 'Submitted', ar: 'تم التسليم' },
            tone: 'violet',
            hint: { en: 'Work handed in as a revision', ar: 'الشغل اتسلّم كنسخة' },
          },
          {
            label: { en: 'In Review', ar: 'قيد المراجعة' },
            tone: 'amber',
            hint: { en: 'A reviewer is checking it', ar: 'مراجع بيشيك عليه' },
          },
          {
            label: { en: 'Completed', ar: 'مكتملة' },
            tone: 'green',
            hint: { en: 'Accepted and closed', ar: 'اتقبل واتقفل' },
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Other statuses', ar: 'حالات تانية' },
        items: [
          {
            en: 'Changes Requested: the reviewer sent it back with a reason. Fix it, then submit a new revision (or pick “Resume work” first).',
            ar: 'مطلوب تعديلات: المراجع رجّعه ومعاه السبب. صلّح، وسلّم نسخة جديدة (أو اختار “استئناف العمل” الأول).',
          },
          {
            en: 'Blocked: something stops the work. A reason is required. Managers see it on Home in “Blockers needing attention”.',
            ar: 'معطلة: في حاجة موقفة الشغل، والسبب لازم يتكتب. المديرين بيشوفوها في الرئيسية في كارت “عوائق تحتاج انتباهًا”.',
          },
          {
            en: 'Pending Approval: waiting for the approvers named in the approval policy. They decide from Approvals and the task moves by itself; nobody moves it by hand.',
            ar: 'بانتظار الاعتماد: مستني المعتمِدين اللي في سياسة الاعتماد. بيقرروا من “الموافقات”، والتاسك بيتنقل لوحده؛ محدش بيحركه بإيده.',
          },
          {
            en: 'Cancelled: no longer needed. “Cancel task” and “Restore to backlog” need a reason and are for people who can assign tasks.',
            ar: 'ملغاة: مبقاش مطلوب. “إلغاء المهمة” و“استعادة إلى الأعمال المتراكمة” محتاجين سبب، ومتاحين للي يقدر يوزّع التاسكات.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'If you do the work', ar: 'لو انت اللي بتشتغل' },
        roles: [
          'employee',
          'creator_designer',
          'team_lead',
          'project_manager',
          'department_manager',
        ],
        link: '/me/tasks',
        items: [
          {
            en: 'Open My work → “My tasks” and press the task. You only see tasks you are assigned to.',
            ar: 'افتح “عملي” ثم “مهامي” واضغط على التاسك. بتشوف بس التاسكات اللي متوزعة عليك.',
          },
          {
            en: 'Read the description and the acceptance criteria: you will have to tick every criterion before you can submit.',
            ar: 'اقرا الوصف والمعايير: لازم تعلّم على كل المعايير قبل ما تقدر تسلّم.',
          },
          {
            en: 'Press “Move to” → “Start work”. The task becomes In Progress.',
            ar: 'اضغط “نقل إلى” ثم “بدء العمل”. التاسك يبقى قيد التنفيذ.',
          },
          {
            en: 'Log your time from My work → “Time” (/me/time): pick the task and press “Start timer”, or add minutes by hand with “Add entry”. On Home, “Open timer” takes you there.',
            ar: 'سجّل وقتك من “عملي” ثم “الوقت” (/me/time): اختار التاسك واضغط “ابدأ المؤقت”، أو ضيف الدقايق بإيدك من “أضف إدخالًا”. وفي الرئيسية زرار “فتح المؤقت” بيوديك هناك.',
          },
          {
            en: 'If you get stuck, press “Move to” → “Block” and write the reason. When it is solved, press “Move to” → “Unblock” and pick the status to return to.',
            ar: 'لو اتعطلت، اضغط “نقل إلى” ثم “تعليق” واكتب السبب. ولما تتحل، اضغط “نقل إلى” ثم “رفع التعليق” واختار الحالة اللي ترجعلها.',
          },
          {
            en: 'When you finish, press the dark “Submit for review” button, or drag the card to “Submitted” on the board. In the list, tick several tasks and use “Change status” → “Submitted” to hand them in together with one note.',
            ar: 'لما تخلص، اضغط الزرار الغامق “تسليم للمراجعة”، أو اسحب الكارت لعمود “تم التسليم” في اللوحة. وفي القائمة علّم على كذا مهمة واختار “تغيير الحالة” ثم “تم التسليم” عشان تسلمهم مرة واحدة بملاحظة واحدة.',
          },
          {
            en: 'Write what you did in a few words. A file is optional: upload it with “Upload the deliverable” on the task page; it appears in the list after the virus scan finds it clean. You need a note or a file.',
            ar: 'اكتب عملت إيه في كام كلمة. الملف اختياري: ارفعه من “ارفع الملف المُسلَّم” في صفحة التاسك، وهيظهر في القائمة بعد ما الفحص يطلع إنه سليم. لازم ملاحظة أو ملف.',
          },
          {
            en: 'Press “Submit revision N”. Each submission is frozen as a numbered revision, and your reviewer gets a notification.',
            ar: 'اضغط “تسليم النسخة N”. كل تسليم بيتقفل كنسخة مترقّمة، والمراجع بيوصله إشعار.',
          },
          {
            en: 'If it comes back as Changes Requested, read the reason, fix, and submit again: that becomes the next revision.',
            ar: 'لو رجع “مطلوب تعديلات”، اقرا السبب، وصلّح، وسلّم تاني: ده هيبقى النسخة اللي بعدها.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        roles: ['marketing_manager'],
        text: {
          en: 'Marketing managers can create and assign tasks but cannot move a task’s status or submit work.',
          ar: 'مدير التسويق يقدر يعمل تاسكات ويوزعها، لكن ميقدرش يغيّر حالة التاسك أو يسلّم شغل.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'If you review the work', ar: 'لو انت اللي بتراجع' },
        roles: STAFF,
        link: '/notifications',
        items: [
          {
            en: 'Open the task from the “submitted for review” notification (the bell), or from the project’s “Board”. Submissions go to the task’s reviewer, or to the project owner when no reviewer is set. They do not appear in Approvals.',
            ar: 'افتح التاسك من إشعار التسليم للمراجعة (الجرس)، أو من “اللوحة” في المشروع. التسليم بيروح لمراجع التاسك، ولو مفيش مراجع بيروح لمالك المشروع. مش بيظهر في “الموافقات”.',
          },
          {
            en: 'Press “Move to” → “Start review”. The task becomes In Review.',
            ar: 'اضغط “نقل إلى” ثم “بدء المراجعة”. التاسك يبقى قيد المراجعة.',
          },
          {
            en: 'Open the files of the latest revision and read the note.',
            ar: 'افتح ملفات آخر نسخة واقرا الملاحظة.',
          },
          {
            en: 'If it is good, press “Move to” → “Complete task”. If an approval policy covers the task, the option is “Pass review to approval” instead: the task becomes Pending Approval and the approvers find it in Approvals.',
            ar: 'لو كويس، اضغط “نقل إلى” ثم “إكمال المهمة”. ولو في سياسة اعتماد على التاسك، الاختيار هيبقى “تمرير المراجعة للاعتماد”: التاسك يبقى بانتظار الاعتماد، والمعتمِدين يلاقوه في “الموافقات”.',
          },
          {
            en: 'If not, press “Move to” → “Request changes” and write exactly what to fix (required).',
            ar: 'لو محتاج تعديل، اضغط “نقل إلى” ثم “طلب تعديلات” واكتب بالظبط إيه اللي يتعدّل (لازم).',
          },
          {
            en: 'A completed task can be reopened from “Move to” → “Reopen” with a reason; it goes back to In Progress.',
            ar: 'التاسك المكتمل يتفتح تاني من “نقل إلى” ثم “إعادة فتح” مع كتابة السبب، ويرجع قيد التنفيذ.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        roles: [
          'owner',
          'department_manager',
          'team_lead',
          'project_manager',
          'employee',
          'creator_designer',
        ],
        text: {
          en: 'There is no “Approve” button on a task: approving it is “Move to” → “Complete task”. It is done by the task’s “Reviewer”, by people whose project role is “Reviewer”, and by team leads, department managers and the owner. The owner of the organization and the project’s owner and managers can complete their own tasks too; everybody else needs somebody else to review their work. On the board, drag a submitted task to “Completed”; in the list, tick the tasks and use “Change status” → “Completed”.',
          ar: 'مفيش زرار “موافقة” على التاسك: الموافقة هي “نقل إلى” ثم “إكمال المهمة”. بيعملها “المراجع” المكتوب على التاسك، واللي دوره في المشروع “مراجع”، وقائد الفريق ومدير القسم والمالك. مالك المؤسسة وصاحب المشروع ومديرينه يقدروا يكملوا مهامهم هما كمان، وأي حد تاني لازم حد غيره يراجع شغله. وعلى البورد اسحب المهمة المُسلّمة على “مكتملة”، وفي القائمة علّم على المهام واختار “تغيير الحالة” ثم “مكتملة”.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Creating and assigning a task', ar: 'إزاي تعمل تاسك وتوزعه' },
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead', 'marketing_manager'],
        link: '/projects',
        items: [
          {
            en: 'Open the project and press “New task” at the top of Board, List or Calendar. The Board also has an add button in each column.',
            ar: 'افتح المشروع واضغط “مهمة جديدة” فوق في اللوحة أو القائمة أو التقويم. واللوحة كمان فيها زرار إضافة في كل عمود.',
          },
          {
            en: 'Write a clear title and pick the status (Backlog or To Do), priority and due date. You can start from a template. Press “Create task”.',
            ar: 'اكتب عنوان واضح، واختار الحالة (قيد الانتظار أو للتنفيذ)، والأولوية، وتاريخ الاستحقاق. ممكن تبدأ من قالب. اضغط “إنشاء المهمة”.',
          },
          {
            en: 'Open the new task: add the description and the acceptance criteria (what “done” means).',
            ar: 'افتح التاسك الجديد: ضيف الوصف والمعايير (يعني إيه التاسك خلص).',
          },
          {
            en: 'Press “Edit properties”, pick the assignees and the “Reviewer” who checks the work. Only members of the project team can be chosen. With no reviewer, submissions go to the project owner.',
            ar: 'اضغط “تعديل الخصائص” واختار المكلّفين و“المراجع” اللي هيراجع الشغل. لازم يكونوا من فريق المشروع. لو مفيش مراجع، التسليم بيروح لصاحب المشروع.',
          },
          {
            en: 'Each assignee gets a notification and sees the task in My work.',
            ar: 'كل مكلّف بيوصله إشعار ويلاقي التاسك في “عملي”.',
          },
          {
            en: 'Under the task details there are “Files” and comments: attach files there (each one is scanned before it can be downloaded) and discuss the work, using @ to mention a teammate.',
            ar: 'تحت تفاصيل التاسك فيه “الملفات” والتعليقات: ارفع الملفات هناك (كل ملف بيتفحص قبل ما ينفع يتنزّل)، واتناقش في الشغل، واستخدم @ عشان تشاور على زميل.',
          },
        ],
      },
    ],
  },
  {
    id: 'projects',
    title: { en: 'Projects', ar: 'المشاريع' },
    intro: {
      en: 'A project groups tasks, people, files and a budget under one target date.',
      ar: 'المشروع بيجمع التاسكات والناس والملفات والميزانية تحت تاريخ مستهدف واحد.',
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
            hint: { en: 'New projects start here', ar: 'أي مشروع جديد بيبدأ هنا' },
          },
          {
            label: { en: 'Active', ar: 'نشط' },
            tone: 'green',
            hint: { en: '“Activate”', ar: '“تفعيل”' },
          },
          {
            label: { en: 'On hold', ar: 'معلّق' },
            tone: 'amber',
            hint: { en: '“Put on hold” / “Resume”', ar: '“تعليق” / “استئناف”' },
          },
          {
            label: { en: 'Delivered', ar: 'تم التسليم' },
            tone: 'blue',
            hint: {
              en: '“Mark delivered”, once the required deliverables are done and, with a procedure, every gate is approved and every required stage finished',
              ar: '“تحديد كمُسلَّم”، بعد ما المخرجات المطلوبة تخلص، ولو المشروع ماشي بإجراء: كل البوابات تتعتمد والمراحل المطلوبة تخلص',
            },
          },
          {
            label: { en: 'Archived', ar: 'مؤرشف' },
            tone: 'gray',
            hint: {
              en: 'Approvals that were waiting are cancelled. “Restore” brings it back',
              ar: 'الاعتمادات اللي كانت مستنية بتتلغي. “استعادة” بترجّعه',
            },
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Who can change the status', ar: 'مين يقدر يغيّر الحالة' },
        items: [
          {
            en: 'The status buttons are at the top of the project’s Overview.',
            ar: 'أزرار الحالة فوق في “نظرة عامة” بتاعة المشروع.',
          },
          {
            en: 'You see only the projects you are in. The organization owner sees all of them. Activate, put on hold and resume: the project’s owner and managers, and the organization owner.',
            ar: 'بتشوف المشاريع اللي أنت فيها بس، ومالك المؤسسة بيشوفها كلها. التفعيل والتعليق والاستئناف: مالك المشروع والمديرين بتوعه، ومالك المؤسسة.',
          },
          {
            en: 'Mark delivered: the same people. It is refused while required deliverables are still open.',
            ar: 'تحديد كمُسلَّم: نفس الناس. بيترفض لو في مخرجات مطلوبة لسه مفتوحة.',
          },
          {
            en: 'Edit details, archive, restore and delete: the project’s owner and managers, and the organization owner. Nobody else. A delivered project can only be archived or deleted. Delete is in “Actions” and asks for the project code; the project then disappears for everyone and cannot be brought back from Plane.',
            ar: 'تعديل التفاصيل والأرشفة والاستعادة والحذف: مالك المشروع والمديرين بتوعه، ومالك المؤسسة. ومفيش حد تاني. المشروع اللي اتسلّم مينفعش غير يتأرشف أو يتحذف. الحذف من قائمة “الإجراءات” وبيطلب كود المشروع، وبعدها المشروع بيختفي عند الكل ومبيرجعش من Plane.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Starting a project', ar: 'إزاي تبدأ مشروع' },
        roles: ['owner', 'department_manager'],
        link: '/projects/new',
        items: [
          {
            en: 'Press “New project” on Projects, or “Create project” on Home.',
            ar: 'اضغط “مشروع جديد” من المشاريع، أو “إنشاء مشروع” من الرئيسية.',
          },
          {
            en: 'The wizard has five steps: Start, Details, Team, Plan, Review.',
            ar: 'المعالج فيه خمس خطوات: البداية، والتفاصيل، والفريق، والخطة، والمراجعة.',
          },
          {
            en: 'In Details fill in the Project name, Project code (2–6 characters, cannot change later), Owner, Department, Start date, Target date and, if needed, Client name and Objective. Upload the project’s files there too; they are saved in its Files tab.',
            ar: 'في التفاصيل املا اسم المشروع، ورمز المشروع (من 2 لـ 6 حروف، ومش بيتغير بعد كده)، والمالك، والقسم، وتاريخ البدء، والتاريخ المستهدف، ولو محتاج اسم العميل والهدف. وارفع ملفات المشروع من نفس الخطوة، وهتلاقيها في تبويب “الملفات”.',
          },
          {
            en: 'In Team add the people; in Plan add the plan. Then press “Create project”. The project starts as Draft.',
            ar: 'في الفريق ضيف الناس، وفي الخطة ضيف الخطة. بعدها اضغط “إنشاء المشروع”. المشروع بيبدأ مسودة.',
          },
          {
            en: 'When work starts, open Overview and press “Activate”.',
            ar: 'لما الشغل يبدأ، افتح “نظرة عامة” واضغط “تفعيل”.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Adding people to a project', ar: 'إزاي تضيف ناس للمشروع' },
        roles: ['owner', 'department_manager', 'project_manager'],
        items: [
          {
            en: 'Open the project’s “Overview” and find the “Team” card.',
            ar: 'افتح “نظرة عامة” في المشروع ودوّر على كارت “الفريق”.',
          },
          {
            en: 'Pick the person with “Add a person”, choose the “Project role”, and press “Add to team”.',
            ar: 'اختار الشخص من “إضافة شخص”، واختار “الدور في المشروع”، واضغط “إضافة إلى الفريق”.',
          },
          {
            en: 'Only people on the team can be assigned to the project’s tasks.',
            ar: 'بس الناس اللي في الفريق هما اللي ينفع يتوزع عليهم تاسكات المشروع.',
          },
          {
            en: 'To change someone’s role, pick the new one from the list beside their name in the same card. It is saved at once and their tasks stay as they are. The bin removes them from the team.',
            ar: 'عشان تغير دور حد، اختار الدور الجديد من القائمة اللي جنب اسمه في نفس الكارت. بيتحفظ على طول وتاسكاته بتفضل زي ما هي. وعلامة السلة بتشيله من الفريق.',
          },
          {
            en: 'The project’s owner and managers and the organization’s owners can do this. The project owner’s own line is fixed: change the owner from “Edit details”.',
            ar: 'اللي يقدر يعمل كده: صاحب المشروع ومديرينه وowner المنظمة. سطر صاحب المشروع نفسه ثابت: غيّره من “تعديل التفاصيل”.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Project tabs', ar: 'تبويبات المشروع' },
        items: [
          {
            en: 'Overview: a short summary of every other tab, the status buttons, key facts and the Team card. “Analyse the project” gives the status, the top risks, the reasons for delay and the next steps. “Full report” downloads everything about the project.',
            ar: 'نظرة عامة: ملخص قصير لكل التبويبات التانية، وأزرار الحالة، والمعلومات الأساسية، وكارت الفريق. زرار “حلّل المشروع” بيديك الحالة وأهم المخاطر وأسباب التأخير والخطوات الجاية. و“التقرير الكامل” بينزّل كل تفاصيل المشروع.',
          },
          {
            en: 'Work: the delivery stages at the side and their tasks beside them, as a board, a list, a backlog or a calendar.',
            ar: 'العمل: مراحل التسليم على الجنب وتاسكاتها قصادها، كلوحة أو قائمة أو متأخرات أو تقويم.',
          },
          {
            en: 'Timeline: a Gantt chart of tasks and milestones with their dependencies.',
            ar: 'الجدول الزمني: مخطط جانت للتاسكات والمعالم والاعتماديات بينها.',
          },
          {
            en: 'Sprints: short periods of work, usually two weeks. Put tasks in a sprint from the Backlog view, start it, then close it and choose where unfinished tasks go. A starting plan puts its tasks in the sprint of their due date.',
            ar: 'السبرنتات: فترات شغل قصيرة، غالبًا أسبوعين. حط التاسكات في السبرنت من قائمة الانتظار، وابدأه، وفي الآخر اقفله واختار اللي مخلصش يروح فين. وخطة البداية بتحط كل تاسك في السبرنت اللي ميعاده جواه.',
          },
          {
            en: 'Risks: the project’s risks and how they are handled.',
            ar: 'المخاطر: مخاطر المشروع والتعامل معاها.',
          },
          {
            en: 'Budget: planned against actual per line. Seen by the owner and managers of the project, and by organization owners, executives, department and project managers, and marketing managers.',
            ar: 'الميزانية: المخطط قصاد الفعلي لكل بند. بيشوفها مالك المشروع والمديرين بتوعه، ومالك المؤسسة والمدير التنفيذي ومدير القسم ومدير المشروع ومدير التسويق.',
          },
          {
            en: 'Files: everything uploaded to the project, including the files added while creating it. The project’s owner and managers, and organization owners, can delete a file with the bin next to it; it disappears for everyone. A file that is shared with the client, handed in with a task or linked to a stage is not deleted, and Plane says why.',
            ar: 'الملفات: كل اللي اترفع على المشروع، ومعاهم الملفات اللي اتضافت وقت إنشائه. مالك المشروع ومديروه ومالكو المؤسسة يقدروا يحذفوا أي ملف من علامة السلة اللي جنبه، وبيختفي عند الكل. الملف المتشارك مع العميل أو المتسلم مع تاسك أو المربوط بمرحلة مش بيتحذف، وPlane بيقولك السبب.',
          },
          {
            en: 'Settings: project settings, for those who can edit the project or create tasks.',
            ar: 'الإعدادات: إعدادات المشروع، للي يقدر يعدّل المشروع أو يعمل تاسكات.',
          },
        ],
      },
    ],
  },
  {
    id: 'chat',
    title: { en: 'Chat', ar: 'الشات' },
    intro: {
      en: 'Conversations with your team, live, next to the work they are about.',
      ar: 'محادثات مع فريقك لحظة بلحظة، جنب الشغل اللي بتتكلموا عنه.',
    },
    roles: STAFF,
    blocks: [
      {
        kind: 'list',
        title: { en: 'Kinds of conversations', ar: 'أنواع المحادثات' },
        link: '/chat',
        items: [
          {
            en: 'Projects: every project has its own channel. Whoever is on the project is in the channel, and leaves it with the project.',
            ar: 'المشاريع: كل مشروع ليه قناة. اللي في المشروع بيبقى في القناة، ولما يخرج من المشروع بيخرج منها.',
          },
          {
            en: 'Everyone: one channel for the whole organization.',
            ar: 'كل الفريق: قناة واحدة للمؤسسة كلها.',
          },
          {
            en: 'Channels: anyone can create one. Everybody in the organization can find and join an open channel. A private channel is seen only by the people who were added, not even by the owner.',
            ar: 'القنوات: أي حد يقدر يعمل قناة. القناة المفتوحة أي حد في المؤسسة يلاقيها وينضم لها. القناة الخاصة مبيشوفهاش غير اللي اتضافوا، ولا حتى المالك.',
          },
          {
            en: 'Direct messages: with one person, or a group of up to nine people including you.',
            ar: 'الرسائل الخاصة: مع شخص واحد، أو مجموعة لحد تسع أشخاص وانت معاهم.',
          },
          {
            en: 'Your own messages are on the other side, in a dark bubble. Everybody else’s have their picture and name.',
            ar: 'رسايلك انت بتظهر في الناحية التانية جوه فقاعة غامقة. رسايل الباقيين معاها صورتهم واسمهم.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Start a conversation', ar: 'ابدأ محادثة' },
        link: '/chat',
        items: [
          {
            en: 'Press the pencil above the list, then “New message”, “New channel” or “Browse channels”.',
            ar: 'اضغط القلم اللي فوق القائمة، وبعدها “رسالة جديدة” أو “قناة جديدة” أو “تصفح القنوات”.',
          },
          {
            en: 'To jump between conversations press Ctrl+J (⌘J on Mac) and type a few letters of the name.',
            ar: 'عشان تتنقل بين المحادثات بسرعة اضغط Ctrl+J (أو ⌘J على الماك) واكتب كام حرف من الاسم.',
          },
          {
            en: '“Members” at the top of a conversation shows who is in it. In a channel you can add people there; the person who created it can also remove people, edit it and archive it.',
            ar: '“الأعضاء” فوق المحادثة بتوريك مين فيها. وفي القناة تقدر تضيف ناس من هناك، واللي عملها يقدر كمان يشيل ناس ويعدّلها ويأرشفها.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Write, edit and delete', ar: 'اكتب وعدّل واحذف' },
        items: [
          {
            en: 'Press Enter to send and Shift+Enter for a new line. In a list Enter starts the next item. On a phone use the send button.',
            ar: 'اضغط Enter للإرسال وShift+Enter لسطر جديد. وجوه القايمة Enter بيبدأ العنصر اللي بعده. على الموبايل استخدم زرار الإرسال.',
          },
          {
            en: 'Type @ to mention someone who can read the conversation. “Aa” shows the formatting buttons.',
            ar: 'اكتب @ عشان تشير لحد يقدر يقرا المحادثة. زرار “Aa” بيظهر أزرار التنسيق.',
          },
          {
            en: 'Point at a message (or press and hold it on a phone) to copy it or its link, edit or delete it. You can only edit your own. The up arrow in an empty field edits your last message.',
            ar: 'قف على الرسالة (أو اضغط عليها مطوّلًا على الموبايل) عشان تنسخها أو تنسخ الرابط بتاعها أو تعدّلها أو تحذفها. تقدر تعدّل رسايلك انت بس. وسهم لفوق في خانة فاضية بيعدّل آخر رسالة ليك.',
          },
          {
            en: 'Without a connection your message stays on the screen and is sent when you are back. If it says “Not sent”, press “Send again”; it never arrives twice.',
            ar: 'لو النت قطع رسالتك بتفضل على الشاشة وتتبعت لما ترجع. لو مكتوب “لم تُرسل” اضغط “أعد الإرسال”، ومش هتوصل مرتين.',
          },
        ],
      },
      {
        kind: 'list',
        title: {
          en: 'Threads, reactions, files and pins',
          ar: 'الردود والتفاعلات والملفات والتثبيت',
        },
        link: '/chat',
        items: [
          {
            en: 'Reply in a thread: point at a message and press the speech bubble. The answers open beside the conversation, and the message shows how many there are. The people in the thread are notified.',
            ar: 'الرد في محادثة فرعية: قف على الرسالة واضغط فقاعة الكلام. الردود بتفتح جنب المحادثة، والرسالة بيظهر عليها عددهم. واللي مشاركين في الردود بيوصلهم إشعار.',
          },
          {
            en: 'React with one press on 👍 or ✅, or choose another emoji. Press a reaction again to take it back.',
            ar: 'التفاعل: ضغطة واحدة على 👍 أو ✅، أو اختار رمز تاني. ولو ضغطت على نفس التفاعل تاني بيتشال.',
          },
          {
            en: 'Files: use the paper clip, drop files on the conversation, or paste a picture. Up to 10 per message; for a very large file, such as a long video, share a link. Everybody can open a file once its virus check is done. A press on a picture shows it large; videos and sound play in the conversation; other files are downloaded.',
            ar: 'الملفات: من مشبك الورق، أو اسحب الملفات على المحادثة، أو الصق صورة. لحد 10 في الرسالة، ولو الملف كبير جدا (زي فيديو طويل) ابعت لينك ليه. والملف بيفتح للكل بعد ما فحص الفيروسات يخلص. الضغط على الصورة بيكبّرها، والفيديو والصوت بيشتغلوا جوه المحادثة، وباقي الملفات بتنزل على جهازك.',
          },
          {
            en: 'Pin a message that people come back to. “Pinned messages” and “Files” are in the menu at the top of the conversation.',
            ar: 'ثبّت الرسالة اللي الفريق بيرجع لها. “الرسائل المثبتة” و“الملفات” في القائمة اللي فوق المحادثة.',
          },
          {
            en: 'Search with the magnifier at the top, in this conversation or in all of yours. A press on a result goes to that message.',
            ar: 'ابحث من العدسة اللي فوق، في المحادثة دي أو في كل محادثاتك. والضغط على نتيجة بيوديك للرسالة نفسها.',
          },
          {
            en: 'Catch up quickly: after you were away, press “Summarize” on the “New messages” line, or “Summary” in the menu. It shows who wrote, where you are mentioned and, when AI is on, the main points. A press on a point goes to its message.',
            ar: 'الحق اللي فاتك بسرعة: لما ترجع اضغط “لخّص” على سطر “الرسائل الجديدة”، أو “ملخص” من القائمة. هتشوف مين كتب، وفين أشاروا لك، ولو الذكاء الاصطناعي شغال هتشوف أهم النقاط. والضغط على نقطة بيوديك لرسالتها.',
          },
          {
            en: 'Mute a busy conversation from its menu: no badge any more, except when somebody mentions you.',
            ar: 'اكتم المحادثة الزحمة من قائمتها: مش هيظهر عداد، إلا لو حد أشار لك.',
          },
          {
            en: 'A green dot means the person has Plane open now, and the line under the field shows who is writing.',
            ar: 'النقطة الخضرا معناها إن الشخص فاتح Plane دلوقتي، والسطر اللي تحت خانة الكتابة بيوريك مين بيكتب.',
          },
          {
            en: 'Get told while Plane is closed: press “Turn on” under the list of conversations, or switch on “Notifications on this device” in Notifications → Preferences, and allow it in the browser. You hear about direct messages, mentions and answers in your threads. The notification says who wrote, never the text. Do it once on each device. Signing out stops it on that device. No switch there means that browser cannot do it.',
            ar: 'اعرف بالجديد وPlane مقفول: اضغط “تفعيل” تحت قائمة المحادثات، أو شغّل “الإشعارات على هذا الجهاز” من الإشعارات ← التفضيلات، ووافق في المتصفح. هيوصلك إشعار بالرسايل الخاصة والإشارات والردود في محادثاتك الفرعية. الإشعار بيقول مين كتب، ومش بيعرض النص. اعملها مرة على كل جهاز، وتسجيل الخروج بيوقفها على الجهاز ده. ولو المفتاح مش ظاهر يبقى المتصفح ده مش بيدعمها.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Chat and your tasks', ar: 'الشات وتاسكاتك' },
        link: '/chat',
        items: [
          {
            en: 'Make a task from a message: point at the message and press “Create a task”. The title comes from the message, and the person it mentions is suggested. The task stays as a card under the message, with its status now.',
            ar: 'اعمل تاسك من رسالة: قف على الرسالة واضغط “إنشاء مهمة”. العنوان بييجي من الرسالة، والشخص اللي متشاورله فيها بيتقترح. والتاسك بتفضل كارت تحت الرسالة وعليها حالتها دلوقتي.',
          },
          {
            en: 'Paste the link of a task and its card appears. Everybody sees only the tasks they have access to.',
            ar: 'الصق لينك تاسك وهيظهر الكارت بتاعها. وكل واحد بيشوف بس التاسكات اللي ليه صلاحية عليها.',
          },
          {
            en: 'The task’s page has “Came from chat”, which goes back to the message.',
            ar: 'صفحة التاسك فيها “جاءت من الشات”، وبترجعك للرسالة.',
          },
          {
            en: 'The channel of a project says when a task is completed, a milestone is reached or the project’s status changes. These lines never count as unread. Whoever runs the project can switch them off from the channel’s menu: “Stop project updates”.',
            ar: 'قناة المشروع بتقول لما تاسك تخلص أو مرحلة رئيسية تتحقق أو حالة المشروع تتغير. السطور دي مش بتتحسب كرسايل جديدة. واللي بيدير المشروع يقدر يوقفها من قائمة القناة: “إيقاف تحديثات المشروع”.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'Bold names have something new. A blue number is for you: a mention or a direct message. The Chat button in the sidebar shows the same number on every page.',
          ar: 'الاسم الغامق فيه جديد. والرقم الأزرق ليك انت: إشارة أو رسالة خاصة. وزرار الشات في القائمة الجانبية بيظهر نفس الرقم في كل صفحة.',
        },
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Turn it on with the “Chat” feature flag (Admin → Settings). It is off until you do.',
          ar: 'شغّله من علامة الميزة “الشات” (الإدارة ← الإعدادات). بيفضل مقفول لحد ما تشغّله.',
        },
        roles: ['owner'],
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Messages are kept for ever unless you choose a number of days in Admin → Settings: “Keep chat messages (days)”, from 30 days to 10 years. Older messages and their files are then deleted for everybody and cannot come back. A thread goes as a whole, once its last answer is old enough, and nothing under a legal hold is deleted.',
          ar: 'الرسايل بتفضل محفوظة دايمًا، إلا لو اخترت عدد أيام من الإدارة ← الإعدادات: “مدة الاحتفاظ برسائل الشات (بالأيام)”، من 30 يوم لحد 10 سنين. ساعتها الرسايل الأقدم وملفاتها بتتمسح عند الكل ومش بترجع. المحادثة الفرعية بتتمسح كلها مع بعض لما آخر رد فيها يبقى قديم، وأي حاجة عليها حجز قانوني مش بتتمسح.',
        },
        roles: ['owner'],
      },
    ],
  },
  {
    id: 'assistant',
    title: { en: 'Plane Assistant (Ask Plane)', ar: 'مساعد Plane (اسأل Plane)' },
    intro: {
      en: 'A chat panel on every page that answers questions about your work and prepares actions for you. It works with your own permissions and never changes anything until you confirm.',
      ar: 'لوحة محادثة في كل صفحة بتجاوب على أسئلتك عن شغلك وبتجهّز لك إجراءات. بتشتغل بصلاحياتك أنت، ومبتغيرش أي حاجة غير لما تأكد.',
    },
    roles: STAFF.filter((r) => r !== 'publisher'),
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Ask a question or get something done', ar: 'اسأل سؤال أو خلّص حاجة' },
        items: [
          {
            en: 'Click “Ask Plane” in the top bar, or press Alt+J. On a phone the assistant opens full screen.',
            ar: 'اضغط “اسأل Plane” في الشريط العلوي، أو اضغط Alt+J. على الموبايل المساعد بيفتح بملء الشاشة.',
          },
          {
            en: 'Type in English or Arabic and press Enter (Shift+Enter for a new line). The assistant answers in the language of the interface.',
            ar: 'اكتب بالعربي أو بالإنجليزي واضغط Enter (Shift+Enter لسطر جديد). المساعد بيرد بلغة الواجهة.',
          },
          {
            en: 'Small chips such as “used: get_task” show what it looked up. It knows which page you are on, so “this project” works.',
            ar: 'العلامات الصغيرة زي “استخدم: get_task” بتوضح هو بص على إيه. وهو عارف إنت في أنهي صفحة، فـ“هذا المشروع” بتشتغل.',
          },
          {
            en: 'Ask “What is the status of project X?” to get its phase, progress, overdue work, risks and next gate. Answers use bold text, lists and links where they help.',
            ar: 'اسأل “ما حالة مشروع كذا؟” عشان تعرف المرحلة والتقدم والشغل المتأخر والمخاطر والبوابة الجاية. والردود بتستخدم خط عريض وقوائم ولينكات لما تفيد.',
          },
          {
            en: 'When you ask for a change (create a task, log time, approve…), a card “Needs your confirmation” shows exactly what will happen, in your language, with names and dates rather than ids. Press Confirm to run it, or Cancel. A card expires after 15 minutes.',
            ar: 'لما تطلب تغيير (إنشاء تاسك، تسجيل وقت، موافقة…)، بيظهر كارت “يحتاج تأكيدك” فيه بالظبط اللي هيحصل، بلغتك وبالأسماء والتواريخ مش بالأرقام التعريفية. اضغط “تأكيد” عشان يتنفذ، أو “إلغاء”. الكارت بينتهي بعد 15 دقيقة.',
          },
          {
            en: 'After confirming, “Open” takes you to what was created. If it could not be done (for example you have no access to that project), the card says so and nothing changes. If you have no access to the target at all, the assistant says so up front and no card appears. If your role cannot do something at all, the assistant tells you plainly instead of offering something else. Your message is kept even if you close the panel while it is answering. “New chat” starts over; “History” reopens an earlier conversation.',
            ar: 'بعد التأكيد، “فتح” بيوديك للحاجة اللي اتعملت. ولو ماينفعش يتنفذ (مثلًا مالكش صلاحية على المشروع ده)، الكارت بيقولك كده ومفيش حاجة بتتغير. ولو مالكش وصول للحاجة دي أصلًا، المساعد بيقولك من الأول ومن غير ما يظهر كارت. ولو دورك مايسمحش بالحاجة دي خالص، المساعد بيقولك ده بوضوح بدل ما يعرض عليك حاجة تانية. ورسالتك بتتحفظ حتى لو قفلت اللوحة وهو بيرد. “محادثة جديدة” بتبدأ من الأول، و“السجل” بيفتح محادثة قديمة.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'The assistant can only do what you can do in Plane. If you lack a permission it tells you so. Conversations are private to you and are deleted after the organization’s AI retention period.',
          ar: 'المساعد يقدر يعمل بس اللي إنت تقدر تعمله في Plane. لو ناقصك صلاحية هيقولك. المحادثات خاصة بيك وبتتمسح بعد مدة الاحتفاظ بالذكاء الاصطناعي اللي حددتها المؤسسة.',
        },
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Administrators turn it on with the “Plane Assistant” feature flag (Admin → Settings); it also needs “AI assistance” on. Each person can send up to 50 messages a day.',
          ar: 'المسؤولين بيشغّلوه من علامة الميزة “مساعد Plane” (الإدارة ← الإعدادات)، ولازم “مساعدة الذكاء الاصطناعي” تكون شغالة كمان. كل شخص يقدر يبعت لحد 50 رسالة في اليوم.',
        },
        roles: ['owner'],
      },
    ],
  },
  {
    id: 'mcp-server',
    title: {
      en: 'Connect Claude and other AI apps (MCP)',
      ar: 'ربط Claude وتطبيقات الذكاء الاصطناعي (MCP)',
    },
    intro: {
      en: 'Plane speaks the Model Context Protocol (MCP), so Claude and other AI apps can read and update your work for you. The app acts as you: it can only see and do what you can.',
      ar: 'يدعم Plane بروتوكول MCP، فيستطيع Claude وتطبيقات الذكاء الاصطناعي الأخرى قراءة عملك وتحديثه نيابةً عنك. يعمل التطبيق باسمك: فلا يرى ولا يفعل إلا ما تستطيعه أنت.',
    },
    roles: STAFF,
    blocks: [
      {
        kind: 'steps',
        title: {
          en: 'Connect claude.ai or Claude Desktop',
          ar: 'ربط claude.ai أو Claude Desktop',
        },
        link: '/me/connections',
        items: [
          {
            en: 'Open your menu (your name, top right) → “Connections” and copy the MCP server URL.',
            ar: 'افتح قائمتك (اسمك في الأعلى) ثم “الاتصالات”، وانسخ عنوان خادم MCP.',
          },
          {
            en: 'In claude.ai open Settings → Connectors → “Add custom connector” and paste the URL.',
            ar: 'في claude.ai افتح Settings ثم Connectors ثم “Add custom connector”، والصق العنوان.',
          },
          {
            en: 'Under “Advanced settings” choose “Your own OAuth client”, enter the Client ID plan-mcp and leave the secret empty. (“Claude’s OAuth client (CIMD)” is not supported yet.)',
            ar: 'من “Advanced settings” اختر “Your own OAuth client” واكتب معرّف العميل plan-mcp واترك حقل secret فارغًا. (خيار “Claude’s OAuth client (CIMD)” غير مدعوم بعد.)',
          },
          {
            en: 'Press Connect, sign in with your Plane account and press “Allow” on the page that follows. Claude Desktop shows the same connector.',
            ar: 'اضغط Connect وسجّل الدخول بحسابك في Plane ثم اضغط “سماح” في الصفحة التالية. ويظهر الموصّل نفسه في Claude Desktop.',
          },
        ],
      },
      {
        kind: 'p',
        text: {
          en: 'Claude Code: run “claude mcp add --transport http plan <URL>”, then /mcp to sign in. The exact command is on the Connections page.',
          ar: 'في Claude Code: شغّل “claude mcp add --transport http plan <URL>” ثم /mcp لتسجيل الدخول. تجد الأمر كاملًا في صفحة “الاتصالات”.',
        },
      },
      {
        kind: 'p',
        text: {
          en: 'Muse (Meta AI): add the same URL with OAuth, the Client ID plan-mcp and no secret, then sign in with your Plane account.',
          ar: 'في Muse (من Meta AI): أضف العنوان نفسه مع OAuth ومعرّف العميل plan-mcp وبدون secret، ثم سجّل الدخول بحسابك في Plane.',
        },
      },
      {
        kind: 'list',
        title: { en: 'Disconnect an app', ar: 'فصل تطبيق' },
        items: [
          {
            en: '“Connected apps” on the Connections page lists the apps you signed in with. “Disconnect” stops one at once. A connection also ends by itself after 30 days.',
            ar: 'يعرض قسم “التطبيقات المتصلة” في صفحة “الاتصالات” التطبيقات التي سجّلت الدخول بها. زر “فصل” يوقف التطبيق فورًا. وينتهي الربط وحده أيضًا بعد 30 يومًا.',
          },
          {
            en: 'To connect it again: sign out of Plane first, then connect the app.',
            ar: 'لربطه من جديد: سجّل الخروج من Plane أولًا، ثم اربط التطبيق.',
          },
          {
            en: 'Owners and managers who may suspend a member can cut that person’s apps and tokens: Organization → Members → the member’s menu → “AI apps and tokens”.',
            ar: 'يستطيع المالكون والمديرون الذين يحق لهم إيقاف عضو قطع تطبيقاته ورموزه: المؤسسة ← الأعضاء ← قائمة العضو ← “تطبيقات الذكاء الاصطناعي والرموز”.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'Personal tokens', ar: 'الرموز الشخصية' },
        items: [
          {
            en: 'For apps that cannot sign in with OAuth: on the Connections page create a token (read only, or read and write; 30, 90 or 365 days) and send it as “Authorization: Bearer plan_pat_…”.',
            ar: 'للتطبيقات التي لا تستطيع تسجيل الدخول عبر OAuth: أنشئ رمزًا من صفحة “الاتصالات” (قراءة فقط، أو قراءة وكتابة؛ لمدة 30 أو 90 أو 365 يومًا) وأرسله بهذا الشكل: “Authorization: Bearer plan_pat_…”.',
          },
          {
            en: 'The token is shown only once. Copy it right away; Plane keeps only a fingerprint of it.',
            ar: 'يظهر الرمز مرة واحدة فقط، فانسخه فورًا؛ لا يحتفظ Plane إلا ببصمة منه.',
          },
          {
            en: '“Revoke” stops a token at once. The list shows when each token was last used.',
            ar: '“إلغاء الرمز” يوقفه فورًا. وتوضّح القائمة آخر مرة استُخدم فيها كل رمز.',
          },
          {
            en: '“Recent MCP activity” on the same page lists your last 20 actions through MCP apps (when, what, which app). Only you see it.',
            ar: 'يعرض قسم “آخر نشاط عبر MCP” في الصفحة نفسها آخر 20 إجراءً نفّذته عبر تطبيقات MCP (متى، وماذا، وبأي تطبيق). ولا يظهر إلا لك.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Approve what an app wants to do', ar: 'الموافقة على ما يريد التطبيق فعله' },
        link: '/me/connections',
        items: [
          {
            en: 'Deleting, roles, invitations, client access, test accounts and social accounts never happen on the word of an AI app. Plane gives the app a link and sends you a notification.',
            ar: 'الحذف والأدوار والدعوات ودخول العملاء والحسابات التجريبية وحسابات التواصل لا تتم أبدًا بكلمة من تطبيق ذكاء اصطناعي. يعطي Plane التطبيق رابطًا ويرسل إليك إشعارًا.',
          },
          {
            en: 'Open it: “Waiting for your approval” at the top of Connections shows which app asks, for what, and for which record.',
            ar: 'افتحه: يعرض قسم “بانتظار موافقتك” أعلى صفحة “الاتصالات” أي تطبيق يطلب، وماذا يطلب، وعلى أي عنصر.',
          },
          {
            en: 'Press “Approve” only if you asked for it, then let the app continue. It can do this one action, once. “Reject” stops it. A request lasts 15 minutes.',
            ar: 'اضغط “موافقة” فقط إذا كنت أنت من طلب ذلك، ثم دع التطبيق يكمل. يستطيع تنفيذ هذا الإجراء وحده مرة واحدة. و“رفض” يوقفه. تبقى الطلبات 15 دقيقة.',
          },
          {
            en: 'No app and no assistant can show a stored password of a test account. You reveal it yourself on the project page.',
            ar: 'لا يستطيع أي تطبيق ولا المساعد عرض كلمة مرور محفوظة لحساب تجريبي. أنت تعرضها بنفسك من صفحة المشروع.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'Sensitive actions (deciding approvals, moving projects and similar) ask the app to confirm first. Up to 60 tool calls a minute per person. Every change made through an app appears in the audit log with a “via …” badge naming the app.',
          ar: 'تطلب الإجراءات الحساسة (البتّ في الموافقات ونقل حالة المشاريع وما شابههما) تأكيدًا من التطبيق أولًا. والحد الأقصى 60 استدعاء أداة في الدقيقة لكل شخص. ويظهر كل تغيير يُجرى من تطبيق في سجل التدقيق بشارة “عبر …” تحمل اسم التطبيق.',
        },
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Administrators turn this on with the “MCP server” feature flag (Admin → Settings). While it is off, “Connections” is hidden and apps cannot connect.',
          ar: 'يفعّل المسؤولون هذه الميزة من علامة الميزة “خادم MCP” (الإدارة ثم الإعدادات). وما دامت معطّلة تختفي صفحة “الاتصالات” ولا تستطيع التطبيقات الاتصال.',
        },
        roles: ['owner'],
      },
    ],
  },
  {
    id: 'daily',
    title: { en: 'Daily report, time and leave', ar: 'التقرير اليومي والوقت والإجازات' },
    intro: {
      en: 'Small routines that keep managers informed without meetings. All of them live under My work.',
      ar: 'عادات صغيرة بتخلي المديرين عارفين اللي بيحصل من غير اجتماعات. كلها موجودة جوه “عملي”.',
    },
    roles: STAFF.filter((r) => r !== 'executive'),
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Daily report (every working day)', ar: 'التقرير اليومي (كل يوم شغل)' },
        link: '/me/report',
        items: [
          { en: 'Open My work → “Daily report”.', ar: 'افتح “عملي” ثم “التقرير اليومي”.' },
          {
            en: 'Answer “What did you get done today?” (required), then “Plan for tomorrow” and “Time logged” (hours and minutes).',
            ar: 'جاوب على “ما الذي أنجزته اليوم؟” (لازم)، وبعدها “خطة الغد” و“الوقت المسجل” (ساعات ودقائق).',
          },
          {
            en: 'Under “Blockers” pick “None” or “I have a blocker”. A blocker itself is flagged on the task (“Move to” → “Block”).',
            ar: 'في “العوائق” اختار “لا يوجد” أو “لدي عائق”. والعائق نفسه بيتسجل على التاسك (“نقل إلى” ثم “تعليق”).',
          },
          {
            en: 'Press “Submit report”, or “Save draft” to finish later. Drafts are private.',
            ar: 'اضغط “إرسال التقرير”، أو “حفظ كمسودة” عشان تكمّل بعدين. المسودة محدش بيشوفها غيرك.',
          },
          {
            en: 'You can write the report for today or the two days before, and change a sent report with “Update report”.',
            ar: 'تقدر تكتب تقرير النهارده أو اليومين اللي قبله، وتعدّل تقرير اتبعت من “تحديث التقرير”.',
          },
        ],
      },
      {
        kind: 'p',
        roles: ['owner', 'department_manager', 'project_manager', 'team_lead', 'marketing_manager'],
        link: '/me/team-reports',
        text: {
          en: 'Managers: Home shows how many people submitted today. To see who, and read the reports, open My work → “Team reports”.',
          ar: 'للمديرين: الرئيسية بتوريك عدد اللي سلّموا النهارده. عشان تعرف مين وتقرا التقارير، افتح “عملي” ثم “تقارير الفريق”.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Logging time', ar: 'تسجيل الوقت' },
        link: '/me/time',
        items: [
          { en: 'Open My work → “Time”.', ar: 'افتح “عملي” ثم “الوقت”.' },
          {
            en: 'Pick the task and press “Start timer”; stop it when you finish.',
            ar: 'اختار التاسك واضغط “ابدأ المؤقت”، ووقّفه لما تخلص.',
          },
          {
            en: 'Or add time by hand: enter minutes, or a start and end time, and press “Add entry”.',
            ar: 'أو ضيف الوقت بإيدك: اكتب الدقايق، أو وقت البداية والنهاية، واضغط “أضف إدخالًا”.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Timesheet (end of each period)', ar: 'جدول الوقت (آخر كل فترة)' },
        link: '/me/timesheets',
        items: [
          {
            en: 'The period is a week or a month, as your organization set it. You can submit only after the period has ended, and not while a timer is still running.',
            ar: 'الفترة أسبوع أو شهر حسب إعداد المؤسسة. مش هتقدر تسلّم غير بعد ما الفترة تخلص، ومش وانت سايب مؤقت شغال.',
          },
          {
            en: 'Open My work → “Timesheets”, check the entries, and press “Submit for approval”.',
            ar: 'افتح “عملي” ثم “جداول الوقت”، راجع الإدخالات، واضغط “تسليم للموافقة”.',
          },
          {
            en: 'While it waits you can “Withdraw” it. The approver named in your organization’s timesheet approval route decides in Approvals.',
            ar: 'وهو مستني تقدر “سحب”. المعتمد اللي محدد في مسار موافقة جداول الوقت بتاع مؤسستك بيقرر من “الموافقات”.',
          },
          {
            en: 'If it comes back, fix the time and press “Submit again”. An approved period is locked.',
            ar: 'لو رجعلك، صلّح الوقت واضغط “تسليم مرة أخرى”. الفترة المعتمدة بتتقفل.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        roles: ['owner'],
        text: {
          en: 'Timesheets need an approval route. If no timesheet template exists in Approvals → “Templates”, submitting fails with “No approval policy for timesheets exists yet”.',
          ar: 'جداول الوقت محتاجة مسار موافقة. لو مفيش قالب لجداول الوقت في “الموافقات” ثم “القوالب”، التسليم هيفشل برسالة إن مفيش سياسة موافقة لجداول الوقت.',
        },
      },
      {
        kind: 'p',
        roles: ['owner', 'department_manager', 'project_manager'],
        link: '/me/timesheets/review',
        text: {
          en: 'Managers: “Review timesheets” lists your people’s periods and lets you reopen an approved one for correction.',
          ar: 'للمديرين: “مراجعة جداول الوقت” بتعرض فترات فريقك، وتقدر منها تعيد فتح فترة معتمدة للتصحيح.',
        },
      },
      {
        kind: 'steps',
        title: { en: 'Leave', ar: 'الإجازات' },
        link: '/me/leave',
        items: [
          { en: 'Open My work → “Leave”.', ar: 'افتح “عملي” ثم “الإجازات”.' },
          {
            en: 'Pick the first day, the last day and the kind (Annual, Sick, Unpaid, Other), then press “Send request”.',
            ar: 'اختار أول يوم وآخر يوم والنوع (سنوية، مرضية، بدون أجر، أخرى)، واضغط “إرسال الطلب”.',
          },
          {
            en: 'The approver named in the “Leave request” approval template decides in Approvals. Until then you can press “Withdraw”. Managers ask the same way for their own leave: they can record leave for their team, not for themselves.',
            ar: 'المعتمد اللي محدد في قالب موافقة “طلب إجازة” بيقرر من “الموافقات”. ولحد ما يقرر تقدر تضغط “سحب الطلب”. والمديرين بيطلبوا إجازتهم بنفس الطريقة: يقدروا يسجلوا إجازة لفريقهم، مش لنفسهم.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        roles: ['owner'],
        text: {
          en: 'For leave to reach the right manager: give each department its “Manager” (Organization → Departments → Edit), and set the “Leave request” template’s approver to “Department manager” (Approvals → Templates). When no approver can be found, the request goes to the Owners.',
          ar: 'عشان الإجازة توصل للمدير الصح: حدد “المدير” لكل قسم (المؤسسة ثم الأقسام ثم تعديل)، وخلي معتمد قالب “طلب إجازة” هو “مدير القسم” (الموافقات ثم القوالب). لو مفيش معتمد يتلاقى، الطلب بيروح للمالكين.',
        },
      },
    ],
  },
  {
    id: 'content-plan',
    title: {
      en: 'Content plan: the posts of the month',
      ar: 'خطة المحتوى: منشورات الشهر',
    },
    intro: {
      en: 'What goes out, when, and on which platform. It opens when you press Studio, and it takes the place of the monthly sheet.',
      ar: 'إيه اللي هينزل، وإمتى، وعلى أي منصة. بتفتح لما تدوس على الاستوديو، وهي بديل الشيت الشهري.',
    },
    roles: ['owner', 'executive', 'marketing_manager', 'creator_designer', 'publisher'],
    blocks: [
      {
        kind: 'list',
        title: {
          en: 'Find your way',
          ar: 'إزاي تتحرك فيها',
        },
        link: '/studio/plan',
        items: [
          {
            en: 'Choose the plan at the top: “All plans”, “Company plan”, or one project. You see the plans of the projects you can open.',
            ar: 'اختار الخطة من فوق: “كل الخطط” أو “خطة الشركة” أو مشروع معين. بتشوف خطط المشاريع اللي تقدر تفتحها.',
          },
          {
            en: 'Move between the months with the arrows, and switch between “Table” and “Calendar”. On a phone the table becomes cards.',
            ar: 'اتنقل بين الشهور بالأسهم، وبدّل بين “جدول” و“تقويم”. على الموبايل الجدول بيبقى كروت.',
          },
          {
            en: 'Search, and filter by status, platform or type. The address of the page keeps your choice, so you can send the link to a colleague.',
            ar: 'ابحث وفلتر بالحالة أو المنصة أو النوع. لينك الصفحة بيحتفظ باختيارك، فتقدر تبعته لزميلك.',
          },
          {
            en: '“Columns” chooses what the table shows, and the list next to it sorts by date, rating or views.',
            ar: '“الأعمدة” بتختار اللي يظهر في الجدول، والقايمة اللي جنبها بترتب بالموعد أو التقييم أو المشاهدات.',
          },
          {
            en: 'A line at the top tells you when posts are past their time and not out yet. “Show them” lists them from all months.',
            ar: 'لو فيه منشورات فات موعدها ولسه ما نزلتش هتلاقي سطر فوق بيقولك. “اعرضها” بتجيبهم من كل الشهور.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Add a post',
          ar: 'إضافة منشور',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        items: [
          {
            en: 'Press “New post”, or press a day in the calendar.',
            ar: 'دوس “منشور جديد”، أو دوس على يوم في التقويم.',
          },
          {
            en: 'Set the date, the time if you know it, the type, the plan and the platforms. The time zone of your organization is written under the time.',
            ar: 'حدد التاريخ، والوقت لو عارفه، والنوع، والخطة، والمنصات. المنطقة الزمنية لمؤسستك مكتوبة تحت الوقت.',
          },
          {
            en: 'Write the heading and the caption. All platforms use this caption. To give one platform a different text, choose it under “Caption for” and press “Own text for …”.',
            ar: 'اكتب العنوان والكابشن. كل المنصات بتستخدم الكابشن ده. لو عايز نص مختلف لمنصة، اختارها من “الكابشن لمنصة” ودوس “نص خاص لمنصة …”.',
          },
          {
            en: 'Describe the image, paste the design link, then press “Add the post”. An idea can be added without a heading.',
            ar: 'اكتب وصف الصورة والصق رابط التصميم، وبعدها دوس “أضف المنشور”. الفكرة ممكن تتضاف من غير عنوان.',
          },
        ],
      },
      {
        kind: 'flow',
        title: {
          en: 'Status of a post',
          ar: 'حالة المنشور',
        },
        states: [
          {
            label: {
              en: 'Idea',
              ar: 'فكرة',
            },
            tone: 'gray',
            hint: {
              en: 'Only a thought. It may have no heading yet.',
              ar: 'لسه فكرة، وممكن تكون من غير عنوان.',
            },
          },
          {
            label: {
              en: 'Ready',
              ar: 'جاهز',
            },
            tone: 'blue',
            hint: {
              en: 'Written and designed, waiting to go out.',
              ar: 'اتكتب واتصمم ومستني النشر.',
            },
          },
          {
            label: {
              en: 'In One OS',
              ar: 'على One OS',
            },
            tone: 'teal',
            hint: {
              en: 'It is in the publishing tool.',
              ar: 'موجود في أداة النشر.',
            },
          },
          {
            label: {
              en: 'Scheduled',
              ar: 'مجدول',
            },
            tone: 'violet',
            hint: {
              en: 'It has a time to go out by itself.',
              ar: 'ليه ميعاد وهينزل فيه.',
            },
          },
          {
            label: {
              en: 'Published',
              ar: 'تم النشر',
            },
            tone: 'green',
            hint: {
              en: 'Out on its platforms.',
              ar: 'نزل على منصاته.',
            },
          },
          {
            label: {
              en: 'Failed',
              ar: 'فشل النشر',
            },
            tone: 'red',
            hint: {
              en: 'It did not go out. The reason can be written per platform.',
              ar: 'ما نزلش. السبب ممكن يتكتب لكل منصة.',
            },
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'After publishing',
          ar: 'بعد النشر',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        items: [
          {
            en: 'Open the post and tick “Out?” for each platform it went out on. When only some are ticked, the table says so, for example “Out on 2 of 3”.',
            ar: 'افتح المنشور وعلّم على “نُشر؟” قدام كل منصة نزل عليها. لو علّمت على بعضهم بس، الجدول بيقولك، زي “نُشر على 2 من 3”.',
          },
          {
            en: 'Paste the link of the post on each platform, and write its views and engagement.',
            ar: 'الصق رابط المنشور على كل منصة، واكتب المشاهدات والتفاعل.',
          },
          {
            en: 'Rate it from 1 to 5 stars, then sort by “Highest rated” to learn what works.',
            ar: 'قيّمه من 1 لـ 5 نجوم، وبعدها رتب بـ“الأعلى تقييمًا” عشان تعرف إيه اللي بينجح.',
          },
        ],
      },
      {
        kind: 'list',
        title: {
          en: 'Quick changes',
          ar: 'تعديلات سريعة',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        items: [
          {
            en: 'Change the status, the stars and the notes right in the table, without opening the post.',
            ar: 'غيّر الحالة والنجوم والملاحظات من الجدول على طول، من غير ما تفتح المنشور.',
          },
          {
            en: 'If a colleague changed the same post while you were writing, nothing is overwritten: Plane tells you and opens the newest version when you ask.',
            ar: 'لو زميلك عدّل نفس المنشور وإنت بتكتب، مفيش حاجة بتتمسح: Plane بيقولك وبيفتح أحدث نسخة لما تطلب.',
          },
          {
            en: 'Deleted a post by mistake? Press “Undo” in the message that appears.',
            ar: 'مسحت منشور بالغلط؟ دوس “تراجع” في الرسالة اللي بتظهر.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Idea bank',
          ar: 'بنك الأفكار',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        link: '/studio/plan/ideas',
        items: [
          {
            en: 'Open “Idea bank”, write the idea and press Enter. It needs no date.',
            ar: 'افتح “بنك الأفكار”، اكتب الفكرة ودوس Enter. مش محتاجة تاريخ.',
          },
          {
            en: 'Add details, platforms or a project with the pencil.',
            ar: 'ضيف تفاصيل أو منصات أو مشروع من علامة القلم.',
          },
          {
            en: 'Press “Turn into a post” and choose the day. The post opens in the plan, ready to finish.',
            ar: 'دوس “حوّلها إلى منشور” واختار اليوم. المنشور بيفتح في الخطة جاهز تكمّله.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Import a sheet',
          ar: 'استيراد شيت',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        link: '/studio/plan/import',
        items: [
          {
            en: 'Press “Import” and choose an Excel (.xlsx) or CSV file, up to 10 MB. “Download an empty template” gives you a file to start from.',
            ar: 'دوس “استيراد” واختار ملف Excel (بصيغة .xlsx) أو CSV لحد 10 ميجابايت. “نزّل نموذجًا فارغًا” بيديك ملف تبدأ منه.',
          },
          {
            en: 'Check where each column goes. Plane suggests it from the names, in Arabic or English, and remembers your choice for the next sheet.',
            ar: 'راجع كل عمود هيروح فين. Plane بيقترح من الأسماء، عربي أو إنجليزي، وبيفتكر اختيارك للشيت الجاي.',
          },
          {
            en: 'Match words that were not recognised, such as an unusual status or platform name.',
            ar: 'وحّد الكلمات اللي ما اتعرفتش، زي اسم حالة أو منصة مكتوب بشكل غريب.',
          },
          {
            en: 'Review the rows. Correct mistakes in place, ignore what you do not need, and decide what happens to duplicates.',
            ar: 'راجع الصفوف. صحّح الأخطاء في مكانها، وتجاهل اللي مش محتاجه، وقرر المكرر يتعمل فيه إيه.',
          },
          {
            en: 'Confirm. Nothing enters the plan before this step.',
            ar: 'أكّد. مفيش حاجة بتدخل الخطة قبل الخطوة دي.',
          },
          {
            en: 'Something wrong? “Undo this import” takes it all back. Posts that were changed after the import stay as they are.',
            ar: 'فيه حاجة غلط؟ “تراجع عن الاستيراد” بيرجّع كله. المنشورات اللي اتعدلت بعد الاستيراد بتفضل زي ما هي.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Send to One OS',
          ar: 'الإرسال إلى One OS',
        },
        roles: ['owner', 'marketing_manager', 'creator_designer'],
        items: [
          {
            en: 'This appears once an owner has connected One OS, the tool that publishes the posts. Until then, publish as usual and set the status by hand.',
            ar: 'الجزء ده بيظهر لما المالك يربط One OS، وهو اللي بينشر المنشورات. لحد ما يتربط انشر زي ما إنت متعود وغيّر الحالة بإيدك.',
          },
          {
            en: 'Give the finished posts the status “Ready”, press “Send to One OS”, untick what should wait, and send. A post that did not go stays in the list with the reason.',
            ar: 'خلي حالة المنشورات اللي خلصت “جاهز”، ودوس “إرسال إلى One OS”، وشيل العلامة من اللي لسه بدري عليه، وابعت. المنشور اللي ما وصلش بيفضل في القايمة ومعاه السبب.',
          },
          {
            en: 'The status, the links and the numbers of each platform then come back by themselves, a few minutes after they change in One OS.',
            ar: 'بعد كده الحالة والروابط والأرقام بتاعة كل منصة بترجع لوحدها، بعد دقايق من تغيّرها في One OS.',
          },
          {
            en: 'Changed a post after sending it? Open it and press “Send the changes”. To stop it, press “Take back” before it is published.',
            ar: 'عدّلت المنشور بعد ما بعته؟ افتحه ودوس “إرسال التعديلات”. ولو عايز توقفه دوس “سحب المنشور” قبل ما يتنشر.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Connect One OS',
          ar: 'ربط One OS',
        },
        roles: ['owner'],
        link: '/admin/integrations',
        items: [
          {
            en: 'Open Admin → “Integrations” and find the “One OS” card. It is there when One OS is available on this Plane.',
            ar: 'افتح الإدارة ثم “التكاملات” ودوّر على كارت “One OS”. بيظهر لما One OS يكون متاح على Plane ده.',
          },
          {
            en: 'Paste the key made in One OS and press “Connect”. Plane tries it first, stores it encrypted and never shows it again.',
            ar: 'الصق المفتاح اللي اتعمل في One OS ودوس “ربط”. Plane بيجربه الأول، وبيحفظه مشفر، ومش بيظهر تاني.',
          },
          {
            en: '“Disconnect” deletes the key. Posts already in One OS stay there.',
            ar: '“إلغاء الربط” بيمسح المفتاح. المنشورات اللي وصلت One OS بتفضل هناك.',
          },
        ],
      },
      {
        kind: 'steps',
        title: {
          en: 'Export',
          ar: 'تصدير',
        },
        items: [
          {
            en: 'Press “Export” and choose what: the posts shown now, the whole month, or several months.',
            ar: 'دوس “تصدير” واختار إيه: المعروض دلوقتي، أو الشهر كله، أو عدة شهور.',
          },
          {
            en: 'Choose Excel or CSV and press “Download the file”.',
            ar: 'اختار Excel أو CSV ودوس “نزّل الملف”.',
          },
          {
            en: 'You can edit the file and import it again. Keep the “Plane ID” column: it updates the same posts without duplicates.',
            ar: 'تقدر تعدّل الملف وتستورده تاني. سيب عمود “Plane ID” زي ما هو: هو اللي بيحدّث نفس المنشورات من غير تكرار.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'The AI assistant connected to Plane can do all of this too: ask it for the late posts, to write next week’s posts, or to import a sheet you paste.',
          ar: 'المساعد الذكي المتوصل بـ Plane يقدر يعمل كل ده كمان: اطلب منه المنشورات المتأخرة، أو يكتب منشورات الأسبوع الجاي، أو يستورد شيت تلصقه.',
        },
      },
    ],
  },
  {
    id: 'studio',
    title: { en: 'Studio: marketing files of each project', ar: 'الاستوديو: ملفات تسويق كل مشروع' },
    intro: {
      en: 'One place for the images, designs and files of every project, ready to use in its marketing: the “Project files” tab of Studio.',
      ar: 'مكان واحد لصور وتصميمات وملفات كل مشروع، جاهزة تستخدمها في تسويقه: تبويب “ملفات المشاريع” في الاستوديو.',
    },
    roles: [...STAFF],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Add and use files', ar: 'إضافة الملفات واستخدامها' },
        link: '/studio?tab=files',
        items: [
          {
            en: 'Open Studio, then “Project files”, and pick the project.',
            ar: 'افتح الاستوديو، وبعدها “ملفات المشاريع”، واختار المشروع.',
          },
          {
            en: 'Upload images, videos, designs or documents. Each file is scanned for viruses first and can be used once it is clean.',
            ar: 'ارفع صور أو فيديوهات أو تصميمات أو مستندات. كل ملف بيتفحص من الفيروسات الأول وبيتستخدم لما يطلع سليم.',
          },
          {
            en: 'Filter by kind, look at the pictures and download what you need.',
            ar: 'فلتر حسب النوع، واتفرج على الصور، ونزّل اللي محتاجه.',
          },
          {
            en: 'Delete a file with the bin next to it. For the project’s owner and managers, and organization owners.',
            ar: 'احذف أي ملف من علامة السلة اللي جنبه. متاحة لمالك المشروع ومديريه ومالكي المؤسسة.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'tip',
        text: {
          en: 'The go-to-market stage (M1) of a project opens its Studio directly from the Work tab.',
          ar: 'مرحلة خطة التسويق (M1) في المشروع بتفتح الاستوديو بتاعه على طول من تبويب “العمل”.',
        },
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
    roles: ['owner', 'department_manager', 'executive'],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'Inviting someone', ar: 'إزاي تدعو حد' },
        roles: ['owner', 'department_manager'],
        link: '/organization/members',
        items: [
          {
            en: 'Open Organization → Members → “Invite member”.',
            ar: 'افتح المؤسسة ثم الأعضاء ثم “دعوة عضو”.',
          },
          {
            en: 'The role list shows only roles you may give: an organization owner sees all of them, a department manager sees Employee only. Owner is never there (it moves only by ownership transfer), Project manager is given on a project from “Manage roles”, and clients are invited from the project’s “Client access”.',
            ar: 'قائمة الأدوار فيها بس الأدوار اللي تقدر تدّيها: مالك المؤسسة بيشوفها كلها، ومدير القسم بيشوف “موظف” بس. “المالك” مش موجود (بيتنقل بنقل الملكية بس)، و“مدير المشروع” بيتدّي على مشروع من “إدارة الأدوار”، والعملاء بيتدعوا من “وصول العملاء” في المشروع.',
          },
          {
            en: 'Type their email, pick the role and “Access to” (Whole organization, One department, or One workspace), and the expiry.',
            ar: 'اكتب الإيميل، واختار الدور و“نطاق الوصول” (المؤسسة كاملة، أو قسم واحد، أو مساحة عمل واحدة)، ومدة الصلاحية.',
          },
          {
            en: 'Press “Send invitation”. The link is emailed and shown to you once.',
            ar: 'اضغط “إرسال الدعوة”. اللينك بيتبعت بالإيميل وبيظهرلك مرة واحدة.',
          },
          {
            en: 'They appear in Members only after they accept. Each link works once and expires. It also stops working when the person who sent it is suspended, removed, or may no longer give that role; an owner can send it again.',
            ar: 'مش هيظهر في الأعضاء غير بعد ما يقبل. كل لينك بيشتغل مرة واحدة وليه مدة. وبيقف كمان لو اللي بعته اتوقف أو اتشال أو مبقاش يقدر يدّي الدور ده، والمالك يقدر يبعت دعوة من جديد.',
          },
          {
            en: 'If the role is given in one department, the person is also placed in that department when they accept.',
            ar: 'لو الدور في قسم معين، الشخص بيتحط في القسم ده كمان أول ما يقبل.',
          },
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        text: {
          en: 'Marketing roles (Marketing manager, Creator / designer, Publisher): give them for the “Whole organization”, then add the person to the team of each project whose files they need.',
          ar: 'أدوار التسويق (مدير التسويق، منشئ / مصمم، ناشر): ادّيها على “المؤسسة كاملة”، وبعدها ضيف الشخص لفريق كل مشروع محتاج ملفاته.',
        },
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
        roles: ['owner', 'department_manager'],
        link: '/organization/members',
        items: [
          { en: 'Open Organization → Members.', ar: 'افتح المؤسسة ثم الأعضاء.' },
          {
            en: 'Press the menu (⋯) at the end of the person’s row.',
            ar: 'اضغط القائمة (⋯) في آخر صف الشخص.',
          },
          {
            en: 'Pick “Change department”, choose the department, and save.',
            ar: 'اختار “تغيير القسم”، وحدد القسم، واحفظ.',
          },
          {
            en: 'The Department filter and the counts update right away.',
            ar: 'فلتر القسم والعدد بيتحدثوا على طول.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Changing what someone can do', ar: 'إزاي تغيّر صلاحيات حد' },
        roles: ['owner', 'department_manager'],
        link: '/organization/members',
        items: [
          {
            en: 'Open the menu (⋯) on the person’s row, then “Manage roles”.',
            ar: 'افتح القائمة (⋯) في صف الشخص، وبعدها “إدارة الأدوار”.',
          },
          {
            en: 'Choose a role and its scope: “Whole organization”, one department, or one project. Project manager is always given on one project: pick “Project” and the project.',
            ar: 'اختار الدور ونطاقه: “المؤسسة كاملة” أو قسم أو مشروع. “مدير المشروع” دايمًا بيتدّي على مشروع واحد: اختار “مشروع” وبعدين المشروع.',
          },
          {
            en: 'Press “Grant role”. It applies right away. “Revoke” removes a role.',
            ar: 'اضغط “منح الدور”. بيتطبق على طول. و“سحب” بيشيل الدور.',
          },
        ],
      },
      {
        kind: 'list',
        title: { en: 'The member menu (⋯)', ar: 'قائمة العضو (⋯)' },
        roles: ['owner', 'department_manager'],
        items: [
          { en: 'Manage roles: give or take away roles.', ar: 'إدارة الأدوار: إدّي أو اسحب أدوار.' },
          {
            en: 'Change department: move the person to a department.',
            ar: 'تغيير القسم: انقل الشخص لقسم.',
          },
          {
            en: 'Suspend: removes their access to this organization immediately without deleting anything. “Reactivate” restores it.',
            ar: 'إيقاف: بيشيل دخوله على المؤسسة على طول من غير ما يمسح أي حاجة. و“إعادة تفعيل” بترجّعه.',
          },
          {
            en: 'Remove from organization: ends their access, takes them off their projects and leaves their unfinished tasks without them. Finished work and history keep their name. Projects they own move to you if you are an organization owner, otherwise to the organization owner. To bring a person back, invite them again.',
            ar: 'إزالة من المؤسسة: بتقفل دخوله، وبتشيله من مشاريعه ومن المهام اللي لسه مخلصتش. الشغل الخلصان والسجل بيفضلوا باسمه. والمشاريع اللي هو مالكها بتتنقل ليك لو انت مالك المؤسسة، ولو مش انت بتروح لمالك المؤسسة. ولو عايز ترجّعه ابعت له دعوة من جديد.',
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
            en: 'Teams: groups of people who work together, optionally inside a department.',
            ar: 'الفرق: مجموعات بتشتغل مع بعض، وممكن تكون جوه قسم.',
          },
          {
            en: 'Roles: see what each role allows and create custom roles. System roles are fixed.',
            ar: 'الأدوار: شوف كل دور بيسمح بإيه، واعمل أدوار مخصصة. أدوار النظام ثابتة.',
          },
          {
            en: 'Schedules: working days and hours, public holidays and time zone. Capacity is calculated from them.',
            ar: 'جداول العمل: أيام وساعات الشغل، والإجازات الرسمية، والمنطقة الزمنية. ومنها بتتحسب السعة.',
          },
        ],
      },
      {
        kind: 'p',
        roles: ['executive'],
        text: {
          en: 'Executives can open Organization to view members and structure, but cannot change anything there.',
          ar: 'المدير التنفيذي يقدر يفتح المؤسسة ويشوف الأعضاء والهيكل، لكن ميقدرش يغيّر حاجة.',
        },
      },
    ],
  },
  {
    id: 'portal',
    title: { en: 'Client portal', ar: 'بوابة العملاء' },
    intro: {
      en: 'Clients get their own simple view. They only see what the team shares with them.',
      ar: 'العملاء ليهم شاشة بسيطة خاصة بيهم. بيشوفوا بس اللي الفريق بيشاركه معاهم.',
    },
    roles: ['client', 'project_manager', 'owner'],
    blocks: [
      {
        kind: 'steps',
        title: { en: 'For the client', ar: 'للعميل' },
        roles: ['client'],
        link: '/portal',
        items: [
          { en: 'Open the invitation email and sign in.', ar: 'افتح إيميل الدعوة وادخل.' },
          {
            en: 'You see your projects. Open one to see what your team shared: milestones, deliverables to download, and comments.',
            ar: 'هتشوف مشاريعك. افتح أي مشروع تشوف اللي فريقك شاركه: المراحل، والمخرجات تنزلها، والتعليقات.',
          },
          {
            en: 'Open “Approvals” in the portal. For each item choose “Approve”, “Request changes” or “Reject”, then press “Send decision”. A reason is asked for when you request changes or reject.',
            ar: 'افتح “الموافقات” في البوابة. لكل حاجة اختار “موافقة” أو “طلب تعديلات” أو “رفض”، واضغط “إرسال القرار”. هيتطلب منك السبب لو طلبت تعديلات أو رفضت.',
          },
        ],
      },
      {
        kind: 'steps',
        title: { en: 'Giving a client access', ar: 'إزاي تدّي عميل دخول' },
        roles: ['project_manager', 'owner'],
        items: [
          {
            en: 'Open the project and press “Client access”.',
            ar: 'افتح المشروع واضغط “وصول العملاء”.',
          },
          {
            en: 'Type the client’s e-mail in “Invite a client by e-mail” and press “Send invitation”. The link is e-mailed and also shown once so you can send it yourself. It works one time, only for that address.',
            ar: 'اكتب إيميل العميل في “دعوة عميل بالبريد الإلكتروني” واضغط “إرسال الدعوة”. اللينك بيتبعت بالإيميل وبيظهرلك مرة واحدة عشان تبعته بنفسك لو حبيت. بيشتغل مرة واحدة ولنفس الإيميل بس.',
          },
          {
            en: 'When the client accepts, they appear under “Clients with access” and land in the client portal on this project. A client who already has an account can be added with “Add a client” and “Grant access”.',
            ar: 'لما العميل يقبل، بيظهر تحت “العملاء أصحاب الوصول”، وبيدخل على بوابة العملاء على المشروع ده. ولو العميل عنده حساب بالفعل تقدر تضيفه من “إضافة عميل” و“منح الوصول”.',
          },
          {
            en: 'Press “Share” on each milestone, deliverable or comment the client should see. Nothing is shared by default.',
            ar: 'اضغط “مشاركة” على كل مرحلة أو مخرج أو تعليق عايز العميل يشوفه. مفيش حاجة بتتشارك لوحدها.',
          },
          {
            en: 'No deliverables yet? In the project’s Files tab press “Add deliverable” (for example the proof of concept), upload a version, then share it from Client access.',
            ar: 'مفيش مخرجات لسه؟ من تبويب الملفات في المشروع اضغط “إضافة مُخرَج” (مثلًا إثبات المفهوم)، ارفع نسخة، وبعدين شاركه من وصول العميل.',
          },
        ],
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
              en: 'Employees and creators can only edit tasks they are assigned to, own, or review. Ask the person who manages the task to add you.',
              ar: 'الموظف وصانع المحتوى يقدروا يعدّلوا بس التاسكات اللي متوزعة عليهم أو بتاعتهم أو بيراجعوها. اطلب من المسؤول عن التاسك يضيفك.',
            },
          },
          {
            q: {
              en: 'I can’t find my file in the submit dialog.',
              ar: 'مش لاقي ملفي في نافذة التسليم.',
            },
            a: {
              en: 'Every file is scanned for viruses first and shows “Scanning…”. It appears once it is clean. “Infected” means a threat was found; “Rejected” means its content does not match its file type. You can upload Word, Excel, PowerPoint, PDF, images, design files (PSD, AI), audio, video and archives (ZIP, RAR, 7Z), up to 25 MB each. Programs and web pages are refused for safety.',
              ar: 'كل ملف بيتفحص من الفيروسات الأول ويظهر عليه “جارٍ الفحص…”. بيظهر لما يطلع سليم. “مصاب” يعني فيه فيروس، و“مرفوض” يعني محتواه مش مطابق لنوع الملف. تقدر ترفع Word وExcel وPowerPoint وPDF وصور وملفات تصميم (PSD وAI) وصوت وفيديو وملفات مضغوطة (ZIP وRAR و7Z)، لحد 25 ميجا للملف. البرامج وصفحات الويب مرفوضة للأمان.',
            },
          },
          {
            q: { en: 'I can’t submit my timesheet.', ar: 'مش قادر أسلّم جدول الوقت.' },
            a: {
              en: 'The period must have ended, no timer may be running, and your organization needs a timesheet approval route.',
              ar: 'لازم الفترة تكون خلصت، ومفيش مؤقت شغال، والمؤسسة يكون عندها مسار موافقة لجداول الوقت.',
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
              en: 'Tell your manager. The guide is updated with every change to Plane, so a difference is a mistake we fix.',
              ar: 'بلّغ مديرك. الدليل بيتحدث مع كل تغيير في Plane، فأي اختلاف يبقى غلطة هنصلحها.',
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
