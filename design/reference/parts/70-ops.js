/* =========================================================
   70-ops — Knowledge, Files, Automation, PLAN AI, Client portal
   prefix: op-
   ========================================================= */
const P = window.PLAN, D = P.data, t = P.t, esc = P.esc, ic = P.icon, ui = P.ui;
const T = (x) => P.tt(x);
const me = () => D.me();
const can = (perm) => { const r = D.roles.find((x) => x.id === P.state.role); return !!r && (r.perms.includes('*') || r.perms.includes(perm)); };
const isMgr = () => ['owner', 'manager'].includes(P.state.role);
const cid = (p = 'c') => p + '-' + Math.random().toString(16).slice(2, 6);
const nowIso = () => P.now().toISOString();
const person = (id) => { const u = D.user(id); return u ? T(u.name) : '—'; };
const inRoute = (p) => location.hash.startsWith('#' + p);
const audit = (op, resource, summary, outcome = 'success', corr) => { const c = corr || cid(); D.audit.unshift({ id: P.uid('al'), at: nowIso(), actor: me().id, op, resource, rev: null, summary, outcome, corr: c }); return c; };
const xsel = (name, value, options, { disabled = false, ph = '' } = {}) => `<div class="x-select" data-name="${name}" data-value="${esc(value ?? '')}" data-options="${esc(JSON.stringify(options))}" ${ph ? `data-placeholder="${esc(JSON.stringify(ph))}"` : ''} ${disabled ? 'data-disabled="true"' : ''}></div>`;
const xswitch = (label, checked, attrs = '') => `<label class="x-switch"><input type="checkbox" ${checked ? 'checked' : ''} ${attrs}> <span>${label}</span></label>`;
const xcheck = (label, checked, attrs = '') => `<label class="x-check"><input type="checkbox" ${checked ? 'checked' : ''} ${attrs}> <span>${label}</span></label>`;
const bytes = (n) => n >= 1e6 ? P.fmt.num(Math.round(n / 1e5) / 10) + ' MB' : P.fmt.num(Math.max(1, Math.round(n / 1e3))) + ' KB';
const fmtDT = (iso) => P.fmt.date(iso, { month: 'short', day: 'numeric' }) + ' · ' + P.fmt.time(iso);
const evVal = (e, el) => (e instanceof CustomEvent && e.detail != null ? e.detail : el === e.target ? el.value : undefined);
const clone = (o) => JSON.parse(JSON.stringify(o));
const stateHead = (id) => ui.stateSwitcher(id);
const after = (ms, el, fn) => setTimeout(() => { if (!el || el.isConnected) fn(); }, ms);

/* ---- short-lived signed download flow (shared by Files + Portal) ---- */
function downloadFlow(name, { scan = 'clean', allowed = true, ver = null } = {}) {
  const steps = [
    [t('Checking your access', 'التحقق من صلاحيتك'), t('Access granted', 'تم منح الوصول')],
    [t('Checking malware scan result', 'التحقق من نتيجة فحص البرمجيات الخبيثة'), t('File is clean', 'الملف سليم')],
    [t('Generating short-lived signed link', 'إنشاء رابط موقّع قصير الأمد'), t('Link ready', 'الرابط جاهز')],
  ];
  const li = (s, i) => `<li class="op-dl-step" data-i="${i}" data-s="${i === 0 ? 'run' : 'wait'}"><span class="op-dl-ico"></span><div><b>${s[0]}</b><div class="muted op-dl-msg" style="font-size:12px"></div></div></li>`;
  const m = P.modal({
    title: t('Download', 'تنزيل') + ' · ' + esc(name) + (ver ? ' · v' + ver : ''),
    body: `<ol class="op-dl" aria-live="polite">${steps.map(li).join('')}</ol><div class="op-dl-result" hidden></div>`,
    foot: `<button class="btn" data-close>${t('Close', 'إغلاق')}</button>`,
  });
  const el = m.el, items = P.$$('.op-dl-step', el), res = P.$('.op-dl-result', el);
  const setS = (i, s, msg) => { items[i].dataset.s = s; if (msg) P.$('.op-dl-msg', items[i]).textContent = msg; };
  const fail = (i, msg) => { setS(i, 'fail', msg); items.slice(i + 1).forEach((x) => (x.dataset.s = 'skip')); res.hidden = false; res.innerHTML = `<div class="banner danger">${ic('lock', 16)}<div>${t('No link was generated. This attempt was recorded in the audit log.', 'لم يتم إنشاء رابط. تم تسجيل المحاولة في سجل التدقيق.')}</div></div>`; audit('file.download', 'file:' + name, [`Download denied for ${name}`, `رُفض تنزيل ${name}`], 'denied'); };
  const gen = () => {
    const exp = 60; const sig = Math.random().toString(36).slice(2, 12);
    res.hidden = false;
    res.innerHTML = `<div class="op-link"><div class="mono op-link-url" tabindex="0">https://files.plan.example/s/${sig}?exp=${exp}s&amp;sig=…</div><div class="row between wrap"><span class="badge b-amber" data-count>${ic('timer', 12)}<span></span></span><div class="row"><button class="btn btn-sm" data-copy>${ic('copy', 14)}${t('Copy link', 'نسخ الرابط')}</button><button class="btn btn-sm btn-dark" data-go>${ic('download', 14)}${t('Download', 'تنزيل')}</button></div></div><div class="hint">${t('Single-use, bound to your session, expires in 60 seconds. The file itself is never publicly addressable.', 'للاستخدام مرة واحدة، مرتبط بجلستك، ينتهي خلال 60 ثانية. الملف نفسه غير متاح للعامة.')}</div></div>`;
    let left = exp; const cnt = P.$('[data-count] span', res);
    const paint = () => { cnt.textContent = left > 0 ? t(`Expires in 0:${String(left).padStart(2, '0')}`, `ينتهي خلال 0:${String(left).padStart(2, '0')}`) : t('Link expired', 'انتهت صلاحية الرابط'); };
    paint();
    const iv = setInterval(() => { if (!el.isConnected) return clearInterval(iv); left -= 1; paint(); if (left <= 0) { clearInterval(iv); P.$$('[data-go],[data-copy]', res).forEach((b) => (b.disabled = true)); res.insertAdjacentHTML('beforeend', `<button class="btn btn-sm" data-regen style="margin-top:8px">${ic('refresh', 14)}${t('Generate a new link', 'إنشاء رابط جديد')}</button>`); } }, 1000);
    audit('file.download', 'file:' + name, [`Signed link issued for ${name}`, `إصدار رابط موقّع لـ ${name}`]);
    P.toast(t('Signed link generated (expires in 60s)', 'تم إنشاء رابط موقّع (ينتهي خلال 60 ثانية)'));
  };
  P.on(el, 'click', '[data-copy]', () => P.toast(t('Link copied', 'تم نسخ الرابط')));
  P.on(el, 'click', '[data-go]', () => P.toast(t('Download started (demo)', 'بدأ التنزيل (عرض توضيحي)'), { icon: 'download' }));
  P.on(el, 'click', '[data-regen]', () => { P.$('[data-regen]', el).remove(); gen(); });
  after(700, el, () => {
    if (!allowed) return fail(0, t("Your role can view this file but not download it.", 'دورك يسمح بعرض الملف دون تنزيله.'));
    setS(0, 'ok', steps[0][1]); setS(1, 'run');
    after(700, el, () => {
      if (scan !== 'clean') return fail(1, scan === 'scanning' ? t('Blocked: malware scan still running.', 'محظور: فحص البرمجيات الخبيثة لم ينتهِ.') : t('Blocked: file is quarantined.', 'محظور: الملف في الحجر.'));
      setS(1, 'ok', steps[1][1]); setS(2, 'run');
      after(700, el, () => { setS(2, 'ok', steps[2][1]); gen(); });
    });
  });
  return m;
}

/* =========================================================
   KNOWLEDGE
   ========================================================= */
P.navItem({ id: 'knowledge', icon: 'book', label: ['Knowledge', 'المعرفة'], href: '/knowledge', group: 'insight', order: 70 });
P.navItem({ id: 'files', icon: 'file', label: ['Files', 'الملفات'], href: '/files', group: 'insight', order: 71 });
P.navItem({ id: 'automation', icon: 'bolt', label: ['Automation', 'الأتمتة'], href: '/automation', group: 'insight', order: 72, roles: ['owner', 'manager'] });
P.navItem({ id: 'ai', icon: 'sparkles', label: ['PLAN AI', 'مساعد PLAN'], href: '/ai', group: 'insight', order: 74 });

const KX = {
  k1: { ver: 6, reviewer: 'u9', draft: false, readers: ['All members', 'كل الأعضاء'], views: 214, hist: [
    { v: 6, by: 'u1', at: '2026-12-01', note: ['Added escalation rules', 'إضافة قواعد التصعيد'] },
    { v: 5, by: 'u1', at: '2026-11-04', note: ['Clarified separation of duties', 'توضيح فصل المهام'] },
    { v: 4, by: 'u9', at: '2026-09-18', note: ['Initial published version', 'أول نسخة منشورة'] }] },
  k2: { ver: 3, reviewer: 'u1', draft: true, readers: ['Marketing team and managers', 'فريق التسويق والمدراء'], views: 41, hist: [
    { v: 3, by: 'u6', at: '2026-11-20', note: ['Updated tone examples', 'تحديث أمثلة النبرة'], state: 'In Review' },
    { v: 2, by: 'u6', at: '2026-10-02', note: ['First published', 'أول نشر'] }] },
  k3: { ver: 2, reviewer: 'u1', draft: false, readers: ['All members', 'كل الأعضاء'], views: 388, hist: [
    { v: 2, by: 'u9', at: '2026-10-11', note: ['Added IT access step', 'إضافة خطوة صلاحيات تقنية'] },
    { v: 1, by: 'u9', at: '2026-08-03', note: ['Created', 'إنشاء'] }] },
};
const KBODY = {
  k1: () => `<h2>${t('Overview', 'نظرة عامة')}</h2><p>${t('Every deliverable that needs a decision goes through a versioned approval. Approvals are bound to a specific revision, so a decision never applies to work that changed afterwards.', 'كل مُخرَج يحتاج قراراً يمر عبر موافقة مُصدَّرة بنسخة. الموافقة مرتبطة بمراجعة محددة فلا ينطبق القرار على عمل تغيّر لاحقاً.')}</p>
    <h2>${t('When is approval required?', 'متى تلزم الموافقة؟')}</h2><ol><li>${t('Task completion — QA review, then the project manager.', 'إكمال المهمة — مراجعة الجودة ثم مدير المشروع.')}</li><li>${t('Purchase requests — department manager, finance, and the CEO above 50,000 EGP.', 'طلبات الشراء — مدير القسم والمالية والمدير التنفيذي فوق 50,000 ج.م.')}</li><li>${t('Content — QA, marketing, and the client when the brand requires it.', 'المحتوى — الجودة والتسويق والعميل إن تطلبت العلامة ذلك.')}</li></ol>
    <div class="op-callout">${ic('info', 16)}<div><b>${t('Escalation', 'التصعيد')}</b><br>${t('A step overdue by 24 hours is escalated automatically to the next role in the chain.', 'الخطوة المتأخرة 24 ساعة تُصعَّد تلقائياً إلى الدور التالي.')}</div></div>
    <h2>${t('Step types', 'أنواع الخطوات')}</h2><p>${t('Single, parallel (any / all) and conditional steps are supported. Delegations are time-boxed and audited.', 'تدعم الخطوات المفردة والمتوازية (أي / الكل) والمشروطة. التفويضات محددة المدة ومدققة.')}</p>`,
  k2: () => `<h2>${t('Voice in one line', 'النبرة في سطر')}</h2><p>${t('Warm, direct, a little playful. We talk like a barista who knows your order.', 'دافئة ومباشرة ومرحة قليلاً. نتحدث كباريستا يعرف طلبك.')}</p><h2>${t('Do / Don’t', 'افعل / لا تفعل')}</h2><ul><li>${t('Do use short sentences and one emoji at most.', 'استخدم جملاً قصيرة وإيموجي واحداً كحد أقصى.')}</li><li>${t('Don’t use discount-shouting or all caps.', 'لا تستخدم الصراخ في الخصومات أو الأحرف الكبيرة.')}</li></ul>`,
  k3: () => `<h2>${t('Week one', 'الأسبوع الأول')}</h2><ol><li>${t('Accounts and access requested by the manager.', 'يطلب المدير الحسابات والصلاحيات.')}</li><li>${t('Read “How we run approvals”.', 'قراءة "كيف ندير الموافقات".')}</li><li>${t('Shadow a teammate on one active project.', 'مرافقة زميل في مشروع نشط.')}</li></ol>`,
};
const KFOLDERS = [['Process', 'العمليات'], ['Brands', 'العلامات'], ['People', 'الأفراد']];
const kx = (id) => (KX[id] ||= { ver: 1, reviewer: 'u9', draft: false, readers: ['All members', 'كل الأعضاء'], views: 0, hist: [] });
const kBody = (a) => { const x = kx(a.id); return x.html || (KBODY[a.id] ? KBODY[a.id]() : `<p class="muted">${t('This article has no content yet.', 'لا يوجد محتوى لهذه المقالة بعد.')}</p>`); };
const kStatusBadge = (a) => ui.status(a.status);
const kCanApprove = (a) => ['owner', 'manager', 'marketing'].includes(P.state.role) && kx(a.id).hist[0] && a.by !== me().id;

function kFiltered(q) {
  const s = (q.q || '').trim().toLowerCase();
  return D.articles.filter((a) => (!q.folder || a.folder[0] === q.folder) && (!q.status || a.status === q.status) && (!s || (a.title.join(' ') + ' ' + a.folder.join(' ')).toLowerCase().includes(s)));
}
function kListHtml(q) {
  const list = kFiltered(q);
  if (q.folder === 'Legal') return ui.noAccess(t('The “Security & Legal” folder is restricted. Its articles are not listed, counted or searchable for you.', 'مجلد "الأمان والقانون" مقيَّد. مقالاته غير مدرجة أو محسوبة أو قابلة للبحث لديك.'));
  if (!list.length) return ui.empty(t('No articles match', 'لا مقالات مطابقة'), t('Try another keyword or clear the filters. Articles you cannot access never appear here.', 'جرّب كلمة أخرى أو امسح المرشحات. المقالات التي لا تملك صلاحيتها لا تظهر هنا.'), `<button class="btn btn-sm" data-op-clear>${t('Clear filters', 'مسح المرشحات')}</button>`, 'search');
  return `<ul class="list op-klist">${list.map((a) => { const x = kx(a.id); return `<li class="list-item"><span class="op-kico">${ic('book', 18)}</span><div style="flex:1;min-width:0"><a class="op-ktitle" href="#/knowledge/${a.id}">${esc(T(a.title))}</a><div class="muted op-kmeta"><span class="tag">${esc(T(a.folder))}</span><span>${esc(person(a.by))}</span><span>·</span><span>${P.fmt.dateLong(a.updated)}</span><span>·</span><span class="mono">v${x.ver}</span></div></div>${x.draft && a.status === 'Published' ? `<span class="badge b-amber">${t('Draft pending', 'مسودة معلقة')}</span>` : ''}${kStatusBadge(a)}</li>`; }).join('')}</ul>`;
}

P.page('/knowledge', {
  title: ['Knowledge', 'المعرفة'], nav: 'knowledge',
  render() {
    const q = P.query();
    const cnt = (f) => D.articles.filter((a) => a.folder[0] === f).length;
    return `<div class="op-page">${ui.pageHead(t('Knowledge', 'المعرفة'), t('Policies, playbooks and brand guidance — versioned and reviewed.', 'السياسات والأدلة وإرشادات العلامات — بنسخ ومراجعة.'),
      `${stateHead('op-k-list')}<a class="btn btn-dark" href="#/knowledge/new?edit=1">${ic('plus', 16)}${t('New article', 'مقالة جديدة')}</a>`)}
    <div class="op-split">
      <nav class="card op-folders" aria-label="${t('Folders', 'المجلدات')}"><div class="eyebrow" style="padding:4px 10px 8px">${t('Folders', 'المجلدات')}</div>
        <button class="op-folder" data-folder="" aria-pressed="${!q.folder}">${ic('layers', 16)}<span>${t('All articles', 'كل المقالات')}</span><span class="num muted">${D.articles.length}</span></button>
        ${KFOLDERS.map((f) => `<button class="op-folder" data-folder="${f[0]}" aria-pressed="${q.folder === f[0]}">${ic('folder', 16)}<span>${T(f)}</span><span class="num muted">${cnt(f[0])}</span></button>`).join('')}
        <button class="op-folder" data-folder="Legal" aria-pressed="${q.folder === 'Legal'}">${ic('lock', 16)}<span>${t('Security & Legal', 'الأمان والقانون')}</span><span class="muted" title="${t('Restricted', 'مقيّد')}">—</span></button>
      </nav>
      <section class="card">
        <div class="op-toolbar"><label class="input-group op-search">${ic('search', 16)}<input class="input" id="op-k-q" type="search" value="${esc(q.q || '')}" placeholder="${t('Search articles…', 'ابحث في المقالات…')}" aria-label="${t('Search articles', 'بحث في المقالات')}"></label>
          <div class="seg" data-seg="kstatus" aria-label="${t('Status', 'الحالة')}">${[['', t('All', 'الكل')], ['Published', t('Published', 'منشور')], ['In Review', t('In Review', 'قيد المراجعة')]].map(([v, l]) => `<button data-value="${v}" aria-pressed="${(q.status || '') === v}">${l}</button>`).join('')}</div></div>
        <div class="banner info op-note">${ic('shield', 16)}<div>${t('Results are filtered by your access. Articles in restricted folders never appear — not even their titles or counts.', 'النتائج مفلترة حسب صلاحياتك. مقالات المجلدات المقيّدة لا تظهر أبداً — لا عناوينها ولا أعدادها.')}</div></div>
        <div id="op-k-list">${kListHtml(q)}</div>
      </section></div></div>`;
  },
  mount(root) {
    const refresh = () => { const box = P.$('#op-k-list', root); delete box.__ready; box.innerHTML = kListHtml(P.query()); };
    let tm;
    P.on(root, 'input', '#op-k-q', (e, el) => { clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ q: el.value }); refresh(); }, 160); });
    P.on(root, 'click', '[data-folder]', (e, b) => { P.setQuery({ folder: b.dataset.folder }); P.render(); });
    P.on(root, 'change', '[data-seg="kstatus"]', (e) => { P.setQuery({ status: e.detail }); refresh(); });
    P.on(root, 'click', '[data-op-clear]', () => { P.setQuery({ q: '', folder: '', status: '' }); P.render(); });
  },
});

P.page('/knowledge/:id', {
  title: ['Article', 'مقالة'], nav: 'knowledge',
  render(p, q) {
    const isNew = p.id === 'new';
    const a = isNew ? null : D.articles.find((x) => x.id === p.id);
    const crumbs = `<a href="#/knowledge">${t('Knowledge', 'المعرفة')}</a>${ic('chevRight', 12, 'class="flip"')}<span>${a ? esc(T(a.title)) : t('New article', 'مقالة جديدة')}</span>`;
    if (!isNew && !a) return `<div class="op-page">${ui.pageHead(t('Article not found', 'المقالة غير موجودة'), '', '', crumbs)}${ui.empty(t('Not found or no access', 'غير موجودة أو لا صلاحية'), t('Articles you cannot access look the same as articles that do not exist.', 'المقالات التي لا تملك صلاحيتها تظهر كأنها غير موجودة.'), `<a class="btn btn-dark" href="#/knowledge">${t('Back to Knowledge', 'العودة إلى المعرفة')}</a>`, 'lock')}</div>`;
    return q.edit || isNew ? kEditor(a, crumbs) : kView(a, crumbs);
  },
  mount(root, p) {
    const a = D.articles.find((x) => x.id === p.id);
    const editing = !!P.query().edit || p.id === 'new';
    P.on(root, 'click', '[data-k]', (e, b) => {
      const act = b.dataset.k; const x = a && kx(a.id);
      if (act === 'cancel') { P.go(a ? '/knowledge/' + a.id : '/knowledge'); return; }
      if (act === 'save') { kSave(root, a, false); return; }
      if (act === 'save-submit') { kSave(root, a, true); return; }
      if (act === 'submit') { a.status = 'In Review'; x.hist.unshift({ v: x.ver, by: a.by, at: '2026-12-10', note: ['Submitted for review', 'أُرسلت للمراجعة'], state: 'In Review' }); audit('knowledge.submit', 'article:' + a.id, [`Submitted “${a.title[0]}” v${x.ver} for review`, `إرسال "${a.title[1]}" v${x.ver} للمراجعة`]); P.toast(t('Submitted for review — reviewers notified', 'أُرسلت للمراجعة — تم إشعار المراجعين')); P.render(); }
      if (act === 'approve') P.confirm({ title: t('Approve and publish?', 'الموافقة والنشر؟'), text: t(`Version v${x.ver} becomes the live version for everyone with access. The previous version stays in history.`, `تصبح النسخة v${x.ver} هي المنشورة لكل من لديه صلاحية. تبقى النسخة السابقة في السجل.`), confirm: t('Approve & publish', 'موافقة ونشر'), onConfirm: () => { a.status = 'Published'; a.updated = '2026-12-10'; x.draft = false; x.hist[0] = { ...x.hist[0], state: undefined, note: ['Approved and published', 'تمت الموافقة والنشر'], by: me().id, at: '2026-12-10' }; audit('knowledge.approve', 'article:' + a.id, [`Approved “${a.title[0]}” v${x.ver}`, `الموافقة على "${a.title[1]}" v${x.ver}`]); P.toast(t('Published', 'تم النشر')); P.render(); } });
      if (act === 'changes') kChanges(a);
      if (act === 'restore') P.confirm({ title: t('Restore this version?', 'استعادة هذه النسخة؟'), text: t('Restoring creates a new draft version with this content; history is never rewritten.', 'الاستعادة تنشئ نسخة مسودة جديدة بهذا المحتوى؛ السجل لا يُعاد كتابته.'), onConfirm: () => { x.ver += 1; x.draft = true; x.hist.unshift({ v: x.ver, by: me().id, at: '2026-12-10', note: [`Restored from v${b.dataset.v}`, `استعادة من v${b.dataset.v}`], state: 'Draft' }); P.toast(t(`Draft v${x.ver} created`, `تم إنشاء المسودة v${x.ver}`)); P.render(); } });
      if (act === 'compare') P.toast(t(`Comparing v${b.dataset.v} with v${x.ver} (diff view in production)`, `مقارنة v${b.dataset.v} مع v${x.ver} (عرض الفروق في الإنتاج)`), { icon: 'git' });
    });
    if (editing) root.addEventListener('change', (e) => { const r = e.target.closest && e.target.closest('.x-rich'); if (r && typeof e.detail === 'string') r.__val = e.detail; const f = e.target.closest && e.target.closest('[data-name="folder"]'); if (f && typeof e.detail === 'string') root.__folder = e.detail; });
  },
});

function kEditor(a, crumbs) {
  const x = a ? kx(a.id) : null;
  return `<div class="op-page">${ui.pageHead(a ? t('Edit article', 'تحرير المقالة') : t('New article', 'مقالة جديدة'), a && a.status === 'Published' ? t(`v${x.ver} stays live until your new version is approved.`, `تبقى v${x.ver} منشورة حتى تتم الموافقة على نسختك الجديدة.`) : t('Drafts are visible only to you and reviewers.', 'المسودات مرئية لك وللمراجعين فقط.'), '', crumbs)}
  <div class="grid g-main"><section class="card"><div class="stack">
    ${ui.field(t('Title', 'العنوان'), `<input class="input" id="op-k-title" value="${esc(a ? T(a.title) : '')}" placeholder="${t('Article title', 'عنوان المقالة')}">`, { req: true, id: 'op-k-title' })}
    ${ui.field(t('Folder', 'المجلد'), xsel('folder', a ? a.folder[0] : 'Process', KFOLDERS.map((f) => [f[0], f[0], f[1]])))}
    ${ui.field(t('Content', 'المحتوى'), `<div class="x-rich" id="op-k-rich" data-value="${esc(a ? kBody(a) : '<p></p>')}"></div>`, { hint: t('Type @ to mention a person or # to link a task. Mentions respect access.', 'اكتب @ لذكر شخص أو # لربط مهمة. الذكر يحترم الصلاحيات.') })}
  </div></section>
  <aside class="col"><section class="card"><h2 class="h3">${t('Who can read', 'من يمكنه القراءة')}</h2><p class="muted" style="margin:6px 0 12px">${t('Inherited from the folder. Narrowing access needs an owner.', 'موروث من المجلد. تضييق الصلاحيات يتطلب مالكاً.')}</p><span class="tag">${T(x ? x.readers : ['All members', 'كل الأعضاء'])}</span></section>
  <section class="card"><h2 class="h3">${t('Save options', 'خيارات الحفظ')}</h2><div class="col" style="margin-top:12px"><button class="btn btn-dark" data-k="save-submit">${ic('send', 16)}${t('Save & submit for review', 'حفظ وإرسال للمراجعة')}</button><button class="btn" data-k="save">${t('Save as draft', 'حفظ كمسودة')}</button><button class="btn btn-ghost" data-k="cancel">${t('Cancel', 'إلغاء')}</button></div></section></aside></div></div>`;
}
function kSave(root, a, submit) {
  const title = P.$('#op-k-title', root).value.trim();
  if (!title) { const i = P.$('#op-k-title', root); i.setAttribute('aria-invalid', 'true'); i.focus(); P.toast(t('Title is required', 'العنوان مطلوب'), { tone: 'red', icon: 'alert' }); return; }
  const rich = P.$('#op-k-rich', root); const ce = rich.querySelector('[contenteditable]');
  const html = rich.__val ?? (ce ? ce.innerHTML : null);
  const folderEl = P.$('[data-name="folder"]', root); const folder = root.__folder || (folderEl && folderEl.dataset.value) || (a ? a.folder[0] : 'Process');
  const f = KFOLDERS.find((k) => k[0] === folder) || KFOLDERS[0];
  if (!a) { a = { id: 'k' + (D.articles.length + 1), title: [title, title], folder: f, by: me().id, updated: '2026-12-10', status: 'Draft' }; D.articles.push(a); kx(a.id).hist = []; kx(a.id).ver = 0; kx(a.id).draft = true; }
  else { a.title[P.state.lang === 'ar' ? 1 : 0] = title; }
  const x = kx(a.id); x.ver += 1; x.draft = true; if (html != null) x.html = html;
  x.hist.unshift({ v: x.ver, by: me().id, at: '2026-12-10', note: ['Edited', 'تحرير'], state: 'Draft' });
  a.updated = '2026-12-10';
  audit('knowledge.save', 'article:' + a.id, [`Saved “${a.title[0]}” as v${x.ver}`, `حفظ "${a.title[1]}" كنسخة v${x.ver}`]);
  if (submit) { a.status = 'In Review'; x.hist[0].state = 'In Review'; P.toast(t('Saved and submitted for review', 'تم الحفظ والإرسال للمراجعة')); } else P.toast(t(`Draft v${x.ver} saved`, `تم حفظ المسودة v${x.ver}`));
  P.go('/knowledge/' + a.id);
}
function kChanges(a) {
  const x = kx(a.id);
  const m = P.modal({ title: t('Request changes', 'طلب تعديلات'), body: `<div class="field"><label class="label" for="op-kc">${t('What should change?', 'ما الذي يجب تغييره؟')} <span class="req">*</span></label><textarea class="textarea" id="op-kc"></textarea><div class="error-text" hidden>${ic('alert', 12)}${t('A reason is required', 'السبب مطلوب')}</div></div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Send back to author', 'إعادة للكاتب')}</button>` });
  P.on(m.el, 'click', '[data-ok]', () => { const v = P.$('#op-kc', m.el); if (!v.value.trim()) { v.setAttribute('aria-invalid', 'true'); P.$('.error-text', m.el).hidden = false; v.focus(); return; } a.status = 'Draft'; x.draft = true; x.hist.unshift({ v: x.ver, by: me().id, at: '2026-12-10', note: ['Changes requested: ' + v.value.trim(), 'مطلوب تعديلات: ' + v.value.trim()], state: 'Draft' }); audit('knowledge.changes', 'article:' + a.id, [`Requested changes on “${a.title[0]}”`, `طلب تعديلات على "${a.title[1]}"`]); m.close(); P.toast(t('Sent back to the author', 'تمت الإعادة للكاتب')); P.render(); });
}
function kView(a, crumbs) {
  const x = kx(a.id);
  const stages = [['Draft', t('Draft', 'مسودة')], ['In Review', t('In Review', 'قيد المراجعة')], ['Published', t('Published', 'منشور')]];
  const cur = a.status === 'Published' && !x.draft ? 2 : a.status === 'In Review' ? 1 : a.status === 'Published' ? 2 : 0;
  const canSubmit = a.status === 'Draft' || (a.status === 'Published' && x.draft);
  const own = a.by === me().id;
  const decideNote = a.status === 'In Review' && !kCanApprove(a) ? `<div class="hint" style="margin-top:8px">${own ? t('You wrote this article. Authors cannot approve their own work (separation of duties).', 'أنت كاتب هذه المقالة. لا يمكن للكاتب الموافقة على عمله (فصل المهام).') : t('Only reviewers with approve rights can decide.', 'فقط المراجعون ذوو صلاحية الموافقة يقررون.')}</div>` : '';
  return `<div class="op-page">${ui.pageHead(esc(T(a.title)), `${kStatusBadge(a)} <span class="tag mono">v${x.ver}</span> <span class="muted">${esc(T(a.folder))} · ${t('by', 'بواسطة')} ${esc(person(a.by))} · ${P.fmt.dateLong(a.updated)}</span>`, `${can('project.manage') || isMgr() || P.state.role === 'marketing' || own ? `<a class="btn" href="#/knowledge/${a.id}?edit=1">${ic('edit', 16)}${t('Edit', 'تحرير')}</a>` : ''}`, crumbs)}
  <div class="grid g-main"><article class="card op-article"><div class="op-prose">${kBody(a)}</div></article>
  <aside class="col">
    <section class="card"><h2 class="h3">${t('Review workflow', 'سير المراجعة')}</h2>
      <ol class="op-steps" style="margin:14px 0">${stages.map((s, i) => `<li data-s="${i < cur ? 'done' : i === cur ? 'cur' : 'todo'}"><span class="op-step-dot">${i < cur ? ic('check', 12) : i + 1}</span>${s[1]}</li>`).join('')}</ol>
      <div class="muted" style="font-size:13px">${t('Reviewer', 'المراجع')}: <b style="color:var(--ink)">${esc(person(x.reviewer))}</b></div>
      ${a.status === 'In Review' && x.hist.some((h) => !h.state) ? `<div class="banner info" style="margin-top:12px">${ic('info', 16)}<div>${t('The previously published version stays live while this version is in review.', 'تبقى النسخة المنشورة سابقاً حية أثناء مراجعة هذه النسخة.')}</div></div>` : ''}
      <div class="col" style="margin-top:14px">
        ${canSubmit ? `<button class="btn btn-dark" data-k="submit">${ic('send', 16)}${t('Submit for review', 'إرسال للمراجعة')}</button>` : ''}
        ${a.status === 'In Review' ? `<div class="row wrap"><button class="btn btn-dark" data-k="approve" ${kCanApprove(a) ? '' : 'disabled'}>${ic('check', 16)}${t('Approve', 'موافقة')}</button><button class="btn" data-k="changes" ${kCanApprove(a) ? '' : 'disabled'}>${t('Request changes', 'طلب تعديلات')}</button></div>${decideNote}` : ''}
        ${a.status === 'Published' && !x.draft ? `<div class="muted" style="font-size:13px">${ic('check', 14)} ${t('Live for everyone with access.', 'منشورة لكل من لديه صلاحية.')}</div>` : ''}
      </div></section>
    <section class="card"><div class="card-head"><h2 class="h3">${t('Versions', 'النسخ')}</h2><span class="muted" style="font-size:12px">${t('immutable history', 'سجل غير قابل للتعديل')}</span></div>
      <ul class="list">${x.hist.map((h, i) => `<li class="list-item" style="align-items:flex-start"><span class="tag mono">v${h.v}</span><div style="flex:1;min-width:0"><div style="font-size:13px">${esc(T(h.note))}</div><div class="muted" style="font-size:12px">${esc(person(h.by))} · ${P.fmt.dateLong(h.at)} ${h.state ? ui.badge(t(h.state, D.statusMeta[h.state].ar), D.statusMeta[h.state].c) : ''}</div></div>${i === 0 ? `<span class="badge b-dark">${t('Current', 'الحالية')}</span>` : `<button class="btn btn-sm btn-ghost" data-k="compare" data-v="${h.v}">${t('Compare', 'قارن')}</button><button class="btn btn-sm btn-ghost" data-k="restore" data-v="${h.v}">${t('Restore', 'استعادة')}</button>`}</li>`).join('')}</ul></section>
    <section class="card inset"><div class="eyebrow">${t('Access', 'الوصول')}</div><p style="margin:6px 0 0">${t('Readable by', 'يمكن قراءتها من قبل')}: <b>${T(x.readers)}</b></p><p class="muted" style="margin:6px 0 0;font-size:12px">${P.fmt.num(x.views)} ${t('views this quarter', 'مشاهدة هذا الربع')}</p></section>
  </aside></div></div>`;
}

/* =========================================================
   FILES
   ========================================================= */
const ROLE_ROWS = ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing', 'publisher', 'client'];
const mkPerms = (view, dl) => ROLE_ROWS.map((r) => ({ role: r, view: view.includes(r), download: dl.includes(r) }));
const ALLV = ['owner', 'executive', 'manager', 'lead', 'employee', 'marketing', 'publisher'];
const mkVers = (n, by, at, size) => Array.from({ length: n }, (_, i) => ({ v: n - i, by, at: i === 0 ? at : new Date(new Date(at).getTime() - (i + 1) * 9 * 864e5).toISOString(), size: Math.round(size * (1 - i * 0.06)), note: i === n - 1 ? ['Initial upload', 'الرفع الأول'] : [['Updated content', 'تحديث المحتوى'], ['Review comments applied', 'تطبيق ملاحظات المراجعة'], ['Layout fixes', 'إصلاح التنسيق']][i % 3] }));
const FFOLDERS = [['Policies', 'السياسات'], ['Contracts', 'العقود'], ['Brand assets', 'أصول العلامة'], ['Finance', 'المالية'], ['Project: Website Redesign', 'مشروع: إعادة تصميم الموقع']];
let FD = null; const FS = { tab: 'versions' };
function fInit() {
  if (FD) return FD;
  const proj = D.files.map((f) => ({ id: f.id, name: f.name, folder: 'Project: Website Redesign', size: f.size, by: f.by, at: f.at, scan: f.scan, cls: f.shared ? 'Internal' : 'Internal', vers: mkVers(f.versions, f.by, f.at, f.size), perms: mkPerms(['owner', 'manager', 'lead', 'employee', ...(f.shared ? ['client'] : [])], ['owner', 'manager', 'lead', 'employee']) }));
  FD = [
    { id: 'd1', name: 'Information-Security-Policy.pdf', folder: 'Policies', size: 860000, by: 'u9', at: '2026-11-22T10:00:00Z', scan: 'clean', cls: 'Internal', vers: mkVers(4, 'u9', '2026-11-22T10:00:00Z', 860000), perms: mkPerms(ALLV, ALLV) },
    { id: 'd2', name: 'Atlas-MSA-signed.pdf', folder: 'Contracts', size: 2410000, by: 'u9', at: '2026-09-30T08:30:00Z', scan: 'clean', cls: 'Confidential', vers: mkVers(2, 'u9', '2026-09-30T08:30:00Z', 2410000), perms: mkPerms(['owner', 'executive', 'manager'], ['owner']) },
    { id: 'd3', name: 'Brand-Guidelines-2026.pdf', folder: 'Brand assets', size: 14200000, by: 'u2', at: '2026-10-02T12:00:00Z', scan: 'clean', cls: 'Public', vers: mkVers(3, 'u2', '2026-10-02T12:00:00Z', 14200000), perms: mkPerms([...ALLV, 'client'], [...ALLV]) },
    { id: 'd4', name: 'Employee-Handbook.docx', folder: 'Policies', size: 540000, by: 'u9', at: '2026-08-14T09:00:00Z', scan: 'clean', cls: 'Internal', vers: mkVers(6, 'u9', '2026-08-14T09:00:00Z', 540000), perms: mkPerms(ALLV, ALLV) },
    { id: 'd5', name: 'invoice-template.xlsm', folder: 'Finance', size: 98000, by: 'u3', at: '2026-12-09T18:00:00Z', scan: 'infected', cls: 'Internal', vers: mkVers(1, 'u3', '2026-12-09T18:00:00Z', 98000), perms: mkPerms(['owner', 'manager'], []) },
    ...proj,
  ];
  return FD;
}
const fScanBadge = (s) => s === 'clean' ? ui.badge(t('Clean', 'سليم'), 'green', true) : s === 'scanning' ? ui.badge(t('Scanning', 'قيد الفحص'), 'amber', true) : ui.badge(t('Quarantined', 'في الحجر'), 'red', true);
const fClsBadge = (c) => ui.badge(t(c, { Public: 'عام', Internal: 'داخلي', Confidential: 'سري' }[c]), c === 'Confidential' ? 'red' : c === 'Public' ? 'teal' : 'gray');
const fIcon = (n) => /\.(png|jpe?g)$/i.test(n) ? 'image' : /\.mp4$/i.test(n) ? 'video' : 'file';
const fEff = (d) => d.perms.find((p) => p.role === P.state.role) || { view: false, download: false };
const fFolderName = (k) => T(FFOLDERS.find((f) => f[0] === k) || [k, k]);
const fCanManage = () => isMgr();
let fScanTimers = {};
function fSimScan(d) { if (fScanTimers[d.id]) return; fScanTimers[d.id] = setTimeout(() => { d.scan = 'clean'; delete fScanTimers[d.id]; P.toast(t(`Scan finished — ${d.name} is clean`, `انتهى الفحص — ${d.name} سليم`)); if (inRoute('/files')) P.render(); }, 4200); }

function fRows(q) {
  const s = (q.q || '').toLowerCase();
  return fInit().filter((d) => (!q.folder || d.folder === q.folder) && (!s || d.name.toLowerCase().includes(s)) && fEff(d).view);
}
function fListHtml(q) {
  const rows = fRows(q);
  if (!rows.length) return ui.empty(t('No files here', 'لا ملفات هنا'), t('Files you are not permitted to view are not listed.', 'الملفات التي لا تملك صلاحية عرضها غير مدرجة.'), '', 'file');
  return `<div class="table-wrap"><table class="table op-ftable"><thead><tr><th>${t('Name', 'الاسم')}</th><th>${t('Folder', 'المجلد')}</th><th>${t('Version', 'النسخة')}</th><th>${t('Size', 'الحجم')}</th><th>${t('Scan', 'الفحص')}</th><th>${t('Updated', 'تحديث')}</th><th><span class="sr-only">${t('Actions', 'إجراءات')}</span></th></tr></thead><tbody>${rows.map((d) => `<tr class="${q.doc === d.id ? 'op-sel' : ''}"><td><button class="op-fname" data-f-open="${d.id}">${ic(fIcon(d.name), 16)}<span>${esc(d.name)}</span></button><div style="margin-top:3px">${fClsBadge(d.cls)}</div></td><td class="muted">${esc(fFolderName(d.folder))}</td><td class="num mono">v${d.vers[0].v}</td><td class="num muted">${bytes(d.size)}</td><td>${fScanBadge(d.scan)}</td><td class="muted">${P.fmt.date(d.at)}<div style="font-size:11px">${esc(person(d.by))}</div></td><td><button class="btn btn-sm btn-icon btn-ghost" data-f-dl="${d.id}" aria-label="${t('Download', 'تنزيل')} ${esc(d.name)}" title="${t('Download', 'تنزيل')}">${ic('download', 15)}</button></td></tr>`).join('')}</tbody></table></div>`;
}
function fPanel(d) {
  if (!d) return `<section class="card op-fpanel">${ui.empty(t('Select a file', 'اختر ملفاً'), t('Versions, permissions and downloads appear here.', 'تظهر هنا النسخ والصلاحيات والتنزيل.'), '', 'file')}</section>`;
  const eff = fEff(d); const edit = fCanManage();
  const tabs = [['versions', t('Versions', 'النسخ')], ['perms', t('Permissions', 'الصلاحيات')], ['info', t('Details', 'التفاصيل')]];
  let body = '';
  if (FS.tab === 'versions') body = `<ul class="list">${d.vers.map((v, i) => `<li class="list-item" style="align-items:flex-start"><span class="tag mono">v${v.v}</span><div style="flex:1;min-width:0"><div style="font-size:13px">${esc(T(v.note))}</div><div class="muted" style="font-size:12px">${esc(person(v.by))} · ${fmtDT(v.at)} · ${bytes(v.size)}</div></div>${i === 0 ? `<span class="badge b-dark">${t('Current', 'الحالية')}</span>` : edit ? `<button class="btn btn-sm btn-ghost" data-f-restore="${v.v}">${t('Restore', 'استعادة')}</button>` : ''}<button class="btn btn-sm btn-icon btn-ghost" data-f-dl="${d.id}" data-ver="${v.v}" aria-label="${t('Download version', 'تنزيل النسخة')} ${v.v}">${ic('download', 14)}</button></li>`).join('')}</ul><p class="hint" style="margin:10px 0 0">${t('Older versions are immutable. Restoring creates a new current version.', 'النسخ الأقدم غير قابلة للتعديل. الاستعادة تنشئ نسخة حالية جديدة.')}</p>`;
  if (FS.tab === 'perms') body = `<div class="banner ${eff.download ? 'success' : 'warn'}" style="margin-bottom:12px">${ic(eff.download ? 'check' : 'lock', 16)}<div><b>${t('For you', 'بالنسبة لك')}:</b> ${eff.view ? t('can view', 'يمكن العرض') : t('cannot view', 'لا يمكن العرض')} · ${eff.download ? t('can download', 'يمكن التنزيل') : t('cannot download', 'لا يمكن التنزيل')}</div></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>${t('Who', 'من')}</th><th>${t('View', 'عرض')}</th><th>${t('Download', 'تنزيل')}</th></tr></thead><tbody>${d.perms.map((p) => `<tr><td>${esc(T(D.roleLabel(p.role)))}</td><td>${xcheck('<span class="sr-only">' + t('View', 'عرض') + '</span>', p.view, `data-f-perm="${p.role}|view" aria-label="${t('View', 'عرض')} ${esc(T(D.roleLabel(p.role)))}" ${edit ? '' : 'disabled'}`)}</td><td>${xcheck('<span class="sr-only">' + t('Download', 'تنزيل') + '</span>', p.download, `data-f-perm="${p.role}|download" aria-label="${t('Download', 'تنزيل')} ${esc(T(D.roleLabel(p.role)))}" ${edit ? '' : 'disabled'}`)}</td></tr>`).join('')}</tbody></table></div>
    <p class="hint" style="margin:10px 0 0">${edit ? t('Download requires View. Every change is audited and takes effect on the next access check.', 'التنزيل يتطلب العرض. كل تغيير مدقق ويسري عند فحص الوصول التالي.') : t('Only owners and project managers can change permissions.', 'فقط المالكون ومدراء المشاريع يغيّرون الصلاحيات.')}</p>`;
  if (FS.tab === 'info') body = `<dl class="op-dl-meta"><dt>${t('Classification', 'التصنيف')}</dt><dd>${fClsBadge(d.cls)}</dd><dt>${t('Folder', 'المجلد')}</dt><dd>${esc(fFolderName(d.folder))}</dd><dt>${t('Size', 'الحجم')}</dt><dd>${bytes(d.size)}</dd><dt>${t('Owner', 'المالك')}</dt><dd>${esc(person(d.by))}</dd><dt>${t('Uploaded', 'الرفع')}</dt><dd>${fmtDT(d.at)}</dd><dt>${t('Checksum', 'البصمة')}</dt><dd class="mono">sha256:${d.id.padEnd(4, '0')}9f3c…e1a7</dd><dt>${t('Malware scan', 'فحص البرمجيات الخبيثة')}</dt><dd>${fScanBadge(d.scan)}</dd></dl>`;
  return `<section class="card op-fpanel"><div class="row between" style="align-items:flex-start"><div style="min-width:0"><div class="row" style="gap:8px">${ic(fIcon(d.name), 20)}<h2 class="h3" style="word-break:break-all">${esc(d.name)}</h2></div><div class="row wrap" style="margin-top:8px;gap:6px">${fClsBadge(d.cls)}${fScanBadge(d.scan)}<span class="tag mono">v${d.vers[0].v}</span></div></div><button class="btn btn-sm btn-icon btn-ghost" data-f-close aria-label="${t('Close panel', 'إغلاق اللوحة')}">${ic('x', 16)}</button></div>
    ${d.scan !== 'clean' ? `<div class="banner ${d.scan === 'infected' ? 'danger' : 'warn'}" style="margin-top:12px">${ic(d.scan === 'infected' ? 'shield' : 'timer', 16)}<div>${d.scan === 'infected' ? t('Quarantined: a threat was detected. The file cannot be downloaded or shared.', 'في الحجر: تم اكتشاف تهديد. لا يمكن تنزيل الملف أو مشاركته.') : t('Scanning. Downloads stay blocked until the scan completes.', 'قيد الفحص. يبقى التنزيل محظوراً حتى انتهاء الفحص.')}</div></div>` : ''}
    <div class="row wrap" style="margin:14px 0"><button class="btn btn-dark" data-f-dl="${d.id}">${ic('download', 16)}${t('Download', 'تنزيل')}</button><button class="btn" data-f-newver="${d.id}" ${edit || d.by === me().id ? '' : 'disabled'}>${ic('upload', 16)}${t('Upload new version', 'رفع نسخة جديدة')}</button></div>
    <div class="tabs" role="tablist" style="margin-bottom:12px">${tabs.map(([id, l]) => `<button class="tab" role="tab" data-f-tab="${id}" aria-selected="${FS.tab === id}">${l}</button>`).join('')}</div>${body}</section>`;
}
function fUploadModal(forDoc) {
  const m = P.modal({
    title: forDoc ? t('Upload new version', 'رفع نسخة جديدة') + ' · ' + esc(forDoc.name) : t('Upload files', 'رفع ملفات'),
    body: `<div class="stack">${forDoc ? '' : ui.field(t('Folder', 'المجلد'), xsel('folder', 'Policies', FFOLDERS.map((f) => [f[0], f[0], f[1]])))}${forDoc ? '' : ui.field(t('Classification', 'التصنيف'), xsel('cls', 'Internal', [['Public', 'Public', 'عام'], ['Internal', 'Internal', 'داخلي'], ['Confidential', 'Confidential', 'سري']]), { hint: t('Confidential files default to owner-only download.', 'الملفات السرية تُنزَّل افتراضياً للمالك فقط.') })}
      <div class="x-upload" data-accept=".pdf,.docx,.xlsx,.png,.jpg,.mp4,.fig" data-max="100MB"></div>
      <div class="banner info">${ic('shield', 16)}<div>${t('Every upload is scanned for malware before anyone can download it. Max 100 MB per file; executables are rejected.', 'كل ملف يُفحص ضد البرمجيات الخبيثة قبل التنزيل. الحد 100 ميغابايت للملف؛ الملفات التنفيذية مرفوضة.')}</div></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn" data-sim>${t('Add sample file', 'إضافة ملف تجريبي')}</button><button class="btn btn-dark" data-ok>${ic('upload', 16)}${t('Upload', 'رفع')}</button>`,
  });
  const picked = []; const sel = { folder: 'Policies', cls: 'Internal' };
  m.el.addEventListener('change', (e) => { const n = e.target.closest && e.target.closest('[data-name]'); if (n && typeof e.detail === 'string') sel[n.dataset.name] = e.detail; if (e.target.closest && e.target.closest('.x-upload') && Array.isArray(e.detail)) { picked.length = 0; e.detail.forEach((f) => picked.push({ name: f.name || String(f), size: f.size || 1200000 })); } });
  const commit = (list) => {
    list.forEach((f) => {
      if (forDoc) { const v = forDoc.vers[0].v + 1; forDoc.vers.unshift({ v, by: me().id, at: nowIso(), size: f.size, note: ['New version uploaded', 'تم رفع نسخة جديدة'] }); forDoc.size = f.size; forDoc.scan = 'scanning'; fSimScan(forDoc); }
      else { const d = { id: P.uid('d'), name: f.name, folder: sel.folder, size: f.size, by: me().id, at: nowIso(), scan: 'scanning', cls: sel.cls, vers: mkVers(1, me().id, nowIso(), f.size), perms: mkPerms(sel.cls === 'Confidential' ? ['owner', 'executive', 'manager'] : ALLV, sel.cls === 'Confidential' ? ['owner'] : ALLV) }; fInit().unshift(d); fSimScan(d); }
    });
    audit('file.upload', 'file:' + list[0].name, [`Uploaded ${list.length} file(s)`, `رفع ${list.length} ملف`]);
    P.toast(t('Uploaded — scanning for malware…', 'تم الرفع — جارٍ فحص البرمجيات الخبيثة…'), { icon: 'upload' }); m.close(); P.render();
  };
  P.on(m.el, 'click', '[data-sim]', () => commit([{ name: forDoc ? forDoc.name : 'Q1-Operating-Plan.pdf', size: 3200000 }]));
  P.on(m.el, 'click', '[data-ok]', () => commit(picked.length ? picked : [{ name: forDoc ? forDoc.name : 'Q1-Operating-Plan.pdf', size: 3200000 }]));
}

P.page('/files', {
  title: ['Files', 'الملفات'], nav: 'files',
  render() {
    const q = P.query(); const all = fInit();
    const cnt = (f) => all.filter((d) => d.folder === f && fEff(d).view).length;
    const sel = all.find((d) => d.id === q.doc && fEff(d).view);
    return `<div class="op-page">${ui.pageHead(t('Files', 'الملفات'), t('Organization-wide documents with versions, scanning and per-role access.', 'مستندات المؤسسة بنسخ وفحص وصلاحيات حسب الدور.'), `${stateHead('op-f-list')}<button class="btn btn-dark" data-f-upload>${ic('upload', 16)}${t('Upload', 'رفع')}</button>`)}
    <div class="op-files ${sel ? 'has-panel' : ''}">
      <nav class="card op-folders" aria-label="${t('Folders', 'المجلدات')}"><div class="eyebrow" style="padding:4px 10px 8px">${t('Folders', 'المجلدات')}</div>
        <button class="op-folder" data-f-folder="" aria-pressed="${!q.folder}">${ic('layers', 16)}<span>${t('All files', 'كل الملفات')}</span><span class="num muted">${all.filter((d) => fEff(d).view).length}</span></button>
        ${FFOLDERS.map((f) => `<button class="op-folder" data-f-folder="${f[0]}" aria-pressed="${q.folder === f[0]}">${ic('folder', 16)}<span>${T(f)}</span><span class="num muted">${cnt(f[0])}</span></button>`).join('')}</nav>
      <section class="card" style="min-width:0"><div class="op-toolbar"><label class="input-group op-search">${ic('search', 16)}<input class="input" id="op-f-q" type="search" value="${esc(q.q || '')}" placeholder="${t('Search files…', 'ابحث في الملفات…')}" aria-label="${t('Search files', 'بحث في الملفات')}"></label></div>
        <div class="banner info op-note">${ic('lock', 16)}<div>${t('You only see files your role is allowed to view. Downloads use a short-lived signed link, created after an access check.', 'ترى فقط الملفات المسموح لدورك بعرضها. التنزيل عبر رابط موقّع قصير الأمد يُنشأ بعد فحص الوصول.')}</div></div>
        <div id="op-f-list">${fListHtml(q)}</div></section>
      ${sel ? `<div id="op-f-panel">${fPanel(sel)}</div>` : ''}</div></div>`;
  },
  mount(root) {
    const cur = () => fInit().find((d) => d.id === P.query().doc);
    const rerender = () => { const pn = P.$('#op-f-panel', root); if (pn) { pn.innerHTML = fPanel(cur()); P.enhance(pn); } const l = P.$('#op-f-list', root); delete l.__ready; l.innerHTML = fListHtml(P.query()); };
    let tm;
    P.on(root, 'input', '#op-f-q', (e, el) => { clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ q: el.value }); P.$('#op-f-list', root).innerHTML = fListHtml(P.query()); }, 160); });
    P.on(root, 'click', '[data-f-folder]', (e, b) => { P.setQuery({ folder: b.dataset.fFolder }); P.render(); });
    P.on(root, 'click', '[data-f-open]', (e, b) => { P.setQuery({ doc: b.dataset.fOpen }); P.render(); });
    P.on(root, 'click', '[data-f-close]', () => { P.setQuery({ doc: '' }); P.render(); });
    P.on(root, 'click', '[data-f-tab]', (e, b) => { FS.tab = b.dataset.fTab; const pn = P.$('#op-f-panel', root); pn.innerHTML = fPanel(cur()); P.enhance(pn); });
    P.on(root, 'click', '[data-f-upload]', () => fUploadModal());
    P.on(root, 'click', '[data-f-newver]', () => fUploadModal(cur()));
    P.on(root, 'click', '[data-f-dl]', (e, b) => { const d = fInit().find((x) => x.id === b.dataset.fDl); downloadFlow(d.name, { scan: d.scan, allowed: fEff(d).download, ver: b.dataset.ver }); });
    P.on(root, 'click', '[data-f-restore]', (e, b) => { const d = cur(); P.confirm({ title: t('Restore version?', 'استعادة النسخة؟'), text: t(`Version v${b.dataset.fRestore} becomes the new current version (v${d.vers[0].v + 1}).`, `تصبح النسخة v${b.dataset.fRestore} النسخة الحالية الجديدة (v${d.vers[0].v + 1}).`), onConfirm: () => { d.vers.unshift({ v: d.vers[0].v + 1, by: me().id, at: nowIso(), size: d.size, note: [`Restored from v${b.dataset.fRestore}`, `استعادة من v${b.dataset.fRestore}`] }); audit('file.restore', 'file:' + d.name, [`Restored ${d.name} v${b.dataset.fRestore}`, `استعادة ${d.name} v${b.dataset.fRestore}`]); P.toast(t('Version restored', 'تمت استعادة النسخة')); rerender(); } }); });
    P.on(root, 'change', '[data-f-perm]', (e, el) => {
      if (e.target !== el) return; const d = cur(); const [role, kind] = el.dataset.fPerm.split('|'); const row = d.perms.find((p) => p.role === role); row[kind] = el.checked;
      if (kind === 'view' && !el.checked) row.download = false; if (kind === 'download' && el.checked) row.view = true;
      audit('file.permission', 'file:' + d.name, [`Changed ${kind} access for ${role} on ${d.name}`, `تغيير صلاحية ${kind} للدور ${role} على ${d.name}`]);
      P.toast(t('Permissions updated and audited', 'تم تحديث الصلاحيات وتدقيقها'), { icon: 'shield' }); rerender();
    });
    fInit().filter((d) => d.scan === 'scanning').forEach(fSimScan);
  },
});

/* =========================================================
   AUTOMATION
   ========================================================= */
const EVENTS = [['approval.step.overdue', 'Approval step overdue', 'خطوة موافقة متأخرة'], ['task.submitted', 'Task submitted', 'تسليم مهمة'], ['task.status.changed', 'Task status changed', 'تغيّر حالة مهمة'], ['milestone.at_risk', 'Milestone at risk', 'معلم في خطر'], ['schedule', 'Schedule (cron)', 'جدول زمني']];
const evLabel = (k) => { const e = EVENTS.find((x) => x[0] === (k || '').split(':')[0].trim()) || [k, k, k]; return T([e[1], e[2]]); };
const trigText = (k) => (k.startsWith('schedule') ? t('Schedule · ', 'جدول · ') + k.replace('schedule:', '').trim() : evLabel(k));
const ACT = {
  create_task: { icon: 'plus', label: ['Create task', 'إنشاء مهمة'], tone: 'blue' },
  send_reminder: { icon: 'bell', label: ['Send reminder', 'إرسال تذكير'], tone: 'amber' },
  update_status: { icon: 'refresh', label: ['Update status', 'تحديث الحالة'], tone: 'violet' },
  call_webhook: { icon: 'link', label: ['Call approved webhook', 'استدعاء ويبهوك معتمد'], tone: 'teal' },
  generate_report: { icon: 'chart', label: ['Generate report', 'إنشاء تقرير'], tone: 'green' },
};
const HOOKS = [['erp-sync', 'ERP sync (approved)', 'مزامنة ERP (معتمد)'], ['chat-relay', 'Chat relay (approved)', 'ترحيل الدردشة (معتمد)'], ['billing-webhook', 'Billing webhook (approved)', 'ويبهوك الفوترة (معتمد)']];
const IDENT = { 'svc-wf-approvals': ['svc-workflow-approvals', ['approval.read', 'approval.escalate', 'notification.send']], 'svc-wf-tasks': ['svc-workflow-tasks', ['task.read', 'task.update', 'task.create', 'notification.send']], 'svc-wf-reports': ['svc-workflow-reports', ['report.read', 'report.export', 'notification.send']] };
const REPORTS = [['weekly-status', 'Weekly status report', 'تقرير الحالة الأسبوعي'], ['workload', 'Workload summary', 'ملخص عبء العمل'], ['approvals-aging', 'Approvals aging', 'تقادم الموافقات']];
const RECIP = [['assignee', 'Assignee', 'المسؤول'], ['reviewer', 'Reviewer', 'المراجع'], ['approver', 'Current approver', 'المعتمِد الحالي'], ['managers', 'Project managers', 'مدراء المشاريع']];
let nid = 100; const mk = (type, kind, cfg = {}) => ({ id: 'n' + ++nid, type, kind, cfg });
const defaultSettings = (id = 'svc-wf-tasks') => ({ identity: id, depth: 5, timeout: 5, volume: 200, retries: 3 });
const WS = {};
function ws(id) {
  if (WS[id]) return WS[id];
  const w = D.workflows.find((x) => x.id === id);
  const g1 = () => ({ ver: 4, settings: defaultSettings('svc-wf-approvals'), trigger: mk('trigger', 'approval.step.overdue', { filter: 'step overdue > 24h' }), cond: mk('condition', 'cond', { field: 'hours_overdue', op: '>', value: '24' }), actions: [mk('send_reminder', 'send_reminder', { who: 'approver', msg: 'Approval “{{title}}” is overdue — please decide.', ch: 'in-app' }), mk('create_task', 'create_task', { title: 'Follow up overdue approval', due: 1 }), mk('call_webhook', 'call_webhook', { hook: 'chat-relay', payload: '{ "text": "{{title}} escalated" }' })] });
  const g2 = () => ({ ver: 2, settings: defaultSettings('svc-wf-tasks'), trigger: mk('trigger', 'task.submitted', { filter: 'any project' }), cond: mk('condition', 'cond', { field: 'reviewer', op: 'is set', value: '' }), actions: [mk('send_reminder', 'send_reminder', { who: 'reviewer', msg: '{{key}} is ready for your review.', ch: 'in-app' }), mk('update_status', 'update_status', { status: 'In Review' })] });
  const g3 = () => ({ ver: 1, settings: defaultSettings('svc-wf-reports'), trigger: mk('trigger', 'schedule', { filter: 'Sun 09:00 · Africa/Cairo' }), cond: null, actions: [mk('generate_report', 'generate_report', { report: 'weekly-status' }), mk('send_reminder', 'send_reminder', { who: 'managers', msg: '', ch: 'email' })] });
  const o = w.id === 'w1' ? { pub: g1(), draft: null, view: 'pub', inflight: 2 } : w.id === 'w2' ? { pub: g2(), draft: null, view: 'pub', inflight: 5 } : w.id === 'w3' ? { pub: null, draft: g3(), view: 'draft', inflight: 0 } : { pub: null, draft: { ver: 1, settings: defaultSettings(), trigger: mk('trigger', 'task.status.changed', { filter: '' }), cond: null, actions: [] }, view: 'draft', inflight: 0 };
  o.sel = (o.pub || o.draft).trigger.id; o.tab = 'builder';
  return (WS[id] = o);
}
let runsSeeded = false;
function seedRuns() {
  if (runsSeeded) return; runsSeeded = true;
  D.workflowRuns.forEach((r) => { r.ver ??= D.workflows.find((w) => w.id === r.wf).version; });
  D.workflowRuns.push({ id: 'wr3', wf: 'w2', at: '2026-12-10T08:44:00Z', trigger: 'task:t109', outcome: 'success', steps: 3, retries: 0, ver: 2 }, { id: 'wr4', wf: 'w1', at: '2026-12-07T12:00:00Z', trigger: 'approval:ap1', outcome: 'success', steps: 3, retries: 1, ver: 4 }, { id: 'wr5', wf: 'w2', at: '2026-12-09T15:10:00Z', trigger: 'task:t103', outcome: 'success', steps: 3, retries: 0, ver: 2 });
  D.workflowRuns.sort((a, b) => b.at.localeCompare(a.at));
}
const cur = (s) => (s.view === 'draft' && s.draft ? s.draft : s.pub || s.draft);
const nodesOf = (g) => [g.trigger, ...(g.cond ? [g.cond] : []), ...g.actions];
const nodeLabel = (n) => n.type === 'trigger' ? t('Trigger', 'المشغّل') : n.type === 'condition' ? t('Condition', 'الشرط') : T(ACT[n.type].label);
const sel2 = (arr, v) => { const r = arr.find((x) => x[0] === v); return r ? T([r[1], r[2]]) : null; };
function nodeSummary(n) {
  const c = n.cfg;
  if (n.type === 'trigger') return trigText(n.kind) + (c.filter ? ' · ' + c.filter : '');
  if (n.type === 'condition') return c.op === 'is set' ? `${c.field} ${t('is set', 'موجود')}` : `${c.field} ${c.op} ${c.value}`;
  if (n.type === 'create_task') return c.title || '—';
  if (n.type === 'send_reminder') return t('To', 'إلى') + ': ' + (sel2(RECIP, c.who) || '—');
  if (n.type === 'update_status') return '→ ' + T([c.status, D.statusMeta[c.status] ? D.statusMeta[c.status].ar : c.status]);
  if (n.type === 'call_webhook') return sel2(HOOKS, c.hook) || t('No endpoint selected', 'لم يتم اختيار نقطة نهاية');
  if (n.type === 'generate_report') return sel2(REPORTS, c.report) || '—';
  return '';
}
function issues(g) {
  const out = [];
  nodesOf(g).forEach((n) => {
    const c = n.cfg;
    if (n.type === 'call_webhook' && !c.hook) out.push([n.id, t('Webhook needs an approved endpoint', 'الويبهوك يحتاج نقطة نهاية معتمدة')]);
    if (n.type === 'create_task' && !(c.title || '').trim()) out.push([n.id, t('Task title is required', 'عنوان المهمة مطلوب')]);
    if (n.type === 'send_reminder' && !(c.msg || '').trim()) out.push([n.id, t('Reminder message is empty', 'رسالة التذكير فارغة')]);
    if (n.type === 'condition' && c.op !== 'is set' && !(c.value || '').toString().trim()) out.push([n.id, t('Condition value is required', 'قيمة الشرط مطلوبة')]);
  });
  if (!g.actions.length) out.push([g.trigger.id, t('Add at least one action', 'أضف إجراءً واحداً على الأقل')]);
  return out;
}
const NW = 252, NH = 80, GAP = 40;
function layout(g, editable) {
  const nodes = [], edges = []; let y = 14; const X = 24;
  const place = (n, x, yy) => { const o = { n, x, y: yy }; nodes.push(o); return o; };
  let prev = place(g.trigger, X, y); y += NH + GAP;
  if (g.cond) { const c = place(g.cond, X, y); edges.push({ a: prev, b: c }); const end = place({ id: 'end', type: 'end' }, X + NW + 70, y + 6); edges.push({ a: c, b: end, side: true, label: t('No', 'لا') }); prev = c; y += NH + GAP; }
  g.actions.forEach((a, i) => { const o = place(a, X, y); edges.push({ a: prev, b: o, label: i === 0 && g.cond ? t('Yes', 'نعم') : '' }); prev = o; y += NH + GAP; });
  if (editable) { const add = place({ id: 'add', type: 'add' }, X, y); edges.push({ a: prev, b: add, dashed: true }); y += 56; }
  return { nodes, edges, w: X * 2 + NW + 70 + 150, h: y };
}
function canvasHtml(g, s, editable) {
  const L = layout(g, editable); const bad = new Set(issues(g).map((i) => i[0]));
  const paths = L.edges.map((e) => {
    const ax = e.a.x + NW / 2, ay = e.a.y + NH;
    if (e.side) { const sx = e.a.x + NW, sy = e.a.y + NH / 2, ex = e.b.x, ey = e.b.y + 26; return `<path d="M${sx} ${sy} H${ex - 18} V${ey} H${ex}" class="op-edge" marker-end="url(#op-arr)"/><text x="${sx + 8}" y="${sy - 6}" class="op-edge-l">${esc(e.label)}</text>`; }
    const bx = e.b.x + NW / 2, by = e.b.y;
    return `<path d="M${ax} ${ay} V${by}" class="op-edge ${e.dashed ? 'dash' : ''}" marker-end="url(#op-arr)"/>${e.label ? `<text x="${ax + 8}" y="${ay + 22}" class="op-edge-l">${esc(e.label)}</text>` : ''}`;
  }).join('');
  const cards = L.nodes.map(({ n, x, y }) => {
    if (n.type === 'end') return `<div class="op-end" style="--x:${x}px;--y:${y}px">${ic('stop', 14)}${t('Stop — no action', 'توقف — بلا إجراء')}</div>`;
    if (n.type === 'add') return `<button class="op-add" data-a-add style="--x:${x}px;--y:${y}px;width:${NW}px">${ic('plus', 16)}${t('Add step', 'إضافة خطوة')}</button>`;
    const meta = n.type === 'trigger' ? { icon: 'bolt', tone: 'dark' } : n.type === 'condition' ? { icon: 'git', tone: 'amber' } : ACT[n.type];
    return `<button class="op-node" data-a-node="${n.id}" aria-pressed="${s.sel === n.id}" data-t="${n.type}" style="--x:${x}px;--y:${y}px;width:${NW}px;min-height:${NH}px"><span class="op-node-ico" data-tone="${meta.tone}">${ic(meta.icon, 17)}</span><span class="op-node-txt"><span class="eyebrow">${nodeLabel(n)}</span><span class="op-node-sum">${esc(nodeSummary(n))}</span></span>${bad.has(n.id) ? `<span class="op-node-bad" title="${t('Needs attention', 'يحتاج انتباهاً')}">${ic('alert', 14)}</span>` : ''}</button>`;
  }).join('');
  return `<div class="op-canvas-inner" style="width:${L.w}px;height:${L.h}px"><svg width="${L.w}" height="${L.h}" aria-hidden="true"><defs><marker id="op-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 9 5 1 9z" style="fill:var(--faint)"/></marker></defs>${paths}</svg>${cards}</div>`;
}
function cfgField(label, control, hint = '') { return `<div class="field"><label class="label">${label}</label>${control}${hint ? `<div class="hint">${hint}</div>` : ''}</div>`; }
function panelHtml(g, s, editable) {
  const n = nodesOf(g).find((x) => x.id === s.sel) || g.trigger; const c = n.cfg; const dis = !editable;
  const inp = (k, ph = '', ml = false) => ml ? `<textarea class="textarea" data-a-cfg="${k}" placeholder="${esc(ph)}" ${dis ? 'disabled' : ''} style="min-height:72px">${esc(c[k] || '')}</textarea>` : `<input class="input" data-a-cfg="${k}" value="${esc(c[k] ?? '')}" placeholder="${esc(ph)}" ${dis ? 'disabled' : ''}>`;
  const xs = (k, opts, v = c[k]) => `<div class="x-select" data-a-cfg="${k}" data-value="${esc(v ?? '')}" data-options="${esc(JSON.stringify(opts))}" data-placeholder="${esc(JSON.stringify(['Select…', 'اختر…']))}" ${dis ? 'data-disabled="true"' : ''}></div>`;
  let f = '';
  if (n.type === 'trigger') f = cfgField(t('Event', 'الحدث'), xs('kind', EVENTS.map((e) => [e[0], e[1], e[2]]), n.kind)) + cfgField(t('Filter', 'المرشح'), inp('filter', t('e.g. project = WEB', 'مثال: المشروع = WEB')), t('Only events matching the filter start a run.', 'فقط الأحداث المطابقة للمرشح تبدأ تشغيلاً.'));
  if (n.type === 'condition') f = cfgField(t('Field', 'الحقل'), inp('field')) + cfgField(t('Operator', 'العامل'), xs('op', [['>', 'greater than', 'أكبر من'], ['<', 'less than', 'أقل من'], ['=', 'equals', 'يساوي'], ['is set', 'is set', 'موجود']])) + (c.op === 'is set' ? '' : cfgField(t('Value', 'القيمة'), inp('value'))) + `<div class="hint">${t('When false, the run stops — no actions execute.', 'عندما يكون الشرط خاطئاً يتوقف التشغيل — لا تُنفَّذ إجراءات.')}</div>`;
  if (n.type === 'create_task') f = cfgField(t('Title', 'العنوان'), inp('title')) + cfgField(t('Project', 'المشروع'), `<div class="x-combobox" data-a-cfg="project" data-source="projects" data-value="${esc(c.project || 'p1')}" ${dis ? 'data-disabled="true"' : ''}></div>`) + cfgField(t('Assignee', 'المسؤول'), `<div class="x-combobox" data-a-cfg="assignee" data-source="users" data-value="${esc(c.assignee || '')}" ${dis ? 'data-disabled="true"' : ''}></div>`) + cfgField(t('Due in (days)', 'الاستحقاق خلال (أيام)'), `<div class="x-number" data-a-cfg="due" data-value="${c.due ?? 1}" data-min="0" data-step="1" ${dis ? 'data-disabled="true"' : ''}></div>`);
  if (n.type === 'send_reminder') f = cfgField(t('Recipient', 'المستلم'), xs('who', RECIP)) + cfgField(t('Message', 'الرسالة'), inp('msg', '', true), t('Variables: {{title}}, {{key}}, {{due}}', 'المتغيرات: {{title}}, {{key}}, {{due}}')) + cfgField(t('Channel', 'القناة'), xs('ch', [['in-app', 'In-app', 'داخل التطبيق'], ['email', 'Email', 'البريد'], ['both', 'Both', 'كلاهما']]));
  if (n.type === 'update_status') f = cfgField(t('Set status to', 'تعيين الحالة إلى'), xs('status', D.taskStates.map((x) => [x, x, D.statusMeta[x].ar]))) + `<div class="hint">${t('Only valid state-machine transitions apply; an invalid one fails the step and is recorded.', 'تُطبَّق فقط الانتقالات الصحيحة في آلة الحالات؛ الانتقال غير الصحيح يُفشل الخطوة ويُسجَّل.')}</div>`;
  if (n.type === 'call_webhook') f = cfgField(t('Approved endpoint', 'نقطة النهاية المعتمدة'), xs('hook', HOOKS), t('Only endpoints approved by an owner can be called. Secrets are stored server-side; requests are HMAC-signed.', 'يمكن استدعاء النقاط التي يعتمدها المالك فقط. الأسرار محفوظة على الخادم والطلبات موقّعة بـ HMAC.')) + cfgField(t('Payload template', 'قالب الحمولة'), inp('payload', '', true));
  if (n.type === 'generate_report') f = cfgField(t('Report', 'التقرير'), xs('report', REPORTS)) + cfgField(t('Format', 'الصيغة'), xs('fmt', [['pdf', 'PDF', 'PDF'], ['csv', 'CSV', 'CSV']], c.fmt || 'pdf'));
  const idx = g.actions.indexOf(n); const bad = issues(g).filter((i) => i[0] === n.id);
  return `<div class="card-head"><div><div class="eyebrow">${nodeLabel(n)}</div><h2 class="h3">${esc(nodeSummary(n))}</h2></div></div>
    ${dis ? `<div class="banner info" style="margin-bottom:12px">${ic('lock', 16)}<div>${t('Published versions are immutable. Create a draft to change this step.', 'النسخ المنشورة غير قابلة للتعديل. أنشئ مسودة لتغيير هذه الخطوة.')}</div></div>` : ''}
    ${bad.map((b) => `<div class="banner warn" style="margin-bottom:10px">${ic('alert', 16)}<div>${b[1]}</div></div>`).join('')}
    <div class="stack">${f}</div>
    ${editable && n.type !== 'trigger' ? `<div class="divider"></div><div class="row wrap">${n.type !== 'condition' ? `<button class="btn btn-sm" data-a-move="-1" ${idx <= 0 ? 'disabled' : ''}>${ic('arrowUp', 14)}${t('Move up', 'تحريك لأعلى')}</button><button class="btn btn-sm" data-a-move="1" ${idx >= g.actions.length - 1 ? 'disabled' : ''}>${ic('arrowDown', 14)}${t('Move down', 'تحريك لأسفل')}</button>` : ''}<button class="btn btn-sm btn-danger" data-a-del>${ic('trash', 14)}${t('Remove', 'إزالة')}</button></div>` : ''}`;
}
function settingsHtml(g, editable) {
  const st = g.settings; const id = IDENT[st.identity]; const dis = !editable;
  const num = (k, min, step, label, unit) => `<div class="field"><label class="label">${label}</label><div class="x-number" data-a-set="${k}" data-value="${st[k]}" data-min="${min}" data-step="${step}" ${dis ? 'data-disabled="true"' : ''}></div>${unit ? `<div class="hint">${unit}</div>` : ''}</div>`;
  return `<div class="grid g2 mt">
  <section class="card"><div class="card-head"><div><h2 class="h3">${t('Runs as', 'يعمل بصفة')}</h2><div class="sub">${t('Service identity — never the person who published', 'هوية خدمة — وليس من نشر')}</div></div>${ic('shield', 18)}</div>
    <div class="field"><label class="label">${t('Identity', 'الهوية')}</label><div class="x-select" data-a-set="identity" data-value="${st.identity}" data-options="${esc(JSON.stringify(Object.entries(IDENT).map(([k, v]) => [k, v[0], v[0]])))}" ${dis ? 'data-disabled="true"' : ''}></div></div>
    <div class="eyebrow" style="margin:14px 0 8px">${t('Allowed permissions', 'الصلاحيات المسموحة')}</div><div class="row wrap" style="gap:6px">${id[1].map((p) => `<span class="tag mono">${p}</span>`).join('')}</div>
    <div class="banner info" style="margin-top:14px">${ic('info', 16)}<div>${t('Runs as service identity', 'يعمل بصفة هوية الخدمة')} <b class="mono">${id[0]}</b> ${t('with only these permissions. Any action outside them is denied and written to the audit log.', 'بهذه الصلاحيات فقط. أي إجراء خارجها يُرفض ويُسجَّل في سجل التدقيق.')}</div></div></section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${t('Limits & safety', 'الحدود والأمان')}</h2><div class="sub">${t('Enforced per run, per workflow', 'تُطبَّق لكل تشغيل ولكل سير عمل')}</div></div>${ic('timer', 18)}</div>
    <div class="form-grid">${num('depth', 1, 1, t('Max depth', 'أقصى عمق'), t('Chained triggers allowed', 'عدد المشغّلات المتسلسلة'))}${num('timeout', 1, 1, t('Timeout (min)', 'المهلة (دقائق)'), t('Run is cancelled after this', 'يُلغى التشغيل بعدها'))}${num('volume', 1, 10, t('Volume (runs/hour)', 'الحجم (تشغيل/ساعة)'), t('Excess runs are queued, then dropped', 'الفائض يُؤجَّل ثم يُسقَط'))}${num('retries', 0, 1, t('Max retries', 'أقصى محاولات'), t('Backoff 1m · 5m · 15m', 'تأخير 1د · 5د · 15د'))}</div>
    <div class="banner warn" style="margin-top:14px">${ic('refresh', 16)}<div><b>${t('Loop prevention', 'منع الحلقات')}</b><br>${t('Events created by a workflow carry a causation chain. A run that would re-trigger itself, or exceed max depth, is stopped and recorded as “loop blocked”.', 'الأحداث التي ينشئها سير العمل تحمل سلسلة سببية. أي تشغيل سيعيد تشغيل نفسه أو يتجاوز أقصى عمق يتوقف ويُسجَّل "تم منع حلقة".')}</div></div></section></div>`;
}
const corrOf = (id) => 'c-' + (((parseInt(id.replace(/\D/g, '') || '1', 10) * 2654435761) >>> 0).toString(16).slice(0, 4));
function stepsOf(run) {
  const w = D.workflows.find((x) => x.id === run.wf); const s = ws(run.wf); const g = s.pub || s.draft;
  const list = nodesOf(g).map((n) => [nodeLabel(n), nodeSummary(n)]);
  return list.map((st, i) => { let out = 'ok'; if (run.outcome === 'failed') out = i < run.steps ? 'ok' : i === run.steps ? 'failed' : 'skipped'; return { label: st[0], sum: st[1], out, ms: 40 + ((i * 97 + run.id.length * 13) % 400) }; });
}
function runHtml(r) {
  const w = D.workflows.find((x) => x.id === r.wf); const st = stepsOf(r);
  const tone = { success: 'green', failed: 'red' }[r.outcome] || 'gray';
  const ico = { ok: ic('check', 14), failed: ic('x', 14), skipped: ic('minus', 14) };
  return `<details class="op-run"><summary><span class="op-run-main"><b>${esc(T(w.name))}</b><span class="muted mono" style="font-size:12px">${r.id} · ${esc(r.trigger)}</span></span><span class="op-run-meta">${ui.badge(r.outcome === 'success' ? t('Success', 'نجح') : t('Failed', 'فشل'), tone, true)}${r.replayOf ? `<span class="tag">${t('Replay of', 'إعادة لـ')} ${r.replayOf}</span>` : ''}<span class="tag mono">v${r.ver}</span><span class="muted" style="font-size:12px">${fmtDT(r.at)}</span></span></summary>
    <div class="op-run-body"><ol class="op-run-steps">${st.map((x) => `<li data-o="${x.out}"><span class="op-run-ico">${ico[x.out]}</span><div style="flex:1;min-width:0"><b>${x.label}</b> <span class="muted">${esc(x.sum)}</span></div><span class="muted num" style="font-size:12px">${x.out === 'skipped' ? '—' : x.ms + ' ms'}</span></li>`).join('')}</ol>
    <div class="op-run-facts"><span>${t('Retries', 'المحاولات')}: <b class="num">${r.retries}</b></span><span>${t('Pinned to', 'مثبّت على')}: <b class="mono">v${r.ver}</b></span><span>${t('Correlation', 'المعرّف')}: <b class="mono">${corrOf(r.id)}</b></span></div>
    ${r.outcome === 'failed' ? `<div class="banner danger" style="margin-top:10px">${ic('alert', 16)}<div><b>${esc(T(r.error))}</b><div style="font-size:12px;opacity:.85;margin-top:2px">${t('Error text is sanitized: no secrets, tokens or personal data are stored in run logs.', 'نص الخطأ منقّح: لا تُخزَّن أسرار أو رموز أو بيانات شخصية في سجلات التشغيل.')}</div></div></div>` : ''}${r.replayedBy ? `<div class="hint" style="margin-top:8px">${t('Replayed as', 'أُعيد تشغيله كـ')} ${r.replayedBy}</div>` : ''}</div></details>`;
}
const failedRuns = (wf) => { seedRuns(); return D.workflowRuns.filter((r) => r.outcome === 'failed' && !r.replayedBy && (!wf || r.wf === wf)); };
function queueHtml(wf) {
  const q = failedRuns(wf);
  return `<section class="card" id="op-queue"><div class="card-head"><div><h2 class="h3">${t('Failed-run queue', 'طابور التشغيلات الفاشلة')}</h2><div class="sub">${t('Replays use the original version and payload. Each replay is audited.', 'الإعادة تستخدم النسخة والحمولة الأصليتين. كل إعادة تُدقَّق.')}</div></div>${ui.badge(P.fmt.num(q.length), q.length ? 'red' : 'green')}</div>
    ${q.length ? `<ul class="list">${q.map((r) => `<li class="list-item" style="align-items:flex-start"><span style="color:var(--red)">${ic('alert', 18)}</span><div style="flex:1;min-width:0"><div><b>${esc(T(D.workflows.find((w) => w.id === r.wf).name))}</b> <span class="muted mono">${r.id}</span></div><div class="muted" style="font-size:12.5px">${esc(T(r.error))} · ${t('retries', 'محاولات')} ${r.retries} · ${fmtDT(r.at)}</div></div><button class="btn btn-sm" data-a-replay="${r.id}">${ic('refresh', 14)}${t('Replay', 'إعادة تشغيل')}</button></li>`).join('')}</ul>` : ui.empty(t('Queue is empty', 'الطابور فارغ'), t('Failed runs that exhaust their retries land here.', 'التشغيلات الفاشلة بعد استنفاد المحاولات تظهر هنا.'), '', 'check')}</section>`;
}
function replayModal(runId, done) {
  const r = D.workflowRuns.find((x) => x.id === runId); const w = D.workflows.find((x) => x.id === r.wf);
  const m = P.modal({ title: t('Replay failed run?', 'إعادة تشغيل التشغيل الفاشل؟'), body: `<p class="muted" style="margin:0 0 12px">${t(`Re-runs ${r.id} of “${w.name[0]}” on its original version v${r.ver} with the original payload. Idempotency keys prevent duplicate side effects.`, `يعيد تشغيل ${r.id} من "${w.name[1]}" على نسخته الأصلية v${r.ver} وبالحمولة الأصلية. مفاتيح عدم التكرار تمنع تكرار الأثر.`)}</p>
    <div class="field"><label class="label" for="op-rp">${t('Reason (recorded in the audit log)', 'السبب (يُسجَّل في سجل التدقيق)')} <span class="req">*</span></label><input class="input" id="op-rp" placeholder="${t('e.g. Escalation role now has members', 'مثال: دور التصعيد أصبح له أعضاء')}"><div class="error-text" hidden>${ic('alert', 12)}${t('A reason is required', 'السبب مطلوب')}</div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('refresh', 16)}${t('Replay run', 'إعادة التشغيل')}</button>` });
  P.on(m.el, 'click', '[data-ok]', () => {
    const inp = P.$('#op-rp', m.el); if (!inp.value.trim()) { inp.setAttribute('aria-invalid', 'true'); P.$('.error-text', m.el).hidden = false; inp.focus(); return; }
    const nr = { id: 'wr' + (D.workflowRuns.length + 3), wf: r.wf, at: nowIso(), trigger: r.trigger, outcome: 'success', steps: nodesOf(ws(r.wf).pub || ws(r.wf).draft).length, retries: 0, ver: r.ver, replayOf: r.id };
    r.replayedBy = nr.id; D.workflowRuns.unshift(nr); w.failed = Math.max(0, w.failed - 1); w.runs += 1;
    audit('workflow.run.replay', 'workflow-run:' + r.id, [`Replayed ${r.id} as ${nr.id}: ${inp.value.trim()}`, `إعادة تشغيل ${r.id} كـ ${nr.id}: ${inp.value.trim()}`], 'success', corrOf(nr.id));
    m.close(); P.toast(t(`Replay ${nr.id} succeeded — audited`, `نجحت الإعادة ${nr.id} — تم التدقيق`)); done();
  });
}

P.page('/automation', {
  title: ['Automation', 'الأتمتة'], nav: 'automation', roles: ['owner', 'manager'],
  render() {
    seedRuns(); const wfs = D.workflows;
    const tot = wfs.reduce((a, w) => a + w.runs, 0), fl = wfs.reduce((a, w) => a + w.failed, 0);
    return `<div class="op-page">${ui.pageHead(t('Automation', 'الأتمتة'), t('Versioned workflows that run as a service identity, with limits and an audit trail.', 'سير عمل بنسخ يعمل بهوية خدمة، مع حدود وسجل تدقيق.'), `${stateHead('op-a-list')}<button class="btn btn-dark" data-a-new>${ic('plus', 16)}${t('New workflow', 'سير عمل جديد')}</button>`)}
    <div class="grid g4 mb">${ui.kpi(t('Active workflows', 'سير عمل نشط'), P.fmt.num(wfs.filter((w) => w.status === 'Active').length), { icon: 'bolt' })}${ui.kpi(t('Runs (30d)', 'التشغيلات (30 يوماً)'), P.fmt.num(tot), { icon: 'play' })}${ui.kpi(t('Failed runs', 'تشغيلات فاشلة'), P.fmt.num(fl), { icon: 'alert', deltaTone: 'red', delta: fl ? t('needs replay or review', 'تحتاج إعادة أو مراجعة') : '' })}${ui.kpi(t('Success rate', 'نسبة النجاح'), P.fmt.pct(tot ? 1 - fl / tot : 1), { icon: 'check' })}</div>
    <div id="op-a-list"><section class="card"><div class="table-wrap"><table class="table op-wtable"><thead><tr><th>${t('Workflow', 'سير العمل')}</th><th>${t('Trigger', 'المشغّل')}</th><th>${t('Version', 'النسخة')}</th><th>${t('Status', 'الحالة')}</th><th>${t('Runs', 'التشغيلات')}</th><th>${t('Failed', 'الفاشلة')}</th><th><span class="sr-only">${t('Open', 'فتح')}</span></th></tr></thead><tbody>
      ${wfs.map((w) => { const s = ws(w.id); return `<tr><td><a class="op-ktitle" href="#/automation/${w.id}">${esc(T(w.name))}</a>${s.draft && s.pub ? `<div class="muted" style="font-size:12px">${t('Draft', 'مسودة')} v${s.draft.ver} ${t('in progress', 'قيد العمل')}</div>` : ''}</td><td><span class="tag">${esc(trigText(w.trigger))}</span></td><td class="mono">v${w.version}</td><td>${ui.status(w.status)}</td><td class="num">${P.fmt.num(w.runs)}</td><td class="num">${w.failed ? `<span class="badge b-red">${w.failed}</span>` : '<span class="muted">0</span>'}</td><td><a class="btn btn-sm" href="#/automation/${w.id}">${t('Open', 'فتح')}${ic('chevRight', 14, 'class="flip"')}</a></td></tr>`; }).join('')}</tbody></table></div></section></div>
    <div class="mt">${queueHtml()}</div></div>`;
  },
  mount(root) {
    P.on(root, 'click', '[data-a-new]', () => { const id = 'w' + (D.workflows.length + 1); D.workflows.push({ id, name: ['Untitled workflow', 'سير عمل بلا عنوان'], trigger: 'task.status.changed', version: 1, status: 'Draft', runs: 0, failed: 0 }); P.toast(t('Draft workflow created', 'تم إنشاء مسودة سير العمل')); P.go('/automation/' + id); });
    P.on(root, 'click', '[data-a-replay]', (e, b) => replayModal(b.dataset.aReplay, () => P.render()));
  },
});

P.page('/automation/:id', {
  title: ['Workflow builder', 'منشئ سير العمل'], nav: 'automation', roles: ['owner', 'manager'],
  render(p) {
    seedRuns(); const w = D.workflows.find((x) => x.id === p.id);
    const crumbs = `<a href="#/automation">${t('Automation', 'الأتمتة')}</a>${ic('chevRight', 12, 'class="flip"')}<span>${w ? esc(T(w.name)) : p.id}</span>`;
    if (!w) return `<div class="op-page">${ui.pageHead(t('Workflow not found', 'سير العمل غير موجود'), '', '', crumbs)}${ui.empty(t('Not found', 'غير موجود'), '', `<a class="btn btn-dark" href="#/automation">${t('Back', 'رجوع')}</a>`, 'search')}</div>`;
    const s = ws(w.id); const g = cur(s); const editable = s.view === 'draft' && !!s.draft;
    const runs = D.workflowRuns.filter((r) => r.wf === w.id);
    const draftVer = s.draft ? s.draft.ver : w.version + 1;
    const head = ui.pageHead(esc(T(w.name)), `${ui.status(w.status)} <span class="tag mono">${s.pub ? 'v' + s.pub.ver + ' ' + t('published', 'منشورة') : t('never published', 'لم تُنشر بعد')}</span> ${s.draft ? `<span class="tag mono">${t('draft', 'مسودة')} v${s.draft.ver}</span>` : ''} <span class="muted">${esc(trigText(w.trigger))}</span>`,
      `<button class="btn" data-a-validate>${ic('check', 16)}${t('Validate', 'تحقق')}</button><button class="btn" data-a-dry>${ic('play', 16)}${t('Dry run', 'تشغيل تجريبي')}</button>${s.draft ? `<button class="btn btn-dark" data-a-publish>${ic('upload', 16)}${t('Publish', 'نشر')} v${s.draft.ver}</button>` : `<button class="btn btn-dark" data-a-draft>${ic('edit', 16)}${t('Create draft', 'إنشاء مسودة')} v${draftVer}</button>`}`, crumbs);
    const tabs = ui.tabs([['builder', t('Builder', 'المنشئ')], ['runs', t('Runs', 'التشغيلات') + ' (' + runs.length + ')']], s.tab, 'data-a-tab');
    let body;
    if (s.tab === 'runs') body = `<div class="grid g-main"><section class="card"><div class="card-head"><h2 class="h3">${t('Run history', 'سجل التشغيل')}</h2><span class="muted" style="font-size:12px">${t('Each run is pinned to the version it started on.', 'كل تشغيل مثبّت على النسخة التي بدأ بها.')}</span></div>${runs.length ? runs.map(runHtml).join('') : ui.empty(t('No runs yet', 'لا تشغيلات بعد'), t('Publish this workflow and trigger the event to see runs.', 'انشر سير العمل وأطلق الحدث لتظهر التشغيلات.'), '', 'play')}</section><div>${queueHtml(w.id)}</div></div>`;
    else body = `<div class="op-builder"><section class="card op-canvas-card"><div class="card-head"><div class="seg" data-seg="aview" aria-label="${t('Version', 'النسخة')}">${s.pub ? `<button data-value="pub" aria-pressed="${s.view === 'pub'}">${t('Published', 'المنشورة')} v${s.pub.ver}</button>` : ''}${s.draft ? `<button data-value="draft" aria-pressed="${s.view === 'draft'}">${t('Draft', 'المسودة')} v${s.draft.ver}</button>` : ''}</div>
      <div class="row">${editable && !g.cond ? `<button class="btn btn-sm" data-a-cond>${ic('git', 14)}${t('Add condition', 'إضافة شرط')}</button>` : ''}${s.view === 'pub' && s.inflight ? `<span class="badge b-blue">${P.fmt.num(s.inflight)} ${t('in-flight runs on', 'تشغيل جارٍ على')} v${s.pub.ver}</span>` : ''}</div></div>
      ${!editable && s.pub ? `<div class="banner info" style="margin-bottom:12px">${ic('lock', 16)}<div>${t(`v${s.pub.ver} is published and immutable. Publishing a new version (v${draftVer}) never changes runs already in progress — they finish on v${s.pub.ver}.`, `v${s.pub.ver} منشورة وغير قابلة للتعديل. نشر نسخة جديدة (v${draftVer}) لا يغيّر التشغيلات الجارية — تنتهي على v${s.pub.ver}.`)}</div></div>` : ''}
      <div class="op-canvas" id="op-canvas" tabindex="0" aria-label="${t('Workflow canvas', 'لوحة سير العمل')}">${canvasHtml(g, s, editable)}</div></section>
      <section class="card op-panel" id="op-panel">${panelHtml(g, s, editable)}</section></div><div id="op-settings">${settingsHtml(g, editable)}</div>`;
    return `<div class="op-page">${head}${tabs}<div id="op-a-body">${body}</div></div>`;
  },
  mount(root, p) {
    const w = D.workflows.find((x) => x.id === p.id); if (!w) return;
    const s = ws(w.id); const g = () => cur(s); const editable = () => s.view === 'draft' && !!s.draft;
    const redraw = () => { const c = P.$('#op-canvas', root); if (c) c.innerHTML = canvasHtml(g(), s, editable()); };
    const redrawPanel = () => { const pn = P.$('#op-panel', root); if (pn) { pn.innerHTML = panelHtml(g(), s, editable()); P.enhance(pn); } };
    P.on(root, 'click', '[data-a-tab]', (e, b) => { s.tab = b.dataset.aTab; P.render(); });
    P.on(root, 'change', '[data-seg="aview"]', (e) => { s.view = e.detail; s.sel = g().trigger.id; P.render(); });
    P.on(root, 'click', '[data-a-node]', (e, b) => { s.sel = b.dataset.aNode; P.$$('[data-a-node]', root).forEach((x) => x.setAttribute('aria-pressed', x === b)); redrawPanel(); });
    P.on(root, 'click', '[data-a-add]', (e, b) => P.popover(b, `<div class="eyebrow" style="padding:6px 10px">${t('Add action', 'إضافة إجراء')}</div>${Object.entries(ACT).map(([k, v]) => `<button class="menu-item" data-add="${k}">${ic(v.icon, 16)}${T(v.label)}</button>`).join('')}`, { onMount: (el, close) => P.on(el, 'click', '[data-add]', (ev, x) => { close(); const n = mk(x.dataset.add, x.dataset.add, x.dataset.add === 'create_task' ? { title: '', due: 1 } : x.dataset.add === 'update_status' ? { status: 'In Progress' } : x.dataset.add === 'send_reminder' ? { who: 'assignee', msg: '', ch: 'in-app' } : {}); g().actions.push(n); s.sel = n.id; redraw(); redrawPanel(); P.toast(t('Step added to draft', 'أُضيفت الخطوة للمسودة')); }) }));
    P.on(root, 'click', '[data-a-cond]', () => { const n = mk('condition', 'cond', { field: 'priority', op: '=', value: 'Urgent' }); g().cond = n; s.sel = n.id; redraw(); redrawPanel(); P.$('[data-a-cond]', root)?.remove(); });
    P.on(root, 'click', '[data-a-move]', (e, b) => { const gr = g(); const i = gr.actions.findIndex((x) => x.id === s.sel); const j = i + +b.dataset.aMove; if (i < 0 || j < 0 || j >= gr.actions.length) return; [gr.actions[i], gr.actions[j]] = [gr.actions[j], gr.actions[i]]; redraw(); redrawPanel(); P.toast(t('Step moved', 'تم تحريك الخطوة')); });
    P.on(root, 'click', '[data-a-del]', () => { const gr = g(); if (gr.cond && gr.cond.id === s.sel) gr.cond = null; else gr.actions = gr.actions.filter((x) => x.id !== s.sel); s.sel = gr.trigger.id; P.render(); P.toast(t('Step removed from draft', 'أُزيلت الخطوة من المسودة'), { icon: 'trash' }); });
    const findNode = () => nodesOf(g()).find((x) => x.id === s.sel);
    root.addEventListener('change', (e) => {
      const cf = e.target.closest && e.target.closest('[data-a-cfg]'); const st = e.target.closest && e.target.closest('[data-a-set]');
      if (cf && editable()) { const v = evVal(e, cf); if (v === undefined) return; const n = findNode(); const k = cf.dataset.aCfg; if (k === 'kind' && n.type === 'trigger') { n.kind = v; } else n.cfg[k] = k === 'due' ? +v : v; redraw(); if (['op', 'kind'].includes(k)) redrawPanel(); const sm = P.$('#op-panel .h3', root); if (sm) sm.textContent = nodeSummary(n); }
      if (st && editable()) { const v = evVal(e, st); if (v === undefined) return; g().settings[st.dataset.aSet] = st.dataset.aSet === 'identity' ? v : +v; if (st.dataset.aSet === 'identity') { P.$('#op-settings', root).innerHTML = settingsHtml(g(), true); P.enhance(P.$('#op-settings', root)); } }
    });
    root.addEventListener('input', (e) => { const cf = e.target.closest && e.target.closest('input[data-a-cfg],textarea[data-a-cfg]'); if (cf && editable()) { findNode().cfg[cf.dataset.aCfg] = cf.value; } });
    P.on(root, 'click', '[data-a-validate]', () => { const is = issues(g()); if (!is.length) P.toast(t('Valid — no problems found', 'سليم — لا مشاكل'), { tone: 'green' }); else { P.toast(t(`${is.length} problem(s): ${is[0][1]}`, `${is.length} مشكلة: ${is[0][1]}`), { tone: 'amber', icon: 'alert' }); s.sel = is[0][0]; redraw(); redrawPanel(); } });
    P.on(root, 'click', '[data-a-dry]', () => { const n = nodesOf(g()).length; P.toast(t(`Dry run: ${n} steps would execute, 0 side effects written`, `تشغيل تجريبي: ${n} خطوات ستُنفَّذ، 0 أثر جانبي`), { icon: 'play' }); });
    P.on(root, 'click', '[data-a-draft]', () => { s.draft = clone(s.pub); s.draft.ver = s.pub.ver + 1; s.view = 'draft'; s.sel = s.draft.trigger.id; audit('workflow.draft.create', 'workflow:' + w.id, [`Created draft v${s.draft.ver} of “${w.name[0]}”`, `إنشاء مسودة v${s.draft.ver} من "${w.name[1]}"`]); P.toast(t(`Draft v${s.draft.ver} created from v${s.pub.ver}`, `تم إنشاء المسودة v${s.draft.ver} من v${s.pub.ver}`)); P.render(); });
    P.on(root, 'click', '[data-a-publish]', () => {
      const is = issues(s.draft);
      if (is.length) { P.modal({ title: t('Fix these before publishing', 'أصلح هذا قبل النشر'), body: `<ul class="list">${is.map((i) => `<li class="list-item">${ic('alert', 16)}<span>${i[1]}</span></li>`).join('')}</ul>`, foot: `<button class="btn btn-dark" data-close>${t('Close', 'إغلاق')}</button>` }); return; }
      const v = s.draft.ver;
      const m = P.modal({ title: t(`Publish v${v}?`, `نشر v${v}؟`), body: `<div class="stack"><p class="muted" style="margin:0">${t(`v${v} becomes immutable and handles every new trigger.`, `تصبح v${v} غير قابلة للتعديل وتعالج كل مشغّل جديد.`)}</p>${s.pub && s.inflight ? `<div class="banner info">${ic('info', 16)}<div>${t(`${s.inflight} runs already in progress keep running on v${s.pub.ver} until they finish.`, `${s.inflight} تشغيلات جارية تكمل على v${s.pub.ver} حتى تنتهي.`)}</div></div>` : ''}<div class="op-diff"><div>${t('Steps', 'الخطوات')}: <b>${nodesOf(s.draft).length}</b></div><div>${t('Runs as', 'يعمل بصفة')}: <b class="mono">${IDENT[s.draft.settings.identity][0]}</b></div><div>${t('Limits', 'الحدود')}: <b>${s.draft.settings.depth} / ${s.draft.settings.timeout}m / ${s.draft.settings.volume}h</b></div></div></div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('upload', 16)}${t('Publish', 'نشر')} v${v}</button>` });
      P.on(m.el, 'click', '[data-ok]', () => { s.pub = s.draft; s.draft = null; s.view = 'pub'; s.sel = s.pub.trigger.id; w.version = v; w.status = 'Active'; w.trigger = s.pub.trigger.kind === 'schedule' ? 'schedule: ' + s.pub.trigger.cfg.filter : s.pub.trigger.kind; audit('workflow.publish', 'workflow:' + w.id, [`Published “${w.name[0]}” v${v}`, `نشر "${w.name[1]}" v${v}`]); m.close(); P.toast(t(`Published v${v}. New runs use v${v}; active runs keep their version.`, `تم نشر v${v}. التشغيلات الجديدة تستخدم v${v}؛ الجارية تحتفظ بنسختها.`), { icon: 'upload' }); P.render(); });
    });
    P.on(root, 'click', '[data-a-replay]', (e, b) => replayModal(b.dataset.aReplay, () => P.render()));
  },
});

/* =========================================================
   PLAN AI
   ========================================================= */
const AI = { up: true, typing: false, thread: null, settings: { provider: 'local', models: ['local-s', 'local-l'], budget: 400, used: 312, redact: true, retention: '30' } };
const MODELS = [['local-s', 'PLAN Local · small', 'PLAN محلي · صغير'], ['local-l', 'PLAN Local · large', 'PLAN محلي · كبير'], ['ext-x', 'External frontier model', 'نموذج خارجي متقدم']];
const CAPS = [
  ['plan', 'target', ['Plan a project', 'خطّط مشروعاً']], ['decompose', 'list', ['Decompose a task', 'قسّم مهمة']], ['risks', 'alert', ['Identify risks', 'حدد المخاطر']], ['meeting', 'users', ['Summarize a meeting', 'لخّص اجتماعاً']],
  ['draft', 'edit', ['Draft content', 'اكتب محتوى']], ['workload', 'chart', ['Workload suggestions', 'اقتراحات عبء العمل']], ['report', 'pie', ['Report query', 'استعلام تقرير']], ['know', 'book', ['Knowledge search', 'بحث المعرفة']],
];
function aiThread() {
  if (AI.thread) return AI.thread;
  AI.thread = D.aiThreads;
  const pm = AI.thread.find((m) => m.proposal);
  if (pm) { const pr = pm.proposal; pr.id ||= 'prop-1042'; pr.state ||= 'proposed'; pr.perm ||= 'task.assign'; pr.effects ||= [['Creates 4 subtasks under WEB-104', 'ينشئ 4 مهام فرعية تحت WEB-104'], ['Status: To Do · no assignee', 'الحالة: للتنفيذ · بلا مسؤول']]; pr.created ||= nowIso(); pm.sources ||= [['task', 'WEB-104', '/tasks/t104'], ['file', 'api-contract.yaml', '/files?doc=f3'], ['article', ['How we run approvals', 'كيف ندير الموافقات'], '/knowledge/k1']]; pm.excluded ||= 2; pm.corr ||= 'c-ai-3f9a'; pm.model ||= 'PLAN Local · large'; pm.redacted ||= 2; }
  return AI.thread;
}
let tkey = 111;
const APPLY = {
  'task.createSubtasks': (pr) => pr.items.map((it) => { const k = 'WEB-' + tkey++; const tk = { id: 't' + k.replace(/\D/g, ''), key: k, project: 'p1', title: it, status: 'To Do', priority: 'Normal', assignees: [], reviewer: null, approver: null, start: null, due: null, estimate: 120, logged: 0, version: 1, tags: ['ai-proposed'], phase: 'Development', parent: pr.targetId || 't104' }; D.tasks.push(tk); return k; }),
  'risk.create': (pr) => pr.items.map((it) => { const r = { id: 'r' + (D.risks.length + 1), project: 'p1', title: it, probability: 3, impact: 3, owner: me().id, response: ['To be defined', 'سيحدد لاحقاً'], due: '2026-12-31', status: 'Open' }; D.risks.push(r); return r.id.toUpperCase(); }),
  'milestone.createMany': (pr) => pr.items.map((it, i) => { const m = { id: 'm' + (D.milestones.length + 1), project: 'p4', name: it, due: ['2027-01-15', '2027-02-20', '2027-03-28'][i] || '2027-03-31', baseline: '2027-03-31', done: null, status: 'On Track' }; D.milestones.push(m); return m.id; }),
  'task.createFromActionItems': (pr) => pr.items.map((it) => { const k = 'WEB-' + tkey++; D.tasks.push({ id: 't' + k.replace(/\D/g, ''), key: k, project: 'p1', title: it, status: 'To Do', priority: 'Normal', assignees: [], reviewer: null, approver: null, start: null, due: '2026-12-17', estimate: 120, logged: 0, version: 1, tags: ['meeting'], phase: null, parent: null }); return k; }),
  'content.createDraft': (pr) => { const c = { id: 'c' + (D.posts.length + 1), brand: 'b1', campaign: 'cp1', title: pr.items[0], status: 'Draft', owner: me().id, due: '2026-12-18', version: 1, channels: ['instagram'], caption: pr.items[1], media: [], publishAt: null }; D.posts.push(c); return [c.id]; },
  'task.reassign': (pr) => { const tk = D.tasks.find((x) => x.id === 't106'); tk.assignees = ['u8']; tk.version += 1; return ['WEB-106']; },
};
const PERMS = { 'task.createSubtasks': 'task.assign', 'risk.create': 'project.manage', 'milestone.createMany': 'project.manage', 'task.createFromActionItems': 'task.assign', 'content.createDraft': 'content.create', 'task.reassign': 'task.assign' };
function aiReply(kind) {
  const base = (text, extra = {}) => ({ role: 'ai', text, corr: cid('c-ai'), model: 'PLAN Local · large', redacted: 1 + Math.floor(Math.random() * 3), excluded: 0, ...extra });
  const prop = (action, target, items, effects, extra = {}) => ({ id: 'prop-' + Math.floor(1000 + Math.random() * 9000), action, target, items, effects, state: 'proposed', perm: PERMS[action], created: nowIso(), ...extra });
  const m = {
    decompose: () => base(['I split “Product listing filters” into four steps. Nothing is created until you review and apply.', 'قسّمت "فلاتر قائمة المنتجات" إلى أربع خطوات. لن يُنشأ شيء قبل أن تراجع وتطبّق.'], { sources: [['task', 'WEB-106', '/tasks/t106'], ['project', ['Website Redesign', 'إعادة تصميم الموقع'], '/projects/p1/overview']], proposal: prop('task.createSubtasks', 'WEB-106', [['Filter state in URL', 'حالة المرشحات في الرابط'], ['Facet UI components', 'مكونات واجهة الفلاتر'], ['Empty & loading states', 'حالات الفراغ والتحميل'], ['A11y + RTL pass', 'مراجعة الوصول وRTL']], [['Creates 4 subtasks under WEB-106', 'ينشئ 4 مهام فرعية تحت WEB-106'], ['Status: To Do · no assignee', 'الحالة: للتنفيذ · بلا مسؤول']], { targetId: 't106' }) }),
    risks: () => base(['Based on the Website Redesign plan I see three risks worth tracking.', 'استناداً إلى خطة إعادة تصميم الموقع أرى ثلاث مخاطر تستحق المتابعة.'], { sources: [['project', ['Website Redesign', 'إعادة تصميم الموقع'], '/projects/p1/overview'], ['task', 'WEB-104', '/tasks/t104']], excluded: 1, proposal: prop('risk.create', ['Website Redesign', 'إعادة تصميم الموقع'], [['Checkout load under Black Friday traffic', 'حمل صفحة الدفع وقت الذروة'], ['RTL regressions late in QA', 'تراجعات RTL متأخرة في الجودة'], ['Single owner for payment integration', 'مسؤول وحيد لربط الدفع']], [['Adds 3 risks to the register, owner = you', 'يضيف 3 مخاطر للسجل والمالك = أنت'], ['Probability 3 · Impact 3 (editable later)', 'الاحتمال 3 · الأثر 3 (قابل للتعديل لاحقاً)']]) }),
    plan: () => base(['Here is a three-milestone plan for the Q1 Marketing Campaign.', 'هذه خطة من ثلاثة معالم لحملة التسويق للربع الأول.'], { sources: [['project', ['Q1 Marketing Campaign', 'حملة تسويق الربع الأول'], '/projects/p4/overview'], ['article', ['Brand voice — Nile Coffee', 'نبرة علامة نايل كوفي'], '/knowledge/k2']], proposal: prop('milestone.createMany', ['Q1 Marketing Campaign', 'حملة تسويق الربع الأول'], [['Creative approved', 'اعتماد الإبداع'], ['Channels live', 'تفعيل القنوات'], ['Mid-campaign review', 'مراجعة منتصف الحملة']], [['Adds 3 milestones to the project', 'يضيف 3 معالم للمشروع'], ['Dates: Jan 15 · Feb 20 · Mar 28', 'التواريخ: 15 يناير · 20 فبراير · 28 مارس']]) }),
    meeting: () => base(['Summary: the team agreed to mock the payment gateway until keys arrive; QA starts Monday. I found two action items.', 'الملخص: اتفق الفريق على محاكاة بوابة الدفع حتى وصول المفاتيح؛ تبدأ الجودة الاثنين. وجدت بندي عمل.'], { sources: [['meeting', ['Weekly sync · Dec 9', 'الاجتماع الأسبوعي · 9 ديسمبر'], '/calendar']], proposal: prop('task.createFromActionItems', ['Website Redesign', 'إعادة تصميم الموقع'], [['Share mock gateway contract with QA', 'مشاركة عقد البوابة الوهمية مع الجودة'], ['Confirm Monday QA kickoff with client', 'تأكيد بدء الجودة الاثنين مع العميل']], [['Creates 2 tasks due Dec 17', 'ينشئ مهمتين تستحقان 17 ديسمبر']]) }),
    draft: () => base(['Here is a draft caption for the New Year campaign. It stays a draft and still needs the normal approval flow.', 'هذه مسودة تعليق لحملة العام الجديد. تبقى مسودة وتحتاج مسار الموافقة المعتاد.'], { sources: [['article', ['Brand voice — Nile Coffee', 'نبرة علامة نايل كوفي'], '/knowledge/k2']], proposal: prop('content.createDraft', ['Nile Coffee · New Year Sale', 'نايل كوفي · تخفيضات العام الجديد'], [['New Year warm-up post', 'منشور تسخين العام الجديد'], ['Fresh year, fresh pour ☕ Doors open Dec 15.', 'عام جديد، صبّة جديدة ☕ نفتح أبوابنا 15 ديسمبر.']], [['Creates 1 draft post (not scheduled)', 'ينشئ منشوراً مسودة (غير مجدول)'], ['Requires QA, marketing and client approval before publishing', 'يتطلب موافقة الجودة والتسويق والعميل قبل النشر']]) }),
    workload: () => base(['Omar is at 98% next week while Nour has capacity. I suggest moving one task.', 'عمر عند 98% الأسبوع القادم بينما لدى نور سعة. أقترح نقل مهمة واحدة.'], { sources: [['report', ['Workload · Dec 14', 'عبء العمل · 14 ديسمبر'], '/workload']], excluded: 1, proposal: prop('task.reassign', 'WEB-106', [['Omar Farouk → Nour Ali', 'عمر فاروق ← نور علي']], [['Changes assignee of WEB-106 only', 'يغيّر مسؤول WEB-106 فقط'], ['Notifies both people', 'يُشعر الشخصين']]) }),
    report: () => { const c = {}; D.tasks.forEach((x) => (c[x.status] = (c[x.status] || 0) + 1)); const top = Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 4); return base(['Open work by status across projects you can access:', 'العمل المفتوح حسب الحالة عبر المشاريع التي يمكنك الوصول إليها:'], { sources: [['report', ['Tasks by status', 'المهام حسب الحالة'], '/reports']], table: top, excluded: 1 }); },
    know: () => base(['Approvals are bound to a specific revision, and a step overdue by 24 hours is escalated automatically.', 'الموافقات مرتبطة بمراجعة محددة، والخطوة المتأخرة 24 ساعة تُصعَّد تلقائياً.'], { sources: [['article', ['How we run approvals', 'كيف ندير الموافقات'], '/knowledge/k1'], ['article', ['Onboarding checklist', 'قائمة التهيئة'], '/knowledge/k3']], excluded: 1 }),
    none: () => base(['I can plan projects, decompose tasks, identify risks, summarize meetings, draft content, suggest workload moves, answer report questions and search knowledge. Pick a capability or ask in your own words.', 'أستطيع التخطيط وتقسيم المهام وتحديد المخاطر وتلخيص الاجتماعات وكتابة المحتوى واقتراح تغييرات عبء العمل والإجابة عن التقارير والبحث في المعرفة. اختر قدرة أو اسأل بكلماتك.']),
  };
  return (m[kind] || m.none)();
}
const aiKind = (s) => { const x = s.toLowerCase(); const r = [['decompose', /decompos|break|split|subtask|قسّم|قسم|فرعية/], ['risks', /risk|مخاطر/], ['meeting', /meeting|اجتماع/], ['draft', /draft|caption|content|اكتب|محتوى|مسودة/], ['workload', /workload|capacity|عبء|سعة/], ['report', /report|how many|count|تقرير|كم/], ['know', /knowledge|policy|search|how do|معرفة|سياسة|ابحث/], ['plan', /plan|خطة|خطط/]].find(([, re]) => re.test(x)); return r ? r[0] : 'none'; };
const srcChip = (s) => `<a class="op-src" href="#${s[2]}">${ic({ task: 'checkSquare', file: 'file', article: 'book', project: 'folder', meeting: 'calendar', report: 'chart' }[s[0]] || 'link', 13)}<span>${esc(T(s[1]))}</span></a>`;
function propHtml(pr) {
  const applied = pr.state === 'applied', dis = pr.state === 'dismissed';
  const perm = pr.perm && !can(pr.perm);
  const tgt = typeof pr.target === 'string' ? pr.target : T(pr.target);
  return `<div class="op-prop" data-state="${pr.state}"><div class="op-prop-head"><span class="op-prop-ico">${ic('bolt', 16)}</span><div style="flex:1;min-width:0"><div class="eyebrow">${applied ? t('Applied by a human', 'طبّقه إنسان') : dis ? t('Dismissed', 'مُتجاهَل') : t('Proposed action', 'إجراء مقترح')}</div><div class="mono op-prop-act">${pr.action}</div></div>${applied ? ui.badge(t('Applied', 'مُطبَّق'), 'green', true) : dis ? ui.badge(t('Dismissed', 'مُتجاهَل'), 'gray') : ui.badge(t('Not executed', 'غير منفَّذ'), 'amber', true)}</div>
    <div class="op-prop-row"><span class="muted">${t('Target', 'الهدف')}</span><b>${esc(tgt)}</b></div>
    <ul class="op-prop-items">${pr.items.map((it) => `<li>${ic('plus', 13)}<span>${esc(T(it))}</span></li>`).join('')}</ul>
    ${applied ? `<div class="banner success" style="margin-top:10px">${ic('check', 16)}<div>${t('Applied by', 'طبّقه')} <b>${esc(person(pr.by))}</b> · ${fmtDT(pr.appliedAt)} · ${pr.refs.map((r) => `<span class="mono">${r}</span>`).join(', ')}</div></div>`
    : dis ? '' : `<div class="row wrap" style="margin-top:12px"><button class="btn btn-dark" data-ai-review="${pr.id}" ${perm ? 'disabled' : ''}>${ic('eye', 16)}${t('Review & apply', 'مراجعة وتطبيق')}</button><button class="btn btn-ghost" data-ai-dismiss="${pr.id}">${t('Dismiss', 'تجاهل')}</button></div>${perm ? `<div class="hint" style="margin-top:6px">${t(`AI cannot exceed your permissions — you lack ${pr.perm}.`, `الذكاء الاصطناعي لا يتجاوز صلاحياتك — تنقصك ${pr.perm}.`)}</div>` : `<div class="hint" style="margin-top:6px">${t('Nothing changes until you confirm the exact action.', 'لا يتغير شيء حتى تؤكد الإجراء بدقة.')}</div>`}`}</div>`;
}
function msgHtml(m) {
  if (m.role === 'user') return `<div class="op-msg op-user"><div class="op-bubble">${esc(T(m.text))}</div></div>`;
  return `<div class="op-msg op-ai"><span class="op-ai-ava">${ic('sparkles', 16)}</span><div class="op-ai-body"><div class="op-bubble">${esc(T(m.text))}${m.table ? `<table class="table op-mini"><tbody>${m.table.map(([k, v]) => `<tr><td>${esc(T([k, D.statusMeta[k] ? D.statusMeta[k].ar : k]))}</td><td class="num"><b>${P.fmt.num(v)}</b></td></tr>`).join('')}</tbody></table>` : ''}</div>
    ${m.proposal ? propHtml(m.proposal) : ''}
    ${m.sources ? `<div class="op-sources"><span class="eyebrow">${t('Sources', 'المصادر')}</span>${m.sources.map(srcChip).join('')}</div>${m.excluded ? `<div class="hint">${ic('lock', 12)} ${t(`${m.excluded} matching record(s) excluded — you don't have access, so they were never sent to the model.`, `استُبعد ${m.excluded} سجل مطابق — لا تملك صلاحيتها لذا لم تُرسل للنموذج.`)}</div>` : ''}` : ''}
    <div class="op-audit mono">${ic('shield', 12)} ${t('Audit', 'تدقيق')} · ${t('correlation', 'المعرّف')} ${m.corr || 'c-ai-3f9a'} · ${m.model || 'PLAN Local · large'} · ${t('redacted fields', 'حقول مُنقَّحة')}: ${m.redacted ?? 0}</div></div></div>`;
}
function chatHtml() {
  const th = aiThread();
  return `${th.map(msgHtml).join('')}${AI.typing ? `<div class="op-msg op-ai"><span class="op-ai-ava">${ic('sparkles', 16)}</span><div class="op-bubble op-typing" aria-label="${t('PLAN AI is thinking', 'مساعد PLAN يفكر')}"><i></i><i></i><i></i></div></div>` : ''}`;
}
function settingsAiHtml() {
  const S = AI.settings; const edit = isMgr(); const pct = S.used / S.budget;
  return `<section class="card"><div class="card-head"><div><h2 class="h3">${t('AI settings', 'إعدادات الذكاء الاصطناعي')}</h2><div class="sub">${t('For this organization', 'لهذه المؤسسة')}</div></div>${ic('settings', 18)}</div>
    ${edit ? '' : `<div class="banner info" style="margin-bottom:12px">${ic('lock', 16)}<div>${t('Only owners and project managers can change these.', 'فقط المالكون ومدراء المشاريع يغيّرون هذه الإعدادات.')}</div></div>`}
    <div class="stack"><div class="field"><label class="label">${t('Provider', 'المزوّد')}</label><div class="seg" data-seg="aiprov">${[['local', t('Local', 'محلي')], ['external', t('External', 'خارجي')]].map(([v, l]) => `<button data-value="${v}" aria-pressed="${S.provider === v}" ${edit ? '' : 'disabled'}>${l}</button>`).join('')}</div>
      ${S.provider === 'external' ? `<div class="banner warn" style="margin-top:6px">${ic('globe', 16)}<div>${t('Prompts leave your region. Redaction is forced on and only an owner can approve this.', 'تغادر الطلبات منطقتك. التنقيح إلزامي ولا يعتمد هذا إلا المالك.')}</div></div>` : `<div class="hint">${t('Runs inside your region; no data leaves the platform.', 'يعمل داخل منطقتك؛ لا تغادر البيانات المنصة.')}</div>`}</div>
      <div class="field"><label class="label">${t('Model access', 'الوصول للنماذج')}</label><div class="x-multiselect" data-ai-set="models" data-value="${esc(JSON.stringify(S.models))}" data-options="${esc(JSON.stringify(MODELS))}" ${edit ? '' : 'data-disabled="true"'}></div></div>
      <div class="field"><label class="label">${t('Monthly budget', 'الميزانية الشهرية')}</label><div class="row between" style="font-size:13px"><span class="num"><b>${P.fmt.money(S.used)}</b> / ${P.fmt.money(S.budget)}</span><span class="${pct >= 0.8 ? '' : 'muted'}" style="${pct >= 0.8 ? 'color:var(--amber)' : ''}">${P.fmt.pct(pct)}</span></div><div class="progress ${pct >= 0.8 ? '' : 'brand'}" role="progressbar" aria-valuenow="${Math.round(pct * 100)}" aria-valuemin="0" aria-valuemax="100" aria-label="${t('Budget used', 'الميزانية المستخدمة')}"><span style="width:${Math.min(100, pct * 100)}%;${pct >= 0.8 ? 'background:var(--amber)' : ''}"></span></div><div class="hint">${t('At 100% AI pauses; everything else keeps working. Alerts at 80%.', 'عند 100% يتوقف الذكاء الاصطناعي ويستمر كل شيء آخر. تنبيه عند 80%.')}</div></div>
      <div class="field">${xswitch(t('Redact personal data before sending', 'تنقيح البيانات الشخصية قبل الإرسال'), S.redact || S.provider === 'external', `data-ai-set="redact" ${edit && S.provider !== 'external' ? '' : 'disabled'}`)}<div class="hint">${t('Emails, phone numbers and IDs are masked in prompts.', 'يتم إخفاء البريد والهاتف والمعرّفات في الطلبات.')}</div></div>
      <div class="field"><label class="label">${t('Retention of prompts & responses', 'الاحتفاظ بالطلبات والردود')}</label>${xsel('retention', S.retention, [['0', 'Do not store', 'بلا تخزين'], ['30', '30 days', '30 يوماً'], ['90', '90 days', '90 يوماً']], { disabled: !edit })}</div>
      ${edit ? `<button class="btn btn-dark" data-ai-save>${t('Save settings', 'حفظ الإعدادات')}</button>` : ''}</div></section>`;
}
function aiBody() {
  const caps = CAPS.map(([k, i, l]) => `<button class="chip op-cap" data-ai-cap="${k}" ${AI.up ? '' : 'disabled'}>${ic(i, 14)}${T(l)}</button>`).join('');
  return `<div class="grid g-main op-ai"><section class="card op-chat-card"><div class="card-head"><div><h2 class="h3">${t('Assistant', 'المساعد')}</h2><div class="sub">${t('Proposes — you decide. Replies only use records you can access.', 'يقترح — وأنت تقرر. الردود تستخدم سجلات تملك صلاحيتها فقط.')}</div></div>${AI.up ? ui.badge(t('Available', 'متاح'), 'green', true) : ui.badge(t('Unavailable', 'غير متاح'), 'red', true)}</div>
    ${AI.up ? '' : `<div class="banner danger" role="alert" style="margin-bottom:12px">${ic('wifiOff', 16)}<div><b>${t('PLAN AI is unavailable right now', 'مساعد PLAN غير متاح الآن')}</b><br>${t('Tasks, approvals, reports and search all work as normal. Existing proposals stay reviewable. Try again shortly.', 'المهام والموافقات والتقارير والبحث تعمل كالمعتاد. المقترحات الحالية تبقى قابلة للمراجعة. حاول لاحقاً.')}<div class="row wrap" style="margin-top:8px"><a class="btn btn-sm" href="#/tasks/t104">${t('Split task manually', 'قسّم المهمة يدوياً')}</a><a class="btn btn-sm" href="#/knowledge">${t('Keyword search', 'بحث بالكلمات')}</a><a class="btn btn-sm" href="#/reports">${t('Open reports', 'فتح التقارير')}</a></div></div></div>`}
    <div class="op-thread" id="op-thread" role="log" aria-live="polite" aria-label="${t('Conversation', 'المحادثة')}">${chatHtml()}</div>
    <div class="op-caps" role="group" aria-label="${t('Capabilities', 'القدرات')}">${caps}</div>
    <form class="op-composer" id="op-composer"><input class="input" id="op-prompt" autocomplete="off" placeholder="${AI.up ? t('Ask PLAN AI…', 'اسأل مساعد PLAN…') : t('AI is unavailable', 'الذكاء الاصطناعي غير متاح')}" aria-label="${t('Message', 'رسالة')}" ${AI.up ? '' : 'disabled'}><button class="btn btn-dark btn-icon" aria-label="${t('Send', 'إرسال')}" ${AI.up ? '' : 'disabled'}>${ic('send', 16, 'class="flip"')}</button></form></section>
  <aside class="col">${settingsAiHtml()}<section class="card inset"><div class="eyebrow">${t('Safety model', 'نموذج الأمان')}</div><ul class="op-bullets"><li>${t('AI never writes data directly — it creates proposals.', 'الذكاء الاصطناعي لا يكتب البيانات مباشرة — بل ينشئ مقترحات.')}</li><li>${t('A human applies the exact action; it runs with their permissions.', 'إنسان يطبّق الإجراء بدقة؛ ويعمل بصلاحياته.')}</li><li>${t('Every AI action carries a correlation ID in the audit log.', 'كل إجراء للذكاء الاصطناعي يحمل معرّف ارتباط في سجل التدقيق.')}</li></ul></section></aside></div>`;
}

P.page('/ai', {
  title: ['PLAN AI', 'مساعد PLAN'], nav: 'ai',
  render() {
    aiThread();
    return `<div class="op-page">${ui.pageHead(t('PLAN AI', 'مساعد PLAN'), t('Plan, summarize and draft faster — with every change reviewed by you.', 'خطّط ولخّص واكتب أسرع — مع مراجعتك لكل تغيير.'), `${stateHead('op-ai-main')}${ui.seg([['up', t('AI available', 'الذكاء متاح')], ['down', t('AI unavailable', 'الذكاء غير متاح')]], AI.up ? 'up' : 'down', 'aiavail')}`)}<div id="op-ai-main">${aiBody()}</div></div>`;
  },
  mount(root) {
    const thread = () => P.$('#op-thread', root);
    const scroll = () => { const th = thread(); if (th) th.scrollTop = th.scrollHeight; };
    const paint = () => { const th = thread(); if (!th) return; th.innerHTML = chatHtml(); scroll(); };
    scroll();
    const send = (text, kind) => {
      if (!AI.up || AI.typing) return;
      aiThread().push({ role: 'user', text: [text, text] }); AI.typing = true; paint();
      setTimeout(() => { AI.typing = false; aiThread().push(aiReply(kind || aiKind(text))); if (inRoute('/ai')) paint(); }, 900);
    };
    P.on(root, 'submit', '#op-composer', (e) => { e.preventDefault(); const i = P.$('#op-prompt', root); if (!i.value.trim()) return; const v = i.value.trim(); i.value = ''; send(v); });
    root.addEventListener('submit', (e) => { if (e.target.id === 'op-composer') e.preventDefault(); });
    P.on(root, 'click', '[data-ai-cap]', (e, b) => { const k = b.dataset.aiCap; const l = CAPS.find((c) => c[0] === k)[2]; const prompts = { plan: ['Plan the Q1 Marketing Campaign', 'خطّط حملة تسويق الربع الأول'], decompose: ['Break “Product listing filters” into subtasks', 'قسّم "فلاتر قائمة المنتجات" إلى مهام فرعية'], risks: ['Identify risks in Website Redesign', 'حدد المخاطر في إعادة تصميم الموقع'], meeting: ['Summarize the weekly sync', 'لخّص الاجتماع الأسبوعي'], draft: ['Draft a New Year post for Nile Coffee', 'اكتب منشور العام الجديد لنايل كوفي'], workload: ['Suggest workload changes for next week', 'اقترح تغييرات لعبء العمل الأسبوع القادم'], report: ['How many tasks are open by status?', 'كم مهمة مفتوحة حسب الحالة؟'], know: ['What is our approval escalation policy?', 'ما سياسة تصعيد الموافقات؟'] }[k]; send(T(prompts), k); });
    P.on(root, 'change', '[data-seg="aiavail"]', (e) => { AI.up = e.detail === 'up'; P.toast(AI.up ? t('PLAN AI is back', 'عاد مساعد PLAN') : t('Simulating AI outage — the rest of PLAN keeps working', 'محاكاة انقطاع الذكاء — بقية PLAN تعمل'), { tone: AI.up ? 'green' : 'amber', icon: AI.up ? 'sparkles' : 'wifiOff' }); P.render(); });
    const findProp = (id) => { for (const m of aiThread()) if (m.proposal && m.proposal.id === id) return m; };
    P.on(root, 'click', '[data-ai-dismiss]', (e, b) => { findProp(b.dataset.aiDismiss).proposal.state = 'dismissed'; P.toast(t('Proposal dismissed', 'تم تجاهل المقترح')); paint(); });
    P.on(root, 'click', '[data-ai-review]', (e, b) => {
      const msg = findProp(b.dataset.aiReview); const pr = msg.proposal;
      const tgt = typeof pr.target === 'string' ? pr.target : T(pr.target);
      const m = P.modal({ title: t('Review & apply', 'مراجعة وتطبيق'), size: '600px', body: `<div class="stack"><div class="banner warn">${ic('alert', 16)}<div>${t('You are about to apply exactly the action below. Nothing else will change.', 'أنت على وشك تطبيق الإجراء أدناه تحديداً. لن يتغير شيء آخر.')}</div></div>
        <dl class="op-dl-meta"><dt>${t('Proposal', 'المقترح')}</dt><dd class="mono">${pr.id}</dd><dt>${t('Action', 'الإجراء')}</dt><dd class="mono">${pr.action}</dd><dt>${t('Target', 'الهدف')}</dt><dd><b>${esc(tgt)}</b></dd><dt>${t('Required permission', 'الصلاحية المطلوبة')}</dt><dd class="mono">${pr.perm} ${ic('check', 12)}</dd><dt>${t('Applied as', 'يُطبَّق بصفة')}</dt><dd>${esc(person(me().id))} <span class="muted">(${t('human actor', 'فاعل بشري')})</span></dd></dl>
        <div><div class="eyebrow" style="margin-bottom:6px">${t('Exact changes', 'التغييرات بدقة')}</div><ul class="op-prop-items">${pr.items.map((it) => `<li>${ic('plus', 13)}<span>${esc(T(it))}</span></li>`).join('')}</ul></div>
        <div><div class="eyebrow" style="margin-bottom:6px">${t('Effects', 'الآثار')}</div><ul class="op-bullets">${pr.effects.map((x) => `<li>${esc(T(x))}</li>`).join('')}</ul></div>
        <div class="hint mono">${ic('shield', 12)} ${t('correlation', 'المعرّف')} ${msg.corr} · ${t('bound to', 'مرتبط بـ')} ${pr.id}</div></div>`,
        foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('check', 16)}${t('Apply exactly this', 'طبّق هذا تحديداً')}</button>` });
      P.on(m.el, 'click', '[data-ok]', () => {
        if (pr.state !== 'proposed') return;
        const refs = APPLY[pr.action](pr); pr.state = 'applied'; pr.by = me().id; pr.appliedAt = nowIso(); pr.refs = refs;
        audit('ai.proposal.apply', 'proposal:' + pr.id, [`Applied AI proposal ${pr.action} on ${tgt}`, `تطبيق مقترح الذكاء ${pr.action} على ${tgt}`], 'success', msg.corr);
        m.close(); P.toast(t(`Applied ${pr.action} — ${refs.length} item(s)`, `تم تطبيق ${pr.action} — ${refs.length} عنصر`), { icon: 'check' }); paint();
      });
    });
    P.on(root, 'change', '[data-seg="aiprov"]', (e) => { AI.settings.provider = e.detail; if (e.detail === 'external') AI.settings.redact = true; const box = P.$('#op-ai-main', root); const side = P.$('aside', box); side.firstElementChild.outerHTML = settingsAiHtml(); P.enhance(side); });
    root.addEventListener('change', (e) => { const el = e.target.closest && e.target.closest('[data-ai-set],[data-name="retention"]'); if (!el) return; if (el.dataset.name === 'retention' && typeof e.detail === 'string') AI.settings.retention = e.detail; else if (el.dataset.aiSet === 'models' && Array.isArray(e.detail)) AI.settings.models = e.detail; else if (el.dataset.aiSet === 'redact' && el === e.target) AI.settings.redact = el.checked; });
    P.on(root, 'click', '[data-ai-save]', () => { audit('ai.settings.update', 'org:' + P.state.orgId, ['AI settings updated', 'تحديث إعدادات الذكاء الاصطناعي']); P.toast(t('AI settings saved and audited', 'تم حفظ إعدادات الذكاء وتدقيقها'), { icon: 'shield' }); });
  },
});

/* =========================================================
   CLIENT PORTAL (bare)
   ========================================================= */
const PD = { log: [], items: null };
function pdItems() {
  if (PD.items) return PD.items;
  const cr = D.changeRequests[0];
  PD.items = [
    { id: 'cr1', kind: 'change', project: 'p1', rev: 2, state: 'pending', title: cr.title, asked: '2026-12-08T10:00:00Z', by: 'u1', detail: [`Impact: ${cr.time} on the timeline and ${P.fmt.num(cr.cost)} EGP added to the contract. Guest checkout lets shoppers pay without creating an account.`, `الأثر: ${cr.time} على الجدول و${P.fmt.num(cr.cost)} ج.م تُضاف للعقد. الدفع كضيف يتيح الشراء بدون إنشاء حساب.`], impact: () => [['Timeline', 'الجدول', '+6 ' + t('days', 'أيام')], ['Cost', 'التكلفة', P.fmt.money(cr.cost, 'EGP')]] },
    { id: 'cd2', kind: 'content', project: 'p1', rev: 3, state: 'pending', title: ['New Year sale teaser — content approval', 'اعتماد المحتوى — تشويقة تخفيضات العام الجديد'], asked: '2026-12-09T11:00:00Z', by: 'u6', detail: ['Final caption and creative for the New Year campaign. Approved internally by QA and marketing; your sign-off is the last step before scheduling.', 'النص والتصميم النهائيان لحملة العام الجديد. اعتمدتهما الجودة والتسويق داخلياً؛ موافقتك هي الخطوة الأخيرة قبل الجدولة.'], impact: () => [['Channels', 'القنوات', 'Instagram · Facebook'], ['Planned date', 'التاريخ المخطط', P.fmt.dateLong('2026-12-15')]] },
  ];
  return PD.items;
}
const pdStatus = (s) => s === 'approved' ? ui.badge(t('Approved', 'تمت الموافقة'), 'green', true) : s === 'changes' ? ui.badge(t('Changes requested', 'طُلبت تعديلات'), 'red', true) : ui.badge(t('Waiting for you', 'بانتظارك'), 'amber', true);
function pdDecide(it, rerender, kind) {
  if (kind === 'approve') {
    const m = P.confirm({ title: t('Approve this request?', 'الموافقة على هذا الطلب؟'), text: t(`Your approval is recorded against revision r${it.rev} exactly as shown. If the team changes it later, you will be asked again.`, `تُسجَّل موافقتك على المراجعة r${it.rev} كما تظهر تماماً. إن غيّر الفريق شيئاً لاحقاً ستُسأل مجدداً.`), confirm: t('Approve', 'موافقة'), onConfirm: () => finish('approved', '') });
    return m;
  }
  const m = P.modal({ title: t('Request changes', 'طلب تعديلات'), body: `<p class="muted" style="margin:0 0 12px">${t(`Recorded against revision r${it.rev}.`, `يُسجَّل على المراجعة r${it.rev}.`)}</p><div class="field"><label class="label" for="op-pr">${t('What should change?', 'ما الذي يجب تغييره؟')} <span class="req">*</span></label><textarea class="textarea" id="op-pr"></textarea><div class="error-text" hidden>${ic('alert', 12)}${t('Please tell us what to change', 'من فضلك أخبرنا بما يجب تغييره')}</div></div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Send to team', 'إرسال للفريق')}</button>` });
  P.on(m.el, 'click', '[data-ok]', () => { const i = P.$('#op-pr', m.el); if (!i.value.trim()) { i.setAttribute('aria-invalid', 'true'); P.$('.error-text', m.el).hidden = false; i.focus(); return; } m.close(); finish('changes', i.value.trim()); });
  function finish(state, reason) {
    it.state = state; it.reason = reason; it.decidedAt = nowIso();
    PD.log.unshift({ id: it.id, state, rev: it.rev, at: it.decidedAt, reason });
    if (it.id === 'cr1') { const cr = D.changeRequests[0]; cr.status = state === 'approved' ? 'Approved' : 'Changes Requested'; }
    D.audit.unshift({ id: P.uid('al'), at: it.decidedAt, actor: 'u10', op: 'portal.decide', resource: it.kind + ':' + it.id, rev: it.rev, summary: [`Client ${state === 'approved' ? 'approved' : 'requested changes on'} ${it.id} (r${it.rev})`, `العميل ${state === 'approved' ? 'وافق على' : 'طلب تعديلات على'} ${it.id} (r${it.rev})`], outcome: 'success', corr: cid() });
    P.toast(state === 'approved' ? t('Approved — thank you', 'تمت الموافقة — شكراً') : t('Your feedback was sent to the team', 'تم إرسال ملاحظاتك للفريق'), { tone: 'green' }); rerender();
  }
}
function pdShell(inner, active) {
  const org = D.org(P.state.orgId); const cl = D.user('u10');
  return `<div class="op-portal" id="op-portal"><a href="#op-pmain" class="sr-only">${t('Skip to content', 'تخطَّ إلى المحتوى')}</a>
  <header class="op-ptop"><div class="op-pbrand"><span class="op-plogo" style="background:${org.color}">${org.initials}</span><div><b>${esc(T(org.name))}</b><div class="muted" style="font-size:12px">${t('Client portal', 'بوابة العملاء')}</div></div></div>
    <nav class="op-pnav" aria-label="${t('Portal', 'البوابة')}"><a href="#/portal/projects/p1" ${active === 'project' ? 'aria-current="page"' : ''}>${t('Project', 'المشروع')}</a><a href="#/portal/approvals" ${active === 'approvals' ? 'aria-current="page"' : ''}>${t('Approvals', 'الموافقات')}${pdItems().some((i) => i.state === 'pending') ? `<span class="op-pdot" aria-label="${t('pending', 'معلقة')}"></span>` : ''}</a></nav>
    <div class="row">${ui.iconBtn('globe', P.t('العربية', 'English'), 'data-p-lang')}${ui.iconBtn(P.state.theme === 'dark' ? 'sun' : 'moon', t('Toggle theme', 'تبديل المظهر'), 'data-p-theme')}<span class="op-pme">${ui.avatar(cl.id)}<span><b>${esc(T(cl.name))}</b><br><span class="muted" style="font-size:11px">${t('Client', 'عميل')}</span></span></span></div></header>
  <main class="op-pmain" id="op-pmain" tabindex="-1"><div class="op-preview"><span>${ic('eye', 14)} ${t('Previewing the client view as', 'معاينة منظور العميل بصفة')} <b>${esc(T(cl.name))}</b> · ${t('no internal navigation is shown', 'لا تظهر القوائم الداخلية')}</span><span class="row">${stateHead('op-p-body')}<a class="btn btn-sm" href="#/projects/p1/overview">${t('Exit preview', 'إنهاء المعاينة')}</a></span></div>${inner}</main></div>`;
}
function pdWire(root) {
  const set = (k, v) => { P.state[k] = v; localStorage.setItem('plan-ref:' + k, v); P.render(); };
  const rerender = () => P.render();
  P.on(root, 'click', '[data-p-lang]', () => set('lang', P.state.lang === 'ar' ? 'en' : 'ar'));
  P.on(root, 'click', '[data-p-theme]', () => set('theme', P.state.theme === 'dark' ? 'light' : 'dark'));
  P.on(root, 'click', '[data-p-approve]', (e, b) => pdDecide(pdItems().find((i) => i.id === b.dataset.pApprove), rerender, 'approve'));
  P.on(root, 'click', '[data-p-changes]', (e, b) => pdDecide(pdItems().find((i) => i.id === b.dataset.pChanges), rerender, 'changes'));
  P.on(root, 'click', '[data-p-dl]', (e, b) => { const f = FDget(b.dataset.pDl); downloadFlow(f.name, { scan: f.scan, allowed: true, ver: f.vers[0].v }); });
  P.on(root, 'click', '[data-p-ver]', (e, b) => { const box = P.$('#' + b.dataset.pVer, root); box.hidden = !box.hidden; b.setAttribute('aria-expanded', !box.hidden); });
}
const FDget = (id) => fInit().find((d) => d.id === id);
function decisionCard(it) {
  const proj = D.project(it.project);
  const log = PD.log.filter((l) => l.id === it.id);
  return `<article class="card op-decision" data-state="${it.state}"><div class="row between wrap" style="align-items:flex-start"><div style="min-width:0"><div class="eyebrow">${it.kind === 'change' ? t('Change request', 'طلب تغيير') : t('Content approval', 'اعتماد محتوى')} · <span class="mono">r${it.rev}</span></div><h3 class="h3" style="margin-top:4px">${esc(T(it.title))}</h3></div>${pdStatus(it.state)}</div>
    <p style="margin:10px 0">${esc(T(it.detail))}</p>
    <dl class="op-impact">${it.impact().map((r) => `<div><dt>${T([r[0], r[1]])}</dt><dd>${esc(r[2])}</dd></div>`).join('')}</dl>
    <div class="muted" style="font-size:12px;margin:8px 0">${t('Requested by', 'طلبه')} ${esc(person(it.by))} · ${P.fmt.dateLong(it.asked)} · ${esc(T(proj.name))}</div>
    ${it.state === 'pending' ? `<div class="row wrap"><button class="btn btn-dark" data-p-approve="${it.id}">${ic('check', 16)}${t('Approve', 'موافقة')}</button><button class="btn" data-p-changes="${it.id}">${t('Request changes', 'طلب تعديلات')}</button></div>`
    : `<div class="banner ${it.state === 'approved' ? 'success' : 'warn'}">${ic(it.state === 'approved' ? 'check' : 'message', 16)}<div><b>${it.state === 'approved' ? t('You approved revision', 'وافقت على المراجعة') : t('You requested changes on revision', 'طلبت تعديلات على المراجعة')} r${it.rev}</b> · ${fmtDT(it.decidedAt)}${it.reason ? `<div style="margin-top:4px">“${esc(it.reason)}”</div>` : ''}<div style="font-size:12px;opacity:.8;margin-top:4px">${t('Recorded against the shared revision. Visible to the project team.', 'مسجّل على المراجعة المشتركة. مرئي لفريق المشروع.')}</div></div></div>`}
  </article>`;
}

P.page('/portal/projects/:id', {
  title: ['Client portal — Project', 'بوابة العملاء — المشروع'], bare: true,
  render(p) {
    const proj = D.project(p.id); const sh = D.portalShares[p.id];
    if (!proj || !sh) return pdShell(`<div id="op-p-body">${ui.noAccess(t('This project is not shared with you. Contact your project manager.', 'هذا المشروع غير مشترك معك. تواصل مع مدير مشروعك.'))}</div>`, 'project');
    pdItems();
    const ms = D.milestones.filter((m) => sh.milestones.includes(m.id));
    const done = ms.filter((m) => m.status === 'Completed').length;
    const files = sh.files.map(FDget).filter(Boolean);
    const decisions = pdItems().filter((i) => i.project === p.id);
    const hidden = (icon, title, text) => `<div class="op-hidden"><span class="op-hidden-ico">${ic('lock', 18)}</span><div><b>${title}</b><div class="muted" style="font-size:13px">${text}</div></div></div>`;
    const pending = decisions.filter((d) => d.state === 'pending').length;
    return pdShell(`<div id="op-p-body">
      <section class="card op-phero"><div class="row between wrap" style="align-items:flex-start"><div><div class="eyebrow">${esc(T(proj.client))}</div><h1 class="op-ph1">${esc(T(proj.name))}</h1><p class="muted" style="margin:4px 0 0;max-width:56ch">${esc(T(proj.objective))}</p></div><div class="op-pkpis"><div><span class="muted">${t('Target launch', 'الإطلاق المستهدف')}</span><b>${P.fmt.dateLong(proj.target)}</b></div><div><span class="muted">${t('Milestones', 'المعالم')}</span><b class="num">${done}/${ms.length}</b></div><div><span class="muted">${t('Waiting for you', 'بانتظارك')}</span><b class="num">${pending}</b></div></div></div>
        ${ui.progress(ms.length ? done / ms.length : 0, true)}</section>
      ${pending ? `<div class="banner warn mt">${ic('bell', 16)}<div>${t(`${pending} decision(s) need your input below.`, `${pending} قرار يحتاج مدخلاتك أدناه.`)}</div></div>` : ''}
      <div class="grid g-main mt"><div class="col" style="gap:16px">
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Decisions', 'القرارات')}</h2><div class="sub">${t('Your answer is recorded against the exact revision you see.', 'إجابتك تُسجَّل على المراجعة التي تراها تحديداً.')}</div></div></div><div class="col" style="gap:12px">${decisions.map(decisionCard).join('') || ui.empty(t('No decisions needed', 'لا قرارات مطلوبة'), '', '', 'check')}</div></section>
        <section class="card"><div class="card-head"><div><h2 class="h3">${t('Shared deliverables', 'المخرجات المشتركة')}</h2><div class="sub">${t('Download links are generated on demand and expire quickly.', 'روابط التنزيل تُنشأ عند الطلب وتنتهي سريعاً.')}</div></div></div>
          <ul class="list">${files.map((f) => `<li class="list-item" style="flex-wrap:wrap"><span class="op-kico">${ic(fIcon(f.name), 18)}</span><div style="flex:1;min-width:160px"><b style="word-break:break-all">${esc(f.name)}</b><div class="muted" style="font-size:12px">${t('Latest shared revision', 'آخر مراجعة مشتركة')} <span class="mono">v${f.vers[0].v}</span> · ${bytes(f.size)} · ${P.fmt.date(f.at)}</div></div><button class="btn btn-sm btn-ghost" data-p-ver="op-pv-${f.id}" aria-expanded="false">${ic('history', 14)}${t('Versions', 'النسخ')} (${f.vers.length})</button><button class="btn btn-sm btn-dark" data-p-dl="${f.id}">${ic('download', 14)}${t('Download', 'تنزيل')}</button>
            <div id="op-pv-${f.id}" hidden style="flex-basis:100%"><ul class="op-vlist">${f.vers.map((v) => `<li><span class="tag mono">v${v.v}</span><span>${esc(T(v.note))}</span><span class="muted">${P.fmt.date(v.at)}</span></li>`).join('')}</ul></div></li>`).join('')}</ul></section></div>
      <div class="col" style="gap:16px"><section class="card"><div class="card-head"><h2 class="h3">${t('Milestones', 'المعالم')}</h2></div><ol class="op-tl">${ms.map((m) => `<li data-s="${m.status}"><span class="op-tl-dot">${m.status === 'Completed' ? ic('check', 11) : ''}</span><div><b>${esc(T(m.name))}</b><div class="muted" style="font-size:12.5px">${m.done ? t('Done', 'اكتمل') + ' ' + P.fmt.dateLong(m.done) : t('Due', 'الاستحقاق') + ' ' + P.fmt.dateLong(m.due)}</div></div>${ui.status(m.status)}</li>`).join('')}</ol></section>
        <section class="card inset"><h2 class="h3" style="margin-bottom:10px">${t('Not shared with you', 'غير مشترك معك')}</h2><div class="col" style="gap:10px">
          ${sh.budgetVisible ? `<div class="op-hidden"><span class="op-hidden-ico">${ic('dollar', 18)}</span><div><b>${t('Budget', 'الميزانية')}</b><div class="num">${P.fmt.money(proj.spent, proj.currency)} / ${P.fmt.money(proj.budget, proj.currency)}</div></div></div>` : hidden('dollar', t('Budget', 'الميزانية'), t('Hidden by your project manager.', 'أخفاها مدير مشروعك.'))}
          ${sh.internalNotes ? '' : hidden('message', t('Internal notes', 'الملاحظات الداخلية'), t('Hidden by your project manager.', 'أخفاها مدير مشروعك.'))}</div>
          <p class="muted" style="font-size:12px;margin:12px 0 0">${t('Ask your project manager if you need access to more of this project.', 'اسأل مدير مشروعك إن احتجت وصولاً لمزيد من هذا المشروع.')}</p></section></div></div></div>`, 'project');
  },
  mount(root) { pdWire(P.$('#op-portal', root)); },
});

P.page('/portal/approvals', {
  title: ['Client portal — Approvals', 'بوابة العملاء — الموافقات'], bare: true,
  render() {
    const items = pdItems(); const pend = items.filter((i) => i.state === 'pending'), done = items.filter((i) => i.state !== 'pending');
    return pdShell(`<div class="page-head"><div><h1>${t('Your approvals', 'موافقاتك')}</h1><p>${t('Decisions the team needs from you.', 'القرارات التي يحتاجها الفريق منك.')}</p></div></div>
      <div id="op-p-body"><section><h2 class="h3" style="margin-bottom:10px">${t('Waiting for you', 'بانتظارك')} <span class="badge b-amber">${pend.length}</span></h2>${pend.length ? `<div class="grid g2">${pend.map((i) => decisionCard(i) + '').join('')}</div>` : ui.empty(t('You are all caught up', 'لا شيء معلق'), t('New requests will appear here and by email.', 'ستظهر الطلبات الجديدة هنا وبالبريد.'), '', 'check')}</section>
      ${done.length ? `<section class="mt-lg"><h2 class="h3" style="margin:24px 0 10px">${t('Decided', 'تم البت فيها')}</h2><div class="grid g2">${done.map(decisionCard).join('')}</div></section>` : ''}
      <p class="mt"><a class="btn" href="#/portal/projects/p1">${t('Open project', 'فتح المشروع')}${ic('chevRight', 14, 'class="flip"')}</a></p></div>`, 'approvals');
  },
  mount(root) { pdWire(P.$('#op-portal', root)); },
});
