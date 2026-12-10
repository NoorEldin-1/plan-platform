/* =========================================================
   30-projects — Projects list, wizard, project workspace views, task detail
   Prefix: pj-   (see 30-projects.css)
   ========================================================= */
const P = PLAN, D = P.data, T = P.t, U = P.ui, esc = P.esc, F = P.fmt, ic = P.icon;
const $ = P.$, $$ = P.$$, on = P.on;
const L = (x) => (Array.isArray(x) ? P.tt(x) : x == null ? '' : x);
const TODAY = '2026-12-10';
const nowISO = () => P.now().toISOString();
const uname = (id) => { const u = D.user(id); return u ? L(u.name) : '—'; };
const pn = (p) => L(p.name);
const dshort = (d) => (d ? F.date(d, { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—');
const dlong = (d) => (d ? F.date(d, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—');
const dtime = (d) => F.date(d, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
const money = (n, cur) => F.money(n, cur || 'EGP');
const sl = (s) => T(s, (D.statusMeta[s] || {}).ar || s);
const PRIO = { Low: 'منخفضة', Normal: 'عادية', High: 'عالية', Urgent: 'عاجلة' };
const pl = (p) => T(p, PRIO[p] || p);
const HEALTH = { 'On Track': ['green', 'على المسار'], 'At Risk': ['amber', 'في خطر'], 'Off Track': ['red', 'خارج المسار'] };
const healthBadge = (h, manual) => U.badge(esc(T(h, HEALTH[h][1])) + (manual ? ` ${ic('edit', 11)}` : ''), HEALTH[h][0], true);
const tone2 = (s) => (D.statusMeta[s] || { c: 'gray' }).c;
const TIPS = (txt) => { const id = P.uid('tip'); return `<span class="pj-tip"><button type="button" class="pj-tipbtn" aria-label="${esc(T('How is this calculated?', 'كيف تُحسب؟'))}" aria-describedby="${id}">${ic('info', 14)}</button><span class="pj-tipbox" id="${id}" role="tooltip">${txt}</span></span>`; };
const arList = (a) => a.join(T(', ', '، '));

/* ---------- roles & permissions ---------- */
const ROLE = () => D.roles.find((r) => r.id === P.state.role) || D.roles[0];
const has = (perm) => { const ps = ROLE().perms; return ps.includes('*') || ps.includes(perm) || (perm.startsWith('task.') && ps.includes('project.manage')); };
const isMgr = () => has('project.manage');
const canBudget = () => ['owner', 'executive', 'manager'].includes(P.state.role);
const PROJ_ROLES = ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing'];

/* ---------- in-memory UI state (module scope) ---------- */
const S = {
  fq: {}, sel: new Set(), views: {}, hist: {}, prev: { t104: 'In Progress' }, stale: {}, acDone: {}, attach: {}, timers: {},
  wip: { 'In Progress': 4, 'In Review': 1, 'Pending Approval': 3 },
  sprintOf: { t101: 's13', t102: 's14', t103: 's14', t104: 's14', t107: 's14', t108: 's14', t109: 's14', t110: 's14' },
  pts: { t101: 8, t102: 8, t103: 5, t104: 8, t105: 3, t106: 5, t107: 3, t108: 5, t109: 2, t110: 2 },
  order: {}, override: {}, deliv: {}, roles: {}, policy: {}, share: {}, threshold: {}, fileVers: {}, tlZoom: 'day', wiz: null, group: {},
  crImpact: { cr1: [['Checkout flow', 'Guest session service'], ['تدفق الدفع', 'خدمة جلسة الضيف']] }, draftComment: '', risksCell: null,
};
const ACDEF = { t102: [['Login works with OAuth and email', 'تسجيل الدخول يعمل بـOAuth والبريد'], ['Suspended members are rejected', 'رفض الأعضاء الموقوفين'], ['Login events are audited', 'تدقيق أحداث الدخول']], t108: [['All WCAG 2.2 AA failures fixed', 'إصلاح كل إخفاقات WCAG 2.2 AA'], ['Audit report attached', 'إرفاق تقرير التدقيق']] };
const AC = (id) => D.acceptance[id] || ACDEF[id] || [];
const acDone = (id) => (S.acDone[id] ||= AC(id).map(() => id === 't103'));
S.attach = {
  t103: [{ name: 'checkout-v3.fig', fileId: 'f1', versions: 3, size: 18400000, type: 'design', deliverable: true }, { name: 'checkout-rtl.png', versions: 1, size: 2400000, type: 'image', deliverable: true }],
  t102: [{ name: 'api-contract.yaml', fileId: 'f3', versions: 5, size: 64000, type: 'code', deliverable: false }],
  t108: [],
};
const attach = (id) => (S.attach[id] ||= []);
const reqDeliv = (tk) => (tk.tags.includes('design') || tk.tags.includes('a11y') ? 1 : 0);

/* archived demo project (so the Archived filter / read-only badge have data) */
if (!D.project('p7')) D.projects.push({ id: 'p7', code: 'INT', name: ['Legacy Intranet', 'الشبكة الداخلية القديمة'], client: ['Internal', 'داخلي'], owner: 'u2', dept: 'd2', status: 'Archived', health: 'On Track', start: '2025-02-01', target: '2025-08-30', budget: 120000, spent: 118000, currency: 'EGP', members: ['u2', 'u1'], visibility: 'org', objective: ['Retire the old intranet.', 'إيقاف الشبكة الداخلية القديمة.'] });

/* ---------- nav + subnav ---------- */
P.navItem({ id: 'projects', icon: 'folder', label: ['Projects', 'المشاريع'], href: '/projects', group: 'work', order: 20 });
const SUBS = [['overview', 'Overview', 'نظرة عامة'], ['board', 'Board', 'اللوحة'], ['list', 'List', 'القائمة'], ['calendar', 'Calendar', 'التقويم'], ['timeline', 'Timeline', 'الجدول الزمني'], ['sprints', 'Sprints', 'السبرنتات'], ['backlog', 'Backlog', 'المتأخرات'], ['risks', 'Risks', 'المخاطر'], ['budget', 'Budget', 'الميزانية'], ['files', 'Files', 'الملفات'], ['settings', 'Settings', 'الإعدادات']];
function projectSubnav() {
  const path = location.hash.slice(1).split('?')[0];
  let id, m = path.match(/^\/projects\/([^/]+)\//);
  if (m) id = m[1]; else if ((m = path.match(/^\/tasks\/([^/]+)/))) { const tk = D.task(m[1]); id = tk && tk.project; }
  if (!id || id === 'new') return [];
  return SUBS.map(([k, en, ar]) => [`/projects/${id}/${k}`, [en, ar]]);
}
P.subnavs.project = projectSubnav;

/* ---------- task helpers ---------- */
const ptasks = (pid) => D.tasks.filter((x) => x.project === pid);
const children = (id) => D.tasks.filter((x) => x.parent === id);
const isLeaf = (x) => !children(x.id).length;
const isOverdue = (x) => x.due && x.due < TODAY && !['Completed', 'Cancelled'].includes(x.status);
const progressOf = (pid) => { const el = ptasks(pid).filter((x) => isLeaf(x) && x.status !== 'Cancelled'); const done = el.filter((x) => x.status === 'Completed').length; return { done, total: el.length, ratio: el.length ? done / el.length : null }; };
const pctText = (r) => (r == null ? '—' : F.pct(r));
const blockersOf = (id) => D.dependencies.filter((d) => d[1] === id).map((d) => D.task(d[0])).filter(Boolean);
const blockedBy = (id) => D.dependencies.filter((d) => d[0] === id).map((d) => D.task(d[1])).filter(Boolean);
const pts = (tk) => S.pts[tk.id] ?? Math.max(1, Math.min(13, Math.round(tk.estimate / 180)));
const approvalFor = (tk) => D.approvals.filter((a) => a.resource[0] === 'task' && a.resource[1] === tk.id).sort((a, b) => (a.created < b.created ? 1 : -1))[0];
const usedRatio = (p) => (p.budget ? p.spent / p.budget : null);
const budgetLines = (p) => D.budgetLines[p.id] || (p.budget ? [['Total budget', 'إجمالي الميزانية', p.budget, p.spent]] : []);
const openRisks = (pid) => D.risks.filter((r) => r.project === pid && r.status === 'Open');
const rScore = (r) => r.probability * r.impact;
const zone = (s) => (s >= 15 ? 'high' : s >= 8 ? 'med' : 'low');
const mem = (p) => D.users.filter((u) => p.members.includes(u.id));

function signals(p) {
  const out = []; const od = ptasks(p.id).filter(isOverdue).length; const ms = D.milestones.filter((m) => m.project === p.id && m.status === 'At Risk');
  if (ms.length) out.push([`${ms.length} milestone(s) at risk`, `${ms.length} معلم في خطر`]);
  if (od) out.push([`${od} overdue task(s)`, `${od} مهمة متأخرة`]);
  const u = usedRatio(p); if (u != null && u >= 0.9) out.push([`Budget ${Math.round(u * 100)}% used`, `تم صرف ${Math.round(u * 100)}% من الميزانية`]);
  if (p.target < TODAY && !['Delivered', 'Archived'].includes(p.status)) out.push(['Target date has passed', 'تجاوز تاريخ التسليم المستهدف']);
  return out;
}
const healthOf = (p) => (S.override[p.id] ? S.override[p.id].value : p.health);
const atRisk = (p) => !['Delivered', 'Archived'].includes(p.status) && (healthOf(p) !== 'On Track' || (usedRatio(p) || 0) >= 0.9);

/* ---------- generic UI helpers ---------- */
function menu(anchor, items, pick) {
  const body = items.map((i) => (i.sep ? '<div class="divider" style="margin:6px 0"></div>' : `<button type="button" class="menu-item pj-mi ${i.disabled ? 'is-off' : ''} ${i.danger ? 'is-danger' : ''}" role="menuitem" data-id="${esc(i.id)}" ${i.disabled ? 'aria-disabled="true"' : ''}>${i.icon ? ic(i.icon, 16) : ''}<span>${i.label}</span>${i.hint ? `<small class="muted pj-mi-hint">${i.hint}</small>` : ''}</button>`)).join('');
  return P.popover(anchor, `<div role="menu" class="pj-menu">${body}</div>`, {
    onMount: (el, close) => {
      const its = $$('.pj-mi', el); its[0] && its[0].focus();
      el.addEventListener('keydown', (e) => {
        const i = its.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); its[(i + 1) % its.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); its[(i - 1 + its.length) % its.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); } else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
        else if (e.key === 'Tab') close();
      });
      el.addEventListener('click', (e) => { const b = e.target.closest('.pj-mi'); if (!b) return; close(); if (document.body.contains(anchor)) anchor.focus(); pick(b.dataset.id, b); });
    },
  });
}
/* live-collect values of native inputs and x-* controls inside a root */
function track(root, v = {}, cb) {
  const h = (e) => {
    const c = e.target.closest && e.target.closest('[data-name]'); let n, val;
    if (c && e instanceof CustomEvent) { n = c.dataset.name; val = e.detail; }
    else if (!c && e.target.name) { n = e.target.name; val = e.target.type === 'checkbox' ? e.target.checked : e.target.value; }
    else return;
    v[n] = val; cb && cb(n, val, e);
  };
  root.addEventListener('change', h); root.addEventListener('input', h);
  return v;
}
const field = (label, control, o = {}) => U.field(label, control, o);
const sel = (name, opts, cur, attrs = '') => `<select class="select" name="${name}" ${attrs}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const userOpts = (ids, blank) => (blank ? [['', blank]] : []).concat(ids.map((id) => [id, uname(id)]));
const notFound = (what) => U.empty(T(`${what || 'Project'} not found`, 'غير موجود'), T('It may have been removed or you may not have access.', 'ربما حُذف أو ليس لديك صلاحية.'), `<a class="btn btn-dark" href="#/projects">${T('Back to projects', 'العودة للمشاريع')}</a>`, 'folder');
const roBanner = (p) => (p.status === 'Archived' ? `<div class="banner warn pj-ro" role="status">${ic('lock', 18)}<div><b>${T('Archived — read-only', 'مؤرشف — للقراءة فقط')}</b><div>${T('Nothing in this project can be changed. An owner can restore it from Settings.', 'لا يمكن تعديل أي شيء في هذا المشروع. يمكن للمالك استعادته من الإعدادات.')}</div></div></div>` : '');
const readOnly = (p) => p && p.status === 'Archived';
function roGuard(p) { if (readOnly(p)) { P.toast(esc(T('This project is archived and read-only.', 'هذا المشروع مؤرشف للقراءة فقط.')), { tone: 'amber', icon: 'lock' }); return true; } return false; }
const needMgr = () => { if (!isMgr()) { P.toast(esc(T('Your role cannot do this (needs project.manage).', 'دورك لا يسمح بهذا (يتطلب project.manage).')), { tone: 'red', icon: 'lock' }); return true; } return false; };

function pjHead(p, title, sub = '', actions = '') {
  return U.pageHead(esc(title), sub, actions, `<a href="#/projects">${T('Projects', 'المشاريع')}</a>${ic('chevRight', 12, 'class="flip"')}<a href="#/projects/${p.id}/overview">${esc(pn(p))}</a><span class="pj-code mono">${p.code}</span>${p.status === 'Archived' ? U.badge(ic('lock', 11) + T('Read-only', 'قراءة فقط'), 'gray') : ''}`);
}
function projPage(path, title, def) {
  P.page(path, {
    title, nav: 'projects', subnav: projectSubnav, roles: def.roles || PROJ_ROLES,
    render(params, q) { const p = D.project(params.id); if (!p) return notFound(); return roBanner(p) + def.render(p, q, params); },
    mount(root, params, q) { const p = D.project(params.id); p && def.mount && def.mount(root, p, q, params); },
  });
}
const stateWrap = (id, inner) => `<div id="${id}">${inner}</div>`;

/* =========================================================
   Task state machine — ONE function used by board DnD, keyboard menu,
   list inline edit, bulk and the task detail page.
   ========================================================= */
function permFor(from, to) {
  if (to === 'Rejected') return 'approval.decide';
  if (to === 'Cancelled') return 'task.assign';
  if (from === 'Pending Approval') return 'approval.decide';
  if (from === 'Completed') return 'project.manage';
  if (from === 'Backlog') return 'task.assign';
  if (from === 'Submitted' || from === 'In Review') return 'task.review';
  if (to === 'Submitted') return 'task.submit';
  return 'task.update';
}
function guard(tk, to) {
  const p = D.project(tk.project), from = tk.status;
  const fail = (code, en, ar) => ({ ok: false, code, msg: [en, ar] });
  if (readOnly(p)) return fail('readonly', 'The project is archived and read-only.', 'المشروع مؤرشف للقراءة فقط.');
  if (S.stale[tk.id]) return fail('conflict', `Conflict (409): ${tk.key} changed since you opened it. Refresh before moving it.`, `تعارض (409): تغيّرت ${tk.key} منذ فتحتها. حدّث الصفحة قبل نقلها.`);
  if (to === from) return fail('same', `${tk.key} is already “${from}”.`, `${tk.key} بالفعل في حالة «${sl(from)}».`);
  const allowed = D.transitions[from] || [];
  if (!allowed.includes(to)) return fail('illegal', `“${from}” cannot move directly to “${to}”. Allowed next: ${allowed.length ? allowed.join(', ') : 'none (terminal state)'}.`, `لا يمكن النقل مباشرة من «${sl(from)}» إلى «${sl(to)}». المسموح: ${allowed.length ? arList(allowed.map(sl)) : 'لا شيء (حالة نهائية)'}.`);
  const perm = permFor(from, to);
  if (!has(perm)) return fail('role', `Your role (${L(ROLE().label)}) can't make this move — it needs “${perm}”.`, `دورك (${L(ROLE().label)}) لا يسمح بهذا النقل — يتطلب «${perm}».`);
  if (P.state.role === 'employee' && !tk.assignees.includes(D.me().id) && !has('task.assign')) return fail('role', 'Only assignees can move this task.', 'يمكن للمكلّفين فقط نقل هذه المهمة.');
  if (from === 'In Review' && to === 'Completed' && tk.approver) return fail('policy', `Policy “Task completion” requires manager approval for ${tk.key}: send it to Pending Approval first.`, `سياسة «إكمال مهمة» تتطلب موافقة المدير على ${tk.key}: أرسلها أولاً إلى «بانتظار الموافقة».`);
  if (to === 'In Progress' && (from === 'To Do' || from === 'Backlog')) {
    const open = blockersOf(tk.id).filter((b) => b.status !== 'Completed');
    if (open.length) return fail('dependency', `${tk.key} is blocked by ${open.map((b) => `${b.key} (${b.status})`).join(', ')}. Finish the blocker first.`, `${tk.key} معطلة بسبب ${open.map((b) => `${b.key} (${sl(b.status)})`).join('، ')}. أنهِ المهمة المعطِّلة أولاً.`);
  }
  const needs = to === 'Submitted' ? 'submit' : ['Blocked', 'Changes Requested', 'Rejected'].includes(to) ? 'reason' : to === 'Cancelled' ? 'confirm' : null;
  return { ok: true, needs };
}
function seedHist(tk) {
  const arr = [];
  if (tk.id === 't103') arr.push({ at: '2026-12-08T15:00:00Z', by: 'u5', to: 'Pending Approval', from: 'In Review', note: ['QA passed on revision 2', 'نجحت الجودة في المراجعة 2'] }, { at: '2026-12-08T14:30:00Z', by: 'u5', to: 'In Review', from: 'Submitted' }, { at: '2026-12-08T14:10:00Z', by: 'u2', to: 'Submitted', from: 'In Progress', note: ['Revision 2 submitted', 'تم تسليم المراجعة 2'] }, { at: '2026-12-05T10:05:00Z', by: 'u5', to: 'Changes Requested', from: 'In Review', note: ['Fix RTL alignment of price column', 'إصلاح محاذاة عمود السعر في RTL'] }, { at: '2026-12-05T10:00:00Z', by: 'u2', to: 'Submitted', from: 'In Progress', note: ['Revision 1 submitted', 'تم تسليم المراجعة 1'] });
  if (tk.id === 't104') arr.push({ at: '2026-12-07T09:00:00Z', by: 'u8', to: 'Blocked', from: 'In Progress', note: tk.blockedReason });
  arr.push({ at: tk.start ? tk.start + 'T09:00:00Z' : '2026-12-01T09:00:00Z', by: tk.assignees[0] || 'u1', to: tk.status === 'Backlog' ? 'Backlog' : 'In Progress', from: null, kind: 'created' });
  return arr;
}
const hist = (tk) => (S.hist[tk.id] ||= seedHist(tk));
function logH(tk, e) { hist(tk).unshift({ at: nowISO(), by: D.me().id, ...e }); }
function apply(tk, to, ctx = {}) {
  const from = tk.status, eff = to === 'Rejected' ? 'Changes Requested' : to;
  if (eff === 'Blocked') { S.prev[tk.id] = from; tk.blockedReason = [ctx.reason, ctx.reason]; }
  if (from === 'Blocked') delete tk.blockedReason;
  tk.status = eff; tk.version++;
  if (eff === 'Completed') tk.completedAt = nowISO();
  const subs = D.submissions[tk.id];
  if (to === 'Submitted' && ctx.submission) { (D.submissions[tk.id] ||= []).unshift({ rev: (subs ? subs.length : 0) + 1, by: D.me().id, at: nowISO(), summary: [ctx.submission.summary, ctx.submission.summary], files: ctx.submission.files, outcome: 'Submitted', frozen: true }); }
  const s0 = D.submissions[tk.id] && D.submissions[tk.id][0];
  if (s0 && to !== 'Submitted') { if (['In Review', 'Pending Approval'].includes(eff)) s0.outcome = eff; if (eff === 'Completed') s0.outcome = 'Approved'; if (eff === 'Changes Requested') { s0.outcome = 'Changes Requested'; s0.feedback = [ctx.reason, ctx.reason]; } }
  let ap = approvalFor(tk);
  if (eff === 'Pending Approval' && !(ap && ap.status === 'Pending')) {
    const n = Math.max(...D.approvals.map((a) => +a.id.replace(/\D/g, '') || 0)) + 1;
    ap = { id: 'ap' + n, template: 'at1', resource: ['task', tk.id], title: [`${L(tk.title)} — rev ${(subs ? subs.length : 1)}`, `${L(tk.title)} — مراجعة ${(subs ? subs.length : 1)}`], requester: tk.assignees[0] || D.me().id, status: 'Pending', step: 1, stepAssignees: [tk.approver || 'u1'], due: '2026-12-13T12:00:00Z', created: nowISO(), version: 1, rev: subs ? subs.length : 1, escalated: false };
    D.approvals.unshift(ap);
  } else if (ap && ap.status === 'Pending' && from === 'Pending Approval') ap.status = eff === 'Completed' ? 'Approved' : to === 'Rejected' ? 'Rejected' : 'Changes Requested';
  logH(tk, { from, to: eff, note: ctx.reason ? [ctx.reason, ctx.reason] : ctx.submission ? [ctx.submission.summary, ctx.submission.summary] : null, kind: to === 'Rejected' ? 'rejected' : '' });
  D.activity.unshift({ who: D.me().id, what: [`moved to ${eff}:`, `نقل إلى ${sl(eff)}:`], obj: tk.key, at: nowISO() });
}
/* returns {ok} or {ok:false, code, msg|needs}. ctx supplies what a `needs` step collected. */
function transition(id, to, ctx = {}) {
  const tk = D.task(id), g = guard(tk, to);
  if (!g.ok) return g;
  if (g.needs === 'submit' && !ctx.submission) return { ok: false, code: 'needs', needs: 'submit' };
  if (g.needs === 'reason' && !ctx.reason) return { ok: false, code: 'needs', needs: 'reason' };
  if (g.needs === 'confirm' && !ctx.confirmed) return { ok: false, code: 'needs', needs: 'confirm' };
  apply(tk, to, ctx);
  return { ok: true };
}
const denyMsg = (g) => esc(T(g.msg[0], g.msg[1]));
function toastDeny(tk, to, g) { P.toast(`<b>${esc(T('Move not allowed', 'النقل غير مسموح'))}</b><br>${denyMsg(g)}`, { tone: 'red', icon: 'lock' }); }
function wipCheck(tk) {
  const lim = S.wip[tk.status]; if (!lim) return;
  const n = ptasks(tk.project).filter((x) => x.status === tk.status).length;
  if (n > lim) P.toast(esc(T(`WIP limit exceeded in “${tk.status}”: ${n} / ${lim} (soft limit).`, `تجاوز حد العمل الجاري في «${sl(tk.status)}»: ${n} / ${lim} (حد مرن).`)), { tone: 'amber', icon: 'alert' });
}
function commit(tk, to, ctx, o = {}) {
  const from = tk.status, r = transition(tk.id, to, ctx);
  if (!r.ok) { toastDeny(tk, to, r); return r; }
  P.toast(`${esc(tk.key)}: ${esc(sl(from))} → <b>${esc(sl(tk.status))}</b>`, { icon: 'check' });
  wipCheck(tk); o.after ? o.after() : P.render();
  return r;
}
function attempt(id, to, o = {}) {
  const tk = D.task(id), g = guard(tk, to);
  if (!g.ok) { toastDeny(tk, to, g); if (o.revert) o.revert(); return g; }
  if (g.needs === 'submit') return submitModal(tk, o);
  if (g.needs === 'reason') return reasonModal(tk, to, o);
  if (g.needs === 'confirm') return P.confirm({ title: T(`Cancel ${tk.key}?`, `إلغاء ${tk.key}؟`), text: T('Cancelled tasks are excluded from progress and cannot be reopened.', 'تُستثنى المهام الملغاة من التقدم ولا يمكن إعادة فتحها.'), danger: true, confirm: T('Cancel task', 'إلغاء المهمة'), onConfirm: () => commit(tk, to, { confirmed: true }, o) });
  return commit(tk, to, {}, o);
}
function reasonModal(tk, to, o) {
  const meta = { Blocked: [T('Block task', 'تعطيل المهمة'), T('What is blocking it?', 'ما سبب التعطيل؟'), T('Block', 'تعطيل')], 'Changes Requested': [T('Request changes', 'طلب تعديلات'), T('Feedback for the assignee', 'ملاحظات للمكلّف'), T('Request changes', 'طلب تعديلات')], Rejected: [T('Reject', 'رفض'), T('Reason for rejection', 'سبب الرفض'), T('Reject', 'رفض')] }[to];
  P.modal({
    title: meta[0] + ' · ' + tk.key,
    body: `<p class="muted" style="margin:0 0 12px">${T('The reason is recorded in the status history and shown to the assignee.', 'يُسجَّل السبب في سجل الحالات ويظهر للمكلّف.')}</p>${field(meta[1], `<textarea class="textarea" id="pj-reason" rows="3"></textarea>`, { req: true, id: 'pj-reason' })}`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn ${to === 'Rejected' || to === 'Blocked' ? 'btn-danger' : 'btn-dark'}" data-ok>${meta[2]}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const ta = $('#pj-reason', el), v = ta.value.trim();
      if (!v) { ta.setAttribute('aria-invalid', 'true'); ta.focus(); if (!$('.error-text', ta.parentNode)) ta.insertAdjacentHTML('afterend', `<div class="error-text">${ic('alert', 12)}${T('A reason is required.', 'السبب مطلوب.')}</div>`); return; }
      close(); commit(tk, to, { reason: v }, o);
    }),
  });
}
/* "Move to…" menu — same guard function; illegal targets explain themselves when chosen */
function moveMenu(anchor, tk, o = {}) {
  const items = D.taskStates.filter((s) => s !== tk.status).map((s) => { const g = guard(tk, s); return { id: s, label: esc(sl(s)), icon: g.ok ? 'arrowRight' : 'lock', disabled: !g.ok, hint: g.ok ? '' : esc(T('not allowed', 'غير مسموح')) }; });
  menu(anchor, items, (s) => attempt(tk.id, s, o));
}

/* ---------- submit-for-review modal (creates a frozen submission revision) ---------- */
function submitModal(tk, o = {}) {
  const ac = AC(tk.id), done = acDone(tk.id), need = reqDeliv(tk);
  const att = attach(tk.id);
  const pf = D.files.filter((f) => f.project === tk.project && !att.some((a) => a.name === f.name));
  const rows = [...att.map((a) => ({ name: a.name, v: a.versions, on: a.deliverable })), ...pf.map((f) => ({ name: f.name, v: f.versions, on: false }))];
  const body = `
    <p class="muted" style="margin:0 0 12px">${T('Submitting freezes a snapshot (revision) that reviewers see — later edits do not change it.', 'التسليم يجمّد نسخة (مراجعة) يراها المراجعون — التعديلات اللاحقة لا تغيّرها.')}</p>
    <div class="stack">
      ${field(T('Summary of the work', 'ملخص العمل'), `<textarea class="textarea" id="pj-sum" rows="3" placeholder="${esc(T('What changed since the last revision?', 'ما الذي تغيّر منذ آخر مراجعة؟'))}"></textarea>`, { req: true, id: 'pj-sum' })}
      <fieldset class="pj-fs"><legend class="label">${T('Acceptance criteria', 'معايير القبول')} <span class="req" aria-hidden="true">*</span></legend>
        ${ac.length ? ac.map((a, i) => `<label class="x-check pj-row-check"><input type="checkbox" data-ac="${i}" ${done[i] ? 'checked' : ''}> <span>${esc(L(a))}</span></label>`).join('') : `<div class="hint">${T('No acceptance criteria defined for this task.', 'لا توجد معايير قبول لهذه المهمة.')}</div>`}
      </fieldset>
      <fieldset class="pj-fs"><legend class="label">${T('Deliverable versions to include', 'نسخ المخرجات المراد تضمينها')} ${need ? `<span class="req" aria-hidden="true">*</span>` : ''}</legend>
        ${need ? `<div class="hint">${T('This task requires at least one deliverable file.', 'تتطلب هذه المهمة ملف مخرجات واحداً على الأقل.')}</div>` : ''}
        ${rows.length ? rows.map((r, i) => `<div class="pj-dv-row"><label class="x-check"><input type="checkbox" data-dv="${i}" ${r.on ? 'checked' : ''}> <span class="mono">${esc(r.name)}</span></label><select class="select pj-mini" data-dvv="${i}" aria-label="${esc(T('Version of', 'نسخة'))} ${esc(r.name)}">${Array.from({ length: r.v }, (_, k) => r.v - k).map((v) => `<option value="${v}">v${v}${v === r.v ? ' · ' + T('latest', 'الأحدث') : ''}</option>`).join('')}</select></div>`).join('') : `<div class="hint">${T('No files attached yet — add them under Deliverables.', 'لا توجد ملفات بعد — أضفها من المخرجات.')}</div>`}
      </fieldset>
      <div id="pj-sub-err" role="alert"></div>
    </div>`;
  P.modal({
    title: T('Submit for review', 'تسليم للمراجعة') + ' · ' + tk.key, body, size: '640px',
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('send', 15)}${T('Submit revision', 'تسليم المراجعة')} ${(D.submissions[tk.id] || []).length + 1}</button>`,
    onMount: (el, close) => {
      $$('[data-ac]', el).forEach((c) => c.addEventListener('change', () => { done[+c.dataset.ac] = c.checked; }));
      $('[data-ok]', el).addEventListener('click', () => {
        const errs = [], sum = $('#pj-sum', el).value.trim();
        if (!sum) errs.push(T('Add a summary of the work.', 'أضف ملخصاً للعمل.'));
        const unmet = done.filter((x) => !x).length; if (ac.length && unmet) errs.push(T(`${unmet} acceptance criteria are not confirmed.`, `${unmet} من معايير القبول غير مؤكدة.`));
        const picked = rows.map((r, i) => ({ r, i })).filter((x) => $(`[data-dv="${x.i}"]`, el).checked);
        if (need && picked.length < need) errs.push(T('Select at least one deliverable version (required for this task).', 'اختر نسخة مخرجات واحدة على الأقل (مطلوبة لهذه المهمة).'));
        $('#pj-sub-err', el).innerHTML = errs.length ? `<div class="banner danger">${ic('alert', 16)}<ul class="pj-errs">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';
        if (errs.length) return;
        const files = picked.map((x) => `${x.r.name} (v${$(`[data-dvv="${x.i}"]`, el).value})`);
        close(); commit(tk, 'Submitted', { submission: { summary: sum, files } }, o);
      });
    },
  });
}

/* ---------- material edit after approval → new revision + reopened review ---------- */
function materialEdit(tk, what, applyFn) {
  const p = D.project(tk.project);
  if (roGuard(p)) return;
  if (S.stale[tk.id]) { P.toast(esc(T('Conflict (409): refresh before editing.', 'تعارض (409): حدّث الصفحة قبل التعديل.')), { tone: 'red', icon: 'lock' }); return; }
  const done = () => { applyFn(); tk.version++; P.render(); };
  if (tk.status !== 'Pending Approval' && tk.status !== 'Completed') {
    done(); P.toast(esc(T(`${what} updated`, `تم تحديث ${what}`)), { icon: 'check' });
    if (['Submitted', 'In Review'].includes(tk.status)) P.toast(esc(T('The reviewer will be notified of the change.', 'سيُبلَّغ المراجع بالتغيير.')), { icon: 'bell' });
    return;
  }
  const rev = (D.submissions[tk.id] || []).length + 1, ap = approvalFor(tk);
  P.modal({
    title: T('This edit creates a new revision', 'هذا التعديل ينشئ مراجعة جديدة'),
    body: `<div class="banner warn">${ic('alert', 18)}<div>${tk.status === 'Completed' ? T(`${tk.key} is completed. Changing the ${what.toLowerCase()} reopens it as revision ${rev}; it returns to In Progress and must be submitted and approved again.`, `${tk.key} مكتملة. تغيير هذا الحقل يعيد فتحها كمراجعة ${rev}؛ تعود إلى «قيد التنفيذ» وتحتاج تسليماً وموافقة من جديد.`) : T(`${tk.key} is awaiting approval. Changing the ${what.toLowerCase()} supersedes the current approval${ap ? ' (' + ap.id + ')' : ''}, creates revision ${rev} and reopens review (Changes Requested).`, `${tk.key} بانتظار الموافقة. تغيير هذا الحقل يستبدل الموافقة الحالية${ap ? ' (' + ap.id + ')' : ''} وينشئ المراجعة ${rev} ويعيد فتح المراجعة (مطلوب تعديلات).`)}</div></div>
      <p class="muted" style="margin-bottom:0">${T('Approvers who already decided will be asked to review again.', 'سيُطلب من المعتمدين الذين قرروا سابقاً المراجعة من جديد.')}</p>`,
    foot: `<button class="btn" data-close>${T('Keep as is', 'إبقاء كما هي')}</button><button class="btn btn-dark" data-ok>${T('Create revision', 'إنشاء مراجعة')} ${rev}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      close(); const from = tk.status; applyFn();
      if (ap && ap.status === 'Pending') ap.status = 'Superseded';
      tk.status = from === 'Completed' ? 'In Progress' : 'Changes Requested'; tk.version++;
      (S.openRev ||= {})[tk.id] = rev;
      logH(tk, { from, to: tk.status, kind: 'revision', note: [`Material edit (${what}) — revision ${rev} opened`, `تعديل جوهري (${what}) — فُتحت المراجعة ${rev}`] });
      P.toast(esc(T(`Revision ${rev} created — review reopened`, `أُنشئت المراجعة ${rev} — أُعيد فتح المراجعة`)), { icon: 'history' }); P.render();
    }),
  });
}

/* ---------- task filters (URL-synced across board / list / calendar / timeline) ---------- */
const FKEYS = ['assignee', 'status', 'priority', 'label', 'from', 'to', 'q', 'overdue'];
const pickF = (q) => Object.fromEntries(FKEYS.filter((k) => q[k]).map((k) => [k, q[k]]));
function effQuery(pid, q) {
  if (FKEYS.some((k) => q[k])) { S.fq[pid] = pickF(q); return q; }
  const s = S.fq[pid]; return s && Object.keys(s).length ? { ...q, ...s } : q;
}
function syncUrl(pid) { const s = S.fq[pid]; if (s && Object.keys(s).length && !FKEYS.some((k) => P.query()[k])) P.setQuery(s); }
function applyFilters(list, q) {
  return list.filter((tk) => {
    if (q.assignee === 'none') { if (tk.assignees.length) return false; } else if (q.assignee === 'me') { if (!tk.assignees.includes(D.me().id)) return false; } else if (q.assignee && !tk.assignees.includes(q.assignee)) return false;
    if (q.status && tk.status !== q.status) return false;
    if (q.priority && tk.priority !== q.priority) return false;
    if (q.label && !tk.tags.includes(q.label)) return false;
    if (q.from && (!tk.due || tk.due < q.from)) return false;
    if (q.to && (!tk.due || tk.due > q.to)) return false;
    if (q.overdue && !isOverdue(tk)) return false;
    if (q.q && !(tk.key + ' ' + L(tk.title)).toLowerCase().includes(q.q.toLowerCase())) return false;
    return true;
  });
}
const fqs = (q) => { const s = new URLSearchParams(pickF(q)).toString(); return s ? '?' + s : ''; };
function viewTabs(p, cur, q) {
  const v = [['board', 'Board', 'اللوحة', 'kanban'], ['list', 'List', 'القائمة', 'list'], ['calendar', 'Calendar', 'التقويم', 'calendar'], ['timeline', 'Timeline', 'الجدول الزمني', 'gantt']];
  return `<nav class="seg pj-views" aria-label="${T('Task views', 'عروض المهام')}">${v.map(([k, en, ar, i]) => `<a href="#/projects/${p.id}/${k}${fqs(q)}" role="button" class="pj-view" aria-pressed="${k === cur}" ${k === cur ? 'aria-current="page"' : ''}>${ic(i, 14)}<span>${T(en, ar)}</span></a>`).join('')}</nav>`;
}
function filterBar(p, q, o = {}) {
  const tags = [...new Set(ptasks(p.id).flatMap((x) => x.tags))].sort();
  const s = (k, label, opts) => `<select class="select pj-select" data-f="${k}" aria-label="${esc(label)}"><option value="">${esc(label)}</option>${opts.map(([v, l]) => `<option value="${esc(v)}" ${q[k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const n = FKEYS.filter((k) => k !== 'q' && q[k]).length + (q.q ? 1 : 0);
  return `<div class="pj-filters" role="search" aria-label="${T('Filter tasks', 'تصفية المهام')}">
    <label class="pj-search">${ic('search', 15)}<input class="pj-q" data-f="q" type="search" value="${esc(q.q || '')}" placeholder="${esc(T('Search tasks…', 'ابحث في المهام…'))}" aria-label="${esc(T('Search tasks', 'بحث في المهام'))}"></label>
    ${s('assignee', T('Assignee', 'المكلّف'), [['me', T('Me', 'أنا')], ['none', T('Unassigned', 'غير مكلّفة')], ...p.members.map((u) => [u, uname(u)])])}
    ${o.noStatus ? '' : s('status', T('Status', 'الحالة'), D.taskStates.map((x) => [x, sl(x)]))}
    ${s('priority', T('Priority', 'الأولوية'), Object.keys(PRIO).map((x) => [x, pl(x)]))}
    ${s('label', T('Label', 'الوسم'), tags.map((x) => [x, x]))}
    <label class="pj-date-f"><span class="muted">${T('Due', 'الاستحقاق')}</span><input type="date" class="input pj-mini" data-f="from" value="${esc(q.from || '')}" aria-label="${esc(T('Due from', 'الاستحقاق من'))}"><span class="muted">–</span><input type="date" class="input pj-mini" data-f="to" value="${esc(q.to || '')}" aria-label="${esc(T('Due until', 'الاستحقاق حتى'))}"></label>
    ${q.overdue ? `<button class="chip" data-f-clear="overdue" aria-pressed="true">${ic('alert', 13)}${T('Overdue only', 'المتأخرة فقط')} ${ic('x', 12)}</button>` : ''}
    ${n ? `<button class="btn btn-sm btn-ghost" data-f-clear="all">${ic('x', 14)}${T('Clear filters', 'مسح التصفية')} (${n})</button>` : ''}
  </div>`;
}
function wireFilters(root, p) {
  const set = (k, v, focus) => { P.setQuery({ [k]: v }); S.fq[p.id] = pickF(P.query()); P.render(); const el = focus && $(`[data-f="${k}"]`); el && el.focus(); };
  root.addEventListener('change', (e) => { const el = e.target.closest('[data-f]'); if (el) set(el.dataset.f, el.value, true); });
  let tm; root.addEventListener('input', (e) => { const el = e.target.closest('input[data-f="q"]'); if (!el) return; clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ q: el.value }); S.fq[p.id] = pickF(P.query()); P.render(); const n = $('input[data-f="q"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 280); });
  on(root, 'click', '[data-f-clear]', (e, b) => { const k = b.dataset.fClear; if (k === 'all') { S.fq[p.id] = {}; P.setQuery(Object.fromEntries(FKEYS.map((x) => [x, '']))); } else { P.setQuery({ [k]: '' }); S.fq[p.id] = pickF(P.query()); } P.render(); });
}

/* ---------- task card (board) ---------- */
const avs = (ids) => (ids.length ? U.avatars(ids, 'sm', 3) : `<span class="pj-unassigned" title="${esc(T('Unassigned', 'غير مكلّفة'))}">${ic('user', 14)}</span>`);
function cardHTML(tk) {
  const bl = blockersOf(tk.id).filter((b) => b.status !== 'Completed');
  const kids = children(tk.id);
  return `<article class="task-card pj-card ${tk.status === 'Blocked' ? 'is-blocked' : ''}" draggable="true" tabindex="0" data-id="${tk.id}" aria-label="${esc(tk.key + ' ' + L(tk.title) + ', ' + sl(tk.status))}. ${esc(T('Press M to move, Shift+Arrow to step, Enter to open.', 'اضغط M للنقل أو Shift+سهم للخطوة أو Enter للفتح.'))}">
    <div class="row between"><a class="pj-key mono" href="#/tasks/${tk.id}">${tk.key}</a><button type="button" class="btn btn-ghost btn-sm btn-icon pj-move" data-move="${tk.id}" aria-haspopup="menu" aria-label="${esc(T('Move to…', 'نقل إلى…'))} ${tk.key}" title="${esc(T('Move to…', 'نقل إلى…'))}">${ic('more', 16)}</button></div>
    <a class="pj-ct" href="#/tasks/${tk.id}" tabindex="-1">${esc(L(tk.title))}</a>
    ${tk.status === 'Blocked' && tk.blockedReason ? `<div class="pj-blk">${ic('lock', 12)}<span>${esc(L(tk.blockedReason))}</span></div>` : ''}
    <div class="row wrap gap-sm">${U.priority(tk.priority)}${tk.tags.slice(0, 2).map((x) => `<span class="tag">${esc(x)}</span>`).join('')}${bl.length ? `<span class="badge b-red" title="${esc(T('Blocked by', 'معطلة بسبب'))} ${bl.map((b) => b.key).join(', ')}">${ic('link', 11)}${bl.length}</span>` : ''}${kids.length ? `<span class="badge" title="${T('Subtasks', 'مهام فرعية')}">${ic('layers', 11)}${kids.filter((k) => k.status === 'Completed').length}/${kids.length}</span>` : ''}</div>
    <div class="row between pj-cf">${avs(tk.assignees)}<span class="pj-due ${isOverdue(tk) ? 'is-late' : ''}">${ic('calendar', 13)}${dshort(tk.due)}</span></div>
  </article>`;
}

/* =========================================================
   /projects — table + cards, URL filters
   ========================================================= */
const PSTAT = ['Draft', 'Active', 'On Hold', 'Delivered', 'Archived'];
const shortMoney = (p, n) => F.num(n, { notation: 'compact', maximumFractionDigits: 1 }) + ' ' + p.currency;
function archiveProject(p) {
  if (!isMgr()) return needMgr();
  P.confirm({ title: T(`Archive ${pn(p)}?`, `أرشفة ${pn(p)}؟`), danger: true, confirm: T('Archive project', 'أرشفة المشروع'), text: T('The project becomes read-only: tasks, files and budgets can no longer be changed. Owners can restore it later.', 'يصبح المشروع للقراءة فقط: لا يمكن تعديل المهام والملفات والميزانيات. يمكن للمالك استعادته لاحقاً.'), onConfirm: () => { p.status = 'Archived'; P.toast(esc(T(`${pn(p)} archived (read-only)`, `تمت أرشفة ${pn(p)} (قراءة فقط)`)), { icon: 'lock' }); P.render(); } });
}
function restoreProject(p) {
  if (P.state.role !== 'owner') { P.toast(esc(T('Only an owner can restore an archived project.', 'يمكن للمالك فقط استعادة مشروع مؤرشف.')), { tone: 'red', icon: 'lock' }); return; }
  p.status = 'Active'; P.toast(esc(T(`${pn(p)} restored to Active`, `تمت استعادة ${pn(p)} إلى نشط`))); P.render();
}
function filterProjects(q) {
  let list = D.projects.slice();
  if (!q.status) list = list.filter((p) => p.status !== 'Archived'); else if (q.status !== 'all') list = list.filter((p) => p.status === q.status);
  if (q.health) list = list.filter((p) => healthOf(p) === q.health);
  if (q.owner) list = list.filter((p) => p.owner === q.owner);
  if (q.dept) list = list.filter((p) => p.dept === q.dept);
  if (q.risk) list = list.filter(atRisk);
  if (q.q) { const s = q.q.toLowerCase(); list = list.filter((p) => (pn(p) + ' ' + p.code + ' ' + L(p.client)).toLowerCase().includes(s)); }
  const key = q.sort || 'name', dir = q.dir === 'desc' ? -1 : 1;
  const val = { name: (p) => pn(p).toLowerCase(), progress: (p) => progressOf(p.id).ratio ?? -1, budget: (p) => usedRatio(p) ?? -1, target: (p) => p.target, health: (p) => ['On Track', 'At Risk', 'Off Track'].indexOf(healthOf(p)) }[key] || ((p) => pn(p));
  return list.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * dir);
}
function progCell(p) {
  const r = progressOf(p.id);
  if (r.ratio == null) return `<span class="muted" title="${esc(T('No eligible tasks yet — progress is not defined (0 ÷ 0).', 'لا مهام مؤهلة بعد — التقدم غير محدد (0 ÷ 0).'))}">—</span>`;
  return `<div class="pj-prog" title="${esc(T(`${r.done} of ${r.total} eligible leaf tasks completed`, `اكتملت ${r.done} من ${r.total} مهمة ورقية مؤهلة`))}">${U.progress(r.ratio)}<b class="num">${F.pct(r.ratio)}</b></div>`;
}
function budCell(p) {
  const u = usedRatio(p); if (u == null) return `<span class="muted">—</span>`;
  return `<div class="pj-budc ${u >= 0.9 ? 'is-hot' : ''}"><div class="pj-prog">${U.progress(Math.min(1, u))}<b class="num">${F.pct(u)}</b></div><span class="muted pj-sub num">${shortMoney(p, p.spent)} / ${shortMoney(p, p.budget)}</span></div>`;
}
const flagHTML = (p) => (atRisk(p) ? `<span class="pj-flag" title="${esc(T('At risk: health or budget needs attention', 'في خطر: الصحة أو الميزانية تحتاج انتباهاً'))}">${ic('flag', 13)}${T('At risk', 'في خطر')}</span>` : '');
const draftChip = (p) => (p.pendingApproval ? `<span class="badge b-amber" title="${esc(T('Creation needs approval by policy', 'الإنشاء يتطلب موافقة وفق السياسة'))}">${ic('clock', 11)}${T('Awaiting approval', 'بانتظار الموافقة')}</span>` : '');
function projRow(p) {
  const ro = p.status === 'Archived';
  return `<tr class="${ro ? 'pj-arch' : ''}">
    <td><a class="pj-pname" href="#/projects/${p.id}/overview"><b>${esc(pn(p))}</b><span class="muted"><span class="mono">${p.code}</span> · ${esc(L(p.client))}</span></a></td>
    <td><div class="row wrap gap-sm">${U.status(p.status)}${ro ? `<span class="badge" title="${esc(T('Read-only', 'قراءة فقط'))}">${ic('lock', 11)}${T('Read-only', 'قراءة فقط')}</span>` : ''}${draftChip(p)}</div></td>
    <td><div class="row wrap gap-sm">${healthBadge(healthOf(p), !!S.override[p.id])}${flagHTML(p)}</div></td>
    <td>${progCell(p)}</td><td>${budCell(p)}</td>
    <td><div class="row gap-sm">${U.avatar(p.owner, 'sm')}<span>${esc(uname(p.owner))}</span></div></td>
    <td><span class="pj-due ${p.target < TODAY && !['Delivered', 'Archived'].includes(p.status) ? 'is-late' : ''}">${ic('calendar', 13)}${dlong(p.target)}</span></td>
    <td class="pj-act"><a class="btn btn-ghost btn-sm" href="#/projects/${p.id}/overview">${T('View', 'عرض')}${ic('chevRight', 14, 'class="flip"')}</a><button class="btn btn-ghost btn-sm btn-icon" data-pmenu="${p.id}" aria-haspopup="menu" aria-label="${esc(T('More actions for', 'مزيد من الإجراءات لـ'))} ${esc(pn(p))}">${ic('more', 16)}</button></td>
  </tr>`;
}
function projCard(p) {
  const ts = ptasks(p.id), r = progressOf(p.id), ro = p.status === 'Archived';
  return `<article class="card pj-pcard ${ro ? 'pj-arch' : ''}">
    <div class="row between"><div class="row gap-sm"><span class="pj-code mono">${p.code}</span>${U.status(p.status)}${ro ? ic('lock', 14) : ''}</div><button class="btn btn-ghost btn-sm btn-icon" data-pmenu="${p.id}" aria-haspopup="menu" aria-label="${esc(T('More actions for', 'مزيد من الإجراءات لـ'))} ${esc(pn(p))}">${ic('more', 16)}</button></div>
    <div><a class="h3 pj-pname-l" href="#/projects/${p.id}/overview">${esc(pn(p))}</a><div class="muted pj-sub">${esc(L(p.client))} · ${esc(uname(p.owner))}</div></div>
    <p class="muted pj-clamp">${esc(L(p.objective))}</p>
    <div><div class="row between pj-sub"><span class="muted">${T('Progress', 'التقدم')}</span><b class="num">${pctText(r.ratio)}</b></div>${U.progress(r.ratio || 0)}</div>
    <div class="pj-mini3"><div><b class="num">${ts.length}</b><span>${T('Tasks', 'المهام')}</span></div><div><b class="num">${ts.filter((x) => x.status === 'Completed').length}</b><span>${T('Done', 'مكتملة')}</span></div><div><b class="num ${ts.some((x) => x.status === 'Blocked') ? 'pj-red' : ''}">${ts.filter((x) => x.status === 'Blocked').length}</b><span>${T('Blocked', 'معطلة')}</span></div></div>
    <div class="row between"><span class="pj-due">${ic('calendar', 13)}${dshort(p.target)}</span><div class="row gap-sm">${healthBadge(healthOf(p), !!S.override[p.id])}${U.avatars(p.members, 'sm', 3)}</div></div>
    <a class="btn btn-sm pj-viewbtn" href="#/projects/${p.id}/overview">${T('View details', 'عرض التفاصيل')}${ic('arrowRight', 14, 'class="flip"')}</a>
  </article>`;
}
function projBody(q) {
  const list = filterProjects(q);
  if (!list.length) return U.empty(T('No projects match', 'لا توجد مشاريع مطابقة'), T('Try clearing a filter, or start a new project.', 'جرّب مسح عامل تصفية أو ابدأ مشروعاً جديداً.'), `<div class="row"><button class="btn" data-pclear>${T('Clear filters', 'مسح التصفية')}</button>${isMgr() ? `<a class="btn btn-dark" href="#/projects/new">${ic('plus', 15)}${T('New project', 'مشروع جديد')}</a>` : ''}</div>`, 'folder');
  if (q.view === 'cards') return `<div class="grid g3 pj-cards">${list.map(projCard).join('')}</div>`;
  return `<div class="card pj-tablecard"><div class="table-wrap"><table class="table pj-table"><thead><tr>
    <th>${T('Project', 'المشروع')}</th><th>${T('Status', 'الحالة')}</th><th>${T('Health', 'الصحة')}</th><th>${T('Progress', 'التقدم')}</th><th>${T('Budget used', 'الميزانية المستخدمة')}</th><th>${T('Owner', 'المالك')}</th><th>${T('Target date', 'التاريخ المستهدف')}</th><th><span class="sr-only">${T('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${list.map(projRow).join('')}</tbody></table></div></div>`;
}
P.page('/projects', {
  title: ['Projects', 'المشاريع'], nav: 'projects', roles: PROJ_ROLES,
  render(params, q) {
    const owners = [...new Set(D.projects.map((p) => p.owner))];
    const so = (k, label, opts) => `<select class="select pj-select" data-pf="${k}" aria-label="${esc(label)}"><option value="">${esc(label)}</option>${opts.map(([v, l]) => `<option value="${esc(v)}" ${q[k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const n = ['status', 'health', 'owner', 'dept', 'risk', 'q'].filter((k) => q[k]).length;
    const visible = D.projects.filter((p) => p.status !== 'Archived').length;
    return U.pageHead(T('Projects', 'المشاريع'), T(`${visible} open projects · ${D.projects.length - visible} archived`, `${visible} مشاريع مفتوحة · ${D.projects.length - visible} مؤرشفة`),
      `${U.stateSwitcher('pj-list-body')}${U.seg([['table', T('Table', 'جدول')], ['cards', T('Cards', 'بطاقات')]], q.view === 'cards' ? 'cards' : 'table', 'pj-view')}${isMgr() ? `<a class="btn btn-dark" href="#/projects/new">${ic('plus', 15)}${T('New project', 'مشروع جديد')}</a>` : `<button class="btn btn-dark" aria-disabled="true" disabled title="${esc(T('Needs project.manage', 'يتطلب project.manage'))}">${ic('plus', 15)}${T('New project', 'مشروع جديد')}</button>`}`)
      + `<div class="pj-filters" role="search" aria-label="${T('Filter projects', 'تصفية المشاريع')}">
        <label class="pj-search">${ic('search', 15)}<input class="pj-q" type="search" data-pf="q" value="${esc(q.q || '')}" placeholder="${esc(T('Search name, code or client…', 'ابحث بالاسم أو الرمز أو العميل…'))}" aria-label="${esc(T('Search projects', 'بحث في المشاريع'))}"></label>
        ${so('status', T('Status: open', 'الحالة: المفتوحة'), [...PSTAT.map((s) => [s, sl(s)]), ['all', T('All incl. archived', 'الكل مع المؤرشف')]])}
        ${so('health', T('Health', 'الصحة'), Object.keys(HEALTH).map((h) => [h, T(h, HEALTH[h][1])]))}
        ${so('owner', T('Owner', 'المالك'), owners.map((u) => [u, uname(u)]))}
        ${so('dept', T('Department', 'القسم'), D.departments.map((d) => [d.id, L(d.name)]))}
        <button class="chip" data-prisk aria-pressed="${!!q.risk}">${ic('flag', 13)}${T('At risk only', 'في خطر فقط')}</button>
        ${so('sort', T('Sort: name', 'الترتيب: الاسم'), [['progress', T('Progress', 'التقدم')], ['budget', T('Budget used', 'الميزانية المستخدمة')], ['target', T('Target date', 'التاريخ المستهدف')], ['health', T('Health', 'الصحة')]])}
        <button class="btn btn-sm btn-icon" data-pdir aria-label="${esc(T('Toggle sort direction', 'تبديل اتجاه الترتيب'))}" title="${esc(q.dir === 'desc' ? T('Descending', 'تنازلي') : T('Ascending', 'تصاعدي'))}">${ic(q.dir === 'desc' ? 'arrowDown' : 'arrowUp', 14)}</button>
        ${n ? `<button class="btn btn-sm btn-ghost" data-pclear>${ic('x', 14)}${T('Clear', 'مسح')} (${n})</button>` : ''}
      </div>` + stateWrap('pj-list-body', projBody(q));
  },
  mount(root) {
    const set = (o, focusKey) => { P.setQuery(o); P.render(); const el = focusKey && $(`[data-pf="${focusKey}"]`); el && el.focus(); };
    root.addEventListener('change', (e) => { const el = e.target.closest('[data-pf]'); if (el && el.tagName === 'SELECT') set({ [el.dataset.pf]: el.value }, el.dataset.pf); const sg = e.target.closest('[data-seg="pj-view"]'); if (sg && e instanceof CustomEvent) { P.setQuery({ view: e.detail === 'cards' ? 'cards' : '' }); P.render(); } });
    let tm; root.addEventListener('input', (e) => { const el = e.target.closest('input[data-pf="q"]'); if (!el) return; clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ q: el.value }); P.render(); const n = $('input[data-pf="q"]'); n && (n.focus(), n.setSelectionRange(n.value.length, n.value.length)); }, 250); });
    on(root, 'click', '[data-prisk]', () => set({ risk: P.query().risk ? '' : '1' }, null));
    on(root, 'click', '[data-pdir]', () => set({ dir: P.query().dir === 'desc' ? '' : 'desc' }, null));
    on(root, 'click', '[data-pclear]', () => { P.setQuery({ status: '', health: '', owner: '', dept: '', risk: '', q: '' }); P.render(); });
    on(root, 'click', '[data-pmenu]', (e, b) => {
      const p = D.project(b.dataset.pmenu), ro = p.status === 'Archived';
      menu(b, [{ id: 'open', label: T('Open overview', 'فتح النظرة العامة'), icon: 'eye' }, { id: 'board', label: T('Open board', 'فتح اللوحة'), icon: 'kanban' }, { id: 'settings', label: T('Settings', 'الإعدادات'), icon: 'settings' }, { sep: 1 }, ro ? { id: 'restore', label: T('Restore project', 'استعادة المشروع'), icon: 'refresh' } : { id: 'archive', label: T('Archive project', 'أرشفة المشروع'), icon: 'lock', danger: true, disabled: !isMgr() }],
        (id) => (id === 'open' ? P.go(`/projects/${p.id}/overview`) : id === 'board' ? P.go(`/projects/${p.id}/board`) : id === 'settings' ? P.go(`/projects/${p.id}/settings`) : id === 'archive' ? archiveProject(p) : restoreProject(p)));
    });
  },
});

/* =========================================================
   /projects/new — multi-step wizard
   ========================================================= */
const TEMPLATES = [
  { id: 'blank', icon: 'file', name: ['Blank project', 'مشروع فارغ'], desc: ['Start clean and add phases yourself.', 'ابدأ من الصفر وأضف المراحل بنفسك.'], phases: [], ms: [], roles: [] },
  { id: 'web', icon: 'globe', name: ['Website build', 'بناء موقع'], desc: ['5 phases, 3 milestones, QA reviewer.', '5 مراحل و3 معالم ومراجع جودة.'], phases: [['Discovery', 'الاستكشاف'], ['Design', 'التصميم'], ['Development', 'التطوير'], ['QA', 'الجودة'], ['Launch', 'الإطلاق']], ms: [['Design approved', 'اعتماد التصميم', 30], ['Staging ready', 'جاهزية بيئة الاختبار', 75], ['Public launch', 'الإطلاق العام', 100]], roles: [['u5', 'Reviewer']] },
  { id: 'campaign', icon: 'megaphone', name: ['Marketing campaign', 'حملة تسويقية'], desc: ['Plan, create, launch, measure.', 'تخطيط وإنتاج وإطلاق وقياس.'], phases: [['Plan', 'التخطيط'], ['Create', 'الإنتاج'], ['Launch', 'الإطلاق'], ['Measure', 'القياس']], ms: [['Creative approved', 'اعتماد الأفكار', 25], ['Go live', 'بدء الحملة', 60], ['Report delivered', 'تسليم التقرير', 100]], roles: [['u6', 'Approver']] },
  { id: 'mobile', icon: 'bolt', name: ['Mobile release', 'إصدار تطبيق جوال'], desc: ['Sprints, beta and store release.', 'سبرنتات ونسخة تجريبية ونشر على المتاجر.'], phases: [['Scoping', 'تحديد النطاق'], ['Build', 'البناء'], ['Beta', 'التجريبي'], ['Store release', 'النشر']], ms: [['Beta build', 'نسخة تجريبية', 60], ['Store submission', 'الإرسال للمتاجر', 90]], roles: [['u5', 'Reviewer']] },
];
const PROJ_ROLE_LIST = [['Project Manager', 'مدير مشروع'], ['Contributor', 'مساهم'], ['Reviewer', 'مراجع'], ['Approver', 'معتمِد'], ['Viewer', 'مشاهد'], ['Client guest', 'ضيف عميل']];
const prl = (r) => { const x = PROJ_ROLE_LIST.find((a) => a[0] === r); return x ? T(x[0], x[1]) : r; };
const roleOpts = () => PROJ_ROLE_LIST.map(([e, a]) => [e, T(e, a)]);
const WS = [['Delivery', 'Delivery workspace', 'مساحة التسليم'], ['Internal', 'Internal', 'الداخلية'], ['Marketing', 'Marketing', 'التسويق']];
const wsl = (v) => { const x = WS.find((a) => a[0] === v); return x ? T(x[1], x[2]) : v; };
const xsel = (name, opts, value, ph, extra = '') => `<div class="x-select" data-name="${name}" data-value="${esc(value ?? '')}" data-options='${esc(JSON.stringify(opts))}' data-placeholder='${esc(JSON.stringify(ph || ['Choose', 'اختر']))}' ${extra}></div>`;
const invalid = (errs, k) => (errs[k] ? `data-invalid="true" data-error='${esc(JSON.stringify(errs[k]))}'` : '');
const initWiz = () => ({ reached: 0, start: 'blank', title: '', titleAr: '', code: '', owner: D.me().id, workspace: 'Delivery', dept: 'd1', client: '', objective: '', scope: '', startDate: '2026-12-14', target: '2027-03-31', visibility: 'members', budget: '', currency: 'EGP', members: [{ id: D.me().id, role: 'Project Manager' }], phases: [], ms: [], note: '', errors: {}, submitted: null });
const wz = () => (S.wiz ||= initWiz());
function applyTemplate(id) {
  const w = wz(), tpl = TEMPLATES.find((x) => x.id === id); w.start = id;
  w.phases = tpl.phases.map(([en, ar]) => ({ en, ar })); w.ms = tpl.ms.map(([en, ar, off]) => ({ en, ar, date: addDays(w.startDate, off) }));
  w.members = [{ id: w.owner, role: 'Project Manager' }, ...tpl.roles.filter(([u]) => u !== w.owner).map(([u, r]) => ({ id: u, role: r }))];
}
function codeState(code) {
  if (!code) return { s: 'empty' };
  if (!/^[A-Z][A-Z0-9]{1,5}$/.test(code)) return { s: 'bad' };
  const hit = D.projects.find((p) => p.code.toUpperCase() === code); if (hit) return { s: 'taken', by: hit };
  return { s: 'ok' };
}
function codeMsg(code) {
  const c = codeState(code);
  if (c.s === 'empty') return `<span class="hint">${T('2–6 characters: letters and digits, starting with a letter. Cannot be changed later.', '2–6 خانات: حروف وأرقام تبدأ بحرف. لا يمكن تغييره لاحقاً.')}</span>`;
  if (c.s === 'bad') return `<span class="error-text">${ic('alert', 12)}${T('Use 2–6 capital letters or digits, starting with a letter.', 'استخدم من 2 إلى 6 حروف كبيرة أو أرقام تبدأ بحرف.')}</span>`;
  if (c.s === 'taken') { const alt = code.slice(0, 5) + '2'; return `<span class="error-text">${ic('alert', 12)}${T(`“${code}” is already used by ${pn(c.by)}.`, `الرمز «${code}» مستخدم في ${pn(c.by)}.`)} <button type="button" class="pj-linkbtn" data-code-alt="${alt}">${T('Use', 'استخدم')} ${alt}</button></span>`; }
  return `<span class="pj-ok">${ic('check', 12)}${T(`“${code}” is available`, `الرمز «${code}» متاح`)}</span>`;
}
function validateStep(n) {
  const w = wz(), e = {}, r = (en, ar) => [en, ar];
  if (n === 1) {
    if (!w.title.trim()) e.title = r('Title is required', 'العنوان مطلوب');
    const c = codeState(w.code); if (c.s === 'empty') e.code = r('Code is required', 'الرمز مطلوب'); else if (c.s === 'bad') e.code = r('Invalid code format', 'صيغة الرمز غير صحيحة'); else if (c.s === 'taken') e.code = r(`Code already used by ${pn(c.by)}`, `الرمز مستخدم في ${pn(c.by)}`);
    if (!w.owner) e.owner = r('Choose an owner', 'اختر المالك'); if (!w.dept) e.dept = r('Choose a department', 'اختر القسم');
    if (!w.startDate) e.startDate = r('Start date is required', 'تاريخ البدء مطلوب'); if (!w.target) e.target = r('Target date is required', 'التاريخ المستهدف مطلوب');
    else if (w.startDate && w.target < w.startDate) e.target = r('Target date must be on or after the start date', 'يجب أن يكون التاريخ المستهدف بعد تاريخ البدء');
    if (w.budget !== '' && w.budget != null && (isNaN(+w.budget) || +w.budget < 0)) e.budget = r('Enter a valid amount', 'أدخل مبلغاً صحيحاً');
  }
  if (n === 3) { w.ms.forEach((m, i) => { if (!m.en.trim()) e['ms' + i] = r('Milestone name is required', 'اسم المعلم مطلوب'); }); w.phases.forEach((p, i) => { if (!p.en.trim()) e['ph' + i] = r('Phase name is required', 'اسم المرحلة مطلوب'); }); }
  return e;
}
const WSTEPS = [['Start', 'البداية'], ['Details', 'التفاصيل'], ['Members', 'الأعضاء'], ['Phases & milestones', 'المراحل والمعالم'], ['Review', 'المراجعة']];
function wzStepper(cur, reached) {
  return `<ol class="pj-steps" aria-label="${T('Project creation steps', 'خطوات إنشاء المشروع')}">${WSTEPS.map(([en, ar], i) => `<li class="${i < cur ? 'is-done' : ''} ${i === cur ? 'is-cur' : ''}"><button type="button" data-step="${i}" ${i > reached ? 'disabled' : ''} ${i === cur ? 'aria-current="step"' : ''}><span class="pj-stepdot">${i < cur ? ic('check', 13) : i + 1}</span><span class="pj-steplbl">${T(en, ar)}</span></button></li>`).join('')}</ol>`;
}
function wzBody(step) {
  const w = wz(), er = w.errors || {};
  if (step === 0) return `<h2 class="h2">${T('How do you want to start?', 'كيف تريد أن تبدأ؟')}</h2><p class="muted">${T('Templates pre-fill phases, milestones and suggested roles. You can edit everything.', 'تعبّئ القوالب المراحل والمعالم والأدوار المقترحة مسبقاً. ويمكنك تعديل كل شيء.')}</p>
    <div class="grid g2 pj-tpls" role="radiogroup" aria-label="${T('Template', 'القالب')}">${TEMPLATES.map((x) => `<button type="button" class="pj-tpl" role="radio" aria-checked="${w.start === x.id}" data-tpl="${x.id}"><span class="pj-tplico">${ic(x.icon, 20)}</span><span><b>${esc(L(x.name))}</b><span class="muted">${esc(L(x.desc))}</span></span>${w.start === x.id ? `<span class="pj-tplck">${ic('check', 16)}</span>` : ''}</button>`).join('')}</div>`;
  if (step === 1) {
    const mgrs = D.users.filter((u) => u.status === 'active' && u.role !== 'client');
    return `<h2 class="h2">${T('Project details', 'تفاصيل المشروع')}</h2>
    <div class="form-grid mt">
      ${field(T('Title', 'العنوان'), `<input class="input" id="wz-title" name="title" value="${esc(w.title)}" ${er.title ? 'aria-invalid="true"' : ''} autocomplete="off">`, { req: true, id: 'wz-title', error: er.title ? esc(T(er.title[0], er.title[1])) : '' })}
      ${field(T('Arabic title', 'العنوان بالعربية'), `<input class="input" id="wz-titleAr" name="titleAr" dir="rtl" value="${esc(w.titleAr)}" placeholder="${esc(T('Optional', 'اختياري'))}">`, { id: 'wz-titleAr' })}
      <div class="field"><label class="label" for="wz-code">${T('Project code', 'رمز المشروع')} <span class="req" aria-hidden="true">*</span></label><input class="input mono" id="wz-code" name="code" maxlength="6" value="${esc(w.code)}" ${er.code ? 'aria-invalid="true"' : ''} aria-describedby="pj-code-msg" autocomplete="off" style="text-transform:uppercase"><div id="pj-code-msg" aria-live="polite">${codeMsg(w.code)}</div></div>
      ${field(T('Owner', 'المالك'), xsel('owner', mgrs.map((u) => [u.id, u.name[0], u.name[1]]), w.owner, ['Choose owner', 'اختر المالك'], invalid(er, 'owner')), { req: true })}
      ${field(T('Workspace', 'مساحة العمل'), xsel('workspace', WS, w.workspace))}
      ${field(T('Department', 'القسم'), xsel('dept', D.departments.map((d) => [d.id, d.name[0], d.name[1]]), w.dept, null, invalid(er, 'dept')), { req: true })}
      ${field(T('Client reference', 'مرجع العميل'), `<input class="input" id="wz-client" name="client" value="${esc(w.client)}" placeholder="${esc(T('e.g. Atlas Retail — PO 4471', 'مثال: أطلس للتجزئة — أمر 4471'))}">`, { id: 'wz-client' })}
      ${field(T('Visibility', 'الظهور'), `<div class="col pj-radios" role="radiogroup" aria-label="${T('Visibility', 'الظهور')}">${[['members', 'Members only', 'الأعضاء فقط'], ['org', 'Whole organization', 'المؤسسة كاملة'], ['portal', 'Members + client portal', 'الأعضاء وبوابة العميل']].map(([v, en, ar]) => `<label class="x-radio"><input type="radio" name="visibility" value="${v}" ${w.visibility === v ? 'checked' : ''}> <span>${T(en, ar)}</span></label>`).join('')}</div>`)}
    </div>
    <div class="stack mt">
      ${field(T('Objective', 'الهدف'), `<textarea class="textarea" id="wz-obj" name="objective" rows="2" placeholder="${esc(T('What outcome should this project deliver?', 'ما النتيجة التي يجب أن يحققها المشروع؟'))}">${esc(w.objective)}</textarea>`, { id: 'wz-obj' })}
      ${field(T('Scope', 'النطاق'), `<div class="x-rich" data-name="scope" data-value="${esc(w.scope)}"></div>`, { hint: T('In scope, out of scope, assumptions.', 'ما داخل النطاق وخارجه والافتراضات.') })}
    </div>
    <div class="form-grid mt">
      ${field(T('Start date', 'تاريخ البدء'), `<div class="x-date" data-name="startDate" data-value="${esc(w.startDate)}" ${invalid(er, 'startDate')}></div>`, { req: true })}
      ${field(T('Target date', 'التاريخ المستهدف'), `<div class="x-date" data-name="target" data-value="${esc(w.target)}" ${invalid(er, 'target')}></div>`, { req: true })}
      ${field(T('Budget (optional)', 'الميزانية (اختياري)'), `<div class="x-money" data-name="budget" data-value="${esc(w.budget)}" data-currency="${w.currency}" ${invalid(er, 'budget')}></div>`, { hint: T('Leave empty if there is no budget yet.', 'اتركه فارغاً إن لم تُحدد ميزانية بعد.') })}
      ${field(T('Currency', 'العملة'), xsel('currency', [['EGP', 'EGP — Egyptian pound', 'EGP — جنيه مصري'], ['SAR', 'SAR — Saudi riyal', 'SAR — ريال سعودي'], ['USD', 'USD — US dollar', 'USD — دولار أمريكي']], w.currency))}
    </div>`;
  }
  if (step === 2) {
    const free = D.users.filter((u) => u.status === 'active' && u.role !== 'client' && !w.members.some((m) => m.id === u.id));
    return `<h2 class="h2">${T('Who is on this project?', 'من في هذا المشروع؟')}</h2><p class="muted">${T('Project roles decide who can review and approve work here — separate from organization roles.', 'أدوار المشروع تحدد من يراجع ويعتمد العمل هنا — وهي منفصلة عن أدوار المؤسسة.')}</p>
    <div class="card inset pj-memrows">${w.members.map((m, i) => `<div class="pj-memrow">${U.avatar(m.id)}<div class="pj-memname"><b>${esc(uname(m.id))}</b><span class="muted">${esc(L(D.user(m.id).title))}</span></div>${i === 0 ? `<span class="badge b-dark">${T('Owner', 'المالك')}</span>` : ''}<select class="select pj-mini" data-mrole="${i}" aria-label="${esc(T('Project role of', 'دور المشروع لـ'))} ${esc(uname(m.id))}" ${i === 0 ? 'disabled' : ''}>${roleOpts().map(([v, l]) => `<option value="${v}" ${m.role === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${i === 0 ? '<span class="pj-spacer"></span>' : `<button class="btn btn-ghost btn-sm btn-icon" data-mdel="${i}" aria-label="${esc(T('Remove', 'إزالة'))} ${esc(uname(m.id))}">${ic('x', 15)}</button>`}</div>`).join('')}</div>
    <div class="row wrap mt pj-addmem"><select class="select" id="wz-addu" aria-label="${esc(T('Member to add', 'عضو للإضافة'))}"><option value="">${T('Add a member…', 'إضافة عضو…')}</option>${free.map((u) => `<option value="${u.id}">${esc(L(u.name))} — ${esc(L(u.title))}</option>`).join('')}</select><select class="select" id="wz-addr" aria-label="${esc(T('Role', 'الدور'))}">${roleOpts().map(([v, l]) => `<option value="${v}" ${v === 'Contributor' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><button class="btn" data-madd>${ic('plus', 15)}${T('Add', 'إضافة')}</button></div>
    ${!w.members.some((m) => m.role === 'Reviewer') ? `<div class="banner info mt">${ic('info', 16)}<div>${T('No reviewer yet — review steps will fall back to the project manager.', 'لا يوجد مراجع بعد — ستعود خطوات المراجعة إلى مدير المشروع.')}</div></div>` : ''}`;
  }
  if (step === 3) return `<h2 class="h2">${T('Phases', 'المراحل')}</h2><p class="muted">${T('Phases group work in order. Reorder with the arrows.', 'تجمع المراحل العمل بالترتيب. أعد الترتيب بالأسهم.')}</p>
    <div class="stack">${w.phases.length ? w.phases.map((p, i) => `<div class="pj-prow"><span class="pj-num">${i + 1}</span><input class="input" data-ph="en" data-i="${i}" value="${esc(p.en)}" aria-label="${esc(T('Phase name (English)', 'اسم المرحلة (إنجليزي)'))} ${i + 1}" ${er['ph' + i] ? 'aria-invalid="true"' : ''}><input class="input" dir="rtl" data-ph="ar" data-i="${i}" value="${esc(p.ar)}" aria-label="${esc(T('Phase name (Arabic)', 'اسم المرحلة (عربي)'))} ${i + 1}"><button class="btn btn-ghost btn-sm btn-icon" data-phup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(T('Move up', 'تحريك لأعلى'))}">${ic('arrowUp', 15)}</button><button class="btn btn-ghost btn-sm btn-icon" data-phdn="${i}" ${i === w.phases.length - 1 ? 'disabled' : ''} aria-label="${esc(T('Move down', 'تحريك لأسفل'))}">${ic('arrowDown', 15)}</button><button class="btn btn-ghost btn-sm btn-icon" data-phdel="${i}" aria-label="${esc(T('Remove phase', 'حذف المرحلة'))}">${ic('x', 15)}</button></div>`).join('') : `<div class="hint">${T('No phases yet.', 'لا توجد مراحل بعد.')}</div>`}<button class="btn btn-sm" data-phadd>${ic('plus', 14)}${T('Add phase', 'إضافة مرحلة')}</button></div>
    <div class="divider"></div><h2 class="h2">${T('Milestones', 'المعالم')}</h2><p class="muted">${T('A milestone has its own status — it is not the same as progress.', 'للمعلم حالته الخاصة — وهي ليست مثل التقدم.')}</p>
    <div class="stack">${w.ms.length ? w.ms.map((m, i) => `<div class="pj-prow"><span class="pj-num">${ic('flag', 13)}</span><input class="input" data-ms="en" data-i="${i}" value="${esc(m.en)}" aria-label="${esc(T('Milestone name (English)', 'اسم المعلم (إنجليزي)'))} ${i + 1}" ${er['ms' + i] ? 'aria-invalid="true"' : ''}><input class="input" dir="rtl" data-ms="ar" data-i="${i}" value="${esc(m.ar)}" aria-label="${esc(T('Milestone name (Arabic)', 'اسم المعلم (عربي)'))} ${i + 1}"><input type="date" class="input pj-mini" data-ms="date" data-i="${i}" value="${m.date}" min="${w.startDate}" max="${w.target}" aria-label="${esc(T('Milestone date', 'تاريخ المعلم'))} ${i + 1}"><button class="btn btn-ghost btn-sm btn-icon" data-msdel="${i}" aria-label="${esc(T('Remove milestone', 'حذف المعلم'))}">${ic('x', 15)}</button></div>`).join('') : `<div class="hint">${T('No milestones yet.', 'لا توجد معالم بعد.')}</div>`}<button class="btn btn-sm" data-msadd>${ic('plus', 14)}${T('Add milestone', 'إضافة معلم')}</button></div>`;
  /* review */
  const tpl = TEMPLATES.find((x) => x.id === w.start), owner = D.user(w.owner);
  const sec = (title, st, rows) => `<section class="card inset pj-rev"><div class="row between"><h3 class="h3">${title}</h3><button class="btn btn-sm btn-ghost" data-step="${st}">${ic('edit', 13)}${T('Edit', 'تعديل')}</button></div><dl class="pj-dl">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v || '<span class="muted">—</span>'}</dd>`).join('')}</dl></section>`;
  return `<h2 class="h2">${T('Review and submit', 'مراجعة وإرسال')}</h2>
    <div class="banner warn mt" role="note">${ic('approve', 20)}<div><b>${T('Creation requires approval by policy', 'الإنشاء يتطلب موافقة وفق السياسة')}</b><div>${T('Policy “Project creation” (v1): Executive sign-off. Your project is saved as Draft and becomes Active once approved. The approval request will link back to this project.', 'سياسة «إنشاء مشروع» (v1): اعتماد المدير التنفيذي. يُحفظ مشروعك كمسودة ويصبح نشطاً بعد الموافقة. سيرتبط طلب الموافقة بهذا المشروع.')}</div></div></div>
    <div class="grid g2 mt">
      ${sec(T('Details', 'التفاصيل'), 1, [[T('Template', 'القالب'), esc(L(tpl.name))], [T('Title', 'العنوان'), esc(w.title) + (w.titleAr ? ` <span class="muted" dir="rtl">/ ${esc(w.titleAr)}</span>` : '')], [T('Code', 'الرمز'), `<span class="mono">${esc(w.code)}</span>`], [T('Owner', 'المالك'), esc(owner ? L(owner.name) : '')], [T('Workspace', 'المساحة'), esc(wsl(w.workspace))], [T('Department', 'القسم'), esc(L((D.departments.find((d) => d.id === w.dept) || { name: '' }).name))], [T('Client ref.', 'مرجع العميل'), esc(w.client)]])}
      ${sec(T('Schedule & budget', 'الجدول والميزانية'), 1, [[T('Start', 'البدء'), dlong(w.startDate)], [T('Target', 'المستهدف'), dlong(w.target)], [T('Visibility', 'الظهور'), { members: T('Members only', 'الأعضاء فقط'), org: T('Whole organization', 'المؤسسة كاملة'), portal: T('Members + client portal', 'الأعضاء وبوابة العميل') }[w.visibility]], [T('Budget', 'الميزانية'), w.budget !== '' && +w.budget > 0 ? money(+w.budget, w.currency) : T('None', 'لا يوجد')], [T('Objective', 'الهدف'), esc(w.objective)]])}
      ${sec(T('Members', 'الأعضاء'), 2, w.members.map((m) => [esc(uname(m.id)), esc(prl(m.role))]))}
      ${sec(T('Phases & milestones', 'المراحل والمعالم'), 3, [[T('Phases', 'المراحل'), w.phases.map((p) => esc(P.state.lang === 'ar' && p.ar ? p.ar : p.en)).join(' → ')], [T('Milestones', 'المعالم'), w.ms.map((m) => `${esc(P.state.lang === 'ar' && m.ar ? m.ar : m.en)} (${dshort(m.date)})`).join('<br>')]])}
    </div>
    <div class="mt">${field(T('Note to the approver (optional)', 'ملاحظة للمعتمِد (اختياري)'), `<textarea class="textarea" id="wz-note" name="note" rows="2">${esc(w.note)}</textarea>`, { id: 'wz-note' })}</div>`;
}
function createProject() {
  const w = wz(), me = D.me();
  const pid = 'p' + (Math.max(...D.projects.map((p) => +p.id.slice(1) || 0)) + 1);
  const nm = [w.title.trim(), (w.titleAr || w.title).trim()];
  if (!D.approvalTemplates.some((x) => x.id === 'at-proj')) D.approvalTemplates.push({ id: 'at-proj', name: ['Project creation', 'إنشاء مشروع'], resource: 'project', version: 1, active: true, steps: [{ name: ['Executive sign-off', 'اعتماد المدير التنفيذي'], type: 'single', who: ['Executive role', 'دور تنفيذي'] }] });
  const apId = 'ap' + (Math.max(...D.approvals.map((a) => +a.id.replace(/\D/g, '') || 0)) + 1);
  D.approvals.unshift({ id: apId, template: 'at-proj', resource: ['project', pid], title: [`New project: ${nm[0]}`, `مشروع جديد: ${nm[1]}`], requester: me.id, status: 'Pending', step: 0, stepAssignees: ['u4'], due: '2026-12-12T12:00:00Z', created: nowISO(), version: 1, rev: 1, escalated: false });
  D.projects.push({ id: pid, code: w.code, name: nm, client: [w.client || 'Internal', w.client || 'داخلي'], owner: w.owner, dept: w.dept, status: 'Draft', health: 'On Track', start: w.startDate, target: w.target, budget: +w.budget || 0, spent: 0, currency: w.currency, members: w.members.map((m) => m.id), visibility: w.visibility, objective: [w.objective, w.objective], workspace: w.workspace, scope: w.scope, pendingApproval: apId });
  S.roles[pid] = Object.fromEntries(w.members.map((m) => [m.id, m.role]));
  if (w.phases.length) D.phases[pid] = w.phases.map((p) => [p.en, p.ar || p.en, 0]);
  w.ms.forEach((m, i) => D.milestones.push({ id: `m-${pid}-${i}`, project: pid, name: [m.en, m.ar || m.en], due: m.date, baseline: m.date, done: null, status: 'On Track' }));
  S.wiz = { ...initWiz(), submitted: { pid, apId, name: nm } };
}
P.page('/projects/new', {
  title: ['New project', 'مشروع جديد'], nav: 'projects', roles: ['owner', 'manager'],
  render(params, q) {
    const w = wz();
    if (w.submitted) { const s = w.submitted; return `<div class="card pj-success"><div class="state"><div class="ico" style="color:var(--green)">${ic('check', 26)}</div><h3>${T('Submitted for approval', 'أُرسل للموافقة')}</h3><div>${T(`“${s.name[0]}” was saved as a Draft. It becomes Active when the executive approves.`, `حُفظ «${s.name[1]}» كمسودة. يصبح نشطاً عندما يوافق المدير التنفيذي.`)}</div><div class="row wrap" style="justify-content:center"><a class="btn btn-dark" href="#/approvals/requests/${s.apId}">${ic('approve', 15)}${T('Open approval request', 'فتح طلب الموافقة')}</a><a class="btn" href="#/projects/${s.pid}/overview">${T('View project', 'عرض المشروع')}</a><button class="btn btn-ghost" data-wz-reset>${T('Create another', 'إنشاء آخر')}</button></div></div></div>`; }
    const step = Math.max(0, Math.min(+q.step || 0, w.reached));
    return U.pageHead(T('New project', 'مشروع جديد'), T('Five short steps. Nothing is created until you submit for approval.', 'خمس خطوات قصيرة. لا يُنشأ شيء قبل الإرسال للموافقة.'), `<a class="btn btn-ghost" href="#/projects">${T('Cancel', 'إلغاء')}</a>`, `<a href="#/projects">${T('Projects', 'المشاريع')}</a>${ic('chevRight', 12, 'class="flip"')}<span>${T('New', 'جديد')}</span>`)
      + `<div class="pj-wiz">${wzStepper(step, w.reached)}<section class="card pj-wizcard" aria-live="polite">${Object.keys(w.errors || {}).length ? `<div class="banner danger" role="alert">${ic('alert', 16)}<div>${T('Fix the highlighted fields to continue.', 'صحّح الحقول المظللة للمتابعة.')}</div></div><div style="height:12px"></div>` : ''}${wzBody(step)}</section>
      <div class="pj-wizfoot"><button class="btn" data-wz-back ${step === 0 ? 'disabled' : ''}>${ic('chevLeft', 15, 'class="flip"')}${T('Back', 'السابق')}</button><span class="muted pj-sub">${T('Step', 'الخطوة')} ${F.num(step + 1)} / ${F.num(5)}</span>${step === 4 ? `<button class="btn btn-dark btn-lg" data-wz-submit>${ic('send', 16)}${T('Submit for approval', 'إرسال للموافقة')}</button>` : `<button class="btn btn-dark" data-wz-next>${T('Continue', 'متابعة')}${ic('chevRight', 15, 'class="flip"')}</button>`}</div></div>`;
  },
  mount(root, params, q) {
    const w = wz(); if (w.submitted) { on(root, 'click', '[data-wz-reset]', () => { S.wiz = null; P.setQuery({ step: '' }); P.render(); }); return; }
    const step = Math.max(0, Math.min(+q.step || 0, w.reached));
    const go = (n) => { P.setQuery({ step: n ? String(n) : '' }); P.render(); };
    track(root, w, (n, v, e) => {
      if (n === 'code') { v = String(v).toUpperCase(); w.code = v; if (e.target.value !== v) e.target.value = v; const m = $('#pj-code-msg', root); m && (m.innerHTML = codeMsg(v)); }
      if (n === 'owner') { w.members = w.members.filter((m, i) => i > 0 && m.id !== v); w.members.unshift({ id: v, role: 'Project Manager' }); }
      if (n === 'currency') P.render();
    });
    on(root, 'click', '[data-code-alt]', (e, b) => { w.code = b.dataset.codeAlt; const i = $('#wz-code', root); i.value = w.code; $('#pj-code-msg', root).innerHTML = codeMsg(w.code); i.focus(); });
    on(root, 'click', '[data-tpl]', (e, b) => { if (w.start !== b.dataset.tpl) applyTemplate(b.dataset.tpl); P.render(); const n = $(`[data-tpl="${b.dataset.tpl}"]`); n && n.focus(); });
    on(root, 'click', '[data-step]', (e, b) => { if (!b.disabled) go(+b.dataset.step); });
    on(root, 'click', '[data-wz-back]', () => go(step - 1));
    on(root, 'click', '[data-wz-next]', () => {
      w.errors = validateStep(step);
      if (Object.keys(w.errors).length) { P.render(); const f = $('[aria-invalid="true"],[data-invalid="true"]'); f && (f.querySelector('input,button') || f).focus(); return; }
      w.reached = Math.max(w.reached, step + 1); go(step + 1);
    });
    on(root, 'click', '[data-wz-submit]', () => {
      for (const s of [1, 3]) { const e = validateStep(s); if (Object.keys(e).length) { w.errors = e; P.toast(esc(T('Some steps still need attention.', 'بعض الخطوات تحتاج انتباهاً.')), { tone: 'red', icon: 'alert' }); go(s); return; } }
      createProject(); P.toast(esc(T('Project saved as Draft and sent for approval', 'حُفظ المشروع كمسودة وأُرسل للموافقة')), { icon: 'send' }); P.setQuery({ step: '' }); P.render();
    });
    on(root, 'change', '[data-mrole]', (e, b) => { w.members[+b.dataset.mrole].role = b.value; });
    on(root, 'click', '[data-mdel]', (e, b) => { w.members.splice(+b.dataset.mdel, 1); P.render(); });
    on(root, 'click', '[data-madd]', () => { const u = $('#wz-addu', root).value; if (!u) { $('#wz-addu', root).focus(); return; } w.members.push({ id: u, role: $('#wz-addr', root).value }); P.render(); });
    root.addEventListener('input', (e) => { const x = e.target; if (x.dataset && x.dataset.ph) w.phases[+x.dataset.i][x.dataset.ph] = x.value; if (x.dataset && x.dataset.ms) w.ms[+x.dataset.i][x.dataset.ms] = x.value; });
    root.addEventListener('change', (e) => { const x = e.target; if (x.dataset && x.dataset.ms === 'date') w.ms[+x.dataset.i].date = x.value; });
    on(root, 'click', '[data-phadd]', () => { w.phases.push({ en: '', ar: '' }); P.render(); const l = $$('[data-ph="en"]'); l.length && l[l.length - 1].focus(); });
    on(root, 'click', '[data-phdel]', (e, b) => { w.phases.splice(+b.dataset.phdel, 1); P.render(); });
    on(root, 'click', '[data-phup]', (e, b) => { const i = +b.dataset.phup; [w.phases[i - 1], w.phases[i]] = [w.phases[i], w.phases[i - 1]]; P.render(); });
    on(root, 'click', '[data-phdn]', (e, b) => { const i = +b.dataset.phdn; [w.phases[i + 1], w.phases[i]] = [w.phases[i], w.phases[i + 1]]; P.render(); });
    on(root, 'click', '[data-msadd]', () => { w.ms.push({ en: '', ar: '', date: w.target }); P.render(); const l = $$('[data-ms="en"]'); l.length && l[l.length - 1].focus(); });
    on(root, 'click', '[data-msdel]', (e, b) => { w.ms.splice(+b.dataset.msdel, 1); P.render(); });
  },
});

/* =========================================================
   /projects/:id/overview
   ========================================================= */
const DELIV_DEF = {
  p1: [{ id: 'd1', name: ['Final design package', 'حزمة التصميم النهائية'], required: true, done: true }, { id: 'd2', name: ['QA test report', 'تقرير اختبار الجودة'], required: true, done: false }, { id: 'd3', name: ['Handover documentation', 'وثائق التسليم'], required: true, done: false }, { id: 'd4', name: ['Training video', 'فيديو تدريبي'], required: false, done: false }],
  p2: [{ id: 'd5', name: ['Beta test summary', 'ملخص الاختبار التجريبي'], required: true, done: false }],
};
const deliverables = (p) => (S.deliv[p.id] ||= (DELIV_DEF[p.id] || []).map((x) => ({ ...x })));
function gate(p) {
  const ids = ptasks(p.id).map((x) => x.id);
  const pend = D.approvals.filter((a) => a.status === 'Pending' && a.resource[0] === 'task' && ids.includes(a.resource[1]));
  const missing = deliverables(p).filter((d) => d.required && !d.done);
  const open = ptasks(p.id).filter((x) => isLeaf(x) && !['Completed', 'Cancelled'].includes(x.status));
  const blockers = pend.length + missing.length + (p.status !== 'Active' ? 1 : 0);
  return { pend, missing, open, blockers, ok: blockers === 0 };
}
const msProgress = (m) => { const el = ptasks(m.project).filter((x) => isLeaf(x) && x.status !== 'Cancelled' && x.due && x.due <= m.due); return el.length ? el.filter((x) => x.status === 'Completed').length / el.length : null; };
function healthModal(p) {
  if (needMgr() || roGuard(p)) return;
  const cur = S.override[p.id], calc = p.health, me = D.me();
  const opts = [['', T('Calculated', 'محسوب') + ' — ' + T(calc, HEALTH[calc][1])], ...Object.keys(HEALTH).map((h) => [h, T(h, HEALTH[h][1])])];
  P.modal({
    title: T('Health override', 'تجاوز يدوي للصحة'),
    body: `<p class="muted" style="margin:0 0 10px">${T('Health is normally calculated from schedule, risks and budget. A manual override replaces it until reset, and is recorded with your name and reason.', 'تُحسب الصحة عادةً من الجدول والمخاطر والميزانية. التجاوز اليدوي يحل محلها حتى إعادة الضبط، ويُسجَّل باسمك وسببك.')}</p>
      ${signals(p).length ? `<div class="banner info" style="margin-bottom:12px">${ic('info', 16)}<div><b>${T('Why calculated as', 'سبب الحساب كـ')} ${esc(T(calc, HEALTH[calc][1]))}</b><ul class="pj-errs">${signals(p).map((s) => `<li>${esc(L(s))}</li>`).join('')}</ul></div></div>` : ''}
      <div class="col pj-radios" role="radiogroup" aria-label="${T('Health value', 'قيمة الصحة')}">${opts.map(([v, l]) => `<label class="x-radio"><input type="radio" name="hv" value="${esc(v)}" ${(cur ? cur.value : '') === v ? 'checked' : ''}> <span>${esc(l)}</span></label>`).join('')}</div>
      <div style="margin-top:12px">${field(T('Reason', 'السبب'), `<textarea class="textarea" id="pj-hr" rows="2">${esc(cur ? cur.reason : '')}</textarea>`, { req: true, id: 'pj-hr', hint: T('Visible to everyone who can see this project.', 'ظاهر لكل من يرى هذا المشروع.') })}</div>
      <p class="hint" style="margin:10px 0 0">${T('Actor', 'المنفّذ')}: <b>${esc(L(me.name))}</b> · ${dlong(TODAY)}</p>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Save', 'حفظ')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const v = ($('input[name="hv"]:checked', el) || {}).value || '', ta = $('#pj-hr', el);
      if (v && !ta.value.trim()) { ta.setAttribute('aria-invalid', 'true'); ta.focus(); return; }
      if (!v) delete S.override[p.id]; else S.override[p.id] = { value: v, reason: ta.value.trim(), by: me.id, at: nowISO() };
      close(); P.toast(esc(v ? T(`Health set to ${v} manually`, `ضُبطت الصحة يدوياً: ${T(v, HEALTH[v][1])}`) : T('Health reset to calculated', 'أُعيدت الصحة إلى المحسوبة'))); P.render();
    }),
  });
}
function statusActions(p) {
  const a = [];
  if (p.status === 'Draft') a.push({ id: 'activate', label: T('Activate project', 'تفعيل المشروع'), icon: 'bolt', disabled: !!p.pendingApproval, hint: p.pendingApproval ? esc(T('awaiting approval', 'بانتظار الموافقة')) : '' });
  if (p.status === 'Active') a.push({ id: 'hold', label: T('Put on hold', 'تعليق المشروع'), icon: 'pause' });
  if (p.status === 'On Hold') a.push({ id: 'resume', label: T('Resume project', 'استئناف المشروع'), icon: 'play' });
  if (p.status === 'Delivered') a.push({ id: 'reopen', label: T('Reopen project', 'إعادة فتح المشروع'), icon: 'refresh' });
  if (!['Archived'].includes(p.status)) a.push({ sep: 1 }, { id: 'archive', label: T('Archive project', 'أرشفة المشروع'), icon: 'lock', danger: true });
  return a;
}
function setProjStatus(p, s, msg) { p.status = s; P.toast(esc(msg || T(`Project is now ${s}`, `أصبح المشروع: ${sl(s)}`))); P.render(); }
projPage('/projects/:id/overview', ['Overview', 'نظرة عامة'], {
  render(p) {
    const pr = progressOf(p.id), ts = ptasks(p.id), g = gate(p), u = usedRatio(p), th = S.threshold[p.id] || 0.8;
    const ov = S.override[p.id], calc = p.health, eff = healthOf(p);
    const od = ts.filter(isOverdue), blocked = ts.filter((x) => x.status === 'Blocked');
    const phases = D.phases[p.id] || [], ms = D.milestones.filter((m) => m.project === p.id), rk = openRisks(p.id).sort((a, b) => rScore(b) - rScore(a));
    const formula = `<b>${T('Progress', 'التقدم')}</b> = ${T('completed leaf tasks ÷ eligible leaf tasks', 'المهام الورقية المكتملة ÷ المهام الورقية المؤهلة')}<br>${T('Eligible excludes cancelled tasks and parent tasks (their subtasks count instead).', 'تُستثنى المهام الملغاة والمهام الأم (تُحتسب مهامها الفرعية بدلاً منها).')}<br><span class="mono">${pr.total ? `${pr.done} ÷ ${pr.total} = ${F.pct(pr.ratio)}` : `0 ÷ 0 = —`}</span>${pr.total ? '' : `<br>${T('No eligible tasks yet, so progress is undefined, not 0%.', 'لا مهام مؤهلة بعد، فالتقدم غير محدد وليس 0%.')}`}`;
    const actions = `${isMgr() && !readOnly(p) ? statusButtons(p, g) : ''}<a class="btn" href="#/projects/${p.id}/settings">${ic('settings', 15)}${T('Settings', 'الإعدادات')}</a>`;
    return pjHead(p, pn(p), esc(L(p.objective)), actions) + `
    ${p.status === 'Draft' && p.pendingApproval ? `<div class="banner warn mb" role="status">${ic('clock', 18)}<div style="flex:1"><b>${T('Awaiting approval', 'بانتظار الموافقة')}</b><div>${T('Project creation requires approval by policy. It cannot be activated until the request is approved.', 'إنشاء المشروع يتطلب موافقة وفق السياسة. لا يمكن تفعيله قبل الموافقة على الطلب.')}</div></div><a class="btn btn-sm" href="#/approvals/requests/${p.pendingApproval}">${T('Open request', 'فتح الطلب')}</a><button class="btn btn-sm btn-dark" data-sim-approve>${T('Simulate approval', 'محاكاة الموافقة')}</button></div>` : ''}
    <section class="card pj-hero"><dl class="pj-facts">
      <div><dt>${T('Status', 'الحالة')}</dt><dd>${U.status(p.status)}</dd></div>
      <div><dt>${T('Health', 'الصحة')}</dt><dd class="row wrap gap-sm">${healthBadge(eff, !!ov)}${isMgr() && !readOnly(p) ? `<button class="btn btn-sm btn-ghost" data-health>${ic('edit', 13)}${T('Override', 'تجاوز')}</button>` : ''}</dd></div>
      <div><dt>${T('Owner', 'المالك')}</dt><dd class="row gap-sm">${U.avatar(p.owner, 'sm')}${esc(uname(p.owner))}</dd></div>
      <div><dt>${T('Dates', 'التواريخ')}</dt><dd>${dshort(p.start)} → ${dlong(p.target)}</dd></div>
      <div><dt>${T('Client', 'العميل')}</dt><dd>${esc(L(p.client))}</dd></div>
      <div><dt>${T('Department', 'القسم')}</dt><dd>${esc(L((D.departments.find((d) => d.id === p.dept) || { name: '—' }).name))}</dd></div>
      <div><dt>${T('Team', 'الفريق')}</dt><dd>${U.avatars(p.members, 'sm', 5)}</dd></div>
      <div><dt>${T('Visibility', 'الظهور')}</dt><dd>${{ members: T('Members only', 'الأعضاء فقط'), org: T('Whole organization', 'المؤسسة كاملة'), portal: T('Members + client portal', 'الأعضاء وبوابة العميل') }[p.visibility] || p.visibility}</dd></div>
    </dl>
    ${ov ? `<div class="pj-override" role="note">${ic('edit', 14)}<div><b>${T('Manual override', 'تجاوز يدوي')}:</b> ${T(`calculated “${calc}” replaced by “${ov.value}”`, `الحالة المحسوبة «${T(calc, HEALTH[calc][1])}» استُبدلت بـ«${T(ov.value, HEALTH[ov.value][1])}»`)} — <i>${esc(ov.reason)}</i> <span class="muted">· ${esc(uname(ov.by))} · ${dlong(ov.at)}</span> <button class="pj-linkbtn" data-health-reset>${T('Reset to calculated', 'إعادة إلى المحسوب')}</button></div></div>` : (signals(p).length ? `<div class="pj-override is-calc" role="note">${ic('info', 14)}<div><b>${T('Calculated from', 'محسوبة من')}:</b> ${signals(p).map((s) => esc(L(s))).join(' · ')}</div></div>` : '')}
    </section>
    <div class="grid g4 mt">
      <a class="card kpi pj-kpi" href="#/projects/${p.id}/list${pr.total ? '?status=Completed' : ''}"><div class="label">${ic('target', 15)}${T('Progress', 'التقدم')}${TIPS(formula)}</div><div class="value">${pctText(pr.ratio)}</div><div class="delta muted">${pr.total ? T(`${pr.done} of ${pr.total} leaf tasks done`, `اكتملت ${pr.done} من ${pr.total} مهمة ورقية`) : T('No eligible tasks yet', 'لا مهام مؤهلة بعد')}</div></a>
      ${canBudget() ? `<a class="card kpi pj-kpi" href="#/projects/${p.id}/budget"><div class="label">${ic('dollar', 15)}${T('Budget used', 'الميزانية المستخدمة')}</div><div class="value">${u == null ? '—' : F.pct(u)}</div><div class="delta ${u >= th ? 'pj-red' : 'muted'}">${u == null ? T('No budget set', 'لا ميزانية') : `${money(p.spent, p.currency)} / ${money(p.budget, p.currency)}`}</div></a>` : `<div class="card kpi pj-kpi"><div class="label">${ic('lock', 15)}${T('Budget', 'الميزانية')}</div><div class="value">—</div><div class="delta muted">${T('Hidden for your role', 'مخفية لدورك')}</div></div>`}
      <a class="card kpi pj-kpi" href="#/projects/${p.id}/risks"><div class="label">${ic('alert', 15)}${T('Open risks', 'مخاطر مفتوحة')}</div><div class="value">${rk.length}</div><div class="delta muted">${rk.length ? T(`Top score ${rScore(rk[0])} / 25`, `أعلى درجة ${rScore(rk[0])} / 25`) : T('None open', 'لا شيء مفتوح')}</div></a>
      <a class="card kpi pj-kpi" href="#/projects/${p.id}/list?overdue=1"><div class="label">${ic('clock', 15)}${T('Overdue tasks', 'مهام متأخرة')}</div><div class="value ${od.length ? 'pj-red' : ''}">${od.length}</div><div class="delta muted">${T(`${blocked.length} blocked`, `${blocked.length} معطلة`)}</div></a>
    </div>
    <div class="grid g-main mt">
      <div class="stack">
        <section class="card"><div class="card-head"><div><h2 class="h3">${T('Phases', 'المراحل')}</h2><div class="sub">${T('Progress of each phase', 'تقدم كل مرحلة')}</div></div><a class="btn btn-sm btn-ghost" href="#/projects/${p.id}/timeline">${T('Timeline', 'الجدول الزمني')}${ic('chevRight', 13, 'class="flip"')}</a></div>
          ${phases.length ? `<div class="pj-phases">${phases.map(([en, ar, v]) => `<a class="pj-phase" href="#/projects/${p.id}/list?group=phase"><div class="row between"><b>${esc(T(en, ar))}</b><span class="num muted">${F.pct(v)}</span></div>${U.progress(v, v < 1)}</a>`).join('')}</div>` : `<div class="hint">${T('No phases defined. Add phases in Settings.', 'لا توجد مراحل. أضفها من الإعدادات.')}</div>`}</section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${T('Milestones', 'المعالم')}</h2><div class="sub">${T('Status is set by the PM. Progress is calculated from tasks due by that date.', 'الحالة يحددها مدير المشروع. التقدم محسوب من المهام المستحقة حتى ذلك التاريخ.')}</div></div></div>
          ${ms.length ? `<div class="list">${ms.map((m) => { const pr2 = msProgress(m), slip = dayDiff(m.baseline, m.due); return `<div class="list-item pj-ms"><span class="pj-diamond is-${tone2(m.status)}" aria-hidden="true"></span><div style="flex:1;min-width:0"><div class="row between"><a href="#/projects/${p.id}/timeline"><b>${esc(L(m.name))}</b></a>${U.status(m.status)}</div><div class="pj-sub muted">${m.done ? T('Done', 'أُنجز') + ' ' + dshort(m.done) : T('Due', 'الاستحقاق') + ' ' + dshort(m.due)}${slip ? ` · <span class="${slip > 0 ? 'pj-red' : ''}">${slip > 0 ? '+' : ''}${slip}${T('d vs baseline', 'ي عن الأساس')}</span>` : ''}</div><div class="row" style="margin-top:6px"><div style="flex:1">${U.progress(pr2 || 0)}</div><span class="num pj-sub muted" title="${esc(T('Share of eligible tasks due by this date that are completed', 'نسبة المهام المؤهلة المستحقة حتى هذا التاريخ والمكتملة'))}">${pctText(pr2)}</span></div></div>${isMgr() && !readOnly(p) ? `<select class="select pj-mini" data-ms-status="${m.id}" aria-label="${esc(T('Milestone status', 'حالة المعلم'))}: ${esc(L(m.name))}">${['On Track', 'At Risk', 'Completed'].map((s) => `<option value="${s}" ${m.status === s ? 'selected' : ''}>${esc(sl(s))}</option>`).join('')}</select>` : ''}</div>`; }).join('')}</div>` : `<div class="hint">${T('No milestones yet.', 'لا توجد معالم بعد.')}</div>`}</section>
        <div class="grid g2">
          <section class="card"><div class="card-head"><h2 class="h3">${T('Latest issues', 'أحدث المشكلات')}</h2><a class="btn btn-sm btn-ghost" href="#/projects/${p.id}/list?overdue=1">${T('All', 'الكل')}</a></div>
            ${[...blocked, ...od.filter((x) => x.status !== 'Blocked')].slice(0, 4).map((x) => `<a class="pj-issue" href="#/tasks/${x.id}"><span class="mono">${x.key}</span><span class="pj-clamp1">${esc(L(x.title))}</span>${x.status === 'Blocked' ? U.badge(T('Blocked', 'معطلة'), 'red') : U.badge(T('Overdue', 'متأخرة'), 'amber')}</a>`).join('') || `<div class="hint">${T('No blocked or overdue tasks.', 'لا مهام معطلة أو متأخرة.')}</div>`}</section>
          <section class="card"><div class="card-head"><h2 class="h3">${T('Top risks', 'أهم المخاطر')}</h2><a class="btn btn-sm btn-ghost" href="#/projects/${p.id}/risks">${T('Register', 'السجل')}</a></div>
            ${rk.slice(0, 4).map((r) => `<a class="pj-issue" href="#/projects/${p.id}/risks"><span class="pj-score is-${zone(rScore(r))}">${rScore(r)}</span><span class="pj-clamp1">${esc(L(r.title))}</span><span class="muted pj-sub">${esc(uname(r.owner))}</span></a>`).join('') || `<div class="hint">${T('No open risks.', 'لا مخاطر مفتوحة.')}</div>`}</section>
        </div>
      </div>
      <div class="stack">
        <section class="card pj-gate"><div class="card-head"><div><h2 class="h3">${T('Delivery gate', 'بوابة التسليم')}</h2><div class="sub">${T('Required before this project can be marked delivered.', 'مطلوبة قبل تعليم المشروع كمُسلَّم.')}</div></div>${g.ok ? U.badge(T('Ready', 'جاهز'), 'green', true) : U.badge(T(`${g.blockers} blocking`, `${g.blockers} عوائق`), 'red', true)}</div>
          <ul class="pj-checks">
            <li class="${p.status === 'Active' ? 'ok' : 'bad'}">${ic(p.status === 'Active' ? 'check' : 'x', 15)}<div><b>${T('Project is Active', 'المشروع نشط')}</b><div class="muted pj-sub">${p.status === 'Active' ? T('Yes', 'نعم') : T(`Currently ${p.status}`, `الحالة الحالية: ${sl(p.status)}`)}</div></div></li>
            <li class="${g.pend.length ? 'bad' : 'ok'}">${ic(g.pend.length ? 'x' : 'check', 15)}<div><b>${T('Mandatory approvals', 'الموافقات الإلزامية')}</b>${g.pend.length ? g.pend.map((a) => `<div class="pj-sub"><a class="pj-link" href="#/approvals/requests/${a.id}">${esc(L(a.title))}</a> <span class="muted">— ${T('pending', 'معلقة')}</span></div>`).join('') : `<div class="muted pj-sub">${T('None open', 'لا شيء مفتوح')}</div>`}</div></li>
            <li class="${g.missing.length ? 'bad' : 'ok'}">${ic(g.missing.length ? 'x' : 'check', 15)}<div style="flex:1"><b>${T('Required deliverables', 'المخرجات المطلوبة')}</b>
              ${deliverables(p).map((d) => `<div class="pj-dl-row"><span class="${d.done ? '' : d.required ? 'pj-red' : 'muted'}">${d.done ? ic('check', 12) : ic('minus', 12)} ${esc(L(d.name))}${d.required ? '' : ` <span class="muted">(${T('optional', 'اختياري')})</span>`}</span>${isMgr() && !readOnly(p) ? `<button class="pj-linkbtn" data-deliv="${d.id}">${d.done ? T('Undo', 'تراجع') : T('Mark accepted', 'قبول')}</button>` : ''}</div>`).join('') || `<div class="muted pj-sub">${T('No deliverables defined', 'لا مخرجات محددة')}</div>`}</div></li>
            <li class="warn">${ic('info', 15)}<div><b>${T('Open tasks', 'المهام المفتوحة')}</b><div class="muted pj-sub">${T(`${g.open.length} eligible tasks still open — advisory, not blocking.`, `${g.open.length} مهام مؤهلة ما زالت مفتوحة — للتنبيه فقط وليست عائقاً.`)} <a class="pj-link" href="#/projects/${p.id}/list">${T('View', 'عرض')}</a></div></div></li>
          </ul>
          <button class="btn ${g.ok ? 'btn-dark' : ''} pj-deliver" data-deliver ${g.ok && isMgr() && !readOnly(p) ? '' : 'aria-disabled="true"'} aria-describedby="pj-gate-why">${ic('flag', 15)}${T('Mark delivered', 'تعليم كمُسلَّم')}</button>
          <div class="hint" id="pj-gate-why" style="margin-top:6px">${g.ok ? (isMgr() ? T('All gates are met.', 'كل الشروط مستوفاة.') : T('Only a project manager can deliver.', 'يمكن لمدير المشروع فقط التسليم.')) : T('Disabled until the blocking items above are resolved.', 'معطّل حتى تُحل العوائق أعلاه.')}</div></section>
        <section class="card"><div class="card-head"><h2 class="h3">${T('Spend vs budget', 'الصرف مقابل الميزانية')}</h2>${canBudget() ? `<a class="btn btn-sm btn-ghost" href="#/projects/${p.id}/budget">${T('Details', 'التفاصيل')}</a>` : ic('lock', 15)}</div>
          ${canBudget() ? (u == null ? `<div class="hint">${T('No budget set for this project.', 'لم تُحدد ميزانية لهذا المشروع.')}</div>` : `<div class="pj-spend"><div class="row between"><b class="num" style="font-size:20px">${money(p.spent, p.currency)}</b><span class="muted num">${T('of', 'من')} ${money(p.budget, p.currency)}</span></div><div class="pj-bar"><span class="${u >= 1 ? 'is-over' : u >= th ? 'is-warn' : ''}" style="width:${Math.min(100, u * 100)}%"></span><i style="inset-inline-start:${th * 100}%" title="${esc(T('Alert threshold', 'حد التنبيه'))} ${F.pct(th)}"></i></div><div class="row between pj-sub"><span class="muted">${F.pct(u)} ${T('used', 'مستخدمة')}</span><span class="muted">${T('Remaining', 'المتبقي')} ${money(p.budget - p.spent, p.currency)}</span></div>${u >= th ? `<div class="banner warn" style="margin-top:10px">${ic('alert', 15)}<div>${T(`Over the ${F.pct(th)} alert threshold`, `تجاوز حد التنبيه ${F.pct(th)}`)}</div></div>` : ''}</div>`) : `<div class="hint">${T('Budget figures are visible to owners, executives and project managers.', 'أرقام الميزانية ظاهرة للمالك والتنفيذيين ومديري المشاريع.')}</div>`}</section>
        <section class="card"><div class="card-head"><h2 class="h3">${T('Recent activity', 'النشاط الأخير')}</h2></div><div class="list">${D.activity.slice(0, 5).map((a) => `<div class="list-item">${U.avatar(a.who, 'sm')}<div style="flex:1;min-width:0"><div class="pj-sub"><b>${esc(uname(a.who))}</b> ${esc(L(a.what))} <b>${esc(L(a.obj))}</b></div><div class="muted pj-sub">${F.rel(a.at)}</div></div></div>`).join('')}</div></section>
      </div>
    </div>`;
  },
  mount(root, p) {
    on(root, 'click', '[data-health]', () => healthModal(p));
    on(root, 'click', '[data-health-reset]', () => { if (needMgr()) return; delete S.override[p.id]; P.toast(esc(T('Health reset to calculated', 'أُعيدت الصحة إلى المحسوبة'))); P.render(); });
    on(root, 'click', '[data-sim-approve]', () => { const a = D.approvals.find((x) => x.id === p.pendingApproval); if (a) a.status = 'Approved'; delete p.pendingApproval; setProjStatus(p, 'Active', T('Approved — project is now Active', 'تمت الموافقة — أصبح المشروع نشطاً')); });
    root.addEventListener('change', (e) => {
      const s = e.target.closest('[data-ms-status]'); if (!s) return;
      const m = D.milestones.find((x) => x.id === s.dataset.msStatus); m.status = s.value; m.done = s.value === 'Completed' ? TODAY : null;
      P.toast(esc(T(`Milestone “${L(m.name)}” → ${s.value}`, `المعلم «${L(m.name)}» → ${sl(s.value)}`))); P.render();
    });
    on(root, 'click', '[data-deliv]', (e, b) => { const d = deliverables(p).find((x) => x.id === b.dataset.deliv); d.done = !d.done; P.toast(esc(d.done ? T(`“${L(d.name)}” accepted`, `قُبل «${L(d.name)}»`) : T(`“${L(d.name)}” marked outstanding`, `أُعيد «${L(d.name)}» كمعلّق`))); P.render(); });
    on(root, 'click', '[data-deliver]', (e, b) => {
      const g = gate(p);
      if (b.getAttribute('aria-disabled') === 'true') {
        const why = []; if (p.status !== 'Active') why.push(T(`project is ${p.status}`, `المشروع ${sl(p.status)}`)); if (g.pend.length) why.push(T(`${g.pend.length} mandatory approval(s) open`, `${g.pend.length} موافقة إلزامية مفتوحة`)); if (g.missing.length) why.push(T(`${g.missing.length} required deliverable(s) outstanding`, `${g.missing.length} مخرجات مطلوبة معلقة`)); if (!isMgr()) why.push(T('your role cannot deliver', 'دورك لا يسمح بالتسليم'));
        P.toast(`<b>${esc(T('Cannot mark delivered', 'لا يمكن التعليم كمُسلَّم'))}</b><br>${esc(arList(why))}`, { tone: 'red', icon: 'lock' }); return;
      }
      P.confirm({ title: T('Mark project delivered?', 'تعليم المشروع كمُسلَّم؟'), text: T('The project moves to Delivered and the client is notified. You can still reopen it later.', 'ينتقل المشروع إلى «مُسلَّم» ويُبلَّغ العميل. يمكنك إعادة فتحه لاحقاً.'), confirm: T('Mark delivered', 'تعليم كمُسلَّم'), onConfirm: () => setProjStatus(p, 'Delivered', T(`${pn(p)} delivered`, `تم تسليم ${pn(p)}`)) });
    });
    on(root, 'click', '[data-pstatus]', (e, b) => menu(b, statusActions(p), (id) => {
      if (id === 'activate') setProjStatus(p, 'Active'); else if (id === 'hold') P.confirm({ title: T('Put project on hold?', 'تعليق المشروع؟'), text: T('Timers keep running on tasks, but no new work should start. Members are notified.', 'تبقى المؤقتات تعمل على المهام، لكن لا يجب بدء عمل جديد. يُبلَّغ الأعضاء.'), onConfirm: () => setProjStatus(p, 'On Hold') });
      else if (id === 'resume' || id === 'reopen') setProjStatus(p, 'Active'); else if (id === 'archive') archiveProject(p);
    }));
  },
});
function statusButtons(p, g) { return `<button class="btn" data-pstatus aria-haspopup="menu">${ic('flag', 15)}${T('Lifecycle', 'دورة الحياة')}${ic('chevDown', 14)}</button>`; }

/* =========================================================
   /projects/:id/board — Kanban (DnD + keyboard "Move to…")
   ========================================================= */
const focusCard = (id) => { const c = $(`.pj-card[data-id="${id}"]`); c && c.focus(); };
const nextKey = (p) => `${p.code}-${Math.max(100 + (ptasks(p.id).length ? 0 : 0), ...ptasks(p.id).map((x) => +x.key.split('-')[1] || 0)) + 1}`;
function newTask(p, title, status, extra = {}) {
  const key = nextKey(p), tk = { id: 't' + key.replace(/\D/g, '') + Math.floor(Math.random() * 9), key, project: p.id, title: [title, title], status, priority: 'Normal', assignees: [], reviewer: null, approver: null, start: null, due: null, estimate: 0, logged: 0, version: 1, tags: [], phase: null, parent: null, ...extra };
  D.tasks.push(tk); logH(tk, { to: status, from: null, kind: 'created' }); return tk;
}
projPage('/projects/:id/board', ['Board', 'اللوحة'], {
  render(p, q0) {
    const q = effQuery(p.id, q0), all = ptasks(p.id), tasks = applyFilters(all, q), hide = S.hideEmpty && S.hideEmpty[p.id];
    const cols = D.taskStates.filter((s) => !(hide && !tasks.some((x) => x.status === s)));
    const canAdd = has('task.update') && !readOnly(p);
    return pjHead(p, T('Board', 'اللوحة'), T('Drag cards between columns, or focus a card and press M to choose where it goes. Both use the same transition rules.', 'اسحب البطاقات بين الأعمدة، أو ركّز على بطاقة واضغط M لاختيار وجهتها. كلاهما يخضع لنفس قواعد الانتقال.'), `<button class="chip" data-hide-empty aria-pressed="${!!hide}">${ic('eye', 13)}${T('Hide empty columns', 'إخفاء الأعمدة الفارغة')}</button>`)
      + `<div class="pj-toolbar">${viewTabs(p, 'board', q)}${filterBar(p, q, { noStatus: false })}</div>`
      + `<div class="pj-boardwrap"><div class="board pj-board" role="list" aria-label="${T('Task board', 'لوحة المهام')}">${cols.map((s) => {
        const list = tasks.filter((x) => x.status === s), total = all.filter((x) => x.status === s).length, lim = S.wip[s], over = lim && total > lim, at = lim && total === lim;
        return `<section class="column pj-col" role="listitem" data-state="${s}" aria-label="${esc(sl(s))}, ${list.length}">
          <div class="column-head"><span class="row gap-sm">${U.badge(esc(sl(s)), tone2(s), true)}<span class="pj-count num ${over ? 'is-over' : at ? 'is-at' : ''}" title="${esc(lim ? T(`WIP ${total} of ${lim}`, `العمل الجاري ${total} من ${lim}`) : T('Tasks', 'المهام'))}">${list.length}${lim ? ` / ${lim}` : ''}${over ? ic('alert', 12) : ''}</span></span>${['Backlog', 'To Do'].includes(s) && canAdd ? `<button class="btn btn-ghost btn-sm btn-icon" data-quick="${s}" aria-label="${esc(T('Quick add to', 'إضافة سريعة إلى'))} ${esc(sl(s))}">${ic('plus', 16)}</button>` : ''}</div>
          <div class="pj-cards" data-drop="${s}">${list.map(cardHTML).join('') || `<div class="pj-colempty">${T('Drop a card here', 'أفلت بطاقة هنا')}</div>`}</div></section>`;
      }).join('')}</div></div>
      <p class="hint pj-kbdhint"><span class="kbd">M</span> ${T('move menu', 'قائمة النقل')} · <span class="kbd">Shift</span>+<span class="kbd">←/→</span> ${T('step between columns', 'انتقال بين الأعمدة')} · <span class="kbd">Enter</span> ${T('open', 'فتح')} · ${T('WIP limits are soft and shown as count / limit.', 'حدود العمل الجاري مرنة وتظهر كعدد / حد.')}</p>`;
  },
  mount(root, p) {
    syncUrl(p.id); wireFilters(root, p);
    let dragId = null;
    const cols = () => $$('.pj-col', root);
    const clearDrop = () => cols().forEach((c) => c.classList.remove('drop', 'pj-legal', 'pj-illegal'));
    on(root, 'dragstart', '.pj-card', (e, c) => {
      dragId = c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId);
      const tk = D.task(dragId); cols().forEach((col) => col.classList.add(guard(tk, col.dataset.state).ok || col.dataset.state === tk.status ? 'pj-legal' : 'pj-illegal'));
    });
    on(root, 'dragend', '.pj-card', (e, c) => { c.classList.remove('dragging'); clearDrop(); dragId = null; });
    root.addEventListener('dragover', (e) => { const col = e.target.closest('.pj-col'); if (!col || !dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; cols().forEach((c) => c.classList.toggle('drop', c === col)); });
    root.addEventListener('dragleave', (e) => { const col = e.target.closest('.pj-col'); if (col && !col.contains(e.relatedTarget)) col.classList.remove('drop'); });
    root.addEventListener('drop', (e) => {
      const col = e.target.closest('.pj-col'); if (!col) return; e.preventDefault();
      const id = e.dataTransfer.getData('text/plain') || dragId; clearDrop(); dragId = null;
      if (id && D.task(id) && D.task(id).status !== col.dataset.state) attempt(id, col.dataset.state, { after: () => { P.render(); focusCard(id); } });
    });
    on(root, 'click', '[data-move]', (e, b) => { e.preventDefault(); moveMenu(b, D.task(b.dataset.move), { after: () => { P.render(); focusCard(b.dataset.move); } }); });
    root.addEventListener('keydown', (e) => {
      const c = e.target.closest && e.target.closest('.pj-card'); if (!c || e.target !== c) return;
      const tk = D.task(c.dataset.id), after = () => { P.render(); focusCard(tk.id); };
      if (e.key === 'm' || e.key === 'M') { e.preventDefault(); moveMenu($('.pj-move', c), tk, { after }); }
      else if (e.key === 'Enter') { P.go('/tasks/' + tk.id); }
      else if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault(); const vis = cols().map((x) => x.dataset.state), i = vis.indexOf(tk.status), dir = (e.key === 'ArrowRight' ? 1 : -1) * (document.dir === 'rtl' ? -1 : 1), to = vis[i + dir];
        if (to) attempt(tk.id, to, { after });
      }
    });
    on(root, 'click', '[data-hide-empty]', () => { S.hideEmpty ||= {}; S.hideEmpty[p.id] = !S.hideEmpty[p.id]; P.render(); });
    on(root, 'click', '[data-quick]', (e, b) => {
      const st = b.dataset.quick, host = $(`.pj-cards[data-drop="${st}"]`, root); if ($('.pj-quick', host)) { $('.pj-quick input', host).focus(); return; }
      host.insertAdjacentHTML('afterbegin', `<form class="pj-quick" aria-label="${esc(T('Quick add task', 'إضافة مهمة سريعة'))}"><input class="input" placeholder="${esc(T('Task title, then Enter', 'عنوان المهمة ثم Enter'))}" aria-label="${esc(T('Task title', 'عنوان المهمة'))}" maxlength="120"><div class="row"><button class="btn btn-dark btn-sm" type="submit">${T('Add', 'إضافة')}</button><button class="btn btn-sm btn-ghost" type="button" data-qcancel>${T('Cancel', 'إلغاء')}</button></div></form>`);
      const f = $('.pj-quick', host), inp = $('input', f); inp.focus();
      f.addEventListener('submit', (ev) => { ev.preventDefault(); const v = inp.value.trim(); if (!v) { inp.focus(); return; } const tk = newTask(p, v, st); P.toast(esc(T(`${tk.key} created in ${st}`, `أُنشئت ${tk.key} في ${sl(st)}`))); P.render(); focusCard(tk.id); });
      f.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { f.remove(); b.focus(); } });
      $('[data-qcancel]', f).addEventListener('click', () => { f.remove(); b.focus(); });
    });
  },
});

/* =========================================================
   /projects/:id/list — grouped table, inline edit, bulk actions
   ========================================================= */
const GROUPS = [['status', 'Status', 'الحالة'], ['assignee', 'Assignee', 'المكلّف'], ['priority', 'Priority', 'الأولوية'], ['phase', 'Phase', 'المرحلة'], ['none', 'No grouping', 'بدون تجميع']];
const defaultViews = () => [{ id: 'v1', name: ['My open tasks', 'مهامي المفتوحة'], q: { assignee: 'me' }, builtin: 1 }, { id: 'v2', name: ['Needs review', 'تحتاج مراجعة'], q: { status: 'In Review' }, builtin: 1 }, { id: 'v3', name: ['Overdue', 'المتأخرة'], q: { overdue: '1' }, builtin: 1 }, { id: 'v4', name: ['High priority', 'أولوية عالية'], q: { priority: 'High' }, builtin: 1 }];
function groupTasks(list, by) {
  const m = new Map(), order = { status: D.taskStates, priority: ['Urgent', 'High', 'Normal', 'Low'] }[by];
  const push = (k, label, tk) => { if (!m.has(k)) m.set(k, { k, label, items: [] }); m.get(k).items.push(tk); };
  list.forEach((tk) => {
    if (by === 'status') push(tk.status, sl(tk.status), tk);
    else if (by === 'priority') push(tk.priority, pl(tk.priority), tk);
    else if (by === 'phase') push(tk.phase || '—', tk.phase || T('No phase', 'بلا مرحلة'), tk);
    else if (by === 'assignee') { if (!tk.assignees.length) push('none', T('Unassigned', 'غير مكلّفة'), tk); else tk.assignees.forEach((u) => push(u, uname(u), tk)); }
    else push('all', T('All tasks', 'كل المهام'), tk);
  });
  const arr = [...m.values()]; if (order) arr.sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k)); return arr;
}
function listRow(tk) {
  const ro = readOnly(D.project(tk.project)), sel1 = S.sel.has(tk.id);
  return `<tr data-row="${tk.id}" class="${sel1 ? 'is-sel' : ''}">
    <td class="pj-chk"><label class="x-check"><input type="checkbox" data-sel="${tk.id}" ${sel1 ? 'checked' : ''} aria-label="${esc(T('Select', 'تحديد'))} ${tk.key}"></label></td>
    <td><a class="mono pj-key" href="#/tasks/${tk.id}">${tk.key}</a></td>
    <td class="pj-titlecell"><div class="pj-edit-wrap"><a class="pj-ttl" href="#/tasks/${tk.id}">${esc(L(tk.title))}</a>${ro ? '' : `<button class="btn btn-ghost btn-sm btn-icon pj-pencil" data-edit-title="${tk.id}" aria-label="${esc(T('Edit title of', 'تعديل عنوان'))} ${tk.key}">${ic('edit', 13)}</button>`}</div>${tk.parent ? `<div class="muted pj-sub">${ic('layers', 11)} ${T('Subtask of', 'مهمة فرعية من')} ${esc(D.task(tk.parent).key)}</div>` : ''}</td>
    <td><select class="select pj-inl" data-inl="status" data-id="${tk.id}" aria-label="${esc(T('Status of', 'حالة'))} ${tk.key}">${D.taskStates.map((s) => `<option value="${s}" ${tk.status === s ? 'selected' : ''}>${esc(sl(s))}</option>`).join('')}</select></td>
    <td><select class="select pj-inl" data-inl="priority" data-id="${tk.id}" aria-label="${esc(T('Priority of', 'أولوية'))} ${tk.key}">${Object.keys(PRIO).map((s) => `<option value="${s}" ${tk.priority === s ? 'selected' : ''}>${esc(pl(s))}</option>`).join('')}</select></td>
    <td><button class="pj-assign" data-assign="${tk.id}" aria-haspopup="menu" aria-label="${esc(T('Assignees of', 'مكلّفو'))} ${tk.key}">${avs(tk.assignees)}</button></td>
    <td><input type="date" class="input pj-inl ${isOverdue(tk) ? 'is-late' : ''}" data-inl="due" data-id="${tk.id}" value="${tk.due || ''}" aria-label="${esc(T('Due date of', 'استحقاق'))} ${tk.key}"></td>
    <td class="num muted">${tk.estimate ? F.mins(tk.estimate) : '—'}</td></tr>`;
}
function updateBulk(root) {
  const bar = $('#pj-bulk', root); if (!bar) return; const n = S.sel.size;
  bar.hidden = !n; bar.innerHTML = n ? `<b>${T(`${n} selected`, `${n} محددة`)}</b><button class="btn btn-sm" data-bulk="assign">${ic('users', 14)}${T('Assign…', 'تكليف…')}</button><button class="btn btn-sm" data-bulk="status">${ic('refresh', 14)}${T('Change status…', 'تغيير الحالة…')}</button><button class="btn btn-sm btn-ghost" data-bulk="clear">${T('Clear', 'مسح')}</button>` : '';
  $$('[data-sel]', root).forEach((c) => { c.checked = S.sel.has(c.dataset.sel); c.closest('tr').classList.toggle('is-sel', c.checked); });
  $$('[data-selgroup]', root).forEach((c) => { const ids = c.dataset.selgroup.split(','), k = ids.filter((i) => S.sel.has(i)).length; c.checked = k === ids.length; c.indeterminate = k > 0 && k < ids.length; });
}
function reportModal(title, rows) {
  const ok = rows.filter((r) => r.res === 'ok').length, skip = rows.filter((r) => r.res === 'skip').length, bad = rows.filter((r) => r.res === 'fail').length;
  P.modal({ title, size: '640px', body: `<div class="row wrap gap-sm" style="margin-bottom:12px">${U.badge(T(`${ok} updated`, `${ok} تم تحديثها`), 'green', true)}${skip ? U.badge(T(`${skip} skipped`, `${skip} تم تخطيها`), 'gray', true) : ''}${bad ? U.badge(T(`${bad} failed`, `${bad} فشلت`), 'red', true) : ''}</div>
    <div class="list pj-report" role="list">${rows.map((r) => `<div class="list-item" role="listitem"><span class="pj-res is-${r.res}">${ic(r.res === 'ok' ? 'check' : r.res === 'skip' ? 'minus' : 'x', 14)}</span><span class="mono">${r.key}</span><span style="flex:1;min-width:0"><div class="pj-clamp1">${esc(r.title)}</div><div class="pj-sub ${r.res === 'fail' ? 'pj-red' : 'muted'}">${esc(r.msg)}</div></span></div>`).join('')}</div>
    ${bad ? `<p class="hint" style="margin-bottom:0">${T('Failed items were left unchanged. Open them individually to resolve the cause.', 'تُركت العناصر الفاشلة دون تغيير. افتحها فردياً لمعالجة السبب.')}</p>` : ''}`, foot: `<button class="btn btn-dark" data-close>${T('Done', 'تم')}</button>` });
}
function bulkAssign(p, ids) {
  P.modal({
    title: T('Assign tasks', 'تكليف المهام'), body: `<p class="muted" style="margin:0 0 10px">${T(`${ids.length} tasks selected. Each task is checked on its own and you get a report.`, `${ids.length} مهام محددة. تُفحص كل مهمة على حدة وتحصل على تقرير.`)}</p><div class="stack">${field(T('Assign to', 'تكليف إلى'), sel('who', userOpts(p.members), p.members[0], 'id="bk-who"'), { id: 'bk-who' })}<div class="col pj-radios" role="radiogroup" aria-label="${T('Mode', 'الوضع')}"><label class="x-radio"><input type="radio" name="bm" value="add" checked> <span>${T('Add to existing assignees', 'إضافة إلى المكلّفين الحاليين')}</span></label><label class="x-radio"><input type="radio" name="bm" value="replace"> <span>${T('Replace all assignees', 'استبدال كل المكلّفين')}</span></label></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Assign', 'تكليف')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const who = $('#bk-who', el).value, mode = $('input[name="bm"]:checked', el).value; close();
      const rows = ids.map((id) => {
        const tk = D.task(id), base = { key: tk.key, title: L(tk.title) }; let r;
        if (!has('task.assign')) r = { res: 'fail', msg: T('Your role cannot assign tasks (needs task.assign).', 'دورك لا يسمح بالتكليف (يتطلب task.assign).') };
        else if (['Completed', 'Cancelled'].includes(tk.status)) r = { res: 'fail', msg: T(`Assignees of ${tk.status} tasks are locked.`, `مكلّفو المهام ${sl(tk.status)} مقفلون.`) };
        else if (S.stale[id]) r = { res: 'fail', msg: T('Conflict (409): task changed, refresh it first.', 'تعارض (409): تغيّرت المهمة، حدّثها أولاً.') };
        else if (mode === 'add' && tk.assignees.includes(who)) r = { res: 'skip', msg: T(`${uname(who)} is already assigned.`, `${uname(who)} مكلّف بالفعل.`) };
        else { tk.assignees = mode === 'add' ? [...tk.assignees, who] : [who]; tk.version++; r = { res: 'ok', msg: T(`Assigned to ${uname(who)} (now v${tk.version}).`, `كُلّف ${uname(who)} (الإصدار v${tk.version}).`) }; }
        return { ...base, ...r };
      });
      S.sel.clear(); reportModal(T('Bulk assign — result', 'التكليف الجماعي — النتيجة'), rows); P.render();
    }),
  });
}
function bulkStatus(p, ids) {
  P.modal({
    title: T('Change status', 'تغيير الحالة'), body: `<p class="muted" style="margin:0 0 10px">${T('Each task follows the normal transition rules, so some may be refused.', 'تتبع كل مهمة قواعد الانتقال المعتادة، لذا قد تُرفض بعضها.')}</p><div class="stack">${field(T('New status', 'الحالة الجديدة'), sel('st', D.taskStates.map((s) => [s, sl(s)]), 'In Progress', 'id="bk-st"'), { id: 'bk-st' })}${field(T('Reason (used for Blocked / Changes requested)', 'السبب (يُستخدم للتعطيل / طلب التعديل)'), `<textarea class="textarea" id="bk-rs" rows="2"></textarea>`, { id: 'bk-rs' })}</div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Apply to', 'تطبيق على')} ${ids.length}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const to = $('#bk-st', el).value, reason = $('#bk-rs', el).value.trim(); close();
      const rows = ids.map((id) => {
        const tk = D.task(id), from = tk.status, base = { key: tk.key, title: L(tk.title) };
        if (from === to) return { ...base, res: 'skip', msg: T(`Already ${to}.`, `بالفعل ${sl(to)}.`) };
        const r = transition(id, to, { reason, confirmed: true });
        if (r.ok) return { ...base, res: 'ok', msg: `${sl(from)} → ${sl(to)}` };
        if (r.needs === 'submit') return { ...base, res: 'fail', msg: T('Submitting needs a summary and deliverables — do it from the task.', 'التسليم يتطلب ملخصاً ومخرجات — نفّذه من المهمة.') };
        if (r.needs === 'reason') return { ...base, res: 'fail', msg: T('A reason is required — type one above and retry.', 'السبب مطلوب — اكتبه أعلاه وأعد المحاولة.') };
        return { ...base, res: 'fail', msg: T(r.msg[0], r.msg[1]) };
      });
      S.sel.clear(); reportModal(T('Bulk status — result', 'الحالة الجماعية — النتيجة'), rows); P.render();
    }),
  });
}
projPage('/projects/:id/list', ['List', 'القائمة'], {
  render(p, q0, params) {
    const q = effQuery(p.id, q0), by = q.group || 'status', all = ptasks(p.id), tasks = applyFilters(all, q);
    const views = (S.views[p.id] ||= defaultViews()), cur = pickF(q), same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
    const groups = groupTasks(tasks, by);
    return pjHead(p, T('List', 'القائمة'), T(`${tasks.length} of ${all.length} tasks`, `${tasks.length} من ${all.length} مهمة`), `${U.stateSwitcher('pj-list-tasks')}${!readOnly(p) && has('task.update') ? `<button class="btn btn-dark" data-newtask>${ic('plus', 15)}${T('New task', 'مهمة جديدة')}</button>` : ''}`)
      + `<div class="pj-toolbar">${viewTabs(p, 'list', q)}${filterBar(p, q)}</div>`
      + `<div class="pj-views2" role="group" aria-label="${T('Saved views', 'العروض المحفوظة')}"><span class="muted pj-sub">${T('Saved views', 'العروض المحفوظة')}</span>${views.map((v) => `<span class="pj-vchip"><button class="chip" data-view="${v.id}" aria-pressed="${Object.keys(cur).length > 0 && same(cur, v.q)}">${esc(L(v.name))}</button>${v.builtin ? '' : `<button class="pj-vx" data-vdel="${v.id}" aria-label="${esc(T('Delete view', 'حذف العرض'))} ${esc(L(v.name))}">${ic('x', 11)}</button>`}</span>`).join('')}<button class="btn btn-sm btn-ghost" data-vsave>${ic('plus', 13)}${T('Save current view', 'حفظ العرض الحالي')}</button><span class="pj-spacer"></span><label class="row gap-sm pj-sub"><span class="muted">${T('Group by', 'تجميع حسب')}</span><select class="select pj-mini" data-group aria-label="${esc(T('Group by', 'تجميع حسب'))}">${GROUPS.map(([k, en, ar]) => `<option value="${k}" ${by === k ? 'selected' : ''}>${T(en, ar)}</option>`).join('')}</select></label></div>`
      + stateWrap('pj-list-tasks', tasks.length ? `<div class="card pj-tablecard"><div class="table-wrap"><table class="table pj-table pj-ltable"><thead><tr><th class="pj-chk"><span class="sr-only">${T('Select', 'تحديد')}</span></th><th>${T('Key', 'المفتاح')}</th><th>${T('Title', 'العنوان')}</th><th>${T('Status', 'الحالة')}</th><th>${T('Priority', 'الأولوية')}</th><th>${T('Assignees', 'المكلّفون')}</th><th>${T('Due', 'الاستحقاق')}</th><th>${T('Estimate', 'التقدير')}</th></tr></thead>
        ${groups.map((g) => `<tbody class="pj-group"><tr class="pj-ghead"><td class="pj-chk"><label class="x-check"><input type="checkbox" data-selgroup="${g.items.map((x) => x.id).join(',')}" aria-label="${esc(T('Select group', 'تحديد المجموعة'))} ${esc(g.label)}"></label></td><td colspan="7"><b>${esc(g.label)}</b> <span class="muted num">${g.items.length}</span></td></tr>${g.items.map(listRow).join('')}</tbody>`).join('')}</table></div></div>`
        : U.empty(T('No tasks match these filters', 'لا مهام تطابق هذه التصفية'), T('Clear a filter, or create a task.', 'امسح عامل تصفية أو أنشئ مهمة.'), `<button class="btn" data-f-clear="all">${T('Clear filters', 'مسح التصفية')}</button>`, 'checkSquare'))
      + `<div class="pj-bulk" id="pj-bulk" role="region" aria-label="${T('Bulk actions', 'إجراءات جماعية')}" hidden></div>`;
  },
  mount(root, p) {
    syncUrl(p.id); wireFilters(root, p); updateBulk(root);
    const done = () => P.render();
    root.addEventListener('change', (e) => {
      const g = e.target.closest('[data-group]'); if (g) { P.setQuery({ group: g.value === 'status' ? '' : g.value }); P.render(); return; }
      const s = e.target.closest('[data-sel]'); if (s) { s.checked ? S.sel.add(s.dataset.sel) : S.sel.delete(s.dataset.sel); updateBulk(root); return; }
      const sg = e.target.closest('[data-selgroup]'); if (sg) { sg.dataset.selgroup.split(',').forEach((i) => (sg.checked ? S.sel.add(i) : S.sel.delete(i))); updateBulk(root); return; }
      const inl = e.target.closest('[data-inl]'); if (!inl) return;
      const tk = D.task(inl.dataset.id), k = inl.dataset.inl, v = inl.value;
      if (readOnly(p)) { roGuard(p); return P.render(); }
      if (S.stale[tk.id]) { P.toast(esc(T('Conflict (409): refresh this task first.', 'تعارض (409): حدّث هذه المهمة أولاً.')), { tone: 'red', icon: 'lock' }); return P.render(); }
      if (k === 'status') { attempt(tk.id, v, {}); P.render(); }
      else if (!has('task.update')) { P.toast(esc(T('Your role cannot edit tasks.', 'دورك لا يسمح بتعديل المهام.')), { tone: 'red', icon: 'lock' }); P.render(); }
      else { tk[k] = v || null; tk.version++; P.toast(esc(T(`${tk.key} ${k === 'due' ? 'due date' : 'priority'} updated`, `تم تحديث ${k === 'due' ? 'استحقاق' : 'أولوية'} ${tk.key}`))); P.render(); }
    });
    on(root, 'click', '[data-edit-title]', (e, b) => {
      const tk = D.task(b.dataset.editTitle), wrap = b.closest('.pj-edit-wrap');
      wrap.innerHTML = `<input class="input pj-titleinp" value="${esc(L(tk.title))}" aria-label="${esc(T('Title', 'العنوان'))} ${tk.key}"><button class="btn btn-sm btn-dark" data-tsave>${T('Save', 'حفظ')}</button><button class="btn btn-sm btn-ghost" data-tcancel>${T('Cancel', 'إلغاء')}</button>`;
      const inp = $('input', wrap); inp.focus(); inp.select();
      const save = () => { const v = inp.value.trim(); if (!v) { inp.setAttribute('aria-invalid', 'true'); inp.focus(); return; } if (v === L(tk.title)) return P.render(); materialEdit(tk, T('Title', 'العنوان'), () => { tk.title = [v, v]; }); if (!['Pending Approval', 'Completed'].includes(tk.status)) return; };
      $('[data-tsave]', wrap).addEventListener('click', save); $('[data-tcancel]', wrap).addEventListener('click', done);
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') save(); if (ev.key === 'Escape') done(); });
    });
    on(root, 'click', '[data-assign]', (e, b) => {
      const tk = D.task(b.dataset.assign);
      menu(b, D.users.filter((u) => D.project(tk.project).members.includes(u.id)).map((u) => ({ id: u.id, label: esc(L(u.name)), icon: tk.assignees.includes(u.id) ? 'check' : 'user' })), (id) => {
        if (readOnly(p)) return roGuard(p); if (!has('task.assign')) { P.toast(esc(T('Your role cannot assign tasks (needs task.assign).', 'دورك لا يسمح بالتكليف (يتطلب task.assign).')), { tone: 'red', icon: 'lock' }); return; }
        tk.assignees = tk.assignees.includes(id) ? tk.assignees.filter((x) => x !== id) : [...tk.assignees, id]; tk.version++; P.toast(esc(T(`${tk.key}: assignees updated`, `${tk.key}: تم تحديث المكلّفين`))); P.render();
      });
    });
    on(root, 'click', '[data-bulk]', (e, b) => {
      const ids = [...S.sel], k = b.dataset.bulk; if (k === 'clear') { S.sel.clear(); updateBulk(root); return; }
      if (readOnly(p)) return roGuard(p); k === 'assign' ? bulkAssign(p, ids) : bulkStatus(p, ids);
    });
    on(root, 'click', '[data-view]', (e, b) => { const v = S.views[p.id].find((x) => x.id === b.dataset.view); S.fq[p.id] = { ...v.q }; P.setQuery({ ...Object.fromEntries(FKEYS.map((k) => [k, ''])), ...v.q }); P.render(); });
    on(root, 'click', '[data-vdel]', (e, b) => { S.views[p.id] = S.views[p.id].filter((x) => x.id !== b.dataset.vdel); P.toast(esc(T('Saved view deleted', 'تم حذف العرض المحفوظ'))); P.render(); });
    on(root, 'click', '[data-vsave]', () => {
      const cur = pickF(P.query()); if (!Object.keys(cur).length) { P.toast(esc(T('Set at least one filter first.', 'حدّد عامل تصفية واحداً على الأقل أولاً.')), { tone: 'amber', icon: 'alert' }); return; }
      P.modal({ title: T('Save current view', 'حفظ العرض الحالي'), body: `<p class="muted" style="margin:0 0 10px">${Object.entries(cur).map(([k, v]) => `<span class="tag">${esc(k)}: ${esc(v)}</span>`).join(' ')}</p>${field(T('View name', 'اسم العرض'), `<input class="input" id="vn" maxlength="40">`, { req: true, id: 'vn' })}`, foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Save view', 'حفظ العرض')}</button>`, onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { const n = $('#vn', el).value.trim(); if (!n) { $('#vn', el).setAttribute('aria-invalid', 'true'); $('#vn', el).focus(); return; } S.views[p.id].push({ id: P.uid('v'), name: [n, n], q: cur }); close(); P.toast(esc(T(`View “${n}” saved`, `تم حفظ العرض «${n}»`))); P.render(); }) });
    });
    on(root, 'click', '[data-newtask]', () => P.modal({ title: T('New task', 'مهمة جديدة'), body: `<div class="stack">${field(T('Title', 'العنوان'), `<input class="input" id="nt" maxlength="120">`, { req: true, id: 'nt' })}${field(T('Status', 'الحالة'), sel('s', [['Backlog', sl('Backlog')], ['To Do', sl('To Do')]], 'To Do', 'id="ns"'), { id: 'ns' })}</div>`, foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Create task', 'إنشاء المهمة')}</button>`, onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { const v = $('#nt', el).value.trim(); if (!v) { $('#nt', el).setAttribute('aria-invalid', 'true'); $('#nt', el).focus(); return; } const tk = newTask(p, v, $('#ns', el).value); close(); P.toast(esc(T(`${tk.key} created`, `أُنشئت ${tk.key}`))); P.render(); }) }));
  },
});

/* =========================================================
   Scheduling helpers + /projects/:id/calendar
   ========================================================= */
function reschedule(tk, date) {
  const p = D.project(tk.project);
  if (readOnly(p)) return roGuard(p);
  const bad = (en, ar) => P.toast(`<b>${esc(T('Cannot reschedule', 'تعذر إعادة الجدولة'))}</b><br>${esc(T(en, ar))}`, { tone: 'red', icon: 'lock' });
  if (!has('task.update')) return bad('Your role cannot edit tasks.', 'دورك لا يسمح بتعديل المهام.');
  if (S.stale[tk.id]) return bad('Conflict (409): refresh this task first.', 'تعارض (409): حدّث هذه المهمة أولاً.');
  if (['Completed', 'Cancelled'].includes(tk.status)) return bad(`${tk.key} is ${tk.status}; dates are locked.`, `${tk.key} ${sl(tk.status)}؛ التواريخ مقفلة.`);
  if (tk.start && date < tk.start) return bad(`Due date can't be before the start date (${dshort(tk.start)}).`, `لا يمكن أن يسبق الاستحقاق تاريخ البدء (${dshort(tk.start)}).`);
  tk.due = date; if (!tk.start) tk.start = date; tk.version++;
  P.toast(esc(T(`${tk.key} scheduled for ${dlong(date)}`, `جُدولت ${tk.key} في ${dlong(date)}`)), { icon: 'calendar' }); P.render();
}
const pillTone = (s) => tone2(s);
projPage('/projects/:id/calendar', ['Calendar', 'التقويم'], {
  render(p, q0) {
    const q = effQuery(p.id, q0), month = /^\d{4}-\d{2}$/.test(q.m || '') ? q.m : TODAY.slice(0, 7), [y, mo] = month.split('-').map(Number);
    const tasks = applyFilters(ptasks(p.id), q), first = new Date(Date.UTC(y, mo - 1, 1)), lead = first.getUTCDay(), dim = new Date(Date.UTC(y, mo, 0)).getUTCDate(), weeks = Math.ceil((lead + dim) / 7);
    const start = addDays(month + '-01', -lead), ms = D.milestones.filter((m) => m.project === p.id);
    const prev = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7), next = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
    const dows = Array.from({ length: 7 }, (_, i) => F.date(addDays('2026-12-06', i), { weekday: 'short', timeZone: 'UTC' }));
    let cells = '';
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i), out = d.slice(0, 7) !== month, ts = tasks.filter((x) => x.due === d), ml = ms.filter((m) => m.due === d), items = [...ml.map((m) => `<a class="pj-pill pj-pill-ms" href="#/projects/${p.id}/timeline"><span class="pj-diamond sm is-${tone2(m.status)}"></span>${esc(L(m.name))}</a>`), ...ts.map((x) => `<a class="pj-pill s-${pillTone(x.status)}" href="#/tasks/${x.id}" draggable="true" data-id="${x.id}" title="${esc(x.key + ' · ' + L(x.title) + ' · ' + sl(x.status))}"><b class="mono">${x.key.split('-')[1]}</b>${esc(L(x.title))}</a>`)];
      cells += `<div class="day pj-day ${out ? 'out' : ''} ${d === TODAY ? 'today' : ''}" data-date="${d}" role="gridcell" aria-label="${esc(dlong(d))}${items.length ? ', ' + items.length : ''}"><span class="pj-dn">${Number(d.slice(8))}</span>${items.slice(0, 3).join('')}${items.length > 3 ? `<button class="pj-more" data-more="${d}">+${items.length - 3} ${T('more', 'أخرى')}</button>` : ''}</div>`;
    }
    const unsched = tasks.filter((x) => !x.due);
    return pjHead(p, T('Calendar', 'التقويم'), T('Tasks appear on their due date. Drag a task onto a day, or use the date field, to schedule it.', 'تظهر المهام في تاريخ استحقاقها. اسحب مهمة إلى يوم أو استخدم حقل التاريخ لجدولتها.'), `<div class="row"><button class="btn btn-icon" data-m="${prev}" aria-label="${esc(T('Previous month', 'الشهر السابق'))}">${ic('chevLeft', 16, 'class="flip"')}</button><b class="pj-month">${F.date(month + '-01', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</b><button class="btn btn-icon" data-m="${next}" aria-label="${esc(T('Next month', 'الشهر التالي'))}">${ic('chevRight', 16, 'class="flip"')}</button><button class="btn" data-m="${TODAY.slice(0, 7)}">${T('Today', 'اليوم')}</button></div>`)
      + `<div class="pj-toolbar">${viewTabs(p, 'calendar', q)}${filterBar(p, q)}</div>`
      + `<div class="pj-calwrap"><section class="card"><div class="cal pj-cal" role="grid" aria-label="${T('Task calendar', 'تقويم المهام')}">${dows.map((d) => `<div class="dow" role="columnheader">${d}</div>`).join('')}${cells}</div></section>
      <aside class="card pj-tray" aria-label="${T('Unscheduled tasks', 'مهام غير مجدولة')}"><div class="card-head"><div><h2 class="h3">${T('Unscheduled', 'غير مجدولة')}</h2><div class="sub">${T(`${unsched.length} without a due date`, `${unsched.length} بلا تاريخ استحقاق`)}</div></div></div>
        ${unsched.map((x) => `<div class="pj-unsch" draggable="true" data-id="${x.id}"><a href="#/tasks/${x.id}"><span class="mono pj-key">${x.key}</span> ${esc(L(x.title))}</a><div class="row gap-sm"><input type="date" class="input pj-mini" data-sch="${x.id}" aria-label="${esc(T('Due date for', 'تاريخ الاستحقاق لـ'))} ${x.key}" min="${x.start || ''}"><button class="btn btn-sm" data-sch-go="${x.id}">${T('Schedule', 'جدولة')}</button></div></div>`).join('') || `<div class="hint">${T('Everything has a date.', 'كل شيء له تاريخ.')}</div>`}</aside></div>
      <div class="row wrap pj-legend"><span class="muted pj-sub">${T('Legend', 'دلالات')}:</span>${['To Do', 'In Progress', 'In Review', 'Pending Approval', 'Blocked', 'Completed'].map((s) => `<span class="pj-lg"><i class="pj-dot s-${tone2(s)}"></i>${esc(sl(s))}</span>`).join('')}<span class="pj-lg"><span class="pj-diamond sm"></span>${T('Milestone', 'معلم')}</span></div>`;
  },
  mount(root, p) {
    syncUrl(p.id); wireFilters(root, p);
    on(root, 'click', '[data-m]', (e, b) => { P.setQuery({ m: b.dataset.m === TODAY.slice(0, 7) ? '' : b.dataset.m }); P.render(); });
    on(root, 'click', '[data-more]', (e, b) => {
      const d = b.dataset.more, ts = applyFilters(ptasks(p.id), effQuery(p.id, P.query())).filter((x) => x.due === d);
      P.popover(b, `<div class="eyebrow" style="padding:6px 10px">${dlong(d)}</div>${ts.map((x) => `<a class="menu-item" href="#/tasks/${x.id}"><span class="mono">${x.key}</span><span>${esc(L(x.title))}</span></a>`).join('')}`);
    });
    let dragId = null;
    on(root, 'dragstart', '[data-id][draggable]', (e, el) => { dragId = el.dataset.id; e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move'; });
    root.addEventListener('dragover', (e) => { const d = e.target.closest('.pj-day'); if (!d || !dragId) return; e.preventDefault(); $$('.pj-day.drop', root).forEach((x) => x !== d && x.classList.remove('drop')); d.classList.add('drop'); });
    root.addEventListener('dragend', () => { dragId = null; $$('.pj-day.drop', root).forEach((x) => x.classList.remove('drop')); });
    root.addEventListener('drop', (e) => { const d = e.target.closest('.pj-day'); if (!d) return; e.preventDefault(); const id = e.dataTransfer.getData('text/plain') || dragId; dragId = null; d.classList.remove('drop'); if (id && D.task(id)) reschedule(D.task(id), d.dataset.date); });
    on(root, 'click', '[data-sch-go]', (e, b) => { const i = $(`[data-sch="${b.dataset.schGo}"]`, root); if (!i.value) { i.setAttribute('aria-invalid', 'true'); i.focus(); P.toast(esc(T('Pick a date first.', 'اختر تاريخاً أولاً.')), { tone: 'amber', icon: 'alert' }); return; } reschedule(D.task(b.dataset.schGo), i.value); });
  },
});

/* =========================================================
   Dependencies: validation (self-link + cycle) and dialog
   ========================================================= */
function depPath(from, to) { // path from -> ... -> to following blocker->blocked edges
  const seen = new Set([from]), q = [[from]];
  while (q.length) { const path = q.shift(), n = path[path.length - 1]; if (n === to) return path; D.dependencies.filter((d) => d[0] === n).forEach((d) => { if (!seen.has(d[1])) { seen.add(d[1]); q.push([...path, d[1]]); } }); }
  return null;
}
function checkDep(a, b) { // a blocks b
  if (!a || !b) return { en: 'Choose both tasks.', ar: 'اختر المهمتين.' };
  const A = D.task(a), B = D.task(b);
  if (a === b) return { en: `A task can't depend on itself (${A.key} → ${A.key}).`, ar: `لا يمكن أن تعتمد المهمة على نفسها (${A.key} → ${A.key}).` };
  if (D.dependencies.some((d) => d[0] === a && d[1] === b)) return { en: `${A.key} already blocks ${B.key}.`, ar: `${A.key} تعطّل ${B.key} بالفعل.` };
  const path = depPath(b, a);
  if (path) { const chain = [...path.map((i) => D.task(i).key), B.key].join(' → '); return { en: `This would create a cycle: ${chain}. A dependency chain can't loop back on itself.`, ar: `سينشأ بذلك حلقة: ${chain}. لا يمكن لسلسلة الاعتماديات أن تعود إلى نفسها.` }; }
  return null;
}
function depModal(p, preset = {}) {
  if (readOnly(p)) return roGuard(p);
  if (!has('task.assign')) { P.toast(esc(T('Your role cannot edit dependencies (needs task.assign).', 'دورك لا يسمح بتعديل الاعتماديات (يتطلب task.assign).')), { tone: 'red', icon: 'lock' }); return; }
  const list = ptasks(p.id), opts = list.map((x) => [x.id, `${x.key} — ${L(x.title)}`]);
  P.modal({
    title: T('Add dependency', 'إضافة اعتمادية'), size: '600px',
    body: `<p class="muted" style="margin:0 0 12px">${T('Finish-to-start: the blocking task must finish before the blocked task can start.', 'من النهاية إلى البداية: يجب أن تنتهي المهمة المعطِّلة قبل أن تبدأ المهمة المعطَّلة.')}</p><div class="stack">
      ${field(T('Blocking task (must finish first)', 'المهمة المعطِّلة (تنتهي أولاً)'), sel('a', [['', T('Choose…', 'اختر…')], ...opts], preset.a || '', 'id="dp-a"'), { id: 'dp-a' })}
      ${field(T('Blocked task (waits)', 'المهمة المعطَّلة (تنتظر)'), sel('b', [['', T('Choose…', 'اختر…')], ...opts], preset.b || '', 'id="dp-b"'), { id: 'dp-b' })}
      <div id="dp-err" role="alert" aria-live="assertive"></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('link', 15)}${T('Add dependency', 'إضافة اعتمادية')}</button>`,
    onMount: (el, close) => {
      const a = $('#dp-a', el), b = $('#dp-b', el), err = $('#dp-err', el);
      const show = (live) => { const e = a.value && b.value ? checkDep(a.value, b.value) : live ? null : checkDep(a.value, b.value); err.innerHTML = e ? `<div class="banner danger">${ic('alert', 16)}<div><b>${T('Dependency rejected', 'رُفضت الاعتمادية')}</b><div>${esc(T(e.en, e.ar))}</div></div></div>` : ''; return e; };
      a.addEventListener('change', () => show(true)); b.addEventListener('change', () => show(true));
      $('[data-ok]', el).addEventListener('click', () => {
        const e = show(false); if (e) { (a.value === b.value || !a.value ? a : b).focus(); return; }
        D.dependencies.push([a.value, b.value]); D.task(b.value).version++; close();
        const A = D.task(a.value), B = D.task(b.value), viol = A.due && B.start && A.due > B.start;
        P.toast(esc(T(`${A.key} now blocks ${B.key}`, `${A.key} تعطّل الآن ${B.key}`)), { icon: 'link' }); viol && P.toast(esc(T(`Schedule conflict: ${A.key} ends after ${B.key} starts.`, `تعارض في الجدول: تنتهي ${A.key} بعد بدء ${B.key}.`)), { tone: 'amber', icon: 'alert' }); P.render();
      });
    },
  });
}
function removeDep(a, b) {
  const A = D.task(a), B = D.task(b); if (readOnly(D.project(A.project))) return roGuard(D.project(A.project)); if (!has('task.assign')) { P.toast(esc(T('Your role cannot edit dependencies.', 'دورك لا يسمح بتعديل الاعتماديات.')), { tone: 'red', icon: 'lock' }); return; }
  D.dependencies = D.dependencies.filter((d) => !(d[0] === a && d[1] === b)); P.toast(esc(T(`Removed ${A.key} → ${B.key}`, `أُزيلت ${A.key} → ${B.key}`)), { icon: 'trash' }); P.render();
}

/* =========================================================
   /projects/:id/timeline — Gantt (HTML labels + inline SVG chart)
   ========================================================= */
const ZOOM = { day: 24, week: 12, month: 5 };
projPage('/projects/:id/timeline', ['Timeline', 'الجدول الزمني'], {
  render(p, q0) {
    const q = effQuery(p.id, q0), all = ptasks(p.id), tasks = applyFilters(all, q), rtl = P.state.lang === 'ar';
    const sched = tasks.filter((x) => x.start && x.due).sort((a, b) => (a.start > b.start ? 1 : a.start < b.start ? -1 : a.key > b.key ? 1 : -1)), unsched = tasks.filter((x) => !x.start || !x.due);
    const ms = D.milestones.filter((m) => m.project === p.id);
    const ds = [TODAY, ...sched.flatMap((x) => [x.start, x.due]), ...ms.flatMap((m) => [m.due, m.baseline])].sort();
    const min = addDays(ds[0], -4), max = addDays(ds[ds.length - 1], 8), days = dayDiff(min, max), dw = ZOOM[S.tlZoom], W = days * dw, HH = 48, RH = 40;
    const rows = [...ms.map((m) => ({ ms: m })), ...sched.map((x) => ({ tk: x }))], H = HH + rows.length * RH;
    const X = (d) => { const r = dayDiff(min, d) * dw; return rtl ? W - r : r; };
    const edges = (x) => ({ s: X(x.start), e: X(addDays(x.due, 1)) });
    const idx = Object.fromEntries(rows.map((r, i) => [r.tk ? r.tk.id : r.ms.id, i]));
    const viol = D.dependencies.filter(([a, b]) => { const A = D.task(a), B = D.task(b); return A && B && A.project === p.id && A.due && B.start && A.due > B.start; });
    const isViol = (a, b) => viol.some((v) => v[0] === a && v[1] === b);
    /* header: months + week ticks */
    let head = '', grid = '';
    for (let i = 0; i <= days; i++) {
      const d = addDays(min, i), dt = new Date(d + 'T00:00:00Z'), dow = dt.getUTCDay(), first = d.slice(8) === '01', x = X(d);
      if (first || i === 0) head += `<text x="${rtl ? x - 6 : x + 6}" y="18" class="pj-gmon" text-anchor="${rtl ? 'end' : 'start'}">${F.date(d, { month: 'long', year: 'numeric', timeZone: 'UTC' })}</text>`;
      if (first) grid += `<line x1="${x}" x2="${x}" y1="0" y2="${H}" class="pj-gl-month"/>`;
      if (dow === 0 && S.tlZoom !== 'month') { grid += `<line x1="${x}" x2="${x}" y1="${HH - 6}" y2="${H}" class="pj-gl-week"/>`; head += `<text x="${rtl ? x - 4 : x + 4}" y="${HH - 12}" class="pj-gday" text-anchor="${rtl ? 'end' : 'start'}">${F.date(d, { day: 'numeric', timeZone: 'UTC' })}</text>`; }
      if (S.tlZoom === 'day' && dow !== 0) head += `<text x="${rtl ? x - dw / 2 + 1 : x + dw / 2 - 1}" y="${HH - 12}" class="pj-gday" text-anchor="middle" opacity=".55">${F.date(d, { day: 'numeric', timeZone: 'UTC' })}</text>`;
    }
    const bands = rows.map((r, i) => `<rect x="0" y="${HH + i * RH}" width="${W}" height="${RH}" class="pj-gband ${i % 2 ? 'alt' : ''}"/>`).join('');
    const bars = rows.map((r, i) => {
      const cy = HH + i * RH + RH / 2;
      if (r.ms) {
        const m = r.ms, x = X(m.due) + (rtl ? -dw / 2 : dw / 2), bx = X(m.baseline) + (rtl ? -dw / 2 : dw / 2);
        return `${m.baseline !== m.due ? `<polygon points="${bx},${cy - 7} ${bx + 7},${cy} ${bx},${cy + 7} ${bx - 7},${cy}" class="pj-gbase"><title>${esc(T('Baseline', 'الأساس'))} ${dlong(m.baseline)}</title></polygon>` : ''}<a href="#/projects/${p.id}/overview" tabindex="0" aria-label="${esc(L(m.name) + ', ' + sl(m.status) + ', ' + dlong(m.due))}"><polygon points="${x},${cy - 10} ${x + 10},${cy} ${x},${cy + 10} ${x - 10},${cy}" class="pj-gms t-${tone2(m.status)}"><title>${esc(L(m.name))} · ${esc(sl(m.status))} · ${dlong(m.due)}</title></polygon></a>`;
      }
      const x = r.tk, e = edges(x), bx = Math.min(e.s, e.e), bw = Math.max(Math.abs(e.e - e.s), 6), late = isOverdue(x), v = viol.some((vv) => vv[1] === x.id);
      return `<a href="#/tasks/${x.id}" tabindex="0" aria-label="${esc(x.key + ' ' + L(x.title) + ', ' + sl(x.status) + ', ' + dshort(x.start) + ' – ' + dshort(x.due))}"><rect x="${bx}" y="${cy - 12}" width="${bw}" height="24" rx="8" class="pj-gbar t-${tone2(x.status)} ${late ? 'late' : ''}"><title>${esc(x.key + ' · ' + L(x.title))}\n${esc(sl(x.status))} · ${dshort(x.start)} → ${dshort(x.due)}${late ? '\n' + esc(T('Overdue', 'متأخرة')) : ''}</title></rect>${bw > 70 ? `<text x="${bx + bw / 2}" y="${cy + 4}" text-anchor="middle" class="pj-gbt">${x.key}</text>` : ''}</a>${v ? `<g class="pj-gflag" transform="translate(${rtl ? bx + bw + 14 : bx - 14},${cy})"><circle r="9"/><text y="4" text-anchor="middle">!</text><title>${esc(T('Schedule violation: starts before its blocker finishes', 'مخالفة جدول: تبدأ قبل انتهاء المهمة المعطِّلة'))}</title></g>` : ''}`;
    }).join('');
    const dir = rtl ? -1 : 1;
    const arrows = D.dependencies.filter(([a, b]) => idx[a] != null && idx[b] != null).map(([a, b]) => {
      const A = D.task(a), B = D.task(b), y1 = HH + idx[a] * RH + RH / 2, y2 = HH + idx[b] * RH + RH / 2, x1 = edges(A).e, x2 = edges(B).s, bad = isViol(a, b), xm = x1 + dir * 10;
      return `<path d="M${x1},${y1} H${xm} V${y2} H${x2}" class="pj-garrow ${bad ? 'bad' : ''}" marker-end="url(#${bad ? 'pj-arr-bad' : 'pj-arr'})"><title>${esc(A.key)} → ${esc(B.key)}${bad ? ' · ' + esc(T('schedule violation', 'مخالفة جدول')) : ''}</title></path>`;
    }).join('');
    const tx = X(TODAY) + (rtl ? -dw / 2 : dw / 2);
    const svg = `<svg class="pj-gsvg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(T('Project timeline: bars from start to due date, diamonds for milestones, arrows for dependencies', 'الجدول الزمني للمشروع: أشرطة من البدء إلى الاستحقاق ومعالم على شكل ماسة وأسهم للاعتماديات'))}"><defs><marker id="pj-arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8z" class="pj-gmk"/></marker><marker id="pj-arr-bad" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8z" class="pj-gmk bad"/></marker></defs>
      <rect x="0" y="0" width="${W}" height="${HH}" class="pj-ghead"/>${bands}${grid}${head}${bars}${arrows}<g id="pj-today"><line x1="${tx}" x2="${tx}" y1="0" y2="${H}" class="pj-gtoday"/><rect x="${tx - 24}" y="2" width="48" height="16" rx="8" class="pj-gtlab"/><text x="${tx}" y="14" text-anchor="middle" class="pj-gtt">${T('Today', 'اليوم')}</text></g></svg>`;
    const labels = rows.map((r) => r.ms ? `<div class="pj-glrow"><span class="pj-diamond sm is-${tone2(r.ms.status)}"></span><span class="pj-clamp1"><b>${esc(L(r.ms.name))}</b></span>${U.status(r.ms.status)}</div>` : `<a class="pj-glrow" href="#/tasks/${r.tk.id}"><span class="mono pj-key">${r.tk.key}</span><span class="pj-clamp1">${esc(L(r.tk.title))}</span>${viol.some((v) => v[1] === r.tk.id) ? `<span class="pj-gwarn" title="${esc(T('Schedule violation', 'مخالفة جدول'))}">${ic('flag', 12)}</span>` : ''}</a>`).join('');
    return pjHead(p, T('Timeline', 'الجدول الزمني'), T('Bars run from start to due date. Arrows are finish-to-start dependencies; red means the schedule breaks one.', 'تمتد الأشرطة من البدء إلى الاستحقاق. الأسهم اعتماديات من النهاية إلى البداية؛ والأحمر يعني أن الجدول يخالف إحداها.'), `${U.seg([['day', T('Days', 'أيام')], ['week', T('Weeks', 'أسابيع')], ['month', T('Months', 'أشهر')]], S.tlZoom, 'pj-zoom')}<button class="btn" data-today>${ic('target', 15)}${T('Jump to today', 'الانتقال لليوم')}</button>${!readOnly(p) && has('task.assign') ? `<button class="btn btn-dark" data-adddep>${ic('link', 15)}${T('Add dependency', 'إضافة اعتمادية')}</button>` : ''}`)
      + `<div class="pj-toolbar">${viewTabs(p, 'timeline', q)}${filterBar(p, q)}</div>`
      + (sched.length || ms.length ? `<section class="card pj-gantt-card"><div class="pj-gantt" id="pj-gantt" tabindex="0" role="group" aria-label="${esc(T('Scrollable timeline', 'جدول زمني قابل للتمرير'))}"><div class="pj-gl"><div class="pj-glhead">${T('Task', 'المهمة')}</div>${labels}</div><div class="pj-gchart">${svg}</div></div></section>` : U.empty(T('Nothing to plot', 'لا شيء للرسم'), T('Give tasks a start and due date to see them here.', 'حدّد بدءاً واستحقاقاً للمهام لتظهر هنا.'), '', 'gantt'))
      + `<div class="grid g2 mt"><section class="card"><div class="card-head"><div><h2 class="h3">${T('Schedule conflicts', 'تعارضات الجدول')}</h2><div class="sub">${T('A blocked task starts before its blocker is due.', 'مهمة معطَّلة تبدأ قبل استحقاق المهمة المعطِّلة.')}</div></div>${viol.length ? U.badge(String(viol.length), 'red') : U.badge(T('None', 'لا يوجد'), 'green')}</div>
        ${viol.map(([a, b]) => { const A = D.task(a), B = D.task(b); return `<div class="pj-conf">${ic('flag', 15)}<div style="flex:1;min-width:0"><div class="pj-sub"><a class="pj-link" href="#/tasks/${a}">${A.key}</a> ${ic('arrowRight', 12, 'class="flip"')} <a class="pj-link" href="#/tasks/${b}">${B.key}</a></div><div class="muted pj-sub">${T(`${A.key} is due ${dshort(A.due)} but ${B.key} starts ${dshort(B.start)}.`, `استحقاق ${A.key} في ${dshort(A.due)} لكن ${B.key} تبدأ في ${dshort(B.start)}.`)}</div></div><button class="btn btn-sm btn-ghost" data-rmdep="${a}|${b}">${T('Remove link', 'إزالة الرابط')}</button></div>`; }).join('') || `<div class="hint">${T('All dependencies respect the schedule.', 'كل الاعتماديات تحترم الجدول.')}</div>`}</section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${T('Unscheduled', 'غير مجدولة')}</h2><div class="sub">${T('Missing a start or due date, so not on the chart.', 'ينقصها بدء أو استحقاق، لذا ليست في الرسم.')}</div></div>${U.badge(String(unsched.length), unsched.length ? 'amber' : 'green')}</div>
        ${unsched.map((x) => `<div class="pj-conf"><span class="mono pj-key">${x.key}</span><div style="flex:1;min-width:0" class="pj-clamp1">${esc(L(x.title))}</div><button class="btn btn-sm" data-sched="${x.id}">${ic('calendar', 13)}${T('Schedule', 'جدولة')}</button></div>`).join('') || `<div class="hint">${T('Every task has dates.', 'كل المهام لها تواريخ.')}</div>`}</section></div>`;
  },
  mount(root, p) {
    syncUrl(p.id); wireFilters(root, p);
    const toToday = () => { const t0 = $('#pj-today line', root); t0 && t0.scrollIntoView({ inline: 'center', block: 'nearest' }); };
    setTimeout(toToday, 0);
    on(root, 'click', '[data-today]', toToday);
    root.addEventListener('change', (e) => { const z = e.target.closest('[data-seg="pj-zoom"]'); if (z && e instanceof CustomEvent) { S.tlZoom = e.detail; P.render(); } });
    on(root, 'click', '[data-adddep]', () => depModal(p));
    on(root, 'click', '[data-rmdep]', (e, b) => { const [a, c] = b.dataset.rmdep.split('|'); removeDep(a, c); });
    on(root, 'click', '[data-sched]', (e, b) => {
      const tk = D.task(b.dataset.sched);
      P.modal({ title: T('Schedule', 'جدولة') + ' · ' + tk.key, body: `<div class="form-grid">${field(T('Start', 'البدء'), `<input type="date" class="input" id="sc-s" value="${tk.start || ''}">`, { id: 'sc-s' })}${field(T('Due', 'الاستحقاق'), `<input type="date" class="input" id="sc-d" value="${tk.due || ''}">`, { id: 'sc-d' })}</div><div id="sc-err" role="alert"></div>`, foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Save dates', 'حفظ التواريخ')}</button>`,
        onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { const s = $('#sc-s', el).value, d = $('#sc-d', el).value, err = $('#sc-err', el); const m = !s || !d ? T('Both dates are required to plot the task.', 'التاريخان مطلوبان لرسم المهمة.') : d < s ? T('Due date cannot be before the start date.', 'لا يمكن أن يسبق الاستحقاق تاريخ البدء.') : null; if (m) { err.innerHTML = `<div class="error-text">${ic('alert', 12)}${esc(m)}</div>`; return; } if (readOnly(p)) return roGuard(p); if (!has('task.update')) { err.innerHTML = `<div class="error-text">${ic('lock', 12)}${esc(T('Your role cannot edit tasks.', 'دورك لا يسمح بتعديل المهام.'))}</div>`; return; } tk.start = s; tk.due = d; tk.version++; close(); P.toast(esc(T(`${tk.key} scheduled`, `جُدولت ${tk.key}`))); P.render(); }) });
    });
  },
});

/* =========================================================
   Sprints + Backlog
   ========================================================= */
const sprintsOf = (pid) => D.sprints.filter((s) => s.project === pid);
const sTasks = (sid) => D.tasks.filter((x) => S.sprintOf[x.id] === sid);
const sPts = (s) => (s.status === 'Closed' ? s.points : [sTasks(s.id).filter((x) => x.status === 'Completed').reduce((a, x) => a + pts(x), 0), sTasks(s.id).filter((x) => x.status !== 'Cancelled').reduce((a, x) => a + pts(x), 0)]);
const unfinished = (sid) => sTasks(sid).filter((x) => !['Completed', 'Cancelled'].includes(x.status));
const SPR_TONE = { Active: 'blue', Planned: 'gray', Closed: 'green' };
const sprL = (s) => ({ Active: T('Active', 'نشط'), Planned: T('Planned', 'مخطط'), Closed: T('Closed', 'مغلق') }[s]);
function canPlan(p) { if (readOnly(p)) { roGuard(p); return false; } if (!has('task.assign')) { P.toast(esc(T('Your role cannot plan sprints (needs task.assign).', 'دورك لا يسمح بتخطيط السبرنتات (يتطلب task.assign).')), { tone: 'red', icon: 'lock' }); return false; } return true; }
function sprintCard(p, s, compact) {
  const [done, plan] = sPts(s), ts = sTasks(s.id), left = dayDiff(TODAY, s.end);
  return `<article class="card pj-sprint ${s.status === 'Active' ? 'is-active' : ''}" data-sprint-drop="${s.id}" aria-label="${esc(s.name)}">
    <div class="row between"><div class="row gap-sm"><h3 class="h3">${esc(s.name)}</h3>${U.badge(sprL(s.status), SPR_TONE[s.status], true)}</div>
      ${compact ? '' : `<div class="row gap-sm">${s.status === 'Planned' ? `<button class="btn btn-sm" data-start="${s.id}">${ic('play', 13)}${T('Start', 'بدء')}</button>` : ''}${s.status === 'Active' ? `<button class="btn btn-sm btn-dark" data-close-sprint="${s.id}">${ic('check', 13)}${T('Close sprint', 'إغلاق السبرنت')}</button>` : ''}</div>`}</div>
    <div class="muted pj-sub">${ic('calendar', 12)} ${dshort(s.start)} – ${dshort(s.end)}${s.status === 'Active' ? ` · <b class="${left < 3 ? 'pj-red' : ''}">${left >= 0 ? T(`${left} days left`, `باقي ${left} أيام`) : T('ended', 'انتهى')}</b>` : ''}</div>
    <p class="pj-goal">${ic('target', 14)}<span>${esc(L(s.goal))}</span></p>
    <div><div class="row between pj-sub"><span class="muted">${T('Points', 'النقاط')}</span><b class="num">${done} / ${plan}</b></div>${U.progress(plan ? done / plan : 0, s.status === 'Active')}</div>
    ${compact ? `<div class="muted pj-sub">${ts.length} ${T('tasks', 'مهام')} · ${T('drop a backlog item here', 'أفلت عنصراً من المتأخرات هنا')}</div>` : `<div class="pj-stasks">${ts.slice(0, 7).map((x) => `<a class="pj-issue" href="#/tasks/${x.id}"><span class="mono">${x.key}</span><span class="pj-clamp1">${esc(L(x.title))}</span><span class="pj-pts num">${pts(x)}</span>${U.status(x.status)}</a>`).join('') || `<div class="hint">${T('No tasks in this sprint yet. Plan work from the Backlog.', 'لا مهام في هذا السبرنت بعد. خطط العمل من المتأخرات.')}</div>`}${ts.length > 7 ? `<div class="muted pj-sub">+${ts.length - 7} ${T('more', 'أخرى')}</div>` : ''}</div>`}
  </article>`;
}
function closeSprintModal(p, s) {
  if (!canPlan(p)) return;
  const un = unfinished(s.id), [done, plan] = sPts(s), targets = sprintsOf(p.id).filter((x) => x.id !== s.id && x.status !== 'Closed');
  P.modal({
    title: T(`Close ${s.name}`, `إغلاق ${s.name}`), size: '620px',
    body: `<div class="banner info">${ic('info', 16)}<div>${T(`${done} of ${plan} points completed. ${un.length} task(s) are unfinished.`, `اكتملت ${done} من ${plan} نقطة. ${un.length} مهام غير مكتملة.`)}</div></div>
      ${un.length ? `<div class="list pj-report" style="margin-top:10px">${un.map((x) => `<div class="list-item"><span class="mono">${x.key}</span><span style="flex:1;min-width:0" class="pj-clamp1">${esc(L(x.title))}</span>${U.status(x.status)}<span class="pj-pts num">${pts(x)}</span></div>`).join('')}</div>
      <fieldset class="pj-fs" style="margin-top:12px"><legend class="label">${T('Move unfinished work to', 'نقل العمل غير المكتمل إلى')}</legend><div class="col pj-radios">
        <label class="x-radio"><input type="radio" name="dest" value="" checked> <span>${T('Backlog', 'المتأخرات')}</span></label>
        ${targets.map((x) => `<label class="x-radio"><input type="radio" name="dest" value="${x.id}"> <span>${esc(x.name)} <span class="muted">(${dshort(x.start)} – ${dshort(x.end)}, ${sprL(x.status)})</span></span></label>`).join('')}</div></fieldset>` : `<p class="muted">${T('Everything is done — nothing to move.', 'كل شيء مكتمل — لا شيء للنقل.')}</p>`}`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('check', 15)}${T('Close sprint', 'إغلاق السبرنت')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const dest = ($('input[name="dest"]:checked', el) || { value: '' }).value; close();
      un.forEach((x) => { dest ? (S.sprintOf[x.id] = dest) : delete S.sprintOf[x.id]; x.version++; });
      s.points = [done, plan]; s.status = 'Closed';
      P.toast(esc(T(`${s.name} closed — ${un.length} task(s) moved to ${dest ? D.sprints.find((x) => x.id === dest).name : 'Backlog'}`, `أُغلق ${s.name} — نُقلت ${un.length} مهام إلى ${dest ? D.sprints.find((x) => x.id === dest).name : 'المتأخرات'}`)), { icon: 'check' }); P.render();
    }),
  });
}
function newSprintModal(p) {
  if (!canPlan(p)) return;
  const n = Math.max(...D.sprints.map((x) => +x.name.replace(/\D/g, '') || 0)) + 1, last = sprintsOf(p.id).map((x) => x.end).sort().pop() || TODAY, st = addDays(last, 3);
  P.modal({ title: T('New sprint', 'سبرنت جديد'), body: `<div class="stack">${field(T('Name', 'الاسم'), `<input class="input" id="sp-n" value="Sprint ${n}">`, { req: true, id: 'sp-n' })}${field(T('Goal', 'الهدف'), `<input class="input" id="sp-g" placeholder="${esc(T('What should be true at the end?', 'ما الذي يجب أن يتحقق في النهاية؟'))}">`, { id: 'sp-g' })}<div class="form-grid">${field(T('Start', 'البدء'), `<input type="date" class="input" id="sp-s" value="${st}">`, { id: 'sp-s' })}${field(T('End', 'النهاية'), `<input type="date" class="input" id="sp-e" value="${addDays(st, 11)}">`, { id: 'sp-e' })}</div><div id="sp-err" role="alert"></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Create sprint', 'إنشاء السبرنت')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const nm = $('#sp-n', el).value.trim(), s = $('#sp-s', el).value, e = $('#sp-e', el).value, err = $('#sp-err', el);
      const m = !nm ? T('Name is required.', 'الاسم مطلوب.') : !s || !e || e <= s ? T('End date must be after the start date.', 'يجب أن يكون تاريخ النهاية بعد البدء.') : sprintsOf(p.id).some((x) => x.status !== 'Closed' && s <= x.end && e >= x.start) ? T('Dates overlap another open sprint.', 'التواريخ تتداخل مع سبرنت مفتوح آخر.') : null;
      if (m) { err.innerHTML = `<div class="error-text">${ic('alert', 12)}${esc(m)}</div>`; return; }
      const g = $('#sp-g', el).value.trim(); D.sprints.push({ id: P.uid('s'), project: p.id, name: nm, goal: [g || '—', g || '—'], start: s, end: e, status: 'Planned', points: [0, 0] }); close(); P.toast(esc(T(`${nm} created`, `أُنشئ ${nm}`))); P.render();
    }),
  });
}
function velocity(p) {
  const cl = sprintsOf(p.id).filter((s) => s.status !== 'Planned'); if (!cl.length) return '';
  const mx = Math.max(10, ...cl.map((s) => sPts(s)[1])), w = 44, h = 90;
  return `<svg viewBox="0 0 ${cl.length * 64 + 8} ${h + 28}" class="pj-vel" role="img" aria-label="${esc(T('Velocity: planned vs completed points per sprint', 'السرعة: النقاط المخططة مقابل المكتملة لكل سبرنت'))}">${cl.map((s, i) => { const [d, pl2] = sPts(s), x = 8 + i * 64; return `<rect x="${x}" y="${h - (pl2 / mx) * h}" width="${w / 2 - 2}" height="${(pl2 / mx) * h}" rx="4" fill="var(--line-2)"/><rect x="${x + w / 2}" y="${h - (d / mx) * h}" width="${w / 2 - 2}" height="${(d / mx) * h}" rx="4" fill="var(--brand)"/><text x="${x + w / 2 - 1}" y="${h + 14}" text-anchor="middle" font-size="10" fill="var(--muted)">${s.name.replace('Sprint ', 'S')}</text><text x="${x + w / 2 - 1}" y="${h + 25}" text-anchor="middle" font-size="9" fill="var(--faint)">${d}/${pl2}</text>`; }).join('')}</svg>`;
}
projPage('/projects/:id/sprints', ['Sprints', 'السبرنتات'], {
  render(p) {
    const ss = sprintsOf(p.id).sort((a, b) => (a.start < b.start ? 1 : -1));
    return pjHead(p, T('Sprints', 'السبرنتات'), T('One active sprint at a time. Closing a sprint decides where unfinished work goes.', 'سبرنت نشط واحد في كل مرة. إغلاق السبرنت يحدد وجهة العمل غير المكتمل.'), `${U.stateSwitcher('pj-sprints')}<a class="btn" href="#/projects/${p.id}/backlog">${ic('list', 15)}${T('Backlog', 'المتأخرات')}</a><button class="btn btn-dark" data-newsprint>${ic('plus', 15)}${T('New sprint', 'سبرنت جديد')}</button>`)
      + stateWrap('pj-sprints', ss.length ? `<div class="grid g-main"><div class="stack">${ss.map((s) => sprintCard(p, s)).join('')}</div><section class="card"><div class="card-head"><div><h2 class="h3">${T('Velocity', 'السرعة')}</h2><div class="sub">${T('Planned (grey) vs completed points', 'النقاط المخططة (رمادي) مقابل المكتملة')}</div></div></div>${velocity(p)}</section></div>` : U.empty(T('No sprints yet', 'لا سبرنتات بعد'), T('Create a sprint to plan work in short, dated cycles.', 'أنشئ سبرنت لتخطيط العمل في دورات قصيرة ومؤرخة.'), `<button class="btn btn-dark" data-newsprint>${T('New sprint', 'سبرنت جديد')}</button>`, 'layers'));
  },
  mount(root, p) {
    on(root, 'click', '[data-newsprint]', () => newSprintModal(p));
    on(root, 'click', '[data-start]', (e, b) => { if (!canPlan(p)) return; const s = D.sprints.find((x) => x.id === b.dataset.start), act = sprintsOf(p.id).find((x) => x.status === 'Active'); if (act) { P.toast(`<b>${esc(T('Cannot start', 'تعذر البدء'))}</b><br>${esc(T(`${act.name} is still active. Close it first.`, `${act.name} ما زال نشطاً. أغلقه أولاً.`))}`, { tone: 'red', icon: 'lock' }); return; } s.status = 'Active'; P.toast(esc(T(`${s.name} started`, `بدأ ${s.name}`)), { icon: 'play' }); P.render(); });
    on(root, 'click', '[data-close-sprint]', (e, b) => closeSprintModal(p, D.sprints.find((x) => x.id === b.dataset.closeSprint)));
  },
});

const orderedBacklog = (p) => {
  const ids = ptasks(p.id).filter((x) => !S.sprintOf[x.id] && !['Completed', 'Cancelled'].includes(x.status)).map((x) => x.id), ord = (S.order[p.id] ||= []);
  ids.forEach((i) => { if (!ord.includes(i)) ord.push(i); }); S.order[p.id] = ord.filter((i) => ids.includes(i));
  return S.order[p.id].map((i) => D.task(i));
};
function reorder(p, id, to) { // to: index in the ordered backlog
  if (!canPlan(p)) return false; const o = S.order[p.id], from = o.indexOf(id); if (from < 0 || to < 0 || to >= o.length) return false;
  o.splice(from, 1); o.splice(to, 0, id); return true;
}
function toSprint(p, id, sid) {
  if (!canPlan(p)) return; const s = D.sprints.find((x) => x.id === sid), tk = D.task(id);
  if (s.status === 'Closed') { P.toast(esc(T(`${s.name} is closed.`, `${s.name} مغلق.`)), { tone: 'red', icon: 'lock' }); return; }
  if (S.stale[id]) { P.toast(esc(T('Conflict (409): refresh this task first.', 'تعارض (409): حدّث هذه المهمة أولاً.')), { tone: 'red', icon: 'lock' }); return; }
  S.sprintOf[id] = sid; tk.version++; P.toast(esc(T(`${tk.key} added to ${s.name}`, `أُضيفت ${tk.key} إلى ${s.name}`))); P.render();
}
projPage('/projects/:id/backlog', ['Backlog', 'المتأخرات'], {
  render(p) {
    const bl = orderedBacklog(p), tot = bl.reduce((a, x) => a + pts(x), 0), open = sprintsOf(p.id).filter((s) => s.status !== 'Closed');
    return pjHead(p, T('Backlog', 'المتأخرات'), T(`${bl.length} items · ${tot} points. Order is priority: top first.`, `${bl.length} عناصر · ${tot} نقطة. الترتيب هو الأولوية: الأعلى أولاً.`), `${U.stateSwitcher('pj-backlog')}<a class="btn" href="#/projects/${p.id}/sprints">${ic('layers', 15)}${T('Sprints', 'السبرنتات')}</a>`)
      + stateWrap('pj-backlog', `<div class="grid g-main"><section class="card pj-blcard"><div class="card-head"><div><h2 class="h3">${T('Ordered backlog', 'المتأخرات المرتبة')}</h2><div class="sub">${T('Drag the handle, or focus it and press ↑ / ↓. Buttons do the same.', 'اسحب المقبض أو ركّز عليه واضغط ↑ / ↓. الأزرار تفعل الشيء نفسه.')}</div></div></div>
        ${bl.length ? `<ol class="pj-bl" aria-label="${T('Backlog order', 'ترتيب المتأخرات')}">${bl.map((x, i) => `<li class="pj-blrow" draggable="true" data-bl="${x.id}"><button class="pj-handle" data-handle="${x.id}" aria-label="${esc(T('Reorder', 'إعادة ترتيب'))} ${x.key}: ${esc(T(`position ${i + 1} of ${bl.length}. Use arrow up and down.`, `الموضع ${i + 1} من ${bl.length}. استخدم السهمين لأعلى ولأسفل.`))}">${ic('drag', 16)}</button><span class="pj-rank num">${i + 1}</span><a class="mono pj-key" href="#/tasks/${x.id}">${x.key}</a><a class="pj-blt pj-clamp1" href="#/tasks/${x.id}">${esc(L(x.title))}</a>${U.priority(x.priority)}<input type="number" min="1" max="21" class="input pj-pts-in num" data-pts="${x.id}" value="${pts(x)}" aria-label="${esc(T('Story points of', 'نقاط'))} ${x.key}"><div class="pj-bl-act"><button class="btn btn-ghost btn-sm btn-icon" data-up="${x.id}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(T('Move up', 'تحريك لأعلى'))} ${x.key}">${ic('arrowUp', 15)}</button><button class="btn btn-ghost btn-sm btn-icon" data-down="${x.id}" ${i === bl.length - 1 ? 'disabled' : ''} aria-label="${esc(T('Move down', 'تحريك لأسفل'))} ${x.key}">${ic('arrowDown', 15)}</button><select class="select pj-mini" data-tosprint="${x.id}" aria-label="${esc(T('Add to sprint', 'إضافة إلى سبرنت'))} ${x.key}"><option value="">${T('Sprint…', 'سبرنت…')}</option>${open.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div></li>`).join('')}</ol>` : U.empty(T('Backlog is clear', 'المتأخرات فارغة'), T('Every open task is planned in a sprint.', 'كل مهمة مفتوحة مخططة في سبرنت.'), '', 'check')}</section>
        <div class="stack">${open.map((s) => sprintCard(p, s, true)).join('') || `<div class="card"><div class="hint">${T('No open sprints.', 'لا سبرنتات مفتوحة.')}</div></div>`}</div></div>`);
  },
  mount(root, p) {
    const refocus = (sel0) => { const n = $(sel0); n && n.focus(); };
    on(root, 'click', '[data-up]', (e, b) => { const id = b.dataset.up; if (reorder(p, id, S.order[p.id].indexOf(id) - 1)) { P.render(); refocus(`[data-up="${id}"]`) || refocus(`[data-down="${id}"]`); } });
    on(root, 'click', '[data-down]', (e, b) => { const id = b.dataset.down; if (reorder(p, id, S.order[p.id].indexOf(id) + 1)) { P.render(); refocus(`[data-down="${id}"]`) || refocus(`[data-up="${id}"]`); } });
    root.addEventListener('keydown', (e) => { const h = e.target.closest && e.target.closest('[data-handle]'); if (!h || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return; e.preventDefault(); const id = h.dataset.handle, i = S.order[p.id].indexOf(id), to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : e.key === 'Home' ? 0 : S.order[p.id].length - 1; if (reorder(p, id, to)) { P.render(); P.toast(esc(T(`${D.task(id).key} moved to position ${to + 1}`, `نُقلت ${D.task(id).key} إلى الموضع ${to + 1}`)), { icon: 'arrowUp' }); refocus(`[data-handle="${id}"]`); } });
    root.addEventListener('change', (e) => {
      const s = e.target.closest('[data-tosprint]'); if (s) { if (s.value) toSprint(p, s.dataset.tosprint, s.value); return; }
      const n = e.target.closest('[data-pts]'); if (n) { const v = Math.max(1, Math.min(21, Math.round(+n.value || 1))); if (!has('task.update')) { P.toast(esc(T('Your role cannot edit tasks.', 'دورك لا يسمح بتعديل المهام.')), { tone: 'red', icon: 'lock' }); P.render(); return; } S.pts[n.dataset.pts] = v; D.task(n.dataset.pts).version++; P.toast(esc(T(`Points set to ${v}`, `ضُبطت النقاط على ${v}`))); P.render(); }
    });
    let drag = null;
    on(root, 'dragstart', '[data-bl]', (e, r) => { drag = r.dataset.bl; e.dataTransfer.setData('text/plain', drag); e.dataTransfer.effectAllowed = 'move'; r.classList.add('dragging'); });
    root.addEventListener('dragend', () => { drag = null; $$('.dragging,.drop-before,.drop-after,.drop', root).forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after', 'drop')); });
    root.addEventListener('dragover', (e) => {
      if (!drag) return; const r = e.target.closest('[data-bl]'), sp = e.target.closest('[data-sprint-drop]');
      if (r) { e.preventDefault(); const rc = r.getBoundingClientRect(), after = e.clientY > rc.top + rc.height / 2; $$('.drop-before,.drop-after', root).forEach((x) => x.classList.remove('drop-before', 'drop-after')); r.classList.add(after ? 'drop-after' : 'drop-before'); }
      else if (sp) { e.preventDefault(); sp.classList.add('drop'); }
    });
    root.addEventListener('dragleave', (e) => { const sp = e.target.closest('[data-sprint-drop]'); sp && !sp.contains(e.relatedTarget) && sp.classList.remove('drop'); });
    root.addEventListener('drop', (e) => {
      if (!drag) return; const id = drag, r = e.target.closest('[data-bl]'), sp = e.target.closest('[data-sprint-drop]'); e.preventDefault(); drag = null;
      if (sp) return toSprint(p, id, sp.dataset.sprintDrop);
      if (r && r.dataset.bl !== id) { const rc = r.getBoundingClientRect(), after = e.clientY > rc.top + rc.height / 2, o = S.order[p.id]; let to = o.indexOf(r.dataset.bl) + (after ? 1 : 0); if (o.indexOf(id) < to) to--; if (reorder(p, id, to)) { P.render(); refocus(`[data-handle="${id}"]`); } }
    });
  },
});

/* =========================================================
   /projects/:id/risks — register, 5x5 heat matrix, change requests
   ========================================================= */
const RSTAT = ['Open', 'Mitigated', 'Closed'];
const rLabel = (r) => 'R' + r.id.replace(/\D/g, '');
function riskModal(p, r) {
  if (readOnly(p)) return roGuard(p); if (!isMgr() && !has('task.update')) { P.toast(esc(T('Your role cannot edit risks.', 'دورك لا يسمح بتعديل المخاطر.')), { tone: 'red', icon: 'lock' }); return; }
  const v = r ? { title: L(r.title), probability: r.probability, impact: r.impact, owner: r.owner, response: L(r.response), due: r.due, status: r.status } : { title: '', probability: 3, impact: 3, owner: p.owner, response: '', due: addDays(TODAY, 14), status: 'Open' };
  P.modal({
    title: r ? T('Edit risk', 'تعديل خطر') + ' · ' + rLabel(r) : T('Add risk', 'إضافة خطر'), size: '640px',
    body: `<div class="stack">${field(T('Risk', 'الخطر'), `<input class="input" name="title" id="rk-t" value="${esc(v.title)}" placeholder="${esc(T('What could go wrong?', 'ما الذي قد يسوء؟'))}">`, { req: true, id: 'rk-t' })}
      <div class="form-grid">${field(T('Probability (1–5)', 'الاحتمالية (1–5)'), `<div class="x-rating" data-name="probability" data-value="${v.probability}" data-max="5"></div>`)}${field(T('Impact (1–5)', 'الأثر (1–5)'), `<div class="x-rating" data-name="impact" data-value="${v.impact}" data-max="5"></div>`)}</div>
      <div class="pj-scoreline" aria-live="polite">${T('Score', 'الدرجة')}: <span id="rk-sc"></span></div>
      <div class="form-grid">${field(T('Owner', 'المسؤول'), sel('owner', userOpts(p.members), v.owner, 'id="rk-o"'), { id: 'rk-o' })}${field(T('Status', 'الحالة'), sel('status', RSTAT.map((s) => [s, sl(s)]), v.status, 'id="rk-s"'), { id: 'rk-s' })}</div>
      ${field(T('Response / mitigation', 'الاستجابة / المعالجة'), `<textarea class="textarea" name="response" id="rk-r" rows="2">${esc(v.response)}</textarea>`, { id: 'rk-r' })}
      ${field(T('Response due', 'موعد الاستجابة'), `<input type="date" class="input" name="due" id="rk-d" value="${v.due}">`, { id: 'rk-d', req: true })}<div id="rk-err" role="alert"></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Save risk', 'حفظ الخطر')}</button>`,
    onMount: (el, close) => {
      const sc = () => { const s = v.probability * v.impact; $('#rk-sc', el).innerHTML = `<span class="pj-score is-${zone(s)}">${v.probability} × ${v.impact} = ${s}</span> <span class="muted">${{ high: T('High', 'مرتفع'), med: T('Medium', 'متوسط'), low: T('Low', 'منخفض') }[zone(s)]}</span>`; };
      track(el, v, (n, val) => { if (n === 'probability' || n === 'impact') { v[n] = +val || 1; sc(); } }); sc();
      $('[data-ok]', el).addEventListener('click', () => {
        const t0 = $('#rk-t', el).value.trim(), due = $('#rk-d', el).value, err = $('#rk-err', el);
        const m = !t0 ? T('Describe the risk.', 'صِف الخطر.') : !due ? T('A response due date is required.', 'موعد الاستجابة مطلوب.') : null;
        if (m) { err.innerHTML = `<div class="error-text">${ic('alert', 12)}${esc(m)}</div>`; return; }
        const data = { title: [t0, t0], probability: v.probability, impact: v.impact, owner: $('#rk-o', el).value, response: [$('#rk-r', el).value, $('#rk-r', el).value], due, status: $('#rk-s', el).value };
        if (r) Object.assign(r, data); else D.risks.push({ id: 'r' + (Math.max(...D.risks.map((x) => +x.id.slice(1))) + 1), project: p.id, ...data });
        close(); P.toast(esc(r ? T('Risk updated', 'تم تحديث الخطر') : T('Risk added', 'أُضيف الخطر'))); P.render();
      });
    },
  });
}
function crModal(p) {
  if (readOnly(p)) return roGuard(p); if (!isMgr()) return needMgr();
  P.modal({ title: T('New change request', 'طلب تغيير جديد'), body: `<div class="stack">${field(T('Title', 'العنوان'), `<input class="input" id="cr-t">`, { req: true, id: 'cr-t' })}<div class="form-grid">${field(T('Time impact (days)', 'الأثر على الوقت (أيام)'), `<div class="x-number" data-name="days" data-value="0" data-step="1" data-min="0"></div>`)}${field(T('Cost impact', 'الأثر على التكلفة'), `<div class="x-money" data-name="cost" data-value="0" data-currency="${p.currency}"></div>`)}</div>${field(T('Affected deliverables (comma separated)', 'المخرجات المتأثرة (مفصولة بفواصل)'), `<input class="input" id="cr-d">`, { id: 'cr-d' })}<div id="cr-err" role="alert"></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Submit request', 'إرسال الطلب')}</button>`,
    onMount: (el, close) => { const v = { days: 0, cost: 0 }; track(el, v); $('[data-ok]', el).addEventListener('click', () => { const t0 = $('#cr-t', el).value.trim(); if (!t0) { $('#cr-err', el).innerHTML = `<div class="error-text">${ic('alert', 12)}${T('Title is required.', 'العنوان مطلوب.')}</div>`; $('#cr-t', el).focus(); return; } const id = 'cr' + (Math.max(...D.changeRequests.map((x) => +x.id.slice(2))) + 1), dl = $('#cr-d', el).value.split(',').map((x) => x.trim()).filter(Boolean); D.changeRequests.push({ id, project: p.id, title: [t0, t0], time: `+${+v.days || 0} days`, cost: +v.cost || 0, status: 'Pending', by: D.me().id }); S.crImpact[id] = [dl, dl]; close(); P.toast(esc(T('Change request submitted for decision', 'أُرسل طلب التغيير للقرار'))); P.render(); }); },
  });
}
function decideCR(p, cr, ok) {
  if (!has('approval.decide')) { P.toast(esc(T('Only approvers can decide change requests.', 'يمكن للمعتمدين فقط البت في طلبات التغيير.')), { tone: 'red', icon: 'lock' }); return; }
  const days = parseInt(cr.time) || 0;
  P.modal({ title: ok ? T('Approve change request', 'الموافقة على طلب التغيير') : T('Reject change request', 'رفض طلب التغيير'),
    body: `${ok ? `<div class="banner warn">${ic('alert', 16)}<div>${T(`Approving moves the target date by +${days} days and raises the budget by ${money(cr.cost, p.currency)}.`, `الموافقة تؤخر التاريخ المستهدف ${days} يوماً وتزيد الميزانية ${money(cr.cost, p.currency)}.`)}</div></div>` : ''}<div style="margin-top:12px">${field(T('Decision note', 'ملاحظة القرار'), `<textarea class="textarea" id="cr-n" rows="2"></textarea>`, { id: 'cr-n', req: !ok })}</div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn ${ok ? 'btn-dark' : 'btn-danger'}" data-ok>${ok ? T('Approve', 'موافقة') : T('Reject', 'رفض')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const n = $('#cr-n', el).value.trim(); if (!ok && !n) { $('#cr-n', el).setAttribute('aria-invalid', 'true'); $('#cr-n', el).focus(); return; }
      cr.status = ok ? 'Approved' : 'Rejected'; cr.decision = { by: D.me().id, at: nowISO(), note: n };
      if (ok) { p.target = addDays(p.target, days); p.budget += cr.cost; const lines = D.budgetLines[p.id]; if (lines && cr.cost) lines.push([L(cr.title), L(cr.title), cr.cost, 0]); }
      close(); P.toast(esc(ok ? T(`Approved — target now ${dlong(p.target)}, budget ${money(p.budget, p.currency)}`, `تمت الموافقة — الهدف ${dlong(p.target)} والميزانية ${money(p.budget, p.currency)}`) : T('Change request rejected', 'تم رفض طلب التغيير'))); P.render();
    }) });
}
projPage('/projects/:id/risks', ['Risks', 'المخاطر'], {
  render(p, q) {
    const risks = D.risks.filter((r) => r.project === p.id), cell = q.cell || '', [cp, ci] = cell.split('-').map(Number);
    const shown = cell ? risks.filter((r) => r.probability === cp && r.impact === ci) : risks;
    const crs = D.changeRequests.filter((c) => c.project === p.id);
    const matrix = `<div class="pj-matrix" role="group" aria-label="${T('Risk heat matrix, probability by impact', 'مصفوفة المخاطر، الاحتمالية مقابل الأثر')}"><div class="pj-ylab">${T('Impact', 'الأثر')} ${ic('arrowUp', 12)}</div><div class="pj-mgrid">${[5, 4, 3, 2, 1].map((im) => `<span class="pj-axis">${im}</span>${[1, 2, 3, 4, 5].map((pr) => { const rs = risks.filter((r) => r.probability === pr && r.impact === im && r.status !== 'Closed'), s = pr * im; return `<button class="pj-hm is-${zone(s)}" data-cell="${pr}-${im}" aria-pressed="${cell === pr + '-' + im}" aria-label="${esc(T(`Probability ${pr}, impact ${im}, score ${s}: ${rs.length} risks`, `الاحتمالية ${pr} والأثر ${im} والدرجة ${s}: ${rs.length} مخاطر`))}"><span class="pj-hmn">${s}</span>${rs.map((r) => `<span class="pj-hmr">${rLabel(r)}</span>`).join('')}</button>`; }).join('')}`).join('')}<span></span>${[1, 2, 3, 4, 5].map((n) => `<span class="pj-axis">${n}</span>`).join('')}</div><div class="pj-xlab">${T('Probability', 'الاحتمالية')} ${ic('arrowRight', 12, 'class="flip"')}</div></div>`;
    return pjHead(p, T('Risks & changes', 'المخاطر والتغييرات'), T('Score = probability × impact (1–25). High 15+, medium 8–14, low under 8.', 'الدرجة = الاحتمالية × الأثر (1–25). مرتفع 15+ ومتوسط 8–14 ومنخفض أقل من 8.'), `${U.stateSwitcher('pj-risks')}<button class="btn btn-dark" data-addrisk>${ic('plus', 15)}${T('Add risk', 'إضافة خطر')}</button>`)
      + stateWrap('pj-risks', `<div class="grid g-main"><section class="card"><div class="card-head"><div><h2 class="h3">${T('Risk register', 'سجل المخاطر')}</h2><div class="sub">${cell ? T(`Filtered to probability ${cp}, impact ${ci}`, `مصفّاة: احتمالية ${cp} وأثر ${ci}`) : T(`${risks.length} risks`, `${risks.length} مخاطر`)}</div></div>${cell ? `<button class="btn btn-sm btn-ghost" data-cell-clear>${ic('x', 13)}${T('Clear', 'مسح')}</button>` : ''}</div>
        ${shown.length ? `<div class="table-wrap"><table class="table pj-table"><thead><tr><th>#</th><th>${T('Risk', 'الخطر')}</th><th>${T('P × I', 'ح × أ')}</th><th>${T('Owner', 'المسؤول')}</th><th>${T('Response', 'الاستجابة')}</th><th>${T('Due', 'الموعد')}</th><th>${T('Status', 'الحالة')}</th><th><span class="sr-only">${T('Edit', 'تعديل')}</span></th></tr></thead><tbody>${shown.sort((a, b) => rScore(b) - rScore(a)).map((r) => `<tr><td class="mono">${rLabel(r)}</td><td><b>${esc(L(r.title))}</b></td><td><span class="pj-score is-${zone(rScore(r))}" title="${esc(T(`Probability ${r.probability} × impact ${r.impact}`, `احتمالية ${r.probability} × أثر ${r.impact}`))}">${r.probability}×${r.impact} = ${rScore(r)}</span></td><td><div class="row gap-sm">${U.avatar(r.owner, 'sm')}${esc(uname(r.owner))}</div></td><td class="pj-resp">${esc(L(r.response))}</td><td><span class="pj-due ${r.due < TODAY && r.status === 'Open' ? 'is-late' : ''}">${dshort(r.due)}</span></td><td>${U.status(r.status)}</td><td><button class="btn btn-ghost btn-sm btn-icon" data-editrisk="${r.id}" aria-label="${esc(T('Edit', 'تعديل'))} ${rLabel(r)}">${ic('edit', 14)}</button></td></tr>`).join('')}</tbody></table></div>` : U.empty(T('No risks here', 'لا مخاطر هنا'), T('Nothing in this cell. Pick another or add a risk.', 'لا شيء في هذه الخلية. اختر أخرى أو أضف خطراً.'), '', 'shield')}</section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${T('Heat matrix', 'مصفوفة الحرارة')}</h2><div class="sub">${T('Select a cell to filter the register.', 'اختر خلية لتصفية السجل.')}</div></div></div>${matrix}</section></div>
        <section class="card mt"><div class="card-head"><div><h2 class="h3">${T('Change requests', 'طلبات التغيير')}</h2><div class="sub">${T('Each request shows its effect on time, cost and deliverables, and links to its decision.', 'يعرض كل طلب أثره على الوقت والتكلفة والمخرجات ويرتبط بقراره.')}</div></div><button class="btn btn-sm" data-addcr>${ic('plus', 14)}${T('New request', 'طلب جديد')}</button></div>
        ${crs.map((c) => { const dl = S.crImpact[c.id] ? L(S.crImpact[c.id]) : [], by = D.user(c.by); return `<div class="pj-cr"><div class="row between"><div><b>${esc(L(c.title))}</b><div class="muted pj-sub">${T('Requested by', 'طلبه')} ${esc(by ? L(by.name) : '—')}</div></div>${U.status(c.status)}</div>
          <div class="pj-impacts"><div><span class="muted">${ic('clock', 13)} ${T('Time', 'الوقت')}</span><b>${esc(c.time)}</b></div><div><span class="muted">${ic('dollar', 13)} ${T('Cost', 'التكلفة')}</span><b class="num">+${money(c.cost, p.currency)}</b></div><div><span class="muted">${ic('file', 13)} ${T('Deliverables', 'المخرجات')}</span><b>${dl.length ? esc(dl.join(T(', ', '، '))) : '—'}</b></div></div>
          <div class="pj-decision">${c.decision ? `${ic(c.status === 'Approved' ? 'check' : 'x', 14)}<span>${T('Decision', 'القرار')}: <b>${sl(c.status)}</b> ${T('by', 'بواسطة')} ${esc(uname(c.decision.by))} · ${dshort(c.decision.at)}${c.decision.note ? ` — <i>${esc(c.decision.note)}</i>` : ''}</span>` : `${ic('clock', 14)}<span>${T('Decision pending with', 'القرار معلق لدى')} <b>${esc(uname(p.owner))}</b></span>`}<a class="pj-link" href="#/approvals">${T('Decision record', 'سجل القرار')}</a>${!c.decision && has('approval.decide') && !readOnly(p) ? `<span class="pj-spacer"></span><button class="btn btn-sm btn-dark" data-cr-ok="${c.id}">${T('Approve', 'موافقة')}</button><button class="btn btn-sm" data-cr-no="${c.id}">${T('Reject', 'رفض')}</button>` : ''}</div></div>`; }).join('') || `<div class="hint">${T('No change requests.', 'لا طلبات تغيير.')}</div>`}</section>`);
  },
  mount(root, p) {
    on(root, 'click', '[data-cell]', (e, b) => { P.setQuery({ cell: P.query().cell === b.dataset.cell ? '' : b.dataset.cell }); P.render(); });
    on(root, 'click', '[data-cell-clear]', () => { P.setQuery({ cell: '' }); P.render(); });
    on(root, 'click', '[data-addrisk]', () => riskModal(p));
    on(root, 'click', '[data-editrisk]', (e, b) => riskModal(p, D.risks.find((r) => r.id === b.dataset.editrisk)));
    on(root, 'click', '[data-addcr]', () => crModal(p));
    on(root, 'click', '[data-cr-ok]', (e, b) => decideCR(p, D.changeRequests.find((c) => c.id === b.dataset.crOk), true));
    on(root, 'click', '[data-cr-no]', (e, b) => decideCR(p, D.changeRequests.find((c) => c.id === b.dataset.crNo), false));
  },
});

/* =========================================================
   /projects/:id/budget
   ========================================================= */
function ensureLines(p) { return (D.budgetLines[p.id] ||= [['Total budget', 'إجمالي الميزانية', p.budget, p.spent]]); }
function syncTotals(p) { const l = D.budgetLines[p.id]; if (l) { p.budget = l.reduce((a, x) => a + x[2], 0); p.spent = l.reduce((a, x) => a + x[3], 0); } }
const lineState = (pl2, act, th) => { const u = pl2 ? act / pl2 : act > 0 ? 9 : 0; return u > 1 ? ['over', 'red', T('Over budget', 'تجاوز الميزانية')] : u >= th ? ['near', 'amber', T('Near limit', 'قرب الحد')] : ['ok', 'green', T('On budget', 'ضمن الميزانية')]; };
function expenseModal(p) {
  if (readOnly(p)) return roGuard(p); if (!isMgr()) return needMgr();
  const lines = ensureLines(p); const v = { amount: 0 };
  P.modal({ title: T('Log expense', 'تسجيل مصروف'), body: `<div class="stack">${field(T('Budget line', 'بند الميزانية'), sel('line', lines.map((l, i) => [i, T(l[0], l[1])]), 0, 'id="ex-l"'), { id: 'ex-l' })}${field(T('Amount', 'المبلغ'), `<div class="x-money" data-name="amount" data-value="0" data-currency="${p.currency}"></div>`, { hint: T('Exact amount, up to 2 decimals.', 'المبلغ الدقيق بحد أقصى خانتين عشريتين.') })}${field(T('Note', 'ملاحظة'), `<input class="input" id="ex-n" placeholder="${esc(T('e.g. Staging servers — December', 'مثال: خوادم الاختبار — ديسمبر'))}">`, { id: 'ex-n' })}<div id="ex-err" role="alert"></div></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Log expense', 'تسجيل المصروف')}</button>`,
    onMount: (el, close) => { track(el, v); $('[data-ok]', el).addEventListener('click', () => { const a = Math.round((+v.amount || 0) * 100) / 100; if (!(a > 0)) { $('#ex-err', el).innerHTML = `<div class="error-text">${ic('alert', 12)}${T('Enter an amount above zero.', 'أدخل مبلغاً أكبر من صفر.')}</div>`; return; } lines[+$('#ex-l', el).value][3] = Math.round((lines[+$('#ex-l', el).value][3] + a) * 100) / 100; syncTotals(p); close(); P.toast(esc(T(`Logged ${money(a, p.currency)}`, `سُجّل ${money(a, p.currency)}`)), { icon: 'dollar' }); P.render(); }); },
  });
}
function lineModal(p) {
  if (readOnly(p)) return roGuard(p); if (!isMgr()) return needMgr();
  P.modal({ title: T('Add budget line', 'إضافة بند ميزانية'), body: `<div class="stack">${field(T('Name', 'الاسم'), `<input class="input" id="bl-n">`, { req: true, id: 'bl-n' })}${field(T('Planned amount', 'المبلغ المخطط'), `<div class="x-money" data-name="planned" data-value="0" data-currency="${p.currency}"></div>`)}<div id="bl-err" role="alert"></div></div>`, foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Add line', 'إضافة البند')}</button>`,
    onMount: (el, close) => { const v = { planned: 0 }; track(el, v); $('[data-ok]', el).addEventListener('click', () => { const n = $('#bl-n', el).value.trim(); if (!n) { $('#bl-err', el).innerHTML = `<div class="error-text">${ic('alert', 12)}${T('Name is required.', 'الاسم مطلوب.')}</div>`; return; } ensureLines(p).push([n, n, Math.round((+v.planned || 0) * 100) / 100, 0]); syncTotals(p); close(); P.toast(esc(T('Budget line added', 'أُضيف بند الميزانية'))); P.render(); }); },
  });
}
projPage('/projects/:id/budget', ['Budget', 'الميزانية'], {
  roles: ['owner', 'executive', 'manager'],
  render(p) {
    const lines = budgetLines(p), th = S.threshold[p.id] || 0.8, planned = lines.reduce((a, l) => a + l[2], 0), actual = lines.reduce((a, l) => a + l[3], 0), u = planned ? actual / planned : null;
    const hot = lines.filter((l) => l[2] && l[3] / l[2] >= th);
    const mx = Math.max(1, ...lines.map((l) => Math.max(l[2], l[3])));
    const chart = `<svg class="pj-bchart" viewBox="0 0 560 ${lines.length * 44 + 8}" role="img" aria-label="${esc(T('Planned versus actual spend per budget line', 'المخطط مقابل الفعلي لكل بند'))}">${lines.map((l, i) => { const y = 6 + i * 44, w1 = (l[2] / mx) * 420, w2 = (l[3] / mx) * 420, over = l[3] > l[2]; return `<text x="0" y="${y + 11}" class="pj-bl-t">${esc(T(l[0], l[1]))}</text><rect x="120" y="${y}" width="${Math.max(2, w1)}" height="12" rx="4" fill="var(--line-2)"/><rect x="120" y="${y + 16}" width="${Math.max(2, w2)}" height="12" rx="4" fill="${over ? 'var(--red)' : 'var(--brand)'}"/>`; }).join('')}</svg>`;
    return pjHead(p, T('Budget', 'الميزانية'), T(`Amounts in ${p.currency}, exact to two decimals.`, `المبالغ بعملة ${p.currency}، دقيقة لخانتين عشريتين.`), `${U.stateSwitcher('pj-budget')}<button class="btn" data-addline>${ic('plus', 15)}${T('Add line', 'إضافة بند')}</button><button class="btn btn-dark" data-expense>${ic('dollar', 15)}${T('Log expense', 'تسجيل مصروف')}</button>`)
      + stateWrap('pj-budget', (!lines.length ? U.empty(T('No budget set', 'لا ميزانية'), T('Add a budget line to start tracking planned versus actual spend.', 'أضف بند ميزانية لبدء تتبع المخطط مقابل الفعلي.'), `<button class="btn btn-dark" data-addline>${T('Add line', 'إضافة بند')}</button>`, 'dollar') : `
      ${u != null && u >= th ? `<div class="banner ${u > 1 ? 'danger' : 'warn'} mb" role="alert">${ic('alert', 18)}<div><b>${u > 1 ? T('Budget exceeded', 'تجاوز الميزانية') : T('Budget alert', 'تنبيه الميزانية')}</b><div>${T(`${F.pct(u)} of the budget is used — past the ${F.pct(th)} alert threshold.`, `استُخدم ${F.pct(u)} من الميزانية — تجاوز حد التنبيه ${F.pct(th)}.`)}</div></div></div>` : hot.length ? `<div class="banner warn mb" role="status">${ic('alert', 18)}<div><b>${T('Lines near their limit', 'بنود قرب حدها')}</b><div>${esc(arList(hot.map((l) => `${T(l[0], l[1])} (${F.pct(l[3] / l[2])})`)))} — ${T(`past ${F.pct(th)}`, `تجاوزت ${F.pct(th)}`)}</div></div></div>` : ''}
      <div class="grid g4"><div class="card kpi"><div class="label">${T('Planned', 'المخطط')}</div><div class="value num pj-kv">${money(planned, p.currency)}</div></div><div class="card kpi"><div class="label">${T('Actual', 'الفعلي')}</div><div class="value num pj-kv">${money(actual, p.currency)}</div></div><div class="card kpi"><div class="label">${T('Variance', 'الفرق')}</div><div class="value num pj-kv ${actual > planned ? 'pj-red' : ''}">${money(planned - actual, p.currency)}</div><div class="delta muted">${actual > planned ? T('over budget', 'فوق الميزانية') : T('remaining', 'متبقٍ')}</div></div><div class="card kpi"><div class="label">${T('Used', 'المستخدم')}</div><div class="value">${F.pct(u)}</div><div class="delta"><label class="row gap-sm pj-sub muted">${T('Alert at', 'تنبيه عند')}<select class="select pj-mini" data-th aria-label="${esc(T('Alert threshold', 'حد التنبيه'))}">${[0.7, 0.8, 0.9].map((x) => `<option value="${x}" ${x === th ? 'selected' : ''}>${F.pct(x)}</option>`).join('')}</select></label></div></div></div>
      <div class="grid g-main mt"><section class="card"><div class="card-head"><h2 class="h3">${T('Planned vs actual', 'المخطط مقابل الفعلي')}</h2></div><div class="table-wrap"><table class="table pj-table"><thead><tr><th>${T('Line', 'البند')}</th><th class="num">${T('Planned', 'المخطط')}</th><th class="num">${T('Actual', 'الفعلي')}</th><th class="num">${T('Variance', 'الفرق')}</th><th>${T('Used', 'المستخدم')}</th><th>${T('Status', 'الحالة')}</th></tr></thead><tbody>${lines.map((l) => { const st = lineState(l[2], l[3], th), used = l[2] ? l[3] / l[2] : 0; return `<tr><td><b>${esc(T(l[0], l[1]))}</b></td><td class="num">${money(l[2], p.currency)}</td><td class="num">${money(l[3], p.currency)}</td><td class="num ${l[3] > l[2] ? 'pj-red' : ''}">${money(l[2] - l[3], p.currency)}</td><td><div class="pj-prog">${U.progress(Math.min(1, used))}<b class="num">${F.pct(used)}</b></div></td><td>${U.badge(st[2], st[1], true)}</td></tr>`; }).join('')}</tbody><tfoot><tr><td><b>${T('Total', 'الإجمالي')}</b></td><td class="num"><b>${money(planned, p.currency)}</b></td><td class="num"><b>${money(actual, p.currency)}</b></td><td class="num"><b>${money(planned - actual, p.currency)}</b></td><td colspan="2"></td></tr></tfoot></table></div></section>
      <section class="card"><div class="card-head"><div><h2 class="h3">${T('By line', 'حسب البند')}</h2><div class="sub"><i class="pj-dot" style="background:var(--line-2)"></i>${T('Planned', 'المخطط')} <i class="pj-dot" style="background:var(--brand)"></i>${T('Actual', 'الفعلي')}</div></div></div>${chart}</section></div>`));
  },
  mount(root, p) {
    on(root, 'click', '[data-addline]', () => lineModal(p)); on(root, 'click', '[data-expense]', () => expenseModal(p));
    root.addEventListener('change', (e) => { const t1 = e.target.closest('[data-th]'); if (t1) { S.threshold[p.id] = +t1.value; P.toast(esc(T(`Alert threshold set to ${F.pct(+t1.value)}`, `ضُبط حد التنبيه على ${F.pct(+t1.value)}`))); P.render(); } });
  },
});

/* =========================================================
   /projects/:id/files
   ========================================================= */
const FICON = { design: 'image', pdf: 'file', code: 'git', video: 'video', image: 'image' };
const fsize = (n) => (n >= 1e6 ? F.num(n / 1e6, { maximumFractionDigits: 1 }) + ' MB' : F.num(Math.round(n / 1e3)) + ' KB');
const scanBadge = (s) => ({ clean: U.badge(T('Clean', 'سليم'), 'green', true), scanning: `<span class="badge b-amber pj-scan"><span class="spin pj-spin"></span>${T('Scanning…', 'جارٍ الفحص…')}</span>`, infected: U.badge(T('Infected', 'مصاب'), 'red', true) }[s]);
const sharePolicy = (p) => (S.share[p.id] || 'private');
function fileVersions(f) {
  return (S.fileVers[f.id] ||= Array.from({ length: f.versions }, (_, i) => { const v = f.versions - i; return { v, at: addDays(f.at.slice(0, 10), -(i * 6)), by: i % 2 ? (D.project(f.project).members[1] || f.by) : f.by, size: Math.round(f.size * (1 - i * 0.05)), note: v === 1 ? [`Initial upload`, 'الرفع الأول'] : [`Revision ${v}`, `التعديل ${v}`] }; }));
}
function addFile(p, name, size) {
  const ex = D.files.find((f) => f.project === p.id && f.name === name), me = D.me();
  if (ex) { ex.versions++; ex.at = nowISO(); ex.by = me.id; ex.scan = 'scanning'; ex.size = size || ex.size; delete S.fileVers[ex.id]; P.toast(esc(T(`New version v${ex.versions} of ${name}`, `نسخة جديدة v${ex.versions} من ${name}`)), { icon: 'upload' }); scanLater(ex); return; }
  const ext = (name.split('.').pop() || '').toLowerCase(), f = { id: P.uid('f'), project: p.id, name, size: size || 100000, type: ['png', 'jpg', 'jpeg', 'svg', 'fig'].includes(ext) ? 'design' : ext === 'pdf' ? 'pdf' : ['mp4', 'mov'].includes(ext) ? 'video' : 'code', versions: 1, by: me.id, at: nowISO(), shared: sharePolicy(p) === 'shared', scan: 'scanning' };
  D.files.unshift(f); P.toast(esc(T(`${name} uploaded — scanning`, `رُفع ${name} — جارٍ الفحص`)), { icon: 'upload' }); scanLater(f);
}
function scanLater(f) { setTimeout(() => { f.scan = 'clean'; if (/\/files/.test(location.hash)) P.render(); }, 3500); }
function versionsDrawer(p, f) {
  const vs = fileVersions(f), canDl = f.scan === 'clean';
  P.drawer({ title: f.name, body: `<div class="row wrap gap-sm" style="margin-bottom:14px">${U.badge('v' + f.versions + ' ' + T('current', 'الحالية'), 'dark')}${scanBadge(f.scan)}<span class="muted pj-sub">${fsize(f.size)}</span></div>
    <ol class="pj-vers" aria-label="${T('Version history', 'سجل النسخ')}">${vs.map((v, i) => `<li><span class="pj-vdot ${i === 0 ? 'is-cur' : ''}"></span><div style="flex:1;min-width:0"><div class="row between"><b>v${v.v}${i === 0 ? ' · ' + T('current', 'الحالية') : ''}</b><span class="muted pj-sub">${dlong(v.at)}</span></div><div class="pj-sub muted">${esc(uname(v.by))} · ${fsize(v.size)} · ${esc(L(v.note))}</div><div class="row gap-sm" style="margin-top:6px"><button class="btn btn-sm" data-vdl="${v.v}" ${i === 0 && !canDl ? 'aria-disabled="true"' : ''}>${ic('download', 13)}${T('Download', 'تنزيل')}</button>${i > 0 && !readOnly(p) ? `<button class="btn btn-sm btn-ghost" data-vrestore="${v.v}">${ic('history', 13)}${T('Restore as new version', 'استعادة كنسخة جديدة')}</button>` : ''}</div></div></li>`).join('')}</ol>`,
    onMount: (el, close) => {
      on(el, 'click', '[data-vdl]', (e, b) => { if (b.getAttribute('aria-disabled') === 'true') { P.toast(esc(T('Download is blocked until the malware scan is clean.', 'التنزيل محظور حتى يكتمل فحص البرمجيات الخبيثة بنجاح.')), { tone: 'amber', icon: 'lock' }); return; } P.toast(esc(T(`Downloading ${f.name} v${b.dataset.vdl}`, `تنزيل ${f.name} v${b.dataset.vdl}`)), { icon: 'download' }); });
      on(el, 'click', '[data-vrestore]', (e, b) => { if (needMgr() && !has('task.update')) return; f.versions++; f.at = nowISO(); delete S.fileVers[f.id]; close(); P.toast(esc(T(`v${b.dataset.vrestore} restored as v${f.versions}`, `استُعيدت v${b.dataset.vrestore} كـ v${f.versions}`)), { icon: 'history' }); P.render(); });
    } });
}
projPage('/projects/:id/files', ['Files', 'الملفات'], {
  render(p, q) {
    const pol = sharePolicy(p), all = D.files.filter((f) => f.project === p.id), files = q.q ? all.filter((f) => f.name.toLowerCase().includes(q.q.toLowerCase())) : all;
    return pjHead(p, T('Files', 'الملفات'), T('Every upload is scanned and versioned. Files are shared with the client only when allowed.', 'يُفحص كل ملف مرفوع ويُحفظ بنسخ. تُشارك الملفات مع العميل عند السماح فقط.'), U.stateSwitcher('pj-files'))
      + (readOnly(p) ? '' : `<section class="card mb"><div class="x-upload" data-name="files" data-accept="image/*,video/*,.pdf,.fig,.yaml,.zip" data-max="100MB"></div><div class="hint" style="margin-top:8px">${T('Uploading a file with the same name adds a new version.', 'رفع ملف بنفس الاسم يضيف نسخة جديدة.')}</div></section>`)
      + `<div class="banner info mb">${ic('shield', 16)}<div>${T('Sharing policy', 'سياسة المشاركة')}: <b>${pol === 'shared' ? T('shared with the client by default', 'مشاركة مع العميل افتراضياً') : T('private by default', 'خاصة افتراضياً')}</b> — ${T('files inherit it unless you override them.', 'ترثها الملفات ما لم تتجاوزها.')} <a class="pj-link" href="#/projects/${p.id}/settings">${T('Change in Settings', 'تغيير من الإعدادات')}</a></div></div>`
      + stateWrap('pj-files', files.length ? `<div class="card pj-tablecard"><div class="table-wrap"><table class="table pj-table"><thead><tr><th>${T('Name', 'الاسم')}</th><th>${T('Version', 'النسخة')}</th><th>${T('Size', 'الحجم')}</th><th>${T('Uploaded', 'رُفع')}</th><th>${T('Scan', 'الفحص')}</th><th>${T('Shared with client', 'مشارك مع العميل')}</th><th><span class="sr-only">${T('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${files.map((f) => `<tr><td><div class="row gap-sm"><span class="pj-fico">${ic(FICON[f.type] || 'file', 16)}</span><div><b class="pj-fname">${esc(f.name)}</b><div class="muted pj-sub">${esc(f.type)}</div></div></div></td><td><button class="pj-vbtn" data-versions="${f.id}" aria-label="${esc(T('Version history of', 'سجل نسخ'))} ${esc(f.name)}">v${f.versions} ${ic('history', 12)}</button></td><td class="num">${fsize(f.size)}</td><td><div class="row gap-sm">${U.avatar(f.by, 'sm')}<span class="pj-sub">${dshort(f.at)}</span></div></td><td>${scanBadge(f.scan)}</td>
        <td><div class="row gap-sm"><label class="x-switch"><input type="checkbox" data-share="${f.id}" ${f.shared ? 'checked' : ''} ${readOnly(p) ? 'disabled' : ''} aria-label="${esc(T('Share with client', 'مشاركة مع العميل'))}: ${esc(f.name)}"> <span class="sr-only">${T('Shared', 'مشارك')}</span></label><span class="pj-inh ${f.shared === (pol === 'shared') ? '' : 'is-ov'}" title="${esc(f.shared === (pol === 'shared') ? T('Inherited from project policy', 'موروثة من سياسة المشروع') : T('Overrides the project policy', 'تتجاوز سياسة المشروع'))}">${f.shared === (pol === 'shared') ? T('Inherited', 'موروث') : T('Override', 'تجاوز')}</span></div></td>
        <td class="pj-act"><button class="btn btn-ghost btn-sm btn-icon" data-fmenu="${f.id}" aria-haspopup="menu" aria-label="${esc(T('Actions for', 'إجراءات'))} ${esc(f.name)}">${ic('more', 16)}</button></td></tr>`).join('')}</tbody></table></div></div>` : U.empty(T('No files yet', 'لا ملفات بعد'), T('Upload the first file above.', 'ارفع أول ملف من الأعلى.'), '', 'file'));
  },
  mount(root, p) {
    root.addEventListener('change', (e) => {
      const up = e.target.closest('.x-upload'); if (up && e instanceof CustomEvent) { const list = Array.from(e.detail || []); list.forEach((f) => addFile(p, f.name || String(f), f.size)); list.length && P.render(); return; }
      const sh = e.target.closest('[data-share]'); if (!sh || e instanceof CustomEvent) return;
      const f = D.files.find((x) => x.id === sh.dataset.share), on2 = sh.checked;
      if (!has('project.manage')) { P.toast(esc(T('Only project managers can change client sharing.', 'يمكن لمديري المشاريع فقط تغيير المشاركة مع العميل.')), { tone: 'red', icon: 'lock' }); return P.render(); }
      if (on2 && f.scan !== 'clean') { P.toast(`<b>${esc(T('Sharing blocked', 'المشاركة محظورة'))}</b><br>${esc(T('The malware scan has not finished.', 'لم يكتمل فحص البرمجيات الخبيثة.'))}`, { tone: 'amber', icon: 'lock' }); return P.render(); }
      f.shared = on2; P.toast(esc(on2 ? T(`${f.name} is now visible in the client portal`, `${f.name} ظاهر الآن في بوابة العميل`) : T(`${f.name} removed from the client portal`, `أُزيل ${f.name} من بوابة العميل`)), { icon: on2 ? 'eye' : 'lock' }); P.render();
    });
    on(root, 'click', '[data-versions]', (e, b) => versionsDrawer(p, D.files.find((f) => f.id === b.dataset.versions)));
    on(root, 'click', '[data-fmenu]', (e, b) => { const f = D.files.find((x) => x.id === b.dataset.fmenu); menu(b, [{ id: 'versions', label: T('Version history', 'سجل النسخ'), icon: 'history' }, { id: 'dl', label: T('Download', 'تنزيل'), icon: 'download', disabled: f.scan !== 'clean' }, { id: 'newv', label: T('Upload new version', 'رفع نسخة جديدة'), icon: 'upload', disabled: readOnly(p) }], (id) => { if (id === 'versions') versionsDrawer(p, f); else if (id === 'dl') f.scan === 'clean' ? P.toast(esc(T(`Downloading ${f.name}`, `تنزيل ${f.name}`)), { icon: 'download' }) : P.toast(esc(T('Download is blocked until the scan is clean.', 'التنزيل محظور حتى يصبح الفحص سليماً.')), { tone: 'amber', icon: 'lock' }); else if (!roGuard(p)) { addFile(p, f.name, f.size); P.render(); } }); });
  },
});

/* =========================================================
   /projects/:id/settings
   ========================================================= */
const POLICIES = () => D.approvalTemplates.filter((t2) => ['task', 'content'].includes(t2.resource));
function projRoles(p) { return (S.roles[p.id] ||= Object.fromEntries(p.members.map((u) => [u, u === p.owner ? 'Project Manager' : u === 'u5' ? 'Reviewer' : 'Contributor']))); }
projPage('/projects/:id/settings', ['Settings', 'الإعدادات'], {
  roles: ['owner', 'executive', 'manager', 'lead'],
  render(p) {
    const roles = projRoles(p), pol = S.policy[p.id] || 'at1', ro = readOnly(p) || !isMgr(), dis = ro ? 'disabled' : '', free = D.users.filter((u) => u.status === 'active' && u.role !== 'client' && !p.members.includes(u.id));
    return pjHead(p, T('Project settings', 'إعدادات المشروع'), ro && !readOnly(p) ? T('You can view these settings. Changing them needs the project manager role.', 'يمكنك عرض هذه الإعدادات. تعديلها يتطلب دور مدير المشروع.') : '', '')
      + `<div class="pj-set">
      <section class="card"><div class="card-head"><div><h2 class="h3">${T('General', 'عام')}</h2><div class="sub">${T('Saved with optimistic concurrency — a stale form is rejected.', 'يُحفظ بالتحكم المتفائل في التزامن — تُرفض النسخة القديمة.')}</div></div>${U.badge('v' + (p.version || 1), 'gray')}</div>
        <div class="form-grid">${field(T('Name', 'الاسم'), `<input class="input" id="st-n" value="${esc(L(p.name))}" ${dis}>`, { id: 'st-n', req: true })}${field(T('Project code', 'رمز المشروع'), `<div class="input-group"><span class="mono">${p.code}</span><span class="muted pj-sub">${ic('lock', 12)} ${T('cannot be changed', 'لا يمكن تغييره')}</span></div>`)}
        ${field(T('Client reference', 'مرجع العميل'), `<input class="input" id="st-c" value="${esc(L(p.client))}" ${dis}>`, { id: 'st-c' })}${field(T('Department', 'القسم'), sel('dept', D.departments.map((d) => [d.id, L(d.name)]), p.dept, `id="st-d" ${dis}`), { id: 'st-d' })}
        ${field(T('Owner', 'المالك'), sel('owner', userOpts(D.users.filter((u) => u.status === 'active' && u.role !== 'client').map((u) => u.id)), p.owner, `id="st-o" ${dis}`), { id: 'st-o' })}${field(T('Visibility', 'الظهور'), sel('vis', [['members', T('Members only', 'الأعضاء فقط')], ['org', T('Whole organization', 'المؤسسة كاملة')], ['portal', T('Members + client portal', 'الأعضاء وبوابة العميل')]], p.visibility, `id="st-v" ${dis}`), { id: 'st-v' })}
        ${field(T('Start date', 'تاريخ البدء'), `<input type="date" class="input" id="st-s" value="${p.start}" ${dis}>`, { id: 'st-s' })}${field(T('Target date', 'التاريخ المستهدف'), `<input type="date" class="input" id="st-t" value="${p.target}" ${dis}>`, { id: 'st-t' })}</div>
        <div class="mt">${field(T('Objective', 'الهدف'), `<textarea class="textarea" id="st-ob" rows="2" ${dis}>${esc(L(p.objective))}</textarea>`, { id: 'st-ob' })}</div><div id="st-err" role="alert"></div>
        <div class="row mt"><button class="btn btn-dark" data-save-general ${dis}>${T('Save changes', 'حفظ التغييرات')}</button></div></section>
      <section class="card"><div class="card-head"><div><h2 class="h3">${T('Members & project roles', 'الأعضاء وأدوار المشروع')}</h2><div class="sub">${T('Project roles are separate from organization roles.', 'أدوار المشروع منفصلة عن أدوار المؤسسة.')}</div></div></div>
        <div class="list">${p.members.map((u) => `<div class="list-item pj-memrow">${U.avatar(u)}<div class="pj-memname"><b>${esc(uname(u))}</b><span class="muted">${esc(L(D.user(u).title))}</span></div>${u === p.owner ? `<span class="badge b-dark">${T('Owner', 'المالك')}</span>` : ''}<select class="select pj-mini" data-role-of="${u}" aria-label="${esc(T('Project role of', 'دور المشروع لـ'))} ${esc(uname(u))}" ${dis}>${roleOpts().map(([v, l]) => `<option value="${v}" ${roles[u] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${u === p.owner ? '<span class="pj-spacer"></span>' : `<button class="btn btn-ghost btn-sm btn-icon" data-rm-member="${u}" ${dis} aria-label="${esc(T('Remove', 'إزالة'))} ${esc(uname(u))}">${ic('x', 15)}</button>`}</div>`).join('')}</div>
        <div class="row wrap mt pj-addmem"><select class="select" id="st-au" aria-label="${esc(T('Member to add', 'عضو للإضافة'))}" ${dis}><option value="">${T('Add a member…', 'إضافة عضو…')}</option>${free.map((u) => `<option value="${u.id}">${esc(L(u.name))}</option>`).join('')}</select><select class="select" id="st-ar" aria-label="${esc(T('Role', 'الدور'))}" ${dis}>${roleOpts().map(([v, l]) => `<option value="${v}" ${v === 'Contributor' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><button class="btn" data-add-member ${dis}>${ic('plus', 15)}${T('Add', 'إضافة')}</button></div></section>
      <section class="card"><div class="card-head"><div><h2 class="h3">${T('Approval policy', 'سياسة الموافقة')}</h2><div class="sub">${T('Which approval template tasks follow on completion. In-flight approvals keep their pinned template version.', 'قالب الموافقة الذي تتبعه المهام عند الإكمال. تحتفظ الموافقات الجارية بنسخة القالب المثبتة.')}</div></div></div>
        <div class="grid g3 pj-pols" role="radiogroup" aria-label="${T('Approval policy', 'سياسة الموافقة')}">${[...POLICIES(), { id: 'none', name: ['No approval', 'بلا موافقة'], version: 0, steps: [], none: 1 }].map((t2) => `<button class="pj-pol" role="radio" aria-checked="${pol === t2.id}" data-policy="${t2.id}" ${dis}><div class="row between"><b>${esc(L(t2.name))}</b>${t2.version ? `<span class="badge">v${t2.version}</span>` : ''}</div><ol class="pj-psteps">${t2.steps.map((s, i) => `<li><span>${i + 1}</span>${esc(L(s.name))}<em class="muted">${esc(L(s.who))}</em></li>`).join('') || `<li class="muted">${T('Review only, no approver step.', 'مراجعة فقط بلا خطوة معتمِد.')}</li>`}</ol>${pol === t2.id ? `<span class="pj-tplck">${ic('check', 15)}</span>` : ''}</button>`).join('')}</div></section>
      <section class="card"><div class="card-head"><h2 class="h3">${T('Board & sharing', 'اللوحة والمشاركة')}</h2></div>
        <div class="form-grid">${['In Progress', 'In Review', 'Pending Approval'].map((s) => field(`${T('WIP limit', 'حد العمل الجاري')} — ${sl(s)}`, `<input type="number" class="input" min="0" max="50" data-wip="${s}" value="${S.wip[s] || 0}" ${dis}>`, { hint: T('0 = no limit. Limits are soft.', '0 = بلا حد. الحدود مرنة.') })).join('')}
        ${field(T('Default file sharing', 'مشاركة الملفات الافتراضية'), sel('share', [['private', T('Private (internal only)', 'خاصة (داخلية فقط)')], ['shared', T('Shared with the client portal', 'مشاركة مع بوابة العميل')]], sharePolicy(p), `data-share-policy ${dis}`))}</div></section>
      <section class="card pj-danger"><div class="card-head"><div><h2 class="h3">${T('Danger zone', 'منطقة الخطر')}</h2><div class="sub">${T('Archiving makes the project read-only for everyone.', 'الأرشفة تجعل المشروع للقراءة فقط للجميع.')}</div></div></div>
        ${p.status === 'Archived' ? `<div class="row between pj-dz"><div><b>${T('Restore project', 'استعادة المشروع')}</b><div class="muted pj-sub">${T('Only an owner can restore an archived project.', 'يمكن للمالك فقط استعادة مشروع مؤرشف.')}</div></div><button class="btn" data-restore ${P.state.role === 'owner' ? '' : 'aria-disabled="true"'}>${ic('refresh', 15)}${T('Restore', 'استعادة')}</button></div>` : `<div class="row between pj-dz"><div><b>${T('Archive this project', 'أرشفة هذا المشروع')}</b><div class="muted pj-sub">${T('Tasks, files and budget stop accepting changes. Data is kept.', 'تتوقف المهام والملفات والميزانية عن قبول التغييرات. البيانات محفوظة.')}</div></div><button class="btn btn-danger" data-archive ${isMgr() ? '' : 'aria-disabled="true"'}>${ic('lock', 15)}${T('Archive project', 'أرشفة المشروع')}</button></div>`}</section></div>`;
  },
  mount(root, p) {
    on(root, 'click', '[data-save-general]', () => {
      if (needMgr() || roGuard(p)) return;
      const n = $('#st-n', root).value.trim(), s = $('#st-s', root).value, t1 = $('#st-t', root).value, err = $('#st-err', root);
      const m = !n ? T('Name is required.', 'الاسم مطلوب.') : !s || !t1 || t1 < s ? T('Target date must be on or after the start date.', 'يجب أن يكون التاريخ المستهدف بعد تاريخ البدء.') : null;
      if (m) { err.innerHTML = `<div class="error-text" style="margin-top:8px">${ic('alert', 12)}${esc(m)}</div>`; return; }
      p.name = [n, n]; p.client = [$('#st-c', root).value, $('#st-c', root).value]; p.dept = $('#st-d', root).value; p.owner = $('#st-o', root).value; p.visibility = $('#st-v', root).value; p.start = s; p.target = t1; p.objective = [$('#st-ob', root).value, $('#st-ob', root).value]; p.version = (p.version || 1) + 1;
      if (!p.members.includes(p.owner)) p.members.push(p.owner); projRoles(p)[p.owner] = 'Project Manager';
      P.toast(esc(T(`Settings saved (v${p.version})`, `تم حفظ الإعدادات (v${p.version})`))); P.render();
    });
    root.addEventListener('change', (e) => {
      const r = e.target.closest('[data-role-of]'); if (r) { if (needMgr() || roGuard(p)) return P.render(); const u = r.dataset.roleOf, rs = projRoles(p); if (rs[u] === 'Project Manager' && r.value !== 'Project Manager' && Object.values(rs).filter((x) => x === 'Project Manager').length < 2) { P.toast(`<b>${esc(T('Not allowed', 'غير مسموح'))}</b><br>${esc(T('A project needs at least one Project Manager.', 'يحتاج المشروع إلى مدير مشروع واحد على الأقل.'))}`, { tone: 'red', icon: 'lock' }); return P.render(); } rs[u] = r.value; P.toast(esc(T(`${uname(u)} is now ${r.value}`, `${uname(u)} أصبح ${prl(r.value)}`))); return; }
      const w = e.target.closest('[data-wip]'); if (w) { if (needMgr()) return P.render(); S.wip[w.dataset.wip] = Math.max(0, +w.value || 0) || undefined; P.toast(esc(T('WIP limit updated', 'تم تحديث حد العمل الجاري'))); return; }
      const sp = e.target.closest('[data-share-policy]'); if (sp) { if (needMgr()) return P.render(); S.share[p.id] = sp.value; P.toast(esc(T('Default sharing updated — existing files keep their setting', 'تم تحديث المشاركة الافتراضية — تحتفظ الملفات الحالية بإعدادها'))); P.render(); }
    });
    on(root, 'click', '[data-add-member]', () => { if (needMgr() || roGuard(p)) return; const u = $('#st-au', root).value; if (!u) { $('#st-au', root).focus(); return; } p.members.push(u); projRoles(p)[u] = $('#st-ar', root).value; P.toast(esc(T(`${uname(u)} added to the project`, `أُضيف ${uname(u)} إلى المشروع`))); P.render(); });
    on(root, 'click', '[data-rm-member]', (e, b) => {
      if (needMgr() || roGuard(p)) return; const u = b.dataset.rmMember, open = ptasks(p.id).filter((x) => x.assignees.includes(u) && !['Completed', 'Cancelled'].includes(x.status));
      P.confirm({ title: T(`Remove ${uname(u)}?`, `إزالة ${uname(u)}؟`), danger: true, confirm: T('Remove member', 'إزالة العضو'), text: open.length ? T(`${uname(u)} has ${open.length} open task(s). They will become unassigned.`, `${uname(u)} لديه ${open.length} مهام مفتوحة. ستصبح غير مكلّفة.`) : T('They lose access to this project.', 'يفقد وصوله إلى هذا المشروع.'), onConfirm: () => { open.forEach((x) => { x.assignees = x.assignees.filter((a) => a !== u); x.version++; }); p.members = p.members.filter((x) => x !== u); delete projRoles(p)[u]; P.toast(esc(T('Member removed', 'أُزيل العضو'))); P.render(); } });
    });
    on(root, 'click', '[data-policy]', (e, b) => { if (needMgr() || roGuard(p)) return; S.policy[p.id] = b.dataset.policy; P.toast(esc(T('Approval policy updated — applies to new submissions', 'تم تحديث سياسة الموافقة — تسري على التسليمات الجديدة'))); P.render(); const n = $(`[data-policy="${b.dataset.policy}"]`); n && n.focus(); });
    on(root, 'click', '[data-archive]', (e, b) => { if (b.getAttribute('aria-disabled') === 'true') return needMgr(); archiveProject(p); });
    on(root, 'click', '[data-restore]', () => restoreProject(p));
  },
});

/* =========================================================
   /tasks/:id — helpers (timer, edit dialogs, stale edit, stepper)
   ========================================================= */
S.desc = {}; S.descDraft = {}; S.boot = Date.now(); S.openRev = S.openRev || {};
const DESC = {
  t103: '<p>Design the <b>checkout page</b>: cart summary, shipping, payment and confirmation. It must follow the approved Figma v3 system and ship with an RTL variant.</p><ul><li>Guest and signed-in flows</li><li>Inline validation states</li><li>Order total always visible</li></ul>',
  t102: '<p>Implement OAuth sign-in with an email fallback. Sessions use secure cookies with CSRF protection, and suspended members must be rejected.</p>',
  t104: '<p>Integrate the payment gateway behind the checkout. Blocked until the merchant sandbox keys arrive.</p>',
  t108: '<p>Audit the redesigned pages against WCAG 2.2 AA and fix every failure. Attach the audit report as a deliverable.</p>',
};
const descOf = (tk) => (S.desc[tk.id] != null ? S.desc[tk.id] : DESC[tk.id] || `<p>${esc(L(tk.title))}.</p>`);
const canEditTask = (tk) => { const p = D.project(tk.project); return !readOnly(p) && has('task.update') && !(P.state.role === 'employee' && !tk.assignees.includes(D.me().id)); };
const staleBlock = (tk) => { if (S.stale[tk.id]) { P.toast(`<b>${esc(T('Conflict (409)', 'تعارض (409)'))}</b><br>${esc(T('This task changed since you opened it. Refresh or review the changes first.', 'تغيّرت هذه المهمة منذ فتحتها. حدّث أو راجع التغييرات أولاً.'))}`, { tone: 'red', icon: 'lock' }); return true; } return false; };
const revNo = (tk) => (D.submissions[tk.id] || []).length;

/* ---- timer ---- */
const timerOf = (uid) => (D.activeTimer && D.activeTimer.user === uid ? D.activeTimer : S.timers[uid]);
const elapsedMs = (t) => (t.real ? Date.now() - t.real : P.now().getTime() - Date.parse(t.startedAt) + (Date.now() - S.boot));
const clock = (ms) => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return [h, m, x].map((n) => String(n).padStart(2, '0')).join(':'); };
function logEntry(tk, mins, note, source) {
  const m = Math.max(1, Math.round(mins)), me = D.me();
  D.timeEntries.unshift({ id: P.uid('te'), user: me.id, task: tk.id, start: nowISO(), end: nowISO(), mins: m, source, note: [note || '', note || ''], status: 'Draft' }); tk.logged += m; tk.version++; return m;
}
function stopTimer(tk, quiet) {
  const me = D.me(), t = timerOf(me.id); if (!t) return;
  const target = D.task(t.task), m = logEntry(target, elapsedMs(t) / 60000, '', 'timer');
  if (D.activeTimer && D.activeTimer.user === me.id) D.activeTimer = null; else delete S.timers[me.id];
  if (!quiet) { P.toast(esc(T(`Logged ${F.mins(m)} on ${target.key}`, `سُجّل ${F.mins(m)} على ${target.key}`)), { icon: 'timer' }); P.render(); }
}
function startTimer(tk) {
  const me = D.me(), p = D.project(tk.project);
  if (readOnly(p)) return roGuard(p);
  if (!(has('time.log') || has('project.manage'))) { P.toast(esc(T('Your role cannot log time.', 'دورك لا يسمح بتسجيل الوقت.')), { tone: 'red', icon: 'lock' }); return; }
  if (['Completed', 'Cancelled'].includes(tk.status)) { P.toast(esc(T(`Time can't be logged on a ${tk.status} task.`, `لا يمكن تسجيل الوقت على مهمة ${sl(tk.status)}.`)), { tone: 'red', icon: 'lock' }); return; }
  const go = () => { const t = { user: me.id, task: tk.id, startedAt: nowISO(), real: Date.now() }; if (D.activeTimer && D.activeTimer.user === me.id) D.activeTimer = t; else S.timers[me.id] = t; P.toast(esc(T(`Timer started on ${tk.key}`, `بدأ المؤقت على ${tk.key}`)), { icon: 'play' }); P.render(); };
  const cur = timerOf(me.id);
  if (cur) P.confirm({ title: T('Switch timer?', 'تبديل المؤقت؟'), text: T(`Only one timer can run at a time. The timer on ${D.task(cur.task).key} will be stopped and logged.`, `يعمل مؤقت واحد فقط في كل مرة. سيُوقف المؤقت على ${D.task(cur.task).key} ويُسجَّل.`), confirm: T('Stop and start here', 'إيقاف والبدء هنا'), onConfirm: () => { stopTimer(tk, true); go(); } }); else go();
}
function logTimeModal(tk) {
  const p = D.project(tk.project); if (roGuard(p)) return; if (!(has('time.log') || has('project.manage'))) { P.toast(esc(T('Your role cannot log time.', 'دورك لا يسمح بتسجيل الوقت.')), { tone: 'red', icon: 'lock' }); return; }
  const v = { duration: 60 };
  P.modal({ title: T('Log time', 'تسجيل وقت') + ' · ' + tk.key, body: `<div class="stack">${field(T('Duration', 'المدة'), `<div class="x-duration" data-name="duration" data-value="60"></div>`, { req: true })}${field(T('Note', 'ملاحظة'), `<input class="input" id="lt-n">`, { id: 'lt-n' })}<div id="lt-err" role="alert"></div></div>`, foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Log time', 'تسجيل الوقت')}</button>`,
    onMount: (el, close) => { track(el, v); $('[data-ok]', el).addEventListener('click', () => { const m = +v.duration; if (!(m > 0)) { $('#lt-err', el).innerHTML = `<div class="error-text">${ic('alert', 12)}${T('Enter a duration above zero.', 'أدخل مدة أكبر من صفر.')}</div>`; return; } close(); const r = logEntry(tk, m, $('#lt-n', el).value.trim(), 'manual'); P.toast(esc(T(`Logged ${F.mins(r)}`, `سُجّل ${F.mins(r)}`)), { icon: 'clock' }); P.render(); }); } });
}

/* ---- edit dialogs for side-panel fields ---- */
const EF = {
  title: { t: ['Title', 'العنوان'], material: 1, body: (tk) => `<input class="input" id="ef" value="${esc(L(tk.title))}" maxlength="140">`, get: (el) => $('#ef', el).value.trim(), check: (v) => (v ? null : ['Title is required.', 'العنوان مطلوب.']), set: (tk, v) => { tk.title = [v, v]; } },
  assignees: { t: ['Assignees', 'المكلّفون'], perm: 'task.assign', body: (tk, p) => `<div class="col pj-checks2">${p.members.map((u) => `<label class="x-check"><input type="checkbox" value="${u}" ${tk.assignees.includes(u) ? 'checked' : ''}> <span>${esc(uname(u))} <span class="muted">— ${esc(L(D.user(u).title))}</span></span></label>`).join('')}</div>`, get: (el) => $$('input:checked', el).map((i) => i.value), set: (tk, v) => { tk.assignees = v; } },
  reviewer: { t: ['Reviewer', 'المراجع'], perm: 'task.assign', body: (tk, p) => sel('r', userOpts(p.members, T('None', 'بلا')), tk.reviewer || '', 'id="ef"'), get: (el) => $('#ef', el).value || null, set: (tk, v) => { tk.reviewer = v; } },
  approver: { t: ['Approver', 'المعتمِد'], perm: 'task.assign', body: (tk, p) => sel('a', userOpts(p.members, T('None (no approval step)', 'بلا (بدون خطوة موافقة)')), tk.approver || '', 'id="ef"'), get: (el) => $('#ef', el).value || null, set: (tk, v) => { tk.approver = v; } },
  priority: { t: ['Priority', 'الأولوية'], body: (tk) => sel('p', Object.keys(PRIO).map((x) => [x, pl(x)]), tk.priority, 'id="ef"'), get: (el) => $('#ef', el).value, set: (tk, v) => { tk.priority = v; } },
  dates: { t: ['Dates', 'التواريخ'], body: (tk) => `<div class="form-grid">${field(T('Start', 'البدء'), `<input type="date" class="input" id="ef-s" value="${tk.start || ''}">`, { id: 'ef-s' })}${field(T('Due', 'الاستحقاق'), `<input type="date" class="input" id="ef-d" value="${tk.due || ''}">`, { id: 'ef-d' })}</div>`, get: (el) => ({ s: $('#ef-s', el).value || null, d: $('#ef-d', el).value || null }), check: (v) => (v.s && v.d && v.d < v.s ? ['Due date cannot be before the start date.', 'لا يمكن أن يسبق الاستحقاق تاريخ البدء.'] : null), set: (tk, v) => { tk.start = v.s; tk.due = v.d; } },
  estimate: { t: ['Estimate', 'التقدير'], track: 'estimate', body: (tk) => `<div class="x-duration" data-name="estimate" data-value="${tk.estimate}"></div>`, get: (el, tv) => +tv.estimate, set: (tk, v) => { tk.estimate = v; } },
  tags: { t: ['Tags', 'الوسوم'], track: 'tags', body: (tk) => `<div class="x-tags" data-name="tags" data-value='${esc(JSON.stringify(tk.tags))}'></div>`, get: (el, tv) => (Array.isArray(tv.tags) ? tv.tags : []), set: (tk, v) => { tk.tags = v; } },
  phase: { t: ['Phase', 'المرحلة'], body: (tk) => sel('ph', [['', T('No phase', 'بلا مرحلة')], ...(D.phases[tk.project] || []).map((x) => [x[0], T(x[0], x[1])])], tk.phase || '', 'id="ef"'), get: (el) => $('#ef', el).value || null, set: (tk, v) => { tk.phase = v; } },
};
function editField(tk, key) {
  const p = D.project(tk.project), cfg = EF[key];
  if (roGuard(p) || staleBlock(tk)) return;
  if (!has(cfg.perm || 'task.update') || (P.state.role === 'employee' && !tk.assignees.includes(D.me().id))) { P.toast(esc(T(`Your role cannot change ${L(cfg.t).toLowerCase()} here.`, `دورك لا يسمح بتغيير ${L(cfg.t)} هنا.`)), { tone: 'red', icon: 'lock' }); return; }
  const tv = { estimate: tk.estimate, tags: tk.tags };
  P.modal({ title: T('Edit', 'تعديل') + ' ' + L(cfg.t).toLowerCase() + ' · ' + tk.key, body: `${field(L(cfg.t), cfg.body(tk, p))}${cfg.material && ['Pending Approval', 'Completed'].includes(tk.status) ? `<div class="banner warn" style="margin-top:12px">${ic('alert', 16)}<div>${T('This is a material change. Saving it will create a new revision and reopen review.', 'هذا تغيير جوهري. حفظه سينشئ مراجعة جديدة ويعيد فتح المراجعة.')}</div></div>` : ''}<div id="ef-err" role="alert"></div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Save', 'حفظ')}</button>`,
    onMount: (el, close) => { if (cfg.track) track(el, tv); $('[data-ok]', el).addEventListener('click', () => {
      const val = cfg.get(el, tv), er = cfg.check && cfg.check(val); if (er) { $('#ef-err', el).innerHTML = `<div class="error-text" style="margin-top:8px">${ic('alert', 12)}${esc(T(er[0], er[1]))}</div>`; return; }
      close(); const apply = () => cfg.set(tk, val);
      if (cfg.material) materialEdit(tk, T(cfg.t[0], cfg.t[1]), apply); else { apply(); tk.version++; P.toast(esc(T(`${cfg.t[0]} updated (now v${tk.version})`, `تم تحديث ${cfg.t[1]} (الإصدار v${tk.version})`))); P.render(); }
    }); } });
}

/* ---- simulated stale edit (409) ---- */
function simulateStale(tk) {
  if (S.stale[tk.id]) return;
  const other = D.users.find((u) => u.id !== D.me().id && tk.assignees.concat(['u1', 'u5']).includes(u.id)) || D.users[0], nextP = { Low: 'Normal', Normal: 'High', High: 'Urgent', Urgent: 'High' }[tk.priority];
  S.stale[tk.id] = { base: tk.version, by: other.id, theirs: { priority: nextP, due: addDays(tk.due || TODAY, 1) }, mine: { priority: tk.priority, due: tk.due || TODAY } };
  P.toast(esc(T('Simulated: someone else saved this task.', 'محاكاة: شخص آخر حفظ هذه المهمة.')), { icon: 'alert', tone: 'amber' }); P.render();
}
function refreshStale(tk) { const s = S.stale[tk.id]; tk.priority = s.theirs.priority; tk.due = s.theirs.due; tk.version = s.base + 1; delete S.stale[tk.id]; P.toast(esc(T(`Refreshed to v${tk.version}`, `تم التحديث إلى v${tk.version}`)), { icon: 'refresh' }); P.render(); }
function reviewStale(tk) {
  const s = S.stale[tk.id], rows = [['priority', T('Priority', 'الأولوية'), pl(s.mine.priority), pl(s.theirs.priority)], ['due', T('Due date', 'تاريخ الاستحقاق'), dlong(s.mine.due), dlong(s.theirs.due)]];
  P.modal({ title: T('Review changes', 'مراجعة التغييرات'), size: '600px', body: `<p class="muted" style="margin:0 0 12px">${T(`${uname(s.by)} saved v${s.base + 1} while you had v${s.base} open. Choose a value for each field.`, `حفظ ${uname(s.by)} الإصدار v${s.base + 1} بينما كان لديك v${s.base} مفتوحاً. اختر قيمة لكل حقل.`)}</p>
    <div class="pj-diff">${rows.map(([k, l, mine, theirs]) => `<fieldset class="pj-fs"><legend class="label">${l}</legend><div class="grid g2"><label class="x-radio"><input type="radio" name="d-${k}" value="mine"> <span>${T('Keep mine', 'إبقاء قيمتي')}: <b>${esc(mine)}</b></span></label><label class="x-radio"><input type="radio" name="d-${k}" value="theirs" checked> <span>${T('Take theirs', 'أخذ قيمتهم')}: <b>${esc(theirs)}</b></span></label></div></fieldset>`).join('')}</div>`,
    foot: `<button class="btn" data-close>${T('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${T('Apply and continue', 'تطبيق ومتابعة')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      const pick = (k) => $(`input[name="d-${k}"]:checked`, el).value; let mineKept = false;
      ['priority', 'due'].forEach((k) => { if (pick(k) === 'theirs') tk[k] = s.theirs[k]; else { tk[k] = s.mine[k]; mineKept = true; } });
      tk.version = s.base + (mineKept ? 2 : 1); delete S.stale[tk.id]; close(); P.toast(esc(T(`Resolved — saved as v${tk.version}`, `تمت التسوية — حُفظ كـ v${tk.version}`)), { icon: 'check' }); P.render();
    }) });
}

/* ---- approval stepper ---- */
function stepperHTML(tk) {
  const ap = approvalFor(tk), pol = S.policy[tk.project] || 'at1'; if (pol === 'none' && !ap) return '';
  if (!ap && !tk.approver) return '';
  const tpl = D.approvalTemplates.find((x) => x.id === (ap ? ap.template : pol)) || D.approvalTemplates[0], cur = ap ? ap.step : -1, st = ap ? ap.status : 'Preview';
  const who = (i) => (ap && i === cur ? ap.stepAssignees.map(uname).join(', ') : i === 0 ? uname(tk.reviewer) : uname(tk.approver));
  const items = tpl.steps.map((s, i) => { const k = st === 'Approved' ? 'done' : st === 'Preview' ? 'todo' : i < cur ? 'done' : i === cur ? (st === 'Pending' ? 'cur' : st === 'Superseded' ? 'old' : 'bad') : 'todo'; return `<li class="pj-ap is-${k}"><span class="pj-apdot">${k === 'done' ? ic('check', 13) : k === 'bad' ? ic('x', 13) : i + 1}</span><div><b>${esc(L(s.name))}</b><div class="muted pj-sub">${esc(who(i))}${k === 'cur' ? ' · ' + T('waiting', 'بانتظار') : k === 'done' ? ' · ' + T('approved', 'وافق') : ''}</div></div></li>`; }).join('');
  return `<section class="card pj-apcard"><div class="card-head"><div><h2 class="h3">${T('Approval progress', 'تقدم الموافقة')}</h2><div class="sub">${esc(L(tpl.name))} · v${tpl.version}${ap ? ` · ${T('revision', 'مراجعة')} ${ap.rev}` : ''}</div></div><div class="row gap-sm">${ap ? U.status(ap.status) : U.badge(T('Not started', 'لم تبدأ'), 'gray')}${ap && ap.escalated ? U.badge(T('Escalated', 'مُصعَّدة'), 'red') : ''}</div></div>
    <ol class="pj-aps">${items}</ol>${ap ? `<div class="row between" style="margin-top:12px"><span class="muted pj-sub">${ic('clock', 12)} ${T('Due', 'الموعد')} ${dtime(ap.due)}</span><a class="btn btn-sm" href="#/approvals/requests/${ap.id}">${T('Open approval request', 'فتح طلب الموافقة')} ${ap.id}${ic('chevRight', 13, 'class="flip"')}</a></div>` : `<div class="hint" style="margin-top:10px">${T('The approval request starts once review passes.', 'يبدأ طلب الموافقة بعد اجتياز المراجعة.')}</div>`}</section>`;
}

/* ---- primary actions legal for the current role ---- */
function actionDef(tk, to) {
  const f = tk.status, prev = S.prev[tk.id] || 'In Progress';
  const m = {
    'To Do': f === 'Backlog' ? [T('Move to To Do', 'نقل إلى للتنفيذ'), 'arrowRight', ''] : [T('Unblock to To Do', 'فك التعطيل إلى للتنفيذ'), 'play', f === 'Blocked' && prev === 'To Do' ? 'dark' : 'ghost'],
    'In Progress': f === 'Completed' ? [T('Reopen', 'إعادة فتح'), 'refresh', ''] : f === 'Changes Requested' ? [T('Resume work', 'استئناف العمل'), 'play', 'dark'] : f === 'Blocked' ? [prev === 'In Progress' ? T('Unblock', 'فك التعطيل') : T('Unblock to In Progress', 'فك التعطيل إلى قيد التنفيذ'), 'play', prev === 'In Progress' ? 'dark' : 'ghost'] : [T('Start work', 'بدء العمل'), 'play', 'dark'],
    Submitted: [T('Submit for review', 'تسليم للمراجعة'), 'send', 'dark'], 'In Review': [T('Start review', 'بدء المراجعة'), 'eye', 'dark'], 'Pending Approval': [T('Send for approval', 'إرسال للموافقة'), 'approve', 'dark'],
    'Changes Requested': [T('Request changes', 'طلب تعديلات'), 'edit', ''], Completed: [f === 'Pending Approval' ? T('Approve', 'موافقة') : T('Approve & complete', 'موافقة وإكمال'), 'check', 'dark'], Blocked: [T('Mark blocked', 'تعليم كمعطلة'), 'lock', ''], Rejected: [T('Reject', 'رفض'), 'x', 'danger'],
  };
  return m[to];
}
function legalActions(tk) {
  const out = [];
  (D.transitions[tk.status] || []).forEach((to) => { if (to === 'Cancelled') return; const g = guard(tk, to); if (g.ok || g.code === 'dependency') { const [label, icon, variant] = actionDef(tk, to); out.push({ to, label, icon, variant, g }); } });
  const rank = { dark: 0, '': 1, ghost: 2, danger: 3 }; return out.sort((a, b) => rank[a.variant] - rank[b.variant]);
}
const mention = (s) => esc(s).replace(/@[^\s.,;:!?)<]+/g, (m) => `<span class="pj-mention">${m}</span>`);

/* =========================================================
   /tasks/:id — page
   ========================================================= */
const TABS = [['details', 'Details', 'التفاصيل'], ['deps', 'Dependencies', 'الاعتماديات'], ['files', 'Deliverables', 'المخرجات'], ['subs', 'Submissions', 'التسليمات'], ['talk', 'Discussion', 'النقاش'], ['activity', 'Activity', 'النشاط'], ['time', 'Time', 'الوقت']];
const FROZEN = ['Submitted', 'In Review', 'Pending Approval', 'Completed', 'Cancelled'];
function tabDetails(tk, p) {
  const ac = AC(tk.id), done = acDone(tk.id), ed = canEditTask(tk), frozen = FROZEN.includes(tk.status), cl = D.checklists[tk.id] || [], kids = children(tk.id), clDone = cl.filter((x) => x[2]).length;
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Description', 'الوصف')}</h2><div class="sub">${T('Rich text. @mention a teammate to notify them.', 'نص منسق. اذكر زميلاً بـ @ لإبلاغه.')}</div></div>${ed ? `<div class="row gap-sm"><button class="btn btn-sm btn-ghost" data-desc-discard ${S.descDraft[tk.id] == null ? 'aria-disabled="true"' : ''}>${T('Discard', 'تجاهل')}</button><button class="btn btn-sm btn-dark" data-desc-save ${S.descDraft[tk.id] == null ? 'aria-disabled="true"' : ''}>${T('Save description', 'حفظ الوصف')}</button></div>` : ''}</div>
    ${ed ? `<div class="x-rich" data-name="description" data-value="${esc(S.descDraft[tk.id] != null ? S.descDraft[tk.id] : descOf(tk))}"></div>` : `<div class="pj-rich">${descOf(tk)}</div>`}</section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${T('Acceptance criteria', 'معايير القبول')}</h2><div class="sub">${frozen ? T('Frozen while the task is in review or done.', 'مجمّدة أثناء المراجعة أو بعد الإنجاز.') : T('All must be confirmed before you can submit.', 'يجب تأكيدها كلها قبل التسليم.')}</div></div>${ac.length ? `<span class="badge ${done.every(Boolean) ? 'b-green' : ''}">${done.filter(Boolean).length}/${ac.length}</span>` : ''}</div>
    ${ac.length ? `<div class="col" style="gap:4px">${ac.map((a, i) => `<label class="x-check pj-row-check"><input type="checkbox" data-ac="${i}" ${done[i] ? 'checked' : ''} ${ed && !frozen ? '' : 'disabled'}> <span>${esc(L(a))}</span></label>`).join('')}</div>` : `<div class="hint">${T('No acceptance criteria yet.', 'لا معايير قبول بعد.')}</div>`}
    ${ed ? `<form class="pj-inline-add" data-add-ac-form><input class="input" placeholder="${esc(T('Add a criterion…', 'أضف معياراً…'))}" aria-label="${esc(T('New acceptance criterion', 'معيار قبول جديد'))}"><button class="btn btn-sm">${ic('plus', 14)}${T('Add', 'إضافة')}</button></form>` : ''}</section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${T('Checklist', 'قائمة التحقق')}</h2><div class="sub">${T('Personal steps. Unlike acceptance criteria, these never block submission.', 'خطوات شخصية. لا تمنع التسليم بخلاف معايير القبول.')}</div></div>${cl.length ? `<span class="badge">${clDone}/${cl.length}</span>` : ''}</div>${cl.length ? U.progress(clDone / cl.length) : ''}
    <div class="col" style="gap:4px;margin-top:10px">${cl.map((x, i) => `<label class="x-check pj-row-check"><input type="checkbox" data-chk="${i}" ${x[2] ? 'checked' : ''} ${ed ? '' : 'disabled'}> <span class="${x[2] ? 'pj-done' : ''}">${esc(L(x))}</span></label>`).join('') || `<div class="hint">${T('Empty checklist.', 'قائمة فارغة.')}</div>`}</div>
    ${ed ? `<form class="pj-inline-add" data-add-chk-form><input class="input" placeholder="${esc(T('Add an item…', 'أضف عنصراً…'))}" aria-label="${esc(T('New checklist item', 'عنصر جديد'))}"><button class="btn btn-sm">${ic('plus', 14)}${T('Add', 'إضافة')}</button></form>` : ''}</section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${T('Subtasks', 'المهام الفرعية')}</h2><div class="sub">${T('Progress counts subtasks instead of their parent.', 'يحتسب التقدم المهام الفرعية بدلاً من الأم.')}</div></div>${kids.length ? `<span class="badge">${kids.filter((x) => x.status === 'Completed').length}/${kids.length}</span>` : ''}</div>
    ${kids.map((k) => `<a class="pj-issue" href="#/tasks/${k.id}"><span class="mono">${k.key}</span><span class="pj-clamp1">${esc(L(k.title))}</span>${avs(k.assignees)}${U.status(k.status)}</a>`).join('') || `<div class="hint">${T('No subtasks.', 'لا مهام فرعية.')}</div>`}
    ${ed && !tk.parent ? `<form class="pj-inline-add" data-add-sub-form><input class="input" placeholder="${esc(T('Add a subtask…', 'أضف مهمة فرعية…'))}" aria-label="${esc(T('New subtask title', 'عنوان المهمة الفرعية'))}"><button class="btn btn-sm">${ic('plus', 14)}${T('Add', 'إضافة')}</button></form>` : ''}</section>`;
}
function tabDeps(tk, p) {
  const by = blockersOf(tk.id), bl = blockedBy(tk.id), ed = !readOnly(p) && has('task.assign');
  const row = (x, a, b) => `<div class="pj-issue"><a class="mono" href="#/tasks/${x.id}">${x.key}</a><a class="pj-clamp1" href="#/tasks/${x.id}">${esc(L(x.title))}</a>${U.status(x.status)}${ed ? `<button class="btn btn-ghost btn-sm btn-icon" data-rmdep2="${a}|${b}" aria-label="${esc(T('Remove dependency on', 'إزالة الاعتمادية على'))} ${x.key}">${ic('x', 14)}</button>` : ''}</div>`;
  const open = by.filter((x) => x.status !== 'Completed');
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Blocked by', 'معطَّلة بسبب')}</h2><div class="sub">${T('These must finish before this task can start.', 'يجب أن تنتهي هذه قبل أن تبدأ هذه المهمة.')}</div></div>${ed ? `<button class="btn btn-sm" data-add-blocker>${ic('plus', 14)}${T('Add blocker', 'إضافة معطِّل')}</button>` : ''}</div>
    ${open.length ? `<div class="banner warn" style="margin-bottom:10px">${ic('alert', 16)}<div>${T(`${open.length} open blocker(s): this task can't start until they are completed.`, `${open.length} معطِّلات مفتوحة: لا يمكن بدء هذه المهمة قبل اكتمالها.`)}</div></div>` : ''}
    ${by.map((x) => row(x, x.id, tk.id)).join('') || `<div class="hint">${T('Nothing blocks this task.', 'لا شيء يعطّل هذه المهمة.')}</div>`}</section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${T('Blocks', 'تعطّل')}</h2><div class="sub">${T('Tasks waiting on this one.', 'مهام تنتظر هذه المهمة.')}</div></div>${ed ? `<button class="btn btn-sm" data-add-blocked>${ic('plus', 14)}${T('Add dependent', 'إضافة تابعة')}</button>` : ''}</div>
    ${bl.map((x) => row(x, tk.id, x.id)).join('') || `<div class="hint">${T('No tasks wait on this one.', 'لا مهام تنتظر هذه.')}</div>`}</section>`;
}
function tabFiles(tk, p) {
  const att = attach(tk.id), need = reqDeliv(tk), have = att.filter((a) => a.deliverable).length, ed = canEditTask(tk), pf = D.files.filter((f) => f.project === tk.project && !att.some((a) => a.name === f.name));
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Deliverables & attachments', 'المخرجات والمرفقات')}</h2><div class="sub">${T('Mark a file as a deliverable to include it in submissions.', 'علّم الملف كمخرَج لتضمينه في التسليمات.')}</div></div></div>
    ${need ? `<div class="banner ${have >= need ? 'success' : 'warn'}" style="margin-bottom:10px">${ic(have >= need ? 'check' : 'alert', 16)}<div>${have >= need ? T('Required deliverable attached.', 'تم إرفاق المخرَج المطلوب.') : T(`Required: at least ${need} deliverable file. Submitting is blocked until it is attached.`, `مطلوب: ملف مخرجات واحد على الأقل. التسليم محظور حتى إرفاقه.`)}</div></div>` : ''}
    ${att.length ? `<div class="table-wrap"><table class="table pj-table"><thead><tr><th>${T('File', 'الملف')}</th><th>${T('Version', 'النسخة')}</th><th>${T('Size', 'الحجم')}</th><th>${T('Deliverable', 'مخرَج')}</th><th><span class="sr-only">${T('Remove', 'إزالة')}</span></th></tr></thead><tbody>${att.map((a, i) => `<tr><td><div class="row gap-sm"><span class="pj-fico">${ic(FICON[a.type] || 'paperclip', 15)}</span><b class="pj-fname">${esc(a.name)}</b></div></td><td><span class="badge">v${a.versions}</span></td><td class="num muted">${fsize(a.size)}</td><td><label class="x-switch"><input type="checkbox" data-dflag="${i}" ${a.deliverable ? 'checked' : ''} ${ed ? '' : 'disabled'} aria-label="${esc(T('Deliverable', 'مخرَج'))}: ${esc(a.name)}"> <span class="sr-only">${T('Deliverable', 'مخرَج')}</span></label></td><td>${ed ? `<button class="btn btn-ghost btn-sm btn-icon" data-rmatt="${i}" aria-label="${esc(T('Remove', 'إزالة'))} ${esc(a.name)}">${ic('trash', 14)}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="hint">${T('No files attached.', 'لا ملفات مرفقة.')}</div>`}
    ${ed ? `<div class="mt"><div class="x-upload" data-name="attach" data-accept="image/*,.pdf,.fig,.yaml,.zip" data-max="100MB"></div>${pf.length ? `<div class="row wrap mt pj-addmem"><select class="select" id="pj-linkfile" aria-label="${esc(T('Project file to link', 'ملف مشروع للربط'))}"><option value="">${T('Link a project file…', 'ربط ملف من المشروع…')}</option>${pf.map((f) => `<option value="${f.id}">${esc(f.name)} (v${f.versions})</option>`).join('')}</select><button class="btn" data-linkfile>${ic('link', 14)}${T('Link', 'ربط')}</button></div>` : ''}</div>` : ''}</section>`;
}
function tabSubs(tk) {
  const subs = D.submissions[tk.id] || [], open = S.openRev[tk.id];
  const tone = { 'Changes Requested': 'red', 'Pending Approval': 'amber', Approved: 'green', Submitted: 'violet', 'In Review': 'violet' };
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Submission history', 'سجل التسليمات')}</h2><div class="sub">${T('Each submission is a frozen revision — reviewers always see exactly what was sent.', 'كل تسليم مراجعة مجمّدة — يرى المراجعون دائماً ما أُرسل بالضبط.')}</div></div>${tk.status === 'In Progress' && canEditTask(tk) ? `<button class="btn btn-sm btn-dark" data-act="Submitted">${ic('send', 14)}${T('Submit revision', 'تسليم مراجعة')} ${subs.length + 1}</button>` : ''}</div>
    ${open && open > subs.length ? `<div class="pj-rev2 is-draft"><div class="row between"><b>${T('Revision', 'المراجعة')} ${open}</b>${U.badge(T('Draft — not submitted', 'مسودة — لم تُسلَّم'), 'gray')}</div><div class="muted pj-sub">${T('Opened by a material edit. Submit it to send the updated work to review.', 'فُتحت بسبب تعديل جوهري. سلّمها لإرسال العمل المحدّث للمراجعة.')}</div></div>` : ''}
    ${subs.map((s) => `<article class="pj-rev2"><div class="row between"><div class="row gap-sm"><b>${T('Revision', 'المراجعة')} ${s.rev}</b>${U.badge(sl(s.outcome === 'Approved' ? 'Approved' : s.outcome), tone[s.outcome] || 'gray', true)}<span class="muted pj-sub" title="${esc(T('Frozen snapshot', 'نسخة مجمّدة'))}">${ic('lock', 12)} ${T('frozen', 'مجمّدة')}</span></div><span class="muted pj-sub">${dtime(s.at)}</span></div>
      <div class="row gap-sm pj-sub" style="margin-top:6px">${U.avatar(s.by, 'sm')}<span>${esc(uname(s.by))}</span></div><p style="margin:8px 0">${esc(L(s.summary))}</p>
      <div class="row wrap gap-sm">${s.files.map((f) => `<span class="tag">${ic('paperclip', 11)} ${esc(f)}</span>`).join('')}</div>
      ${s.feedback ? `<div class="pj-feedback">${ic('message', 14)}<div><b>${T('Feedback', 'ملاحظات')}</b><div>${esc(L(s.feedback))}</div></div></div>` : ''}</article>`).join('') || `<div class="hint">${T('Nothing submitted yet.', 'لم يُسلَّم شيء بعد.')}</div>`}</section>`;
}
function tabTalk(tk) {
  const cs = D.comments[tk.id] || [];
  return `<section class="card"><div class="card-head"><h2 class="h3">${T('Comments', 'التعليقات')}</h2><span class="badge">${cs.length}</span></div>
    <div class="pj-compose"><div class="x-rich" data-name="comment" data-value=""></div><div class="row" style="justify-content:flex-end;margin-top:8px"><span class="hint" style="flex:1">${T('Type @ to mention a teammate.', 'اكتب @ لذكر زميل.')}</span><button class="btn btn-dark btn-sm" data-post>${ic('send', 14)}${T('Post comment', 'نشر التعليق')}</button></div></div>
    <div class="list" style="margin-top:12px">${cs.map((c) => `<div class="list-item pj-cmt">${U.avatar(c.by)}<div style="flex:1;min-width:0"><div class="row between"><b>${esc(uname(c.by))}</b><span class="muted pj-sub">${F.rel(c.at)}</span></div><div class="pj-cbody">${mention(L(c.text))}</div></div></div>`).join('') || `<div class="hint">${T('No comments yet. Start the discussion.', 'لا تعليقات بعد. ابدأ النقاش.')}</div>`}</div></section>`;
}
function tabActivity(tk) {
  const h = hist(tk);
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Status history', 'سجل الحالات')}</h2><div class="sub">${T('Every transition with who, when and why.', 'كل انتقال مع من ومتى ولماذا.')}</div></div></div><ol class="pj-tl">${h.map((e) => `<li class="${e.kind === 'rejected' ? 'is-bad' : ''}"><span class="pj-tldot"></span><div><div class="pj-sub">${e.from ? `${U.status(e.from)} <span class="muted">→</span> ` : ''}${U.status(e.to)}${e.kind === 'revision' ? ' ' + U.badge(T('new revision', 'مراجعة جديدة'), 'violet') : ''}${e.kind === 'rejected' ? ' ' + U.badge(T('rejected', 'مرفوضة'), 'red') : ''}</div>${e.note ? `<div class="pj-tlnote">${esc(L(e.note))}</div>` : ''}<div class="muted pj-sub">${esc(uname(e.by))} · ${dtime(e.at)}</div></div></li>`).join('')}</ol></section>`;
}
function tabTime(tk) {
  const r = tk.estimate ? tk.logged / tk.estimate : null, es = D.timeEntries.filter((x) => x.task === tk.id), me = D.me(), tm = timerOf(me.id);
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${T('Time logged', 'الوقت المسجَّل')}</h2><div class="sub">${tk.estimate ? T(`${F.mins(tk.logged)} of ${F.mins(tk.estimate)} estimated`, `${F.mins(tk.logged)} من ${F.mins(tk.estimate)} مقدَّرة`) : T('No estimate set', 'لا تقدير')}</div></div><div class="row gap-sm"><button class="btn btn-sm" data-logtime>${ic('plus', 14)}${T('Log time', 'تسجيل وقت')}</button>${tm && tm.task === tk.id ? `<button class="btn btn-sm btn-danger" data-stop>${ic('stop', 14)}${T('Stop timer', 'إيقاف المؤقت')}</button>` : `<button class="btn btn-sm btn-dark" data-start>${ic('play', 14)}${T('Start timer', 'بدء المؤقت')}</button>`}</div></div>
    ${r != null ? `<div class="pj-bar big"><span class="${r > 1 ? 'is-over' : r > 0.85 ? 'is-warn' : ''}" style="width:${Math.min(100, r * 100)}%"></span></div><div class="row between pj-sub"><span class="muted">${F.pct(r)}</span><span class="${r > 1 ? 'pj-red' : 'muted'}">${r > 1 ? T(`${F.mins(tk.logged - tk.estimate)} over estimate`, `${F.mins(tk.logged - tk.estimate)} فوق التقدير`) : T(`${F.mins(tk.estimate - tk.logged)} remaining`, `${F.mins(tk.estimate - tk.logged)} متبقية`)}</span></div>` : ''}
    <div class="list" style="margin-top:10px">${es.map((x) => `<div class="list-item">${U.avatar(x.user, 'sm')}<div style="flex:1;min-width:0"><div class="pj-sub"><b>${esc(uname(x.user))}</b> ${x.source === 'timer' ? ic('timer', 11) : ic('edit', 11)} ${esc(L(x.note) || '')}</div><div class="muted pj-sub">${dtime(x.start)}</div></div><b class="num">${F.mins(x.mins)}</b></div>`).join('') || `<div class="hint">${T('No time entries yet.', 'لا سجلات وقت بعد.')}</div>`}</div></section>`;
}
function sideRow(label, val, key, tk) { return `<div class="pj-srow"><div class="pj-slabel">${label}</div><div class="pj-sval">${val}</div>${key && canEditFor(tk, key) ? `<button class="btn btn-ghost btn-sm btn-icon" data-edit="${key}" aria-label="${esc(T('Edit', 'تعديل'))} ${esc(label)}">${ic('edit', 13)}</button>` : '<span></span>'}</div>`; }
const canEditFor = (tk, key) => !readOnly(D.project(tk.project)) && has(EF[key].perm || 'task.update') && !(P.state.role === 'employee' && !tk.assignees.includes(D.me().id));
function sidePanel(tk, p) {
  const tm = timerOf(D.me().id), mine = tm && tm.task === tk.id, pol = S.policy[p.id] || 'at1', polT = pol === 'none' ? null : D.approvalTemplates.find((x) => x.id === pol), r = tk.estimate ? tk.logged / tk.estimate : null;
  return `<aside class="pj-side" aria-label="${T('Task properties', 'خصائص المهمة')}">
    <section class="card pj-props">${sideRow(T('Status', 'الحالة'), U.status(tk.status), null, tk)}${sideRow(T('Assignees', 'المكلّفون'), tk.assignees.length ? tk.assignees.map((u) => `<span class="row gap-sm">${U.avatar(u, 'sm')}${esc(uname(u))}</span>`).join('') : `<span class="muted">${T('Unassigned', 'غير مكلّفة')}</span>`, 'assignees', tk)}
      ${sideRow(T('Reviewer', 'المراجع'), tk.reviewer ? `<span class="row gap-sm">${U.avatar(tk.reviewer, 'sm')}${esc(uname(tk.reviewer))}</span>` : `<span class="muted">—</span>`, 'reviewer', tk)}
      ${sideRow(T('Approver', 'المعتمِد'), `${tk.approver ? `<span class="row gap-sm">${U.avatar(tk.approver, 'sm')}${esc(uname(tk.approver))}</span>` : `<span class="muted">${T('None', 'بلا')}</span>`}<div class="muted pj-sub">${tk.approver && polT ? `${T('Policy', 'السياسة')}: ${esc(L(polT.name))} v${polT.version}` : T('No approval step', 'بلا خطوة موافقة')}</div>`, 'approver', tk)}
      ${sideRow(T('Priority', 'الأولوية'), U.priority(tk.priority), 'priority', tk)}${sideRow(T('Dates', 'التواريخ'), `<span>${dshort(tk.start)} → <span class="${isOverdue(tk) ? 'pj-red' : ''}">${dshort(tk.due)}</span></span>`, 'dates', tk)}
      ${sideRow(T('Estimate', 'التقدير'), tk.estimate ? F.mins(tk.estimate) : '—', 'estimate', tk)}${sideRow(T('Tags', 'الوسوم'), tk.tags.map((x) => `<span class="tag">${esc(x)}</span>`).join(' ') || '—', 'tags', tk)}
      ${sideRow(T('Phase', 'المرحلة'), tk.phase ? esc((D.phases[tk.project] || []).map((x) => (x[0] === tk.phase ? T(x[0], x[1]) : null)).find(Boolean) || tk.phase) : '—', 'phase', tk)}
      ${sideRow(T('Version', 'الإصدار'), `<span><b class="mono">v${tk.version}</b> <span class="muted pj-sub">· ${T('revision', 'مراجعة')} r${Math.max(revNo(tk), S.openRev[tk.id] || 0) || 0}</span></span>`, null, tk)}</section>
    <section class="card pj-timecard"><div class="row between"><b>${T('Time', 'الوقت')}</b><span class="num pj-sub ${r > 1 ? 'pj-red' : 'muted'}">${F.mins(tk.logged)} / ${tk.estimate ? F.mins(tk.estimate) : '—'}</span></div>${r != null ? `<div class="pj-bar"><span class="${r > 1 ? 'is-over' : ''}" style="width:${Math.min(100, r * 100)}%"></span></div>` : ''}
      ${mine ? `<div class="pj-clock" role="timer" aria-live="off" data-timer="${tm.task}">${clock(elapsedMs(tm))}</div><button class="btn btn-danger" data-stop style="width:100%">${ic('stop', 15)}${T('Stop timer', 'إيقاف المؤقت')}</button>` : `<button class="btn btn-dark" data-start style="width:100%">${ic('play', 15)}${T('Start timer', 'بدء المؤقت')}</button>${tm ? `<div class="hint">${T('Your timer is running on', 'مؤقتك يعمل على')} <a class="pj-link" href="#/tasks/${tm.task}">${D.task(tm.task).key}</a></div>` : ''}`}</section>
    <section class="card pj-demo"><div class="row between"><span class="muted pj-sub">${T('Reference demo', 'عرض توضيحي')}</span></div><button class="btn btn-sm btn-ghost" data-stale ${S.stale[tk.id] ? 'aria-disabled="true"' : ''}>${ic('alert', 14)}${T('Simulate stale edit', 'محاكاة تعديل قديم')}</button></section></aside>`;
}
P.page('/tasks/:id', {
  title: ['Task', 'المهمة'], nav: 'projects', subnav: projectSubnav, roles: ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing', 'publisher'],
  render(params, q) {
    const tk = D.task(params.id); if (!tk) return notFound(T('Task', 'المهمة'));
    const p = D.project(tk.project), tab = TABS.some((x) => x[0] === q.tab) ? q.tab : 'details', acts = legalActions(tk), st = S.stale[tk.id], prev = S.prev[tk.id] || 'In Progress';
    const sub0 = (D.submissions[tk.id] || [])[0], parent = tk.parent && D.task(tk.parent);
    const counts = { deps: blockersOf(tk.id).length + blockedBy(tk.id).length, files: attach(tk.id).length, subs: revNo(tk), talk: (D.comments[tk.id] || []).length };
    const waiting = !acts.length && ['Submitted', 'In Review', 'Pending Approval'].includes(tk.status);
    return `<div class="page-head"><div><div class="crumbs"><a href="#/projects">${T('Projects', 'المشاريع')}</a>${ic('chevRight', 12, 'class="flip"')}<a href="#/projects/${p.id}/overview">${esc(pn(p))}</a>${ic('chevRight', 12, 'class="flip"')}<a href="#/projects/${p.id}/board">${T('Board', 'اللوحة')}</a>${parent ? `${ic('chevRight', 12, 'class="flip"')}<a href="#/tasks/${parent.id}">${parent.key}</a>` : ''}${ic('chevRight', 12, 'class="flip"')}<span class="mono">${tk.key}</span></div>
        <div class="row wrap gap-sm" style="margin-bottom:8px"><span class="pj-code mono">${tk.key}</span>${U.status(tk.status)}${U.priority(tk.priority)}${isOverdue(tk) ? U.badge(T('Overdue', 'متأخرة'), 'red') : ''}${readOnly(p) ? U.badge(ic('lock', 11) + T('Read-only', 'قراءة فقط'), 'gray') : ''}</div>
        <h1 class="pj-title">${esc(L(tk.title))}${canEditFor(tk, 'title') ? ` <button class="btn btn-ghost btn-sm btn-icon" data-edit="title" aria-label="${esc(T('Edit title', 'تعديل العنوان'))}">${ic('edit', 14)}</button>` : ''}</h1></div>
      <div class="row wrap pj-actions" role="group" aria-label="${T('Next steps', 'الخطوات التالية')}">${acts.map((a) => `<button class="btn ${a.variant ? 'btn-' + a.variant : ''}" data-act="${a.to}" ${a.g.ok ? '' : `aria-disabled="true" title="${esc(T(a.g.msg[0], a.g.msg[1]))}"`}>${ic(a.icon, 15)}${a.label}</button>`).join('')}<button class="btn btn-icon" data-taskmenu aria-haspopup="menu" aria-label="${esc(T('More actions', 'مزيد من الإجراءات'))}">${ic('more', 16)}</button></div></div>
    ${st ? `<div class="banner danger mb" role="alert">${ic('alert', 18)}<div style="flex:1"><b>${T('Conflict (409) — this task was changed', 'تعارض (409) — تغيّرت هذه المهمة')}</b><div>${T(`${uname(st.by)} saved changes while you were editing. You have v${st.base}; the current version is v${st.base + 1}. Your actions are blocked until you resolve it.`, `حفظ ${uname(st.by)} تغييرات أثناء تعديلك. لديك v${st.base} والإصدار الحالي v${st.base + 1}. إجراءاتك محظورة حتى تحل التعارض.`)}</div></div><div class="row"><button class="btn btn-sm" data-refresh>${ic('refresh', 14)}${T('Refresh', 'تحديث')}</button><button class="btn btn-sm btn-dark" data-review>${T('Review changes', 'مراجعة التغييرات')}</button></div></div>` : ''}
    ${tk.status === 'Blocked' ? `<div class="banner danger mb" role="status">${ic('lock', 18)}<div style="flex:1"><b>${T('Blocked', 'معطلة')}</b><div>${esc(L(tk.blockedReason || ['No reason recorded', 'لا يوجد سبب مسجّل']))}</div><div class="pj-sub" style="margin-top:4px">${T('Previous state', 'الحالة السابقة')}: <b>${esc(sl(prev))}</b> — ${T('unblocking returns it there.', 'فك التعطيل يعيدها إليها.')}</div></div>${acts.some((a) => a.to === prev) ? `<button class="btn btn-sm btn-dark" data-act="${prev}">${ic('play', 14)}${T('Unblock', 'فك التعطيل')}</button>` : ''}</div>` : ''}
    ${tk.status === 'Changes Requested' ? `<div class="banner warn mb" role="status">${ic('message', 18)}<div><b>${T('Changes requested', 'مطلوب تعديلات')}</b><div>${esc(L((sub0 && sub0.feedback) || (hist(tk).find((h) => h.to === 'Changes Requested' && h.note) || {}).note || ['See the review comments.', 'راجع تعليقات المراجعة.']))}</div></div></div>` : ''}
    ${S.openRev[tk.id] && S.openRev[tk.id] > revNo(tk) ? `<div class="banner info mb" role="status">${ic('history', 18)}<div>${T(`Revision ${S.openRev[tk.id]} is open after a material edit. Submit it to restart review.`, `المراجعة ${S.openRev[tk.id]} مفتوحة بعد تعديل جوهري. سلّمها لإعادة بدء المراجعة.`)}</div></div>` : ''}
    ${waiting ? `<div class="banner info mb" role="status">${ic('clock', 18)}<div>${tk.status === 'Pending Approval' ? T(`Waiting for approval from ${uname((approvalFor(tk) || { stepAssignees: [tk.approver] }).stepAssignees[0])}. You will be notified.`, `بانتظار موافقة ${uname((approvalFor(tk) || { stepAssignees: [tk.approver] }).stepAssignees[0])}. سيصلك إشعار.`) : T(`Waiting for ${uname(tk.reviewer)} to review.`, `بانتظار مراجعة ${uname(tk.reviewer)}.`)} ${T('Your role has no action on this step.', 'ليس لدورك إجراء في هذه الخطوة.')}</div></div>` : ''}
    <div class="pj-task"><div class="pj-main">${stepperHTML(tk)}${U.tabs(TABS.map(([id, en, ar]) => [id, T(en, ar) + (counts[id] ? ` <span class="pj-tabn">${counts[id]}</span>` : '')]), tab)}<div class="stack pj-tabbody" role="tabpanel">${{ details: tabDetails, deps: tabDeps, files: tabFiles, subs: tabSubs, talk: tabTalk, activity: tabActivity, time: tabTime }[tab](tk, p)}</div></div>${sidePanel(tk, p)}</div>`;
  },
  mount(root, params, q) {
    const tk = D.task(params.id); if (!tk) return; const p = D.project(tk.project), me = D.me(), tab = TABS.some((x) => x[0] === q.tab) ? q.tab : 'details';
    on(root, 'click', '[data-tab]', (e, b) => { P.setQuery({ tab: b.dataset.tab === 'details' ? '' : b.dataset.tab }); P.render(); });
    on(root, 'click', '[data-act]', (e, b) => { const to = b.dataset.act, g = guard(tk, to); if (!g.ok) return toastDeny(tk, to, g); attempt(tk.id, to, {}); });
    on(root, 'click', '[data-edit]', (e, b) => editField(tk, b.dataset.edit));
    on(root, 'click', '[data-stale]', (e, b) => b.getAttribute('aria-disabled') === 'true' || simulateStale(tk));
    on(root, 'click', '[data-refresh]', () => refreshStale(tk)); on(root, 'click', '[data-review]', () => reviewStale(tk));
    on(root, 'click', '[data-taskmenu]', (e, b) => menu(b, [{ id: 'move', label: T('Move to…', 'نقل إلى…'), icon: 'arrowRight' }, { id: 'time', label: T('Log time', 'تسجيل وقت'), icon: 'clock' }, { id: 'link', label: T('Copy link', 'نسخ الرابط'), icon: 'copy' }, { id: 'stale', label: T('Simulate stale edit', 'محاكاة تعديل قديم'), icon: 'alert' }, { sep: 1 }, { id: 'cancel', label: T('Cancel task', 'إلغاء المهمة'), icon: 'x', danger: true, disabled: !(D.transitions[tk.status] || []).includes('Cancelled') || !guard(tk, 'Cancelled').ok }], (id) => {
      if (id === 'move') moveMenu($('[data-taskmenu]'), tk); else if (id === 'time') logTimeModal(tk); else if (id === 'link') { navigator.clipboard && navigator.clipboard.writeText(location.href).catch(() => {}); P.toast(esc(T('Link copied', 'تم نسخ الرابط')), { icon: 'copy' }); } else if (id === 'stale') simulateStale(tk); else attempt(tk.id, 'Cancelled', {});
    }));
    /* details tab */
    root.addEventListener('change', (e) => {
      const d = e.target.closest('[data-name="description"]'); if (d && e instanceof CustomEvent) { S.descDraft[tk.id] = e.detail; $$('[data-desc-save],[data-desc-discard]', root).forEach((x) => x.removeAttribute('aria-disabled')); return; }
      const a = e.target.closest('[data-ac]'); if (a && !(e instanceof CustomEvent)) { if (staleBlock(tk)) return P.render(); acDone(tk.id)[+a.dataset.ac] = a.checked; P.render(); return; }
      const c = e.target.closest('[data-chk]'); if (c) { if (staleBlock(tk)) return P.render(); D.checklists[tk.id][+c.dataset.chk][2] = c.checked; P.render(); return; }
      const f = e.target.closest('[data-dflag]'); if (f) { const a2 = attach(tk.id)[+f.dataset.dflag]; if (staleBlock(tk)) return P.render(); materialEdit(tk, T('Deliverables', 'المخرجات'), () => { a2.deliverable = f.checked; }); return; }
      const up = e.target.closest('.x-upload'); if (up && e instanceof CustomEvent) { if (staleBlock(tk) || roGuard(p)) return; const l = Array.from(e.detail || []); l.forEach((x) => attach(tk.id).push({ name: x.name || String(x), versions: 1, size: x.size || 100000, type: /\.(png|jpe?g|svg|fig)$/i.test(x.name || '') ? 'design' : /\.pdf$/i.test(x.name || '') ? 'pdf' : 'file', deliverable: false })); if (l.length) { tk.version++; P.toast(esc(T(`${l.length} file(s) attached`, `أُرفق ${l.length} ملف`)), { icon: 'paperclip' }); P.render(); } }
    });
    on(root, 'click', '[data-desc-save]', (e, b) => { if (b.getAttribute('aria-disabled') === 'true') return; const v = S.descDraft[tk.id]; materialEdit(tk, T('Description', 'الوصف'), () => { S.desc[tk.id] = v; delete S.descDraft[tk.id]; }); });
    on(root, 'click', '[data-desc-discard]', (e, b) => { if (b.getAttribute('aria-disabled') === 'true') return; delete S.descDraft[tk.id]; P.render(); });
    const formAdd = (sel0, fn) => root.addEventListener('submit', (e) => { const f = e.target.closest(sel0); if (!f) return; e.preventDefault(); const i = $('input', f), v = i.value.trim(); if (!v) { i.focus(); return; } if (staleBlock(tk) || roGuard(p)) return; fn(v); });
    formAdd('[data-add-chk-form]', (v) => { (D.checklists[tk.id] ||= []).push([v, v, false]); P.toast(esc(T('Checklist item added', 'أُضيف عنصر القائمة'))); P.render(); });
    formAdd('[data-add-ac-form]', (v) => materialEdit(tk, T('Acceptance criteria', 'معايير القبول'), () => { (D.acceptance[tk.id] ||= (ACDEF[tk.id] || []).slice()).push([v, v]); acDone(tk.id); S.acDone[tk.id] = AC(tk.id).map((x, i) => (S.acDone[tk.id] || [])[i] || false); }));
    formAdd('[data-add-sub-form]', (v) => { const k = newTask(p, v, 'To Do', { parent: tk.id, phase: tk.phase, tags: [] }); P.toast(esc(T(`${k.key} created as a subtask`, `أُنشئت ${k.key} كمهمة فرعية`))); P.render(); });
    /* deps / files */
    on(root, 'click', '[data-add-blocker]', () => depModal(p, { b: tk.id })); on(root, 'click', '[data-add-blocked]', () => depModal(p, { a: tk.id }));
    on(root, 'click', '[data-rmdep2]', (e, b) => { const [x, y] = b.dataset.rmdep2.split('|'); if (!staleBlock(tk)) removeDep(x, y); });
    on(root, 'click', '[data-rmatt]', (e, b) => { if (staleBlock(tk)) return; const a = attach(tk.id)[+b.dataset.rmatt]; const run = () => { attach(tk.id).splice(+b.dataset.rmatt, 1); }; a.deliverable ? materialEdit(tk, T('Deliverables', 'المخرجات'), run) : (run(), tk.version++, P.toast(esc(T('Attachment removed', 'أُزيل المرفق'))), P.render()); });
    on(root, 'click', '[data-linkfile]', () => { const id = $('#pj-linkfile', root).value; if (!id || staleBlock(tk)) return; const f = D.files.find((x) => x.id === id); attach(tk.id).push({ name: f.name, fileId: f.id, versions: f.versions, size: f.size, type: f.type, deliverable: false }); tk.version++; P.toast(esc(T(`${f.name} linked`, `ربط ${f.name}`))); P.render(); });
    /* comments */
    const cm = {}; track(root, cm);
    on(root, 'click', '[data-post]', () => {
      if (staleBlock(tk) || roGuard(p)) return; const tmp = document.createElement('div'); tmp.innerHTML = cm.comment || ''; let txt = (tmp.textContent || '').trim();
      if (!txt) { const ed = $('[data-name="comment"] [contenteditable]', root); txt = ed ? ed.textContent.trim() : ''; }
      if (!txt) { P.toast(esc(T('Write something first.', 'اكتب شيئاً أولاً.')), { tone: 'amber', icon: 'alert' }); return; }
      (D.comments[tk.id] ||= []).unshift({ by: me.id, at: nowISO(), text: [txt, txt] }); const ms = txt.match(/@[^\s.,;:!?)]+/g) || [];
      P.toast(esc(ms.length ? T(`Comment posted — ${ms.join(', ')} notified`, `نُشر التعليق — أُبلغ ${ms.join('، ')}`) : T('Comment posted', 'نُشر التعليق')), { icon: 'message' }); P.render();
    });
    /* time */
    on(root, 'click', '[data-start]', () => startTimer(tk)); on(root, 'click', '[data-stop]', () => stopTimer(tk)); on(root, 'click', '[data-logtime]', () => logTimeModal(tk));
    clearInterval(S.tick); if ($('[data-timer]', root)) S.tick = setInterval(() => { const els = $$('[data-timer]'); const t0 = timerOf(me.id); if (!els.length || !t0) return clearInterval(S.tick); els.forEach((x) => { x.textContent = clock(elapsedMs(t0)); }); }, 1000);
  },
});
