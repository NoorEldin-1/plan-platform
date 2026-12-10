/* =========================================================
   PLAN Design Reference — core runtime (no dependencies)
   Public API on window.PLAN — see CONTRACT.md
   ========================================================= */
(function () {
  const P = (window.PLAN = window.PLAN || {});
  const LS = 'plan-ref:';
  P.state = {
    theme: localStorage.getItem(LS + 'theme') || 'light',
    lang: localStorage.getItem(LS + 'lang') || 'en',
    role: localStorage.getItem(LS + 'role') || 'manager', // owner|executive|manager|employee|marketing|publisher|client
    orgId: localStorage.getItem(LS + 'org') || 'org-a',
    sidebar: localStorage.getItem(LS + 'sidebar') || 'expanded', // expanded | collapsed
  };

  /* ---------- i18n ---------- */
  P.t = (en, ar) => (P.state.lang === 'ar' && ar != null ? ar : en);
  P.tt = (pair) => (Array.isArray(pair) ? P.t(pair[0], pair[1]) : pair);
  const loc = () => (P.state.lang === 'ar' ? 'ar-EG' : 'en-US');
  P.fmt = {
    num: (n, o) => new Intl.NumberFormat(loc(), o).format(n),
    money: (n, cur = 'USD') => new Intl.NumberFormat(loc(), { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(n),
    pct: (n) => new Intl.NumberFormat(loc(), { style: 'percent', maximumFractionDigits: 0 }).format(n),
    date: (d, o = { month: 'short', day: 'numeric' }) => new Intl.DateTimeFormat(loc(), o).format(new Date(d)),
    dateLong: (d) => new Intl.DateTimeFormat(loc(), { dateStyle: 'medium' }).format(new Date(d)),
    time: (d, tz) => new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(d)),
    rel: (d) => {
      const diff = (new Date(d) - P.now()) / 86400000;
      const r = new Intl.RelativeTimeFormat(loc(), { numeric: 'auto' });
      if (Math.abs(diff) < 1) { const h = Math.round(diff * 24); return Math.abs(h) < 1 ? r.format(Math.round(diff * 1440), 'minute') : r.format(h, 'hour'); }
      return r.format(Math.round(diff), 'day');
    },
    mins: (m) => { const h = Math.floor(m / 60), mm = m % 60; return P.t(`${h}h ${mm}m`, `${P.fmt.num(h)}س ${P.fmt.num(mm)}د`); },
  };
  P.now = () => new Date('2026-12-10T09:30:00Z'); // frozen demo clock

  /* ---------- html helpers ---------- */
  P.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  P.html = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? (Array.isArray(vals[i]) ? vals[i].join('') : vals[i] ?? '') : ''), '');
  P.$ = (sel, root = document) => root.querySelector(sel);
  P.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  P.on = (root, evt, sel, fn) => root.addEventListener(evt, (e) => { const t = e.target.closest(sel); if (t && root.contains(t)) fn(e, t); });
  P.uid = (p = 'id') => p + '-' + Math.random().toString(36).slice(2, 8);

  /* ---------- icons (lucide-style, 24 grid, stroke) ---------- */
  P.icons = {
    home: '<path d="M3 10.5 12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>', checkSquare: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m8 12 3 3 5-6"/>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M8 2v4M16 2v4M3 10h18"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', pie: '<path d="M21 12A9 9 0 1 1 12 3v9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
    users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>', chevDown: '<path d="m6 9 6 6 6-6"/>', chevRight: '<path d="m9 6 6 6-6 6"/>', chevLeft: '<path d="m15 6-6 6 6 6"/>', chevUp: '<path d="m18 15-6-6-6 6"/>',
    arrowRight: '<path d="M5 12h14M13 5l7 7-7 7"/>', arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>', arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
    more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>',
    play: '<path d="M7 4v16l13-8z"/>', pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>', stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    flag: '<path d="M4 22V4M4 4h13l-2 4 2 4H4"/>', alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>', lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    approve: '<path d="M9 12l2 2 4-4"/><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
    inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>', send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
    video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-4v12l-6-4z"/>', megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h3l6 5V5L7 10H4a1 1 0 0 0-1 1z"/><path d="M17 8a5 5 0 0 1 0 8"/>',
    sparkles: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>', kanban: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18M15 3v18"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>', gantt: '<path d="M3 3v18h18"/><path d="M7 7h8M9 12h9M7 17h5"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>', paperclip: '<path d="m21 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.9-2.9l8.5-8.4"/>',
    message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>', edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>', download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>', upload: '<path d="M12 21V9M7 14l5-5 5 5M5 3h14"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
    briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>', dollar: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.3L3 16M3 12a9 9 0 0 1 15.5-6.3L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>', history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
    git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="9" r="2.5"/><path d="M6 8.5v7M18 11.5c0 4-6 3-10 5"/>', command: '<path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z"/>',
    drag: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>', copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    portal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M8 14h4"/>', wand: '<path d="m15 4 5 5L9 20l-5-5z"/><path d="M4 4l2 2M2 9h2M9 2v2"/>',
    wifiOff: '<path d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.8M19 13a10 10 0 0 0-2-1.6M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 11 5"/>',
  };
  P.icon = (name, size = 18, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${P.icons[name] || P.icons.info}</svg>`;

  /* ---------- small component helpers (return HTML strings) ---------- */
  const tone = { Low: 'gray', Normal: 'blue', High: 'amber', Urgent: 'red' };
  P.ui = {
    badge: (text, color = 'gray', dot = false) => `<span class="badge b-${color}">${dot ? '<span class="dot"></span>' : ''}${text}</span>`,
    priority: (p) => P.ui.badge(P.t(p, { Low: 'منخفضة', Normal: 'عادية', High: 'عالية', Urgent: 'عاجلة' }[p]), tone[p]),
    status: (s) => { const m = P.data.statusMeta[s] || { c: 'gray', ar: s }; return P.ui.badge(P.t(s, m.ar), m.c, true); },
    avatar: (userId, size = '') => { const u = P.data.user(userId); if (!u) return ''; return `<span class="avatar ${size}" style="background:${u.color}" title="${P.esc(P.tt(u.name))}" aria-label="${P.esc(P.tt(u.name))}">${u.initials}</span>`; },
    avatars: (ids, size = 'sm', max = 3) => `<span class="avatars">${ids.slice(0, max).map((i) => P.ui.avatar(i, size)).join('')}${ids.length > max ? `<span class="avatar ${size}" style="background:var(--surface-3);color:var(--ink)">+${ids.length - max}</span>` : ''}</span>`,
    progress: (v, brand = false) => `<div class="progress ${brand ? 'brand' : ''}" role="progressbar" aria-valuenow="${Math.round(v * 100)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.max(0, Math.min(1, v)) * 100}%"></span></div>`,
    btn: (label, { variant = '', icon, size = '', attrs = '' } = {}) => `<button class="btn ${variant ? 'btn-' + variant : ''} ${size ? 'btn-' + size : ''}" ${attrs}>${icon ? P.icon(icon, 16) : ''}${label ? `<span>${label}</span>` : ''}</button>`,
    iconBtn: (icon, label, attrs = '') => `<button class="btn btn-ghost btn-icon" aria-label="${P.esc(label)}" title="${P.esc(label)}" ${attrs}>${P.icon(icon)}</button>`,
    pageHead: (title, sub = '', actions = '', crumbs = '') => `<div class="page-head"><div>${crumbs ? `<div class="crumbs">${crumbs}</div>` : ''}<h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="row wrap">${actions}</div></div>`,
    card: (title, body, { sub = '', actions = '', cls = '' } = {}) => `<section class="card ${cls}">${title ? `<div class="card-head"><div><h2 class="h3">${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}</div><div class="row">${actions}</div></div>` : ''}${body}</section>`,
    kpi: (label, value, { delta = '', icon = '', deltaTone = 'green', href = '' } = {}) => `<${href ? `a href="${href}"` : 'div'} class="card kpi">${'<div class="label">' + (icon ? P.icon(icon, 15) : '') + label + '</div>'}<div class="value">${value}</div>${delta ? `<div class="delta" style="color:var(--${deltaTone})">${delta}</div>` : ''}</${href ? 'a' : 'div'}>`,
    empty: (title, text = '', action = '', icon = 'inbox') => `<div class="state"><div class="ico">${P.icon(icon, 24)}</div><h3>${title}</h3><div>${text}</div>${action}</div>`,
    error: (title = P.t('Something went wrong', 'حدث خطأ ما'), text = '', retry = true) => `<div class="state" role="alert"><div class="ico" style="color:var(--red)">${P.icon('alert', 24)}</div><h3>${title}</h3><div>${text}</div>${retry ? `<button class="btn btn-sm" data-action="retry">${P.icon('refresh', 14)}${P.t('Retry', 'إعادة المحاولة')}</button>` : ''}</div>`,
    noAccess: (text = '') => `<div class="state"><div class="ico">${P.icon('lock', 24)}</div><h3>${P.t("You don't have access", 'ليس لديك صلاحية')}</h3><div>${text || P.t('Ask an owner to grant the required permission.', 'اطلب من المالك منحك الصلاحية المطلوبة.')}</div></div>`,
    loading: (rows = 4) => `<div class="col" aria-busy="true" aria-label="${P.t('Loading', 'جارٍ التحميل')}">${Array.from({ length: rows }, (_, i) => `<div class="skeleton" style="width:${90 - i * 12}%"></div>`).join('')}</div>`,
    tabs: (items, active, attr = 'data-tab') => `<div class="tabs" role="tablist">${items.map(([id, label]) => `<button class="tab" role="tab" ${attr}="${id}" aria-selected="${id === active}">${label}</button>`).join('')}</div>`,
    seg: (items, active, name) => `<div class="seg" role="group" data-seg="${name}">${items.map(([id, label]) => `<button data-value="${id}" aria-pressed="${id === active}">${label}</button>`).join('')}</div>`,
    field: (label, control, { hint = '', error = '', req = false, id = '' } = {}) => `<div class="field"><label class="label" ${id ? `for="${id}"` : ''}>${label}${req ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>${control}${error ? `<div class="error-text" id="${id}-err">${P.icon('alert', 12)}${error}</div>` : hint ? `<div class="hint">${hint}</div>` : ''}</div>`,
    stateSwitcher: (id) => `<div class="seg" data-state-switch="${id}" aria-label="${P.t('Preview state', 'معاينة الحالة')}">${['ready', 'loading', 'empty', 'error', 'noaccess'].map((s) => `<button data-value="${s}" aria-pressed="${s === 'ready'}">${P.t({ ready: 'Ready', loading: 'Loading', empty: 'Empty', error: 'Error', noaccess: 'No access' }[s], { ready: 'جاهز', loading: 'تحميل', empty: 'فارغ', error: 'خطأ', noaccess: 'بلا صلاحية' }[s])}</button>`).join('')}</div>`,
  };

  /* ---------- overlays ---------- */
  P.modal = ({ title, body, foot = '', size = '' , onMount } = {}) => {
    const el = document.createElement('div');
    el.className = 'overlay';
    el.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${P.esc(title)}" style="${size ? `width:min(${size},calc(100vw - 32px))` : ''}"><div class="modal-head"><h2 class="h2">${title}</h2>${P.ui.iconBtn('x', P.t('Close', 'إغلاق'), 'data-close')}</div><div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
    return mountOverlay(el, onMount);
  };
  P.drawer = ({ title, body, foot = '', onMount } = {}) => {
    const el = document.createElement('div');
    el.className = 'overlay drawer-overlay';
    el.innerHTML = `<aside class="drawer" role="dialog" aria-modal="true" aria-label="${P.esc(title)}"><div class="modal-head" style="position:sticky;top:0;background:var(--surface);z-index:2;border-bottom:1px solid var(--line)"><h2 class="h2">${title}</h2>${P.ui.iconBtn('x', P.t('Close', 'إغلاق'), 'data-close')}</div><div style="padding:18px 20px">${body}</div>${foot ? `<div class="modal-foot" style="position:sticky;bottom:0;background:var(--surface)">${foot}</div>` : ''}</aside>`;
    return mountOverlay(el, onMount);
  };
  P.confirm = ({ title, text, confirm = P.t('Confirm', 'تأكيد'), danger = false, onConfirm }) => P.modal({
    title, body: `<p class="muted" style="margin:0 0 8px">${text}</p>`,
    foot: `<button class="btn" data-close>${P.t('Cancel', 'إلغاء')}</button><button class="btn ${danger ? 'btn-danger' : 'btn-dark'}" data-ok>${confirm}</button>`,
    onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => { close(); onConfirm && onConfirm(); }),
  });
  function mountOverlay(el, onMount) {
    const prev = document.activeElement;
    document.body.appendChild(el);
    let closing = false;
    const close = () => { if (closing) return; closing = true; document.removeEventListener('keydown', key); P.animateOut(el, () => el.remove()); prev && prev.focus && prev.focus(); };
    const key = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') { const f = P.$$('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])', el).filter((x) => !x.disabled); if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); } else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); } }
    };
    document.addEventListener('keydown', key);
    el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) close(); });
    P.enhance(el);
    setTimeout(() => { const f = el.querySelector('input,select,textarea,button:not([data-close])'); (f || el.querySelector('button')).focus(); });
    onMount && onMount(el, close);
    return { el, close };
  }
  P.toast = (msg, { tone = '', icon = 'check', action = '' } = {}) => {
    let box = P.$('.toasts'); if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const t = document.createElement('div'); t.className = 'toast';
    t.innerHTML = `${P.icon(icon, 16, tone ? `style="color:var(--${tone})"` : '')}<div style="flex:1">${msg}</div>${action}`;
    box.appendChild(t); setTimeout(() => P.animateOut(t, () => t.remove()), 4200);
  };
  /* ---------- motion ---------- */
  P.reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // plays the element's .is-leaving CSS exit animation, then calls done (instant when reduced motion)
  P.animateOut = (el, done) => {
    if (P.reduced() || !el.isConnected) return done();
    el.classList.add('is-leaving');
    let fired = false; const fin = () => { if (!fired) { fired = true; done(); } };
    el.addEventListener('animationend', fin, { once: true }); setTimeout(fin, 260);
  };
  // wraps a DOM update in a View Transition when supported
  P.transition = (update, type = 'page') => {
    if (!document.startViewTransition || P.reduced()) return update();
    document.documentElement.dataset.vt = type;
    const vt = document.startViewTransition(update);
    vt.finished.finally(() => delete document.documentElement.dataset.vt);
    return vt;
  };
  // staggered entrance for page content (cheap: opacity/transform, capped)
  P.stagger = (root) => {
    if (!root || P.reduced()) return;
    const items = P.$$('.page-head, .subnav, .card, .kpi, .board > .column, .table tbody tr, .list > .list-item, .state', root).filter((el) => !el.closest('.overlay'));
    items.slice(0, 24).forEach((el, i) => { el.style.setProperty('--i', i); el.classList.add('enter'); el.addEventListener('animationend', () => el.classList.remove('enter'), { once: true }); });
  };
  P.popover = (anchor, content, { onMount, width } = {}) => {
    P.$$('.popover').forEach((p) => p.remove());
    const pop = document.createElement('div'); pop.className = 'popover'; pop.innerHTML = content; if (width) pop.style.width = width;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect(); const rtl = document.dir === 'rtl';
    pop.style.top = r.bottom + window.scrollY + 6 + 'px';
    const left = rtl ? r.right - pop.offsetWidth : r.left; pop.style.left = Math.max(8, Math.min(left, innerWidth - pop.offsetWidth - 8)) + 'px';
    const close = () => { pop.remove(); document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
    const out = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') { close(); anchor.focus(); } };
    setTimeout(() => { document.addEventListener('mousedown', out); document.addEventListener('keydown', esc); });
    P.enhance(pop); onMount && onMount(pop, close);
    return { el: pop, close };
  };

  /* ---------- enhancers: custom controls register here ---------- */
  const enhancers = [];
  P.enhancer = (selector, fn) => enhancers.push({ selector, fn });
  P.enhance = (root = document) => enhancers.forEach(({ selector, fn }) => P.$$(selector, root).forEach((el) => { if (el.__enh && el.__enh[selector]) return; (el.__enh ||= {})[selector] = 1; fn(el); }));

  /* ---------- nav + router ---------- */
  P.nav = [];
  P.navItem = (item) => { P.nav.push(item); P.nav.sort((a, b) => (a.order || 99) - (b.order || 99)); };
  P.routes = [];
  P.page = (pattern, def) => {
    const keys = []; const re = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '/?$');
    P.routes.push({ pattern, re, keys, ...def });
  };
  // route alias: renders another route's page for this path (e.g. legacy or shorthand links)
  P.alias = (pattern, to) => P.page(pattern, { title: ['Redirecting…', 'جارٍ التحويل…'], render: (params) => { const dest = typeof to === 'function' ? to(params) : to; setTimeout(() => history.replaceState(null, '', '#' + dest) || P.render()); return P.ui.loading(3); } });
  P.can = (roles) => !roles || roles.includes(P.state.role);
  P.go = (path) => { location.hash = '#' + path; };
  P.query = () => Object.fromEntries(new URLSearchParams((location.hash.split('?')[1]) || ''));
  P.setQuery = (obj) => { const [p] = location.hash.slice(1).split('?'); const q = new URLSearchParams({ ...P.query(), ...obj }); [...q].forEach(([k, v]) => { if (v === '' || v == null) q.delete(k); }); history.replaceState(null, '', '#' + p + (q.toString() ? '?' + q : '')); };

  function match(path) { for (const r of P.routes) { const m = path.match(r.re); if (m) return { r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) }; } return null; }

  P.render = () => {
    const path = (location.hash.slice(1).split('?')[0]) || '/dashboard';
    const found = match(path);
    document.documentElement.lang = P.state.lang; document.documentElement.dir = P.state.lang === 'ar' ? 'rtl' : 'ltr'; document.documentElement.dataset.theme = P.state.theme;
    const bare = found && found.r.bare; // bare pages (login, invite, portal) render without app shell
    const app = P.$('#app');
    const body = !found ? P.ui.empty(P.t('Page not found', 'الصفحة غير موجودة'), P.esc(path), `<a class="btn btn-dark" href="#/dashboard">${P.t('Go to dashboard', 'الذهاب للوحة')}</a>`, 'search')
      : !P.can(found.r.roles) ? P.ui.noAccess()
      : found.r.render(found.params, P.query());
    document.title = (found ? P.tt(found.r.title) : '404') + ' · PLAN';
    if (bare) app.innerHTML = body;
    else app.innerHTML = `<div class="app"><div class="frame ${P.state.sidebar === 'expanded' ? 'is-expanded' : ''}">${topbar()}${sidebar(path, found)}<main class="main" id="main" tabindex="-1">${found && found.r.subnav ? subnav(found.r.subnav, path) : ''}${body}</main></div></div>`;
    P.enhance(app);
    wireShell();
    if (found && found.r.mount && P.can(found.r.roles)) found.r.mount(P.$(bare ? '#app' : '#main'), found.params, P.query());
    P.$('#main') && P.$('#main').scrollTo(0, 0);
    P.stagger(P.$(bare ? '#app' : '#main'));
  };
  P.subnavs = {}; // key -> [[href,label,icon]]
  function subnav(key, path) { const items = typeof key === 'function' ? key() : P.subnavs[key] || []; return `<nav class="subnav" aria-label="${P.t('Section', 'القسم')}">${items.map(([href, label]) => `<a class="chip" href="#${href}" aria-pressed="${path === href}">${P.tt(label)}</a>`).join('')}</nav>`; }

  function topbar() {
    const org = P.data.org(P.state.orgId); const me = P.data.me();
    return `<header class="topbar">
      <a class="brandmark" href="#/dashboard" aria-label="PLAN"><span class="logo">${P.icon('layers', 17)}</span><span>PLAN</span></a>
      <button class="btn btn-sm" id="org-switch" aria-haspopup="menu" title="${P.t('Switch organization', 'تبديل المؤسسة')}"><span class="avatar sm" style="background:${org.color}">${org.initials}</span><span>${P.tt(org.name)}</span>${P.icon('chevDown', 14)}</button>
      <label class="search" role="search"><span>${P.icon('search', 16)}</span><input id="global-search" placeholder="${P.t('Search projects, tasks, members…', 'ابحث في المشاريع والمهام والأعضاء…')}" aria-label="${P.t('Search', 'بحث')}"><span class="kbd">⌘K</span></label>
      <div class="spacer"></div>
      <button class="btn btn-sm" id="role-switch" title="${P.t('Preview as role (reference only)', 'المعاينة بدور (للمرجع فقط)')}">${P.icon('eye', 14)}<span>${P.tt(P.data.roleLabel(P.state.role))}</span></button>
      ${P.ui.iconBtn('globe', P.t('العربية', 'English'), 'id="lang-toggle"')}
      ${P.ui.iconBtn(P.state.theme === 'dark' ? 'sun' : 'moon', P.t('Toggle theme', 'تبديل المظهر'), 'id="theme-toggle"')}
      <a class="btn btn-ghost btn-icon" href="#/notifications" aria-label="${P.t('Notifications', 'الإشعارات')}" style="position:relative">${P.icon('bell')}<span style="position:absolute;top:8px;inset-inline-end:9px;width:7px;height:7px;border-radius:50%;background:var(--red)"></span></a>
      <button class="row btn btn-ghost" id="me-menu" style="height:44px;padding:0 6px">${P.ui.avatar(me.id)}<span style="text-align:start;line-height:1.15"><b style="font-size:13px">${P.tt(me.name)}</b><br><span class="muted" style="font-size:11px">${P.tt(me.title)}</span></span></button>
    </header>`;
  }
  function sidebar(path, found) {
    const active = found && found.r.nav;
    const items = P.nav.filter((n) => P.can(n.roles));
    const groups = { main: ['Overview', 'نظرة عامة'], work: ['Work', 'العمل'], studio: ['Studio', 'الاستوديو'], insight: ['Insights & tools', 'الرؤى والأدوات'], admin: ['Administration', 'الإدارة'], system: ['System', 'النظام'] };
    const exp = P.state.sidebar === 'expanded';
    let out = '', lastGroup;
    items.forEach((n) => {
      if (n.group !== lastGroup) out += lastGroup ? `<div class="side-sep"></div>` : '';
      if (n.group !== lastGroup && exp && groups[n.group]) out += `<div class="side-group">${P.tt(groups[n.group])}</div>`;
      lastGroup = n.group;
      out += `<a class="side-btn" href="#${n.href}" ${active === n.id ? 'aria-current="page"' : ''} aria-label="${P.esc(P.tt(n.label))}">${P.icon(n.icon, 20)}<span class="side-label">${P.tt(n.label)}</span>${exp ? '' : `<span class="tip">${P.tt(n.label)}</span>`}</a>`;
    });
    const org = P.data.org(P.state.orgId);
    const foot = exp ? `<div class="side-foot"><div class="side-org"><span class="avatar sm" style="background:${org.color}">${org.initials}</span><span><b>${P.tt(org.name)}</b><br><span class="muted">${P.fmt.num(org.members)} ${P.t('members', 'عضو')}</span></span></div></div>` : '';
    return `<nav class="sidebar ${exp ? 'expanded' : ''}" aria-label="${P.t('Main', 'الرئيسية')}"><div class="side-scroll">${out}</div>${foot}<button class="side-toggle" id="sidebar-toggle" aria-expanded="${exp}" aria-label="${exp ? P.t('Collapse sidebar', 'تصغير القائمة') : P.t('Expand sidebar', 'توسيع القائمة')}" title="${P.t('Toggle sidebar', 'تبديل القائمة')} ([)">${P.icon(exp ? 'chevLeft' : 'chevRight', 16, 'class="flip"')}${exp ? `<span class="side-label">${P.t('Collapse', 'تصغير')}</span>` : ''}</button></nav>`;
  }
  function wireShell() {
    const set = (k, v) => { P.state[k] = v; localStorage.setItem(LS + k, v); P.render(); };
    const sb = P.$('#sidebar-toggle'); sb && (sb.onclick = () => P.transition(() => set('sidebar', P.state.sidebar === 'expanded' ? 'collapsed' : 'expanded'), 'layout'));
    const th = P.$('#theme-toggle'); th && (th.onclick = () => {
      const r = th.getBoundingClientRect(); const root = document.documentElement.style;
      root.setProperty('--vt-x', r.left + r.width / 2 + 'px'); root.setProperty('--vt-y', r.top + r.height / 2 + 'px');
      P.transition(() => set('theme', P.state.theme === 'dark' ? 'light' : 'dark'), 'theme');
    });
    const lg = P.$('#lang-toggle'); lg && (lg.onclick = () => P.transition(() => set('lang', P.state.lang === 'ar' ? 'en' : 'ar'), 'fade'));
    const os = P.$('#org-switch'); os && (os.onclick = () => P.popover(os, P.data.orgs.map((o) => `<button class="menu-item" data-org="${o.id}" aria-selected="${o.id === P.state.orgId}"><span class="avatar sm" style="background:${o.color}">${o.initials}</span>${P.tt(o.name)}</button>`).join('') + `<div class="divider" style="margin:6px 0"></div><a class="menu-item" href="#/select-organization">${P.icon('building', 16)}${P.t('All organizations', 'كل المؤسسات')}</a>`, { onMount: (el, close) => P.on(el, 'click', '[data-org]', (e, b) => { close(); set('orgId', b.dataset.org); P.toast(P.t('Switched organization', 'تم تبديل المؤسسة')); }) }));
    const rs = P.$('#role-switch'); rs && (rs.onclick = () => P.popover(rs, `<div class="eyebrow" style="padding:6px 10px">${P.t('Preview as', 'معاينة كـ')}</div>` + P.data.roles.map((r) => `<button class="menu-item" data-role="${r.id}" aria-selected="${r.id === P.state.role}">${P.tt(r.label)}</button>`).join(''), { onMount: (el, close) => P.on(el, 'click', '[data-role]', (e, b) => { close(); set('role', b.dataset.role); }) }));
    const mm = P.$('#me-menu'); mm && (mm.onclick = () => P.popover(mm, `<a class="menu-item" href="#/me/tasks">${P.icon('checkSquare', 16)}${P.t('My tasks', 'مهامي')}</a><a class="menu-item" href="#/me/timesheets">${P.icon('clock', 16)}${P.t('My timesheet', 'جدول وقتي')}</a><a class="menu-item" href="#/components">${P.icon('grid', 16)}${P.t('Design system', 'نظام التصميم')}</a><div class="divider" style="margin:6px 0"></div><a class="menu-item" href="#/account/security">${P.icon('shield', 16)}${P.t('Account & security', 'الحساب والأمان')}</a><div class="divider" style="margin:6px 0"></div><button class="menu-item" style="color:var(--red)" data-confirm='${JSON.stringify(['Sign out of PLAN?', 'تسجيل الخروج من PLAN؟'])}' data-confirm-text='${JSON.stringify(['You will be signed out on this device. Unsaved changes will be lost and any running timer keeps running.', 'سيتم تسجيل خروجك من هذا الجهاز. ستفقد التغييرات غير المحفوظة ويستمر أي مؤقت يعمل.'])}' data-confirm-ok='${JSON.stringify(['Sign out', 'تسجيل الخروج'])}' data-confirm-danger data-href="/login">${P.icon('logout', 16)}${P.t('Sign out', 'تسجيل الخروج')}</button>`));
    const gs = P.$('#global-search'); gs && gs.addEventListener('keydown', (e) => { if (e.key === 'Enter') P.go('/search?q=' + encodeURIComponent(gs.value)); });
  }
  document.addEventListener('keydown', (e) => { if (e.key === '[' && !e.target.closest('input,textarea,[contenteditable]')) { const b = P.$('#sidebar-toggle'); b && b.click(); } });
  document.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); const s = P.$('#global-search'); s && s.focus(); } });
  // generic: segmented controls + state switchers + tabs aria
  P.enhancer('[data-seg]', (el) => P.on(el, 'click', 'button', (e, b) => { P.$$('button', el).forEach((x) => x.setAttribute('aria-pressed', x === b)); el.dispatchEvent(new CustomEvent('change', { detail: b.dataset.value, bubbles: true })); }));
  P.enhancer('[data-state-switch]', (el) => P.on(el, 'click', 'button', (e, b) => {
    P.$$('button', el).forEach((x) => x.setAttribute('aria-pressed', x === b));
    const target = P.$('#' + el.dataset.stateSwitch); if (!target) return;
    target.__ready ??= target.innerHTML;
    const v = b.dataset.value;
    target.innerHTML = v === 'ready' ? target.__ready : v === 'loading' ? P.ui.loading(5) : v === 'empty' ? P.ui.empty(P.t('Nothing here yet', 'لا يوجد شيء بعد'), P.t('Items you create will appear here.', 'ستظهر العناصر التي تنشئها هنا.')) : v === 'error' ? P.ui.error() : P.ui.noAccess();
    P.enhance(target);
  }));
  /* Global confirmation contract: any element with data-confirm='["Title","العنوان"]'
     (+ optional data-confirm-text, data-confirm-ok, data-confirm-danger, data-href, data-confirm-type="TEXT")
     asks before acting. On confirm: navigates to data-href, follows href, or dispatches a bubbling "confirmed" event. */
  const pj = (v, d) => { try { return v ? P.tt(JSON.parse(v)) : d; } catch { return v || d; } };
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-confirm]');
    if (!el || el.__confirmed) { if (el) el.__confirmed = false; return; }
    e.preventDefault(); e.stopImmediatePropagation();
    P.$$('.popover').forEach((p) => p.remove());
    const typed = el.dataset.confirmType;
    const text = pj(el.dataset.confirmText, P.t('This action is important. Please confirm to continue.', 'هذا إجراء مهم. يرجى التأكيد للمتابعة.'));
    const m = P.modal({
      title: pj(el.dataset.confirm, P.t('Are you sure?', 'هل أنت متأكد؟')),
      body: `<div class="row" style="align-items:flex-start;gap:14px"><span class="state" style="padding:0"><span class="ico" style="width:44px;height:44px;border-radius:14px;color:var(--${el.hasAttribute('data-confirm-danger') ? 'red' : 'ink'})">${P.icon(el.hasAttribute('data-confirm-danger') ? 'alert' : 'info', 20)}</span></span><div><p class="muted" style="margin:2px 0 10px">${text}</p>${typed ? `<label class="field"><span class="label">${P.t(`Type ${typed} to confirm`, `اكتب ${typed} للتأكيد`)}</span><input class="input" data-typed autocomplete="off"></label>` : ''}</div></div>`,
      foot: `<button class="btn" data-close>${P.t('Cancel', 'إلغاء')}</button><button class="btn ${el.hasAttribute('data-confirm-danger') ? 'btn-danger' : 'btn-dark'}" data-ok ${typed ? 'disabled' : ''}>${pj(el.dataset.confirmOk, P.t('Confirm', 'تأكيد'))}</button>`,
      size: '480px',
      onMount: (box, close) => {
        const ok = box.querySelector('[data-ok]'); const inp = box.querySelector('[data-typed]');
        inp && inp.addEventListener('input', () => { ok.disabled = inp.value.trim() !== typed; });
        ok.addEventListener('click', () => {
          close();
          if (el.dataset.href) return P.go(el.dataset.href);
          if (el.tagName === 'A' && el.getAttribute('href')) { location.href = el.href; return; }
          el.dispatchEvent(new CustomEvent('confirmed', { bubbles: true }));
          if (el.dataset.confirmClick !== undefined) { el.__confirmed = true; el.click(); }
        });
      },
    });
    return m;
  }, true);
  let lastPath = '';
  window.addEventListener('hashchange', () => {
    const path = location.hash.slice(1).split('?')[0];
    const same = path === lastPath; lastPath = path;
    if (same) return P.render(); // query-only change (filters): no page transition
    P.transition(P.render, 'page');
  });
  P.aliasesReady = () => {
    P.alias('/tasks', '/me/tasks'); P.alias('/approvals', '/approvals/inbox'); P.alias('/studio', '/studio/dashboard');
    P.alias('/studio/content/:id', (p) => '/studio/posts/' + p.id); P.alias('/settings/security', '/account/security');
    P.alias('/settings/members', '/organization/members'); P.alias('/organization', '/organization/members'); P.alias('/admin', '/admin/settings');
    P.alias('/projects/:id', (p) => '/projects/' + p.id + '/overview'); P.alias('/portal', '/portal/approvals'); P.alias('/me', '/me/tasks');
    P.alias('/me/approvals', '/approvals/inbox'); P.alias('/me/projects', '/projects?member=me'); P.alias('/me/goals', '/goals?owner=me'); P.alias('/me/documents', '/files?owner=me');
  };
  P.boot = () => {
    // aliases go last so real routes always win
    P.aliasesReady();
    if (!location.hash) location.hash = '#/dashboard';
    lastPath = location.hash.slice(1).split('?')[0];
    P.render();
  };
})();
