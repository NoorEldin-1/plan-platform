/* =========================================================
   20-home — login, invite, org picker, dashboards (role-aware),
   my tasks, my calendar, notifications, search.   prefix: hm-
   ========================================================= */
const P = PLAN, D = P.data, ui = P.ui;
const t = (a, b) => P.t(a, b), T = (x) => P.tt(x), ic = (n, s) => P.icon(n, s), esc = P.esc, fmt = P.fmt, html = P.html;
const TODAY = '2026-12-10';

/* ---------- nav ---------- */
P.navItem({ id: 'home', icon: 'home', label: ['Home', 'الرئيسية'], href: '/dashboard', group: 'main', order: 10 });
P.navItem({ id: 'mywork', icon: 'checkSquare', label: ['My work', 'عملي'], href: '/me/tasks', group: 'main', order: 12 });
P.subnavs.me = [
  ['/me/tasks', ['My tasks', 'مهامي']], ['/me/calendar', ['My calendar', 'تقويمي']], ['/approvals/inbox', ['My approvals', 'موافقاتي']],
  ['/me/timesheets', ['My timesheet', 'جدول وقتي']], ['/notifications', ['Notifications', 'الإشعارات']],
];
P.icons.mail = '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 7 9 6 9-6"/>';
P.icons.key = '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>';
P.icons.ban = '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>';

/* ---------- helpers ---------- */
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diffDays = (a, b) => Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 864e5);
const fd = (d, o) => fmt.date(d, Object.assign({ timeZone: 'UTC' }, o || { month: 'short', day: 'numeric' }));
const sum = (a) => a.reduce((x, y) => x + y, 0);
const opts = (arr) => esc(JSON.stringify(arr));
const sl = (s) => t(s, (D.statusMeta[s] || {}).ar || s);
const nm = (id) => { const u = D.user(id); return u ? T(u.name) : '—'; };
const first = (id) => nm(id).split(' ')[0];
const DONE = ['Completed', 'Cancelled'];
const isOpen = (tk) => !DONE.includes(tk.status);
const persona = () => (P.state.role === 'employee' ? D.user('u8') : D.me());
const homeKind = () => ({ client: 'client', executive: 'exec', owner: 'mgr', manager: 'mgr' })[P.state.role] || 'emp';
const tkTitle = (tk) => T(tk.title);
const hrs = (m) => fmt.num(Math.round(m / 60)) + t('h', 'س');
const pg = (root) => P.$('.hm-pg', root);
const dueBucket = (tk) => {
  if (!tk.due) return 'none';
  if (tk.due < TODAY && isOpen(tk)) return 'overdue';
  if (tk.due === TODAY) return 'today';
  if (tk.due <= addDays(TODAY, 6)) return 'week';
  return 'later';
};
const PROG = { p1: 0.68, p2: 0.45, p3: 0.42, p4: 0.31, p5: 1, p6: 0 };
const progOf = (p) => (PROG[p.id] != null ? PROG[p.id] : p.status === 'Delivered' ? 1 : p.budget ? Math.min(1, p.spent / p.budget) : 0);
const PRIO = { p1: 'High', p2: 'Normal', p3: 'High', p4: 'Normal', p5: 'Low', p6: 'Normal' };
const projUrl = (id) => '/projects/' + id + '/overview';

function mine() {
  const me = persona(), r = P.state.role;
  return D.tasks.filter((tk) => tk.assignees.includes(me.id)
    || ((r === 'lead' || r === 'marketing') && tk.reviewer === me.id)
    || ((r === 'manager' || r === 'owner') && tk.approver === me.id && ['Pending Approval', 'In Review'].includes(tk.status)));
}
function canSeeProject(p) {
  return ['owner', 'executive'].includes(P.state.role) || p.visibility === 'org' || p.members.includes(persona().id);
}

/* local demo data (history / events) */
const EVENTS = [
  { id: 'e1', date: '2026-12-10', time: '10:00', title: ['Daily stand-up', 'اجتماع الفريق اليومي'] },
  { id: 'e2', date: '2026-12-10', time: '14:30', title: ['Sprint 14 review', 'مراجعة السبرنت 14'] },
  { id: 'e3', date: '2026-12-11', time: '11:00', title: ['Client sync — Atlas', 'اجتماع العميل — أطلس'] },
  { id: 'e4', date: '2026-12-15', time: '09:30', title: ['Sprint 15 planning', 'تخطيط السبرنت 15'] },
  { id: 'e5', date: '2026-12-17', time: '13:00', title: ['Design critique', 'نقد التصميم'] },
];
const HIST = [['2026-12-08', '2026-12-08'], ['2026-12-07', '2026-12-05'], ['2026-12-05', '2026-12-05'], ['2026-12-03', '2026-12-04'], ['2026-12-02', '2026-12-02'], ['2026-11-28', '2026-11-28'], ['2026-11-26', '2026-11-24'], ['2026-11-24', '2026-11-24'], ['2026-11-19', '2026-11-20'], ['2026-11-17', '2026-11-17'], ['2026-11-12', '2026-11-12'], ['2026-11-05', '2026-11-03'], ['2026-10-29', '2026-10-29'], ['2026-10-22', '2026-10-21'], ['2026-10-15', '2026-10-15'], ['2026-10-08', '2026-10-10'], ['2026-09-30', '2026-09-30'], ['2026-09-18', '2026-09-20'], ['2026-08-25', '2026-08-25'], ['2026-07-30', '2026-07-28'], ['2026-06-12', '2026-06-12'], ['2026-03-04', '2026-03-05']];
const SAR_PORTFOLIO = [
  { name: ['Winter Collection campaign', 'حملة مجموعة الشتاء'], budget: 90000, spent: 68000, progress: 0.7 },
  { name: ['Atlas Home rollout', 'إطلاق أطلس هوم'], budget: 400000, spent: 352000, progress: 0.8 },
];

/* =========================================================
   Shared: task rows, status menu, blocker modal
   ========================================================= */
function dueChip(tk) {
  const b = dueBucket(tk);
  return `<span class="hm-due ${b === 'overdue' ? 'over' : b === 'today' ? 'today' : ''}">${ic('calendar', 13)}${tk.due ? fd(tk.due) : t('No date', 'بلا موعد')}${b === 'overdue' ? ' · ' + t('Overdue', 'متأخرة') : ''}</span>`;
}
function taskRow(tk, o = {}) {
  const p = D.project(tk.project);
  return `<div class="hm-trow" data-id="${tk.id}">
    ${o.select ? `<label class="x-check hm-tcheck"><input type="checkbox" data-sel="${tk.id}" ${o.checked ? 'checked' : ''}><span class="sr-only">${t('Select', 'تحديد')} ${tk.key}</span></label>` : ''}
    <div class="hm-tmain">
      <div class="hm-ttitle"><span class="mono muted">${tk.key}</span> <a href="#/tasks/${tk.id}">${esc(tkTitle(tk))}</a></div>
      <div class="hm-tmeta muted">${esc(T(p.name))}${tk.blockedReason && tk.status === 'Blocked' ? ` · <span style="color:var(--red)">${ic('alert', 12)} ${esc(T(tk.blockedReason))}</span>` : ''}</div>
    </div>
    <div class="hm-tside">
      <button class="hm-status" data-status-menu="${tk.id}" aria-haspopup="menu" aria-label="${t('Change status', 'تغيير الحالة')}: ${sl(tk.status)}">${ui.status(tk.status)}${ic('chevDown', 12)}</button>
      ${o.compact ? '' : ui.priority(tk.priority)}
      ${dueChip(tk)}
      ${o.compact ? '' : (tk.assignees.length ? ui.avatars(tk.assignees, 'sm', 3) : '')}
    </div>
  </div>`;
}
function setStatus(tk, s, silent) {
  const from = tk.status; tk.status = s; tk.version++;
  if (s !== 'Blocked') delete tk.blockedReason;
  if (!silent) P.toast(`<b>${tk.key}</b> · ${sl(from)} → ${sl(s)}`);
}
function nextStates(tk) { return (D.transitions[tk.status] || []).filter((s) => D.taskStates.includes(s)); }
function statusMenu(anchor, tid, after) {
  const tk = D.task(tid); const next = nextStates(tk);
  const body = next.length
    ? `<div class="eyebrow" style="padding:6px 10px">${t('Move to', 'نقل إلى')}</div>` + next.map((s) => `<button class="menu-item" data-to="${s}">${ui.status(s)}</button>`).join('')
    : `<div class="muted" style="padding:10px;font-size:13px">${t('No transitions available from this status.', 'لا توجد انتقالات متاحة من هذه الحالة.')}</div>`;
  P.popover(anchor, body, { onMount: (el, close) => P.on(el, 'click', '[data-to]', (e, b) => {
    close();
    if (b.dataset.to === 'Blocked') { blockerModal(tid, after); return; }
    setStatus(tk, b.dataset.to); after && after();
  }) });
}
function wireTaskMenus(root, after) {
  P.on(root, 'click', '[data-status-menu]', (e, b) => statusMenu(b, b.dataset.statusMenu, after));
}
function blockerModal(preId, after) {
  const cands = mine().concat(D.tasks.filter((x) => !mine().includes(x))).filter((x) => isOpen(x) && (D.transitions[x.status] || []).includes('Blocked'));
  const vals = { task: preId && cands.find((x) => x.id === preId) ? preId : (cands[0] || {}).id, who: '', impact: 'Medium' };
  if (!cands.length) { P.toast(t('No task can be flagged as blocked right now', 'لا توجد مهمة يمكن تعليمها كمعطلة الآن'), { tone: 'amber', icon: 'alert' }); return; }
  P.modal({
    title: t('Flag a blocker', 'الإبلاغ عن عائق'),
    body: `<div class="stack">
      ${ui.field(t('Task', 'المهمة'), `<div class="x-select" data-name="task" data-value="${vals.task}" data-options='${opts(cands.map((x) => [x.id, x.key + ' · ' + x.title[0], x.key + ' · ' + x.title[1]]))}'></div>`, { req: true })}
      ${ui.field(t('What is blocking you?', 'ما الذي يعطّلك؟'), `<textarea class="textarea" id="hm-bl-reason" placeholder="${t('e.g. Waiting for sandbox keys from the client', 'مثال: بانتظار مفاتيح البيئة من العميل')}"></textarea>`, { req: true, id: 'hm-bl-reason' })}
      <div id="hm-bl-err"></div>
      <div class="form-grid">
        ${ui.field(t('Who can unblock it?', 'من يستطيع فك العائق؟'), `<div class="x-combobox" data-name="who" data-source="users"></div>`)}
        ${ui.field(t('Impact', 'الأثر'), `<div class="x-select" data-name="impact" data-value="Medium" data-options='${opts([['Low', 'Low', 'منخفض'], ['Medium', 'Medium', 'متوسط'], ['High', 'High', 'عالٍ']])}'></div>`)}
      </div>
      <p class="hint" style="margin:0">${t('The project manager and the task reviewer are notified immediately.', 'يُخطَر مدير المشروع ومراجع المهمة فورًا.')}</p>
    </div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('flag', 16)}${t('Flag blocker', 'إبلاغ عن عائق')}</button>`,
    onMount: (el, close) => {
      el.addEventListener('change', (e) => { const c = e.target.closest('[data-name]'); if (c && c.dataset.name) vals[c.dataset.name] = e.detail; });
      P.$('[data-ok]', el).onclick = () => {
        const r = P.$('#hm-bl-reason', el).value.trim();
        if (!r) { P.$('#hm-bl-reason', el).setAttribute('aria-invalid', 'true'); P.$('#hm-bl-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Describe the blocker so others can help.', 'صف العائق ليتمكن الآخرون من المساعدة.')}</div>`; P.$('#hm-bl-reason', el).focus(); return; }
        const tk = D.task(vals.task); if (!tk) return;
        tk.status = 'Blocked'; tk.version++; tk.blockedReason = [r, r];
        close(); P.toast(t(`${tk.key} flagged as blocked — PM notified`, `تم تعليم ${tk.key} كمعطلة — تم إخطار مدير المشروع`), { tone: 'red', icon: 'flag' });
        after && after();
      };
    },
  });
}
function reportModal(onDone) {
  P.modal({
    title: t('Daily report', 'التقرير اليومي'),
    body: `<div class="stack">
      ${ui.field(t('What did you get done today?', 'ما الذي أنجزته اليوم؟'), `<textarea class="textarea" id="hm-dr-done">${t('Finished the OAuth callback handler and wrote login tests.', 'أنهيت معالج OAuth وكتبت اختبارات تسجيل الدخول.')}</textarea>`, { req: true, id: 'hm-dr-done' })}
      ${ui.field(t('Plan for tomorrow', 'خطة الغد'), `<textarea class="textarea" id="hm-dr-next" style="min-height:70px"></textarea>`, { id: 'hm-dr-next' })}
      <div id="hm-dr-err"></div>
      <div class="form-grid">
        ${ui.field(t('Time logged', 'الوقت المسجل'), `<div class="x-duration" data-value="400"></div>`)}
        ${ui.field(t('Blockers', 'العوائق'), `<div class="x-select" data-name="bl" data-value="none" data-options='${opts([['none', 'None', 'لا يوجد'], ['some', 'I have a blocker', 'لدي عائق']])}'></div>`)}
      </div>
    </div>`,
    foot: `<button class="btn" data-close>${t('Save draft', 'حفظ كمسودة')}</button><button class="btn btn-dark" data-ok>${ic('send', 16)}${t('Submit report', 'إرسال التقرير')}</button>`,
    onMount: (el, close) => {
      P.$('[data-ok]', el).onclick = () => {
        if (!P.$('#hm-dr-done', el).value.trim()) { P.$('#hm-dr-done', el).setAttribute('aria-invalid', 'true'); P.$('#hm-dr-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Tell your manager what you worked on.', 'أخبر مديرك بما عملت عليه.')}</div>`; return; }
        close(); REPORT.done = true; P.toast(t('Daily report submitted', 'تم إرسال التقرير اليومي')); onDone && onDone();
      };
    },
  });
}
const REPORT = { done: false };

/* =========================================================
   /login
   ========================================================= */
const LG = { state: 'default', email: '', err: '' };
function themeLangBtns() {
  return `<button class="btn btn-ghost btn-icon" data-act="lang" aria-label="${t('العربية', 'English')}" title="${t('العربية', 'English')}">${ic('globe')}</button>
    <button class="btn btn-ghost btn-icon" data-act="theme" aria-label="${t('Toggle theme', 'تبديل المظهر')}" title="${t('Toggle theme', 'تبديل المظهر')}">${ic(P.state.theme === 'dark' ? 'sun' : 'moon')}</button>`;
}
function setPref(k, v) { P.state[k] = v; localStorage.setItem('plan-ref:' + k, v); P.render(); }
function loginBody() {
  const s = LG.state;
  if (s === 'redirecting') return `<div class="hm-center" role="status" aria-live="polite"><span class="hm-spinner" aria-hidden="true"></span><h2 class="h2">${t('Redirecting to Keycloak…', 'جارٍ التحويل إلى Keycloak…')}</h2><p class="muted">${t('Hang on while we hand you over to your organization\'s identity provider.', 'لحظات ونحوّلك إلى مزود الهوية الخاص بمؤسستك.')}</p><button class="btn btn-sm" data-act="cancel">${t('Cancel', 'إلغاء')}</button></div>`;
  if (s === 'mfa') return `<div class="hm-mfa">
    <div class="hm-ico">${ic('shield', 24)}</div>
    <h2 class="h2">${t('Two-step verification', 'التحقق بخطوتين')}</h2>
    <p class="muted" style="margin:6px 0 18px">${t('Your role has elevated access. Enter the 6-digit code from your authenticator app.', 'دورك يملك صلاحيات مرتفعة. أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة.')}</p>
    <div class="x-otp" data-length="6" ${LG.err ? 'data-invalid="true"' : ''} data-error='${opts(['That code is not valid. Try again.', 'الرمز غير صحيح. حاول مرة أخرى.'])}'></div>
    ${LG.err ? `<div class="error-text" role="alert" style="margin-top:8px">${ic('alert', 12)}${t('That code is not valid or has expired. Try again.', 'الرمز غير صحيح أو منتهي. حاول مرة أخرى.')}</div>` : `<div class="hint" style="margin-top:8px">${t('Demo code: 123456', 'رمز التجربة: 123456')}</div>`}
    <div class="row between" style="margin-top:20px"><button class="btn btn-ghost btn-sm" data-act="back">${ic('chevLeft', 14, 'class="flip"')}${t('Back', 'رجوع')}</button><button class="btn btn-ghost btn-sm" data-act="recovery">${t('Use a recovery code', 'استخدم رمز استرداد')}</button></div>
  </div>`;
  let banner = '';
  if (s === 'invalid') banner = `<div class="banner danger" role="alert">${ic('alert', 18)}<div><b>${t('Your session is invalid or has expired', 'جلستك غير صالحة أو منتهية')}</b><div style="margin-top:2px">${t('For your security we signed you out. Sign in again to continue.', 'لأمانك قمنا بتسجيل خروجك. سجّل الدخول مجددًا للمتابعة.')}</div></div></div>`;
  if (s === 'suspended') banner = `<div class="banner danger" role="alert">${ic('ban', 18)}<div><b>${t('Your membership is suspended', 'عضويتك موقوفة')}</b><div style="margin-top:2px">${t('An owner of Nile Digital Agency suspended your access. Contact them to restore it.', 'أوقف مالك وكالة النيل الرقمية وصولك. تواصل معه لاستعادته.')}</div><div class="row wrap" style="margin-top:8px"><button class="btn btn-sm" data-act="contact">${ic('mail', 14)}${t('Contact an owner', 'التواصل مع المالك')}</button></div></div></div>`;
  return `${banner}
    <div class="hm-ico" style="margin-top:${banner ? '16px' : '0'}">${ic('key', 24)}</div>
    <h2 class="hm-h">${t('Sign in to PLAN', 'تسجيل الدخول إلى PLAN')}</h2>
    <p class="muted" style="margin:6px 0 20px">${t('Use your organization account. We never see your password.', 'استخدم حساب مؤسستك. لا نطّلع على كلمة المرور أبدًا.')}</p>
    <button class="btn btn-dark btn-lg hm-block" data-act="sso">${ic('shield', 18)}${t('Continue with SSO (Keycloak)', 'المتابعة عبر SSO (Keycloak)')}</button>
    <div class="hm-or"><span>${t('or', 'أو')}</span></div>
    <form data-form="email" novalidate>
      ${ui.field(t('Work email', 'البريد الإلكتروني للعمل'), `<input class="input" id="hm-email" type="email" autocomplete="username" inputmode="email" placeholder="name@company.com" value="${esc(LG.email)}" ${LG.emailErr ? 'aria-invalid="true" aria-describedby="hm-email-err"' : ''}>`, { id: 'hm-email', error: LG.emailErr ? t('Enter a valid email address.', 'أدخل بريدًا إلكترونيًا صحيحًا.') : '', hint: t('We use it to find your organization\'s identity provider.', 'نستخدمه لإيجاد مزود الهوية الخاص بمؤسستك.') })}
      <button class="btn hm-block" type="submit" style="margin-top:14px">${t('Continue with email', 'المتابعة بالبريد')}${ic('arrowRight', 16, 'class="flip"')}</button>
    </form>
    <div class="row between wrap" style="margin-top:14px;font-size:var(--fs-sm)"><a href="#/forgot-password" style="text-decoration:underline">${t('Forgot password?', 'نسيت كلمة المرور؟')}</a><span>${t('New to PLAN?', 'جديد على PLAN؟')} <a href="#/signup" style="font-weight:600;text-decoration:underline">${t('Create an account', 'أنشئ حسابًا')}</a></span></div>
    <p class="hint" style="margin:18px 0 0;text-align:center">${t('Trouble signing in?', 'مشكلة في تسجيل الدخول؟')} <a href="#/login" data-act="help" style="text-decoration:underline">${t('Contact your administrator', 'تواصل مع مسؤول النظام')}</a></p>`;
}
P.page('/login', {
  title: ['Sign in', 'تسجيل الدخول'], bare: true,
  render() {
    const tag = [['Plan.', 'خطّط.'], ['Manage.', 'أدِر.'], ['Execute.', 'نفّذ.'], ['Grow.', 'انمُ.']];
    return `<div class="hm-pg hm-login">
      <aside class="hm-login-art" aria-hidden="false">
        <div class="brandmark"><span class="logo">${ic('layers', 17)}</span><span>PLAN</span></div>
        <div class="hm-tagline"><h1>${tag.map((x) => `<span>${t(x[0], x[1])}</span>`).join(' ')}</h1>
          <p>${t('One workspace for projects, approvals, social publishing and time — built for teams that ship.', 'مساحة عمل واحدة للمشاريع والموافقات والنشر الاجتماعي والوقت — لفرق تُنجز.')}</p></div>
        <div class="hm-art-cards">
          <div class="hm-art-card"><div class="row between"><b>${t('Website Redesign', 'إعادة تصميم الموقع')}</b><span class="badge b-green">${t('On track', 'على المسار')}</span></div><div class="progress" style="margin-top:12px"><span style="width:68%"></span></div><div class="row between muted" style="margin-top:8px;font-size:12px"><span>68%</span><span>${t('Due Jan 20', 'الموعد 20 يناير')}</span></div></div>
          <div class="hm-art-card sm"><div class="row">${ic('approve', 18)}<div><b>${t('2 approvals waiting', 'موافقتان بالانتظار')}</b><div class="muted" style="font-size:12px">${t('Checkout page UI — rev 2', 'واجهة صفحة الدفع — مراجعة 2')}</div></div></div></div>
        </div>
        <div class="hm-art-foot">${t('Secure single sign-on · Role-based access · Full audit trail', 'دخول موحّد آمن · صلاحيات بحسب الدور · سجل تدقيق كامل')}</div>
      </aside>
      <main class="hm-login-main" id="main" tabindex="-1">
        <div class="hm-login-tools">${themeLangBtns()}</div>
        <div class="hm-login-card" id="hm-login-body" aria-live="polite">${loginBody()}</div>
        <div class="hm-demo"><span class="muted">${t('Preview state', 'معاينة الحالة')}</span>
          <div class="seg" data-demo="login">${[['default', 'Default', 'افتراضي'], ['redirecting', 'Redirecting', 'تحويل'], ['invalid', 'Invalid session', 'جلسة غير صالحة'], ['suspended', 'Suspended', 'موقوف'], ['mfa', 'MFA', 'MFA']].map((x) => `<button data-v="${x[0]}" aria-pressed="${LG.state === x[0]}">${t(x[1], x[2])}</button>`).join('')}</div></div>
      </main>
    </div>`;
  },
  mount(root) {
    const el = pg(root), body = P.$('#hm-login-body', el);
    const paint = () => {
      body.innerHTML = loginBody(); P.enhance(body);
      P.$$('[data-demo] button', el).forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === LG.state));
      if (LG.state === 'redirecting') setTimeout(() => { if (document.contains(el) && LG.state === 'redirecting') { LG.state = 'mfa'; LG.err = ''; paint(); } }, 1500);
    };
    const start = () => { LG.state = 'redirecting'; paint(); };
    if (LG.state === 'redirecting') paint(); else P.enhance(body);
    P.on(el, 'click', '[data-act]', (e, b) => {
      const a = b.dataset.act;
      if (a === 'lang') setPref('lang', P.state.lang === 'ar' ? 'en' : 'ar');
      else if (a === 'theme') setPref('theme', P.state.theme === 'dark' ? 'light' : 'dark');
      else if (a === 'sso') { LG.emailErr = false; start(); }
      else if (a === 'cancel' || a === 'back') { LG.state = 'default'; LG.err = ''; paint(); }
      else if (a === 'contact') P.toast(t('Request sent to the organization owners', 'تم إرسال الطلب إلى مالكي المؤسسة'), { icon: 'mail' });
      else if (a === 'recovery') P.toast(t('Recovery codes are managed under Security settings', 'تُدار رموز الاسترداد من إعدادات الأمان'), { icon: 'info' });
      else if (a === 'help') { e.preventDefault(); P.toast(t('Ask an organization owner to check your membership', 'اطلب من مالك المؤسسة مراجعة عضويتك'), { icon: 'info' }); }
    });
    P.on(el, 'click', '[data-demo] button', (e, b) => { LG.state = b.dataset.v; LG.err = ''; paint(); });
    el.addEventListener('submit', (e) => {
      e.preventDefault(); const v = (P.$('#hm-email', el).value || '').trim(); LG.email = v;
      LG.emailErr = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
      if (LG.emailErr) { paint(); P.$('#hm-email', el).focus(); } else start();
    });
    el.addEventListener('change', (e) => {
      if (!e.target.closest('.x-otp') || LG.state !== 'mfa') return;
      const v = String(e.detail || ''); if (v.length < 6) return;
      if (v === '123456') { P.toast(t('Verified — welcome back', 'تم التحقق — أهلًا بعودتك')); LG.state = 'default'; LG.err = ''; P.go('/select-organization'); }
      else { LG.err = 'bad'; paint(); const i = P.$('.x-otp input', body); i && i.focus(); }
    });
  },
});

/* =========================================================
   /invites/:token
   ========================================================= */
const IV = { token: null, state: 'valid' };
const mask = (e) => e.replace(/^(.)[^@]*/, '$1•••');
P.page('/invites/:token', {
  title: ['Accept invitation', 'قبول الدعوة'], bare: true,
  render(params) {
    if (IV.token !== params.token) { IV.token = params.token; IV.state = { expired: 'expired', used: 'used', wrong: 'wrong' }[params.token] || 'valid'; }
    return `<div class="hm-pg hm-solo"><div class="hm-solo-bar"><div class="brandmark"><span class="logo">${ic('layers', 17)}</span><span>PLAN</span></div><div class="row">${themeLangBtns()}</div></div>
      <main class="hm-solo-main" id="main" tabindex="-1"><div class="hm-invite card" id="hm-inv">${inviteBody()}</div>
      <div class="hm-demo"><span class="muted">${t('Preview state', 'معاينة الحالة')}</span><div class="seg" data-demo="inv">${[['valid', 'Valid', 'صالحة'], ['expired', 'Expired', 'منتهية'], ['used', 'Already used', 'مستخدمة'], ['wrong', 'Wrong email', 'بريد مختلف']].map((x) => `<button data-v="${x[0]}" aria-pressed="${IV.state === x[0]}">${t(x[1], x[2])}</button>`).join('')}</div></div></main></div>`;
  },
  mount(root) {
    const el = pg(root), box = P.$('#hm-inv', el);
    const paint = () => { box.innerHTML = inviteBody(); P.$$('[data-demo] button', el).forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === IV.state)); };
    P.on(el, 'click', '[data-demo] button', (e, b) => { IV.state = b.dataset.v; paint(); });
    P.on(el, 'click', '[data-act]', (e, b) => {
      const a = b.dataset.act;
      if (a === 'lang') setPref('lang', P.state.lang === 'ar' ? 'en' : 'ar');
      else if (a === 'theme') setPref('theme', P.state.theme === 'dark' ? 'light' : 'dark');
      else if (a === 'accept') { P.toast(t('Invitation accepted — you joined Nile Digital Agency', 'تم قبول الدعوة — انضممت إلى وكالة النيل الرقمية'), { tone: 'green' }); P.go('/select-organization'); }
      else if (a === 'decline') P.confirm({ title: t('Decline this invitation?', 'رفض هذه الدعوة؟'), text: t('The inviter will be told you declined. You can ask for a new invitation later.', 'سيُبلَّغ صاحب الدعوة برفضك. يمكنك طلب دعوة جديدة لاحقًا.'), confirm: t('Decline', 'رفض'), danger: true, onConfirm: () => { P.toast(t('Invitation declined', 'تم رفض الدعوة')); P.go('/login'); } });
      else if (a === 'request') P.toast(t('We asked Roger Hummer to send a new invitation', 'طلبنا من روجر هامر إرسال دعوة جديدة'), { icon: 'mail' });
      else if (a === 'signout') { P.toast(t('Signed out. Sign in with the invited email to continue.', 'تم تسجيل الخروج. سجّل بالبريد المدعو للمتابعة.')); P.go('/login'); }
      else if (a === 'login') P.go('/login');
      else if (a === 'open') P.go('/select-organization');
    });
  },
});
function inviteBody() {
  const org = D.orgs[0], by = D.user('u1'), inv = D.invitations[0], s = IV.state;
  const head = (icon, tone, title, text) => `<div class="hm-ico ${tone || ''}">${ic(icon, 26)}</div><h1 class="hm-h">${title}</h1><p class="muted" style="margin:8px 0 0">${text}</p>`;
  const meta = `<dl class="hm-meta">
    <div><dt>${t('Organization', 'المؤسسة')}</dt><dd><span class="avatar sm" style="background:${org.color}">${org.initials}</span> ${esc(T(org.name))}</dd></div>
    <div><dt>${t('Invited by', 'دعاك')}</dt><dd>${ui.avatar(by.id, 'sm')} ${esc(T(by.name))}</dd></div>
    <div><dt>${t('Role', 'الدور')}</dt><dd>${ui.badge(T(D.roleLabel(inv.role)), 'blue')}</dd></div>
    <div><dt>${t('Intended for', 'مرسلة إلى')}</dt><dd class="mono">${s === 'wrong' ? mask(inv.email) : esc(inv.email)}</dd></div>
    <div><dt>${t(s === 'expired' ? 'Expired' : 'Expires', s === 'expired' ? 'انتهت' : 'تنتهي')}</dt><dd>${fd(s === 'expired' ? '2026-12-08' : inv.expires.slice(0, 10), { dateStyle: 'medium' })}</dd></div>
  </dl>`;
  if (s === 'expired') return head('clock', 'warn', t('This invitation has expired', 'انتهت صلاحية هذه الدعوة'), t('Invitations are valid for 7 days. Ask the person who invited you to send a new one.', 'الدعوات صالحة لمدة 7 أيام. اطلب ممن دعاك إرسال دعوة جديدة.')) + meta
    + `<div class="hm-actions"><button class="btn btn-dark" data-act="request">${ic('mail', 16)}${t('Request a new invitation', 'طلب دعوة جديدة')}</button><button class="btn" data-act="login">${t('Back to sign in', 'العودة لتسجيل الدخول')}</button></div>`;
  if (s === 'used') return head('check', 'ok', t('This invitation was already used', 'تم استخدام هذه الدعوة مسبقًا'), t('It was accepted on Dec 7, 2026. Each invitation link works once.', 'تم قبولها في 7 ديسمبر 2026. كل رابط دعوة يعمل مرة واحدة.')) + meta
    + `<div class="hm-actions"><button class="btn btn-dark" data-act="open">${t('Open my workspace', 'فتح مساحة عملي')}</button><button class="btn" data-act="login">${t('Sign in', 'تسجيل الدخول')}</button></div>`;
  if (s === 'wrong') return head('users', 'warn', t('Signed in with a different email', 'مسجّل بريد مختلف'), t(`This invitation is for ${mask(inv.email)}, but you're signed in as ${esc('sarah@nile.agency')}. Invitations can only be accepted by the invited email.`, `هذه الدعوة موجهة إلى ${mask(inv.email)}، لكنك مسجّل الدخول بالبريد ${esc('sarah@nile.agency')}. لا يمكن قبول الدعوة إلا بالبريد المدعو.`)) + meta
    + `<div class="hm-actions"><button class="btn btn-dark" data-act="signout">${ic('logout', 16)}${t('Sign out and use the invited email', 'تسجيل الخروج واستخدام البريد المدعو')}</button><button class="btn" data-act="request">${t('Request an invite for my email', 'طلب دعوة لبريدي')}</button></div>`;
  return head('mail', '', t(`${first(by.id)} invited you to join ${T(org.name)}`, `دعاك ${first(by.id)} للانضمام إلى ${T(org.name)}`), t('Accept to get access to projects, tasks and approvals assigned to you.', 'اقبل للحصول على المشاريع والمهام والموافقات المسندة إليك.')) + meta
    + `<div class="banner info" style="margin-top:16px">${ic('info', 16)}<div>${t('You are signed in as', 'أنت مسجّل بالبريد')} <b class="mono">${esc(inv.email)}</b>. ${t('Your access is limited to what your role allows.', 'يقتصر وصولك على ما يسمح به دورك.')}</div></div>
    <div class="hm-actions"><button class="btn btn-dark btn-lg" data-act="accept">${ic('check', 18)}${t('Accept invitation', 'قبول الدعوة')}</button><button class="btn btn-ghost" data-act="decline">${t('Decline', 'رفض')}</button></div>`;
}

/* =========================================================
   /select-organization
   ========================================================= */
const ORG_X = { id: 'org-x', name: ['Cedar Logistics', 'سيدار للوجستيات'], initials: 'CL', color: '#B45309', members: 23, suspended: true, reason: ['Your membership was suspended by an owner on Dec 2, 2026.', 'أوقف مالك المؤسسة عضويتك بتاريخ 2 ديسمبر 2026.'], last: '2026-11-28T10:00:00Z', role: ['Employee', 'موظف'] };
const ORG_LAST = { 'org-a': '2026-12-10T08:12:00Z', 'org-b': '2026-12-02T10:00:00Z' };
function orgRole(o) { return o.role || (o.id === 'org-a' ? D.roleLabel(P.state.role) : o.id === 'org-b' ? D.roleLabel('employee') : D.roleLabel('owner')); }
function orgList() {
  return D.orgs.concat([ORG_X]).map((o) => {
    const dis = !!o.suspended;
    return `<button class="hm-org" data-org="${o.id}" ${dis ? 'disabled aria-disabled="true"' : ''} ${!dis && o.id === P.state.orgId ? 'aria-current="true"' : ''}>
      <span class="avatar lg" style="background:${o.color}">${o.initials}</span>
      <span class="hm-org-main"><b>${esc(T(o.name))}</b>
        <span class="muted">${esc(T(orgRole(o)))} · ${fmt.num(o.members)} ${t('members', 'عضو')}</span>
        ${dis ? `<span class="hm-reason">${ic('ban', 13)}${esc(T(o.reason))}</span>` : `<span class="faint" style="font-size:12px">${t('Last used', 'آخر استخدام')} ${fmt.rel(ORG_LAST[o.id] || o.last || '2026-11-01T00:00:00Z')}</span>`}</span>
      ${dis ? ui.badge(t('Suspended', 'موقوفة'), 'red') : o.id === P.state.orgId ? ui.badge(t('Current', 'الحالية'), 'dark') : ic('chevRight', 18, 'class="flip muted"')}
    </button>`;
  }).join('');
}
P.page('/select-organization', {
  title: ['Select organization', 'اختيار المؤسسة'], bare: true,
  render() {
    const isOwner = P.state.role === 'owner';
    return `<div class="hm-pg hm-solo"><div class="hm-solo-bar"><div class="brandmark"><span class="logo">${ic('layers', 17)}</span><span>PLAN</span></div><div class="row">${themeLangBtns()}<a class="btn btn-sm" href="#/login">${ic('logout', 14)}${t('Sign out', 'تسجيل الخروج')}</a></div></div>
      <main class="hm-solo-main" id="main" tabindex="-1"><div class="hm-orgs card">
        <div class="row between wrap" style="margin-bottom:6px"><div><h1 class="hm-h">${t('Choose an organization', 'اختر مؤسسة')}</h1><p class="muted" style="margin:6px 0 0">${t('Your role and access are specific to each organization.', 'دورك وصلاحياتك خاصة بكل مؤسسة.')}</p></div>${ui.stateSwitcher('hm-orglist')}</div>
        <div class="hm-orglist" id="hm-orglist" role="list">${orgList()}</div>
        <div class="divider"></div>
        ${isOwner ? `<button class="btn" data-act="create-org">${ic('plus', 16)}${t('Create organization', 'إنشاء مؤسسة')}</button>`
          : `<div class="hm-note">${ic('lock', 15)}<span>${t('Only owners can create organizations. Need a new one? Ask an owner of your organization.', 'يمكن للمالكين فقط إنشاء مؤسسات. تحتاج مؤسسة جديدة؟ اطلب من مالك مؤسستك.')}</span></div>`}
      </div></main></div>`;
  },
  mount(root) {
    const el = pg(root);
    P.on(el, 'click', '[data-act]', (e, b) => {
      const a = b.dataset.act;
      if (a === 'lang') setPref('lang', P.state.lang === 'ar' ? 'en' : 'ar');
      else if (a === 'theme') setPref('theme', P.state.theme === 'dark' ? 'light' : 'dark');
      else if (a === 'create-org') createOrgModal();
    });
    P.on(el, 'click', '[data-org]:not([disabled])', (e, b) => {
      P.state.orgId = b.dataset.org; localStorage.setItem('plan-ref:org', b.dataset.org);
      P.toast(t('Switched to ', 'تم التبديل إلى ') + T(D.org(b.dataset.org).name)); P.go('/dashboard');
    });
  },
});
function createOrgModal() {
  const v = { tz: 'Africa/Cairo', cur: 'EGP' };
  P.modal({
    title: t('Create organization', 'إنشاء مؤسسة'),
    body: `<div class="stack">${ui.field(t('Organization name', 'اسم المؤسسة'), '<input class="input" id="hm-on" placeholder="Acme Studio">', { req: true, id: 'hm-on' })}<div id="hm-on-err"></div>
      <div class="form-grid">${ui.field(t('Time zone', 'المنطقة الزمنية'), `<div class="x-select" data-name="tz" data-value="Africa/Cairo" data-options='${opts([['Africa/Cairo', 'Cairo (UTC+2)', 'القاهرة'], ['Asia/Riyadh', 'Riyadh (UTC+3)', 'الرياض'], ['Asia/Dubai', 'Dubai (UTC+4)', 'دبي']])}'></div>`)}
      ${ui.field(t('Currency', 'العملة'), `<div class="x-select" data-name="cur" data-value="EGP" data-options='${opts([['EGP', 'EGP — Egyptian pound', 'EGP — جنيه مصري'], ['SAR', 'SAR — Saudi riyal', 'SAR — ريال سعودي'], ['USD', 'USD — US dollar', 'USD — دولار أمريكي']])}'></div>`)}</div>
      <p class="hint" style="margin:0">${t('You become the first owner. Currencies are never mixed in reports.', 'تصبح المالك الأول. لا تُجمع العملات معًا في التقارير.')}</p></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Create', 'إنشاء')}</button>`,
    onMount: (el, close) => {
      el.addEventListener('change', (e) => { const c = e.target.closest('[data-name]'); if (c) v[c.dataset.name] = e.detail; });
      P.$('[data-ok]', el).onclick = () => {
        const n = P.$('#hm-on', el).value.trim();
        if (!n) { P.$('#hm-on', el).setAttribute('aria-invalid', 'true'); P.$('#hm-on-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Name is required.', 'الاسم مطلوب.')}</div>`; return; }
        D.orgs.push({ id: 'org-' + P.uid('n').slice(2), name: [n, n], initials: n.slice(0, 2).toUpperCase(), color: '#0F766E', tz: v.tz, currency: v.cur, locale: 'en-US', members: 1 });
        close(); P.toast(t(`Organization “${n}” created`, `تم إنشاء المؤسسة "${n}"`), { tone: 'green' }); P.render();
      };
    },
  });
}

/* =========================================================
   /dashboard  (role-aware)
   ========================================================= */
P.page('/dashboard', {
  title: ['Dashboard', 'لوحة التحكم'], nav: 'home',
  render(params, q) {
    const k = homeKind();
    if (k === 'client') return `<div class="hm-pg hm-center" style="padding:60px 0"><span class="hm-spinner"></span><h2 class="h2">${t('Taking you to your client portal…', 'جارٍ نقلك إلى بوابة العميل…')}</h2><a class="btn btn-dark" href="#/portal/projects/p1">${t('Open portal', 'فتح البوابة')}</a></div>`;
    return k === 'exec' ? execHome(q) : k === 'mgr' ? mgrHome(q) : empHome();
  },
  mount(root, params, q) {
    const k = homeKind(), el = pg(root);
    if (k === 'client') { setTimeout(() => { if (document.contains(el)) P.go('/portal/projects/p1'); }, 900); return; }
    ({ exec: execMount, mgr: mgrMount, emp: empMount })[k](el, q);
  },
});

/* ---------- Employee / lead / publisher home ---------- */
function reviewsFor(me) {
  const r = P.state.role;
  if (r === 'lead' || r === 'marketing') {
    return D.tasks.filter((tk) => tk.reviewer === me.id && ['Submitted', 'In Review'].includes(tk.status)).map((tk) => ({ tk }));
  }
  return mine().filter((tk) => ['Submitted', 'In Review', 'Pending Approval'].includes(tk.status)).map((tk) => ({ tk }));
}
function empHome() {
  const me = persona(), r = P.state.role, my = mine().filter(isOpen);
  const overdue = my.filter((x) => dueBucket(x) === 'overdue'), today = my.filter((x) => dueBucket(x) === 'today'), blocked = my.filter((x) => x.status === 'Blocked');
  const revs = reviewsFor(me), reviewing = r === 'lead' || r === 'marketing';
  const attention = overdue.concat(today);
  const tk = D.task(TM.task);
  const tsecs = tmSecs();
  const items = dayItems(me.id, TODAY);
  return `<div class="hm-pg hm-emp">
    <div class="hm-head"><div><h1>${t('Good morning', 'صباح الخير')}, ${esc(first(me.id))} 👋</h1><p class="muted">${t('Here is what needs you today —', 'هذا ما يحتاجك اليوم —')} ${fd(TODAY, { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
      <div class="row wrap"><button class="btn" data-act="blocker">${ic('flag', 16)}${t('Flag a blocker', 'الإبلاغ عن عائق')}</button><button class="btn btn-dark" data-act="report">${ic('edit', 16)}${t('Daily report', 'التقرير اليومي')}</button></div></div>
    <div class="grid g4 hm-kpi4">
      ${ui.kpi(t('Due today', 'تستحق اليوم'), fmt.num(today.length), { icon: 'calendar', href: '#/me/tasks?status=&due=today', delta: today.length ? t('Keep going', 'واصل') : t('Clear', 'لا شيء'), deltaTone: 'muted' })}
      ${ui.kpi(t('Overdue', 'متأخرة'), fmt.num(overdue.length), { icon: 'alert', href: '#/me/tasks', delta: overdue.length ? t('Needs attention', 'تحتاج انتباهًا') : '', deltaTone: 'red' })}
      ${ui.kpi(t('Blocked', 'معطلة'), fmt.num(blocked.length), { icon: 'ban', href: '#/me/tasks?status=Blocked', delta: blocked.length ? t('Waiting on others', 'بانتظار الآخرين') : '', deltaTone: 'amber' })}
      ${ui.kpi(reviewing ? t('Needs your review', 'تحتاج مراجعتك') : t('Waiting for review', 'بانتظار المراجعة'), fmt.num(revs.length), { icon: 'approve', href: '#/approvals/inbox', delta: '', deltaTone: 'muted' })}
    </div>
    <div class="grid g-main mt" style="align-items:start">
      <div class="col" style="gap:16px">
        ${ui.card(t('Needs attention', 'تحتاج انتباهك'), attention.length ? `<div class="hm-tlist">${attention.map((x) => taskRow(x)).join('')}</div>` : ui.empty(t('You are all caught up', 'أنجزت كل شيء'), t('Nothing is due today or overdue.', 'لا توجد مهام مستحقة اليوم أو متأخرة.'), '', 'check'), { sub: t('Overdue first, then due today', 'المتأخرة أولًا ثم المستحقة اليوم'), actions: `<a class="btn btn-sm" href="#/me/tasks">${t('All my tasks', 'كل مهامي')}</a>` })}
        ${blocked.length ? ui.card(t('Blocked', 'المعطلة'), `<div class="hm-tlist">${blocked.map((x) => taskRow(x)).join('')}</div>`, { sub: t('Waiting for something outside your control', 'بانتظار أمر خارج سيطرتك') }) : ''}
        ${ui.card(reviewing ? t('Needs your review', 'تحتاج مراجعتك') : t('Waiting for review', 'بانتظار المراجعة'), revs.length ? `<div class="hm-tlist">${revs.map((x) => taskRow(x.tk)).join('')}</div>` : ui.empty(t('No pending reviews', 'لا توجد مراجعات'), '', '', 'inbox'))}
      </div>
      <div class="col" style="gap:16px">
        <section class="card hm-timer"><div class="card-head"><div><h2 class="h3">${t('My timer', 'مؤقتي')}</h2><div class="sub">${t('Time is logged to the task you pick', 'يُسجَّل الوقت على المهمة المختارة')}</div></div>${TM.running ? ui.badge(t('Running', 'يعمل'), 'green', true) : ui.badge(t('Stopped', 'متوقف'), 'gray', true)}</div>
          <div class="hm-tval mono" id="hm-tval" role="timer" aria-live="off">${hms(tsecs)}</div>
          <div class="hm-tname">${tk ? `<span class="mono muted">${tk.key}</span> ${esc(tkTitle(tk))}` : t('No task selected', 'لا توجد مهمة')}</div>
          <div class="row wrap" style="margin-top:14px">
            <button class="btn btn-dark" data-act="timer-toggle">${ic(TM.running ? 'pause' : 'play', 16)}${TM.running ? t('Pause', 'إيقاف مؤقت') : t('Resume', 'استئناف')}</button>
            <button class="btn" data-act="timer-stop">${ic('stop', 16)}${t('Stop & log', 'إيقاف وتسجيل')}</button>
            <button class="btn btn-ghost" data-act="timer-switch">${t('Switch task', 'تغيير المهمة')}</button></div>
          <div class="hint" style="margin-top:10px">${t('Logged today', 'المسجل اليوم')}: ${fmt.mins(210 + Math.floor(tsecs / 60))}</div></section>
        ${ui.card(t('My day', 'يومي'), dayList(items), { sub: fd(TODAY, { weekday: 'long', month: 'short', day: 'numeric' }), actions: `<a class="btn btn-sm" href="#/me/calendar">${t('Calendar', 'التقويم')}</a>` })}
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Daily report', 'التقرير اليومي')}</h2><div class="sub">${REPORT.done ? t('Submitted at 09:30', 'أُرسل الساعة 09:30') : t('Not submitted yet — due by 17:00', 'لم يُرسل بعد — الموعد 17:00')}</div></div>${REPORT.done ? ui.badge(t('Done', 'تم'), 'green', true) : ui.badge(t('Pending', 'معلق'), 'amber', true)}</div>
          <div class="row wrap"><button class="btn ${REPORT.done ? '' : 'btn-dark'}" data-act="report">${ic('edit', 16)}${REPORT.done ? t('Edit report', 'تعديل التقرير') : t('Write report', 'كتابة التقرير')}</button><button class="btn" data-act="blocker">${ic('flag', 16)}${t('Flag a blocker', 'الإبلاغ عن عائق')}</button></div></section>
      </div>
    </div></div>`;
}
function dayItems(uid, date) {
  return calItems(uid, { tasks: 1, milestones: 1, posts: 1, events: 1 }).filter((i) => i.date === date).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
}
const KIND = { task: ['checkSquare', 'blue'], milestone: ['flag', 'violet'], post: ['send', 'teal'], event: ['clock', 'gray'], leave: ['sun', 'amber'] };
function dayList(items) {
  if (!items.length) return ui.empty(t('Nothing scheduled', 'لا شيء مجدول'), t('Your day is open.', 'يومك فارغ.'), '', 'calendar');
  return `<ul class="hm-day">${items.map((i) => `<li><span class="hm-time mono">${i.time || t('All day', 'اليوم')}</span><span class="hm-dot ${KIND[i.kind][1]}">${ic(KIND[i.kind][0], 13)}</span><div class="hm-day-t">${i.href ? `<a href="#${i.href}">${esc(i.title)}</a>` : esc(i.title)}${i.sub ? `<div class="muted" style="font-size:12px">${esc(i.sub)}</div>` : ''}</div></li>`).join('')}</ul>`;
}
const TM = { task: 't102', acc: 5100, since: Date.now(), running: true, iv: null };
const tmSecs = () => TM.acc + (TM.running ? Math.floor((Date.now() - TM.since) / 1000) : 0);
const hms = (s) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
function empMount(el) {
  const again = () => P.render();
  wireTaskMenus(el, again);
  clearInterval(TM.iv);
  TM.iv = setInterval(() => { const v = document.getElementById('hm-tval'); if (!v) { clearInterval(TM.iv); return; } v.textContent = hms(tmSecs()); }, 1000);
  P.on(el, 'click', '[data-act]', (e, b) => {
    const a = b.dataset.act;
    if (a === 'blocker') blockerModal(null, again);
    else if (a === 'report') reportModal(again);
    else if (a === 'timer-toggle') { if (TM.running) { TM.acc = tmSecs(); TM.running = false; P.toast(t('Timer paused', 'تم إيقاف المؤقت مؤقتًا'), { icon: 'pause' }); } else { TM.since = Date.now(); TM.running = true; P.toast(t('Timer resumed', 'تم استئناف المؤقت'), { icon: 'play' }); } again(); }
    else if (a === 'timer-stop') {
      const secs = tmSecs(), mins = Math.max(1, Math.round(secs / 60)), tk = D.task(TM.task);
      if (tk) { tk.logged += mins; D.timeEntries.push({ id: P.uid('te'), user: persona().id, task: tk.id, start: P.now().toISOString(), end: P.now().toISOString(), mins, source: 'timer', note: ['', ''], status: 'Draft' }); }
      TM.acc = 0; TM.running = false; P.toast(t(`Logged ${fmt.mins(mins)} to ${tk ? tk.key : 'task'}`, `تم تسجيل ${fmt.mins(mins)} على ${tk ? tk.key : 'المهمة'}`), { tone: 'green' }); again();
    } else if (a === 'timer-switch') {
      const list = mine().filter(isOpen);
      P.popover(b, list.map((x) => `<button class="menu-item" data-pick="${x.id}"><span class="mono muted">${x.key}</span> ${esc(tkTitle(x))}</button>`).join('') || `<div class="muted" style="padding:10px">${t('No open tasks', 'لا مهام مفتوحة')}</div>`, { width: '280px', onMount: (p, close) => P.on(p, 'click', '[data-pick]', (ev, bb) => { close(); TM.acc = 0; TM.since = Date.now(); TM.running = true; TM.task = bb.dataset.pick; P.toast(t('Timer started on ', 'بدأ المؤقت على ') + D.task(TM.task).key, { icon: 'timer' }); again(); }) });
    }
  });
}

/* ---------- Manager / owner home (Planex-like) ---------- */
const MC = { y: 2026, m: 11, sel: TODAY };
const PERIODS = [['today', 'Today', 'اليوم'], ['daily', 'Daily', 'يومي'], ['weekly', 'Weekly', 'أسبوعي'], ['monthly', 'Monthly', 'شهري']];
function mgrHome(q) {
  const period = q.period || 'today', me = persona();
  const open = D.tasks.filter(isOpen), over = open.filter((x) => x.due && x.due < TODAY);
  const dl = { today: [0, 1, 1, 0], daily: [0, 2, 1, 0], weekly: [1, 5, 2, 2], monthly: [2, 18, 4, 6] }[period];
  const pl = { today: t('vs yesterday', 'مقارنة بالأمس'), daily: t('vs yesterday', 'مقارنة بالأمس'), weekly: t('vs last week', 'مقارنة بالأسبوع الماضي'), monthly: t('vs last month', 'مقارنة بالشهر الماضي') }[period];
  const kp = (icon, label, val, d, bad) => `<div class="hm-kpi"><div class="hm-kl">${ic(icon, 15)}${label}</div><div class="hm-kv">${fmt.num(val)}</div><div class="hm-kd ${bad ? 'bad' : ''}">${d ? '+' + fmt.num(d) + ' ' + pl : t('No change', 'دون تغيير')}</div></div>`;
  return `<div class="hm-pg hm-mgr">
    <div class="hm-head"><div><h1>${t('Welcome back', 'أهلًا بعودتك')}, ${esc(first(me.id))} 👋</h1><p class="muted">${t("Here's a quick overview of your workspace today.", 'نظرة سريعة على مساحة عملك اليوم.')}</p></div>
      <div class="row wrap"><div class="seg" data-seg="period" aria-label="${t('Period', 'الفترة')}">${PERIODS.map((x) => `<button data-value="${x[0]}" aria-pressed="${x[0] === period}">${t(x[1], x[2])}</button>`).join('')}</div>
        <button class="btn btn-dark" data-act="new-project">${ic('plus', 16)}${t('Create Project', 'إنشاء مشروع')}</button></div></div>
    <div class="hm-kpis">${kp('folder', t('Total Projects', 'إجمالي المشاريع'), D.projects.length, dl[0])}${kp('checkSquare', t('Active Tasks', 'المهام النشطة'), open.length, dl[1])}${kp('alert', t('Overdue Tasks', 'مهام متأخرة'), over.length, dl[2], true)}${kp('users', t('Team Members', 'أعضاء الفريق'), D.org(P.state.orgId).members, dl[3])}</div>
    <div class="hm-layout">
      <div class="col" style="gap:16px;min-width:0">
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Projects', 'المشاريع')}</h2><div class="sub">${t('Your active projects overview', 'نظرة عامة على مشاريعك النشطة')}</div></div><div class="row wrap">${ui.stateSwitcher('hm-ptable')}<button class="btn btn-dark btn-sm" data-act="new-project">${ic('plus', 14)}${t('New Project', 'مشروع جديد')}</button></div></div>
          <div id="hm-ptable">${projectsTable()}</div></section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Task Board', 'لوحة المهام')}</h2><div class="sub">${t('Manage tasks across different stages', 'إدارة المهام عبر المراحل المختلفة')}</div></div><button class="btn btn-dark btn-sm" data-act="new-task">${ic('plus', 14)}${t('Add Task', 'إضافة مهمة')}</button></div>
          <div class="hm-strip">${['Backlog', 'To Do', 'In Progress', 'In Review', 'Blocked'].map((s) => boardCol(s)).join('')}</div></section>
      </div>
      <div class="col" style="gap:16px;min-width:0">
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Calendar', 'التقويم')}</h2><div class="sub">${t('View tasks and project deadlines', 'عرض المهام ومواعيد المشاريع')}</div></div><button class="btn btn-dark btn-sm" data-act="add-event">${ic('plus', 14)}${t('Add Event', 'إضافة حدث')}</button></div><div id="hm-mc">${miniCal()}</div></section>
        ${ui.card(t('Approval queue', 'قائمة الموافقات'), `<div id="hm-aq">${approvalQueue()}</div>`, { sub: t('Waiting for a decision', 'بانتظار قرار'), actions: `<a class="btn btn-sm" href="#/approvals/inbox">${t('Inbox', 'الوارد')}</a>` })}
        ${overloadCard()}
        ${ui.card(t('Upcoming milestones', 'المعالم القادمة'), milestoneList(), { actions: `<a class="btn btn-sm btn-ghost" href="#/projects">${t('All projects', 'كل المشاريع')}</a>` })}
      </div>
    </div></div>`;
}
function projectsTable() {
  const rows = D.projects.filter((p) => ['Active', 'On Hold', 'Delivered', 'Draft'].includes(p.status)).map((p) => {
    const pr = progOf(p), soon = diffDays(p.target, TODAY);
    return `<tr><td><a href="#${projUrl(p.id)}" class="hm-pn"><b>${esc(T(p.name))}</b><span class="muted">${esc(T(D.user(p.owner).name))} · ${esc(T(p.client))}</span></a></td>
      <td>${ui.status(p.health === 'At Risk' && p.status === 'Active' ? 'At Risk' : p.status)}</td>
      <td><div class="hm-prog"><div class="progress"><span style="width:${pr * 100}%"></span></div><span class="num">${fmt.pct(pr)}</span></div></td>
      <td>${ui.priority(PRIO[p.id] || 'Normal')}</td>
      <td class="hm-dl ${soon < 14 && p.status === 'Active' ? 'soon' : ''}">${ic('calendar', 14)} ${fd(p.target)}</td>
      <td><a class="btn btn-ghost btn-sm" href="#${projUrl(p.id)}">${t('View', 'عرض')}${ic('chevRight', 14, 'class="flip"')}</a></td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="table hm-table"><thead><tr><th>${t('Project', 'المشروع')}</th><th>${t('Status', 'الحالة')}</th><th>${t('Progress', 'التقدم')}</th><th>${t('Priority', 'الأولوية')}</th><th>${t('Deadline', 'الموعد')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function boardCol(s) {
  const list = D.tasks.filter((x) => x.status === s);
  return `<div class="column hm-col"><div class="column-head"><span>${sl(s)} <span class="badge">${fmt.num(list.length)}</span></span></div>
    ${list.slice(0, 3).map((x) => `<article class="task-card hm-bcard" style="cursor:default"><div class="row between" style="align-items:flex-start"><a href="#/tasks/${x.id}" class="hm-bt">${esc(tkTitle(x))}</a><button class="btn btn-ghost btn-sm btn-icon" data-status-menu="${x.id}" aria-label="${t('Move', 'نقل')} ${x.key}" aria-haspopup="menu">${ic('more', 16)}</button></div>
      <div class="muted" style="font-size:12px">${esc(T(D.project(x.project).name))}</div>
      <div class="row between">${ui.priority(x.priority)}<span class="row" style="gap:6px">${x.due ? `<span class="muted" style="font-size:12px">${fd(x.due)}</span>` : ''}${x.assignees.length ? ui.avatars(x.assignees, 'sm', 2) : ''}</span></div></article>`).join('') || `<div class="muted" style="padding:14px;text-align:center;font-size:13px">${t('No tasks', 'لا مهام')}</div>`}
    ${list.length > 3 ? `<a class="muted" href="#/tasks" style="font-size:12px;padding:4px 8px">+${fmt.num(list.length - 3)} ${t('more', 'أخرى')}</a>` : ''}</div>`;
}
function dowNames() { return Array.from({ length: 7 }, (_, i) => fd(addDays('2026-12-06', i), { weekday: 'short' })); }
function monthDays(y, m) { const f = new Date(Date.UTC(y, m, 1)), s = addDays(f.toISOString().slice(0, 10), -f.getUTCDay()); return Array.from({ length: 42 }, (_, i) => addDays(s, i)); }
function miniCal() {
  const items = calItems(persona().id, { tasks: 1, milestones: 1, posts: 1, events: 1 }, true);
  const by = {}; items.forEach((i) => (by[i.date] = by[i.date] || []).push(i));
  const days = monthDays(MC.y, MC.m), title = fd(`${MC.y}-${String(MC.m + 1).padStart(2, '0')}-01`, { month: 'long', year: 'numeric' });
  const selItems = by[MC.sel] || [];
  return `<div class="hm-mc"><div class="row between" style="margin-bottom:10px"><b>${title}</b><div class="row" style="gap:4px"><button class="btn btn-sm btn-icon" data-mc="-1" aria-label="${t('Previous month', 'الشهر السابق')}">${ic('chevLeft', 15, 'class="flip"')}</button><button class="btn btn-sm btn-icon" data-mc="1" aria-label="${t('Next month', 'الشهر التالي')}">${ic('chevRight', 15, 'class="flip"')}</button></div></div>
    <div class="hm-mcg" role="grid" aria-label="${title}">${dowNames().map((d) => `<div class="hm-dow" role="columnheader">${d}</div>`).join('')}
    ${days.map((d) => { const out = Number(d.slice(5, 7)) - 1 !== MC.m, n = (by[d] || []).length; return `<button class="hm-mcd ${out ? 'out' : ''} ${d === TODAY ? 'today' : ''} ${d === MC.sel ? 'sel' : ''}" role="gridcell" data-mcday="${d}" aria-label="${fd(d, { dateStyle: 'full' })}${n ? ', ' + n + ' ' + t('items', 'عناصر') : ''}" aria-pressed="${d === MC.sel}"><span>${fmt.num(Number(d.slice(8)))}</span>${n ? `<i class="hm-pip"></i>` : ''}</button>`; }).join('')}</div>
    <div class="hm-mc-sel"><div class="eyebrow" style="margin-bottom:6px">${fd(MC.sel, { weekday: 'long', month: 'short', day: 'numeric' })}</div>${selItems.length ? dayList(selItems.sort((a, b) => (a.time || '99').localeCompare(b.time || '99'))) : `<div class="muted" style="font-size:13px">${t('Nothing scheduled this day.', 'لا شيء مجدول في هذا اليوم.')}</div>`}</div></div>`;
}
function canDecide(a) { return P.state.role === 'owner' || a.stepAssignees.includes(persona().id); }
function approvalQueue() {
  const pend = D.approvals.filter((a) => a.status === 'Pending');
  if (!pend.length) return ui.empty(t('Queue is empty', 'القائمة فارغة'), '', '', 'check');
  return `<ul class="hm-aq">${pend.map((a) => `<li><div class="hm-aq-main"><a href="#/approvals/requests/${a.id}"><b>${esc(T(a.title))}</b></a>
    <div class="muted" style="font-size:12px">${esc(nm(a.requester))} · ${t('due', 'الموعد')} ${fmt.rel(a.due)} ${a.escalated ? ui.badge(t('Escalated', 'مصعّدة'), 'red') : ''}</div>
    ${!canDecide(a) ? `<div class="hint">${t('Assigned to', 'مسندة إلى')} ${esc(nm(a.stepAssignees[0]))}</div>` : ''}</div>
    ${canDecide(a) ? `<div class="row" style="gap:6px"><button class="btn btn-sm btn-dark" data-aq="approve" data-id="${a.id}">${t('Approve', 'موافقة')}</button><button class="btn btn-sm" data-aq="changes" data-id="${a.id}">${t('Changes', 'تعديلات')}</button></div>` : ''}</li>`).join('')}</ul>`;
}
function overloadList() {
  const out = [];
  D.workload.forEach((w) => w.weeks.slice(0, 2).forEach(([av, as], i) => { if (as > av) out.push({ u: w.user, wk: i, av, as, pct: av ? as / av : 9.99 }); }));
  return out.sort((a, b) => b.pct - a.pct).slice(0, 4);
}
function overloadCard() {
  const l = overloadList();
  return ui.card(t('Overload alert', 'تنبيه ازدحام العمل'), l.length ? `<div class="banner warn" style="margin-bottom:12px">${ic('alert', 16)}<div>${t(`${l.length} people are assigned more than their available time in the next 2 weeks.`, `${fmt.num(l.length)} أشخاص مسند إليهم أكثر من وقتهم المتاح خلال أسبوعين.`)}</div></div>
    <ul class="hm-ol">${l.map((x) => `<li>${ui.avatar(x.u, 'sm')}<div style="flex:1;min-width:0"><b>${esc(nm(x.u))}</b><div class="muted" style="font-size:12px">${T(D.weeks[x.wk])} · ${hrs(x.as)} / ${hrs(x.av)}</div></div><span class="badge b-red">${x.av ? fmt.pct(x.pct) : t('No capacity', 'بلا سعة')}</span></li>`).join('')}</ul>
    <a class="btn btn-sm hm-block" style="margin-top:10px" href="#/workload">${t('Rebalance in workload view', 'إعادة التوزيع في عرض الأحمال')}</a>` : ui.empty(t('No one is overloaded', 'لا أحد فوق طاقته'), '', '', 'check'));
}
function milestoneList() {
  const ms = D.milestones.filter((m) => !m.done).sort((a, b) => a.due.localeCompare(b.due));
  return `<ul class="hm-ms">${ms.map((m) => { const d = diffDays(m.due, TODAY); return `<li><span class="hm-dot ${m.status === 'At Risk' ? 'red' : 'violet'}">${ic('flag', 13)}</span><div style="flex:1;min-width:0"><a href="#${projUrl(m.project)}"><b>${esc(T(m.name))}</b></a><div class="muted" style="font-size:12px">${esc(T(D.project(m.project).name))}</div></div><div style="text-align:end"><div style="font-size:12.5px">${fd(m.due)}</div><div class="${d < 0 ? 'hm-red' : 'muted'}" style="font-size:11.5px">${d < 0 ? t(`${-d}d late`, `متأخر ${fmt.num(-d)} يوم`) : t(`in ${d}d`, `بعد ${fmt.num(d)} يوم`)}</div></div></li>`; }).join('')}</ul>`;
}
function mgrMount(el) {
  const again = () => P.render();
  wireTaskMenus(el, again);
  el.addEventListener('change', (e) => { const s = e.target.closest('[data-seg="period"]'); if (s) { P.setQuery({ period: e.detail === 'today' ? '' : e.detail }); P.render(); } });
  P.on(el, 'click', '[data-mc]', (e, b) => { MC.m += Number(b.dataset.mc); if (MC.m < 0) { MC.m = 11; MC.y--; } if (MC.m > 11) { MC.m = 0; MC.y++; } P.$('#hm-mc', el).innerHTML = miniCal(); });
  P.on(el, 'click', '[data-mcday]', (e, b) => { MC.sel = b.dataset.mcday; P.$('#hm-mc', el).innerHTML = miniCal(); const n = P.$(`[data-mcday="${MC.sel}"]`, el); n && n.focus(); });
  P.on(el, 'click', '[data-act]', (e, b) => {
    const a = b.dataset.act;
    if (a === 'new-project') projectModal(again);
    else if (a === 'new-task') taskModal(again);
    else if (a === 'add-event') eventModal(() => { P.$('#hm-mc', el).innerHTML = miniCal(); });
  });
  P.on(el, 'click', '[data-aq]', (e, b) => {
    const a = D.approvals.find((x) => x.id === b.dataset.id);
    if (b.dataset.aq === 'approve') { a.status = 'Approved'; a.version++; P.toast(t('Approved: ', 'تمت الموافقة: ') + T(a.title), { tone: 'green' }); P.$('#hm-aq', el).innerHTML = approvalQueue(); }
    else reasonModal(a, () => { P.$('#hm-aq', el).innerHTML = approvalQueue(); });
  });
}
function reasonModal(a, done) {
  P.modal({
    title: t('Request changes', 'طلب تعديلات'),
    body: `<p class="muted" style="margin:0 0 12px">${esc(T(a.title))}</p>${ui.field(t('Reason (shown to the requester)', 'السبب (يظهر لمقدّم الطلب)'), '<textarea class="textarea" id="hm-rs"></textarea>', { req: true, id: 'hm-rs' })}<div id="hm-rs-err"></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Send back', 'إعادة للمقدّم')}</button>`,
    onMount: (el, close) => P.$('[data-ok]', el).onclick = () => {
      if (!P.$('#hm-rs', el).value.trim()) { P.$('#hm-rs', el).setAttribute('aria-invalid', 'true'); P.$('#hm-rs-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('A reason is required.', 'السبب مطلوب.')}</div>`; return; }
      a.status = 'Changes Requested'; a.version++; close(); P.toast(t('Sent back for changes', 'أُعيد للتعديل'), { tone: 'amber', icon: 'edit' }); done();
    },
  });
}
function projectModal(done) {
  const v = { owner: persona().id };
  P.modal({
    title: t('Create project', 'إنشاء مشروع'),
    body: `<div class="stack">${ui.field(t('Project name', 'اسم المشروع'), '<input class="input" id="hm-pn" placeholder="' + t('e.g. Loyalty app', 'مثال: تطبيق الولاء') + '">', { req: true, id: 'hm-pn' })}<div id="hm-pn-err"></div>
      <div class="form-grid">${ui.field(t('Client', 'العميل'), '<input class="input" id="hm-pc" placeholder="Atlas Retail">')}${ui.field(t('Owner', 'المسؤول'), `<div class="x-combobox" data-name="owner" data-source="users" data-value="${v.owner}"></div>`)}
      ${ui.field(t('Start', 'البداية'), '<div class="x-date" data-name="start" data-value="2026-12-14"></div>')}${ui.field(t('Target date', 'الموعد المستهدف'), '<div class="x-date" data-name="target" data-value="2027-03-01"></div>')}</div>
      ${ui.field(t('Budget (EGP)', 'الميزانية (ج.م)'), '<div class="x-money" data-name="budget" data-value="0" data-currency="EGP"></div>')}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Create project', 'إنشاء المشروع')}</button>`,
    onMount: (el, close) => {
      el.addEventListener('change', (e) => { const c = e.target.closest('[data-name]'); if (c) v[c.dataset.name] = e.detail; });
      P.$('[data-ok]', el).onclick = () => {
        const n = P.$('#hm-pn', el).value.trim();
        if (!n) { P.$('#hm-pn', el).setAttribute('aria-invalid', 'true'); P.$('#hm-pn-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Project name is required.', 'اسم المشروع مطلوب.')}</div>`; return; }
        const id = 'p' + (D.projects.length + 1), c = P.$('#hm-pc', el).value.trim() || 'Internal';
        D.projects.push({ id, code: n.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'NEW', name: [n, n], client: [c, c], owner: v.owner || 'u1', dept: 'd1', status: 'Draft', health: 'On Track', start: v.start || '2026-12-14', target: v.target || '2027-03-01', budget: Number(v.budget) || 0, spent: 0, currency: 'EGP', members: [v.owner || 'u1'], visibility: 'members', objective: ['', ''] });
        PROG[id] = 0; PRIO[id] = 'Normal'; close(); P.toast(t(`Project “${n}” created as Draft`, `تم إنشاء المشروع "${n}" كمسودة`), { tone: 'green' }); done();
      };
    },
  });
}
function taskModal(done) {
  const v = { project: 'p1', priority: 'Normal', assignee: '', due: '' };
  P.modal({
    title: t('Add task', 'إضافة مهمة'),
    body: `<div class="stack">${ui.field(t('Title', 'العنوان'), '<input class="input" id="hm-tt">', { req: true, id: 'hm-tt' })}<div id="hm-tt-err"></div>
      <div class="form-grid">${ui.field(t('Project', 'المشروع'), `<div class="x-select" data-name="project" data-value="p1" data-options='${opts(D.projects.filter((p) => p.status !== 'Delivered').map((p) => [p.id, p.name[0], p.name[1]]))}'></div>`)}
      ${ui.field(t('Priority', 'الأولوية'), `<div class="x-select" data-name="priority" data-value="Normal" data-options='${opts([['Low', 'Low', 'منخفضة'], ['Normal', 'Normal', 'عادية'], ['High', 'High', 'عالية'], ['Urgent', 'Urgent', 'عاجلة']])}'></div>`)}
      ${ui.field(t('Assignee', 'المنفّذ'), '<div class="x-combobox" data-name="assignee" data-source="users"></div>')}${ui.field(t('Due date', 'الموعد'), '<div class="x-date" data-name="due"></div>')}</div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Add task', 'إضافة')}</button>`,
    onMount: (el, close) => {
      el.addEventListener('change', (e) => { const c = e.target.closest('[data-name]'); if (c) v[c.dataset.name] = e.detail; });
      P.$('[data-ok]', el).onclick = () => {
        const n = P.$('#hm-tt', el).value.trim();
        if (!n) { P.$('#hm-tt', el).setAttribute('aria-invalid', 'true'); P.$('#hm-tt-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Title is required.', 'العنوان مطلوب.')}</div>`; return; }
        const p = D.project(v.project), cnt = D.tasks.filter((x) => x.project === p.id).length + 1;
        D.tasks.push({ id: 't' + P.uid('').slice(1), key: `${p.code}-${p.id.slice(1)}${String(cnt).padStart(2, '0')}`, project: p.id, title: [n, n], status: 'Backlog', priority: v.priority, assignees: v.assignee ? [v.assignee] : [], reviewer: null, approver: null, start: null, due: v.due || null, estimate: 0, logged: 0, version: 1, tags: [], phase: null, parent: null });
        close(); P.toast(t('Task added to Backlog', 'تمت إضافة المهمة إلى المتأخرات'), { tone: 'green' }); done();
      };
    },
  });
}
function eventModal(done) {
  const v = { date: TODAY, time: '09:00' };
  P.modal({
    title: t('Add event', 'إضافة حدث'),
    body: `<div class="stack">${ui.field(t('Title', 'العنوان'), '<input class="input" id="hm-et">', { req: true, id: 'hm-et' })}<div id="hm-et-err"></div>
      <div class="form-grid">${ui.field(t('Date', 'التاريخ'), `<div class="x-date" data-name="date" data-value="${MC.sel || TODAY}"></div>`)}${ui.field(t('Time', 'الوقت'), '<div class="x-time" data-name="time" data-value="09:00"></div>')}</div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Add event', 'إضافة')}</button>`,
    onMount: (el, close) => {
      v.date = MC.sel || TODAY;
      el.addEventListener('change', (e) => { const c = e.target.closest('[data-name]'); if (c) v[c.dataset.name] = e.detail; });
      P.$('[data-ok]', el).onclick = () => {
        const n = P.$('#hm-et', el).value.trim();
        if (!n) { P.$('#hm-et', el).setAttribute('aria-invalid', 'true'); P.$('#hm-et-err', el).innerHTML = `<div class="error-text" role="alert">${ic('alert', 12)}${t('Title is required.', 'العنوان مطلوب.')}</div>`; return; }
        EVENTS.push({ id: P.uid('e'), date: String(v.date).slice(0, 10), time: v.time || '09:00', title: [n, n] });
        close(); P.toast(t('Event added to your calendar', 'تمت إضافة الحدث إلى تقويمك'), { tone: 'green', icon: 'calendar' }); done();
      };
    },
  });
}

/* ---------- Executive home ---------- */
const RF = { at: P.now().getTime() };
const PER = [['7d', '7 days', '7 أيام'], ['30d', '30 days', '30 يومًا'], ['90d', '90 days', '90 يومًا'], ['ytd', 'Year to date', 'منذ بداية العام']];
const DEFS = {
  active: ['Projects with status Active. “At risk” = health flagged At Risk.', 'مشاريع حالتها نشط. "في خطر" = الصحة موسومة في خطر.'],
  overdue: ['Open tasks whose due date is before today. Excludes Completed, Cancelled and tasks with no due date.', 'مهام مفتوحة موعدها قبل اليوم. تستثني المكتملة والملغاة والمهام بلا موعد.'],
  done: ['Tasks and milestones completed inside the selected period.', 'مهام ومعالم اكتملت ضمن الفترة المختارة.'],
  ontime: ['Deliverables completed on or before their due date ÷ all deliverables completed in the period. Shown with the sample size.', 'مخرجات اكتملت في موعدها أو قبله ÷ كل المخرجات المكتملة في الفترة. مع حجم العينة.'],
  appr: ['Approval requests waiting for a decision. Age = days since created; escalated = past SLA and routed up.', 'طلبات موافقة بانتظار قرار. العمر = الأيام منذ الإنشاء؛ المصعّدة = تجاوزت المهلة وحُوّلت للأعلى.'],
  load: ['Assigned minutes ÷ available minutes (after leave and holidays), all active members.', 'الدقائق المسندة ÷ الدقائق المتاحة (بعد الإجازات والعطلات) لكل الأعضاء النشطين.'],
  bud: ['Variance = spent − (budget × progress). Positive = overspending. Each currency is reported separately and never converted or summed.', 'الفرق = المصروف − (الميزانية × التقدم). الموجب = إنفاق زائد. كل عملة تُعرض منفصلة ولا تُحوَّل ولا تُجمع.'],
};
function periodStart(p) { return p === 'ytd' ? '2026-01-01' : addDays(TODAY, -({ '7d': 7, '30d': 30, '90d': 90 }[p] || 30)); }
function execData(p) {
  const from = periodStart(p), hist = HIST.filter((h) => h[0] >= from && h[0] <= TODAY), on = hist.filter((h) => h[0] <= h[1]);
  const pend = D.approvals.filter((a) => a.status === 'Pending');
  return { from, hist, on, pend, active: D.projects.filter((x) => x.status === 'Active'), overdue: D.tasks.filter((x) => isOpen(x) && x.due && x.due < TODAY), ages: pend.map((a) => diffDays(TODAY, a.created.slice(0, 10))) };
}
function variance(p) { return p.spent - p.budget * (progOf(p)); }
function exceptions() {
  const out = [];
  D.milestones.filter((m) => !m.done && m.due < TODAY).forEach((m) => out.push({ tone: 'red', icon: 'flag', kind: t('Overdue milestone', 'معلم متأخر'), title: T(m.name), detail: `${T(D.project(m.project).name)} · ${t(`${diffDays(TODAY, m.due)} days late (baseline ${fd(m.baseline)})`, `متأخر ${fmt.num(diffDays(TODAY, m.due))} أيام (الأساس ${fd(m.baseline)})`)}`, href: projUrl(m.project) }));
  D.approvals.filter((a) => a.status === 'Pending' && a.escalated).forEach((a) => out.push({ tone: 'red', icon: 'alert', kind: t('Escalated approval', 'موافقة مصعّدة'), title: T(a.title), detail: `${t('Waiting', 'منتظرة')} ${diffDays(TODAY, a.created.slice(0, 10))} ${t('days', 'أيام')} · ${t('assigned to', 'مسندة إلى')} ${nm(a.stepAssignees[0])}${a.amount ? ' · ' + fmt.money(a.amount, 'EGP') : ''}`, href: '/approvals/requests/' + a.id }));
  D.projects.filter((p) => p.budget && p.currency && variance(p) > 0.1 * p.budget).forEach((p) => out.push({ tone: 'amber', icon: 'dollar', kind: t('Budget variance', 'انحراف الميزانية'), title: T(p.name), detail: t(`Over by ${fmt.money(variance(p), p.currency)} against progress (${fmt.pct(progOf(p))} done, ${fmt.pct(p.spent / p.budget)} spent)`, `تجاوز بمقدار ${fmt.money(variance(p), p.currency)} مقابل التقدم (${fmt.pct(progOf(p))} منجز، ${fmt.pct(p.spent / p.budget)} مصروف)`), href: projUrl(p.id) }));
  D.projects.filter((p) => p.health === 'At Risk' && p.status === 'Active').forEach((p) => out.push({ tone: 'amber', icon: 'target', kind: t('At-risk project', 'مشروع في خطر'), title: T(p.name), detail: `${T(p.client)} · ${t('target', 'الموعد')} ${fd(p.target)}`, href: projUrl(p.id) }));
  return out;
}
function metric(key, label, icon, valueHTML, body) {
  return `<section class="card hm-metric"><div class="row between"><div class="kpi"><div class="label">${ic(icon, 15)}${label}</div></div><button class="hm-info" data-def="${key}" aria-label="${t('Definition of', 'تعريف')} ${label}">${ic('info', 15)}</button></div><div class="hm-mv">${valueHTML}</div>${body}</section>`;
}
function execHome(q) {
  const period = PER.some((x) => x[0] === q.period) ? q.period : '30d', d = execData(period), me = persona();
  const rate = d.hist.length ? d.on.length / d.hist.length : 0;
  const ex = exceptions();
  const rfd = new Date(RF.at);
  const maxAge = Math.max(0, ...d.ages), esc2 = d.pend.filter((a) => a.escalated).length;
  const wk = [0, 1, 2, 3].map((i) => ({ av: sum(D.workload.map((w) => w.weeks[i][0])), as: sum(D.workload.map((w) => w.weeks[i][1])) }));
  const egp = D.projects.filter((p) => p.currency === 'EGP' && p.budget > 0);
  return `<div class="hm-pg hm-exec">
    <div class="hm-head"><div><h1>${t('Executive overview', 'نظرة تنفيذية')}</h1><p class="muted">${t('Welcome back', 'أهلًا بعودتك')}, ${esc(first(me.id))}. ${t('Only records you are authorized to view are included.', 'تشمل فقط السجلات المصرّح لك بعرضها.')}</p></div>
      <div class="row wrap"><label class="hm-per"><span class="muted">${t('Period', 'الفترة')}</span><div class="x-select" data-name="period" data-value="${period}" data-options='${opts(PER)}'></div></label>
        <div class="hm-fresh"><span class="muted">${t('Data refreshed at', 'آخر تحديث للبيانات')}</span> <time datetime="${rfd.toISOString()}" id="hm-rf">${fd(rfd, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} UTC</time><button class="btn btn-sm btn-icon btn-ghost" data-act="refresh" aria-label="${t('Refresh data', 'تحديث البيانات')}">${ic('refresh', 15)}</button></div></div></div>
    <section class="card"><div class="card-head"><div><h2 class="h3">${t('Needs your attention', 'تحتاج انتباهك')}</h2><div class="sub">${t('Exceptions only — each opens the authorized record', 'الاستثناءات فقط — كل عنصر يفتح السجل المصرّح به')}</div></div><div class="row wrap">${ui.stateSwitcher('hm-exc')}${ui.badge(fmt.num(ex.length), ex.length ? 'red' : 'green')}</div></div>
      <div id="hm-exc">${ex.length ? `<ul class="hm-ex">${ex.map((x) => `<li><a href="#${x.href}" class="hm-exrow"><span class="hm-dot ${x.tone}">${ic(x.icon, 15)}</span><span class="hm-ex-main"><span class="eyebrow">${x.kind}</span><b>${esc(x.title)}</b><span class="muted">${esc(x.detail)}</span></span>${ic('chevRight', 16, 'class="flip muted"')}</a></li>`).join('')}</ul>` : ui.empty(t('No exceptions', 'لا استثناءات'), t('Everything is within tolerance.', 'كل شيء ضمن الحدود.'), '', 'check')}</div></section>
    <div class="grid g3 mt hm-metrics">
      ${metric('active', t('Active projects', 'المشاريع النشطة'), 'folder', fmt.num(d.active.length), `<div class="hm-ms2"><span>${ui.badge(fmt.num(d.active.filter((x) => x.health === 'At Risk').length) + ' ' + t('at risk', 'في خطر'), 'red')}</span><span class="muted">${t('of', 'من')} ${fmt.num(D.projects.length)} ${t('total', 'إجمالي')}</span></div>`)}
      ${metric('overdue', t('Overdue tasks', 'مهام متأخرة'), 'alert', `<span class="${d.overdue.length ? 'hm-red' : ''}">${fmt.num(d.overdue.length)}</span>`, `<div class="muted hm-ms2">${t('Excludes cancelled and tasks without a due date', 'يستثني الملغاة والمهام بلا موعد')}</div>`)}
      ${metric('done', t('Completed in period', 'مكتملة في الفترة'), 'checkSquare', fmt.num(d.hist.length), `<div class="muted hm-ms2">${t('Tasks & milestones since', 'مهام ومعالم منذ')} ${fd(d.from)}</div>`)}
      ${metric('ontime', t('On-time delivery', 'التسليم في الموعد'), 'target', d.hist.length ? fmt.pct(rate) : '—', `<div class="hm-ms2"><b class="num">${fmt.num(d.on.length)} / ${fmt.num(d.hist.length)}</b> <span class="muted">${t('on time', 'في الموعد')} · ${t('sample size', 'حجم العينة')} n=${fmt.num(d.hist.length)}</span>${d.hist.length < 10 ? ' ' + ui.badge(t('Low sample', 'عينة صغيرة'), 'amber') : ''}</div>${ui.progress(rate, true)}`)}
      ${metric('appr', t('Pending approvals', 'موافقات معلقة'), 'approve', fmt.num(d.pend.length), `<div class="hm-ms2"><span class="muted">${t('Oldest', 'الأقدم')}: <b class="num">${fmt.num(maxAge)} ${t('days', 'أيام')}</b></span> ${esc2 ? ui.badge(fmt.num(esc2) + ' ' + t('escalated', 'مصعّدة'), 'red') : ''}</div>`)}
      ${metric('load', t('Workload (this week)', 'عبء العمل (هذا الأسبوع)'), 'users', fmt.pct(wk[0].as / wk[0].av), `<div class="hm-ms2"><span class="muted">${t('Assigned', 'مسندة')} <b class="num">${hrs(wk[0].as)}</b> ${t('of', 'من')} <b class="num">${hrs(wk[0].av)}</b> ${t('available', 'متاحة')}</span></div>${ui.progress(Math.min(1, wk[0].as / wk[0].av), false)}`)}
    </div>
    <div class="grid g2 mt">
      ${ui.card(t('Workload: available vs assigned', 'العبء: المتاح مقابل المسند'), `<div class="hm-chart">${wlChart(wk)}</div><div class="hm-legend"><span><i style="background:var(--line-2)"></i>${t('Available', 'متاح')}</span><span><i style="background:var(--brand)"></i>${t('Assigned', 'مسند')}</span><span><i style="background:var(--red)"></i>${t('Over capacity', 'فوق السعة')}</span></div>`, { sub: t('Next 4 weeks, hours', 'الأسابيع الأربعة القادمة، بالساعات') })}
      ${ui.card(t('On-time delivery by month', 'التسليم في الموعد حسب الشهر'), `<div class="hm-chart">${trendChart()}</div><div class="hm-legend"><span><i style="background:var(--brand)"></i>${t('On-time rate', 'نسبة الالتزام')}</span><span><i class="dash"></i>${t('Target 90%', 'الهدف 90%')}</span></div>`, { sub: t('Labels show n = deliverables in that month', 'التسميات تعرض n = عدد المخرجات في الشهر') })}
    </div>
    <div class="grid g2 mt">
      <section class="card"><div class="card-head"><div><h2 class="h3">${t('Budget variance — EGP', 'انحراف الميزانية — ج.م')}</h2><div class="sub">${t('Spent − budget × progress', 'المصروف − الميزانية × التقدم')}</div></div><button class="hm-info" data-def="bud" aria-label="${t('Definition', 'تعريف')}">${ic('info', 15)}</button></div>
        ${varBars(egp.map((p) => ({ name: T(p.name), v: variance(p), cur: 'EGP' })), 'EGP')}</section>
      <section class="card"><div class="card-head"><div><h2 class="h3">${t('Budget variance — SAR', 'انحراف الميزانية — ريال')}</h2><div class="sub">${t('Atlas Retail Group · never converted to EGP', 'مجموعة أطلس · لا تُحوَّل إلى ج.م')}</div></div><button class="hm-info" data-def="bud" aria-label="${t('Definition', 'تعريف')}">${ic('info', 15)}</button></div>
        ${varBars(SAR_PORTFOLIO.map((p) => ({ name: T(p.name), v: p.spent - p.budget * p.progress, cur: 'SAR' })), 'SAR')}</section>
    </div>
    <div class="grid g2 mt">
      ${ui.card(t('Portfolio by status', 'المحفظة حسب الحالة'), donut(), { sub: t('Number of projects', 'عدد المشاريع') })}
      ${ui.card(t('Upcoming milestones', 'المعالم القادمة'), milestoneList(), { actions: `<a class="btn btn-sm btn-ghost" href="#/projects">${t('All projects', 'كل المشاريع')}</a>` })}
    </div></div>`;
}
function wlChart(wk) {
  const W = 420, H = 200, pl = 34, pb = 28, pt = 14, max = Math.max(...wk.flatMap((x) => [x.av, x.as])) * 1.12, gw = (W - pl) / wk.length, ih = H - pb - pt;
  const y = (v) => pt + ih - (v / max) * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('Workload available versus assigned hours per week', 'ساعات العمل المتاحة مقابل المسندة لكل أسبوع')}">`;
  for (let i = 0; i <= 4; i++) { const v = (max / 4) * i, yy = y(v); s += `<line x1="${pl}" x2="${W}" y1="${yy}" y2="${yy}" style="stroke:var(--line)" stroke-width="1"/><text x="${pl - 6}" y="${yy + 3.5}" text-anchor="end" font-size="10" style="fill:var(--muted)">${Math.round(v / 60)}</text>`; }
  wk.forEach((w, i) => {
    const x0 = pl + i * gw + gw * 0.16, bw = gw * 0.32, over = w.as > w.av;
    s += `<rect x="${x0}" y="${y(w.av)}" width="${bw}" height="${pt + ih - y(w.av)}" rx="5" style="fill:var(--line-2)"/><rect x="${x0 + bw + 4}" y="${y(w.as)}" width="${bw}" height="${pt + ih - y(w.as)}" rx="5" style="fill:var(${over ? '--red' : '--brand'})"/>`
      + `<text x="${x0 + bw}" y="${H - 9}" text-anchor="middle" font-size="11" style="fill:var(--muted)">${T(D.weeks[i])}</text>`
      + `<text x="${x0 + bw + 4 + bw / 2}" y="${y(w.as) - 5}" text-anchor="middle" font-size="10" font-weight="600" style="fill:var(--ink)">${fmt.pct(w.av ? w.as / w.av : 0)}</text>`;
  });
  return s + '</svg>';
}
function trendChart() {
  const months = {}; HIST.forEach((h) => { const k = h[0].slice(0, 7); (months[k] = months[k] || []).push(h); });
  const pts = Object.keys(months).sort().slice(-6).map((k) => ({ k, n: months[k].length, r: months[k].filter((h) => h[0] <= h[1]).length / months[k].length }));
  const W = 420, H = 200, pl = 34, pb = 30, pt = 18, iw = W - pl - 14, ih = H - pb - pt, x = (i) => pl + 14 + (iw - 28) * (pts.length > 1 ? i / (pts.length - 1) : 0.5), y = (v) => pt + ih - v * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('On-time delivery rate by month', 'نسبة التسليم في الموعد حسب الشهر')}">`;
  [0, 0.25, 0.5, 0.75, 1].forEach((v) => { s += `<line x1="${pl}" x2="${W}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--line)"/><text x="${pl - 6}" y="${y(v) + 3.5}" text-anchor="end" font-size="10" style="fill:var(--muted)">${Math.round(v * 100)}%</text>`; });
  s += `<line x1="${pl}" x2="${W}" y1="${y(0.9)}" y2="${y(0.9)}" stroke-dasharray="5 4" style="stroke:var(--green)"/>`;
  s += `<polyline fill="none" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" style="stroke:var(--brand)" points="${pts.map((p, i) => x(i) + ',' + y(p.r)).join(' ')}"/>`;
  pts.forEach((p, i) => { s += `<circle cx="${x(i)}" cy="${y(p.r)}" r="4.5" style="fill:var(--surface);stroke:var(--brand)" stroke-width="2"/><text x="${x(i)}" y="${y(p.r) - 10}" text-anchor="middle" font-size="10" font-weight="600" style="fill:var(--ink)">${Math.round(p.r * 100)}%</text><text x="${x(i)}" y="${H - 14}" text-anchor="middle" font-size="10.5" style="fill:var(--muted)">${fd(p.k + '-01', { month: 'short' })}</text><text x="${x(i)}" y="${H - 2}" text-anchor="middle" font-size="9" style="fill:var(--faint)">n=${p.n}</text>`; });
  return s + '</svg>';
}
function varBars(rows, cur) {
  if (!rows.length) return ui.empty(t('No budgets', 'لا ميزانيات'), '', '', 'dollar');
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1), tot = sum(rows.map((r) => r.v));
  return `<ul class="hm-vb">${rows.map((r) => { const w = Math.abs(r.v) / max * 50; return `<li><div class="row between" style="font-size:13px"><span>${esc(r.name)}</span><b class="num ${r.v > 0 ? 'hm-red' : 'hm-green'}">${r.v > 0 ? '+' : '−'}${fmt.money(Math.abs(r.v), cur)}</b></div>
    <svg viewBox="0 0 200 10" preserveAspectRatio="none" class="hm-vbar" role="img" aria-label="${r.v > 0 ? t('Over budget', 'فوق الميزانية') : t('Under budget', 'تحت الميزانية')} ${fmt.money(Math.abs(r.v), cur)}"><rect x="0" y="3" width="200" height="4" rx="2" style="fill:var(--surface-3)"/><line x1="100" x2="100" y1="0" y2="10" style="stroke:var(--faint)"/><rect x="${r.v > 0 ? 100 : 100 - w * 2}" y="1" width="${w * 2}" height="8" rx="3" style="fill:var(${r.v > 0 ? '--red' : '--green'})"/></svg></li>`; }).join('')}</ul>
    <div class="divider" style="margin:10px 0"></div><div class="row between"><span class="muted">${t('Net variance', 'صافي الانحراف')} (${cur})</span><b class="num ${tot > 0 ? 'hm-red' : 'hm-green'}">${tot > 0 ? '+' : '−'}${fmt.money(Math.abs(tot), cur)}</b></div>`;
}
function donut() {
  const known = ['Active', 'On Hold', 'Delivered', 'Draft'], segs = [['Active', 'var(--brand)'], ['On Hold', 'var(--amber)'], ['Delivered', 'var(--green)'], ['Draft', 'var(--faint)'], ['Archived', 'var(--line-2)']].map(([s, c]) => ({ s, c, n: D.projects.filter((p) => (s === 'Archived' ? !known.includes(p.status) : p.status === s)).length })).filter((x) => x.n || known.includes(x.s));
  const tot = sum(segs.map((x) => x.n)) || 1, C = 2 * Math.PI * 40; let off = 0;
  const arcs = segs.map((x) => { const l = (x.n / tot) * C, a = `<circle r="40" cx="60" cy="60" fill="none" stroke-width="16" style="stroke:${x.c}" stroke-dasharray="${l} ${C - l}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"/>`; off += l; return a; }).join('');
  return `<div class="hm-donut"><svg viewBox="0 0 120 120" role="img" aria-label="${t('Projects by status', 'المشاريع حسب الحالة')}"><circle r="40" cx="60" cy="60" fill="none" stroke-width="16" style="stroke:var(--surface-3)"/>${arcs}<text x="60" y="58" text-anchor="middle" font-size="22" font-weight="600" style="fill:var(--ink)">${fmt.num(tot)}</text><text x="60" y="74" text-anchor="middle" font-size="9" style="fill:var(--muted)">${t('projects', 'مشاريع')}</text></svg>
    <ul class="hm-dl2">${segs.map((x) => `<li><i style="background:${x.c}"></i><span>${sl(x.s)}</span><b class="num">${fmt.num(x.n)}</b></li>`).join('')}</ul></div>`;
}
function execMount(el) {
  el.addEventListener('change', (e) => { const s = e.target.closest('.x-select[data-name="period"]'); if (s) { P.setQuery({ period: e.detail }); P.render(); } });
  P.on(el, 'click', '[data-def]', (e, b) => P.popover(b, `<div style="padding:8px 10px;max-width:280px;font-size:13px;line-height:1.5"><b>${t('How this is calculated', 'كيف يُحسب')}</b><div class="muted" style="margin-top:4px">${esc(T(DEFS[b.dataset.def]))}</div></div>`));
  P.on(el, 'click', '[data-act="refresh"]', () => { RF.at += 120000; P.toast(t('Data refreshed', 'تم تحديث البيانات'), { icon: 'refresh' }); P.render(); });
}

/* =========================================================
   /me/tasks
   ========================================================= */
const SEL = new Set();
const GROUPS = [['overdue', 'Overdue', 'متأخرة', 'red'], ['today', 'Today', 'اليوم', 'blue'], ['week', 'This week', 'هذا الأسبوع', 'violet'], ['later', 'Later', 'لاحقًا', 'gray'], ['none', 'No date', 'بلا موعد', 'gray']];
function filteredTasks(q) {
  let l = mine();
  if (q.project) l = l.filter((x) => x.project === q.project);
  if (q.priority) l = l.filter((x) => x.priority === q.priority);
  if (q.status) l = l.filter((x) => x.status === q.status); else l = l.filter(isOpen);
  return l;
}
function tasksListHTML(q) {
  const l = filteredTasks(q);
  if (!l.length) return ui.empty(t('No tasks match', 'لا مهام مطابقة'), Object.keys(q).some((k) => ['project', 'status', 'priority'].includes(k)) ? t('Try clearing a filter.', 'جرّب إزالة أحد المرشحات.') : t('Tasks assigned to you will appear here.', 'ستظهر هنا المهام المسندة إليك.'), `<button class="btn btn-sm" data-act="clear">${t('Clear filters', 'مسح المرشحات')}</button>`, 'checkSquare');
  const by = {}; l.forEach((x) => (by[dueBucket(x)] = by[dueBucket(x)] || []).push(x));
  if (q.status && DONE.includes(q.status)) { /* completed shown by due bucket */ }
  return GROUPS.filter((g) => by[g[0]]).map((g) => `<section class="hm-grp" aria-label="${t(g[1], g[2])}"><div class="hm-grp-h"><label class="x-check"><input type="checkbox" data-selgrp="${g[0]}" ${by[g[0]].every((x) => SEL.has(x.id)) ? 'checked' : ''}><span class="sr-only">${t('Select all in', 'تحديد الكل في')} ${t(g[1], g[2])}</span></label><span class="hm-gt ${g[3]}">${t(g[1], g[2])}</span><span class="badge">${fmt.num(by[g[0]].length)}</span></div>
    <div class="hm-tlist">${by[g[0]].sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).map((x) => taskRow(x, { select: true, checked: SEL.has(x.id) })).join('')}</div></section>`).join('');
}
P.page('/me/tasks', {
  title: ['My tasks', 'مهامي'], nav: 'mywork', subnav: 'me',
  render(params, q) {
    const m = mine(), ps = [...new Set(m.map((x) => x.project))];
    return `<div class="hm-pg hm-tasks">
      ${ui.pageHead(t('My tasks', 'مهامي'), t('Everything assigned to you, grouped by when it is due.', 'كل ما أُسند إليك مجمّعًا حسب الموعد.'), `<button class="btn" data-act="blocker">${ic('flag', 16)}${t('Flag a blocker', 'الإبلاغ عن عائق')}</button>${ui.stateSwitcher('hm-tasks')}`)}
      <div class="hm-filters" role="group" aria-label="${t('Filters', 'المرشحات')}">
        <div class="x-select" data-name="project" data-value="${esc(q.project || '')}" data-options='${opts([['', 'All projects', 'كل المشاريع']].concat(ps.map((id) => [id, D.project(id).name[0], D.project(id).name[1]])))}'></div>
        <div class="x-select" data-name="status" data-value="${esc(q.status || '')}" data-options='${opts([['', 'Open statuses', 'الحالات المفتوحة']].concat(D.taskStates.map((s) => [s, s, (D.statusMeta[s] || {}).ar || s])))}'></div>
        <div class="x-select" data-name="priority" data-value="${esc(q.priority || '')}" data-options='${opts([['', 'Any priority', 'أي أولوية'], ['Urgent', 'Urgent', 'عاجلة'], ['High', 'High', 'عالية'], ['Normal', 'Normal', 'عادية'], ['Low', 'Low', 'منخفضة']])}'></div>
        <button class="btn btn-ghost btn-sm" data-act="clear">${ic('x', 14)}${t('Clear', 'مسح')}</button></div>
      <div id="hm-bulk"></div>
      <div id="hm-tasks" class="card hm-tcard">${tasksListHTML(q)}</div></div>`;
  },
  mount(root, params, q0) {
    const el = pg(root), list = P.$('#hm-tasks', el), bulk = P.$('#hm-bulk', el); SEL.clear();
    const Q = () => P.query();
    const paintBulk = () => {
      bulk.innerHTML = SEL.size ? `<div class="hm-bulk" role="region" aria-label="${t('Bulk actions', 'إجراءات جماعية')}"><b>${fmt.num(SEL.size)} ${t('selected', 'محددة')}</b><div class="row wrap" style="gap:6px"><button class="btn btn-sm" data-bulk="status">${t('Change status', 'تغيير الحالة')}${ic('chevDown', 13)}</button><button class="btn btn-sm" data-bulk="priority">${t('Set priority', 'ضبط الأولوية')}${ic('chevDown', 13)}</button><button class="btn btn-sm btn-ghost" data-bulk="clear">${t('Clear selection', 'إلغاء التحديد')}</button></div></div>` : '';
    };
    const paint = () => { list.__ready = undefined; list.innerHTML = tasksListHTML(Q()); P.enhance(list); paintBulk(); };
    wireTaskMenus(el, paint);
    el.addEventListener('change', (e) => {
      const s = e.target.closest('.x-select[data-name]');
      if (s) { P.setQuery({ [s.dataset.name]: e.detail || '' }); SEL.clear(); paint(); return; }
      const cb = e.target.closest('[data-sel]'); if (cb) { cb.checked ? SEL.add(cb.dataset.sel) : SEL.delete(cb.dataset.sel); paintBulk(); return; }
      const g = e.target.closest('[data-selgrp]');
      if (g) { const ids = P.$$('[data-sel]', g.closest('.hm-grp')).map((x) => x.dataset.sel); ids.forEach((id) => (g.checked ? SEL.add(id) : SEL.delete(id))); P.$$('[data-sel]', g.closest('.hm-grp')).forEach((x) => (x.checked = g.checked)); paintBulk(); }
    });
    P.on(el, 'click', '[data-act]', (e, b) => {
      if (b.dataset.act === 'blocker') blockerModal(null, paint);
      else if (b.dataset.act === 'clear') { P.setQuery({ project: '', status: '', priority: '' }); P.render(); }
    });
    P.on(el, 'click', '[data-bulk]', (e, b) => {
      const a = b.dataset.bulk;
      if (a === 'clear') { SEL.clear(); paint(); return; }
      const cfg = a === 'status' ? ['To Do', 'In Progress', 'Submitted', 'Completed'] : ['Urgent', 'High', 'Normal', 'Low'];
      P.popover(b, cfg.map((v) => `<button class="menu-item" data-v="${v}">${a === 'status' ? ui.status(v) : ui.priority(v)}</button>`).join(''), { onMount: (p, close) => P.on(p, 'click', '[data-v]', (ev, bb) => {
        close(); let ok = 0, skip = 0; const v = bb.dataset.v;
        [...SEL].map(D.task).forEach((tk) => {
          if (a === 'priority') { tk.priority = v; tk.version++; ok++; }
          else if (nextStates(tk).includes(v)) { setStatus(tk, v, true); ok++; } else skip++;
        });
        P.toast(t(`Updated ${ok} task(s)${skip ? `, skipped ${skip} (transition not allowed)` : ''}`, `تم تحديث ${fmt.num(ok)} مهمة${skip ? `، وتخطي ${fmt.num(skip)} (الانتقال غير مسموح)` : ''}`), { tone: skip ? 'amber' : 'green' }); SEL.clear(); paint();
      }) });
    });
  },
});

/* =========================================================
   /me/calendar
   ========================================================= */
function calItems(uid, kinds, team) {
  const out = [], role = P.state.role;
  const my = team ? D.tasks : D.tasks.filter((x) => mine().includes(x));
  if (kinds.tasks) my.filter((x) => x.due && isOpen(x)).forEach((x) => out.push({ kind: 'task', date: x.due, title: x.key + ' · ' + tkTitle(x), sub: T(D.project(x.project).name), href: '/tasks/' + x.id, tone: dueBucket(x) === 'overdue' ? 'red' : '' }));
  if (kinds.milestones) D.milestones.filter((m) => canSeeProject(D.project(m.project))).forEach((m) => out.push({ kind: 'milestone', date: m.due, title: T(m.name), sub: T(D.project(m.project).name), href: projUrl(m.project) }));
  if (kinds.posts) D.posts.filter((p) => p.publishAt && (D.brands.find((b) => b.id === p.brand).members.includes(uid) || role === 'owner' || role === 'marketing')).forEach((p) => out.push({ kind: 'post', date: p.publishAt.slice(0, 10), time: fmt.time(p.publishAt, 'Africa/Cairo'), title: T(p.title), sub: sl(p.status) + ' · ' + p.channels.map((c) => D.providers.find((x) => x.id === c).name).join(', '), href: '/studio/content/' + p.id }));
  if (kinds.events) {
    EVENTS.forEach((e) => out.push({ kind: 'event', date: e.date, time: e.time, title: T(e.title) }));
    D.leave.filter((l) => l.user === uid).forEach((l) => { for (let d = l.from; d <= l.to; d = addDays(d, 1)) out.push({ kind: 'leave', date: d, title: T(l.type), sub: sl(l.status) }); });
  }
  return out;
}
const CAL = { view: 'month', focus: TODAY, sel: TODAY, kinds: { tasks: 1, milestones: 1, posts: 1, events: 1 } };
const KLBL = { tasks: ['Tasks', 'المهام'], milestones: ['Milestones', 'المعالم'], posts: ['Scheduled posts', 'منشورات مجدولة'], events: ['Events & leave', 'أحداث وإجازات'] };
function calHTML() {
  const items = calItems(persona().id, CAL.kinds), by = {}; items.forEach((i) => (by[i.date] = by[i.date] || []).push(i));
  Object.values(by).forEach((a) => a.sort((x, y) => (x.time || '99').localeCompare(y.time || '99')));
  const f = CAL.focus, ym = f.slice(0, 7);
  let days, title, range;
  if (CAL.view === 'month') { days = monthDays(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1); title = fd(ym + '-01', { month: 'long', year: 'numeric' }); range = days; }
  else { const s = addDays(f, -new Date(f + 'T00:00:00Z').getUTCDay()); days = Array.from({ length: 7 }, (_, i) => addDays(s, i)); title = fd(days[0]) + ' – ' + fd(days[6], { month: 'short', day: 'numeric', year: 'numeric' }); range = days; }
  const chip = (i) => `<span class="hm-chip ${KIND[i.kind][1]} ${i.tone || ''}" title="${esc(i.title)}">${ic(KIND[i.kind][0], 11)}<span>${i.time ? i.time + ' ' : ''}${esc(i.title)}</span></span>`;
  const cell = (d) => { const l = by[d] || [], out = CAL.view === 'month' && d.slice(0, 7) !== ym;
    return `<button class="hm-cday ${out ? 'out' : ''} ${d === TODAY ? 'today' : ''} ${d === CAL.sel ? 'sel' : ''} ${CAL.view}" role="gridcell" data-date="${d}" tabindex="${d === CAL.focus ? 0 : -1}" aria-selected="${d === CAL.sel}" aria-label="${fd(d, { dateStyle: 'full' })}, ${l.length} ${t('items', 'عناصر')}"><span class="hm-dn">${fmt.num(Number(d.slice(8)))}${CAL.view === 'week' ? ` <small>${fd(d, { weekday: 'short' })}</small>` : ''}</span>${l.slice(0, CAL.view === 'month' ? 2 : 8).map(chip).join('')}${CAL.view === 'month' && l.length > 2 ? `<span class="hm-more">+${fmt.num(l.length - 2)}</span>` : ''}</button>`; };
  const rows = []; for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));
  const sel = by[CAL.sel] || [];
  const agendaAll = range.filter((d) => by[d] && (CAL.view === 'week' || d.slice(0, 7) === ym));
  return `<div class="row between wrap hm-cal-bar"><div class="row"><button class="btn btn-sm btn-icon" data-nav="-1" aria-label="${t('Previous', 'السابق')}">${ic('chevLeft', 15, 'class="flip"')}</button><button class="btn btn-sm btn-icon" data-nav="1" aria-label="${t('Next', 'التالي')}">${ic('chevRight', 15, 'class="flip"')}</button><button class="btn btn-sm" data-nav="today">${t('Today', 'اليوم')}</button><h2 class="h2" style="margin-inline-start:6px" aria-live="polite">${title}</h2></div>
      ${ui.seg([['month', t('Month', 'شهر')], ['week', t('Week', 'أسبوع')]], CAL.view, 'calview')}</div>
    <div class="row wrap" style="margin:12px 0" role="group" aria-label="${t('Show', 'عرض')}">${Object.keys(KLBL).map((k) => `<button class="chip" data-kind="${k}" aria-pressed="${!!CAL.kinds[k]}">${ic(KIND[{ tasks: 'task', milestones: 'milestone', posts: 'post', events: 'event' }[k]][0], 13)}${t(KLBL[k][0], KLBL[k][1])}</button>`).join('')}</div>
    <div class="hm-cal-layout"><div class="hm-calgrid-wrap">
      <div class="hm-dows">${dowNames().map((d) => `<div>${d}</div>`).join('')}</div>
      <div class="hm-calgrid ${CAL.view}" role="grid" aria-label="${title}" aria-describedby="hm-cal-help">${rows.map((r) => `<div role="row" class="hm-crow">${r.map(cell).join('')}</div>`).join('')}</div>
      <p class="hint" id="hm-cal-help">${t('Arrow keys move between days · Enter selects · Page Up/Down changes month', 'مفاتيح الأسهم للتنقل بين الأيام · Enter للاختيار · Page Up/Down لتغيير الشهر')}</p></div>
      <aside class="card hm-agenda-day"><div class="card-head"><div><h3 class="h3">${fd(CAL.sel, { weekday: 'long', month: 'long', day: 'numeric' })}</h3><div class="sub">${fmt.num(sel.length)} ${t('items', 'عناصر')}</div></div><button class="btn btn-sm btn-dark" data-act="add-event">${ic('plus', 14)}${t('Event', 'حدث')}</button></div>${dayList(sel)}</aside></div>
    <section class="hm-agenda-all card" aria-label="${t('Agenda', 'جدول الأعمال')}"><h3 class="h3" style="margin-bottom:10px">${t('Agenda', 'جدول الأعمال')}</h3>${agendaAll.length ? agendaAll.map((d) => `<div class="hm-ag-d"><div class="eyebrow">${fd(d, { weekday: 'long', month: 'short', day: 'numeric' })}${d === TODAY ? ' · ' + t('Today', 'اليوم') : ''}</div>${dayList(by[d])}</div>`).join('') : ui.empty(t('Nothing scheduled', 'لا شيء مجدول'), '', '', 'calendar')}</section>`;
}
P.page('/me/calendar', {
  title: ['My calendar', 'تقويمي'], nav: 'mywork', subnav: 'me',
  render(params, q) {
    if (q.view) CAL.view = q.view === 'week' ? 'week' : 'month';
    return `<div class="hm-pg hm-calpg">${ui.pageHead(t('My calendar', 'تقويمي'), t('Tasks, milestones, scheduled posts and events in one place.', 'المهام والمعالم والمنشورات المجدولة والأحداث في مكان واحد.'), '')}<div id="hm-cal">${calHTML()}</div></div>`;
  },
  mount(root) {
    const el = pg(root), box = P.$('#hm-cal', el);
    const paint = (focusDate) => { box.innerHTML = calHTML(); P.enhance(box); if (focusDate) { const b = P.$(`[data-date="${focusDate}"]`, box); b && b.focus(); } };
    const shift = (n) => { const d = new Date(CAL.focus + 'T00:00:00Z'); if (CAL.view === 'month') { d.setUTCMonth(d.getUTCMonth() + n); CAL.focus = d.toISOString().slice(0, 10); } else CAL.focus = addDays(CAL.focus, 7 * n); CAL.sel = CAL.focus; };
    box.addEventListener('change', (e) => { if (e.target.closest('[data-seg="calview"]')) { CAL.view = e.detail; P.setQuery({ view: e.detail }); paint(); } });
    P.on(box, 'click', '[data-nav]', (e, b) => { if (b.dataset.nav === 'today') { CAL.focus = CAL.sel = TODAY; } else shift(Number(b.dataset.nav)); paint(); });
    P.on(box, 'click', '[data-kind]', (e, b) => { CAL.kinds[b.dataset.kind] = CAL.kinds[b.dataset.kind] ? 0 : 1; paint(); });
    P.on(box, 'click', '[data-date]', (e, b) => { CAL.sel = CAL.focus = b.dataset.date; paint(CAL.sel); });
    P.on(box, 'click', '[data-act="add-event"]', () => eventModal(() => paint()));
    box.addEventListener('keydown', (e) => {
      const b = e.target.closest('[data-date]'); if (!b) return;
      const d = b.dataset.date; let n = null;
      if (e.key === 'ArrowRight') n = addDays(d, document.dir === 'rtl' ? -1 : 1); else if (e.key === 'ArrowLeft') n = addDays(d, document.dir === 'rtl' ? 1 : -1);
      else if (e.key === 'ArrowDown') n = addDays(d, 7); else if (e.key === 'ArrowUp') n = addDays(d, -7);
      else if (e.key === 'Home') n = addDays(d, -new Date(d + 'T00:00:00Z').getUTCDay()); else if (e.key === 'End') n = addDays(d, 6 - new Date(d + 'T00:00:00Z').getUTCDay());
      else if (e.key === 'PageDown' || e.key === 'PageUp') { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + (e.key === 'PageDown' ? 1 : -1)); n = x.toISOString().slice(0, 10); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); CAL.sel = d; paint(d); return; }
      if (n) { e.preventDefault(); CAL.focus = n; CAL.sel = n; paint(n); }
    });
  },
});

/* =========================================================
   /notifications
   ========================================================= */
const NX = [
  { id: 'x1', type: 'deadline', text: ['WEB-107 is due today', 'المهمة WEB-107 موعدها اليوم'], at: '2026-12-10T06:00:00Z', read: false, href: '/tasks/t107' },
  { id: 'x4', type: 'comment', text: ['Layla commented on “Barista tips reel”', 'علّقت ليلى على "ريلز نصائح الباريستا"'], at: '2026-12-09T13:00:00Z', read: false, href: '/studio/content/c2' },
  { id: 'x2', type: 'security', text: ['New sign-in from Chrome on Windows (Cairo)', 'تسجيل دخول جديد من Chrome على Windows (القاهرة)'], at: '2026-12-09T20:14:00Z', read: true, href: '/settings/security' },
  { id: 'x3', type: 'invite', text: ['Ahmed accepted your invitation', 'قبل أحمد دعوتك'], at: '2026-12-09T09:30:00Z', read: true, href: '/settings/members' },
  { id: 'x5', type: 'system', text: ['Your weekly report is ready', 'تقريرك الأسبوعي جاهز'], at: '2026-12-06T07:00:00Z', read: true, href: '/reports' },
];
const NTYPE = { approval: ['approve', 'violet', ['Approval', 'موافقة']], mention: ['message', 'blue', ['Mention', 'إشارة']], escalation: ['alert', 'red', ['Escalation', 'تصعيد']], publish: ['send', 'teal', ['Publishing', 'نشر']], task: ['checkSquare', 'amber', ['Task', 'مهمة']], deadline: ['clock', 'amber', ['Deadline', 'موعد']], comment: ['message', 'blue', ['Comment', 'تعليق']], security: ['shield', 'red', ['Security', 'أمان']], invite: ['users', 'green', ['Invitation', 'دعوة']], system: ['info', 'gray', ['System', 'نظام']] };
const NOTES = () => D.notifications.concat(NX).sort((a, b) => b.at.localeCompare(a.at));
const PREF_ROWS = [
  ['approval', ['Approval requests & decisions', 'طلبات الموافقة وقراراتها'], 1, 1, false], ['mention', ['Mentions & comments', 'الإشارات والتعليقات'], 1, 1, false], ['task', ['Task assignments & status changes', 'إسناد المهام وتغيّر حالتها'], 1, 0, false],
  ['deadline', ['Deadlines & overdue reminders', 'تذكيرات المواعيد والتأخير'], 1, 1, false], ['publish', ['Publishing results', 'نتائج النشر'], 1, 1, false],
  ['critical', ['Critical approvals & escalations', 'الموافقات الحرجة والتصعيدات'], 1, 1, true], ['security', ['Security alerts', 'تنبيهات الأمان'], 1, 1, true],
];
const PREFS = {}; PREF_ROWS.forEach((r) => { PREFS[r[0] + '.in'] = !!r[2]; PREFS[r[0] + '.em'] = !!r[3]; });
const NF = { tab: 'all' };
function notesHTML() {
  let l = NOTES(); if (NF.tab === 'unread') l = l.filter((n) => !n.read); if (NF.tab === 'read') l = l.filter((n) => n.read);
  if (!l.length) return ui.empty(NF.tab === 'unread' ? t('You are all caught up', 'لا إشعارات جديدة') : t('No notifications', 'لا إشعارات'), NF.tab === 'unread' ? t('New notifications will show up here.', 'ستظهر الإشعارات الجديدة هنا.') : '', '', 'bell');
  const grp = (n) => { const d = n.at.slice(0, 10); return d === TODAY ? ['Today', 'اليوم'] : d === addDays(TODAY, -1) ? ['Yesterday', 'أمس'] : ['Earlier', 'سابقًا']; };
  let last = '', out = '';
  l.forEach((n) => {
    const g = grp(n); if (g[0] !== last) { last = g[0]; out += `<div class="eyebrow hm-ng">${t(g[0], g[1])}</div>`; }
    const m = NTYPE[n.type] || NTYPE.system;
    out += `<div class="hm-note-i ${n.read ? '' : 'unread'}"><a class="hm-ni-main" href="#${n.href}" data-open="${n.id}"><span class="hm-dot ${m[1]} lg">${ic(m[0], 17)}</span><span class="hm-ni-t"><span>${esc(T(n.text))}</span><span class="muted" style="font-size:12px">${t(m[2][0], m[2][1])} · ${fmt.rel(n.at)}</span></span>${n.read ? '' : `<i class="hm-unread" aria-label="${t('Unread', 'غير مقروء')}"></i>`}</a>
      <button class="btn btn-ghost btn-sm" data-toggle="${n.id}">${n.read ? t('Mark unread', 'غير مقروء') : t('Mark read', 'مقروء')}</button></div>`;
  });
  return out;
}
function prefsHTML() {
  return `<div class="table-wrap"><table class="table hm-prefs"><thead><tr><th>${t('Event', 'الحدث')}</th><th class="c">${t('In-app', 'داخل التطبيق')}</th><th class="c">${t('Email', 'البريد')}</th></tr></thead><tbody>${PREF_ROWS.map((r) => `<tr><td><b>${t(r[1][0], r[1][1])}</b>${r[4] ? `<div class="hint" style="display:flex;gap:5px;align-items:center;margin-top:2px">${ic('lock', 12)}${t('Required by organization policy', 'مطلوب بسياسة المؤسسة')}</div>` : ''}</td>
    ${['in', 'em'].map((c) => `<td class="c"><label class="x-switch" ${r[4] ? 'data-disabled' : ''}><input type="checkbox" data-pref="${r[0]}.${c}" ${PREFS[r[0] + '.' + c] || r[4] ? 'checked' : ''} ${r[4] ? 'disabled' : ''}><span class="sr-only">${t(r[1][0], r[1][1])} — ${c === 'in' ? t('in-app', 'داخل التطبيق') : t('email', 'البريد')}</span></label></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
P.page('/notifications', {
  title: ['Notifications', 'الإشعارات'], nav: 'mywork', subnav: 'me',
  render() {
    const all = NOTES(), un = all.filter((n) => !n.read).length;
    return `<div class="hm-pg hm-notes">
      ${ui.pageHead(t('Notifications', 'الإشعارات'), t('Approvals, mentions, deadlines and system events.', 'الموافقات والإشارات والمواعيد وأحداث النظام.'), `<button class="btn" data-act="markall" ${un ? '' : 'disabled'}>${ic('check', 16)}${t('Mark all read', 'تعليم الكل كمقروء')}</button><a class="btn" href="#hm-prefs" data-act="prefs">${ic('settings', 16)}${t('Preferences', 'التفضيلات')}</a>${ui.stateSwitcher('hm-nlist')}`)}
      <div class="tabs" role="tablist" id="hm-ntabs">${[['all', 'All', 'الكل', all.length], ['unread', 'Unread', 'غير المقروءة', un], ['read', 'Read', 'المقروءة', all.length - un]].map((x) => `<button class="tab" role="tab" data-tab="${x[0]}" aria-selected="${NF.tab === x[0]}">${t(x[1], x[2])} <span class="badge">${fmt.num(x[3])}</span></button>`).join('')}</div>
      <div class="card hm-nlist" id="hm-nlist">${notesHTML()}</div>
      <section class="card mt-lg" id="hm-prefs" style="margin-top:24px" aria-labelledby="hm-prefs-h"><div class="card-head"><div><h2 class="h3" id="hm-prefs-h">${t('Notification preferences', 'تفضيلات الإشعارات')}</h2><div class="sub">${t('Choose how you hear about each type of event.', 'اختر كيف تصلك كل فئة من الأحداث.')}</div></div></div>
        <div class="banner" style="margin-bottom:12px">${ic('lock', 16)}<div>${t('Security alerts and critical approvals are required by your organization policy and cannot be turned off.', 'تنبيهات الأمان والموافقات الحرجة مطلوبة بسياسة مؤسستك ولا يمكن إيقافها.')}</div></div>${prefsHTML()}</section></div>`;
  },
  mount(root) {
    const el = pg(root);
    const paint = () => { const l = P.$('#hm-nlist', el); l.__ready = undefined; l.innerHTML = notesHTML(); const all = NOTES(), un = all.filter((n) => !n.read).length; P.$$('#hm-ntabs .tab', el).forEach((b) => { const k = b.dataset.tab, c = k === 'all' ? all.length : k === 'unread' ? un : all.length - un; b.setAttribute('aria-selected', NF.tab === k); P.$('.badge', b).textContent = fmt.num(c); }); const m = P.$('[data-act="markall"]', el); m.disabled = !un; };
    P.on(el, 'click', '[data-tab]', (e, b) => { NF.tab = b.dataset.tab; paint(); });
    P.on(el, 'click', '[data-toggle]', (e, b) => { const n = NOTES().find((x) => x.id === b.dataset.toggle); n.read = !n.read; P.toast(n.read ? t('Marked as read', 'تم تعليمه كمقروء') : t('Marked as unread', 'تم تعليمه كغير مقروء')); paint(); });
    P.on(el, 'click', '[data-open]', (e, b) => { const n = NOTES().find((x) => x.id === b.dataset.open); n.read = true; });
    P.on(el, 'click', '[data-act="markall"]', () => { NOTES().forEach((n) => (n.read = true)); P.toast(t('All notifications marked as read', 'تم تعليم كل الإشعارات كمقروءة'), { tone: 'green' }); paint(); });
    P.on(el, 'click', '[data-act="prefs"]', (e) => { e.preventDefault(); const s = P.$('#hm-prefs', el); s.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    el.addEventListener('change', (e) => { const c = e.target.closest('[data-pref]'); if (c) { PREFS[c.dataset.pref] = c.checked; P.toast(t('Preference saved', 'تم حفظ التفضيل'), { icon: 'check' }); } });
  },
});

/* =========================================================
   /search?q=
   ========================================================= */
const hl = (text, q) => { text = String(text); const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1; return i < 0 ? esc(text) : esc(text.slice(0, i)) + '<mark class="hm-mark">' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length)); };
function searchAll(q) {
  const ql = q.trim().toLowerCase(), m = (...v) => v.some((x) => String(Array.isArray(x) ? x.join(' ') : x || '').toLowerCase().includes(ql));
  if (!ql) return null;
  const projs = D.projects.filter(canSeeProject), pids = projs.map((p) => p.id), mgr = ['owner', 'manager', 'executive'].includes(P.state.role);
  return {
    projects: projs.filter((p) => m(p.code, p.name, p.client, p.objective)).map((p) => ({ icon: 'folder', title: T(p.name), sub: `${p.code} · ${T(p.client)}`, extra: ui.status(p.status), href: projUrl(p.id) })),
    tasks: D.tasks.filter((x) => pids.includes(x.project) && m(x.key, x.title, x.tags)).map((x) => ({ icon: 'checkSquare', title: x.key + ' · ' + tkTitle(x), sub: T(D.project(x.project).name), extra: ui.status(x.status), href: '/tasks/' + x.id })),
    people: D.users.filter((u) => u.role !== 'client' && m(u.name, u.email, u.title)).map((u) => ({ avatar: u.id, title: T(u.name), sub: T(u.title) + ' · ' + u.email, extra: u.status === 'suspended' ? ui.badge(t('Suspended', 'موقوف'), 'red') : '', href: '/people/' + u.id })),
    files: D.files.filter((f) => pids.includes(f.project) && (f.shared || mgr || f.by === persona().id) && m(f.name)).map((f) => ({ icon: 'file', title: f.name, sub: T(D.project(f.project).name) + ' · v' + f.versions + ' · ' + fmt.num((f.size / 1e6).toFixed(1)) + ' MB', extra: '', href: '/projects/' + f.project + '/files' })),
    articles: D.articles.filter((a) => (a.status === 'Published' || mgr || a.by === persona().id) && m(a.title, a.folder)).map((a) => ({ icon: 'book', title: T(a.title), sub: T(a.folder) + ' · ' + t('updated', 'حُدّث') + ' ' + fd(a.updated), extra: ui.status(a.status), href: '/knowledge/' + a.id })),
  };
}
const SG = [['projects', 'Projects', 'المشاريع'], ['tasks', 'Tasks', 'المهام'], ['people', 'People', 'الأشخاص'], ['files', 'Files', 'الملفات'], ['articles', 'Articles', 'المقالات']];
function searchResults(q, type) {
  const r = searchAll(q);
  if (!r) return `<div class="state"><div class="ico">${ic('search', 24)}</div><h3>${t('Search across your workspace', 'ابحث في مساحة عملك')}</h3><div>${t('Try one of these:', 'جرّب أحد هذه:')}</div><div class="row wrap" style="justify-content:center">${['checkout', 'Sarah', 'brand', 'WEB-10'].map((s) => `<a class="chip" href="#/search?q=${encodeURIComponent(s)}">${s}</a>`).join('')}</div></div>`;
  const total = sum(SG.map((g) => r[g[0]].length));
  if (!total) return ui.empty(t(`No results for “${q}”`, `لا نتائج لـ "${q}"`), t('Check the spelling, or try a project code or a person\'s name.', 'تحقق من الإملاء أو جرّب رمز مشروع أو اسم شخص.'), '', 'search');
  return SG.filter((g) => (!type || type === g[0]) && r[g[0]].length).map((g) => `<section class="card hm-sg" aria-label="${t(g[1], g[2])}"><div class="card-head"><h2 class="h3">${t(g[1], g[2])} <span class="badge">${fmt.num(r[g[0]].length)}</span></h2></div><ul class="hm-sr">${r[g[0]].map((x) => `<li><a href="#${x.href}">${x.avatar ? ui.avatar(x.avatar) : `<span class="hm-dot gray lg">${ic(x.icon, 17)}</span>`}<span class="hm-sr-t"><b>${hl(x.title, q)}</b><span class="muted">${hl(x.sub, q)}</span></span>${x.extra || ''}${ic('chevRight', 16, 'class="flip muted"')}</a></li>`).join('')}</ul></section>`).join('');
}
P.page('/search', {
  title: ['Search', 'بحث'], nav: 'home',
  render(params, q) {
    const qq = q.q || '', r = searchAll(qq);
    return `<div class="hm-pg hm-search">${ui.pageHead(t('Search', 'بحث'), qq ? t(`Results for “${qq}”`, `نتائج "${qq}"`) : t('Find projects, tasks, people, files and articles.', 'ابحث عن مشاريع ومهام وأشخاص وملفات ومقالات.'), ui.stateSwitcher('hm-sres'))}
      <form class="search hm-sform" role="search" data-form="s">${ic('search', 16)}<input id="hm-sq" type="search" value="${esc(qq)}" placeholder="${t('Search…', 'بحث…')}" aria-label="${t('Search', 'بحث')}"><button class="btn btn-dark btn-sm" type="submit">${t('Search', 'بحث')}</button></form>
      <div class="banner hm-perm">${ic('shield', 16)}<div>${t('Only results you can access are shown.', 'تُعرض فقط النتائج التي يمكنك الوصول إليها.')}</div></div>
      ${r ? `<div class="row wrap" style="margin:14px 0" role="group" aria-label="${t('Result type', 'نوع النتيجة')}"><a class="chip" href="#/search?q=${encodeURIComponent(qq)}" aria-pressed="${!q.type}">${t('All', 'الكل')} ${fmt.num(sum(SG.map((g) => r[g[0]].length)))}</a>${SG.map((g) => `<a class="chip" href="#/search?q=${encodeURIComponent(qq)}&type=${g[0]}" aria-pressed="${q.type === g[0]}">${t(g[1], g[2])} ${fmt.num(r[g[0]].length)}</a>`).join('')}</div>` : '<div style="height:14px"></div>'}
      <div id="hm-sres" class="col" style="gap:16px">${searchResults(qq, q.type)}</div></div>`;
  },
  mount(root) {
    const el = pg(root), inp = P.$('#hm-sq', el);
    el.addEventListener('submit', (e) => { e.preventDefault(); P.setQuery({ q: inp.value.trim(), type: '' }); P.render(); });
    if (!P.query().q) inp.focus();
  },
});
