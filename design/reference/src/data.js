/* =========================================================
   PLAN Design Reference — shared demo data (single source)
   All pages read from PLAN.data. Mutations are in-memory only.
   Demo "now" = 2026-12-10 (see PLAN.now()).
   ========================================================= */
(function () {
  const P = window.PLAN;
  const D = (P.data = {});

  D.orgs = [
    { id: 'org-a', name: ['Nile Digital Agency', 'وكالة النيل الرقمية'], initials: 'ND', color: '#111111', tz: 'Africa/Cairo', currency: 'EGP', locale: 'ar-EG', members: 48 },
    { id: 'org-b', name: ['Atlas Retail Group', 'مجموعة أطلس للتجزئة'], initials: 'AR', color: '#2563EB', tz: 'Asia/Riyadh', currency: 'SAR', locale: 'en-US', members: 112 },
  ];
  D.org = (id) => D.orgs.find((o) => o.id === id) || D.orgs[0];

  D.roles = [
    { id: 'owner', label: ['Owner', 'المالك'], perms: ['*'] },
    { id: 'executive', label: ['CEO / Executive', 'المدير التنفيذي'], perms: ['report.read', 'approval.decide', 'project.read'] },
    { id: 'manager', label: ['Project Manager', 'مدير مشروع'], perms: ['project.manage', 'task.assign', 'approval.decide', 'report.read'] },
    { id: 'lead', label: ['Team Lead / QA', 'قائد فريق / جودة'], perms: ['task.assign', 'task.review'] },
    { id: 'employee', label: ['Employee', 'موظف'], perms: ['task.update', 'task.submit', 'time.log'] },
    { id: 'marketing', label: ['Marketing Manager', 'مدير التسويق'], perms: ['brand.manage', 'content.approve', 'campaign.manage'] },
    { id: 'publisher', label: ['Creator / Publisher', 'صانع محتوى / ناشر'], perms: ['content.create', 'social.publish'] },
    { id: 'client', label: ['Client / Guest', 'عميل / ضيف'], perms: ['portal.read', 'portal.decide'] },
  ];
  D.roleLabel = (id) => (D.roles.find((r) => r.id === id) || D.roles[0]).label;
  D.permissionCatalog = [
    ['project.read', 'project.manage', 'project.archive'], ['task.read', 'task.update', 'task.assign', 'task.submit', 'task.review'],
    ['approval.decide', 'approval.template.manage', 'approval.delegate'], ['social.publish', 'content.create', 'content.approve', 'brand.manage', 'campaign.manage'],
    ['time.log', 'timesheet.approve', 'workload.read'], ['report.read', 'report.export', 'audit.read'], ['member.invite', 'role.manage', 'org.settings', 'integration.manage'],
  ];

  const C = ['#111111', '#2563EB', '#7C3AED', '#0F766E', '#B45309', '#DB2777', '#4B5563', '#16A34A', '#DC2626', '#0891B2'];
  D.users = [
    { id: 'u1', name: ['Roger Hummer', 'روجر هامر'], initials: 'RH', title: ['Project Manager', 'مدير مشروع'], role: 'manager', dept: 'd1', email: 'roger@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u2', name: ['Sarah Lee', 'سارة لي'], initials: 'SL', title: ['Product Designer', 'مصممة منتجات'], role: 'employee', dept: 'd2', email: 'sarah@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u3', name: ['Omar Farouk', 'عمر فاروق'], initials: 'OF', title: ['Frontend Engineer', 'مهندس واجهات'], role: 'employee', dept: 'd1', email: 'omar@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u4', name: ['Mona Hassan', 'منى حسن'], initials: 'MH', title: ['CEO', 'المدير التنفيذي'], role: 'executive', dept: 'd0', email: 'mona@nile.agency', status: 'active', capacity: 1200 },
    { id: 'u5', name: ['John Carter', 'جون كارتر'], initials: 'JC', title: ['QA Lead', 'قائد الجودة'], role: 'lead', dept: 'd1', email: 'john@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u6', name: ['Layla Nasser', 'ليلى ناصر'], initials: 'LN', title: ['Marketing Manager', 'مديرة التسويق'], role: 'marketing', dept: 'd3', email: 'layla@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u7', name: ['Karim Adel', 'كريم عادل'], initials: 'KA', title: ['Content Creator', 'صانع محتوى'], role: 'publisher', dept: 'd3', email: 'karim@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u8', name: ['Nour Ali', 'نور علي'], initials: 'NA', title: ['Backend Engineer', 'مهندسة خلفية'], role: 'employee', dept: 'd1', email: 'nour@nile.agency', status: 'active', capacity: 2400 },
    { id: 'u9', name: ['Yusuf Kamal', 'يوسف كمال'], initials: 'YK', title: ['Owner', 'المالك'], role: 'owner', dept: 'd0', email: 'yusuf@nile.agency', status: 'active', capacity: 1200 },
    { id: 'u10', name: ['Hana Brooks', 'هناء بروكس'], initials: 'HB', title: ['Client — Atlas', 'عميل — أطلس'], role: 'client', dept: null, email: 'hana@client.com', status: 'active', capacity: 0 },
    { id: 'u11', name: ['Tarek Samy', 'طارق سامي'], initials: 'TS', title: ['Designer', 'مصمم'], role: 'employee', dept: 'd2', email: 'tarek@nile.agency', status: 'suspended', capacity: 2400 },
  ].map((u, i) => ({ ...u, color: C[i % C.length] }));
  D.user = (id) => D.users.find((u) => u.id === id);
  D.me = () => D.users.find((u) => u.role === (P.state.role === 'lead' ? 'lead' : P.state.role)) || D.users[0];

  D.departments = [
    { id: 'd0', name: ['Leadership', 'الإدارة العليا'], head: 'u4', members: ['u4', 'u9'] },
    { id: 'd1', name: ['Engineering', 'الهندسة'], head: 'u1', members: ['u1', 'u3', 'u5', 'u8'] },
    { id: 'd2', name: ['Design', 'التصميم'], head: 'u2', members: ['u2', 'u11'] },
    { id: 'd3', name: ['Marketing', 'التسويق'], head: 'u6', members: ['u6', 'u7'] },
  ];
  D.teams = [
    { id: 't1', name: ['Web Squad', 'فريق الويب'], lead: 'u1', members: ['u1', 'u2', 'u3', 'u8'] },
    { id: 't2', name: ['Growth', 'النمو'], lead: 'u6', members: ['u6', 'u7', 'u2'] },
  ];
  D.invitations = [
    { id: 'inv1', email: 'ahmed@nile.agency', role: 'employee', by: 'u1', expires: '2026-12-14T00:00:00Z', status: 'pending' },
    { id: 'inv2', email: 'client@atlas.com', role: 'client', by: 'u1', expires: '2026-12-08T00:00:00Z', status: 'expired' },
  ];

  D.statusMeta = {
    Backlog: { c: 'gray', ar: 'متأخرات' }, 'To Do': { c: 'gray', ar: 'للتنفيذ' }, 'In Progress': { c: 'blue', ar: 'قيد التنفيذ' }, Submitted: { c: 'violet', ar: 'مُسلَّمة' },
    'In Review': { c: 'violet', ar: 'قيد المراجعة' }, 'Pending Approval': { c: 'amber', ar: 'بانتظار الموافقة' }, 'Changes Requested': { c: 'red', ar: 'مطلوب تعديلات' },
    Completed: { c: 'green', ar: 'مكتملة' }, Blocked: { c: 'red', ar: 'معطلة' }, Cancelled: { c: 'gray', ar: 'ملغاة' },
    Draft: { c: 'gray', ar: 'مسودة' }, Active: { c: 'blue', ar: 'نشط' }, 'On Hold': { c: 'amber', ar: 'معلق' }, Delivered: { c: 'green', ar: 'مُسلَّم' }, Archived: { c: 'gray', ar: 'مؤرشف' },
    Pending: { c: 'amber', ar: 'معلق' }, Approved: { c: 'green', ar: 'موافق عليه' }, Rejected: { c: 'red', ar: 'مرفوض' }, Superseded: { c: 'gray', ar: 'مستبدل' },
    'In Production': { c: 'blue', ar: 'قيد الإنتاج' }, Scheduled: { c: 'teal', ar: 'مجدول' }, Publishing: { c: 'blue', ar: 'جارٍ النشر' }, Published: { c: 'green', ar: 'منشور' }, Failed: { c: 'red', ar: 'فشل' },
    'Reconciliation Required': { c: 'amber', ar: 'يتطلب مطابقة' }, Queued: { c: 'gray', ar: 'في الطابور' }, Retrying: { c: 'amber', ar: 'إعادة المحاولة' },
    Open: { c: 'amber', ar: 'مفتوح' }, Mitigated: { c: 'green', ar: 'تمت المعالجة' }, Closed: { c: 'gray', ar: 'مغلق' }, 'At Risk': { c: 'red', ar: 'في خطر' }, 'On Track': { c: 'green', ar: 'على المسار' },
  };
  D.taskStates = ['Backlog', 'To Do', 'In Progress', 'Submitted', 'In Review', 'Pending Approval', 'Changes Requested', 'Completed', 'Blocked', 'Cancelled'];
  D.transitions = {
    Backlog: ['To Do', 'Cancelled'], 'To Do': ['In Progress', 'Blocked', 'Cancelled'], 'In Progress': ['Submitted', 'Blocked', 'Cancelled'],
    Submitted: ['In Review', 'Cancelled'], 'In Review': ['Pending Approval', 'Changes Requested', 'Completed'], 'Pending Approval': ['Completed', 'Changes Requested', 'Rejected'],
    'Changes Requested': ['In Progress'], Blocked: ['To Do', 'In Progress'], Completed: ['In Progress'], Cancelled: [],
  };

  D.projects = [
    { id: 'p1', code: 'WEB', name: ['Website Redesign', 'إعادة تصميم الموقع'], client: ['Atlas Retail', 'أطلس للتجزئة'], owner: 'u1', dept: 'd1', status: 'Active', health: 'At Risk', start: '2026-10-01', target: '2027-01-20', budget: 420000, spent: 268500, currency: 'EGP', members: ['u1', 'u2', 'u3', 'u5', 'u8'], visibility: 'members', objective: ['Relaunch the retail site with a faster checkout.', 'إعادة إطلاق موقع التجزئة بعملية دفع أسرع.'] },
    { id: 'p2', code: 'MOB', name: ['Mobile App V2', 'تطبيق الجوال الإصدار 2'], client: ['Internal', 'داخلي'], owner: 'u1', dept: 'd1', status: 'Active', health: 'On Track', start: '2026-09-15', target: '2027-03-30', budget: 610000, spent: 199000, currency: 'EGP', members: ['u1', 'u3', 'u8', 'u5'], visibility: 'org', objective: ['Ship offline mode and push notifications.', 'إطلاق وضع عدم الاتصال والإشعارات.'] },
    { id: 'p3', code: 'CRM', name: ['CRM Platform', 'منصة إدارة العملاء'], client: ['Atlas Retail', 'أطلس للتجزئة'], owner: 'u1', dept: 'd1', status: 'On Hold', health: 'At Risk', start: '2026-08-01', target: '2026-12-30', budget: 300000, spent: 287000, currency: 'EGP', members: ['u1', 'u8'], visibility: 'members', objective: ['Unify customer records.', 'توحيد سجلات العملاء.'] },
    { id: 'p4', code: 'Q1C', name: ['Q1 Marketing Campaign', 'حملة تسويق الربع الأول'], client: ['Internal', 'داخلي'], owner: 'u6', dept: 'd3', status: 'Active', health: 'On Track', start: '2026-11-15', target: '2027-03-31', budget: 150000, spent: 41000, currency: 'EGP', members: ['u6', 'u7', 'u2'], visibility: 'org', objective: ['Grow qualified leads by 30%.', 'زيادة العملاء المحتملين المؤهلين 30%.'] },
    { id: 'p5', code: 'BRD', name: ['Brand Guidelines', 'دليل الهوية'], client: ['Internal', 'داخلي'], owner: 'u2', dept: 'd2', status: 'Delivered', health: 'On Track', start: '2026-07-01', target: '2026-09-30', budget: 80000, spent: 76500, currency: 'EGP', members: ['u2', 'u11'], visibility: 'org', objective: ['One visual language across channels.', 'لغة بصرية واحدة عبر القنوات.'] },
    { id: 'p6', code: 'ERP', name: ['ERP Migration', 'ترحيل نظام ERP'], client: ['Atlas Retail', 'أطلس للتجزئة'], owner: 'u1', dept: 'd1', status: 'Draft', health: 'On Track', start: '2027-01-10', target: '2027-06-30', budget: 0, spent: 0, currency: 'EGP', members: ['u1'], visibility: 'members', objective: ['Plan the ERP cut-over.', 'تخطيط الانتقال لنظام ERP.'] },
  ];
  D.project = (id) => D.projects.find((p) => p.id === id);
  D.phases = { p1: [['Discovery', 'الاستكشاف', 1], ['Design', 'التصميم', 1], ['Development', 'التطوير', 0.55], ['QA', 'الجودة', 0.1], ['Launch', 'الإطلاق', 0]] };
  D.milestones = [
    { id: 'm1', project: 'p1', name: ['Design approved', 'اعتماد التصميم'], due: '2026-11-20', baseline: '2026-11-20', done: '2026-11-19', status: 'Completed' },
    { id: 'm2', project: 'p1', name: ['Checkout live on staging', 'الدفع على بيئة الاختبار'], due: '2026-12-08', baseline: '2026-12-05', done: null, status: 'At Risk' },
    { id: 'm3', project: 'p1', name: ['Public launch', 'الإطلاق العام'], due: '2027-01-20', baseline: '2027-01-20', done: null, status: 'On Track' },
    { id: 'm4', project: 'p2', name: ['Offline beta', 'نسخة تجريبية بدون اتصال'], due: '2027-01-15', baseline: '2027-01-15', done: null, status: 'On Track' },
  ];

  D.tasks = [
    { id: 't101', key: 'WEB-101', project: 'p1', title: ['Design homepage mockup', 'تصميم نموذج الصفحة الرئيسية'], status: 'Completed', priority: 'High', assignees: ['u2'], reviewer: 'u5', approver: 'u1', start: '2026-11-01', due: '2026-11-12', estimate: 960, logged: 1020, version: 9, tags: ['design'], phase: 'Design', parent: null },
    { id: 't102', key: 'WEB-102', project: 'p1', title: ['Implement user authentication', 'تنفيذ تسجيل دخول المستخدم'], status: 'In Progress', priority: 'Urgent', assignees: ['u3', 'u8'], reviewer: 'u5', approver: 'u1', start: '2026-12-01', due: '2026-12-09', estimate: 1440, logged: 1100, version: 4, tags: ['backend', 'security'], phase: 'Development', parent: null },
    { id: 't103', key: 'WEB-103', project: 'p1', title: ['Checkout page UI', 'واجهة صفحة الدفع'], status: 'Pending Approval', priority: 'High', assignees: ['u2'], reviewer: 'u5', approver: 'u1', start: '2026-12-02', due: '2026-12-11', estimate: 720, logged: 680, version: 7, tags: ['design', 'checkout'], phase: 'Design', parent: null },
    { id: 't104', key: 'WEB-104', project: 'p1', title: ['Payment gateway integration', 'ربط بوابة الدفع'], status: 'Blocked', priority: 'Urgent', assignees: ['u8'], reviewer: 'u5', approver: 'u1', start: '2026-12-03', due: '2026-12-12', estimate: 1200, logged: 300, version: 3, tags: ['backend'], phase: 'Development', parent: null, blockedReason: ['Waiting for merchant sandbox keys', 'بانتظار مفاتيح بيئة التاجر'] },
    { id: 't105', key: 'WEB-105', project: 'p1', title: ['Research competitor analysis', 'تحليل المنافسين'], status: 'Backlog', priority: 'Normal', assignees: [], reviewer: null, approver: null, start: null, due: null, estimate: 240, logged: 0, version: 1, tags: ['research'], phase: 'Discovery', parent: null },
    { id: 't106', key: 'WEB-106', project: 'p1', title: ['Product listing filters', 'فلاتر قائمة المنتجات'], status: 'To Do', priority: 'Normal', assignees: ['u3'], reviewer: 'u5', approver: null, start: '2026-12-10', due: '2026-12-16', estimate: 600, logged: 0, version: 1, tags: ['frontend'], phase: 'Development', parent: null },
    { id: 't107', key: 'WEB-107', project: 'p1', title: ['Order confirmation emails', 'رسائل تأكيد الطلب'], status: 'In Review', priority: 'Normal', assignees: ['u8'], reviewer: 'u5', approver: 'u1', start: '2026-12-04', due: '2026-12-10', estimate: 360, logged: 390, version: 5, tags: ['backend'], phase: 'Development', parent: null },
    { id: 't108', key: 'WEB-108', project: 'p1', title: ['Accessibility audit (WCAG 2.2)', 'تدقيق إمكانية الوصول'], status: 'Changes Requested', priority: 'High', assignees: ['u3'], reviewer: 'u5', approver: 'u1', start: '2026-12-01', due: '2026-12-08', estimate: 480, logged: 510, version: 6, tags: ['qa', 'a11y'], phase: 'QA', parent: null },
    { id: 't109', key: 'WEB-109', project: 'p1', title: ['Set up analytics events', 'إعداد أحداث التحليلات'], status: 'Submitted', priority: 'Low', assignees: ['u3'], reviewer: 'u5', approver: null, start: '2026-12-05', due: '2026-12-13', estimate: 240, logged: 200, version: 3, tags: ['frontend'], phase: 'Development', parent: null },
    { id: 't110', key: 'WEB-110', project: 'p1', title: ['Write login unit tests', 'كتابة اختبارات تسجيل الدخول'], status: 'To Do', priority: 'Normal', assignees: ['u8'], reviewer: null, approver: null, start: '2026-12-09', due: '2026-12-12', estimate: 180, logged: 0, version: 1, tags: ['qa'], phase: 'Development', parent: 't102' },
    { id: 't201', key: 'MOB-201', project: 'p2', title: ['Offline sync engine', 'محرك المزامنة بدون اتصال'], status: 'In Progress', priority: 'High', assignees: ['u8'], reviewer: 'u5', approver: 'u1', start: '2026-11-20', due: '2026-12-22', estimate: 2400, logged: 1300, version: 5, tags: ['mobile'], phase: null, parent: null },
    { id: 't202', key: 'MOB-202', project: 'p2', title: ['Push notification settings', 'إعدادات الإشعارات'], status: 'To Do', priority: 'Normal', assignees: ['u3'], reviewer: 'u5', approver: null, start: '2026-12-14', due: '2026-12-20', estimate: 480, logged: 0, version: 1, tags: ['mobile'], phase: null, parent: null },
    { id: 't401', key: 'Q1C-401', project: 'p4', title: ['January content calendar', 'تقويم محتوى يناير'], status: 'In Review', priority: 'High', assignees: ['u7'], reviewer: 'u6', approver: 'u6', start: '2026-12-01', due: '2026-12-12', estimate: 600, logged: 420, version: 2, tags: ['content'], phase: null, parent: null },
  ];
  D.task = (id) => D.tasks.find((t) => t.id === id);
  D.dependencies = [['t102', 't110'], ['t103', 't104'], ['t104', 't107']]; // [blocker, blocked]
  D.checklists = { t102: [['OAuth callback handler', 'معالج رد OAuth', true], ['Session cookie + CSRF', 'كوكي الجلسة وCSRF', true], ['Suspended member check', 'التحقق من العضو الموقوف', false], ['Audit login events', 'تدقيق أحداث الدخول', false]] };
  D.acceptance = { t103: [['Matches approved Figma v3', 'مطابق لتصميم Figma المعتمد v3'], ['RTL layout verified', 'تم التحقق من اتجاه RTL'], ['WCAG AA contrast', 'تباين WCAG AA']] };
  D.submissions = { t103: [
    { rev: 2, by: 'u2', at: '2026-12-08T14:10:00Z', summary: ['Applied QA feedback: spacing + RTL', 'تطبيق ملاحظات الجودة: المسافات وRTL'], files: ['checkout-v3.fig', 'checkout-rtl.png'], outcome: 'Pending Approval' },
    { rev: 1, by: 'u2', at: '2026-12-05T10:00:00Z', summary: ['First checkout design', 'أول تصميم لصفحة الدفع'], files: ['checkout-v2.fig'], outcome: 'Changes Requested', feedback: ['Fix RTL alignment of price column', 'إصلاح محاذاة عمود السعر في RTL'] },
  ] };
  D.comments = { t103: [
    { by: 'u5', at: '2026-12-08T15:00:00Z', text: ['QA passed on revision 2. Routing to @Roger for approval.', 'نجحت الجودة في المراجعة 2. تحويل إلى @روجر للموافقة.'] },
    { by: 'u2', at: '2026-12-08T14:12:00Z', text: ['Uploaded the RTL variant as well.', 'رفعت نسخة RTL أيضاً.'] },
  ] };
  D.risks = [
    { id: 'r1', project: 'p1', title: ['Payment provider sandbox delay', 'تأخر بيئة مزود الدفع'], probability: 4, impact: 5, owner: 'u1', response: ['Mock gateway until keys arrive', 'بوابة وهمية حتى وصول المفاتيح'], due: '2026-12-15', status: 'Open' },
    { id: 'r2', project: 'p1', title: ['Scope creep from client', 'توسع النطاق من العميل'], probability: 3, impact: 3, owner: 'u1', response: ['Change-request gate', 'بوابة طلبات التغيير'], due: '2026-12-30', status: 'Open' },
    { id: 'r3', project: 'p1', title: ['Designer availability', 'توفر المصممين'], probability: 2, impact: 3, owner: 'u2', response: ['Shared design pool', 'مجمع تصميم مشترك'], due: '2026-12-20', status: 'Mitigated' },
  ];
  D.changeRequests = [{ id: 'cr1', project: 'p1', title: ['Add guest checkout', 'إضافة الدفع كضيف'], time: '+6 days', cost: 38000, status: 'Pending', by: 'u10' }];
  D.budgetLines = { p1: [['Design', 'التصميم', 90000, 88500], ['Development', 'التطوير', 240000, 151000], ['QA', 'الجودة', 40000, 9000], ['Infrastructure', 'البنية', 30000, 20000], ['Contingency', 'احتياطي', 20000, 0]] };
  D.sprints = [
    { id: 's13', project: 'p1', name: 'Sprint 13', goal: ['Design sign-off', 'اعتماد التصميم'], start: '2026-11-17', end: '2026-11-28', status: 'Closed', points: [34, 34] },
    { id: 's14', project: 'p1', name: 'Sprint 14', goal: ['Checkout on staging', 'الدفع على بيئة الاختبار'], start: '2026-12-01', end: '2026-12-12', status: 'Active', points: [21, 38] },
    { id: 's15', project: 'p1', name: 'Sprint 15', goal: ['Launch readiness', 'جاهزية الإطلاق'], start: '2026-12-15', end: '2026-12-26', status: 'Planned', points: [0, 0] },
  ];
  D.files = [
    { id: 'f1', project: 'p1', name: 'checkout-v3.fig', size: 18400000, type: 'design', versions: 3, by: 'u2', at: '2026-12-08T14:10:00Z', shared: true, scan: 'clean' },
    { id: 'f2', project: 'p1', name: 'Website-Scope-v2.pdf', size: 1240000, type: 'pdf', versions: 2, by: 'u1', at: '2026-11-02T09:00:00Z', shared: true, scan: 'clean' },
    { id: 'f3', project: 'p1', name: 'api-contract.yaml', size: 64000, type: 'code', versions: 5, by: 'u8', at: '2026-12-06T11:20:00Z', shared: false, scan: 'clean' },
    { id: 'f4', project: 'p1', name: 'hero-video.mp4', size: 98000000, type: 'video', versions: 1, by: 'u7', at: '2026-12-09T16:40:00Z', shared: false, scan: 'scanning' },
  ];

  /* ---------- Approvals ---------- */
  D.approvalTemplates = [
    { id: 'at1', name: ['Task completion', 'إكمال مهمة'], resource: 'task', version: 3, active: true, steps: [{ name: ['QA review', 'مراجعة الجودة'], type: 'single', who: ['Assigned reviewer', 'المراجع المعيّن'] }, { name: ['Manager approval', 'موافقة المدير'], type: 'single', who: ['Project manager', 'مدير المشروع'] }] },
    { id: 'at2', name: ['Purchase request', 'طلب شراء'], resource: 'purchase', version: 5, active: true, steps: [{ name: ['Department manager', 'مدير القسم'], type: 'single', who: ['Reporting line', 'خط الإبلاغ'] }, { name: ['Finance', 'المالية'], type: 'parallel-any', who: ['Finance role', 'دور المالية'] }, { name: ['CEO', 'المدير التنفيذي'], type: 'conditional', who: ['Executive role', 'دور تنفيذي'], cond: ['amount > 50,000 EGP', 'المبلغ > 50,000 ج.م'] }] },
    { id: 'at3', name: ['Content approval', 'اعتماد المحتوى'], resource: 'content', version: 2, active: true, steps: [{ name: ['QA check', 'فحص الجودة'], type: 'single', who: ['QA reviewer', 'مراجع الجودة'] }, { name: ['Marketing', 'التسويق'], type: 'single', who: ['Marketing manager', 'مدير التسويق'] }, { name: ['Client', 'العميل'], type: 'conditional', who: ['Client contact', 'جهة العميل'], cond: ['brand requires client sign-off', 'العلامة تتطلب موافقة العميل'] }] },
    { id: 'at4', name: ['Timesheet', 'جدول الوقت'], resource: 'timesheet', version: 1, active: true, steps: [{ name: ['Line manager', 'المدير المباشر'], type: 'single', who: ['Reporting line', 'خط الإبلاغ'] }] },
  ];
  D.approvals = [
    { id: 'ap1', template: 'at1', resource: ['task', 't103'], title: ['Checkout page UI — rev 2', 'واجهة صفحة الدفع — مراجعة 2'], requester: 'u2', status: 'Pending', step: 1, stepAssignees: ['u1'], due: '2026-12-11T15:00:00Z', created: '2026-12-08T15:00:00Z', version: 3, rev: 2, escalated: false },
    { id: 'ap2', template: 'at2', resource: ['purchase', 'PO-2291'], title: ['Purchase: 3× design workstations', 'شراء: 3 أجهزة تصميم'], requester: 'u2', status: 'Pending', step: 2, stepAssignees: ['u4'], due: '2026-12-09T12:00:00Z', created: '2026-12-05T10:00:00Z', version: 4, rev: 1, amount: 186000, escalated: true },
    { id: 'ap3', template: 'at3', resource: ['content', 'c1'], title: ['Post: New Year sale teaser', 'منشور: تشويقة تخفيضات العام الجديد'], requester: 'u7', status: 'Pending', step: 1, stepAssignees: ['u6'], due: '2026-12-12T09:00:00Z', created: '2026-12-09T11:00:00Z', version: 2, rev: 3, escalated: false },
    { id: 'ap4', template: 'at4', resource: ['timesheet', 'ts-u3-w49'], title: ['Timesheet: Omar — week 49', 'جدول وقت: عمر — أسبوع 49'], requester: 'u3', status: 'Approved', step: 1, stepAssignees: ['u1'], due: '2026-12-08T12:00:00Z', created: '2026-12-06T18:00:00Z', version: 2, rev: 1, escalated: false },
    { id: 'ap5', template: 'at1', resource: ['task', 't108'], title: ['Accessibility audit — rev 1', 'تدقيق الوصول — مراجعة 1'], requester: 'u3', status: 'Changes Requested', step: 1, stepAssignees: ['u5'], due: '2026-12-08T12:00:00Z', created: '2026-12-07T09:00:00Z', version: 2, rev: 1, escalated: false },
  ];
  D.approvalHistory = { ap1: [
    { at: '2026-12-05T10:05:00Z', who: 'u5', action: 'Changes Requested', rev: 1, reason: ['Fix RTL alignment of price column', 'إصلاح محاذاة عمود السعر في RTL'] },
    { at: '2026-12-08T14:10:00Z', who: 'u2', action: 'Submitted', rev: 2 },
    { at: '2026-12-08T15:00:00Z', who: 'u5', action: 'Approved', rev: 2, step: ['QA review', 'مراجعة الجودة'] },
  ] };
  D.delegations = [{ from: 'u4', to: 'u1', scope: ['Purchase ≤ 100k', 'شراء ≤ 100 ألف'], start: '2026-12-20', end: '2026-12-31' }];

  /* ---------- Notifications / activity / audit ---------- */
  D.notifications = [
    { id: 'n1', type: 'approval', text: ['Sarah submitted “Checkout page UI” for your approval', 'سلّمت سارة "واجهة صفحة الدفع" لموافقتك'], at: '2026-12-08T15:00:00Z', read: false, href: '/approvals/requests/ap1' },
    { id: 'n2', type: 'mention', text: ['John mentioned you in WEB-103', 'ذكرك جون في WEB-103'], at: '2026-12-08T15:01:00Z', read: false, href: '/tasks/t103' },
    { id: 'n3', type: 'escalation', text: ['Purchase PO-2291 escalated to CEO (overdue)', 'تم تصعيد طلب الشراء PO-2291 للمدير التنفيذي'], at: '2026-12-09T12:00:00Z', read: false, href: '/approvals/requests/ap2' },
    { id: 'n4', type: 'publish', text: ['Publishing to X failed: rate limited — retry scheduled', 'فشل النشر على X: تجاوز الحد — إعادة مجدولة'], at: '2026-12-10T08:02:00Z', read: true, href: '/studio/queue' },
    { id: 'n5', type: 'task', text: ['WEB-104 is blocked: waiting for sandbox keys', 'المهمة WEB-104 معطلة: بانتظار المفاتيح'], at: '2026-12-07T09:00:00Z', read: true, href: '/tasks/t104' },
  ];
  D.activity = [
    { who: 'u5', what: ['approved QA for', 'وافق على الجودة لـ'], obj: 'WEB-103', at: '2026-12-08T15:00:00Z' },
    { who: 'u2', what: ['submitted revision 2 of', 'سلّمت المراجعة 2 لـ'], obj: 'WEB-103', at: '2026-12-08T14:10:00Z' },
    { who: 'u8', what: ['marked blocked', 'علّمت كمعطلة'], obj: 'WEB-104', at: '2026-12-07T09:00:00Z' },
    { who: 'u1', what: ['created milestone', 'أنشأ معلماً'], obj: ['Public launch', 'الإطلاق العام'], at: '2026-12-06T12:00:00Z' },
    { who: 'u7', what: ['scheduled 3 posts in', 'جدول 3 منشورات في'], obj: ['Q1 Campaign', 'حملة الربع الأول'], at: '2026-12-09T17:00:00Z' },
  ];
  D.audit = [
    { id: 'al1', at: '2026-12-09T10:12:00Z', actor: 'u9', op: 'role.grant', resource: 'membership:u6', rev: null, summary: ['Granted Marketing Manager (scope: brand Nile Coffee)', 'منح مدير التسويق (النطاق: علامة نايل كوفي)'], outcome: 'success', corr: 'c-8f21' },
    { id: 'al2', at: '2026-12-08T15:00:00Z', actor: 'u5', op: 'approval.decide', resource: 'approval:ap1', rev: 2, summary: ['Step 1 approved', 'تمت الموافقة على الخطوة 1'], outcome: 'success', corr: 'c-77aa' },
    { id: 'al3', at: '2026-12-08T09:44:00Z', actor: 'u3', op: 'project.read', resource: 'project:org-b/p9', rev: null, summary: ['Cross-tenant access denied', 'رُفض وصول عبر المؤسسات'], outcome: 'denied', corr: 'c-11b0' },
    { id: 'al4', at: '2026-12-07T18:20:00Z', actor: 'u1', op: 'member.invite', resource: 'invitation:inv1', rev: null, summary: ['Invited ahmed@nile.agency as Employee', 'دعوة ahmed@nile.agency كموظف'], outcome: 'success', corr: 'c-5c3d' },
    { id: 'al5', at: '2026-12-07T09:00:00Z', actor: 'u9', op: 'integration.disconnect', resource: 'social:x-nilecoffee', rev: null, summary: ['Disconnected X account', 'فصل حساب X'], outcome: 'success', corr: 'c-90fe' },
  ];

  /* ---------- Studio ---------- */
  D.providers = [
    { id: 'facebook', name: 'Facebook', color: '#1877F2' }, { id: 'instagram', name: 'Instagram', color: '#E1306C' }, { id: 'linkedin', name: 'LinkedIn', color: '#0A66C2' },
    { id: 'tiktok', name: 'TikTok', color: '#111111' }, { id: 'x', name: 'X', color: '#111111' }, { id: 'youtube', name: 'YouTube', color: '#FF0000' },
    { id: 'threads', name: 'Threads', color: '#111111' }, { id: 'pinterest', name: 'Pinterest', color: '#E60023' }, { id: 'gbp', name: 'Google Business', color: '#4285F4' },
  ];
  D.capabilities = ['connect', 'publish', 'media', 'analytics', 'messages', 'comments'];
  // capability state: verified | implemented (test mode) | unavailable
  D.capabilityMatrix = Object.fromEntries(D.providers.map((p) => [p.id, Object.fromEntries(D.capabilities.map((c) => [c, ['messages', 'comments'].includes(c) && ['x', 'tiktok', 'pinterest', 'threads'].includes(p.id) ? 'unavailable' : 'implemented']))]));
  D.brands = [
    { id: 'b1', name: ['Nile Coffee', 'نايل كوفي'], color: '#7C2D12', tz: 'Africa/Cairo', members: ['u6', 'u7', 'u2'], clientApproval: true },
    { id: 'b2', name: ['Atlas Home', 'أطلس هوم'], color: '#2563EB', tz: 'Asia/Riyadh', members: ['u6', 'u7'], clientApproval: false },
  ];
  D.socialAccounts = [
    { id: 'sa1', brand: 'b1', provider: 'instagram', handle: '@nilecoffee', type: 'Business', status: 'connected', expires: '2027-02-01', scopes: ['publish', 'insights'] },
    { id: 'sa2', brand: 'b1', provider: 'facebook', handle: 'Nile Coffee', type: 'Page', status: 'connected', expires: '2027-02-01', scopes: ['pages_manage_posts'] },
    { id: 'sa3', brand: 'b1', provider: 'x', handle: '@nilecoffee', type: 'Profile', status: 'reauth', expires: '2026-12-01', scopes: ['tweet.write'] },
    { id: 'sa4', brand: 'b2', provider: 'linkedin', handle: 'Atlas Home', type: 'Organization', status: 'connected', expires: '2027-01-20', scopes: ['w_organization_social'] },
    { id: 'sa5', brand: 'b2', provider: 'tiktok', handle: '@atlashome', type: 'Business', status: 'test', expires: null, scopes: [] },
  ];
  D.campaigns = [
    { id: 'cp1', brand: 'b1', name: ['New Year Sale', 'تخفيضات العام الجديد'], objective: ['Drive in-store visits', 'زيادة زيارات الفروع'], start: '2026-12-15', end: '2027-01-10', budget: 60000, currency: 'EGP', channels: ['instagram', 'facebook', 'x'], kpis: [['Reach', 'الوصول', 500000, 120400], ['Engagement rate', 'معدل التفاعل', 0.045, 0.051]], owners: ['u6'] },
    { id: 'cp2', brand: 'b2', name: ['Winter Collection', 'مجموعة الشتاء'], objective: ['Launch awareness', 'التعريف بالإطلاق'], start: '2026-12-01', end: '2026-12-31', budget: 90000, currency: 'SAR', channels: ['linkedin', 'tiktok'], kpis: [['Reach', 'الوصول', 300000, 210000]], owners: ['u6'] },
  ];
  D.contentStates = ['Draft', 'In Production', 'In Review', 'Changes Requested', 'Approved', 'Scheduled', 'Publishing', 'Published', 'Failed', 'Cancelled'];
  D.posts = [
    { id: 'c1', brand: 'b1', campaign: 'cp1', title: ['New Year sale teaser', 'تشويقة تخفيضات العام الجديد'], status: 'In Review', owner: 'u7', due: '2026-12-12', version: 3, channels: ['instagram', 'facebook'], caption: ['Something big is brewing ☕ Dec 15.', 'شيء كبير يُحضَّر ☕ 15 ديسمبر.'], media: ['m1'], publishAt: null },
    { id: 'c2', brand: 'b1', campaign: 'cp1', title: ['Barista tips reel', 'ريلز نصائح الباريستا'], status: 'Scheduled', owner: 'u7', due: '2026-12-14', version: 2, channels: ['instagram'], caption: ['3 tips for the perfect pour.', '3 نصائح لصبّة مثالية.'], media: ['m2'], publishAt: '2026-12-14T08:00:00Z' },
    { id: 'c3', brand: 'b1', campaign: 'cp1', title: ['Store hours update', 'تحديث مواعيد الفروع'], status: 'Failed', owner: 'u7', due: '2026-12-10', version: 1, channels: ['x', 'facebook'], caption: ['Holiday hours are here.', 'مواعيد العطلات هنا.'], media: [], publishAt: '2026-12-10T08:00:00Z' },
    { id: 'c4', brand: 'b2', campaign: 'cp2', title: ['Winter lookbook', 'كتالوج الشتاء'], status: 'Published', owner: 'u7', due: '2026-12-05', version: 4, channels: ['linkedin'], caption: ['Warm spaces, modern lines.', 'مساحات دافئة وخطوط عصرية.'], media: ['m3'], publishAt: '2026-12-05T07:00:00Z' },
    { id: 'c5', brand: 'b1', campaign: null, title: ['Customer story: Amira', 'قصة عميل: أميرة'], status: 'Draft', owner: 'u7', due: '2026-12-18', version: 1, channels: ['instagram'], caption: ['', ''], media: [], publishAt: null },
    { id: 'c6', brand: 'b2', campaign: 'cp2', title: ['Showroom video', 'فيديو صالة العرض'], status: 'In Production', owner: 'u2', due: '2026-12-16', version: 1, channels: ['tiktok', 'linkedin'], caption: ['', ''], media: [], publishAt: null },
    { id: 'c7', brand: 'b1', campaign: 'cp1', title: ['Countdown story', 'قصة العد التنازلي'], status: 'Approved', owner: 'u7', due: '2026-12-13', version: 2, channels: ['instagram'], caption: ['5 days to go.', 'باقي 5 أيام.'], media: ['m1'], publishAt: null },
  ];
  D.media = [
    { id: 'm1', name: 'teaser-1080.jpg', kind: 'image', w: 1080, h: 1350, versions: 2, brand: 'b1' },
    { id: 'm2', name: 'barista-reel.mp4', kind: 'video', w: 1080, h: 1920, versions: 1, brand: 'b1', duration: 28 },
    { id: 'm3', name: 'lookbook-cover.png', kind: 'image', w: 1200, h: 627, versions: 3, brand: 'b2' },
  ];
  D.jobs = [
    { id: 'j1', post: 'c2', account: 'sa1', status: 'Scheduled', at: '2026-12-14T08:00:00Z', tz: 'Africa/Cairo', attempts: [] },
    { id: 'j2', post: 'c3', account: 'sa3', status: 'Failed', at: '2026-12-10T08:00:00Z', tz: 'Africa/Cairo', attempts: [{ at: '2026-12-10T08:00:02Z', result: 'auth_revoked', msg: ['Access revoked — reconnect account', 'تم إلغاء الوصول — أعد ربط الحساب'] }] },
    { id: 'j3', post: 'c3', account: 'sa2', status: 'Reconciliation Required', at: '2026-12-10T08:00:00Z', tz: 'Africa/Cairo', attempts: [{ at: '2026-12-10T08:00:03Z', result: 'timeout', msg: ['Provider timed out after send — outcome unknown', 'انتهت مهلة المزود بعد الإرسال — النتيجة غير معروفة'] }] },
    { id: 'j4', post: 'c4', account: 'sa4', status: 'Published', at: '2026-12-05T07:00:00Z', tz: 'Asia/Riyadh', attempts: [{ at: '2026-12-05T07:00:01Z', result: 'ok', providerId: 'urn:li:share:7271' }] },
    { id: 'j5', post: 'c1', account: 'sa1', status: 'Retrying', at: '2026-12-10T09:00:00Z', tz: 'Africa/Cairo', attempts: [{ at: '2026-12-10T09:00:01Z', result: 'rate_limited', msg: ['Rate limited — retry in 4m (provider hint)', 'تجاوز الحد — إعادة بعد 4 دقائق'] }] },
  ];
  D.socialMetrics = { reach: [12000, 18400, 15100, 22800, 26100, 24000, 31200], engagement: [540, 810, 700, 1120, 1300, 1190, 1610] };
  D.inbox = [
    { id: 'ib1', account: 'sa1', from: '@amira.h', text: ['Is the sale in all branches?', 'هل التخفيضات في كل الفروع؟'], at: '2026-12-10T07:40:00Z', kind: 'comment', status: 'open' },
    { id: 'ib2', account: 'sa2', from: 'Khaled M.', text: ['Do you deliver to New Cairo?', 'هل توصلون للقاهرة الجديدة؟'], at: '2026-12-09T21:12:00Z', kind: 'message', status: 'open' },
  ];

  /* ---------- Time / workload ---------- */
  D.timeEntries = [
    { id: 'te1', user: 'u3', task: 't102', start: '2026-12-08T07:00:00Z', end: '2026-12-08T10:30:00Z', mins: 210, source: 'timer', note: ['OAuth handler', 'معالج OAuth'], status: 'Draft' },
    { id: 'te2', user: 'u3', task: 't108', start: '2026-12-08T11:00:00Z', end: '2026-12-08T13:00:00Z', mins: 120, source: 'manual', note: ['Contrast fixes', 'إصلاح التباين'], status: 'Draft' },
    { id: 'te3', user: 'u3', task: 't102', start: '2026-12-09T07:15:00Z', end: '2026-12-09T12:15:00Z', mins: 300, source: 'timer', note: ['Session cookies', 'كوكيز الجلسة'], status: 'Draft' },
    { id: 'te4', user: 'u3', task: 't109', start: '2026-12-09T13:00:00Z', end: '2026-12-09T15:20:00Z', mins: 140, source: 'manual', note: ['Analytics events', 'أحداث التحليلات'], status: 'Draft', corrected: { from: 160, reason: ['Overlapped lunch', 'تداخل مع الغداء'] } },
  ];
  D.activeTimer = { user: 'u3', task: 't102', startedAt: '2026-12-10T08:05:00Z' };
  D.timesheets = [
    { id: 'ts-u3-w49', user: 'u3', period: ['Nov 30 – Dec 6', '30 نوفمبر – 6 ديسمبر'], total: 2340, status: 'Approved', rev: 1 },
    { id: 'ts-u3-w50', user: 'u3', period: ['Dec 7 – Dec 13', '7 – 13 ديسمبر'], total: 770, status: 'Draft', rev: 0 },
  ];
  D.workload = [ // minutes per week [available, assigned]
    { user: 'u1', weeks: [[2400, 2100], [2400, 2300], [1920, 2200], [2400, 1500]] },
    { user: 'u2', weeks: [[2400, 2700], [2400, 2900], [2400, 1800], [2400, 900]] },
    { user: 'u3', weeks: [[2400, 2280], [2400, 2000], [0, 600], [2400, 1700]] },
    { user: 'u8', weeks: [[2400, 2600], [2400, 2500], [2400, 2400], [2400, 2100]] },
    { user: 'u7', weeks: [[2400, 1600], [2400, 1900], [2400, 2300], [2400, 1200]] },
  ];
  D.weeks = [['Dec 7', '7 ديس'], ['Dec 14', '14 ديس'], ['Dec 21', '21 ديس'], ['Dec 28', '28 ديس']];
  D.holidays = [{ date: '2027-01-07', name: ['Coptic Christmas', 'عيد الميلاد المجيد'] }];
  D.leave = [{ user: 'u3', from: '2026-12-21', to: '2026-12-25', type: ['Annual leave', 'إجازة سنوية'], status: 'Approved' }];

  /* ---------- Goals / knowledge / automation / AI ---------- */
  D.objectives = [
    { id: 'o1', title: ['Deliver client projects on time', 'تسليم مشاريع العملاء في الموعد'], owner: 'u4', period: 'Q4 2026', status: 'At Risk', krs: [
      { title: ['On-time milestone rate', 'نسبة المعالم في الموعد'], baseline: 0.7, target: 0.9, actual: 0.78, unit: '%', dir: 'up' },
      { title: ['Avg approval turnaround (h)', 'متوسط زمن الموافقة (ساعة)'], baseline: 48, target: 24, actual: 31, unit: 'h', dir: 'down' } ] },
    { id: 'o2', title: ['Grow social reach', 'زيادة الوصول على السوشيال'], owner: 'u6', period: 'Q4 2026', status: 'On Track', krs: [
      { title: ['Monthly reach', 'الوصول الشهري'], baseline: 400000, target: 800000, actual: 640000, unit: '#', dir: 'up' } ] },
  ];
  D.articles = [
    { id: 'k1', title: ['How we run approvals', 'كيف ندير الموافقات'], folder: ['Process', 'العمليات'], by: 'u1', updated: '2026-12-01', status: 'Published' },
    { id: 'k2', title: ['Brand voice — Nile Coffee', 'نبرة علامة نايل كوفي'], folder: ['Brands', 'العلامات'], by: 'u6', updated: '2026-11-20', status: 'In Review' },
    { id: 'k3', title: ['Onboarding checklist', 'قائمة التهيئة'], folder: ['People', 'الأفراد'], by: 'u9', updated: '2026-10-11', status: 'Published' },
  ];
  D.workflows = [
    { id: 'w1', name: ['Escalate overdue approvals', 'تصعيد الموافقات المتأخرة'], trigger: 'approval.step.overdue', version: 4, status: 'Active', runs: 182, failed: 1 },
    { id: 'w2', name: ['Notify reviewer on submit', 'إشعار المراجع عند التسليم'], trigger: 'task.submitted', version: 2, status: 'Active', runs: 940, failed: 0 },
    { id: 'w3', name: ['Weekly status report', 'تقرير الحالة الأسبوعي'], trigger: 'schedule: Sun 09:00', version: 1, status: 'Draft', runs: 0, failed: 0 },
  ];
  D.workflowRuns = [
    { id: 'wr1', wf: 'w1', at: '2026-12-09T12:00:00Z', trigger: 'approval:ap2', outcome: 'success', steps: 3, retries: 0 },
    { id: 'wr2', wf: 'w1', at: '2026-12-08T12:00:00Z', trigger: 'approval:ap9', outcome: 'failed', steps: 2, retries: 3, error: ['Escalation target role has no active member', 'دور التصعيد بلا أعضاء نشطين'] },
  ];
  D.aiThreads = [
    { role: 'user', text: ['Break “Payment gateway integration” into subtasks', 'قسّم "ربط بوابة الدفع" إلى مهام فرعية'] },
    { role: 'ai', text: ['Here is a proposed breakdown (not applied yet):', 'هذا تقسيم مقترح (لم يُطبَّق بعد):'], proposal: { action: 'task.createSubtasks', target: 'WEB-104', items: [['Mock gateway adapter', 'محول بوابة وهمي'], ['Webhook signature validation', 'التحقق من توقيع الويبهوك'], ['Refund flow', 'مسار الاسترداد'], ['Contract tests', 'اختبارات العقد']] } },
  ];
  D.integrations = [
    { id: 'keycloak', name: 'Keycloak (OIDC)', state: 'local', note: ['Local realm — production IdP pending', 'نطاق محلي — مزود الإنتاج معلق'] },
    { id: 'smtp', name: ['Email (SMTP)', 'البريد (SMTP)'], state: 'test', note: ['Mailpit test mode', 'وضع اختبار Mailpit'] },
    { id: 's3', name: ['Object storage', 'تخزين الملفات'], state: 'local', note: ['SeaweedFS local', 'SeaweedFS محلي'] },
    { id: 'llm', name: ['AI gateway', 'بوابة الذكاء الاصطناعي'], state: 'test', note: ['Mock provider — add keys to activate', 'مزود وهمي — أضف المفاتيح للتفعيل'] },
    { id: 'social', name: ['Social providers', 'منصات التواصل'], state: 'test', note: ['9 adapters ready, awaiting app credentials', '9 محولات جاهزة بانتظار بيانات التطبيقات'] },
  ];
  D.portalShares = { p1: { milestones: ['m1', 'm2', 'm3'], files: ['f1', 'f2'], decisions: ['cr1'], budgetVisible: false, internalNotes: false } };
})();
