/* =========================================================
   50-studio — Social Media Studio (dashboard, brands, accounts, calendar,
   ideas, post editor, media, campaigns, queue, analytics, inbox)
   Prefix: st-   (see 50-studio.css)
   ========================================================= */
const P = window.PLAN, D = P.data;
const t = P.t, esc = P.esc, ic = P.icon;
const $ = P.$, $$ = P.$$;
const L = (x) => (Array.isArray(x) ? P.tt(x) : x == null ? '' : x);

/* module state (also exposed as PLAN.studio for debugging) */
const X = (P.studio = { brand: 'all', cl: null, ext: {}, ideas: [], mediaV: {}, thread: {}, openTile: 'In Review', seeded: false, undo: null, edTab: 'common', edPost: null, prevCh: null, prevVer: null, diff: null, jobSeq: 0, postSeq: 0, lookup: {}, openJobs: {}, inboxSel: null });

/* ---------- extra icons (24px grid, stroke) ---------- */
Object.assign(P.icons, {
  stHeart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  stBookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  stRepeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  stThumb: '<path d="M7 10v11H3V10z"/><path d="M7 10l4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.4 8a2 2 0 0 1-2 1.7H7"/>',
  stPlug: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
  stCheckC: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  stXC: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
  stKey: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 9.2-9.2M16 7l3 3"/>',
  stFlask: '<path d="M9 3h6M10 3v6L4.5 19a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3"/><path d="M7.5 15h9"/>',
  stBan: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  stHash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  stMove: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  stPin: '<path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  stReply: '<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
});

/* ---------- permissions (reference-only role preview) ---------- */
const STUDIO_ROLES = ['owner', 'executive', 'manager', 'lead', 'marketing', 'publisher'];
const RP = {
  owner: ['view', 'content', 'qa', 'approve', 'publish', 'brand', 'campaign', 'inbox'],
  marketing: ['view', 'content', 'qa', 'approve', 'publish', 'brand', 'campaign', 'inbox'],
  manager: ['view', 'content', 'qa', 'approve', 'publish', 'campaign', 'inbox'],
  lead: ['view', 'content', 'qa'],
  publisher: ['view', 'content', 'publish', 'inbox'],
  executive: ['view'],
};
const can = (p) => (RP[P.state.role] || []).includes(p);
const NEED = {
  brand: ['Requires Marketing Manager or Owner (brand.manage)', 'يتطلب مدير التسويق أو المالك (brand.manage)'],
  content: ['Requires permission to create content (content.create)', 'يتطلب صلاحية إنشاء المحتوى (content.create)'],
  qa: ['Requires QA / reviewer permission', 'يتطلب صلاحية المراجعة / الجودة'],
  approve: ['Requires content.approve (Marketing Manager, Manager or Owner)', 'يتطلب content.approve (مدير التسويق أو المدير أو المالك)'],
  publish: ['Requires social.publish (Publisher, Marketing Manager or Owner)', 'يتطلب social.publish (الناشر أو مدير التسويق أو المالك)'],
  campaign: ['Requires campaign.manage', 'يتطلب campaign.manage'],
  inbox: ['Requires inbox access (Publisher, Marketing or Owner)', 'يتطلب صلاحية صندوق الوارد'],
};
/* returns attribute string that renders a button as gated (still focusable, explains why on click) */
const gate = (perm) => (can(perm) ? '' : `data-gate="${perm}" aria-disabled="true" title="${esc(L(NEED[perm]))}"`);
function gateGuard(el) {
  el.addEventListener('click', (e) => {
    const g = e.target.closest('[data-gate][aria-disabled="true"]');
    if (!g) return;
    e.stopPropagation(); e.preventDefault();
    P.toast(L(NEED[g.dataset.gate]) + ' — ' + t('switch the preview role to try it', 'بدّل دور المعاينة لتجربتها'), { tone: 'amber', icon: 'lock' });
  }, true);
}

/* ---------- time helpers (IANA tz aware, no libs) ---------- */
const loc = () => (P.state.lang === 'ar' ? 'ar-EG' : 'en-US');
const TZ_AR = { 'Africa/Cairo': 'القاهرة', 'Asia/Riyadh': 'الرياض', 'Asia/Dubai': 'دبي', 'Europe/London': 'لندن', 'Europe/Paris': 'باريس', 'America/New_York': 'نيويورك', 'America/Los_Angeles': 'لوس أنجلوس', 'Asia/Kolkata': 'كولكاتا', 'Asia/Tokyo': 'طوكيو', UTC: 'التوقيت العالمي' };
const TZS = ['Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Tokyo', 'UTC'];
const tzCity = (tz) => (P.state.lang === 'ar' && TZ_AR[tz]) || String(tz).split('/').pop().replace(/_/g, ' ');
/* offset in minutes of tz at instant ms */
function tzOff(ms, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const g = (k) => +p.find((x) => x.type === k).value;
  return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) - Math.floor(ms / 1000) * 1000) / 60000;
}
/* wall-clock parts of instant in tz */
function wall(iso, tz) {
  const ms = +new Date(iso); const o = tzOff(ms, tz); const d = new Date(ms + o * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), dow: d.getUTCDay(), key: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, hm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}
/* local wall time -> UTC candidates. status: ok | ambiguous (2 candidates) | gap (shifted forward) */
function localToUtc(y, m, d, hh, mm, tz) {
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  const offs = [...new Set([tzOff(naive - 864e5, tz), tzOff(naive + 864e5, tz)])];
  const ok = [...new Set(offs.map((o) => naive - o * 6e4).filter((u) => tzOff(u, tz) === (naive - u) / 6e4))].sort((a, b) => a - b);
  if (ok.length === 1) return { status: 'ok', candidates: [new Date(ok[0]).toISOString()] };
  if (ok.length > 1) return { status: 'ambiguous', candidates: ok.map((u) => new Date(u).toISOString()) };
  return { status: 'gap', candidates: [new Date(naive - tzOff(naive - 864e5, tz) * 6e4).toISOString()] };
}
const fdate = (iso, tz, o = { month: 'short', day: 'numeric' }) => new Intl.DateTimeFormat(loc(), { ...o, timeZone: tz }).format(new Date(iso));
const ftime = (iso, tz) => new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso));
const gmt = (iso, tz) => { const o = tzOff(+new Date(iso), tz); const s = o < 0 ? '-' : '+'; const a = Math.abs(o); const h = Math.floor(a / 60), m = a % 60; return 'UTC' + s + h + (m ? ':' + String(m).padStart(2, '0') : ''); };
const tzTag = (iso, tz) => `${tzCity(tz)} · ${gmt(iso, tz)}`;
const fwhen = (iso, tz) => `${fdate(iso, tz)} · ${ftime(iso, tz)}`;
const fwhenLong = (iso, tz) => `${fdate(iso, tz, { weekday: 'short', month: 'short', day: 'numeric' })} · ${ftime(iso, tz)}`;
const utcStr = (iso) => new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const NOW = () => P.now();
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (key, n) => new Date(Date.parse(key + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const fkey = (key, o = { month: 'short', day: 'numeric' }) => new Intl.DateTimeFormat(loc(), { ...o, timeZone: 'UTC' }).format(new Date(key + 'T00:00:00Z'));
const fdur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const fsize = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB');

/* ---------- entity helpers ---------- */
const sc = (s) => (D.statusMeta[s] || { c: 'gray' }).c;
const brand = (id) => D.brands.find((b) => b.id === id) || { id, name: ['—', '—'], color: '#57534E', tz: 'UTC', members: [], clientApproval: false };
const bName = (id) => L(brand(id).name);
const bDot = (id) => `<span class="st-dot" style="--bc:${esc(brand(id).color)}" aria-hidden="true"></span>`;
const acct = (id) => D.socialAccounts.find((a) => a.id === id);
const post = (id) => D.posts.find((p) => p.id === id);
const pTitle = (p) => L(p.title) || t('Untitled post', 'منشور بلا عنوان');
const med = (id) => D.media.find((m) => m.id === id);
const camp = (id) => D.campaigns.find((c) => c.id === id);
const uname = (id) => { const u = D.user(id); return u ? L(u.name) : '—'; };
const prov = (id) => D.providers.find((p) => p.id === id) || { id, name: id, color: '#57534E' };
const PLET = { facebook: 'f', instagram: 'Ig', linkedin: 'in', tiktok: 'Tk', x: 'X', youtube: 'Yt', threads: '@', pinterest: 'P', gbp: 'G' };
const pm = (id, size = '') => { const p = prov(id); const dark = p.color.toLowerCase() === '#111111'; return `<span class="st-pm ${size}" ${dark ? 'data-dark="true"' : `style="--pc:${esc(p.color)}"`} role="img" aria-label="${esc(p.name)}" title="${esc(p.name)}">${PLET[id] || esc(p.name[0])}</span>`; };
const pmRow = (ids, size = 'sm') => `<span class="st-pms">${[...new Set(ids)].map((i) => pm(i, size)).join('')}</span>`;
const accLabel = (a) => `${esc(a.handle)}`;
const LIMITS = { x: 280, instagram: 2200, facebook: 63206, linkedin: 3000, tiktok: 2200, youtube: 5000, threads: 500, pinterest: 500, gbp: 1500 };
const NEEDS_MEDIA = ['instagram', 'tiktok', 'youtube', 'pinterest'];
const ACC_TYPES = { instagram: [['Business', 'أعمال'], ['Creator', 'صانع محتوى']], facebook: [['Page', 'صفحة']], linkedin: [['Organization', 'مؤسسة'], ['Personal profile', 'ملف شخصي']], x: [['Profile', 'حساب']], tiktok: [['Business', 'أعمال'], ['Creator', 'صانع محتوى']], youtube: [['Channel', 'قناة']], threads: [['Profile', 'حساب']], pinterest: [['Business', 'أعمال']], gbp: [['Location', 'موقع']] };
const TYPE_AR = { Business: 'أعمال', Page: 'صفحة', Profile: 'حساب', Organization: 'مؤسسة', Creator: 'صانع محتوى', Channel: 'قناة', Location: 'موقع', 'Personal profile': 'ملف شخصي' };
const typeL = (ty) => t(ty, TYPE_AR[ty] || ty);
const CAP_LABEL = { connect: ['Connect', 'الربط'], publish: ['Publish', 'النشر'], media: ['Media upload', 'رفع الوسائط'], analytics: ['Analytics', 'التحليلات'], messages: ['Messages', 'الرسائل'], comments: ['Comments', 'التعليقات'] };
const CAP_STATE = {
  verified: { icon: 'stCheckC', tone: 'green', label: ['Verified', 'تم التحقق'], desc: ['Exercised against the live provider with real credentials and signed off.', 'تم اختباره على المزود الحقيقي ببيانات حقيقية واعتماده.'] },
  implemented: { icon: 'stFlask', tone: 'amber', label: ['Implemented — test mode', 'منفّذ — وضع الاختبار'], desc: ['Code-complete and exercised against the provider test double only. Nothing reaches a real network.', 'مكتمل برمجياً ومُختبر على محاكي المزود فقط. لا يصل أي شيء لشبكة حقيقية.'] },
  unavailable: { icon: 'stBan', tone: 'gray', label: ['Unavailable', 'غير متاح'], desc: ['The provider does not offer this API (or it is gated). The UI shows it as unavailable in context.', 'المزود لا يوفر هذه الواجهة (أو مقيّدة). تظهر في الواجهة كغير متاحة.'] },
};
const UNAV = { x: ['Reading replies/DMs needs a paid API tier.', 'قراءة الردود والرسائل تتطلب باقة API مدفوعة.'], tiktok: ['No public inbox API for business accounts.', 'لا توجد واجهة صندوق وارد عامة للحسابات التجارية.'], pinterest: ['No public comment/message API.', 'لا توجد واجهة عامة للتعليقات والرسائل.'], threads: ['Reply management API is not generally available.', 'واجهة إدارة الردود غير متاحة عموماً.'] };
const ACC_ST = { connected: ['green', 'Connected', 'متصل'], reauth: ['amber', 'Needs re-auth', 'يحتاج إعادة ربط'], test: ['violet', 'Test mode', 'وضع الاختبار'], disconnected: ['gray', 'Disconnected', 'غير متصل'] };
const accBadge = (s) => { const m = ACC_ST[s] || ACC_ST.disconnected; return P.ui.badge(t(m[1], m[2]), m[0], true); };
const PUB_SCOPES = ['publish', 'pages_manage_posts', 'tweet.write', 'w_organization_social', 'video.publish', 'w_member_social'];
const hasPublishScope = (a) => a.status === 'test' || (a.scopes || []).some((s) => PUB_SCOPES.includes(s));
/* why an account can not be chosen as a publish target (null = ok) */
function whyNotPublishable(a) {
  if (a.status === 'reauth') return t(`Token expired ${a.expires ? fkey(a.expires, { month: 'short', day: 'numeric' }) : ''} — reconnect first`, `انتهى الرمز ${a.expires ? fkey(a.expires, { month: 'short', day: 'numeric' }) : ''} — أعد الربط أولاً`);
  if (a.status === 'disconnected') return t('Disconnected — new posts are prevented', 'غير متصل — النشر الجديد ممنوع');
  if (!hasPublishScope(a)) return t('No publish permission granted by the provider', 'لم يمنح المزود صلاحية النشر');
  return null;
}
const brandAccounts = (bid) => D.socialAccounts.filter((a) => a.brand === bid);
const accProviderOf = (accId) => (acct(accId) || {}).provider;
const jobsOf = (pid) => D.jobs.filter((j) => j.post === pid);
const JOB_OPEN = ['Scheduled', 'Retrying', 'Publishing', 'Queued'];
const JOB_LOCKED = ['Publishing'];

/* ---------- html helpers ---------- */
const csv = (s) => (s ? String(s).split(',').filter(Boolean) : []);
const attr = (o) => esc(JSON.stringify(o));
const xsel = (name, options, value, extra = '') => `<div class="x-select" data-name="${name}" data-options='${attr(options)}' data-value="${esc(value ?? '')}" ${extra}></div>`;
const B = (label, { v = '', icon, size = 'sm', attrs = '' } = {}) => P.ui.btn(label, { variant: v, icon, size, attrs });
const ibtn = (icon, label, attrs = '') => `<button class="btn btn-ghost btn-icon btn-sm" aria-label="${esc(label)}" title="${esc(label)}" ${attrs}>${ic(icon, 15)}</button>`;
const rel = (iso) => P.fmt.rel(iso);
const stBadge = (s) => P.ui.status(s);
const pageErr = (id, title, text) => P.ui.empty(title, text, `<a class="btn btn-dark" href="#/studio/dashboard">${t('Back to dashboard', 'العودة للوحة')}</a>`, 'search');

const HUES = ['--blue', '--violet', '--teal', '--amber', '--green', '--red'];
const hash = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
/* media placeholder thumbnail (no real images in the reference) */
function thumb(m, { ratio = '', cls = '', ver = '', fit = true } = {}) {
  if (!m) return `<div class="st-ph ${cls}" style="--h:var(--faint);--h2:var(--surface-3)">${ic('image', 22)}</div>`;
  const h1 = HUES[hash(m.id) % 6], h2 = HUES[(hash(m.id) >> 3) % 6];
  const r = ratio || (fit ? `${m.w}/${m.h}` : '1/1');
  return `<div class="st-ph ${cls}" style="--h:var(${h1});--h2:var(${h2});aspect-ratio:${r}" role="img" aria-label="${esc(m.name)}">${ic(m.kind === 'video' ? 'play' : 'image', 24)}${m.kind === 'video' && m.duration ? `<span class="st-dur">${fdur(m.duration)}</span>` : ''}${ver ? `<span class="st-ver">${ver}</span>` : ''}</div>`;
}
const htmlToText = (html) => { const doc = new DOMParser().parseFromString(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n'), 'text/html'); return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, ''); };
const textToHtml = (s) => String(s || '').split('\n').map((l) => `<p>${esc(l)}</p>`).join('');
const clen = (s) => Array.from(String(s || '')).length;

/* word-level diff */
function wdiff(a, b) {
  const A = String(a || '').split(/(\s+)/).filter((x) => x !== ''), Bw = String(b || '').split(/(\s+)/).filter((x) => x !== '');
  const n = A.length, m = Bw.length; const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === Bw[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) { if (A[i] === Bw[j]) { out.push(['eq', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(['del', A[i]]); i++; } else { out.push(['ins', Bw[j]]); j++; } }
  while (i < n) out.push(['del', A[i++]]); while (j < m) out.push(['ins', Bw[j++]]);
  return out;
}
function diffHtml(a, b) {
  const seq = wdiff(a, b); const out = []; let i = 0;
  const isWs = (x) => x[0] === 'eq' && !x[1].trim();
  while (i < seq.length) {
    if (seq[i][0] === 'eq' && !(isWs(seq[i]) && false)) { out.push(esc(seq[i][1])); i++; continue; }
    let j = i; const run = [];
    while (j < seq.length && (seq[j][0] !== 'eq' || (isWs(seq[j]) && j + 1 < seq.length && seq[j + 1][0] !== 'eq'))) { run.push(seq[j]); j++; }
    const dl = run.filter((x) => x[0] === 'del').map((x) => x[1]).join(''), ins = run.filter((x) => x[0] === 'ins').map((x) => x[1]).join('');
    if (dl.trim()) out.push(`<del class="st-del">${esc(dl)}</del>`);
    if (ins.trim()) out.push(`<ins class="st-ins">${esc(ins)}</ins>`);
    i = j > i ? j : i + 1;
  }
  return out.join('');
}

/* ---------- navigation / query ---------- */
const curBrand = (q) => (q && q.brand) || X.brand || 'all';
const brandSeg = (cur) => P.ui.seg([['all', t('All brands', 'كل العلامات')], ...D.brands.map((b) => [b.id, `${bDot(b.id)}${esc(L(b.name))}`])], cur, 'brand');
const keep = (fn) => { const m = $('#main'); const y = m ? m.scrollTop : 0; const fk = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fk; fn && fn(); P.render(); const m2 = $('#main'); if (m2) m2.scrollTop = y; if (fk) { const el = $(`[data-fk="${fk}"]`); el && el.focus(); } };
const rerender = () => keep();
const setQ = (o) => { P.setQuery(o); rerender(); };
/* shared wiring for every page: gating + brand segment */
function wireCommon(root) {
  gateGuard(root);
  root.addEventListener('change', (e) => {
    const s = e.target.closest && e.target.closest('[data-seg="brand"]');
    if (s && typeof e.detail === 'string') { X.brand = e.detail; P.setQuery({ brand: e.detail === 'all' ? '' : e.detail }); rerender(); }
  });
}
function studioSubnav() {
  const path = location.hash.slice(1).split('?')[0];
  const m = path.match(/^\/studio\/posts\/([^/]+)/);
  const first = '/studio/posts/' + (m ? m[1] : D.posts[0] ? D.posts[0].id : 'c1');
  return [['/studio/dashboard', ['Dashboard', 'لوحة التحكم']], ['/studio/calendar', ['Calendar', 'التقويم']], ['/studio/ideas', ['Ideas', 'الأفكار']], [first, ['Posts', 'المنشورات']], ['/studio/media', ['Media', 'الوسائط']], ['/studio/campaigns', ['Campaigns', 'الحملات']], ['/studio/queue', ['Queue', 'الطابور']], ['/studio/analytics', ['Analytics', 'التحليلات']], ['/studio/inbox', ['Inbox', 'الوارد']], ['/studio/brands', ['Brands', 'العلامات']], ['/studio/accounts', ['Accounts', 'الحسابات']]];
}
P.subnavs.studio = [['/studio/dashboard', ['Dashboard', 'لوحة التحكم']], ['/studio/calendar', ['Calendar', 'التقويم']], ['/studio/ideas', ['Ideas', 'الأفكار']], ['/studio/posts/c1', ['Posts', 'المنشورات']], ['/studio/media', ['Media', 'الوسائط']], ['/studio/campaigns', ['Campaigns', 'الحملات']], ['/studio/queue', ['Queue', 'الطابور']], ['/studio/analytics', ['Analytics', 'التحليلات']], ['/studio/inbox', ['Inbox', 'الوارد']], ['/studio/brands', ['Brands', 'العلامات']], ['/studio/accounts', ['Accounts', 'الحسابات']]];
P.navItem({ id: 'studio', icon: 'megaphone', label: ['Studio', 'الاستوديو'], href: '/studio/dashboard', group: 'studio', order: 50, roles: STUDIO_ROLES });

/* undo toast (one global listener) */
document.addEventListener('click', (e) => { const b = e.target.closest('[data-st-undo]'); if (b && X.undo) { const f = X.undo; X.undo = null; const tt = b.closest('.toast'); tt && tt.remove(); f(); } });
const undoToast = (msg, fn) => { X.undo = fn; P.toast(msg, { action: `<button class="btn btn-sm btn-ghost" style="color:inherit" data-st-undo>${t('Undo', 'تراجع')}</button>` }); };

/* collect values of x-* controls inside a modal */
function collector(el, init = {}) {
  const vals = { ...init };
  el.addEventListener('change', (e) => { const c = e.target.closest && e.target.closest('[data-name]'); if (c && e instanceof CustomEvent) vals[c.dataset.name] = e.detail; });
  return vals;
}
/* read x-datetime-tz output defensively: returns { iso, tz, wall } */
function readDT(c, d) {
  let v = d; let tz = c.dataset.tz || 'UTC';
  if (v && typeof v === 'object') { tz = v.tz || v.timeZone || v.timezone || tz; v = v.utc || v.iso || v.instant || v.value || v.at || v.local || v.datetime; }
  if (typeof v !== 'string' || !v) v = c.dataset.value || c.dataset.utc || '';
  if (!v) return { iso: null, tz };
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(v)) return { iso: new Date(v).toISOString(), tz };
  const m = v.match(/^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/);
  if (!m) return { iso: null, tz };
  const r = localToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], tz);
  return { iso: r.candidates[0], tz, wall: r };
}
function dstInfo(iso, tz) {
  const w = wall(iso, tz); const r = localToUtc(w.y, w.m, w.d, w.hh, w.mm, tz);
  return { w, r };
}

/* ---------- ids ---------- */
const maxNum = (arr, pre) => arr.reduce((a, x) => Math.max(a, parseInt(String(x.id).replace(pre, ''), 10) || 0), 0);
const newJobId = () => 'j' + (maxNum(D.jobs, 'j') + 1);
const newPostId = () => 'c' + (maxNum(D.posts, 'c') + 1);
const newMediaId = () => 'm' + (maxNum(D.media, 'm') + 1);
const nowIso = () => NOW().toISOString();

/* ---------- seed + extension data ---------- */
const BRIEFS = {
  c1: ['Teaser for the Dec 15 New Year sale. Warm and mysterious. No discount numbers yet.', 'تشويقة لتخفيضات 15 ديسمبر. دافئة وغامضة. بدون أرقام الخصم بعد.'],
  c2: ['Short reel with three barista tips. Hand-held, natural light.', 'ريلز قصير بثلاث نصائح من الباريستا. تصوير يدوي بإضاءة طبيعية.'],
  c3: ['Announce holiday opening hours on X and Facebook.', 'إعلان مواعيد العطلات على X وفيسبوك.'],
  c4: ['Winter lookbook cover for LinkedIn.', 'غلاف كتالوج الشتاء على لينكدإن.'],
  c5: ['Interview-style story about Amira and her morning ritual.', 'قصة بأسلوب مقابلة عن أميرة وروتينها الصباحي.'],
  c6: ['30-second showroom walkthrough, vertical.', 'جولة 30 ثانية في صالة العرض، عمودي.'],
  c7: ['Story countdown: 5 days to go.', 'قصة عد تنازلي: باقي 5 أيام.'],
  c8: ['Carousel with latte-art steps.', 'كاروسيل بخطوات فن اللاتيه.'],
  c9: ['Launch the loyalty card: your 10th coffee is free.', 'إطلاق بطاقة الولاء: القهوة العاشرة مجانية.'],
  c10: ['Reminder about the autumn menu ending.', 'تذكير بانتهاء قائمة الخريف.'],
  c11: ['Early teaser for the seasonal campaign.', 'تشويقة مبكرة للحملة الموسمية.'],
  c12: ['Friday brew special with a 2-for-1 offer.', 'عرض الجمعة: اشترِ واحداً واحصل على آخر مجاناً.'],
  c13: ['Open evening invitation for trade partners.', 'دعوة أمسية مفتوحة لشركاء التجارة.'],
  c14: ['Countdown #1 for the New Year sale.', 'العد التنازلي رقم 1 لتخفيضات العام الجديد.'],
  c15: ['Gift cards reminder before year end.', 'تذكير ببطاقات الهدايا قبل نهاية العام.'],
};
function seed() {
  if (X.seeded) return; X.seeded = true;
  const addTo = (arr, o) => { if (!arr.find((x) => x.id === o.id)) arr.push(o); };
  /* extra media */
  [{ id: 'm4', name: 'loyalty-card.png', kind: 'image', w: 1080, h: 1080, versions: 1, brand: 'b1' }, { id: 'm5', name: 'latte-carousel-1.jpg', kind: 'image', w: 1080, h: 1350, versions: 2, brand: 'b1' }, { id: 'm6', name: 'winter-teaser.mp4', kind: 'video', w: 1080, h: 1920, versions: 1, brand: 'b2', duration: 15 }, { id: 'm7', name: 'logo-lockup.png', kind: 'image', w: 1200, h: 630, versions: 4, brand: 'b2' }, { id: 'm8', name: 'friday-brew.mp4', kind: 'video', w: 1080, h: 1920, versions: 1, brand: 'b1', duration: 42 }, { id: 'm9', name: 'store-front.jpg', kind: 'image', w: 1600, h: 900, versions: 1, brand: 'b1' }].forEach((m) => addTo(D.media, m));
  D.media.forEach((m, i) => { m.size ??= [2400000, 18200000, 410000, 96000, 22600000, 18900000, 880000, 1900000, 640000][i % 9] || 800000; m.by ??= ['u7', 'u2', 'u7'][i % 3]; m.at ??= `2026-1${i < 3 ? '1-2' : '2-0'}${(i % 8) + 1}T10:00:00Z`; m.alt ??= ['', '']; });
  /* extra posts to cover every pipeline state */
  const mk = (o) => addTo(D.posts, o);
  mk({ id: 'c8', brand: 'b1', campaign: 'cp1', title: ['Weekend latte-art carousel', 'كاروسيل فن اللاتيه'], status: 'Failed', owner: 'u7', due: '2026-12-08', version: 2, channels: ['instagram', 'facebook'], caption: ['Latte art, step by step. Swipe →', 'فن اللاتيه خطوة بخطوة. اسحب ←'], media: ['m5'], publishAt: '2026-12-08T10:00:00Z' });
  mk({ id: 'c9', brand: 'b1', campaign: 'cp1', title: ['Loyalty card launch', 'إطلاق بطاقة الولاء'], status: 'Publishing', owner: 'u7', due: '2026-12-10', version: 3, channels: ['instagram', 'facebook'], caption: ['Your 10th coffee is on us. Meet the Nile Coffee loyalty card.', 'القهوة العاشرة علينا. تعرّف على بطاقة ولاء نايل كوفي.'], media: ['m4'], publishAt: '2026-12-10T09:00:00Z' });
  mk({ id: 'c10', brand: 'b1', campaign: null, title: ['Old menu reminder', 'تذكير بالقائمة القديمة'], status: 'Cancelled', owner: 'u7', due: '2026-12-02', version: 1, channels: ['facebook'], caption: ['Last day for the autumn menu.', 'آخر يوم لقائمة الخريف.'], media: [], publishAt: null });
  mk({ id: 'c11', brand: 'b2', campaign: 'cp2', title: ['Seasonal teaser (early)', 'تشويقة موسمية (مبكرة)'], status: 'Changes Requested', owner: 'u2', due: '2026-12-17', version: 2, channels: ['linkedin', 'tiktok'], caption: ['Something warm is coming.', 'شيء دافئ قادم.'], media: ['m6'], publishAt: null });
  mk({ id: 'c12', brand: 'b1', campaign: 'cp1', title: ['Friday brew special', 'عرض قهوة الجمعة'], status: 'Scheduled', owner: 'u7', due: '2026-12-10', version: 2, channels: ['instagram', 'facebook'], caption: ['Friday = 2-for-1 brews. Bring a friend ☕', 'الجمعة: اشترِ قهوة واحصل على الثانية مجاناً. خذ صديقاً ☕'], media: ['m8'], publishAt: '2026-12-11T07:00:00Z' });
  mk({ id: 'c13', brand: 'b2', campaign: 'cp2', title: ['Showroom open evening', 'أمسية مفتوحة في صالة العرض'], status: 'Scheduled', owner: 'u7', due: '2026-12-12', version: 1, channels: ['linkedin'], caption: ['Join us for an open evening at the Atlas Home showroom.', 'انضموا إلينا في أمسية مفتوحة بصالة عرض أطلس هوم.'], media: ['m3'], publishAt: '2026-12-16T10:00:00Z' });
  mk({ id: 'c14', brand: 'b1', campaign: 'cp1', title: ['New Year countdown #1', 'العد التنازلي لرأس السنة #1'], status: 'Scheduled', owner: 'u7', due: '2026-12-20', version: 2, channels: ['instagram', 'facebook'], caption: ['Ten days to the New Year sale.', 'عشرة أيام على تخفيضات العام الجديد.'], media: ['m1'], publishAt: '2026-12-22T17:00:00Z' });
  mk({ id: 'c15', brand: 'b2', campaign: null, title: ['Gift cards reminder', 'تذكير ببطاقات الهدايا'], status: 'Approved', owner: 'u7', due: '2026-12-19', version: 1, channels: ['linkedin'], caption: ['Gift cards are available until Dec 31.', 'بطاقات الهدايا متاحة حتى 31 ديسمبر.'], media: ['m7'], publishAt: null });
  /* jobs: repoint j5 to c9, add richer set */
  const J = (id) => D.jobs.find((j) => j.id === id);
  const j2 = J('j2'), j3 = J('j3'), j4 = J('j4'), j5 = J('j5');
  j2.attempts[0].diag = { http: 401, code: 'invalid_token', phase: 'auth', requestId: 'req_8a31c2' }; j2.idem = 'plan-j2-a1';
  j3.attempts[0].diag = { http: null, code: 'ETIMEDOUT', phase: 'after_send', requestId: 'req_2fd7e0', note: 'request body fully delivered; no response' }; j3.idem = 'plan-j3-a1';
  j4.attempts[0].diag = { http: 201, code: 'created', phase: 'publish', requestId: 'req_c01b7a' }; j4.idem = 'plan-j4-a1';
  j5.post = 'c9'; j5.attempts[0].diag = { http: 429, code: 'rate_limit', phase: 'publish', retryAfter: '240s', requestId: 'req_5d90aa' }; j5.nextAttempt = '2026-12-10T09:34:00Z'; j5.maxAttempts = 5; j5.idem = 'plan-j5-a1';
  j5.hint = ['Provider says: retry after 240 s (Retry-After header).', 'المزود يقول: أعد المحاولة بعد 240 ثانية (Retry-After).'];
  J('j1').idem = 'plan-j1-a0';
  const addJob = (o) => addTo(D.jobs, { attempts: [], idem: `plan-${o.id}-a0`, ...o });
  addJob({ id: 'j6', post: 'c9', account: 'sa2', status: 'Publishing', at: '2026-12-10T09:00:00Z', tz: 'Africa/Cairo', startedAt: '2026-12-10T09:29:20Z', attempts: [] });
  addJob({ id: 'j7', post: 'c8', account: 'sa1', status: 'Published', at: '2026-12-08T10:00:00Z', tz: 'Africa/Cairo', attempts: [{ at: '2026-12-08T10:00:02Z', result: 'ok', providerId: 'ig_17895432188', diag: { http: 200, code: 'ok', phase: 'publish', requestId: 'req_77a0c3' } }] });
  addJob({ id: 'j8', post: 'c8', account: 'sa2', status: 'Failed', at: '2026-12-08T10:00:00Z', tz: 'Africa/Cairo', attempts: [{ at: '2026-12-08T10:00:03Z', result: 'permission_denied', msg: ['Missing permission pages_manage_posts — reconnect and grant it', 'صلاحية pages_manage_posts مفقودة — أعد الربط وامنحها'], diag: { http: 403, code: 'permission_denied', phase: 'publish', requestId: 'req_10be44' } }] });
  addJob({ id: 'j9', post: 'c10', account: 'sa2', status: 'Cancelled', at: '2026-12-03T08:00:00Z', tz: 'Africa/Cairo', attempts: [] });
  addJob({ id: 'j11', post: 'c12', account: 'sa1', status: 'Scheduled', at: '2026-12-11T07:00:00Z', tz: 'Africa/Cairo' });
  addJob({ id: 'j12', post: 'c12', account: 'sa2', status: 'Scheduled', at: '2026-12-11T07:00:00Z', tz: 'Africa/Cairo' });
  addJob({ id: 'j13', post: 'c13', account: 'sa4', status: 'Scheduled', at: '2026-12-16T10:00:00Z', tz: 'Asia/Riyadh' });
  addJob({ id: 'j14', post: 'c14', account: 'sa1', status: 'Scheduled', at: '2026-12-22T17:00:00Z', tz: 'Africa/Cairo' });
  addJob({ id: 'j15', post: 'c14', account: 'sa2', status: 'Scheduled', at: '2026-12-22T17:00:00Z', tz: 'Africa/Cairo' });
  X.camp = { cp1: { spent: 18400 }, cp2: { spent: 61200 } };
  /* ideas */
  X.ideas = [
    { id: 'i1', title: ['Behind the scenes: roasting day', 'خلف الكواليس: يوم التحميص'], brand: 'b1', channels: ['instagram'], pillar: ['Story', 'قصة'], date: '2026-12-08', owner: 'u7' },
    { id: 'i2', title: ['5 ways to brew at home', '5 طرق لتحضير القهوة في المنزل'], brand: 'b1', channels: ['instagram', 'facebook'], pillar: ['Education', 'تعليمي'], date: '2026-12-15', owner: 'u7' },
    { id: 'i3', title: ['New Year resolutions with coffee', 'قرارات العام الجديد مع القهوة'], brand: 'b1', channels: ['instagram', 'x'], pillar: ['Seasonal', 'موسمي'], date: '2026-12-29', owner: 'u6' },
    { id: 'i4', title: ['Customer quote wall', 'جدار آراء العملاء'], brand: 'b1', channels: ['facebook'], pillar: ['Social proof', 'إثبات اجتماعي'], date: null, owner: 'u7' },
    { id: 'i5', title: ['Showroom lighting guide', 'دليل الإضاءة في صالة العرض'], brand: 'b2', channels: ['linkedin'], pillar: ['Education', 'تعليمي'], date: '2026-12-09', owner: 'u2' },
    { id: 'i6', title: ['Winter palette: warm neutrals', 'ألوان الشتاء: الحيادي الدافئ'], brand: 'b2', channels: ['linkedin', 'tiktok'], pillar: ['Product', 'منتج'], date: '2026-12-22', owner: 'u2' },
    { id: 'i7', title: ['Year in review carousel', 'كاروسيل ملخص العام'], brand: 'b2', channels: ['linkedin'], pillar: ['Brand', 'العلامة'], date: '2026-12-30', owner: 'u6' },
    { id: 'i8', title: ['Staff pick of the month', 'اختيار الموظفين للشهر'], brand: 'b1', channels: ['instagram'], pillar: ['Story', 'قصة'], date: '2026-12-02', owner: 'u7', status: 'converted', postId: 'c5' },
    { id: 'i9', title: ['Winter sales Q&A live', 'بث مباشر أسئلة عن تخفيضات الشتاء'], brand: 'b2', channels: ['tiktok'], pillar: ['Community', 'مجتمع'], date: null, owner: 'u7' },
    { id: 'i10', title: ['January menu preview', 'لمحة عن قائمة يناير'], brand: 'b1', channels: ['instagram', 'facebook'], pillar: ['Product', 'منتج'], date: '2027-01-05', owner: 'u7' },
    { id: 'i11', title: ['Dry January mocktails', 'مشروبات يناير الخالية من الكحول'], brand: 'b1', channels: ['instagram'], pillar: ['Seasonal', 'موسمي'], date: '2027-01-12', owner: 'u6' },
  ];
  /* media versions */
  D.media.forEach((m) => { X.mediaV[m.id] = Array.from({ length: m.versions }, (_, i) => ({ v: m.versions - i, at: `2026-12-0${Math.max(1, 9 - i * 2)}T1${i}:00:00Z`, by: ['u7', 'u2'][i % 2], note: i === m.versions - 1 ? ['Original upload', 'الرفع الأول'] : [['Colour-corrected', 'تصحيح الألوان'], ['Cropped for 4:5', 'اقتصاص 4:5'], ['New text overlay', 'نص جديد على الصورة']][i % 3], size: m.size - i * 120000 })); });
  /* inbox */
  const add = (o) => addTo(D.inbox, o);
  D.inbox.forEach((m) => { m.assignee ??= null; });
  add({ id: 'ib3', account: 'sa1', from: '@mahmoud.k', text: ['Love the new beans! Where can I buy a bag?', 'أحببت البن الجديد! أين أشتري كيساً؟'], at: '2026-12-10T06:15:00Z', kind: 'comment', status: 'open', assignee: 'u7' });
  add({ id: 'ib4', account: 'sa4', from: 'Faisal R.', text: ['Can we book the showroom for a corporate visit?', 'هل يمكن حجز صالة العرض لزيارة شركة؟'], at: '2026-12-09T13:05:00Z', kind: 'message', status: 'open', assignee: null });
  add({ id: 'ib5', account: 'sa2', from: 'Salma T.', text: ['Thank you for the quick delivery!', 'شكراً على سرعة التوصيل!'], at: '2026-12-08T18:30:00Z', kind: 'comment', status: 'done', assignee: 'u6' });
  X.thread = {
    ib1: [], ib2: [], ib3: [{ me: true, by: 'u7', text: ['Thank you! The beans are in all branches and online.', 'شكراً! البن متوفر في كل الفروع وعلى الإنترنت.'], at: '2026-12-10T07:00:00Z' }], ib4: [], ib5: [{ me: true, by: 'u6', text: ['Glad you enjoyed it, Salma!', 'يسعدنا ذلك يا سلمى!'], at: '2026-12-08T19:00:00Z' }],
  };
}

/* per-post extension data: brief, variants, targets, review, versions, events */
function defaultTargets(p) {
  const out = [];
  (p.channels || []).forEach((pr) => { const a = D.socialAccounts.find((x) => x.brand === p.brand && x.provider === pr); if (a) out.push(a.id); });
  return out;
}
const needClient = (p) => !!brand(p.brand).clientApproval;
const stagesOf = (p) => ['qa', 'marketing', ...(needClient(p) ? ['client'] : [])];
const STAGE = { qa: ['QA check', 'فحص الجودة'], marketing: ['Marketing approval', 'موافقة التسويق'], client: ['Client approval', 'موافقة العميل'] };
function ext(id) {
  seed();
  if (X.ext[id]) return X.ext[id];
  const p = post(id); if (!p) return null;
  const frozenN = ['Draft', 'In Production'].includes(p.status) ? p.version - 1 : p.version;
  const e = X.ext[id] = { brief: BRIEFS[id] || ['', ''], variants: {}, targets: defaultTargets(p), review: {}, versions: [], events: [], feedback: null, savedAt: null, mediaVer: {} };
  p.media.forEach((m) => { e.mediaVer[m] = (med(m) || {}).versions || 1; });
  if (id === 'c1') e.variants.instagram = { override: true, caption: ['Something big is brewing ☕ Dec 15. #NileCoffee #NewYearSale', 'شيء كبير يُحضَّر ☕ 15 ديسمبر. #نايل_كوفي'], media: null };
  if (id === 'c3') e.variants.x = { override: true, caption: ['Holiday hours are here. See you soon ☕ nilecoffee.com/hours', 'مواعيد العطلات هنا. نراكم قريباً ☕'], media: null };
  const stages = stagesOf(p);
  if (['Approved', 'Scheduled', 'Publishing', 'Published', 'Failed'].includes(p.status)) stages.forEach((s) => { e.review[s] = 'approved'; });
  if (p.status === 'In Review') { e.review.qa = 'approved'; if (id !== 'c1') e.review.marketing = null; }
  if (p.status === 'Changes Requested') { e.review.qa = 'approved'; e.review.marketing = 'changes'; e.feedback = { by: 'u6', at: '2026-12-09T16:00:00Z', text: ['The teaser needs the brand hashtag and the dates in Arabic first.', 'تحتاج التشويقة إلى الوسم الخاص بالعلامة والتواريخ بالعربية أولاً.'] }; }
  const dayAt = (n) => new Date(Date.UTC(2026, 11, 10, 11, 0) - n * 864e5).toISOString();
  for (let k = 1; k <= frozenN; k++) {
    let cap = p.caption.map((s) => String(s));
    if (id === 'c1') cap = [['Big news is coming ☕', 'أخبار كبيرة قادمة ☕'], ['Something big is brewing ☕ Stay tuned.', 'شيء كبير يُحضَّر ☕ ترقبوا.'], p.caption][k - 1];
    else if (k < frozenN) cap = cap.map((s) => { const w = s.split(' '); return w.slice(0, Math.max(2, Math.ceil(w.length * (0.5 + 0.15 * k)))).join(' '); });
    e.versions.push({ v: k, at: dayAt(frozenN - k + 1), by: p.owner, caption: cap, media: p.media.slice(), channels: p.channels.slice(), variants: k === frozenN ? JSON.parse(JSON.stringify(e.variants)) : {}, note: k === frozenN ? (p.status === 'In Review' ? ['Submitted for review', 'أُرسلت للمراجعة'] : ['Approved version', 'النسخة المعتمدة']) : [['Superseded', 'مستبدلة'], ['Superseded', 'مستبدلة']][k % 2] });
  }
  const ev = (n, who, kind, en, ar) => e.events.push({ at: dayAt(n), who, kind, text: [en, ar] });
  if (frozenN >= 1 && !['Draft', 'In Production'].includes(p.status)) ev(frozenN * 0.8, p.owner, 'submit', `Submitted v${frozenN} for review`, `أرسل النسخة ${frozenN} للمراجعة`);
  if (e.review.qa === 'approved') ev(0.6, 'u5', 'qa', `QA approved v${frozenN} (copy and links checked)`, `وافقت الجودة على النسخة ${frozenN} (تم فحص النص والروابط)`);
  if (e.review.marketing === 'approved') ev(0.4, 'u6', 'marketing', 'Marketing approved', 'وافق التسويق');
  if (e.review.client === 'approved') ev(0.3, 'u10', 'client', 'Client approved in portal', 'وافق العميل من البوابة');
  if (e.review.marketing === 'changes') ev(0.5, 'u6', 'changes', 'Requested changes', 'طلب تعديلات');
  e.events.reverse();
  return e;
}
const stageOf = (p) => { const e = ext(p.id); return stagesOf(p).find((s) => e.review[s] !== 'approved'); };

/* effective copy for a provider (variant override or common) */
const cli = () => (X.cl != null ? X.cl : P.state.lang === 'ar' ? 1 : 0);
function effCaption(p, pr, li = cli()) { const v = ext(p.id).variants[pr]; return v && v.override ? v.caption[li] || '' : p.caption[li] || ''; }
function effMedia(p, pr) { const v = ext(p.id).variants[pr]; return v && v.override && v.media ? v.media : p.media; }
function preflight(p) {
  const e = ext(p.id); const out = []; const li = cli();
  const targets = e.targets.map(acct).filter(Boolean);
  if (!targets.length) out.push({ lvl: 'error', text: t('Choose at least one target channel.', 'اختر قناة مستهدفة واحدة على الأقل.') });
  const provs = [...new Set(targets.map((a) => a.provider))];
  provs.forEach((pr) => {
    const cap = effCaption(p, pr, li), n = clen(cap), lim = LIMITS[pr] || 5000;
    if (!cap.trim()) out.push({ lvl: 'error', text: t(`${prov(pr).name}: caption is empty.`, `${prov(pr).name}: النص فارغ.`) });
    else if (n > lim) out.push({ lvl: 'error', text: t(`${prov(pr).name}: caption is ${n - lim} characters over the ${lim} limit.`, `${prov(pr).name}: النص يتجاوز الحد ${lim} بمقدار ${n - lim} حرفاً.`) });
    if (NEEDS_MEDIA.includes(pr) && !effMedia(p, pr).length) out.push({ lvl: 'error', text: t(`${prov(pr).name} requires at least one image or video.`, `${prov(pr).name} يتطلب صورة أو فيديو واحداً على الأقل.`) });
  });
  if (!p.owner) out.push({ lvl: 'warn', text: t('No owner assigned.', 'لم يتم تعيين مسؤول.') });
  if (!p.campaign) out.push({ lvl: 'warn', text: t('Not linked to a campaign.', 'غير مرتبط بحملة.') });
  if (needClient(p)) out.push({ lvl: 'info', text: t('This brand requires client approval after marketing approval.', 'هذه العلامة تتطلب موافقة العميل بعد موافقة التسويق.') });
  if (!out.some((o) => o.lvl === 'error')) out.push({ lvl: 'ok', text: t('Copy, media and limits pass for every target.', 'النص والوسائط والحدود سليمة لكل القنوات.') });
  return out;
}
const pfIcon = { error: ['stXC', 'red'], warn: ['alert', 'amber'], info: ['info', 'blue'], ok: ['stCheckC', 'green'] };
const pfList = (list) => `<ul class="st-pf" role="list">${list.map((o) => `<li style="--tone:var(--${pfIcon[o.lvl][1]})">${ic(pfIcon[o.lvl][0], 15)}<span>${o.text}</span></li>`).join('')}</ul>`;

/* aggregate post status from its jobs (keeps pipeline honest after queue actions) */
function syncPost(pid) {
  const p = post(pid); if (!p) return; const js = jobsOf(pid).filter((j) => j.status !== 'Cancelled');
  if (!js.length || !['Scheduled', 'Publishing', 'Published', 'Failed'].includes(p.status)) return;
  const has = (...s) => js.some((j) => s.includes(j.status));
  p.status = has('Publishing') ? 'Publishing' : has('Failed', 'Reconciliation Required') ? 'Failed' : has('Scheduled', 'Retrying', 'Queued') ? (has('Retrying') ? 'Publishing' : 'Scheduled') : 'Published';
}
function createPost({ brandId, title, channels = [], owner, due, campaign = null, caption = ['', ''] }) {
  seed();
  const b = brandId && brandId !== 'all' ? brandId : D.brands[0].id;
  const p = { id: newPostId(), brand: b, campaign, title: title || ['New post', 'منشور جديد'], status: 'Draft', owner: owner || D.me().id, due: due || '2026-12-18', version: 1, channels, caption, media: [], publishAt: null };
  D.posts.push(p); return p;
}

/* =========================================================
   New post modal (shared)
   ========================================================= */
function newPostModal({ brandId, date, title, ideaId } = {}) {
  seed();
  const bid = brandId && brandId !== 'all' ? brandId : D.brands[0].id;
  const vals = { brand: bid, channels: brandAccounts(bid).map((a) => a.provider).filter((v, i, a) => a.indexOf(v) === i) };
  const m = P.modal({
    title: t('New post', 'منشور جديد'),
    body: `<div class="stack">
      ${P.ui.field(t('Working title', 'عنوان العمل'), `<input class="input" id="np-title" value="${esc(title ? L(title) : '')}" placeholder="${t('e.g. Friday brew special', 'مثال: عرض قهوة الجمعة')}" autocomplete="off">`, { req: true, id: 'np-title' })}
      <div class="form-grid">
        ${P.ui.field(t('Brand', 'العلامة'), xsel('brand', D.brands.map((b) => [b.id, b.name[0], b.name[1]]), bid))}
        ${P.ui.field(t('Due date', 'تاريخ التسليم'), `<div class="x-date" data-name="due" data-value="${esc(date || '2026-12-18')}"></div>`)}
      </div>
      ${P.ui.field(t('Target channels', 'القنوات المستهدفة'), `<div class="x-multiselect" data-name="channels" data-options='${attr(D.providers.map((p) => [p.id, p.name, p.name]))}' data-value='${attr(vals.channels)}'></div>`, { hint: t('Accounts are chosen later, when scheduling.', 'تُختار الحسابات لاحقاً عند الجدولة.') })}
    </div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-create>${ic('plus', 16)}${t('Create draft', 'إنشاء مسودة')}</button>`,
    onMount: (el, close) => {
      const live = collector(el, vals);
      $('[data-create]', el).addEventListener('click', () => {
        const ti = $('#np-title', el); const v = ti.value.trim();
        if (!v) { ti.setAttribute('aria-invalid', 'true'); ti.focus(); return; }
        const p = createPost({ brandId: live.brand, title: [v, v], channels: live.channels || [], due: live.due || date });
        if (ideaId) { const i = X.ideas.find((x) => x.id === ideaId); if (i) { i.status = 'converted'; i.postId = p.id; } }
        close(); P.toast(t('Draft created', 'تم إنشاء المسودة'), { icon: 'plus' }); P.go('/studio/posts/' + p.id);
      });
    },
  });
  return m;
}

/* =========================================================
   /studio/dashboard
   ========================================================= */
const TILE_HINT = {
  Draft: ['Ideas being shaped', 'أفكار قيد الصياغة'], 'In Production': ['Creative being made', 'محتوى قيد الإنتاج'], 'In Review': ['QA · marketing · client', 'جودة · تسويق · عميل'], 'Changes Requested': ['Back with the creator', 'عادت للمنتج'], Approved: ['Ready to schedule', 'جاهز للجدولة'],
  Scheduled: ['Jobs created per target', 'مهام لكل قناة'], Publishing: ['Sending right now', 'قيد الإرسال الآن'], Published: ['Live on the channel', 'منشور على القناة'], Failed: ['Needs your action', 'يتطلب إجراء منك'], Cancelled: ['Stopped, kept for audit', 'متوقف ومحفوظ للتدقيق'],
};
const jobBrand = (j) => (acct(j.account) || {}).brand;
function dashRender(params, q) {
  seed(); const cb = curBrand(q); const inB = (id) => cb === 'all' || id === cb;
  const posts = D.posts.filter((p) => inB(p.brand));
  const counts = Object.fromEntries(D.contentStates.map((s) => [s, posts.filter((p) => p.status === s).length]));
  const jobs = D.jobs.filter((j) => inB(jobBrand(j)));
  const now = NOW();
  const upcoming = jobs.filter((j) => ['Scheduled', 'Retrying', 'Publishing'].includes(j.status)).sort((a, b) => new Date(a.at) - new Date(b.at)).slice(0, 7);
  const fails = jobs.filter((j) => ['Failed', 'Reconciliation Required'].includes(j.status));
  const week = jobs.filter((j) => j.status === 'Scheduled' && new Date(j.at) - now < 7 * 864e5 && new Date(j.at) >= now).length;
  const open = X.openTile;
  const listed = posts.filter((p) => p.status === open);
  const camps = D.campaigns.filter((c) => inB(c.brand));
  const head = P.ui.pageHead(t('Studio', 'الاستوديو'), t('Plan, approve and publish social content across every brand — one pipeline, one source of truth.', 'خطّط واعتمد وانشر محتوى التواصل لكل العلامات — مسار واحد ومصدر واحد للحقيقة.'),
    `${P.ui.stateSwitcher('st-dash')}<button class="btn btn-dark" data-new-post ${gate('content')}>${ic('plus', 16)}${t('New post', 'منشور جديد')}</button>`);
  const tiles = D.contentStates.map((s) => `<button class="st-tile" data-tile="${s}" data-fk="tile-${s}" aria-pressed="${open === s}" style="--sc:var(--${sc(s)})" aria-label="${esc(t(s, D.statusMeta[s].ar))}: ${counts[s]}">
      <span class="st-tile-top">${stBadge(s)}</span><span class="st-tile-n num">${P.fmt.num(counts[s])}</span><span class="st-tile-h">${L(TILE_HINT[s])}</span></button>`).join('');
  const rows = listed.length ? listed.map((p) => {
    const partial = jobsOf(p.id).some((j) => j.status === 'Published') && jobsOf(p.id).some((j) => ['Failed', 'Reconciliation Required'].includes(j.status));
    return `<a class="st-row" href="#/studio/posts/${p.id}"><span class="st-row-main">${bDot(p.brand)}<b>${esc(pTitle(p))}</b>${partial ? P.ui.badge(t('Partial success', 'نجاح جزئي'), 'amber') : ''}</span><span class="st-row-meta">${pmRow(p.channels)}${P.ui.avatar(p.owner, 'sm')}<span class="muted">${t('Due', 'التسليم')} ${fkey(p.due)}</span><span class="badge b-gray">v${p.version}</span>${ic('chevRight', 16, 'class="flip muted"')}</span></a>`;
  }).join('') : `<div class="muted" style="padding:14px 4px">${t('No posts in this state for the selected brand.', 'لا توجد منشورات في هذه الحالة للعلامة المحددة.')}</div>`;
  const upRows = upcoming.length ? upcoming.map((j) => {
    const p = post(j.post); const a = acct(j.account);
    return `<a class="st-row" href="#/studio/posts/${j.post}"><span class="st-when"><b class="num">${ftime(j.at, j.tz)}</b><span class="muted">${fdate(j.at, j.tz, { weekday: 'short', day: 'numeric', month: 'short' })}</span></span><span class="st-row-main" style="flex:1;min-width:0">${pm(a.provider, 'sm')}<span class="st-trunc"><b>${esc(pTitle(p))}</b><span class="muted"> · ${esc(a.handle)}</span></span></span><span class="st-row-meta">${stBadge(j.status)}<span class="muted st-tz">${esc(tzTag(j.at, j.tz))}</span></span></a>`;
  }).join('') : P.ui.empty(t('Nothing scheduled', 'لا شيء مجدول'), t('Approved posts you schedule will appear here.', 'ستظهر هنا المنشورات المعتمدة التي تجدولها.'), '', 'calendar');
  const failRows = fails.length ? fails.map((j) => {
    const p = post(j.post); const a = acct(j.account); const at = j.attempts[j.attempts.length - 1] || {};
    const recon = j.status === 'Reconciliation Required';
    return `<div class="st-fail" style="--tone:var(--${recon ? 'amber' : 'red'})"><div class="row between wrap"><span class="st-row-main">${pm(a.provider, 'sm')}<b>${esc(pTitle(p))}</b><span class="muted">· ${esc(a.handle)}</span></span>${stBadge(j.status)}</div>
      <div class="muted" style="margin:4px 0 8px">${esc(L(at.msg) || t('No diagnostics yet', 'لا تشخيصات بعد'))}</div>
      <div class="row wrap">${recon ? `<a class="btn btn-sm btn-dark" href="#/studio/queue?focus=${j.id}">${t('Reconcile…', 'مطابقة…')}</a>` : `${at.result === 'auth_revoked' || at.result === 'permission_denied' ? `<a class="btn btn-sm btn-dark" href="#/studio/accounts?reauth=${a.id}">${ic('stPlug', 14)}${t('Reconnect account', 'إعادة ربط الحساب')}</a>` : ''}<a class="btn btn-sm" href="#/studio/posts/${p.id}">${ic('edit', 14)}${t('Edit content', 'تعديل المحتوى')}</a>`}<a class="btn btn-sm btn-ghost" href="#/studio/queue?focus=${j.id}">${t('Open in queue', 'فتح في الطابور')}</a></div></div>`;
  }).join('') : `<div class="st-allgood">${ic('stCheckC', 20)}<span>${t('No failures need action.', 'لا توجد إخفاقات تتطلب إجراء.')}</span></div>`;
  const campCards = camps.length ? camps.map((c) => {
    const s = Date.parse(c.start), e = Date.parse(c.end); const tp = Math.max(0, Math.min(1, (+now - s) / (e - s)));
    const k = c.kpis[0]; const kp = Math.min(1, k[3] / k[2]);
    const lp = posts.filter((p) => p.campaign === c.id);
    return `<a class="st-camp" href="#/studio/campaigns?open=${c.id}"><div class="row between"><b>${esc(L(c.name))}</b>${pmRow(c.channels)}</div>
      <div class="muted" style="font-size:12.5px">${bDot(c.brand)}${esc(bName(c.brand))} · ${fkey(c.start)} – ${fkey(c.end)}</div>
      <div class="st-bars"><div><div class="row between"><span class="muted">${t('Time elapsed', 'الوقت المنقضي')}</span><span class="num">${P.fmt.pct(tp)}</span></div>${P.ui.progress(tp)}</div>
      <div><div class="row between"><span class="muted">${esc(L([k[0], k[1]]))}</span><span class="num">${k[2] < 1 ? P.fmt.pct(k[3]) + ' / ' + P.fmt.pct(k[2]) : P.fmt.num(k[3]) + ' / ' + P.fmt.num(k[2])}</span></div>${P.ui.progress(kp, true)}</div></div>
      <div class="muted" style="font-size:12.5px">${P.fmt.num(lp.length)} ${t('linked posts', 'منشورات مرتبطة')}</div></a>`;
  }).join('') : `<div class="muted">${t('No campaigns for this brand.', 'لا توجد حملات لهذه العلامة.')}</div>`;
  const inReview = counts['In Review'] + counts['Changes Requested'];
  const body = `<div id="st-dash">
    <div class="st-toolbar">${brandSeg(cb)}<span class="muted" style="font-size:12.5px">${t('Demo clock', 'الساعة التجريبية')}: ${fwhen(now.toISOString(), brand(cb === 'all' ? D.brands[0].id : cb).tz)}</span></div>
    <div class="grid g4 mb">
      ${P.ui.kpi(t('Scheduled · next 7 days', 'مجدول · 7 أيام قادمة'), P.fmt.num(week), { icon: 'calendar', delta: t('jobs across all targets', 'مهام لكل القنوات'), deltaTone: 'blue', href: '#/studio/calendar' })}
      ${P.ui.kpi(t('Needs action', 'يتطلب إجراء'), P.fmt.num(fails.length), { icon: 'alert', delta: fails.length ? t('failed or uncertain sends', 'إرسال فاشل أو غير مؤكد') : t('all clear', 'كل شيء سليم'), deltaTone: fails.length ? 'red' : 'green', href: '#/studio/queue' })}
      ${P.ui.kpi(t('In review', 'قيد المراجعة'), P.fmt.num(inReview), { icon: 'approve', delta: t('awaiting QA / marketing / client', 'بانتظار الجودة / التسويق / العميل'), deltaTone: 'amber' })}
      ${P.ui.kpi(t('Published', 'المنشورة'), P.fmt.num(counts.Published), { icon: 'send', delta: t('live on channels', 'على القنوات'), deltaTone: 'green', href: '#/studio/analytics' })}
    </div>
    <section class="card mb" aria-labelledby="st-pipe-h"><div class="card-head"><div><h2 class="h3" id="st-pipe-h">${t('Content pipeline', 'مسار المحتوى')}</h2><div class="sub">${t('Every post by state — select a state to see its posts.', 'كل منشور حسب حالته — اختر حالة لعرض منشوراتها.')}</div></div><a class="btn btn-sm btn-ghost" href="#/studio/calendar">${t('Open calendar', 'فتح التقويم')}${ic('arrowRight', 14, 'class="flip"')}</a></div>
      <div class="st-pipe" role="group" aria-label="${t('Pipeline states', 'حالات المسار')}">${tiles}</div>
      <div class="divider"></div><div class="row between" style="margin-bottom:6px"><b>${stBadge(open)}</b><span class="muted">${P.fmt.num(listed.length)} ${t('posts', 'منشورات')}</span></div><div class="st-list" aria-live="polite">${rows}</div></section>
    <div class="grid g2 mb">
      <section class="card" aria-labelledby="st-up-h"><div class="card-head"><div><h2 class="h3" id="st-up-h">${t('Upcoming schedule', 'الجدول القادم')}</h2><div class="sub">${t('Shown in each account’s local time', 'بتوقيت كل حساب المحلي')}</div></div><a class="btn btn-sm btn-ghost" href="#/studio/queue">${t('Queue', 'الطابور')}</a></div><div class="st-list">${upRows}</div></section>
      <section class="card" aria-labelledby="st-fl-h"><div class="card-head"><div><h2 class="h3" id="st-fl-h">${t('Failures needing action', 'إخفاقات تتطلب إجراء')}</h2><div class="sub">${t('Reconnect, edit or reconcile before the next send', 'أعد الربط أو عدّل أو طابق قبل الإرسال القادم')}</div></div></div><div class="stack">${failRows}</div></section>
    </div>
    <section class="card" aria-labelledby="st-cp-h"><div class="card-head"><div><h2 class="h3" id="st-cp-h">${t('Campaign progress', 'تقدم الحملات')}</h2></div><a class="btn btn-sm btn-ghost" href="#/studio/campaigns">${t('All campaigns', 'كل الحملات')}</a></div><div class="grid g2">${campCards}</div></section>
  </div>`;
  return `${head}${body}`;
}
function dashMount(root) {
  wireCommon(root);
  P.on(root, 'click', '[data-tile]', (e, b) => { X.openTile = b.dataset.tile; rerender(); });
  P.on(root, 'click', '[data-new-post]', () => { if (can('content')) newPostModal({ brandId: curBrand(P.query()) }); });
}

/* =========================================================
   /studio/brands
   ========================================================= */
const initials = (b) => (b.name[0] || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
function brandsRender(params, q) {
  seed();
  const cards = D.brands.map((b) => {
    const accs = brandAccounts(b.id); const ps = D.posts.filter((p) => p.brand === b.id);
    const sched = D.jobs.filter((j) => jobBrand(j) === b.id && j.status === 'Scheduled').length;
    const issues = accs.filter((a) => a.status === 'reauth' || a.status === 'disconnected').length;
    const nowI = nowIso();
    return `<article class="card st-brand" style="--bc:${esc(b.color)}" data-brand="${b.id}">
      <div class="st-brand-top"><span class="st-brand-mark" aria-hidden="true">${esc(initials(b))}</span><div style="min-width:0"><h2 class="h2 st-trunc">${esc(L(b.name))}</h2><div class="muted" style="font-size:12.5px">${ic('globe', 12)} ${esc(b.tz)} · ${ftime(nowI, b.tz)} (${gmt(nowI, b.tz)})</div></div></div>
      <dl class="st-facts"><div><dt>${t('Members', 'الأعضاء')}</dt><dd>${P.ui.avatars(b.members, 'sm', 4)}</dd></div>
      <div><dt>${t('Accounts', 'الحسابات')}</dt><dd>${accs.length ? pmRow(accs.map((a) => a.provider)) : '<span class="muted">—</span>'}${issues ? `<span class="badge b-amber" style="margin-inline-start:6px">${ic('alert', 12)}${issues}</span>` : ''}</dd></div>
      <div><dt>${t('Posts', 'المنشورات')}</dt><dd class="num">${ps.length} <span class="muted">· ${sched} ${t('scheduled', 'مجدول')}</span></dd></div></dl>
      <div class="st-brand-ca"><label class="x-switch"><input type="checkbox" data-ca="${b.id}" ${b.clientApproval ? 'checked' : ''} ${can('brand') ? '' : 'disabled'}> <span>${t('Client approval required', 'موافقة العميل مطلوبة')}</span></label>
        <div class="hint">${b.clientApproval ? t('Posts wait for the client after marketing approves.', 'تنتظر المنشورات العميل بعد موافقة التسويق.') : t('Marketing approval is the last step.', 'موافقة التسويق هي الخطوة الأخيرة.')}</div></div>
      <div class="row wrap" style="margin-top:auto"><button class="btn btn-sm" data-edit-brand="${b.id}" ${gate('brand')}>${ic('edit', 14)}${t('Edit', 'تعديل')}</button><a class="btn btn-sm btn-ghost" href="#/studio/accounts?brand=${b.id}">${t('Accounts', 'الحسابات')}</a><a class="btn btn-sm btn-ghost" href="#/studio/dashboard?brand=${b.id}">${t('Pipeline', 'المسار')}</a></div></article>`;
  }).join('');
  return `${P.ui.pageHead(t('Brands', 'العلامات'), t('Each brand owns its accounts, members, time zone and approval policy.', 'كل علامة لها حساباتها وأعضاؤها ومنطقتها الزمنية وسياسة الموافقة.'), `${P.ui.stateSwitcher('st-brands')}<button class="btn btn-dark" data-new-brand ${gate('brand')}>${ic('plus', 16)}${t('New brand', 'علامة جديدة')}</button>`)}
    <div id="st-brands"><div class="grid g3 st-brand-grid">${cards}
      <button class="card st-add" data-new-brand ${gate('brand')}><span class="ico">${ic('plus', 22)}</span><b>${t('Create a brand', 'إنشاء علامة')}</b><span class="muted">${t('Add a brand, then connect its social accounts.', 'أضف علامة ثم اربط حساباتها.')}</span></button></div></div>`;
}
function brandModal(b) {
  const isNew = !b;
  const init = b ? { name: b.name.slice(), color: b.color, tz: b.tz, members: b.members.slice(), ca: b.clientApproval } : { name: ['', ''], color: '#2563EB', tz: 'Africa/Cairo', members: ['u6'], ca: false };
  const vals = { color: init.color, tz: init.tz, members: init.members };
  const tzOpts = TZS.map((z) => [z, `${z} (${gmt(nowIso(), z)})`, `${TZ_AR[z] || z} (${gmt(nowIso(), z)})`]);
  P.modal({
    title: isNew ? t('New brand', 'علامة جديدة') : t('Edit brand', 'تعديل العلامة'),
    body: `<div class="stack">
      <div class="form-grid">${P.ui.field(t('Name (English)', 'الاسم (إنجليزي)'), `<input class="input" id="bm-en" value="${esc(init.name[0])}" autocomplete="off">`, { req: true, id: 'bm-en' })}${P.ui.field(t('Name (Arabic)', 'الاسم (عربي)'), `<input class="input" id="bm-ar" dir="rtl" value="${esc(init.name[1])}" autocomplete="off">`, { req: true, id: 'bm-ar' })}</div>
      <div class="form-grid">${P.ui.field(t('Brand colour', 'لون العلامة'), `<div class="x-color" data-name="color" data-value="${esc(init.color)}"></div>`)}${P.ui.field(t('Time zone', 'المنطقة الزمنية'), xsel('tz', tzOpts, init.tz), { hint: t('Default for scheduling and calendar display.', 'الافتراضية للجدولة وعرض التقويم.') })}</div>
      ${P.ui.field(t('Members', 'الأعضاء'), `<div class="x-avatar-picker" data-name="members" data-value='${attr(init.members)}'></div>`)}
      <label class="x-switch"><input type="checkbox" id="bm-ca" ${init.ca ? 'checked' : ''}> <span>${t('Require client approval after marketing approval', 'اشتراط موافقة العميل بعد موافقة التسويق')}</span></label>
      <div class="error-text" id="bm-err" hidden>${ic('alert', 12)}<span></span></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-save>${t('Save brand', 'حفظ العلامة')}</button>`,
    onMount: (el, close) => {
      const live = collector(el, vals);
      $('[data-save]', el).addEventListener('click', () => {
        const en = $('#bm-en', el), ar = $('#bm-ar', el);
        const bad = [en, ar].filter((i) => !i.value.trim()); [en, ar].forEach((i) => i.setAttribute('aria-invalid', String(!i.value.trim())));
        if (bad.length) { const er = $('#bm-err', el); er.hidden = false; $('span', er).textContent = t('Both names are required.', 'الاسمان مطلوبان.'); bad[0].focus(); return; }
        const data = { name: [en.value.trim(), ar.value.trim()], color: live.color || init.color, tz: live.tz || init.tz, members: Array.isArray(live.members) ? live.members : init.members, clientApproval: $('#bm-ca', el).checked };
        if (isNew) { D.brands.push({ id: 'b' + (maxNum(D.brands, 'b') + 1), ...data }); } else Object.assign(b, data);
        close(); P.toast(isNew ? t('Brand created', 'تم إنشاء العلامة') : t('Brand updated', 'تم تحديث العلامة')); rerender();
      });
    },
  });
}
function brandsMount(root) {
  wireCommon(root);
  P.on(root, 'click', '[data-new-brand]', () => { if (can('brand')) brandModal(null); });
  P.on(root, 'click', '[data-edit-brand]', (e, b) => { if (can('brand')) brandModal(brand(b.dataset.editBrand)); });
  root.addEventListener('change', (e) => {
    const c = e.target.closest && e.target.closest('[data-ca]'); if (!c) return;
    const b = brand(c.dataset.ca); b.clientApproval = c.checked;
    P.toast(c.checked ? t(`Client approval is now required for ${bName(b.id)}`, `أصبحت موافقة العميل مطلوبة لـ ${bName(b.id)}`) : t(`Client approval turned off for ${bName(b.id)}`, `تم إيقاف موافقة العميل لـ ${bName(b.id)}`), { icon: 'shield' });
    keep();
  });
}

/* =========================================================
   /studio/accounts  (accounts, capability matrix, connect flow)
   ========================================================= */
const PROV_SCOPE = { instagram: ['instagram_content_publish', 'instagram_manage_insights', 'instagram_manage_comments'], facebook: ['pages_manage_posts', 'pages_read_engagement', 'pages_messaging'], linkedin: ['w_organization_social', 'r_organization_social'], x: ['tweet.read', 'tweet.write', 'offline.access'], tiktok: ['video.publish', 'video.list'], youtube: ['youtube.upload', 'youtube.readonly'], threads: ['threads_basic', 'threads_content_publish'], pinterest: ['pins:write', 'boards:read'], gbp: ['business.manage'] };
const SCOPE_WHY = [['Publish posts on your behalf', 'نشر منشورات نيابةً عنك'], ['Read post analytics', 'قراءة تحليلات المنشورات'], ['Read and reply to comments and messages', 'قراءة التعليقات والرسائل والرد عليها']];
const daysTo = (iso) => Math.round((Date.parse(iso) - NOW().getTime()) / 864e5);
function expiryHtml(a) {
  if (a.status === 'test') return `<span class="muted">${t('Simulated token (test double)', 'رمز محاكى (محاكي المزود)')}</span>`;
  if (!a.expires) return '<span class="muted">—</span>';
  const d = daysTo(a.expires);
  if (d < 0) return `<span style="color:var(--red)">${ic('alert', 13)} ${t(`Expired ${-d} days ago`, `انتهى منذ ${P.fmt.num(-d)} يوماً`)}</span>`;
  if (d < 30) return `<span style="color:var(--amber)">${ic('clock', 13)} ${t(`Expires in ${d} days`, `ينتهي خلال ${P.fmt.num(d)} يوماً`)} · ${fkey(a.expires, { month: 'short', day: 'numeric', year: 'numeric' })}</span>`;
  return `<span>${fkey(a.expires, { month: 'short', day: 'numeric', year: 'numeric' })} <span class="muted">· ${t(`in ${d} days`, `بعد ${P.fmt.num(d)} يوماً`)}</span></span>`;
}
function accCard(a) {
  const pr = prov(a.provider); const act = [];
  if (a.status === 'reauth' || a.status === 'disconnected') act.push(`<button class="btn btn-sm btn-dark" data-reconnect="${a.id}" ${gate('brand')}>${ic('stPlug', 14)}${t('Reconnect', 'إعادة الربط')}</button>`);
  if (a.status === 'connected' || a.status === 'test') act.push(`<button class="btn btn-sm" data-test-acc="${a.id}">${ic('send', 14)}${a.status === 'test' ? t('Send test post', 'إرسال منشور تجريبي') : t('Check connection', 'فحص الاتصال')}</button>`);
  if (a.status !== 'disconnected') act.push(`<button class="btn btn-sm btn-ghost" data-disconnect="${a.id}" ${gate('brand')}>${t('Disconnect', 'فصل')}</button>`);
  const missing = !hasPublishScope(a) && a.status !== 'disconnected';
  return `<article class="card inset st-acc" data-status="${a.status}">
    <div class="row between" style="align-items:flex-start"><div class="row" style="gap:12px;min-width:0">${pm(a.provider, 'lg')}<div style="min-width:0"><div class="h3 st-trunc">${esc(a.handle)}</div><div class="muted" style="font-size:12.5px">${esc(pr.name)} · ${esc(typeL(a.type))}</div></div></div>${accBadge(a.status)}</div>
    <dl class="st-facts"><div><dt>${t('Scopes', 'الصلاحيات')}</dt><dd class="st-tags">${a.scopes.length ? a.scopes.map((s) => `<span class="tag mono">${esc(s)}</span>`).join('') : `<span class="muted">${t('none granted', 'لم تُمنح')}</span>`}</dd></div>
    <div><dt>${t('Token', 'الرمز')}</dt><dd>${expiryHtml(a)}</dd></div></dl>
    ${missing ? `<div class="banner warn" style="padding:8px 10px;font-size:12.5px">${ic('alert', 15)}<span>${t('No publish permission — this account can not be chosen as a publishing target.', 'لا توجد صلاحية نشر — لا يمكن اختيار هذا الحساب كهدف للنشر.')}</span></div>` : ''}
    ${a.status === 'reauth' ? `<div class="banner danger" style="padding:8px 10px;font-size:12.5px">${ic('lock', 15)}<span>${t('Scheduled posts for this account will fail until it is reconnected.', 'ستفشل المنشورات المجدولة لهذا الحساب حتى تتم إعادة ربطه.')}</span></div>` : ''}
    <div class="row wrap" style="margin-top:auto">${act.join('')}</div></article>`;
}
function matrixHtml() {
  const counts = { verified: 0, implemented: 0, unavailable: 0 };
  D.providers.forEach((p) => D.capabilities.forEach((c) => counts[D.capabilityMatrix[p.id][c]]++));
  const total = D.providers.length * D.capabilities.length;
  const short = { verified: ['Verified', 'مُتحقَّق'], implemented: ['Test mode', 'اختبار'], unavailable: ['N/A', 'غير متاح'] };
  const legend = Object.entries(CAP_STATE).map(([k, s]) => `<div class="st-legend-i" style="--tone:var(--${s.tone})"><span class="st-cap-ico">${ic(s.icon, 16)}</span><div><b>${L(s.label)}</b> <span class="num muted">· ${P.fmt.num(counts[k])}/${P.fmt.num(total)}</span><div class="muted" style="font-size:12px">${L(s.desc)}</div></div></div>`).join('');
  const rows = D.providers.map((p) => `<tr><th scope="row" class="st-sticky"><span class="row" style="gap:8px">${pm(p.id, 'sm')}<b>${esc(p.name)}</b></span></th>${D.capabilities.map((c) => { const st = D.capabilityMatrix[p.id][c]; const s = CAP_STATE[st]; return `<td><button class="st-cap" data-cap="${p.id}|${c}" data-state="${st}" style="--tone:var(--${s.tone})" aria-label="${esc(p.name)} — ${esc(L(CAP_LABEL[c]))}: ${esc(L(s.label))}">${ic(s.icon, 15)}<span>${L(short[st])}</span></button></td>`; }).join('')}</tr>`).join('');
  return `<section class="card" id="st-matrix" aria-labelledby="st-mx-h"><div class="card-head"><div><h2 class="h3" id="st-mx-h">${t('Provider capability matrix', 'مصفوفة قدرات المزودين')}</h2><div class="sub">${t('What each provider integration can do today — and how well we know it.', 'ما تستطيع كل منصة فعله اليوم — ومدى تأكدنا من ذلك.')}</div></div></div>
    <div class="st-legend">${legend}</div>
    <div class="table-wrap" style="margin-top:12px"><table class="table st-mx"><thead><tr><th class="st-sticky">${t('Provider', 'المنصة')}</th>${D.capabilities.map((c) => `<th scope="col">${L(CAP_LABEL[c])}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint" style="margin:10px 2px 0">${t('Select a cell for details. “Verified” stays at zero until live provider credentials are supplied and each capability is signed off.', 'اختر خانة للتفاصيل. يبقى "مُتحقَّق" صفراً حتى تُوفَّر بيانات المزودين الحقيقية ويُعتمد كل نوع.')}</p></section>`;
}
function accountsRender(params, q) {
  seed(); const cb = curBrand(q);
  const brands = D.brands.filter((b) => cb === 'all' || b.id === cb);
  const all = D.socialAccounts.filter((a) => cb === 'all' || a.brand === cb);
  const ct = (s) => all.filter((a) => a.status === s).length;
  const banner = `<div class="banner warn st-banner" role="note">${ic('stFlask', 20)}<div><b>${t('Live provider credentials are pending — everything runs in test-double mode.', 'بيانات اعتماد المزودين الحقيقية معلّقة — كل شيء يعمل بوضع المحاكاة.')}</b><div style="margin-top:2px;color:var(--ink-2)">${t('Connecting, publishing, analytics and the inbox are simulated by a provider test double. Nothing is posted to a real network and no real tokens exist. Capabilities flip to “Verified” only after live sign-off.', 'الربط والنشر والتحليلات والوارد تُحاكى بمحاكي المزود. لا يُنشر شيء على شبكة حقيقية ولا توجد رموز حقيقية. تتحول القدرات إلى "مُتحقَّق" بعد الاعتماد الحي فقط.')} <a href="#/studio/accounts" data-jump-matrix style="text-decoration:underline">${t('See capability matrix', 'عرض مصفوفة القدرات')}</a></div></div></div>`;
  const groups = brands.map((b) => { const accs = brandAccounts(b.id); return `<section class="st-acc-group" aria-labelledby="ag-${b.id}"><div class="row between wrap" style="margin-bottom:10px"><div class="row"><span class="st-brand-mark sm" style="--bc:${esc(b.color)}" aria-hidden="true">${esc(initials(b))}</span><h2 class="h2" id="ag-${b.id}">${esc(L(b.name))}</h2><span class="muted">${ic('globe', 12)} ${esc(tzCity(b.tz))} · ${gmt(nowIso(), b.tz)}</span></div><button class="btn btn-sm" data-connect="${b.id}" ${gate('brand')}>${ic('plus', 14)}${t('Add account', 'إضافة حساب')}</button></div>${accs.length ? `<div class="grid g3 st-acc-grid">${accs.map(accCard).join('')}</div>` : `<div class="card inset">${P.ui.empty(t('No accounts yet', 'لا توجد حسابات بعد'), t('Connect an account to start publishing for this brand.', 'اربط حساباً لبدء النشر لهذه العلامة.'), '', 'stPlug')}</div>`}</section>`; }).join('');
  return `${P.ui.pageHead(t('Connected accounts', 'الحسابات المتصلة'), t('Social accounts per brand, with the permissions and token health each one needs to publish.', 'حسابات التواصل لكل علامة، مع الصلاحيات وصحة الرمز اللازمة للنشر.'), `${P.ui.stateSwitcher('st-accounts')}<button class="btn btn-dark" data-connect="" ${gate('brand')}>${ic('plus', 16)}${t('Connect account', 'ربط حساب')}</button>`)}
    <div id="st-accounts">${banner}
    <div class="st-toolbar">${brandSeg(cb)}<span class="row wrap" style="gap:6px">${ACC_ST.connected && ['connected', 'reauth', 'test', 'disconnected'].map((s) => `<span class="row" style="gap:4px">${accBadge(s)}<b class="num">${ct(s)}</b></span>`).join('')}</span></div>
    <div class="stack" style="--gap:22px">${groups}</div>
    <div class="mt-lg">${matrixHtml()}</div></div>`;
}
function disconnectAccount(a) {
  const open = D.jobs.filter((j) => j.account === a.id && ['Scheduled', 'Retrying'].includes(j.status));
  P.confirm({
    title: t(`Disconnect ${a.handle}?`, `فصل ${a.handle}؟`), danger: true, confirm: t('Disconnect', 'فصل'),
    text: `${t('This prevents new posts from being published to this account.', 'هذا يمنع نشر منشورات جديدة على هذا الحساب.')}<ul style="margin:10px 0 0;padding-inline-start:18px"><li>${t(`${open.length} scheduled job(s) will be cancelled and the posts return to Approved.`, `سيتم إلغاء ${P.fmt.num(open.length)} مهمة مجدولة وتعود المنشورات إلى "معتمد".`)}</li><li>${t('Already published content stays on the network.', 'المحتوى المنشور سابقاً يبقى على الشبكة.')}</li><li>${t('You can reconnect later; history and analytics are kept.', 'يمكنك إعادة الربط لاحقاً؛ يبقى السجل والتحليلات.')}</li></ul>`,
    onConfirm: () => {
      a.status = 'disconnected';
      open.forEach((j) => { j.status = 'Cancelled'; j.attempts.push({ at: nowIso(), result: 'account_disconnected', msg: ['Cancelled: account disconnected', 'أُلغيت: تم فصل الحساب'] }); const p = post(j.post); if (p && p.status === 'Scheduled' && !jobsOf(p.id).some((x) => x.status === 'Scheduled')) { p.status = 'Approved'; p.publishAt = null; } });
      P.toast(t(`${a.handle} disconnected — new posts are prevented`, `تم فصل ${a.handle} — النشر الجديد ممنوع`), { icon: 'stPlug' }); rerender();
    },
  });
}
function capPopover(anchor, key) {
  const [pid, cap] = key.split('|'); const st = D.capabilityMatrix[pid][cap]; const s = CAP_STATE[st];
  const reason = st === 'unavailable' && UNAV[pid] ? `<div class="banner" style="margin-top:8px;font-size:12.5px">${ic('info', 15)}<span>${L(UNAV[pid])}</span></div>` : '';
  P.popover(anchor, `<div style="padding:8px 10px;max-width:290px"><div class="row" style="gap:8px;margin-bottom:6px">${pm(pid, 'sm')}<b>${esc(prov(pid).name)} · ${L(CAP_LABEL[cap])}</b></div><div class="badge b-${s.tone === 'gray' ? 'gray' : s.tone}">${L(s.label)}</div><p class="muted" style="margin:8px 0 0;font-size:12.5px">${L(s.desc)}</p>${reason}<div class="hint" style="margin-top:8px">${st === 'verified' ? '' : t('Last live verification: never (credentials pending).', 'آخر تحقق حي: لم يحدث (بيانات الاعتماد معلّقة).')}</div></div>`, { width: '320px' });
}

/* ---- connect flow modal: provider -> account type -> OAuth+PKCE redirect -> consent (simulated) -> callback -> result ---- */
const OUTCOMES = [['success', ['Success — account connected', 'نجاح — تم ربط الحساب']], ['noscope', ['Connected, but publish permission not granted', 'تم الربط لكن لم تُمنح صلاحية النشر']], ['access_denied', ['Failure — user denied access', 'فشل — رفض المستخدم الوصول']], ['state_mismatch', ['Failure — OAuth state mismatch (CSRF check)', 'فشل — عدم تطابق state (فحص CSRF)']], ['token_exchange', ['Failure — code exchange rejected (invalid_grant)', 'فشل — رفض تبادل الرمز (invalid_grant)']]];
function applyConnect(fl) {
  const b = brand(fl.brand);
  if (fl.reauth) { const a = acct(fl.reauth); a.status = 'connected'; a.expires = '2027-03-10'; return a; }
  const slug = String(b.name[0]).toLowerCase().replace(/[^a-z0-9]/g, '');
  const a = { id: 'sa' + (maxNum(D.socialAccounts, 'sa') + 1), brand: fl.brand, provider: fl.provider, handle: ['facebook', 'linkedin', 'gbp'].includes(fl.provider) ? b.name[0] : '@' + slug, type: fl.type, status: fl.outcome === 'noscope' ? 'connected' : 'test', expires: fl.outcome === 'noscope' ? '2027-03-10' : null, scopes: fl.outcome === 'noscope' ? ['insights'] : ['publish', 'insights'] };
  D.socialAccounts.push(a); return a;
}
function connectFlow(opt = {}) {
  seed();
  const fl = { step: 'provider', provider: opt.provider || null, type: null, brand: opt.brand && opt.brand !== 'all' ? opt.brand : D.brands[0].id, outcome: 'success', reauth: opt.reauth || null, result: null };
  if (fl.reauth) { const a = acct(fl.reauth); fl.provider = a.provider; fl.type = a.type; fl.brand = a.brand; fl.step = 'redirect'; }
  let timer = null;
  const STEPS = [['provider', ['Provider', 'المنصة']], ['type', ['Account', 'الحساب']], ['auth', ['Authorize', 'التفويض']], ['result', ['Result', 'النتيجة']]];
  const stepIdx = () => ({ provider: 0, type: 1, redirect: 2, consent: 2, callback: 2, result: 3 })[fl.step];
  const m = P.modal({
    title: fl.reauth ? t('Reconnect account', 'إعادة ربط الحساب') : t('Connect a social account', 'ربط حساب تواصل'), size: '660px', body: '<div id="st-flow"></div>',
    onMount: (el, close) => {
      const root = $('#st-flow', el); gateGuard(el);
      const go = (s) => { fl.step = s; paint(); };
      const later = (ms, fn) => { clearTimeout(timer); timer = setTimeout(() => { if (el.isConnected) fn(); }, ms); };
      function stepper() { const i = stepIdx(); return `<ol class="st-steps" aria-label="${t('Progress', 'التقدم')}">${STEPS.map(([id, lab], k) => `<li ${k === i ? 'aria-current="step"' : ''} data-passed="${k < i}"><span class="n">${k < i ? ic('check', 12) : k + 1}</span>${L(lab)}</li>`).join('')}</ol>`; }
      function paint() {
        const p = fl.provider ? prov(fl.provider) : null; let html = '';
        if (fl.step === 'provider') {
          html = `<p class="muted" style="margin-top:0">${t('Choose the network you want to connect. Capabilities shown reflect the current test-double implementation.', 'اختر الشبكة التي تريد ربطها. القدرات المعروضة تعكس التنفيذ الحالي بمحاكي المزود.')}</p>
          <div class="st-prov-grid" role="radiogroup" aria-label="${t('Provider', 'المنصة')}">${D.providers.map((pr) => { const cp = D.capabilityMatrix[pr.id]; const off = D.capabilities.filter((c) => cp[c] === 'unavailable'); return `<button class="st-prov" role="radio" aria-checked="${fl.provider === pr.id}" data-prov="${pr.id}">${pm(pr.id, 'lg')}<b>${esc(pr.name)}</b><span class="muted">${off.length ? t('No ' + off.map((c) => L(CAP_LABEL[c]).toLowerCase()).join(', '), 'بدون ' + off.map((c) => L(CAP_LABEL[c])).join('، ')) : t('Full capability set', 'كل القدرات متاحة')}</span></button>`; }).join('')}</div>
          <div class="st-flow-foot"><button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-next ${fl.provider ? '' : 'disabled'}>${t('Continue', 'متابعة')}${ic('arrowRight', 14, 'class="flip"')}</button></div>`;
        } else if (fl.step === 'type') {
          const types = ACC_TYPES[fl.provider] || [['Profile', 'حساب']]; if (!fl.type) fl.type = types[0][0];
          const scopes = PROV_SCOPE[fl.provider] || [];
          const msgOk = D.capabilityMatrix[fl.provider].messages !== 'unavailable';
          html = `<div class="row" style="gap:12px;margin-bottom:12px">${pm(fl.provider, 'lg')}<div><b class="h3">${esc(p.name)}</b><div class="muted" style="font-size:12.5px">${t('Pick what you are connecting and which brand owns it.', 'اختر ما تربطه والعلامة المالكة له.')}</div></div></div>
          <div class="stack"><div class="field"><span class="label" id="st-ty-l">${t('Account type', 'نوع الحساب')}</span><div class="st-radios" role="radiogroup" aria-labelledby="st-ty-l">${types.map(([en, ar]) => `<label class="x-radio"><input type="radio" name="st-type" value="${esc(en)}" ${fl.type === en ? 'checked' : ''}> <span>${t(en, ar)}</span></label>`).join('')}</div></div>
          ${P.ui.field(t('Brand', 'العلامة'), xsel('brand', D.brands.map((b) => [b.id, b.name[0], b.name[1]]), fl.brand))}
          <div class="card inset" style="padding:12px 14px"><div class="eyebrow" style="margin-bottom:6px">${t('Permissions requested', 'الصلاحيات المطلوبة')}</div><ul class="st-scopes">${scopes.map((s, i) => `<li><span class="tag mono">${esc(s)}</span><span class="muted">${L(SCOPE_WHY[Math.min(i, msgOk ? 2 : 1)])}</span></li>`).join('')}</ul><div class="hint" style="margin-top:6px">${t('Tokens are stored encrypted and never shown in the UI. You can revoke access at any time.', 'تُخزَّن الرموز مشفّرة ولا تظهر في الواجهة. يمكنك سحب الوصول في أي وقت.')}</div></div></div>
          <div class="st-flow-foot"><button class="btn" data-back>${t('Back', 'رجوع')}</button><button class="btn btn-dark" data-next>${ic('lock', 14)}${t(`Authorize with ${p.name}`, `التفويض مع ${p.name}`)}</button></div>`;
        } else if (fl.step === 'redirect') {
          html = `<div class="st-redirect"><div class="st-spin" aria-hidden="true"></div><h3 class="h3" style="margin:10px 0 2px">${t(`Redirecting to ${p.name}…`, `جارٍ التحويل إلى ${p.name}…`)}</h3><div class="muted">${t('OAuth 2.0 authorization code flow with PKCE', 'تدفق رمز التفويض OAuth 2.0 مع PKCE')}</div></div>
          <ul class="st-checks" aria-live="polite"><li data-ok="true">${ic('stCheckC', 15)}${t('Generated a one-time code verifier and its S256 challenge', 'تم توليد code verifier لمرة واحدة وتحدّي S256')}</li><li data-ok="true">${ic('stCheckC', 15)}${t('Stored a random state value bound to this session (CSRF protection)', 'تم حفظ قيمة state عشوائية مرتبطة بالجلسة (حماية CSRF)')}</li><li>${ic('clock', 15)}${t('Opening the provider consent screen', 'فتح شاشة موافقة المزود')}</li></ul>
          <div class="st-url mono" dir="ltr">https://auth.${esc(fl.provider)}.test-double.local/oauth/authorize?response_type=code&amp;client_id=<b>TEST_DOUBLE</b>&amp;code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&amp;code_challenge_method=S256&amp;state=7f3c…a91</div>
          <div class="hint" style="margin-top:8px">${t('Test double: no real network is contacted and no real credentials are used.', 'محاكي: لا اتصال بشبكة حقيقية ولا بيانات اعتماد حقيقية.')}</div>`;
          later(1500, () => go('consent'));
        } else if (fl.step === 'consent') {
          const scopes = PROV_SCOPE[fl.provider] || [];
          html = `<div class="st-consent"><div class="st-consent-head">${pm(fl.provider, 'lg')}<div><b>${t(`${p.name} — authorize PLAN`, `${p.name} — تفويض PLAN`)}</b><div class="muted" style="font-size:12.5px">${t('Simulated provider screen', 'شاشة مزود محاكاة')}</div></div></div>
          <p style="margin:10px 0 6px">${t('PLAN is requesting permission to:', 'يطلب PLAN الإذن لـ:')}</p><ul class="st-scopes">${scopes.map((s, i) => `<li>${ic('check', 14)}<span>${L(SCOPE_WHY[Math.min(i, 2)])}</span><span class="tag mono">${esc(s)}</span></li>`).join('')}</ul></div>
          <fieldset class="st-sim"><legend>${t('Simulate provider outcome (reference only)', 'محاكاة نتيجة المزود (للمرجع فقط)')}</legend>${OUTCOMES.map(([id, lab]) => `<label class="x-radio"><input type="radio" name="st-oc" value="${id}" ${fl.outcome === id ? 'checked' : ''}> <span>${L(lab)}</span></label>`).join('')}</fieldset>
          <div class="st-flow-foot"><button class="btn" data-deny>${t('Deny', 'رفض')}</button><button class="btn btn-dark" data-allow>${t('Allow', 'السماح')}</button></div>`;
        } else if (fl.step === 'callback') {
          html = `<div class="st-redirect"><div class="st-spin" aria-hidden="true"></div><h3 class="h3" style="margin:10px 0 2px">${t('Handling the provider callback…', 'جارٍ معالجة رد المزود…')}</h3><div class="muted">${t('Validating state, then exchanging the code with the PKCE verifier', 'التحقق من state ثم تبادل الرمز مع PKCE verifier')}</div></div><div class="st-url mono" dir="ltr">/studio/accounts/callback?code=<b>••••</b>&amp;state=7f3c…a91</div>`;
          later(1100, () => { fl.result = fl.outcome; if (['success', 'noscope'].includes(fl.outcome)) fl.account = applyConnect(fl); go('result'); });
        } else {
          const oc = fl.result; const ok = oc === 'success', warn = oc === 'noscope';
          const MSG = { access_denied: [['You declined access at the provider.', 'رفضت الوصول لدى المزود.'], ['No tokens were stored and nothing changed.', 'لم تُخزَّن رموز ولم يتغير شيء.']], state_mismatch: [['Security check failed: the OAuth state did not match.', 'فشل فحص الأمان: عدم تطابق state.'], ['The attempt was discarded. This can happen with an expired tab or a forged callback.', 'تم تجاهل المحاولة. قد يحدث هذا مع تبويب منتهي أو رد مزوّر.']], token_exchange: [['The provider rejected the authorization code (invalid_grant).', 'رفض المزود رمز التفويض (invalid_grant).'], ['The code is single-use and short-lived. Start again to get a fresh one.', 'الرمز لمرة واحدة وقصير العمر. ابدأ من جديد للحصول على رمز جديد.']] };
          html = ok || warn ? `<div class="st-result" data-tone="${warn ? 'amber' : 'green'}"><span class="ico">${ic(warn ? 'alert' : 'stCheckC', 26)}</span><h3 class="h2">${fl.reauth ? t('Account reconnected', 'تمت إعادة ربط الحساب') : t('Account connected', 'تم ربط الحساب')}</h3>
            <div class="muted">${warn ? t('Connected, but the provider did not grant publish permission. The account can be used for analytics only until you reconnect and allow publishing.', 'تم الربط لكن المزود لم يمنح صلاحية النشر. يُستخدم الحساب للتحليلات فقط حتى تعيد الربط وتسمح بالنشر.') : t('Connected in test mode — live credentials are pending, so posts are simulated.', 'تم الربط بوضع الاختبار — بيانات الاعتماد الحقيقية معلّقة لذا تُحاكى المنشورات.')}</div>
            <div class="row" style="justify-content:center;margin-top:10px">${pm(fl.provider, 'lg')}<b>${esc(fl.account.handle)}</b>${accBadge(fl.account.status)}</div></div>
            <div class="st-flow-foot">${fl.reauth ? '' : `<button class="btn" data-again>${t('Connect another', 'ربط حساب آخر')}</button>`}<button class="btn btn-dark" data-done>${t('Done', 'تم')}</button></div>`
            : `<div class="st-result" data-tone="red" role="alert"><span class="ico">${ic('stXC', 26)}</span><h3 class="h2">${t('Connection failed', 'فشل الربط')}</h3><div><b>${L(MSG[oc][0])}</b></div><div class="muted">${L(MSG[oc][1])}</div><div class="st-url mono" dir="ltr" style="margin-top:8px">error=${oc === 'token_exchange' ? 'invalid_grant' : oc}</div></div>
            <div class="st-flow-foot"><button class="btn" data-close>${t('Close', 'إغلاق')}</button><button class="btn btn-dark" data-retry>${ic('refresh', 14)}${t('Try again', 'حاول مرة أخرى')}</button></div>`;
        }
        root.innerHTML = `${stepper()}${html}`; P.enhance(root);
      }
      paint();
      root.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.prov) { fl.provider = b.dataset.prov; fl.type = null; paint(); const sel = $(`[data-prov="${fl.provider}"]`, root); sel && sel.focus(); }
        else if (b.hasAttribute('data-next')) go(fl.step === 'provider' ? 'type' : 'redirect');
        else if (b.hasAttribute('data-back')) go('provider');
        else if (b.hasAttribute('data-allow')) go('callback');
        else if (b.hasAttribute('data-deny')) { fl.outcome = 'access_denied'; go('callback'); }
        else if (b.hasAttribute('data-retry')) { fl.outcome = 'success'; go(fl.reauth ? 'redirect' : 'type'); }
        else if (b.hasAttribute('data-again')) { Object.assign(fl, { provider: null, type: null, result: null, outcome: 'success' }); go('provider'); }
        else if (b.hasAttribute('data-done')) { close(); P.toast(fl.reauth ? t('Account reconnected', 'تمت إعادة ربط الحساب') : t('Account connected (test mode)', 'تم ربط الحساب (وضع الاختبار)'), { icon: 'stPlug' }); rerender(); }
      });
      root.addEventListener('change', (e) => {
        if (e.target.name === 'st-type') fl.type = e.target.value;
        if (e.target.name === 'st-oc') fl.outcome = e.target.value;
        const c = e.target.closest && e.target.closest('[data-name="brand"]'); if (c && e instanceof CustomEvent) fl.brand = e.detail;
      });
      el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) clearTimeout(timer); });
    },
  });
  return m;
}
function accountsMount(root, params, q) {
  wireCommon(root);
  P.on(root, 'click', '[data-connect]', (e, b) => { if (can('brand')) connectFlow({ brand: b.dataset.connect || curBrand(P.query()) }); });
  P.on(root, 'click', '[data-reconnect]', (e, b) => { if (can('brand')) connectFlow({ reauth: b.dataset.reconnect }); });
  P.on(root, 'click', '[data-disconnect]', (e, b) => { if (can('brand')) disconnectAccount(acct(b.dataset.disconnect)); });
  P.on(root, 'click', '[data-test-acc]', (e, b) => { const a = acct(b.dataset.testAcc); P.toast(a.status === 'test' ? t(`Test post accepted by the ${prov(a.provider).name} test double`, `قبل محاكي ${prov(a.provider).name} المنشور التجريبي`) : t(`${a.handle}: connection healthy`, `${a.handle}: الاتصال سليم`), { icon: 'stCheckC' }); });
  P.on(root, 'click', '[data-cap]', (e, b) => capPopover(b, b.dataset.cap));
  P.on(root, 'click', '[data-jump-matrix]', (e) => { e.preventDefault(); const m = $('#st-matrix', root); m && m.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  if (q.reauth && acct(q.reauth)) { P.setQuery({ reauth: '' }); setTimeout(() => connectFlow({ reauth: q.reauth }), 50); }
}

/* =========================================================
   Shared scheduling UI: datetime panel (UTC + DST), reschedule, schedule
   ========================================================= */
function dtChoice(st, r) { if (st.choice != null) return st.choice; const i = r.candidates.indexOf(st.iso); return i >= 0 ? i : 0; }
function dtFinal(st) { const { r } = dstInfo(st.iso, st.tz); return r.status === 'ambiguous' ? r.candidates[dtChoice(st, r)] : st.iso; }
function dtErrors(st) { const f = dtFinal(st); const errs = []; if (!f) errs.push(t('Pick a valid time.', 'اختر وقتاً صالحاً.')); else if (new Date(f) <= NOW()) errs.push(t('The time is in the past — pick a future time.', 'الوقت في الماضي — اختر وقتاً مستقبلياً.')); return errs; }
function dtPanelHtml(st) {
  const { r } = dstInfo(st.iso, st.tz); const f = dtFinal(st) || st.iso; const past = new Date(f) <= NOW();
  let h = `<div class="st-dt-sum"><div><span class="muted">${t('Account-local time', 'وقت الحساب المحلي')}</span><b>${esc(fwhenLong(f, st.tz))}</b><span class="muted">${esc(tzTag(f, st.tz))}</span></div><div><span class="muted">${t('Stored as UTC', 'يُخزَّن بتوقيت UTC')}</span><b class="mono" dir="ltr">${esc(utcStr(f))}</b><span class="muted mono" dir="ltr">${esc(st.tz)}</span></div></div>`;
  if (st.demo === 'gap') h += `<div class="banner info" style="margin-top:8px">${ic('info', 16)}<span>${t('02:30 on Mar 14, 2027 does not exist in America/New_York (clocks jump from 02:00 to 03:00). It is scheduled for 03:30 EDT (UTC-4) instead — confirm that is what you want.', 'الساعة 02:30 في 14 مارس 2027 غير موجودة في America/New_York (تقفز الساعة من 02:00 إلى 03:00). تمت الجدولة 03:30 EDT (UTC-4) بدلاً منها — تأكد أن هذا ما تريده.')}</span></div>`;
  if (r.status === 'ambiguous') h += `<fieldset class="st-dst" role="radiogroup"><legend>${ic('alert', 15)} ${t('This local time happens twice (clocks go back)', 'هذا الوقت المحلي يحدث مرتين (تعود الساعة للخلف)')}</legend><p class="muted" style="margin:0 0 6px">${t('Confirm which one to publish at — we never guess silently.', 'أكّد أيهما للنشر — لا نخمّن بصمت.')}</p>${r.candidates.map((c, i) => `<label class="x-radio"><input type="radio" name="st-dst" value="${i}" ${dtChoice(st, r) === i ? 'checked' : ''}> <span><b>${i === 0 ? t('First occurrence', 'المرة الأولى') : t('Second occurrence', 'المرة الثانية')}</b> · ${gmt(c, st.tz)} → <span class="mono" dir="ltr">${esc(utcStr(c))}</span></span></label>`).join('')}</fieldset>`;
  if (past) h += `<div class="banner danger" style="margin-top:8px" role="alert">${ic('alert', 16)}<span>${t('The time is in the past.', 'الوقت في الماضي.')}</span></div>`;
  return h;
}
function wireDT(el, st, paintPanel) {
  el.addEventListener('change', (e) => {
    const c = e.target.closest && e.target.closest('.x-datetime-tz');
    if (c && e instanceof CustomEvent) { const r = readDT(c, e.detail); if (r.iso) { st.iso = r.iso; st.tz = r.tz || st.tz; st.choice = null; st.demo = null; paintPanel(); } return; }
    if (e.target.name === 'st-dst') { st.choice = +e.target.value; paintPanel(); }
  });
}
const dtCtl = (st) => `<div class="x-datetime-tz" data-name="when" data-value="${esc(st.iso)}" data-tz="${esc(st.tz)}"></div>`;

function applyReschedule(jobs, newIsos) {
  const old = jobs.map((j) => j.at);
  jobs.forEach((j, i) => { j.at = newIsos[i]; });
  const p = post(jobs[0].post); const prevPub = p && p.publishAt; if (p) p.publishAt = newIsos[0];
  return () => { jobs.forEach((j, i) => { j.at = old[i]; }); if (p) p.publishAt = prevPub; };
}
function rescheduleDialog(jobs, startIso) {
  const p = post(jobs[0].post); const tz = jobs[0].tz;
  const locked = jobs.some((j) => JOB_LOCKED.includes(j.status));
  const st = { iso: startIso || jobs[0].at, tz, choice: null, demo: null };
  P.modal({
    title: t('Reschedule…', 'إعادة جدولة…'), size: '560px',
    body: `<p class="muted" style="margin-top:0">${esc(pTitle(p))} · ${pmRow(jobs.map((j) => accProviderOf(j.account)))} <span>${P.fmt.num(jobs.length)} ${t('target(s)', 'قناة')}</span></p>
      ${locked ? `<div class="banner warn" role="alert">${ic('lock', 16)}<span>${t('Locked — a provider call is already in progress, so the time can no longer change.', 'مقفلة — هناك استدعاء للمزود قيد التنفيذ ولا يمكن تغيير الوقت.')}</span></div>` : `<div class="stack">${P.ui.field(t('New date and time', 'التاريخ والوقت الجديدان'), dtCtl(st), { hint: t('Interpreted in the account’s time zone. All targets of this post move together.', 'يُفسَّر بالمنطقة الزمنية للحساب. تنتقل كل قنوات المنشور معاً.') })}<div id="st-dtp">${dtPanelHtml(st)}</div></div>`}`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok ${locked ? 'aria-disabled="true"' : ''}>${t('Reschedule', 'إعادة الجدولة')}</button>`,
    onMount: (el, close) => {
      const paint = () => { $('#st-dtp', el).innerHTML = dtPanelHtml(st); };
      if (!locked) wireDT(el, st, paint);
      $('[data-ok]', el).addEventListener('click', () => {
        if (locked) return; const errs = dtErrors(st); if (errs.length) { P.toast(errs[0], { tone: 'amber', icon: 'alert' }); return; }
        const f = dtFinal(st); const undo = applyReschedule(jobs, jobs.map(() => f)); close();
        undoToast(t(`Rescheduled to ${fwhen(f, st.tz)} (${gmt(f, st.tz)})`, `أُعيدت الجدولة إلى ${fwhen(f, st.tz)} (${gmt(f, st.tz)})`), () => { undo(); P.toast(t('Reschedule undone', 'تم التراجع عن إعادة الجدولة')); rerender(); });
        rerender();
      });
    },
  });
}
function createJobs(p, accIds, iso, tz) {
  const made = accIds.map((aid) => { const id = newJobId(); const j = { id, post: p.id, account: aid, status: 'Scheduled', at: iso, tz, attempts: [], idem: `plan-${id}-a0` }; D.jobs.push(j); return j; });
  p.status = 'Scheduled'; p.publishAt = iso; const e = ext(p.id); e.targets = accIds.slice(); p.channels = [...new Set(accIds.map(accProviderOf))];
  e.events.unshift({ at: nowIso(), who: D.me().id, kind: 'schedule', text: [`Scheduled ${made.length} job(s) for ${fwhen(iso, tz)} (${gmt(iso, tz)})`, `جُدولت ${P.fmt.num(made.length)} مهمة لـ ${fwhen(iso, tz)} (${gmt(iso, tz)})`] });
  return made;
}
function scheduleModal(p, { date } = {}) {
  if (!can('publish')) return;
  const e = ext(p.id); const accs = brandAccounts(p.brand); const tz0 = brand(p.brand).tz;
  let iso;
  if (date) { const r = localToUtc(+date.slice(0, 4), +date.slice(5, 7), +date.slice(8, 10), 9, 0, tz0); iso = r.candidates[0]; }
  else if (p.publishAt && new Date(p.publishAt) > NOW()) iso = p.publishAt;
  else { const w = wall(NOW().toISOString(), tz0); const d = addDays(w.key, 1); iso = localToUtc(+d.slice(0, 4), +d.slice(5, 7), +d.slice(8, 10), 9, 0, tz0).candidates[0]; }
  const st = { iso, tz: tz0, choice: null, demo: null };
  const sel = new Set(e.targets.filter((id) => { const a = acct(id); return a && !whyNotPublishable(a); }));
  const pf = preflight(p); const pfErr = pf.some((o) => o.lvl === 'error');
  const row = (a) => { const why = whyNotPublishable(a); return `<label class="x-check st-opt" data-dis="${!!why}"><input type="checkbox" data-acc="${a.id}" ${sel.has(a.id) ? 'checked' : ''} ${why ? 'disabled' : ''}> <span class="st-opt-b">${pm(a.provider, 'sm')}<span class="st-opt-t"><b>${esc(a.handle)}</b><span class="muted">${esc(prov(a.provider).name)} · ${esc(typeL(a.type))}</span>${why ? `<span class="st-why">${ic('lock', 12)} ${why}</span>` : a.status === 'test' ? `<span class="muted st-why" style="color:var(--violet)">${ic('stFlask', 12)} ${t('Test mode — send is simulated', 'وضع الاختبار — الإرسال محاكى')}</span>` : ''}</span></span></label>`; };
  const m = P.modal({
    title: t('Schedule post', 'جدولة المنشور'), size: '640px',
    body: `<div class="stack"><div class="card inset" style="padding:12px 14px"><b>${esc(pTitle(p))}</b> <span class="badge b-gray">v${p.version}</span><div class="muted" style="font-size:12.5px">${t('The approved version is published exactly as approved.', 'يُنشر الإصدار المعتمد كما هو بالضبط.')}</div></div>
      <div class="field"><span class="label" id="st-sa-l">${t('Publish to (one job per target)', 'النشر إلى (مهمة لكل قناة)')}</span><div class="st-opts" role="group" aria-labelledby="st-sa-l">${accs.length ? accs.map(row).join('') : `<div class="muted">${t('This brand has no connected accounts.', 'لا توجد حسابات متصلة لهذه العلامة.')}</div>`}</div><div class="hint">${t('Only connected accounts with publish permission can be chosen. Accounts needing re-auth are disabled.', 'يمكن اختيار الحسابات المتصلة ذات صلاحية النشر فقط. الحسابات التي تحتاج إعادة ربط معطّلة.')}</div></div>
      <div class="field"><span class="label">${t('Date, time and time zone', 'التاريخ والوقت والمنطقة الزمنية')}</span><div id="st-when">${dtCtl(st)}</div>
        <div class="row wrap" style="gap:6px;margin-top:2px"><span class="hint">${t('Preview edge cases:', 'معاينة الحالات الحدية:')}</span><button class="btn btn-sm btn-ghost" data-demo="amb">${t('Ambiguous DST time', 'وقت DST ملتبس')}</button><button class="btn btn-sm btn-ghost" data-demo="gap">${t('Non-existent DST time', 'وقت DST غير موجود')}</button><button class="btn btn-sm btn-ghost" data-demo="reset">${t('Reset', 'إعادة')}</button></div></div>
      <div id="st-dtp">${dtPanelHtml(st)}</div>
      <div id="st-sch-sum"></div>
      <div class="field"><span class="label">${t('Pre-flight checks', 'فحوصات ما قبل النشر')}</span>${pfList(pf)}</div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('calendar', 16)}<span id="st-ok-l"></span></button>`,
    onMount: (el, close) => {
      const okb = $('[data-ok]', el);
      const paint = () => {
        $('#st-dtp', el).innerHTML = dtPanelHtml(st);
        const errs = dtErrors(st); const n = sel.size;
        $('#st-sch-sum', el).innerHTML = n ? `<div class="st-jobs-prev"><b>${t(`Creates ${n} publishing job(s)`, `سيُنشئ ${P.fmt.num(n)} مهمة نشر`)}</b> ${[...sel].map((id) => `<span class="st-chip">${pm(accProviderOf(id), 'sm')}${esc(acct(id).handle)}</span>`).join('')}</div>` : `<div class="muted">${t('Select at least one account.', 'اختر حساباً واحداً على الأقل.')}</div>`;
        $('#st-ok-l', el).textContent = t(`Schedule ${n} job(s)`, `جدولة ${P.fmt.num(n)} مهمة`);
        const bad = !n || errs.length || pfErr; okb.setAttribute('aria-disabled', String(!!bad)); okb.style.opacity = bad ? '.45' : ''; okb.title = bad ? (pfErr ? t('Fix the pre-flight errors first', 'أصلح أخطاء الفحص أولاً') : errs[0] || t('Select an account', 'اختر حساباً')) : '';
      };
      paint(); wireDT(el, st, paint);
      el.addEventListener('change', (ev) => { const c = ev.target.closest && ev.target.closest('[data-acc]'); if (c) { c.checked ? sel.add(c.dataset.acc) : sel.delete(c.dataset.acc); paint(); } });
      el.addEventListener('click', (ev) => {
        const d = ev.target.closest('[data-demo]'); if (!d) return;
        const k = d.dataset.demo;
        if (k === 'amb') { st.tz = 'America/New_York'; st.iso = localToUtc(2027, 11, 7, 1, 30, st.tz).candidates[0]; st.choice = null; st.demo = 'amb'; }
        else if (k === 'gap') { st.tz = 'America/New_York'; st.iso = localToUtc(2027, 3, 14, 2, 30, st.tz).candidates[0]; st.choice = null; st.demo = 'gap'; }
        else { st.tz = tz0; st.iso = iso; st.choice = null; st.demo = null; }
        $('#st-when', el).innerHTML = dtCtl(st); P.enhance($('#st-when', el)); paint();
      });
      okb.addEventListener('click', () => {
        if (okb.getAttribute('aria-disabled') === 'true') { P.toast(okb.title || t('Complete the form first', 'أكمل النموذج أولاً'), { tone: 'amber', icon: 'alert' }); return; }
        const f = dtFinal(st); const made = createJobs(p, [...sel], f, st.tz); close();
        P.toast(t(`Scheduled — ${made.length} job(s) created for ${fwhen(f, st.tz)} (${gmt(f, st.tz)})`, `تمت الجدولة — أُنشئت ${P.fmt.num(made.length)} مهمة لـ ${fwhen(f, st.tz)} (${gmt(f, st.tz)})`), { icon: 'calendar' });
        if ($('#st-ed')) { edPaint(); } else rerender();
      });
    },
  });
  return m;
}

/* =========================================================
   /studio/calendar
   ========================================================= */
const aggStatus = (jobs) => { const s = jobs.map((j) => j.status); for (const k of ['Reconciliation Required', 'Failed', 'Publishing', 'Retrying', 'Scheduled', 'Published']) if (s.includes(k)) return k; return s[0]; };
function calEntries(cb, statuses) {
  const map = new Map();
  D.jobs.forEach((j) => {
    const p = post(j.post); if (!p || j.status === 'Cancelled') return;
    if (cb !== 'all' && p.brand !== cb) return; if (statuses.length && !statuses.includes(p.status)) return;
    const key = `${p.id}|${j.at}|${j.tz}`; if (!map.has(key)) map.set(key, { post: p, at: j.at, tz: j.tz, jobs: [] }); map.get(key).jobs.push(j);
  });
  return [...map.values()].map((en) => ({ ...en, status: aggStatus(en.jobs), day: wall(en.at, en.tz).key, hm: wall(en.at, en.tz).hm, locked: en.jobs.some((j) => j.status !== 'Scheduled') }));
}
const wsOf = () => (P.state.lang === 'ar' ? 6 : 0);
const dowOf = (key) => new Date(key + 'T00:00:00Z').getUTCDay();
const startOfWeek = (key) => addDays(key, -((dowOf(key) - wsOf() + 7) % 7));
function evHtml(en, i, compact) {
  const col = sc(en.status);
  const locked = en.locked; const provs = en.jobs.map((j) => accProviderOf(j.account));
  return `<div class="st-ev ${compact ? 'compact' : ''}" style="--sc:var(--${col})" ${locked ? '' : 'draggable="true"'} data-ev="${i}" data-locked="${locked}">
    <div class="st-ev-top"><b class="num">${ftime(en.at, en.tz)}</b>${pmRow(provs, 'xs')}${locked ? `<span class="st-lock" title="${esc(t('Locked: already sending or finished', 'مقفل: قيد الإرسال أو انتهى'))}">${ic('lock', 11)}</span>` : ''}</div>
    <a class="st-ev-t" href="#/studio/posts/${en.post.id}" title="${esc(pTitle(en.post))}">${esc(pTitle(en.post))}</a>
    <div class="st-ev-b"><span class="st-tz" title="${esc(en.tz)}">${esc(compact ? gmt(en.at, en.tz) : tzTag(en.at, en.tz))}</span>${compact ? '' : P.ui.status(en.status)}</div>
    ${locked ? '' : `<button class="st-ev-act" data-resched="${i}" aria-label="${esc(t('Reschedule…', 'إعادة جدولة…') + ' ' + pTitle(en.post))}" title="${esc(t('Reschedule…', 'إعادة جدولة…'))}">${ic('clock', 13)}<span>${t('Reschedule…', 'إعادة جدولة…')}</span></button>`}</div>`;
}
function calendarRender(params, q) {
  seed(); const cb = curBrand(q); const view = q.view === 'month' ? 'month' : 'week'; const statuses = csv(q.status);
  const anchor = /^\d{4}-\d\d-\d\d$/.test(q.d || '') ? q.d : '2026-12-10'; const today = wall(NOW().toISOString(), 'Africa/Cairo').key;
  const entries = calEntries(cb, statuses); X.calEntries = entries;
  const byDay = {}; entries.forEach((en, i) => { (byDay[en.day] ||= []).push(i); });
  Object.values(byDay).forEach((a) => a.sort((x, y) => entries[x].hm.localeCompare(entries[y].hm)));
  let days = [], title = '';
  if (view === 'week') { const s = startOfWeek(anchor); days = Array.from({ length: 7 }, (_, i) => addDays(s, i)); title = `${fkey(days[0])} – ${fkey(days[6], { month: 'short', day: 'numeric', year: 'numeric' })}`; }
  else { const first = anchor.slice(0, 8) + '01'; const s = startOfWeek(first); days = Array.from({ length: 42 }, (_, i) => addDays(s, i)); title = fkey(first, { month: 'long', year: 'numeric' }); }
  const dow = days.slice(0, 7).map((k) => fkey(k, { weekday: 'short' }));
  const cell = (k) => {
    const idx = byDay[k] || []; const out = view === 'month' && k.slice(0, 7) !== anchor.slice(0, 7); const isToday = k === today;
    const shown = view === 'month' ? idx.slice(0, 3) : idx;
    return `<div class="st-day ${out ? 'out' : ''} ${isToday ? 'today' : ''}" data-day="${k}" role="group" aria-label="${esc(fkey(k, { weekday: 'long', month: 'long', day: 'numeric' }))}, ${P.fmt.num(idx.length)} ${t('posts', 'منشورات')}">
      <div class="st-day-h">${view === 'week' ? `<span class="muted">${esc(fkey(k, { weekday: 'short' }))}</span>` : ''}<b class="num">${P.fmt.num(+k.slice(8))}</b>${isToday ? `<span class="badge b-dark">${t('Today', 'اليوم')}</span>` : ''}</div>
      <div class="st-day-b">${shown.map((i) => evHtml(entries[i], i, view === 'month')).join('')}${idx.length > shown.length ? `<a class="st-more" href="#/studio/calendar?view=week&d=${k}">+${idx.length - shown.length} ${t('more', 'أخرى')}</a>` : ''}</div></div>`;
  };
  const tray = D.posts.filter((p) => p.status === 'Approved' && !jobsOf(p.id).some((j) => JOB_OPEN.includes(j.status)) && (cb === 'all' || p.brand === cb));
  const stOpts = D.contentStates.map((s) => [s, s, D.statusMeta[s].ar]);
  const nav = (n) => { const a = view === 'week' ? addDays(anchor, 7 * n) : (() => { const d = new Date(anchor.slice(0, 8) + '01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); })(); return a; };
  const legend = ['Scheduled', 'Publishing', 'Published', 'Failed', 'Reconciliation Required'].map((s) => `<span class="st-lg" style="--sc:var(--${sc(s)})">${esc(t(s, D.statusMeta[s].ar))}</span>`).join('');
  return `${P.ui.pageHead(t('Content calendar', 'تقويم المحتوى'), t('Posts by publish time, shown in each account’s local time. Drag to reschedule — or use “Reschedule…”.', 'المنشورات حسب وقت النشر بتوقيت كل حساب. اسحب لإعادة الجدولة — أو استخدم "إعادة جدولة…".'), `${P.ui.stateSwitcher('st-cal')}<button class="btn btn-dark" data-new-post ${gate('content')}>${ic('plus', 16)}${t('New post', 'منشور جديد')}</button>`)}
    <div id="st-cal"><div class="st-toolbar wrap">${brandSeg(cb)}<div class="x-multiselect st-statussel" data-name="status" data-options='${attr(stOpts)}' data-value='${attr(statuses)}' data-placeholder='${attr(['All statuses', 'كل الحالات'])}'></div></div>
    <div class="st-cal-layout"><section class="card st-cal-card" aria-label="${t('Calendar', 'التقويم')}">
      <div class="card-head"><div class="row"><button class="btn btn-sm btn-icon" data-nav="${nav(-1)}" aria-label="${t('Previous', 'السابق')}">${ic('chevLeft', 16, 'class="flip"')}</button><button class="btn btn-sm" data-nav="${today}">${t('Today', 'اليوم')}</button><button class="btn btn-sm btn-icon" data-nav="${nav(1)}" aria-label="${t('Next', 'التالي')}">${ic('chevRight', 16, 'class="flip"')}</button><h2 class="h2" aria-live="polite" style="margin-inline-start:6px">${esc(title)}</h2></div>${P.ui.seg([['week', t('Week', 'أسبوع')], ['month', t('Month', 'شهر')]], view, 'view')}</div>
      <div class="st-legend-row">${legend}<span class="muted" style="font-size:12px">${ic('lock', 11)} ${t('locked once sending', 'مقفل عند الإرسال')}</span></div>
      <div class="st-cal ${view}" role="group"><div class="st-dow" aria-hidden="true">${dow.map((d) => `<span>${esc(d)}</span>`).join('')}</div><div class="st-grid">${days.map(cell).join('')}</div></div></section>
    <aside class="card st-tray" aria-labelledby="st-tray-h" data-tray><div class="card-head"><div><h2 class="h3" id="st-tray-h">${t('Approved · unscheduled', 'معتمد · غير مجدول')}</h2><div class="sub">${t('Drag onto a day, or schedule from the button.', 'اسحب إلى يوم أو جدول بالزر.')}</div></div><span class="badge b-green">${P.fmt.num(tray.length)}</span></div>
      <div class="stack" style="--gap:8px">${tray.length ? tray.map((p) => `<div class="st-tray-i" draggable="true" data-tray-post="${p.id}">${ic('drag', 14, 'class="muted"')}<div style="flex:1;min-width:0"><div class="st-trunc"><b>${esc(pTitle(p))}</b></div><div class="row" style="gap:6px;font-size:12px">${bDot(p.brand)}<span class="muted">${esc(bName(p.brand))}</span>${pmRow(p.channels, 'xs')}</div></div><button class="btn btn-sm" data-sched-post="${p.id}" ${gate('publish')}>${t('Schedule…', 'جدولة…')}</button></div>`).join('') : P.ui.empty(t('All approved posts are scheduled', 'كل المنشورات المعتمدة مجدولة'), '', '', 'stCheckC')}</div></aside></div></div>`;
}
function dropMove(entry, day) {
  if (entry.day === day) return;
  const newIsos = []; let problem = null;
  entry.jobs.forEach((j) => { const w = wall(j.at, j.tz); const r = localToUtc(+day.slice(0, 4), +day.slice(5, 7), +day.slice(8, 10), w.hh, w.mm, j.tz); if (r.status !== 'ok') problem = r; newIsos.push(r.candidates[0]); });
  if (problem) { rescheduleDialog(entry.jobs, newIsos[0]); return; }
  if (newIsos.some((i) => new Date(i) <= NOW())) { P.toast(t('Can’t move a post into the past.', 'لا يمكن نقل منشور إلى الماضي.'), { tone: 'amber', icon: 'alert' }); return; }
  const undo = applyReschedule(entry.jobs, newIsos);
  undoToast(t(`Moved to ${fkey(day)} at ${ftime(newIsos[0], entry.tz)} (${gmt(newIsos[0], entry.tz)})`, `نُقل إلى ${fkey(day)} الساعة ${ftime(newIsos[0], entry.tz)} (${gmt(newIsos[0], entry.tz)})`), () => { undo(); P.toast(t('Move undone', 'تم التراجع عن النقل')); rerender(); });
  rerender();
}
function calendarMount(root, params, q) {
  wireCommon(root);
  const get = () => P.query();
  root.addEventListener('change', (e) => {
    const s = e.target.closest && e.target.closest('[data-seg="view"]'); if (s) { setQ({ view: e.detail }); return; }
    const c = e.target.closest && e.target.closest('[data-name="status"]'); if (c && e instanceof CustomEvent && Array.isArray(e.detail)) { X.refocus = 'status'; setQ({ status: e.detail.join(',') }); }
  });
  P.on(root, 'click', '[data-nav]', (e, b) => setQ({ d: b.dataset.nav }));
  P.on(root, 'click', '[data-resched]', (e, b) => { const en = X.calEntries[+b.dataset.resched]; if (en) rescheduleDialog(en.jobs); });
  P.on(root, 'click', '[data-sched-post]', (e, b) => scheduleModal(post(b.dataset.schedPost)));
  P.on(root, 'click', '[data-new-post]', () => { if (can('content')) newPostModal({ brandId: curBrand(get()) }); });
  let over = null;
  root.addEventListener('dragstart', (e) => { const ev = e.target.closest && e.target.closest('[data-ev][draggable="true"]'); const tr = e.target.closest && e.target.closest('[data-tray-post]'); if (ev) { e.dataTransfer.setData('text/plain', 'ev:' + ev.dataset.ev); e.dataTransfer.effectAllowed = 'move'; ev.classList.add('dragging'); } else if (tr) { e.dataTransfer.setData('text/plain', 'tray:' + tr.dataset.trayPost); e.dataTransfer.effectAllowed = 'move'; tr.classList.add('dragging'); } });
  root.addEventListener('dragend', () => { $$('.dragging', root).forEach((x) => x.classList.remove('dragging')); $$('.st-day.drop', root).forEach((x) => x.classList.remove('drop')); });
  root.addEventListener('dragover', (e) => { const d = e.target.closest && e.target.closest('[data-day]'); if (!d) return; e.preventDefault(); if (over !== d) { over && over.classList.remove('drop'); d.classList.add('drop'); over = d; } });
  root.addEventListener('drop', (e) => {
    const d = e.target.closest && e.target.closest('[data-day]'); if (!d) return; e.preventDefault(); d.classList.remove('drop');
    const [k, id] = (e.dataTransfer.getData('text/plain') || '').split(':');
    if (k === 'ev') { const en = X.calEntries[+id]; en && dropMove(en, d.dataset.day); }
    else if (k === 'tray') { const p = post(id); if (p) { if (can('publish')) scheduleModal(p, { date: d.dataset.day }); else P.toast(L(NEED.publish), { tone: 'amber', icon: 'lock' }); } }
  });
  if (X.refocus) { const f = $(`[data-name="${X.refocus}"] button, [data-name="${X.refocus}"] [tabindex]`, root); f && f.focus(); X.refocus = null; }
}

/* =========================================================
   /studio/ideas  (monthly content plan board)
   ========================================================= */
function monthCols(m) {
  const [y, mo] = m.split('-').map(Number); const last = new Date(Date.UTC(y, mo, 0)).getUTCDate(); const cols = [{ id: 'none', start: null, end: null, label: ['Unplanned', 'غير مخطط'] }];
  for (let i = 0, s = 1; s <= last; i++, s += 7) { const e = Math.min(last, s + 6); const pad = (n) => String(n).padStart(2, '0'); cols.push({ id: 'w' + (i + 1), start: `${m}-${pad(s)}`, end: `${m}-${pad(e)}`, label: [`Week ${i + 1}`, `الأسبوع ${i + 1}`] }); }
  return cols;
}
const colOfIdea = (i, cols) => (!i.date ? cols[0] : cols.find((c) => c.start && i.date >= c.start && i.date <= c.end) || null);
function ideaCard(i, cols) {
  const conv = i.status === 'converted';
  return `<article class="task-card st-idea" ${conv ? '' : 'draggable="true"'} data-idea="${i.id}" data-conv="${conv}">
    <div class="row between" style="align-items:flex-start"><b style="line-height:1.3">${esc(L(i.title))}</b>${conv ? '' : `<button class="btn btn-ghost btn-icon btn-sm" data-idea-menu="${i.id}" aria-haspopup="menu" aria-label="${esc(t('Idea actions', 'إجراءات الفكرة'))}">${ic('more', 16)}</button>`}</div>
    <div class="row wrap" style="gap:6px">${bDot(i.brand)}<span class="muted" style="font-size:12.5px">${esc(bName(i.brand))}</span>${pmRow(i.channels, 'xs')}<span class="tag">${esc(L(i.pillar))}</span></div>
    <div class="row between"><span class="muted" style="font-size:12.5px">${i.date ? ic('calendar', 12) + ' ' + fkey(i.date) : t('No date yet', 'بلا تاريخ بعد')}</span>${P.ui.avatar(i.owner, 'sm')}</div>
    ${conv ? `<a class="btn btn-sm" href="#/studio/posts/${i.postId}">${ic('check', 14)}${t('Converted — open post', 'تم التحويل — فتح المنشور')}</a>` : `<button class="btn btn-sm btn-dark" data-convert="${i.id}" ${gate('content')}>${ic('arrowRight', 14, 'class="flip"')}${t('Convert to post', 'تحويل إلى منشور')}</button>`}</article>`;
}
function ideasRender(params, q) {
  seed(); const cb = curBrand(q); const m = /^\d{4}-\d\d$/.test(q.m || '') ? q.m : '2026-12'; const cols = monthCols(m);
  const list = X.ideas.filter((i) => cb === 'all' || i.brand === cb);
  const inMonth = list.filter((i) => colOfIdea(i, cols)); const other = list.length - inMonth.length;
  const prev = new Date(m + '-01T00:00:00Z'); prev.setUTCMonth(prev.getUTCMonth() - 1); const next = new Date(m + '-01T00:00:00Z'); next.setUTCMonth(next.getUTCMonth() + 1);
  const conv = inMonth.filter((i) => i.status === 'converted').length;
  const board = cols.map((c) => { const items = inMonth.filter((i) => colOfIdea(i, cols) === c);
    return `<section class="column st-col" data-col="${c.id}" aria-label="${esc(L(c.label))}"><div class="column-head"><span>${esc(L(c.label))}${c.start ? `<span class="muted" style="font-weight:400"> · ${fkey(c.start)}–${fkey(c.end, { day: 'numeric' })}</span>` : ''}</span><span class="badge">${P.fmt.num(items.length)}</span></div>
      ${items.map((i) => ideaCard(i, cols)).join('') || `<div class="muted st-col-empty">${t('Drop ideas here', 'أسقط الأفكار هنا')}</div>`}
      <form class="st-qa" data-qa="${c.id}"><input class="input" aria-label="${esc(t('Quick add idea to', 'إضافة سريعة إلى') + ' ' + L(c.label))}" placeholder="${esc(t('+ Add idea', '+ إضافة فكرة'))}" autocomplete="off"></form></section>`; }).join('');
  return `${P.ui.pageHead(t('Ideas & monthly plan', 'الأفكار والخطة الشهرية'), t('Capture ideas, plan them into weeks, then convert the best into posts.', 'دوّن الأفكار وخطّطها في أسابيع ثم حوّل الأفضل إلى منشورات.'), P.ui.stateSwitcher('st-ideas'))}
    <div id="st-ideas"><div class="st-toolbar wrap">${brandSeg(cb)}<div class="row"><button class="btn btn-sm btn-icon" data-month="${prev.toISOString().slice(0, 7)}" aria-label="${t('Previous month', 'الشهر السابق')}">${ic('chevLeft', 16, 'class="flip"')}</button><b style="min-width:120px;text-align:center" aria-live="polite">${esc(fkey(m + '-01', { month: 'long', year: 'numeric' }))}</b><button class="btn btn-sm btn-icon" data-month="${next.toISOString().slice(0, 7)}" aria-label="${t('Next month', 'الشهر التالي')}">${ic('chevRight', 16, 'class="flip"')}</button></div>
      <span class="muted">${P.fmt.num(inMonth.length)} ${t('ideas', 'أفكار')} · ${P.fmt.num(conv)} ${t('converted', 'محوّلة')}${other ? ` · ${P.fmt.num(other)} ${t('in other months', 'في أشهر أخرى')}` : ''}</span></div>
      <form class="card st-quick" data-quick><span class="ico">${ic('sparkles', 18)}</span><input class="input" id="st-quick" aria-label="${t('Quick add idea', 'إضافة فكرة سريعة')}" placeholder="${esc(t('Quick add an idea — type and press Enter…', 'أضف فكرة سريعاً — اكتب واضغط Enter…'))}" autocomplete="off"><button class="btn btn-dark" type="submit">${ic('plus', 16)}${t('Add', 'إضافة')}</button></form>
      <div class="board st-board" role="group" aria-label="${t('Monthly plan board', 'لوحة الخطة الشهرية')}">${board}</div></div>`;
}
function ideasMount(root, params, q) {
  wireCommon(root); const cols = monthCols(/^\d{4}-\d\d$/.test(q.m || '') ? q.m : '2026-12');
  const addIdea = (title, col) => { const cb = curBrand(P.query()); X.ideas.push({ id: 'i' + (maxNum(X.ideas, 'i') + 1), title: [title, title], brand: cb === 'all' ? D.brands[0].id : cb, channels: ['instagram'], pillar: ['New', 'جديد'], date: col && col.start ? col.start : null, owner: D.me().id }); P.toast(t('Idea added', 'تمت إضافة الفكرة'), { icon: 'sparkles' }); keep(); };
  const moveTo = (id, col) => { const i = X.ideas.find((x) => x.id === id); if (!i) return; i.date = col.start; P.toast(t(`Moved to ${L(col.label)}`, `نُقلت إلى ${L(col.label)}`), { icon: 'stMove' }); keep(); };
  P.on(root, 'click', '[data-month]', (e, b) => setQ({ m: b.dataset.month }));
  root.addEventListener('submit', (e) => {
    const f = e.target; e.preventDefault();
    if (f.matches('[data-quick]')) { const v = $('input', f).value.trim(); if (v) addIdea(v, null); }
    else if (f.matches('[data-qa]')) { const v = $('input', f).value.trim(); if (v) addIdea(v, cols.find((c) => c.id === f.dataset.qa)); }
  });
  P.on(root, 'click', '[data-convert]', (e, b) => {
    if (!can('content')) return; const i = X.ideas.find((x) => x.id === b.dataset.convert);
    const p = createPost({ brandId: i.brand, title: i.title, channels: i.channels, owner: i.owner, due: i.date }); i.status = 'converted'; i.postId = p.id;
    P.toast(t('Converted to a draft post', 'تم التحويل إلى مسودة منشور'), { icon: 'check', action: `<a class="btn btn-sm btn-ghost" style="color:inherit" href="#/studio/posts/${p.id}">${t('Open', 'فتح')}</a>` }); keep();
  });
  P.on(root, 'click', '[data-idea-menu]', (e, b) => {
    const id = b.dataset.ideaMenu;
    P.popover(b, `<div class="eyebrow" style="padding:6px 10px">${t('Move to…', 'نقل إلى…')}</div>${cols.map((c) => `<button class="menu-item" data-mv="${c.id}">${ic('stMove', 15)}${esc(L(c.label))}${c.start ? ` · ${fkey(c.start)}` : ''}</button>`).join('')}<div class="divider" style="margin:6px 0"></div><button class="menu-item" data-del style="color:var(--red)">${ic('trash', 15)}${t('Delete idea', 'حذف الفكرة')}</button>`, {
      onMount: (el, close) => P.on(el, 'click', 'button', (ev, btn) => { close(); if (btn.dataset.mv) moveTo(id, cols.find((c) => c.id === btn.dataset.mv)); else if (btn.hasAttribute('data-del')) { X.ideas = X.ideas.filter((x) => x.id !== id); P.toast(t('Idea deleted', 'تم حذف الفكرة'), { icon: 'trash' }); keep(); } }),
    });
  });
  let over = null;
  root.addEventListener('dragstart', (e) => { const c = e.target.closest && e.target.closest('[data-idea][draggable="true"]'); if (c) { e.dataTransfer.setData('text/plain', 'idea:' + c.dataset.idea); e.target.classList.add('dragging'); } });
  root.addEventListener('dragend', () => { $$('.dragging', root).forEach((x) => x.classList.remove('dragging')); $$('.column.drop', root).forEach((x) => x.classList.remove('drop')); });
  root.addEventListener('dragover', (e) => { const c = e.target.closest && e.target.closest('[data-col]'); if (!c) return; e.preventDefault(); if (over !== c) { over && over.classList.remove('drop'); c.classList.add('drop'); over = c; } });
  root.addEventListener('drop', (e) => { const c = e.target.closest && e.target.closest('[data-col]'); if (!c) return; e.preventDefault(); c.classList.remove('drop'); const [k, id] = (e.dataTransfer.getData('text/plain') || '').split(':'); if (k === 'idea') moveTo(id, cols.find((x) => x.id === c.dataset.col)); });
}

/* =========================================================
   /studio/posts/:id  — post editor
   ========================================================= */
const EDITABLE = ['Draft', 'In Production'];
const isEd = (p) => EDITABLE.includes(p.status) && can('content');
const metaEd = (p) => can('content') && !['Published', 'Cancelled', 'Publishing'].includes(p.status);
const clone = (o) => JSON.parse(JSON.stringify(o));
const dis = (ok) => (ok ? '' : 'data-disabled="true"');
const ndis = (ok) => (ok ? '' : 'disabled');
function getVariant(p, pr) { const e = ext(p.id); return (e.variants[pr] ||= { override: false, caption: [p.caption[0], p.caption[1]], media: null }); }
const targetProvs = (p) => { const e = ext(p.id); const ps = [...new Set(e.targets.map(accProviderOf).filter(Boolean))]; return ps.length ? ps : p.channels.slice(); };
const logEv = (p, kind, en, ar) => ext(p.id).events.unshift({ at: nowIso(), who: D.me().id, kind, text: [en, ar] });
const touch = (p) => { ext(p.id).savedAt = nowIso(); const s = $('#st-saved'); if (s) s.innerHTML = savedHtml(p); };
const savedHtml = (p) => { const e = ext(p.id); return e.savedAt ? `${ic('check', 12)} ${t('Saved just now', 'تم الحفظ للتو')}` : `<span class="muted">${t('All changes saved', 'كل التغييرات محفوظة')}</span>`; };

function edRender(params) {
  seed(); const p = post(params.id);
  if (!p) return pageErr('st-ed', t('Post not found', 'المنشور غير موجود'), esc(params.id));
  if (X.edPost !== p.id) { X.edPost = p.id; X.edTab = 'common'; X.prevCh = null; X.prevVer = null; X.diff = null; }
  ext(p.id);
  const sh = (n, cls = '') => `<section class="card ${cls}" id="st-card-${n}" aria-labelledby="st-h-${n}"><div id="st-r-${n}">${REG[n](p)}</div></section>`;
  return `<div id="st-ed"><div id="st-r-head">${rHead(p)}</div><div id="st-r-flow">${rFlow(p)}</div><div id="st-r-lock">${rLock(p)}</div>
    <div class="st-ed-grid"><div class="st-ed-main">
      ${sh('brief')}
      <section class="card" id="st-card-content" aria-labelledby="st-h-content"><div id="st-r-ctop">${rCTop(p)}</div><div id="st-r-counts">${rCounts(p)}</div><div id="st-r-editor">${rEditor(p)}</div><div id="st-r-media">${rMedia(p)}</div></section>
      ${sh('targets')}${sh('jobs')}
    </div><aside class="st-ed-side">${sh('prev', 'st-sticky-card')}${sh('ver')}${sh('act')}</aside></div></div>`;
}
const REG = { head: (p) => rHead(p), flow: (p) => rFlow(p), lock: (p) => rLock(p), brief: (p) => rBrief(p), ctop: (p) => rCTop(p), counts: (p) => rCounts(p), editor: (p) => rEditor(p), media: (p) => rMedia(p), targets: (p) => rTargets(p), jobs: (p) => rJobs(p), prev: (p) => rPrev(p), ver: (p) => rVer(p), act: (p) => rAct(p) };
function edPaint(names) {
  const p = post(X.edPost); if (!p) return;
  (names || Object.keys(REG)).forEach((n) => { const el = $('#st-r-' + n); if (!el) return; el.innerHTML = REG[n](p); P.enhance(el); });
}

/* ---- header + workflow actions ---- */
function actionsFor(p) {
  const e = ext(p.id); const s = p.status; const b = [];
  const dk = (act, label, icon, perm, extra = '') => `<button class="btn btn-dark" data-act="${act}" ${perm ? gate(perm) : ''} ${extra}>${icon ? ic(icon, 16) : ''}${label}</button>`;
  const gh = (act, label, icon, perm, extra = '') => `<button class="btn" data-act="${act}" ${perm ? gate(perm) : ''} ${extra}>${icon ? ic(icon, 16) : ''}${label}</button>`;
  if (s === 'Draft') b.push(gh('start', t('Start production', 'بدء الإنتاج'), 'play', 'content'), dk('submit', t('Submit for review', 'إرسال للمراجعة'), 'send', 'content'));
  if (s === 'In Production') b.push(dk('submit', t('Submit for review', 'إرسال للمراجعة'), 'send', 'content'));
  if (s === 'In Review') {
    const st = stageOf(p);
    if (st === 'qa') b.push(gh('changes', t('Request changes', 'طلب تعديلات'), 'edit', 'qa'), dk('qa', t('Approve QA', 'اعتماد الجودة'), 'check', 'qa'));
    else if (st === 'marketing') b.push(gh('changes', t('Request changes', 'طلب تعديلات'), 'edit', 'approve'), dk('mkt', t('Approve (Marketing)', 'اعتماد (التسويق)'), 'approve', 'approve'));
    else if (st === 'client') b.push(gh('changes', t('Client requested changes', 'العميل طلب تعديلات'), 'edit', 'approve'), dk('client', t('Record client approval', 'تسجيل موافقة العميل'), 'approve', 'approve'));
  }
  if (s === 'Changes Requested') b.push(dk('resume', t(`Start revision (v${p.version + 1})`, `بدء مراجعة (v${p.version + 1})`), 'edit', 'content'));
  if (s === 'Approved') b.push(gh('edit-new', t('Edit (new version)…', 'تعديل (نسخة جديدة)…'), 'edit', 'content'), dk('schedule', t('Schedule…', 'جدولة…'), 'calendar', 'publish'));
  if (s === 'Scheduled') b.push(gh('edit-new', t('Edit (new version)…', 'تعديل (نسخة جديدة)…'), 'edit', 'content'), gh('resched', t('Reschedule…', 'إعادة جدولة…'), 'clock', 'publish'), gh('unschedule', t('Cancel schedule', 'إلغاء الجدولة'), 'x', 'publish'));
  if (s === 'Publishing') b.push(`<button class="btn" aria-disabled="true" title="${esc(t('Locked while the provider call is in progress', 'مقفل أثناء استدعاء المزود'))}">${ic('lock', 16)}${t('Sending…', 'قيد الإرسال…')}</button>`);
  if (s === 'Published') b.push(gh('dup', t('Duplicate as new draft', 'نسخ كمسودة جديدة'), 'copy', 'content'));
  if (s === 'Failed') b.push(gh('edit-new', t('Edit (new version)…', 'تعديل (نسخة جديدة)…'), 'edit', 'content'), `<a class="btn btn-dark" href="#/studio/queue?focus=${(jobsOf(p.id).find((j) => ['Failed', 'Reconciliation Required'].includes(j.status)) || {}).id || ''}">${ic('bolt', 16)}${t('Open in queue', 'فتح في الطابور')}</a>`);
  if (s === 'Cancelled') b.push(gh('reopen', t('Reopen as draft', 'إعادة فتح كمسودة'), 'refresh', 'content'));
  return b.join('');
}
function rHead(p) {
  const status = p.status;
  return `<div class="page-head"><div style="min-width:0"><div class="crumbs"><a href="#/studio/dashboard">${t('Studio', 'الاستوديو')}</a><span>/</span><span>${t('Posts', 'المنشورات')}</span><span>/</span><span class="mono">${esc(p.id)}</span></div>
    <h1 id="st-h-title" class="st-trunc-2">${esc(pTitle(p))}</h1><div class="row wrap" style="margin-top:8px;gap:8px">${stBadge(status)}<span class="badge b-gray">v${p.version}${EDITABLE.includes(status) ? ' · ' + t('working', 'قيد العمل') : ' · ' + t('frozen', 'مجمّدة')}</span><span class="st-chip">${bDot(p.brand)}${esc(bName(p.brand))}</span>${pmRow(targetProvs(p))}<span class="st-saved" id="st-saved" aria-live="polite">${savedHtml(p)}</span></div></div>
    <div class="row wrap"><button class="btn btn-ghost" data-act="switch" aria-haspopup="menu">${ic('list', 16)}${t('All posts', 'كل المنشورات')}</button>${actionsFor(p)}<button class="btn btn-ghost btn-icon" data-act="more" aria-haspopup="menu" aria-label="${t('More actions', 'المزيد')}">${ic('more', 18)}</button></div></div>`;
}
function rLock(p) {
  const s = p.status; const e = ext(p.id); const n = jobsOf(p.id).filter((j) => ['Scheduled', 'Retrying'].includes(j.status)).length;
  const bn = (cls, icon, body, act = '') => `<div class="banner ${cls}" role="note">${ic(icon, 18)}<div style="flex:1">${body}</div>${act}</div>`;
  if (s === 'In Review') return bn('info', 'lock', `<b>${t(`Version v${p.version} is frozen while under review.`, `النسخة v${p.version} مجمّدة أثناء المراجعة.`)}</b> ${t('Reviewers see exactly what you submitted. Withdraw it to edit.', 'يرى المراجعون ما أرسلته بالضبط. اسحبها للتعديل.')}`, `<button class="btn btn-sm" data-act="withdraw" ${gate('content')}>${t('Withdraw from review', 'سحب من المراجعة')}</button>`);
  if (s === 'Changes Requested') return bn('warn', 'edit', `<b>${t('Changes requested', 'مطلوب تعديلات')}</b>${e.feedback ? `<div style="margin-top:2px;color:var(--ink-2)">“${esc(L(e.feedback.text))}” — ${esc(uname(e.feedback.by))}</div>` : ''}`, `<button class="btn btn-sm btn-dark" data-act="resume" ${gate('content')}>${t(`Start revision v${p.version + 1}`, `بدء المراجعة v${p.version + 1}`)}</button>`);
  if (s === 'Approved') return bn('success', 'stCheckC', `<b>${t(`Approved v${p.version} is frozen.`, `النسخة المعتمدة v${p.version} مجمّدة.`)}</b> ${t('Editing creates a new version that needs fresh approval.', 'التعديل ينشئ نسخة جديدة تحتاج موافقة جديدة.')}`, `<button class="btn btn-sm" data-act="edit-new" ${gate('content')}>${t('Edit…', 'تعديل…')}</button>`);
  if (s === 'Scheduled') return bn('warn', 'alert', `<b>${t(`Scheduled with ${n} pending job(s).`, `مجدول مع ${P.fmt.num(n)} مهمة معلّقة.`)}</b> ${t('A material edit invalidates pending schedules and requires fresh approval.', 'أي تعديل جوهري يُبطل الجداول المعلّقة ويتطلب موافقة جديدة.')}`, `<button class="btn btn-sm" data-act="edit-new" ${gate('content')}>${t('Edit…', 'تعديل…')}</button>`);
  if (s === 'Publishing') return bn('info', 'lock', `<b>${t('Publishing in progress.', 'النشر قيد التنفيذ.')}</b> ${t('Editing and rescheduling are locked until every target settles.', 'التعديل وإعادة الجدولة مقفلان حتى تستقر كل القنوات.')}`);
  if (s === 'Published') return bn('success', 'send', `<b>${t('Published.', 'تم النشر.')}</b> ${t('Published content is immutable here. Duplicate it to reuse the copy.', 'المحتوى المنشور لا يتغير هنا. انسخه لإعادة استخدام النص.')}`);
  if (s === 'Failed') return bn('danger', 'alert', `<b>${t('Publishing failed on at least one target.', 'فشل النشر على قناة واحدة على الأقل.')}</b> ${t('Fix the cause in the queue (reconnect, retry, reconcile) or edit the content as a new version.', 'عالج السبب في الطابور (إعادة ربط أو إعادة محاولة أو مطابقة) أو عدّل المحتوى كنسخة جديدة.')}`);
  if (s === 'Cancelled') return bn('', 'x', `<b>${t('This post is cancelled.', 'تم إلغاء هذا المنشور.')}</b> ${t('Kept for audit. Reopen it as a draft to continue.', 'محفوظ للتدقيق. أعد فتحه كمسودة للمتابعة.')}`);
  if (!can('content')) return bn('', 'lock', t('You have view-only access to content.', 'لديك صلاحية عرض فقط للمحتوى.'));
  return '';
}
function rFlow(p) {
  const cl = needClient(p); const e = ext(p.id); const s = p.status;
  const steps = [['draft', ['Draft', 'مسودة']], ['prod', ['Production', 'الإنتاج']], ['qa', ['QA', 'الجودة']], ['mkt', ['Marketing', 'التسويق']], ...(cl ? [['client', ['Client', 'العميل']]] : []), ['appr', ['Approved', 'معتمد']], ['sched', ['Scheduled', 'مجدول']], ['pub', ['Published', 'منشور']]];
  const idx = { Draft: 0, 'In Production': 1, Approved: steps.findIndex((x) => x[0] === 'appr'), Scheduled: steps.findIndex((x) => x[0] === 'sched'), Publishing: steps.findIndex((x) => x[0] === 'sched'), Failed: steps.findIndex((x) => x[0] === 'sched'), Published: steps.length };
  let cur;
  if (s === 'In Review' || s === 'Changes Requested') { const st = s === 'In Review' ? stageOf(p) : stagesOf(p).find((x) => e.review[x] === 'changes') || 'qa'; cur = steps.findIndex((x) => x[0] === ({ qa: 'qa', marketing: 'mkt', client: 'client' })[st]); }
  else cur = idx[s] ?? -1;
  const html = steps.map(([id, lab], i) => { let st = i < cur ? 'done' : i === cur ? 'cur' : 'todo'; if (s === 'Published') st = 'done'; if (i === cur && (s === 'Changes Requested' || s === 'Failed')) st = 'alert'; if (s === 'Cancelled') st = 'todo'; return `<li data-st="${st}" ${st === 'cur' || st === 'alert' ? 'aria-current="step"' : ''}><span class="n">${st === 'done' ? ic('check', 12) : st === 'alert' ? ic('alert', 12) : i + 1}</span><span class="l">${L(lab)}</span></li>`; }).join('');
  return `<ol class="st-flow" aria-label="${t('Workflow', 'مسار العمل')}">${html}</ol>`;
}

/* ---- brief ---- */
function rBrief(p) {
  const e = ext(p.id); const li = cli(); const ed = isEd(p), me = metaEd(p); const camps = D.campaigns.filter((c) => c.brand === p.brand);
  return `<div class="card-head"><div><h2 class="h3" id="st-h-brief">${t('Brief & details', 'الموجز والتفاصيل')}</h2><div class="sub">${t('Why this post exists and who owns it.', 'لماذا هذا المنشور ومن مسؤول عنه.')}</div></div></div>
  <div class="stack">${P.ui.field(t('Working title', 'عنوان العمل'), `<input class="input" id="st-title" data-st="title" value="${esc(L(p.title))}" ${ndis(me)}>`, { id: 'st-title' })}
  ${P.ui.field(t('Brief', 'الموجز'), `<textarea class="textarea" id="st-brief" data-st="brief" rows="3" ${ndis(me)}>${esc(e.brief[li])}</textarea>`, { id: 'st-brief', hint: t('Objective, tone, must-include and must-avoid.', 'الهدف والنبرة وما يجب ذكره وتجنبه.') })}
  <div class="form-grid">
    ${P.ui.field(t('Brand', 'العلامة'), xsel('brand', D.brands.map((b) => [b.id, b.name[0], b.name[1]]), p.brand, dis(ed && !jobsOf(p.id).length)))}
    ${P.ui.field(t('Campaign', 'الحملة'), xsel('campaign', [['', 'No campaign', 'بدون حملة'], ...camps.map((c) => [c.id, c.name[0], c.name[1]])], p.campaign || '', dis(me)))}
    ${P.ui.field(t('Owner', 'المسؤول'), `<div class="x-combobox" data-name="owner" data-source="users" data-value="${esc(p.owner || '')}" ${dis(me)}></div>`)}
    ${P.ui.field(t('Due date', 'تاريخ التسليم'), `<div class="x-date" data-name="due" data-value="${esc(p.due || '')}" ${dis(me)}></div>`)}
  </div></div>`;
}

/* ---- content: tabs, counters, editor, media ---- */
function rCTop(p) {
  const provs = targetProvs(p); const tab = provs.includes(X.edTab) || X.edTab === 'common' ? X.edTab : 'common'; X.edTab = tab;
  const li = cli();
  return `<div class="card-head"><div><h2 class="h3" id="st-h-content">${t('Content', 'المحتوى')}</h2><div class="sub">${t('One common source; override copy or media per platform when needed.', 'مصدر مشترك واحد؛ خصّص النص أو الوسائط لكل منصة عند الحاجة.')}</div></div>
    <div class="seg" role="group" aria-label="${t('Content language', 'لغة المحتوى')}" data-seg="cl"><button data-value="0" aria-pressed="${li === 0}">EN</button><button data-value="1" aria-pressed="${li === 1}">AR</button></div></div>
  <div class="tabs" role="tablist" aria-label="${t('Channel variants', 'نسخ القنوات')}"><button class="tab" role="tab" data-vtab="common" aria-selected="${tab === 'common'}">${t('Common', 'المشترك')}</button>${provs.map((pr) => { const v = ext(p.id).variants[pr]; return `<button class="tab st-vtab" role="tab" data-vtab="${pr}" aria-selected="${tab === pr}">${pm(pr, 'xs')}${esc(prov(pr).name)}${v && v.override ? `<span class="st-dotmark" title="${esc(t('Has overrides', 'به تخصيصات'))}"></span>` : ''}</button>`; }).join('')}</div>`;
}
function rCounts(p) {
  const li = cli(); const provs = targetProvs(p);
  const chips = provs.map((pr) => { const n = clen(effCaption(p, pr, li)), lim = LIMITS[pr] || 5000; const r = n / lim; const st = r > 1 ? 'over' : r > 0.9 ? 'warn' : 'ok'; return `<span class="st-count" data-st="${st}" ${X.edTab === pr ? 'data-active="true"' : ''} role="status" aria-label="${esc(prov(pr).name)}: ${n} / ${lim}">${pm(pr, 'xs')}<b class="num">${P.fmt.num(n)}</b><span class="muted">/ ${P.fmt.num(lim)}</span>${st === 'over' ? ic('alert', 13) : ''}</span>`; }).join('');
  return `<div class="st-counts" aria-label="${t('Character counters per channel', 'عدّاد الأحرف لكل قناة')}">${chips || `<span class="muted">${t('Choose target channels to see their limits.', 'اختر القنوات لعرض حدودها.')}</span>`}</div>`;
}
function rEditor(p) {
  const e = ext(p.id); const li = cli(); const ed = isEd(p); const tab = X.edTab;
  if (tab === 'common') return `<div class="field"><label class="label" id="st-cap-l">${t('Caption', 'النص')} <span class="muted">· ${t('common source', 'المصدر المشترك')} · ${li ? 'AR' : 'EN'}</span></label><div class="x-rich" data-name="caption" data-value="${esc(textToHtml(p.caption[li]))}" ${dis(ed)} aria-labelledby="st-cap-l"></div><div class="hint">${t('Used for every channel that has no override.', 'يُستخدم لكل قناة بلا تخصيص.')}</div></div>`;
  const v = getVariant(p, tab);
  return `<div class="stack"><label class="x-switch"><input type="checkbox" data-st-override="${tab}" ${v.override ? '' : 'checked'} ${ndis(ed)}> <span>${t('Use the common copy', 'استخدام النص المشترك')}</span></label>
    ${v.override ? `<div class="field"><label class="label" id="st-vcap-l">${t(`${prov(tab).name} caption`, `نص ${prov(tab).name}`)} <span class="muted">· ${t('override', 'تخصيص')} · ${li ? 'AR' : 'EN'}</span></label><div class="x-rich" data-name="vcaption" data-prov="${tab}" data-value="${esc(textToHtml(v.caption[li]))}" ${dis(ed)} aria-labelledby="st-vcap-l"></div><div class="hint">${t(`Limit for ${prov(tab).name}: ${P.fmt.num(LIMITS[tab] || 5000)} characters.`, `حد ${prov(tab).name}: ${P.fmt.num(LIMITS[tab] || 5000)} حرفاً.`)}</div></div>`
    : `<div class="card inset st-readonly"><div class="eyebrow">${t('Inherited from common', 'موروث من المشترك')}</div><div style="white-space:pre-wrap;margin-top:4px">${esc(p.caption[li]) || `<span class="muted">${t('The common caption is empty.', 'النص المشترك فارغ.')}</span>`}</div></div>`}</div>`;
}
function mediaIssue(pr, m) {
  if (!m) return '';
  const r = m.w / m.h;
  if (pr === 'instagram' && (r < 0.79 || r > 1.92)) return t('Instagram crops this ratio — use 4:5 to 1.91:1.', 'إنستغرام يقتص هذه النسبة — استخدم 4:5 حتى 1.91:1.');
  if (pr === 'tiktok' && m.kind !== 'video') return t('TikTok needs a vertical video.', 'تيك توك يتطلب فيديو عمودياً.');
  if (pr === 'linkedin' && m.kind === 'video' && m.h > m.w) return t('Vertical video is letterboxed on LinkedIn.', 'الفيديو العمودي يظهر بحواف على لينكدإن.');
  return '';
}
function rMedia(p) {
  const e = ext(p.id); const ed = isEd(p); const tab = X.edTab; const v = tab === 'common' ? null : getVariant(p, tab);
  const list = tab === 'common' ? p.media : v.media || p.media; const own = tab === 'common' || (v && v.override && v.media);
  const editableList = ed && own;
  const items = list.map((id) => { const m = med(id); if (!m) return ''; const iss = tab === 'common' ? '' : mediaIssue(tab, m); return `<figure class="st-mi">${thumb(m, { ratio: '1/1', ver: 'v' + (e.mediaVer[id] || m.versions) })}<figcaption><span class="st-trunc" title="${esc(m.name)}">${esc(m.name)}</span><span class="muted">${m.w}×${m.h}${m.duration ? ' · ' + fdur(m.duration) : ''}</span>${iss ? `<span class="st-warn">${ic('alert', 11)} ${iss}</span>` : ''}</figcaption>${editableList ? `<button class="st-mi-x" data-rm-media="${id}" aria-label="${esc(t('Remove', 'إزالة') + ' ' + m.name)}">${ic('x', 12)}</button>` : ''}</figure>`; }).join('');
  const heads = tab === 'common' ? [...new Set(targetProvs(p).flatMap((pr) => list.map((id) => mediaIssue(pr, med(id)) && `${prov(pr).name}: ${mediaIssue(pr, med(id))}`).filter(Boolean)))] : [];
  return `<div class="divider"></div><div class="row between wrap" style="margin-bottom:8px"><div><b>${t('Media', 'الوسائط')}</b> <span class="muted">${tab === 'common' ? t('· common', '· مشترك') : t('· ', '· ') + esc(prov(tab).name)}</span></div>
    ${tab === 'common' ? '' : `<label class="x-switch"><input type="checkbox" data-st-mediaover="${tab}" ${v.media ? '' : 'checked'} ${ndis(ed)}> <span>${t('Use common media', 'استخدام الوسائط المشتركة')}</span></label>`}</div>
    <div class="st-media-grid">${items}${editableList ? `<button class="st-mi-add" data-pick-media aria-label="${t('Add media from library', 'إضافة وسائط من المكتبة')}">${ic('plus', 20)}<span>${t('From library', 'من المكتبة')}</span></button>` : ''}${!items && !editableList ? `<span class="muted">${t('No media attached.', 'لا وسائط مرفقة.')}</span>` : ''}</div>
    ${heads.map((h) => `<div class="st-warn" style="margin-top:6px">${ic('alert', 12)} ${esc(h)}</div>`).join('')}
    ${NEEDS_MEDIA.some((pr) => targetProvs(p).includes(pr)) && !p.media.length ? `<div class="hint" style="margin-top:6px">${t('Instagram, TikTok, YouTube and Pinterest require media.', 'إنستغرام وتيك توك ويوتيوب وبنترست تتطلب وسائط.')}</div>` : ''}`;
}

/* ---- targets + jobs ---- */
function rTargets(p) {
  const e = ext(p.id); const ed = isEd(p); const accs = brandAccounts(p.brand);
  return `<div class="card-head"><div><h2 class="h3" id="st-h-targets">${t('Target channels', 'القنوات المستهدفة')}</h2><div class="sub">${t('Accounts this post is intended for. Final authorisation happens when you schedule.', 'الحسابات المقصودة بهذا المنشور. التفويض النهائي عند الجدولة.')}</div></div></div>
  <div class="st-opts">${accs.map((a) => { const why = whyNotPublishable(a); return `<label class="x-check st-opt" data-dis="${!ed}"><input type="checkbox" data-st-target="${a.id}" ${e.targets.includes(a.id) ? 'checked' : ''} ${ndis(ed)}> <span class="st-opt-b">${pm(a.provider, 'sm')}<span class="st-opt-t"><b>${esc(a.handle)}</b><span class="muted">${esc(prov(a.provider).name)} · ${esc(typeL(a.type))}</span>${why ? `<span class="st-why">${ic('alert', 12)} ${why}</span>` : ''}</span>${accBadge(a.status)}</span></label>`; }).join('') || `<div class="muted">${t('This brand has no accounts. Connect one first.', 'لا توجد حسابات لهذه العلامة. اربط حساباً أولاً.')}</div>`}</div>`;
}
function jobDetail(j) {
  const last = j.attempts[j.attempts.length - 1] || {};
  if (j.status === 'Published') return `<span class="mono st-prov-id" dir="ltr">${ic('check', 11)} ${esc(last.providerId || (last.evidence && last.evidence.id) || '—')}</span>`;
  if (j.status === 'Retrying') return `<span class="muted">${t('Retry', 'إعادة المحاولة')} ${rel(j.nextAttempt)} · ${t('attempt', 'محاولة')} ${j.attempts.length + 1}/${j.maxAttempts || 5}</span>`;
  if (j.status === 'Failed' || j.status === 'Reconciliation Required') return `<span class="muted">${esc(L(last.msg))}</span>`;
  if (j.status === 'Publishing') return `<span class="muted">${t('Provider call in progress', 'استدعاء المزود قيد التنفيذ')}</span>`;
  return '';
}
function rJobs(p) {
  const js = jobsOf(p.id);
  return `<div class="card-head"><div><h2 class="h3" id="st-h-jobs">${t('Publishing jobs', 'مهام النشر')}</h2><div class="sub">${t('One job per target — each succeeds or fails on its own.', 'مهمة لكل قناة — تنجح أو تفشل كلٌّ على حدة.')}</div></div>${js.length ? `<a class="btn btn-sm btn-ghost" href="#/studio/queue?post=${p.id}">${t('Open in queue', 'فتح في الطابور')}</a>` : ''}</div>
  ${js.length ? `<div class="st-jobs">${js.map((j) => { const a = acct(j.account); return `<div class="st-job" data-s="${j.status}"><span class="row" style="gap:8px">${pm(a.provider, 'sm')}<b>${esc(a.handle)}</b></span>${stBadge(j.status)}<span class="st-job-t"><span class="num">${esc(fwhen(j.at, j.tz))}</span> <span class="muted">${esc(tzTag(j.at, j.tz))}</span></span><span class="st-job-d">${jobDetail(j)}</span></div>`; }).join('')}</div>` : P.ui.empty(t('No jobs yet', 'لا مهام بعد'), t('Jobs are created when an approved post is scheduled.', 'تُنشأ المهام عند جدولة منشور معتمد.'), '', 'bolt')}`;
}

/* ---- preview frames ---- */
const tagify = (s) => esc(s).replace(/(#[\p{L}\p{N}_]+)/gu, '<span class="st-hl">$1</span>').replace(/(^|\s)(@[\p{L}\p{N}_.]+)/gu, '$1<span class="st-hl">$2</span>');
const cut = (s, n) => { const a = Array.from(s); return a.length > n ? [a.slice(0, n).join(''), true] : [s, false]; };
function mediaBlock(ms, ratio, d) {
  if (!ms.length) return `<div class="st-ph st-fr-nomedia" style="--h:var(--faint);--h2:var(--surface-3);aspect-ratio:${ratio}">${ic('image', 22)}<span>${t('No media', 'بلا وسائط')}</span></div>`;
  return `<div class="st-fr-media">${thumb(ms[0], { ratio, cls: 'cover' })}${ms.length > 1 ? `<span class="st-ver">1/${ms.length}</span>` : ''}</div>`;
}
const frAv = (d) => `<span class="st-av" style="--bc:${esc(brand(d.brandId).color)}" aria-hidden="true">${esc(initials(brand(d.brandId)))}</span>`;
function frameHtml(pr, d) {
  const lim = LIMITS[pr] || 5000;
  if (pr === 'instagram') { const [h, m] = cut(d.text, 125); const r = d.media[0] ? Math.min(1.91, Math.max(0.8, d.media[0].w / d.media[0].h)) : 1; return `<div class="st-fr ig"><div class="st-fr-h">${frAv(d)}<b>${esc(d.handle)}</b><span class="muted">${t('Sponsored', 'إعلان')}</span><span class="st-sp"></span>${ic('more', 16)}</div>${mediaBlock(d.media, r, d)}<div class="st-fr-acts">${ic('stHeart', 20)}${ic('message', 20)}${ic('send', 20)}<span class="st-sp"></span>${ic('stBookmark', 20)}</div><div class="st-fr-t"><b>${esc(d.handle)}</b> ${tagify(h)}${m ? `<span class="muted">… ${t('more', 'المزيد')}</span>` : ''}</div></div>`; }
  if (pr === 'facebook') { const [h, m] = cut(d.text, 240); return `<div class="st-fr fb"><div class="st-fr-h">${frAv(d)}<span><b>${esc(d.name)}</b><br><span class="muted">${t('Just now', 'الآن')} · ${ic('globe', 11)}</span></span></div><div class="st-fr-t">${tagify(h)}${m ? ` <span class="muted">… ${t('See more', 'عرض المزيد')}</span>` : ''}</div>${mediaBlock(d.media, 1.91, d)}<div class="st-fr-acts fbacts"><span>${ic('stThumb', 16)} ${t('Like', 'إعجاب')}</span><span>${ic('message', 16)} ${t('Comment', 'تعليق')}</span><span>${ic('send', 16)} ${t('Share', 'مشاركة')}</span></div></div>`; }
  if (pr === 'x') { const [a, over] = cut(d.text, 280); const rest = Array.from(d.text).slice(280).join(''); return `<div class="st-fr xx"><div class="st-fr-h" style="align-items:flex-start">${frAv(d)}<div style="flex:1;min-width:0"><b>${esc(d.name)}</b> <span class="muted">${esc(d.handle)} · ${t('now', 'الآن')}</span><div class="st-fr-t" style="padding:2px 0 8px">${tagify(a)}${over ? `<span class="st-over" title="${esc(t('Over the 280 limit', 'تجاوز حد 280'))}">${esc(rest)}</span>` : ''}</div>${d.media.length ? `<div class="st-fr-media" style="border-radius:16px;overflow:hidden">${thumb(d.media[0], { ratio: 1.78, cls: 'cover' })}</div>` : ''}<div class="st-fr-acts xacts">${ic('message', 16)}${ic('stRepeat', 16)}${ic('stHeart', 16)}${ic('chart', 16)}${ic('upload', 16)}</div></div></div></div>`; }
  if (pr === 'linkedin') { const [h, m] = cut(d.text, 210); return `<div class="st-fr li"><div class="st-fr-h">${frAv(d)}<span><b>${esc(d.name)}</b><br><span class="muted">${t('1,204 followers · Now', '1,204 متابع · الآن')}</span></span></div><div class="st-fr-t">${tagify(h)}${m ? ` <span class="muted">…${t('see more', 'عرض المزيد')}</span>` : ''}</div>${mediaBlock(d.media, 1.91, d)}<div class="st-fr-acts fbacts"><span>${ic('stThumb', 16)} ${t('Like', 'إعجاب')}</span><span>${ic('message', 16)} ${t('Comment', 'تعليق')}</span><span>${ic('stRepeat', 16)} ${t('Repost', 'إعادة نشر')}</span><span>${ic('send', 16)} ${t('Send', 'إرسال')}</span></div></div>`; }
  const vertical = ['tiktok', 'youtube'].includes(pr);
  return `<div class="st-fr gen ${vertical ? 'vert' : ''}"><div class="st-fr-h">${frAv(d)}<b>${esc(d.handle)}</b><span class="muted">${esc(prov(pr).name)}</span></div>${mediaBlock(d.media, vertical ? 0.56 : 1.5, d)}<div class="st-fr-t">${tagify(cut(d.text, 150)[0])}</div></div>`;
}
function previewSource(p) {
  const e = ext(p.id); const li = cli();
  if (X.prevVer != null) { const sn = e.versions.find((v) => v.v === X.prevVer); if (sn) return { label: 'ver', v: sn.v, caption: sn.caption, variants: sn.variants || {}, media: sn.media }; }
  return { label: EDITABLE.includes(p.status) ? 'live' : 'frozen', v: p.version, caption: p.caption, variants: e.variants, media: p.media };
}
function rPrev(p) {
  const provs = targetProvs(p); const li = cli();
  if (!provs.length) return `<div class="card-head"><div><h2 class="h3" id="st-h-prev">${t('Platform preview', 'معاينة المنصات')}</h2></div></div>${P.ui.empty(t('No target channels', 'لا قنوات مستهدفة'), t('Choose channels to preview the post as it will appear.', 'اختر القنوات لمعاينة المنشور كما سيظهر.'), '', 'eye')}`;
  if (!provs.includes(X.prevCh)) X.prevCh = provs[0]; const pr = X.prevCh; const src = previewSource(p);
  const vr = src.variants[pr]; const text = (vr && vr.override ? vr.caption : src.caption)[li] || ''; const ids = vr && vr.override && vr.media ? vr.media : src.media;
  const acc = ext(p.id).targets.map(acct).find((a) => a && a.provider === pr) || {};
  const d = { text, media: ids.map(med).filter(Boolean), handle: acc.handle || '@' + String(bName(p.brand)).toLowerCase().replace(/\s/g, ''), name: bName(p.brand), brandId: p.brand };
  const stamp = src.label === 'ver' ? `<div class="st-stamp" data-k="ver">${ic('history', 14)}<span>${t(`Viewing frozen v${src.v} — exactly as it was submitted.`, `عرض النسخة المجمّدة v${src.v} — كما أُرسلت بالضبط.`)} <button class="st-linkbtn" data-pv-clear>${t('Back to current', 'العودة للحالية')}</button></span></div>`
    : src.label === 'frozen' ? `<div class="st-stamp" data-k="frozen">${ic('lock', 14)}<span>${t(`Exact copy of v${src.v} — frozen. What you see is what is published.`, `نسخة طبق الأصل من v${src.v} — مجمّدة. ما تراه هو ما سيُنشر.`)}</span></div>`
    : `<div class="st-stamp" data-k="live">${ic('eye', 14)}<span>${t(`Live preview of working v${src.v}. Not final until submitted.`, `معاينة حية للنسخة v${src.v} قيد العمل. ليست نهائية حتى الإرسال.`)}</span></div>`;
  const over = clen(text) > (LIMITS[pr] || 5000);
  return `<div class="card-head"><div><h2 class="h3" id="st-h-prev">${t('Platform preview', 'معاينة المنصات')}</h2></div></div>
    <div class="tabs st-ptabs" role="tablist" aria-label="${t('Preview platform', 'منصة المعاينة')}">${provs.map((x) => `<button class="tab" role="tab" data-pch="${x}" aria-selected="${x === pr}">${pm(x, 'xs')}${esc(prov(x).name)}</button>`).join('')}</div>
    ${stamp}<div class="st-frame-wrap" dir="${/[؀-ۿ]/.test(text) ? 'rtl' : 'ltr'}">${frameHtml(pr, d)}</div>
    ${over ? `<div class="st-warn" style="margin-top:8px">${ic('alert', 13)} ${t(`Over the ${prov(pr).name} limit — it will be rejected.`, `يتجاوز حد ${prov(pr).name} — سيُرفض.`)}</div>` : ''}`;
}

/* ---- versions + diff ---- */
function rVer(p) {
  const e = ext(p.id); const li = cli(); const vs = e.versions.slice().sort((a, b) => b.v - a.v);
  if (!X.diff || !vs.find((v) => v.v === X.diff.a) || !vs.find((v) => v.v === X.diff.b)) X.diff = vs.length > 1 ? { a: vs[1].v, b: vs[0].v } : null;
  const opts = vs.map((v) => [String(v.v), `v${v.v}`, `v${v.v}`]).reverse();
  let diff = '';
  if (X.diff) {
    const A = vs.find((v) => v.v === X.diff.a), Bv = vs.find((v) => v.v === X.diff.b);
    const ad = (Bv.media || []).filter((m) => !(A.media || []).includes(m)), rm = (A.media || []).filter((m) => !(Bv.media || []).includes(m));
    const ch = (Bv.channels || []).filter((c) => !(A.channels || []).includes(c)), chr = (A.channels || []).filter((c) => !(Bv.channels || []).includes(c));
    diff = `<div class="st-diff" aria-label="${t('Caption diff', 'فروقات النص')}"><div class="st-diff-t">${diffHtml(A.caption[li], Bv.caption[li]) || `<span class="muted">${t('(empty)', '(فارغ)')}</span>`}</div>
      <div class="st-diff-m">${[...ad.map((m) => `<span class="badge b-green">+ ${esc((med(m) || {}).name || m)}</span>`), ...rm.map((m) => `<span class="badge b-red">− ${esc((med(m) || {}).name || m)}</span>`), ...ch.map((c) => `<span class="badge b-green">+ ${esc(prov(c).name)}</span>`), ...chr.map((c) => `<span class="badge b-red">− ${esc(prov(c).name)}</span>`)].join('') || `<span class="muted">${t('No media or channel changes.', 'لا تغييرات في الوسائط أو القنوات.')}</span>`}</div></div>`;
  }
  return `<div class="card-head"><div><h2 class="h3" id="st-h-ver">${t('Version history', 'سجل النسخ')}</h2><div class="sub">${t('Frozen at submission. Approvals attach to one exact version.', 'تُجمَّد عند الإرسال. الموافقات ترتبط بنسخة واحدة محددة.')}</div></div></div>
  <ol class="st-vers">${EDITABLE.includes(p.status) ? `<li class="st-ver-i" data-cur="true"><span class="badge b-blue">v${p.version}</span><span style="flex:1"><b>${t('Working draft', 'مسودة قيد العمل')}</b><span class="muted"> · ${t('not frozen yet', 'غير مجمّدة بعد')}</span></span></li>` : ''}
    ${vs.map((v) => `<li class="st-ver-i"><span class="badge ${v.v === p.version && !EDITABLE.includes(p.status) ? 'b-dark' : 'b-gray'}">v${v.v}</span><span style="flex:1;min-width:0"><b>${esc(L(v.note))}</b><br><span class="muted">${esc(uname(v.by))} · ${esc(fwhen(v.at, brand(p.brand).tz))}</span></span><button class="btn btn-sm btn-ghost" data-pv="${v.v}" aria-pressed="${X.prevVer === v.v}">${ic('eye', 14)}${t('Preview', 'معاينة')}</button>${isEd(p) && v.v !== p.version ? `<button class="btn btn-sm btn-ghost" data-restore="${v.v}">${t('Restore', 'استعادة')}</button>` : ''}</li>`).join('') || `<li class="muted" style="padding:8px 0">${t('No frozen versions yet — they appear when you submit for review.', 'لا نسخ مجمّدة بعد — تظهر عند الإرسال للمراجعة.')}</li>`}</ol>
  ${vs.length > 1 ? `<div class="divider"></div><div class="row wrap" style="gap:8px"><b>${t('Compare', 'قارن')}</b>${xsel('vfrom', opts, String(X.diff.a))}<span class="muted">→</span>${xsel('vto', opts, String(X.diff.b))}</div>${diff}` : ''}`;
}

/* ---- review / activity ---- */
function rAct(p) {
  const e = ext(p.id); const stg = stagesOf(p); const cur = p.status === 'In Review' ? stageOf(p) : null;
  const row = (s) => { const v = e.review[s]; const st = v === 'approved' ? ['stCheckC', 'green', t('Approved', 'معتمد')] : v === 'changes' ? ['stXC', 'red', t('Changes requested', 'مطلوب تعديلات')] : s === cur ? ['clock', 'amber', t('Waiting', 'بانتظار')] : ['clock', 'gray', t('Not started', 'لم يبدأ')]; return `<li class="st-rv" style="--tone:var(--${st[1]})">${ic(st[0], 18)}<span style="flex:1"><b>${L(STAGE[s])}</b><br><span class="muted">${st[2]}</span></span></li>`; };
  return `<div class="card-head"><div><h2 class="h3" id="st-h-act">${t('Review & activity', 'المراجعة والنشاط')}</h2></div></div>
  <ol class="st-rvs">${stg.map(row).join('')}</ol><div class="divider"></div>
  <ol class="st-tl">${e.events.slice(0, 8).map((ev) => `<li><span class="st-tl-d"></span><div><b>${esc(uname(ev.who))}</b> <span>${esc(L(ev.text))}</span><div class="muted" style="font-size:12px">${esc(fwhen(ev.at, brand(p.brand).tz))}</div></div></li>`).join('') || `<li class="muted">${t('No activity yet.', 'لا نشاط بعد.')}</li>`}</ol>`;
}

/* ---- actions ---- */
function freeze(p) { const e = ext(p.id); e.versions = e.versions.filter((v) => v.v !== p.version); e.versions.push({ v: p.version, at: nowIso(), by: D.me().id, caption: p.caption.slice(), media: p.media.slice(), channels: p.channels.slice(), variants: clone(e.variants), note: ['Submitted for review', 'أُرسلت للمراجعة'] }); }
function submitFlow(p) {
  const pf = preflight(p); const bad = pf.some((o) => o.lvl === 'error'); const stg = stagesOf(p);
  P.modal({ title: bad ? t('Fix these before submitting', 'أصلح هذا قبل الإرسال') : t('Submit for review', 'إرسال للمراجعة'), size: '560px',
    body: `${pfList(pf)}${bad ? '' : `<div class="divider"></div><p style="margin:0 0 8px"><b>${t(`v${p.version} will be frozen`, `ستُجمَّد النسخة v${p.version}`)}</b> ${t('and sent through:', 'وتُرسل عبر:')}</p><ol class="st-chain">${stg.map((s) => `<li>${L(STAGE[s])}</li>`).join('')}</ol>`}`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button>${bad ? '' : `<button class="btn btn-dark" data-ok>${ic('send', 16)}${t('Freeze & submit', 'تجميد وإرسال')}</button>`}`,
    onMount: (el, close) => { const ok = $('[data-ok]', el); ok && ok.addEventListener('click', () => { freeze(p); const e = ext(p.id); e.review = {}; p.status = 'In Review'; logEv(p, 'submit', `Submitted v${p.version} for review`, `أرسل النسخة ${p.version} للمراجعة`); close(); P.toast(t(`v${p.version} frozen and sent for review`, `جُمّدت v${p.version} وأُرسلت للمراجعة`), { icon: 'send' }); edPaint(); }); } });
}
function approveStage(p, key) {
  const e = ext(p.id); const s = stageOf(p); if (!s) return; e.review[s] = 'approved';
  logEv(p, s, `${L(STAGE[s])} approved v${p.version}`, `${L(STAGE[s])}: تمت الموافقة على v${p.version}`);
  if (!stageOf(p)) { p.status = 'Approved'; P.toast(t(`v${p.version} fully approved — ready to schedule`, `اكتملت الموافقة على v${p.version} — جاهز للجدولة`), { icon: 'stCheckC' }); }
  else P.toast(t(`${L(STAGE[s])} approved — next: ${L(STAGE[stageOf(p)])}`, `${L(STAGE[s])} تمت — التالي: ${L(STAGE[stageOf(p)])}`), { icon: 'check' });
  edPaint();
}
function requestChanges(p) {
  const s = stageOf(p);
  P.modal({ title: t('Request changes', 'طلب تعديلات'), body: `<p class="muted" style="margin-top:0">${t('The creator gets your note and can start a new revision. This version stays frozen for audit.', 'يستلم المنشئ ملاحظتك ويبدأ مراجعة جديدة. تبقى هذه النسخة مجمّدة للتدقيق.')}</p>${P.ui.field(t('What needs to change?', 'ما الذي يجب تغييره؟'), `<textarea class="textarea" id="rc-t" rows="4" placeholder="${esc(t('Be specific — copy, media, dates…', 'كن محدداً — النص أو الوسائط أو التواريخ…'))}"></textarea>`, { req: true, id: 'rc-t' })}`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-danger" data-ok>${t('Request changes', 'طلب تعديلات')}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { const ta = $('#rc-t', el); const v = ta.value.trim(); if (!v) { ta.setAttribute('aria-invalid', 'true'); ta.focus(); return; } const e = ext(p.id); e.review[s] = 'changes'; e.feedback = { by: D.me().id, at: nowIso(), text: [v, v] }; p.status = 'Changes Requested'; logEv(p, 'changes', `Requested changes: ${v}`, `طلب تعديلات: ${v}`); close(); P.toast(t('Changes requested — sent back to the creator', 'طُلبت تعديلات — أُعيد للمنشئ'), { icon: 'edit' }); edPaint(); }) });
}
function newVersion(p, status = 'In Production') { p.version += 1; p.status = status; p.publishAt = status === 'In Production' ? null : p.publishAt; const e = ext(p.id); e.review = {}; e.feedback = null; X.prevVer = null; }
function materialEdit(p) {
  const jobs = jobsOf(p.id).filter((j) => ['Scheduled', 'Retrying'].includes(j.status)); const e = ext(p.id);
  P.modal({ title: t('Edit approved content?', 'تعديل محتوى معتمد؟'), size: '560px',
    body: `<div class="banner warn" role="alert">${ic('alert', 18)}<div><b>${t('This is a material edit.', 'هذا تعديل جوهري.')}</b><div style="margin-top:2px">${t('Approval applies to one exact version. Changing it starts a new version that needs fresh approval.', 'الموافقة تخص نسخة واحدة بعينها. تغييرها يبدأ نسخة جديدة تحتاج موافقة جديدة.')}</div></div></div>
      <ul class="st-conseq"><li>${ic('stXC', 15)}${t(`Approval for v${p.version} is invalidated.`, `تُبطَل الموافقة على v${p.version}.`)}</li><li>${ic('stXC', 15)}${t(`${jobs.length} pending schedule job(s) are cancelled — nothing will publish until re-approved and re-scheduled.`, `تُلغى ${P.fmt.num(jobs.length)} مهمة جدولة معلّقة — لن يُنشر شيء حتى تتم إعادة الموافقة والجدولة.`)}</li><li>${ic('history', 15)}${t(`A new working version v${p.version + 1} is created; v${p.version} stays in history.`, `تُنشأ نسخة عمل جديدة v${p.version + 1}؛ وتبقى v${p.version} في السجل.`)}</li><li>${ic('stCheckC', 15)}${t('Targets that already published are not affected.', 'القنوات التي نُشرت مسبقاً لا تتأثر.')}</li><li>${ic('approve', 15)}${t(`Review restarts: ${stagesOf(p).map((s) => L(STAGE[s])).join(' → ')}.`, `تبدأ المراجعة من جديد: ${stagesOf(p).map((s) => L(STAGE[s])).join(' ← ')}.`)}</li></ul>`,
    foot: `<button class="btn" data-close>${t('Keep approved version', 'إبقاء النسخة المعتمدة')}</button><button class="btn btn-danger" data-ok>${t(`Edit as v${p.version + 1}`, `تعديل كـ v${p.version + 1}`)}</button>`,
    onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => {
      jobs.forEach((j) => { j.status = 'Cancelled'; j.attempts.push({ at: nowIso(), result: 'invalidated', msg: ['Cancelled: content edited after approval', 'أُلغيت: تم تعديل المحتوى بعد الموافقة'] }); });
      const old = p.version; newVersion(p); logEv(p, 'edit', `Material edit: v${old} approval invalidated${jobs.length ? `, ${jobs.length} schedule(s) cancelled` : ''}`, `تعديل جوهري: أُبطلت موافقة v${old}${jobs.length ? `، وأُلغيت ${jobs.length} جدولة` : ''}`);
      close(); P.toast(t(`Now editing v${p.version} — fresh approval required`, `التعديل الآن على v${p.version} — مطلوب موافقة جديدة`), { tone: 'amber', icon: 'alert' }); edPaint();
    }) });
}
function postsPopover(anchor) {
  P.popover(anchor, `<div class="eyebrow" style="padding:6px 10px">${t('Jump to post', 'انتقل إلى منشور')}</div><div style="max-height:320px;overflow:auto">${D.posts.map((x) => `<a class="menu-item" href="#/studio/posts/${x.id}" aria-selected="${x.id === X.edPost}">${bDot(x.brand)}<span style="flex:1;min-width:0" class="st-trunc">${esc(pTitle(x))}</span>${stBadge(x.status)}</a>`).join('')}</div>`, { width: '340px', onMount: (el, close) => P.on(el, 'click', 'a', () => close()) });
}
function doAct(act, p, anchor) {
  const gated = { submit: 'content', start: 'content', qa: 'qa', mkt: 'approve', client: 'approve', changes: 'approve', resume: 'content', schedule: 'publish', resched: 'publish', unschedule: 'publish', 'edit-new': 'content', dup: 'content', reopen: 'content', withdraw: 'content' };
  if (gated[act] && !can(gated[act])) return;
  const e = ext(p.id);
  if (act === 'switch') return postsPopover(anchor);
  if (act === 'more') return P.popover(anchor, `<button class="menu-item" data-m="dup">${ic('copy', 15)}${t('Duplicate as draft', 'نسخ كمسودة')}</button>${['Draft', 'In Production', 'Approved', 'Changes Requested', 'Scheduled'].includes(p.status) ? `<button class="menu-item" data-m="cancel" style="color:var(--red)">${ic('x', 15)}${t('Cancel post', 'إلغاء المنشور')}</button>` : ''}`, { onMount: (el, close) => P.on(el, 'click', '[data-m]', (ev, b) => { close(); doAct(b.dataset.m, p, anchor); }) });
  if (act === 'start') { p.status = 'In Production'; logEv(p, 'start', 'Started production', 'بدأ الإنتاج'); P.toast(t('In production', 'قيد الإنتاج'), { icon: 'play' }); return edPaint(); }
  if (act === 'submit') return submitFlow(p);
  if (act === 'qa' || act === 'mkt' || act === 'client') return approveStage(p);
  if (act === 'changes') return requestChanges(p);
  if (act === 'resume') { newVersion(p); logEv(p, 'resume', `Started revision v${p.version}`, `بدأ المراجعة v${p.version}`); P.toast(t(`Revision v${p.version} started`, `بدأت المراجعة v${p.version}`), { icon: 'edit' }); return edPaint(); }
  if (act === 'withdraw') return P.confirm({ title: t('Withdraw from review?', 'سحب من المراجعة؟'), text: t('Review progress is discarded and you can edit a new working version.', 'يُتجاهل تقدم المراجعة ويمكنك تعديل نسخة عمل جديدة.'), onConfirm: () => { newVersion(p); logEv(p, 'withdraw', 'Withdrew from review', 'سحب من المراجعة'); P.toast(t('Withdrawn — editing enabled', 'تم السحب — التعديل مفعّل'), { icon: 'edit' }); edPaint(); } });
  if (act === 'edit-new') return materialEdit(p);
  if (act === 'schedule') return scheduleModal(p);
  if (act === 'resched') { const js = jobsOf(p.id).filter((j) => j.status === 'Scheduled'); if (js.length) { const g = js.filter((j) => j.at === js[0].at); return rescheduleDialog(g); } return; }
  if (act === 'unschedule') return P.confirm({ title: t('Cancel the schedule?', 'إلغاء الجدولة؟'), text: t('Pending jobs are cancelled. The approved version is kept and returns to the unscheduled tray.', 'تُلغى المهام المعلّقة. تبقى النسخة المعتمدة وتعود إلى صينية غير المجدولة.'), danger: true, confirm: t('Cancel schedule', 'إلغاء الجدولة'), onConfirm: () => { jobsOf(p.id).filter((j) => ['Scheduled', 'Retrying'].includes(j.status)).forEach((j) => { j.status = 'Cancelled'; j.attempts.push({ at: nowIso(), result: 'cancelled', msg: ['Cancelled by user before send', 'أُلغيت من المستخدم قبل الإرسال'] }); }); p.status = 'Approved'; p.publishAt = null; logEv(p, 'unschedule', 'Cancelled the schedule', 'ألغى الجدولة'); P.toast(t('Schedule cancelled', 'أُلغيت الجدولة'), { icon: 'x' }); edPaint(); } });
  if (act === 'dup') { const c = createPost({ brandId: p.brand, title: [L(p.title) + ' (copy)', L(p.title) + ' (نسخة)'], channels: p.channels.slice(), owner: p.owner, campaign: p.campaign, caption: p.caption.slice() }); c.media = p.media.slice(); P.toast(t('Duplicated as a new draft', 'تم النسخ كمسودة جديدة'), { icon: 'copy' }); return P.go('/studio/posts/' + c.id); }
  if (act === 'reopen') { newVersion(p, 'Draft'); logEv(p, 'reopen', 'Reopened as draft', 'أُعيد فتحه كمسودة'); P.toast(t('Reopened as draft', 'أُعيد فتحه كمسودة'), { icon: 'refresh' }); return edPaint(); }
  if (act === 'cancel') return P.confirm({ title: t('Cancel this post?', 'إلغاء هذا المنشور؟'), danger: true, confirm: t('Cancel post', 'إلغاء المنشور'), text: t('Pending jobs are cancelled. The post is kept for audit and can be reopened.', 'تُلغى المهام المعلّقة. يبقى المنشور للتدقيق ويمكن إعادة فتحه.'), onConfirm: () => { jobsOf(p.id).filter((j) => ['Scheduled', 'Retrying'].includes(j.status)).forEach((j) => { j.status = 'Cancelled'; }); p.status = 'Cancelled'; logEv(p, 'cancel', 'Cancelled the post', 'ألغى المنشور'); P.toast(t('Post cancelled', 'أُلغي المنشور'), { icon: 'x' }); edPaint(); } });
}

/* media picker modal */
function mediaPicker(p, tab) {
  const e = ext(p.id); const v = tab === 'common' ? null : getVariant(p, tab);
  const cur = new Set(tab === 'common' ? p.media : v.media || []); const pick = new Set(); let filter = p.brand;
  const m = P.modal({ title: t('Add media from library', 'إضافة وسائط من المكتبة'), size: '700px', body: '<div id="mp"></div>', foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok><span id="mp-l"></span></button>`,
    onMount: (el, close) => {
      const paint = () => {
        const list = D.media.filter((x) => filter === 'all' || x.brand === filter);
        $('#mp', el).innerHTML = `<div class="st-toolbar wrap" style="margin-top:0"><div class="seg" role="group" data-seg="mpf"><button data-value="${p.brand}" aria-pressed="${filter !== 'all'}">${esc(bName(p.brand))}</button><button data-value="all" aria-pressed="${filter === 'all'}">${t('All brands', 'كل العلامات')}</button></div></div>
        <div class="st-pick-grid" role="group" aria-label="${t('Library', 'المكتبة')}">${list.map((x) => `<label class="st-pick" data-on="${pick.has(x.id) || cur.has(x.id)}"><input type="checkbox" class="sr-only" data-pk="${x.id}" ${cur.has(x.id) ? 'disabled checked' : pick.has(x.id) ? 'checked' : ''}>${thumb(x, { ratio: '1/1', ver: 'v' + x.versions })}<span class="st-trunc">${esc(x.name)}</span><span class="muted" style="font-size:11.5px">${x.w}×${x.h}${x.duration ? ' · ' + fdur(x.duration) : ''}${cur.has(x.id) ? ' · ' + t('attached', 'مرفق') : ''}</span></label>`).join('') || `<div class="muted">${t('No media for this brand.', 'لا وسائط لهذه العلامة.')}</div>`}</div>
        <div class="divider"></div><div class="field"><span class="label">${t('Or upload new', 'أو ارفع جديداً')}</span><div class="x-upload" data-accept="image/*,video/*" data-max="100MB"></div></div>`;
        P.enhance($('#mp', el)); $('#mp-l', el).textContent = t(`Attach ${pick.size} item(s)`, `إرفاق ${P.fmt.num(pick.size)} عنصر`);
      };
      paint();
      el.addEventListener('change', (ev) => {
        const s = ev.target.closest && ev.target.closest('[data-seg="mpf"]'); if (s && typeof ev.detail === 'string') { filter = ev.detail; paint(); return; }
        if (ev.target.matches && ev.target.matches('[data-pk]')) { ev.target.checked ? pick.add(ev.target.dataset.pk) : pick.delete(ev.target.dataset.pk); paint(); const f = $(`[data-pk="${ev.target.dataset.pk}"]`, el); f && f.focus(); return; }
        const up = ev.target.closest && ev.target.closest('.x-upload');
        if (up && ev instanceof CustomEvent) {
          const names = [].concat(ev.detail || []).map((f) => (f && (f.name || f.filename)) || (typeof f === 'string' ? f : '')).filter(Boolean);
          (names.length ? names : ['new-upload.jpg']).forEach((name) => { const id = newMediaId(); const video = /\.(mp4|mov|webm)$/i.test(name); D.media.push({ id, name, kind: video ? 'video' : 'image', w: 1080, h: video ? 1920 : 1350, versions: 1, brand: p.brand, size: 1800000, by: D.me().id, at: nowIso(), alt: ['', ''], ...(video ? { duration: 20 } : {}) }); X.mediaV[id] = [{ v: 1, at: nowIso(), by: D.me().id, note: ['Original upload', 'الرفع الأول'], size: 1800000 }]; pick.add(id); });
          P.toast(t('Uploaded to the library', 'تم الرفع إلى المكتبة'), { icon: 'upload' }); paint();
        }
      });
      $('[data-ok]', el).addEventListener('click', () => {
        if (!pick.size) { P.toast(t('Select at least one item', 'اختر عنصراً واحداً على الأقل'), { tone: 'amber', icon: 'alert' }); return; }
        const ids = [...pick]; ids.forEach((id) => { e.mediaVer[id] = (med(id) || {}).versions || 1; });
        if (tab === 'common') p.media.push(...ids); else { v.media = [...(v.media || []), ...ids]; v.override = true; }
        touch(p); close(); P.toast(t(`${ids.length} media attached`, `أُرفقت ${P.fmt.num(ids.length)} وسائط`), { icon: 'paperclip' }); edPaint(['media', 'counts', 'prev']);
      });
    } });
  return m;
}
function edMount(root) {
  wireCommon(root);
  const cur = () => post(X.edPost);
  const handleRich = (e) => {
    const rich = e.target.closest && e.target.closest('.x-rich'); if (!rich || !rich.dataset.name) return false;
    const p = cur(); if (!p || !isEd(p)) return true;
    const html = e instanceof CustomEvent && typeof e.detail === 'string' ? e.detail : (($('[contenteditable]', rich) || rich).innerHTML);
    const text = htmlToText(html); const li = cli();
    if (rich.dataset.name === 'caption') p.caption[li] = text; else if (rich.dataset.name === 'vcaption') getVariant(p, rich.dataset.prov).caption[li] = text;
    touch(p); edPaint(['counts', 'prev']); return true;
  };
  root.addEventListener('input', (e) => {
    if (handleRich(e)) return; const p = cur(); if (!p) return; const el = e.target.closest && e.target.closest('[data-st]'); if (!el) return;
    if (el.dataset.st === 'title') { p.title[cli()] = el.value; const h = $('#st-h-title'); h && (h.textContent = el.value || t('Untitled post', 'منشور بلا عنوان')); touch(p); }
    if (el.dataset.st === 'brief') { ext(p.id).brief[cli()] = el.value; touch(p); }
  });
  root.addEventListener('change', (e) => {
    const p = cur(); if (!p) return;
    const seg = e.target.closest && e.target.closest('[data-seg="cl"]'); if (seg && typeof e.detail === 'string') { X.cl = +e.detail; edPaint(['brief', 'ctop', 'counts', 'editor', 'prev', 'ver']); return; }
    if (e instanceof CustomEvent) {
      if (handleRich(e)) return;
      const c = e.target.closest && e.target.closest('[data-name]'); if (c) { const n = c.dataset.name; let v = e.detail; if (v && typeof v === 'object' && !Array.isArray(v)) v = v.id ?? v.value ?? v;
      if (n === 'owner') { p.owner = Array.isArray(v) ? v[0] : v; touch(p); }
      else if (n === 'due') { p.due = typeof v === 'string' ? v.slice(0, 10) : p.due; touch(p); }
      else if (n === 'campaign') { p.campaign = v || null; touch(p); }
      else if (n === 'brand' && v && v !== p.brand && isEd(p) && !jobsOf(p.id).length) { p.brand = v; ext(p.id).targets = defaultTargets(p); p.campaign = null; touch(p); edPaint(); }
      else if (n === 'vfrom') { X.diff = { ...(X.diff || {}), a: +v }; edPaint(['ver']); }
      else if (n === 'vto') { X.diff = { ...(X.diff || {}), b: +v }; edPaint(['ver']); }
      return; }
    }
    const t0 = e.target;
    if (t0.dataset && t0.dataset.stTarget) { const e0 = ext(p.id); const id = t0.dataset.stTarget; if (t0.checked) { if (!e0.targets.includes(id)) e0.targets.push(id); } else e0.targets = e0.targets.filter((x) => x !== id); p.channels = [...new Set(e0.targets.map(accProviderOf))]; touch(p); edPaint(['head', 'ctop', 'counts', 'editor', 'media', 'prev']); }
    else if (t0.dataset && t0.dataset.stOverride) { const v = getVariant(p, t0.dataset.stOverride); v.override = !t0.checked; if (v.override && !v.caption.some(Boolean)) v.caption = [p.caption[0], p.caption[1]]; touch(p); edPaint(['ctop', 'counts', 'editor', 'media', 'prev']); }
    else if (t0.dataset && t0.dataset.stMediaover) { const v = getVariant(p, t0.dataset.stMediaover); v.media = t0.checked ? null : p.media.slice(); if (!t0.checked) v.override = true; touch(p); edPaint(['editor', 'media', 'prev']); }
  });
  P.on(root, 'click', '[data-vtab]', (e, b) => { X.edTab = b.dataset.vtab; if (b.dataset.vtab !== 'common') X.prevCh = b.dataset.vtab; edPaint(['ctop', 'counts', 'editor', 'media', 'prev']); const f = $(`[data-vtab="${X.edTab}"]`, root); f && f.focus(); });
  P.on(root, 'click', '[data-pch]', (e, b) => { X.prevCh = b.dataset.pch; edPaint(['prev']); const f = $(`[data-pch="${X.prevCh}"]`, root); f && f.focus(); });
  P.on(root, 'click', '[data-pv]', (e, b) => { X.prevVer = X.prevVer === +b.dataset.pv ? null : +b.dataset.pv; edPaint(['prev', 'ver']); });
  P.on(root, 'click', '[data-pv-clear]', () => { X.prevVer = null; edPaint(['prev', 'ver']); });
  P.on(root, 'click', '[data-restore]', (e, b) => { const p = cur(); const sn = ext(p.id).versions.find((v) => v.v === +b.dataset.restore); if (!sn) return; p.caption = sn.caption.slice(); p.media = (sn.media || []).slice(); ext(p.id).variants = clone(sn.variants || {}); touch(p); P.toast(t(`Restored v${sn.v} into the working draft`, `تمت استعادة v${sn.v} إلى المسودة`), { icon: 'history' }); edPaint(); });
  P.on(root, 'click', '[data-act]', (e, b) => { if (b.getAttribute('aria-disabled') === 'true') return; const p = cur(); p && doAct(b.dataset.act, p, b); });
  P.on(root, 'click', '[data-pick-media]', () => { const p = cur(); p && isEd(p) && mediaPicker(p, X.edTab); });
  P.on(root, 'click', '[data-rm-media]', (e, b) => { const p = cur(); if (!p || !isEd(p)) return; const id = b.dataset.rmMedia; if (X.edTab === 'common') p.media = p.media.filter((x) => x !== id); else { const v = getVariant(p, X.edTab); v.media = (v.media || []).filter((x) => x !== id); } touch(p); P.toast(t('Media removed', 'أُزيلت الوسائط'), { icon: 'trash' }); edPaint(['media', 'counts', 'prev']); });
}

/* =========================================================
   /studio/media  (library, versions, used-in)
   ========================================================= */
const usedIn = (mid) => D.posts.map((p) => { const e = ext(p.id); const cur = p.media.includes(mid) || Object.values(e.variants).some((v) => v.override && v.media && v.media.includes(mid)); const frozen = e.versions.some((v) => (v.media || []).includes(mid)); return cur || frozen ? { p, cur, pinned: e.mediaVer[mid] || (med(mid) || {}).versions || 1 } : null; }).filter(Boolean);
function addMedia(names, brandId, alt) {
  return (names.length ? names : ['new-upload.jpg']).map((name) => { const id = newMediaId(); const video = /\.(mp4|mov|webm)$/i.test(name); const m = { id, name, kind: video ? 'video' : 'image', w: 1080, h: video ? 1920 : 1350, versions: 1, brand: brandId, size: 2100000, by: D.me().id, at: nowIso(), alt: alt || ['', ''], ...(video ? { duration: 24 } : {}) }; D.media.push(m); X.mediaV[id] = [{ v: 1, at: nowIso(), by: D.me().id, note: ['Original upload', 'الرفع الأول'], size: m.size }]; return m; });
}
const upNames = (d) => [].concat(d || []).map((f) => (f && (f.name || f.filename)) || (typeof f === 'string' ? f : '')).filter(Boolean);
function mediaRender(params, q) {
  seed(); const cb = curBrand(q); const type = ['image', 'video'].includes(q.type) ? q.type : 'all'; const s = (q.q || '').toLowerCase();
  const list = D.media.filter((m) => (cb === 'all' || m.brand === cb) && (type === 'all' || m.kind === type) && (!s || m.name.toLowerCase().includes(s)));
  const cards = list.map((m) => { const u = usedIn(m.id).length; return `<button class="st-mcard" data-media="${m.id}" aria-label="${esc(m.name)} — ${t('open details', 'فتح التفاصيل')}"><div class="st-mthumb">${thumb(m, { ratio: '4/3', cls: 'cover', ver: 'v' + m.versions })}</div><div class="st-mmeta"><b class="st-trunc">${esc(m.name)}</b><span class="muted">${m.w}×${m.h}${m.duration ? ' · ' + fdur(m.duration) : ''} · ${fsize(m.size)}</span><span class="row" style="gap:6px">${bDot(m.brand)}<span class="muted" style="font-size:12px">${esc(bName(m.brand))}</span><span class="st-sp"></span>${u ? `<span class="badge b-blue">${ic('link', 11)}${P.fmt.num(u)}</span>` : `<span class="badge">${t('Unused', 'غير مستخدم')}</span>`}${m.versions > 1 ? `<span class="badge b-violet">${ic('layers', 11)}${m.versions}</span>` : ''}</span></div></button>`; }).join('');
  return `${P.ui.pageHead(t('Media library', 'مكتبة الوسائط'), t('Versioned assets for every brand. Posts pin the exact version they were approved with.', 'أصول بنسخ لكل العلامات. تثبّت المنشورات النسخة التي اعتُمدت بها بالضبط.'), `${P.ui.stateSwitcher('st-media')}<button class="btn btn-dark" data-upload ${gate('content')}>${ic('upload', 16)}${t('Upload', 'رفع')}</button>`)}
  <div id="st-media"><div class="st-toolbar wrap">${brandSeg(cb)}${P.ui.seg([['all', t('All types', 'كل الأنواع')], ['image', t('Images', 'صور')], ['video', t('Videos', 'فيديو')]], type, 'type')}<label class="search" style="max-width:260px;padding:6px 12px"><span>${ic('search', 15)}</span><input data-q value="${esc(q.q || '')}" placeholder="${esc(t('Search files…', 'ابحث في الملفات…'))}" aria-label="${t('Search media', 'بحث في الوسائط')}"></label><span class="muted">${P.fmt.num(list.length)} ${t('assets', 'ملفات')}</span></div>
  ${list.length ? `<div class="st-mgrid">${cards}</div>` : `<div class="card">${P.ui.empty(t('No assets match', 'لا ملفات مطابقة'), t('Try another filter or upload a file.', 'جرّب فلتراً آخر أو ارفع ملفاً.'), '', 'image')}</div>`}</div>`;
}
function uploadModal(brandId) {
  const vals = { brand: brandId && brandId !== 'all' ? brandId : D.brands[0].id };
  P.modal({ title: t('Upload to library', 'الرفع إلى المكتبة'), body: `<div class="stack">${P.ui.field(t('Brand', 'العلامة'), xsel('brand', D.brands.map((b) => [b.id, b.name[0], b.name[1]]), vals.brand))}${P.ui.field(t('Files', 'الملفات'), '<div class="x-upload" data-name="files" data-accept="image/*,video/*" data-max="100MB"></div>', { hint: t('Images and video up to 100 MB. Files are scanned before they can be used.', 'صور وفيديو حتى 100 ميغابايت. تُفحص الملفات قبل استخدامها.') })}${P.ui.field(t('Alt text (accessibility)', 'نص بديل (إتاحة)'), `<input class="input" id="up-alt" placeholder="${esc(t('Describe the image for screen readers', 'صف الصورة لقارئات الشاشة'))}">`, { id: 'up-alt' })}</div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${ic('upload', 16)}${t('Add to library', 'إضافة إلى المكتبة')}</button>`,
    onMount: (el, close) => { const live = collector(el, vals); $('[data-ok]', el).addEventListener('click', () => { const alt = $('#up-alt', el).value.trim(); const ms = addMedia(upNames(live.files), live.brand, alt ? [alt, alt] : null); close(); P.toast(t(`${ms.length} file(s) added to the library`, `أُضيف ${P.fmt.num(ms.length)} ملف إلى المكتبة`), { icon: 'upload' }); rerender(); }); } });
}
function mediaDrawer(id) {
  const m = med(id); if (!m) return;
  P.drawer({ title: m.name, body: '<div id="md"></div>', onMount: (el) => {
    const root = $('#md', el); gateGuard(el);
    const paint = () => {
      const vs = X.mediaV[m.id] || []; const used = usedIn(m.id);
      root.innerHTML = `<div class="st-mdraw-prev">${thumb(m, { ratio: `${Math.min(m.w / m.h, 1.6)}`, cls: 'cover', ver: 'v' + m.versions })}</div>
      <dl class="st-facts st-facts-2"><div><dt>${t('Type', 'النوع')}</dt><dd>${m.kind === 'video' ? t('Video', 'فيديو') : t('Image', 'صورة')}</dd></div><div><dt>${t('Dimensions', 'الأبعاد')}</dt><dd class="num">${m.w}×${m.h}</dd></div>${m.duration ? `<div><dt>${t('Duration', 'المدة')}</dt><dd class="num">${fdur(m.duration)}</dd></div>` : ''}<div><dt>${t('Size', 'الحجم')}</dt><dd class="num">${fsize(m.size)}</dd></div><div><dt>${t('Brand', 'العلامة')}</dt><dd>${bDot(m.brand)}${esc(bName(m.brand))}</dd></div><div><dt>${t('Uploaded by', 'رُفع بواسطة')}</dt><dd>${esc(uname(m.by))}</dd></div></dl>
      ${P.ui.field(t('Alt text', 'النص البديل'), `<input class="input" id="md-alt" value="${esc(L(m.alt))}" placeholder="${esc(t('Describe the asset for screen readers', 'صف الملف لقارئات الشاشة'))}" ${can('content') ? '' : 'disabled'}>`, { id: 'md-alt' })}
      <div class="divider"></div><div class="row between"><h3 class="h3">${t('Versions', 'النسخ')}</h3><span class="muted">${P.fmt.num(vs.length)}</span></div>
      <ol class="st-vers" style="margin-top:6px">${vs.map((v) => `<li class="st-ver-i"><span class="badge ${v.v === m.versions ? 'b-dark' : 'b-gray'}">v${v.v}</span><span style="flex:1;min-width:0"><b>${esc(L(v.note))}</b><br><span class="muted">${esc(uname(v.by))} · ${esc(fkey(String(v.at).slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' }))} · ${fsize(v.size || m.size)}</span></span>${v.v === m.versions ? `<span class="badge b-green">${t('Current', 'الحالية')}</span>` : `<button class="btn btn-sm btn-ghost" data-restore-v="${v.v}" ${gate('content')}>${t('Restore as new', 'استعادة كجديدة')}</button>`}</li>`).join('')}</ol>
      <div class="card inset" style="margin-top:10px;padding:12px 14px"><div class="eyebrow" style="margin-bottom:6px">${t('Upload a new version', 'رفع نسخة جديدة')}</div><div class="x-upload" data-name="nv" data-accept="${m.kind === 'video' ? 'video/*' : 'image/*'}" data-max="100MB"></div><div class="hint" style="margin-top:6px">${t('Posts keep the version they were approved with. Update a post explicitly to use the new one.', 'تحتفظ المنشورات بالنسخة التي اعتُمدت بها. حدّث المنشور صراحةً لاستخدام الجديدة.')}</div><button class="btn btn-sm btn-dark" data-newver style="margin-top:8px" ${gate('content')}>${ic('plus', 14)}${t('Add version', 'إضافة نسخة')}</button></div>
      <div class="divider"></div><div class="row between"><h3 class="h3">${t('Used in', 'مستخدم في')}</h3><span class="muted">${P.fmt.num(used.length)} ${t('posts', 'منشورات')}</span></div>
      <div class="list" style="margin-top:4px">${used.map((u) => `<a class="list-item" href="#/studio/posts/${u.p.id}" data-close-drawer><span style="flex:1;min-width:0"><b class="st-trunc">${esc(pTitle(u.p))}</b><br><span class="muted">${esc(bName(u.p.brand))} · ${u.cur ? t('current draft', 'المسودة الحالية') : t('frozen version only', 'نسخة مجمّدة فقط')} · ${t('pinned', 'مثبّتة')} v${u.pinned}</span></span>${stBadge(u.p.status)}${ic('chevRight', 15, 'class="flip muted"')}</a>`).join('') || `<div class="muted" style="padding:10px 4px">${t('Not used in any post yet.', 'لم يُستخدم في أي منشور بعد.')}</div>`}</div>
      <div class="divider"></div><button class="btn btn-sm btn-danger" data-del-asset ${used.length ? 'aria-disabled="true"' : ''} ${used.length ? `title="${esc(t('Used by posts — remove it from them first', 'مستخدم في منشورات — أزله منها أولاً'))}"` : ''}>${ic('trash', 14)}${t('Delete asset', 'حذف الملف')}</button>`;
      P.enhance(root);
    };
    paint(); const up = { nv: [] };
    el.addEventListener('change', (e) => { const c = e.target.closest && e.target.closest('[data-name="nv"]'); if (c && e instanceof CustomEvent) up.nv = upNames(e.detail); if (e.target.id === 'md-alt') { m.alt = [e.target.value, e.target.value]; P.toast(t('Alt text saved', 'تم حفظ النص البديل'), { icon: 'check' }); } });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-close-drawer]')) { setTimeout(() => $('[data-close]', el) && $('[data-close]', el).click()); return; }
      const nv = e.target.closest('[data-newver]'), rs = e.target.closest('[data-restore-v]'), dl = e.target.closest('[data-del-asset]');
      if (nv && can('content')) { m.versions += 1; X.mediaV[m.id].unshift({ v: m.versions, at: nowIso(), by: D.me().id, note: [up.nv[0] ? `Replaced with ${up.nv[0]}` : 'New version uploaded', up.nv[0] ? `استُبدل بـ ${up.nv[0]}` : 'رُفعت نسخة جديدة'], size: m.size + 40000 }); P.toast(t(`Version v${m.versions} added — posts keep their pinned version`, `أُضيفت v${m.versions} — تحتفظ المنشورات بنسختها المثبّتة`), { icon: 'layers' }); paint(); rerenderBehind(); }
      else if (rs && can('content')) { const from = +rs.dataset.restoreV; m.versions += 1; X.mediaV[m.id].unshift({ v: m.versions, at: nowIso(), by: D.me().id, note: [`Restored from v${from}`, `استعادة من v${from}`], size: m.size }); P.toast(t(`v${from} restored as v${m.versions}`, `استُعيدت v${from} كـ v${m.versions}`), { icon: 'history' }); paint(); rerenderBehind(); }
      else if (dl && dl.getAttribute('aria-disabled') !== 'true') P.confirm({ title: t('Delete this asset?', 'حذف هذا الملف؟'), danger: true, confirm: t('Delete', 'حذف'), text: t('All versions are removed. This can not be undone.', 'تُحذف كل النسخ. لا يمكن التراجع.'), onConfirm: () => { D.media.splice(D.media.indexOf(m), 1); $('[data-close]', el).click(); P.toast(t('Asset deleted', 'حُذف الملف'), { icon: 'trash' }); rerenderBehind(); } });
      else if (dl) P.toast(dl.title, { tone: 'amber', icon: 'lock' });
    });
  } });
}
const rerenderBehind = () => { if (location.hash.includes('/studio/media')) keep(); };
function mediaMount(root) {
  wireCommon(root);
  root.addEventListener('change', (e) => { const s = e.target.closest && e.target.closest('[data-seg="type"]'); if (s && typeof e.detail === 'string') setQ({ type: e.detail === 'all' ? '' : e.detail }); });
  let tm; root.addEventListener('input', (e) => { if (e.target.matches('[data-q]')) { clearTimeout(tm); tm = setTimeout(() => { P.setQuery({ q: e.target.value }); keep(); setTimeout(() => { const i = $('[data-q]'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 250); } });
  P.on(root, 'click', '[data-media]', (e, b) => mediaDrawer(b.dataset.media));
  P.on(root, 'click', '[data-upload]', () => { if (can('content')) uploadModal(curBrand(P.query())); });
}

/* =========================================================
   /studio/campaigns
   ========================================================= */
const campStatus = (c) => { const n = NOW(); return new Date(c.start) > n ? 'Upcoming' : new Date(c.end + 'T23:59:59Z') < n ? 'Ended' : 'Active'; };
const CAMP_ST = { Upcoming: ['blue', 'Upcoming', 'قادمة'], Active: ['green', 'Active', 'نشطة'], Ended: ['gray', 'Ended', 'منتهية'] };
const campBadge = (s) => P.ui.badge(t(CAMP_ST[s][1], CAMP_ST[s][2]), CAMP_ST[s][0], true);
const kfmt = (v, ref) => (ref < 1 ? P.fmt.pct(v) : P.fmt.num(v));
const kAtt = (k) => Math.min(1, k[3] / k[2]);
function campRender(params, q) {
  seed(); const cb = curBrand(q); const list = D.campaigns.filter((c) => cb === 'all' || c.brand === cb);
  const cards = list.map((c) => { const sp = (X.camp[c.id] || {}).spent || 0; const st = campStatus(c); const k = c.kpis[0];
    return `<article class="card st-camp-card" data-camp="${c.id}"><div class="row between" style="align-items:flex-start"><div style="min-width:0"><div class="row" style="gap:6px">${campBadge(st)}<span class="muted" style="font-size:12.5px">${bDot(c.brand)}${esc(bName(c.brand))}</span></div><h2 class="h2" style="margin-top:6px">${esc(L(c.name))}</h2><div class="muted">${esc(L(c.objective))}</div></div>${pmRow(c.channels)}</div>
      <dl class="st-facts"><div><dt>${t('Dates', 'التواريخ')}</dt><dd>${fkey(c.start)} – ${fkey(c.end, { month: 'short', day: 'numeric', year: 'numeric' })}</dd></div><div><dt>${t('Budget', 'الميزانية')}</dt><dd class="num">${P.fmt.money(sp, c.currency)} <span class="muted">/ ${P.fmt.money(c.budget, c.currency)}</span></dd></div><div><dt>${t('Owners', 'المسؤولون')}</dt><dd>${P.ui.avatars(c.owners, 'sm')}</dd></div></dl>
      <div><div class="row between" style="font-size:12.5px"><span class="muted">${esc(L([k[0], k[1]]))}</span><span class="num">${kfmt(k[3], k[2])} / ${kfmt(k[2], k[2])}</span></div>${P.ui.progress(kAtt(k), true)}</div>
      <div class="row between" style="margin-top:auto"><span class="muted">${P.fmt.num(D.posts.filter((p) => p.campaign === c.id).length)} ${t('linked posts', 'منشورات مرتبطة')}</span><span class="row"><button class="btn btn-sm" data-open-camp="${c.id}">${t('Details', 'التفاصيل')}</button></span></div></article>`; }).join('');
  return `${P.ui.pageHead(t('Campaigns', 'الحملات'), t('Objectives, budgets and KPIs — with every linked post in one place.', 'الأهداف والميزانيات ومؤشرات الأداء — وكل المنشورات المرتبطة في مكان واحد.'), `${P.ui.stateSwitcher('st-camps')}<button class="btn btn-dark" data-new-camp ${gate('campaign')}>${ic('plus', 16)}${t('New campaign', 'حملة جديدة')}</button>`)}
  <div id="st-camps"><div class="st-toolbar">${brandSeg(cb)}<span class="muted">${P.fmt.num(list.length)} ${t('campaigns', 'حملات')}</span></div>${list.length ? `<div class="grid g2">${cards}</div>` : `<div class="card">${P.ui.empty(t('No campaigns yet', 'لا حملات بعد'), t('Create one to group posts, budget and KPIs.', 'أنشئ حملة لتجميع المنشورات والميزانية والمؤشرات.'), '', 'target')}</div>`}</div>`;
}
function campDrawer(id) {
  const c = camp(id); if (!c) return;
  P.drawer({ title: L(c.name), body: '<div id="cd"></div>', onMount: (el) => {
    const root = $('#cd', el); gateGuard(el);
    const paint = () => {
      const sp = (X.camp[c.id] || {}).spent || 0; const st = campStatus(c); const days = Math.round((Date.parse(c.end) - NOW().getTime()) / 864e5);
      const linked = D.posts.filter((p) => p.campaign === c.id);
      root.innerHTML = `<div class="row wrap" style="gap:8px">${campBadge(st)}<span class="st-chip">${bDot(c.brand)}${esc(bName(c.brand))}</span>${st === 'Active' ? `<span class="muted">${t(`${days} days left`, `باقي ${P.fmt.num(days)} يوماً`)}</span>` : ''}</div>
      <p style="margin:10px 0 0">${esc(L(c.objective))}</p>
      <dl class="st-facts st-facts-2" style="margin-top:12px"><div><dt>${t('Dates', 'التواريخ')}</dt><dd>${fkey(c.start)} – ${fkey(c.end, { month: 'short', day: 'numeric', year: 'numeric' })}</dd></div><div><dt>${t('Owners', 'المسؤولون')}</dt><dd>${P.ui.avatars(c.owners, 'sm')} <span class="muted">${esc(c.owners.map(uname).join(', '))}</span></dd></div><div><dt>${t('Channels', 'القنوات')}</dt><dd>${pmRow(c.channels)}</dd></div><div><dt>${t('Currency', 'العملة')}</dt><dd>${esc(c.currency)}</dd></div></dl>
      <div class="card inset" style="padding:14px"><div class="row between"><b>${t('Budget', 'الميزانية')}</b><span class="num">${P.fmt.money(sp, c.currency)} <span class="muted">/ ${P.fmt.money(c.budget, c.currency)}</span></span></div>${P.ui.progress(c.budget ? sp / c.budget : 0)}<div class="row between muted" style="font-size:12.5px;margin-top:6px"><span>${P.fmt.pct(c.budget ? sp / c.budget : 0)} ${t('spent', 'مُنفق')}</span><span>${P.fmt.money(Math.max(0, c.budget - sp), c.currency)} ${t('remaining', 'متبقي')}</span></div></div>
      <h3 class="h3" style="margin:16px 0 6px">${t('KPIs — target vs actual', 'المؤشرات — المستهدف مقابل الفعلي')}</h3>
      <div class="table-wrap"><table class="table st-kpi"><thead><tr><th>${t('KPI', 'المؤشر')}</th><th>${t('Target', 'المستهدف')}</th><th>${t('Actual', 'الفعلي')}</th><th>${t('Attainment', 'التحقق')}</th></tr></thead><tbody>${c.kpis.map((k) => `<tr><td>${esc(L([k[0], k[1]]))}</td><td class="num">${kfmt(k[2], k[2])}</td><td class="num"><b>${kfmt(k[3], k[2])}</b></td><td style="min-width:120px"><div class="row" style="gap:8px">${P.ui.progress(kAtt(k), true)}<span class="num">${P.fmt.pct(k[3] / k[2])}</span></div></td></tr>`).join('')}</tbody></table></div>
      <div class="row between" style="margin:16px 0 4px"><h3 class="h3">${t('Linked posts', 'المنشورات المرتبطة')}</h3><button class="btn btn-sm" data-camp-post ${gate('content')}>${ic('plus', 14)}${t('New post', 'منشور جديد')}</button></div>
      <div class="list">${linked.map((p) => `<a class="list-item" href="#/studio/posts/${p.id}" data-go><span style="flex:1;min-width:0"><b class="st-trunc">${esc(pTitle(p))}</b><br><span class="muted">${pmRow(p.channels, 'xs')} ${t('Due', 'التسليم')} ${fkey(p.due)}</span></span>${stBadge(p.status)}${ic('chevRight', 15, 'class="flip muted"')}</a>`).join('') || `<div class="muted" style="padding:10px 4px">${t('No posts linked yet.', 'لا منشورات مرتبطة بعد.')}</div>`}</div>
      <div class="divider"></div><button class="btn" data-edit-camp ${gate('campaign')}>${ic('edit', 14)}${t('Edit campaign', 'تعديل الحملة')}</button>`;
    };
    paint();
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-go]')) { setTimeout(() => $('[data-close]', el) && $('[data-close]', el).click()); return; }
      if (e.target.closest('[data-edit-camp]') && can('campaign')) { campModal(c, () => { paint(); }); }
      if (e.target.closest('[data-camp-post]') && can('content')) { $('[data-close]', el).click(); newPostModal({ brandId: c.brand }); }
    });
  } });
}
function parseRange(v, fb) { if (!v) return fb; if (Array.isArray(v)) return { from: v[0], to: v[1] }; if (typeof v === 'object') return { from: v.from || v.start || fb.from, to: v.to || v.end || fb.to }; return fb; }
function campModal(c, done) {
  const isNew = !c; const init = c ? { ...c } : { brand: D.brands[0].id, name: ['', ''], objective: ['', ''], start: '2027-01-01', end: '2027-01-31', budget: 50000, currency: 'EGP', channels: ['instagram'], owners: [D.me().id], kpis: [['Reach', 'الوصول', 100000, 0]] };
  const vals = { brand: init.brand, range: { from: init.start, to: init.end }, budget: init.budget, channels: init.channels.slice(), owners: init.owners.slice(), reach: init.kpis[0][2] };
  P.modal({ title: isNew ? t('New campaign', 'حملة جديدة') : t('Edit campaign', 'تعديل الحملة'), size: '640px',
    body: `<div class="stack"><div class="form-grid">${P.ui.field(t('Name (English)', 'الاسم (إنجليزي)'), `<input class="input" id="cm-en" value="${esc(init.name[0])}">`, { req: true, id: 'cm-en' })}${P.ui.field(t('Name (Arabic)', 'الاسم (عربي)'), `<input class="input" id="cm-ar" dir="rtl" value="${esc(init.name[1])}">`, { req: true, id: 'cm-ar' })}</div>
    ${P.ui.field(t('Objective', 'الهدف'), `<input class="input" id="cm-ob" value="${esc(L(init.objective))}">`, { id: 'cm-ob' })}
    <div class="form-grid">${P.ui.field(t('Brand', 'العلامة'), xsel('brand', D.brands.map((b) => [b.id, b.name[0], b.name[1]]), init.brand))}${P.ui.field(t('Dates', 'التواريخ'), `<div class="x-daterange" data-name="range" data-from="${init.start}" data-to="${init.end}"></div>`)}</div>
    <div class="form-grid">${P.ui.field(t('Budget', 'الميزانية'), `<div class="x-money" data-name="budget" data-value="${init.budget}" data-currency="${esc(init.currency)}"></div>`)}${P.ui.field(t('Reach target', 'مستهدف الوصول'), `<div class="x-number" data-name="reach" data-value="${init.kpis[0][2]}" data-step="1000" data-min="0"></div>`)}</div>
    ${P.ui.field(t('Channels', 'القنوات'), `<div class="x-multiselect" data-name="channels" data-options='${attr(D.providers.map((p) => [p.id, p.name, p.name]))}' data-value='${attr(init.channels)}'></div>`)}
    ${P.ui.field(t('Owners', 'المسؤولون'), `<div class="x-avatar-picker" data-name="owners" data-value='${attr(init.owners)}'></div>`)}<div class="error-text" id="cm-err" hidden>${ic('alert', 12)}<span></span></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Save campaign', 'حفظ الحملة')}</button>`,
    onMount: (el, close) => { const live = collector(el, vals);
      $('[data-ok]', el).addEventListener('click', () => {
        const en = $('#cm-en', el), ar = $('#cm-ar', el); const bad = [en, ar].filter((i) => !i.value.trim()); [en, ar].forEach((i) => i.setAttribute('aria-invalid', String(!i.value.trim())));
        const rg = parseRange(live.range, { from: init.start, to: init.end });
        if (bad.length || rg.to < rg.from) { const er = $('#cm-err', el); er.hidden = false; $('span', er).textContent = bad.length ? t('Both names are required.', 'الاسمان مطلوبان.') : t('The end date is before the start date.', 'تاريخ النهاية قبل البداية.'); (bad[0] || el).focus && (bad[0] || el).focus(); return; }
        const num = (v, d) => { const n = typeof v === 'object' && v ? parseFloat(v.amount ?? v.value) : parseFloat(v); return isNaN(n) ? d : n; };
        const ob = $('#cm-ob', el).value.trim(); const data = { brand: live.brand, name: [en.value.trim(), ar.value.trim()], objective: [ob, ob], start: rg.from, end: rg.to, budget: num(live.budget, init.budget), channels: Array.isArray(live.channels) ? live.channels : init.channels, owners: Array.isArray(live.owners) ? live.owners : init.owners };
        const reach = num(live.reach, init.kpis[0][2]);
        if (isNew) { const nc = { id: 'cp' + (maxNum(D.campaigns, 'cp') + 1), currency: brand(data.brand).tz === 'Asia/Riyadh' ? 'SAR' : 'EGP', kpis: [['Reach', 'الوصول', reach, 0]], ...data }; D.campaigns.push(nc); X.camp[nc.id] = { spent: 0 }; }
        else { Object.assign(c, data); c.kpis[0][2] = reach; }
        close(); P.toast(isNew ? t('Campaign created', 'تم إنشاء الحملة') : t('Campaign updated', 'تم تحديث الحملة'), { icon: 'target' }); rerender(); done && done();
      }); } });
}
function campMount(root, params, q) {
  wireCommon(root);
  P.on(root, 'click', '[data-open-camp]', (e, b) => campDrawer(b.dataset.openCamp));
  P.on(root, 'click', '[data-new-camp]', () => { if (can('campaign')) campModal(null); });
  if (q.open && camp(q.open)) { P.setQuery({ open: '' }); setTimeout(() => campDrawer(q.open), 50); }
}

/* =========================================================
   /studio/queue  (publishing jobs, per-target status, reconciliation)
   ========================================================= */
const JOB_ORDER = ['Reconciliation Required', 'Failed', 'Publishing', 'Retrying', 'Scheduled', 'Published', 'Cancelled'];
const RESULT_LABEL = { ok: ['Accepted', 'مقبول'], auth_revoked: ['Auth revoked', 'تم إلغاء التفويض'], permission_denied: ['Permission denied', 'صلاحية مرفوضة'], timeout: ['Timeout after send', 'انتهاء مهلة بعد الإرسال'], rate_limited: ['Rate limited', 'تجاوز الحد'], manual_published: ['Marked published', 'علّم كمنشور'], manual_not_published: ['Marked not published', 'علّم كغير منشور'], invalidated: ['Invalidated', 'مُبطَل'], cancelled: ['Cancelled', 'ملغى'], account_disconnected: ['Account disconnected', 'تم فصل الحساب'], lookup: ['Provider lookup', 'فحص لدى المزود'] };
const RESULT_TONE = { ok: 'green', manual_published: 'green', rate_limited: 'amber', timeout: 'amber', lookup: 'blue' };
function attemptsHtml(j) {
  const rows = j.attempts.slice().reverse().map((a, i) => {
    const n = j.attempts.length - i; const tone = RESULT_TONE[a.result] || (['cancelled', 'invalidated', 'account_disconnected', 'manual_not_published'].includes(a.result) ? 'gray' : 'red');
    const diag = a.diag ? `<dl class="st-diag mono" dir="ltr">${Object.entries(a.diag).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v == null ? 'null' : v)}</dd></div>`).join('')}</dl>` : '';
    return `<li class="st-att" style="--tone:var(--${tone})"><span class="st-att-d"></span><div><div class="row wrap" style="gap:8px"><b>${t('Attempt', 'محاولة')} ${n}</b><span class="badge b-${tone === 'gray' ? 'gray' : tone}">${esc(L(RESULT_LABEL[a.result] || [a.result, a.result]))}</span><span class="muted mono" dir="ltr" style="font-size:11.5px">${esc(utcStr(a.at))}</span></div>${a.msg ? `<div style="margin-top:2px">${esc(L(a.msg))}</div>` : ''}${a.providerId ? `<div class="mono st-prov-id" dir="ltr" style="margin-top:2px">${t('provider id', 'معرّف المزود')}: ${esc(a.providerId)}</div>` : ''}${a.note ? `<div class="muted" style="margin-top:2px">${esc(a.note)}</div>` : ''}${diag}</div></li>`;
  }).join('');
  return `<div class="st-att-wrap"><ol class="st-atts">${rows || `<li class="muted">${t('No attempts yet — the job has not been picked up.', 'لا محاولات بعد — لم تُلتقط المهمة.')}</li>`}</ol><div class="st-sanit">${ic('shield', 13)}<span>${t('Sanitized diagnostics: tokens, headers and request bodies are never stored or shown.', 'تشخيصات منقّحة: لا تُخزَّن الرموز ولا الترويسات ولا محتوى الطلبات ولا تُعرض.')}</span></div>${j.idem ? `<div class="muted mono" dir="ltr" style="font-size:11.5px;margin-top:4px">idempotency-key: ${esc(j.idem)}</div>` : ''}</div>`;
}
function jobRowHtml(j, openIds) {
  const a = acct(j.account); const last = j.attempts[j.attempts.length - 1] || {}; const open = !!openIds[j.id];
  const lk = X.lookup[j.id]; const acctBad = ['reauth', 'disconnected'].includes(a.status);
  const act = []; let body = '';
  if (j.status === 'Scheduled') { body = `<span class="muted">${t('Sends', 'يُرسل')} ${esc(rel(j.at))}</span>`; act.push(`<button class="btn btn-sm" data-qa="resched" data-j="${j.id}" ${gate('publish')}>${ic('clock', 14)}${t('Reschedule…', 'إعادة جدولة…')}</button>`, `<button class="btn btn-sm btn-ghost" data-qa="cancel" data-j="${j.id}" ${gate('publish')}>${t('Cancel', 'إلغاء')}</button>`); }
  if (j.status === 'Publishing') { body = `<span>${ic('lock', 12)} ${t('Sending now — provider call in progress.', 'قيد الإرسال — استدعاء المزود جارٍ.')}</span>`; act.push(`<button class="btn btn-sm" aria-disabled="true" title="${esc(t('Locked: already sending', 'مقفل: قيد الإرسال'))}">${ic('lock', 14)}${t('Locked', 'مقفل')}</button>`); }
  if (j.status === 'Retrying') { body = `<div class="st-retry"><b>${t('Retrying', 'إعادة المحاولة')}</b> · ${t('attempt', 'محاولة')} ${j.attempts.length + 1}/${j.maxAttempts || 5}<div class="muted">${t('Next attempt', 'المحاولة التالية')}: <b class="num">${esc(ftime(j.nextAttempt, j.tz))}</b> (${esc(rel(j.nextAttempt))}) · ${t('exponential backoff, capped at 5 attempts', 'تراجع أسّي بحد 5 محاولات')}</div>${j.hint ? `<div class="st-hint">${ic('info', 13)} ${esc(L(j.hint))}</div>` : ''}</div>`; act.push(`<button class="btn btn-sm" data-qa="retry" data-j="${j.id}" ${gate('publish')}>${ic('refresh', 14)}${t('Retry now', 'إعادة الآن')}</button>`, `<button class="btn btn-sm btn-ghost" data-qa="cancel" data-j="${j.id}" ${gate('publish')}>${t('Stop retrying', 'إيقاف المحاولات')}</button>`); }
  if (j.status === 'Published') { const pid = last.providerId || ''; body = `<div class="st-evid">${ic('stCheckC', 14)}<span>${t('Provider post ID', 'معرّف المنشور لدى المزود')}</span><b class="mono" dir="ltr">${esc(pid)}</b><button class="btn btn-sm btn-ghost btn-icon" data-qa="copy" data-v="${esc(pid)}" aria-label="${esc(t('Copy provider post ID', 'نسخ معرّف المنشور'))}">${ic('copy', 13)}</button></div><div class="muted" style="font-size:12.5px">${t('Published', 'نُشر')} ${esc(fwhen(last.at || j.at, j.tz))} · ${last.result === 'manual_published' ? t('confirmed manually with evidence', 'مؤكد يدوياً بدليل') : t('confirmed by provider response', 'مؤكد باستجابة المزود')}</div>`; }
  if (j.status === 'Failed') {
    const reauth = ['auth_revoked', 'permission_denied'].includes(last.result);
    body = `<div style="color:var(--red)"><b>${esc(L(last.msg) || t('Publishing failed', 'فشل النشر'))}</b></div><div class="muted" style="font-size:12.5px">${reauth ? t('Actionable: the account needs to be reconnected before this can be retried.', 'قابل للمعالجة: يلزم إعادة ربط الحساب قبل إعادة المحاولة.') : t('Actionable: fix the content or retry.', 'قابل للمعالجة: عدّل المحتوى أو أعد المحاولة.')}</div>`;
    if (reauth || acctBad) act.push(`<a class="btn btn-sm btn-dark" href="#/studio/accounts?reauth=${a.id}">${ic('stPlug', 14)}${t('Reconnect account', 'إعادة ربط الحساب')}</a>`);
    act.push(`<a class="btn btn-sm" href="#/studio/posts/${j.post}">${ic('edit', 14)}${t('Edit content', 'تعديل المحتوى')}</a>`, `<button class="btn btn-sm" data-qa="retry" data-j="${j.id}" ${acctBad ? 'aria-disabled="true"' : gate('publish')} ${acctBad ? `data-why="${esc(t('Reconnect the account first', 'أعد ربط الحساب أولاً'))}" title="${esc(t('Reconnect the account first', 'أعد ربط الحساب أولاً'))}"` : ''}>${ic('refresh', 14)}${t('Retry', 'إعادة المحاولة')}</button>`);
  }
  if (j.status === 'Reconciliation Required') {
    body = `<div class="banner warn" style="padding:8px 10px"><span>${ic('alert', 16)}</span><div><b>${t('Uncertain send — outcome unknown.', 'إرسال غير مؤكد — النتيجة غير معروفة.')}</b><div style="font-size:12.5px">${t('The provider timed out after receiving the request. It may or may not have published. Do not resend blindly — that can create a duplicate.', 'انتهت مهلة المزود بعد استلام الطلب. قد يكون نُشر أو لا. لا تعد الإرسال بلا تحقق — قد ينتج تكرار.')}</div></div></div>${lk === 'checking' ? `<div class="muted" style="margin-top:6px"><span class="st-spin sm" aria-hidden="true"></span> ${t('Asking the provider…', 'جارٍ سؤال المزود…')}</div>` : lk === 'done' ? `<div class="st-lookup" role="status">${ic('info', 14)}<span>${t('Provider lookup: no post matching this content was found in the last 10 minutes. Provider search is eventually consistent, so this is not proof — decide below.', 'فحص المزود: لم يُعثر على منشور مطابق خلال آخر 10 دقائق. بحث المزود متّسق مع الوقت، فهذا ليس دليلاً — قرّر أدناه.')}</span></div>` : ''}`;
    act.push(`<button class="btn btn-sm" data-qa="check" data-j="${j.id}" ${lk === 'checking' ? 'aria-disabled="true"' : ''}>${ic('search', 14)}${t('Check with provider', 'تحقق لدى المزود')}</button>`, `<button class="btn btn-sm btn-dark" data-qa="markpub" data-j="${j.id}" ${gate('publish')}>${ic('check', 14)}${t('Mark as published (evidence)…', 'تعليم كمنشور (دليل)…')}</button>`, `<button class="btn btn-sm" data-qa="marknot" data-j="${j.id}" ${gate('publish')}>${ic('refresh', 14)}${t('Mark as not published → resend…', 'تعليم كغير منشور ← إعادة إرسال…')}</button>`);
  }
  if (j.status === 'Cancelled') body = `<span class="muted">${esc(L(last.msg) || t('Cancelled — nothing was sent.', 'أُلغيت — لم يُرسل شيء.'))}</span>`;
  return `<div class="st-qjob" data-job="${j.id}" data-s="${j.status}" id="job-${j.id}">
    <div class="st-qj-main"><div class="st-qj-t"><span class="row" style="gap:10px">${pm(a.provider, 'lg')}<span style="min-width:0"><b class="st-trunc">${esc(a.handle)}</b><br><span class="muted" style="font-size:12.5px">${esc(prov(a.provider).name)} · ${accBadge(a.status)}</span></span></span></div>
      <div class="st-qj-s">${stBadge(j.status)}<div class="st-qj-body">${body}</div></div>
      <div class="st-qj-w"><b class="num">${esc(fwhen(j.at, j.tz))}</b><span class="muted" style="font-size:12.5px">${esc(tzTag(j.at, j.tz))}</span><span class="mono muted" dir="ltr" style="font-size:11.5px">${esc(utcStr(j.at))}</span></div>
      <div class="st-qj-a"><div class="row wrap" style="justify-content:flex-end;gap:6px">${act.join('')}</div></div></div>
    <button class="st-qj-tog" data-qa="toggle" data-j="${j.id}" aria-expanded="${open}" aria-controls="att-${j.id}">${ic('chevDown', 14)}${t('Attempts', 'المحاولات')} (${P.fmt.num(j.attempts.length)})</button>
    <div id="att-${j.id}" ${open ? '' : 'hidden'}>${open ? attemptsHtml(j) : ''}</div></div>`;
}
function queueRender(params, q) {
  seed(); const cb = curBrand(q); const sts = csv(q.status); const only = q.post || '';
  let jobs = D.jobs.filter((j) => (cb === 'all' || jobBrand(j) === cb) && (!only || j.post === only));
  const counts = Object.fromEntries(JOB_ORDER.map((s) => [s, jobs.filter((j) => j.status === s).length]));
  if (sts.length) jobs = jobs.filter((j) => sts.includes(j.status));
  X.openJobs = X.openJobs || {}; if (q.focus && D.jobs.find((j) => j.id === q.focus)) X.openJobs[q.focus] = true;
  const groups = {}; jobs.forEach((j) => (groups[j.post] ||= []).push(j));
  const rank = (a) => Math.min(...a.map((j) => JOB_ORDER.indexOf(j.status)));
  const posts = Object.keys(groups).sort((a, b) => rank(groups[a]) - rank(groups[b]) || new Date(groups[a][0].at) - new Date(groups[b][0].at));
  const chips = JOB_ORDER.map((s) => `<button class="chip" data-fstatus="${s}" aria-pressed="${sts.includes(s)}" style="--sc:var(--${sc(s)})"><span class="st-sdot"></span>${esc(t(s, D.statusMeta[s].ar))}<b class="num">${counts[s]}</b></button>`).join('');
  const cards = posts.map((pid) => { const p = post(pid); const js = groups[pid].sort((a, b) => JOB_ORDER.indexOf(a.status) - JOB_ORDER.indexOf(b.status));
    const all = jobsOf(pid); const pub = all.filter((j) => j.status === 'Published').length; const badN = all.filter((j) => ['Failed', 'Reconciliation Required'].includes(j.status)).length; const live = all.filter((j) => j.status !== 'Cancelled').length;
    return `<section class="card st-qpost" aria-labelledby="qp-${pid}"><div class="card-head" style="margin-bottom:8px"><div style="min-width:0"><h2 class="h3 st-trunc" id="qp-${pid}"><a href="#/studio/posts/${pid}">${esc(pTitle(p))}</a></h2><div class="sub">${bDot(p.brand)}${esc(bName(p.brand))} · v${p.version} · ${P.fmt.num(live)} ${t('target(s)', 'قناة')}</div></div><div class="row">${stBadge(p.status)}<a class="btn btn-sm btn-ghost" href="#/studio/posts/${pid}">${t('Open post', 'فتح المنشور')}</a></div></div>
      ${pub && badN ? `<div class="banner warn st-partial" role="status">${ic('alert', 16)}<div><b>${t(`Partial success — published on ${pub} of ${live} targets.`, `نجاح جزئي — نُشر على ${P.fmt.num(pub)} من ${P.fmt.num(live)} قنوات.`)}</b> ${t('Each target settles on its own: fix the failed ones without touching what already went out.', 'كل قناة تستقر وحدها: عالج الفاشلة دون المساس بما نُشر.')}</div></div>` : ''}
      <div class="st-qjobs">${js.map((j) => jobRowHtml(j, X.openJobs)).join('')}</div></section>`; }).join('');
  return `${P.ui.pageHead(t('Publishing queue', 'طابور النشر'), t('One job per target. Each succeeds, retries or fails independently — with evidence and next steps.', 'مهمة لكل قناة. تنجح أو تعيد أو تفشل باستقلالية — مع الدليل والخطوات التالية.'), P.ui.stateSwitcher('st-queue'))}
  <div id="st-queue"><div class="st-toolbar wrap">${brandSeg(cb)}<span class="muted">${only ? `<a class="chip" href="#/studio/queue" style="height:26px">${ic('x', 12)}${esc(pTitle(post(only) || { title: [only, only] }))}</a>` : ''}</span></div>
    <div class="st-chips" role="group" aria-label="${t('Filter by job status', 'تصفية حسب حالة المهمة')}">${chips}</div>
    <div class="stack" style="--gap:16px;margin-top:14px">${cards || `<div class="card">${P.ui.empty(t('No jobs match', 'لا مهام مطابقة'), t('Clear the filters to see every job.', 'امسح الفلاتر لعرض كل المهام.'), '', 'bolt')}</div>`}</div></div>`;
}
function setJob(j, status, attempt) { j.status = status; if (attempt) j.attempts.push({ at: nowIso(), ...attempt }); syncPost(j.post); }
function queueMount(root, params, q) {
  wireCommon(root);
  const j$ = (id) => D.jobs.find((j) => j.id === id);
  P.on(root, 'click', '[data-fstatus]', (e, b) => { const cur = csv(P.query().status); const s = b.dataset.fstatus; setQ({ status: (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]).join(',') }); });
  P.on(root, 'click', '[data-qa]', (e, b) => {
    if (b.matches('a')) return; const act = b.dataset.qa; const j = j$(b.dataset.j);
    if (b.getAttribute('aria-disabled') === 'true') { if (b.dataset.why) P.toast(b.dataset.why, { tone: 'amber', icon: 'lock' }); return; }
    if (act === 'toggle') { X.openJobs[j.id] = !X.openJobs[j.id]; keep(); return; }
    if (act === 'copy') { try { navigator.clipboard && navigator.clipboard.writeText(b.dataset.v); } catch (er) { /* clipboard unavailable in file:// */ } P.toast(t('Provider post ID copied', 'تم نسخ معرّف المنشور'), { icon: 'copy' }); return; }
    if (['resched', 'cancel', 'retry', 'markpub', 'marknot'].includes(act) && !can('publish')) return;
    if (act === 'resched') return rescheduleDialog([j]);
    if (act === 'cancel') return P.confirm({ title: j.status === 'Retrying' ? t('Stop retrying?', 'إيقاف المحاولات؟') : t('Cancel this job?', 'إلغاء هذه المهمة؟'), danger: true, confirm: t('Cancel job', 'إلغاء المهمة'), text: t(`Nothing will be sent to ${acct(j.account).handle}. Other targets of the post are not affected.`, `لن يُرسل شيء إلى ${acct(j.account).handle}. القنوات الأخرى للمنشور لا تتأثر.`), onConfirm: () => { setJob(j, 'Cancelled', { result: 'cancelled', msg: ['Cancelled by user before send', 'أُلغيت من المستخدم قبل الإرسال'] }); P.toast(t('Job cancelled', 'أُلغيت المهمة'), { icon: 'x' }); keep(); } });
    if (act === 'retry') { setJob(j, 'Publishing'); j.startedAt = nowIso(); keep(); setTimeout(() => { setJob(j, 'Published', { result: 'ok', providerId: 'sim_' + hash(j.id + Date.now()).toString(36), diag: { http: 200, code: 'ok', phase: 'publish', requestId: 'req_' + hash(j.id).toString(16).slice(0, 6) } }); P.toast(t('Published (test double accepted the retry)', 'تم النشر (قبل المحاكي إعادة المحاولة)'), { icon: 'stCheckC' }); if (location.hash.includes('/studio/queue')) keep(); }, 1300); return; }
    if (act === 'check') { X.lookup[j.id] = 'checking'; keep(); setTimeout(() => { X.lookup[j.id] = 'done'; j.attempts.push({ at: nowIso(), result: 'lookup', msg: ['Lookup: no matching post found in the last 10 minutes (inconclusive)', 'فحص: لا منشور مطابق خلال آخر 10 دقائق (غير حاسم)'], diag: { http: 200, code: 'no_match', phase: 'lookup', requestId: 'req_' + hash(j.id + 'l').toString(16).slice(0, 6) } }); if (location.hash.includes('/studio/queue')) keep(); }, 1200); return; }
    if (act === 'markpub') {
      return P.modal({ title: t('Mark as published', 'تعليم كمنشور'), size: '540px', body: `<p class="muted" style="margin-top:0">${t('Only do this if you can see the post on the network. Evidence is stored with the audit trail.', 'افعل هذا فقط إن رأيت المنشور على الشبكة. يُحفظ الدليل في سجل التدقيق.')}</p><div class="stack">${P.ui.field(t('Provider post ID or URL', 'معرّف المنشور أو رابطه'), `<input class="input mono" dir="ltr" id="mp-ev" placeholder="e.g. 17895432188 or https://facebook.com/…" autocomplete="off">`, { req: true, id: 'mp-ev' })}${P.ui.field(t('Note (optional)', 'ملاحظة (اختياري)'), `<textarea class="textarea" id="mp-nt" rows="2"></textarea>`, { id: 'mp-nt' })}</div>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-ok>${t('Confirm published', 'تأكيد النشر')}</button>`,
        onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { const i = $('#mp-ev', el); if (!i.value.trim()) { i.setAttribute('aria-invalid', 'true'); i.focus(); return; } setJob(j, 'Published', { result: 'manual_published', providerId: i.value.trim(), note: $('#mp-nt', el).value.trim() || t('Confirmed manually by ' + uname(D.me().id), 'تأكيد يدوي من ' + uname(D.me().id)) }); close(); P.toast(t('Marked as published with evidence', 'عُلّم كمنشور مع الدليل'), { icon: 'stCheckC' }); keep(); }) });
    }
    if (act === 'marknot') {
      return P.modal({ title: t('Mark as not published → resend', 'تعليم كغير منشور ← إعادة إرسال'), size: '540px', body: `<div class="banner danger" role="alert">${ic('alert', 18)}<div><b>${t('Duplicate risk', 'خطر التكرار')}</b><div>${t('If the post actually went out, resending publishes it twice. A new idempotency key is used, so the provider can not de-duplicate it for you.', 'إن كان المنشور قد نُشر فإعادة الإرسال تنشره مرتين. يُستخدم مفتاح جديد لذا لا يستطيع المزود إزالة التكرار نيابةً عنك.')}</div></div></div><label class="x-check" style="margin-top:12px"><input type="checkbox" id="mn-ok"> <span>${t('I checked the provider and the post does not exist.', 'تحققت لدى المزود وأن المنشور غير موجود.')}</span></label>`, foot: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn btn-danger" data-ok aria-disabled="true" style="opacity:.45">${t('Resend', 'إعادة الإرسال')}</button>`,
        onMount: (el, close) => { const ok = $('[data-ok]', el), cb = $('#mn-ok', el); cb.addEventListener('change', () => { ok.setAttribute('aria-disabled', String(!cb.checked)); ok.style.opacity = cb.checked ? '' : '.45'; });
          ok.addEventListener('click', () => { if (!cb.checked) return; j.at = new Date(NOW().getTime() + 2 * 60000).toISOString(); j.idem = `plan-${j.id}-a${j.attempts.length + 1}`; setJob(j, 'Scheduled', { result: 'manual_not_published', msg: ['Marked not published by user — resend queued with a new idempotency key', 'علّمه المستخدم كغير منشور — أُدرجت إعادة إرسال بمفتاح جديد'] }); close(); P.toast(t('Resend queued in ~2 minutes', 'أُدرجت إعادة الإرسال خلال دقيقتين تقريباً'), { icon: 'refresh' }); keep(); }); } });
    }
  });
  if (q.focus) { const el = $('#job-' + q.focus, root); if (el) { el.classList.add('focus'); el.scrollIntoView({ block: 'center' }); P.setQuery({ focus: '' }); } }
}

/* =========================================================
   /studio/analytics
   ========================================================= */
function metricRows() {
  if (X.mrows) return X.mrows;
  const spec = [['instagram', 'b1', 'cp1', ['Barista tips reel', 'ريلز نصائح الباريستا'], 26, 30], ['instagram', 'b1', 'cp1', ['Weekend latte-art carousel', 'كاروسيل فن اللاتيه'], 17, 19], ['facebook', 'b1', 'cp1', ['Loyalty card launch', 'إطلاق بطاقة الولاء'], 9, 8], ['instagram', 'b1', null, ['Customer story: Amira', 'قصة عميل: أميرة'], 14, 16], ['facebook', 'b1', 'cp1', ['Holiday menu', 'قائمة العطلات'], 8, 6], ['linkedin', 'b2', 'cp2', ['Winter lookbook', 'كتالوج الشتاء'], 12, 11], ['linkedin', 'b2', 'cp2', ['Showroom open evening promo', 'ترويج الأمسية المفتوحة'], 6, 5], ['linkedin', 'b2', null, ['Atlas Home brand film', 'فيلم أطلس هوم'], 5, 4], ['facebook', 'b1', null, ['Customer thanks wall', 'جدار شكر العملاء'], 3, 3]];
  const R = D.socialMetrics.reach.reduce((a, b) => a + b, 0), E = D.socialMetrics.engagement.reduce((a, b) => a + b, 0);
  const sr = spec.reduce((a, s) => a + s[4], 0), se = spec.reduce((a, s) => a + s[5], 0); let ra = 0, ea = 0;
  X.mrows = spec.map((s, i) => { const last = i === spec.length - 1; const reach = last ? R - ra : Math.round((R * s[4]) / sr); const eng = last ? E - ea : Math.round((E * s[5]) / se); ra += reach; ea += eng; return { provider: s[0], brand: s[1], campaign: s[2], title: s[3], reach, eng, imp: Math.round(reach * 1.46), clicks: Math.round(eng * 0.34) }; });
  return X.mrows;
}
function providerHealth() {
  return D.providers.map((p) => { const as = D.socialAccounts.filter((a) => a.provider === p.id); let st = 'ok', why = null;
    if (!as.length) { st = 'none'; why = ['Not connected for any brand', 'غير مرتبط بأي علامة']; }
    else if (as.some((a) => a.status === 'reauth')) { st = 'reauth'; const a = as.find((x) => x.status === 'reauth'); why = [`Token expired ${fkey(a.expires, { month: 'short', day: 'numeric' })} — no data since then`, `انتهى الرمز ${fkey(a.expires, { month: 'short', day: 'numeric' })} — لا بيانات منذ ذلك الحين`]; }
    else if (as.every((a) => a.status === 'test')) { st = 'test'; why = ['Test mode — nothing published to a real network yet', 'وضع الاختبار — لم يُنشر شيء على شبكة حقيقية بعد']; }
    else if (as.every((a) => a.status === 'disconnected')) { st = 'off'; why = ['Disconnected', 'غير متصل']; }
    else if (D.capabilityMatrix[p.id].analytics === 'unavailable') { st = 'unav'; why = ['Provider offers no analytics API', 'المزود لا يوفر واجهة تحليلات']; }
    return { p, st, why, acc: as[0] }; });
}
function lineChart(vals, labels, { color = 'brand', name }) {
  const W = 560, H = 220, pl = 46, pr = 14, pt = 16, pb = 28; const max = (() => { const m = Math.max(...vals); const p = Math.pow(10, Math.floor(Math.log10(m))); return Math.ceil(m / p) * p; })();
  const x = (i) => pl + ((W - pl - pr) * i) / (vals.length - 1), y = (v) => pt + (H - pt - pb) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f); const pts = vals.map((v, i) => [x(i), y(v)]);
  const path = pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" class="st-chart" role="img" aria-label="${esc(name)}: ${vals.map((v, i) => labels[i] + ' ' + v).join(', ')}" preserveAspectRatio="xMidYMid meet"><g class="grid">${ticks.map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${P.fmt.num(v, { notation: 'compact' })}</text>`).join('')}</g>
    <path class="area st-c-${color}" d="${path} L${x(vals.length - 1)} ${y(0)} L${x(0)} ${y(0)} Z"/><path class="line st-c-${color}" d="${path}"/>${pts.map((q, i) => `<circle class="dot st-c-${color}" cx="${q[0]}" cy="${q[1]}" r="3.5"><title>${esc(labels[i])}: ${P.fmt.num(vals[i])}</title></circle>`).join('')}<g class="xl">${labels.map((l, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`).join('')}</g></svg>`;
}
function barChart(vals, labels, { name }) {
  const W = 560, H = 220, pl = 46, pr = 14, pt = 16, pb = 28; const max = (() => { const m = Math.max(...vals); const p = Math.pow(10, Math.floor(Math.log10(m))); return Math.ceil(m / p) * p; })();
  const bw = ((W - pl - pr) / vals.length) * 0.56; const cx = (i) => pl + ((W - pl - pr) * (i + 0.5)) / vals.length; const y = (v) => pt + (H - pt - pb) * (1 - v / max); const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  return `<svg viewBox="0 0 ${W} ${H}" class="st-chart" role="img" aria-label="${esc(name)}: ${vals.map((v, i) => labels[i] + ' ' + v).join(', ')}"><g class="grid">${ticks.map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${P.fmt.num(v, { notation: 'compact' })}</text>`).join('')}</g>
    ${vals.map((v, i) => `<rect class="bar" x="${cx(i) - bw / 2}" y="${y(v)}" width="${bw}" height="${y(0) - y(v)}" rx="5"><title>${esc(labels[i])}: ${P.fmt.num(v)}</title></rect>`).join('')}<g class="xl">${labels.map((l, i) => `<text x="${cx(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`).join('')}</g></svg>`;
}
function analyticsRender(params, q) {
  seed(); const cb = curBrand(q); const by = ['platform', 'brand', 'campaign', 'content'].includes(q.by) ? q.by : 'platform';
  const rows = metricRows().filter((r) => cb === 'all' || r.brand === cb); const health = providerHealth();
  const days = Array.from({ length: 7 }, (_, i) => fkey(addDays('2026-12-04', i)));
  const tot = rows.reduce((a, r) => ({ reach: a.reach + r.reach, eng: a.eng + r.eng, imp: a.imp + r.imp, clicks: a.clicks + r.clicks }), { reach: 0, eng: 0, imp: 0, clicks: 0 });
  const scale = (arr) => (cb === 'all' ? arr : arr.map((v) => Math.round((v * tot.reach) / (D.socialMetrics.reach.reduce((a, b) => a + b, 0) || 1))));
  const reachS = scale(D.socialMetrics.reach), engS = cb === 'all' ? D.socialMetrics.engagement : D.socialMetrics.engagement.map((v) => Math.round((v * tot.eng) / (D.socialMetrics.engagement.reduce((a, b) => a + b, 0) || 1)));
  const keyOf = { platform: (r) => r.provider, brand: (r) => r.brand, campaign: (r) => r.campaign || '—', content: (r) => L(r.title) + '|' + r.provider };
  const groups = {}; rows.forEach((r) => { const k = keyOf[by](r); const g = (groups[k] ||= { k, reach: 0, eng: 0, imp: 0, clicks: 0, r }); g.reach += r.reach; g.eng += r.eng; g.imp += r.imp; g.clicks += r.clicks; });
  let list = Object.values(groups);
  if (by === 'platform') D.providers.forEach((p) => { if (!groups[p.id]) list.push({ k: p.id, reach: 0, eng: 0, imp: 0, clicks: 0, missing: true, r: { provider: p.id } }); });
  list.sort((a, b) => b.reach - a.reach); const mx = Math.max(...list.map((g) => g.reach), 1);
  const gName = (g) => by === 'platform' ? `<span class="row" style="gap:8px">${pm(g.k, 'sm')}${esc(prov(g.k).name)}</span>` : by === 'brand' ? `${bDot(g.k)}${esc(bName(g.k))}` : by === 'campaign' ? esc(g.k === '—' ? t('No campaign', 'بدون حملة') : L(camp(g.k).name)) : `<span class="row" style="gap:8px">${pm(g.r.provider, 'sm')}${esc(L(g.r.title))}</span>`;
  const hh = Object.fromEntries(health.map((h) => [h.p.id, h]));
  const miss = (g) => by === 'platform' && hh[g.k] && hh[g.k].st !== 'ok';
  const bars = list.map((g) => `<div class="st-hbar" data-missing="${!!(g.missing || miss(g))}"><span class="st-hb-l">${gName(g)}</span><div class="st-hb-bar" role="img" aria-label="${g.reach}"><i style="width:${(g.reach / mx) * 100}%"></i></div><b class="num">${g.reach ? P.fmt.num(g.reach, { notation: 'compact' }) : '—'}</b>${miss(g) ? `<span class="st-nodata" title="${esc(L(hh[g.k].why))}">${ic('alert', 12)}${t('No data', 'لا بيانات')}</span>` : ''}</div>`).join('');
  const trs = list.map((g) => `<tr><td>${gName(g)}</td><td class="num">${g.reach ? P.fmt.num(g.reach) : '—'}</td><td class="num">${g.imp ? P.fmt.num(g.imp) : '—'}</td><td class="num">${g.eng ? P.fmt.num(g.eng) : '—'}</td><td class="num">${g.reach ? P.fmt.pct(g.eng / g.reach) : '—'}</td><td class="num">${g.clicks ? P.fmt.num(g.clicks) : '—'}</td><td>${miss(g) ? `<span class="badge b-amber">${ic('alert', 11)}${t('Missing', 'مفقود')}</span>` : g.missing ? `<span class="badge">${t('No posts', 'لا منشورات')}</span>` : `<span class="badge b-green">${t('Complete', 'مكتمل')}</span>`}</td></tr>`).join('');
  const hrows = health.map((h) => { const tone = h.st === 'ok' ? 'green' : h.st === 'none' || h.st === 'off' ? 'gray' : 'amber'; return `<li class="st-health" data-st="${h.st}">${pm(h.p.id, 'sm')}<span style="flex:1;min-width:0"><b>${esc(h.p.name)}</b><br><span class="muted" style="font-size:12.5px">${h.st === 'ok' ? t('Data fresh — last sync in the snapshot window', 'بيانات حديثة — آخر مزامنة ضمن نافذة اللقطة') : esc(L(h.why))}</span></span>${P.ui.badge(h.st === 'ok' ? t('Complete', 'مكتمل') : h.st === 'none' ? t('Not connected', 'غير مرتبط') : t('Missing data', 'بيانات مفقودة'), tone)}${h.acc && ['reauth', 'disconnected'].includes(h.acc.status) ? `<a class="btn btn-sm" href="#/studio/accounts?reauth=${h.acc.id}">${t('Reconnect', 'إعادة الربط')}</a>` : ''}</li>`; }).join('');
  const snapshot = '2026-12-10T07:00:00Z'; const tz = 'Africa/Cairo';
  return `${P.ui.pageHead(t('Analytics', 'التحليلات'), t('Reach and engagement by platform, brand, campaign and content — with honest “missing data” markers.', 'الوصول والتفاعل حسب المنصة والعلامة والحملة والمحتوى — مع مؤشرات صريحة للبيانات المفقودة.'), `${P.ui.stateSwitcher('st-analytics')}<button class="btn" data-refresh>${ic('refresh', 16)}${t('Refresh snapshot', 'تحديث اللقطة')}</button>`)}
  <div id="st-analytics"><div class="banner info st-banner" role="note">${ic('clock', 18)}<div><b>${t('Snapshot', 'اللقطة')}: ${esc(fwhen(snapshot, tz))} (${esc(tzTag(snapshot, tz))})</b> · ${t('last 7 days (Dec 4 – Dec 10)', 'آخر 7 أيام (4 – 10 ديسمبر)')}<div style="color:var(--ink-2)">${t('Metrics refresh every 6 hours; Instagram and Facebook insights can lag up to 24 hours. Figures come from the provider test double and are sample data.', 'تُحدَّث المقاييس كل 6 ساعات؛ وقد تتأخر رؤى إنستغرام وفيسبوك حتى 24 ساعة. الأرقام من محاكي المزود وهي بيانات تجريبية.')}</div></div></div>
  <div class="st-toolbar wrap" style="margin-top:14px">${brandSeg(cb)}</div>
  <div class="grid g4 mb">${P.ui.kpi(t('Reach', 'الوصول'), P.fmt.num(tot.reach), { icon: 'eye', delta: t('unique accounts reached', 'حسابات فريدة وصلت'), deltaTone: 'blue' })}${P.ui.kpi(t('Impressions', 'مرات الظهور'), P.fmt.num(tot.imp), { icon: 'chart', delta: t('total views', 'إجمالي المشاهدات'), deltaTone: 'blue' })}${P.ui.kpi(t('Engagements', 'التفاعلات'), P.fmt.num(tot.eng), { icon: 'stHeart', delta: `${P.fmt.pct(tot.reach ? tot.eng / tot.reach : 0)} ${t('engagement rate', 'معدل التفاعل')}`, deltaTone: 'green' })}${P.ui.kpi(t('Link clicks', 'نقرات الروابط'), P.fmt.num(tot.clicks), { icon: 'link', delta: t('to site or profile', 'إلى الموقع أو الملف'), deltaTone: 'teal' })}</div>
  <div class="grid g2 mb"><section class="card"><div class="card-head"><div><h2 class="h3">${t('Reach per day', 'الوصول يومياً')}</h2><div class="sub">${t('All connected providers with data', 'كل المزودين المتصلين الذين لديهم بيانات')}</div></div></div>${lineChart(reachS, days, { name: t('Reach per day', 'الوصول يومياً') })}</section>
    <section class="card"><div class="card-head"><div><h2 class="h3">${t('Engagements per day', 'التفاعلات يومياً')}</h2><div class="sub">${t('Likes, comments, shares, saves', 'إعجابات وتعليقات ومشاركات وحفظ')}</div></div></div>${barChart(engS, days, { name: t('Engagements per day', 'التفاعلات يومياً') })}</section></div>
  <section class="card mb"><div class="card-head"><div><h2 class="h3">${t('Breakdown', 'التوزيع')}</h2><div class="sub">${t('Reach by selected dimension. Hatched bars have missing provider data.', 'الوصول حسب البُعد المحدد. الأعمدة المخططة بياناتها المفقودة من المزود.')}</div></div>${P.ui.seg([['platform', t('Platform', 'المنصة')], ['brand', t('Brand', 'العلامة')], ['campaign', t('Campaign', 'الحملة')], ['content', t('Content', 'المحتوى')]], by, 'by')}</div>
    <div class="st-hbars">${bars}</div><div class="table-wrap" style="margin-top:14px"><table class="table"><thead><tr><th>${t('Name', 'الاسم')}</th><th>${t('Reach', 'الوصول')}</th><th>${t('Impressions', 'الظهور')}</th><th>${t('Engagements', 'التفاعلات')}</th><th>${t('Eng. rate', 'معدل التفاعل')}</th><th>${t('Clicks', 'النقرات')}</th><th>${t('Data', 'البيانات')}</th></tr></thead><tbody>${trs}</tbody></table></div></section>
  <section class="card"><div class="card-head"><div><h2 class="h3">${t('Data completeness by provider', 'اكتمال البيانات لكل مزود')}</h2><div class="sub">${t('Why a number may be missing — and how to fix it.', 'لماذا قد يغيب رقم — وكيف تصلحه.')}</div></div></div><ul class="st-healths" role="list">${hrows}</ul></section></div>`;
}
function analyticsMount(root) {
  wireCommon(root);
  root.addEventListener('change', (e) => { const s = e.target.closest && e.target.closest('[data-seg="by"]'); if (s && typeof e.detail === 'string') setQ({ by: e.detail }); });
  P.on(root, 'click', '[data-refresh]', (e, b) => { b.setAttribute('aria-disabled', 'true'); P.toast(t('Snapshot refresh queued — providers are polled at most every 6 hours', 'أُدرج تحديث اللقطة — تُستطلع المنصات كل 6 ساعات على الأكثر'), { icon: 'refresh' }); setTimeout(() => b.removeAttribute('aria-disabled'), 1500); });
}

/* =========================================================
   /studio/inbox
   ========================================================= */
const inboxGated = (pid) => D.capabilityMatrix[pid].messages === 'unavailable' && D.capabilityMatrix[pid].comments === 'unavailable';
const QUICK = [['Thanks for reaching out! 🙏', 'شكراً لتواصلكم! 🙏'], ['Yes — all branches are included.', 'نعم — كل الفروع مشمولة.'], ['Please DM us your order number.', 'يرجى مراسلتنا برقم الطلب.']];
function inboxRender(params, q) {
  seed(); const cb = curBrand(q); const s = ['open', 'done', 'all'].includes(q.s) ? q.s : 'open'; const accSel = q.acc || '';
  const accs = D.socialAccounts.filter((a) => cb === 'all' || a.brand === cb);
  const items = D.inbox.filter((m) => { const a = acct(m.account); return a && (cb === 'all' || a.brand === cb) && (s === 'all' || m.status === s) && (!accSel || m.account === accSel); }).sort((a, b) => new Date(b.at) - new Date(a.at));
  const gatedAcc = accSel && acct(accSel) && inboxGated(acct(accSel).provider) ? acct(accSel) : null;
  const sel = !gatedAcc ? D.inbox.find((m) => m.id === (q.item || '')) || items[0] : null;
  X.inboxSel = sel ? sel.id : null;
  const chips = `<button class="chip" data-acc="" aria-pressed="${!accSel}">${t('All accounts', 'كل الحسابات')}</button>${accs.map((a) => { const g = inboxGated(a.provider); return `<button class="chip" data-acc="${a.id}" aria-pressed="${accSel === a.id}" ${g ? `title="${esc(t('Inbox unavailable for ' + prov(a.provider).name, 'الوارد غير متاح لـ ' + prov(a.provider).name))}"` : ''}>${pm(a.provider, 'xs')}${esc(a.handle)}${g ? ic('lock', 12) : ''}</button>`; }).join('')}`;
  const list = items.map((m) => { const a = acct(m.account); return `<button class="st-ib-i" data-item="${m.id}" aria-current="${sel && sel.id === m.id}" data-done="${m.status === 'done'}"><span class="row" style="gap:8px">${pm(a.provider, 'sm')}<b class="st-trunc" style="flex:1">${esc(m.from)}</b><span class="muted" style="font-size:12px">${esc(rel(m.at))}</span></span><span class="st-trunc-2 muted" style="margin-top:2px">${esc(L(m.text))}</span><span class="row" style="gap:6px;margin-top:6px"><span class="badge ${m.kind === 'message' ? 'b-violet' : 'b-blue'}">${m.kind === 'message' ? t('Message', 'رسالة') : t('Comment', 'تعليق')}</span>${m.status === 'done' ? `<span class="badge b-green">${ic('check', 11)}${t('Done', 'منتهٍ')}</span>` : ''}${m.assignee ? P.ui.avatar(m.assignee, 'sm') : `<span class="muted" style="font-size:12px">${t('Unassigned', 'غير مُسند')}</span>`}</span></button>`; }).join('');
  let thread = '';
  if (gatedAcc) { const pr = prov(gatedAcc.provider); thread = `<div class="st-ib-gated">${P.ui.empty(t(`Inbox is unavailable for ${pr.name}`, `الوارد غير متاح لـ ${pr.name}`), `${esc(L(UNAV[gatedAcc.provider] || ['The provider does not expose comments or messages.', 'المزود لا يوفر التعليقات أو الرسائل.']))}<br>${t('Replies for this account have to be handled in the provider’s own app. Nothing is synced here.', 'يجب التعامل مع ردود هذا الحساب في تطبيق المزود نفسه. لا شيء يُزامَن هنا.')}`, `<a class="btn btn-sm" href="#/studio/accounts" data-matrix>${t('See capability matrix', 'عرض مصفوفة القدرات')}</a>`, 'stBan')}</div>`; }
  else if (!sel) thread = `<div class="st-ib-gated">${P.ui.empty(t('Inbox zero', 'لا رسائل'), t('Nothing matches this filter.', 'لا شيء يطابق هذا الفلتر.'), '', 'inbox')}</div>`;
  else { const a = acct(sel.account); const msgs = X.thread[sel.id] || []; const mem = brand(a.brand).members;
    thread = `<div class="st-ib-head"><div class="row" style="gap:10px">${pm(a.provider, 'lg')}<div><b class="h3">${esc(sel.from)}</b><div class="muted" style="font-size:12.5px">${esc(a.handle)} · ${sel.kind === 'message' ? t('Direct message', 'رسالة مباشرة') : t('Public comment', 'تعليق عام')} · ${esc(fwhen(sel.at, brand(a.brand).tz))}</div></div></div><div class="row wrap"><button class="btn btn-sm" data-assign aria-haspopup="menu" ${gate('inbox')}>${sel.assignee ? P.ui.avatar(sel.assignee, 'sm') + esc(uname(sel.assignee)) : ic('user', 14) + t('Assign', 'إسناد')}</button><button class="btn btn-sm ${sel.status === 'done' ? '' : 'btn-dark'}" data-done-toggle ${gate('inbox')}>${sel.status === 'done' ? t('Reopen', 'إعادة فتح') : ic('check', 14) + t('Mark done', 'تعليم كمنتهٍ')}</button></div></div>
      <div class="st-ib-msgs" aria-live="polite"><div class="st-bub them"><span class="muted" style="font-size:12px">${esc(sel.from)}</span><div>${esc(L(sel.text))}</div></div>${msgs.map((m) => `<div class="st-bub me"><span class="muted" style="font-size:12px">${esc(uname(m.by))} · ${esc(fwhen(m.at, brand(a.brand).tz))}</span><div>${esc(L(m.text))}</div></div>`).join('')}</div>
      <div class="st-ib-reply"><div class="row wrap" style="gap:6px;margin-bottom:6px">${QUICK.map((qr, i) => `<button class="chip" data-quick="${i}" ${gate('inbox')}>${esc(L(qr))}</button>`).join('')}</div><label class="sr-only" for="ib-reply">${t('Reply', 'الرد')}</label><textarea class="textarea" id="ib-reply" rows="3" placeholder="${esc(sel.kind === 'message' ? t('Write a private reply…', 'اكتب رداً خاصاً…') : t('Write a public reply…', 'اكتب رداً علنياً…'))}"></textarea><div class="row between" style="margin-top:8px"><span class="hint">${sel.kind === 'comment' ? ic('globe', 12) + ' ' + t('Visible to everyone on the post', 'ظاهر للجميع على المنشور') : ic('lock', 12) + ' ' + t('Only visible to this person', 'ظاهر لهذا الشخص فقط')}${D.capabilityMatrix[a.provider][sel.kind === 'message' ? 'messages' : 'comments'] === 'implemented' ? ' · ' + t('test mode — not sent to the network', 'وضع الاختبار — لا يُرسل للشبكة') : ''}</span><button class="btn btn-dark" data-send ${gate('inbox')}>${ic('send', 16)}${t('Send reply', 'إرسال الرد')}</button></div></div>`; }
  return `${P.ui.pageHead(t('Community inbox', 'صندوق المجتمع'), t('Comments and messages from every connected account — only where the provider allows it.', 'تعليقات ورسائل من كل حساب متصل — فقط حيث يسمح المزود.'), P.ui.stateSwitcher('st-inbox'))}
  <div id="st-inbox"><div class="st-toolbar wrap">${brandSeg(cb)}${P.ui.seg([['open', t('Open', 'مفتوح')], ['done', t('Done', 'منتهٍ')], ['all', t('All', 'الكل')]], s, 's')}</div><div class="st-chips" role="group" aria-label="${t('Filter by account', 'تصفية حسب الحساب')}">${chips}</div>
  <div class="banner st-banner" style="margin:12px 0" role="note">${ic('info', 16)}<span>${t('X, TikTok, Pinterest and Threads do not expose comments or messages to us, so their accounts show as unavailable here (lock icon).', 'لا توفر X وتيك توك وبنترست وثريدز التعليقات أو الرسائل لنا، لذا تظهر حساباتها غير متاحة هنا (أيقونة القفل).')}</span></div>
  <div class="st-inbox"><section class="card st-ib-list" aria-label="${t('Conversations', 'المحادثات')}"><div class="st-ib-scroll">${list || `<div class="muted" style="padding:16px">${t('No conversations.', 'لا محادثات.')}</div>`}</div></section><section class="card st-ib-thread" aria-label="${t('Conversation', 'المحادثة')}">${thread}</section></div></div>`;
}
function inboxMount(root) {
  wireCommon(root);
  const cur = () => D.inbox.find((m) => m.id === X.inboxSel);
  root.addEventListener('change', (e) => { const s = e.target.closest && e.target.closest('[data-seg="s"]'); if (s && typeof e.detail === 'string') setQ({ s: e.detail, item: '' }); });
  P.on(root, 'click', '[data-acc]', (e, b) => setQ({ acc: b.dataset.acc, item: '' }));
  P.on(root, 'click', '[data-item]', (e, b) => { setQ({ item: b.dataset.item }); setTimeout(() => { const th = $('.st-ib-thread'); th && innerWidth < 900 && th.scrollIntoView({ behavior: 'smooth', block: 'start' }); }); });
  P.on(root, 'click', '[data-matrix]', () => setTimeout(() => { const m = $('#st-matrix'); m && m.scrollIntoView(); }, 100));
  const reply = (text) => { const m = cur(); if (!m || !can('inbox')) return; (X.thread[m.id] ||= []).push({ me: true, by: D.me().id, text: [text, text], at: nowIso() }); P.toast(t('Reply sent (test mode)', 'أُرسل الرد (وضع الاختبار)'), { icon: 'send' }); keep(); };
  P.on(root, 'click', '[data-send]', () => { const ta = $('#ib-reply', root); const v = ta.value.trim(); if (!v) { ta.setAttribute('aria-invalid', 'true'); ta.focus(); return; } reply(v); });
  P.on(root, 'click', '[data-quick]', (e, b) => { if (!can('inbox')) return; const ta = $('#ib-reply', root); ta.value = L(QUICK[+b.dataset.quick]); ta.focus(); });
  P.on(root, 'click', '[data-done-toggle]', () => { const m = cur(); if (!m || !can('inbox')) return; m.status = m.status === 'done' ? 'open' : 'done'; P.toast(m.status === 'done' ? t('Marked done', 'عُلّم كمنتهٍ') : t('Reopened', 'أُعيد فتحه'), { icon: 'check' }); keep(); });
  P.on(root, 'click', '[data-assign]', (e, b) => { const m = cur(); if (!m || !can('inbox')) return; const mem = brand(acct(m.account).brand).members; P.popover(b, `<div class="eyebrow" style="padding:6px 10px">${t('Assign to', 'إسناد إلى')}</div>${mem.map((u) => `<button class="menu-item" data-u="${u}" aria-selected="${m.assignee === u}">${P.ui.avatar(u, 'sm')}${esc(uname(u))}</button>`).join('')}<button class="menu-item" data-u="">${ic('x', 15)}${t('Unassign', 'إلغاء الإسناد')}</button>`, { onMount: (el, close) => P.on(el, 'click', '[data-u]', (ev, ub) => { close(); m.assignee = ub.dataset.u || null; P.toast(m.assignee ? t(`Assigned to ${uname(m.assignee)}`, `أُسندت إلى ${uname(m.assignee)}`) : t('Unassigned', 'أُلغي الإسناد'), { icon: 'user' }); keep(); }) }); });
}

/* =========================================================
   Page registration
   ========================================================= */
const R = STUDIO_ROLES;
const reg = (path, title, render, mount) => P.page(path, { title, nav: 'studio', subnav: studioSubnav, roles: R, render, mount });
reg('/studio', ['Studio', 'الاستوديو'], () => { setTimeout(() => P.go('/studio/dashboard')); return P.ui.loading(4); });
reg('/studio/dashboard', ['Studio dashboard', 'لوحة الاستوديو'], dashRender, dashMount);
reg('/studio/brands', ['Brands', 'العلامات'], brandsRender, brandsMount);
reg('/studio/accounts', ['Accounts', 'الحسابات'], accountsRender, accountsMount);
reg('/studio/calendar', ['Content calendar', 'تقويم المحتوى'], calendarRender, calendarMount);
reg('/studio/ideas', ['Ideas', 'الأفكار'], ideasRender, ideasMount);
reg('/studio/posts', ['Posts', 'المنشورات'], () => { setTimeout(() => P.go('/studio/posts/' + (D.posts[0] ? D.posts[0].id : 'c1'))); return P.ui.loading(4); });
reg('/studio/posts/:id', ['Post editor', 'محرر المنشور'], edRender, edMount);
reg('/studio/media', ['Media library', 'مكتبة الوسائط'], mediaRender, mediaMount);
reg('/studio/campaigns', ['Campaigns', 'الحملات'], campRender, campMount);
reg('/studio/queue', ['Publishing queue', 'طابور النشر'], queueRender, queueMount);
reg('/studio/analytics', ['Analytics', 'التحليلات'], analyticsRender, analyticsMount);
reg('/studio/inbox', ['Community inbox', 'صندوق المجتمع'], inboxRender, inboxMount);
