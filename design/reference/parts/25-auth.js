/* =========================================================
   25-auth — signup, verify-email, forgot/reset password,
   onboarding wizard, account security.   prefix: au-
   ========================================================= */
const P = PLAN, D = P.data, ui = P.ui;
const t = (a, b) => P.t(a, b), T = (x) => P.tt(x), ic = (n, s, x) => P.icon(n, s, x), esc = P.esc;

P.icons.mail ||= '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 7 9 6 9-6"/>';
P.icons.key ||= '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>';
P.icons.eyeOff ||= '<path d="M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>';
P.icons.monitor ||= '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>';
P.icons.phone ||= '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>';
P.icons.ban ||= '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>';

/* ---------- helpers ---------- */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const pg = (root) => P.$('.au-pg', root);
const bdi = (s) => `<bdi>${esc(s)}</bdi>`;
const maskEmail = (e) => { const [l, d] = String(e).split('@'); return d ? l.slice(0, 1) + '•••@' + d : e; };
const opts = (a) => esc(JSON.stringify(a));
const plural = (n) => (P.state.lang === 'ar' ? (n === 1 ? 'مشكلة واحدة' : n === 2 ? 'مشكلتين' : `${P.fmt.num(n)} ${n < 11 ? 'مشاكل' : 'مشكلة'}`) : `${n} problem${n > 1 ? 's' : ''}`);
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function setPref(k, v) { P.state[k] = v; localStorage.setItem('plan-ref:' + k, v); P.render(); }
function copy(text, msg) {
  const done = () => P.toast(msg || t('Copied to clipboard', 'تم النسخ'), { icon: 'copy' });
  try { navigator.clipboard.writeText(text).then(done, done); } catch (e) { done(); }
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
const themeLang = () => `<button class="btn btn-ghost btn-icon" data-au="lang" aria-label="${t('العربية', 'English')}" title="${t('العربية', 'English')}">${ic('globe')}</button>
  <button class="btn btn-ghost btn-icon" data-au="theme" aria-label="${t('Toggle theme', 'تبديل المظهر')}" title="${t('Toggle theme', 'تبديل المظهر')}">${ic(P.state.theme === 'dark' ? 'sun' : 'moon')}</button>`;
const brand = () => `<a class="brandmark" href="#/login" aria-label="PLAN"><span class="logo">${ic('layers', 17)}</span><span>PLAN</span></a>`;

/* form fields with always-present inline error slot */
function fld(id, label, control, o = {}) {
  return `<div class="field" id="${id}-f"><label class="label" for="${id}">${label}${o.req === false ? '' : ' <span class="req" aria-hidden="true">*</span>'}</label>${control}${o.after || ''}<div class="error-text" id="${id}-err" hidden></div>${o.hint ? `<div class="hint" id="${id}-hint">${o.hint}</div>` : ''}</div>`;
}
const inp = (id, o = {}) => `<input class="input" id="${id}" name="${id}" type="${o.type || 'text'}" value="${esc(o.value || '')}" ${o.auto ? `autocomplete="${o.auto}"` : ''} ${o.mode ? `inputmode="${o.mode}"` : ''} ${o.ph ? `placeholder="${esc(o.ph)}"` : ''} ${o.dir ? `dir="${o.dir}"` : ''} aria-describedby="${id}-err${o.hint ? ' ' + id + '-hint' : ''}" ${o.extra || ''}>`;
const pwInp = (id, value, auto, extra = '') => `<div class="au-pw">${inp(id, { type: 'password', value, auto, extra })}<button type="button" class="btn btn-ghost btn-icon btn-sm au-eye" data-eye="${id}" aria-pressed="false" aria-label="${t('Show password', 'إظهار كلمة المرور')}" title="${t('Show password', 'إظهار كلمة المرور')}">${ic('eye', 16)}</button></div>`;
function setErr(root, id, msg) {
  const i = P.$('#' + id, root), er = P.$('#' + id + '-err', root);
  if (er) { er.hidden = !msg; er.innerHTML = msg ? ic('alert', 12) + '<span>' + msg + '</span>' : ''; }
  if (i) { if (msg) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid'); }
}
function setCtlErr(root, id, msg) {
  const h = P.$('#' + id, root); if (!h) return;
  if (msg) { h.setAttribute('data-error', JSON.stringify([msg, msg])); h.setAttribute('data-invalid', 'true'); } else h.removeAttribute('data-invalid');
}
function applyErrs(root, ids, errs, ctls = []) {
  ids.forEach((id) => { const e = errs.find((x) => x.id === id); (ctls.includes(id) ? setCtlErr : setErr)(root, id, e ? e.msg : ''); });
}
function summaryHtml(errs) {
  if (!errs.length) return '';
  return `<div class="banner danger au-sum" role="alert" tabindex="-1">${ic('alert', 18)}<div><b>${t(`Fix ${plural(errs.length)} to continue`, `أصلح ${plural(errs.length)} للمتابعة`)}</b><ul>${errs.map((e) => `<li><a href="#" data-focus="${e.id}">${e.msg}</a></li>`).join('')}</ul></div></div>`;
}
function showSummary(root, errs, focus) {
  const box = P.$('[data-summary]', root); if (!box) return;
  box.innerHTML = summaryHtml(errs);
  if (focus && errs.length) { const s = P.$('.au-sum', box); s && s.focus(); }
}
function focusTarget(root, id) {
  const el = P.$('#' + id, root) || document.getElementById(id); if (!el) return;
  const f = el.matches('input,button,select,textarea') ? el : P.$('input:not([type=hidden]),button', el);
  (f || el).focus();
}
const spin = (sm) => `<span class="au-spinner ${sm ? 'sm' : ''}" aria-hidden="true"></span>`;
function demo(id, items, active) {
  return `<div class="au-demo"><span class="muted">${t('Preview state', 'معاينة الحالة')}</span><div class="seg" role="group" data-demo="${id}" aria-label="${t('Preview state', 'معاينة الحالة')}">${items.map((x) => `<button type="button" data-v="${x[0]}" aria-pressed="${active === x[0]}">${t(x[1], x[2])}</button>`).join('')}</div></div>`;
}
function wire(el) {
  P.on(el, 'click', '[data-au]', (e, b) => {
    const a = b.dataset.au;
    if (a === 'lang') setPref('lang', P.state.lang === 'ar' ? 'en' : 'ar');
    else if (a === 'theme') setPref('theme', P.state.theme === 'dark' ? 'light' : 'dark');
    else if (a === 'legal') { e.preventDefault(); P.toast(t('Legal pages are not part of this reference', 'الصفحات القانونية ليست جزءًا من هذا المرجع'), { icon: 'info' }); }
  });
  P.on(el, 'click', '[data-eye]', (e, b) => {
    const i = P.$('#' + b.dataset.eye, el); if (!i) return;
    const show = i.type === 'password'; i.type = show ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(show));
    const lb = show ? t('Hide password', 'إخفاء كلمة المرور') : t('Show password', 'إظهار كلمة المرور');
    b.setAttribute('aria-label', lb); b.title = lb; b.innerHTML = ic(show ? 'eyeOff' : 'eye', 16);
  });
  P.on(el, 'click', '[data-focus]', (e, b) => { e.preventDefault(); focusTarget(el, b.dataset.focus); });
}

/* ---------- password strength ---------- */
const COMMON = ['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop', '11111111', 'iloveyou', 'admin12345', 'welcome123', 'letmein123'];
function strength(pw, ctx = {}) {
  const low = pw.toLowerCase();
  const personal = [ctx.email && String(ctx.email).split('@')[0], ...String(ctx.name || '').split(/\s+/)].filter((x) => x && x.length >= 3).map((x) => x.toLowerCase());
  const rules = [
    { ok: pw.length >= 10, en: 'At least 10 characters', ar: '10 أحرف على الأقل' },
    { ok: /[a-z]/.test(pw) && /[A-Z]/.test(pw), en: 'Upper and lower case letters', ar: 'أحرف كبيرة وصغيرة' },
    { ok: /\d/.test(pw), en: 'At least one number', ar: 'رقم واحد على الأقل' },
    { ok: /[^A-Za-z0-9]/.test(pw), en: 'At least one symbol (e.g. ! ? # %)', ar: 'رمز واحد على الأقل (مثل ! ? # %)' },
    { ok: pw.length > 0 && !COMMON.includes(low) && !personal.some((p) => low.includes(p)), en: 'Not common, and not part of your name or email', ar: 'ليست شائعة ولا جزءًا من اسمك أو بريدك' },
  ];
  let level = 0;
  if (pw) {
    const pts = rules.slice(0, 4).filter((r) => r.ok).length + (pw.length >= 14 ? 1 : 0);
    level = pts <= 2 ? 1 : pts === 3 ? 2 : pts === 4 ? 3 : 4;
    if (!rules[4].ok) level = Math.min(level, 1);
  }
  return { level, rules, ok: rules.every((r) => r.ok) };
}
const LV = [['', ''], ['Weak', 'ضعيفة'], ['Fair', 'مقبولة'], ['Good', 'جيدة'], ['Strong', 'قوية']];
function meterHtml(id) {
  return `<div id="${id}-meter" class="au-meterbox"></div><div class="sr-only" id="${id}-sr" role="status" aria-live="polite"></div>`;
}
function paintMeter(root, id, pw, ctx) {
  const box = P.$('#' + id + '-meter', root); if (!box) return;
  const s = strength(pw, ctx), lab = s.level ? t(LV[s.level][0], LV[s.level][1]) : '';
  box.innerHTML = `<div class="au-meter" data-l="${s.level}"><div class="au-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></div><span class="au-ml">${lab ? t('Strength: ', 'القوة: ') + lab : t('Password strength', 'قوة كلمة المرور')}</span></div>
    <ul class="au-rules" aria-label="${t('Password requirements', 'متطلبات كلمة المرور')}">${s.rules.map((r) => `<li data-ok="${r.ok}">${ic(r.ok ? 'check' : 'minus', 12)}<span>${t(r.en, r.ar)}</span><span class="sr-only">${r.ok ? t('met', 'مستوفى') : t('not met', 'غير مستوفى')}</span></li>`).join('')}</ul>`;
  const sr = P.$('#' + id + '-sr', root), txt = lab ? t('Password strength: ', 'قوة كلمة المرور: ') + lab : '';
  if (sr && sr.textContent !== txt) sr.textContent = txt;
}
function matchHtml(pw, pw2) {
  if (!pw2) return '';
  return pw === pw2 ? `<span class="au-match ok">${ic('check', 12)}${t('Passwords match', 'كلمتا المرور متطابقتان')}</span>` : `<span class="au-match bad">${ic('alert', 12)}${t('Passwords do not match yet', 'كلمتا المرور غير متطابقتين بعد')}</span>`;
}

/* ---------- split layout ---------- */
const ART = {
  signup: { h: [['Start.', 'ابدأ.'], ['Invite.', 'ادعُ.'], ['Deliver.', 'سلّم.']], p: ['Create your account, then set up an organization in about two minutes.', 'أنشئ حسابك ثم جهّز مؤسستك في دقيقتين تقريبًا.'], pts: [['shield', ['Secure by default', 'آمن افتراضيًا'], ['Strong passwords, optional two-step verification, SSO.', 'كلمات مرور قوية وتحقق بخطوتين اختياري ودخول موحّد.']], ['users', ['Built for teams', 'مصمم للفرق'], ['Roles, approvals and a full audit trail from day one.', 'أدوار وموافقات وسجل تدقيق كامل من اليوم الأول.']], ['bolt', ['Modules on demand', 'وحدات عند الطلب'], ['Turn on only what you need: work, time, studio and more.', 'فعّل ما تحتاجه فقط: العمل والوقت والاستوديو وغيرها.']]] },
  verify: { h: [['Check.', 'تحقق.'], ['Confirm.', 'أكّد.'], ['Go.', 'انطلق.']], p: ['One quick code keeps your account yours.', 'رمز سريع واحد يحفظ حسابك لك وحدك.'], pts: [['mail', ['Code sent to your inbox', 'الرمز في بريدك'], ['It can take a minute to arrive. Check spam too.', 'قد يستغرق دقيقة. تفقّد البريد المزعج أيضًا.']], ['clock', ['Valid for 10 minutes', 'صالح لمدة 10 دقائق'], ['You can request a new code anytime.', 'يمكنك طلب رمز جديد في أي وقت.']]] },
  forgot: { h: [['Reset.', 'استعد.'], ['Recover.', 'تعافَ.'], ['Return.', 'عُد.']], p: ['We will help you back into your account safely.', 'سنساعدك على العودة إلى حسابك بأمان.'], pts: [['lock', ['Private by design', 'خصوصية بالتصميم'], ['We never reveal whether an email has an account.', 'لا نكشف أبدًا إن كان البريد مسجلًا.']], ['clock', ['Links expire', 'الروابط تنتهي'], ['Reset links work once and expire after 30 minutes.', 'روابط الاستعادة تعمل مرة واحدة وتنتهي بعد 30 دقيقة.']]] },
};
function split(kind, inner, demoHtml = '') {
  const a = ART[kind] || ART.signup;
  return `<div class="au-pg au-split">
    <aside class="au-art"><div class="brandmark"><span class="logo">${ic('layers', 17)}</span><span>PLAN</span></div>
      <div class="au-tag"><h1>${a.h.map((x) => `<span>${t(x[0], x[1])}</span>`).join(' ')}</h1><p>${t(a.p[0], a.p[1])}</p></div>
      <ul class="au-pts">${a.pts.map((p) => `<li>${ic(p[0], 18)}<div><b>${t(p[1][0], p[1][1])}</b><span>${t(p[2][0], p[2][1])}</span></div></li>`).join('')}</ul>
      <div class="au-art-foot">${t('Secure single sign-on · Role-based access · Full audit trail', 'دخول موحّد آمن · صلاحيات بحسب الدور · سجل تدقيق كامل')}</div></aside>
    <main class="au-main" id="main" tabindex="-1"><div class="au-tools">${themeLang()}</div>
      <div class="au-card" id="au-body">${inner}</div>${demoHtml}</main></div>`;
}
const heading = (icon, tone, title, sub) => `<div class="au-ico ${tone || ''}">${ic(icon, 24)}</div><h2 class="au-h" id="au-h" tabindex="-1">${title}</h2><p class="au-sub">${sub}</p>`;
const backLogin = () => `<p class="au-foot"><a class="au-link" href="#/login">${ic('chevLeft', 12, 'class="flip"')} ${t('Back to sign in', 'العودة لتسجيل الدخول')}</a></p>`;
let TM = null;
const clearTm = () => { if (TM) { clearInterval(TM); TM = null; } };
const sleep = (fn, ms) => setTimeout(fn, ms);

/* =========================================================
   /signup
   ========================================================= */
const SU = { name: '', email: '', pw: '', pw2: '', terms: false, tried: false, busy: false };
const SU_IDS = ['su-name', 'su-email', 'su-pw', 'su-pw2', 'su-terms'];
function suErrs() {
  const e = [];
  if (SU.name.trim().length < 2) e.push({ id: 'su-name', msg: t('Enter your full name.', 'أدخل اسمك الكامل.') });
  if (!EMAIL.test(SU.email.trim())) e.push({ id: 'su-email', msg: t('Enter a valid work email, like name@company.com.', 'أدخل بريد عمل صحيحًا مثل name@company.com.') });
  if (!SU.pw) e.push({ id: 'su-pw', msg: t('Create a password.', 'أنشئ كلمة مرور.') });
  else if (!strength(SU.pw, SU).ok) e.push({ id: 'su-pw', msg: t('Your password does not meet all the requirements.', 'كلمة المرور لا تستوفي كل المتطلبات.') });
  if (!SU.pw2) e.push({ id: 'su-pw2', msg: t('Confirm your password.', 'أكّد كلمة المرور.') });
  else if (SU.pw2 !== SU.pw) e.push({ id: 'su-pw2', msg: t('Passwords do not match.', 'كلمتا المرور غير متطابقتين.') });
  if (!SU.terms) e.push({ id: 'su-terms', msg: t('Accept the terms to create your account.', 'وافق على الشروط لإنشاء حسابك.') });
  return e;
}
function suBody() {
  return `<h2 class="au-h" id="au-h" tabindex="-1">${t('Create your account', 'أنشئ حسابك')}</h2>
    <p class="au-sub">${t('Start free. No credit card needed.', 'ابدأ مجانًا. لا حاجة لبطاقة ائتمان.')}</p>
    <button class="btn btn-dark btn-lg au-block" type="button" data-act="sso" ${SU.busy ? 'disabled' : ''}>${ic('shield', 18)}${t('Continue with SSO (Keycloak)', 'المتابعة عبر SSO (Keycloak)')}</button>
    <div class="au-or"><span>${t('or sign up with email', 'أو سجّل بالبريد')}</span></div>
    <div data-summary aria-live="assertive"></div>
    <form class="au-form" data-form="signup" novalidate>
      ${fld('su-name', t('Full name', 'الاسم الكامل'), inp('su-name', { value: SU.name, auto: 'name', ph: t('e.g. Mona Hassan', 'مثال: منى حسن') }))}
      ${fld('su-email', t('Work email', 'البريد الإلكتروني للعمل'), inp('su-email', { type: 'email', value: SU.email, auto: 'username', mode: 'email', ph: 'name@company.com' }))}
      ${fld('su-pw', t('Password', 'كلمة المرور'), pwInp('su-pw', SU.pw, 'new-password', 'aria-describedby="su-pw-err su-pw-rules"'), { after: `<div id="su-pw-rules">${meterHtml('su-pw')}</div>` })}
      ${fld('su-pw2', t('Confirm password', 'تأكيد كلمة المرور'), pwInp('su-pw2', SU.pw2, 'new-password'), { after: '<div id="su-match" aria-live="polite"></div>' })}
      <div class="field"><label class="x-check" id="su-terms"><input type="checkbox" ${SU.terms ? 'checked' : ''}> <span>${t('I agree to the', 'أوافق على')} <a class="au-link" href="#" data-au="legal">${t('Terms of Service', 'شروط الخدمة')}</a> ${t('and', 'و')} <a class="au-link" href="#" data-au="legal">${t('Privacy Policy', 'سياسة الخصوصية')}</a></span></label></div>
      <button class="btn btn-dark btn-lg au-block" type="submit" ${SU.busy ? 'disabled aria-busy="true"' : ''}>${SU.busy ? spin(true) + t('Creating account…', 'جارٍ إنشاء الحساب…') : t('Create account', 'إنشاء الحساب') + ic('arrowRight', 16, 'class="flip"')}</button>
    </form>
    <p class="au-foot">${t('Already have an account?', 'لديك حساب بالفعل؟')} <a class="au-link" href="#/login">${t('Sign in', 'تسجيل الدخول')}</a></p>`;
}
P.page('/signup', {
  title: ['Create account', 'إنشاء حساب'], bare: true,
  render() { return split('signup', suBody()); },
  mount(root) {
    clearTm();
    const el = pg(root), body = P.$('#au-body', el);
    wire(el);
    const live = () => { paintMeter(el, 'su-pw', SU.pw, SU); const m = P.$('#su-match', el); m.innerHTML = matchHtml(SU.pw, SU.pw2); };
    const paint = () => { body.innerHTML = suBody(); P.enhance(body); live(); };
    paint();
    const refresh = (id) => { // live re-validation after a first submit attempt
      if (!SU.tried) return;
      const errs = suErrs(); applyErrs(el, SU_IDS, errs, ['su-terms']); showSummary(el, errs, false);
    };
    el.addEventListener('input', (e) => {
      const k = { 'su-name': 'name', 'su-email': 'email', 'su-pw': 'pw', 'su-pw2': 'pw2' }[e.target.id]; if (!k) return;
      SU[k] = e.target.value; if (k === 'pw' || k === 'pw2' || k === 'name' || k === 'email') live(); refresh(e.target.id);
    });
    el.addEventListener('change', (e) => { if (e.target.closest('#su-terms')) { SU.terms = e.target.checked; refresh(); } });
    P.on(el, 'click', '[data-act="sso"]', () => { P.toast(t('Redirecting to Keycloak…', 'جارٍ التحويل إلى Keycloak…'), { icon: 'shield' }); sleep(() => { if (document.contains(el)) P.go('/onboarding'); }, 900); });
    el.addEventListener('submit', (e) => {
      e.preventDefault(); if (SU.busy) return; SU.tried = true;
      const errs = suErrs(); applyErrs(el, SU_IDS, errs, ['su-terms']); showSummary(el, errs, true);
      if (errs.length) return;
      SU.busy = true; const keep = { ...SU }; paint(); Object.assign(SU, keep);
      sleep(() => {
        SU.busy = false; AUTH.email = SU.email.trim();
        Object.assign(SU, { name: '', email: '', pw: '', pw2: '', terms: false, tried: false });
        P.toast(t('Account created — we sent you a verification code', 'تم إنشاء الحساب — أرسلنا لك رمز التحقق'), { icon: 'mail' });
        if (document.contains(el)) P.go('/verify-email');
      }, 1000);
    });
  },
});
const AUTH = { email: 'you@company.com' };

/* =========================================================
   /verify-email
   ========================================================= */
const VF = { state: 'enter', attempts: 0, cdEnd: 0, real: false };
const VF_LEFT = 5;
const cdLeft = (end) => Math.max(0, Math.ceil((end - Date.now()) / 1000));
function vfBody() {
  const s = VF.state, mail = `<span class="au-mail">${bdi(maskEmail(AUTH.email))}</span>`;
  if (s === 'verified') return `<div class="au-center" role="status">${heading('check', 'ok', t('Email verified', 'تم التحقق من البريد'), t('Your account is ready. Next, set up your organization.', 'حسابك جاهز. الخطوة التالية: تجهيز مؤسستك.'))}
    <button class="btn btn-dark btn-lg au-block" data-act="continue" style="max-width:340px">${t('Continue to setup', 'المتابعة إلى الإعداد')}${ic('arrowRight', 16, 'class="flip"')}</button></div>`;
  if (s === 'expired') return `<div class="au-center" role="alert">${heading('clock', 'warn', t('This code has expired', 'انتهت صلاحية الرمز'), t('Codes are valid for 10 minutes. Request a new one to continue.', 'الرموز صالحة لمدة 10 دقائق. اطلب رمزًا جديدًا للمتابعة.'))}
    <button class="btn btn-dark btn-lg" data-act="resend-now">${ic('refresh', 16)}${t('Send a new code', 'إرسال رمز جديد')}</button></div>${backLogin()}`;
  const dis = s === 'verifying';
  return `${heading('mail', '', t('Verify your email', 'تحقق من بريدك'), `${t('Enter the 6-digit code we sent to', 'أدخل الرمز المكوّن من 6 أرقام الذي أرسلناه إلى')} ${mail}.`)}
    <div class="au-otp"><div class="x-otp" id="vf-otp" data-length="6" data-label='${opts([t('Verification code', 'رمز التحقق'), t('Verification code', 'رمز التحقق')])}' ${dis ? 'data-disabled="true"' : ''} ${s === 'invalid' ? `data-invalid="true" data-error='${opts([t('That code is not correct.', 'الرمز غير صحيح.'), t('That code is not correct.', 'الرمز غير صحيح.')])}'` : ''}></div></div>
    <div class="au-live" role="status" aria-live="polite">${s === 'verifying' ? `${spin()}<span class="muted">${t('Verifying…', 'جارٍ التحقق…')}</span>`
      : s === 'invalid' ? `<span class="error-text">${ic('alert', 12)}${t(`Incorrect code. ${VF_LEFT - VF.attempts} attempts left.`, `الرمز غير صحيح. تبقّى ${P.fmt.num(VF_LEFT - VF.attempts)} محاولات.`)}</span>`
      : `<span class="hint">${t('Demo code: 123456 (000000 simulates an expired code)', 'رمز التجربة: 123456 (الرمز 000000 يحاكي رمزًا منتهيًا)')}</span>`}</div>
    <div class="au-resend" id="vf-resend">${resendHtml(VF.cdEnd)}</div>
    <p class="au-foot"><a class="au-link" href="#/signup">${t('Wrong email? Start over', 'بريد خاطئ؟ ابدأ من جديد')}</a> · <a class="au-link" href="#/login">${t('Sign in', 'تسجيل الدخول')}</a></p>`;
}
function resendHtml(end) {
  const n = cdLeft(end);
  return `<span>${t("Didn't get it?", 'لم يصلك؟')}</span>${n > 0 ? `<span>${t('Resend available in', 'إعادة الإرسال بعد')} <span class="au-cd" id="vf-cd">${mmss(n)}</span></span>` : `<button class="au-link" type="button" data-act="resend">${t('Resend code', 'إعادة إرسال الرمز')}</button>`}`;
}
P.page('/verify-email', {
  title: ['Verify email', 'تحقق من البريد'], bare: true,
  render() {
    if (!VF.cdEnd) VF.cdEnd = Date.now() + 30000;
    return split('verify', vfBody(), demo('vf', [['enter', 'Enter code', 'إدخال الرمز'], ['verifying', 'Verifying', 'جارٍ التحقق'], ['invalid', 'Invalid', 'غير صحيح'], ['expired', 'Expired', 'منتهي'], ['verified', 'Verified', 'تم التحقق']], VF.state));
  },
  mount(root) {
    clearTm();
    const el = pg(root), body = P.$('#au-body', el);
    wire(el);
    const sync = () => P.$$('[data-demo="vf"] button', el).forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === VF.state));
    let redirect = null;
    const paint = (focus) => {
      body.innerHTML = vfBody(); P.enhance(body); sync();
      if (VF.state === 'invalid') { const o = P.$('#vf-otp', body); o && o.shake && o.shake(); }
      if (focus === 'otp') { const i = P.$('.x-otp input', body); i && i.focus(); }
      else if (focus === 'h') { const h = P.$('#au-h', body); h && h.focus(); }
      if (VF.state === 'verified' && VF.real) { P.toast(t('Email verified', 'تم التحقق من البريد')); redirect = sleep(() => { if (document.contains(el) && VF.state === 'verified') go(); }, 2200); }
    };
    const go = () => { VF.state = 'enter'; VF.attempts = 0; VF.real = false; VF.cdEnd = 0; P.go('/onboarding'); };
    const tick = () => {
      if (!document.contains(el)) return clearTm();
      const box = P.$('#vf-resend', el); if (!box) return;
      const n = cdLeft(VF.cdEnd), cd = P.$('#vf-cd', el);
      if (cd) { cd.textContent = mmss(n); if (n === 0) box.innerHTML = resendHtml(VF.cdEnd); }
    };
    TM = setInterval(tick, 1000);
    const resend = () => { VF.cdEnd = Date.now() + 30000; VF.state = 'enter'; VF.attempts = 0; paint('otp'); P.toast(t('A new code was sent to ', 'تم إرسال رمز جديد إلى ') + maskEmail(AUTH.email), { icon: 'mail' }); };
    paint();
    P.on(el, 'click', '[data-act]', (e, b) => { const a = b.dataset.act; if (a === 'resend' || a === 'resend-now') resend(); else if (a === 'continue') { redirect && clearTimeout(redirect); go(); } });
    P.on(el, 'click', '[data-demo="vf"] button', (e, b) => { VF.state = b.dataset.v; VF.real = false; if (VF.state === 'invalid') VF.attempts = Math.max(1, VF.attempts); paint(VF.state === 'enter' ? 'otp' : 'h'); });
    el.addEventListener('complete', (e) => {
      if (!e.target.closest('#vf-otp') || VF.state === 'verifying') return;
      const code = String(e.detail || ''); VF.state = 'verifying'; VF.real = true; paint();
      sleep(() => {
        if (!document.contains(el) || VF.state !== 'verifying') return;
        if (code === '123456') VF.state = 'verified';
        else if (code === '000000') VF.state = 'expired';
        else { VF.attempts++; VF.state = 'invalid'; }
        paint(VF.state === 'invalid' ? 'otp' : 'h');
      }, 900);
    });
  },
});

/* =========================================================
   /forgot-password
   ========================================================= */
const FG = { email: '', state: 'form', err: '', cdEnd: 0 };
function fgBody() {
  if (FG.state === 'sent') return `<div class="au-center" role="status">${heading('mail', 'ok', t('Check your email', 'تحقق من بريدك'), '')}
    <p>${t('If an account exists for', 'إذا كان هناك حساب مرتبط بـ')} <span class="au-mail">${bdi(FG.email)}</span>${t(', we have sent a link to reset the password. It expires in 30 minutes and works once.', ' فقد أرسلنا رابطًا لإعادة تعيين كلمة المرور. ينتهي خلال 30 دقيقة ويعمل مرة واحدة.')}</p>
    <p class="hint">${t("Nothing yet? Check your spam folder. For your privacy we show this message whether or not the email is registered.", 'لم يصل شيء؟ تفقّد البريد المزعج. لخصوصيتك نعرض هذه الرسالة سواء كان البريد مسجلًا أم لا.')}</p></div>
    <div class="au-resend" id="fg-resend" style="margin-top:18px">${fgResend()}</div>
    <div class="au-actions" style="justify-content:center"><button class="btn" data-act="change">${t('Use a different email', 'استخدام بريد آخر')}</button><button class="btn btn-dark" data-act="demo-link">${t('Open demo reset link', 'فتح رابط الاستعادة التجريبي')}${ic('arrowRight', 16, 'class="flip"')}</button></div>${backLogin()}`;
  return `${heading('key', '', t('Forgot your password?', 'نسيت كلمة المرور؟'), t("Enter your work email and we'll send you a link to reset it.", 'أدخل بريد العمل وسنرسل لك رابطًا لإعادة تعيينها.'))}
    <div data-summary aria-live="assertive"></div>
    <form class="au-form" data-form="forgot" novalidate>
      ${fld('fg-email', t('Work email', 'البريد الإلكتروني للعمل'), inp('fg-email', { type: 'email', value: FG.email, auto: 'username', mode: 'email', ph: 'name@company.com' }))}
      <button class="btn btn-dark btn-lg au-block" type="submit">${t('Send reset link', 'إرسال رابط الاستعادة')}${ic('arrowRight', 16, 'class="flip"')}</button>
    </form>${backLogin()}`;
}
function fgResend() {
  const n = cdLeft(FG.cdEnd);
  return `<span>${t("Didn't get it?", 'لم يصلك؟')}</span>${n > 0 ? `<span>${t('Resend in', 'إعادة الإرسال بعد')} <span class="au-cd" id="fg-cd">${mmss(n)}</span></span>` : `<button class="au-link" type="button" data-act="resend">${t('Resend link', 'إعادة إرسال الرابط')}</button>`}`;
}
P.page('/forgot-password', {
  title: ['Forgot password', 'نسيت كلمة المرور'], bare: true,
  render() { return split('forgot', fgBody()); },
  mount(root) {
    clearTm();
    const el = pg(root), body = P.$('#au-body', el);
    wire(el);
    const paint = (focus) => { body.innerHTML = fgBody(); P.enhance(body); if (focus === 'h') { const h = P.$('#au-h', body); h && h.focus(); } else if (focus === 'email') { const i = P.$('#fg-email', body); i && i.focus(); } };
    paint();
    if (FG.state === 'sent') TM = setInterval(() => { if (!document.contains(el)) return clearTm(); const c = P.$('#fg-cd', el); if (c) { const n = cdLeft(FG.cdEnd); c.textContent = mmss(n); if (!n) P.$('#fg-resend', el).innerHTML = fgResend(); } }, 1000);
    el.addEventListener('input', (e) => { if (e.target.id === 'fg-email') { FG.email = e.target.value; if (FG.err) { FG.err = ''; setErr(el, 'fg-email', ''); showSummary(el, []); } } });
    P.on(el, 'click', '[data-act]', (e, b) => {
      const a = b.dataset.act;
      if (a === 'change') { FG.state = 'form'; clearTm(); paint('email'); }
      else if (a === 'resend') { FG.cdEnd = Date.now() + 30000; P.$('#fg-resend', el).innerHTML = fgResend(); P.toast(t('If the account exists, a new link is on its way', 'إن كان الحساب موجودًا فرابط جديد في الطريق'), { icon: 'mail' }); }
      else if (a === 'demo-link') P.go('/reset-password/demo-token');
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault(); const v = FG.email.trim();
      if (!EMAIL.test(v)) { FG.err = 'bad'; const errs = [{ id: 'fg-email', msg: t('Enter a valid email address.', 'أدخل بريدًا إلكترونيًا صحيحًا.') }]; applyErrs(el, ['fg-email'], errs); showSummary(el, errs, true); return; }
      FG.state = 'sent'; FG.cdEnd = Date.now() + 30000; paint('h');
      TM = setInterval(() => { if (!document.contains(el)) return clearTm(); const c = P.$('#fg-cd', el); if (c) { const n = cdLeft(FG.cdEnd); c.textContent = mmss(n); if (!n) P.$('#fg-resend', el).innerHTML = fgResend(); } }, 1000);
      P.toast(t('Request received', 'تم استلام الطلب'), { icon: 'mail' });
    });
  },
});

/* =========================================================
   /reset-password/:token
   ========================================================= */
const RS = { token: null, pw: '', pw2: '', tried: false, done: false, busy: false };
const rsKind = (tok) => (tok === 'expired' ? 'expired' : tok === 'used' ? 'used' : 'valid');
function rsErrs() {
  const e = [], s = strength(RS.pw, {});
  if (!RS.pw) e.push({ id: 'rs-pw', msg: t('Enter a new password.', 'أدخل كلمة مرور جديدة.') });
  else if (!s.ok) e.push({ id: 'rs-pw', msg: t('Your password does not meet all the requirements.', 'كلمة المرور لا تستوفي كل المتطلبات.') });
  if (!RS.pw2) e.push({ id: 'rs-pw2', msg: t('Confirm your new password.', 'أكّد كلمة المرور الجديدة.') });
  else if (RS.pw2 !== RS.pw) e.push({ id: 'rs-pw2', msg: t('Passwords do not match.', 'كلمتا المرور غير متطابقتين.') });
  return e;
}
function rsBody(kind) {
  if (kind === 'expired') return `<div class="au-center" role="alert">${heading('clock', 'warn', t('This reset link has expired', 'انتهت صلاحية رابط الاستعادة'), t('Reset links are valid for 30 minutes. Request a new one to continue.', 'روابط الاستعادة صالحة لمدة 30 دقيقة. اطلب رابطًا جديدًا للمتابعة.'))}
    <a class="btn btn-dark btn-lg" href="#/forgot-password">${t('Request a new link', 'طلب رابط جديد')}</a></div>${backLogin()}`;
  if (kind === 'used') return `<div class="au-center" role="alert">${heading('ban', 'bad', t('This link was already used', 'تم استخدام هذا الرابط من قبل'), t('For your security, each reset link works once. If this was not you, reset your password again and review your sessions.', 'لأمانك يعمل كل رابط مرة واحدة. إن لم تكن أنت، أعد تعيين كلمة المرور وراجع جلساتك.'))}
    <a class="btn btn-dark btn-lg" href="#/login">${t('Sign in', 'تسجيل الدخول')}</a><a class="au-link" href="#/forgot-password">${t('Request a new link', 'طلب رابط جديد')}</a></div>`;
  if (RS.done) return `<div class="au-center" role="status">${heading('check', 'ok', t('Password updated', 'تم تحديث كلمة المرور'), t('Your password was changed and your other sessions were signed out. Sign in with your new password.', 'تم تغيير كلمة المرور وإنهاء جلساتك الأخرى. سجّل الدخول بكلمة المرور الجديدة.'))}
    <a class="btn btn-dark btn-lg" href="#/login" style="min-width:200px">${t('Sign in', 'تسجيل الدخول')}</a></div>`;
  return `${heading('lock', '', t('Set a new password', 'عيّن كلمة مرور جديدة'), t('Choose a strong password you have not used elsewhere.', 'اختر كلمة مرور قوية لم تستخدمها في مكان آخر.'))}
    <div data-summary aria-live="assertive"></div>
    <form class="au-form" data-form="reset" novalidate>
      ${fld('rs-pw', t('New password', 'كلمة المرور الجديدة'), pwInp('rs-pw', RS.pw, 'new-password'), { after: meterHtml('rs-pw') })}
      ${fld('rs-pw2', t('Confirm new password', 'تأكيد كلمة المرور الجديدة'), pwInp('rs-pw2', RS.pw2, 'new-password'), { after: '<div id="rs-match" aria-live="polite"></div>' })}
      <button class="btn btn-dark btn-lg au-block" type="submit" ${RS.busy ? 'disabled aria-busy="true"' : ''}>${RS.busy ? spin(true) + t('Updating…', 'جارٍ التحديث…') : t('Update password', 'تحديث كلمة المرور')}</button>
    </form>${backLogin()}`;
}
P.page('/reset-password/:token', {
  title: ['Reset password', 'إعادة تعيين كلمة المرور'], bare: true,
  render(params) {
    if (RS.token !== params.token) { Object.assign(RS, { token: params.token, pw: '', pw2: '', tried: false, done: false, busy: false }); }
    const k = rsKind(params.token);
    return split('forgot', rsBody(k), demo('rs', [['valid', 'Valid link', 'رابط صالح'], ['expired', 'Expired', 'منتهي'], ['used', 'Already used', 'مستخدم']], k));
  },
  mount(root, params) {
    clearTm();
    const el = pg(root), body = P.$('#au-body', el), kind = rsKind(params.token);
    wire(el);
    const live = () => { paintMeter(el, 'rs-pw', RS.pw, {}); const m = P.$('#rs-match', el); if (m) m.innerHTML = matchHtml(RS.pw, RS.pw2); };
    const paint = () => { body.innerHTML = rsBody(kind); P.enhance(body); live(); };
    paint();
    const refresh = () => { if (!RS.tried) return; const errs = rsErrs(); applyErrs(el, ['rs-pw', 'rs-pw2'], errs); showSummary(el, errs, false); };
    P.on(el, 'click', '[data-demo="rs"] button', (e, b) => { P.go('/reset-password/' + (b.dataset.v === 'valid' ? 'demo-token' : b.dataset.v)); });
    el.addEventListener('input', (e) => { const k = { 'rs-pw': 'pw', 'rs-pw2': 'pw2' }[e.target.id]; if (!k) return; RS[k] = e.target.value; live(); refresh(); });
    el.addEventListener('submit', (e) => {
      e.preventDefault(); if (RS.busy) return; RS.tried = true;
      const errs = rsErrs(); applyErrs(el, ['rs-pw', 'rs-pw2'], errs); showSummary(el, errs, true); if (errs.length) return;
      RS.busy = true; paint();
      sleep(() => { RS.busy = false; RS.done = true; if (!document.contains(el)) return; paint(); const h = P.$('#au-h', body); h && h.focus(); P.toast(t('Password updated', 'تم تحديث كلمة المرور')); }, 900);
    });
  },
});

/* =========================================================
   /onboarding — 5-step create-organization wizard
   ========================================================= */
const TAKEN = ['nile', 'atlas', 'acme', 'admin', 'plan', 'demo', 'test', 'app', 'support'];
const CUR = [['EGP', 'Egyptian pound', 'جنيه مصري'], ['SAR', 'Saudi riyal', 'ريال سعودي'], ['AED', 'UAE dirham', 'درهم إماراتي'], ['KWD', 'Kuwaiti dinar', 'دينار كويتي'], ['QAR', 'Qatari riyal', 'ريال قطري'], ['JOD', 'Jordanian dinar', 'دينار أردني'], ['MAD', 'Moroccan dirham', 'درهم مغربي'], ['USD', 'US dollar', 'دولار أمريكي'], ['EUR', 'Euro', 'يورو'], ['GBP', 'British pound', 'جنيه إسترليني']];
const DAYS = [['sun', 'Sunday', 'الأحد'], ['mon', 'Monday', 'الاثنين'], ['tue', 'Tuesday', 'الثلاثاء'], ['wed', 'Wednesday', 'الأربعاء'], ['thu', 'Thursday', 'الخميس'], ['fri', 'Friday', 'الجمعة'], ['sat', 'Saturday', 'السبت']];
const PRESETS = { sunthu: ['sun', 'mon', 'tue', 'wed', 'thu'], monfri: ['mon', 'tue', 'wed', 'thu', 'fri'], satthu: ['sat', 'sun', 'mon', 'tue', 'wed', 'thu'] };
const MODS = [
  { id: 'work', icon: 'checkSquare', n: ['Work', 'العمل'], d: ['Projects, tasks, boards and timelines.', 'المشاريع والمهام واللوحات والجداول الزمنية.'], st: ['ready'], locked: true },
  { id: 'approvals', icon: 'approve', n: ['Approvals', 'الموافقات'], d: ['Review and sign-off flows with a full decision history.', 'مسارات مراجعة واعتماد مع سجل كامل للقرارات.'], st: ['ready'] },
  { id: 'studio', icon: 'megaphone', n: ['Studio', 'الاستوديو'], d: ['Plan content and schedule social posts. Publishing is simulated until you connect real social accounts.', 'خطّط المحتوى وجدول المنشورات. النشر محاكى حتى تربط حسابات اجتماعية حقيقية.'], st: ['test', 'setup'] },
  { id: 'time', icon: 'clock', n: ['Time', 'الوقت'], d: ['Timers, timesheets and utilisation reports.', 'مؤقتات وجداول وقت وتقارير الاستغلال.'], st: ['ready'] },
  { id: 'portal', icon: 'portal', n: ['Client portal', 'بوابة العملاء'], d: ['Share work and collect approvals from clients. Needs a custom domain and DNS records before clients can use your own address.', 'شارك العمل واجمع موافقات العملاء. يحتاج نطاقًا مخصصًا وسجلات DNS قبل استخدام عنوانك الخاص.'], st: ['setup'] },
  { id: 'automation', icon: 'bolt', n: ['Automation', 'الأتمتة'], d: ['Rules and triggers. Runs in test mode (dry runs only) until an owner enables outbound actions and webhooks.', 'قواعد ومشغّلات. تعمل في وضع الاختبار (تجارب فقط) حتى يفعّل المالك الإجراءات الخارجية وwebhooks.'], st: ['test', 'setup'] },
  { id: 'ai', icon: 'sparkles', n: ['AI', 'الذكاء الاصطناعي'], d: ['Drafting and summaries. Needs a model provider key from an owner; until then it returns sample output only.', 'صياغة وملخصات. يحتاج مفتاح مزود نماذج من المالك؛ وحتى ذلك يعيد مخرجات تجريبية فقط.'], st: ['test', 'setup'] },
];
const ST = { ready: ['Ready', 'جاهز', 'green'], test: ['Test mode', 'وضع الاختبار', 'amber'], setup: ['Requires setup', 'يتطلب إعدادًا', 'violet'] };
let TZS = null;
function tzList() {
  if (TZS) return TZS;
  let z = []; try { z = Intl.supportedValuesOf('timeZone'); } catch (e) { /* older engines */ }
  if (!z.length) z = ['Africa/Cairo', 'Africa/Casablanca', 'Africa/Johannesburg', 'Africa/Lagos', 'Africa/Nairobi', 'America/Chicago', 'America/Los_Angeles', 'America/New_York', 'America/Sao_Paulo', 'Asia/Amman', 'Asia/Baghdad', 'Asia/Bahrain', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Riyadh', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'Europe/Berlin', 'Europe/London', 'Europe/Paris', 'Europe/Istanbul'];
  if (!z.includes('UTC')) z = ['UTC', ...z];
  TZS = z.map((n) => {
    let off = ''; try { off = new Intl.DateTimeFormat('en-US', { timeZone: n, timeZoneName: 'longOffset' }).formatToParts(P.now()).find((p) => p.type === 'timeZoneName').value.replace('GMT', 'UTC'); if (off === 'UTC') off = 'UTC+00:00'; } catch (e) { /* ignore */ }
    const l = off ? `${n} (${off})` : n; return [n, l, l];
  });
  return TZS;
}
const detectTz = () => { let z = 'Africa/Cairo'; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || z; } catch (e) { /* ignore */ } return tzList().some((x) => x[0] === z) ? z : 'Africa/Cairo'; };
const OB = { step: 0, name: '', slug: '', slugTouched: false, slugState: 'idle', color: '#2563EB', logo: '', locale: null, tz: null, currency: 'EGP', weekstart: 'sun', week: PRESETS.sunthu.slice(), invites: [{ email: '', role: 'employee' }], mods: { work: true, approvals: true, studio: true, time: true, portal: false, automation: false, ai: false }, creating: false, tried: false };
const OB_STEPS = [['Organization', 'المؤسسة'], ['Regional', 'الإعدادات الإقليمية'], ['Team', 'الفريق'], ['Modules', 'الوحدات'], ['Done', 'تم']];
const slugify = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
const slugOk = (s) => /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/.test(s) && !s.includes('--');
function obSlugStatus() {
  const s = OB.slugState;
  if (s === 'checking') return `<span class="au-status wait">${spin(true)}${t('Checking availability…', 'جارٍ التحقق من التوفر…')}</span>`;
  if (s === 'ok') return `<span class="au-status ok">${ic('check', 13)}${t('Available — your workspace will be at', 'متاح — سيكون مساحتك على')} <bdi dir="ltr">plan.app/${esc(OB.slug)}</bdi></span>`;
  if (s === 'taken') return `<span class="au-status bad">${ic('alert', 13)}${t('That address is taken. Try one of these:', 'هذا العنوان مأخوذ. جرّب أحد هذه:')}</span><div class="au-sugg">${[OB.slug + '-co', OB.slug + '-team', OB.slug + '-hq'].map((x) => `<button type="button" class="chip" data-sugg="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
  if (s === 'invalid') return `<span class="au-status bad">${ic('alert', 13)}${t('Use 3–32 lowercase letters, numbers or single hyphens.', 'استخدم من 3 إلى 32 حرفًا صغيرًا أو رقمًا أو شرطة مفردة.')}</span>`;
  return `<span class="au-status wait">${t('Lowercase letters, numbers and hyphens.', 'أحرف صغيرة وأرقام وشرطات.')}</span>`;
}
const obInit = () => { OB.locale ??= P.state.lang; OB.tz ??= detectTz(); };
function obCard() {
  const m = OB.name.trim() || t('Your organization', 'مؤسستك'), ini = (OB.name.trim().match(/[\p{L}\p{N}]+/gu) || ['P']).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `<div class="au-prev" id="ob-prev" aria-live="polite"><span class="logo" style="background:${esc(OB.color || '#111111')}" aria-hidden="true">${esc(ini)}</span><div><b>${esc(m)}</b><span>plan.app/${esc(OB.slug || 'your-address')}</span></div></div>`;
}
function obStep1() {
  return `<h2 id="au-h" tabindex="-1">${t('Create your organization', 'أنشئ مؤسستك')}</h2><p class="au-sub">${t('This is the workspace your team will share. You can change these later.', 'هذه هي مساحة العمل التي سيتشاركها فريقك. يمكنك تغييرها لاحقًا.')}</p>
    <div data-summary aria-live="assertive"></div>
    <div class="au-form">
      ${fld('ob-name', t('Organization name', 'اسم المؤسسة'), inp('ob-name', { value: OB.name, auto: 'organization', ph: t('e.g. Nile Digital Agency', 'مثال: وكالة النيل الرقمية') }))}
      ${fld('ob-slug', t('Workspace address', 'عنوان مساحة العمل'), `<div class="au-prefix"><span aria-hidden="true">plan.app/</span>${inp('ob-slug', { value: OB.slug, auto: 'off', ph: 'your-address', extra: 'autocapitalize="off" spellcheck="false" dir="ltr"' })}</div>`, { after: `<div id="ob-slugst" aria-live="polite">${obSlugStatus()}</div>` })}
      <div class="au-row2">
        <div class="field"><span class="label" id="ob-logo-l">${t('Logo', 'الشعار')} <span class="muted">(${t('optional', 'اختياري')})</span></span><div class="x-upload" id="ob-logo" data-name="logo" data-accept="image/*" data-max="2MB" data-multiple="false" aria-labelledby="ob-logo-l"></div></div>
        <div class="field"><span class="label" id="ob-col-l">${t('Brand color', 'لون العلامة')}</span><div class="x-color" id="ob-color" data-name="color" data-value="${esc(OB.color)}" data-label='${opts([t('Brand color', 'لون العلامة'), t('Brand color', 'لون العلامة')])}'></div></div>
      </div>
      ${obCard()}
    </div>`;
}
function obStep2() {
  const wk = (id) => OB.week.includes(id);
  const cur = CUR.map((c) => [c[0], `${c[0]} — ${c[1]}`, `${c[0]} — ${c[2]}`]);
  return `<h2 id="au-h" tabindex="-1">${t('Regional settings', 'الإعدادات الإقليمية')}</h2><p class="au-sub">${t('Used for dates, deadlines, reports and currency across your workspace.', 'تُستخدم للتواريخ والمواعيد والتقارير والعملة في مساحة عملك.')}</p>
    <div data-summary aria-live="assertive"></div>
    <div class="au-form">
      <div class="au-row2">
        <div class="field"><span class="label" id="ob-loc-l">${t('Default language', 'اللغة الافتراضية')}</span><div class="x-select" id="ob-locale" data-name="locale" data-value="${OB.locale}" data-options='${opts([['en', 'English', 'English'], ['ar', 'العربية (RTL)', 'العربية (RTL)']])}' data-label='${opts([t('Default language', 'اللغة الافتراضية'), t('Default language', 'اللغة الافتراضية')])}'></div></div>
        <div class="field"><span class="label" id="ob-cur-l">${t('Currency', 'العملة')}</span><div class="x-select" id="ob-currency" data-name="currency" data-value="${OB.currency}" data-options='${opts(cur)}' data-label='${opts([t('Currency', 'العملة'), t('Currency', 'العملة')])}'></div></div>
      </div>
      <div class="field"><span class="label" id="ob-tz-l">${t('Timezone (IANA)', 'المنطقة الزمنية (IANA)')}</span><div class="x-select" id="ob-tz" data-name="tz" data-value="${esc(OB.tz)}" data-options='${opts(tzList())}' data-label='${opts([t('Timezone', 'المنطقة الزمنية'), t('Timezone', 'المنطقة الزمنية')])}'></div><div class="hint">${t('Detected from your browser. Type to search, e.g. “Cairo”.', 'تم اكتشافها من متصفحك. اكتب للبحث مثل «Cairo».')}</div></div>
      <div class="field"><span class="label" id="ob-ws-l">${t('First day of the week', 'أول يوم في الأسبوع')}</span><div class="x-select" id="ob-weekstart" data-name="weekstart" data-value="${OB.weekstart}" data-options='${opts([['sat', 'Saturday', 'السبت'], ['sun', 'Sunday', 'الأحد'], ['mon', 'Monday', 'الاثنين']])}' data-label='${opts([t('First day of the week', 'أول يوم في الأسبوع'), t('First day of the week', 'أول يوم في الأسبوع')])}'></div></div>
      <fieldset class="field" id="ob-week" style="border:0;padding:0;margin:0;min-width:0"><legend class="label" style="padding:0">${t('Work week', 'أيام العمل')} <span class="req" aria-hidden="true">*</span></legend>
        <div class="au-weekrow"><span class="hint">${t('Used for capacity, due dates and timesheets.', 'تُستخدم للسعة والمواعيد وجداول الوقت.')}</span>
          <div class="seg" role="group" aria-label="${t('Presets', 'إعدادات جاهزة')}">${[['sunthu', 'Sun–Thu', 'الأحد–الخميس'], ['monfri', 'Mon–Fri', 'الاثنين–الجمعة'], ['satthu', 'Sat–Thu', 'السبت–الخميس']].map((p) => `<button type="button" data-preset="${p[0]}" aria-pressed="${PRESETS[p[0]].join() === [...OB.week].sort((a, b) => DAYS.findIndex((d) => d[0] === a) - DAYS.findIndex((d) => d[0] === b)).join()}">${t(p[1], p[2])}</button>`).join('')}</div></div>
        <div class="au-week">${DAYS.map((d) => `<label class="x-check"><input type="checkbox" data-day="${d[0]}" ${wk(d[0]) ? 'checked' : ''}> <span>${t(d[1], d[2])}</span></label>`).join('')}</div>
        <div class="error-text" id="ob-week-err" hidden></div></fieldset>
    </div>`;
}
function obStep3() {
  const roles = D.roles.filter((r) => !['owner', 'client'].includes(r.id)).map((r) => [r.id, r.label[0], r.label[1]]);
  return `<h2 id="au-h" tabindex="-1">${t('Invite your teammates', 'ادعُ زملاءك')}</h2><p class="au-sub">${t('Invitations are sent when the organization is created. You can skip this and invite people later from Members.', 'تُرسل الدعوات عند إنشاء المؤسسة. يمكنك التخطي والدعوة لاحقًا من صفحة الأعضاء.')}</p>
    <div data-summary aria-live="assertive"></div>
    <div class="au-inv" role="group" aria-label="${t('Teammates to invite', 'الزملاء المراد دعوتهم')}">${OB.invites.map((r, i) => `<div class="au-inv-row" data-row="${i}">
      <div class="field"><label class="sr-only" for="ob-em-${i}">${t('Email of teammate', 'بريد الزميل')} ${P.fmt.num(i + 1)}</label>${inp('ob-em-' + i, { type: 'email', value: r.email, mode: 'email', auto: 'off', ph: 'teammate@company.com', extra: `data-i="${i}"` })}<div class="error-text" id="ob-em-${i}-err" hidden></div></div>
      <div class="au-role"><div class="x-select" data-name="role" data-row="${i}" data-value="${r.role}" data-options='${opts(roles)}' data-label='${opts([t('Role', 'الدور') + ' ' + (i + 1), t('Role', 'الدور') + ' ' + (i + 1)])}'></div></div>
      <button type="button" class="btn btn-ghost btn-icon au-rm" data-rm="${i}" aria-label="${t('Remove teammate', 'إزالة الزميل')} ${P.fmt.num(i + 1)}" title="${t('Remove', 'إزالة')}">${ic('trash', 16)}</button></div>`).join('')}
      ${OB.invites.length < 10 ? `<div><button type="button" class="btn btn-sm" data-add>${ic('plus', 14)}${t('Add another', 'إضافة آخر')}</button></div>` : `<div class="hint">${t('You can invite up to 10 people here; add more later.', 'يمكنك دعوة 10 أشخاص هنا؛ أضف المزيد لاحقًا.')}</div>`}
    </div>`;
}
function obStep4() {
  return `<h2 id="au-h" tabindex="-1">${t('Choose your modules', 'اختر وحداتك')}</h2><p class="au-sub">${t('Turn on what you need now. Labels tell you honestly what works today and what needs setup.', 'فعّل ما تحتاجه الآن. التسميات توضّح بصدق ما يعمل اليوم وما يحتاج إعدادًا.')}</p>
    <div class="au-mods">${MODS.map((m) => `<div class="au-mod" data-on="${!!OB.mods[m.id]}"><div class="au-mod-head"><span class="au-mod-ico" aria-hidden="true">${ic(m.icon, 20)}</span><b id="ob-m-${m.id}">${t(m.n[0], m.n[1])}</b>
      <label class="x-switch"><input type="checkbox" data-mod="${m.id}" aria-labelledby="ob-m-${m.id}" ${OB.mods[m.id] ? 'checked' : ''} ${m.locked ? 'disabled' : ''}> <span class="sr-only">${t('Enable', 'تفعيل')}</span></label></div>
      <div class="badges">${m.st.map((s) => `<span class="badge b-${ST[s][2]}">${t(ST[s][0], ST[s][1])}</span>`).join('')}${m.locked ? `<span class="badge b-gray">${t('Always on', 'مفعّلة دائمًا')}</span>` : ''}</div>
      <p>${t(m.d[0], m.d[1])}</p></div>`).join('')}</div>`;
}
function obStep5() {
  const on = MODS.filter((m) => OB.mods[m.id]), setup = on.filter((m) => m.st.includes('setup')), invited = OB.invites.filter((r) => r.email.trim()).length;
  const cur = CUR.find((c) => c[0] === OB.currency);
  return `<div class="au-center" role="status"><div class="au-ico ok">${ic('check', 26)}</div><h2 id="au-h" tabindex="-1" class="au-h">${t(`${esc(OB.name)} is ready`, `${esc(OB.name)} جاهزة`)}</h2><p class="muted">${t('Your organization was created. You are its owner.', 'تم إنشاء مؤسستك. أنت مالكها.')}</p></div>
    <dl class="au-sumlist"><div><dt>${t('Workspace', 'مساحة العمل')}</dt><dd><bdi dir="ltr">plan.app/${esc(OB.slug)}</bdi></dd></div>
      <div><dt>${t('Timezone', 'المنطقة الزمنية')}</dt><dd><bdi dir="ltr">${esc(OB.tz)}</bdi></dd></div>
      <div><dt>${t('Currency', 'العملة')}</dt><dd>${esc(cur ? T([cur[0] + ' — ' + cur[1], cur[0] + ' — ' + cur[2]]) : OB.currency)}</dd></div>
      <div><dt>${t('Work week', 'أيام العمل')}</dt><dd>${P.fmt.num(OB.week.length)} ${t('days', 'أيام')}</dd></div>
      <div><dt>${t('Invitations', 'الدعوات')}</dt><dd>${invited ? `${P.fmt.num(invited)} ${t('queued', 'في الانتظار')}` : t('None yet', 'لا شيء بعد')}</dd></div>
      <div><dt>${t('Modules', 'الوحدات')}</dt><dd>${on.map((m) => t(m.n[0], m.n[1])).join(' · ')}</dd></div></dl>
    ${setup.length ? `<ul class="au-todo" aria-label="${t('Finish setup', 'أكمل الإعداد')}">${setup.map((m) => `<li>${ic('alert', 14)}<span><b>${t(m.n[0], m.n[1])}</b> — ${t(m.st.includes('test') ? 'runs in test mode until setup is finished.' : 'needs setup before it is fully usable.', m.st.includes('test') ? 'يعمل في وضع الاختبار حتى يكتمل الإعداد.' : 'يحتاج إعدادًا قبل أن يصبح قابلًا للاستخدام كاملًا.')}</span></li>`).join('')}</ul>` : ''}
    <div class="au-actions" style="justify-content:center;margin-top:24px"><button type="button" class="btn btn-dark btn-lg" data-ob="finish">${t('Go to dashboard', 'الذهاب إلى لوحة التحكم')}${ic('arrowRight', 16, 'class="flip"')}</button></div>`;
}
function obStepper() {
  return `<p class="au-stepcap" aria-hidden="true">${t(`Step ${OB.step + 1} of 5 · ${OB_STEPS[OB.step][0]}`, `الخطوة ${P.fmt.num(OB.step + 1)} من ${P.fmt.num(5)} · ${OB_STEPS[OB.step][1]}`)}</p>
    <ol class="au-steps" aria-label="${t('Setup progress', 'تقدم الإعداد')}">${OB_STEPS.map((s, i) => {
    const cur = i === OB.step, done = i < OB.step, inner = `<span class="n" aria-hidden="true">${done ? ic('check', 14) : P.fmt.num(i + 1)}</span><span class="l">${t(s[0], s[1])}</span>`;
    return `<li class="au-step ${done ? 'done' : ''}" ${cur ? 'aria-current="step"' : ''}>${done && OB.step < 4 ? `<button type="button" data-goto="${i}" aria-label="${t('Go back to step', 'العودة إلى الخطوة')} ${P.fmt.num(i + 1)}: ${t(s[0], s[1])}">${inner}</button>` : inner}<span class="sr-only">${done ? t('(completed)', '(مكتملة)') : cur ? t('(current step)', '(الخطوة الحالية)') : ''}</span></li>`;
  }).join('')}</ol>${ui.progress(Math.min(1, (OB.step + (OB.step === 4 ? 1 : 0)) / 5 + (OB.step === 4 ? 0 : 0.0)), true)}`;
}
function obNav() {
  if (OB.step === 4) return '';
  const last = OB.step === 3;
  return `<div class="au-nav"><button type="button" class="btn" data-ob="back" ${OB.step === 0 ? 'disabled' : ''}>${ic('chevLeft', 14, 'class="flip"')}${t('Back', 'رجوع')}</button>
    <div class="grow">${OB.step === 2 ? `<button type="button" class="btn btn-ghost" data-ob="skip">${t('Skip for now', 'تخطَّ الآن')}</button>` : ''}<button type="submit" class="btn btn-dark" ${OB.creating ? 'disabled aria-busy="true"' : ''}>${OB.creating ? spin(true) + t('Creating…', 'جارٍ الإنشاء…') : (last ? t('Create organization', 'إنشاء المؤسسة') : t('Next', 'التالي') + ic('chevRight', 14, 'class="flip"'))}</button></div></div>
    <p class="hint" style="margin:10px 0 0;text-align:end">${t('Tip: Alt + ← / → to go back or forward', 'نصيحة: Alt + ← / → للرجوع أو التقدم')}</p>`;
}
function obErrs(step) {
  const e = [];
  if (step === 0) {
    const n = OB.name.trim();
    if (n.length < 2) e.push({ id: 'ob-name', msg: t('Enter your organization name (at least 2 characters).', 'أدخل اسم المؤسسة (حرفان على الأقل).') });
    if (!OB.slug) e.push({ id: 'ob-slug', msg: t('Choose a workspace address.', 'اختر عنوان مساحة العمل.') });
    else if (!slugOk(OB.slug)) e.push({ id: 'ob-slug', msg: t('Use 3–32 lowercase letters, numbers or single hyphens.', 'استخدم من 3 إلى 32 حرفًا صغيرًا أو رقمًا أو شرطة مفردة.') });
    else if (OB.slugState === 'taken') e.push({ id: 'ob-slug', msg: t('That address is taken. Pick another.', 'هذا العنوان مأخوذ. اختر آخر.') });
    else if (OB.slugState === 'checking') e.push({ id: 'ob-slug', msg: t('Wait for the availability check to finish.', 'انتظر انتهاء التحقق من التوفر.') });
    if (!/^#[0-9a-f]{6}$/i.test(OB.color || '')) e.push({ id: 'ob-color', msg: t('Pick a valid brand color.', 'اختر لون علامة صحيحًا.') });
  } else if (step === 1) {
    if (!OB.tz) e.push({ id: 'ob-tz', msg: t('Choose a timezone.', 'اختر منطقة زمنية.') });
    if (!OB.currency) e.push({ id: 'ob-currency', msg: t('Choose a currency.', 'اختر عملة.') });
    if (!OB.week.length) e.push({ id: 'ob-week', msg: t('Select at least one work day.', 'اختر يوم عمل واحدًا على الأقل.') });
  } else if (step === 2) {
    const seen = new Set();
    OB.invites.forEach((r, i) => {
      const v = r.email.trim().toLowerCase(); if (!v) return;
      if (!EMAIL.test(v)) e.push({ id: 'ob-em-' + i, msg: t(`Row ${i + 1}: enter a valid email.`, `الصف ${P.fmt.num(i + 1)}: أدخل بريدًا صحيحًا.`) });
      else if (seen.has(v)) e.push({ id: 'ob-em-' + i, msg: t(`Row ${i + 1}: this email is already in the list.`, `الصف ${P.fmt.num(i + 1)}: هذا البريد مضاف بالفعل.`) });
      seen.add(v);
    });
  }
  return e;
}
P.page('/onboarding', {
  title: ['Create organization', 'إنشاء مؤسسة'], bare: true,
  render() {
    obInit();
    return `<div class="au-pg au-solo"><div class="au-solo-bar">${brand()}<div class="row">${themeLang()}</div></div>
      <main class="au-solo-main" id="main" tabindex="-1"><div class="au-wide"><div id="ob-top"></div><form id="ob-form" novalidate><div class="au-ob-body" id="ob-body"></div><div id="ob-nav"></div></form></div></main></div>`;
  },
  mount(root) {
    clearTm(); obInit();
    const el = pg(root), body = P.$('#ob-body', el), nav = P.$('#ob-nav', el), top = P.$('#ob-top', el);
    wire(el);
    let slugTimer = null;
    const STEP = [obStep1, obStep2, obStep3, obStep4, obStep5];
    const paint = (focus) => {
      top.innerHTML = obStepper(); body.innerHTML = STEP[OB.step](); nav.innerHTML = obNav(); P.enhance(el);
      if (OB.step === 0 && OB.slug) checkSlug(true);
      if (focus) { const h = P.$('#au-h', body); h && h.focus(); }
    };
    const go = (n, focus = true) => { OB.step = Math.max(0, Math.min(4, n)); OB.tried = false; paint(focus); };
    const checkSlug = (instant) => {
      clearTimeout(slugTimer);
      if (!OB.slug) { OB.slugState = 'idle'; } else if (!slugOk(OB.slug)) { OB.slugState = 'invalid'; } else if (instant && OB.slugState !== 'checking') { OB.slugState = TAKEN.includes(OB.slug) ? 'taken' : 'ok'; } else {
        OB.slugState = 'checking';
        slugTimer = sleep(() => { OB.slugState = TAKEN.includes(OB.slug) ? 'taken' : 'ok'; const s = P.$('#ob-slugst', el); if (s) s.innerHTML = obSlugStatus(); if (OB.tried) refreshErr(); }, 600);
      }
      const s = P.$('#ob-slugst', el); if (s) s.innerHTML = obSlugStatus();
    };
    const IDS = [['ob-name', 'ob-slug', 'ob-color'], ['ob-tz', 'ob-currency', 'ob-week'], []];
    const applyAll = (errs) => {
      const ids = IDS[OB.step] || [];
      if (OB.step === 0) { applyErrs(el, ['ob-name', 'ob-slug'], errs); setCtlErr(el, 'ob-color', (errs.find((x) => x.id === 'ob-color') || {}).msg || ''); }
      else if (OB.step === 1) { setCtlErr(el, 'ob-tz', (errs.find((x) => x.id === 'ob-tz') || {}).msg || ''); setCtlErr(el, 'ob-currency', (errs.find((x) => x.id === 'ob-currency') || {}).msg || ''); const w = errs.find((x) => x.id === 'ob-week'), we = P.$('#ob-week-err', el); we.hidden = !w; we.innerHTML = w ? ic('alert', 12) + w.msg : ''; }
      else if (OB.step === 2) OB.invites.forEach((r, i) => setErr(el, 'ob-em-' + i, (errs.find((x) => x.id === 'ob-em-' + i) || {}).msg || ''));
      void ids;
    };
    const refreshErr = () => { if (!OB.tried) return; const errs = obErrs(OB.step); applyAll(errs); showSummary(el, errs, false); };
    const next = () => {
      if (OB.creating) return;
      OB.tried = true; const errs = obErrs(OB.step); applyAll(errs); showSummary(el, errs, true);
      if (errs.length) { const first = errs[0]; focusTarget(el, first.id); const s = P.$('.au-sum', el); s && s.focus(); return; }
      if (OB.step === 3) {
        OB.creating = true; nav.innerHTML = obNav();
        sleep(() => { OB.creating = false; if (!document.contains(el)) return; go(4); P.toast(t('Organization created', 'تم إنشاء المؤسسة'), { icon: 'building' }); }, 1100);
        return;
      }
      go(OB.step + 1);
    };
    paint(false);
    el.addEventListener('submit', (e) => { e.preventDefault(); if (OB.step < 4) next(); });
    P.on(el, 'click', '[data-ob]', (e, b) => {
      const a = b.dataset.ob;
      if (a === 'back') go(OB.step - 1);
      else if (a === 'skip') { OB.invites = [{ email: '', role: 'employee' }]; go(3); }
      else if (a === 'finish') { P.toast(t('Welcome to PLAN', 'مرحبًا بك في PLAN'), { icon: 'check' }); OB.step = 0; P.go('/dashboard'); }
    });
    P.on(el, 'click', '[data-goto]', (e, b) => go(+b.dataset.goto));
    P.on(el, 'click', '[data-sugg]', (e, b) => { OB.slug = b.dataset.sugg; OB.slugTouched = true; const i = P.$('#ob-slug', el); i.value = OB.slug; checkSlug(); setErr(el, 'ob-slug', ''); updPrev(); i.focus(); });
    P.on(el, 'click', '[data-preset]', (e, b) => { OB.week = PRESETS[b.dataset.preset].slice(); paint(false); const nb = P.$(`[data-preset="${b.dataset.preset}"]`, el); nb && nb.focus(); });
    P.on(el, 'click', '[data-add]', () => { OB.invites.push({ email: '', role: 'employee' }); paint(false); const i = P.$(`#ob-em-${OB.invites.length - 1}`, el); i && i.focus(); });
    P.on(el, 'click', '[data-rm]', (e, b) => {
      const i = +b.dataset.rm; OB.invites.splice(i, 1); if (!OB.invites.length) OB.invites.push({ email: '', role: 'employee' });
      paint(false); const f = P.$(`#ob-em-${Math.min(i, OB.invites.length - 1)}`, el); f && f.focus(); P.toast(t('Row removed', 'تمت إزالة الصف'), { icon: 'trash' });
    });
    const updPrev = () => { const p = P.$('#ob-prev', el); if (p) p.outerHTML = obCard(); };
    el.addEventListener('input', (e) => {
      const id = e.target.id;
      if (id === 'ob-name') { OB.name = e.target.value; if (!OB.slugTouched) { OB.slug = slugify(OB.name); const s = P.$('#ob-slug', el); s.value = OB.slug; checkSlug(); } updPrev(); refreshErr(); }
      else if (id === 'ob-slug') { OB.slug = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); e.target.value = OB.slug; OB.slugTouched = true; checkSlug(); updPrev(); refreshErr(); }
      else if (/^ob-em-\d+$/.test(id)) { OB.invites[+e.target.dataset.i].email = e.target.value; refreshErr(); }
    });
    el.addEventListener('change', (e) => {
      const tg = e.target;
      if (tg.matches && tg.matches('[data-day]')) { const d = tg.dataset.day; OB.week = tg.checked ? [...OB.week, d] : OB.week.filter((x) => x !== d); P.$$('[data-preset]', el).forEach((b) => b.setAttribute('aria-pressed', String(PRESETS[b.dataset.preset].join() === DAYS.map((x) => x[0]).filter((x) => OB.week.includes(x)).join()))); refreshErr(); return; }
      if (tg.matches && tg.matches('[data-mod]')) { OB.mods[tg.dataset.mod] = tg.checked; tg.closest('.au-mod').dataset.on = String(tg.checked); P.toast(t(MODS.find((m) => m.id === tg.dataset.mod).n[0], MODS.find((m) => m.id === tg.dataset.mod).n[1]) + ': ' + (tg.checked ? t('on', 'مفعّلة') : t('off', 'متوقفة')), { icon: 'check' }); return; }
      const host = tg.closest && tg.closest('.x-select,.x-color,.x-upload'); if (!host) return;
      const v = e.detail; const n = host.dataset.name;
      if (n === 'role') OB.invites[+host.dataset.row].role = v;
      else if (n === 'color') { OB.color = v; updPrev(); refreshErr(); }
      else if (n === 'logo') { OB.logo = v && v[0] ? v[0].name : ''; if (v && v.length) P.toast(t('Logo uploaded', 'تم رفع الشعار'), { icon: 'image' }); }
      else if (n === 'locale') { OB.locale = v; }
      else if (n in OB) { OB[n] = v; refreshErr(); }
    });
    const key = (e) => {
      if (!document.contains(el)) return document.removeEventListener('keydown', key);
      if (!e.altKey || e.ctrlKey || e.metaKey || OB.step > 3) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); const rtl = document.dir === 'rtl', fwd = (e.key === 'ArrowRight') !== rtl;
      if (fwd) next(); else if (OB.step > 0) go(OB.step - 1);
    };
    document.addEventListener('keydown', key);
  },
});

/* =========================================================
   /account/security  (inside app shell)
   ========================================================= */
const NOW = () => P.now().getTime();
const AC = {
  inited: false, name: '', lang: 'en', theme: 'light', dirty: false,
  pw: { cur: '', n: '', n2: '', out: true, tried: false },
  mfa: { stage: 'off', err: false, codes: [], gen: 0, saved: false },
  sessions: [
    { id: 's1', cur: true, icon: 'monitor', dev: ['Chrome 131 on Windows 11', 'Chrome 131 على Windows 11'], loc: ['Cairo, Egypt', 'القاهرة، مصر'], ip: '203.0.113.24', at: 0 },
    { id: 's2', icon: 'phone', dev: ['Safari on iPhone 15', 'Safari على iPhone 15'], loc: ['Cairo, Egypt', 'القاهرة، مصر'], ip: '203.0.113.87', at: -2 * 3600e3 },
    { id: 's3', icon: 'monitor', dev: ['Firefox 133 on macOS', 'Firefox 133 على macOS'], loc: ['Alexandria, Egypt', 'الإسكندرية، مصر'], ip: '198.51.100.12', at: -3 * 864e5 },
    { id: 's4', icon: 'phone', dev: ['PLAN mobile app on Android 15', 'تطبيق PLAN على Android 15'], loc: ['Dubai, UAE', 'دبي، الإمارات'], ip: '198.51.100.201', at: -9 * 864e5 },
  ],
};
const SECRET = 'JBSWY3DPEHPK3PXP';
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function genCodes(g) { const r = rng(7919 + g * 104729), al = 'abcdefghjkmnpqrstuvwxyz23456789'; return Array.from({ length: 10 }, () => { const c = Array.from({ length: 8 }, () => al[Math.floor(r() * al.length)]).join(''); return c.slice(0, 4) + '-' + c.slice(4); }); }
function qrSvg() {
  const N = 25, r = rng(424242), grid = Array.from({ length: N }, () => Array(N).fill(0));
  const fin = (x, y) => { for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) grid[y + j][x + i] = (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4)) ? 1 : 0; };
  const inFin = (x, y) => (x < 8 && y < 8) || (x >= N - 8 && y < 8) || (x < 8 && y >= N - 8);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!inFin(x, y)) grid[y][x] = r() > 0.52 ? 1 : 0;
  fin(0, 0); fin(N - 7, 0); fin(0, N - 7);
  let d = ''; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (grid[y][x]) d += `M${x + 2} ${y + 2}h1v1h-1z`;
  return `<svg viewBox="0 0 ${N + 4} ${N + 4}" role="img" aria-label="${t('QR code placeholder (not scannable in this reference)', 'عنصر نائب لرمز QR (غير قابل للمسح في هذا المرجع)')}" shape-rendering="crispEdges"><rect width="${N + 4}" height="${N + 4}" fill="#fff"/><path d="${d}" fill="currentColor"/></svg>`;
}
const grp = (s) => s.match(/.{1,4}/g).join(' ');
function acInit() {
  if (AC.inited) return; const m = D.me(); AC.inited = true; AC.name = T(m.name); AC.lang = P.state.lang; AC.theme = localStorage.getItem('plan-ref:themePref') || P.state.theme;
}
function secHead(id, icon, title, sub, right = '') { return `<div class="au-sec-head"><div><h2 id="${id}-h">${title}</h2><p>${sub}</p></div>${right}</div>`; }
function profBody() {
  const m = D.me();
  return `${secHead('au-profile', 'user', t('Profile', 'الملف الشخصي'), t('How you appear to teammates, and how PLAN looks for you.', 'كيف تظهر لزملائك وكيف يبدو PLAN لك.'))}
    <div class="au-prof">${ui.avatar(m.id, 'lg')}<div><div class="label" id="ac-ph-l" style="margin-bottom:6px">${t('Profile photo', 'الصورة الشخصية')}</div><div class="x-upload" id="ac-photo" data-name="photo" data-accept="image/*" data-max="2MB" data-multiple="false" aria-labelledby="ac-ph-l"></div></div></div>
    <div data-summary="profile" aria-live="assertive"></div>
    <form class="au-form" data-form="profile" novalidate aria-labelledby="au-profile-h">
      <div class="au-cols">
        ${fld('ac-name', t('Full name', 'الاسم الكامل'), inp('ac-name', { value: AC.name, auto: 'name' }))}
        ${fld('ac-email', t('Email', 'البريد الإلكتروني'), inp('ac-email', { value: m.email, extra: 'readonly' }), { req: false, hint: t('Managed by your identity provider.', 'تُدار من مزود الهوية.') })}
      </div>
      <div class="au-cols">
        <div class="field"><span class="label" id="ac-lang-l">${t('Language', 'اللغة')}</span><div class="x-select" id="ac-lang" data-name="lang" data-value="${AC.lang}" data-options='${opts([['en', 'English', 'English'], ['ar', 'العربية', 'العربية']])}' data-label='${opts([t('Language', 'اللغة'), t('Language', 'اللغة')])}'></div></div>
        <div class="field"><span class="label" id="ac-th-l">${t('Theme', 'المظهر')}</span>${ui.seg([['light', t('Light', 'فاتح')], ['dark', t('Dark', 'داكن')], ['system', t('System', 'النظام')]], AC.theme, 'theme').replace('data-seg="theme"', 'data-seg="theme" aria-labelledby="ac-th-l"')}</div>
      </div>
      <div class="au-actions" style="margin-top:4px"><button class="btn btn-dark" type="submit">${t('Save profile', 'حفظ الملف')}</button></div>
    </form>`;
}
function pwBody() {
  return `${secHead('au-password', 'lock', t('Password', 'كلمة المرور'), t('Use a long, unique password. Changing it can sign you out elsewhere.', 'استخدم كلمة مرور طويلة وفريدة. قد يؤدي تغييرها إلى تسجيل خروجك من أجهزة أخرى.'))}
    <div data-summary="pw" aria-live="assertive"></div>
    <form class="au-form" data-form="pw" novalidate aria-labelledby="au-password-h" style="max-width:480px">
      ${fld('ac-cur', t('Current password', 'كلمة المرور الحالية'), pwInp('ac-cur', AC.pw.cur, 'current-password'))}
      ${fld('ac-new', t('New password', 'كلمة المرور الجديدة'), pwInp('ac-new', AC.pw.n, 'new-password'), { after: meterHtml('ac-new') })}
      ${fld('ac-new2', t('Confirm new password', 'تأكيد كلمة المرور الجديدة'), pwInp('ac-new2', AC.pw.n2, 'new-password'), { after: '<div id="ac-match" aria-live="polite"></div>' })}
      <label class="x-check"><input type="checkbox" id="ac-out" ${AC.pw.out ? 'checked' : ''}> <span>${t('Sign out of all other devices', 'تسجيل الخروج من كل الأجهزة الأخرى')}</span></label>
      <div class="au-actions" style="margin-top:0"><button class="btn btn-dark" type="submit">${t('Change password', 'تغيير كلمة المرور')}</button></div>
    </form>`;
}
function mfaBody() {
  const s = AC.mfa.stage, head = (badge) => secHead('au-mfa', 'shield', t('Two-step verification', 'التحقق بخطوتين'), t('Add a second step at sign-in with an authenticator app.', 'أضف خطوة ثانية عند الدخول عبر تطبيق مصادقة.'), badge);
  if (s === 'off') return `${head(`<span class="badge b-amber">${t('Not enabled', 'غير مفعّل')}</span>`)}<div class="banner warn" style="margin-bottom:16px">${ic('alert', 18)}<div>${t('Your role has elevated access. Turning on two-step verification protects your account if your password leaks.', 'دورك يملك صلاحيات مرتفعة. تفعيل التحقق بخطوتين يحمي حسابك إذا تسربت كلمة المرور.')}</div></div>
    <button class="btn btn-dark" data-mfa="start">${ic('shield', 16)}${t('Set up authenticator app', 'إعداد تطبيق المصادقة')}</button>`;
  if (s === 'setup') return `${head(`<span class="badge b-blue">${t('Setting up', 'قيد الإعداد')}</span>`)}
    <div class="au-qr"><div class="au-qr-box">${qrSvg()}<small>${t('Placeholder — not scannable', 'عنصر نائب — غير قابل للمسح')}</small></div>
      <div class="au-qr-side">
        <div><b>1. ${t('Scan or enter the key', 'امسح الرمز أو أدخل المفتاح')}</b><p class="muted" style="margin:4px 0 8px">${t('Open Google Authenticator, 1Password, Authy or similar, then add an account.', 'افتح Google Authenticator أو 1Password أو Authy أو ما يشابهها وأضف حسابًا.')}</p>
          <div class="au-secret"><code aria-label="${t('Setup key', 'مفتاح الإعداد')}">${grp(SECRET)}</code><button class="btn btn-sm" data-mfa="copy-secret">${ic('copy', 14)}${t('Copy key', 'نسخ المفتاح')}</button></div></div>
        <div><b id="mfa-otp-l">2. ${t('Enter the 6-digit code', 'أدخل الرمز المكوّن من 6 أرقام')}</b>
          <div style="margin:10px 0 6px"><div class="x-otp" id="mfa-otp" data-length="6" data-label='${opts([t('Authenticator code', 'رمز المصادقة'), t('Authenticator code', 'رمز المصادقة')])}' ${AC.mfa.err ? `data-invalid="true" data-error='${opts([t('That code is not correct. Try again.', 'الرمز غير صحيح. حاول مرة أخرى.'), t('That code is not correct. Try again.', 'الرمز غير صحيح. حاول مرة أخرى.')])}'` : ''}></div></div>
          <div class="hint" aria-live="polite">${AC.mfa.err ? '' : t('Demo code: 123456', 'رمز التجربة: 123456')}</div></div>
        <div><button class="btn btn-ghost btn-sm" data-mfa="cancel">${t('Cancel', 'إلغاء')}</button></div></div></div>`;
  if (s === 'codes') return `${head(`<span class="badge b-green">${t('Enabled', 'مفعّل')}</span>`)}
    <div class="banner success" role="status">${ic('check', 18)}<div><b>${t('Two-step verification is on', 'التحقق بخطوتين مفعّل')}</b><div>${t('Save these recovery codes now. Each works once if you lose your authenticator. We cannot show them again.', 'احفظ رموز الاسترداد الآن. يعمل كل رمز مرة واحدة إذا فقدت تطبيق المصادقة. لا يمكننا عرضها مجددًا.')}</div></div></div>
    <ul class="au-codes" aria-label="${t('Recovery codes', 'رموز الاسترداد')}">${AC.mfa.codes.map((c) => `<li>${c}</li>`).join('')}</ul>
    <div class="au-actions" style="margin-top:0"><button class="btn" data-mfa="copy-codes">${ic('copy', 16)}${t('Copy codes', 'نسخ الرموز')}</button><button class="btn" data-mfa="dl-codes">${ic('download', 16)}${t('Download .txt', 'تنزيل .txt')}</button></div>
    <label class="x-check" style="margin-top:16px"><input type="checkbox" id="mfa-saved" ${AC.mfa.saved ? 'checked' : ''}> <span>${t('I have saved my recovery codes somewhere safe', 'حفظت رموز الاسترداد في مكان آمن')}</span></label>
    <div class="au-actions"><button class="btn btn-dark" data-mfa="done" ${AC.mfa.saved ? '' : 'disabled'}>${t('Done', 'تم')}</button></div>`;
  return `${head(`<span class="badge b-green">${t('Enabled', 'مفعّل')}</span>`)}
    <dl class="au-kv"><div><dt>${t('Method', 'الطريقة')}</dt><dd>${ic('phone', 16)}${t('Authenticator app (TOTP)', 'تطبيق مصادقة (TOTP)')}</dd></div><div><dt>${t('Recovery codes', 'رموز الاسترداد')}</dt><dd>${t('10 unused codes', '10 رموز غير مستخدمة')}</dd></div></dl>
    <div class="au-actions"><button class="btn" data-mfa="regen">${ic('refresh', 16)}${t('Regenerate recovery codes', 'إعادة توليد رموز الاسترداد')}</button><button class="btn btn-danger" data-mfa="off">${t('Turn off', 'إيقاف')}</button></div>`;
}
const ago = (ms) => (ms === 0 ? t('Active now', 'نشط الآن') : P.fmt.rel(new Date(NOW() + ms)));
function sessBody() {
  const others = AC.sessions.filter((s) => !s.cur).length;
  return `${secHead('au-sessions', 'monitor', t('Active sessions', 'الجلسات النشطة'), t('Devices currently signed in to your account. Revoke any you do not recognise.', 'الأجهزة المسجّل دخولها حاليًا. أنهِ أي جلسة لا تعرفها.'), `<button class="btn btn-sm btn-danger" data-sess="all" ${others ? '' : 'disabled'}>${t('Sign out all other sessions', 'إنهاء كل الجلسات الأخرى')}</button>`)}
    <ul class="au-sess" aria-label="${t('Sessions', 'الجلسات')}">${AC.sessions.map((s) => `<li><span class="dev" aria-hidden="true">${ic(s.icon, 20)}</span>
      <div class="main"><b>${t(s.dev[0], s.dev[1])} ${s.cur ? `<span class="badge b-green">${t('This device', 'هذا الجهاز')}</span>` : ''}</b><span>${t(s.loc[0], s.loc[1])} · <bdi dir="ltr">${s.ip}</bdi> · ${ago(s.at)}</span></div>
      ${s.cur ? '' : `<button class="btn btn-sm" data-sess="${s.id}" aria-label="${t('Revoke session', 'إنهاء الجلسة')}: ${esc(t(s.dev[0], s.dev[1]))}">${t('Revoke', 'إنهاء')}</button>`}</li>`).join('')}</ul>
    ${others ? '' : `<p class="muted" style="margin:10px 0 0" role="status">${t('No other active sessions.', 'لا توجد جلسات نشطة أخرى.')}</p>`}`;
}
const ISS = 'https://id.plan.example/realms/plan', SUB = '3f7c1a52-9b8e-4d2a-a6c4-5e0d8b21f7a9';
function idBody() {
  const m = D.me();
  return `${secHead('au-identity', 'key', t('Connected identity', 'الهوية المرتبطة'), t('Your PLAN account is linked to this identity provider login.', 'حساب PLAN مرتبط بتسجيل الدخول لدى مزود الهوية هذا.'), `<span class="badge b-green">${t('Linked', 'مرتبط')}</span>`)}
    <dl class="au-kv">
      <div><dt>${t('Provider', 'المزود')}</dt><dd>${ic('shield', 16)}Keycloak (OpenID Connect)</dd></div>
      <div><dt>${t('Issuer', 'المُصدِر')}</dt><dd><code>${ISS}</code><button class="btn btn-ghost btn-icon btn-sm" data-id="issuer" aria-label="${t('Copy issuer', 'نسخ المُصدِر')}" title="${t('Copy', 'نسخ')}">${ic('copy', 15)}</button></dd></div>
      <div><dt>${t('Subject (sub)', 'المعرّف (sub)')}</dt><dd><code>${SUB}</code><button class="btn btn-ghost btn-icon btn-sm" data-id="sub" aria-label="${t('Copy subject', 'نسخ المعرّف')}" title="${t('Copy', 'نسخ')}">${ic('copy', 15)}</button></dd></div>
      <div><dt>${t('Email', 'البريد')}</dt><dd><bdi>${esc(m.email)}</bdi><span class="badge b-green">${t('Verified', 'موثّق')}</span></dd></div>
      <div><dt>${t('Linked since', 'مرتبط منذ')}</dt><dd>${P.fmt.dateLong('2026-03-14')}</dd></div>
      <div><dt>${t('Last sign-in', 'آخر دخول')}</dt><dd>${P.fmt.rel(new Date(NOW() - 36e5))}</dd></div>
    </dl>
    <div class="banner info" style="margin-top:16px">${ic('info', 18)}<div>${t('Your organization identifies you by issuer + subject, not by email, so changing your email at the provider will not detach your account. Password and session policies may also be enforced by Keycloak.', 'تتعرف مؤسستك عليك بالمُصدِر والمعرّف وليس بالبريد، فتغيير بريدك لدى المزود لن يفصل حسابك. وقد تُفرض سياسات كلمة المرور والجلسات من Keycloak أيضًا.')}</div></div>
    <div class="au-actions"><button class="btn" data-id="console">${ic('link', 16)}${t('Open Keycloak account console', 'فتح لوحة حساب Keycloak')}</button></div>`;
}
P.page('/account/security', {
  title: ['Account security', 'أمان الحساب'], nav: 'none',
  render() {
    acInit();
    const lnk = [['au-sec-profile', 'user', t('Profile', 'الملف الشخصي')], ['au-sec-password', 'lock', t('Password', 'كلمة المرور')], ['au-sec-mfa', 'shield', t('Two-step verification', 'التحقق بخطوتين')], ['au-sec-sessions', 'monitor', t('Sessions', 'الجلسات')], ['au-sec-identity', 'key', t('Identity', 'الهوية')]];
    return `<div class="au-pg">${ui.pageHead(t('Account & security', 'الحساب والأمان'), t('Manage your profile, sign-in and the devices that can access your account.', 'أدر ملفك وطريقة دخولك والأجهزة التي يمكنها الوصول إلى حسابك.'))}
      <div class="au-acc"><nav class="au-acc-nav" aria-label="${t('On this page', 'في هذه الصفحة')}">${lnk.map((l) => `<a href="#" data-scroll="${l[0]}">${ic(l[1], 16)}${l[2]}</a>`).join('')}</nav>
        <div class="au-acc-main">
          <section class="card au-sec" id="au-sec-profile" aria-labelledby="au-profile-h"><div id="ac-profile"></div></section>
          <section class="card au-sec" id="au-sec-password" aria-labelledby="au-password-h"><div id="ac-pw"></div></section>
          <section class="card au-sec" id="au-sec-mfa" aria-labelledby="au-mfa-h"><div id="ac-mfa"></div></section>
          <section class="card au-sec" id="au-sec-sessions" aria-labelledby="au-sessions-h"><div id="ac-sess"></div></section>
          <section class="card au-sec" id="au-sec-identity" aria-labelledby="au-identity-h"><div id="ac-id"></div></section>
        </div></div></div>`;
  },
  mount(root) {
    clearTm();
    const el = pg(root);
    const ctn = { profile: P.$('#ac-profile', el), pw: P.$('#ac-pw', el), mfa: P.$('#ac-mfa', el), sess: P.$('#ac-sess', el), id: P.$('#ac-id', el) };
    const fns = { profile: profBody, pw: pwBody, mfa: mfaBody, sess: sessBody, id: idBody };
    const paint = (k, focusSel) => { ctn[k].innerHTML = fns[k](); P.enhance(ctn[k]); if (k === 'pw') liveMeter(); if (focusSel) { const f = P.$(focusSel, ctn[k]); f && f.focus(); } };
    const liveMeter = () => { paintMeter(el, 'ac-new', AC.pw.n, { name: AC.name, email: D.me().email }); const m = P.$('#ac-match', el); if (m) m.innerHTML = matchHtml(AC.pw.n, AC.pw.n2); };
    Object.keys(fns).forEach((k) => paint(k));
    P.on(el, 'click', '[data-scroll]', (e, b) => { e.preventDefault(); const s = P.$('#' + b.dataset.scroll, el); s && s.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' }); const h = s && P.$('h2', s); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } });
    P.on(el, 'click', '[data-eye]', (e, b) => {
      const i = P.$('#' + b.dataset.eye, el); if (!i) return; const show = i.type === 'password'; i.type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', String(show)); const lb = show ? t('Hide password', 'إخفاء كلمة المرور') : t('Show password', 'إظهار كلمة المرور'); b.setAttribute('aria-label', lb); b.title = lb; b.innerHTML = ic(show ? 'eyeOff' : 'eye', 16);
    });
    P.on(el, 'click', '[data-focus]', (e, b) => { e.preventDefault(); focusTarget(el, b.dataset.focus); });

    /* profile */
    el.addEventListener('input', (e) => {
      const id = e.target.id;
      if (id === 'ac-name') { AC.name = e.target.value; setErr(ctn.profile, 'ac-name', ''); }
      else if (id === 'ac-cur') AC.pw.cur = e.target.value;
      else if (id === 'ac-new') { AC.pw.n = e.target.value; liveMeter(); pwRefresh(); }
      else if (id === 'ac-new2') { AC.pw.n2 = e.target.value; liveMeter(); pwRefresh(); }
      if (id === 'ac-cur') pwRefresh();
    });
    const pwErrs = () => {
      const e = [], s = strength(AC.pw.n, { name: AC.name, email: D.me().email });
      if (!AC.pw.cur) e.push({ id: 'ac-cur', msg: t('Enter your current password.', 'أدخل كلمة المرور الحالية.') });
      if (!AC.pw.n) e.push({ id: 'ac-new', msg: t('Enter a new password.', 'أدخل كلمة مرور جديدة.') });
      else if (!s.ok) e.push({ id: 'ac-new', msg: t('Your new password does not meet all the requirements.', 'كلمة المرور الجديدة لا تستوفي كل المتطلبات.') });
      else if (AC.pw.n === AC.pw.cur) e.push({ id: 'ac-new', msg: t('Your new password must differ from the current one.', 'يجب أن تختلف كلمة المرور الجديدة عن الحالية.') });
      if (!AC.pw.n2) e.push({ id: 'ac-new2', msg: t('Confirm your new password.', 'أكّد كلمة المرور الجديدة.') });
      else if (AC.pw.n2 !== AC.pw.n) e.push({ id: 'ac-new2', msg: t('Passwords do not match.', 'كلمتا المرور غير متطابقتين.') });
      return e;
    };
    const pwRefresh = () => { if (!AC.pw.tried) return; const errs = pwErrs(); applyErrs(ctn.pw, ['ac-cur', 'ac-new', 'ac-new2'], errs); showSummary(ctn.pw, errs, false); };
    el.addEventListener('change', (e) => {
      const tg = e.target;
      if (tg.id === 'ac-out') { AC.pw.out = tg.checked; return; }
      if (tg.id === 'mfa-saved') { AC.mfa.saved = tg.checked; const b = P.$('[data-mfa="done"]', ctn.mfa); b && (b.disabled = !tg.checked); return; }
      const host = tg.closest && tg.closest('.x-select,.x-upload');
      if (host && host.dataset.name === 'lang') AC.lang = e.detail;
      else if (host && host.dataset.name === 'photo' && e.detail && e.detail.length) P.toast(t('Photo uploaded — saved with your profile', 'تم رفع الصورة — ستُحفظ مع ملفك'), { icon: 'image' });
      const sg = tg.closest && tg.closest('[data-seg="theme"]'); if (sg) AC.theme = e.detail;
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault(); const f = e.target.dataset.form;
      if (f === 'profile') {
        if (AC.name.trim().length < 2) { const errs = [{ id: 'ac-name', msg: t('Enter your full name.', 'أدخل اسمك الكامل.') }]; applyErrs(ctn.profile, ['ac-name'], errs); showSummary(ctn.profile, errs, true); return; }
        showSummary(ctn.profile, []);
        const m = D.me(); if (Array.isArray(m.name)) m.name[P.state.lang === 'ar' ? 1 : 0] = AC.name.trim();
        localStorage.setItem('plan-ref:themePref', AC.theme);
        const th = AC.theme === 'system' ? (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light') : AC.theme;
        const chg = AC.lang !== P.state.lang || th !== P.state.theme;
        P.state.lang = AC.lang; P.state.theme = th; localStorage.setItem('plan-ref:lang', AC.lang); localStorage.setItem('plan-ref:theme', th);
        P.toast(t('Profile saved', 'تم حفظ الملف الشخصي')); if (chg || true) P.render();
      } else if (f === 'pw') {
        AC.pw.tried = true; const errs = pwErrs(); applyErrs(ctn.pw, ['ac-cur', 'ac-new', 'ac-new2'], errs); showSummary(ctn.pw, errs, true); if (errs.length) return;
        const out = AC.pw.out; AC.pw = { cur: '', n: '', n2: '', out: true, tried: false };
        if (out) AC.sessions = AC.sessions.filter((s) => s.cur);
        paint('pw'); if (out) paint('sess');
        P.toast(out ? t('Password changed — other devices were signed out', 'تم تغيير كلمة المرور — أُنهيت الجلسات الأخرى') : t('Password changed', 'تم تغيير كلمة المرور'), { icon: 'lock' });
      }
    });

    /* MFA */
    el.addEventListener('complete', (e) => {
      if (!e.target.closest('#mfa-otp')) return;
      if (String(e.detail) === '123456') { AC.mfa = { stage: 'codes', err: false, codes: genCodes(++AC.mfa.gen), gen: AC.mfa.gen, saved: false }; paint('mfa'); P.toast(t('Two-step verification enabled', 'تم تفعيل التحقق بخطوتين'), { icon: 'shield' }); const c = P.$('.au-codes', ctn.mfa); c && c.scrollIntoView({ block: 'nearest' }); }
      else { AC.mfa.err = true; paint('mfa', '.x-otp input'); const o = P.$('#mfa-otp', ctn.mfa); o && o.shake && o.shake(); }
    });
    P.on(el, 'click', '[data-mfa]', (e, b) => {
      const a = b.dataset.mfa;
      if (a === 'start') { AC.mfa.stage = 'setup'; AC.mfa.err = false; paint('mfa', '.x-otp input'); }
      else if (a === 'cancel') { AC.mfa.stage = AC.mfa.codes.length ? 'on' : 'off'; AC.mfa.err = false; paint('mfa', '[data-mfa]'); }
      else if (a === 'copy-secret') copy(SECRET, t('Setup key copied', 'تم نسخ مفتاح الإعداد'));
      else if (a === 'copy-codes') copy(AC.mfa.codes.join('\n'), t('Recovery codes copied', 'تم نسخ رموز الاسترداد'));
      else if (a === 'dl-codes') { download('plan-recovery-codes.txt', `PLAN recovery codes\n${D.me().email}\nEach code works once.\n\n${AC.mfa.codes.join('\n')}\n`); P.toast(t('Recovery codes downloaded', 'تم تنزيل رموز الاسترداد'), { icon: 'download' }); }
      else if (a === 'done') { AC.mfa.stage = 'on'; paint('mfa', '[data-mfa]'); P.toast(t('Recovery codes saved', 'تم حفظ رموز الاسترداد')); }
      else if (a === 'regen') P.confirm({ title: t('Regenerate recovery codes?', 'إعادة توليد رموز الاسترداد؟'), text: t('Your current recovery codes will stop working immediately.', 'ستتوقف رموز الاسترداد الحالية عن العمل فورًا.'), confirm: t('Regenerate', 'إعادة التوليد'), onConfirm: () => { AC.mfa = { stage: 'codes', err: false, codes: genCodes(++AC.mfa.gen), gen: AC.mfa.gen, saved: false }; paint('mfa'); P.toast(t('New recovery codes generated', 'تم توليد رموز استرداد جديدة'), { icon: 'refresh' }); } });
      else if (a === 'off') P.confirm({ title: t('Turn off two-step verification?', 'إيقاف التحقق بخطوتين؟'), text: t('Your account will be protected by your password only.', 'سيُحمى حسابك بكلمة المرور فقط.'), confirm: t('Turn off', 'إيقاف'), danger: true, onConfirm: () => { AC.mfa = { stage: 'off', err: false, codes: [], gen: AC.mfa.gen, saved: false }; paint('mfa', '[data-mfa]'); P.toast(t('Two-step verification turned off', 'تم إيقاف التحقق بخطوتين'), { tone: 'amber', icon: 'alert' }); } });
    });

    /* sessions */
    P.on(el, 'click', '[data-sess]', (e, b) => {
      const id = b.dataset.sess;
      if (id === 'all') P.confirm({ title: t('Sign out all other sessions?', 'إنهاء كل الجلسات الأخرى؟'), text: t('Every device except this one will be signed out.', 'سيتم تسجيل خروج كل الأجهزة عدا هذا الجهاز.'), confirm: t('Sign out all', 'إنهاء الكل'), danger: true, onConfirm: () => { AC.sessions = AC.sessions.filter((s) => s.cur); paint('sess'); P.toast(t('All other sessions were revoked', 'تم إنهاء كل الجلسات الأخرى')); } });
      else { const s = AC.sessions.find((x) => x.id === id); P.confirm({ title: t('Revoke this session?', 'إنهاء هذه الجلسة؟'), text: s ? `${t(s.dev[0], s.dev[1])} · ${t(s.loc[0], s.loc[1])}` : '', confirm: t('Revoke', 'إنهاء'), danger: true, onConfirm: () => { AC.sessions = AC.sessions.filter((x) => x.id !== id); paint('sess', '[data-sess]'); P.toast(t('Session revoked', 'تم إنهاء الجلسة')); } }); }
    });

    /* identity */
    P.on(el, 'click', '[data-id]', (e, b) => {
      const a = b.dataset.id;
      if (a === 'issuer') copy(ISS, t('Issuer copied', 'تم نسخ المُصدِر'));
      else if (a === 'sub') copy(SUB, t('Subject copied', 'تم نسخ المعرّف'));
      else P.toast(t('In production this opens your Keycloak account console', 'في الإنتاج يفتح هذا لوحة حساب Keycloak'), { icon: 'link' });
    });
  },
});
