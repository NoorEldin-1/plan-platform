/* =========================================================
   60-org-admin — Organization, Admin, Reports, Goals
   Prefix: og-   (pages: members, departments, teams, roles,
   settings, integrations, audit, reports, goals)
   ========================================================= */
const P = PLAN, D = P.data, t = P.t, esc = P.esc, ic = P.icon, U = P.ui, fmt = P.fmt;
const G = (D.og = D.og || {});

/* ---------- navigation ---------- */
P.navItem({ id: 'reports', icon: 'chart', label: ['Reports', 'التقارير'], href: '/reports', group: 'insight', order: 60 });
P.navItem({ id: 'goals', icon: 'target', label: ['Goals', 'الأهداف'], href: '/goals', group: 'insight', order: 62 });
P.navItem({ id: 'organization', icon: 'users', label: ['Organization', 'المؤسسة'], href: '/organization/members', group: 'admin', order: 80, roles: ['owner', 'manager', 'executive'] });
P.navItem({ id: 'admin', icon: 'settings', label: ['Admin', 'الإدارة'], href: '/admin/settings', group: 'admin', order: 85, roles: ['owner'] });
P.subnavs.organization = [['/organization/members', ['Members', 'الأعضاء']], ['/organization/departments', ['Departments', 'الأقسام']], ['/organization/teams', ['Teams', 'الفرق']], ['/organization/roles', ['Roles', 'الأدوار']], ['/organization/schedules', ['Schedules', 'الجداول']]];
P.subnavs.admin = [['/admin/settings', ['Settings', 'الإعدادات']], ['/admin/integrations', ['Integrations', 'التكاملات']], ['/admin/audit', ['Audit log', 'سجل التدقيق']]];

/* ---------- permission catalog metadata ---------- */
const PERM = {
  'project.read': ['View projects', 'عرض المشاريع'], 'project.manage': ['Manage projects', 'إدارة المشاريع'], 'project.archive': ['Archive projects', 'أرشفة المشاريع'],
  'task.read': ['View tasks', 'عرض المهام'], 'task.update': ['Update tasks', 'تحديث المهام'], 'task.assign': ['Assign tasks', 'إسناد المهام'], 'task.submit': ['Submit work for review', 'تسليم العمل للمراجعة'], 'task.review': ['Review submissions', 'مراجعة التسليمات'],
  'approval.decide': ['Decide approvals', 'البت في الموافقات'], 'approval.template.manage': ['Manage approval templates', 'إدارة قوالب الموافقات'], 'approval.delegate': ['Delegate approvals', 'تفويض الموافقات'],
  'social.publish': ['Publish to social accounts', 'النشر على الحسابات'], 'content.create': ['Create content', 'إنشاء المحتوى'], 'content.approve': ['Approve content', 'اعتماد المحتوى'], 'brand.manage': ['Manage brands', 'إدارة العلامات'], 'campaign.manage': ['Manage campaigns', 'إدارة الحملات'],
  'time.log': ['Log time', 'تسجيل الوقت'], 'timesheet.approve': ['Approve timesheets', 'اعتماد جداول الوقت'], 'workload.read': ['View workload', 'عرض عبء العمل'],
  'report.read': ['View reports', 'عرض التقارير'], 'report.export': ['Export reports', 'تصدير التقارير'], 'audit.read': ['Read audit log', 'قراءة سجل التدقيق'],
  'member.invite': ['Invite & suspend members', 'دعوة الأعضاء وإيقافهم'], 'role.manage': ['Manage roles & grants', 'إدارة الأدوار والمنح'], 'org.settings': ['Change organization settings', 'تعديل إعدادات المؤسسة'], 'integration.manage': ['Manage integrations', 'إدارة التكاملات'],
};
const PGROUP = [['Projects', 'المشاريع'], ['Tasks', 'المهام'], ['Approvals', 'الموافقات'], ['Studio & content', 'الاستوديو والمحتوى'], ['Time & workload', 'الوقت وعبء العمل'], ['Insights & audit', 'التحليلات والتدقيق'], ['Administration', 'الإدارة']];
const PRIV = ['role.manage', 'org.settings', 'integration.manage', 'audit.read', 'member.invite', 'report.export'];
const ALL = D.permissionCatalog.flat();
const pl = (k) => (PERM[k] ? t(PERM[k][0], PERM[k][1]) : k);

/* ---------- roles (default = read-only, custom = editable) ---------- */
const EXTRA = {
  executive: ['report.export', 'workload.read', 'task.read'],
  manager: ['project.read', 'task.read', 'task.update', 'workload.read', 'report.export', 'member.invite', 'role.manage', 'timesheet.approve'],
  lead: ['task.read', 'project.read'], employee: ['task.read', 'project.read'], marketing: ['content.create', 'report.read', 'project.read'],
};
const RDESC = {
  owner: ['Full control of the organization. Assigned only through ownership transfer.', 'تحكم كامل بالمؤسسة. يُمنح فقط عبر نقل الملكية.'],
  executive: ['Read-oriented leadership role: reports, approvals, portfolio view.', 'دور قيادي للقراءة: التقارير والموافقات ونظرة على المحفظة.'],
  manager: ['Runs projects, assigns work, invites members within own grants.', 'يدير المشاريع ويسند العمل ويدعو الأعضاء ضمن منحه.'],
  lead: ['Reviews submissions and coordinates a team.', 'يراجع التسليمات وينسق فريقاً.'],
  employee: ['Works on assigned tasks and logs time.', 'ينفذ المهام المسندة ويسجل الوقت.'],
  marketing: ['Owns brands, campaigns and content approval.', 'يملك العلامات والحملات واعتماد المحتوى.'],
  publisher: ['Creates content and publishes to connected accounts.', 'ينشئ المحتوى وينشره على الحسابات المربوطة.'],
  client: ['External portal access only; must be scoped to a project or resource.', 'وصول خارجي للبوابة فقط؛ يجب تحديد نطاقه بمشروع أو مورد.'],
};
G.roles = D.roles.map((r) => ({ id: r.id, label: r.label, system: true, desc: RDESC[r.id], perms: r.perms.includes('*') ? ['*'] : [...new Set([...r.perms, ...(EXTRA[r.id] || [])])] }));
G.roles.push(
  { id: 'finance', label: ['Finance Controller', 'المراقب المالي'], custom: true, desc: ['Approves purchases and timesheets, reads budgets.', 'يعتمد المشتريات وجداول الوقت ويقرأ الميزانيات.'], perms: ['project.read', 'approval.decide', 'timesheet.approve', 'report.read', 'report.export'] },
  { id: 'qa-auditor', label: ['QA Auditor', 'مدقق الجودة'], custom: true, desc: ['Read-only quality oversight across projects.', 'إشراف جودة للقراءة فقط عبر المشاريع.'], perms: ['project.read', 'task.read', 'task.review', 'report.read'] },
);
const roleById = (id) => G.roles.find((r) => r.id === id);
const RL = (id) => { const r = roleById(id); return r ? t(r.label[0], r.label[1]) : id; };
const permsOf = (id) => { const r = roleById(id); return !r ? [] : r.perms.includes('*') ? ALL.slice() : r.perms; };
const RTONE = { owner: 'dark', executive: 'violet', manager: 'blue', lead: 'teal', employee: 'gray', marketing: 'amber', publisher: 'green', client: 'red' };
const roleBadge = (id) => U.badge(RL(id), RTONE[id] || 'blue');

const myRole = () => roleById(P.state.role);
const has = (p) => { const r = myRole(); return !!r && (r.perms.includes('*') || r.perms.includes(p)); };
const roleGrantable = (r) => r.id !== 'owner' && permsOf(r.id).every(has);
const me = () => D.me();
const role = () => P.state.role;

/* ---------- scopes & grants ---------- */
G.workspaces = [{ id: 'w1', name: ['Agency Delivery', 'تسليم الوكالة'] }, { id: 'w2', name: ['Marketing Studio', 'استوديو التسويق'] }];
G.wsDepts = { w1: ['d1', 'd2'], w2: ['d3'] };
const SCOPES = [['organization', 'Organization', 'المؤسسة'], ['workspace', 'Workspace', 'مساحة العمل'], ['department', 'Department', 'القسم'], ['project', 'Project', 'المشروع'], ['resource', 'Resource', 'مورد']];
function scopeTargets(type) {
  if (type === 'organization') return D.orgs.filter((o) => o.id === P.state.orgId).map((o) => [o.id, o.name[0], o.name[1]]);
  if (type === 'workspace') return G.workspaces.map((w) => [w.id, w.name[0], w.name[1]]);
  if (type === 'department') return D.departments.map((d) => [d.id, d.name[0], d.name[1]]);
  if (type === 'project') return D.projects.map((p) => [p.id, `${p.code} · ${p.name[0]}`, `${p.code} · ${p.name[1]}`]);
  return [...D.brands.map((b) => ['brand:' + b.id, 'Brand · ' + b.name[0], 'علامة · ' + b.name[1]]), ...D.approvalTemplates.map((a) => ['tpl:' + a.id, 'Template · ' + a.name[0], 'قالب · ' + a.name[1]])];
}
const scopeType = (k) => { const s = SCOPES.find((x) => x[0] === k); return s ? t(s[1], s[2]) : k; };
const scopeTarget = (type, target) => { const x = scopeTargets(type).find((o) => o[0] === target) || (type === 'organization' && D.orgs.map((o) => [o.id, o.name[0], o.name[1]]).find((o) => o[0] === target)); return x ? t(x[1], x[2]) : target; };
const scopeText = (g) => (g.st === 'organization' ? t('Whole organization', 'المؤسسة كاملة') : `${scopeType(g.st)} · ${scopeTarget(g.st, g.target)}`);
const mkGrant = (id, user, role, st, target, by = 'u9', at = '2026-10-01T09:00:00Z', note) => ({ id, user, role, st, target, by, at, note: note || ['Initial membership', 'عضوية أولية'] });
G.grants = [
  mkGrant('g1', 'u9', 'owner', 'organization', 'org-a'), mkGrant('g2', 'u4', 'executive', 'organization', 'org-a'), mkGrant('g3', 'u1', 'manager', 'organization', 'org-a'),
  mkGrant('g4', 'u2', 'employee', 'organization', 'org-a'), mkGrant('g5', 'u2', 'lead', 'department', 'd2', 'u9', '2026-11-05T09:00:00Z', ['Design review lead', 'قائد مراجعة التصميم']),
  mkGrant('g6', 'u3', 'employee', 'organization', 'org-a'), mkGrant('g7', 'u5', 'lead', 'organization', 'org-a'),
  mkGrant('g8', 'u6', 'marketing', 'resource', 'brand:b1', 'u9', '2026-12-09T10:12:00Z', ['Brand owner for Nile Coffee', 'مالك علامة نايل كوفي']), mkGrant('g9', 'u6', 'marketing', 'resource', 'brand:b2'),
  mkGrant('g10', 'u7', 'publisher', 'resource', 'brand:b1'), mkGrant('g11', 'u8', 'employee', 'organization', 'org-a'),
  mkGrant('g12', 'u10', 'client', 'project', 'p1', 'u1', '2026-10-12T09:00:00Z', ['Client portal access', 'وصول بوابة العميل']), mkGrant('g13', 'u11', 'employee', 'organization', 'org-a'),
  mkGrant('g14', 'u1', 'finance', 'project', 'p4', 'u9', '2026-12-02T09:00:00Z', ['Temporary budget oversight', 'إشراف مؤقت على الميزانية']),
];
const grantsOf = (uid) => G.grants.filter((g) => g.user === uid);
const isOwner = (uid) => G.grants.some((g) => g.user === uid && g.role === 'owner');
const activeOwners = () => D.users.filter((u) => u.status === 'active' && isOwner(u.id));
G.last = { u1: '2026-12-10T08:40:00Z', u2: '2026-12-10T07:55:00Z', u3: '2026-12-10T08:20:00Z', u4: '2026-12-09T16:00:00Z', u5: '2026-12-09T15:00:00Z', u6: '2026-12-10T06:30:00Z', u7: '2026-12-09T17:00:00Z', u8: '2026-12-10T09:00:00Z', u9: '2026-12-10T09:10:00Z', u10: '2026-12-04T11:00:00Z', u11: '2026-11-28T10:00:00Z' };
D.departments.forEach((d) => { if (d.parent === undefined) d.parent = d.id === 'd0' ? null : 'd0'; });
D.teams.forEach((x) => { if (x.dept === undefined) x.dept = x.id === 't1' ? 'd1' : 'd3'; });

/* ---------- audit helpers ---------- */
(function seedAudit() {
  const ex = {
    al1: [{ grants: '—' }, { grants: 'marketing @ resource brand:b1' }], al2: [{ 'step 1': 'pending' }, { 'step 1': 'approved', revision: 2 }],
    al3: [{}, {}], al4: [{ invitation: '—' }, { invitation: 'pending', role: 'employee', expires: '2026-12-14' }], al5: [{ 'x-nilecoffee': 'connected' }, { 'x-nilecoffee': 'disconnected' }],
  };
  D.audit.forEach((a) => { const e = ex[a.id]; if (e) { a.before = e[0]; a.after = e[1]; } a.org = a.org || 'org-a'; });
  D.audit.push(
    { id: 'al6', at: '2026-12-09T14:00:00Z', actor: 'u9', op: 'org.settings.update', resource: 'org:org-a', rev: 7, summary: ['Session length 7d → 24h; MFA for privileged roles on', 'مدة الجلسة 7 أيام ← 24 ساعة؛ تفعيل MFA للأدوار المميزة'], outcome: 'success', corr: 'c-a2e4', before: { session_length: '7d', mfa_privileged: 'off' }, after: { session_length: '24h', mfa_privileged: 'on' } },
    { id: 'al7', at: '2026-12-09T08:30:00Z', actor: 'u1', op: 'member.suspend', resource: 'membership:u11', rev: 3, summary: ['Suspended Tarek Samy; sessions revoked', 'إيقاف طارق سامي وإلغاء جلساته'], outcome: 'success', corr: 'c-3d19', before: { status: 'active' }, after: { status: 'suspended', sessions: 'revoked' } },
    { id: 'al8', at: '2026-12-08T17:05:00Z', actor: 'u10', op: 'report.export', resource: 'report:budget', rev: null, summary: ['Export denied: missing report.export', 'رُفض التصدير: لا توجد صلاحية report.export'], outcome: 'denied', corr: 'c-be71', before: {}, after: {}, reason: ['Client role has no report.export in this organization', 'دور العميل لا يملك report.export في هذه المؤسسة'] },
    { id: 'al9', at: '2026-12-06T11:00:00Z', actor: 'u8', op: 'auth.login', resource: 'user:u8', rev: null, summary: ['MFA challenge failed (3 attempts)', 'فشل تحدي MFA (3 محاولات)'], outcome: 'failed', corr: 'c-0c55', before: {}, after: {} },
    { id: 'al10', at: '2026-12-05T09:00:00Z', actor: 'u9', op: 'role.update', resource: 'role:finance', rev: 2, summary: ['Added report.export to Finance Controller', 'إضافة report.export لدور المراقب المالي'], outcome: 'success', corr: 'c-d842', before: { permissions: 4 }, after: { permissions: 5, added: 'report.export' } },
  );
})();
let seq = 0;
function log(op, resource, summary, o = {}) {
  const at = new Date(P.now().getTime() + (++seq) * 60000).toISOString();
  D.audit.unshift({ id: 'al-n' + seq, at, actor: me().id, op, resource, rev: o.rev ?? null, summary, outcome: o.outcome || 'success', corr: 'c-' + Math.random().toString(16).slice(2, 6), before: o.before || {}, after: o.after || {}, org: P.state.orgId, reason: o.reason });
}

/* ---------- small helpers ---------- */
const nm = (id) => { const u = D.user(id); return u ? t(u.name[0], u.name[1]) : id; };
const dName = (id) => { const d = D.departments.find((x) => x.id === id); return d ? t(d.name[0], d.name[1]) : '—'; };
const dShort = (iso) => fmt.date(iso, { month: 'short', day: 'numeric' });
const dLong = (iso) => fmt.date(iso, { month: 'short', day: 'numeric', year: 'numeric' });
const dTime = (iso, tz) => new Intl.DateTimeFormat(P.state.lang === 'ar' ? 'ar-EG' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso));
const orgOf = () => D.org(P.state.orgId);
const orgName = () => t(orgOf().name[0], orgOf().name[1]);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || P.uid('r');
const rerender = () => { const m = P.$('#main'); const y = m ? m.scrollTop : 0; P.render(); const m2 = P.$('#main'); m2 && m2.scrollTo(0, y); };
const jopt = (o) => esc(JSON.stringify(o));
const sel = (name, opts, value, attrs = '', ph) => `<div class="x-select" data-name="${name}" data-value="${esc(value ?? '')}" data-options="${jopt(opts)}" ${ph ? `data-placeholder="${jopt(ph)}"` : ''} ${attrs}></div>`;
const msel = (name, opts, value, attrs = '') => `<div class="x-multiselect" data-name="${name}" data-value="${jopt(value || [])}" data-options="${jopt(opts)}" ${attrs}></div>`;
const userOpts = (f) => D.users.filter(f || (() => true)).map((u) => [u.id, u.name[0], u.name[1]]);
const inp = (name, val = '', attrs = '') => `<input class="input" name="${name}" value="${esc(val)}" ${attrs}>`;
const fld = (label, control, { hint = '', req = false, name = '' } = {}) => `<div class="field"><label class="label">${label}${req ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>${control}${hint ? `<div class="hint">${hint}</div>` : ''}<div class="error-text" data-err="${name}" hidden></div></div>`;
const setErr = (el, name, msg) => { const e = el.querySelector(`[data-err="${name}"]`); if (!e) return; if (msg) { e.innerHTML = ic('alert', 12) + esc(msg); e.hidden = false; } else e.hidden = true; };
const clearErr = (el) => P.$$('[data-err]', el).forEach((e) => (e.hidden = true));
const banner = (tone, icon, html) => `<div class="banner ${tone}" role="${tone === 'danger' ? 'alert' : 'note'}">${ic(icon, 16)}<div>${html}</div></div>`;
const gate = (ok, html, tip) => (ok ? html : `<span class="og-gate" title="${esc(tip)}" tabindex="0">${html.replace('<button', '<button disabled aria-disabled="true"')}</span>`);
const btn = (label, { v = '', icon, act, id = '', size = '', attrs = '' } = {}) => `<button class="btn ${v ? 'btn-' + v : ''} ${size ? 'btn-' + size : ''}" ${act ? `data-og="${act}"` : ''} data-id="${esc(id)}" ${attrs}>${icon ? ic(icon, 16) : ''}<span>${label}</span></button>`;
const segF = (key, items, active) => `<div class="seg" role="group" data-seg="${key}" data-filter="${key}">${items.map(([v, l]) => `<button type="button" data-value="${v}" aria-pressed="${v === active}">${l}</button>`).join('')}</div>`;
const trackForm = (el, init = {}) => { const f = { ...init }; el.addEventListener('change', (e) => { const c = e.target.closest && e.target.closest('[data-name]'); if (c && e instanceof CustomEvent) f[c.dataset.name] = e.detail; }); return f; };
const normRange = (v) => { if (!v) return ['', '']; if (Array.isArray(v)) return [v[0] || '', v[1] || '']; if (typeof v === 'object') return [v.from || v.start || '', v.to || v.end || '']; const p = String(v).split(/[,/ ]+/); return [p[0] || '', p[1] || '']; };
const money = (n, cur) => fmt.money(n, cur);
const COPY = (txt, label) => { try { navigator.clipboard && navigator.clipboard.writeText(txt); } catch (e) { /* ignore */ } P.toast(label || t('Copied', 'تم النسخ'), { icon: 'copy' }); };

/* generic filter wiring (URL-backed) */
function wireFilters(root) {
  root.addEventListener('change', (e) => {
    if (!(e instanceof CustomEvent)) return;
    const el = e.target.closest('[data-filter]'); if (!el) return;
    const k = el.dataset.filter, v = e.detail;
    if (k === 'range') { const [a, b] = normRange(v); P.setQuery({ from: a, to: b }); } else P.setQuery({ [k]: v === 'all' || v == null ? '' : v });
    rerender();
  });
  const q = P.$('[data-live-search]', root);
  if (q) { let tm; q.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ [q.dataset.liveSearch]: q.value.trim() }); rerender(); const n = P.$('[data-live-search]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 280); }); }
}

/* action registry + dispatcher */
const ACT = {};
const run = (a, ds, el, e) => { if (ACT[a]) ACT[a](ds || {}, el, e); };
const mountOG = (extra) => (root, params, query) => { P.on(root, 'click', '[data-og]', (e, b) => { if (b.disabled) return; run(b.dataset.og, b.dataset, b, e); }); wireFilters(root); extra && extra(root, params, query); };
function menu(anchor, items) {
  const h = items.map((i) => (i === '-' ? '<div class="divider" style="margin:6px 0"></div>' : `<button class="menu-item" ${i.disabled ? 'disabled aria-disabled="true"' : ''} data-og="${i.act}" data-id="${esc(i.id || '')}" ${i.tip ? `title="${esc(i.tip)}"` : ''} style="${i.danger ? 'color:var(--red)' : ''}${i.disabled ? ';opacity:.5' : ''}">${ic(i.icon || 'chevRight', 16)}${i.label}</button>`)).join('');
  P.popover(anchor, h, { onMount: (el, close) => P.on(el, 'click', '[data-og]', (e, b) => { if (b.disabled) return; close(); run(b.dataset.og, b.dataset, b, e); }) });
}
/* modal asking for an audit note (every privileged change records one) */
function noteModal({ title, body = '', confirm, danger = false, required = true, label, onDone, size }) {
  P.modal({
    title, size,
    body: `${body}<div class="field mt"><label class="label" for="og-note">${label || t('Audit note', 'ملاحظة التدقيق')}${required ? ' <span class="req" aria-hidden="true">*</span>' : ` <span class="muted">(${t('optional', 'اختياري')})</span>`}</label><textarea class="textarea" id="og-note" rows="3" placeholder="${t('Why are you making this change?', 'لماذا تُجري هذا التغيير؟')}"></textarea><div class="hint">${t('Recorded in the audit log with your identity, scope and a correlation ID.', 'تُسجَّل في سجل التدقيق مع هويتك والنطاق ومعرّف الارتباط.')}</div><div class="error-text" data-err="note" hidden></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn ${danger ? 'btn-danger' : 'btn-dark'}" data-ok>${confirm}</button>`,
    onMount: (el, close) => {
      el.querySelector('[data-ok]').addEventListener('click', () => {
        const v = el.querySelector('#og-note').value.trim();
        if (required && v.length < 8) return setErr(el, 'note', t('Add a note of at least 8 characters.', 'أضف ملاحظة لا تقل عن 8 أحرف.'));
        close(); onDone(v);
      });
    },
  });
}
const secLine = (txt) => `<div class="hint og-sec">${ic('lock', 12)}${txt}</div>`;
const viewOnly = () => banner('info', 'eye', t('You have view-only access to this area. Ask an owner or manager for the required permission to make changes.', 'لديك صلاحية عرض فقط في هذا القسم. اطلب من المالك أو المدير الصلاحية اللازمة للتعديل.'));
const stateHead = (id) => U.stateSwitcher(id);

/* =========================================================
   MEMBERS
   ========================================================= */
const stBadge = (s) => (s === 'active' ? U.badge(t('Active', 'نشط'), 'green', true) : s === 'suspended' ? U.badge(t('Suspended', 'موقوف'), 'red', true) : s === 'removed' ? U.badge(t('Removed', 'مُزال'), 'gray') : U.badge(t('Invited', 'مدعو'), 'amber', true));
const grantChips = (uid) => {
  const gs = grantsOf(uid);
  if (!gs.length) return `<span class="muted">${t('No grants', 'بلا منح')}</span>`;
  return `<div class="og-grants">${gs.map((g) => `<span class="og-grant">${roleBadge(g.role)}<span class="og-scope">${esc(scopeText(g))}</span></span>`).join('')}</div>`;
};

function membersTable(users, manage) {
  if (!users.length) return U.empty(t('No members match', 'لا يوجد أعضاء مطابقون'), t('Try clearing the filters.', 'جرّب مسح عوامل التصفية.'), `<a class="btn btn-sm" href="#/organization/members">${t('Clear filters', 'مسح التصفية')}</a>`, 'search');
  return `<div class="table-wrap"><table class="table og-table"><thead><tr><th>${t('Member', 'العضو')}</th><th>${t('Role grants & scope', 'منح الأدوار والنطاق')}</th><th>${t('Department', 'القسم')}</th><th>${t('Status', 'الحالة')}</th><th>${t('Last active', 'آخر نشاط')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${users.map((u) => `<tr class="${u.status === 'removed' ? 'og-dim' : ''}">
    <td><div class="row">${U.avatar(u.id)}<div><b>${esc(nm(u.id))}</b>${u.id === me().id ? ` <span class="tag">${t('You', 'أنت')}</span>` : ''}<div class="muted og-sm">${esc(u.email)}</div></div></div></td>
    <td>${grantChips(u.id)}</td><td>${u.dept ? esc(dName(u.dept)) : '<span class="muted">—</span>'}</td><td>${stBadge(u.status)}</td>
    <td class="muted num">${G.last[u.id] && u.status !== 'removed' ? fmt.rel(G.last[u.id]) : '—'}</td>
    <td>${manage && u.status !== 'removed' ? U.iconBtn('more', t('Actions for ', 'إجراءات ') + nm(u.id), `data-og="member-menu" data-id="${u.id}" aria-haspopup="menu"`) : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

function invitesCard(manage) {
  const list = D.invitations;
  const body = !list.length ? U.empty(t('No pending invitations', 'لا توجد دعوات معلقة'), t('Invitations you send appear here until accepted.', 'تظهر الدعوات المرسلة هنا حتى تُقبل.'), '', 'send')
    : `<div class="list">${list.map((i) => {
      const exp = i.status === 'expired' || new Date(i.expires) < P.now();
      return `<div class="list-item og-inv"><span class="og-ico">${ic('send', 16)}</span><div style="flex:1;min-width:0"><b class="og-wrap">${esc(i.email)}</b><div class="muted og-sm">${roleBadge(i.role)} <span class="og-scope">${esc(i.scope ? scopeText(i.scope) : t('Whole organization', 'المؤسسة كاملة'))}</span> · ${t('invited by', 'دعاه')} ${esc(nm(i.by))}</div></div>
      <div class="og-inv-meta">${exp ? U.badge(t('Expired', 'منتهية'), 'red', true) : U.badge(t('Pending', 'معلقة'), 'amber', true)}<div class="muted og-sm">${exp ? t('Expired ', 'انتهت ') : t('Expires ', 'تنتهي ')}${fmt.rel(i.expires)}</div></div>
      ${manage ? `<div class="row gap-sm">${btn(exp ? t('Send new invite', 'إرسال دعوة جديدة') : t('Resend', 'إعادة إرسال'), { size: 'sm', icon: 'refresh', act: 'inv-resend', id: i.id, v: exp ? 'dark' : '' })}${btn(t('Revoke', 'إلغاء'), { size: 'sm', v: 'ghost', act: 'inv-revoke', id: i.id })}</div>` : ''}</div>`;
    }).join('')}</div>`;
  return U.card(t('Pending invitations', 'الدعوات المعلقة'), body, { sub: t('Links are single-use and bound to the invited email and this organization.', 'الروابط للاستخدام مرة واحدة ومرتبطة بالبريد المدعو وهذه المؤسسة.') });
}

function ownershipCard() {
  const owners = activeOwners(); const isO = role() === 'owner';
  return U.card(t('Ownership & safeguards', 'الملكية والضمانات'), `
    <div class="col">
      <div class="og-own">${owners.map((u) => `<div class="row">${U.avatar(u.id, 'lg')}<div><b>${esc(nm(u.id))}</b><div class="muted og-sm">${esc(u.email)}</div></div></div>`).join('')}</div>
      <ul class="og-rules">
        <li>${ic('check', 14)}${t('An organization always keeps at least one active owner.', 'للمؤسسة دائماً مالك نشط واحد على الأقل.')}</li>
        <li>${ic('check', 14)}${t('Ownership moves only to an active member, after typed confirmation.', 'تنتقل الملكية فقط إلى عضو نشط بعد تأكيد كتابي.')}</li>
        <li>${ic('check', 14)}${t('Suspending or removing someone revokes sessions and tokens immediately.', 'إيقاف أو إزالة شخص يلغي جلساته ورموزه فوراً.')}</li>
      </ul>
      <div class="row wrap">${gate(isO, btn(t('Transfer ownership', 'نقل الملكية'), { v: 'dark', icon: 'users', act: 'transfer' }), t('Only an owner can transfer ownership', 'المالك فقط يستطيع نقل الملكية'))}
      ${btn(t('Demo: remove the last owner', 'تجربة: إزالة المالك الأخير'), { v: 'ghost', size: 'sm', act: 'demo-last-owner' })}</div>
    </div>`, {});
}

P.page('/organization/members', {
  title: ['Members', 'الأعضاء'], nav: 'organization', subnav: 'organization', roles: ['owner', 'manager', 'executive'],
  render(params, q) {
    const manage = has('member.invite'); const st = q.status || 'all'; const s = (q.q || '').toLowerCase();
    const all = D.users.slice();
    let users = all.filter((u) => (st === 'all' ? u.status !== 'removed' : u.status === st) && (!s || (nm(u.id) + u.email).toLowerCase().includes(s) || u.name[0].toLowerCase().includes(s)) && (!q.role || grantsOf(u.id).some((g) => g.role === q.role)) && (!q.dept || u.dept === q.dept));
    const pend = D.invitations.filter((i) => i.status === 'pending' && new Date(i.expires) >= P.now()).length;
    return `
    ${U.pageHead(t('Members', 'الأعضاء'), t('Who has access to ' + orgName() + ', with which roles and scope.', 'من يملك الوصول إلى ' + orgName() + ' وبأي أدوار ونطاق.'),
      `${stateHead('og-members')}${gate(manage, btn(t('Invite member', 'دعوة عضو'), { v: 'dark', icon: 'plus', act: 'invite' }), t('Requires the member.invite permission', 'يتطلب صلاحية member.invite'))}`)}
    ${manage ? '' : viewOnly()}
    <div class="grid g4 mb mt">${U.kpi(t('Active members', 'الأعضاء النشطون'), fmt.num(all.filter((u) => u.status === 'active').length), { icon: 'users' })}${U.kpi(t('Pending invitations', 'دعوات معلقة'), fmt.num(pend), { icon: 'send', delta: D.invitations.some((i) => i.status === 'expired') ? t('1 expired', '1 منتهية') : '', deltaTone: 'amber' })}${U.kpi(t('Suspended', 'موقوفون'), fmt.num(all.filter((u) => u.status === 'suspended').length), { icon: 'lock' })}${U.kpi(t('Active owners', 'المالكون النشطون'), fmt.num(activeOwners().length), { icon: 'shield', delta: t('minimum 1 required', 'الحد الأدنى 1'), deltaTone: 'green' })}</div>
    <div id="og-members">
      <section class="card">
        <div class="og-filters">
          <label class="search og-search" role="search"><span>${ic('search', 16)}</span><input data-live-search="q" value="${esc(q.q || '')}" placeholder="${t('Search name or email', 'ابحث بالاسم أو البريد')}" aria-label="${t('Search members', 'بحث في الأعضاء')}"></label>
          ${segF('status', [['all', t('All', 'الكل')], ['active', t('Active', 'نشط')], ['suspended', t('Suspended', 'موقوف')], ['removed', t('Removed', 'مُزال')]], st)}
          ${sel('role', [['all', 'All roles', 'كل الأدوار'], ...G.roles.map((r) => [r.id, r.label[0], r.label[1]])], q.role || 'all', 'data-filter="role" aria-label="Role"')}
          ${sel('dept', [['all', 'All departments', 'كل الأقسام'], ...D.departments.map((d) => [d.id, d.name[0], d.name[1]])], q.dept || 'all', 'data-filter="dept" aria-label="Department"')}
        </div>
        ${membersTable(users, manage)}
      </section>
    </div>
    <div class="grid g-main mt">${invitesCard(manage)}${ownershipCard()}</div>`;
  },
  mount: mountOG(),
});

/* ---- invite ---- */
ACT.invite = () => {
  const roles = G.roles.filter(roleGrantable);
  P.modal({
    title: t('Invite a member', 'دعوة عضو'),
    body: `<div class="col" style="gap:14px">
      ${fld(t('Email address', 'البريد الإلكتروني'), inp('email', '', 'type="email" placeholder="name@company.com" autocomplete="off" aria-label="Email"'), { req: true, name: 'email' })}
      ${fld(t('Role', 'الدور'), sel('role', roles.map((r) => [r.id, r.label[0], r.label[1]]), roles[0] ? roles[0].id : ''), { req: true, hint: t('Only roles within your grantable scope are listed. Owner is assigned through ownership transfer.', 'تظهر فقط الأدوار ضمن نطاق منحك. يُمنح دور المالك عبر نقل الملكية.'), name: 'role' })}
      ${scopePickerHtml('organization')}
      ${fld(t('Invitation expires', 'تنتهي الدعوة'), sel('days', [['1', '24 hours', '24 ساعة'], ['3', '3 days', '3 أيام'], ['7', '7 days', '7 أيام'], ['14', '14 days', '14 يوماً']], '7'), { name: 'days' })}
      ${banner('info', 'link', `<b>${t('Single-use link, bound to this email and ' + orgName(), 'رابط للاستخدام مرة واحدة ومرتبط بهذا البريد و' + orgName())}</b><div class="og-sm">${t('Anyone else opening it is rejected. Accepting requires signing in as the invited email. Revocable until accepted.', 'يُرفض أي شخص آخر يفتحه. القبول يتطلب الدخول بالبريد المدعو. قابل للإلغاء قبل القبول.')}</div>`)}
    </div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('send', 16)}${t('Send invitation', 'إرسال الدعوة')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { role: roles[0] && roles[0].id, days: '7', st: 'organization', target: P.state.orgId }); wireScope(el, f);
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); const email = el.querySelector('[name=email]').value.trim().toLowerCase(); let bad = false;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setErr(el, 'email', t('Enter a valid email address.', 'أدخل بريداً إلكترونياً صحيحاً.')); bad = true; }
        else if (D.users.some((u) => u.email === email && u.status !== 'removed')) { setErr(el, 'email', t('This person is already a member.', 'هذا الشخص عضو بالفعل.')); bad = true; }
        else if (D.invitations.some((i) => i.email === email && i.status === 'pending' && new Date(i.expires) >= P.now())) { setErr(el, 'email', t('A pending invitation already exists. Resend or revoke it first.', 'توجد دعوة معلقة لهذا البريد. أعد إرسالها أو ألغها أولاً.')); bad = true; }
        const err = scopeError(f.role, f.st); if (err) { setErr(el, 'scope', err); bad = true; }
        if (bad) return;
        const inv = { id: P.uid('inv'), email, role: f.role, by: me().id, expires: new Date(P.now().getTime() + Number(f.days) * 86400000).toISOString(), status: 'pending', scope: { st: f.st, target: f.target } };
        D.invitations.unshift(inv);
        log('member.invite', 'invitation:' + inv.id, [`Invited ${email} as ${RL(f.role)}`, `دعوة ${email} كـ ${RL(f.role)}`], { before: {}, after: { email, role: f.role, scope: f.st, expires: inv.expires.slice(0, 10) } });
        const link = `https://app.plan.example/invite/${P.uid('tok')}${Math.random().toString(36).slice(2, 8)}`;
        el.querySelector('.modal-body').innerHTML = `<div class="col" style="gap:14px">${banner('success', 'check', `<b>${t('Invitation created for ', 'تم إنشاء دعوة لـ ')}${esc(email)}</b>`)}
          <div class="field"><label class="label">${t('Invitation link', 'رابط الدعوة')}</label><div class="input-group"><input class="input mono" readonly value="${esc(link)}" aria-label="${t('Invitation link', 'رابط الدعوة')}"><button class="btn btn-sm" data-copy>${ic('copy', 14)}${t('Copy', 'نسخ')}</button></div><div class="hint">${t('Shown once. Only a hash of the token is stored. The link is also emailed (test mode: Mailpit).', 'يظهر مرة واحدة. يُخزَّن فقط تجزئة الرمز. يُرسل الرابط أيضاً بالبريد (وضع الاختبار: Mailpit).')}</div></div></div>`;
        el.querySelector('.modal-foot').innerHTML = `<button class="btn btn-dark" data-done>${t('Done', 'تم')}</button>`;
        el.querySelector('[data-copy]').onclick = () => COPY(link, t('Link copied', 'تم نسخ الرابط'));
        el.querySelector('[data-done]').onclick = () => { close(); rerender(); };
        P.toast(t('Invitation sent to ' + email, 'تم إرسال الدعوة إلى ' + email));
      });
    },
  });
};
ACT['inv-resend'] = ({ id }) => {
  const i = D.invitations.find((x) => x.id === id); if (!i) return;
  i.status = 'pending'; i.expires = new Date(P.now().getTime() + 7 * 86400000).toISOString();
  log('member.invite.resend', 'invitation:' + id, [`Re-sent invitation to ${i.email}; previous link invalidated`, `إعادة إرسال الدعوة إلى ${i.email} وإبطال الرابط السابق`]);
  P.toast(t('New single-use link sent. The previous link no longer works.', 'تم إرسال رابط جديد. الرابط السابق لم يعد يعمل.')); rerender();
};
ACT['inv-revoke'] = ({ id }) => {
  const i = D.invitations.find((x) => x.id === id); if (!i) return;
  P.confirm({ title: t('Revoke invitation?', 'إلغاء الدعوة؟'), text: t('The link to ', 'سيتوقف الرابط المرسل إلى ') + `<b>${esc(i.email)}</b>` + t(' stops working immediately.', ' عن العمل فوراً.'), confirm: t('Revoke', 'إلغاء الدعوة'), danger: true,
    onConfirm: () => { D.invitations.splice(D.invitations.indexOf(i), 1); log('member.invite.revoke', 'invitation:' + id, [`Revoked invitation for ${i.email}`, `إلغاء الدعوة لـ ${i.email}`]); P.toast(t('Invitation revoked', 'تم إلغاء الدعوة')); rerender(); } });
};

/* ---- scope picker (organization / workspace / department / project / resource) ---- */
function scopePickerHtml(type, target) {
  const tg = scopeTargets(type);
  return `<div class="field og-scopepick"><label class="label">${t('Scope', 'النطاق')} <span class="req" aria-hidden="true">*</span></label>
    <div class="og-scoperow">${sel('st', SCOPES.map((s) => [s[0], s[1], s[2]]), type)}<div data-scope-target>${scopeTargetHtml(type, target)}</div></div>
    <div class="hint">${t('The role only applies inside this scope. Narrower scopes are safer.', 'يسري الدور داخل هذا النطاق فقط. النطاقات الأضيق أكثر أماناً.')}</div><div class="error-text" data-err="scope" hidden></div></div>`;
}
function scopeTargetHtml(type, target) {
  const tg = scopeTargets(type);
  if (type === 'organization') return `<div class="og-whole">${ic('building', 15)}${esc(orgName())}</div>`;
  return sel('target', tg, target || tg[0][0]);
}
function wireScope(el, f) {
  el.addEventListener('change', (e) => {
    if (!(e instanceof CustomEvent)) return; const c = e.target.closest('[data-name]'); if (!c || c.dataset.name !== 'st') return;
    const box = el.querySelector('[data-scope-target]'); f.target = scopeTargets(f.st)[0][0]; box.innerHTML = scopeTargetHtml(f.st, f.target); P.enhance(box);
  });
}
function scopeError(roleId, st) {
  if (roleId === 'client' && !['project', 'resource'].includes(st)) return t('Client roles must be scoped to a project or resource.', 'يجب تحديد نطاق أدوار العملاء بمشروع أو مورد.');
  if (roleId === 'owner') return t('Owner is assigned only through ownership transfer.', 'يُمنح دور المالك عبر نقل الملكية فقط.');
  if (!roleById(roleId)) return t('Choose a role.', 'اختر دوراً.');
  return '';
}

/* ---- suspend / reactivate / remove ---- */
function lastOwnerModal(u, what) {
  P.modal({
    title: t('Last owner protection', 'حماية المالك الأخير'),
    body: `<div class="col" style="gap:12px">${banner('danger', 'shield', `<b>${t('Cannot ' + what + ' ' + nm(u.id), 'لا يمكن ' + { suspend: 'إيقاف', remove: 'إزالة', revoke: 'سحب دور المالك من' }[what] + ' ' + nm(u.id))}</b><div class="og-sm">${t('This is the only active owner. An organization must always have at least one.', 'هذا هو المالك النشط الوحيد. يجب أن تملك المؤسسة مالكاً واحداً على الأقل.')}</div>`)}
      <div class="og-code"><span class="mono">409 LAST_OWNER_REQUIRED</span><span class="muted og-sm">${t('Request rejected; nothing was changed.', 'تم رفض الطلب ولم يتغير شيء.')}</span></div>
      <p class="muted" style="margin:0">${t('Transfer ownership to an active member first, then try again.', 'انقل الملكية إلى عضو نشط أولاً ثم حاول مجدداً.')}</p></div>`,
    foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>${role() === 'owner' ? `<button class="btn btn-dark" data-go>${t('Transfer ownership', 'نقل الملكية')}</button>` : ''}`,
    onMount: (el, close) => { const g = el.querySelector('[data-go]'); g && g.addEventListener('click', () => { close(); ACT.transfer({}); }); },
  });
  log('member.' + what, 'membership:' + u.id, [`Blocked: last active owner`, `محظور: المالك النشط الأخير`], { outcome: 'denied', reason: ['LAST_OWNER_REQUIRED', 'LAST_OWNER_REQUIRED'] });
}
ACT['demo-last-owner'] = () => { const o = activeOwners(); lastOwnerModal(o[0] || D.user('u9'), 'remove'); };
ACT['member-menu'] = (ds, el) => {
  const u = D.user(ds.id); const ownerT = isOwner(u.id); const viewerOwner = role() === 'owner'; const self = u.id === me().id;
  const blockedOwner = ownerT && !viewerOwner;
  menu(el, [
    { label: t('Manage role grants', 'إدارة منح الأدوار'), icon: 'shield', act: 'grants', id: u.id, disabled: !has('role.manage'), tip: has('role.manage') ? '' : t('Requires role.manage', 'يتطلب role.manage') },
    u.status === 'suspended' ? { label: t('Reactivate access', 'إعادة تفعيل الوصول'), icon: 'refresh', act: 'reactivate', id: u.id }
      : { label: t('Suspend access', 'إيقاف الوصول'), icon: 'lock', act: 'suspend', id: u.id, disabled: self || blockedOwner, tip: self ? t("You can't suspend yourself", 'لا يمكنك إيقاف نفسك') : blockedOwner ? t("Only an owner can change an owner's access", 'المالك فقط يغير وصول مالك') : '' },
    viewerOwner && !ownerT && u.status === 'active' ? { label: t('Make owner (transfer)…', 'جعله مالكاً (نقل)…'), icon: 'users', act: 'transfer', id: u.id } : null,
    '-',
    { label: t('Remove from organization', 'إزالة من المؤسسة'), icon: 'trash', act: 'remove', id: u.id, danger: true, disabled: self || blockedOwner, tip: self ? t("You can't remove yourself", 'لا يمكنك إزالة نفسك') : blockedOwner ? t("Only an owner can remove an owner", 'المالك فقط يزيل مالكاً') : '' },
  ].filter(Boolean));
};
const REVOKE_NOTE = () => `<div class="og-revoke">${ic('bolt', 15)}<div><b>${t('Access is revoked immediately', 'يُسحب الوصول فوراً')}</b><div class="muted og-sm">${t('Active sessions and API tokens are invalidated within seconds; the next request is rejected. Their work, comments and history are kept.', 'تُبطل الجلسات والرموز خلال ثوانٍ ويُرفض الطلب التالي. يبقى عملهم وتعليقاتهم وسجلهم.')}</div></div></div>`;
ACT.suspend = ({ id }) => {
  const u = D.user(id); if (isOwner(id) && activeOwners().length <= 1) return lastOwnerModal(u, 'suspend');
  noteModal({ title: t('Suspend ', 'إيقاف ') + nm(id) + '?', body: REVOKE_NOTE(), confirm: t('Suspend now', 'أوقف الآن'), danger: true, required: false, label: t('Reason', 'السبب'),
    onDone: (n) => { u.status = 'suspended'; log('member.suspend', 'membership:' + id, [`Suspended ${nm(id)}; sessions revoked` + (n ? ' — ' + n : ''), `إيقاف ${nm(id)} وإلغاء جلساته` + (n ? ' — ' + n : '')], { before: { status: 'active' }, after: { status: 'suspended', sessions: 'revoked' } }); P.toast(t(nm(id) + ' suspended. Sessions revoked.', 'تم إيقاف ' + nm(id) + ' وإلغاء جلساته.'), { tone: 'amber', icon: 'lock' }); rerender(); } });
};
ACT.reactivate = ({ id }) => { const u = D.user(id); u.status = 'active'; log('member.reactivate', 'membership:' + id, [`Reactivated ${nm(id)}`, `إعادة تفعيل ${nm(id)}`], { before: { status: 'suspended' }, after: { status: 'active' } }); P.toast(t(nm(id) + ' can sign in again', 'يمكن لـ ' + nm(id) + ' الدخول مجدداً')); rerender(); };
ACT.remove = ({ id }) => {
  const u = D.user(id); if (isOwner(id) && activeOwners().length <= 1) return lastOwnerModal(u, 'remove');
  noteModal({ title: t('Remove ', 'إزالة ') + nm(id) + '?', body: REVOKE_NOTE() + `<p class="muted" style="margin:10px 0 0">${t('Their grants are deleted. Open tasks stay assigned until reassigned by a manager.', 'تُحذف منحهم. تبقى مهامهم المفتوحة مسندة إليهم حتى يعيد المدير إسنادها.')}</p>`, confirm: t('Remove member', 'إزالة العضو'), danger: true, required: false, label: t('Reason', 'السبب'),
    onDone: (n) => { u.status = 'removed'; G.grants = G.grants.filter((g) => g.user !== id); log('member.remove', 'membership:' + id, [`Removed ${nm(id)}` + (n ? ' — ' + n : ''), `إزالة ${nm(id)}` + (n ? ' — ' + n : '')], { before: { status: 'active' }, after: { status: 'removed', grants: 0 } }); P.toast(t(nm(id) + ' removed. Access revoked.', 'تمت إزالة ' + nm(id) + ' وسُحب الوصول.'), { tone: 'red', icon: 'trash' }); rerender(); } });
};

/* ---- ownership transfer (requires an ACTIVE successor) ---- */
ACT.transfer = ({ id } = {}) => {
  if (role() !== 'owner') return P.toast(t('Only an owner can transfer ownership', 'المالك فقط يستطيع نقل الملكية'), { tone: 'red', icon: 'lock' });
  const cands = D.users.filter((u) => !isOwner(u.id) && u.status !== 'removed' && u.role !== 'client');
  const self = me();
  P.modal({
    title: t('Transfer ownership', 'نقل الملكية'), size: '580px',
    body: `<div class="col" style="gap:14px">
      <ol class="og-steps"><li><b>1</b>${t('Choose an active successor', 'اختر خليفة نشطاً')}</li><li><b>2</b>${t('Decide what happens to your access', 'قرر ما يحدث لوصولك')}</li><li><b>3</b>${t('Type TRANSFER to confirm', 'اكتب TRANSFER للتأكيد')}</li></ol>
      ${fld(t('New owner', 'المالك الجديد'), sel('succ', cands.map((u) => [u.id, u.name[0] + (u.status !== 'active' ? ' (' + u.status + ')' : ''), u.name[1] + (u.status !== 'active' ? ' (' + { suspended: 'موقوف', invited: 'مدعو' }[u.status] + ')' : '')]), id || '', '', ['Select a member', 'اختر عضواً']), { req: true, name: 'succ', hint: t('Suspended and invited people cannot receive ownership.', 'لا يمكن للموقوفين أو المدعوين استلام الملكية.') })}
      <fieldset class="og-fs"><legend class="label">${t('Your access afterwards', 'وصولك بعد النقل')}</legend>
        <label class="x-radio"><input type="radio" name="after" value="manager" checked> <span>${t('Step down to Project Manager', 'التحول إلى مدير مشروع')}</span></label>
        <label class="x-radio"><input type="radio" name="after" value="owner"> <span>${t('Stay as co-owner', 'البقاء كمالك مشارك')}</span></label></fieldset>
      ${banner('warn', 'alert', t('The new owner can remove you, change billing-level settings and delete the organization. This is recorded in the audit log.', 'يستطيع المالك الجديد إزالتك وتغيير الإعدادات الحساسة وحذف المؤسسة. يُسجَّل ذلك في سجل التدقيق.'))}
      ${fld(t('Type TRANSFER to confirm', 'اكتب TRANSFER للتأكيد'), inp('confirm', '', 'autocomplete="off" placeholder="TRANSFER"'), { req: true, name: 'confirm' })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Transfer ownership', 'نقل الملكية')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { succ: id || '' });
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); const su = D.user(f.succ); let bad = false;
        if (!su) { setErr(el, 'succ', t('Choose a successor.', 'اختر خليفة.')); bad = true; }
        else if (su.status !== 'active') { setErr(el, 'succ', t('Successor must be an active member. ' + nm(su.id) + ' is ' + su.status + '.', 'يجب أن يكون الخليفة عضواً نشطاً. ' + nm(su.id) + ' حالته: ' + { suspended: 'موقوف', invited: 'مدعو' }[su.status] + '.')); bad = true; }
        if (el.querySelector('[name=confirm]').value.trim() !== 'TRANSFER') { setErr(el, 'confirm', t('Type TRANSFER exactly to confirm.', 'اكتب TRANSFER كما هي للتأكيد.')); bad = true; }
        if (bad) return;
        const after = el.querySelector('input[name=after]:checked').value;
        G.grants.push(mkGrant(P.uid('g'), su.id, 'owner', 'organization', P.state.orgId, self.id, P.now().toISOString(), ['Ownership transferred', 'نقل الملكية']));
        if (after === 'manager') { G.grants = G.grants.filter((g) => !(g.user === self.id && g.role === 'owner')); G.grants.push(mkGrant(P.uid('g'), self.id, 'manager', 'organization', P.state.orgId, self.id, P.now().toISOString(), ['Stepped down after transfer', 'تنحٍّ بعد النقل'])); }
        log('owner.transfer', 'org:' + P.state.orgId, [`Ownership transferred to ${nm(su.id)}`, `نقل الملكية إلى ${nm(su.id)}`], { before: { owners: self.id }, after: { owners: after === 'owner' ? self.id + ', ' + su.id : su.id } });
        close(); P.toast(t('Ownership transferred to ' + nm(su.id), 'تم نقل الملكية إلى ' + nm(su.id)), { icon: 'shield' }); rerender();
      });
    },
  });
};

/* ---- grants: drawer per member + grant modal ---- */
ACT.grants = ({ id }) => {
  const u = D.user(id);
  const list = () => { const gs = grantsOf(id); return gs.length ? `<div class="list">${gs.map((g) => `<div class="list-item og-grantrow"><div style="flex:1;min-width:0">${roleBadge(g.role)} <span class="og-scope">${esc(scopeText(g))}</span><div class="muted og-sm">${t('Granted by', 'منحه')} ${esc(nm(g.by))} · ${dLong(g.at)}</div><div class="og-sm og-note">“${esc(t(g.note[0], g.note[1]))}”</div></div>${btn(t('Revoke', 'سحب'), { v: 'ghost', size: 'sm', act: 'x', id: g.id, attrs: 'data-revoke="' + g.id + '"' })}</div>`).join('')}</div>` : `<p class="muted">${t('No role grants. This member has no access.', 'لا توجد منح أدوار. لا يملك هذا العضو أي وصول.')}</p>`; };
  const d = P.drawer({
    title: t('Role grants · ', 'منح الأدوار · ') + nm(id),
    body: `<div class="row">${U.avatar(id, 'lg')}<div><b>${esc(nm(id))}</b><div class="muted og-sm">${esc(u.email)} · ${stBadge(u.status)}</div></div></div><div class="divider"></div><div id="og-gl">${list()}</div>
      <div class="divider"></div>${secLine(t('Every grant and revoke records an audit note. You can only grant permissions within your own grantable scope.', 'كل منح أو سحب يسجّل ملاحظة تدقيق. يمكنك منح صلاحيات ضمن نطاقك فقط.'))}`,
    foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button><button class="btn btn-dark" data-add>${ic('plus', 16)}${t('Add grant', 'إضافة منحة')}</button>`,
    onMount: (el, close) => {
      el.querySelector('[data-add]').addEventListener('click', () => { close(); grantModal({ user: id }); });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-revoke]'); if (!b) return; const g = G.grants.find((x) => x.id === b.dataset.revoke);
        if (g.role === 'owner' && activeOwners().length <= 1) { close(); return lastOwnerModal(u, 'revoke'); }
        if (!permsOf(g.role).every(has)) return P.toast(t('You cannot revoke a role holding permissions beyond your own.', 'لا يمكنك سحب دور يحمل صلاحيات تفوق صلاحياتك.'), { tone: 'red', icon: 'lock' });
        close();
        noteModal({ title: t('Revoke ', 'سحب ') + RL(g.role) + '?', body: `<p class="muted" style="margin:0">${esc(nm(id))} · ${esc(scopeText(g))}. ${t('Takes effect on their next request.', 'يسري عند طلبهم التالي.')}</p>`, confirm: t('Revoke grant', 'سحب المنحة'), danger: true,
          onDone: (n) => { G.grants = G.grants.filter((x) => x.id !== g.id); log('role.revoke', 'membership:' + id, [`Revoked ${RL(g.role)} (${scopeText(g)}) — ${n}`, `سحب ${RL(g.role)} (${scopeText(g)}) — ${n}`], { before: { role: g.role, scope: g.st + ':' + g.target }, after: {} }); P.toast(t('Grant revoked', 'تم سحب المنحة')); rerender(); } });
      });
    },
  });
};
function grantModal({ user = '', role: rid = '' } = {}) {
  if (!has('role.manage')) return P.toast(t('Requires role.manage', 'يتطلب role.manage'), { tone: 'red', icon: 'lock' });
  const roles = G.roles.filter(roleGrantable); const r0 = rid && roles.find((r) => r.id === rid) ? rid : roles[0].id;
  P.modal({
    title: t('Grant a role', 'منح دور'),
    body: `<div class="col" style="gap:14px">
      ${fld(t('Member', 'العضو'), sel('user', userOpts((u) => u.status !== 'removed'), user, '', ['Select a member', 'اختر عضواً']), { req: true, name: 'user' })}
      ${fld(t('Role', 'الدور'), sel('role', roles.map((r) => [r.id, r.label[0], r.label[1]]), r0), { req: true, name: 'role', hint: t('Roles holding permissions you do not have are not listed.', 'لا تظهر الأدوار التي تحمل صلاحيات لا تملكها.') })}
      ${scopePickerHtml('organization')}
      ${fld(t('Audit note', 'ملاحظة التدقيق'), '<textarea class="textarea" name="note" rows="2" placeholder="' + t('Why is this grant needed?', 'لماذا هذه المنحة مطلوبة؟') + '"></textarea>', { req: true, name: 'note', hint: t('Recorded in the audit log with your identity, scope and a correlation ID.', 'تُسجَّل في سجل التدقيق مع هويتك والنطاق ومعرّف الارتباط.') })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Grant role', 'منح الدور')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { user, role: r0, st: 'organization', target: P.state.orgId }); wireScope(el, f);
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); let bad = false; const note = el.querySelector('[name=note]').value.trim(); const u = D.user(f.user);
        if (!u) { setErr(el, 'user', t('Choose a member.', 'اختر عضواً.')); bad = true; } else if (u.status === 'removed') { setErr(el, 'user', t('Removed members cannot receive grants.', 'لا يمكن منح المُزالين أدواراً.')); bad = true; }
        const se = scopeError(f.role, f.st); if (se) { setErr(el, 'scope', se); bad = true; }
        else if (u && G.grants.some((g) => g.user === u.id && g.role === f.role && g.st === f.st && g.target === f.target)) { setErr(el, 'scope', t('This member already holds this role in that scope.', 'يملك هذا العضو الدور في هذا النطاق بالفعل.')); bad = true; }
        if (!permsOf(f.role).every(has)) { setErr(el, 'role', t('You cannot grant permissions beyond your own scope.', 'لا يمكنك منح صلاحيات تتجاوز نطاقك.')); bad = true; }
        if (note.length < 8) { setErr(el, 'note', t('Add a note of at least 8 characters.', 'أضف ملاحظة لا تقل عن 8 أحرف.')); bad = true; }
        if (bad) return;
        const g = mkGrant(P.uid('g'), u.id, f.role, f.st, f.target, me().id, P.now().toISOString(), [note, note]); G.grants.push(g);
        log('role.grant', 'membership:' + u.id, [`Granted ${RL(f.role)} (scope: ${scopeText(g)}) to ${nm(u.id)} — ${note}`, `منح ${RL(f.role)} (النطاق: ${scopeText(g)}) إلى ${nm(u.id)} — ${note}`], { before: { grants: grantsOf(u.id).length - 1 }, after: { role: f.role, scope: f.st + ':' + f.target } });
        close(); P.toast(t(`${RL(f.role)} granted to ${nm(u.id)}`, `تم منح ${RL(f.role)} لـ ${nm(u.id)}`)); rerender();
      });
    },
  });
}
ACT['grant-new'] = ({ id, role: r }) => grantModal({ user: '', role: id || r });

/* =========================================================
   DEPARTMENTS
   ========================================================= */
const kids = (id) => D.departments.filter((x) => x.parent === id);
const descendants = (id) => kids(id).flatMap((k) => [k.id, ...descendants(k.id)]);
const teamsOf = (did) => D.teams.filter((x) => x.dept === did);

function deptCard(d, manage, showParent) {
  const head = D.user(d.head); const ch = kids(d.id).length;
  return `<article class="og-dept card inset" aria-label="${esc(dName(d.id))}">
    <div class="between"><div class="row"><span class="og-ico">${ic('building', 16)}</span><h3 class="h3">${esc(dName(d.id))}</h3></div>
    ${manage ? `<div class="row gap-sm">${U.iconBtn('edit', t('Edit department', 'تعديل القسم'), `data-og="dept-edit" data-id="${d.id}"`)}${U.iconBtn('more', t('More', 'المزيد'), `data-og="dept-menu" data-id="${d.id}" aria-haspopup="menu"`)}</div>` : ''}</div>
    <div class="row og-head">${head ? U.avatar(head.id) : ''}<div><div class="muted og-sm">${t('Head', 'الرئيس')}</div><b>${head ? esc(nm(head.id)) : '—'}</b></div></div>
    <div class="between"><div class="row">${U.avatars(d.members, 'sm', 4)}<span class="muted og-sm">${fmt.num(d.members.length)} ${t('members', 'أعضاء')}</span></div></div>
    <div class="row wrap gap-sm">${showParent && d.parent ? `<span class="tag">${ic('arrowUp', 11)} ${t('Reports to', 'يتبع')} ${esc(dName(d.parent))}</span>` : ''}${ch ? `<span class="tag">${fmt.num(ch)} ${t('sub-departments', 'أقسام فرعية')}</span>` : ''}${teamsOf(d.id).map((x) => `<span class="tag">${ic('users', 11)} ${esc(t(x.name[0], x.name[1]))}</span>`).join('')}</div></article>`;
}
function deptNode(d, manage) { const k = kids(d.id); return `<li class="og-node">${deptCard(d, manage, false)}${k.length ? `<ul class="og-tree">${k.map((x) => deptNode(x, manage)).join('')}</ul>` : ''}</li>`; }

P.page('/organization/departments', {
  title: ['Departments', 'الأقسام'], nav: 'organization', subnav: 'organization', roles: ['owner', 'manager', 'executive'],
  render(params, q) {
    const manage = has('role.manage') || has('member.invite'); const view = q.view || 'tree';
    const roots = D.departments.filter((d) => !d.parent || !D.departments.some((x) => x.id === d.parent));
    return `${U.pageHead(t('Departments', 'الأقسام'), t('Reporting lines, heads and members. Departments scope roles, approvals and reports.', 'خطوط الإبلاغ والرؤساء والأعضاء. تحدد الأقسام نطاق الأدوار والموافقات والتقارير.'),
      `${stateHead('og-depts')}${segF('view', [['tree', t('Tree', 'شجرة')], ['cards', t('Cards', 'بطاقات')]], view)}${gate(manage, btn(t('New department', 'قسم جديد'), { v: 'dark', icon: 'plus', act: 'dept-new' }), t('Requires organization admin rights', 'يتطلب صلاحيات إدارة المؤسسة'))}`)}
    ${manage ? '' : viewOnly()}
    <div id="og-depts" class="mt">${D.departments.length ? (view === 'tree' ? `<ul class="og-tree og-root">${roots.map((d) => deptNode(d, manage)).join('')}</ul>` : `<div class="grid g3">${D.departments.map((d) => deptCard(d, manage, true)).join('')}</div>`)
      : U.empty(t('No departments yet', 'لا توجد أقسام بعد'), t('Create the first department to define reporting lines.', 'أنشئ أول قسم لتحديد خطوط الإبلاغ.'), btn(t('New department', 'قسم جديد'), { v: 'dark', act: 'dept-new' }), 'building')}</div>`;
  },
  mount: mountOG(),
});
ACT['dept-menu'] = ({ id }, el) => menu(el, [{ label: t('Edit', 'تعديل'), icon: 'edit', act: 'dept-edit', id }, { label: t('Add sub-department', 'إضافة قسم فرعي'), icon: 'plus', act: 'dept-new', id }, '-', { label: t('Delete', 'حذف'), icon: 'trash', act: 'dept-del', id, danger: true }]);
ACT['dept-new'] = ({ id }) => deptModal(null, id);
ACT['dept-edit'] = ({ id }) => deptModal(D.departments.find((d) => d.id === id));
function deptModal(d, parentId) {
  const isNew = !d; const bad = d ? [d.id, ...descendants(d.id)] : [];
  const parents = D.departments.filter((x) => !bad.includes(x.id));
  P.modal({
    title: isNew ? t('New department', 'قسم جديد') : t('Edit department', 'تعديل القسم'),
    body: `<div class="col" style="gap:14px"><div class="form-grid">${fld(t('Name (English)', 'الاسم (إنجليزي)'), inp('en', d ? d.name[0] : '', 'dir="ltr"'), { req: true, name: 'en' })}${fld(t('Name (Arabic)', 'الاسم (عربي)'), inp('ar', d ? d.name[1] : '', 'dir="rtl"'), { req: true, name: 'ar' })}</div>
      ${fld(t('Department head', 'رئيس القسم'), sel('head', userOpts((u) => u.status === 'active' && u.role !== 'client'), d ? d.head : '', '', ['Select head', 'اختر الرئيس']), { req: true, name: 'head' })}
      ${fld(t('Reports to', 'يتبع'), sel('parent', [['', 'None (top level)', 'بلا (المستوى الأعلى)'], ...parents.map((x) => [x.id, x.name[0], x.name[1]])], d ? d.parent || '' : parentId || ''), { name: 'parent', hint: t('Departments that would create a reporting loop are not listed.', 'لا تظهر الأقسام التي تُنشئ حلقة في خط الإبلاغ.') })}
      ${fld(t('Members', 'الأعضاء'), msel('members', userOpts((u) => u.status !== 'removed' && u.role !== 'client'), d ? d.members : []), { hint: t('A person belongs to one department; adding here moves them.', 'الشخص ينتمي لقسم واحد؛ الإضافة هنا تنقله.'), name: 'members' })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${isNew ? t('Create department', 'إنشاء القسم') : t('Save changes', 'حفظ التغييرات')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { head: d ? d.head : '', parent: d ? d.parent || '' : parentId || '', members: d ? d.members.slice() : [] });
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); const en = el.querySelector('[name=en]').value.trim(), ar = el.querySelector('[name=ar]').value.trim(); let b = false;
        if (!en) { setErr(el, 'en', t('English name is required.', 'الاسم الإنجليزي مطلوب.')); b = true; } if (!ar) { setErr(el, 'ar', t('Arabic name is required.', 'الاسم العربي مطلوب.')); b = true; }
        if (!f.head) { setErr(el, 'head', t('Choose a head.', 'اختر رئيساً.')); b = true; }
        if (d && f.parent && bad.includes(f.parent)) { setErr(el, 'parent', t('That would create a loop.', 'سينشئ ذلك حلقة.')); b = true; }
        if (b) return;
        const mem = [...new Set([...(f.members || []), f.head])]; const rec = d || { id: 'd' + (D.departments.length + 10) }; const before = d ? { name: d.name[0], head: d.head, parent: d.parent, members: d.members.length } : {};
        Object.assign(rec, { name: [en, ar], head: f.head, parent: f.parent || null, members: mem });
        D.departments.forEach((x) => { if (x !== rec) x.members = x.members.filter((m) => !mem.includes(m)); });
        D.users.forEach((u) => { if (mem.includes(u.id)) u.dept = rec.id; else if (u.dept === rec.id) u.dept = null; });
        if (isNew) D.departments.push(rec);
        log(isNew ? 'department.create' : 'department.update', 'department:' + rec.id, [`${isNew ? 'Created' : 'Updated'} department ${en}`, `${isNew ? 'إنشاء' : 'تحديث'} القسم ${ar}`], { before, after: { name: en, head: f.head, parent: rec.parent, members: mem.length } });
        close(); P.toast(isNew ? t('Department created', 'تم إنشاء القسم') : t('Department updated', 'تم تحديث القسم')); rerender();
      });
    },
  });
}
ACT['dept-del'] = ({ id }) => {
  const d = D.departments.find((x) => x.id === id); const k = kids(id).length; const tm = teamsOf(id).length;
  if (d.members.length || k || tm) return P.modal({ title: t('Cannot delete ', 'لا يمكن حذف ') + dName(id), body: banner('danger', 'alert', `<b>${t('Still in use', 'ما زال قيد الاستخدام')}</b><div class="og-sm">${t(`${d.members.length} members, ${k} sub-departments, ${tm} teams reference this department. Move them first.`, `${d.members.length} أعضاء و${k} أقسام فرعية و${tm} فرق ترتبط بهذا القسم. انقلها أولاً.`)}</div>`), foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>` });
  P.confirm({ title: t('Delete department?', 'حذف القسم؟'), text: `<b>${esc(dName(id))}</b> ${t('has no members or children. Past reports keep its name.', 'بلا أعضاء أو أقسام فرعية. تحتفظ التقارير السابقة باسمه.')}`, danger: true, confirm: t('Delete', 'حذف'), onConfirm: () => { D.departments.splice(D.departments.indexOf(d), 1); log('department.delete', 'department:' + id, [`Deleted department ${d.name[0]}`, `حذف القسم ${d.name[1]}`]); P.toast(t('Department deleted', 'تم حذف القسم')); rerender(); } });
};

/* =========================================================
   TEAMS
   ========================================================= */
P.page('/organization/teams', {
  title: ['Teams', 'الفرق'], nav: 'organization', subnav: 'organization', roles: ['owner', 'manager', 'executive'],
  render() {
    const manage = has('role.manage') || has('member.invite');
    return `${U.pageHead(t('Teams', 'الفرق'), t('Cross-functional groups. A team reports to a department but may include people from many.', 'مجموعات متعددة التخصصات. يتبع الفريق قسماً لكنه قد يضم أشخاصاً من أقسام شتى.'),
      `${stateHead('og-teams')}${gate(manage, btn(t('New team', 'فريق جديد'), { v: 'dark', icon: 'plus', act: 'team-new' }), t('Requires organization admin rights', 'يتطلب صلاحيات إدارة المؤسسة'))}`)}
    ${manage ? '' : viewOnly()}
    <div id="og-teams" class="mt">${D.teams.length ? `<div class="grid g3">${D.teams.map((x) => {
      const depts = [...new Set(x.members.map((m) => (D.user(m) || {}).dept).filter(Boolean))];
      return `<article class="card og-team"><div class="between"><div class="row"><span class="og-ico">${ic('users', 16)}</span><h3 class="h3">${esc(t(x.name[0], x.name[1]))}</h3></div>${manage ? `<div class="row gap-sm">${U.iconBtn('edit', t('Edit team', 'تعديل الفريق'), `data-og="team-edit" data-id="${x.id}"`)}${U.iconBtn('trash', t('Delete team', 'حذف الفريق'), `data-og="team-del" data-id="${x.id}"`)}</div>` : ''}</div>
        <div class="row og-head">${U.avatar(x.lead)}<div><div class="muted og-sm">${t('Team lead', 'قائد الفريق')}</div><b>${esc(nm(x.lead))}</b></div></div>
        <div class="row">${U.avatars(x.members, 'sm', 5)}<span class="muted og-sm">${fmt.num(x.members.length)} ${t('members', 'أعضاء')}</span></div>
        <div class="og-line">${ic('arrowUp', 13)}<span class="muted">${t('Reports to', 'يتبع')}</span> <b>${esc(dName(x.dept))}</b></div>
        <div class="row wrap gap-sm">${depts.map((dd) => `<span class="tag">${esc(dName(dd))}</span>`).join('')}</div></article>`;
    }).join('')}</div>` : U.empty(t('No teams yet', 'لا توجد فرق بعد'), t('Teams group people across departments for projects.', 'تجمع الفرق الأشخاص عبر الأقسام للمشاريع.'), btn(t('New team', 'فريق جديد'), { v: 'dark', act: 'team-new' }), 'users')}</div>`;
  },
  mount: mountOG(),
});
ACT['team-new'] = () => teamModal(null);
ACT['team-edit'] = ({ id }) => teamModal(D.teams.find((x) => x.id === id));
function teamModal(x) {
  const isNew = !x;
  P.modal({
    title: isNew ? t('New team', 'فريق جديد') : t('Edit team', 'تعديل الفريق'),
    body: `<div class="col" style="gap:14px"><div class="form-grid">${fld(t('Name (English)', 'الاسم (إنجليزي)'), inp('en', x ? x.name[0] : '', 'dir="ltr"'), { req: true, name: 'en' })}${fld(t('Name (Arabic)', 'الاسم (عربي)'), inp('ar', x ? x.name[1] : '', 'dir="rtl"'), { req: true, name: 'ar' })}</div>
      ${fld(t('Team lead', 'قائد الفريق'), sel('lead', userOpts((u) => u.status === 'active' && u.role !== 'client'), x ? x.lead : '', '', ['Select lead', 'اختر القائد']), { req: true, name: 'lead' })}
      ${fld(t('Reports to department', 'يتبع القسم'), sel('dept', D.departments.map((d) => [d.id, d.name[0], d.name[1]]), x ? x.dept : D.departments[0].id), { name: 'dept' })}
      ${fld(t('Members', 'الأعضاء'), msel('members', userOpts((u) => u.status === 'active' && u.role !== 'client'), x ? x.members : []), { name: 'members', hint: t('Only active members can join a team.', 'فقط الأعضاء النشطون يمكنهم الانضمام لفريق.') })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${isNew ? t('Create team', 'إنشاء الفريق') : t('Save changes', 'حفظ التغييرات')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { lead: x ? x.lead : '', dept: x ? x.dept : D.departments[0].id, members: x ? x.members.slice() : [] });
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); const en = el.querySelector('[name=en]').value.trim(), ar = el.querySelector('[name=ar]').value.trim(); let b = false;
        if (!en) { setErr(el, 'en', t('English name is required.', 'الاسم الإنجليزي مطلوب.')); b = true; } if (!ar) { setErr(el, 'ar', t('Arabic name is required.', 'الاسم العربي مطلوب.')); b = true; } if (!f.lead) { setErr(el, 'lead', t('Choose a lead.', 'اختر قائداً.')); b = true; }
        if (b) return;
        const rec = x || { id: 't' + (D.teams.length + 10) }; Object.assign(rec, { name: [en, ar], lead: f.lead, dept: f.dept, members: [...new Set([...(f.members || []), f.lead])] });
        if (isNew) D.teams.push(rec);
        log(isNew ? 'team.create' : 'team.update', 'team:' + rec.id, [`${isNew ? 'Created' : 'Updated'} team ${en}`, `${isNew ? 'إنشاء' : 'تحديث'} الفريق ${ar}`]);
        close(); P.toast(isNew ? t('Team created', 'تم إنشاء الفريق') : t('Team updated', 'تم تحديث الفريق')); rerender();
      });
    },
  });
}
ACT['team-del'] = ({ id }) => { const x = D.teams.find((y) => y.id === id); P.confirm({ title: t('Delete team?', 'حذف الفريق؟'), text: `<b>${esc(t(x.name[0], x.name[1]))}</b> ${t('will be removed. Members keep their roles and projects.', 'سيُحذف. يحتفظ الأعضاء بأدوارهم ومشاريعهم.')}`, danger: true, confirm: t('Delete team', 'حذف الفريق'), onConfirm: () => { D.teams.splice(D.teams.indexOf(x), 1); log('team.delete', 'team:' + id, [`Deleted team ${x.name[0]}`, `حذف الفريق ${x.name[1]}`]); P.toast(t('Team deleted', 'تم حذف الفريق')); rerender(); } }); };

/* =========================================================
   ROLES — list + permission matrix editor
   ========================================================= */
G.draft = { id: null, perms: new Set() };
const holders = (rid) => G.grants.filter((g) => g.role === rid);
function resetDraft(r) { G.draft = { id: r.id, perms: new Set(permsOf(r.id)) }; }

function matrixHtml(r, editable) {
  const wild = r.perms.includes('*');
  return D.permissionCatalog.map((grp, gi) => {
    const grantableAll = grp.filter((p) => editable && has(p));
    const allOn = grp.every((p) => G.draft.perms.has(p));
    return `<fieldset class="og-pg"><legend class="og-pg-head"><span class="eyebrow">${t(PGROUP[gi][0], PGROUP[gi][1])}</span>
      ${editable ? `<label class="x-check og-pg-all"><input type="checkbox" data-pg="${gi}" ${allOn ? 'checked' : ''} ${grantableAll.length ? '' : 'disabled'} aria-label="${t('Select all in group', 'تحديد كل المجموعة')}"> <span>${t('All', 'الكل')}</span></label>` : ''}</legend>
      <div class="og-perms">${grp.map((p) => {
        const on = G.draft.perms.has(p); const can = editable && has(p); const priv = PRIV.includes(p);
        const lockTip = !editable ? '' : !can ? t('You can only grant permissions within your grantable scope. You do not hold ', 'يمكنك منح الصلاحيات ضمن نطاقك فقط. أنت لا تملك ') + p : '';
        return `<div class="og-perm ${can ? '' : 'is-locked'}"><label class="x-check" ${can ? '' : 'data-disabled="true"'}><input type="checkbox" data-perm="${p}" ${on ? 'checked' : ''} ${can && !wild ? '' : 'disabled'}> <span><b>${esc(pl(p))}</b> <span class="mono muted og-sm">${p}</span></span></label>${priv ? `<span class="badge b-amber" title="${t('Privileged: covered by MFA policy', 'مميزة: تخضع لسياسة MFA')}">${t('Privileged', 'مميزة')}</span>` : ''}${lockTip ? `<span class="og-lock" tabindex="0" role="img" aria-label="${esc(lockTip)}" data-tip="${esc(lockTip)}">${ic('lock', 13)}</span>` : ''}</div>`;
      }).join('')}</div></fieldset>`;
  }).join('');
}
function dirtyBar() {
  const r = roleById(G.draft.id); if (!r || !r.custom) return '';
  const cur = new Set(permsOf(r.id)); const add = [...G.draft.perms].filter((p) => !cur.has(p)), rem = [...cur].filter((p) => !G.draft.perms.has(p));
  if (!add.length && !rem.length) return `<span class="muted og-sm">${t('No unsaved changes', 'لا توجد تغييرات غير محفوظة')}</span>`;
  return `<div class="row wrap" style="flex:1"><span class="badge b-green">+${add.length}</span><span class="badge b-red">−${rem.length}</span><span class="muted og-sm">${t('unsaved changes', 'تغييرات غير محفوظة')}</span><span style="flex:1"></span>${btn(t('Discard', 'تجاهل'), { size: 'sm', act: 'role-discard' })}${btn(t('Review & save', 'مراجعة وحفظ'), { size: 'sm', v: 'dark', act: 'role-save' })}</div>`;
}

P.page('/organization/roles', {
  title: ['Roles', 'الأدوار'], nav: 'organization', subnav: 'organization', roles: ['owner', 'manager', 'executive'],
  render(params, q) {
    const manage = has('role.manage'); const r = roleById(q.role) || G.roles[2];
    if (G.draft.id !== r.id) resetDraft(r);
    const editable = manage && r.custom; const hs = holders(r.id);
    return `${U.pageHead(t('Roles & permissions', 'الأدوار والصلاحيات'), t('Default roles are fixed. Create custom roles from permissions you are allowed to grant.', 'الأدوار الافتراضية ثابتة. أنشئ أدواراً مخصصة من صلاحيات يحق لك منحها.'),
      `${stateHead('og-roles')}${gate(manage, btn(t('Grant role to member', 'منح دور لعضو'), { icon: 'shield', act: 'grant-new', id: r.id }), t('Requires role.manage', 'يتطلب role.manage'))}${gate(manage, btn(t('New custom role', 'دور مخصص جديد'), { v: 'dark', icon: 'plus', act: 'role-new' }), t('Requires role.manage', 'يتطلب role.manage'))}`)}
    ${manage ? '' : viewOnly()}
    <div id="og-roles" class="og-roles mt">
      <section class="card og-rolelist" aria-label="${t('Roles', 'الأدوار')}"><div class="eyebrow" style="margin-bottom:8px">${t('Default roles', 'الأدوار الافتراضية')}</div>
        ${G.roles.filter((x) => x.system).map((x) => roleItem(x, r)).join('')}<div class="eyebrow" style="margin:14px 0 8px">${t('Custom roles', 'أدوار مخصصة')}</div>${G.roles.filter((x) => x.custom).map((x) => roleItem(x, r)).join('') || `<p class="muted og-sm">${t('None yet', 'لا توجد بعد')}</p>`}</section>
      <div class="col" style="gap:16px;min-width:0">
        <section class="card">
          <div class="card-head"><div><h2 class="h3">${esc(RL(r.id))} ${r.custom ? U.badge(t('Custom', 'مخصص'), 'violet') : U.badge(t('Default', 'افتراضي'), 'gray')}</h2><div class="sub">${esc(t(r.desc[0], r.desc[1]))}</div></div>
            <div class="row gap-sm">${r.system ? gate(manage, btn(t('Duplicate as custom', 'نسخ كدور مخصص'), { size: 'sm', icon: 'copy', act: 'role-dup', id: r.id }), t('Requires role.manage', 'يتطلب role.manage')) : gate(manage, btn(t('Delete', 'حذف'), { size: 'sm', v: 'ghost', icon: 'trash', act: 'role-del', id: r.id }), t('Requires role.manage', 'يتطلب role.manage'))}</div></div>
          ${r.system ? banner('info', 'lock', t('Default roles are read-only so every organization behaves the same. Duplicate to customize.', 'الأدوار الافتراضية للقراءة فقط ليتصرف كل مؤسسة بالطريقة نفسها. انسخها للتخصيص.')) : manage ? banner('warn', 'shield', t('You can only grant permissions within your grantable scope. Permissions you do not hold are locked.', 'يمكنك منح صلاحيات ضمن نطاقك فقط. الصلاحيات التي لا تملكها مقفلة.')) : ''}
          <div class="og-matrix mt" role="group" aria-label="${t('Permission matrix', 'مصفوفة الصلاحيات')}">${matrixHtml(r, editable)}</div>
          ${r.custom ? `<div class="og-dirty" id="og-dirty" aria-live="polite">${dirtyBar()}</div>` : ''}
        </section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Who holds this role', 'من يملك هذا الدور')}</h2><div class="sub">${t('Grants', 'المنح')}: ${fmt.num(hs.length)}</div></div>${gate(manage && roleGrantable(r), btn(t('Grant', 'منح'), { size: 'sm', v: 'dark', icon: 'plus', act: 'grant-new', id: r.id }), r.id === 'owner' ? t('Owner is assigned only through ownership transfer', 'دور المالك يُمنح عبر نقل الملكية فقط') : t('Requires role.manage and every permission in the role', 'يتطلب role.manage وكل صلاحيات الدور'))}</div>
          ${hs.length ? `<div class="list">${hs.map((g) => `<div class="list-item">${U.avatar(g.user)}<div style="flex:1;min-width:0"><b>${esc(nm(g.user))}</b><div class="muted og-sm"><span class="og-scope">${esc(scopeText(g))}</span> · ${t('by', 'بواسطة')} ${esc(nm(g.by))}, ${dLong(g.at)}</div></div></div>`).join('')}</div>` : `<p class="muted">${t('No one holds this role yet.', 'لا أحد يملك هذا الدور بعد.')}</p>`}</section>
      </div></div>`;
  },
  mount: mountOG((root) => {
    root.addEventListener('change', (e) => {
      const i = e.target; if (!(i instanceof HTMLInputElement)) return;
      if (i.dataset.perm) { i.checked ? G.draft.perms.add(i.dataset.perm) : G.draft.perms.delete(i.dataset.perm); syncDraft(root); }
      else if (i.dataset.pg != null) { D.permissionCatalog[+i.dataset.pg].forEach((p) => { if (has(p)) i.checked ? G.draft.perms.add(p) : G.draft.perms.delete(p); }); P.$$('[data-perm]', root).forEach((c) => { c.checked = G.draft.perms.has(c.dataset.perm); }); syncDraft(root); }
    });
  }),
});
function syncDraft(root) {
  D.permissionCatalog.forEach((grp, gi) => { const c = P.$(`[data-pg="${gi}"]`, root); if (c) c.checked = grp.every((p) => G.draft.perms.has(p)); });
  const b = P.$('#og-dirty', root); if (b) b.innerHTML = dirtyBar();
}
function roleItem(x, cur) {
  const n = permsOf(x.id).length;
  return `<a class="og-roleitem" href="#/organization/roles?role=${x.id}" ${x.id === cur.id ? 'aria-current="true"' : ''}><div class="row" style="justify-content:space-between"><b>${esc(RL(x.id))}</b>${x.custom ? `<span class="tag">${t('Custom', 'مخصص')}</span>` : ''}</div><div class="muted og-sm">${x.perms.includes('*') ? t('All permissions', 'كل الصلاحيات') : fmt.num(n) + ' ' + t('permissions', 'صلاحية')} · ${fmt.num(holders(x.id).length)} ${t('holders', 'حاملون')}</div></a>`;
}
ACT['role-discard'] = () => { const r = roleById(G.draft.id); resetDraft(r); rerender(); };
ACT['role-save'] = () => {
  const r = roleById(G.draft.id); const cur = new Set(permsOf(r.id));
  const add = [...G.draft.perms].filter((p) => !cur.has(p)), rem = [...cur].filter((p) => !G.draft.perms.has(p)); const n = holders(r.id).length;
  const li = (a, tone, sign) => a.length ? `<div class="og-diffrow"><span class="badge b-${tone}">${sign}${a.length}</span> ${a.map((p) => `<span class="tag">${esc(pl(p))}</span>`).join(' ')}</div>` : '';
  noteModal({ title: t('Save changes to ', 'حفظ تغييرات ') + RL(r.id), confirm: t('Save role', 'حفظ الدور'), body: `<div class="col" style="gap:8px">${li(add, 'green', '+')}${li(rem, 'red', '−')}${banner('warn', 'bolt', t(`Takes effect immediately for ${n} grant(s). Members are re-authorized on their next request; nobody needs to sign in again.`, `يسري فوراً على ${n} منحة. يُعاد تفويض الأعضاء عند طلبهم التالي دون تسجيل دخول جديد.`))}</div>`,
    onDone: (note) => { r.perms = [...G.draft.perms]; log('role.update', 'role:' + r.id, [`Updated ${RL(r.id)}: +${add.length} / −${rem.length} — ${note}`, `تحديث ${RL(r.id)}: +${add.length} / −${rem.length} — ${note}`], { rev: 1, before: { permissions: cur.size, removed: rem.join(', ') || '—' }, after: { permissions: r.perms.length, added: add.join(', ') || '—' } }); P.toast(t('Role saved. Change recorded in audit log.', 'تم حفظ الدور وتسجيل التغيير في سجل التدقيق.')); rerender(); } });
};
ACT['role-new'] = () => roleModal(null);
ACT['role-dup'] = ({ id }) => roleModal(roleById(id));
function roleModal(src) {
  P.modal({
    title: src ? t('Duplicate ', 'نسخ ') + RL(src.id) : t('New custom role', 'دور مخصص جديد'),
    body: `<div class="col" style="gap:14px"><div class="form-grid">${fld(t('Name (English)', 'الاسم (إنجليزي)'), inp('en', src ? src.label[0] + ' (copy)' : '', 'dir="ltr"'), { req: true, name: 'en' })}${fld(t('Name (Arabic)', 'الاسم (عربي)'), inp('ar', src ? src.label[1] + ' (نسخة)' : '', 'dir="rtl"'), { req: true, name: 'ar' })}</div>
      ${fld(t('Description', 'الوصف'), '<textarea class="textarea" name="desc" rows="2"></textarea>')}
      ${banner('info', 'shield', t('Only permissions you can grant are copied: ', 'تُنسخ فقط الصلاحيات التي يمكنك منحها: ') + `<b>${src ? permsOf(src.id).filter(has).length : 0}</b>`)}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Create role', 'إنشاء الدور')}</button>`,
    onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => {
      clearErr(el); const en = el.querySelector('[name=en]').value.trim(), ar = el.querySelector('[name=ar]').value.trim(); let b = false;
      if (!en) { setErr(el, 'en', t('English name is required.', 'الاسم الإنجليزي مطلوب.')); b = true; } if (!ar) { setErr(el, 'ar', t('Arabic name is required.', 'الاسم العربي مطلوب.')); b = true; }
      if (en && G.roles.some((x) => x.label[0].toLowerCase() === en.toLowerCase())) { setErr(el, 'en', t('A role with this name exists.', 'يوجد دور بهذا الاسم.')); b = true; }
      if (b) return; const d = el.querySelector('[name=desc]').value.trim();
      const r = { id: slug(en), label: [en, ar], custom: true, desc: [d || 'Custom role', d || 'دور مخصص'], perms: src ? permsOf(src.id).filter(has) : [] }; G.roles.push(r);
      log('role.create', 'role:' + r.id, [`Created custom role ${en}`, `إنشاء الدور المخصص ${ar}`], { after: { permissions: r.perms.length } }); close(); P.toast(t('Custom role created', 'تم إنشاء الدور المخصص')); P.go('/organization/roles?role=' + r.id);
    }),
  });
}
ACT['role-del'] = ({ id }) => {
  const r = roleById(id); const n = holders(id).length;
  if (n) return P.modal({ title: t('Cannot delete role', 'لا يمكن حذف الدور'), body: banner('danger', 'alert', `<b>${esc(RL(id))}</b> ${t(`is granted ${n} time(s). Revoke those grants first so nobody silently loses access.`, `ممنوح ${n} مرة. اسحب هذه المنح أولاً حتى لا يفقد أحد وصوله دون علمه.`)}`), foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>` });
  noteModal({ title: t('Delete ', 'حذف ') + RL(id) + '?', confirm: t('Delete role', 'حذف الدور'), danger: true, body: `<p class="muted" style="margin:0">${t('No one holds this role. This cannot be undone.', 'لا أحد يملك هذا الدور. لا يمكن التراجع.')}</p>`, onDone: (n2) => { G.roles.splice(G.roles.indexOf(r), 1); log('role.delete', 'role:' + id, [`Deleted role ${r.label[0]} — ${n2}`, `حذف الدور ${r.label[1]} — ${n2}`]); P.toast(t('Role deleted', 'تم حذف الدور')); P.go('/organization/roles'); } });
};

/* =========================================================
   ADMIN · SETTINGS
   ========================================================= */
const o0 = D.org('org-a');
G.settings = G.settings || {
  nameEn: o0.name[0], nameAr: o0.name[1], color: '#111111', locale: o0.locale, tz: o0.tz, currency: o0.currency, week: ['sun', 'mon', 'tue', 'wed', 'thu'], start: '09:00', end: '17:00',
  mfa: true, mfaRoles: ['owner', 'executive', 'manager'], session: '24h', idle: '60', domains: ['nile.agency', 'atlas.com'],
  flags: { studio: true, automation: true, ai: false, portal: true },
  ret: { audit: '7y', versions: '2y', trash: '30d', ai: '30d' }, deletion: null,
};
const S = G.settings;
const DAYS = [['sun', 'Sun', 'الأحد'], ['mon', 'Mon', 'الاثنين'], ['tue', 'Tue', 'الثلاثاء'], ['wed', 'Wed', 'الأربعاء'], ['thu', 'Thu', 'الخميس'], ['fri', 'Fri', 'الجمعة'], ['sat', 'Sat', 'السبت']];
const TZS = ['Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'UTC'];
const intState = (id) => (D.integrations.find((i) => i.id === id) || {}).state || 'none';
const CAP = () => ({
  studio: { st: intState('social'), text: [`Providers are in ${intState('social') === 'live' ? 'live' : 'test'} mode: posts are scheduled and recorded but only reach networks once app credentials are verified.`, 'المزودون في وضع ' + (intState('social') === 'live' ? 'الإنتاج' : 'الاختبار') + ': تُجدول المنشورات وتُسجَّل ولا تصل للشبكات قبل التحقق من بيانات التطبيقات.'] },
  automation: { st: 'local', text: ['Runs on the local worker. Email and webhook steps use test-mode delivery.', 'يعمل على العامل المحلي. تستخدم خطوات البريد والويبهوك توصيلاً تجريبياً.'] },
  ai: { st: intState('llm'), text: ['Mock provider: answers are canned. Proposals always need human approval.', 'مزود وهمي: الإجابات جاهزة مسبقاً. المقترحات تتطلب دائماً موافقة بشرية.'] },
  portal: { st: intState('smtp') === 'live' ? 'live' : 'test', text: ['Client sign-in links are delivered through test-mode email.', 'تُرسل روابط دخول العملاء عبر بريد في وضع الاختبار.'] },
});
const STATE_META = { local: ['Local', 'محلي', 'gray'], test: ['Test mode', 'وضع الاختبار', 'amber'], live: ['Live', 'إنتاج', 'green'], none: ['Not configured', 'غير مُهيأ', 'red'] };
const stateBadge = (s) => { const m = STATE_META[s] || STATE_META.none; return U.badge(t(m[0], m[1]), m[2], true); };
const FLAGS = [['studio', 'Studio', 'الاستوديو', 'Content calendar, brands, scheduling and publishing.', 'تقويم المحتوى والعلامات والجدولة والنشر.', 'megaphone'], ['automation', 'Automation', 'الأتمتة', 'Workflows triggered by task, approval and schedule events.', 'مسارات عمل تُطلق بأحداث المهام والموافقات والجداول.', 'bolt'], ['ai', 'AI assistant', 'مساعد الذكاء الاصطناعي', 'Drafts and proposals. Never applies changes without approval.', 'مسودات ومقترحات. لا يطبق تغييرات دون موافقة.', 'sparkles'], ['portal', 'Client portal', 'بوابة العملاء', 'Shared milestones, files and decisions for external clients.', 'معالم وملفات وقرارات مشتركة للعملاء الخارجيين.', 'portal']];
const outsideDomains = (doms) => [...D.users.filter((u) => u.status !== 'removed').map((u) => u.email), ...D.invitations.map((i) => i.email)].filter((e) => !doms.some((d) => e.toLowerCase().endsWith('@' + d.toLowerCase())));

function setCard(id, title, sub, body, saveLabel) {
  return `<section class="card og-set" data-card="${id}"><div class="card-head"><div><h2 class="h3">${title}</h2><div class="sub">${sub}</div></div></div>${body}${saveLabel === false ? '' : `<div class="og-savebar"><span class="muted og-sm" data-saved></span>${btn(saveLabel || t('Save changes', 'حفظ التغييرات'), { v: 'dark', size: 'sm', act: 'set-save', id })}</div>`}</section>`;
}
P.page('/admin/settings', {
  title: ['Organization settings', 'إعدادات المؤسسة'], nav: 'admin', subnav: 'admin', roles: ['owner'],
  render() {
    const cap = CAP(); const out = outsideDomains(S.domains);
    return `${U.pageHead(t('Organization settings', 'إعدادات المؤسسة'), t('Profile, regional defaults, security policy and module availability for ' + orgName() + '.', 'الملف والإعدادات الإقليمية وسياسة الأمان وتوفر الوحدات لـ ' + orgName() + '.'), stateHead('og-settings'))}
    ${S.deletion ? banner('danger', 'alert', `<b>${t('Organization scheduled for deletion on ', 'جُدولت المؤسسة للحذف في ')}${dLong(S.deletion)}</b><div class="og-sm">${t('Members are locked out of destructive actions. Cancel any time before then.', 'تُقفل الإجراءات المدمرة. يمكنك الإلغاء قبل ذلك الموعد.')}</div> ${btn(t('Cancel deletion', 'إلغاء الحذف'), { size: 'sm', act: 'org-del-cancel' })}`) : ''}
    <div id="og-settings" class="col" style="gap:16px">
    ${setCard('profile', t('Organization profile', 'ملف المؤسسة'), t('How the organization appears to members and clients.', 'كيف تظهر المؤسسة للأعضاء والعملاء.'), `
      <div class="form-grid">${fld(t('Name (English)', 'الاسم (إنجليزي)'), inp('nameEn', S.nameEn, 'dir="ltr"'), { req: true })}${fld(t('Name (Arabic)', 'الاسم (عربي)'), inp('nameAr', S.nameAr, 'dir="rtl"'), { req: true })}
      ${fld(t('Logo', 'الشعار'), '<div class="x-upload" data-accept="image/*" data-max="2MB"></div>', { hint: t('PNG or SVG, up to 2 MB. Scanned before it is shown.', 'PNG أو SVG حتى 2 ميجابايت. يُفحص قبل عرضه.') })}
      ${fld(t('Brand color', 'لون العلامة'), `<div class="x-color" data-name="color" data-value="${esc(S.color)}"></div>`, { hint: t('Used for avatars and accents. Contrast is checked against both themes.', 'يُستخدم للصور الرمزية والتمييز. يُفحص التباين في كلا المظهرين.') })}</div>
      <div class="og-preview" aria-label="${t('Preview', 'معاينة')}"><span class="avatar lg" style="background:${esc(S.color)}">${esc(S.nameEn.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase())}</span><div><b>${esc(t(S.nameEn, S.nameAr))}</b><div class="muted og-sm">${t('Preview', 'معاينة')}</div></div></div>`)}
    ${setCard('region', t('Regional defaults', 'الإعدادات الإقليمية'), t('Defaults for new members and for reports. Everyone can still pick a personal locale.', 'افتراضيات للأعضاء الجدد وللتقارير. يظل بإمكان كل عضو اختيار لغته.'), `
      <div class="form-grid">${fld(t('Default locale', 'اللغة الافتراضية'), sel('locale', [['en-US', 'English (US)', 'الإنجليزية (الولايات المتحدة)'], ['ar-EG', 'Arabic (Egypt)', 'العربية (مصر)'], ['ar-SA', 'Arabic (Saudi Arabia)', 'العربية (السعودية)']], S.locale))}
      ${fld(t('Timezone', 'المنطقة الزمنية'), sel('tz', TZS.map((z) => [z, z, z]), S.tz), { hint: t('Report days and due dates roll over at midnight in this timezone.', 'تنتهي أيام التقارير ومواعيد الاستحقاق عند منتصف الليل بهذه المنطقة.') })}
      ${fld(t('Default currency', 'العملة الافتراضية'), sel('currency', [['EGP', 'EGP — Egyptian pound', 'EGP — الجنيه المصري'], ['SAR', 'SAR — Saudi riyal', 'SAR — الريال السعودي'], ['USD', 'USD — US dollar', 'USD — الدولار'], ['EUR', 'EUR — Euro', 'EUR — اليورو'], ['AED', 'AED — UAE dirham', 'AED — الدرهم']], S.currency), { hint: t('Existing budgets keep their own currency; amounts are never converted automatically.', 'تحتفظ الميزانيات الحالية بعملتها ولا تُحوَّل المبالغ تلقائياً.') })}
      ${fld(t('Work week', 'أسبوع العمل'), msel('week', DAYS.map((d) => [d[0], d[1], d[2]]), S.week), { hint: t('Days off are excluded from capacity and due-date calculations.', 'تُستثنى أيام الإجازة من حساب السعة والاستحقاق.') })}
      ${fld(t('Work day starts', 'بداية يوم العمل'), `<div class="x-time" data-name="start" data-value="${S.start}"></div>`)}${fld(t('Work day ends', 'نهاية يوم العمل'), `<div class="x-time" data-name="end" data-value="${S.end}"></div>`)}</div>`)}
    ${setCard('security', t('Security policy', 'سياسة الأمان'), t('Applies to every member. Changes are audited.', 'تسري على كل الأعضاء. التغييرات مُدققة.'), `
      <div class="col" style="gap:16px">
        <div class="og-flag"><div style="flex:1"><b>${t('Require MFA for privileged roles', 'اشتراط MFA للأدوار المميزة')}</b><div class="muted og-sm">${t('Members holding these roles must enroll before their next sign-in.', 'يجب على حاملي هذه الأدوار التسجيل قبل دخولهم التالي.')}</div></div><label class="x-switch"><input type="checkbox" name="mfa" ${S.mfa ? 'checked' : ''} aria-label="MFA"> <span class="sr-only">MFA</span></label></div>
        ${fld(t('Privileged roles', 'الأدوار المميزة'), msel('mfaRoles', G.roles.map((r) => [r.id, r.label[0], r.label[1]]), S.mfaRoles))}
        <div class="form-grid">${fld(t('Maximum session length', 'أقصى مدة للجلسة'), sel('session', [['8h', '8 hours', '8 ساعات'], ['24h', '24 hours', '24 ساعة'], ['7d', '7 days', '7 أيام'], ['30d', '30 days', '30 يوماً']], S.session), { hint: t('Shorter sessions reduce the risk of stolen tokens.', 'الجلسات الأقصر تقلل خطر سرقة الرموز.') })}
        ${fld(t('Idle timeout', 'مهلة الخمول'), sel('idle', [['15', '15 minutes', '15 دقيقة'], ['60', '1 hour', 'ساعة'], ['240', '4 hours', '4 ساعات']], S.idle))}</div>
        ${fld(t('Allowed email domains', 'نطاقات البريد المسموحة'), `<div class="x-tags" data-name="domains" data-value="${jopt(S.domains)}"></div>`, { hint: t('Invitations to other domains are blocked. Existing members are grandfathered.', 'تُحظر الدعوات لنطاقات أخرى. يُستثنى الأعضاء الحاليون.') })}
        <div id="og-domwarn">${domWarn(out)}</div></div>`)}
    ${setCard('flags', t('Modules', 'الوحدات'), t('Turn modules on or off per organization. The badge shows what actually works today.', 'فعّل الوحدات أو عطّلها لكل مؤسسة. تُظهر الشارة ما يعمل فعلاً اليوم.'), `
      <div class="list">${FLAGS.map(([k, en, ar, de, da, icon]) => { const c = cap[k]; return `<div class="list-item og-flag"><span class="og-ico">${ic(icon, 16)}</span><div style="flex:1;min-width:0"><b>${t(en, ar)}</b> ${stateBadge(c.st)}<div class="muted og-sm">${t(de, da)}</div><div class="og-sm og-cap">${ic('info', 12)} ${t(c.text[0], c.text[1])}</div></div><label class="x-switch"><input type="checkbox" data-flag="${k}" ${S.flags[k] ? 'checked' : ''} aria-label="${t(en, ar)}"> <span class="sr-only">${t(en, ar)}</span></label></div>`; }).join('')}</div>`, false)}
    ${setCard('retention', t('Data retention', 'الاحتفاظ بالبيانات'), t('How long data is kept before permanent deletion. Legal holds override these.', 'مدة الاحتفاظ بالبيانات قبل حذفها نهائياً. تتجاوز الحجوزات القانونية هذه الإعدادات.'), `
      <div class="form-grid">${fld(t('Audit log', 'سجل التدقيق'), sel('ret_audit', [['1y', '1 year', 'سنة'], ['2y', '2 years', 'سنتان'], ['7y', '7 years', '7 سنوات']], S.ret.audit), { hint: t('Append-only. Entries cannot be edited or deleted before expiry.', 'للإضافة فقط. لا يمكن تعديل المدخلات أو حذفها قبل الانتهاء.') })}
      ${fld(t('Old file versions', 'إصدارات الملفات القديمة'), sel('ret_versions', [['90d', '90 days', '90 يوماً'], ['1y', '1 year', 'سنة'], ['2y', '2 years', 'سنتان']], S.ret.versions))}
      ${fld(t('Deleted items (trash)', 'العناصر المحذوفة (السلة)'), sel('ret_trash', [['14d', '14 days', '14 يوماً'], ['30d', '30 days', '30 يوماً'], ['90d', '90 days', '90 يوماً']], S.ret.trash))}
      ${fld(t('AI prompts & outputs', 'طلبات ومخرجات الذكاء الاصطناعي'), sel('ret_ai', [['0d', 'Do not store', 'لا تُخزَّن'], ['30d', '30 days', '30 يوماً'], ['1y', '1 year', 'سنة']], S.ret.ai))}
      ${fld(t('Export download links', 'روابط تنزيل التصدير'), '<input class="input" value="15 min" disabled>', { hint: t('Fixed by policy. Authorization is re-checked on every download.', 'ثابتة بالسياسة. يُعاد فحص التفويض عند كل تنزيل.') })}</div>`)}
    <section class="card og-danger" aria-labelledby="og-dz"><div class="card-head"><div><h2 class="h3" id="og-dz" style="color:var(--red)">${t('Danger zone', 'منطقة الخطر')}</h2><div class="sub">${t('Owner-only. Each action is confirmed and written to the audit log.', 'للمالك فقط. كل إجراء يُؤكَّد ويُسجَّل في سجل التدقيق.')}</div></div></div>
      <div class="list">
        <div class="list-item"><div style="flex:1"><b>${t('Transfer ownership', 'نقل الملكية')}</b><div class="muted og-sm">${t('Hand the organization to another active member.', 'سلّم المؤسسة إلى عضو نشط آخر.')}</div></div><a class="btn btn-sm" href="#/organization/members">${t('Go to members', 'إلى الأعضاء')}</a></div>
        <div class="list-item"><div style="flex:1"><b>${t('Export all organization data', 'تصدير كل بيانات المؤسسة')}</b><div class="muted og-sm">${t('Asynchronous job. A download link valid for 15 minutes is emailed.', 'مهمة غير متزامنة. يُرسل رابط تنزيل صالح 15 دقيقة بالبريد.')}</div></div>${btn(t('Request export', 'طلب التصدير'), { size: 'sm', act: 'org-export' })}</div>
        <div class="list-item"><div style="flex:1"><b>${t('Delete organization', 'حذف المؤسسة')}</b><div class="muted og-sm">${t('Schedules permanent deletion after a 14-day grace period.', 'يجدول الحذف النهائي بعد فترة سماح 14 يوماً.')}</div></div>${btn(t('Delete…', 'حذف…'), { size: 'sm', v: 'danger', act: 'org-del', attrs: S.deletion ? 'disabled' : '' })}</div>
      </div></section>
    </div>`;
  },
  mount: mountOG((root) => {
    root.addEventListener('change', (e) => {
      if (e instanceof CustomEvent) { const c = e.target.closest('[data-name]'); if (c) { G.sdraft = G.sdraft || {}; G.sdraft[c.dataset.name] = e.detail; if (c.dataset.name === 'domains') { const w = P.$('#og-domwarn', root); if (w) w.innerHTML = domWarn(outsideDomains(e.detail || [])); } } return; }
      const i = e.target; if (i.dataset && i.dataset.flag) toggleFlag(i);
    });
  }),
});
function domWarn(out) { return out.length ? banner('warn', 'alert', `<b>${t(out.length + ' existing member(s) or invitation(s) are outside these domains', out.length + ' عضو أو دعوة خارج هذه النطاقات')}</b><div class="og-sm mono">${out.map(esc).join(' · ')}</div><div class="og-sm">${t('They keep access (grandfathered); new invitations to other domains are blocked.', 'يحتفظون بالوصول؛ تُحظر الدعوات الجديدة لنطاقات أخرى.')}</div>`) : banner('success', 'check', t('Every member and invitation matches the allowed domains.', 'كل الأعضاء والدعوات ضمن النطاقات المسموحة.')); }
function toggleFlag(i) {
  const k = i.dataset.flag; const label = FLAGS.find((f) => f[0] === k); const nm2 = t(label[1], label[2]);
  const apply = (v) => { S.flags[k] = v; log('org.settings.update', 'org:' + P.state.orgId, [`${nm2} ${v ? 'enabled' : 'disabled'}`, `${v ? 'تفعيل' : 'تعطيل'} ${nm2}`], { rev: 8, before: { ['flag.' + k]: !v }, after: { ['flag.' + k]: v } }); P.toast(t(`${nm2} ${v ? 'enabled' : 'disabled'}`, `${v ? 'تم تفعيل' : 'تم تعطيل'} ${nm2}`)); rerender(); };
  if (!i.checked) {
    const impact = { studio: t('Scheduled posts (1) are paused and publishing jobs stop. Content stays.', 'تُوقف المنشورات المجدولة (1) وتتوقف مهام النشر. يبقى المحتوى.'), automation: t('Active workflows (2) stop running; runs in progress finish.', 'تتوقف مسارات العمل النشطة (2)؛ تكتمل التشغيلات الجارية.'), ai: t('The assistant is hidden for everyone.', 'يُخفى المساعد عن الجميع.'), portal: t('Clients lose portal access immediately; shares are kept.', 'يفقد العملاء الوصول للبوابة فوراً؛ تبقى المشاركات.') }[k];
    P.confirm({ title: t('Disable ' + label[1] + '?', 'تعطيل ' + label[2] + '؟'), text: impact, danger: true, confirm: t('Disable', 'تعطيل'), onConfirm: () => apply(false) });
    const o = P.$('.overlay'); o && o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) rerender(); });
  } else apply(true);
}
ACT['set-save'] = ({ id }, el) => {
  const card = el.closest('[data-card]'); const d = G.sdraft || {}; const before = {}, after = {};
  const set = (k, v, tgt) => { const cur = tgt ? S[tgt][k.replace(/^ret_/, '')] : S[k]; if (JSON.stringify(cur) !== JSON.stringify(v)) { before[k] = cur; after[k] = v; if (tgt) S[tgt][k.replace(/^ret_/, '')] = v; else S[k] = v; } };
  if (id === 'profile') { const en = P.$('[name=nameEn]', card).value.trim(), ar = P.$('[name=nameAr]', card).value.trim(); if (!en || !ar) return P.toast(t('Both names are required', 'الاسمان مطلوبان'), { tone: 'red', icon: 'alert' }); set('nameEn', en); set('nameAr', ar); if (d.color) set('color', d.color); orgOf().name = [S.nameEn, S.nameAr]; if (S.color) orgOf().color = S.color; }
  if (id === 'region') { ['locale', 'tz', 'currency', 'week', 'start', 'end'].forEach((k) => { if (d[k] !== undefined) set(k, d[k]); }); orgOf().tz = S.tz; orgOf().currency = S.currency; orgOf().locale = S.locale; }
  if (id === 'security') { const m = P.$('[name=mfa]', card).checked; set('mfa', m); ['mfaRoles', 'session', 'idle', 'domains'].forEach((k) => { if (d[k] !== undefined) set(k, d[k]); }); }
  if (id === 'retention') ['ret_audit', 'ret_versions', 'ret_trash', 'ret_ai'].forEach((k) => { if (d[k] !== undefined) set(k, d[k], 'ret'); });
  if (!Object.keys(after).length) return P.toast(t('No changes to save', 'لا توجد تغييرات للحفظ'), { icon: 'info' });
  log('org.settings.update', 'org:' + P.state.orgId, [`Updated ${id} settings (${Object.keys(after).join(', ')})`, `تحديث إعدادات ${id} (${Object.keys(after).join(', ')})`], { rev: 9, before, after });
  P.toast(t('Settings saved. Recorded in audit log.', 'تم حفظ الإعدادات وتسجيلها في سجل التدقيق.')); rerender();
};
ACT['org-export'] = () => { log('org.export.request', 'org:' + P.state.orgId, ['Requested full organization export', 'طلب تصدير كامل بيانات المؤسسة']); P.toast(t('Export queued. We will email a link valid for 15 minutes.', 'تمت جدولة التصدير. سيصلك رابط صالح 15 دقيقة بالبريد.'), { icon: 'download' }); };
ACT['org-del'] = () => P.modal({
  title: t('Delete organization', 'حذف المؤسسة'),
  body: `<div class="col" style="gap:12px">${banner('danger', 'alert', t('All projects, tasks, files and members will be permanently deleted after 14 days. Audit log entries are retained per policy.', 'سيُحذف كل شيء نهائياً بعد 14 يوماً. تُحفظ مدخلات التدقيق وفق السياسة.'))}${fld(t('Type the organization name to confirm', 'اكتب اسم المؤسسة للتأكيد'), inp('confirm', '', `autocomplete="off" placeholder="${esc(S.nameEn)}"`), { req: true, name: 'confirm', hint: S.nameEn })}</div>`,
  foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-danger" data-ok>${t('Schedule deletion', 'جدولة الحذف')}</button>`,
  onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => {
    if (el.querySelector('[name=confirm]').value.trim() !== S.nameEn) return setErr(el, 'confirm', t('Name does not match.', 'الاسم غير مطابق.'));
    S.deletion = new Date(P.now().getTime() + 14 * 86400000).toISOString(); log('org.delete.schedule', 'org:' + P.state.orgId, ['Scheduled organization deletion (14-day grace)', 'جدولة حذف المؤسسة (سماح 14 يوماً)']); close(); P.toast(t('Deletion scheduled', 'تمت جدولة الحذف'), { tone: 'red', icon: 'trash' }); rerender();
  }),
});
ACT['org-del-cancel'] = () => { S.deletion = null; log('org.delete.cancel', 'org:' + P.state.orgId, ['Cancelled scheduled deletion', 'إلغاء الحذف المجدول']); P.toast(t('Deletion cancelled', 'تم إلغاء الحذف')); rerender(); };

/* =========================================================
   ADMIN · INTEGRATIONS
   ========================================================= */
const INT = {
  keycloak: { icon: 'lock', fields: [['Issuer URL', 'رابط المُصدِر', 'url'], ['Client ID', 'معرّف العميل', 'text'], ['Client secret', 'سر العميل', 'password']], needs: [['Issuer URL, client ID and secret', 'رابط المُصدِر ومعرّف العميل والسر', 'cred'], ['Test sign-in succeeds', 'نجاح اختبار تسجيل الدخول', 'test'], ['Production realm with MFA enforced', 'نطاق إنتاج مع فرض MFA', 'ext']], done: [false, false, false] },
  smtp: { icon: 'send', fields: [['SMTP host', 'مضيف SMTP', 'text'], ['Username', 'اسم المستخدم', 'text'], ['Password', 'كلمة المرور', 'password']], needs: [['Host and credentials', 'المضيف وبيانات الدخول', 'cred'], ['Test email delivered', 'تسليم رسالة اختبار', 'test'], ['SPF and DKIM DNS records published', 'نشر سجلات SPF وDKIM', 'ext']], done: [true, true, false] },
  s3: { icon: 'folder', fields: [['Endpoint', 'نقطة الاتصال', 'url'], ['Access key', 'مفتاح الوصول', 'text'], ['Secret key', 'المفتاح السري', 'password']], needs: [['Endpoint, bucket and keys', 'النقطة والحاوية والمفاتيح', 'cred'], ['Upload and download test', 'اختبار رفع وتنزيل', 'test'], ['Antivirus scanner enabled', 'تفعيل ماسح الفيروسات', 'ext']], done: [true, true, false] },
  llm: { icon: 'sparkles', fields: [['Provider', 'المزود', 'text'], ['API key', 'مفتاح API', 'password'], ['Model allowlist', 'النماذج المسموحة', 'text']], needs: [['Provider API key', 'مفتاح API للمزود', 'cred'], ['Test completion succeeds', 'نجاح اختبار الإكمال', 'test'], ['Data-processing consent recorded', 'تسجيل موافقة معالجة البيانات', 'ext']], done: [false, false, false] },
  social: { icon: 'megaphone', fields: [['App ID', 'معرّف التطبيق', 'text'], ['App secret', 'سر التطبيق', 'password'], ['Redirect URI', 'عنوان إعادة التوجيه', 'url']], needs: [['App credentials per provider', 'بيانات التطبيق لكل مزود', 'cred'], ['OAuth connect test', 'اختبار ربط OAuth', 'test'], ['Provider app review approved', 'اعتماد مراجعة تطبيق المزود', 'ext']], done: [false, false, false] },
  webhooks: { icon: 'link', fields: [['Endpoint URL', 'رابط النقطة', 'url'], ['Signing secret', 'سر التوقيع', 'password'], ['Events', 'الأحداث', 'text']], needs: [['Endpoint URL and signing secret', 'الرابط وسر التوقيع', 'cred'], ['Test event delivered', 'تسليم حدث اختبار', 'test'], ['Receiver verifies signatures', 'تحقق المستقبِل من التوقيع', 'ext']], done: [false, false, false] },
};
if (!D.integrations.some((i) => i.id === 'webhooks')) D.integrations.push({ id: 'webhooks', name: ['Outbound webhooks', 'الويبهوك الصادر'], state: 'none', note: ['No endpoints registered', 'لا توجد نقاط مسجلة'] });
const intName = (i) => (Array.isArray(i.name) ? t(i.name[0], i.name[1]) : i.name);
G.mailFails = G.mailFails || [
  { id: 'mf1', at: '2026-12-10T08:12:00Z', to: 'client@atlas.com', tpl: 'Invitation', err: ['550 5.1.1 Mailbox unavailable', '550 5.1.1 صندوق البريد غير متاح'], tries: 3, status: 'failed', inv: 'inv2' },
  { id: 'mf2', at: '2026-12-10T07:30:00Z', to: 'hana@client.com', tpl: 'Approval request', err: ['Connection timed out (smtp.provider:587)', 'انتهت مهلة الاتصال (smtp.provider:587)'], tries: 2, status: 'retrying' },
  { id: 'mf3', at: '2026-12-09T16:45:00Z', to: 'ahmed@nile.agency', tpl: 'Invitation', err: ['421 Rate limit exceeded; try again later', '421 تجاوز حد الإرسال؛ حاول لاحقاً'], tries: 1, status: 'failed', inv: 'inv1' },
  { id: 'mf4', at: '2026-12-08T09:10:00Z', to: 'tarek@nile.agency', tpl: 'Weekly digest', err: ['Recipient suspended — delivery skipped', 'المستلم موقوف — تم تخطي الإرسال'], tries: 0, status: 'suppressed' },
];
const MF = { failed: ['Failed', 'فشل', 'red'], retrying: ['Retrying', 'إعادة المحاولة', 'amber'], suppressed: ['Suppressed', 'محجوب', 'gray'], captured: ['Captured (test)', 'التُقط (اختبار)', 'teal'] };
D.integrations.forEach((i) => { const d = INT[i.id]; if (d && !i.done) i.done = d.done.slice(); });
const ready = (i) => i.done && i.done.every(Boolean);

function intCard(i) {
  const d = INT[i.id] || INT.webhooks; const canLive = ready(i);
  return `<article class="card og-int" aria-label="${esc(intName(i))}"><div class="between"><div class="row"><span class="og-ico">${ic(d.icon, 18)}</span><h3 class="h3">${esc(intName(i))}</h3></div>${stateBadge(i.state)}</div>
    <p class="muted" style="margin:6px 0 10px">${esc(t(i.note[0], i.note[1]))}</p>
    <div class="eyebrow">${i.state === 'live' ? t('Readiness', 'الجاهزية') : t('Needed to go live', 'المطلوب للتفعيل')}</div>
    <ul class="og-checks">${d.needs.map((n, k) => `<li>${k === 2 ? `<label class="x-check"><input type="checkbox" data-int-ext="${i.id}" ${i.done[2] ? 'checked' : ''}> <span>${t(n[0], n[1])}</span></label>` : `<span class="og-dot ${i.done[k] ? 'on' : ''}">${ic(i.done[k] ? 'check' : 'minus', 12)}</span><span ${i.done[k] ? '' : 'class="muted"'}>${t(n[0], n[1])}</span>`}</li>`).join('')}</ul>
    <div class="row wrap" style="margin-top:12px">${btn(t('Configure', 'إعداد'), { size: 'sm', icon: 'settings', act: 'int-config', id: i.id })}${btn(t('Run test', 'تشغيل اختبار'), { size: 'sm', icon: 'play', act: 'int-test', id: i.id, attrs: i.done[0] ? '' : 'disabled title="' + esc(t('Add credentials first', 'أضف بيانات الدخول أولاً')) + '"' })}
    ${i.state === 'live' ? btn(t('Back to test mode', 'العودة لوضع الاختبار'), { size: 'sm', v: 'ghost', act: 'int-down', id: i.id }) : `<span title="${canLive ? '' : esc(t('Complete every step above to go live', 'أكمل كل الخطوات أعلاه للتفعيل'))}">${btn(t('Go live', 'تفعيل الإنتاج'), { size: 'sm', v: 'dark', act: 'int-live', id: i.id, attrs: canLive ? '' : 'disabled' })}</span>`}</div></article>`;
}
function mailTable() {
  const rows = G.mailFails;
  if (!rows.length) return U.empty(t('No delivery failures', 'لا توجد إخفاقات تسليم'), t('Failed or bounced emails will appear here for admins.', 'ستظهر هنا رسائل البريد الفاشلة للمسؤولين.'), '', 'check');
  return `<div class="table-wrap"><table class="table og-table"><thead><tr><th>${t('When', 'متى')}</th><th>${t('Recipient', 'المستلم')}</th><th>${t('Template', 'القالب')}</th><th>${t('Error', 'الخطأ')}</th><th>${t('Attempts', 'المحاولات')}</th><th>${t('Status', 'الحالة')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${rows.map((m) => `<tr><td class="muted num">${dTime(m.at, orgOf().tz)}</td><td class="og-wrap">${esc(m.to)}</td><td>${esc(m.tpl)}</td><td class="og-sm">${esc(t(m.err[0], m.err[1]))}</td><td class="num">${m.tries}</td><td>${U.badge(t(MF[m.status][0], MF[m.status][1]), MF[m.status][2], true)}</td>
    <td><div class="row gap-sm">${m.status !== 'captured' && m.status !== 'suppressed' ? btn(t('Retry', 'إعادة'), { size: 'sm', icon: 'refresh', act: 'mail-retry', id: m.id }) : ''}${m.inv ? btn(t('Copy link', 'نسخ الرابط'), { size: 'sm', v: 'ghost', icon: 'copy', act: 'mail-copy', id: m.id }) : ''}${btn(t('Dismiss', 'إخفاء'), { size: 'sm', v: 'ghost', act: 'mail-dismiss', id: m.id })}</div></td></tr>`).join('')}</tbody></table></div>`;
}
P.page('/admin/integrations', {
  title: ['Integrations', 'التكاملات'], nav: 'admin', subnav: 'admin', roles: ['owner'],
  render() {
    const smtp = D.integrations.find((i) => i.id === 'smtp');
    return `${U.pageHead(t('Integrations', 'التكاملات'), t('Honest readiness for every external dependency. Nothing is shown as live until it is verified.', 'جاهزية صادقة لكل اعتماد خارجي. لا يظهر شيء كمُفعَّل قبل التحقق منه.'), stateHead('og-integrations'))}
    <div class="og-legend mb">${Object.keys(STATE_META).map((k) => `<span>${stateBadge(k)} <span class="muted og-sm">${{ local: t('Runs on local infrastructure', 'يعمل على بنية محلية'), test: t('Mock or sandbox, no real delivery', 'وهمي أو تجريبي دون تسليم حقيقي'), live: t('Verified against the real provider', 'تم التحقق مع المزود الفعلي'), none: t('Nothing set up yet', 'لم يُعدّ شيء بعد') }[k]}</span></span>`).join('')}</div>
    <div id="og-integrations"><div class="grid g3">${D.integrations.map(intCard).join('')}</div></div>
    <section class="card mt-lg" id="og-mailcard"><div class="card-head"><div><h2 class="h3">${t('Email delivery failures', 'إخفاقات تسليم البريد')}</h2><div class="sub">${smtp && smtp.state !== 'live' ? t('SMTP is in test mode: retries are captured by Mailpit and never reach real inboxes.', 'SMTP في وضع الاختبار: تلتقط Mailpit الإعادات ولا تصل لصناديق حقيقية.') : t('Failures from the last 7 days.', 'إخفاقات آخر 7 أيام.')}</div></div>${stateHead('og-mail')}</div><div id="og-mail">${mailTable()}</div></section>`;
  },
  mount: mountOG((root) => root.addEventListener('change', (e) => { const i = e.target; if (i.dataset && i.dataset.intExt) { const it = D.integrations.find((x) => x.id === i.dataset.intExt); it.done[2] = i.checked; log('integration.manage', 'integration:' + it.id, [`Marked prerequisite ${i.checked ? 'verified' : 'unverified'} for ${intName(it)}`, `تحديد المتطلب كـ ${i.checked ? 'متحقق' : 'غير متحقق'} لـ ${intName(it)}`]); rerender(); } })),
});
ACT['int-config'] = ({ id }) => {
  const i = D.integrations.find((x) => x.id === id); const d = INT[id] || INT.webhooks;
  P.modal({ title: t('Configure ', 'إعداد ') + intName(i),
    body: `<div class="col" style="gap:14px">${d.fields.map((f, k) => fld(t(f[0], f[1]), `<input class="input" name="f${k}" type="${f[2]}" autocomplete="off" ${f[2] === 'url' ? 'placeholder="https://"' : ''}>`, { name: 'f' + k, req: true })).join('')}${secLine(t('Secrets are write-only: stored encrypted and never shown again. Changes are audited.', 'الأسرار للكتابة فقط: تُخزَّن مشفرة ولا تُعرض مجدداً. التغييرات مُدققة.'))}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Save credentials', 'حفظ البيانات')}</button>`,
    onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => {
      clearErr(el); let bad = false; d.fields.forEach((f, k) => { const v = el.querySelector(`[name=f${k}]`).value.trim(); if (!v || (f[2] === 'url' && !/^https?:\/\//.test(v))) { setErr(el, 'f' + k, f[2] === 'url' ? t('Enter a valid https:// URL.', 'أدخل رابط https:// صحيحاً.') : t('Required.', 'مطلوب.')); bad = true; } });
      if (bad) return; i.done[0] = true; i.done[1] = false; if (i.state === 'none') { i.state = 'test'; i.note = ['Credentials saved — run a test', 'تم حفظ البيانات — شغّل اختباراً']; }
      log('integration.manage', 'integration:' + id, [`Updated credentials for ${intName(i)}`, `تحديث بيانات ${intName(i)}`]); close(); P.toast(t('Credentials saved. Run a test to verify.', 'تم حفظ البيانات. شغّل اختباراً للتحقق.')); rerender();
    }) });
};
ACT['int-test'] = ({ id }) => { const i = D.integrations.find((x) => x.id === id); i.done[1] = true; log('integration.test', 'integration:' + id, [`Test passed for ${intName(i)}`, `نجح اختبار ${intName(i)}`]); P.toast(t('Test passed. Mode stays ', 'نجح الاختبار. يبقى الوضع ') + t(STATE_META[i.state][0], STATE_META[i.state][1]) + '.', { icon: 'check' }); rerender(); };
ACT['int-live'] = ({ id }) => { const i = D.integrations.find((x) => x.id === id); P.confirm({ title: t('Go live with ', 'تفعيل الإنتاج لـ ') + intName(i) + '?', text: t('Real messages and data will flow to the external provider.', 'ستتدفق رسائل وبيانات حقيقية إلى المزود الخارجي.'), confirm: t('Go live', 'فعّل'), onConfirm: () => { i.state = 'live'; i.note = ['Verified and live', 'تم التحقق وهو مُفعَّل']; log('integration.live', 'integration:' + id, [`${intName(i)} switched to live`, `تحويل ${intName(i)} إلى الإنتاج`]); P.toast(t(intName(i) + ' is live', intName(i) + ' مُفعَّل')); rerender(); } }); };
ACT['int-down'] = ({ id }) => { const i = D.integrations.find((x) => x.id === id); i.state = 'test'; i.note = ['Back in test mode', 'عاد لوضع الاختبار']; log('integration.test-mode', 'integration:' + id, [`${intName(i)} returned to test mode`, `إعادة ${intName(i)} لوضع الاختبار`]); P.toast(t('Switched to test mode', 'تم التحويل لوضع الاختبار')); rerender(); };
ACT['mail-retry'] = ({ id }) => { const m = G.mailFails.find((x) => x.id === id); m.tries++; const live = intState('smtp') === 'live'; m.status = live ? 'retrying' : 'captured'; P.toast(live ? t('Retry queued', 'تمت جدولة الإعادة') : t('Test mode: captured by Mailpit, not delivered to the recipient.', 'وضع الاختبار: التقطتها Mailpit ولم تُسلَّم للمستلم.'), { icon: 'send' }); rerender(); };
ACT['mail-copy'] = ({ id }) => COPY('https://app.plan.example/invite/' + P.uid('tok'), t('Fresh invitation link copied', 'تم نسخ رابط دعوة جديد'));
ACT['mail-dismiss'] = ({ id }) => { G.mailFails = G.mailFails.filter((x) => x.id !== id); P.toast(t('Dismissed', 'تم الإخفاء')); rerender(); };

/* =========================================================
   ADMIN · AUDIT LOG (append-only)
   ========================================================= */
G.exports = G.exports || [{ id: 'ex-1', at: '2026-12-09T12:00:00Z', scope: ['Last 30 days · all outcomes', 'آخر 30 يوماً · كل النتائج'], status: 'expired', by: 'u9' }];
const OUT = { success: ['Success', 'نجاح', 'green'], denied: ['Denied', 'مرفوض', 'red'], failed: ['Failed', 'فشل', 'amber'] };
const outBadge = (o) => U.badge(t(OUT[o][0], OUT[o][1]), OUT[o][2], true);
function auditRows(q) {
  return D.audit.filter((a) => (!q.actor || a.actor === q.actor) && (!q.op || a.op === q.op) && (!q.outcome || a.outcome === q.outcome) && (!q.from || a.at.slice(0, 10) >= q.from) && (!q.to || a.at.slice(0, 10) <= q.to) && (!q.q || (a.corr + a.resource + a.op + a.summary[0]).toLowerCase().includes(q.q.toLowerCase()))).sort((a, b) => b.at.localeCompare(a.at));
}
function exportCard() {
  const ok = has('audit.read') && has('report.export'); const list = G.exports;
  return `<section class="card" id="og-expcard"><div class="card-head"><div><h2 class="h3">${t('Audit exports', 'تصدير التدقيق')}</h2><div class="sub">${t('Restricted to audit.read + report.export. Runs as an async job; the file link expires 15 minutes after it is ready and permissions are re-checked on download.', 'مقيّد بـ audit.read + report.export. يعمل كمهمة غير متزامنة؛ ينتهي الرابط بعد 15 دقيقة من جاهزيته ويُعاد فحص الصلاحيات عند التنزيل.')}</div></div>
    ${gate(ok, btn(t('Export current view', 'تصدير العرض الحالي'), { v: 'dark', icon: 'download', act: 'aud-export' }), t('Requires audit.read and report.export', 'يتطلب audit.read وreport.export'))}</div>
    ${list.length ? `<div class="list">${list.map((x) => `<div class="list-item"><span class="og-ico">${ic('file', 16)}</span><div style="flex:1;min-width:0"><b>${t('Audit export', 'تصدير التدقيق')} · ${esc(t(x.scope[0], x.scope[1]))}</b><div class="muted og-sm">${t('Requested by', 'طلبه')} ${esc(nm(x.by))} · ${dTime(x.at, orgOf().tz)}</div>${x.status === 'preparing' ? `<div class="og-prep"><div class="progress brand"><span style="width:60%"></span></div></div>` : ''}</div>
      ${x.status === 'preparing' ? `${U.badge(t('Preparing…', 'قيد التحضير…'), 'blue', true)}` : x.status === 'ready' ? `<div class="og-sm" style="text-align:end">${U.badge(t('Ready', 'جاهز'), 'green', true)}<div class="muted">${t('Link expires in 15 min', 'ينتهي الرابط خلال 15 دقيقة')} (${fmt.time(new Date(P.now().getTime() + 15 * 60000), orgOf().tz)})</div></div>${btn(t('Download', 'تنزيل'), { size: 'sm', v: 'dark', icon: 'download', act: 'aud-download', id: x.id })}` : `${U.badge(t('Expired', 'منتهي'), 'gray')}${btn(t('Request again', 'اطلب مجدداً'), { size: 'sm', act: 'aud-export' })}`}</div>`).join('')}</div>` : ''}</section>`;
}
P.page('/admin/audit', {
  title: ['Audit log', 'سجل التدقيق'], nav: 'admin', subnav: 'admin', roles: ['owner'],
  render(params, q) {
    const rows = auditRows(q); const ops = [...new Set(D.audit.map((a) => a.op))].sort(); const tz = orgOf().tz;
    return `${U.pageHead(t('Audit log', 'سجل التدقيق'), t('Append-only record of who did what. Entries cannot be edited or deleted.', 'سجل للإضافة فقط لمن فعل ماذا. لا يمكن تعديل المدخلات أو حذفها.'), stateHead('og-audit'))}
    <div class="banner info mb">${ic('lock', 16)}<div>${t('Immutable. Retention ' + S.ret.audit.replace('y', ' years') + '. Times are shown in ' + tz + '.', 'غير قابل للتعديل. مدة الاحتفاظ ' + S.ret.audit.replace('y', ' سنوات') + '. تُعرض الأوقات بتوقيت ' + tz + '.')}</div></div>
    <section class="card"><div class="og-filters">
      <label class="search og-search"><span>${ic('search', 16)}</span><input data-live-search="q" value="${esc(q.q || '')}" placeholder="${t('Search resource, operation, correlation ID', 'ابحث بالمورد أو العملية أو معرّف الارتباط')}" aria-label="${t('Search audit log', 'بحث في سجل التدقيق')}"></label>
      ${sel('actor', [['all', 'All actors', 'كل المنفذين'], ...userOpts()], q.actor || 'all', 'data-filter="actor" aria-label="Actor"')}
      ${sel('op', [['all', 'All operations', 'كل العمليات'], ...ops.map((o) => [o, o, o])], q.op || 'all', 'data-filter="op" aria-label="Operation"')}
      ${segF('outcome', [['all', t('All', 'الكل')], ['success', t('Success', 'نجاح')], ['denied', t('Denied', 'مرفوض')], ['failed', t('Failed', 'فشل')]], q.outcome || 'all')}
      <div class="x-daterange" data-filter="range" data-from="${esc(q.from || '')}" data-to="${esc(q.to || '')}" aria-label="${t('Date range', 'النطاق الزمني')}"></div>
      ${q.actor || q.op || q.outcome || q.from || q.q ? `<a class="btn btn-sm btn-ghost" href="#/admin/audit">${t('Clear', 'مسح')}</a>` : ''}</div>
      <div class="muted og-sm" style="margin:10px 0" aria-live="polite">${fmt.num(rows.length)} ${t('of', 'من')} ${fmt.num(D.audit.length)} ${t('entries', 'مدخلة')}</div>
      <div id="og-audit">${rows.length ? `<div class="table-wrap"><table class="table og-table"><thead><tr><th>${t('Time', 'الوقت')}</th><th>${t('Actor', 'المنفذ')}</th><th>${t('Operation', 'العملية')}</th><th>${t('Resource', 'المورد')}</th><th>${t('Outcome', 'النتيجة')}</th><th>${t('Correlation', 'الارتباط')}</th></tr></thead><tbody>${rows.map((a) => `<tr class="og-click" data-og="aud-open" data-id="${a.id}"><td class="num"><button class="og-linkbtn" data-og="aud-open" data-id="${a.id}">${dTime(a.at, tz)}</button></td><td><div class="row gap-sm">${U.avatar(a.actor, 'sm')}${esc(nm(a.actor))}</div></td><td><span class="mono og-op">${esc(a.op)}</span></td><td class="mono og-sm og-wrap">${esc(a.resource)}</td><td>${outBadge(a.outcome)}</td><td class="mono muted og-sm">${esc(a.corr)}</td></tr>`).join('')}</tbody></table></div>` : U.empty(t('No entries match', 'لا توجد مدخلات مطابقة'), t('Widen the date range or clear filters.', 'وسّع النطاق الزمني أو امسح التصفية.'), '<a class="btn btn-sm" href="#/admin/audit">' + t('Clear filters', 'مسح التصفية') + '</a>', 'search')}</div></section>
    <div class="mt">${exportCard()}</div>`;
  },
  mount: mountOG(),
});
ACT['aud-open'] = ({ id }) => {
  const a = D.audit.find((x) => x.id === id); if (!a) return; const tz = orgOf().tz; const u = D.user(a.actor);
  const keys = [...new Set([...Object.keys(a.before || {}), ...Object.keys(a.after || {})])];
  const dl = (k, v) => `<div class="og-dl"><dt>${k}</dt><dd>${v}</dd></div>`;
  P.drawer({
    title: t('Audit entry', 'مدخلة تدقيق'), body: `<div class="row wrap" style="margin-bottom:10px">${outBadge(a.outcome)}<span class="mono og-op">${esc(a.op)}</span></div><p style="margin:0 0 14px;font-size:15px">${esc(t(a.summary[0], a.summary[1]))}</p>
    <dl class="og-dls">${dl(t('Actor', 'المنفذ'), `<span class="row gap-sm">${U.avatar(a.actor, 'sm')}${esc(nm(a.actor))}${u ? ` · <span class="muted">${esc(u.email)}</span>` : ''}</span>`)}
      ${dl(t('Organization', 'المؤسسة'), esc(t(D.org(a.org).name[0], D.org(a.org).name[1])) + ` <span class="mono muted">(${a.org})</span>`)}${dl(t('Operation', 'العملية'), `<span class="mono">${esc(a.op)}</span>`)}${dl(t('Resource', 'المورد'), `<span class="mono">${esc(a.resource)}</span>`)}
      ${dl(t('Revision', 'المراجعة'), a.rev != null ? '#' + a.rev : '—')}${dl(t('Time', 'الوقت'), `${dTime(a.at, tz)} <span class="muted">(${tz})</span><br><span class="muted og-sm mono">${a.at}</span>`)}
      ${dl(t('Correlation ID', 'معرّف الارتباط'), `<span class="mono">${esc(a.corr)}</span> <button class="btn btn-sm btn-ghost" data-copy="${esc(a.corr)}">${ic('copy', 13)}${t('Copy', 'نسخ')}</button>`)}</dl>
    ${a.outcome === 'denied' ? `<div class="mt">${banner('danger', 'shield', `<b>${t('Why it was denied', 'سبب الرفض')}</b><div class="og-sm">${esc(a.reason ? t(a.reason[0], a.reason[1]) : t('Missing permission or tenant boundary. No data was returned.', 'صلاحية ناقصة أو حد مؤسسة. لم تُرجع أي بيانات.'))}</div>`)}</div>` : ''}
    <h3 class="h3" style="margin:18px 0 8px">${t('Before / after', 'قبل / بعد')}</h3>
    ${keys.length ? `<div class="table-wrap"><table class="table og-diff"><thead><tr><th>${t('Field', 'الحقل')}</th><th>${t('Before', 'قبل')}</th><th>${t('After', 'بعد')}</th></tr></thead><tbody>${keys.map((k) => `<tr><td class="mono og-sm">${esc(k)}</td><td class="mono og-del">${esc(a.before && a.before[k] != null ? a.before[k] : '—')}</td><td class="mono og-add">${esc(a.after && a.after[k] != null ? a.after[k] : '—')}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${t('No state change recorded (read, denied or authentication event).', 'لم يُسجَّل تغيير حالة (قراءة أو رفض أو حدث مصادقة).')}</p>`}
    <div class="divider"></div>${secLine(t('Values shown are summaries; secrets and personal content are redacted.', 'القيم المعروضة ملخصات؛ تُحجب الأسرار والمحتوى الشخصي.'))}`,
    foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button><a class="btn btn-dark" data-close href="#/admin/audit?q=${encodeURIComponent(a.corr)}">${ic('filter', 15)}${t('Filter by correlation', 'تصفية بالارتباط')}</a>`,
    onMount: (el) => el.addEventListener('click', (e) => { const c = e.target.closest('[data-copy]'); if (c) COPY(c.dataset.copy, t('Correlation ID copied', 'تم نسخ معرّف الارتباط')); }),
  });
};
ACT['aud-export'] = () => {
  const q = P.query(); const sc = [`${q.from || 'start'} → ${q.to || 'now'} · ${q.outcome || 'all outcomes'}`, `${q.from || 'البداية'} ← ${q.to || 'الآن'} · ${q.outcome || 'كل النتائج'}`];
  const x = { id: P.uid('ex'), at: P.now().toISOString(), scope: sc, status: 'preparing', by: me().id }; G.exports.unshift(x);
  log('audit.export.request', 'export:' + x.id, ['Requested audit export', 'طلب تصدير سجل التدقيق']); P.toast(t('Export job started', 'بدأت مهمة التصدير'), { icon: 'download' }); rerender();
  setTimeout(() => { x.status = 'ready'; if (location.hash.includes('/admin/audit')) { const c = P.$('#og-expcard'); if (c) { c.outerHTML = exportCard(); } } P.toast(t('Export ready. Link expires in 15 minutes.', 'التصدير جاهز. ينتهي الرابط خلال 15 دقيقة.'), { icon: 'check', tone: 'green' }); }, 2400);
};
ACT['aud-download'] = ({ id }) => { if (!(has('audit.read') && has('report.export'))) return P.toast(t('Denied: permission re-checked at download', 'مرفوض: أُعيد فحص الصلاحية عند التنزيل'), { tone: 'red', icon: 'lock' }); P.toast(t('Authorization re-checked — download started', 'أُعيد فحص التفويض — بدأ التنزيل'), { icon: 'download' }); };

/* =========================================================
   REPORTS (report-builder-lite)
   ========================================================= */
G.completedAt = G.completedAt || { t101: '2026-11-11' };
G.decidedAt = G.decidedAt || { ap4: '2026-12-07T10:00:00Z', ap5: '2026-12-07T14:00:00Z' };
G.refreshed = G.refreshed || '2026-12-10T09:30:00Z';
G.mkt = { instagram: [92752, 4508], facebook: [37400, 1818], linkedin: [19448, 945] };
G.mktMissing = { x: ['Re-authorization required since Dec 1; analytics unavailable', 'مطلوب إعادة التفويض منذ 1 ديسمبر؛ التحليلات غير متاحة'], tiktok: ['Test mode: analytics scope not granted', 'وضع اختبار: لم تُمنح صلاحية التحليلات'] };
G.rexports = G.rexports || [
  { id: 'rx1', report: 'delivery', fmt: 'CSV', by: 'u1', at: '2026-12-09T15:00:00Z', status: 'ready' },
  { id: 'rx2', report: 'budget', fmt: 'XLSX', by: 'u11', at: '2026-12-08T11:00:00Z', status: 'ready' },
];
G.sched = G.sched || [
  { id: 'sc1', name: 'Weekly delivery digest', tab: 'delivery', cadence: 'weekly', time: '09:00', fmt: 'XLSX', rec: ['u4', 'u1', 'u11'], on: true },
  { id: 'sc2', name: 'Monthly budget by currency', tab: 'budget', cadence: 'monthly', time: '08:00', fmt: 'CSV', rec: ['u4', 'u10'], on: true },
];
const RTABS = [['delivery', t('Delivery', 'التسليم'), 'Delivery', 'التسليم'], ['approvals', 'Approvals'], ['budget', 'Budget'], ['workload', 'Workload'], ['marketing', 'Marketing']];
const tabName = (k) => ({ delivery: t('Delivery', 'التسليم'), approvals: t('Approvals', 'الموافقات'), budget: t('Budget', 'الميزانية'), workload: t('Workload', 'عبء العمل'), marketing: t('Marketing', 'التسويق') }[k]);
const TODAY = () => P.now().toISOString().slice(0, 10);
const rQ = (q) => ({ ...q, from: q.from || '2026-11-01', to: q.to || '2026-12-31', tab: q.tab || 'delivery' });
function scopeProjects(q) { return D.projects.filter((p) => (!q.ws || (G.wsDepts[q.ws] || []).includes(p.dept)) && (!q.dept || p.dept === q.dept) && (!q.project || p.id === q.project)); }
const kpiF = (label, value, formula, den, tone = '') => `<div class="card kpi og-kpi"><div class="label">${label}</div><div class="value" ${tone ? `style="color:var(--${tone})"` : ''}>${value}</div><div class="og-den">${den}</div><div class="og-formula mono">${formula}</div></div>`;
const hbar = (segs, max, labels) => { let x = 0; const rects = segs.map(([v, c], i) => { const w = max ? (v / max) * 100 : 0; const r = w > 0 ? `<rect x="${x}" y="1" width="${w}" height="8" rx="1" style="fill:var(--${c})"><title>${esc(labels[i])}: ${v}</title></rect>` : ''; x += w; return r; }).join(''); return `<svg class="og-bar flip" viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label="${esc(labels.map((l, i) => l + ' ' + segs[i][0]).join(', '))}"><rect x="0" y="1" width="100" height="8" rx="1" style="fill:var(--surface-3)"/>${rects}</svg>`; };
const legend = (items) => `<div class="og-legend2">${items.map(([c, l]) => `<span><i style="background:var(--${c})"></i>${l}</span>`).join('')}</div>`;
const pTitle = (p) => t(p.name[0], p.name[1]);
const emptyRep = () => U.empty(t('No data for these filters', 'لا توجد بيانات لهذه التصفية'), t('Widen the date range or clear a filter.', 'وسّع النطاق الزمني أو امسح عامل تصفية.'), `<a class="btn btn-sm" href="#/reports">${t('Reset filters', 'إعادة ضبط')}</a>`, 'chart');

function deliveryTab(q) {
  const ps = scopeProjects(q); const ids = ps.map((p) => p.id); const today = TODAY();
  const all = D.tasks.filter((x) => ids.includes(x.project)); const noDue = all.filter((x) => !x.due).length;
  const dueIn = all.filter((x) => x.due && x.due >= q.from && x.due <= q.to && x.status !== 'Cancelled');
  const done = dueIn.filter((x) => x.status === 'Completed'); const over = dueIn.filter((x) => x.status !== 'Completed' && x.due < today);
  const onTime = done.filter((x) => G.completedAt[x.id] && G.completedAt[x.id] <= x.due);
  const ms = D.milestones.filter((m) => ids.includes(m.project) && m.due >= q.from && m.due <= q.to && (m.done || m.due < today)); const msOn = ms.filter((m) => m.done && m.done <= m.due);
  if (!dueIn.length && !ms.length) return emptyRep();
  const rate = (a, b) => (b ? fmt.pct(a / b) : '—');
  const rows = ps.map((p) => { const ts = dueIn.filter((x) => x.project === p.id); return { p, d: ts.filter((x) => x.status === 'Completed').length, o: ts.filter((x) => x.status !== 'Completed' && x.due < today).length, n: ts.length }; }).filter((r) => r.n);
  const max = Math.max(...rows.map((r) => r.n), 1);
  return `<div class="grid g4">
    ${kpiF(t('On-time delivery', 'التسليم في الموعد'), rate(onTime.length, done.length), t('on-time completed ÷ completed', 'المكتمل في موعده ÷ المكتمل'), `${fmt.num(onTime.length)} / ${fmt.num(done.length)} ${t('completed', 'مكتملة')}${done.length < 5 ? ` · <span class="og-warn">${t('low sample', 'عينة صغيرة')}</span>` : ''}`)}
    ${kpiF(t('Completed', 'المكتملة'), rate(done.length, dueIn.length), t('completed ÷ tasks due in range', 'المكتمل ÷ المهام المستحقة في النطاق'), `${fmt.num(done.length)} / ${fmt.num(dueIn.length)} ${t('due in range', 'مستحقة')}`, 'green')}
    ${kpiF(t('Overdue', 'المتأخرة'), rate(over.length, dueIn.length), t('open and due before ' + today + ' ÷ tasks due in range', 'مفتوحة ومستحقة قبل ' + today + ' ÷ المهام المستحقة'), `${fmt.num(over.length)} / ${fmt.num(dueIn.length)}`, over.length ? 'red' : '')}
    ${kpiF(t('On-time milestones', 'المعالم في الموعد'), rate(msOn.length, ms.length), t('milestones done on/before due ÷ milestones done or past due', 'المعالم المنجزة في موعدها ÷ المنجزة أو المتجاوزة'), `${fmt.num(msOn.length)} / ${fmt.num(ms.length)}`)}</div>
  <div class="grid g-main mt">
    <section class="card"><div class="card-head"><div><h3 class="h3">${t('Tasks due by project', 'المهام المستحقة حسب المشروع')}</h3><div class="sub">${t('Bar length = tasks due in range', 'طول الشريط = المهام المستحقة في النطاق')}</div></div></div>
      ${legend([['green', t('Completed', 'مكتملة')], ['red', t('Overdue', 'متأخرة')], ['brand', t('Open, not yet due', 'مفتوحة لم يحن موعدها')]])}
      <div class="og-chart">${rows.map((r) => `<div class="og-crow"><a class="og-clabel" href="#/projects/${r.p.id}/overview">${esc(pTitle(r.p))}</a>${hbar([[r.d, 'green'], [r.o, 'red'], [r.n - r.d - r.o, 'brand']], max, [t('Completed', 'مكتملة'), t('Overdue', 'متأخرة'), t('Open', 'مفتوحة')])}<span class="num muted og-sm">${r.n}</span></div>`).join('')}</div>
      <div class="muted og-sm" style="margin-top:10px">${noDue ? t(`${noDue} task(s) without a due date are excluded from every rate.`, `${noDue} مهمة بلا موعد مستبعدة من كل النسب.`) : ''}</div></section>
    <section class="card"><div class="card-head"><div><h3 class="h3">${t('Overdue tasks', 'المهام المتأخرة')}</h3><div class="sub">${t('Drill down to the task', 'انتقل إلى المهمة')}</div></div></div>
      ${over.length ? `<div class="list">${over.map((x) => `<a class="list-item og-drill" href="#/tasks/${x.id}"><div style="flex:1;min-width:0"><b>${esc(x.key)}</b> ${esc(t(x.title[0], x.title[1]))}<div class="muted og-sm">${t('Due', 'الاستحقاق')} ${dShort(x.due)} · ${t(Math.round((new Date(today) - new Date(x.due)) / 86400000) + 'd late', 'تأخر ' + fmt.num(Math.round((new Date(today) - new Date(x.due)) / 86400000)) + ' يوم')}</div></div>${U.status(x.status)}${ic('chevRight', 14, 'class="flip"')}</a>`).join('')}</div>` : `<p class="muted">${t('Nothing overdue in this scope.', 'لا شيء متأخر في هذا النطاق.')}</p>`}</section></div>`;
}
function approvalsTab(q) {
  const filtered = q.ws || q.dept || q.project; const proj = (a) => (a.resource[0] === 'task' ? (D.task(a.resource[1]) || {}).project : null); const ids = scopeProjects(q).map((p) => p.id);
  const list = D.approvals.filter((a) => a.created.slice(0, 10) >= q.from && a.created.slice(0, 10) <= q.to && (!filtered || ids.includes(proj(a))));
  const hidden = filtered ? D.approvals.filter((a) => !ids.includes(proj(a))).length : 0;
  const decided = list.filter((a) => G.decidedAt[a.id]); const pending = list.filter((a) => a.status === 'Pending');
  if (!list.length) return emptyRep();
  const hrs = (a, end) => (new Date(end) - new Date(a.created)) / 3600000; const ta = decided.map((a) => hrs(a, G.decidedAt[a.id]));
  const ages = pending.map((a) => ({ a, h: hrs(a, P.now()) })).sort((x, y) => y.h - x.h); const avgT = ta.length ? ta.reduce((s, v) => s + v, 0) / ta.length : null;
  const sorted = ages.map((x) => x.h).sort((x, y) => x - y); const med = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null; const overdue = pending.filter((a) => new Date(a.due) < P.now());
  const SLA = 48; const max = Math.max(...ages.map((x) => x.h), SLA) * 1.05; const H = (v) => (v == null ? '—' : t(v.toFixed(1) + ' h', fmt.num(+v.toFixed(1)) + ' س'));
  return `${hidden ? `<div class="banner info mb">${ic('info', 16)}<div>${t(`${hidden} approval(s) not tied to a project in this scope are hidden by the current filters.`, `${hidden} موافقة غير مرتبطة بمشروع في هذا النطاق مخفية بالتصفية الحالية.`)}</div></div>` : ''}
  <div class="grid g4">
    ${kpiF(t('Avg turnaround', 'متوسط زمن الإنجاز'), H(avgT), t('Σ(decided − requested) ÷ decided requests', 'مجموع (القرار − الطلب) ÷ الطلبات المحسومة'), `${fmt.num(decided.length)} ${t('decided requests', 'طلبات محسومة')}${decided.length < 5 ? ` · <span class="og-warn">${t('low sample', 'عينة صغيرة')}</span>` : ''}`)}
    ${kpiF(t('Median pending age', 'وسيط عمر المعلق'), H(med), t('median(now − requested) of pending', 'وسيط (الآن − الطلب) للمعلق'), `${fmt.num(pending.length)} ${t('pending', 'معلقة')}`)}
    ${kpiF(t('Oldest pending', 'أقدم معلق'), H(ages[0] && ages[0].h), t('max(now − requested) of pending', 'أقصى (الآن − الطلب) للمعلق'), ages[0] ? esc(t(ages[0].a.title[0], ages[0].a.title[1])) : '—', ages[0] && ages[0].h > SLA ? 'red' : '')}
    ${kpiF(t('Past due date', 'تجاوزت الموعد'), `${fmt.num(overdue.length)}`, t('pending with due < now', 'معلقة وموعدها < الآن'), `${fmt.num(overdue.length)} / ${fmt.num(pending.length)} ${t('pending', 'معلقة')}`, overdue.length ? 'amber' : '')}</div>
  <section class="card mt"><div class="card-head"><div><h3 class="h3">${t('Pending age vs 48 h target', 'عمر المعلق مقابل هدف 48 ساعة')}</h3><div class="sub">${t('Dashed line = 48 h service target', 'الخط المتقطع = هدف الخدمة 48 ساعة')}</div></div></div>
    <div class="og-chart">${ages.map((x) => `<div class="og-crow"><a class="og-clabel" href="#/approvals/requests/${x.a.id}">${esc(t(x.a.title[0], x.a.title[1]))}</a><div class="og-sla">${hbar([[x.h, x.h > SLA ? 'red' : 'brand']], max, [t('Age (h)', 'العمر (س)')])}<i class="og-slaline" style="inset-inline-start:${(SLA / max) * 100}%"></i></div><span class="num muted og-sm">${H(x.h)}</span></div>`).join('') || `<p class="muted">${t('No pending approvals.', 'لا توجد موافقات معلقة.')}</p>`}</div></section>`;
}
function budgetTab(q) {
  const ps = scopeProjects(q).filter((p) => p.start <= q.to && p.target >= q.from); const cps = D.campaigns.filter((c) => (!q.brand || c.brand === q.brand) && c.start <= q.to && c.end >= q.from);
  const cur = [...new Set([...ps.map((p) => p.currency), ...cps.map((c) => c.currency)])]; if (!cur.length) return emptyRep();
  return `${banner('info', 'dollar', t('Currencies are never summed or converted. Each currency is reported on its own.', 'لا تُجمع العملات ولا تُحوَّل. تُعرض كل عملة على حدة.'))}
  <div class="grid ${cur.length > 1 ? 'g2' : ''} mt">${cur.map((c) => {
    const pp = ps.filter((p) => p.currency === c); const cc = cps.filter((x) => x.currency === c); const budgeted = pp.filter((p) => p.budget > 0); const B = budgeted.reduce((s, p) => s + p.budget, 0), Sp = budgeted.reduce((s, p) => s + p.spent, 0); const cb = cc.reduce((s, x) => s + x.budget, 0);
    return `<section class="card"><div class="card-head"><div><h3 class="h3">${c}</h3><div class="sub">${pp.length} ${t('projects', 'مشاريع')} · ${cc.length} ${t('campaigns', 'حملات')}</div></div></div>
      ${pp.length ? `<div class="grid g3 og-mini"><div><div class="muted og-sm">${t('Project budget', 'ميزانية المشاريع')}</div><b class="num">${money(B, c)}</b></div><div><div class="muted og-sm">${t('Spent', 'المصروف')}</div><b class="num">${money(Sp, c)}</b></div><div><div class="muted og-sm">${t('Burn', 'الاستهلاك')}</div><b class="num" style="color:var(--${B && Sp / B > 0.9 ? 'red' : 'ink'})">${B ? fmt.pct(Sp / B) : '—'}</b></div></div>
      <div class="og-formula mono" style="margin:10px 0">${t('burn = Σ spent ÷ Σ budget (projects with a budget only)', 'الاستهلاك = Σ المصروف ÷ Σ الميزانية (المشاريع ذات الميزانية فقط)')}</div>
      <div class="og-chart">${pp.map((p) => `<div class="og-crow"><a class="og-clabel" href="#/projects/${p.id}/overview">${esc(pTitle(p))}</a>${p.budget ? hbar([[Math.min(p.spent, p.budget), p.spent / p.budget > 0.9 ? 'red' : 'brand']], p.budget, [t('Spent', 'المصروف')]) : `<span class="muted og-sm">${t('No budget set (excluded)', 'بلا ميزانية (مستبعد)')}</span>`}<span class="num muted og-sm">${p.budget ? fmt.pct(p.spent / p.budget) : '—'}</span></div>`).join('')}</div>` : ''}
      ${cc.length ? `<div class="divider"></div><div class="eyebrow">${t('Campaign budgets (planned)', 'ميزانيات الحملات (مخطط)')}</div>${cc.map((x) => `<div class="between" style="margin-top:6px"><span>${esc(t(x.name[0], x.name[1]))}</span><b class="num">${money(x.budget, c)}</b></div>`).join('')}<div class="og-missing">${ic('alert', 13)} ${t('Missing data: campaign spend is not tracked yet. Only planned budget is shown.', 'بيانات ناقصة: لا يُتتبع إنفاق الحملات بعد. تُعرض الميزانية المخططة فقط.')}</div>` : ''}</section>`;
  }).join('')}</div>`;
}
function workloadTab(q) {
  const dpts = q.dept ? [q.dept] : q.ws ? G.wsDepts[q.ws] || [] : null; const rows = D.workload.filter((w) => !dpts || dpts.includes((D.user(w.user) || {}).dept)); if (!rows.length) return emptyRep();
  const cls = (u) => (u == null ? 'na' : u > 1 ? 'over' : u >= 0.8 ? 'ok' : u >= 0.5 ? 'mid' : 'low');
  return `<section class="card"><div class="card-head"><div><h3 class="h3">${t('Utilization by week', 'الاستخدام حسب الأسبوع')}</h3><div class="sub">${t('Select a cell to see the work behind it', 'اختر خلية لرؤية العمل خلفها')}</div></div></div>
    <div class="og-formula mono" style="margin-bottom:12px">${t('utilization = assigned minutes ÷ available minutes; available = capacity − leave − holidays (0 available → n/a)', 'الاستخدام = الدقائق المسندة ÷ الدقائق المتاحة؛ المتاح = السعة − الإجازات − العطلات (0 متاح → غير متاح)')}</div>
    <div class="table-wrap"><table class="table og-heat"><thead><tr><th>${t('Member', 'العضو')}</th>${D.weeks.map((w) => `<th>${t(w[0], w[1])}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><td><div class="row gap-sm">${U.avatar(r.user, 'sm')}${esc(nm(r.user))}</div></td>${r.weeks.map(([av, as], i) => { const u = av ? as / av : null; return `<td><button class="og-cell ${cls(u)}" data-og="wl-open" data-id="${r.user}" data-w="${i}" aria-label="${esc(nm(r.user))} ${t(D.weeks[i][0], D.weeks[i][1])}: ${u == null ? 'n/a' : Math.round(u * 100) + '%'}"><b>${u == null ? 'n/a' : fmt.pct(u)}</b><span>${fmt.num(Math.round(as / 60))}/${fmt.num(Math.round(av / 60))} ${t('h', 'س')}</span></button></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
    ${legend([['red', t('over 100%', 'فوق 100%')], ['green', t('80–100%', '80–100%')], ['blue', t('50–80%', '50–80%')], ['gray', t('under 50% or n/a', 'أقل من 50% أو غير متاح')]])}</section>`;
}
ACT['wl-open'] = ({ id, w }) => {
  const r = D.workload.find((x) => x.user === id); const [av, as] = r.weeks[+w]; const ts = D.tasks.filter((x) => x.assignees.includes(id) && x.status !== 'Completed' && x.status !== 'Cancelled');
  P.modal({ title: nm(id) + ' · ' + t(D.weeks[+w][0], D.weeks[+w][1]), body: `<p class="muted" style="margin:0 0 10px">${t('Assigned', 'المسند')} ${fmt.mins(as)} ${t('of', 'من')} ${fmt.mins(av)} ${t('available', 'متاح')}${av ? '' : ' · ' + t('leave or holiday week', 'أسبوع إجازة أو عطلة')}</p>${ts.length ? `<div class="list">${ts.map((x) => `<a class="list-item og-drill" href="#/tasks/${x.id}" data-close><div style="flex:1"><b>${esc(x.key)}</b> ${esc(t(x.title[0], x.title[1]))}<div class="muted og-sm">${t('Estimate', 'التقدير')} ${fmt.mins(x.estimate)}</div></div>${U.status(x.status)}</a>`).join('')}</div>` : `<p class="muted">${t('No open tasks.', 'لا مهام مفتوحة.')}</p>`}`, foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>` });
};
function marketingTab(q) {
  const accts = D.socialAccounts.filter((a) => !q.brand || a.brand === q.brand); const prov = D.providers; const have = prov.filter((p) => G.mkt[p.id] && accts.some((a) => a.provider === p.id));
  const miss = prov.filter((p) => !have.includes(p)); const reach = have.reduce((s, p) => s + G.mkt[p.id][0], 0), eng = have.reduce((s, p) => s + G.mkt[p.id][1], 0);
  const why = (p) => { const a = accts.find((x) => x.provider === p.id); if (!a) return t(q.brand ? 'No account for this brand' : 'No account connected', q.brand ? 'لا حساب لهذه العلامة' : 'لا يوجد حساب مربوط'); const m = G.mktMissing[p.id]; return m ? t(m[0], m[1]) : t('No data received yet', 'لم تصل بيانات بعد'); };
  const series = D.socialMetrics.reach; const mx = Math.max(...series); const pts = series.map((v, i) => `${(i / (series.length - 1)) * 300},${96 - (v / mx) * 88}`).join(' ');
  return `${miss.length ? banner('warn', 'alert', `<b>${t('Totals are partial', 'الإجماليات جزئية')}</b><div class="og-sm">${t(`${miss.length} provider(s) have missing data and are excluded from totals: `, `${miss.length} مزود ببيانات ناقصة ومستبعد من الإجماليات: `)}${miss.map((p) => esc(p.name)).join(', ')}</div>`) : ''}
  <div class="grid g3 mt">${kpiF(t('Reach (7 days)', 'الوصول (7 أيام)'), fmt.num(reach), t('Σ provider-reported reach', 'مجموع الوصول المُبلَّغ من المزودين'), `${have.length} / ${prov.length} ${t('providers reporting', 'مزودين يبلّغون')}`)}${kpiF(t('Engagement', 'التفاعل'), fmt.num(eng), t('Σ reactions + comments + shares', 'مجموع التفاعلات والتعليقات والمشاركات'), `${fmt.pct(reach ? eng / reach : 0)} ${t('of reach', 'من الوصول')}`)}${kpiF(t('Accounts', 'الحسابات'), fmt.num(accts.length), t('connected + test-mode accounts', 'حسابات مربوطة وتجريبية'), `${accts.filter((a) => a.status === 'reauth').length} ${t('need re-authorization', 'تحتاج إعادة تفويض')}`)}</div>
  <div class="grid g-main mt"><section class="card"><div class="card-head"><div><h3 class="h3">${t('By provider', 'حسب المزود')}</h3></div></div><div class="table-wrap"><table class="table og-table"><thead><tr><th>${t('Provider', 'المزود')}</th><th>${t('Reach', 'الوصول')}</th><th>${t('Engagement', 'التفاعل')}</th><th>${t('Data', 'البيانات')}</th></tr></thead><tbody>
    ${prov.map((p) => { const ok = have.includes(p); return `<tr><td><div class="row gap-sm"><span class="og-pdot" style="background:${p.color}"></span>${esc(p.name)}</div></td><td class="num">${ok ? fmt.num(G.mkt[p.id][0]) : '—'}</td><td class="num">${ok ? fmt.num(G.mkt[p.id][1]) : '—'}</td><td>${ok ? U.badge(t('Complete', 'مكتمل'), 'green', true) : `<div>${U.badge(t('Missing', 'ناقص'), 'amber', true)}<div class="muted og-sm" style="margin-top:3px">${esc(why(p))}</div></div>`}</td></tr>`; }).join('')}</tbody></table></div></section>
  <section class="card"><div class="card-head"><div><h3 class="h3">${t('Daily reach', 'الوصول اليومي')}</h3><div class="sub">${t('Last 7 days, reporting providers', 'آخر 7 أيام، المزودون المبلّغون')}</div></div></div>
    ${q.brand ? `<p class="muted">${t('Daily series is only available at organization level.', 'السلسلة اليومية متاحة على مستوى المؤسسة فقط.')}</p>` : `<svg class="og-lchart flip" viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label="${t('Reach by day: ', 'الوصول يومياً: ')}${series.join(', ')}"><line x1="0" y1="96" x2="300" y2="96" style="stroke:var(--line)"/><line x1="0" y1="52" x2="300" y2="52" style="stroke:var(--line)" stroke-dasharray="3 4"/><polygon points="0,96 ${pts} 300,96" style="fill:var(--brand);opacity:.12"/><polyline points="${pts}" fill="none" style="stroke:var(--brand)" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg><div class="row between muted og-sm"><span>${t('Dec 4', '4 ديس')}</span><span>${t('Dec 10', '10 ديس')}</span></div>`}</section></div>`;
}
const RECIP = (uid) => { const u = D.user(uid); if (!u || u.status !== 'active') return ['skip', t('suspended: skipped', 'موقوف: يُتخطى')]; const r = G.roles.find((x) => x.id === u.role); if (!r || !(r.perms.includes('*') || r.perms.includes('report.read'))) return ['skip', t('no report access: skipped', 'بلا صلاحية تقارير: يُتخطى')]; return ['ok', t('will receive', 'سيستلم')]; };
function schedCard(q) {
  const can = has('report.export');
  return `<section class="card"><div class="card-head"><div><h3 class="h3">${t('Scheduled reports', 'التقارير المجدولة')}</h3><div class="sub">${t('Recipients are re-evaluated at send time: suspended people and anyone without report access are skipped.', 'يُعاد تقييم المستلمين وقت الإرسال: يُتخطى الموقوفون ومن لا يملك صلاحية التقارير.')}</div></div>${gate(can, btn(t('New schedule', 'جدول جديد'), { size: 'sm', v: 'dark', icon: 'plus', act: 'sched-new' }), t('Requires report.export', 'يتطلب report.export'))}</div>
  ${G.sched.length ? `<div class="list">${G.sched.map((s) => { const sk = s.rec.filter((u) => RECIP(u)[0] === 'skip').length; return `<div class="list-item og-sched"><span class="og-ico">${ic('calendar', 16)}</span><div style="flex:1;min-width:0"><b>${esc(s.name)}</b> ${U.badge(tabName(s.tab), 'blue')}<div class="muted og-sm">${s.cadence === 'weekly' ? t('Every Sunday', 'كل أحد') : t('1st of each month', 'أول كل شهر')} ${s.time} · ${s.fmt} · ${t('next', 'التالي')} ${s.cadence === 'weekly' ? dShort('2026-12-13') : dShort('2027-01-01')}</div>
      <div class="row wrap gap-sm" style="margin-top:6px">${s.rec.map((u) => { const r = RECIP(u); return `<span class="og-rec ${r[0]}" title="${esc(r[1])}">${U.avatar(u, 'sm')}${esc(nm(u))}<em>${esc(r[1])}</em></span>`; }).join('')}</div>${sk ? `<div class="og-sm og-warn" style="margin-top:6px">${ic('alert', 12)} ${t(`${sk} recipient(s) will be skipped at send time.`, `سيُتخطى ${sk} مستلم عند الإرسال.`)}</div>` : ''}</div>
      <label class="x-switch"><input type="checkbox" data-sched="${s.id}" ${s.on ? 'checked' : ''} aria-label="${t('Active', 'نشط')}"> <span class="sr-only">${t('Active', 'نشط')}</span></label>${U.iconBtn('trash', t('Delete schedule', 'حذف الجدول'), `data-og="sched-del" data-id="${s.id}"`)}</div>`; }).join('')}</div>` : `<p class="muted">${t('No scheduled reports.', 'لا توجد تقارير مجدولة.')}</p>`}</section>`;
}
function exportsCard(q) {
  const can = has('report.export');
  return `<section class="card"><div class="card-head"><div><h3 class="h3">${t('Exports', 'التصدير')}</h3><div class="sub">${t('Asynchronous. Authorization is re-checked when you download, not only when you request.', 'غير متزامن. يُعاد فحص التفويض عند التنزيل وليس عند الطلب فقط.')}</div></div>
    <div class="row">${gate(can, btn('CSV', { size: 'sm', icon: 'download', act: 'rep-export', id: 'CSV' }), t('Requires report.export', 'يتطلب report.export'))}${gate(can, btn('XLSX', { size: 'sm', icon: 'download', act: 'rep-export', id: 'XLSX' }), t('Requires report.export', 'يتطلب report.export'))}</div></div>
  <div class="list">${G.rexports.map((x) => `<div class="list-item"><span class="og-ico">${ic('file', 16)}</span><div style="flex:1;min-width:0"><b>${tabName(x.report)} · ${x.fmt}</b><div class="muted og-sm">${esc(nm(x.by))} · ${dTime(x.at, orgOf().tz)}</div></div>${x.status === 'preparing' ? U.badge(t('Preparing…', 'قيد التحضير…'), 'blue', true) : `${U.badge(x.status === 'expired' ? t('Expired', 'منتهي') : t('Ready · expires in 15 min', 'جاهز · ينتهي خلال 15 دقيقة'), x.status === 'expired' ? 'gray' : 'green', true)}${btn(t('Download', 'تنزيل'), { size: 'sm', icon: 'download', act: 'rep-download', id: x.id })}`}</div>`).join('')}</div>
  <div class="muted og-sm" style="margin-top:8px">${ic('shield', 12)} ${t('A request by someone who was since suspended or lost report.export is denied at download.', 'يُرفض الطلب عند التنزيل إن أُوقف صاحبه أو فقد report.export.')}</div></section>`;
}
ACT['rep-export'] = ({ id }) => { const q = rQ(P.query()); const x = { id: P.uid('rx'), report: q.tab, fmt: id, by: me().id, at: P.now().toISOString(), status: 'preparing' }; G.rexports.unshift(x); log('report.export', 'report:' + q.tab, [`Requested ${id} export of ${q.tab}`, `طلب تصدير ${id} لتقرير ${q.tab}`]); P.toast(t('Export job started', 'بدأت مهمة التصدير'), { icon: 'download' }); rerender(); setTimeout(() => { x.status = 'ready'; if (location.hash.includes('/reports')) rerender(); P.toast(t('Export ready', 'التصدير جاهز'), { icon: 'check', tone: 'green' }); }, 2200); };
ACT['rep-download'] = ({ id }) => {
  const x = G.rexports.find((y) => y.id === id); const u = D.user(x.by); const r = u && G.roles.find((rr) => rr.id === u.role);
  if (!u || u.status !== 'active') { log('report.export.download', 'export:' + id, ['Download denied: requester is ' + (u ? u.status : 'unknown'), 'رُفض التنزيل: حالة صاحب الطلب ' + (u ? u.status : 'مجهول')], { outcome: 'denied' }); return P.toast(t('Denied: the requester is ' + (u ? u.status : 'unknown') + '. Authorization was re-checked at download.', 'مرفوض: صاحب الطلب ' + (u ? 'موقوف' : 'مجهول') + '. أُعيد فحص التفويض عند التنزيل.'), { tone: 'red', icon: 'lock' }); }
  if (!has('report.export')) return P.toast(t('Denied: you no longer hold report.export', 'مرفوض: لم تعد تملك report.export'), { tone: 'red', icon: 'lock' });
  P.toast(t('Authorization re-checked. Download started.', 'أُعيد فحص التفويض. بدأ التنزيل.'), { icon: 'download' });
};
ACT['sched-del'] = ({ id }) => { G.sched = G.sched.filter((s) => s.id !== id); P.toast(t('Schedule deleted', 'تم حذف الجدول')); rerender(); };
ACT['sched-new'] = () => P.modal({
  title: t('New scheduled report', 'تقرير مجدول جديد'),
  body: `<div class="col" style="gap:14px">${fld(t('Name', 'الاسم'), inp('name', '', 'placeholder="' + t('e.g. Monday approvals digest', 'مثال: ملخص الموافقات صباح الاثنين') + '"'), { req: true, name: 'name' })}
    <div class="form-grid">${fld(t('Report', 'التقرير'), sel('tab', ['delivery', 'approvals', 'budget', 'workload', 'marketing'].map((k) => [k, tabName(k), tabName(k)]), 'delivery'))}${fld(t('Format', 'الصيغة'), sel('fmt', [['XLSX', 'XLSX', 'XLSX'], ['CSV', 'CSV', 'CSV']], 'XLSX'))}${fld(t('Repeat', 'التكرار'), sel('cadence', [['weekly', 'Weekly (Sunday)', 'أسبوعياً (الأحد)'], ['monthly', 'Monthly (1st)', 'شهرياً (أول الشهر)']], 'weekly'))}${fld(t('Send at', 'وقت الإرسال'), '<div class="x-time" data-name="time" data-value="09:00"></div>')}</div>
    ${fld(t('Recipients', 'المستلمون'), msel('rec', userOpts((u) => u.status !== 'removed'), []), { req: true, name: 'rec', hint: t('Checked again when the report is sent. Suspended people and those without report access are skipped.', 'يُفحص مجدداً وقت الإرسال. يُتخطى الموقوفون ومن لا يملك صلاحية التقارير.') })}</div>`,
  foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Create schedule', 'إنشاء الجدول')}</button>`,
  onMount: (el, close) => { const f = trackForm(el, { tab: 'delivery', fmt: 'XLSX', cadence: 'weekly', time: '09:00', rec: [] });
    el.querySelector('[data-ok]').addEventListener('click', () => { clearErr(el); const n = el.querySelector('[name=name]').value.trim(); let b = false; if (!n) { setErr(el, 'name', t('Name is required.', 'الاسم مطلوب.')); b = true; } if (!f.rec.length) { setErr(el, 'rec', t('Add at least one recipient.', 'أضف مستلماً واحداً على الأقل.')); b = true; } if (b) return;
      G.sched.push({ id: P.uid('sc'), name: n, tab: f.tab, cadence: f.cadence, time: f.time || '09:00', fmt: f.fmt, rec: f.rec, on: true }); log('report.schedule.create', 'schedule:' + n, [`Created scheduled report ${n}`, `إنشاء تقرير مجدول ${n}`]); close(); P.toast(t('Schedule created', 'تم إنشاء الجدول')); rerender(); }); },
});
ACT['rep-refresh'] = () => { G.refreshed = new Date(P.now().getTime() + (++seq) * 60000).toISOString(); P.toast(t('Data refreshed', 'تم تحديث البيانات')); rerender(); };

P.page('/reports', {
  title: ['Reports', 'التقارير'], nav: 'reports',
  render(params, q0) {
    if (!has('report.read')) return U.pageHead(t('Reports', 'التقارير'), '') + U.noAccess(t('Your role does not include report.read. Ask a manager or owner for access.', 'دورك لا يتضمن report.read. اطلب الوصول من مدير أو مالك.'));
    const q = rQ(q0); const tz = orgOf().tz; const utcEnd = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short' }).format(P.now()) + 'T23:59:00' + (tz === 'Africa/Cairo' ? '+02:00' : tz === 'Asia/Riyadh' ? '+03:00' : tz === 'Asia/Dubai' ? '+04:00' : tz === 'Europe/Berlin' ? '+01:00' : tz === 'America/New_York' ? '-05:00' : 'Z'))); const refreshed = new Intl.DateTimeFormat(P.state.lang === 'ar' ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(G.refreshed));
    const body = { delivery: deliveryTab, approvals: approvalsTab, budget: budgetTab, workload: workloadTab, marketing: marketingTab }[q.tab](q);
    return `${U.pageHead(t('Reports', 'التقارير'), t('Every number shows its formula and denominator. Filters live in the URL, so a view can be shared.', 'كل رقم يعرض معادلته ومقامه. التصفية في الرابط فيمكن مشاركة العرض.'), stateHead('og-report'))}
    <section class="card og-rfilters"><div class="og-filters">
      <span class="og-lockchip" title="${t('Reports are always scoped to one organization', 'التقارير مقيدة دائماً بمؤسسة واحدة')}">${ic('building', 14)} ${esc(orgName())} ${ic('lock', 12)}</span>
      ${sel('ws', [['all', 'All workspaces', 'كل مساحات العمل'], ...G.workspaces.map((w) => [w.id, w.name[0], w.name[1]])], q.ws || 'all', 'data-filter="ws" aria-label="Workspace"')}
      ${sel('dept', [['all', 'All departments', 'كل الأقسام'], ...D.departments.map((d) => [d.id, d.name[0], d.name[1]])], q.dept || 'all', 'data-filter="dept" aria-label="Department"')}
      ${sel('project', [['all', 'All projects', 'كل المشاريع'], ...D.projects.map((p) => [p.id, p.code + ' · ' + p.name[0], p.code + ' · ' + p.name[1]])], q.project || 'all', 'data-filter="project" aria-label="Project"')}
      ${sel('brand', [['all', 'All brands', 'كل العلامات'], ...D.brands.map((b) => [b.id, b.name[0], b.name[1]])], q.brand || 'all', 'data-filter="brand" aria-label="Brand"')}
      <div class="x-daterange" data-filter="range" data-from="${q.from}" data-to="${q.to}" aria-label="${t('Date range', 'النطاق الزمني')}"></div></div>
      <div class="og-fresh">${ic('clock', 13)}<span>${t('Data refreshed', 'آخر تحديث للبيانات')} <b>${refreshed}</b> (${tz})</span><button class="btn btn-sm btn-ghost" data-og="rep-refresh">${ic('refresh', 13)}${t('Refresh', 'تحديث')}</button></div>
      <div class="muted og-sm">${t(`Days roll over at midnight ${tz}: an item due Dec 10 counts as on time until 23:59 local (${utcEnd} UTC).`, `تنتهي الأيام عند منتصف الليل بتوقيت ${tz}: العنصر المستحق 10 ديسمبر يُحتسب في موعده حتى 23:59 محلياً (${utcEnd} بالتوقيت العالمي).`)}</div></section>
    <div class="mt">${U.tabs(RTABS.map((x) => [x[0], tabName(x[0])]), q.tab)}</div>
    <div id="og-report">${body}</div>
    <div class="grid g2 mt">${exportsCard(q)}${schedCard(q)}</div>`;
  },
  mount: mountOG((root) => {
    P.on(root, 'click', '[data-tab]', (e, b) => { P.setQuery({ tab: b.dataset.tab }); rerender(); });
    root.addEventListener('change', (e) => { const i = e.target; if (i.dataset && i.dataset.sched) { const s = G.sched.find((x) => x.id === i.dataset.sched); s.on = i.checked; P.toast(s.on ? t('Schedule resumed', 'استُؤنف الجدول') : t('Schedule paused', 'أُوقف الجدول مؤقتاً')); } });
  }),
});

/* =========================================================
   GOALS — objectives & key results
   ========================================================= */
G.goalLinks = G.goalLinks || { o1: ['p1', 'p2'], o2: ['p4'] };
const H0 = (at, by, from, to, en, ar) => ({ at, by, from, to, note: [en, ar] });
G.krHist = G.krHist || {
  'o1:0': [H0('2026-12-01T10:00:00Z', 'u4', 0.74, 0.78, 'Two milestones landed on time in the last sprint.', 'تم تسليم معلمين في موعدهما في السبرنت الأخير.'), H0('2026-11-15T10:00:00Z', 'u4', 0.7, 0.74, 'Baseline recalculated after Q3 close.', 'أُعيد حساب خط الأساس بعد إغلاق الربع الثالث.'), H0('2026-10-02T09:00:00Z', 'u4', null, 0.7, 'Baseline set.', 'تحديد خط الأساس.')],
  'o1:1': [H0('2026-12-05T10:00:00Z', 'u1', 36, 31, 'Escalation rule cut waiting time.', 'قاعدة التصعيد قلّصت زمن الانتظار.'), H0('2026-11-10T10:00:00Z', 'u1', 48, 36, 'Delegation rules enabled for managers.', 'تفعيل قواعد التفويض للمديرين.'), H0('2026-10-02T09:00:00Z', 'u4', null, 48, 'Baseline set.', 'تحديد خط الأساس.')],
  'o2:0': [H0('2026-12-08T10:00:00Z', 'u6', 560000, 640000, 'Winter collection reels outperformed.', 'ريلز مجموعة الشتاء تفوقت.'), H0('2026-11-20T10:00:00Z', 'u6', 480000, 560000, 'Two new accounts connected.', 'ربط حسابين جديدين.'), H0('2026-10-31T10:00:00Z', 'u6', 400000, 480000, 'October close.', 'إغلاق أكتوبر.')],
};
const krKey = (oid, i) => `${oid}:${i}`;
function krProg(kr) {
  const span = kr.dir === 'up' ? kr.target - kr.baseline : kr.baseline - kr.target; if (!(span > 0)) return { raw: null, v: null, span };
  const raw = kr.dir === 'up' ? (kr.actual - kr.baseline) / span : (kr.baseline - kr.actual) / span; return { raw, v: Math.max(0, Math.min(1, raw)), span };
}
const uv = (n, unit) => (unit === '%' ? fmt.pct(n) : unit === 'h' ? t(`${fmt.num(n)} h`, `${fmt.num(n)} س`) : fmt.num(n));
const objProg = (o) => { const ps = o.krs.map((k) => krProg(k).v).filter((v) => v != null); return ps.length ? ps.reduce((s, v) => s + v, 0) / ps.length : null; };
function periodPace(period) { const m = /Q(\d) (\d{4})/.exec(period); if (!m) return null; const y = +m[2], q = +m[1]; const s = new Date(Date.UTC(y, (q - 1) * 3, 1)), e = new Date(Date.UTC(y, q * 3, 1)); return Math.max(0, Math.min(1, (P.now() - s) / (e - s))); }
const canCheckin = (o) => o.owner === me().id || ['owner', 'manager'].includes(role());
const dirBadge = (d) => U.badge(d === 'up' ? t('Increase ↑', 'زيادة ↑') : t('Decrease ↓', 'خفض ↓'), d === 'up' ? 'blue' : 'violet');
const formulaOf = (k) => { const p = krProg(k); if (p.v == null) return t('Target must differ from baseline in the chosen direction', 'يجب أن يختلف الهدف عن خط الأساس في الاتجاه المحدد');
  return k.dir === 'up' ? `(${uv(k.actual, k.unit)} − ${uv(k.baseline, k.unit)}) ÷ (${uv(k.target, k.unit)} − ${uv(k.baseline, k.unit)}) = ${fmt.pct(p.raw)}` : `(${uv(k.baseline, k.unit)} − ${uv(k.actual, k.unit)}) ÷ (${uv(k.baseline, k.unit)} − ${uv(k.target, k.unit)}) = ${fmt.pct(p.raw)}`; };

function krRow(o, k, i) {
  const p = krProg(k); const pct = p.v == null ? null : p.v; const beyond = p.raw != null && p.raw > 1; const behind = p.raw != null && p.raw < 0; const pace = periodPace(o.period);
  const ok = canCheckin(o);
  return `<div class="og-kr"><div class="between og-krhead"><div style="min-width:0"><b>${esc(t(k.title[0], k.title[1]))}</b> ${dirBadge(k.dir)}</div>
    <div class="row gap-sm">${gate(ok, btn(t('Check in', 'تسجيل تقدم'), { size: 'sm', v: 'dark', icon: 'check', act: 'kr-checkin', id: o.id, attrs: `data-i="${i}"` }), t('Only the objective owner or a manager can check in', 'فقط مالك الهدف أو المدير يستطيع التسجيل'))}${btn(t('History', 'السجل'), { size: 'sm', v: 'ghost', icon: 'history', act: 'kr-hist', id: o.id, attrs: `data-i="${i}"` })}</div></div>
    <div class="og-krvals"><span><i class="muted">${t('Baseline', 'خط الأساس')}</i> <b class="num">${uv(k.baseline, k.unit)}</b></span><span>${ic('arrowRight', 13, 'class="flip"')}</span><span><i class="muted">${t('Actual', 'الفعلي')}</i> <b class="num">${uv(k.actual, k.unit)}</b></span><span>${ic('arrowRight', 13, 'class="flip"')}</span><span><i class="muted">${t('Target', 'الهدف')}</i> <b class="num">${uv(k.target, k.unit)}</b></span></div>
    <div class="row"><div class="og-prog"><div class="progress brand" role="progressbar" aria-valuenow="${pct == null ? 0 : Math.round(pct * 100)}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(t(k.title[0], k.title[1]))}"><span style="width:${(pct || 0) * 100}%"></span></div>${pace != null ? `<i class="og-pace" style="inset-inline-start:${pace * 100}%" title="${t('Time elapsed in period', 'الوقت المنقضي من الفترة')}: ${fmt.pct(pace)}"></i>` : ''}</div><b class="num og-pct">${pct == null ? '—' : fmt.pct(pct)}</b></div>
    <div class="og-formula mono">${formulaOf(k)}</div>
    ${beyond ? `<div class="og-sm og-note2" style="color:var(--green)">${ic('check', 12)} ${t('Beyond target: progress is capped at 100%.', 'تجاوز الهدف: يُسقَّف التقدم عند 100%.')}</div>` : behind ? `<div class="og-sm og-warn">${ic('alert', 12)} ${t('Worse than baseline: progress is floored at 0%.', 'أسوأ من خط الأساس: يُثبَّت التقدم عند 0%.')}</div>` : ''}</div>`;
}
function objCard(o) {
  const pr = objProg(o); const pace = periodPace(o.period); const links = G.goalLinks[o.id] || [];
  return `<article class="card og-obj" aria-label="${esc(t(o.title[0], o.title[1]))}"><div class="between og-objhead"><div class="row" style="min-width:0"><div class="ring" style="--p:${Math.round((pr || 0) * 100)}" data-label="${pr == null ? '—' : fmt.pct(pr)}" role="img" aria-label="${t('Overall progress', 'التقدم الكلي')} ${pr == null ? '' : fmt.pct(pr)}"></div><div style="min-width:0"><h2 class="h3">${esc(t(o.title[0], o.title[1]))}</h2><div class="row wrap gap-sm muted og-sm">${U.avatar(o.owner, 'sm')}${esc(nm(o.owner))} · ${esc(o.period)}${pace != null ? ` · ${fmt.pct(pace)} ${t('of period elapsed', 'من الفترة انقضى')}` : ''}</div></div></div>
    <div class="row gap-sm">${U.status(o.status)}${U.iconBtn('more', t('Objective actions', 'إجراءات الهدف'), `data-og="obj-menu" data-id="${o.id}" aria-haspopup="menu"`)}</div></div>
    <div class="og-formula mono" style="margin:8px 0 4px">${t('objective progress = average of key-result progress (each capped 0–100%)', 'تقدم الهدف = متوسط تقدم النتائج الرئيسية (كل منها مسقوف 0–100%)')}</div>
    <div class="og-krs">${o.krs.map((k, i) => krRow(o, k, i)).join('')}</div>
    <div class="divider"></div><div class="row wrap"><span class="eyebrow">${t('Linked projects', 'المشاريع المرتبطة')}</span>${links.map((pid) => { const p = D.project(pid); return p ? `<a class="og-pchip" href="#/projects/${p.id}/overview"><span>${esc(p.code)}</span>${esc(pTitle(p))} ${U.status(p.health)}</a>` : ''; }).join('') || `<span class="muted og-sm">${t('None linked', 'لا مشاريع مرتبطة')}</span>`}${btn(t('Link', 'ربط'), { size: 'sm', v: 'ghost', icon: 'link', act: 'obj-link', id: o.id })}</div></article>`;
}
P.page('/goals', {
  title: ['Goals', 'الأهداف'], nav: 'goals', roles: ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing', 'publisher'],
  render(params, q) {
    const st = q.status || 'all'; const list = D.objectives.filter((o) => st === 'all' || o.status === st);
    const prs = D.objectives.map(objProg).filter((v) => v != null); const avg = prs.length ? prs.reduce((s, v) => s + v, 0) / prs.length : null;
    return `${U.pageHead(t('Goals', 'الأهداف'), t('Objectives and key results. Progress is computed from baseline, target and direction, never typed in by hand.', 'الأهداف والنتائج الرئيسية. يُحسب التقدم من خط الأساس والهدف والاتجاه ولا يُكتب يدوياً.'), `${stateHead('og-goals')}${btn(t('New objective', 'هدف جديد'), { v: 'dark', icon: 'plus', act: 'obj-new' })}`)}
    <div class="grid g3 mb">${U.kpi(t('Objectives', 'الأهداف'), fmt.num(D.objectives.length), { icon: 'target' })}${U.kpi(t('Average progress', 'متوسط التقدم'), avg == null ? '—' : fmt.pct(avg), { icon: 'chart' })}${U.kpi(t('At risk', 'في خطر'), fmt.num(D.objectives.filter((o) => o.status === 'At Risk').length), { icon: 'alert', deltaTone: 'red' })}</div>
    <div class="row wrap mb">${segF('status', [['all', t('All', 'الكل')], ['On Track', t('On track', 'على المسار')], ['At Risk', t('At risk', 'في خطر')]], st)}</div>
    <div id="og-goals" class="col" style="gap:16px">${list.length ? list.map(objCard).join('') : U.empty(t('No objectives match', 'لا توجد أهداف مطابقة'), t('Change the status filter or create an objective.', 'غيّر مرشح الحالة أو أنشئ هدفاً.'), `<a class="btn btn-sm" href="#/goals">${t('Reset', 'إعادة ضبط')}</a>`, 'target')}</div>`;
  },
  mount: mountOG(),
});
ACT['obj-menu'] = ({ id }, el) => menu(el, [{ label: t('Update status', 'تحديث الحالة'), icon: 'flag', act: 'obj-status', id }, { label: t('Link projects', 'ربط مشاريع'), icon: 'link', act: 'obj-link', id }, { label: t('Add key result', 'إضافة نتيجة رئيسية'), icon: 'plus', act: 'kr-add', id }]);
ACT['obj-status'] = ({ id }) => { const o = D.objectives.find((x) => x.id === id); if (!canCheckin(o)) return P.toast(t('Only the owner or a manager can change status', 'فقط المالك أو المدير يغير الحالة'), { tone: 'red', icon: 'lock' });
  P.modal({ title: t('Objective status', 'حالة الهدف'), body: fld(t('Status', 'الحالة'), sel('status', [['On Track', 'On track', 'على المسار'], ['At Risk', 'At risk', 'في خطر'], ['Completed', 'Completed', 'مكتمل']], o.status)), foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Save', 'حفظ')}</button>`,
    onMount: (el, close) => { const f = trackForm(el, { status: o.status }); el.querySelector('[data-ok]').addEventListener('click', () => { const b = o.status; o.status = f.status; log('goal.status', 'goal:' + id, [`Status ${b} → ${o.status}`, `الحالة ${b} ← ${o.status}`], { before: { status: b }, after: { status: o.status } }); close(); P.toast(t('Status updated', 'تم تحديث الحالة')); rerender(); }); } }); };
ACT['obj-link'] = ({ id }) => { const o = D.objectives.find((x) => x.id === id);
  P.modal({ title: t('Linked projects', 'المشاريع المرتبطة'), body: `<div class="col" style="gap:12px">${fld(t('Projects', 'المشاريع'), msel('links', D.projects.map((p) => [p.id, p.code + ' · ' + p.name[0], p.code + ' · ' + p.name[1]]), G.goalLinks[id] || []), { hint: t('Project health feeds the objective view; it never changes progress automatically.', 'تظهر صحة المشروع في عرض الهدف ولا تغيّر التقدم تلقائياً.') })}</div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Save links', 'حفظ الروابط')}</button>`,
    onMount: (el, close) => { const f = trackForm(el, { links: (G.goalLinks[id] || []).slice() }); el.querySelector('[data-ok]').addEventListener('click', () => { G.goalLinks[id] = f.links || []; log('goal.link', 'goal:' + id, [`Updated linked projects (${G.goalLinks[id].length})`, `تحديث المشاريع المرتبطة (${G.goalLinks[id].length})`]); close(); P.toast(t('Links saved', 'تم حفظ الروابط')); rerender(); }); } }); };

/* ---- check-in ---- */
ACT['kr-checkin'] = ({ id, i }) => {
  const o = D.objectives.find((x) => x.id === id); let idx = +i; const pct = (k) => k.unit === '%';
  const opts = [];
  D.objectives.forEach((ob) => ob.krs.forEach((k, j) => opts.push([ob.id + '|' + j, t(ob.title[0], ob.title[1]) + ' — ' + k.title[0], t(ob.title[0], ob.title[1]) + ' — ' + k.title[1]])));
  P.modal({
    title: t('Check in', 'تسجيل تقدم'),
    body: `<div class="col" style="gap:14px">${fld(t('Key result', 'النتيجة الرئيسية'), sel('kr', opts.map((x) => [x[0], x[1], x[2]]), id + '|' + idx), { name: 'kr' })}
      <div id="og-ci-info"></div>
      ${fld(t('New value', 'القيمة الجديدة'), `<div class="input-group"><input class="input" id="og-ci-val" type="number" step="any" inputmode="decimal" aria-label="${t('New value', 'القيمة الجديدة')}"><span class="muted" id="og-ci-unit"></span></div>`, { req: true, name: 'val' })}
      <div id="og-ci-pv"></div>
      ${fld(t('Note', 'ملاحظة'), '<textarea class="textarea" id="og-ci-note" rows="3" placeholder="' + t('What changed since the last check-in?', 'ما الذي تغيّر منذ آخر تسجيل؟') + '"></textarea>', { req: true, name: 'note', hint: t('Check-ins are append-only. To correct a mistake, add a new check-in.', 'التسجيلات للإضافة فقط. لتصحيح خطأ أضف تسجيلاً جديداً.') })}
      ${fld(t('Objective status (optional)', 'حالة الهدف (اختياري)'), sel('status', [['', 'Keep current', 'إبقاء الحالية'], ['On Track', 'On track', 'على المسار'], ['At Risk', 'At risk', 'في خطر']], ''), { name: 'status' })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Save check-in', 'حفظ التسجيل')}</button>`,
    onMount: (el, close) => {
      const f = trackForm(el, { kr: id + '|' + idx, status: '' }); const val = el.querySelector('#og-ci-val');
      const cur = () => { const [oid, j] = f.kr.split('|'); const ob = D.objectives.find((x) => x.id === oid); return { ob, j: +j, k: ob.krs[+j] }; };
      const info = () => { const { k } = cur(); el.querySelector('#og-ci-unit').textContent = pct(k) ? '%' : k.unit === 'h' ? t('hours', 'ساعات') : ''; el.querySelector('#og-ci-info').innerHTML = `<div class="og-sm muted">${t('Current', 'الحالي')} <b>${uv(k.actual, k.unit)}</b> · ${t('baseline', 'الأساس')} ${uv(k.baseline, k.unit)} · ${t('target', 'الهدف')} ${uv(k.target, k.unit)} · ${dirBadge(k.dir)}</div>`; preview(); };
      const num = () => { const { k } = cur(); const n = parseFloat(val.value); return Number.isFinite(n) ? (pct(k) ? n / 100 : n) : null; };
      const preview = () => { const { k } = cur(); const n = num(); const pv = el.querySelector('#og-ci-pv'); if (n == null) { pv.innerHTML = ''; return; } const p = krProg({ ...k, actual: n }); const warn = p.raw != null && (p.raw < 0 ? t('Worse than baseline: progress floors at 0%.', 'أسوأ من خط الأساس: يُثبَّت التقدم عند 0%.') : p.raw > 1 ? t('Beyond target: progress caps at 100%.', 'تجاوز الهدف: يُسقَّف التقدم عند 100%.') : '');
        pv.innerHTML = `<div class="banner ${warn ? 'warn' : 'info'}">${ic(warn ? 'alert' : 'chart', 16)}<div><b>${t('Progress after this check-in', 'التقدم بعد هذا التسجيل')}: ${p.v == null ? '—' : fmt.pct(p.v)}</b><div class="og-sm mono">${formulaOf({ ...k, actual: n })}</div>${warn ? `<div class="og-sm">${warn}</div>` : ''}</div></div>`; };
      el.addEventListener('change', (e) => { if (e instanceof CustomEvent && e.target.closest('[data-name="kr"]')) { val.value = ''; info(); } }); val.addEventListener('input', preview); info();
      el.querySelector('[data-ok]').addEventListener('click', () => {
        clearErr(el); const { ob, j, k } = cur(); const n = num(); const note = el.querySelector('#og-ci-note').value.trim(); let b = false;
        if (n == null) { setErr(el, 'val', t('Enter a number.', 'أدخل رقماً.')); b = true; } else if (n < 0) { setErr(el, 'val', t('Value cannot be negative.', 'لا يمكن أن تكون القيمة سالبة.')); b = true; }
        if (note.length < 8) { setErr(el, 'note', t('Add a short note (8+ characters).', 'أضف ملاحظة قصيرة (8 أحرف فأكثر).')); b = true; }
        if (!canCheckin(ob)) { setErr(el, 'kr', t('Only the objective owner or a manager can check in.', 'فقط مالك الهدف أو المدير يستطيع التسجيل.')); b = true; }
        if (b) return; const key = krKey(ob.id, j); (G.krHist[key] = G.krHist[key] || []).unshift(H0(P.now().toISOString(), me().id, k.actual, n, note, note)); const from = k.actual; k.actual = n; if (f.status) ob.status = f.status;
        log('goal.checkin', `goal:${ob.id}/kr${j}`, [`Check-in ${uv(from, k.unit)} → ${uv(n, k.unit)}`, `تسجيل ${uv(from, k.unit)} ← ${uv(n, k.unit)}`], { before: { actual: from }, after: { actual: n } });
        close(); P.toast(t('Check-in saved. Progress recomputed.', 'تم حفظ التسجيل وأُعيد حساب التقدم.')); rerender();
      });
    },
  });
};
ACT['kr-hist'] = ({ id, i }) => {
  const o = D.objectives.find((x) => x.id === id); const k = o.krs[+i]; const h = G.krHist[krKey(id, i)] || [];
  P.drawer({ title: t('Check-in history', 'سجل التسجيلات'), body: `<h3 class="h3">${esc(t(k.title[0], k.title[1]))}</h3><div class="muted og-sm" style="margin:2px 0 14px">${esc(t(o.title[0], o.title[1]))} · ${dirBadge(k.dir)}</div>
    ${h.length ? `<ol class="og-tl">${h.map((x) => `<li><span class="og-tl-dot"></span><div class="og-tl-card"><div class="between"><b>${x.from == null ? t('Baseline', 'خط الأساس') + ' ' + uv(x.to, k.unit) : uv(x.from, k.unit) + ' → ' + uv(x.to, k.unit)}</b><span class="muted og-sm">${dLong(x.at)}</span></div><div class="og-sm">${esc(t(x.note[0], x.note[1]))}</div><div class="row gap-sm muted og-sm">${U.avatar(x.by, 'sm')}${esc(nm(x.by))}</div></div></li>`).join('')}</ol>` : `<p class="muted">${t('No check-ins yet.', 'لا توجد تسجيلات بعد.')}</p>`}
    <div class="divider"></div>${secLine(t('History is append-only and recorded in the audit log.', 'السجل للإضافة فقط ومُسجَّل في سجل التدقيق.'))}`, foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>` });
};
function krForm(prefix) {
  return `${fld(t('Key result', 'النتيجة الرئيسية') + ' (EN)', inp(prefix + 'ken', '', 'dir="ltr"'), { req: true, name: prefix + 'ken' })}${fld(t('Key result', 'النتيجة الرئيسية') + ' (AR)', inp(prefix + 'kar', '', 'dir="rtl"'), { req: true, name: prefix + 'kar' })}
  <div class="form-grid">${fld(t('Baseline', 'خط الأساس'), inp(prefix + 'base', '', 'type="number" step="any"'), { req: true, name: prefix + 'base' })}${fld(t('Target', 'الهدف'), inp(prefix + 'tgt', '', 'type="number" step="any"'), { req: true, name: prefix + 'tgt' })}
  ${fld(t('Unit', 'الوحدة'), sel(prefix + 'unit', [['#', 'Number', 'رقم'], ['%', 'Percent (enter 0–100)', 'نسبة مئوية (أدخل 0–100)'], ['h', 'Hours', 'ساعات']], '#'), { name: prefix + 'unit' })}${fld(t('Direction', 'الاتجاه'), sel(prefix + 'dir', [['up', 'Increase (higher is better)', 'زيادة (الأعلى أفضل)'], ['down', 'Decrease (lower is better)', 'خفض (الأقل أفضل)']], 'up'), { name: prefix + 'dir' })}</div>`;
}
function readKr(el, f, prefix) {
  const en = el.querySelector(`[name=${prefix}ken]`).value.trim(), ar = el.querySelector(`[name=${prefix}kar]`).value.trim(); let b = el.querySelector(`[name=${prefix}base]`).value, g = el.querySelector(`[name=${prefix}tgt]`).value; const unit = f[prefix + 'unit'], dir = f[prefix + 'dir']; let bad = false;
  if (!en || !ar) { setErr(el, prefix + 'ken', t('Both names are required.', 'الاسمان مطلوبان.')); bad = true; }
  b = parseFloat(b); g = parseFloat(g); if (!Number.isFinite(b)) { setErr(el, prefix + 'base', t('Enter a number.', 'أدخل رقماً.')); bad = true; } if (!Number.isFinite(g)) { setErr(el, prefix + 'tgt', t('Enter a number.', 'أدخل رقماً.')); bad = true; }
  if (!bad && (dir === 'up' ? g <= b : g >= b)) { setErr(el, prefix + 'tgt', dir === 'up' ? t('Target must be greater than baseline for an increase.', 'يجب أن يكون الهدف أكبر من خط الأساس للزيادة.') : t('Target must be lower than baseline for a decrease.', 'يجب أن يكون الهدف أقل من خط الأساس للخفض.')); bad = true; }
  if (bad) return null; const k = unit === '%' ? 0.01 : 1; return { title: [en, ar], baseline: b * k, target: g * k, actual: b * k, unit, dir };
}
ACT['obj-new'] = () => P.modal({
  title: t('New objective', 'هدف جديد'), size: '620px',
  body: `<div class="col" style="gap:14px"><div class="form-grid">${fld(t('Objective (English)', 'الهدف (إنجليزي)'), inp('en', '', 'dir="ltr"'), { req: true, name: 'en' })}${fld(t('Objective (Arabic)', 'الهدف (عربي)'), inp('ar', '', 'dir="rtl"'), { req: true, name: 'ar' })}
    ${fld(t('Owner', 'المالك'), sel('owner', userOpts((u) => u.status === 'active' && u.role !== 'client'), me().id), { name: 'owner' })}${fld(t('Period', 'الفترة'), sel('period', [['Q4 2026', 'Q4 2026', 'الربع 4 2026'], ['Q1 2027', 'Q1 2027', 'الربع 1 2027']], 'Q4 2026'), { name: 'period' })}</div>
    <div class="eyebrow">${t('First key result', 'أول نتيجة رئيسية')}</div>${krForm('n')}</div>`,
  foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Create objective', 'إنشاء الهدف')}</button>`,
  onMount: (el, close) => { const f = trackForm(el, { owner: me().id, period: 'Q4 2026', nunit: '#', ndir: 'up' });
    el.querySelector('[data-ok]').addEventListener('click', () => { clearErr(el); const en = el.querySelector('[name=en]').value.trim(), ar = el.querySelector('[name=ar]').value.trim(); let bad = false; if (!en || !ar) { setErr(el, 'en', t('Both names are required.', 'الاسمان مطلوبان.')); bad = true; } const kr = readKr(el, f, 'n'); if (bad || !kr) return;
      const o = { id: 'o' + (D.objectives.length + 1), title: [en, ar], owner: f.owner, period: f.period, status: 'On Track', krs: [kr] }; D.objectives.push(o); G.krHist[krKey(o.id, 0)] = [H0(P.now().toISOString(), me().id, null, kr.baseline, 'Baseline set.', 'تحديد خط الأساس.')];
      log('goal.create', 'goal:' + o.id, [`Created objective ${en}`, `إنشاء الهدف ${ar}`]); close(); P.toast(t('Objective created', 'تم إنشاء الهدف')); rerender(); }); },
});
ACT['kr-add'] = ({ id }) => { const o = D.objectives.find((x) => x.id === id);
  P.modal({ title: t('Add key result', 'إضافة نتيجة رئيسية'), body: `<div class="col" style="gap:14px">${krForm('a')}</div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Add', 'إضافة')}</button>`,
    onMount: (el, close) => { const f = trackForm(el, { aunit: '#', adir: 'up' }); el.querySelector('[data-ok]').addEventListener('click', () => { clearErr(el); const kr = readKr(el, f, 'a'); if (!kr) return; o.krs.push(kr); G.krHist[krKey(id, o.krs.length - 1)] = [H0(P.now().toISOString(), me().id, null, kr.baseline, 'Baseline set.', 'تحديد خط الأساس.')]; log('goal.kr.add', 'goal:' + id, ['Added key result ' + kr.title[0], 'إضافة نتيجة رئيسية ' + kr.title[1]]); close(); P.toast(t('Key result added', 'تمت إضافة النتيجة الرئيسية')); rerender(); }); } }); };
