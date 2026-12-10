/* =========================================================
   Part 40 — Approvals + Time & workload
   Pages: /approvals/inbox, /approvals/requests/:id, /approvals/mine,
          /approvals/templates(/:id), /me/timesheets, /workload,
          /organization/schedules
   ========================================================= */
const P = PLAN, D = P.data, t = P.t, tt = P.tt, esc = P.esc, ic = P.icon, fmt = P.fmt, UI = P.ui;
const n = (v, o) => fmt.num(v, o);
const tzName = () => D.org(P.state.orgId).tz;
const dt = (d) => fmt.date(d, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tzName() });
const dd = (d) => fmt.date(d, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dw = (d) => fmt.date(d, { weekday: 'short', timeZone: 'UTC' });
const nm = (id) => { const u = D.user(id); return u ? tt(u.name) : String(id); };
const hrs = (m) => n(Math.round(m / 6) / 10) + ' ' + t('h', 'س');
const dur = (m) => fmt.mins(m);
const todayISO = () => P.now().toISOString().slice(0, 10);
const clone = (x) => JSON.parse(JSON.stringify(x));
const me = () => D.me();
const L = (en, ar) => [en, ar];
const EGP = () => t('EGP', 'ج.م');
const money = (v) => n(v) + ' ' + EGP();
const nid = (list, prefix) => prefix + (Math.max(0, ...list.map((x) => parseInt(String(x.id).replace(/\D/g, ''), 10) || 0)) + 1);

/* extra icons */
Object.assign(P.icons, {
  unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  skip: '<path d="M5 4v16l10-8z"/><path d="M19 5v14"/>',
  diff: '<path d="M8 3v12M5 12l3 3 3-3"/><path d="M16 21V9M13 12l3-3 3 3"/>',
});

/* nav + subnavs */
const NAV_ROLES = ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing', 'publisher'];
P.navItem({ id: 'approvals', icon: 'approve', label: ['Approvals', 'الموافقات'], href: '/approvals/inbox', group: 'work', order: 30, roles: NAV_ROLES });
P.navItem({ id: 'time', icon: 'timer', label: ['Time & workload', 'الوقت والأحمال'], href: '/me/timesheets', group: 'work', order: 40, roles: NAV_ROLES });
P.subnavs.approvals = [['/approvals/inbox', ['Inbox', 'الوارد']], ['/approvals/mine', ['My requests', 'طلباتي']], ['/approvals/templates', ['Templates', 'القوالب']]];
P.subnavs.time = [['/me/timesheets', ['My timesheet', 'جدول وقتي']], ['/workload', ['Workload', 'الأحمال']], ['/organization/schedules', ['Schedules', 'الجداول']]];

/* generic page registration: body is redrawn in place (keeps scroll + listeners) */
function reg(pattern, o) {
  P.page(pattern, {
    title: o.title, nav: o.nav, subnav: o.subnav, roles: o.roles,
    render: (p, q) => `<div id="ap-root" class="${o.cls || ''}">${o.view(p, q)}</div>`,
    mount: (root, p, q) => {
      const box = root.querySelector('#ap-root');
      const redraw = () => { box.innerHTML = o.view(p, P.query()); P.enhance(box); o.after && o.after(box, p, P.query(), redraw); };
      o.mount(root, box, p, redraw);
      o.after && o.after(box, p, q, redraw);
    },
  });
}
/* read a custom-control / native value uniformly */
function ctlVal(e) {
  const el = e.target;
  if (el.matches && el.matches('input[type=checkbox]')) return el.checked;
  if (typeof CustomEvent !== 'undefined' && e instanceof CustomEvent) {
    const d = e.detail;
    if (d && typeof d === 'object' && !Array.isArray(d)) return d.id ?? d.value ?? d;
    return d;
  }
  return el.value;
}
/* bind data-name controls inside `el` into `obj` */
function bindForm(el, obj, after) {
  el.addEventListener('change', (e) => {
    const c = e.target.closest('[data-name]'); if (!c) return;
    if (!(e instanceof CustomEvent) && !(e.target.matches && e.target.matches('input[type=checkbox],input[type=radio]'))) { if (c.matches('.x-select,.x-combobox,.x-date,.x-time,.x-duration,.x-number,.x-daterange,.x-multiselect')) return; }
    let v = ctlVal(e);
    if (c.matches('.x-duration,.x-number,.x-money,.x-slider')) v = Number(v);
    obj[c.dataset.name] = v; after && after(c.dataset.name, v);
  });
  el.addEventListener('input', (e) => { const c = e.target; if (c.matches && c.matches('input.input[data-name],textarea[data-name]')) { obj[c.dataset.name] = c.value; after && after(c.dataset.name, c.value); } });
}
const mini = (label) => `<span class="sr-only">${label}</span>`;
const errLine = (msg) => (msg ? `<div class="error-text" role="alert">${ic('alert', 12)}<span>${msg}</span></div>` : '');
const stOpts = (arr) => esc(JSON.stringify(arr));

/* ---------------------------------------------------------
   Shared data enrichment (idempotent, in memory)
   --------------------------------------------------------- */
if (!D.apReady) {
  D.apReady = true;
  const A = D.approvals;
  const add = (o) => { if (!A.find((x) => x.id === o.id)) A.push(o); };
  add({ id: 'ap6', template: 'at1', resource: ['task', 't107'], title: L('Order confirmation emails — rev 1', 'رسائل تأكيد الطلب — مراجعة 1'), requester: 'u8', status: 'Pending', step: 0, stepAssignees: ['u5'], due: '2026-12-11T10:00:00Z', created: '2026-12-09T13:00:00Z', version: 2, rev: 1, escalated: false });
  add({ id: 'ap7', template: 'at1', resource: ['task', 't106'], title: L('Product listing filters — rev 1 (submitted on behalf of Omar)', 'فلاتر قائمة المنتجات — مراجعة 1 (مقدَّم نيابةً عن عمر)'), requester: 'u1', status: 'Pending', step: 1, stepAssignees: ['u1'], due: '2026-12-12T12:00:00Z', created: '2026-12-08T16:00:00Z', version: 2, rev: 1, escalated: false });
  add({ id: 'ap8', template: 'at2', resource: ['purchase', 'PO-2287'], title: L('Purchase: Annual design licences', 'شراء: تراخيص التصميم السنوية'), requester: 'u1', status: 'Changes Requested', step: 1, stepAssignees: ['u9'], due: '2026-12-08T12:00:00Z', created: '2026-12-03T09:00:00Z', version: 4, rev: 1, amount: 72000, escalated: false });
  add({ id: 'ap9', template: 'at3', resource: ['content', 'c1'], title: L('Post: New Year sale teaser — rev 2', 'منشور: تشويقة تخفيضات العام الجديد — مراجعة 2'), requester: 'u7', status: 'Superseded', step: 0, stepAssignees: ['u5'], due: '2026-12-10T09:00:00Z', created: '2026-12-06T10:00:00Z', version: 3, rev: 2, escalated: false, supersededBy: 'ap3' });
  add({ id: 'ap10', template: 'at2', resource: ['purchase', 'PO-2266'], title: L('Purchase: Espresso machine for the studio', 'شراء: ماكينة إسبريسو للاستوديو'), requester: 'u1', status: 'Approved', step: 2, stepAssignees: [], due: '2026-11-26T12:00:00Z', created: '2026-11-22T09:00:00Z', version: 6, rev: 1, amount: 18000, escalated: false });
  add({ id: 'ap11', template: 'at2', resource: ['purchase', 'PO-2271'], title: L('Purchase: Standing desks (6)', 'شراء: مكاتب واقفة (6)'), requester: 'u1', status: 'Rejected', step: 1, stepAssignees: [], due: '2026-11-30T12:00:00Z', created: '2026-11-25T09:00:00Z', version: 4, rev: 1, amount: 54000, escalated: false });
  A.forEach((a) => { if (a.assignedAt == null) a.assignedAt = a.created; });
  if (!D.delegations.find((g) => g.from === 'u5' && g.to === 'u1')) D.delegations.push({ from: 'u5', to: 'u1', scope: L('Task completion reviews', 'مراجعات إكمال المهام'), start: '2026-12-08', end: '2026-12-14', types: ['task'], reason: L('Out of office', 'خارج المكتب') });
  D.apTplVersion = { ap1: 3, ap2: 4, ap3: 2, ap4: 1, ap5: 3, ap6: 3, ap7: 3, ap8: 4, ap9: 2, ap10: 4, ap11: 3 };
  const H = D.approvalHistory;
  const hs = (id, list) => { if (!H[id]) H[id] = list; };
  if (H.ap1 && !H.ap1.find((x) => x.action === 'Submitted' && x.rev === 1)) H.ap1.unshift({ at: '2026-12-05T09:30:00Z', who: 'u2', action: 'Submitted', rev: 1 });
  hs('ap2', [
    { at: '2026-12-05T10:00:00Z', who: 'u2', action: 'Submitted', rev: 1 },
    { at: '2026-12-05T14:00:00Z', who: 'u1', action: 'Approved', rev: 1, step: L('Department manager', 'مدير القسم'), reason: L('Needed for the two new hires.', 'مطلوبة للموظفَين الجديدَين.') },
    { at: '2026-12-06T09:00:00Z', who: 'u9', action: 'Approved', rev: 1, step: L('Finance', 'المالية'), reason: L('Within the Q4 equipment budget.', 'ضمن ميزانية معدات الربع الرابع.') },
    { at: '2026-12-08T12:00:00Z', who: null, action: 'Reminder', rev: 1, step: L('CEO', 'المدير التنفيذي'), reason: L('Reminder sent to Mona Hassan (24h before deadline).', 'أُرسل تذكير إلى منى حسن (قبل الموعد بـ 24 ساعة).') },
    { at: '2026-12-09T12:00:00Z', who: null, action: 'Escalated', rev: 1, step: L('CEO', 'المدير التنفيذي'), reason: L('Deadline passed — escalated with urgent priority; copy to exception owner Yusuf Kamal.', 'انقضى الموعد — صُعّد بأولوية عاجلة مع نسخة لمسؤول الاستثناءات يوسف كمال.') },
  ]);
  hs('ap3', [
    { at: '2026-12-09T11:00:00Z', who: 'u7', action: 'Submitted', rev: 3 },
    { at: '2026-12-09T13:00:00Z', who: 'u5', action: 'Approved', rev: 3, step: L('QA check', 'فحص الجودة'), reason: L('Copy and visuals look good.', 'النص والمرئيات سليمة.') },
  ]);
  hs('ap4', [
    { at: '2026-12-06T18:00:00Z', who: 'u3', action: 'Submitted', rev: 1 },
    { at: '2026-12-08T11:00:00Z', who: 'u1', action: 'Approved', rev: 1, step: L('Line manager', 'المدير المباشر') },
  ]);
  hs('ap5', [
    { at: '2026-12-07T09:00:00Z', who: 'u3', action: 'Submitted', rev: 1 },
    { at: '2026-12-08T10:00:00Z', who: 'u5', action: 'Changes Requested', rev: 1, step: L('QA review', 'مراجعة الجودة'), reason: L('Missing keyboard-trap findings in the report.', 'تقرير الجودة ينقصه نتائج فخاخ لوحة المفاتيح.') },
  ]);
  hs('ap6', [
    { at: '2026-12-09T13:00:00Z', who: 'u8', action: 'Submitted', rev: 1 },
    { at: '2026-12-09T13:01:00Z', who: null, action: 'Delegated', rev: 1, step: L('QA review', 'مراجعة الجودة'), reason: L('John Carter is out of office — routed to Roger Hummer (active delegation until Dec 14).', 'جون كارتر خارج المكتب — حُوِّل إلى روجر هامر (تفويض ساري حتى 14 ديسمبر).') },
  ]);
  hs('ap7', [
    { at: '2026-12-08T16:00:00Z', who: 'u1', action: 'Submitted', rev: 1 },
    { at: '2026-12-08T16:30:00Z', who: 'u5', action: 'Approved', rev: 1, step: L('QA review', 'مراجعة الجودة') },
    { at: '2026-12-08T16:30:10Z', who: null, action: 'Blocked', rev: 1, step: L('Manager approval', 'موافقة المدير'), reason: L('Separation of duties: the requester is the only resolved approver — exception owner Yusuf Kamal notified.', 'فصل المهام: مقدّم الطلب هو الموافق الوحيد — تم إشعار مسؤول الاستثناءات يوسف كمال.') },
  ]);
  hs('ap8', [
    { at: '2026-12-03T09:00:00Z', who: 'u1', action: 'Submitted', rev: 1 },
    { at: '2026-12-04T10:00:00Z', who: 'u4', action: 'Approved', rev: 1, step: L('Department manager', 'مدير القسم') },
    { at: '2026-12-06T13:30:00Z', who: 'u9', action: 'Changes Requested', rev: 1, step: L('Finance', 'المالية'), reason: L('Please attach the vendor quote and licence count.', 'يرجى إرفاق عرض سعر المورد وعدد التراخيص.') },
  ]);
  hs('ap9', [
    { at: '2026-12-06T10:00:00Z', who: 'u7', action: 'Submitted', rev: 2 },
    { at: '2026-12-09T11:00:00Z', who: null, action: 'Superseded', rev: 2, reason: L('The author edited the post (rev 3) — a new approval request was created.', 'عدّل الكاتب المنشور (مراجعة 3) — أُنشئ طلب موافقة جديد.') },
  ]);
  hs('ap10', [
    { at: '2026-11-22T09:00:00Z', who: 'u1', action: 'Submitted', rev: 1 },
    { at: '2026-11-23T10:00:00Z', who: 'u4', action: 'Approved', rev: 1, step: L('Department manager', 'مدير القسم') },
    { at: '2026-11-24T09:00:00Z', who: 'u9', action: 'Approved', rev: 1, step: L('Finance', 'المالية') },
    { at: '2026-11-24T09:00:05Z', who: null, action: 'Skipped', rev: 1, step: L('CEO', 'المدير التنفيذي'), reason: L('Skipped: amount 18,000 EGP is not above 50,000 EGP.', 'تم التخطي: المبلغ 18,000 ج.م لا يتجاوز 50,000 ج.م.') },
  ]);
  hs('ap11', [
    { at: '2026-11-25T09:00:00Z', who: 'u1', action: 'Submitted', rev: 1 },
    { at: '2026-11-26T10:00:00Z', who: 'u4', action: 'Approved', rev: 1, step: L('Department manager', 'مدير القسم') },
    { at: '2026-11-28T15:00:00Z', who: 'u9', action: 'Rejected', rev: 1, step: L('Finance', 'المالية'), reason: L('Not in this quarter’s budget — resubmit in Q1.', 'خارج ميزانية هذا الربع — أعد التقديم في الربع الأول.') },
  ]);
  /* extra open tasks so the workload explanation has real contributors */
  [{ id: 't402', key: 'Q1C-402', project: 'p4', title: L('Campaign key visuals', 'المرئيات الرئيسية للحملة'), status: 'In Progress', priority: 'High', assignees: ['u2'], reviewer: 'u6', approver: 'u6', start: '2026-12-07', due: '2026-12-24', estimate: 1500, logged: 420, version: 2, tags: ['design'], phase: null, parent: null },
   { id: 't403', key: 'Q1C-403', project: 'p4', title: L('Landing page mockups', 'نماذج صفحة الهبوط'), status: 'To Do', priority: 'Normal', assignees: ['u2'], reviewer: 'u6', approver: null, start: '2026-12-14', due: '2026-12-31', estimate: 1200, logged: 0, version: 1, tags: ['design'], phase: null, parent: null },
   { id: 't111', key: 'WEB-111', project: 'p1', title: L('Stakeholder updates & delivery plan', 'تحديثات الأطراف وخطة التسليم'), status: 'In Progress', priority: 'Normal', assignees: ['u1'], reviewer: null, approver: null, start: '2026-12-07', due: '2027-01-20', estimate: 2400, logged: 600, version: 2, tags: ['management'], phase: null, parent: null },
   { id: 't404', key: 'Q1C-404', project: 'p4', title: L('Reel scripts for January', 'سيناريوهات ريلز يناير'), status: 'In Progress', priority: 'Normal', assignees: ['u7'], reviewer: 'u6', approver: 'u6', start: '2026-12-07', due: '2027-01-08', estimate: 1800, logged: 300, version: 2, tags: ['content'], phase: null, parent: null }].forEach((k) => { if (!D.tasks.find((x) => x.id === k.id)) D.tasks.push(k); });
  /* past timesheets for the timesheet page */
  const TS = D.timesheets;
  [['ts-u3-w48', ['Nov 23 – Nov 29', '23 – 29 نوفمبر'], 2400, 'Exported'], ['ts-u3-w47', ['Nov 16 – Nov 22', '16 – 22 نوفمبر'], 2280, 'Exported']].forEach(([id, period, total, status]) => { if (!TS.find((x) => x.id === id)) TS.push({ id, user: 'u3', period, total, status, rev: 1 }); });
  /* holidays + leave */
  [['2027-01-25', L('Revolution Day', 'عيد ثورة 25 يناير')], ['2027-04-25', L('Sinai Liberation Day', 'عيد تحرير سيناء')], ['2027-05-01', L('Labour Day', 'عيد العمال')]].forEach(([date, name]) => { if (!D.holidays.find((h) => h.date === date)) D.holidays.push({ date, name }); });
  if (!D.leave.find((l) => l.user === 'u2')) D.leave.push({ user: 'u2', from: '2026-12-28', to: '2026-12-31', type: L('Annual leave', 'إجازة سنوية'), status: 'Pending', reason: L('Family travel', 'سفر عائلي') });
  if (!D.leave.find((l) => l.user === 'u8')) D.leave.push({ user: 'u8', from: '2027-01-03', to: '2027-01-04', type: L('Sick leave', 'إجازة مرضية'), status: 'Rejected', reason: L('Overlaps the offline-beta freeze', 'تتعارض مع تجميد النسخة التجريبية') });
}

/* ---------------------------------------------------------
   Approval template model (rich, editable)
   --------------------------------------------------------- */
const RES = { task: [L('Task', 'مهمة'), 'checkSquare'], purchase: [L('Purchase', 'شراء'), 'dollar'], content: [L('Content', 'محتوى'), 'megaphone'], timesheet: [L('Timesheet', 'جدول وقت'), 'clock'] };
const resLabel = (k) => tt((RES[k] || [[k, k]])[0]);
const ROLE_USERS = { manager: ['u1'], executive: ['u4'], lead: ['u5'], marketing: ['u6'], owner: ['u9'], finance: ['u9', 'u6'], client: ['u10'] };
const ROLE_LABEL = { manager: L('Project Manager', 'مدير المشروع'), lead: L('Team Lead / QA', 'قائد فريق / جودة'), executive: L('CEO / Executive', 'المدير التنفيذي'), marketing: L('Marketing Manager', 'مدير التسويق'), finance: L('Finance', 'المالية'), owner: L('Owner', 'المالك'), client: L('Client contact', 'جهة العميل') };
const SCOPES = [['org', 'Organization', 'المؤسسة'], ['dept', 'Department', 'القسم'], ['project', 'Project', 'المشروع'], ['brand', 'Brand', 'العلامة']];
const LINES = [['1', 'Direct manager', 'المدير المباشر'], ['2', 'Manager’s manager', 'مدير المدير'], ['3', 'Two levels above', 'ثلاثة مستويات للأعلى']];
const TYPES = [['single', 'Single approver', 'موافق واحد'], ['all', 'Parallel — all must approve', 'متوازٍ — الجميع'], ['any', 'Parallel — any one', 'متوازٍ — أيٌّ منهم'], ['quorum', 'Parallel — quorum of N', 'متوازٍ — نصاب N'], ['conditional', 'Conditional (rule)', 'مشروطة (قاعدة)']];
const FIELDS = [
  ['amount', 'Amount (EGP)', 'المبلغ (ج.م)', 'number'],
  ['priority', 'Task priority', 'أولوية المهمة', 'enum', [['Low', 'Low', 'منخفضة'], ['Normal', 'Normal', 'عادية'], ['High', 'High', 'عالية'], ['Urgent', 'Urgent', 'عاجلة']]],
  ['brand.clientApproval', 'Brand requires client sign-off', 'العلامة تتطلب موافقة العميل', 'bool'],
  ['requester.dept', 'Requester department', 'قسم مقدّم الطلب', 'enum', [['d1', 'Engineering', 'الهندسة'], ['d2', 'Design', 'التصميم'], ['d3', 'Marketing', 'التسويق']]],
];
const OPS = [['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['eq', '='], ['neq', '≠']];
const ESC_TO = [['owner', 'Exception owner', 'مسؤول الاستثناءات'], ['manager', 'Approver’s manager', 'مدير الموافق'], ['executive', 'CEO / Executive role', 'دور المدير التنفيذي']];
const fieldDef = (k) => FIELDS.find((f) => f[0] === k) || FIELDS[0];
const opSym = (o) => (OPS.find((x) => x[0] === o) || OPS[0])[1];
function ruleText(r) {
  if (!r) return t('(no rule)', '(بلا قاعدة)');
  const f = fieldDef(r.field); let v = r.value;
  if (f[3] === 'number') v = n(Number(v) || 0) + ' ' + EGP();
  else if (f[3] === 'bool') v = (v === true || v === 'true') ? t('yes', 'نعم') : t('no', 'لا');
  else if (f[3] === 'enum') { const o = (f[4] || []).find((x) => x[0] === v); v = o ? t(o[1], o[2]) : v; }
  return `${t(f[1], f[2])} ${opSym(r.op)} ${v}`;
}
function ctxFor(ap) {
  const kind = ap.resource[0]; const ctx = { amount: ap.amount || 0 };
  if (kind === 'task') { const tk = D.task(ap.resource[1]); ctx.priority = tk && tk.priority; }
  if (kind === 'content') { const po = D.posts.find((x) => x.id === ap.resource[1]); const br = po && D.brands.find((b) => b.id === po.brand); ctx['brand.clientApproval'] = !!(br && br.clientApproval); }
  const u = D.user(ap.requester); ctx['requester.dept'] = u && u.dept;
  return ctx;
}
function evalRule(r, ap) {
  const v = ctxFor(ap)[r.field]; let a = v, b = r.value; const f = fieldDef(r.field);
  if (f[3] === 'number') { a = Number(a) || 0; b = Number(b) || 0; } else if (f[3] === 'bool') { a = !!a; b = (b === true || b === 'true'); }
  const ok = { gt: a > b, gte: a >= b, lt: a < b, lte: a <= b, eq: a === b, neq: a !== b }[r.op];
  let shown = a; if (f[3] === 'number') shown = n(a) + ' ' + EGP(); else if (f[3] === 'bool') shown = a ? t('yes', 'نعم') : t('no', 'لا');
  return { ok, text: `${t(f[1], f[2])}: ${shown} → ${ruleText(r)} ${ok ? '✓' : '✗'}` };
}
const mkStep = (id, name, type, resolve, o = {}) => ({ id, name, type, quorum: o.quorum || 2, rule: o.rule || null, resolve, deadline: o.deadline ?? 2880, reminder: o.reminder ?? 1440, escalate: o.escalate || 'owner' });
const NOTES = [L('Initial version', 'النسخة الأولى'), L('Added deadlines and reminders', 'إضافة المواعيد والتذكيرات'), L('Added escalation to exception owner', 'إضافة التصعيد لمسؤول الاستثناءات'), L('Reordered steps', 'إعادة ترتيب الخطوات'), L('Tightened approver resolution', 'تشديد تحديد الموافقين'), L('Enabled separation of duties', 'تفعيل فصل المهام')];
const STEPSEED = {
  at1: [mkStep('s1', L('QA review', 'مراجعة الجودة'), 'single', { kind: 'role', role: 'lead', scope: 'project' }, { deadline: 1440, reminder: 480 }), mkStep('s2', L('Manager approval', 'موافقة المدير'), 'single', { kind: 'role', role: 'manager', scope: 'project' }, { deadline: 2880 })],
  at2: [mkStep('s1', L('Department manager', 'مدير القسم'), 'single', { kind: 'line', levels: '1' }), mkStep('s2', L('Finance', 'المالية'), 'any', { kind: 'role', role: 'finance', scope: 'org' }), mkStep('s3', L('CEO', 'المدير التنفيذي'), 'conditional', { kind: 'role', role: 'executive', scope: 'org' }, { rule: { field: 'amount', op: 'gt', value: 50000 }, escalate: 'owner' })],
  at3: [mkStep('s1', L('QA check', 'فحص الجودة'), 'single', { kind: 'role', role: 'lead', scope: 'brand' }, { deadline: 1440 }), mkStep('s2', L('Marketing', 'التسويق'), 'single', { kind: 'role', role: 'marketing', scope: 'brand' }), mkStep('s3', L('Client', 'العميل'), 'conditional', { kind: 'role', role: 'client', scope: 'brand' }, { rule: { field: 'brand.clientApproval', op: 'eq', value: true }, deadline: 4320 })],
  at4: [mkStep('s1', L('Line manager', 'المدير المباشر'), 'single', { kind: 'line', levels: '1' }, { deadline: 4320, reminder: 1440 })],
};
const mkVersions = (t0) => Array.from({ length: t0.version }, (_, i) => { const v = t0.version - i; return { v, at: new Date(Date.UTC(2026, 10, 25) - (t0.version - v) * 9 * 86400000).toISOString(), by: 'u9', note: NOTES[Math.min(v - 1, NOTES.length - 1)], steps: Math.max(1, t0.steps.length - (v < t0.version && v % 2 ? 1 : 0)) }; });
const APT = D.approvalTemplates.map((t0) => ({ id: t0.id, name: clone(t0.name), resource: t0.resource, version: t0.version, active: t0.active, sod: true, exceptionOwner: 'u9', steps: clone(STEPSEED[t0.id] || []), versions: mkVersions(t0), publishedAt: mkVersions(t0)[0].at }));
const tpl = (id) => APT.find((x) => x.id === id);
const tplName = (ap) => { const x = tpl(ap.template); return x ? tt(x.name) : ap.template; };
const tplV = (ap) => (D.apTplVersion && D.apTplVersion[ap.id]) || (tpl(ap.template) || {}).version || 1;
const stepsOf = (ap) => { const T = tpl(ap.template); const v = tplV(ap); const ks = Object.keys(T.snap || {}).map(Number).sort((a, b) => a - b); const k = ks.find((x) => x >= v); return k ? T.snap[k] : T.steps; };
const typeLabel = (s) => { const x = TYPES.find((y) => y[0] === s.type); let l = x ? t(x[1], x[2]) : s.type; if (s.type === 'quorum') l = t(`Parallel — quorum ${s.quorum}`, `متوازٍ — نصاب ${n(s.quorum)}`); return l; };
const resolveLabel = (r) => {
  if (!r) return '';
  if (r.kind === 'person') return t('Person: ', 'شخص: ') + nm(r.value);
  if (r.kind === 'line') { const l = LINES.find((x) => x[0] === String(r.levels)) || LINES[0]; return t('Reporting line: ', 'خط الإبلاغ: ') + t(l[1], l[2]); }
  const sc = SCOPES.find((x) => x[0] === r.scope) || SCOPES[0];
  return t('Role: ', 'دور: ') + tt(ROLE_LABEL[r.role] || [r.role, r.role]) + ' · ' + t('scope ', 'النطاق ') + t(sc[1], sc[2]);
};
const manager = (uid) => { const u = D.user(uid); if (!u) return null; const dep = D.departments.find((x) => x.id === u.dept); if (dep && dep.head !== uid) return dep.head; return uid === 'u9' ? null : uid === 'u4' ? 'u9' : 'u4'; };
function resolveUsers(s, ap) {
  const r = s.resolve || {};
  if (r.kind === 'person') return [r.value];
  if (r.kind === 'role') return (ROLE_USERS[r.role] || []).slice();
  if (r.kind === 'line') { let u = ap.requester; for (let i = 0; i < (parseInt(r.levels, 10) || 1); i++) u = manager(u) || u; return [u]; }
  return [];
}

/* ---------------------------------------------------------
   Request detail model: per-step runtime state, built lazily
   --------------------------------------------------------- */
const SEED = {
  ap1: [{ s: 'approved', act: '2026-12-08T14:10:00Z', a: [['u5', 'approved', '2026-12-08T15:00:00Z', L('QA passed on revision 2.', 'نجحت الجودة في المراجعة 2.')]] }, { s: 'active', act: '2026-12-08T15:00:00Z', a: [['u1']] }],
  ap2: [{ s: 'approved', act: '2026-12-05T10:00:00Z', a: [['u1', 'approved', '2026-12-05T14:00:00Z', L('Needed for the two new hires.', 'مطلوبة للموظفَين الجديدَين.')]] }, { s: 'approved', act: '2026-12-05T14:00:00Z', a: [['u9', 'approved', '2026-12-06T09:00:00Z', L('Within the Q4 equipment budget.', 'ضمن ميزانية معدات الربع الرابع.')], ['u6', 'notneeded']] }, { s: 'active', act: '2026-12-06T09:00:00Z', a: [['u4']] }],
  ap3: [{ s: 'approved', act: '2026-12-09T11:00:00Z', a: [['u5', 'approved', '2026-12-09T13:00:00Z', L('Copy and visuals look good.', 'النص والمرئيات سليمة.')]] }, { s: 'active', act: '2026-12-09T13:00:00Z', a: [['u6']] }, { s: 'pending' }],
  ap4: [{ s: 'approved', act: '2026-12-06T18:00:00Z', a: [['u1', 'approved', '2026-12-08T11:00:00Z']] }],
  ap5: [{ s: 'changes', act: '2026-12-07T09:00:00Z', a: [['u5', 'changes', '2026-12-08T10:00:00Z', L('Missing keyboard-trap findings in the report.', 'تقرير الجودة ينقصه نتائج فخاخ لوحة المفاتيح.')]] }, { s: 'pending' }],
  ap6: [{ s: 'active', act: '2026-12-09T13:00:00Z', a: [['u5']] }, { s: 'pending' }],
  ap7: [{ s: 'approved', act: '2026-12-08T16:00:00Z', a: [['u5', 'approved', '2026-12-08T16:30:00Z']] }, { s: 'active', act: '2026-12-08T16:30:00Z', a: [['u1']] }],
  ap8: [{ s: 'approved', act: '2026-12-03T09:00:00Z', a: [['u4', 'approved', '2026-12-04T10:00:00Z']] }, { s: 'changes', act: '2026-12-04T10:00:00Z', a: [['u9', 'changes', '2026-12-06T13:30:00Z', L('Please attach the vendor quote and licence count.', 'يرجى إرفاق عرض سعر المورد وعدد التراخيص.')], ['u6', 'notneeded']] }, { s: 'pending' }],
  ap9: [{ s: 'superseded', act: '2026-12-06T10:00:00Z', a: [['u5']] }, { s: 'pending' }, { s: 'pending' }],
  ap10: [{ s: 'approved', act: '2026-11-22T09:00:00Z', a: [['u4', 'approved', '2026-11-23T10:00:00Z']] }, { s: 'approved', act: '2026-11-23T10:00:00Z', a: [['u9', 'approved', '2026-11-24T09:00:00Z'], ['u6', 'notneeded']] }, { s: 'skipped', act: '2026-11-24T09:00:05Z' }],
  ap11: [{ s: 'approved', act: '2026-11-25T09:00:00Z', a: [['u4', 'approved', '2026-11-26T10:00:00Z']] }, { s: 'rejected', act: '2026-11-26T10:00:00Z', a: [['u9', 'rejected', '2026-11-28T15:00:00Z', L('Not in this quarter’s budget — resubmit in Q1.', 'خارج ميزانية هذا الربع — أعد التقديم في الربع الأول.')], ['u6', 'notneeded']] }, { s: 'pending' }],
};
const DET = {};
function det(ap) {
  if (DET[ap.id]) return DET[ap.id];
  const T = tpl(ap.template); const seed = SEED[ap.id] || [];
  const steps = stepsOf(ap).map((ts, i) => {
    const sd = seed[i] || { s: i < ap.step ? 'approved' : i === ap.step && ap.status === 'Pending' ? 'active' : 'pending' };
    const st = { idx: i, name: ts.name, type: ts.type, quorum: ts.quorum, rule: ts.rule, resolve: ts.resolve, deadline: ts.deadline, state: sd.s, activatedAt: sd.act || null, approvers: [], activation: null };
    const users = (sd.a || []).length ? sd.a : (sd.s === 'pending' || sd.s === 'skipped' ? [] : resolveUsers(ts, ap).map((u) => [u]));
    st.approvers = users.map(([u, d, at, c]) => ({ user: u, decision: d || null, at: at || null, comment: c || null }));
    if (ts.type === 'conditional' && ts.rule) {
      if (sd.s === 'skipped') st.activation = { result: false, at: sd.act, text: evalRule(ts.rule, ap).text };
      else if (sd.s !== 'pending') st.activation = { result: true, at: sd.act, text: evalRule(ts.rule, ap).text };
    }
    return st;
  });
  const d = { steps };
  /* ap6: the QA step is delegated to Roger while John is away */
  return (DET[ap.id] = d);
}
const activeStep = (d) => d.steps.find((s) => s.state === 'active');
const stepsDone = (ap) => det(ap).steps.filter((s) => s.state === 'approved' || s.state === 'skipped').length;
const isDelegationActive = (g) => g.start <= todayISO() && todayISO() <= g.end;
const activeDelegations = () => D.delegations.filter(isDelegationActive);
const scopeCovers = (g, ap) => {
  const type = ap.resource[0];
  if (g.types) return g.types.includes(type);
  if (/Purchase/.test(g.scope[0])) return type === 'purchase' && (ap.amount || 0) <= 100000;
  return true;
};
function delegateFor(ap, uid) {
  const st = activeStep(det(ap)); if (!st) return null;
  for (const a of st.approvers) if (!a.decision) { const g = activeDelegations().find((x) => x.from === a.user && x.to === uid && scopeCovers(x, ap)); if (g) return { g, entry: a }; }
  return null;
}
function elig(ap) {
  const m = me().id; const d = det(ap);
  if (ap.status === 'Superseded') return { ok: false, kind: 'superseded' };
  if (ap.status !== 'Pending') return { ok: false, kind: 'decided' };
  const st = activeStep(d); if (!st) return { ok: false, kind: 'none' };
  if (ap.requester === m) return { ok: false, kind: 'self' };
  if (STALE[ap.id]) return { ok: false, kind: 'stale' };
  const own = st.approvers.find((x) => x.user === m && !x.decision);
  if (own) return { ok: true, entry: own };
  const dl = delegateFor(ap, m); if (dl) return { ok: true, entry: dl.entry, delegation: dl.g };
  if (st.approvers.find((x) => x.user === m && x.decision)) return { ok: false, kind: 'voted' };
  return { ok: false, kind: 'notAssignee' };
}
const STALE = {};
const isOverdue = (ap) => ap.status === 'Pending' && new Date(ap.due) < P.now();
const inScope = (ap, uid) => {
  const st = activeStep(det(ap));
  if (ap.status === 'Pending') return !!(st && (st.approvers.some((a) => a.user === uid && !a.decision) || delegateFor(ap, uid)));
  return det(ap).steps.some((s) => s.approvers.some((a) => a.user === uid && a.decision && a.decision !== 'notneeded')) || (D.approvalHistory[ap.id] || []).some((h) => h.who === uid);
};
const delegatedFromFor = (ap, uid) => { const x = delegateFor(ap, uid); return x ? x.g.from : null; };
const delegatedOutFor = (ap, uid) => { const st = activeStep(det(ap)); if (!st || ap.status !== 'Pending') return null; const a = st.approvers.find((x) => x.user === uid && !x.decision); if (!a) return null; return activeDelegations().find((g) => g.from === uid && scopeCovers(g, ap)) || null; };

/* history + decision engine */
const hist = (ap) => (D.approvalHistory[ap.id] ||= []);
function activateFrom(ap, d, from) {
  const T = tpl(ap.template);
  for (let i = from; i < d.steps.length; i++) {
    const s = d.steps[i];
    if (s.type === 'conditional' && s.rule) {
      const ev = evalRule(s.rule, ap);
      s.activation = { result: ev.ok, at: P.now().toISOString(), text: ev.text };
      if (!ev.ok) { s.state = 'skipped'; s.approvers = []; hist(ap).push({ at: P.now().toISOString(), who: null, action: 'Skipped', rev: ap.rev, step: s.name, reason: L('Skipped: ' + ev.text, 'تم التخطي: ' + ev.text) }); continue; }
    }
    s.state = 'active'; s.activatedAt = P.now().toISOString();
    let users = resolveUsers(stepsOf(ap)[i], ap); let note = null;
    if (T.sod && users.includes(ap.requester)) { users = users.filter((u) => u !== ap.requester); note = 'sod'; }
    if (!users.length) { users = [T.exceptionOwner]; note = 'exception'; }
    s.approvers = users.map((u) => ({ user: u, decision: null }));
    if (note) hist(ap).push({ at: s.activatedAt, who: null, action: 'Blocked', rev: ap.rev, step: s.name, reason: L('Separation of duties: re-routed to exception owner ' + nm(T.exceptionOwner) + '.', 'فصل المهام: أُعيد التوجيه إلى مسؤول الاستثناءات ' + nm(T.exceptionOwner) + '.') });
    ap.step = i; ap.stepAssignees = users.slice();
    ap.due = new Date(P.now().getTime() + (stepsOf(ap)[i].deadline || 2880) * 60000).toISOString();
    return s;
  }
  return null;
}
function setResourceStatus(ap, status) {
  if (ap.resource[0] === 'task') { const tk = D.task(ap.resource[1]); if (tk) tk.status = status; }
  if (ap.resource[0] === 'content') { const po = D.posts.find((x) => x.id === ap.resource[1]); if (po) po.status = status; }
}
/* returns { ok:false, code:409 } when stale */
function decide(ap, action, comment, opts = {}) {
  if (STALE[ap.id]) return { ok: false, code: 409 };
  const e = elig(ap); if (!e.ok) return { ok: false, code: 403, kind: e.kind };
  const d = det(ap); const st = activeStep(d); const now = P.now().toISOString();
  const entry = e.entry; entry.decision = action; entry.at = now; entry.comment = comment ? L(comment, comment) : null;
  if (e.delegation) entry.by = me().id;
  const hrec = { at: now, who: me().id, action: { approved: 'Approved', changes: 'Changes Requested', rejected: 'Rejected' }[action], rev: ap.rev, step: st.name };
  if (comment) hrec.reason = L(comment, comment);
  if (e.delegation) { hrec.onBehalf = e.delegation.from; }
  hist(ap).push(hrec);
  const total = st.approvers.length; const appr = st.approvers.filter((x) => x.decision === 'approved').length; const neg = st.approvers.filter((x) => x.decision === 'changes' || x.decision === 'rejected');
  let done = false, failed = false;
  if (action !== 'approved') {
    if (st.type === 'any' || st.type === 'quorum') {
      const need = st.type === 'any' ? 1 : st.quorum; if (total - neg.length < need) failed = true;
    } else failed = true;
  } else if (st.type === 'all') done = appr === total;
  else if (st.type === 'any') done = appr >= 1;
  else if (st.type === 'quorum') done = appr >= st.quorum;
  else done = true;
  if (failed) {
    st.state = action === 'rejected' ? 'rejected' : 'changes';
    ap.status = action === 'rejected' ? 'Rejected' : 'Changes Requested';
    if (action === 'changes') setResourceStatus(ap, 'Changes Requested');
  } else if (done) {
    st.state = 'approved'; st.approvers.forEach((x) => { if (!x.decision) x.decision = 'notneeded'; });
    const nx = activateFrom(ap, d, st.idx + 1);
    if (!nx) { ap.status = 'Approved'; ap.stepAssignees = []; ap.step = d.steps.length - 1; setResourceStatus(ap, 'Completed'); hist(ap).push({ at: now, who: null, action: 'Completed', rev: ap.rev, reason: L('All steps approved — request approved.', 'اكتملت كل الخطوات — تمت الموافقة على الطلب.') }); }
  }
  ap.version = (ap.version || 1) + 1;
  return { ok: true, status: ap.status };
}
const HIST_META = {
  Submitted: ['send', 'blue'], Approved: ['check', 'green'], 'Changes Requested': ['edit', 'amber'], Rejected: ['x', 'red'], Reminder: ['bell', 'amber'], Escalated: ['arrowUp', 'red'],
  Delegated: ['users', 'violet'], Blocked: ['ban', 'red'], Superseded: ['layers', 'gray'], Skipped: ['skip', 'gray'], Completed: ['approve', 'green'], Cancelled: ['x', 'gray'],
};
const HIST_LABEL = { Submitted: ['submitted', 'قدّم'], Approved: ['approved', 'وافق'], 'Changes Requested': ['requested changes', 'طلب تعديلات'], Rejected: ['rejected', 'رفض'], Reminder: ['reminder sent', 'تذكير مُرسَل'], Escalated: ['escalated', 'تصعيد'], Delegated: ['delegated', 'تفويض'], Blocked: ['blocked by separation of duties', 'حُجب بفصل المهام'], Superseded: ['superseded', 'استُبدل'], Skipped: ['step skipped', 'تخطي خطوة'], Completed: ['completed', 'اكتمل'], Cancelled: ['cancelled', 'ألغى'] };

/* =========================================================
   Approvals UI helpers
   ========================================================= */
const STATE_META = {
  approved: ['green', 'Approved', 'تمت الموافقة', 'check'], active: ['blue', 'In progress', 'قيد التنفيذ', 'clock'], pending: ['gray', 'Upcoming', 'قادمة', 'minus'], notreached: ['gray', 'Not reached', 'لم تُبلغ', 'minus'],
  skipped: ['gray', 'Skipped', 'تم التخطي', 'skip'], changes: ['amber', 'Changes requested', 'مطلوب تعديلات', 'edit'], rejected: ['red', 'Rejected', 'مرفوضة', 'x'], superseded: ['gray', 'Superseded', 'مستبدلة', 'layers'], cancelled: ['gray', 'Cancelled', 'ملغاة', 'x'],
};
const dispState = (ap, s) => (ap.status !== 'Pending' && s.state === 'pending' ? 'notreached' : s.state);
const stBadge = (k) => { const m = STATE_META[k] || STATE_META.pending; return UI.badge(t(m[1], m[2]), m[0], k === 'active'); };
const DEC_META = { approved: ['green', 'Approved', 'وافق'], changes: ['amber', 'Requested changes', 'طلب تعديلات'], rejected: ['red', 'Rejected', 'رفض'], notneeded: ['gray', 'Not required', 'غير مطلوب'] };
const decBadge = (d) => (d ? UI.badge(t(DEC_META[d][1], DEC_META[d][2]), DEC_META[d][0]) : UI.badge(t('Waiting', 'بانتظار القرار'), 'gray', true));
const totalSteps = (ap) => det(ap).steps.length;
const stageChip = (ap) => (ap.status === 'Pending' ? `<span class="ap-stage" title="${esc(tt(det(ap).steps[ap.step].name))}">${ic('layers', 12)}${t(`Step ${n(ap.step + 1)} of ${n(totalSteps(ap))}`, `الخطوة ${n(ap.step + 1)} من ${n(totalSteps(ap))}`)}<em>${esc(tt(det(ap).steps[ap.step].name))}</em></span>` : '');
const resChip = (ap) => { const k = ap.resource[0]; return `<span class="ap-res">${ic((RES[k] || [0, 'file'])[1], 13)}<span>${resLabel(k)}</span><b class="mono">${esc(k === 'task' && D.task(ap.resource[1]) ? D.task(ap.resource[1]).key : ap.resource[1])}</b></span>`; };
function resLink(ap) {
  const [k, id] = ap.resource;
  if (k === 'task') { const tk = D.task(id); return tk ? `<a class="ap-link" href="#/tasks/${id}">${ic('checkSquare', 14)}<b class="mono">${tk.key}</b><span>${esc(tt(tk.title))}</span></a>` : esc(id); }
  if (k === 'content') { const po = D.posts.find((x) => x.id === id); return `<a class="ap-link" href="#/studio/content/${id}">${ic('megaphone', 14)}<b class="mono">${esc(id.toUpperCase())}</b><span>${po ? esc(tt(po.title)) : ''}</span></a>`; }
  if (k === 'timesheet') return `<a class="ap-link" href="#/me/timesheets">${ic('clock', 14)}<b class="mono">${esc(id)}</b></a>`;
  return `<span class="ap-link static">${ic('dollar', 14)}<b class="mono">${esc(id)}</b><span class="muted">${t('Purchase record', 'سجل الشراء')}</span></span>`;
}
const dueHtml = (ap) => {
  if (ap.status !== 'Pending') return `<span class="muted">${t('Closed', 'مغلق')}</span>`;
  const od = isOverdue(ap);
  return `<span class="ap-due ${od ? 'late' : ''}">${od ? ic('alert', 12) : ic('clock', 12)}${od ? t('Overdue', 'متأخر') : t('Due', 'الموعد')} · ${dt(ap.due)}</span>`;
};
const ageHtml = (ap) => `<span class="muted">${t('Submitted ', 'قُدّم ')}${fmt.rel(ap.created)}</span>`;
const quickOk = (ap) => elig(ap).ok && (ap.amount || 0) <= 50000;
function approveToast(ap, r) {
  if (r.status === 'Approved') P.toast(t('Approved — request fully approved', 'تمت الموافقة — اكتمل اعتماد الطلب'), { tone: 'green' });
  else if (r.status === 'Pending') { const s = activeStep(det(ap)); P.toast(t(`Approved — moved to “${tt(s.name)}”`, `تمت الموافقة — انتقل إلى «${tt(s.name)}»`), { tone: 'green' }); }
  else if (r.status === 'Changes Requested') P.toast(t('Changes requested — the requester was notified', 'طُلبت تعديلات — تم إشعار مقدّم الطلب'), { tone: 'amber', icon: 'edit' });
  else P.toast(t('Request rejected', 'تم رفض الطلب'), { tone: 'red', icon: 'x' });
}

/* =========================================================
   /approvals/inbox
   ========================================================= */
const SCOPE_ITEMS = () => [['me', t('Assigned to me', 'مُسندة إليّ')], ['all', t('Everything (demo)', 'الكل (للعرض)')]];
function inboxFilters(q) { return { scope: q.scope || 'me', type: q.type || 'all', status: q.status || 'Pending', overdue: q.overdue === '1', escalated: q.escalated === '1', delegated: q.delegated === '1', sel: q.sel || '' }; }
function inboxItems(f) {
  const m = me().id;
  return D.approvals.filter((ap) => {
    if (f.scope === 'me' && !inScope(ap, m)) return false;
    if (f.type !== 'all' && ap.resource[0] !== f.type) return false;
    if (f.status !== 'all' && ap.status !== f.status) return false;
    if (f.overdue && !isOverdue(ap)) return false;
    if (f.escalated && !ap.escalated) return false;
    if (f.delegated && !delegatedFromFor(ap, m)) return false;
    return true;
  }).sort((a, b) => (isOverdue(b) - isOverdue(a)) || (b.escalated - a.escalated) || (new Date(a.due) - new Date(b.due)));
}
function markers(ap, withStatus = true) {
  const m = me().id; const out = [];
  if (isOverdue(ap)) out.push(UI.badge(t('Overdue', 'متأخر'), 'red'));
  if (ap.escalated) out.push(`<span class="badge b-violet">${ic('arrowUp', 11)}${t('Escalated', 'مُصعَّد')}</span>`);
  const from = delegatedFromFor(ap, m); if (from) out.push(`<span class="badge b-teal">${ic('users', 11)}${t('Delegated from ', 'مفوَّض من ')}${esc(nm(from))}</span>`);
  const out2 = delegatedOutFor(ap, m); if (out2 && !from) out.push(`<span class="badge">${ic('users', 11)}${t('You delegated to ', 'فوّضتَ إلى ')}${esc(nm(out2.to))}</span>`);
  if (ap.status === 'Pending' && ap.requester === m) out.push(`<span class="badge b-amber">${ic('lock', 11)}${t('Self-approval blocked', 'الموافقة الذاتية محجوبة')}</span>`);
  if (withStatus && ap.status !== 'Pending') out.push(stBadge(ap.status === 'Approved' ? 'approved' : ap.status === 'Rejected' ? 'rejected' : ap.status === 'Superseded' ? 'superseded' : ap.status === 'Cancelled' ? 'cancelled' : 'changes'));
  return out.join('');
}
function rowHtml(ap, sel) {
  const q = quickOk(ap);
  return `<li class="ap-row ${sel === ap.id ? 'is-sel' : ''}" data-id="${ap.id}">
    <button type="button" class="ap-row-main" data-sel="${ap.id}" ${sel === ap.id ? 'aria-current="true"' : ''}>
      <span class="ap-row-av">${UI.avatar(ap.requester)}</span>
      <span class="ap-row-body">
        <span class="ap-row-title">${esc(tt(ap.title))}</span>
        <span class="ap-row-meta">${resChip(ap)}<span class="muted">${t('from ', 'من ')}${esc(nm(ap.requester))}</span><span class="muted">· ${esc(tplName(ap))} v${n(tplV(ap))}</span></span>
        <span class="ap-row-tags">${stageChip(ap)}${markers(ap)}</span>
      </span>
      <span class="ap-row-time">${dueHtml(ap)}${ageHtml(ap)}</span>
    </button>
    <div class="ap-row-act">${q ? `<button class="btn btn-sm btn-dark" data-quick="${ap.id}" aria-label="${esc(t('Quick approve: ', 'موافقة سريعة: ') + tt(ap.title))}">${ic('check', 14)}<span>${t('Approve', 'موافقة')}</span></button>` : ''}<a class="btn btn-sm" href="#/approvals/requests/${ap.id}">${t('Review', 'مراجعة')}${ic('chevRight', 14, 'class="flip"')}</a></div>
  </li>`;
}
function dotsHtml(ap) { return `<ol class="ap-dots" aria-label="${t('Steps', 'الخطوات')}">${det(ap).steps.map((s) => `<li class="s-${dispState(ap, s)}" title="${esc(tt(s.name))} — ${esc(t(...STATE_META[dispState(ap, s)].slice(1, 3)))}"><i></i><span>${esc(tt(s.name))}</span></li>`).join('')}</ol>`; }
function previewHtml(ap) {
  if (!ap) return `<aside class="ap-preview card"><div class="state">${`<div class="ico">${ic('inbox', 24)}</div>`}<h3>${t('Select a request', 'اختر طلباً')}</h3><div>${t('Preview details here, approve in one click, or open the full review.', 'عاين التفاصيل هنا، أو وافق بنقرة، أو افتح المراجعة الكاملة.')}</div></div></aside>`;
  const e = elig(ap); const last = [...hist(ap)].reverse().find((h) => h.reason);
  const st = activeStep(det(ap));
  return `<aside class="ap-preview card" aria-label="${t('Request preview', 'معاينة الطلب')}">
    <div class="row between wrap"><span class="row gap-sm">${UI.status(ap.status)}<span class="muted mono">${ap.id.toUpperCase()}</span></span>${dueHtml(ap)}</div>
    <h2 class="h2 ap-pv-title">${esc(tt(ap.title))}</h2>
    <dl class="ap-dl">
      <div><dt>${t('Requester', 'مقدّم الطلب')}</dt><dd>${UI.avatar(ap.requester, 'sm')} ${esc(nm(ap.requester))}</dd></div>
      <div><dt>${t('Resource', 'المورد')}</dt><dd>${resLink(ap)}</dd></div>
      <div><dt>${t('Template', 'القالب')}</dt><dd>${esc(tplName(ap))} <span class="ap-frozen">${ic('lock', 11)}v${n(tplV(ap))}</span></dd></div>
      <div><dt>${t('Revision', 'المراجعة')}</dt><dd>${t('rev ', 'م ')}${n(ap.rev)}</dd></div>
      ${ap.amount ? `<div><dt>${t('Amount', 'المبلغ')}</dt><dd class="num">${money(ap.amount)}</dd></div>` : ''}
      ${st ? `<div><dt>${t('Waiting on', 'بانتظار')}</dt><dd>${st.approvers.filter((a) => !a.decision).map((a) => esc(nm(a.user))).join('، ')}</dd></div>` : ''}
    </dl>
    ${dotsHtml(ap)}
    ${last ? `<blockquote class="ap-quote"><b>${last.who ? esc(nm(last.who)) : t('System', 'النظام')}</b><span>${esc(tt(last.reason))}</span></blockquote>` : ''}
    ${!e.ok && e.kind === 'self' ? `<div class="banner warn">${ic('lock', 16)}<div>${t('You submitted this — self-approval blocked.', 'أنت من قدّم هذا الطلب — الموافقة الذاتية محجوبة.')}</div></div>` : ''}
    <div class="row wrap ap-pv-act">${quickOk(ap) ? `<button class="btn btn-dark" data-quick="${ap.id}">${ic('check', 16)}${t('Approve', 'موافقة')}</button>` : ''}<a class="btn ${quickOk(ap) ? '' : 'btn-dark'}" href="#/approvals/requests/${ap.id}">${t('Open full review', 'فتح المراجعة الكاملة')}${ic('arrowRight', 16, 'class="flip"')}</a></div>
    ${e.ok && !quickOk(ap) ? `<div class="hint">${t('Needs a full review (amount above 50,000 EGP).', 'تتطلب مراجعة كاملة (المبلغ يتجاوز 50,000 ج.م).')}</div>` : ''}
  </aside>`;
}
function inboxView(params, q) {
  const f = inboxFilters(q); const items = inboxItems(f); const m = me();
  const waiting = D.approvals.filter((ap) => ap.status === 'Pending' && inScope(ap, m.id)).length;
  const desktop = window.matchMedia && matchMedia('(min-width:1101px)').matches;
  let selId = f.sel && items.find((a) => a.id === f.sel) ? f.sel : (desktop && items[0] ? items[0].id : '');
  const sel = items.find((a) => a.id === selId);
  const nFilters = (f.type !== 'all') + (f.status !== 'Pending') + f.overdue + f.escalated + f.delegated;
  const statusOpts = [['Pending', 'Pending', 'معلقة'], ['Approved', 'Approved', 'موافق عليها'], ['Changes Requested', 'Changes requested', 'مطلوب تعديلات'], ['Rejected', 'Rejected', 'مرفوضة'], ['Superseded', 'Superseded', 'مستبدلة'], ['Cancelled', 'Cancelled', 'ملغاة'], ['all', 'All statuses', 'كل الحالات']];
  const typeOpts = [['all', 'All types', 'كل الأنواع'], ...Object.keys(RES).map((k) => [k, RES[k][0][0], RES[k][0][1]])];
  const head = UI.pageHead(t('Approvals inbox', 'وارد الموافقات'), f.scope === 'me' ? t(`${n(waiting)} waiting on you`, `${n(waiting)} بانتظار قرارك`) : t('All approval requests in this organization', 'كل طلبات الموافقة في هذه المؤسسة'),
    `${UI.stateSwitcher('ap-inbox-box')}${UI.seg(SCOPE_ITEMS().map(([a, b]) => [a, b]), f.scope, 'ap-scope')}`);
  const filters = `<div class="ap-filters" role="group" aria-label="${t('Filters', 'عوامل التصفية')}">
    <div class="ap-f"><span class="sr-only">${t('Type', 'النوع')}</span><div class="x-select" data-filter="type" data-name="type" data-value="${f.type}" data-options='${stOpts(typeOpts)}' aria-label="${t('Type', 'النوع')}"></div></div>
    <div class="ap-f"><span class="sr-only">${t('Status', 'الحالة')}</span><div class="x-select" data-filter="status" data-name="status" data-value="${f.status}" data-options='${stOpts(statusOpts)}' aria-label="${t('Status', 'الحالة')}"></div></div>
    <button class="chip" data-toggle="overdue" aria-pressed="${f.overdue}">${ic('alert', 13)}${t('Overdue', 'متأخر')}</button>
    <button class="chip" data-toggle="escalated" aria-pressed="${f.escalated}">${ic('arrowUp', 13)}${t('Escalated', 'مُصعَّد')}</button>
    <button class="chip" data-toggle="delegated" aria-pressed="${f.delegated}">${ic('users', 13)}${t('Delegated to me', 'مفوَّض إليّ')}</button>
    ${nFilters ? `<button class="btn btn-sm btn-ghost" data-clear>${ic('x', 13)}${t('Clear filters', 'مسح التصفية')}</button>` : ''}
    <span class="ap-count muted" role="status">${t(`${n(items.length)} requests`, `${n(items.length)} طلب`)}</span>
  </div>`;
  const list = items.length
    ? `<ul class="ap-list" aria-label="${t('Approval requests', 'طلبات الموافقة')}">${items.map((a) => rowHtml(a, selId)).join('')}</ul>`
    : UI.empty(f.scope === 'me' && !nFilters ? t('Inbox zero', 'لا شيء بانتظارك') : t('No requests match', 'لا طلبات مطابقة'), f.scope === 'me' && !nFilters ? t('Nothing is assigned to you right now. Switch to “Everything (demo)” to browse all requests.', 'لا يوجد ما هو مُسند إليك الآن. بدّل إلى «الكل (للعرض)» لتصفح كل الطلبات.') : t('Try clearing a filter.', 'جرّب مسح إحدى عوامل التصفية.'), nFilters ? `<button class="btn btn-sm" data-clear>${t('Clear filters', 'مسح التصفية')}</button>` : '', 'approve');
  return `${head}${filters}<div id="ap-inbox-box" class="ap-split ${sel ? 'has-sel' : ''}"><div class="ap-split-list">${list}</div><div class="ap-split-pv">${previewHtml(sel)}</div></div>`;
}
function mountInbox(root, box, params, redraw) {
  const go = (obj) => { P.setQuery(obj); redraw(); };
  box.addEventListener('click', (e) => {
    const sel = e.target.closest('[data-sel]');
    if (sel) { if (window.matchMedia('(min-width:1101px)').matches) go({ sel: sel.dataset.sel }); else P.go('/approvals/requests/' + sel.dataset.sel); return; }
    const qk = e.target.closest('[data-quick]');
    if (qk) {
      const ap = D.approvals.find((a) => a.id === qk.dataset.quick); const r = decide(ap, 'approved', '');
      if (!r.ok) { P.toast(t('Could not approve — the request changed. Open it to review.', 'تعذّرت الموافقة — تغيّر الطلب. افتحه للمراجعة.'), { tone: 'red', icon: 'alert' }); return; }
      approveToast(ap, r); redraw(); return;
    }
    const tg = e.target.closest('[data-toggle]'); if (tg) { const k = tg.dataset.toggle; go({ [k]: P.query()[k] === '1' ? '' : '1', sel: '' }); return; }
    if (e.target.closest('[data-clear]')) { go({ type: '', status: '', overdue: '', escalated: '', delegated: '', sel: '' }); }
  });
  box.addEventListener('change', (e) => {
    const sc = e.target.closest('[data-seg="ap-scope"]'); if (sc && e instanceof CustomEvent) { go({ scope: e.detail === 'me' ? '' : e.detail, sel: '' }); return; }
    const c = e.target.closest('[data-filter]'); if (!c || !(e instanceof CustomEvent)) return;
    const v = ctlVal(e); const k = c.dataset.filter;
    if (k === 'type') go({ type: v === 'all' ? '' : v, sel: '' }); else go({ status: v === 'Pending' ? '' : v, sel: '' });
  });
}
reg('/approvals/inbox', { title: ['Approvals inbox', 'وارد الموافقات'], nav: 'approvals', subnav: 'approvals', view: inboxView, mount: mountInbox });

/* =========================================================
   /approvals/requests/:id
   ========================================================= */
const DEC = { id: null, action: 'approve', comment: '', err: '' };
const DIFFS = {
  ap1: { from: 1, to: 2, fromAt: '2026-12-05T09:30:00Z', toAt: '2026-12-08T14:10:00Z', rows: [
    { k: 'text', label: L('Submission summary', 'ملخص التسليم'), a: L('First checkout design', 'أول تصميم لصفحة الدفع'), b: L('Applied QA feedback: spacing + RTL', 'تطبيق ملاحظات الجودة: المسافات وRTL') },
    { k: 'text', label: L('Price column alignment', 'محاذاة عمود السعر'), a: L('Left-aligned in every language', 'محاذاة لليسار في كل اللغات'), b: L('Aligned to the inline end — mirrored in RTL', 'محاذاة لنهاية السطر — تنعكس في RTL') },
    { k: 'check', label: L('Acceptance: RTL layout verified', 'قبول: التحقق من اتجاه RTL'), a: false, b: true },
    { k: 'files', label: L('Files', 'الملفات'), a: ['checkout-v2.fig'], b: ['checkout-v3.fig', 'checkout-rtl.png'] },
  ] },
  ap3: { from: 2, to: 3, fromAt: '2026-12-06T10:00:00Z', toAt: '2026-12-09T11:00:00Z', rows: [
    { k: 'text', label: L('Caption', 'النص'), a: L('Big news is coming ☕ — Dec 15.', 'خبر كبير قادم ☕ — 15 ديسمبر.'), b: L('Something big is brewing ☕ Dec 15.', 'شيء كبير يُحضَّر ☕ 15 ديسمبر.') },
    { k: 'text', label: L('Channels', 'القنوات'), a: L('Instagram', 'إنستجرام'), b: L('Instagram, Facebook', 'إنستجرام، فيسبوك') },
    { k: 'files', label: L('Media', 'الوسائط'), a: ['teaser-1080.jpg (v1)'], b: ['teaser-1080.jpg (v2)'] },
  ] },
};
function diffHtml(ap) {
  const df = DIFFS[ap.id];
  const head = `<div class="card-head"><div><h2 class="h3">${t('Revision changes', 'تغييرات المراجعة')}</h2><div class="sub">${df ? t(`Revision ${n(df.from)} → ${n(df.to)} · what the approver is actually signing off`, `المراجعة ${n(df.from)} ← ${n(df.to)} · ما يوافق عليه الموافق فعلاً`) : t('Resource revision', 'مراجعة المورد')}</div></div><span class="badge b-blue">${ic('git', 11)}${t('rev ', 'م ')}${n(ap.rev)}</span></div>`;
  if (!df) return `<section class="card ap-card">${head}<div class="muted">${ap.rev > 1 ? t('No field-level snapshot is stored for this revision.', 'لا توجد لقطة تفصيلية لهذه المراجعة.') : t('First revision — nothing to compare yet.', 'المراجعة الأولى — لا شيء للمقارنة بعد.')}</div></section>`;
  const rows = df.rows.map((r) => {
    let a, b;
    if (r.k === 'files') { const A = new Set(r.a), B = new Set(r.b); a = `<ul class="ap-files">${r.a.map((f) => `<li class="${B.has(f) ? '' : 'rm'}">${ic(B.has(f) ? 'file' : 'minus', 13)}<span class="mono">${esc(f)}</span></li>`).join('')}</ul>`; b = `<ul class="ap-files">${r.b.map((f) => `<li class="${A.has(f) ? '' : 'add'}">${ic(A.has(f) ? 'file' : 'plus', 13)}<span class="mono">${esc(f)}</span></li>`).join('')}</ul>`; }
    else if (r.k === 'check') { const c = (v) => `<span class="ap-chk ${v ? 'on' : ''}">${ic(v ? 'check' : 'x', 13)}${v ? t('Done', 'مكتمل') : t('Not done', 'غير مكتمل')}</span>`; a = c(r.a); b = c(r.b); }
    else { a = `<span>${esc(tt(r.a))}</span>`; b = `<span>${esc(tt(r.b))}</span>`; }
    return `<div class="ap-diff-row"><div class="ap-diff-label">${esc(tt(r.label))}</div><div class="ap-diff-pair"><div class="ap-dv old" aria-label="${t('Old', 'السابق')}">${a}</div><div class="ap-dv new" aria-label="${t('New', 'الجديد')}">${b}</div></div></div>`;
  }).join('');
  return `<section class="card ap-card">${head}
    <div class="ap-diff-head" aria-hidden="true"><div><b>${t('Revision ', 'المراجعة ')}${n(df.from)}</b><span class="muted">${dt(df.fromAt)}</span></div><div><b>${t('Revision ', 'المراجعة ')}${n(df.to)}</b><span class="muted">${dt(df.toAt)}</span></div></div>
    ${rows}
    <div class="hint ap-note">${ic('info', 12)}${t('Decisions on an earlier revision never carry over: a new revision restarts the approval from step 1.', 'القرارات على مراجعة سابقة لا تنتقل: المراجعة الجديدة تعيد الموافقة من الخطوة 1.')}</div>
  </section>`;
}
function stepHtml(ap, s) {
  const k = dispState(ap, s); const T = stepsOf(ap)[s.idx] || {};
  const m = STATE_META[k] || STATE_META.pending;
  const need = s.type === 'quorum' ? s.quorum : s.type === 'all' ? s.approvers.length : 1;
  const got = s.approvers.filter((a) => a.decision === 'approved').length;
  const parallel = s.type === 'all' || s.type === 'any' || s.type === 'quorum';
  let act = '';
  if (s.type === 'conditional') {
    act = s.activation
      ? `<div class="ap-cond ${s.activation.result ? 'on' : 'off'}">${ic(s.activation.result ? 'bolt' : 'skip', 14)}<div><b>${s.activation.result ? t('Activated because ', 'فُعّلت لأن ') : t('Skipped — ', 'تم التخطي — ')}</b>${esc(s.activation.text)}<div class="muted">${t('Recorded ', 'سُجّل ')}${dt(s.activation.at)}</div></div></div>`
      : `<div class="ap-cond">${ic('bolt', 14)}<div>${t('Condition evaluated when this step is reached: ', 'يُقيَّم الشرط عند الوصول لهذه الخطوة: ')}<b>${esc(ruleText(s.rule))}</b></div></div>`;
  }
  const people = s.approvers.length ? `<ul class="ap-appr ${parallel ? 'par' : ''}">${s.approvers.map((a) => `<li>${UI.avatar(a.user, 'sm')}<div><b>${esc(nm(a.user))}</b>${a.by ? `<div class="muted">${t('via ', 'عبر ')}${esc(nm(a.by))}</div>` : ''}${a.comment ? `<q>${esc(tt(a.comment))}</q>` : ''}</div><span class="ap-appr-d">${decBadge(a.decision)}${a.at ? `<span class="muted">${dt(a.at)}</span>` : ''}</span></li>`).join('')}</ul>` : '';
  const prog = parallel && s.approvers.length ? `<div class="ap-quorum"><span>${s.type === 'all' ? t(`All must approve · ${n(got)} of ${n(s.approvers.length)}`, `يجب موافقة الجميع · ${n(got)} من ${n(s.approvers.length)}`) : s.type === 'any' ? t(`Any one approver · ${n(got)} of 1 needed`, `أيّ موافق · ${n(got)} من 1 مطلوب`) : t(`Quorum · ${n(got)} of ${n(need)} needed`, `النصاب · ${n(got)} من ${n(need)} مطلوب`)}</span>${UI.progress(Math.min(1, got / need), true)}</div>` : '';
  const resolved = s.activatedAt ? `<div class="ap-resolved">${ic('users', 13)}<span>${t('Eligible approvers resolved at activation (', 'الموافقون المؤهلون حُدّدوا عند التفعيل (')}${dt(s.activatedAt)}${t('): ', '): ')}<b>${esc(resolveLabel(s.resolve))}</b></span></div>` : `<div class="ap-resolved muted">${ic('users', 13)}<span>${t('Approvers resolved when the step activates: ', 'يُحدَّد الموافقون عند تفعيل الخطوة: ')}${esc(resolveLabel(s.resolve))}</span></div>`;
  const rules = k === 'active' ? `<div class="ap-rules">${ic('clock', 13)}<span>${t('Deadline ', 'الموعد ')}${dt(ap.due)}${isOverdue(ap) ? ` · <b class="neg">${t('overdue', 'متأخر')}</b>` : ''} · ${t('reminder ', 'تذكير قبل ')}${dur(T.reminder || 0)} · ${t('escalates to ', 'يُصعَّد إلى ')}${esc(tt(((ESC_TO.find((x) => x[0] === T.escalate) || ESC_TO[0]).slice(1, 3))))}</span></div>` : '';
  return `<li class="ap-step s-${k}" ${k === 'active' ? 'aria-current="step"' : ''}>
    <span class="ap-step-mark" aria-hidden="true">${ic(m[3], 14)}</span>
    <div class="ap-step-body">
      <div class="row between wrap"><div class="row wrap gap-sm"><h3 class="h3">${n(s.idx + 1)}. ${esc(tt(s.name))}</h3><span class="tag">${esc(typeLabel(s))}</span></div>${stBadge(k)}</div>
      ${act}${prog}${people}${resolved}${rules}
    </div></li>`;
}
function historyHtml(ap) {
  const rows = [...hist(ap)].sort((a, b) => new Date(b.at) - new Date(a.at));
  return `<section class="card ap-card"><div class="card-head"><div><h2 class="h3">${t('Decision history', 'سجل القرارات')}</h2><div class="sub">${t('Append-only — every action is kept with its revision', 'للإضافة فقط — كل إجراء محفوظ مع مراجعته')}</div></div>${ic('history', 18)}</div>
  <ol class="ap-tl">${rows.map((h) => { const mt = HIST_META[h.action] || ['info', 'gray']; const lb = HIST_LABEL[h.action] || [h.action, h.action]; return `<li><span class="ap-tl-dot t-${mt[1]}">${ic(mt[0], 13)}</span><div class="ap-tl-body"><div><b>${h.who ? esc(nm(h.who)) : t('System', 'النظام')}</b> ${t(lb[0], lb[1])}${h.step ? ` <span class="muted">· ${esc(tt(h.step))}</span>` : ''}${h.onBehalf ? ` <span class="badge b-teal">${t('on behalf of ', 'نيابةً عن ')}${esc(nm(h.onBehalf))}</span>` : ''}</div>${h.reason ? `<q>${esc(tt(h.reason))}</q>` : ''}<div class="muted ap-tl-meta">${dt(h.at)} · ${t('rev ', 'م ')}${n(h.rev || 1)}</div></div></li>`; }).join('')}</ol></section>`;
}
function guardsHtml(ap, e) {
  const out = []; const T = tpl(ap.template); const m = me();
  if (ap.status === 'Superseded') out.push(`<div class="banner info" role="status">${ic('layers', 18)}<div><b>${t('Superseded revision', 'مراجعة مستبدلة')}</b><div>${t(`This request covered revision ${n(ap.rev)}. The author edited the resource, so a newer request replaced it. No decision can be recorded here.`, `غطّى هذا الطلب المراجعة ${n(ap.rev)}. عدّل الكاتب المورد فحلّ طلب أحدث محلّه. لا يمكن تسجيل قرار هنا.`)} ${ap.supersededBy ? `<a href="#/approvals/requests/${ap.supersededBy}"><b>${t('Open the current request →', 'افتح الطلب الحالي ←')}</b></a>` : ''}</div></div></div>`);
  else if (ap.status !== 'Pending') {
    const lastH = [...hist(ap)].reverse().find((h) => ['Approved', 'Rejected', 'Changes Requested', 'Completed', 'Cancelled'].includes(h.action) && h.who !== null) || [...hist(ap)].reverse()[0];
    const tone = ap.status === 'Approved' ? 'success' : ap.status === 'Cancelled' ? '' : ap.status === 'Rejected' ? 'danger' : 'warn';
    out.push(`<div class="banner ${tone}" role="status">${ic(ap.status === 'Approved' ? 'check' : ap.status === 'Cancelled' ? 'x' : 'lock', 18)}<div><b>${t('Already decided: ', 'تم البتّ فيه: ')}${t(ap.status, (D.statusMeta[ap.status] || {}).ar)}</b><div>${lastH && lastH.who ? t(`Last action by ${nm(lastH.who)} on ${dt(lastH.at)}. No further decisions are possible.`, `آخر إجراء من ${nm(lastH.who)} في ${dt(lastH.at)}. لا قرارات أخرى ممكنة.`) : t('No further decisions are possible.', 'لا قرارات أخرى ممكنة.')}</div></div></div>`);
  }
  if (ap.status === 'Pending' && STALE[ap.id]) out.push(`<div class="banner danger" role="alert">${ic('alert', 18)}<div style="flex:1"><b>409 · ${t('This request changed — reload', 'تغيّر هذا الطلب — أعد التحميل')}</b><div>${t(`You opened version ${n(ap.version)}, but it is now version ${n(ap.version + 1)} (the requester updated it). Your decision was not recorded, so nothing is approved by mistake.`, `فتحتَ النسخة ${n(ap.version)} لكنها الآن النسخة ${n(ap.version + 1)} (حدّثها مقدّم الطلب). لم يُسجَّل قرارك، فلا موافقة بالخطأ.`)}</div></div><button class="btn btn-sm" data-reload>${ic('refresh', 14)}${t('Reload latest', 'تحميل الأحدث')}</button></div>`);
  if (ap.status === 'Pending' && ap.requester === m.id) out.push(`<div class="banner warn" role="status">${ic('lock', 18)}<div><b>${t('You submitted this — self-approval blocked', 'أنت من قدّم هذا الطلب — الموافقة الذاتية محجوبة')}</b><div>${T.sod ? t(`Separation of duties is on for “${tplName(ap)}” v${tplV(ap)}. Another approver — or the exception owner, ${nm(T.exceptionOwner)} — has to decide.`, `فصل المهام مفعّل لقالب «${tplName(ap)}» v${n(tplV(ap))}. يجب أن يقرر موافق آخر — أو مسؤول الاستثناءات ${nm(T.exceptionOwner)}.`) : ''}</div></div></div>`);
  if (e.ok && e.delegation) out.push(`<div class="banner info" role="status">${ic('users', 18)}<div><b>${t(`Acting on behalf of ${nm(e.delegation.from)}`, `تتصرف نيابةً عن ${nm(e.delegation.from)}`)}</b><div>${t(`Delegation “${tt(e.delegation.scope)}” is active ${dd(e.delegation.start)} – ${dd(e.delegation.end)}. Your decision is recorded as “${nm(m.id)} on behalf of ${nm(e.delegation.from)}”.`, `التفويض «${tt(e.delegation.scope)}» ساري ${dd(e.delegation.start)} – ${dd(e.delegation.end)}. يُسجَّل قرارك: «${nm(m.id)} نيابةً عن ${nm(e.delegation.from)}».`)}</div></div></div>`);
  if (!e.ok && e.kind === 'notAssignee') { const st = activeStep(det(ap)); out.push(`<div class="banner" role="status">${ic('eye', 18)}<div><b>${t('View only — not your step', 'للعرض فقط — ليست خطوتك')}</b><div>${t('You are not an eligible approver for the active step. Waiting on: ', 'لست موافقاً مؤهلاً للخطوة الحالية. بانتظار: ')}${st ? st.approvers.filter((a) => !a.decision).map((a) => esc(nm(a.user))).join('، ') : ''}.</div></div></div>`); }
  if (!e.ok && e.kind === 'voted') out.push(`<div class="banner" role="status">${ic('check', 18)}<div><b>${t('You already decided on this step', 'سبق أن قررت في هذه الخطوة')}</b><div>${t('Waiting for the remaining approvers in this parallel step.', 'بانتظار باقي الموافقين في هذه الخطوة المتوازية.')}</div></div></div>`);
  return out.join('');
}
function delegationCard(ap) {
  const st = activeStep(det(ap)); if (!st || ap.status !== 'Pending') return '';
  const rows = [];
  D.delegations.forEach((g) => {
    if (!st.approvers.some((a) => a.user === g.from)) return;
    const act = isDelegationActive(g); const cov = scopeCovers(g, ap);
    rows.push(`<li><div class="row gap-sm">${UI.avatar(g.from, 'sm')}${ic('arrowRight', 14, 'class="flip"')}${UI.avatar(g.to, 'sm')}<b>${esc(nm(g.from))} → ${esc(nm(g.to))}</b></div><div class="muted">${esc(tt(g.scope))} · ${dd(g.start)} – ${dd(g.end)}</div><div>${act && cov ? UI.badge(t('Active — covers this request', 'ساري — يغطي هذا الطلب'), 'teal', true) : act ? UI.badge(t('Active — does not cover this request', 'ساري — لا يغطي هذا الطلب'), 'amber') : UI.badge(t('Scheduled — not active yet', 'مجدول — غير ساري بعد'), 'gray')}${!cov ? `<div class="hint">${t('Out of scope: ', 'خارج النطاق: ')}${t(`amount ${money(ap.amount || 0)} exceeds the delegation limit`, `المبلغ ${money(ap.amount || 0)} يتجاوز حد التفويض`)}</div>` : ''}</div></li>`);
  });
  if (!rows.length) return '';
  return `<section class="card ap-card"><div class="card-head"><h2 class="h3">${t('Delegation', 'التفويض')}</h2>${ic('users', 18)}</div><ul class="ap-deleg">${rows.join('')}</ul></section>`;
}
function escalationCard(ap) {
  if (!ap.escalated || ap.status !== 'Pending') return '';
  const st = activeStep(det(ap)); const T = tpl(ap.template); const ts = stepsOf(ap)[st.idx];
  const over = Math.max(0, Math.round((P.now() - new Date(ap.due)) / 3600000));
  const hs = hist(ap).filter((h) => h.action === 'Escalated' || h.action === 'Reminder');
  return `<section class="card ap-card ap-esc"><div class="card-head"><h2 class="h3">${t('Escalation', 'التصعيد')}</h2><span class="badge b-violet">${ic('arrowUp', 11)}${t('Escalated', 'مُصعَّد')}</span></div>
    <p class="ap-p">${t(`Step “${tt(st.name)}” passed its deadline ${over ? `${n(over)} hours ago` : ''} (${dt(ap.due)}). Automation raised the priority and notified the next level.`, `تجاوزت الخطوة «${tt(st.name)}» موعدها ${over ? `منذ ${n(over)} ساعة` : ''} (${dt(ap.due)}). رفعت الأتمتة الأولوية وأشعرت المستوى التالي.`)}</p>
    <dl class="ap-dl"><div><dt>${t('Deadline rule', 'قاعدة الموعد')}</dt><dd>${dur(ts.deadline)}</dd></div><div><dt>${t('Reminder', 'التذكير')}</dt><dd>${dur(ts.reminder)} ${t('before', 'قبله')}</dd></div><div><dt>${t('Escalates to', 'يُصعَّد إلى')}</dt><dd>${esc(tt((ESC_TO.find((x) => x[0] === ts.escalate) || ESC_TO[0]).slice(1, 3)))}</dd></div><div><dt>${t('Exception owner', 'مسؤول الاستثناءات')}</dt><dd>${UI.avatar(T.exceptionOwner, 'sm')} ${esc(nm(T.exceptionOwner))}</dd></div></dl>
    ${hs.length ? `<ul class="ap-esc-log">${hs.map((h) => `<li>${ic(h.action === 'Escalated' ? 'arrowUp' : 'bell', 13)}<span>${dt(h.at)} — ${esc(tt(h.reason))}</span></li>`).join('')}</ul>` : ''}
  </section>`;
}
function decisionPanel(ap, e) {
  if (DEC.id !== ap.id) { DEC.id = ap.id; DEC.action = 'approve'; DEC.comment = ''; DEC.err = ''; }
  const OPTS = [['approve', 'check', t('Approve', 'موافقة'), t('Optional comment', 'تعليق اختياري')], ['changes', 'edit', t('Request changes', 'طلب تعديلات'), t('Reason required', 'السبب مطلوب')], ['reject', 'x', t('Reject', 'رفض'), t('Reason required', 'السبب مطلوب')]];
  const needReason = DEC.action !== 'approve';
  const dis = !e.ok;
  const st = activeStep(det(ap));
  const submitLbl = { approve: t('Approve', 'موافقة'), changes: t('Send back for changes', 'إرجاع للتعديل'), reject: t('Reject request', 'رفض الطلب') }[DEC.action];
  const submitCls = { approve: 'btn-dark', changes: '', reject: 'btn-danger' }[DEC.action];
  return `<section class="card ap-card ap-decide ${dis ? 'is-off' : ''}" id="ap-decision" aria-label="${t('Your decision', 'قرارك')}">
    <div class="card-head"><div><h2 class="h3">${t('Your decision', 'قرارك')}</h2><div class="sub">${st && ap.status === 'Pending' ? t(`Step ${n(st.idx + 1)} · ${tt(st.name)}`, `الخطوة ${n(st.idx + 1)} · ${tt(st.name)}`) : t('No active step', 'لا توجد خطوة نشطة')}</div></div>${ic(dis ? 'lock' : 'approve', 18)}</div>
    <div class="ap-opts" role="radiogroup" aria-label="${t('Decision', 'القرار')}">${OPTS.map(([v, i, l]) => `<label class="ap-opt o-${v} ${DEC.action === v ? 'on' : ''}"><input type="radio" name="ap-act" value="${v}" ${DEC.action === v ? 'checked' : ''} ${dis ? 'disabled' : ''}>${ic(i, 16)}<span>${l}</span></label>`).join('')}</div>
    <div class="field ap-reason"><label class="label" for="ap-comment">${needReason ? t('Reason', 'السبب') + ' <span class="req" aria-hidden="true">*</span>' : t('Comment', 'تعليق') + ` <span class="muted">(${t('optional', 'اختياري')})</span>`}</label>
      <textarea class="textarea" id="ap-comment" rows="4" ${dis ? 'disabled' : ''} ${needReason ? 'aria-required="true"' : ''} ${DEC.err ? 'aria-invalid="true" aria-describedby="ap-comment-err"' : ''} placeholder="${esc(needReason ? t('Explain what needs to change so the requester can act on it…', 'اشرح ما يجب تغييره ليتصرف مقدّم الطلب…') : t('Add context for the requester (optional)…', 'أضف سياقاً لمقدّم الطلب (اختياري)…'))}">${esc(DEC.comment)}</textarea>
      ${DEC.err ? `<div class="error-text" id="ap-comment-err" role="alert">${ic('alert', 12)}<span>${DEC.err}</span></div>` : `<div class="hint">${needReason ? t('Visible to the requester and recorded in the history.', 'يراه مقدّم الطلب ويُسجَّل في السجل.') : t('Recorded in the history with your decision.', 'يُسجَّل في السجل مع قرارك.')}</div>`}</div>
    <div class="row between wrap ap-decide-act"><button class="btn ${submitCls}" data-submit ${dis ? 'disabled' : ''}>${ic(DEC.action === 'approve' ? 'check' : DEC.action === 'changes' ? 'edit' : 'x', 16)}${submitLbl}</button>
      ${e.ok ? `<button class="btn btn-sm btn-ghost" data-stale title="${t('Demo only', 'للعرض فقط')}">${ic('refresh', 13)}${t('Demo: simulate stale version (409)', 'عرض: محاكاة نسخة قديمة (409)')}</button>` : ''}</div>
    ${dis ? `<div class="hint ap-why">${{ self: t('Blocked: you are the requester (separation of duties).', 'محجوب: أنت مقدّم الطلب (فصل المهام).'), decided: t('Blocked: this request is already decided.', 'محجوب: تم البتّ في هذا الطلب.'), superseded: t('Blocked: this revision was superseded.', 'محجوب: هذه المراجعة استُبدلت.'), notAssignee: t('Blocked: you are not an eligible approver for this step.', 'محجوب: لست موافقاً مؤهلاً لهذه الخطوة.'), voted: t('Blocked: you already decided.', 'محجوب: سبق أن قررت.'), stale: t('Blocked until you reload the latest version.', 'محجوب حتى تحمّل أحدث نسخة.'), none: '' }[e.kind] || ''}</div>` : ''}
  </section>`;
}
function detailView(params) {
  const ap = D.approvals.find((a) => a.id === params.id);
  if (!ap) return UI.empty(t('Request not found', 'الطلب غير موجود'), t('It may have been withdrawn or you may not have access.', 'ربما سُحب الطلب أو لا تملك صلاحية.'), `<a class="btn btn-dark" href="#/approvals/inbox">${t('Back to inbox', 'العودة للوارد')}</a>`, 'search');
  const d = det(ap); const T = tpl(ap.template); const e = elig(ap); const latest = T.version;
  const crumbs = `<a href="#/approvals/inbox">${t('Approvals', 'الموافقات')}</a>${ic('chevRight', 12, 'class="flip"')}<span>${ap.id.toUpperCase()}</span>`;
  const meta = `<dl class="ap-meta">
    <div><dt>${t('Resource', 'المورد')}</dt><dd>${resLink(ap)}</dd></div>
    <div><dt>${t('Requester', 'مقدّم الطلب')}</dt><dd>${UI.avatar(ap.requester, 'sm')} ${esc(nm(ap.requester))}</dd></div>
    <div><dt>${t('Template (frozen)', 'القالب (مجمّد)')}</dt><dd>${esc(tplName(ap))} <span class="ap-frozen" title="${esc(t('This request keeps the template version it started with', 'يحتفظ هذا الطلب بنسخة القالب التي بدأ بها'))}">${ic('lock', 11)}v${n(tplV(ap))}</span>${tplV(ap) < latest ? `<div class="hint">${t(`Latest is v${n(latest)} — applies to new requests only`, `الأحدث v${n(latest)} — ينطبق على الطلبات الجديدة فقط`)}</div>` : ''}</dd></div>
    <div><dt>${t('Resource revision', 'مراجعة المورد')}</dt><dd><span class="badge b-blue">${ic('git', 11)}${t('rev ', 'م ')}${n(ap.rev)}</span> <span class="muted">· ${t('request v', 'الطلب v')}${n(ap.version)}</span></dd></div>
    <div><dt>${t('Submitted', 'التقديم')}</dt><dd>${dt(ap.created)}</dd></div>
    <div><dt>${t('Due', 'الموعد')}</dt><dd>${dueHtml(ap)}</dd></div>
    ${ap.amount ? `<div><dt>${t('Amount', 'المبلغ')}</dt><dd class="num"><b>${money(ap.amount)}</b></dd></div>` : ''}
  </dl>`;
  const head = `<div class="ap-dhead"><div>${`<div class="crumbs">${crumbs}</div>`}<div class="row wrap"><h1>${esc(tt(ap.title))}</h1></div><div class="row wrap gap-sm ap-dhead-b">${UI.status(ap.status)}${stageChip(ap)}${markers(ap, false)}</div></div><div class="row wrap"><a class="btn" href="#/approvals/inbox">${ic('chevLeft', 16, 'class="flip"')}${t('Back to inbox', 'العودة للوارد')}</a></div></div>`;
  return `${head}<section class="card ap-card ap-metacard">${meta}</section>
  <div class="ap-guards" id="ap-guards">${guardsHtml(ap, e)}</div>
  <div class="ap-detail">
    <div class="ap-col">
      <section class="card ap-card"><div class="card-head"><div><h2 class="h3">${t('Approval steps', 'خطوات الموافقة')}</h2><div class="sub">${t('Sequential by default · parallel and conditional steps are marked', 'متسلسلة افتراضياً · الخطوات المتوازية والمشروطة موسومة')}</div></div><span class="badge">${t(`${n(stepsDone(ap))} of ${n(d.steps.length)} done`, `${n(stepsDone(ap))} من ${n(d.steps.length)} مكتملة`)}</span></div><ol class="ap-steps">${d.steps.map((s) => stepHtml(ap, s)).join('')}</ol></section>
      ${diffHtml(ap)}
      ${historyHtml(ap)}
    </div>
    <div class="ap-col ap-side">
      ${decisionPanel(ap, e)}
      ${delegationCard(ap)}
      ${escalationCard(ap)}
      <section class="card ap-card inset"><div class="eyebrow">${t('Guards on this request', 'ضوابط هذا الطلب')}</div><ul class="ap-guardlist">
        <li>${ic('lock', 14)}<span>${t('Separation of duties: requesters cannot approve their own request', 'فصل المهام: لا يستطيع مقدّم الطلب الموافقة على طلبه')}</span></li>
        <li>${ic('git', 14)}<span>${t('Version check: a changed request returns 409 instead of a silent overwrite', 'فحص النسخة: الطلب المتغيّر يُرجع 409 بدل الكتابة الصامتة')}</span></li>
        <li>${ic('layers', 14)}<span>${t('Superseded revisions can no longer be decided', 'لا يمكن البتّ في المراجعات المستبدلة')}</span></li></ul></section>
    </div>
  </div>`;
}
function mountDetail(root, box, params, redraw) {
  const ap = () => D.approvals.find((a) => a.id === params.id);
  box.addEventListener('change', (e) => {
    if (e.target.matches('input[name="ap-act"]')) { DEC.action = e.target.value; DEC.err = ''; redraw(); const r = box.querySelector('#ap-comment'); r && r.focus(); }
  });
  box.addEventListener('input', (e) => { if (e.target.id === 'ap-comment') DEC.comment = e.target.value; });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-reload]')) { const a = ap(); delete STALE[a.id]; a.version += 1; P.toast(t(`Reloaded — now on version ${n(a.version)}`, `تم التحميل — النسخة الآن ${n(a.version)}`), { tone: 'green', icon: 'refresh' }); redraw(); return; }
    if (e.target.closest('[data-stale]')) { const a = ap(); STALE[a.id] = true; P.toast(t('409 Conflict: the request changed while you were reviewing', '409 تعارض: تغيّر الطلب أثناء مراجعتك'), { tone: 'red', icon: 'alert' }); redraw(); return; }
    if (e.target.closest('[data-submit]')) {
      const a = ap(); const c = (DEC.comment || '').trim();
      if (DEC.action !== 'approve' && !c) { DEC.err = DEC.action === 'changes' ? t('Add a reason so the requester knows what to change.', 'أضف سبباً ليعرف مقدّم الطلب ما يجب تغييره.') : t('A reason is required to reject a request.', 'السبب مطلوب لرفض الطلب.'); redraw(); const r = box.querySelector('#ap-comment'); r && r.focus(); return; }
      if (DEC.action !== 'approve' && c.length < 5) { DEC.err = t('Please write at least a short sentence (5+ characters).', 'يرجى كتابة جملة قصيرة على الأقل (5 أحرف فأكثر).'); redraw(); box.querySelector('#ap-comment').focus(); return; }
      const r = decide(a, { approve: 'approved', changes: 'changes', reject: 'rejected' }[DEC.action], c);
      if (!r.ok) { P.toast(r.code === 409 ? t('409: reload the latest version first', '409: حمّل أحدث نسخة أولاً') : t('You are not allowed to decide on this request', 'غير مسموح لك بالبتّ في هذا الطلب'), { tone: 'red', icon: 'alert' }); redraw(); return; }
      DEC.comment = ''; DEC.err = ''; DEC.action = 'approve'; approveToast(a, r); redraw();
    }
  });
}
reg('/approvals/requests/:id', { title: ['Approval request', 'طلب موافقة'], nav: 'approvals', subnav: 'approvals', view: detailView, mount: mountDetail });

/* =========================================================
   /approvals/mine
   ========================================================= */
function feedbackOf(ap) {
  if (!['Changes Requested', 'Rejected'].includes(ap.status)) return null;
  const h = [...hist(ap)].reverse().find((x) => x.action === ap.status && x.reason); return h || null;
}
function resubmit(ap, who) {
  ap.rev += 1; ap.status = 'Pending'; ap.step = 0; ap.version += 1; ap.created = P.now().toISOString(); delete SEED[ap.id]; delete DET[ap.id];
  const d = det(ap); d.steps.forEach((s) => { s.state = 'pending'; s.approvers = []; s.activation = null; s.activatedAt = null; });
  hist(ap).push({ at: P.now().toISOString(), who: who || me().id, action: 'Submitted', rev: ap.rev });
  activateFrom(ap, d, 0);
  if (ap.resource[0] === 'task') { const tk = D.task(ap.resource[1]); if (tk) tk.status = 'Pending Approval'; }
}
function mineView(params, q) {
  const f = q.status || 'all'; const m = me();
  let items = D.approvals.filter((a) => a.requester === m.id);
  const counts = (s) => (s === 'all' ? items.length : items.filter((a) => a.status === s).length);
  if (f !== 'all') items = items.filter((a) => a.status === f);
  const chips = [['all', t('All', 'الكل')], ['Pending', t('Pending', 'معلقة')], ['Changes Requested', t('Changes requested', 'مطلوب تعديلات')], ['Approved', t('Approved', 'موافق عليها')], ['Rejected', t('Rejected', 'مرفوضة')], ['Cancelled', t('Cancelled', 'ملغاة')]];
  const card = (ap) => {
    const fb = feedbackOf(ap); const st = activeStep(det(ap)); const done = stepsDone(ap); const tot = totalSteps(ap);
    return `<article class="card ap-card ap-mine" data-id="${ap.id}">
      <div class="row between wrap"><div><div class="row wrap gap-sm">${resChip(ap)}<span class="muted">${esc(tplName(ap))} <span class="ap-frozen">${ic('lock', 11)}v${n(tplV(ap))}</span></span></div><h2 class="h3 ap-mine-t"><a href="#/approvals/requests/${ap.id}">${esc(tt(ap.title))}</a></h2></div>${UI.status(ap.status)}</div>
      ${dotsHtml(ap)}
      <div class="row between wrap ap-mine-prog"><div class="ap-mine-bar">${UI.progress(done / tot)}<span class="muted num">${t(`${n(done)} of ${n(tot)} steps`, `${n(done)} من ${n(tot)} خطوات`)}</span></div>${st ? `<span class="muted">${t('Waiting on ', 'بانتظار ')}<b>${st.approvers.filter((a) => !a.decision).map((a) => esc(nm(a.user))).join('، ')}</b></span>` : ''}${dueHtml(ap)}</div>
      ${fb ? `<div class="ap-fb ${ap.status === 'Rejected' ? 'neg' : 'warn'}">${ic(ap.status === 'Rejected' ? 'x' : 'message', 16)}<div><b>${t('Feedback from ', 'ملاحظات من ')}${esc(nm(fb.who))}</b> <span class="muted">· ${dt(fb.at)}</span><q>${esc(tt(fb.reason))}</q></div></div>` : ''}
      <div class="row wrap ap-mine-act"><a class="btn btn-sm" href="#/approvals/requests/${ap.id}">${t('View details', 'عرض التفاصيل')}</a>
        ${ap.status === 'Pending' ? `<button class="btn btn-sm btn-ghost ap-danger" data-cancel="${ap.id}">${ic('x', 14)}${t('Cancel request', 'إلغاء الطلب')}</button>` : ''}
        ${ap.status === 'Changes Requested' ? `<button class="btn btn-sm btn-dark" data-resubmit="${ap.id}">${ic('send', 14)}${t('Revise & resubmit', 'تعديل وإعادة التقديم')}</button>` : ''}</div>
    </article>`;
  };
  const body = items.length ? `<div class="ap-mine-list">${items.map(card).join('')}</div>` : UI.empty(t('No requests here', 'لا طلبات هنا'), f === 'all' ? t('Requests you submit — from a task, a purchase or a post — will show up here with live progress.', 'الطلبات التي تقدّمها — من مهمة أو شراء أو منشور — ستظهر هنا مع تقدّمها المباشر.') : t('Nothing with this status.', 'لا شيء بهذه الحالة.'), '', 'send');
  return `${UI.pageHead(t('My requests', 'طلباتي'), t('Everything you submitted for approval, with progress and feedback', 'كل ما قدّمته للموافقة، مع التقدّم والملاحظات'), UI.stateSwitcher('ap-mine-box'))}
    <div class="row wrap ap-chips" role="group" aria-label="${t('Filter by status', 'تصفية حسب الحالة')}">${chips.map(([v, l]) => `<button class="chip" data-st="${v}" aria-pressed="${f === v}">${l} <span class="ap-chip-n">${n(counts(v))}</span></button>`).join('')}</div>
    <div id="ap-mine-box" class="mt">${body}</div>`;
}
function mountMine(root, box, params, redraw) {
  box.addEventListener('click', (e) => {
    const st = e.target.closest('[data-st]'); if (st) { P.setQuery({ status: st.dataset.st === 'all' ? '' : st.dataset.st }); redraw(); return; }
    const c = e.target.closest('[data-cancel]');
    if (c) {
      const ap = D.approvals.find((a) => a.id === c.dataset.cancel);
      P.confirm({ title: t('Cancel this request?', 'إلغاء هذا الطلب؟'), text: t(`“${tt(ap.title)}” will stop immediately. Approvers who already decided keep their decisions in the history. You can submit a new request later.`, `سيتوقف «${tt(ap.title)}» فوراً. يحتفظ من قرروا سابقاً بقراراتهم في السجل. يمكنك تقديم طلب جديد لاحقاً.`), confirm: t('Cancel request', 'إلغاء الطلب'), danger: true,
        onConfirm: () => { ap.status = 'Cancelled'; ap.version += 1; const s = activeStep(det(ap)); if (s) s.state = 'cancelled'; hist(ap).push({ at: P.now().toISOString(), who: me().id, action: 'Cancelled', rev: ap.rev }); P.toast(t('Request cancelled', 'تم إلغاء الطلب'), { icon: 'x' }); redraw(); } });
      return;
    }
    const r = e.target.closest('[data-resubmit]');
    if (r) { const ap = D.approvals.find((a) => a.id === r.dataset.resubmit); resubmit(ap); P.toast(t(`Revision ${n(ap.rev)} submitted — approvals restart from step 1`, `قُدّمت المراجعة ${n(ap.rev)} — تبدأ الموافقة من الخطوة 1`), { tone: 'green', icon: 'send' }); redraw(); }
  });
}
reg('/approvals/mine', { title: ['My requests', 'طلباتي'], nav: 'approvals', subnav: 'approvals', view: mineView, mount: mountMine });

/* =========================================================
   /approvals/templates + builder
   ========================================================= */
const DRAFTS = {};
const ED = { id: null, open: new Set(), showErrors: false, dirty: false, focus: '' };
const pendingByVersion = (tid) => { const m = {}; D.approvals.filter((a) => a.template === tid && a.status === 'Pending').forEach((a) => { const v = tplV(a); m[v] = (m[v] || 0) + 1; }); return m; };
const flow = (steps) => `<ol class="ap-flow">${steps.map((s, i) => `<li><span class="ap-flow-n">${n(i + 1)}</span><span>${esc(tt(s.name) || '…')}</span>${s.type !== 'single' ? `<em>${esc(s.type === 'conditional' ? t('if ', 'إذا ') + ruleText(s.rule) : s.type === 'all' ? t('all', 'الجميع') : s.type === 'any' ? t('any', 'أيٌّ') : t('quorum ', 'نصاب ') + n(s.quorum))}</em>` : ''}</li>`).join('')}</ol>`;

function tplListView() {
  const rows = APT.map((x) => {
    const pv = pendingByVersion(x.id); const total = Object.values(pv).reduce((a, b) => a + b, 0);
    return `<tr>
      <td><a class="ap-tname" href="#/approvals/templates/${x.id}"><span class="ap-tico">${ic((RES[x.resource] || [0, 'file'])[1], 16)}</span><span><b>${esc(tt(x.name))}</b><span class="muted">${resLabel(x.resource)}</span></span></a></td>
      <td>${UI.badge('v' + n(x.version), x.active ? 'green' : 'gray', true)}</td>
      <td class="ap-td-flow">${flow(x.steps)}</td>
      <td>${total ? `<span class="num">${n(total)}</span> <span class="muted">${Object.entries(pv).map(([v, c]) => t(`${n(c)} on v${n(v)}`, `${n(c)} على v${n(v)}`)).join(' · ')}</span>` : `<span class="muted">—</span>`}</td>
      <td class="muted">${dd(x.publishedAt)}</td>
      <td><div class="row ap-td-act"><a class="btn btn-sm" href="#/approvals/templates/${x.id}">${ic('edit', 14)}${t('Edit', 'تعديل')}</a><button class="btn btn-sm btn-ghost" data-versions="${x.id}">${ic('history', 14)}${t('Versions', 'النسخ')}</button></div></td></tr>`;
  }).join('');
  return `${UI.pageHead(t('Approval templates', 'قوالب الموافقة'), t('Define who approves what. Publishing creates a new version — requests already in flight keep the version they started with.', 'حدّد من يوافق على ماذا. النشر ينشئ نسخة جديدة — الطلبات الجارية تحتفظ بالنسخة التي بدأت بها.'), `${UI.stateSwitcher('ap-tpl-box')}<a class="btn btn-dark" href="#/approvals/templates/new">${ic('plus', 16)}${t('New template', 'قالب جديد')}</a>`)}
  <div id="ap-tpl-box" class="card ap-card"><div class="table-wrap"><table class="table ap-table"><thead><tr><th>${t('Template', 'القالب')}</th><th>${t('Active version', 'النسخة النشطة')}</th><th>${t('Steps', 'الخطوات')}</th><th>${t('Requests in flight', 'طلبات جارية')}</th><th>${t('Last published', 'آخر نشر')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
function mountTplList(root, box) {
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-versions]'); if (!b) return;
    const x = tpl(b.dataset.versions); const pv = pendingByVersion(x.id);
    P.drawer({ title: t(`Versions — ${tt(x.name)}`, `النسخ — ${tt(x.name)}`), body: versionList(x, pv), foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button><a class="btn btn-dark" href="#/approvals/templates/${x.id}" data-close>${t('Edit template', 'تعديل القالب')}</a>` });
  });
}
function versionList(x, pv) {
  return `<ol class="ap-vers">${x.versions.map((v, i) => `<li class="${i === 0 ? 'cur' : ''}"><span class="ap-ver-n">v${n(v.v)}</span><div><div class="row wrap gap-sm"><b>${esc(tt(v.note))}</b>${i === 0 ? UI.badge(t('Active', 'نشطة'), 'green', true) : ''}</div><div class="muted">${dt(v.at)} · ${esc(nm(v.by))} · ${t(`${n(v.steps)} steps`, `${n(v.steps)} خطوات`)}</div>${pv[v.v] ? `<div class="ap-ver-req">${ic('lock', 12)}${t(`${n(pv[v.v])} active request(s) frozen on this version`, `${n(pv[v.v])} طلب نشط مجمّد على هذه النسخة`)}</div>` : ''}</div></li>`).join('')}</ol>`;
}
reg('/approvals/templates', { title: ['Approval templates', 'قوالب الموافقة'], nav: 'approvals', subnav: 'approvals', roles: ['owner', 'executive', 'manager'], view: tplListView, mount: mountTplList });

/* ---------- editor ---------- */
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); const tgt = ks.reduce((a, k) => a[k], o); tgt[last] = v; };
function getDraft(id) {
  if (DRAFTS[id]) return DRAFTS[id];
  if (id === 'new') return (DRAFTS[id] = { id: 'new', name: ['', ''], resource: 'task', version: 0, sod: true, exceptionOwner: 'u9', steps: [mkStep('s1', L('', ''), 'single', { kind: 'role', role: 'manager', scope: 'org' })] });
  const x = tpl(id); if (!x) return null;
  return (DRAFTS[id] = { id, name: clone(x.name), resource: x.resource, version: x.version, sod: x.sod, exceptionOwner: x.exceptionOwner, steps: clone(x.steps) });
}
function validate(d) {
  const er = {};
  if (!d.name[0].trim()) er.name = t('Template name (English) is required.', 'اسم القالب (بالإنجليزية) مطلوب.');
  if (!d.name[1].trim()) er.nameAr = t('Template name (Arabic) is required.', 'اسم القالب (بالعربية) مطلوب.');
  if (!d.steps.length) er.steps = t('Add at least one step.', 'أضف خطوة واحدة على الأقل.');
  if (!d.exceptionOwner) er.exceptionOwner = t('Choose who handles blocked or stuck requests.', 'اختر من يعالج الطلبات المحجوبة أو العالقة.');
  d.steps.forEach((s, i) => {
    if (!s.name[0].trim() || !s.name[1].trim()) er[`s.${i}.name`] = t('Name the step in both languages.', 'سمِّ الخطوة باللغتين.');
    if (s.type === 'quorum' && !(Number(s.quorum) >= 2)) er[`s.${i}.quorum`] = t('Quorum must be at least 2.', 'يجب ألا يقل النصاب عن 2.');
    if (s.type === 'conditional') { if (s.rule == null || s.rule.value === '' || s.rule.value == null || (typeof s.rule.value === 'number' && isNaN(s.rule.value))) er[`s.${i}.rule`] = t('Complete the rule: field, operator and value.', 'أكمل القاعدة: الحقل والمعامل والقيمة.'); }
    if (s.resolve.kind === 'person' && !s.resolve.value) er[`s.${i}.resolve`] = t('Choose a person.', 'اختر شخصاً.');
    if (!(Number(s.deadline) > 0)) er[`s.${i}.deadline`] = t('Set a deadline greater than zero.', 'حدّد موعداً أكبر من صفر.');
    else if (Number(s.reminder) >= Number(s.deadline)) er[`s.${i}.reminder`] = t('Reminder must come before the deadline.', 'يجب أن يسبق التذكير الموعد النهائي.');
  });
  return er;
}
const optsOf = (arr) => stOpts(arr);
function ruleHtml(s, i, er) {
  const r = s.rule || (s.rule = { field: 'amount', op: 'gt', value: 50000 }); const f = fieldDef(r.field); const kind = f[3];
  const ops = kind === 'number' ? OPS : OPS.filter((o) => ['eq', 'neq'].includes(o[0]));
  let val;
  if (kind === 'number') val = `<input class="input" type="number" min="0" inputmode="decimal" data-bind="steps.${i}.rule.value" data-num value="${esc(r.value)}" aria-label="${t('Value', 'القيمة')}" ${er ? 'aria-invalid="true"' : ''}>`;
  else if (kind === 'bool') val = `<div class="x-select" data-bind="steps.${i}.rule.value" data-bool data-value="${r.value === true || r.value === 'true' ? 'true' : 'false'}" data-options='${optsOf([['true', 'Yes', 'نعم'], ['false', 'No', 'لا']])}' aria-label="${t('Value', 'القيمة')}"></div>`;
  else val = `<div class="x-select" data-bind="steps.${i}.rule.value" data-value="${esc(r.value)}" data-options='${optsOf(f[4])}' aria-label="${t('Value', 'القيمة')}"></div>`;
  return `<div class="ap-rule" role="group" aria-label="${t('Activation rule', 'قاعدة التفعيل')}">
    <div class="ap-rule-row"><div class="x-select" data-bind="steps.${i}.rule.field" data-value="${r.field}" data-options='${optsOf(FIELDS.map((x) => [x[0], x[1], x[2]]))}' aria-label="${t('Field', 'الحقل')}"></div>
    <div class="x-select" data-bind="steps.${i}.rule.op" data-value="${r.op}" data-options='${optsOf(ops.map((o) => [o[0], o[1], o[1]]))}' aria-label="${t('Operator', 'المعامل')}"></div>${val}</div>
    <div class="ap-rule-prev">${ic('bolt', 13)}<span>${t('Activates when ', 'تُفعَّل عندما ')}<b>${esc(ruleText(r))}</b>${t('. Otherwise the step is skipped and the skip is recorded.', '. وإلا تُتخطّى الخطوة ويُسجَّل التخطي.')}</span></div>${errLine(er)}</div>`;
}
function resolveHtml(s, i, er) {
  const r = s.resolve; const k = r.kind;
  const seg = `<div class="seg" role="group" aria-label="${t('Resolution type', 'نوع التحديد')}">${[['person', t('Person', 'شخص')], ['role', t('Scoped role', 'دور بنطاق')], ['line', t('Reporting line', 'خط الإبلاغ')]].map(([v, l]) => `<button type="button" data-rk="${v}" data-i="${i}" aria-pressed="${k === v}">${l}</button>`).join('')}</div>`;
  let ctl = '';
  if (k === 'person') ctl = `<div class="x-combobox" data-bind="steps.${i}.resolve.value" data-source="users" data-value="${esc(r.value || '')}" data-placeholder='${optsOf(['Choose a person', 'اختر شخصاً'])}'></div>`;
  else if (k === 'role') ctl = `<div class="form-grid"><div class="field"><span class="label">${t('Role', 'الدور')}</span><div class="x-select" data-bind="steps.${i}.resolve.role" data-value="${r.role}" data-options='${optsOf(Object.keys(ROLE_LABEL).map((x) => [x, ROLE_LABEL[x][0], ROLE_LABEL[x][1]]))}'></div></div><div class="field"><span class="label">${t('Scope', 'النطاق')}</span><div class="x-select" data-bind="steps.${i}.resolve.scope" data-value="${r.scope}" data-options='${optsOf(SCOPES)}'></div></div></div>`;
  else ctl = `<div class="x-select" data-bind="steps.${i}.resolve.levels" data-value="${r.levels}" data-options='${optsOf(LINES)}'></div>`;
  const who = resolveUsers(s, { requester: 'u2' }).map((u) => nm(u)).join('، ');
  return `<div class="field ap-res-f"><span class="label">${t('Eligible approvers', 'الموافقون المؤهلون')}</span>${seg}${ctl}${errLine(er)}<div class="hint">${t('Resolved when the step activates — not when you save. Example today: ', 'يُحدَّد عند تفعيل الخطوة — لا عند الحفظ. مثال اليوم: ')}${esc(who || '—')}</div></div>`;
}
function stepEdHtml(d, i, er) {
  const s = d.steps[i]; const open = ED.open.has(s.id);
  const hasErr = Object.keys(er).some((k) => k.startsWith(`s.${i}.`));
  return `<li class="ap-sed ${open ? 'open' : ''} ${hasErr && ED.showErrors ? 'bad' : ''}" id="ap-sed-${i}" data-i="${i}">
    <div class="ap-sed-head">
      <button type="button" class="ap-handle" data-handle="${i}" aria-label="${esc(t(`Reorder step ${i + 1}: ${tt(s.name) || 'untitled'}. Use arrow up and down keys to move.`, `إعادة ترتيب الخطوة ${n(i + 1)}: ${tt(s.name) || 'بلا عنوان'}. استخدم مفتاحي السهم لأعلى ولأسفل.`))}">${ic('drag', 16)}</button>
      <span class="ap-sed-n">${n(i + 1)}</span>
      <button type="button" class="ap-sed-title" data-toggle-step="${i}" aria-expanded="${open}" aria-controls="ap-sed-body-${i}"><b>${esc(tt(s.name) || t('Untitled step', 'خطوة بلا عنوان'))}</b><span class="tag">${esc(typeLabel(s))}</span><span class="muted ap-sed-sum">${esc(resolveLabel(s.resolve))}</span></button>
      <div class="row gap-sm ap-sed-act">
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-move="up" data-i="${i}" aria-label="${t('Move step up', 'نقل الخطوة لأعلى')}" ${i === 0 ? 'disabled' : ''}>${ic('chevUp', 16)}</button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-move="down" data-i="${i}" aria-label="${t('Move step down', 'نقل الخطوة لأسفل')}" ${i === d.steps.length - 1 ? 'disabled' : ''}>${ic('chevDown', 16)}</button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm ap-danger" data-del="${i}" aria-label="${t('Remove step', 'حذف الخطوة')}" ${d.steps.length === 1 ? 'disabled' : ''}>${ic('trash', 15)}</button>
      </div>
    </div>
    <div class="ap-sed-body" id="ap-sed-body-${i}" ${open ? '' : 'hidden'}>
      <div class="form-grid">
        <div class="field"><label class="label" for="ap-sn-${i}">${t('Step name (English)', 'اسم الخطوة (إنجليزي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="ap-sn-${i}" data-bind="steps.${i}.name.0" value="${esc(s.name[0])}" ${er[`s.${i}.name`] && !s.name[0].trim() ? 'aria-invalid="true"' : ''}></div>
        <div class="field"><label class="label" for="ap-sna-${i}">${t('Step name (Arabic)', 'اسم الخطوة (عربي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="ap-sna-${i}" dir="rtl" data-bind="steps.${i}.name.1" value="${esc(s.name[1])}" ${er[`s.${i}.name`] && !s.name[1].trim() ? 'aria-invalid="true"' : ''}></div>
      </div>
      ${errLine(er[`s.${i}.name`])}
      <div class="form-grid ap-sed-type"><div class="field"><span class="label">${t('Step type', 'نوع الخطوة')}</span><div class="x-select" data-bind="steps.${i}.type" data-value="${s.type}" data-options='${optsOf(TYPES)}'></div></div>
        ${s.type === 'quorum' ? `<div class="field"><span class="label">${t('Approvals needed (N)', 'عدد الموافقات المطلوب (N)')}</span><div class="x-number" data-bind="steps.${i}.quorum" data-value="${s.quorum}" data-min="2" data-step="1"></div>${errLine(er[`s.${i}.quorum`])}</div>` : '<div></div>'}</div>
      ${s.type === 'conditional' ? ruleHtml(s, i, er[`s.${i}.rule`]) : ''}
      ${s.type !== 'single' && s.type !== 'conditional' ? `<div class="hint ap-tip">${ic('info', 12)}${s.type === 'all' ? t('Every resolved approver must approve before the step completes.', 'يجب أن يوافق كل موافق محدَّد قبل اكتمال الخطوة.') : s.type === 'any' ? t('The first approval completes the step; the others are marked “not required”.', 'أول موافقة تُكمل الخطوة؛ ويُعلَّم الباقون «غير مطلوب».') : t('The step completes once N approvers approve; it fails if N becomes unreachable.', 'تكتمل الخطوة عند موافقة N موافقين؛ وتفشل إذا تعذّر بلوغ N.')}</div>` : ''}
      ${resolveHtml(s, i, er[`s.${i}.resolve`])}
      <div class="form-grid ap-sed-time">
        <div class="field"><span class="label">${t('Deadline', 'الموعد النهائي')}</span><div class="x-duration" data-bind="steps.${i}.deadline" data-value="${s.deadline}"></div>${errLine(er[`s.${i}.deadline`])}</div>
        <div class="field"><span class="label">${t('Reminder before deadline', 'تذكير قبل الموعد')}</span><div class="x-duration" data-bind="steps.${i}.reminder" data-value="${s.reminder}"></div>${errLine(er[`s.${i}.reminder`])}</div>
        <div class="field"><span class="label">${t('Escalate to (when overdue)', 'التصعيد إلى (عند التأخر)')}</span><div class="x-select" data-bind="steps.${i}.escalate" data-value="${s.escalate}" data-options='${optsOf(ESC_TO)}'></div></div>
      </div>
    </div></li>`;
}
function stepsEdHtml(d) { const er = validate(d); return d.steps.map((_, i) => stepEdHtml(d, i, ED.showErrors ? er : {})).join(''); }
function editorView(params) {
  const id = params.id; const d = getDraft(id);
  if (!d) return UI.empty(t('Template not found', 'القالب غير موجود'), '', `<a class="btn btn-dark" href="#/approvals/templates">${t('Back to templates', 'العودة للقوالب')}</a>`, 'search');
  if (ED.id !== id) { ED.id = id; ED.open = new Set([d.steps[0] && d.steps[0].id]); ED.showErrors = false; ED.dirty = false; }
  const x = id === 'new' ? null : tpl(id); const er = ED.showErrors ? validate(d) : {};
  const pv = x ? pendingByVersion(x.id) : {}; const inflight = Object.values(pv).reduce((a, b) => a + b, 0);
  const nextV = (d.version || 0) + 1;
  const head = UI.pageHead(id === 'new' ? t('New approval template', 'قالب موافقة جديد') : t(`Edit — ${esc(tt(d.name)) || ''}`, `تعديل — ${esc(tt(d.name)) || ''}`),
    id === 'new' ? t('Build the steps, then publish version 1.', 'ابنِ الخطوات ثم انشر النسخة 1.') : t(`Active version v${n(x.version)} · you are editing a draft of v${n(nextV)}`, `النسخة النشطة v${n(x.version)} · أنت تحرر مسودة v${n(nextV)}`),
    `<a class="btn" href="#/approvals/templates">${ic('chevLeft', 16, 'class="flip"')}${t('Templates', 'القوالب')}</a><button class="btn" data-savedraft>${ic('file', 16)}${t('Save draft', 'حفظ المسودة')}</button><button class="btn btn-dark" data-publish>${ic('upload', 16)}${t('Publish new version', 'نشر نسخة جديدة')}</button>`,
    `<a href="#/approvals/templates">${t('Templates', 'القوالب')}</a>${ic('chevRight', 12, 'class="flip"')}<span>${id === 'new' ? t('New', 'جديد') : esc(tt(x.name))}</span>`);
  const errs = Object.keys(validate(d)).length;
  return `${head}
  ${ED.showErrors && errs ? `<div class="banner danger ap-errsum" role="alert" tabindex="-1" id="ap-errsum">${ic('alert', 18)}<div><b>${t(`${n(errs)} thing(s) to fix before publishing`, `${n(errs)} أمر يجب إصلاحه قبل النشر`)}</b><div>${t('Fields marked in red below need attention.', 'الحقول المعلّمة بالأحمر أدناه تحتاج انتباهاً.')}</div></div></div>` : ''}
  <div class="ap-ed">
    <div class="ap-ed-main">
      <section class="card ap-card"><div class="card-head"><div><h2 class="h3">${t('Basics', 'الأساسيات')}</h2><div class="sub">${t('Which resource this template governs', 'المورد الذي يحكمه هذا القالب')}</div></div><span class="badge ${ED.dirty ? 'b-amber' : ''}" id="ap-dirty">${ED.dirty ? t('Unsaved changes', 'تغييرات غير محفوظة') : t('Draft', 'مسودة')}</span></div>
        <div class="form-grid">
          <div class="field"><label class="label" for="ap-name">${t('Name (English)', 'الاسم (إنجليزي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="ap-name" data-bind="name.0" value="${esc(d.name[0])}" ${er.name ? 'aria-invalid="true"' : ''}>${errLine(er.name)}</div>
          <div class="field"><label class="label" for="ap-name-ar">${t('Name (Arabic)', 'الاسم (عربي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="ap-name-ar" dir="rtl" data-bind="name.1" value="${esc(d.name[1])}" ${er.nameAr ? 'aria-invalid="true"' : ''}>${errLine(er.nameAr)}</div>
          <div class="field"><span class="label">${t('Resource type', 'نوع المورد')}</span><div class="x-select" data-bind="resource" data-value="${d.resource}" data-options='${optsOf(Object.keys(RES).map((k) => [k, RES[k][0][0], RES[k][0][1]]))}'></div></div>
        </div></section>
      <section class="card ap-card"><div class="card-head"><div><h2 class="h3">${t('Steps', 'الخطوات')}</h2><div class="sub">${t('Run top to bottom. Reorder with the handle (arrow keys) or the up/down buttons.', 'تعمل من الأعلى للأسفل. أعد الترتيب بالمقبض (مفاتيح الأسهم) أو أزرار الأعلى/الأسفل.')}</div></div><button class="btn btn-sm" data-addstep>${ic('plus', 14)}${t('Add step', 'إضافة خطوة')}</button></div>
        ${errLine(er.steps)}<ol class="ap-steps-ed" id="ap-steps-ed">${stepsEdHtml(d)}</ol><div class="sr-only" id="ap-live" role="status" aria-live="polite"></div></section>
    </div>
    <div class="ap-ed-side">
      <section class="card ap-card"><div class="card-head"><h2 class="h3">${t('Safeguards', 'الضوابط')}</h2>${ic('shield', 18)}</div>
        <label class="x-switch"><input type="checkbox" data-bind="sod" ${d.sod ? 'checked' : ''}> <span>${t('Separation of duties', 'فصل المهام')}</span></label>
        <div class="hint ap-sodhint">${t('Requesters can never approve their own request. If they are the only resolved approver, the step is re-routed to the exception owner.', 'لا يستطيع مقدّم الطلب الموافقة على طلبه. إن كان الموافق الوحيد المحدَّد، تُحوَّل الخطوة لمسؤول الاستثناءات.')}</div>
        <div class="divider"></div>
        <div class="field"><span class="label">${t('Exception owner', 'مسؤول الاستثناءات')} <span class="req" aria-hidden="true">*</span></span><div class="x-combobox" data-bind="exceptionOwner" data-source="users" data-value="${esc(d.exceptionOwner)}"></div>${errLine(er.exceptionOwner)}<div class="hint">${t('Handles blocked, stuck or escalated requests.', 'يعالج الطلبات المحجوبة أو العالقة أو المُصعَّدة.')}</div></div></section>
      <section class="card ap-card"><div class="card-head"><h2 class="h3">${t('Flow preview', 'معاينة المسار')}</h2></div><div id="ap-flow">${flow(d.steps)}</div></section>
      <section class="card ap-card ap-publish"><div class="card-head"><h2 class="h3">${t('Publishing', 'النشر')}</h2>${ic('upload', 18)}</div>
        <div class="banner info ap-pubnote">${ic('lock', 16)}<div>${id === 'new' ? t('Publishing creates version 1. New requests of this type will use it.', 'النشر ينشئ النسخة 1. ستستخدمها الطلبات الجديدة من هذا النوع.') : t(`Publishing creates v${n(nextV)}. ${n(inflight)} request(s) already in flight stay on the version they started with — nothing changes for them. Only new requests use v${n(nextV)}.`, `النشر ينشئ v${n(nextV)}. ${n(inflight)} طلب(ات) جارية تبقى على النسخة التي بدأت بها — لا يتغير شيء لها. الطلبات الجديدة فقط تستخدم v${n(nextV)}.`)}</div></div>
        ${x ? `<ul class="ap-pv-list">${Object.entries(pv).map(([v, c]) => `<li>${UI.badge('v' + n(v), 'gray')}<span>${t(`${n(c)} active request(s)`, `${n(c)} طلب(ات) نشطة`)}</span></li>`).join('')}</ul>` : ''}
        <button class="btn btn-dark" style="width:100%" data-publish>${ic('upload', 16)}${t('Publish new version', 'نشر نسخة جديدة')}</button>
        ${id !== 'new' ? `<button class="btn btn-ghost btn-sm ap-danger" style="width:100%;margin-top:6px" data-discard>${ic('refresh', 14)}${t('Discard draft', 'تجاهل المسودة')}</button>` : ''}</section>
      ${x ? `<section class="card ap-card"><div class="card-head"><h2 class="h3">${t('Version history', 'سجل النسخ')}</h2></div>${versionList(x, pv)}</section>` : ''}
    </div>
  </div>`;
}
function mountEditor(root, box, params, redraw) {
  const id = params.id; const d = () => getDraft(id);
  const markDirty = () => { ED.dirty = true; const b = box.querySelector('#ap-dirty'); if (b) { b.className = 'badge b-amber'; b.textContent = t('Unsaved changes', 'تغييرات غير محفوظة'); } };
  const flowRefresh = () => { const f = box.querySelector('#ap-flow'); if (f) f.innerHTML = flow(d().steps); };
  const stepsRedraw = (focusSel) => { const ol = box.querySelector('#ap-steps-ed'); ol.innerHTML = stepsEdHtml(d()); P.enhance(ol); flowRefresh(); if (focusSel) { const el = box.querySelector(focusSel); el && el.focus(); } };
  const live = (msg) => { const l = box.querySelector('#ap-live'); if (l) l.textContent = msg; };
  const apply = (path, v) => {
    const dr = d(); setPath(dr, path, v); markDirty();
    const m = path.match(/^steps\.(\d+)\.(.+)$/);
    if (m) {
      const s = dr.steps[+m[1]], k = m[2];
      if (k === 'type') { if (v === 'conditional' && !s.rule) s.rule = { field: 'amount', op: 'gt', value: 50000 }; stepsRedraw(`#ap-sed-${m[1]} [data-bind="steps.${m[1]}.type"]`); return; }
      if (k === 'rule.field') { const f = fieldDef(v); s.rule.op = f[3] === 'number' ? 'gt' : 'eq'; s.rule.value = f[3] === 'number' ? 0 : f[3] === 'bool' ? true : f[4][0][0]; stepsRedraw(`#ap-sed-${m[1]} [data-bind="steps.${m[1]}.rule.field"]`); return; }
      if (k === 'rule.op' || k === 'rule.value' || k === 'quorum') { const pv = box.querySelector(`#ap-sed-${m[1]} .ap-rule-prev b`); if (pv && s.rule) pv.textContent = ruleText(s.rule); }
      if (k.startsWith('name.') || k === 'rule.value' || k === 'rule.op' || k === 'quorum' || k === 'resolve.value' || k === 'resolve.role' || k === 'resolve.scope' || k === 'resolve.levels') {
        const hd = box.querySelector(`#ap-sed-${m[1]} .ap-sed-title`);
        if (hd) hd.innerHTML = `<b>${esc(tt(s.name) || t('Untitled step', 'خطوة بلا عنوان'))}</b><span class="tag">${esc(typeLabel(s))}</span><span class="muted ap-sed-sum">${esc(resolveLabel(s.resolve))}</span>`;
        flowRefresh();
      }
    }
  };
  box.addEventListener('input', (e) => {
    const el = e.target; if (!el.matches || !el.matches('input[data-bind]')) return;
    if (el.type === 'checkbox') return;
    apply(el.dataset.bind, el.hasAttribute('data-num') ? (el.value === '' ? '' : Number(el.value)) : el.value);
  });
  box.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches && el.matches('input[type=checkbox][data-bind]')) { apply(el.dataset.bind, el.checked); return; }
    if (!(e instanceof CustomEvent)) return;
    const c = el.closest('[data-bind]'); if (!c) return;
    let v = ctlVal(e);
    if (c.hasAttribute('data-bool')) v = v === true || v === 'true';
    else if (c.matches('.x-duration,.x-number')) v = Number(v);
    apply(c.dataset.bind, v);
  });
  const move = (i, to) => {
    const dr = d(); if (to < 0 || to >= dr.steps.length || to === i) return;
    const [s] = dr.steps.splice(i, 1); dr.steps.splice(to, 0, s); markDirty();
    stepsRedraw(`#ap-sed-${to} .ap-handle`);
    live(t(`Moved “${tt(s.name)}” to position ${n(to + 1)} of ${n(dr.steps.length)}`, `نُقلت «${tt(s.name)}» إلى الموضع ${n(to + 1)} من ${n(dr.steps.length)}`));
  };
  box.addEventListener('keydown', (e) => {
    const h = e.target.closest('[data-handle]'); if (!h) return; const i = +h.dataset.handle;
    if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); } else if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); } else if (e.key === 'Home') { e.preventDefault(); move(i, 0); } else if (e.key === 'End') { e.preventDefault(); move(i, d().steps.length - 1); }
  });
  /* pointer drag & drop (mouse); keyboard alternative above */
  let dragI = null;
  box.addEventListener('pointerdown', (e) => { const h = e.target.closest('[data-handle]'); if (h) h.closest('.ap-sed').draggable = true; });
  box.addEventListener('dragstart', (e) => { const li = e.target.closest && e.target.closest('.ap-sed'); if (!li) return; dragI = +li.dataset.i; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(dragI)); } catch (x) { /* noop */ } li.classList.add('dragging'); });
  box.addEventListener('dragover', (e) => { if (dragI == null) return; const li = e.target.closest('.ap-sed'); if (li) { e.preventDefault(); P.$$('.ap-sed.over', box).forEach((x) => x.classList.remove('over')); li.classList.add('over'); } });
  box.addEventListener('drop', (e) => { if (dragI == null) return; const li = e.target.closest('.ap-sed'); if (li) { e.preventDefault(); const to = +li.dataset.i; const from = dragI; dragI = null; move(from, to); } });
  box.addEventListener('dragend', () => { dragI = null; P.$$('.ap-sed', box).forEach((x) => { x.draggable = false; x.classList.remove('dragging', 'over'); }); });
  const publish = () => {
    const dr = d(); const er = validate(dr);
    if (Object.keys(er).length) { ED.showErrors = true; dr.steps.forEach((s, i) => { if (Object.keys(er).some((k) => k.startsWith(`s.${i}.`))) ED.open.add(s.id); }); redraw(); P.toast(t('Fix the highlighted fields before publishing', 'أصلح الحقول المعلّمة قبل النشر'), { tone: 'red', icon: 'alert' }); const es = box.querySelector('#ap-errsum'); es && es.focus(); return; }
    const x = id === 'new' ? null : tpl(id); const nextV = (dr.version || 0) + 1; const pv = x ? pendingByVersion(x.id) : {}; const inflight = Object.values(pv).reduce((a, b) => a + b, 0);
    const form = { note: '' };
    const m = P.modal({ title: t(`Publish ${esc(tt(dr.name))} v${n(nextV)}?`, `نشر ${esc(tt(dr.name))} v${n(nextV)}؟`), size: '560px',
      body: `<div class="banner info">${ic('lock', 16)}<div>${x ? t(`<b>${n(inflight)} request(s) in flight keep their current version</b> (${Object.entries(pv).map(([v, c]) => `v${n(v)}: ${n(c)}`).join(', ') || '—'}). Their steps, approvers and deadlines are frozen. Only requests submitted after publishing use v${n(nextV)}.`, `<b>${n(inflight)} طلب(ات) جارية تحتفظ بنسختها الحالية</b> (${Object.entries(pv).map(([v, c]) => `v${n(v)}: ${n(c)}`).join('، ') || '—'}). خطواتها وموافقوها ومواعيدها مجمّدة. الطلبات المقدَّمة بعد النشر فقط تستخدم v${n(nextV)}.`) : t('This is the first version. New requests of this type will start on it.', 'هذه النسخة الأولى. ستبدأ بها الطلبات الجديدة من هذا النوع.')}</div></div>
        <div class="ap-pubsum">${flow(dr.steps)}</div>
        <div class="field" style="margin-top:12px"><label class="label" for="ap-note">${t('What changed? (optional)', 'ما الذي تغيّر؟ (اختياري)')}</label><input class="input" id="ap-note" data-name="note" placeholder="${esc(t('e.g. Added a finance step', 'مثال: إضافة خطوة المالية'))}"></div>`,
      foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('upload', 16)}${t(`Publish v${n(nextV)}`, `نشر v${n(nextV)}`)}</button>`,
      onMount: (el, close) => { bindForm(el, form); el.querySelector('[data-ok]').addEventListener('click', () => { close(); doPublish(dr, x, nextV, form.note); }); } });
    return m;
  };
  const doPublish = (dr, x, nextV, note) => {
    const nowIso = P.now().toISOString();
    if (!x) {
      const newId = nid(APT, 'at');
      const rec = { id: newId, name: clone(dr.name), resource: dr.resource, version: 1, active: true, sod: dr.sod, exceptionOwner: dr.exceptionOwner, steps: clone(dr.steps), versions: [{ v: 1, at: nowIso, by: me().id, note: note ? L(note, note) : NOTES[0], steps: dr.steps.length }], publishedAt: nowIso, snap: {} };
      APT.push(rec); D.approvalTemplates.push({ id: newId, name: rec.name, resource: rec.resource, version: 1, active: true, steps: dr.steps.map((s) => ({ name: s.name, type: s.type, who: [resolveLabel(s.resolve), resolveLabel(s.resolve)] })) });
      delete DRAFTS.new; ED.id = null; P.toast(t(`Template published as v1`, 'نُشر القالب كنسخة v1'), { tone: 'green', icon: 'upload' }); P.go('/approvals/templates/' + newId); return;
    }
    x.snap ||= {}; x.snap[x.version] = clone(x.steps);
    x.name = clone(dr.name); x.resource = dr.resource; x.sod = dr.sod; x.exceptionOwner = dr.exceptionOwner; x.steps = clone(dr.steps); x.version = nextV; x.publishedAt = nowIso;
    x.versions.unshift({ v: nextV, at: nowIso, by: me().id, note: note ? L(note, note) : L('Published from the template builder', 'نُشرت من منشئ القوالب'), steps: dr.steps.length });
    const o = D.approvalTemplates.find((y) => y.id === x.id); if (o) { o.version = nextV; o.name = x.name; o.steps = x.steps.map((s) => ({ name: s.name, type: s.type === 'any' ? 'parallel-any' : s.type, who: [resolveLabel(s.resolve), resolveLabel(s.resolve)] })); }
    delete DRAFTS[id]; ED.id = null; ED.dirty = false;
    P.toast(t(`Published v${n(nextV)} — in-flight requests keep their old version`, `نُشرت v${n(nextV)} — الطلبات الجارية تحتفظ بنسختها القديمة`), { tone: 'green', icon: 'upload' });
    redraw();
  };
  box.addEventListener('click', (e) => {
    const t1 = e.target.closest('[data-toggle-step]');
    if (t1) { const i = +t1.dataset.toggleStep; const s = d().steps[i]; ED.open.has(s.id) ? ED.open.delete(s.id) : ED.open.add(s.id); const li = box.querySelector('#ap-sed-' + i); const open = ED.open.has(s.id); li.classList.toggle('open', open); li.querySelector('.ap-sed-body').hidden = !open; t1.setAttribute('aria-expanded', open); return; }
    const mv = e.target.closest('[data-move]'); if (mv) { const i = +mv.dataset.i; move(i, mv.dataset.move === 'up' ? i - 1 : i + 1); return; }
    const del = e.target.closest('[data-del]'); if (del) { const dr = d(); if (dr.steps.length > 1) { const [s] = dr.steps.splice(+del.dataset.del, 1); markDirty(); stepsRedraw('[data-addstep]'); P.toast(t(`Removed “${tt(s.name) || 'step'}” — publish to apply`, `حُذفت «${tt(s.name) || 'خطوة'}» — انشر للتطبيق`), { icon: 'trash' }); } return; }
    if (e.target.closest('[data-addstep]')) {
      const dr = d(); const s = mkStep('s' + P.uid('n').slice(2), L('', ''), 'single', { kind: 'role', role: 'manager', scope: 'org' }); dr.steps.push(s); ED.open.add(s.id); markDirty(); stepsRedraw(`#ap-sn-${dr.steps.length - 1}`);
      const li = box.querySelector('#ap-sed-' + (dr.steps.length - 1)); li && li.scrollIntoView({ block: 'nearest' }); return;
    }
    const rk = e.target.closest('[data-rk]');
    if (rk) { const i = +rk.dataset.i; const s = d().steps[i]; const k = rk.dataset.rk; s.resolve = k === 'person' ? { kind: 'person', value: '' } : k === 'role' ? { kind: 'role', role: 'manager', scope: 'org' } : { kind: 'line', levels: '1' }; markDirty(); stepsRedraw(`#ap-sed-${i} [data-rk="${k}"]`); return; }
    if (e.target.closest('[data-savedraft]')) { ED.dirty = false; const b = box.querySelector('#ap-dirty'); if (b) { b.className = 'badge'; b.textContent = t('Draft saved', 'تم حفظ المسودة'); } P.toast(t('Draft saved — not published yet', 'تم حفظ المسودة — لم تُنشر بعد'), { icon: 'file' }); return; }
    if (e.target.closest('[data-publish]')) { publish(); return; }
    if (e.target.closest('[data-discard]')) { P.confirm({ title: t('Discard this draft?', 'تجاهل هذه المسودة؟'), text: t('Your unpublished edits will be lost. The active version is not affected.', 'ستفقد تعديلاتك غير المنشورة. النسخة النشطة لا تتأثر.'), confirm: t('Discard', 'تجاهل'), danger: true, onConfirm: () => { delete DRAFTS[id]; ED.id = null; P.toast(t('Draft discarded', 'تم تجاهل المسودة')); redraw(); } }); }
  });
}
reg('/approvals/templates/:id', { title: ['Template builder', 'منشئ القوالب'], nav: 'approvals', subnav: 'approvals', roles: ['owner', 'executive', 'manager'], view: editorView, mount: mountEditor });

/* =========================================================
   Time: shared data + helpers
   ========================================================= */
const SUBJ = 'u3', CUR_TS = 'ts-u3-w50', WK_START = '2026-12-07';
const TM = { base: Date.now(), timer: null };
const addDays = (iso, k) => new Date(Date.parse(iso + 'T00:00:00Z') + k * 86400000).toISOString().slice(0, 10);
const weekDays = () => Array.from({ length: 7 }, (_, i) => addDays(WK_START, i));
const dayNum = (d) => n(parseInt(d.slice(8), 10));
const localDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: tzName(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const hhmm = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: tzName(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const tOf = (iso) => fmt.time(iso, tzName());
function tzOffset(tz, d) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).reduce((a, x) => ((a[x.type] = x.value), a), {});
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}
const localToMs = (date, time) => { const guess = Date.parse(`${date}T${time}:00Z`); return guess - tzOffset(tzName(), new Date(guess)) * 60000; };
const nowMs = () => P.now().getTime() + (Date.now() - TM.base);
const curTs = () => D.timesheets.find((x) => x.id === CUR_TS);
const TS_META = { Draft: ['gray', 'Draft', 'مسودة'], Submitted: ['violet', 'Submitted', 'مُسلَّم'], 'Changes Requested': ['amber', 'Changes requested', 'مطلوب تعديلات'], Approved: ['green', 'Approved', 'معتمد'], Exported: ['teal', 'Exported', 'مُصدَّر'] };
const tsBadge = (s) => UI.badge(t(TS_META[s][1], TS_META[s][2]), TS_META[s][0], true);
const TS_FLOW = ['Draft', 'Submitted', 'Changes Requested', 'Approved', 'Exported'];
const isLocked = (ts = curTs()) => ['Submitted', 'Approved', 'Exported'].includes(ts.status);
const weekEntries = () => { const days = weekDays(); return D.timeEntries.filter((e) => e.user === SUBJ && days.includes(localDate(e.start))); };
const taskLabel = (id) => { const k = D.task(id); return k ? `${k.key} · ${tt(k.title)}` : id; };
const clockStr = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const f = (v) => n(v, { minimumIntegerDigits: 2, useGrouping: false }); return `${n(Math.floor(s / 3600), { useGrouping: false })}:${f(Math.floor((s % 3600) / 60))}:${f(s % 60)}`; };
const timerElapsed = () => (D.activeTimer ? nowMs() - Date.parse(D.activeTimer.startedAt) : 0);

function stopTimer() {
  const at = D.activeTimer; if (!at) return null;
  const end = nowMs(); const mins = Math.round((end - Date.parse(at.startedAt)) / 60000);
  D.activeTimer = null;
  if (mins < 1) { P.toast(t('Timers under one minute are discarded', 'المؤقتات الأقل من دقيقة تُهمل'), { icon: 'info' }); return null; }
  const e = { id: nid(D.timeEntries, 'te'), user: at.user, task: at.task, start: at.startedAt, end: new Date(end).toISOString(), mins, source: 'timer', note: L('Live timer', 'مؤقت مباشر'), status: 'Draft' };
  D.timeEntries.push(e); return e;
}
function startTimer(task) { D.activeTimer = { user: SUBJ, task, startedAt: new Date(nowMs()).toISOString() }; }

/* ---------- timer card ---------- */
function timerCard() {
  const at = D.activeTimer; const run = at && at.user === SUBJ; const lk = isLocked();
  const tk = run ? D.task(at.task) : null;
  const body = run
    ? `<div class="tm-timer-run"><span class="tm-live" aria-hidden="true"></span><div class="tm-clock num" id="tm-clock" role="timer" aria-label="${t('Elapsed time', 'الوقت المنقضي')}">${clockStr(timerElapsed())}</div>
        <div class="tm-timer-task"><b>${esc(tk.key)}</b> ${esc(tt(tk.title))}<div class="muted">${esc(tt(D.project(tk.project).name))} · ${t('started ', 'بدأ ')}${tOf(at.startedAt)}</div></div>
        <button class="btn btn-dark btn-lg" data-stop>${ic('stop', 16)}${t('Stop & log', 'إيقاف وتسجيل')}</button></div>`
    : `<div class="tm-timer-idle"><div class="tm-clock num dim">0:00:00</div><div class="muted">${t('No timer running', 'لا يوجد مؤقت قيد التشغيل')}</div></div>`;
  return `<section class="card tm-card tm-timer ${run ? 'on' : ''}" aria-label="${t('Live timer', 'المؤقت المباشر')}">
    <div class="card-head"><div><h2 class="h3">${t('Live timer', 'المؤقت المباشر')}</h2><div class="sub">${t('One live timer per member', 'مؤقت مباشر واحد لكل عضو')}</div></div>${run ? UI.badge(t('Running', 'يعمل'), 'green', true) : UI.badge(t('Idle', 'متوقف'), 'gray')}</div>
    ${body}
    ${lk ? `<div class="banner warn tm-lockmsg">${ic('lock', 16)}<div>${t('This timesheet is locked, so a new timer cannot start. Time logged now goes to the next open timesheet.', 'هذا الجدول مقفل، فلا يمكن بدء مؤقت جديد.')}</div></div>`
      : `<div class="tm-switch"><div class="field" style="flex:1;min-width:0"><span class="label">${run ? t('Switch to another task', 'التبديل إلى مهمة أخرى') : t('Start a timer on…', 'ابدأ مؤقتاً على…')}</span><div class="x-combobox" data-name="timerTask" data-source="tasks" data-placeholder='${stOpts(['Search a task', 'ابحث عن مهمة'])}'></div></div><button class="btn ${run ? '' : 'btn-dark'}" data-start>${ic('play', 14)}${t('Start', 'بدء')}</button></div>`}
  </section>`;
}

/* ---------- status card ---------- */
function statusCard() {
  const ts = curTs(); const E = weekEntries(); const total = E.reduce((a, e) => a + e.mins, 0); const cap = (D.user(SUBJ).capacity || 2400);
  const idx = TS_FLOW.indexOf(ts.status);
  const steps = TS_FLOW.map((s, i) => {
    let st = 'todo';
    if (i === idx) st = 'cur'; else if (i < idx && (s !== 'Changes Requested' || ts.hadChanges)) st = 'done'; else if (i < idx) st = 'skip';
    const lockIc = (s === 'Approved' || s === 'Exported') ? ic('lock', 11) : '';
    return `<li class="s-${st}" ${st === 'cur' ? 'aria-current="step"' : ''}><i>${st === 'done' ? ic('check', 11) : st === 'cur' ? '' : ''}</i><span>${t(TS_META[s][1], TS_META[s][2])}${lockIc}${s === 'Changes Requested' ? `<em>${t('if needed', 'عند الحاجة')}</em>` : s === 'Submitted' ? `<em>${t('frozen revision', 'مراجعة مجمّدة')}</em>` : ''}</span></li>`;
  }).join('');
  const corr = E.filter((e) => e.corrected).length;
  const submitDis = ['Submitted', 'Approved', 'Exported'].includes(ts.status);
  const label = ts.status === 'Changes Requested' ? t(`Resubmit (revision ${n(ts.rev + 1)})`, `إعادة التقديم (المراجعة ${n(ts.rev + 1)})`) : t('Submit for approval', 'تقديم للموافقة');
  const demo = ts.status === 'Submitted' ? [['changes', t('Manager requests changes', 'المدير يطلب تعديلات')], ['approve', t('Manager approves', 'المدير يوافق')]] : ts.status === 'Approved' ? [['export', t('Mark exported', 'تعليم كمُصدَّر')]] : [];
  return `<section class="card tm-card tm-status"><div class="card-head"><div><h2 class="h3">${t('This week', 'هذا الأسبوع')}</h2><div class="sub">${esc(tt(ts.period))}</div></div>${tsBadge(ts.status)}</div>
    <div class="tm-total"><span class="tm-bignum num">${hrs(total)}</span><span class="muted">${t('of ', 'من ')}${hrs(cap)} ${t('capacity', 'السعة')}</span></div>${UI.progress(Math.min(1, total / cap), true)}
    <ol class="tm-flow" aria-label="${t('Timesheet status', 'حالة الجدول')}">${steps}</ol>
    ${ts.status === 'Changes Requested' && ts.feedback ? `<div class="ap-fb warn tm-fb">${ic('message', 16)}<div><b>${t('Manager feedback', 'ملاحظات المدير')}</b><q>${esc(tt(ts.feedback))}</q></div></div>` : ''}
    ${isLocked(ts) ? `<div class="hint tm-frozen">${ic('lock', 12)}${ts.status === 'Submitted' ? t(`Revision ${n(ts.rev)} is frozen while it awaits approval — entries cannot be edited.`, `المراجعة ${n(ts.rev)} مجمّدة بانتظار الموافقة — لا يمكن تعديل الإدخالات.`) : ts.status === 'Approved' ? t('Approved and locked. Use “Request correction” on an entry to change it.', 'معتمد ومقفل. استخدم «طلب تصحيح» على الإدخال لتغييره.') : t('Exported to payroll. Locked permanently.', 'صُدِّر إلى الرواتب. مقفل نهائياً.')}</div>` : ''}
    <div class="row wrap tm-status-act"><button class="btn btn-dark" data-submit ${submitDis ? 'disabled' : ''}>${ic('send', 16)}${label}</button>${corr ? `<span class="badge b-amber">${ic('edit', 11)}${t(`${n(corr)} correction`, `${n(corr)} تصحيح`)}</span>` : ''}</div>
    ${demo.length ? `<div class="tm-demo-act"><span class="muted">${t('Demo:', 'عرض:')}</span>${demo.map(([k, l]) => `<button class="btn btn-sm btn-ghost" data-demo="${k}">${l}</button>`).join('')}</div>` : ''}
  </section>`;
}

/* ---------- week grid + entries ---------- */
const durCell = (e) => (e.corrected ? `<span class="tm-corr-v"><s>${dur(e.corrected.from)}</s><b>${dur(e.mins)}</b></span>` : `<b>${dur(e.mins)}</b>`);
function weekGrid() {
  const days = weekDays(); const E = weekEntries(); const lk = isLocked(); const sched = SCHEDS[0]; const td = todayISO();
  const by = {}; E.forEach((e) => { ((by[e.task] ||= {})[localDate(e.start)] ||= []).push(e); });
  if (D.activeTimer && D.activeTimer.user === SUBJ) by[D.activeTimer.task] ||= {};
  const projs = {}; Object.keys(by).forEach((tid) => { (projs[D.task(tid).project] ||= []).push(tid); });
  const sum = (arr) => arr.reduce((a, e) => a + e.mins, 0);
  const colOff = (i) => (sched.hours[i] === 0 ? 'off' : '');
  const head = `<tr><th scope="col" class="tm-th-task">${t('Project / task', 'المشروع / المهمة')}</th>${days.map((d, i) => `<th scope="col" class="tm-th-d ${colOff(i)} ${d === td ? 'today' : ''}"><span>${dw(d)}</span><b>${dayNum(d)}</b></th>`).join('')}<th scope="col" class="tm-th-t">${t('Total', 'المجموع')}</th></tr>`;
  let rows = '';
  Object.entries(projs).forEach(([pid, tids]) => {
    const pe = E.filter((e) => D.task(e.task).project === pid);
    rows += `<tr class="tm-proj"><th scope="row">${ic('folder', 14)}${esc(tt(D.project(pid).name))}</th>${days.map((d, i) => { const m = sum(pe.filter((e) => localDate(e.start) === d)); return `<td class="${colOff(i)}">${m ? hrs(m) : ''}</td>`; }).join('')}<td class="tm-tot">${hrs(sum(pe))}</td></tr>`;
    tids.forEach((tid) => {
      const k = D.task(tid); const te = E.filter((e) => e.task === tid); const running = D.activeTimer && D.activeTimer.task === tid && D.activeTimer.user === SUBJ;
      rows += `<tr class="tm-task"><th scope="row"><a href="#/tasks/${tid}"><b class="mono">${esc(k.key)}</b> ${esc(tt(k.title))}</a>${running ? `<span class="badge b-green" style="margin-inline-start:6px">${ic('play', 10)}${t('timer', 'مؤقت')}</span>` : ''}</th>${days.map((d, i) => {
        const cell = (by[tid] || {})[d] || []; const m = sum(cell); const corr = cell.find((x) => x.corrected);
        const label = `${taskLabel(tid)} — ${dw(d)} ${dayNum(d)}: ${m ? dur(m) : t('no time', 'لا وقت')}`;
        let inner;
        if (m) inner = `<button class="tm-cell has" data-cell data-task="${tid}" data-day="${d}" aria-label="${esc(label)}">${hrs(m)}${corr ? `<i class="tm-corr" title="${esc(t('Corrected from ', 'صُحّح من ') + dur(corr.corrected.from) + ' — ' + tt(corr.corrected.reason))}">${ic('edit', 10)}</i>` : ''}${lk ? ic('lock', 10) : ''}</button>`;
        else if (!lk) inner = `<button class="tm-cell add" data-cell data-task="${tid}" data-day="${d}" aria-label="${esc(t('Add time: ', 'إضافة وقت: ') + label)}">${ic('plus', 12)}</button>`;
        else inner = '<span class="tm-cell empty" aria-hidden="true">·</span>';
        return `<td class="${colOff(i)} ${d === td ? 'today' : ''}">${inner}</td>`;
      }).join('')}<td class="tm-tot">${hrs(sum(te))}</td></tr>`;
    });
  });
  const foot = `<tr class="tm-foot"><th scope="row">${t('Total', 'المجموع')}</th>${days.map((d, i) => { const m = sum(E.filter((e) => localDate(e.start) === d)); return `<td class="${colOff(i)}">${m ? hrs(m) : '—'}</td>`; }).join('')}<td class="tm-tot">${hrs(sum(E))}</td></tr>`;
  if (!E.length && !Object.keys(by).length) return UI.empty(t('No time logged this week', 'لا وقت مسجّل هذا الأسبوع'), t('Start the live timer or add a manual entry.', 'ابدأ المؤقت المباشر أو أضف إدخالاً يدوياً.'), '', 'clock');
  return `<div class="table-wrap"><table class="tm-grid" aria-label="${t('Week grid: tasks by day', 'شبكة الأسبوع: المهام حسب اليوم')}"><thead>${head}</thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot></table></div>
    <div class="tm-legend"><span><i class="tm-corr">${ic('edit', 10)}</i>${t('corrected duration (original kept)', 'مدة مصحّحة (الأصل محفوظ)')}</span><span>${ic('lock', 11)}${t('locked', 'مقفل')}</span><span class="tm-off-sw"></span><span>${t('non-working day (org schedule)', 'يوم غير عمل (جدول المؤسسة)')}</span></div>`;
}
function entriesTable() {
  const E = weekEntries().sort((a, b) => new Date(b.start) - new Date(a.start)); const lk = isLocked();
  if (!E.length) return '';
  return `<div class="table-wrap"><table class="table tm-etable"><thead><tr><th>${t('Date', 'التاريخ')}</th><th>${t('Task', 'المهمة')}</th><th>${t('Time', 'الوقت')}</th><th>${t('Duration', 'المدة')}</th><th>${t('Source', 'المصدر')}</th><th>${t('Note', 'ملاحظة')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${E.map((e) => `<tr>
    <td class="num">${fmt.date(localDate(e.start), { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</td>
    <td><a href="#/tasks/${e.task}"><b class="mono">${esc(D.task(e.task).key)}</b></a> <span class="muted">${esc(tt(D.task(e.task).title))}</span></td>
    <td class="num muted">${tOf(e.start)} – ${tOf(e.end)}</td>
    <td class="num">${durCell(e)}${e.corrected ? `<div class="muted tm-why">${ic('edit', 11)}${esc(tt(e.corrected.reason))}</div>` : ''}${e.pendingCorrection ? `<div class="tm-pend">${UI.badge(t(`Correction pending: ${dur(e.pendingCorrection.to)}`, `تصحيح معلّق: ${dur(e.pendingCorrection.to)}`), 'amber')}</div>` : ''}</td>
    <td>${e.source === 'timer' ? UI.badge(t('Timer', 'مؤقت'), 'blue') : UI.badge(t('Manual', 'يدوي'), 'gray')}</td>
    <td class="muted">${esc(tt(e.note || ['', '']))}</td>
    <td><div class="row tm-ract">${lk ? `<span class="tm-lock" title="${esc(t('Locked', 'مقفل'))}">${ic('lock', 14)}</span>${curTs().status === 'Approved' && !e.pendingCorrection ? `<button class="btn btn-sm btn-ghost" data-correct="${e.id}">${t('Request correction', 'طلب تصحيح')}</button>` : ''}` : `<button class="btn btn-sm btn-ghost btn-icon" data-edit="${e.id}" aria-label="${esc(t('Edit entry', 'تعديل الإدخال'))}">${ic('edit', 14)}</button><button class="btn btn-sm btn-ghost btn-icon ap-danger" data-delentry="${e.id}" aria-label="${esc(t('Delete entry', 'حذف الإدخال'))}">${ic('trash', 14)}</button>`}</div></td></tr>`).join('')}</tbody></table></div>`;
}
function pastList() {
  const rows = D.timesheets.filter((x) => x.user === SUBJ && x.id !== CUR_TS).sort((a, b) => (a.id < b.id ? 1 : -1));
  return `<div class="table-wrap"><table class="table"><thead><tr><th>${t('Week', 'الأسبوع')}</th><th>${t('Total', 'المجموع')}</th><th>${t('Status', 'الحالة')}</th><th>${t('Revision', 'المراجعة')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${rows.map((x) => `<tr><td><b>${esc(tt(x.period))}</b></td><td class="num">${dur(x.total)}</td><td>${tsBadge(x.status)} ${['Approved', 'Exported'].includes(x.status) ? ic('lock', 13) : ''}</td><td class="muted">${t('rev ', 'م ')}${n(x.rev)}</td><td><button class="btn btn-sm" data-past="${x.id}">${t('View', 'عرض')}</button></td></tr>`).join('')}</tbody></table></div>`;
}
function timesheetView() {
  const ts = curTs(); const u = D.user(SUBJ); const lk = isLocked(ts);
  const note = me().id !== SUBJ ? `<div class="banner info tm-demo">${ic('info', 16)}<div>${t(`Demo data: you are previewing ${nm(SUBJ)}’s timesheet (${tt(u.title)}) so the week grid, timer and corrections have content.`, `بيانات تجريبية: تعاين جدول ${nm(SUBJ)} (${tt(u.title)}) ليكون للشبكة والمؤقت والتصحيحات محتوى.`)}</div></div>` : '';
  return `${UI.pageHead(t('My timesheet', 'جدول وقتي'), `${esc(tt(ts.period))} · ${t('times shown in ', 'الأوقات بتوقيت ')}${esc(tzName())}`, `${UI.stateSwitcher('tm-week-box')}<button class="btn" data-manual ${lk ? 'disabled' : ''}>${ic('plus', 16)}${t('Add time entry', 'إضافة إدخال وقت')}</button>`)}${note}
  <div class="grid tm-top"><div id="tm-timer">${timerCard()}</div>${statusCard()}</div>
  <div id="tm-week-box"><section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Week grid', 'شبكة الأسبوع')}</h2><div class="sub">${t('Days × tasks, with totals per project and task', 'الأيام × المهام مع مجاميع لكل مشروع ومهمة')}</div></div></div>${weekGrid()}</section>
  <section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Entries', 'الإدخالات')}</h2><div class="sub">${t('Every entry with its source; corrections keep the original value and a reason', 'كل إدخال مع مصدره؛ التصحيحات تحفظ القيمة الأصلية وسببها')}</div></div></div>${entriesTable() || `<div class="muted">${t('No entries yet.', 'لا إدخالات بعد.')}</div>`}</section></div>
  <section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Past timesheets', 'الجداول السابقة')}</h2></div></div>${pastList()}</section>`;
}

/* ---------- entry modal ---------- */
function formBody(form, errs) {
  const taskOpts = '';
  return `<div class="tm-form" id="tm-mform">
    <div class="field"><span class="label">${t('Task', 'المهمة')} <span class="req" aria-hidden="true">*</span></span><div class="x-combobox" data-name="task" data-source="tasks" data-value="${esc(form.task)}" ${errs.task ? 'data-invalid="true"' : ''}></div>${errLine(errs.task)}</div>
    <div class="form-grid"><div class="field"><span class="label">${t('Date', 'التاريخ')} <span class="req" aria-hidden="true">*</span></span><div class="x-date" data-name="date" data-value="${form.date}" ${errs.date ? 'data-invalid="true"' : ''}></div>${errLine(errs.date)}</div>
    <div class="field"><span class="label">${t('Start time', 'وقت البدء')}</span><div class="x-time" data-name="start" data-value="${form.start}"></div></div></div>
    <div class="field"><span class="label">${t('Duration', 'المدة')} <span class="req" aria-hidden="true">*</span></span><div class="x-duration" data-name="dur" data-value="${form.dur}" ${errs.dur ? 'data-invalid="true"' : ''}></div>${errLine(errs.dur)}<div class="hint">${t('Ends at ', 'ينتهي عند ')}<b>${endLabel(form)}</b> (${esc(tzName())})</div></div>
    ${errs.overlap ? `<div class="banner danger" role="alert">${ic('alert', 16)}<div><b>${t('Overlapping entry', 'إدخال متداخل')}</b><div>${errs.overlap}</div></div></div>` : ''}
    <div class="field"><label class="label" for="tm-note">${t('Note', 'ملاحظة')}</label><textarea class="textarea" id="tm-note" data-name="note" rows="2">${esc(form.note)}</textarea></div>
    ${form._edit ? `<div class="field"><label class="label" for="tm-reason">${t('Reason for changing the duration', 'سبب تغيير المدة')} ${form.dur !== form._origDur ? '<span class="req" aria-hidden="true">*</span>' : `<span class="muted">(${t('only needed if the duration changes', 'مطلوب فقط عند تغيير المدة')})</span>`}</label><input class="input" id="tm-reason" data-name="reason" value="${esc(form.reason)}" ${errs.reason ? 'aria-invalid="true"' : ''}>${errLine(errs.reason)}<div class="hint">${t('The original duration is kept next to the corrected one.', 'تُحفظ المدة الأصلية بجانب المدة المصحّحة.')}</div></div>` : ''}
  </div>`;
}
const endLabel = (f) => { const s = localToMs(f.date, f.start); return isNaN(s) ? '—' : hhmm(new Date(s + (f.dur || 0) * 60000).toISOString()); };
function checkEntry(f, editing) {
  const er = {};
  if (!f.task) er.task = t('Choose a task.', 'اختر مهمة.');
  if (!f.date) er.date = t('Pick a date.', 'اختر تاريخاً.');
  else if (!weekDays().includes(f.date)) er.date = t(`Outside the open timesheet (${dd(weekDays()[0])} – ${dd(weekDays()[6])}).`, `خارج الجدول المفتوح (${dd(weekDays()[0])} – ${dd(weekDays()[6])}).`);
  if (!(Number(f.dur) >= 1)) er.dur = t('Enter a duration of at least 1 minute.', 'أدخل مدة دقيقة على الأقل.');
  else if (Number(f.dur) > 1440) er.dur = t('A single entry cannot exceed 24 hours.', 'لا يمكن لإدخال واحد تجاوز 24 ساعة.');
  if (!er.date && !er.dur) {
    const s = localToMs(f.date, f.start); const e = s + f.dur * 60000;
    if (s > nowMs()) er.date = t('This start time is in the future — time can only be logged after it happens.', 'وقت البدء في المستقبل — لا يُسجَّل الوقت إلا بعد حدوثه.');
    else {
      const clash = D.timeEntries.find((x) => x.user === SUBJ && x.id !== (editing && editing.id) && Date.parse(x.start) < e && Date.parse(x.end) > s);
      if (clash) er.overlap = t(`It overlaps “${tt(clash.note || ['entry', 'إدخال'])}” on ${taskLabel(clash.task)} (${tOf(clash.start)} – ${tOf(clash.end)}). Move it, shorten it, or edit the existing entry.`, `يتداخل مع «${tt(clash.note || ['entry', 'إدخال'])}» على ${taskLabel(clash.task)} (${tOf(clash.start)} – ${tOf(clash.end)}). انقله أو قصّره أو عدّل الإدخال الموجود.`);
      const at = D.activeTimer; if (!er.overlap && at && at.user === SUBJ && Date.parse(at.startedAt) < e && nowMs() > s) er.overlap = t('It overlaps your running timer. Stop the timer first or pick another time.', 'يتداخل مع المؤقت الجاري. أوقف المؤقت أولاً أو اختر وقتاً آخر.');
    }
  }
  if (editing && f.dur !== editing.mins && !String(f.reason || '').trim()) er.reason = t('A reason is required when you change a logged duration.', 'السبب مطلوب عند تغيير مدة مسجّلة.');
  return er;
}
function entryModal(entry, pre, done) {
  const ds = pre && pre.date || todayISO();
  const form = entry ? { task: entry.task, date: localDate(entry.start), start: hhmm(entry.start), dur: entry.mins, note: tt(entry.note || ['', '']), reason: '', _edit: true, _origDur: entry.mins } : { task: (pre && pre.task) || '', date: ds, start: '09:00', dur: 60, note: '' };
  let errs = {};
  const m = P.modal({ title: entry ? t('Edit time entry', 'تعديل إدخال الوقت') : t('Add time entry', 'إضافة إدخال وقت'), size: '540px',
    body: `<div id="tm-mbody">${formBody(form, errs)}</div>${entry ? '' : `<button class="btn btn-sm btn-ghost" type="button" data-fill style="margin-top:8px">${ic('wand', 13)}${t('Demo: fill an overlapping entry', 'عرض: تعبئة إدخال متداخل')}</button>`}`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('check', 16)}${entry ? t('Save changes', 'حفظ التغييرات') : t('Add entry', 'إضافة')}</button>`,
    onMount: (el, close) => {
      const draw = () => { const b = el.querySelector('#tm-mbody'); b.innerHTML = formBody(form, errs); P.enhance(b); };
      bindForm(el, form, (k) => { if (k === 'dur' || k === 'start' || k === 'date') { const h = el.querySelector('.tm-form .hint b'); if (h) h.textContent = endLabel(form); } if (k === 'dur' && form._edit) { /* reason label updates on next draw */ } });
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-fill]')) { const clash = D.timeEntries.find((x) => x.user === SUBJ && x.id === 'te2') || weekEntries()[0]; if (clash) { form.task = clash.task; form.date = localDate(clash.start); form.start = hhmm(new Date(Date.parse(clash.start) + 30 * 60000).toISOString()); form.dur = 60; errs = {}; draw(); } return; }
        if (e.target.closest('[data-ok]')) {
          errs = checkEntry(form, entry);
          if (Object.keys(errs).length) { draw(); const first = el.querySelector('[role=alert]'); first && first.scrollIntoView({ block: 'nearest' }); P.toast(t('Fix the highlighted fields', 'أصلح الحقول المعلّمة'), { tone: 'red', icon: 'alert' }); return; }
          const s = localToMs(form.date, form.start); const iso = new Date(s).toISOString(); const end = new Date(s + form.dur * 60000).toISOString();
          if (entry) {
            if (form.dur !== entry.mins) entry.corrected = { from: entry.corrected ? entry.corrected.from : entry.mins, reason: L(form.reason, form.reason) };
            Object.assign(entry, { task: form.task, start: iso, end, mins: form.dur, note: L(form.note, form.note) });
            P.toast(t('Entry updated' + (entry.corrected ? ' — correction recorded' : ''), 'تم تحديث الإدخال' + (entry.corrected ? ' — سُجّل التصحيح' : '')), { tone: 'green' });
          } else {
            D.timeEntries.push({ id: nid(D.timeEntries, 'te'), user: SUBJ, task: form.task, start: iso, end, mins: form.dur, source: 'manual', note: L(form.note || '—', form.note || '—'), status: 'Draft' });
            P.toast(t(`Logged ${dur(form.dur)} on ${D.task(form.task).key}`, `سُجّلت ${dur(form.dur)} على ${D.task(form.task).key}`), { tone: 'green' });
          }
          close(); done && done();
        }
      });
    } });
  return m;
}
function correctionModal(entry, done) {
  const form = { dur: entry.mins, reason: '' }; let errs = {};
  P.modal({ title: t('Request a correction', 'طلب تصحيح'), size: '480px',
    body: `<p class="muted" style="margin:0 0 12px">${t('This timesheet is approved and locked. A correction goes to your manager; the original entry stays untouched.', 'هذا الجدول معتمد ومقفل. يذهب التصحيح إلى مديرك؛ ويبقى الإدخال الأصلي كما هو.')}</p><div id="tm-cbody"></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('send', 16)}${t('Send request', 'إرسال الطلب')}</button>`,
    onMount: (el, close) => {
      const draw = () => { const b = el.querySelector('#tm-cbody'); b.innerHTML = `<div class="field"><span class="label">${t('Correct duration', 'المدة الصحيحة')} (${t('was ', 'كانت ')}${dur(entry.mins)})</span><div class="x-duration" data-name="dur" data-value="${form.dur}" ${errs.dur ? 'data-invalid="true"' : ''}></div>${errLine(errs.dur)}</div><div class="field" style="margin-top:12px"><label class="label" for="tm-cr">${t('Reason', 'السبب')} <span class="req" aria-hidden="true">*</span></label><textarea class="textarea" id="tm-cr" data-name="reason" rows="3" ${errs.reason ? 'aria-invalid="true"' : ''}>${esc(form.reason)}</textarea>${errLine(errs.reason)}</div>`; P.enhance(b); };
      draw(); bindForm(el, form);
      el.querySelector('[data-ok]').addEventListener('click', () => {
        errs = {}; if (!(form.dur >= 1) || form.dur === entry.mins) errs.dur = t('Enter a different duration.', 'أدخل مدة مختلفة.'); if (!String(form.reason).trim()) errs.reason = t('A reason is required.', 'السبب مطلوب.');
        if (Object.keys(errs).length) { draw(); return; }
        entry.pendingCorrection = { to: form.dur, reason: L(form.reason, form.reason) }; close(); P.toast(t(`Correction sent to ${nm(manager(SUBJ))}`, `أُرسل التصحيح إلى ${nm(manager(SUBJ))}`), { tone: 'green', icon: 'send' }); done && done();
      });
    } });
}

/* ---------- submit + flow ---------- */
function ensureTsApproval(ts) {
  let ap = D.approvals.find((a) => a.resource[0] === 'timesheet' && a.resource[1] === ts.id);
  const total = weekEntries().reduce((a, e) => a + e.mins, 0);
  if (!ap) {
    ap = { id: nid(D.approvals, 'ap'), template: 'at4', resource: ['timesheet', ts.id], title: L(`Timesheet: ${nm(SUBJ).split(' ')[0]} — week 50`, `جدول وقت: ${tt(D.user(SUBJ).name).split(' ')[0]} — أسبوع 50`), requester: SUBJ, status: 'Pending', step: 0, stepAssignees: [manager(SUBJ)], due: new Date(P.now().getTime() + 3 * 86400000).toISOString(), created: P.now().toISOString(), version: 1, rev: 1, escalated: false };
    D.apTplVersion[ap.id] = 1; D.approvals.push(ap); hist(ap).push({ at: ap.created, who: SUBJ, action: 'Submitted', rev: 1 }); activateFrom(ap, det(ap), 0);
  } else resubmit(ap, SUBJ);
  ap.amount = undefined; ap.total = total; return ap;
}
function submitTs(withTimer) {
  const ts = curTs(); const E = weekEntries();
  if (withTimer) stopTimer();
  const ap = ensureTsApproval(ts);
  ts.status = 'Submitted'; ts.rev = (ts.rev || 0) + 1; ts.total = weekEntries().reduce((a, e) => a + e.mins, 0); ts.submittedAt = P.now().toISOString(); ts.apId = ap.id;
  weekEntries().forEach((e) => { e.status = 'Submitted'; });
  P.toast(t(`Submitted revision ${n(ts.rev)} — frozen and sent to ${nm(manager(SUBJ))}`, `قُدّمت المراجعة ${n(ts.rev)} — مجمّدة ومُرسلة إلى ${nm(manager(SUBJ))}`), { tone: 'green', icon: 'send' });
}
function mountTime(root, box, params, redraw) {
  const form = { timerTask: '' };
  const tick = () => { const el = document.getElementById('tm-clock'); if (!el) { clearInterval(TM.iv); TM.iv = null; return; } el.textContent = clockStr(timerElapsed()); };
  clearInterval(TM.iv); TM.iv = setInterval(tick, 1000);
  const redrawTop = () => { box.querySelector('#tm-timer').innerHTML = timerCard(); P.enhance(box.querySelector('#tm-timer')); };
  bindForm(box, form);
  box.addEventListener('click', (e) => {
    const c = (s) => e.target.closest(s);
    if (c('[data-stop]')) { const en = stopTimer(); if (en) P.toast(t(`Logged ${dur(en.mins)} on ${D.task(en.task).key}`, `سُجّلت ${dur(en.mins)} على ${D.task(en.task).key}`), { tone: 'green', icon: 'stop' }); redraw(); return; }
    if (c('[data-start]')) {
      const tid = form.timerTask; if (!tid || !D.task(tid)) { P.toast(t('Pick a task to start the timer on', 'اختر مهمة لبدء المؤقت عليها'), { tone: 'red', icon: 'alert' }); return; }
      const at = D.activeTimer;
      if (at && at.user === SUBJ) {
        if (at.task === tid) { P.toast(t('That timer is already running', 'هذا المؤقت يعمل بالفعل'), { icon: 'info' }); return; }
        P.modal({ title: t('One live timer per member', 'مؤقت مباشر واحد لكل عضو'), size: '480px', body: `<div class="banner warn">${ic('timer', 18)}<div>${t(`You already have a timer running on <b>${esc(taskLabel(at.task))}</b> (${clockStr(timerElapsed())}). Only one timer can run at a time.`, `لديك مؤقت يعمل على <b>${esc(taskLabel(at.task))}</b> (${clockStr(timerElapsed())}). يمكن تشغيل مؤقت واحد فقط في كل مرة.`)}</div></div><p class="muted">${t(`Stop it and log the time, then start ${D.task(tid).key}?`, `إيقافه وتسجيل الوقت ثم بدء ${D.task(tid).key}؟`)}</p>`,
          foot: `<button class="btn" data-close>${t('Keep current timer', 'إبقاء المؤقت الحالي')}</button><button class="btn btn-dark" data-ok>${ic('stop', 14)}${t('Stop & start new', 'إيقاف وبدء الجديد')}</button>`,
          onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => { const en = stopTimer(); startTimer(tid); close(); P.toast(t(`${en ? 'Logged ' + dur(en.mins) + ' · ' : ''}Timer started on ${D.task(tid).key}`, `${en ? 'سُجّلت ' + dur(en.mins) + ' · ' : ''}بدأ المؤقت على ${D.task(tid).key}`), { tone: 'green', icon: 'play' }); redraw(); }) });
        return;
      }
      startTimer(tid); P.toast(t(`Timer started on ${D.task(tid).key}`, `بدأ المؤقت على ${D.task(tid).key}`), { tone: 'green', icon: 'play' }); redraw(); return;
    }
    if (c('[data-manual]')) { entryModal(null, null, redraw); return; }
    const cell = c('[data-cell]');
    if (cell) {
      const tid = cell.dataset.task, day = cell.dataset.day; const cs = weekEntries().filter((x) => x.task === tid && localDate(x.start) === day);
      if (!cs.length) { entryModal(null, { task: tid, date: day }, redraw); return; }
      if (cs.length === 1 && !isLocked()) { entryModal(cs[0], null, redraw); return; }
      P.popover(cell, `<div class="eyebrow" style="padding:6px 10px">${esc(taskLabel(tid))} · ${dw(day)} ${dayNum(day)}</div>${cs.map((x) => `<div class="tm-pop-row"><div><b>${durCell(x)}</b> <span class="muted">${tOf(x.start)} – ${tOf(x.end)}</span><div class="muted">${esc(tt(x.note || ['', '']))}</div>${x.corrected ? `<div class="muted">${t('Corrected — ', 'مصحّح — ')}${esc(tt(x.corrected.reason))}</div>` : ''}</div>${isLocked() ? ic('lock', 14) : `<button class="btn btn-sm" data-popedit="${x.id}">${t('Edit', 'تعديل')}</button>`}</div>`).join('')}`, { width: '300px', onMount: (el, close) => P.on(el, 'click', '[data-popedit]', (ev, b) => { close(); entryModal(D.timeEntries.find((x) => x.id === b.dataset.popedit), null, redraw); }) });
      return;
    }
    const ed = c('[data-edit]'); if (ed) { entryModal(D.timeEntries.find((x) => x.id === ed.dataset.edit), null, redraw); return; }
    const co = c('[data-correct]'); if (co) { correctionModal(D.timeEntries.find((x) => x.id === co.dataset.correct), redraw); return; }
    const de = c('[data-delentry]');
    if (de) { const en = D.timeEntries.find((x) => x.id === de.dataset.delentry); P.confirm({ title: t('Delete this entry?', 'حذف هذا الإدخال؟'), text: t(`${dur(en.mins)} on ${D.task(en.task).key} will be removed from your draft timesheet.`, `ستُزال ${dur(en.mins)} على ${D.task(en.task).key} من جدولك المسوّدة.`), confirm: t('Delete', 'حذف'), danger: true, onConfirm: () => { D.timeEntries.splice(D.timeEntries.indexOf(en), 1); P.toast(t('Entry deleted', 'تم حذف الإدخال'), { icon: 'trash' }); redraw(); } }); return; }
    if (c('[data-submit]')) {
      if (!weekEntries().length) { P.toast(t('Nothing to submit — log some time first', 'لا شيء للتقديم — سجّل بعض الوقت أولاً'), { tone: 'red', icon: 'alert' }); return; }
      const at = D.activeTimer;
      if (at && at.user === SUBJ) {
        P.modal({ title: t('A timer is still running', 'لا يزال هناك مؤقت يعمل'), size: '480px', body: `<div class="banner warn">${ic('timer', 18)}<div>${t(`Your timer on <b>${esc(taskLabel(at.task))}</b> (${clockStr(timerElapsed())}) is not part of this timesheet yet.`, `مؤقتك على <b>${esc(taskLabel(at.task))}</b> (${clockStr(timerElapsed())}) ليس جزءاً من هذا الجدول بعد.`)}</div></div>`,
          foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn" data-skip>${t('Submit without it', 'تقديم بدونه')}</button><button class="btn btn-dark" data-ok>${t('Stop timer & include', 'إيقاف المؤقت وتضمينه')}</button>`,
          onMount: (el, close) => { el.querySelector('[data-ok]').addEventListener('click', () => { close(); submitTs(true); redraw(); }); el.querySelector('[data-skip]').addEventListener('click', () => { close(); submitTs(false); redraw(); }); } });
        return;
      }
      submitTs(false); redraw(); return;
    }
    const dm = c('[data-demo]');
    if (dm) {
      const ts = curTs(); const ap = D.approvals.find((a) => a.id === ts.apId); const k = dm.dataset.demo;
      if (k === 'changes') { ts.status = 'Changes Requested'; ts.hadChanges = true; ts.feedback = L('Dec 9 entries overlap lunch — please review the 2h 20m entry and add notes.', 'إدخالات 9 ديسمبر تتداخل مع الغداء — راجع إدخال 2س 20د وأضف ملاحظات.'); weekEntries().forEach((x) => { x.status = 'Draft'; }); if (ap) { ap.status = 'Changes Requested'; hist(ap).push({ at: P.now().toISOString(), who: manager(SUBJ), action: 'Changes Requested', rev: ap.rev, step: ap.title && det(ap).steps[0].name, reason: ts.feedback }); } P.toast(t('Manager requested changes — entries are editable again', 'طلب المدير تعديلات — الإدخالات قابلة للتعديل مجدداً'), { tone: 'amber', icon: 'edit' }); }
      if (k === 'approve') { ts.status = 'Approved'; weekEntries().forEach((x) => { x.status = 'Approved'; }); if (ap) { ap.status = 'Approved'; det(ap).steps.forEach((s) => { s.state = 'approved'; }); hist(ap).push({ at: P.now().toISOString(), who: manager(SUBJ), action: 'Approved', rev: ap.rev, step: det(ap).steps[0].name }); } P.toast(t('Approved — the timesheet is now locked', 'تمت الموافقة — الجدول الآن مقفل'), { tone: 'green', icon: 'lock' }); }
      if (k === 'export') { ts.status = 'Exported'; P.toast(t('Exported to payroll — locked permanently', 'صُدِّر إلى الرواتب — مقفل نهائياً'), { tone: 'green', icon: 'download' }); }
      redraw(); return;
    }
    const pa = c('[data-past]');
    if (pa) {
      const x = D.timesheets.find((y) => y.id === pa.dataset.past); const ap = D.approvals.find((a) => a.resource[1] === x.id);
      P.drawer({ title: t(`Timesheet — ${tt(x.period)}`, `جدول الوقت — ${tt(x.period)}`), foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>`,
        body: `<div class="row between wrap">${tsBadge(x.status)}<span class="muted">${t('revision ', 'المراجعة ')}${n(x.rev)} ${t('(frozen)', '(مجمّدة)')}</span></div><div class="tm-bignum num" style="margin:14px 0 4px">${hrs(x.total)}</div><div class="muted">${t('Total logged', 'إجمالي المسجّل')}</div>
          <ol class="tm-flow tm-flow-v" style="margin-top:16px">${TS_FLOW.filter((s) => s !== 'Changes Requested').map((s) => `<li class="${TS_FLOW.indexOf(s) <= TS_FLOW.indexOf(x.status) ? 's-done' : 's-todo'}"><i>${TS_FLOW.indexOf(s) <= TS_FLOW.indexOf(x.status) ? ic('check', 11) : ''}</i><span>${t(TS_META[s][1], TS_META[s][2])}</span></li>`).join('')}</ol>
          <div class="divider"></div><div class="eyebrow">${t('By project', 'حسب المشروع')}</div><div class="stack" style="margin-top:8px">${[[D.project('p1'), 0.7], [D.project('p2'), 0.3]].map(([pr, f]) => `<div><div class="row between"><span>${esc(tt(pr.name))}</span><span class="num muted">${dur(Math.round(x.total * f / 15) * 15)}</span></div>${UI.progress(f)}</div>`).join('')}</div>
          <div class="banner info" style="margin-top:16px">${ic('lock', 16)}<div>${t('Locked — entries cannot be changed. Corrections go through a request.', 'مقفل — لا يمكن تغيير الإدخالات. التصحيحات عبر طلب.')}${ap ? ` <a href="#/approvals/requests/${ap.id}"><b>${t('View approval →', 'عرض الموافقة ←')}</b></a>` : ''}</div></div>` });
    }
  });
}
reg('/me/timesheets', { title: ['My timesheet', 'جدول وقتي'], nav: 'time', subnav: 'time', view: timesheetView, mount: mountTime });

/* =========================================================
   Workload + Schedules: shared data
   ========================================================= */
const WEEK_STARTS = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'];
const WD = [['Mon', 'الإثنين'], ['Tue', 'الثلاثاء'], ['Wed', 'الأربعاء'], ['Thu', 'الخميس'], ['Fri', 'الجمعة'], ['Sat', 'السبت'], ['Sun', 'الأحد']];
const ALLOCS = (D.allocations ||= [
  { id: 'al1', user: 'u2', project: 'p4', mode: 'pct', value: 30, from: '2026-12-07', to: '2026-12-27', note: L('Q1 campaign design pool', 'مجمع تصميم حملة الربع الأول'), seed: true },
  { id: 'al2', user: 'u8', project: 'p2', mode: 'hours', value: 20, from: '2026-12-07', to: '2026-12-31', note: L('Offline sync engine', 'محرك المزامنة بدون اتصال'), seed: true },
  { id: 'al3', user: 'u1', project: 'p1', mode: 'hours', value: 12, from: '2026-12-07', to: '2027-01-20', note: L('Delivery management', 'إدارة التسليم'), seed: true },
  { id: 'al4', user: 'u7', project: 'p4', mode: 'pct', value: 50, from: '2026-12-07', to: '2027-01-10', note: L('Content production', 'إنتاج المحتوى'), seed: true },
]);
const SCHEDS = (D.schedules ||= [
  { id: 'sc1', name: L('Standard office week', 'أسبوع العمل القياسي'), hours: [8, 8, 8, 8, 0, 0, 8], def: true, period: null, test: (u) => u.capacity >= 2400 },
  { id: 'sc2', name: L('Executive part-time', 'دوام جزئي للإدارة'), hours: [4, 4, 4, 4, 0, 0, 4], def: false, period: null, test: (u) => u.capacity > 0 && u.capacity < 2400 },
  { id: 'sc3', name: L('Ramadan hours (seasonal)', 'ساعات رمضان (موسمي)'), hours: [6, 6, 6, 6, 0, 0, 6], def: false, period: { from: '2027-02-08', to: '2027-03-09' }, test: () => false },
]);
const schedTotal = (s) => s.hours.reduce((a, b) => a + Number(b || 0), 0);
const schedMembers = (s) => D.users.filter((u) => u.status === 'active' && s.test(u)).length;
const userSched = (uid) => { const u = D.user(uid); return SCHEDS.find((s) => !s.period && s.test(u)) || SCHEDS[0]; };

/* ---------- capacity maths ---------- */
const baseWeek = (u, wi) => { const r = D.workload.find((x) => x.user === u); return r ? r.weeks[wi] : [0, 0]; };
function allocMins(al, wi, avail) {
  const ws = WEEK_STARTS[wi], we = addDays(ws, 6);
  if (al.to < ws || al.from > we) return 0;
  const ov = (Math.min(Date.parse(al.to), Date.parse(we)) - Math.max(Date.parse(al.from), Date.parse(ws))) / 86400000 + 1;
  const f = Math.min(1, ov / 7);
  return Math.round((al.mode === 'hours' ? al.value * 60 : (al.value / 100) * avail) * f);
}
function capCell(u, wi) {
  const [avail, base] = baseWeek(u, wi);
  const added = ALLOCS.filter((a) => !a.seed && a.user === u).reduce((s, a) => s + allocMins(a, wi, avail), 0);
  const assigned = base + added;
  return { avail, assigned, added, util: avail > 0 ? assigned / avail : null };
}
function leaveFor(u, wi) {
  const ws = WEEK_STARTS[wi], we = addDays(ws, 6);
  return D.leave.find((l) => l.user === u && l.status === 'Approved' && l.from <= we && l.to >= ws) || null;
}
function fit(items, total) {
  const sum = items.reduce((a, b) => a + b.mins, 0); if (!sum || sum === total) return items;
  let acc = 0; items.forEach((it, i) => { if (i === items.length - 1) it.mins = Math.max(0, total - acc); else { it.mins = Math.round((it.mins * total) / sum / 15) * 15; acc += it.mins; } }); return items;
}
function contributions(u, wi) {
  const c = capCell(u, wi); const ws = WEEK_STARTS[wi], we = addDays(ws, 6); const [avail, base] = baseWeek(u, wi);
  const out = [];
  ALLOCS.filter((a) => a.user === u && a.seed).forEach((a) => { const m = allocMins(a, wi, avail || 2400); if (m) out.push({ kind: 'alloc', label: `${t('Allocation: ', 'تخصيص: ')}${tt(D.project(a.project).name)}`, mins: m, href: '' }); });
  const meet = avail > 0 ? 240 : 0; if (meet) out.push({ kind: 'meet', label: t('Meetings & admin', 'الاجتماعات والإداريات'), mins: meet });
  const seedSum = out.reduce((a, b) => a + b.mins, 0); const pool = Math.max(0, base - seedSum);
  const tasks = D.tasks.filter((k) => k.assignees.includes(u) && !['Completed', 'Cancelled', 'Backlog'].includes(k.status) && (!k.start || k.start <= we) && (!k.due || k.due >= ws));
  const tasksAll = D.tasks.filter((k) => k.assignees.includes(u) && !['Completed', 'Cancelled', 'Backlog'].includes(k.status));
  if (pool > 0) {
    const tl = tasks.length ? tasks : tasksAll;
    if (tl.length) { const w = tl.map((k) => Math.max(60, k.estimate - k.logged)); const sw = w.reduce((a, b) => a + b, 0); let acc = 0; tl.forEach((k, i) => { const m = i === tl.length - 1 ? pool - acc : Math.round((pool * w[i]) / sw / 15) * 15; acc += m; out.push({ kind: 'task', label: `${k.key} · ${tt(k.title)}`, mins: Math.max(0, m), href: '/tasks/' + k.id }); }); }
    else out.push({ kind: 'plan', label: t('Planned work (not yet broken into tasks)', 'عمل مخطط (لم يُقسَّم لمهام بعد)'), mins: pool });
  }
  ALLOCS.filter((a) => a.user === u && !a.seed).forEach((a) => { const m = allocMins(a, wi, avail || 2400); if (m) out.push({ kind: 'new', label: `${t('Allocation: ', 'تخصيص: ')}${tt(D.project(a.project).name)}`, mins: m, isNew: true }); });
  const baseItems = out.filter((x) => !x.isNew); fit(baseItems, base);
  return { items: out.filter((x) => x.mins > 0).sort((a, b) => b.mins - a.mins), cell: c };
}
const heatLevel = (u) => (u > 1 ? 'over' : u >= 0.9 ? 'l4' : u >= 0.7 ? 'l3' : u >= 0.4 ? 'l2' : 'l1');

/* =========================================================
   /workload
   ========================================================= */
function wlFilters(q) { return { team: q.team || 'all', project: q.project || 'all' }; }
function wlPeople(f) {
  let ppl = D.workload.map((x) => x.user);
  if (f.team !== 'all') { const tm = D.teams.find((x) => x.id === f.team); if (tm) ppl = ppl.filter((u) => tm.members.includes(u)); }
  if (f.project !== 'all') { const pr = D.project(f.project); if (pr) ppl = ppl.filter((u) => pr.members.includes(u)); }
  return ppl;
}
function heatCell(u, wi) {
  const c = capCell(u, wi); const lv = c.util === null ? 'na' : heatLevel(c.util); const lv2 = leaveFor(u, wi);
  const who = nm(u), wk = tt(D.weeks[wi]);
  let main, sub, label;
  if (c.util === null) {
    main = `<b class="tm-un">${t('Unavailable', 'غير متاح')}</b>`; sub = c.assigned > 0 ? `<span class="tm-flag">${ic('alert', 11)}${t(`${hrs(c.assigned)} scheduled`, `${hrs(c.assigned)} مجدولة`)}</span>` : '';
    label = t(`${who}, week of ${wk}: unavailable${c.assigned ? `, ${hrs(c.assigned)} of work still scheduled` : ''}. Open explanation.`, `${who}، أسبوع ${wk}: غير متاح${c.assigned ? `، ما زال ${hrs(c.assigned)} من العمل مجدولاً` : ''}. افتح التفسير.`);
  } else {
    main = `<b class="num">${fmt.pct(c.util)}</b>`; sub = `<span class="num">${hrs(c.assigned)} / ${hrs(c.avail)}</span>`;
    label = t(`${who}, week of ${wk}: ${fmt.pct(c.util)} utilization, ${hrs(c.assigned)} assigned of ${hrs(c.avail)}${c.util > 1 ? ', overloaded' : ''}. Open explanation.`, `${who}، أسبوع ${wk}: استخدام ${fmt.pct(c.util)}، ${hrs(c.assigned)} من ${hrs(c.avail)}${c.util > 1 ? '، حِمل زائد' : ''}. افتح التفسير.`);
  }
  return `<td class="tm-hc ${lv}"><button type="button" class="tm-hbtn" data-explain data-u="${u}" data-w="${wi}" aria-label="${esc(label)}">${main}${sub}${c.util > 1 ? `<span class="tm-explain">${ic('info', 11)}${t('Explain', 'تفسير')}</span>` : ''}${lv2 && c.util === null ? `<span class="tm-leave">${ic('calendar', 10)}${t('Leave', 'إجازة')}</span>` : ''}</button></td>`;
}
function workloadView(params, q) {
  const f = wlFilters(q); const ppl = wlPeople(f);
  let over = 0, un = 0, sumA = 0, sumB = 0, cells = 0;
  ppl.forEach((u) => WEEK_STARTS.forEach((_, wi) => { const c = capCell(u, wi); if (c.util === null) { if (c.assigned > 0) un++; } else { cells++; sumA += c.avail; sumB += c.assigned; if (c.util > 1) over++; } }));
  const teamOpts = [['all', 'All teams', 'كل الفرق'], ...D.teams.map((x) => [x.id, x.name[0], x.name[1]])];
  const projOpts = [['all', 'All projects', 'كل المشاريع'], ...D.projects.filter((p) => p.status !== 'Draft').map((p) => [p.id, p.name[0], p.name[1]])];
  const rows = ppl.map((u) => {
    const us = D.user(u); const tot = WEEK_STARTS.reduce((a, _, wi) => { const c = capCell(u, wi); return { A: a.A + (c.util === null ? 0 : c.avail), B: a.B + (c.util === null ? 0 : c.assigned) }; }, { A: 0, B: 0 });
    return `<tr><th scope="row" class="tm-hrow"><div class="row">${UI.avatar(u)}<div><b>${esc(nm(u))}</b><div class="muted">${esc(tt(us.title))}</div></div></div></th>${WEEK_STARTS.map((_, wi) => heatCell(u, wi)).join('')}<td class="tm-havg num">${tot.A ? fmt.pct(tot.B / tot.A) : '—'}</td></tr>`;
  }).join('');
  const foot = `<tr class="tm-hfoot"><th scope="row">${t('Team utilization', 'استخدام الفريق')}</th>${WEEK_STARTS.map((_, wi) => { let A = 0, B = 0; ppl.forEach((u) => { const c = capCell(u, wi); if (c.util !== null) { A += c.avail; B += c.assigned; } }); return `<td class="num">${A ? fmt.pct(B / A) : '—'}</td>`; }).join('')}<td></td></tr>`;
  const kp = `<div class="grid g4 tm-kpis">${UI.kpi(t('Avg utilization', 'متوسط الاستخدام'), sumA ? fmt.pct(sumB / sumA) : '—', { icon: 'chart', delta: t('available weeks only', 'الأسابيع المتاحة فقط'), deltaTone: 'muted' })}${UI.kpi(t('Overloaded person-weeks', 'أسابيع بحمل زائد'), n(over), { icon: 'alert', delta: over ? t('over 100% of capacity', 'أكثر من 100% من السعة') : t('none', 'لا شيء'), deltaTone: over ? 'red' : 'green' })}${UI.kpi(t('Unavailable with work', 'غير متاح مع عمل مجدول'), n(un), { icon: 'calendar', delta: un ? t('needs rescheduling', 'تحتاج إعادة جدولة') : t('none', 'لا شيء'), deltaTone: un ? 'amber' : 'green' })}${UI.kpi(t('People shown', 'الأشخاص المعروضون'), n(ppl.length), { icon: 'users' })}</div>`;
  const body = ppl.length ? `<div class="table-wrap"><table class="tm-heat" aria-label="${t('Capacity heatmap: people by week', 'خريطة السعة: الأشخاص حسب الأسبوع')}"><thead><tr><th scope="col">${t('Person', 'الشخص')}</th>${D.weeks.map((w) => `<th scope="col">${t('Week of ', 'أسبوع ')}${esc(tt(w))}</th>`).join('')}<th scope="col">${t('Avg', 'المتوسط')}</th></tr></thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot></table></div>
    <div class="tm-hlegend"><span class="muted">${t('Utilization = assigned ÷ available', 'الاستخدام = المُسنَد ÷ المتاح')}</span>${[['l1', '< 40%'], ['l2', '40–69%'], ['l3', '70–89%'], ['l4', '90–100%'], ['over', '> 100%']].map(([c, l]) => `<span class="tm-lg"><i class="tm-sw ${c}"></i>${l}</span>`).join('')}<span class="tm-lg"><i class="tm-sw na"></i>${t('Unavailable (capacity 0)', 'غير متاح (سعة 0)')}</span></div>`
    : UI.empty(t('No people match these filters', 'لا أشخاص مطابقون لهذه التصفية'), t('Try another team or project.', 'جرّب فريقاً أو مشروعاً آخر.'), `<button class="btn btn-sm" data-resetf>${t('Clear filters', 'مسح التصفية')}</button>`, 'users');
  const allocRows = ALLOCS.filter((a) => ppl.includes(a.user)).map((a) => `<tr><td><div class="row">${UI.avatar(a.user, 'sm')}<b>${esc(nm(a.user))}</b></div></td><td>${esc(tt(D.project(a.project).name))}</td><td class="num">${a.mode === 'hours' ? t(`${n(a.value)} h / week`, `${n(a.value)} س / أسبوع`) : `${n(a.value)}%`}</td><td class="muted">${dd(a.from)} – ${dd(a.to)}</td><td class="muted">${esc(tt(a.note || ['', '']))}</td><td>${a.seed ? UI.badge(t('In plan', 'ضمن الخطة'), 'gray') : UI.badge(t('New', 'جديد'), 'blue')}</td><td>${a.seed ? '' : `<button class="btn btn-sm btn-ghost btn-icon ap-danger" data-delalloc="${a.id}" aria-label="${esc(t('Remove allocation', 'حذف التخصيص'))}">${ic('trash', 14)}</button>`}</td></tr>`).join('');
  return `${UI.pageHead(t('Workload', 'الأحمال'), t('Capacity vs. assigned work, by person and week', 'السعة مقابل العمل المُسنَد، حسب الشخص والأسبوع'), `${UI.stateSwitcher('tm-wl-box')}<button class="btn btn-dark" data-alloc>${ic('plus', 16)}${t('Allocate work', 'تخصيص عمل')}</button>`)}
  <div class="ap-filters tm-wf" role="group" aria-label="${t('Filters', 'عوامل التصفية')}"><div class="ap-f"><div class="x-select" data-filter="team" data-value="${f.team}" data-options='${stOpts(teamOpts)}' aria-label="${t('Team', 'الفريق')}"></div></div><div class="ap-f"><div class="x-select" data-filter="project" data-value="${f.project}" data-options='${stOpts(projOpts)}' aria-label="${t('Project', 'المشروع')}"></div></div>${f.team !== 'all' || f.project !== 'all' ? `<button class="btn btn-sm btn-ghost" data-resetf>${ic('x', 13)}${t('Clear filters', 'مسح التصفية')}</button>` : ''}</div>
  ${kp}
  <div id="tm-wl-box"><section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Capacity heatmap', 'خريطة السعة')}</h2><div class="sub">${t('Select a cell to see which work contributes to it', 'اختر خلية لترى العمل المساهم فيها')}</div></div></div>${body}</section>
  <section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Allocations', 'التخصيصات')}</h2><div class="sub">${t('Hours per week or % of capacity over a dated range; new ones add to the heatmap', 'ساعات أسبوعياً أو نسبة من السعة لفترة محددة؛ الجديدة تُضاف للخريطة')}</div></div></div>${allocRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>${t('Person', 'الشخص')}</th><th>${t('Project', 'المشروع')}</th><th>${t('Amount', 'الكمية')}</th><th>${t('Dates', 'التواريخ')}</th><th>${t('Note', 'ملاحظة')}</th><th></th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${allocRows}</tbody></table></div>` : `<div class="muted">${t('No allocations for this selection.', 'لا تخصيصات لهذا الاختيار.')}</div>`}</section></div>`;
}
function explainHtml(u, wi) {
  const { items, cell } = contributions(u, wi); const lv = leaveFor(u, wi); const tot = items.reduce((a, b) => a + b.mins, 0);
  const head = cell.util === null
    ? `<div class="tm-ex-h na">${ic('calendar', 16)}<div><b>${t('Unavailable — capacity is 0', 'غير متاح — السعة 0')}</b><div class="muted">${lv ? t(`${tt(lv.type)} ${dd(lv.from)} – ${dd(lv.to)} (approved)`, `${tt(lv.type)} ${dd(lv.from)} – ${dd(lv.to)} (موافق عليها)`) : t('No working hours this week', 'لا ساعات عمل هذا الأسبوع')}</div></div></div>${cell.assigned ? `<div class="banner warn" style="margin:8px 0">${ic('alert', 16)}<div>${t(`${hrs(cell.assigned)} of work is still scheduled on an unavailable week. Reassign or move the dates.`, `ما زال ${hrs(cell.assigned)} من العمل مجدولاً في أسبوع غير متاح. أعد الإسناد أو انقل التواريخ.`)}</div></div>` : ''}`
    : `<div class="tm-ex-h ${cell.util > 1 ? 'over' : ''}">${ic(cell.util > 1 ? 'alert' : 'chart', 16)}<div><b class="num">${fmt.pct(cell.util)}</b> <span class="muted">${hrs(cell.assigned)} ${t('assigned of', 'مُسنَد من')} ${hrs(cell.avail)}</span>${cell.util > 1 ? `<div class="tm-ex-over">${t(`Over by ${hrs(cell.assigned - cell.avail)}`, `زيادة بمقدار ${hrs(cell.assigned - cell.avail)}`)}</div>` : ''}</div></div>`;
  const max = Math.max(...items.map((x) => x.mins), 1);
  return `<div class="tm-ex"><div class="eyebrow" style="padding:6px 4px 0">${esc(nm(u))} · ${t('week of ', 'أسبوع ')}${esc(tt(D.weeks[wi]))}</div>${head}
    <ul class="tm-ex-list">${items.map((x) => `<li><div class="row between"><span class="tm-ex-l">${x.href ? `<a href="#${x.href}" data-close-pop>${esc(x.label)}</a>` : esc(x.label)}${x.isNew ? ` ${UI.badge(t('new', 'جديد'), 'blue')}` : ''}</span><b class="num">${hrs(x.mins)}</b></div><div class="progress"><span style="width:${(x.mins / max) * 100}%"></span></div></li>`).join('') || `<li class="muted">${t('Nothing scheduled.', 'لا شيء مجدول.')}</li>`}</ul>
    <div class="row between tm-ex-f"><span class="muted">${t('Total', 'المجموع')}</span><b class="num">${hrs(tot)}</b></div>
    <button class="btn btn-sm" style="margin-top:8px;width:100%" data-alloc-for="${u}">${ic('plus', 13)}${t('Adjust allocation', 'تعديل التخصيص')}</button></div>`;
}
function rangeVal(d) { if (Array.isArray(d)) return { from: d[0] || '', to: d[1] || '' }; if (d && typeof d === 'object') return { from: d.from || d.start || '', to: d.to || d.end || '' }; return { from: '', to: '' }; }
function allocModal(pre, done) {
  const form = { user: pre || '', project: 'p1', mode: 'hours', value: 8, range: { from: '2026-12-14', to: '2026-12-27' }, note: '' }; let errs = {};
  const prev = () => {
    const r = rangeVal(form.range); const al = { user: form.user, project: form.project, mode: form.mode, value: Number(form.value) || 0, from: r.from, to: r.to };
    if (!form.user || !r.from || !r.to || r.to < r.from || !al.value) return `<div class="muted">${t('Fill person, amount and dates to preview the effect.', 'املأ الشخص والكمية والتواريخ لمعاينة الأثر.')}</div>`;
    return `<ul class="tm-prev">${WEEK_STARTS.map((_, wi) => { const c = capCell(form.user, wi); const m = allocMins(al, wi, c.avail || 2400); const after = c.avail > 0 ? (c.assigned + m) / c.avail : null; const before = c.util; const bad = after !== null && after > 1; return `<li class="${bad ? 'bad' : ''}"><span>${esc(tt(D.weeks[wi]))}</span><span class="num muted">${before === null ? t('Unavailable', 'غير متاح') : fmt.pct(before)} → <b>${after === null ? (m ? t('Unavailable', 'غير متاح') : '—') : fmt.pct(after)}</b></span>${bad ? `<span class="badge b-red">${ic('alert', 10)}${t('overload', 'حمل زائد')}</span>` : after === null && m ? `<span class="badge b-amber">${ic('alert', 10)}${t('no capacity', 'لا سعة')}</span>` : ''}</li>`; }).join('')}</ul>`;
  };
  const body = () => { const r = rangeVal(form.range); return `<div class="tm-form">
    <div class="form-grid"><div class="field"><span class="label">${t('Person', 'الشخص')} <span class="req" aria-hidden="true">*</span></span><div class="x-combobox" data-name="user" data-source="users" data-value="${esc(form.user)}" ${errs.user ? 'data-invalid="true"' : ''}></div>${errLine(errs.user)}</div>
    <div class="field"><span class="label">${t('Project', 'المشروع')} <span class="req" aria-hidden="true">*</span></span><div class="x-combobox" data-name="project" data-source="projects" data-value="${esc(form.project)}"></div></div></div>
    <div class="form-grid"><div class="field"><span class="label">${t('Amount type', 'نوع الكمية')}</span><div class="seg" role="group">${[['hours', t('Hours / week', 'ساعات / أسبوع')], ['pct', t('% of capacity', '% من السعة')]].map(([v, l]) => `<button type="button" data-mode="${v}" aria-pressed="${form.mode === v}">${l}</button>`).join('')}</div></div>
    <div class="field"><span class="label">${form.mode === 'hours' ? t('Hours per week', 'ساعات أسبوعياً') : t('Percent of capacity', 'نسبة من السعة')} <span class="req" aria-hidden="true">*</span></span><div class="x-number" data-name="value" data-value="${form.value}" data-min="0" data-step="${form.mode === 'hours' ? 1 : 5}" ${errs.value ? 'data-invalid="true"' : ''}></div>${errLine(errs.value)}</div></div>
    <div class="field"><span class="label">${t('Dates', 'التواريخ')} <span class="req" aria-hidden="true">*</span></span><div class="x-daterange" data-name="range" data-from="${r.from}" data-to="${r.to}" ${errs.range ? 'data-invalid="true"' : ''}></div>${errLine(errs.range)}</div>
    <div class="field"><label class="label" for="tm-an">${t('Note', 'ملاحظة')}</label><input class="input" id="tm-an" data-name="note" value="${esc(form.note)}"></div>
    <div class="eyebrow" style="margin-top:6px">${t('Effect on utilization', 'الأثر على الاستخدام')}</div><div id="tm-prev">${prev()}</div></div>`; };
  P.modal({ title: t('Allocate work', 'تخصيص عمل'), size: '560px', body: `<div id="tm-abody">${body()}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('check', 16)}${t('Save allocation', 'حفظ التخصيص')}</button>`,
    onMount: (el, close) => {
      const draw = () => { const b = el.querySelector('#tm-abody'); b.innerHTML = body(); P.enhance(b); };
      bindForm(el, form, () => { const p = el.querySelector('#tm-prev'); if (p) p.innerHTML = prev(); });
      el.addEventListener('click', (e) => {
        const m = e.target.closest('[data-mode]'); if (m) { form.mode = m.dataset.mode; form.value = form.mode === 'hours' ? 8 : 25; draw(); return; }
        if (!e.target.closest('[data-ok]')) return;
        errs = {}; const r = rangeVal(form.range);
        if (!form.user) errs.user = t('Choose a person.', 'اختر شخصاً.');
        if (!(Number(form.value) > 0)) errs.value = t('Enter an amount above zero.', 'أدخل كمية أكبر من صفر.'); else if (form.mode === 'pct' && form.value > 100) errs.value = t('A percentage cannot exceed 100.', 'لا يمكن أن تتجاوز النسبة 100.'); else if (form.mode === 'hours' && form.value > 80) errs.value = t('More than 80 hours a week is not realistic.', 'أكثر من 80 ساعة أسبوعياً غير واقعي.');
        if (!r.from || !r.to) errs.range = t('Pick a start and end date.', 'اختر تاريخ بداية ونهاية.'); else if (r.to < r.from) errs.range = t('The end date must be on or after the start date.', 'يجب أن يكون تاريخ النهاية في أو بعد البداية.');
        if (Object.keys(errs).length) { draw(); P.toast(t('Fix the highlighted fields', 'أصلح الحقول المعلّمة'), { tone: 'red', icon: 'alert' }); return; }
        ALLOCS.push({ id: nid(ALLOCS, 'al'), user: form.user, project: form.project, mode: form.mode, value: Number(form.value), from: r.from, to: r.to, note: L(form.note || '—', form.note || '—'), seed: false });
        close(); const worst = Math.max(...WEEK_STARTS.map((_, wi) => capCell(form.user, wi).util || 0));
        P.toast(worst > 1 ? t(`Allocation saved — ${nm(form.user)} is now over capacity`, `حُفظ التخصيص — ${nm(form.user)} تجاوز السعة الآن`) : t('Allocation saved — heatmap updated', 'حُفظ التخصيص — حُدّثت الخريطة'), { tone: worst > 1 ? 'amber' : 'green', icon: worst > 1 ? 'alert' : 'check' }); done && done();
      });
    } });
}
function mountWorkload(root, box, params, redraw) {
  box.addEventListener('change', (e) => { const c = e.target.closest('[data-filter]'); if (!c || !(e instanceof CustomEvent)) return; P.setQuery({ [c.dataset.filter]: ctlVal(e) === 'all' ? '' : ctlVal(e) }); redraw(); });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-resetf]')) { P.setQuery({ team: '', project: '' }); redraw(); return; }
    if (e.target.closest('[data-alloc]')) { allocModal('', redraw); return; }
    const ex = e.target.closest('[data-explain]');
    if (ex) { const u = ex.dataset.u, wi = +ex.dataset.w; P.popover(ex, explainHtml(u, wi), { width: '320px', onMount: (el, close) => { P.on(el, 'click', '[data-alloc-for]', (ev, b) => { close(); allocModal(b.dataset.allocFor, redraw); }); P.on(el, 'click', '[data-close-pop]', () => close()); } }); return; }
    const del = e.target.closest('[data-delalloc]'); if (del) { const i = ALLOCS.findIndex((a) => a.id === del.dataset.delalloc); if (i >= 0) { ALLOCS.splice(i, 1); P.toast(t('Allocation removed', 'تم حذف التخصيص'), { icon: 'trash' }); redraw(); } }
  });
}
reg('/workload', { title: ['Workload', 'الأحمال'], nav: 'time', subnav: 'time', roles: ['owner', 'executive', 'manager', 'lead'], view: workloadView, mount: mountWorkload });

/* =========================================================
   /organization/schedules
   ========================================================= */
const SE = { open: null, draft: null, errs: {} };
function orgClock() { return new Intl.DateTimeFormat(P.state.lang === 'ar' ? 'ar-EG' : 'en-US', { timeZone: tzName(), weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(P.now()); }
function offsetLabel() { const m = tzOffset(tzName(), P.now()); const s = m >= 0 ? '+' : '−'; const a = Math.abs(m); return `UTC${s}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`; }
const countWorking = (uid, from, to) => { const s = userSched(uid); let c = 0; for (let d = from; d <= to; d = addDays(d, 1)) { const idx = (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7; if (s.hours[idx] > 0 && !D.holidays.some((h) => h.date === d)) c++; } return c; };
function schedCard(s) {
  const open = SE.open === s.id; const dr = open ? SE.draft : s; const tot = schedTotal(dr);
  const strip = `<ol class="tm-wk" aria-label="${t('Weekly hours', 'الساعات الأسبوعية')}">${WD.map(([en, ar], i) => `<li class="${Number(dr.hours[i]) === 0 ? 'off' : ''}"><span>${t(en, ar)}</span><b class="num">${Number(dr.hours[i]) ? n(Number(dr.hours[i])) : '—'}</b></li>`).join('')}</ol>`;
  const editor = open ? `<div class="tm-sedit"><div class="form-grid"><div class="field"><label class="label" for="tm-sn">${t('Name (English)', 'الاسم (إنجليزي)')}</label><input class="input" id="tm-sn" data-sd="name.0" value="${esc(dr.name[0])}"></div><div class="field"><label class="label" for="tm-sna">${t('Name (Arabic)', 'الاسم (عربي)')}</label><input class="input" id="tm-sna" dir="rtl" data-sd="name.1" value="${esc(dr.name[1])}"></div></div>
    <div class="tm-hours" role="group" aria-label="${t('Hours per weekday', 'الساعات لكل يوم')}">${WD.map(([en, ar], i) => `<div class="field"><span class="label">${t(en, ar)}</span><div class="x-number" data-sd="hours.${i}" data-value="${dr.hours[i]}" data-min="0" data-step="0.5"></div></div>`).join('')}</div>
    ${SE.errs.name ? errLine(SE.errs.name) : ''}${tot === 0 ? `<div class="banner warn">${ic('alert', 16)}<div>${t('No working days: members on this schedule become “Unavailable” in Workload.', 'لا أيام عمل: يصبح أعضاء هذا الجدول «غير متاحين» في الأحمال.')}</div></div>` : ''}
    <div class="row between wrap tm-sact"><span class="muted">${t('Weekly capacity', 'السعة الأسبوعية')}: <b class="num">${hrs(tot * 60)}</b> = ${n(tot * 60)} ${t('min', 'د')}</span><div class="row"><button class="btn" data-sc-cancel>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-sc-save>${ic('check', 16)}${t('Save schedule', 'حفظ الجدول')}</button></div></div></div>` : '';
  return `<article class="card tm-card tm-sched ${open ? 'is-open' : ''}" data-id="${s.id}"><div class="row between wrap"><div><div class="row wrap gap-sm"><h3 class="h3">${esc(tt(dr.name))}</h3>${s.def ? UI.badge(t('Default', 'الافتراضي'), 'dark') : ''}${s.period ? UI.badge(t(`Seasonal ${dd(s.period.from)} – ${dd(s.period.to)}`, `موسمي ${dd(s.period.from)} – ${dd(s.period.to)}`), 'violet') : ''}</div><div class="muted">${t(`${hrs(tot * 60)} per week`, `${hrs(tot * 60)} أسبوعياً`)} · ${t(`${n(schedMembers(s))} members`, `${n(schedMembers(s))} عضو`)}</div></div>
    <div class="row">${open ? '' : `<button class="btn btn-sm" data-sc-edit="${s.id}">${ic('edit', 14)}${t('Edit hours', 'تعديل الساعات')}</button>`}${!s.def ? `<button class="btn btn-sm btn-ghost" data-sc-def="${s.id}">${t('Make default', 'جعله افتراضياً')}</button><button class="btn btn-sm btn-ghost btn-icon ap-danger" data-sc-del="${s.id}" aria-label="${esc(t('Delete schedule', 'حذف الجدول'))}">${ic('trash', 14)}</button>` : ''}</div></div>${strip}${editor}</article>`;
}
function schedulesView() {
  const org = D.org(P.state.orgId);
  const tzCard = `<section class="card tm-card tm-tz"><div class="row between wrap"><div class="row"><span class="ap-tico">${ic('globe', 18)}</span><div><h2 class="h3">${t('Organization timezone', 'المنطقة الزمنية للمؤسسة')}</h2><div class="muted">${esc(tt(org.name))}</div></div></div><div class="tm-tz-v"><b>${esc(org.tz)}</b><span class="badge">${offsetLabel()}</span><span class="muted">${t('now ', 'الآن ')}${orgClock()}</span></div></div>
    <p class="ap-p" style="margin:12px 0 0">${t('Schedules, holidays, leave and deadlines are all evaluated in this timezone, so a “9:00” working day means the same moment for everyone. Members elsewhere see times converted to their own zone; stored values stay in UTC. The week starts on Monday.', 'تُقيَّم الجداول والعطلات والإجازات والمواعيد كلها بهذه المنطقة، فيعني يوم عمل «9:00» اللحظة نفسها للجميع. يرى الأعضاء في مناطق أخرى الأوقات محوّلة لمنطقتهم؛ وتبقى القيم المخزنة بالتوقيت العالمي. يبدأ الأسبوع يوم الإثنين.')}</p></section>`;
  const hol = [...D.holidays].sort((a, b) => (a.date < b.date ? -1 : 1));
  const lv = [...D.leave].sort((a, b) => (a.from < b.from ? -1 : 1));
  return `${UI.pageHead(t('Work schedules', 'جداول العمل'), t('Weekly hours, holidays and leave define each person’s capacity', 'الساعات الأسبوعية والعطلات والإجازات تحدد سعة كل شخص'), UI.stateSwitcher('tm-sch-box'))}
  ${tzCard}
  <div id="tm-sch-box">
    <section class="card tm-card mt"><div class="card-head"><div><h2 class="h3">${t('Work schedules', 'جداول العمل')}</h2><div class="sub">${t('Hours per weekday. A day with 0 hours is non-working.', 'ساعات كل يوم. اليوم بصفر ساعات غير عمل.')}</div></div><button class="btn btn-sm btn-dark" data-sc-new>${ic('plus', 14)}${t('New schedule', 'جدول جديد')}</button></div><div class="tm-scheds">${SCHEDS.map(schedCard).join('')}</div></section>
    <div class="grid g2 mt">
      <section class="card tm-card"><div class="card-head"><div><h2 class="h3">${t('Holidays', 'العطلات الرسمية')}</h2><div class="sub">${t('Removed from everyone’s capacity', 'تُخصم من سعة الجميع')}</div></div><button class="btn btn-sm" data-hol-new>${ic('plus', 14)}${t('Add holiday', 'إضافة عطلة')}</button></div>
        ${hol.length ? `<ul class="tm-hol">${hol.map((h) => `<li><span class="tm-hdate"><b class="num">${dayNum(h.date)}</b><span>${fmt.date(h.date, { month: 'short', timeZone: 'UTC' })}</span></span><div><b>${esc(tt(h.name))}</b><div class="muted">${fmt.date(h.date, { weekday: 'long', year: 'numeric', timeZone: 'UTC' })}${h.yearly ? ' · ' + t('every year', 'كل عام') : ''}</div></div><button class="btn btn-sm btn-ghost btn-icon ap-danger" data-hol-del="${h.date}" aria-label="${esc(t('Remove holiday', 'حذف العطلة'))}">${ic('trash', 14)}</button></li>`).join('')}</ul>` : `<div class="muted">${t('No holidays yet.', 'لا عطلات بعد.')}</div>`}</section>
      <section class="card tm-card"><div class="card-head"><div><h2 class="h3">${t('Leave periods', 'فترات الإجازة')}</h2><div class="sub">${t('Approved leave sets capacity to 0 for those days', 'الإجازة المعتمدة تجعل السعة 0 لتلك الأيام')}</div></div><button class="btn btn-sm" data-leave-new>${ic('plus', 14)}${t('Request leave', 'طلب إجازة')}</button></div>
        ${lv.length ? `<ul class="tm-leave-l">${lv.map((l, i) => `<li><div class="row">${UI.avatar(l.user, 'sm')}<div style="flex:1;min-width:0"><b>${esc(nm(l.user))}</b> <span class="muted">· ${esc(tt(l.type))}</span><div class="muted">${dd(l.from)} – ${dd(l.to)} · ${t(`${n(countWorking(l.user, l.from, l.to))} working days`, `${n(countWorking(l.user, l.from, l.to))} أيام عمل`)}${l.reason ? ' · ' + esc(tt(l.reason)) : ''}</div></div>${UI.status(l.status)}</div>${l.status === 'Pending' ? `<div class="row tm-lact"><button class="btn btn-sm btn-dark" data-leave-ok="${i}">${ic('check', 13)}${t('Approve', 'موافقة')}</button><button class="btn btn-sm" data-leave-no="${i}">${t('Reject', 'رفض')}</button></div>` : ''}${l.status === 'Approved' ? `<div class="hint tm-cap">${ic('chart', 11)}${t('Counts as 0 capacity — shown as “Unavailable” in ', 'تُحتسب سعة 0 — تظهر «غير متاح» في ')}<a href="#/workload"><b>${t('Workload', 'الأحمال')}</b></a></div>` : ''}</li>`).join('')}</ul>` : `<div class="muted">${t('No leave recorded.', 'لا إجازات مسجّلة.')}</div>`}</section>
    </div>
  </div>`;
}
function setSD(path, v) { const ks = path.split('.'); const o = ks.slice(0, -1).reduce((a, k) => a[k], SE.draft); o[ks[ks.length - 1]] = v; }
function holModal(done) {
  const form = { en: '', ar: '', date: '', yearly: true }; let errs = {};
  P.modal({ title: t('Add holiday', 'إضافة عطلة'), size: '480px', body: '<div id="tm-hb"></div>', foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('check', 16)}${t('Add holiday', 'إضافة العطلة')}</button>`,
    onMount: (el, close) => {
      const draw = () => { const b = el.querySelector('#tm-hb'); b.innerHTML = `<div class="tm-form"><div class="form-grid"><div class="field"><label class="label" for="tm-h1">${t('Name (English)', 'الاسم (إنجليزي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="tm-h1" data-name="en" value="${esc(form.en)}" ${errs.en ? 'aria-invalid="true"' : ''}>${errLine(errs.en)}</div><div class="field"><label class="label" for="tm-h2">${t('Name (Arabic)', 'الاسم (عربي)')} <span class="req" aria-hidden="true">*</span></label><input class="input" id="tm-h2" dir="rtl" data-name="ar" value="${esc(form.ar)}" ${errs.ar ? 'aria-invalid="true"' : ''}>${errLine(errs.ar)}</div></div><div class="field"><span class="label">${t('Date', 'التاريخ')} <span class="req" aria-hidden="true">*</span></span><div class="x-date" data-name="date" data-value="${form.date}" ${errs.date ? 'data-invalid="true"' : ''}></div>${errLine(errs.date)}</div><label class="x-switch"><input type="checkbox" data-name="yearly" ${form.yearly ? 'checked' : ''}> <span>${t('Repeats every year', 'تتكرر كل عام')}</span></label></div>`; P.enhance(b); };
      draw(); bindForm(el, form);
      el.querySelector('[data-ok]').addEventListener('click', () => {
        errs = {}; if (!form.en.trim()) errs.en = t('Required.', 'مطلوب.'); if (!form.ar.trim()) errs.ar = t('Required.', 'مطلوب.'); if (!form.date) errs.date = t('Pick a date.', 'اختر تاريخاً.'); else if (D.holidays.some((h) => h.date === form.date)) errs.date = t('A holiday already exists on this date.', 'توجد عطلة بالفعل في هذا التاريخ.');
        if (Object.keys(errs).length) { draw(); return; }
        D.holidays.push({ date: form.date, name: L(form.en.trim(), form.ar.trim()), yearly: !!form.yearly }); close(); P.toast(t('Holiday added — capacity reduced for that day', 'أُضيفت العطلة — خُفضت السعة لذلك اليوم'), { tone: 'green' }); done();
      });
    } });
}
function leaveModal(done) {
  const form = { user: me().id, type: 'Annual leave', range: { from: '', to: '' }, reason: '' }; let errs = {};
  const types = [['Annual leave', 'Annual leave', 'إجازة سنوية'], ['Sick leave', 'Sick leave', 'إجازة مرضية'], ['Unpaid leave', 'Unpaid leave', 'إجازة بدون راتب'], ['Other', 'Other', 'أخرى']];
  P.modal({ title: t('Request leave', 'طلب إجازة'), size: '520px', body: '<div id="tm-lb"></div>', foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('send', 16)}${t('Send for approval', 'إرسال للموافقة')}</button>`,
    onMount: (el, close) => {
      const draw = () => { const b = el.querySelector('#tm-lb'); const r = rangeVal(form.range); b.innerHTML = `<div class="tm-form"><div class="form-grid"><div class="field"><span class="label">${t('Member', 'العضو')}</span><div class="x-combobox" data-name="user" data-source="users" data-value="${esc(form.user)}"></div></div><div class="field"><span class="label">${t('Type', 'النوع')}</span><div class="x-select" data-name="type" data-value="${form.type}" data-options='${stOpts(types)}'></div></div></div><div class="field"><span class="label">${t('Dates', 'التواريخ')} <span class="req" aria-hidden="true">*</span></span><div class="x-daterange" data-name="range" data-from="${r.from}" data-to="${r.to}" ${errs.range ? 'data-invalid="true"' : ''}></div>${errLine(errs.range)}</div><div class="field"><label class="label" for="tm-lr">${t('Reason', 'السبب')}</label><input class="input" id="tm-lr" data-name="reason" value="${esc(form.reason)}"></div></div>`; P.enhance(b); };
      draw(); bindForm(el, form);
      el.querySelector('[data-ok]').addEventListener('click', () => {
        errs = {}; const r = rangeVal(form.range);
        if (!r.from || !r.to) errs.range = t('Pick a start and end date.', 'اختر تاريخ بداية ونهاية.'); else if (r.to < r.from) errs.range = t('The end date must be on or after the start date.', 'يجب أن يكون تاريخ النهاية في أو بعد البداية.');
        else { const clash = D.leave.find((l) => l.user === form.user && l.status !== 'Rejected' && l.from <= r.to && l.to >= r.from); if (clash) errs.range = t(`Overlaps existing leave ${dd(clash.from)} – ${dd(clash.to)}.`, `يتداخل مع إجازة قائمة ${dd(clash.from)} – ${dd(clash.to)}.`); }
        if (Object.keys(errs).length) { draw(); return; }
        const ty = types.find((x) => x[0] === form.type);
        D.leave.push({ user: form.user, from: r.from, to: r.to, type: L(ty[1], ty[2]), status: 'Pending', reason: form.reason ? L(form.reason, form.reason) : null }); close();
        P.toast(t(`Leave request sent to ${nm(manager(form.user))}`, `أُرسل طلب الإجازة إلى ${nm(manager(form.user))}`), { tone: 'green', icon: 'send' }); done();
      });
    } });
}
function mountSchedules(root, box, params, redraw) {
  box.addEventListener('input', (e) => { const el = e.target; if (el.matches && el.matches('input[data-sd]')) { setSD(el.dataset.sd, el.value); const h = box.querySelector('.tm-sched.is-open h3'); if (h) h.textContent = tt(SE.draft.name); } });
  box.addEventListener('change', (e) => {
    if (!(e instanceof CustomEvent)) return; const c = e.target.closest('[data-sd]'); if (!c) return;
    setSD(c.dataset.sd, Number(ctlVal(e)) || 0);
    const card = box.querySelector('.tm-sched.is-open'); if (!card) return; const tot = schedTotal(SE.draft);
    card.querySelectorAll('.tm-wk li').forEach((li, i) => { const v = Number(SE.draft.hours[i]); li.classList.toggle('off', !v); li.querySelector('b').textContent = v ? n(v) : '—'; });
    const b = card.querySelector('.tm-sact .muted'); if (b) b.innerHTML = `${t('Weekly capacity', 'السعة الأسبوعية')}: <b class="num">${hrs(tot * 60)}</b> = ${n(tot * 60)} ${t('min', 'د')}`;
  });
  box.addEventListener('click', (e) => {
    const c = (s) => e.target.closest(s); let b;
    if ((b = c('[data-sc-edit]'))) { const s = SCHEDS.find((x) => x.id === b.dataset.scEdit); SE.open = s.id; SE.draft = clone({ name: s.name, hours: s.hours }); SE.errs = {}; redraw(); return; }
    if (c('[data-sc-cancel]')) { SE.open = null; redraw(); return; }
    if (c('[data-sc-save]')) {
      if (!SE.draft.name[0].trim() || !SE.draft.name[1].trim()) { SE.errs.name = t('Name the schedule in both languages.', 'سمِّ الجدول باللغتين.'); redraw(); return; }
      const s = SCHEDS.find((x) => x.id === SE.open); s.name = clone(SE.draft.name); s.hours = SE.draft.hours.map(Number); SE.open = null; SE.errs = {};
      P.toast(t('Schedule saved — capacity recalculated', 'حُفظ الجدول — أُعيد احتساب السعة'), { tone: 'green' }); redraw(); return;
    }
    if (c('[data-sc-new]')) { const s = { id: nid(SCHEDS, 'sc'), name: L('New schedule', 'جدول جديد'), hours: [8, 8, 8, 8, 0, 0, 8], def: false, period: null, test: () => false }; SCHEDS.push(s); SE.open = s.id; SE.draft = clone({ name: s.name, hours: s.hours }); SE.errs = {}; P.toast(t('Schedule created — set its hours', 'أُنشئ الجدول — حدّد ساعاته'), { icon: 'plus' }); redraw(); return; }
    if ((b = c('[data-sc-def]'))) { SCHEDS.forEach((s) => { s.def = s.id === b.dataset.scDef; }); P.toast(t('Default schedule changed', 'تم تغيير الجدول الافتراضي'), { tone: 'green' }); redraw(); return; }
    if ((b = c('[data-sc-del]'))) { const s = SCHEDS.find((x) => x.id === b.dataset.scDel); P.confirm({ title: t('Delete this schedule?', 'حذف هذا الجدول؟'), text: t(`Members on “${tt(s.name)}” fall back to the default schedule.`, `يعود أعضاء «${tt(s.name)}» إلى الجدول الافتراضي.`), confirm: t('Delete', 'حذف'), danger: true, onConfirm: () => { SCHEDS.splice(SCHEDS.indexOf(s), 1); P.toast(t('Schedule deleted', 'تم حذف الجدول'), { icon: 'trash' }); redraw(); } }); return; }
    if (c('[data-hol-new]')) { holModal(redraw); return; }
    if ((b = c('[data-hol-del]'))) { const i = D.holidays.findIndex((h) => h.date === b.dataset.holDel); if (i >= 0) { D.holidays.splice(i, 1); P.toast(t('Holiday removed', 'حُذفت العطلة'), { icon: 'trash' }); redraw(); } return; }
    if (c('[data-leave-new]')) { leaveModal(redraw); return; }
    if ((b = c('[data-leave-ok]'))) { const l = [...D.leave].sort((a, z) => (a.from < z.from ? -1 : 1))[+b.dataset.leaveOk]; l.status = 'Approved'; P.toast(t(`Leave approved for ${nm(l.user)}`, `اعتُمدت إجازة ${nm(l.user)}`), { tone: 'green' }); redraw(); return; }
    if ((b = c('[data-leave-no]'))) { const l = [...D.leave].sort((a, z) => (a.from < z.from ? -1 : 1))[+b.dataset.leaveNo]; l.status = 'Rejected'; P.toast(t('Leave rejected', 'رُفضت الإجازة'), { icon: 'x' }); redraw(); }
  });
}
reg('/organization/schedules', { title: ['Work schedules', 'جداول العمل'], nav: 'time', subnav: 'time', roles: ['owner', 'executive', 'manager'], view: schedulesView, mount: mountSchedules });
