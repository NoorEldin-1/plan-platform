/* =========================================================
   Part 10 — Custom form controls (x-*) + Design-system gallery (/components)
   Controls are enhanced via PLAN.enhancer(selector, fn). Markup contract: CONTRACT.md
   ========================================================= */
const P = window.PLAN;
const T = (en, ar) => P.t(en, ar);
const esc = P.esc;
const uid = (p) => P.uid(p);
const isRtl = () => document.documentElement.dir === 'rtl';
const J = (s, d) => { try { return s == null || s === '' ? d : JSON.parse(s); } catch (e) { return d; } };
const pairT = (x) => (Array.isArray(x) ? T(x[0], x[1]) : x == null ? '' : String(x));
const isOn = (v) => v != null && v !== 'false';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const locale = () => (P.state.lang === 'ar' ? 'ar-EG' : 'en-US');
const AR_DIGITS = /[٠-٩]/g;
const normDigits = (s) => String(s).replace(AR_DIGITS, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0);
const decs = (step) => { const s = String(step); return s.includes('.') ? s.split('.')[1].length : 0; };

/* extra icons used by controls (only added if no other part already did) */
const EXTRA_ICONS = {
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  grid3: '<path d="M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4z"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16" cy="10" r="1"/><path d="M12 21a2 2 0 0 1 0-4 2 2 0 0 0 2-2c0-1.1.9-2 2-2h3"/>',
  sortAsc: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  sortDesc: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  sortBoth: '<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  type: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
  ruler: '<path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2M10 10l2 2M13 7l2 2"/>',
  hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
};
Object.keys(EXTRA_ICONS).forEach((k) => { if (!P.icons[k]) P.icons[k] = EXTRA_ICONS[k]; });

/* ---------------- date helpers (ISO strings, UTC math) ---------------- */
const pad = (n) => String(n).padStart(2, '0');
const isoOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parseISO = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null; };
const toDt = (s) => { const p = parseISO(s); return new Date(Date.UTC(p.y, p.m, p.d)); };
const fromDt = (d) => isoOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
const addDays = (s, n) => { const d = toDt(s); d.setUTCDate(d.getUTCDate() + n); return fromDt(d); };
const addMonths = (s, n) => { const p = parseISO(s); const d = new Date(Date.UTC(p.y, p.m + n, 1)); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); return isoOf(d.getUTCFullYear(), d.getUTCMonth(), Math.min(p.d, last)); };
const todayISO = () => fromDt(P.now());
const fmtD = (s, o = { dateStyle: 'medium' }) => new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', ...o }).format(toDt(s));
const weekStart = () => (P.state.lang === 'ar' ? 6 : 0); // Saturday for Arabic, Sunday for English
const validISO = (s) => !!parseISO(s);

/* ---------------- shared control plumbing ---------------- */
/* mount(host, primary): adds hidden input + error text, wires data-invalid/data-error/data-disabled, label association,
   host.value accessor and change emission. Returns api {hid, err, off, set, commit}. */
function mount(host, primary, o = {}) {
  host.classList.add('x-ctl');
  const hid = document.createElement('input'); hid.type = 'hidden'; if (host.dataset.name) hid.name = host.dataset.name;
  const err = document.createElement('div'); err.className = 'error-text x-err'; err.id = uid('xe'); err.hidden = true;
  host.append(hid, err);
  const field = host.closest('.field');
  const lab = field && field.querySelector('.label');
  const prim = () => (typeof primary === 'function' ? primary() : primary);
  const p0 = prim();
  if (p0) {
    if (host.dataset.label) p0.setAttribute('aria-label', pairT(J(host.dataset.label, host.dataset.label)));
    else if (lab) { lab.id = lab.id || uid('xl'); p0.setAttribute('aria-labelledby', (o.labelExtra ? lab.id + ' ' + o.labelExtra : lab.id)); lab.addEventListener('click', (e) => { if (e.target.closest('a,button')) return; if (!api.off()) host.focus(); }); }
  }
  const baseDesc = (p0 && p0.getAttribute('aria-describedby')) || '';
  const api = {
    hid, err,
    off: () => host.hasAttribute('data-disabled') && host.getAttribute('data-disabled') !== 'false',
    set(v, h) { host._v = v; hid.value = h == null ? '' : h; },
    commit(v, h) {
      api.set(v, h);
      if (host.hasAttribute('data-invalid')) host.removeAttribute('data-invalid');
      host.dispatchEvent(new CustomEvent('change', { detail: v, bubbles: true }));
    },
  };
  const sync = () => {
    const inv = host.hasAttribute('data-invalid') && host.getAttribute('data-invalid') !== 'false';
    host.classList.toggle('is-invalid', inv);
    const raw = host.getAttribute('data-error');
    const parsed = J(raw, raw);
    const msg = inv ? (Array.isArray(parsed) ? pairT(parsed) : parsed || T('Invalid value', 'قيمة غير صالحة')) : '';
    err.hidden = !msg; err.innerHTML = msg ? P.icon('alert', 12) + '<span>' + esc(msg) + '</span>' : '';
    const pr = prim();
    if (pr) {
      if (inv) pr.setAttribute('aria-invalid', 'true'); else pr.removeAttribute('aria-invalid');
      const d = [baseDesc, inv && msg ? err.id : ''].filter(Boolean).join(' ');
      if (d) pr.setAttribute('aria-describedby', d); else pr.removeAttribute('aria-describedby');
    }
    const off = api.off();
    host.classList.toggle('is-disabled', off);
    host.querySelectorAll('button,input:not([type=hidden]),select,textarea,[tabindex],[contenteditable]').forEach((el) => {
      if (off) {
        if (el.hasAttribute('data-x-dis')) return;
        el.setAttribute('data-x-dis', el.hasAttribute('tabindex') ? el.getAttribute('tabindex') : '');
        if ('disabled' in el) el.disabled = true;
        if (el.hasAttribute('contenteditable')) el.setAttribute('contenteditable', 'false');
        if (el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
        if (el === pr) el.setAttribute('aria-disabled', 'true');
      } else if (el.hasAttribute('data-x-dis')) {
        const prev = el.getAttribute('data-x-dis'); el.removeAttribute('data-x-dis');
        if ('disabled' in el) el.disabled = false;
        if (el.hasAttribute('contenteditable')) el.setAttribute('contenteditable', 'true');
        if (prev !== '') el.setAttribute('tabindex', prev); else el.removeAttribute('tabindex');
        if (el === pr) el.removeAttribute('aria-disabled');
      }
    });
  };
  new MutationObserver(sync).observe(host, { attributes: true, attributeFilter: ['data-invalid', 'data-error', 'data-disabled'] });
  host.addEventListener('change', (e) => { if (!(e instanceof CustomEvent)) e.stopPropagation(); }); // swallow native change from inner inputs
  api.sync = sync;
  Object.defineProperty(host, 'value', { configurable: true, get: () => host._v, set: (v) => { host._set && host._set(v); } });
  host.focus = (opts) => { const pr = o.focusEl ? o.focusEl() : prim(); pr && pr.focus(opts); };
  host.invalidate = (msg) => { if (msg) host.setAttribute('data-error', JSON.stringify(msg)); host.setAttribute('data-invalid', 'true'); };
  setTimeout(sync, 0); // after the control finished building its own DOM
  sync();
  return api;
}

/* ---------------- positioned panel (dropdown surface) ---------------- */
let currentPanel = null;
function closePanel() { if (currentPanel) currentPanel.close(); }
function openPanel(anchor, content, o = {}) {
  closePanel();
  const el = document.createElement('div');
  el.className = 'x-panel' + (o.cls ? ' ' + o.cls : '');
  if (o.role) el.setAttribute('role', o.role);
  if (o.label) el.setAttribute('aria-label', o.label);
  if (typeof content === 'string') el.innerHTML = content; else el.appendChild(content);
  document.body.appendChild(el);
  const place = () => {
    if (anchor.isConnected === false) return close();
    const r = anchor.getBoundingClientRect();
    el.style.minWidth = (o.matchWidth === false ? 0 : r.width) + 'px';
    el.style.maxHeight = '';
    const pw = el.offsetWidth; let ph = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    let left = isRtl() ? r.right - pw : r.left;
    left = Math.max(8, Math.min(left, vw - pw - 8));
    let top = r.bottom + 6;
    if (top + ph > vh - 8 && r.top - ph - 6 > 8) top = r.top - ph - 6;
    else if (top + ph > vh - 8) { el.style.maxHeight = Math.max(160, vh - top - 10) + 'px'; }
    el.style.left = left + 'px'; el.style.top = Math.max(8, top) + 'px';
  };
  const down = (e) => { if (!el.contains(e.target) && !(anchor.contains && anchor.contains(e.target))) close(); };
  const hash = () => close();
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    document.removeEventListener('pointerdown', down, true); window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); window.removeEventListener('hashchange', hash);
    el.remove(); if (currentPanel && currentPanel.el === el) currentPanel = null; o.onClose && o.onClose();
  }
  document.addEventListener('pointerdown', down, true); window.addEventListener('scroll', place, true); window.addEventListener('resize', place); window.addEventListener('hashchange', hash);
  place();
  currentPanel = { el, close, place };
  return currentPanel;
}
/* Tab leaving a dialog-like panel closes it and returns focus to the trigger */
function trapOut(panel, trigger) {
  panel.el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); panel.close(); trigger.focus(); return; }
    if (e.key !== 'Tab') return;
    const f = [...panel.el.querySelectorAll('button:not([disabled]),input,select,[tabindex="0"]')].filter((x) => x.tabIndex >= 0);
    if (!f.length) return;
    if ((!e.shiftKey && document.activeElement === f[f.length - 1]) || (e.shiftKey && document.activeElement === f[0])) { e.preventDefault(); panel.close(); trigger.focus(); }
  });
}

/* ---------------- listbox (options list used by select, combobox, tags, mention, pickers) ---------------- */
function listbox(o = {}) {
  const el = document.createElement('div');
  el.className = 'x-list'; el.setAttribute('role', 'listbox'); el.id = o.id || uid('lb');
  if (o.multi) el.setAttribute('aria-multiselectable', 'true');
  if (o.label) el.setAttribute('aria-label', o.label);
  let items = [], sel = new Set(), active = -1, buf = '', bufT;
  const L = { el, get active() { return active; }, get items() { return items; } };
  const optId = (i) => el.id + '-o' + i;
  L.set = (list, selected) => {
    items = list; sel = selected || sel; active = -1;
    el.innerHTML = list.length ? list.map((it, i) => `<div role="option" id="${optId(i)}" class="x-opt${it.disabled ? ' is-dis' : ''}" data-i="${i}" aria-selected="${sel.has(it.v)}"${it.disabled ? ' aria-disabled="true"' : ''}>${it.html || `<span class="x-opt-main"><span class="x-opt-l">${esc(it.label)}</span>${it.sub ? `<span class="x-opt-s">${esc(it.sub)}</span>` : ''}</span>`}<span class="x-opt-ck" aria-hidden="true">${P.icon('check', 15)}</span></div>`).join('') : `<div class="x-empty" role="presentation">${esc(o.empty || T('No results', 'لا توجد نتائج'))}</div>`;
    o.onActive && o.onActive(null);
  };
  L.setSelected = (s) => { sel = s; [...el.querySelectorAll('.x-opt')].forEach((n, i) => n.setAttribute('aria-selected', sel.has(items[i].v))); };
  L.setActive = (i, scroll = true) => {
    if (i < 0 || i >= items.length) { active = -1; el.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active')); o.onActive && o.onActive(null); return; }
    active = i;
    el.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active'));
    const n = el.querySelector(`[data-i="${i}"]`); if (!n) return; n.classList.add('is-active');
    if (scroll) n.scrollIntoView({ block: 'nearest' });
    o.onActive && o.onActive(n.id);
  };
  L.move = (d) => {
    if (!items.length) return;
    let i = active < 0 ? (d > 0 ? -1 : items.length) : active;
    do { i += d; } while (i >= 0 && i < items.length && items[i].disabled);
    if (i < 0 || i >= items.length) { if (!o.wrap) return; i = i < 0 ? items.length - 1 : 0; }
    L.setActive(i);
  };
  L.edge = (last) => { const idx = last ? items.map((x) => x.disabled).lastIndexOf(false) : items.findIndex((x) => !x.disabled); if (idx >= 0) L.setActive(idx); };
  L.pick = (i = active) => { const it = items[i]; if (it && !it.disabled) o.onPick && o.onPick(it, i); };
  L.typeahead = (ch) => {
    clearTimeout(bufT); buf += ch.toLowerCase(); bufT = setTimeout(() => (buf = ''), 700);
    const start = buf.length === 1 ? active + 1 : Math.max(active, 0);
    for (let k = 0; k < items.length; k++) { const i = (start + k) % items.length; if (!items[i].disabled && String(items[i].label).toLowerCase().startsWith(buf)) { L.setActive(i); return true; } }
    return false;
  };
  /* returns true if the key event was consumed */
  L.key = (e, { space = true, enter = true } = {}) => {
    switch (e.key) {
      case 'ArrowDown': L.move(1); break;
      case 'ArrowUp': L.move(-1); break;
      case 'PageDown': L.move(6); break;
      case 'PageUp': L.move(-6); break;
      case 'Home': if (e.target && e.target.tagName === 'INPUT' && !o.homeEnd) return false; L.edge(false); break;
      case 'End': if (e.target && e.target.tagName === 'INPUT' && !o.homeEnd) return false; L.edge(true); break;
      case 'Enter': if (!enter || active < 0) return false; L.pick(); break;
      case ' ': if (!space) return false; if (active < 0) return false; L.pick(); break;
      default: return false;
    }
    e.preventDefault(); return true;
  };
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('click', (e) => { const n = e.target.closest('.x-opt'); if (n && el.contains(n)) L.pick(+n.dataset.i); });
  el.addEventListener('mousemove', (e) => { const n = e.target.closest('.x-opt'); if (n && +n.dataset.i !== active && !n.classList.contains('is-dis')) L.setActive(+n.dataset.i, false); });
  return L;
}

/* ---------------- options parsing for select / multiselect ---------------- */
function parseOptions(raw) {
  return (J(raw, []) || []).map((o) => {
    if (typeof o === 'string') return { v: o, en: o, ar: o };
    if (!Array.isArray(o)) return { v: o.value, en: o.en || o.label, ar: o.ar || o.en || o.label };
    return o.length >= 3 ? { v: o[0], en: o[1], ar: o[2] } : { v: o[0], en: o[0], ar: o[1] != null ? o[1] : o[0] };
  });
}
const optLabel = (o) => T(o.en, o.ar);
const placeholderOf = (host, en, ar) => { const p = J(host.dataset.placeholder, null); return Array.isArray(p) ? pairT(p) : p || T(en, ar); };
const chevron = () => `<span class="x-chev" aria-hidden="true">${P.icon('chevDown', 16)}</span>`;

/* ---------------- data sources for x-combobox ---------------- */
const PROVIDER = (id) => (P.data.providers.find((p) => p.id === id) || { name: id }).name;
const SOURCES = {
  users: () => P.data.users.map((u) => ({ v: u.id, label: P.tt(u.name), sub: P.tt(u.title), hay: u.name.join(' ') + ' ' + u.email + ' ' + u.title.join(' '), html: `${P.ui.avatar(u.id, 'sm')}<span class="x-opt-main"><span class="x-opt-l">${esc(P.tt(u.name))}</span><span class="x-opt-s">${esc(P.tt(u.title))}</span></span>`, disabled: u.status === 'suspended' })),
  projects: () => P.data.projects.map((p) => ({ v: p.id, label: P.tt(p.name), sub: p.code + ' · ' + P.tt(p.client), hay: p.name.join(' ') + ' ' + p.code + ' ' + p.client.join(' ') })),
  tasks: () => P.data.tasks.map((t) => ({ v: t.id, label: t.key + ' ' + P.tt(t.title), sub: P.tt(P.data.project(t.project).name), hay: t.key + ' ' + t.title.join(' ') })),
  brands: () => P.data.brands.map((b) => ({ v: b.id, label: P.tt(b.name), sub: b.tz, hay: b.name.join(' '), html: `<span class="x-dotc" style="background:${b.color}"></span><span class="x-opt-main"><span class="x-opt-l">${esc(P.tt(b.name))}</span><span class="x-opt-s">${esc(b.tz)}</span></span>` })),
  accounts: () => P.data.socialAccounts.map((a) => { const br = P.data.brands.find((b) => b.id === a.brand); return { v: a.id, label: PROVIDER(a.provider) + ' ' + a.handle, sub: P.tt(br.name) + ' · ' + a.type, hay: a.provider + ' ' + a.handle + ' ' + br.name.join(' ') }; }),
};

/* ================= x-select ================= */
P.enhancer('.x-select', (host) => {
  const opts = parseOptions(host.dataset.options);
  let value = host.dataset.value != null ? host.dataset.value : '';
  const id = uid('xs'), valId = id + '-v';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'x-trigger'; btn.setAttribute('role', 'combobox'); btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="x-val" id="${valId}"></span>${chevron()}`;
  host.prepend(btn);
  const api = mount(host, btn, { labelExtra: valId });
  const valEl = btn.firstChild;
  const paint = () => { const cur = opts.find((o) => String(o.v) === String(value)); valEl.textContent = cur ? optLabel(cur) : placeholderOf(host, 'Select…', 'اختر…'); valEl.classList.toggle('is-ph', !cur); };
  api.set(value, value); paint();
  let list = null, panel = null;
  const items = () => opts.map((o) => ({ v: o.v, label: optLabel(o), disabled: !!o.disabled }));
  const close = (focus) => { if (panel) { const p = panel; panel = null; p.close(); } btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-controls'); btn.removeAttribute('aria-activedescendant'); if (focus) btn.focus(); };
  const pick = (it) => { value = it.v; paint(); api.commit(value, value); close(true); };
  const open = () => {
    if (api.off() || panel) return;
    list = listbox({ onPick: pick, onActive: (aid) => (aid ? btn.setAttribute('aria-activedescendant', aid) : btn.removeAttribute('aria-activedescendant')) });
    list.set(items(), new Set([value]));
    panel = openPanel(host, list.el, { onClose: () => { panel = null; btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-activedescendant'); } });
    btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', list.el.id);
    const si = opts.findIndex((o) => String(o.v) === String(value)); list.setActive(si >= 0 ? si : 0);
  };
  btn.addEventListener('click', () => (panel ? close() : open()));
  btn.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (!panel) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); return; }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { // closed typeahead: change value directly
        const tmp = listbox(); tmp.set(items(), new Set([value])); tmp.setActive(opts.findIndex((o) => String(o.v) === String(value)), false);
        if (tmp.typeahead(e.key)) { const it = tmp.items[tmp.active]; if (it) pick(it); }
      }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'Tab') { close(); return; }
    if (list.key(e)) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') { list.typeahead(e.key); e.preventDefault(); }
  });
  host._set = (v) => { value = v == null ? '' : v; paint(); api.set(value, value); };
});

/* ================= x-multiselect ================= */
P.enhancer('.x-multiselect', (host) => {
  const opts = parseOptions(host.dataset.options);
  let value = J(host.dataset.value, []);
  const id = uid('xm'), valId = id + '-v';
  const btn = document.createElement('div');
  btn.tabIndex = 0; btn.className = 'x-trigger x-multi'; btn.setAttribute('role', 'combobox'); btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="x-val" id="${valId}"></span>${chevron()}`;
  host.prepend(btn);
  const api = mount(host, btn, { labelExtra: valId });
  const valEl = btn.firstChild;
  const paint = () => {
    const sel = value.map((v) => opts.find((o) => String(o.v) === String(v))).filter(Boolean);
    if (!sel.length) { valEl.innerHTML = `<span class="x-ph">${esc(placeholderOf(host, 'Select…', 'اختر…'))}</span>`; return; }
    const shown = sel.slice(0, 2);
    valEl.innerHTML = shown.map((o) => `<span class="x-chipv">${esc(optLabel(o))}</span>`).join('') + (sel.length > 2 ? `<span class="x-chipv x-more">+${P.fmt.num(sel.length - 2)}</span>` : '');
    btn.setAttribute('aria-description', T(`${sel.length} selected`, `${sel.length} محدد`));
  };
  api.set(value, value.join(',')); paint();
  let list = null, panel = null;
  const close = (focus) => { if (panel) { const p = panel; panel = null; p.close(); } btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-activedescendant'); if (focus) btn.focus(); };
  const toggle = (it) => {
    value = value.includes(it.v) ? value.filter((x) => x !== it.v) : [...value, it.v];
    paint(); list && list.setSelected(new Set(value)); api.commit(value.slice(), value.join(','));
    panel && panel.place();
  };
  const open = () => {
    if (api.off() || panel) return;
    list = listbox({ multi: true, onPick: toggle, onActive: (aid) => (aid ? btn.setAttribute('aria-activedescendant', aid) : btn.removeAttribute('aria-activedescendant')) });
    list.set(opts.map((o) => ({ v: o.v, label: optLabel(o) })), new Set(value));
    const wrap = document.createElement('div'); wrap.append(list.el);
    const foot = document.createElement('div'); foot.className = 'x-panel-foot';
    foot.innerHTML = `<span class="muted">${esc(T('Space toggles · Esc closes', 'المسافة للتبديل · Esc للإغلاق'))}</span><button type="button" class="btn btn-sm btn-ghost" tabindex="-1">${esc(T('Clear', 'مسح'))}</button>`;
    foot.querySelector('button').addEventListener('mousedown', (e) => e.preventDefault());
    foot.querySelector('button').addEventListener('click', () => { value = []; paint(); list.setSelected(new Set()); api.commit([], ''); panel && panel.place(); });
    wrap.append(foot);
    panel = openPanel(host, wrap, { onClose: () => { panel = null; btn.setAttribute('aria-expanded', 'false'); } });
    btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', list.el.id);
    list.setActive(0);
  };
  btn.addEventListener('click', () => (panel ? close() : open()));
  btn.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (!panel) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); } return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'Tab') { close(); return; }
    if (list.key(e)) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { list.typeahead(e.key); e.preventDefault(); }
  });
  host._set = (v) => { value = Array.isArray(v) ? v : []; paint(); api.set(value, value.join(',')); };
});

/* ================= x-combobox ================= */
P.enhancer('.x-combobox', (host) => {
  const src = SOURCES[host.dataset.source] || SOURCES.users;
  let value = host.dataset.value || '';
  const wrap = document.createElement('div'); wrap.className = 'x-input';
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'x-inp'; input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false'); input.autocomplete = 'off'; input.spellcheck = false;
  input.placeholder = placeholderOf(host, 'Search…', 'ابحث…');
  const clear = document.createElement('button'); clear.type = 'button'; clear.tabIndex = -1; clear.className = 'x-clear'; clear.setAttribute('aria-label', T('Clear', 'مسح')); clear.innerHTML = P.icon('x', 14);
  wrap.append(input, clear); host.prepend(wrap);
  const api = mount(host, input);
  const find = (v) => src().find((x) => x.v === v);
  const labelOf = () => { const c = find(value); return c ? c.label : ''; };
  const paint = () => { input.value = labelOf(); clear.hidden = !value; };
  api.set(value, value); paint();
  let list = null, panel = null;
  const close = () => { if (panel) { const p = panel; panel = null; p.close(); } input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const pick = (it) => { value = it.v; paint(); api.commit(value, value); close(); };
  const filter = (q) => { const s = normDigits(q).trim().toLowerCase(); return src().filter((x) => !s || (x.hay || x.label).toLowerCase().includes(s) || x.label.toLowerCase().includes(s)); };
  const open = (q) => {
    if (api.off()) return;
    const data = filter(q);
    if (!list) list = listbox({ onPick: pick, onActive: (aid) => (aid ? input.setAttribute('aria-activedescendant', aid) : input.removeAttribute('aria-activedescendant')) });
    list.set(data, new Set([value]));
    if (!panel) { panel = openPanel(host, list.el, { onClose: () => { panel = null; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); } }); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', list.el.id); }
    else panel.place();
    const si = data.findIndex((x) => x.v === value); list.setActive(si >= 0 ? si : data.length ? 0 : -1);
  };
  input.addEventListener('focus', () => { input.select(); });
  input.addEventListener('mousedown', () => { if (!panel && document.activeElement === input) open(''); });
  input.addEventListener('input', () => { clear.hidden = !input.value && !value; open(input.value === labelOf() ? '' : input.value); });
  input.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (e.key === 'ArrowDown' && !panel) { e.preventDefault(); open(''); return; }
    if (e.key === 'Escape') { if (panel) { e.preventDefault(); e.stopPropagation(); close(); paint(); } return; }
    if (e.key === 'Enter') { if (panel && list.active >= 0) { e.preventDefault(); list.pick(); } else if (!input.value && value) { e.preventDefault(); value = ''; paint(); api.commit('', ''); } return; }
    if (e.key === 'Tab') { return; }
    if (panel) list.key(e, { space: false });
  });
  input.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement === input) return; close(); if (!input.value.trim() && value) { value = ''; api.commit('', ''); } paint(); }, 120); });
  clear.addEventListener('click', () => { value = ''; paint(); api.commit('', ''); input.focus(); open(''); });
  host._set = (v) => { value = v || ''; paint(); api.set(value, value); };
});

/* ---------------- calendar (month grid, roving tabindex, full keyboard, RTL) ---------------- */
function calendar(o = {}) {
  const el = document.createElement('div'); el.className = 'x-cal';
  let view = (o.value && validISO(o.value) && o.value) || (o.range && o.range.from) || todayISO();
  let focus = view;
  const ws = weekStart();
  const gid = uid('cg');
  const inRange = (d) => (!o.min || d >= o.min) && (!o.max || d <= o.max);
  const monthNames = Array.from({ length: 12 }, (_, i) => fmtD(isoOf(2026, i, 1), { month: 'long' }));
  const build = () => {
    const vp = parseISO(view);
    const first = isoOf(vp.y, vp.m, 1);
    const offset = (toDt(first).getUTCDay() - ws + 7) % 7;
    const start = addDays(first, -offset);
    const yr = new Date().getFullYear();
    const years = []; for (let y = Math.min(vp.y, 2024) - 0; y <= Math.max(vp.y, 2032); y++) years.push(y);
    const dows = Array.from({ length: 7 }, (_, i) => { const d = addDays('2026-12-06', (ws + i) % 7); return `<span role="columnheader" class="x-dow" aria-label="${esc(fmtD(d, { weekday: 'long' }))}">${esc(fmtD(d, { weekday: 'short' }))}</span>`; }).join('');
    let rows = '';
    for (let r = 0; r < 6; r++) {
      let cells = '';
      for (let c = 0; c < 7; c++) {
        const d = addDays(start, r * 7 + c); const p = parseISO(d);
        cells += `<button type="button" role="gridcell" class="x-day${p.m !== vp.m ? ' out' : ''}${d === todayISO() ? ' today' : ''}" data-d="${d}" tabindex="${d === focus ? 0 : -1}"${inRange(d) ? '' : ' disabled'} aria-label="${esc(fmtD(d, { dateStyle: 'full' }))}"${d === todayISO() ? ' aria-current="date"' : ''}>${esc(P.fmt.num(p.d))}</button>`;
      }
      rows += `<div role="row" class="x-week">${cells}</div>`;
    }
    el.innerHTML = `<div class="x-cal-head">
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-nav="-1" aria-label="${esc(T('Previous month', 'الشهر السابق'))}">${P.icon('chevLeft', 16, 'class="flip"')}</button>
      <select class="x-mini" data-m aria-label="${esc(T('Month', 'الشهر'))}">${monthNames.map((n, i) => `<option value="${i}"${i === vp.m ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <select class="x-mini" data-y aria-label="${esc(T('Year', 'السنة'))}">${years.map((y) => `<option value="${y}"${y === vp.y ? ' selected' : ''}>${esc(P.fmt.num(y, { useGrouping: false }))}</option>`).join('')}</select>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-nav="1" aria-label="${esc(T('Next month', 'الشهر التالي'))}">${P.icon('chevRight', 16, 'class="flip"')}</button>
    </div>
    <div role="grid" id="${gid}" class="x-cal-grid" aria-label="${esc(fmtD(first, { month: 'long', year: 'numeric' }))}"><div role="row" class="x-week x-dows">${dows}</div>${rows}</div>`;
    paint();
  };
  const days = () => [...el.querySelectorAll('.x-day')];
  const paint = (hover) => {
    const r = o.range; let a = r && r.from, b = r && (r.to || hover);
    if (a && b && b < a) [a, b] = [b, a];
    days().forEach((n) => {
      const d = n.dataset.d;
      const isSel = o.value ? d === o.value : false;
      const st = a && d === a, en = b && d === b;
      n.classList.toggle('sel', !!isSel || !!st || !!en);
      n.classList.toggle('in', !!(a && b && d > a && d < b));
      n.classList.toggle('r-start', !!(st && b && a !== b)); n.classList.toggle('r-end', !!(en && a && a !== b));
      n.setAttribute('aria-selected', String(!!isSel || !!st || !!en));
    });
  };
  const goto = (d) => {
    focus = d;
    const same = parseISO(d).m === parseISO(view).m && parseISO(d).y === parseISO(view).y;
    if (!same) { view = d; build(); } else days().forEach((n) => (n.tabIndex = n.dataset.d === d ? 0 : -1));
    const n = el.querySelector(`[data-d="${d}"]`); n && n.focus();
  };
  el.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) { view = addMonths(view, +nav.dataset.nav); focus = view; build(); return; }
    const day = e.target.closest('.x-day');
    if (day && !day.disabled) { focus = day.dataset.d; o.onPick && o.onPick(day.dataset.d); }
  });
  el.addEventListener('change', (e) => {
    e.stopPropagation();
    const vp = parseISO(view); const m = el.querySelector('[data-m]'), y = el.querySelector('[data-y]');
    if (e.target === m || e.target === y) { view = addMonths(isoOf(+y.value, +m.value, 1), 0); focus = view; build(); const sel = el.querySelector(e.target === m ? '[data-m]' : '[data-y]'); sel && sel.focus(); }
  });
  el.addEventListener('mouseover', (e) => { const n = e.target.closest('.x-day'); if (n && o.range && o.range.from && !o.range.to) paint(n.dataset.d); });
  el.addEventListener('mouseleave', () => o.range && paint());
  el.addEventListener('keydown', (e) => {
    const n = e.target.closest && e.target.closest('.x-day'); if (!n) return;
    const d = n.dataset.d, rt = isRtl(); let t = null;
    switch (e.key) {
      case 'ArrowRight': t = addDays(d, rt ? -1 : 1); break;
      case 'ArrowLeft': t = addDays(d, rt ? 1 : -1); break;
      case 'ArrowDown': t = addDays(d, 7); break;
      case 'ArrowUp': t = addDays(d, -7); break;
      case 'Home': t = addDays(d, -((toDt(d).getUTCDay() - ws + 7) % 7)); break;
      case 'End': t = addDays(d, 6 - ((toDt(d).getUTCDay() - ws + 7) % 7)); break;
      case 'PageDown': t = addMonths(d, e.shiftKey ? 12 : 1); break;
      case 'PageUp': t = addMonths(d, e.shiftKey ? -12 : -1); break;
      case 'Enter': case ' ': e.preventDefault(); if (!n.disabled) o.onPick && o.onPick(d); return;
      default: return;
    }
    e.preventDefault(); goto(t);
  });
  build();
  return {
    el, paint, rebuild: build,
    focusDay: () => { const n = el.querySelector('.x-day[tabindex="0"]') || el.querySelector('.x-day'); n && n.focus(); },
    setValue: (v) => { o.value = v; if (v && validISO(v)) { view = v; focus = v; } build(); },
    setView: (v) => { view = v; focus = v; build(); },
  };
}
const todayBtn = (label) => `<button type="button" class="btn btn-sm btn-ghost" data-act="today">${esc(label)}</button>`;

/* ================= x-date ================= */
P.enhancer('.x-date', (host) => {
  let value = validISO(host.dataset.value) ? host.dataset.value : '';
  const vid = uid('xdv');
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'x-trigger'; btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="x-lead" aria-hidden="true">${P.icon('calendar', 16)}</span><span class="x-val" id="${vid}"></span>`;
  host.prepend(btn);
  const api = mount(host, btn, { labelExtra: vid });
  const valEl = btn.querySelector('.x-val');
  const paint = () => { valEl.textContent = value ? fmtD(value) : placeholderOf(host, 'Pick a date', 'اختر تاريخًا'); valEl.classList.toggle('is-ph', !value); };
  api.set(value, value); paint();
  let panel = null;
  const close = (focus) => { if (panel) { const p = panel; panel = null; p.close(); } btn.setAttribute('aria-expanded', 'false'); if (focus) btn.focus(); };
  const choose = (d) => { value = d; paint(); api.commit(value, value); close(true); };
  const open = () => {
    if (api.off() || panel) return;
    const cal = calendar({ value, min: host.dataset.min, max: host.dataset.max, onPick: choose });
    const wrap = document.createElement('div'); wrap.append(cal.el);
    const foot = document.createElement('div'); foot.className = 'x-panel-foot';
    foot.innerHTML = `${todayBtn(T('Today', 'اليوم'))}<button type="button" class="btn btn-sm btn-ghost" data-act="clear">${esc(T('Clear', 'مسح'))}</button>`;
    foot.addEventListener('click', (e) => { const a = e.target.closest('[data-act]'); if (!a) return; if (a.dataset.act === 'today') choose(todayISO()); else { value = ''; paint(); api.commit('', ''); close(true); } });
    wrap.append(foot);
    panel = openPanel(host, wrap, { role: 'dialog', label: T('Choose date', 'اختيار التاريخ'), matchWidth: false, onClose: () => { panel = null; btn.setAttribute('aria-expanded', 'false'); } });
    trapOut(panel, btn); btn.setAttribute('aria-expanded', 'true'); panel.place(); cal.focusDay();
  };
  btn.addEventListener('click', () => (panel ? close() : open()));
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && !panel) { e.preventDefault(); open(); } });
  host._set = (v) => { value = validISO(v) ? v : ''; paint(); api.set(value, value); };
});

/* ================= x-daterange ================= */
function rangePresets() {
  const t = todayISO(), ws = weekStart();
  const wk = addDays(t, -((toDt(t).getUTCDay() - ws + 7) % 7));
  const p = parseISO(t);
  return [
    ['today', T('Today', 'اليوم'), t, t],
    ['week', T('This week', 'هذا الأسبوع'), wk, addDays(wk, 6)],
    ['month', T('This month', 'هذا الشهر'), isoOf(p.y, p.m, 1), isoOf(p.y, p.m, new Date(Date.UTC(p.y, p.m + 1, 0)).getUTCDate())],
    ['30d', T('Last 30 days', 'آخر 30 يومًا'), addDays(t, -29), t],
  ];
}
P.enhancer('.x-daterange', (host) => {
  let rng = { from: validISO(host.dataset.from) ? host.dataset.from : '', to: validISO(host.dataset.to) ? host.dataset.to : '' };
  const vid = uid('xrv');
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'x-trigger'; btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="x-lead" aria-hidden="true">${P.icon('calendar', 16)}</span><span class="x-val" id="${vid}"></span>`;
  host.prepend(btn);
  const api = mount(host, btn, { labelExtra: vid });
  const valEl = btn.querySelector('.x-val');
  const hv = () => (rng.from && rng.to ? rng.from + '/' + rng.to : '');
  const paint = () => { valEl.textContent = rng.from && rng.to ? fmtD(rng.from) + ' – ' + fmtD(rng.to) : placeholderOf(host, 'Select date range', 'اختر نطاق التاريخ'); valEl.classList.toggle('is-ph', !(rng.from && rng.to)); };
  api.set({ ...rng }, hv()); paint();
  let panel = null;
  const close = (focus) => { if (panel) { const p = panel; panel = null; p.close(); } btn.setAttribute('aria-expanded', 'false'); if (focus) btn.focus(); };
  const done = () => { paint(); api.commit({ ...rng }, hv()); close(true); };
  const open = () => {
    if (api.off() || panel) return;
    const work = { from: rng.from, to: rng.to }; let anchored = false;
    const status = document.createElement('div'); status.className = 'x-cal-status muted'; status.setAttribute('aria-live', 'polite');
    const say = () => (status.textContent = !anchored ? T('Pick a start date', 'اختر تاريخ البداية') : T('Now pick an end date', 'الآن اختر تاريخ النهاية'));
    say();
    const cal = calendar({
      range: work, min: host.dataset.min, max: host.dataset.max,
      onPick: (d) => {
        if (!anchored) { work.from = d; work.to = ''; anchored = true; say(); cal.paint(); return; }
        if (d < work.from) { work.to = work.from; work.from = d; } else work.to = d;
        rng = { from: work.from, to: work.to }; done();
      },
    });
    const wrap = document.createElement('div'); wrap.className = 'x-range-wrap';
    const pre = document.createElement('div'); pre.className = 'x-presets'; pre.setAttribute('role', 'group'); pre.setAttribute('aria-label', T('Presets', 'اختصارات'));
    pre.innerHTML = rangePresets().map(([id, l]) => `<button type="button" class="chip" data-pre="${id}">${esc(l)}</button>`).join('');
    pre.addEventListener('click', (e) => { const b = e.target.closest('[data-pre]'); if (!b) return; const pr = rangePresets().find((x) => x[0] === b.dataset.pre); rng = { from: pr[2], to: pr[3] }; done(); });
    const foot = document.createElement('div'); foot.className = 'x-panel-foot';
    foot.append(status);
    const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'btn btn-sm btn-ghost'; clr.textContent = T('Clear', 'مسح');
    clr.addEventListener('click', () => { rng = { from: '', to: '' }; paint(); api.commit({ from: '', to: '' }, ''); close(true); });
    foot.append(clr);
    wrap.append(pre, cal.el, foot);
    panel = openPanel(host, wrap, { role: 'dialog', label: T('Choose date range', 'اختيار نطاق التاريخ'), matchWidth: false, onClose: () => { panel = null; btn.setAttribute('aria-expanded', 'false'); } });
    trapOut(panel, btn); btn.setAttribute('aria-expanded', 'true'); panel.place(); cal.focusDay();
  };
  btn.addEventListener('click', () => (panel ? close() : open()));
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && !panel) { e.preventDefault(); open(); } });
  host._set = (v) => { rng = { from: (v && v.from) || '', to: (v && v.to) || '' }; paint(); api.set({ ...rng }, hv()); };
});

/* ================= x-time ================= */
const fmtT = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, 0, 1, h, m))); };
function parseTime(s) {
  s = normDigits(s).trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  const m = /^(\d{1,2})(?:[:٫h ]?(\d{2}))?\s*(am|pm|ص|م)?$/.exec(s);
  if (!m) return null;
  let h = +m[1]; const mi = m[2] ? +m[2] : 0; const ap = m[3];
  if (mi > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === 'pm' || ap === 'م' ? 12 : 0); }
  if (h > 23) return null;
  return pad(h) + ':' + pad(mi);
}
P.enhancer('.x-time', (host) => {
  let value = parseTime(host.dataset.value || '') || '';
  const step = Math.max(5, +host.dataset.step || 30);
  const wrap = document.createElement('div'); wrap.className = 'x-input';
  const lead = document.createElement('span'); lead.className = 'x-lead'; lead.setAttribute('aria-hidden', 'true'); lead.innerHTML = P.icon('clock', 16);
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'x-inp'; input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'none'); input.setAttribute('aria-expanded', 'false'); input.autocomplete = 'off'; input.inputMode = 'numeric';
  input.placeholder = placeholderOf(host, '09:00 AM', '٠٩:٠٠ ص');
  wrap.append(lead, input); host.prepend(wrap);
  const api = mount(host, input);
  const paint = () => { input.value = value ? fmtT(value) : ''; };
  api.set(value, value); paint();
  const slots = []; for (let t = 0; t < 1440; t += step) slots.push(pad(Math.floor(t / 60)) + ':' + pad(t % 60));
  let list = null, panel = null;
  const close = () => { if (panel) { const p = panel; panel = null; p.close(); } input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const setVal = (v) => { value = v; paint(); api.commit(value, value); };
  const open = () => {
    if (api.off()) return;
    list = list || listbox({ onPick: (it) => { setVal(it.v); close(); }, onActive: (aid) => (aid ? input.setAttribute('aria-activedescendant', aid) : input.removeAttribute('aria-activedescendant')) });
    list.set(slots.map((s) => ({ v: s, label: fmtT(s) })), new Set([value]));
    if (!panel) { panel = openPanel(host, list.el, { cls: 'x-panel-time', onClose: () => { panel = null; input.setAttribute('aria-expanded', 'false'); } }); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', list.el.id); }
    const t = parseTime(input.value) || value; let idx = slots.indexOf(t);
    if (idx < 0 && t) { const mins = +t.slice(0, 2) * 60 + +t.slice(3); idx = Math.round(mins / step); if (idx >= slots.length) idx = slots.length - 1; }
    list.setActive(idx >= 0 ? idx : 18, true);
  };
  const commitText = () => {
    const txt = input.value.trim();
    if (!txt) { if (value) setVal(''); return; }
    const t = parseTime(txt);
    if (t) { if (t !== value) setVal(t); else paint(); host.removeAttribute('data-invalid'); }
    else host.invalidate(['Enter a time like 09:30', 'أدخل وقتًا مثل 09:30']);
  };
  input.addEventListener('focus', () => input.select());
  input.addEventListener('mousedown', () => { if (document.activeElement === input && !panel) open(); });
  input.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!panel) { e.preventDefault(); open(); return; } }
    if (e.key === 'Escape') { if (panel) { e.preventDefault(); e.stopPropagation(); close(); paint(); } return; }
    if (e.key === 'Enter') { if (panel && list.active >= 0 && input.dataset.nav === '1') { e.preventDefault(); list.pick(); input.dataset.nav = ''; } else { e.preventDefault(); commitText(); close(); } return; }
    if (panel && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(e.key)) { input.dataset.nav = '1'; list.key(e); }
  });
  input.addEventListener('input', () => { input.dataset.nav = ''; });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement === input) return; close(); commitText(); }, 120));
  host._set = (v) => { value = parseTime(v || '') || ''; paint(); api.set(value, value); };
});

/* ================= x-datetime-tz ================= */
const TZS = [['UTC', 'UTC', 'التوقيت العالمي'], ['Africa/Cairo', 'Cairo', 'القاهرة'], ['Asia/Riyadh', 'Riyadh', 'الرياض'], ['Asia/Dubai', 'Dubai', 'دبي'], ['Europe/London', 'London', 'لندن'], ['Europe/Paris', 'Paris', 'باريس'], ['America/New_York', 'New York', 'نيويورك'], ['America/Los_Angeles', 'Los Angeles', 'لوس أنجلوس'], ['Asia/Kolkata', 'Kolkata', 'كولكاتا'], ['Asia/Tokyo', 'Tokyo', 'طوكيو'], ['Australia/Sydney', 'Sydney', 'سيدني']];
const tzFmtCache = {};
const tzFmt = (tz) => tzFmtCache[tz] || (tzFmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
function tzParts(ms, tz) { const o = {}; tzFmt(tz).formatToParts(new Date(ms)).forEach((p) => { if (p.type !== 'literal') o[p.type] = +p.value; }); if (o.hour === 24) o.hour = 0; return o; }
const tzOffset = (ms, tz) => { const p = tzParts(ms, tz); return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60000); };
const fmtOffset = (m) => 'UTC' + (m < 0 ? '−' : '+') + pad(Math.floor(Math.abs(m) / 60)) + ':' + pad(Math.abs(m) % 60);
const observesDst = (tz, y) => tzOffset(Date.UTC(y, 0, 1), tz) !== tzOffset(Date.UTC(y, 6, 1), tz);
/* wall-clock time in a zone -> UTC instant, flagging DST gaps (nonexistent) and overlaps (ambiguous) */
function wallToUtc(y, m, d, h, mi, tz) {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const o1 = tzOffset(wall - 864e5, tz), o2 = tzOffset(wall + 864e5, tz);
  const ok = (ms) => { const p = tzParts(ms, tz); return p.year === y && p.month === m && p.day === d && p.hour === h && p.minute === mi; };
  const valid = [...new Set([o1, o2])].map((o) => wall - o * 60000).filter(ok);
  if (valid.length === 1) return { ms: valid[0], status: 'ok' };
  if (valid.length > 1) return { ms: Math.min(...valid), alt: Math.max(...valid), status: 'ambiguous' };
  return { ms: wall - o1 * 60000, status: 'gap' }; // nonexistent: resolved with the pre-transition offset
}
const tzLabel = (t) => `${T(t[1], t[2])} (${t[0]})`;
P.enhancer('.x-datetime-tz', (host) => {
  let tz = host.dataset.tz || 'UTC', date = '', time = '', late = false, value = null;
  const iso0 = host.dataset.value; const ms0 = iso0 ? Date.parse(iso0) : NaN;
  if (!isNaN(ms0)) { const p = tzParts(ms0, tz); date = isoOf(p.year, p.month - 1, p.day); time = pad(p.hour) + ':' + pad(p.minute); }
  const list = TZS.some((t) => t[0] === tz) ? TZS : [...TZS, [tz, tz, tz]];
  const group = document.createElement('div'); group.className = 'x-dtz'; group.setAttribute('role', 'group');
  group.innerHTML = `<div class="x-dtz-row">
    <div class="x-date" data-value="${esc(date)}" data-label='${esc(JSON.stringify(['Date', 'التاريخ']))}'></div>
    <div class="x-time" data-value="${esc(time)}" data-label='${esc(JSON.stringify(['Time', 'الوقت']))}'></div>
    <div class="x-select x-tz" data-value="${esc(tz)}" data-options='${esc(JSON.stringify(list.map((t) => [t[0], `${t[1]} (${t[0]})`, `${t[2]} (${t[0]})`])))}' data-label='${esc(JSON.stringify(['Time zone', 'المنطقة الزمنية']))}'></div>
  </div><div class="x-dtz-info" aria-live="polite"></div>`;
  host.prepend(group);
  P.enhance(host);
  const dEl = group.querySelector('.x-date'), tEl = group.querySelector('.x-time'), zEl = group.querySelector('.x-tz');
  const info = group.querySelector('.x-dtz-info');
  const api = mount(host, group, { focusEl: () => group.querySelector('.x-trigger') });
  const hidTz = document.createElement('input'); hidTz.type = 'hidden'; if (host.dataset.name) hidTz.name = host.dataset.name + '_tz'; host.append(hidTz);
  const render = (commit) => {
    if (!date || !time) { value = null; info.innerHTML = `<span class="muted">${esc(T('Pick a date, time and zone — the UTC equivalent appears here.', 'اختر التاريخ والوقت والمنطقة — يظهر المقابل بالتوقيت العالمي هنا.'))}</span>`; api.set(null, ''); hidTz.value = tz; if (commit) host.dispatchEvent(new CustomEvent('change', { detail: null, bubbles: true })); return; }
    const p = parseISO(date), [h, mi] = time.split(':').map(Number);
    const r = wallToUtc(p.y, p.m + 1, p.d, h, mi, tz);
    const ms = late && r.status === 'ambiguous' ? r.alt : r.ms;
    const utc = new Date(ms).toISOString().replace('.000Z', 'Z');
    const lp = tzParts(ms, tz); const localStr = `${isoOf(lp.year, lp.month - 1, lp.day)}T${pad(lp.hour)}:${pad(lp.minute)}`;
    value = { utc, tz, local: localStr };
    const off = tzOffset(ms, tz);
    let html = `<div class="x-utc"><span class="x-utc-l">${esc(T('UTC equivalent', 'المقابل بالتوقيت العالمي'))}</span><b class="num">${esc(fmtD(utc.slice(0, 10)))} · ${esc(utc.slice(11, 16))} UTC</b><span class="badge">${esc(fmtOffset(off))}</span>${observesDst(tz, p.y) ? `<span class="badge b-amber" title="${esc(T('This zone changes its UTC offset during the year', 'هذه المنطقة تغيّر فرق التوقيت خلال السنة'))}">${esc(T('Observes DST', 'تتبع التوقيت الصيفي'))}</span>` : ''}</div>`;
    if (r.status === 'gap') {
      const fix = `${pad(lp.hour)}:${pad(lp.minute)}`;
      html += `<div class="banner warn x-dtz-warn" role="alert">${P.icon('alert', 16)}<div style="flex:1"><b>${esc(T(`${time} does not exist on ${fmtD(date)} in ${tz}`, `الوقت ${time} غير موجود في ${fmtD(date)} بمنطقة ${tz}`))}</b><div>${esc(T('Clocks jump forward at this moment, so that wall time is skipped. It will be scheduled for the next valid time.', 'تتقدم الساعة في هذه اللحظة فيُتخطى هذا الوقت. ستتم الجدولة في أقرب وقت صالح.'))}</div><button type="button" class="btn btn-sm" data-act="fix" data-time="${fix}" style="margin-top:8px">${esc(T(`Use ${fix}`, `استخدم ${fix}`))}</button></div></div>`;
    } else if (r.status === 'ambiguous') {
      html += `<div class="banner warn x-dtz-warn" role="alert">${P.icon('alert', 16)}<div style="flex:1"><b>${esc(T(`${time} happens twice on ${fmtD(date)} in ${tz}`, `الوقت ${time} يتكرر مرتين في ${fmtD(date)} بمنطقة ${tz}`))}</b><div>${esc(T('Clocks go back, so this wall time occurs twice. Choose which one you mean.', 'تتأخر الساعة فيتكرر هذا الوقت مرتين. اختر أيهما تقصد.'))}</div><button type="button" class="btn btn-sm" data-act="late" style="margin-top:8px">${esc(late ? T('Use the first occurrence', 'استخدم الأولى') : T('Use the later occurrence', 'استخدم الثانية'))}</button></div></div>`;
    }
    info.innerHTML = html; hidTz.value = tz; api.set(value, utc);
    if (commit) { host.removeAttribute('data-invalid'); host.dispatchEvent(new CustomEvent('change', { detail: value, bubbles: true })); }
  };
  host.addEventListener('change', (e) => {
    if (e.target === host) return;
    e.stopPropagation();
    if (e.target === dEl) date = e.detail || ''; else if (e.target === tEl) { time = e.detail || ''; late = false; } else if (e.target === zEl) { tz = e.detail || tz; late = false; }
    render(true);
  });
  info.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'fix') { time = b.dataset.time; tEl.value = time; late = false; } else late = !late;
    render(true);
  });
  render(false);
  host.setLocal = (d, t, z) => { date = d; time = t; if (z) { tz = z; zEl.value = z; } dEl.value = d; tEl.value = t; late = false; render(false); };
  host._set = (v) => { const ms = v && v.utc ? Date.parse(v.utc) : Date.parse(v || ''); if (isNaN(ms)) { date = ''; time = ''; dEl.value = ''; tEl.value = ''; } else { tz = (v && v.tz) || tz; zEl.value = tz; const p = tzParts(ms, tz); date = isoOf(p.year, p.month - 1, p.day); time = pad(p.hour) + ':' + pad(p.minute); dEl.value = date; tEl.value = time; } late = false; render(false); };
});

/* ================= x-switch / x-check / x-radio (native input inside a label) ================= */
const CHECK_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="x-ck" d="M3.5 8.5 6.6 11.5 12.5 4.8"/><path class="x-dash" d="M4 8h8"/></svg>';
function toggleControl(label, kind) {
  const input = label.querySelector('input'); if (!input) return;
  label.classList.add('x-tog');
  if (kind === 'switch') input.setAttribute('role', 'switch');
  const box = document.createElement('span');
  box.className = kind === 'switch' ? 'x-track' : kind === 'check' ? 'x-box' : 'x-dot'; box.setAttribute('aria-hidden', 'true');
  box.innerHTML = kind === 'switch' ? '<span class="x-thumb"></span>' : kind === 'check' ? CHECK_SVG : '';
  input.after(box);
  if (label.hasAttribute('data-indeterminate') && label.getAttribute('data-indeterminate') !== 'false') input.indeterminate = true;
  const err = document.createElement('div'); err.className = 'error-text x-err'; err.hidden = true; err.id = uid('xe');
  label.after(err);
  const nativeDis = input.disabled;
  const sync = () => {
    const off = label.hasAttribute('data-disabled') && label.getAttribute('data-disabled') !== 'false';
    input.disabled = nativeDis || off;
    label.classList.toggle('is-disabled', input.disabled);
    const inv = label.hasAttribute('data-invalid') && label.getAttribute('data-invalid') !== 'false';
    label.classList.toggle('is-invalid', inv);
    if (inv) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    const raw = label.getAttribute('data-error'); const parsed = J(raw, raw); const msg = inv ? (Array.isArray(parsed) ? pairT(parsed) : parsed) : '';
    err.hidden = !msg; err.innerHTML = msg ? P.icon('alert', 12) + '<span>' + esc(msg) + '</span>' : '';
    if (msg) input.setAttribute('aria-describedby', err.id); else input.removeAttribute('aria-describedby');
  };
  new MutationObserver(sync).observe(label, { attributes: true, attributeFilter: ['data-disabled', 'data-invalid', 'data-error'] });
  sync();
  input.addEventListener('change', (e) => {
    if (e instanceof CustomEvent) return;
    e.stopPropagation();
    if (label.hasAttribute('data-invalid')) label.removeAttribute('data-invalid');
    input.dispatchEvent(new CustomEvent('change', { detail: kind === 'radio' ? input.value : input.checked, bubbles: true }));
  });
  label.setIndeterminate = (v) => { input.indeterminate = !!v; };
}
P.enhancer('.x-switch', (el) => toggleControl(el, 'switch'));
P.enhancer('.x-check', (el) => toggleControl(el, 'check'));
P.enhancer('.x-radio', (el) => toggleControl(el, 'radio'));

/* ================= x-tags ================= */
const defaultTagSuggestions = () => [...new Set([...P.data.tasks.flatMap((t) => t.tags), 'urgent', 'client', 'bug', 'research', 'design-review'])];
P.enhancer('.x-tags', (host) => {
  let tags = (J(host.dataset.value, []) || []).map(String);
  const max = +host.dataset.max || 20;
  const sugg = J(host.dataset.suggestions, null) || defaultTagSuggestions();
  const box = document.createElement('div'); box.className = 'x-tagbox'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', T('Tags', 'الوسوم'));
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'x-taginp'; input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false'); input.autocomplete = 'off'; input.spellcheck = false;
  input.placeholder = placeholderOf(host, 'Add a tag and press Enter', 'أضف وسمًا واضغط Enter');
  const live = document.createElement('span'); live.className = 'sr-only'; live.setAttribute('role', 'status');
  box.append(input); host.prepend(box, live);
  const api = mount(host, input);
  const say = (m) => { live.textContent = ''; setTimeout(() => (live.textContent = m), 30); };
  const paint = () => {
    box.querySelectorAll('.x-tag').forEach((n) => n.remove());
    tags.forEach((t) => { const s = document.createElement('span'); s.className = 'x-tag'; s.innerHTML = `<span>${esc(t)}</span><button type="button" tabindex="-1" aria-label="${esc(T('Remove ' + t, 'إزالة ' + t))}">${P.icon('x', 12)}</button>`; s.querySelector('button').addEventListener('click', () => { if (api.off()) return; tags = tags.filter((x) => x !== t); paint(); api.commit(tags.slice(), tags.join(',')); say(T(`Removed ${t}`, `تمت إزالة ${t}`)); input.focus(); }); box.insertBefore(s, input); });
  };
  api.set(tags, tags.join(',')); paint();
  let list = null, panel = null;
  const close = () => { if (panel) { const p = panel; panel = null; p.close(); } input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const add = (raw) => {
    const v = raw.trim().replace(/\s+/g, ' '); if (!v) return false;
    if (tags.some((t) => t.toLowerCase() === v.toLowerCase())) { say(T(`${v} is already added`, `${v} مضاف بالفعل`)); return false; }
    if (tags.length >= max) { say(T(`Maximum of ${max} tags`, `الحد الأقصى ${max} وسوم`)); return false; }
    tags = [...tags, v]; paint(); api.commit(tags.slice(), tags.join(',')); say(T(`Added ${v}`, `تمت إضافة ${v}`)); return true;
  };
  const open = () => {
    if (api.off()) return;
    const q = input.value.trim().toLowerCase();
    const data = sugg.filter((s) => !tags.some((t) => t.toLowerCase() === String(s).toLowerCase()) && (!q || String(s).toLowerCase().includes(q))).slice(0, 8).map((s) => ({ v: s, label: String(s) }));
    if (!data.length) { close(); return; }
    list = list || listbox({ label: T('Suggestions', 'اقتراحات'), onPick: (it) => { add(it.v); input.value = ''; open(); }, onActive: (aid) => (aid ? input.setAttribute('aria-activedescendant', aid) : input.removeAttribute('aria-activedescendant')) });
    list.set(data, new Set());
    if (!panel) { panel = openPanel(box, list.el, { onClose: () => { panel = null; input.setAttribute('aria-expanded', 'false'); } }); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', list.el.id); } else panel.place();
  };
  box.addEventListener('mousedown', (e) => { if (e.target === box) { e.preventDefault(); input.focus(); } });
  input.addEventListener('focus', open);
  input.addEventListener('input', () => { if (/[,،]/.test(input.value)) { input.value.split(/[,،]/).forEach((p, i, a) => { if (i < a.length - 1) add(p); }); input.value = input.value.split(/[,،]/).pop(); } open(); });
  input.addEventListener('paste', (e) => { const txt = (e.clipboardData || window.clipboardData).getData('text'); if (/[,\n،]/.test(txt)) { e.preventDefault(); txt.split(/[,\n،]/).forEach(add); input.value = ''; } });
  input.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (e.key === 'Escape') { if (panel) { e.preventDefault(); e.stopPropagation(); close(); } return; }
    if (e.key === 'Enter') { e.preventDefault(); if (panel && list.active >= 0) list.pick(); else if (add(input.value)) { input.value = ''; open(); } return; }
    if (e.key === 'Backspace' && !input.value && tags.length) { const last = tags[tags.length - 1]; tags = tags.slice(0, -1); paint(); api.commit(tags.slice(), tags.join(',')); say(T(`Removed ${last}`, `تمت إزالة ${last}`)); open(); return; }
    if (e.key === 'Tab') { return; }
    if (panel && ['ArrowDown', 'ArrowUp'].includes(e.key)) list.key(e, { space: false });
    else if (e.key === 'ArrowDown' && !panel) { e.preventDefault(); open(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) { close(); if (input.value.trim() && add(input.value)) input.value = ''; } }, 120));
  host._set = (v) => { tags = Array.isArray(v) ? v.map(String) : []; paint(); api.set(tags, tags.join(',')); };
});

/* ================= x-upload ================= */
const parseSize = (s) => { const m = /^([\d.]+)\s*(KB|MB|GB|B)?$/i.exec(String(s).trim()); if (!m) return 10 * 1048576; return +m[1] * ({ B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[(m[2] || 'B').toUpperCase()]); };
const fmtSize = (b) => (b >= 1048576 ? P.fmt.num(Math.round((b / 1048576) * 10) / 10) + ' MB' : b >= 1024 ? P.fmt.num(Math.round(b / 1024)) + ' KB' : P.fmt.num(b) + ' B');
const acceptOk = (f, accept) => {
  if (!accept) return true;
  return accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).some((a) => (a.startsWith('.') ? f.name.toLowerCase().endsWith(a) : a.endsWith('/*') ? (f.type || '').toLowerCase().startsWith(a.slice(0, -1)) : (f.type || '').toLowerCase() === a));
};
const acceptLabel = (accept) => accept.split(',').map((a) => a.trim()).filter(Boolean).map((a) => ({ 'image/*': T('images', 'صور'), 'video/*': T('videos', 'فيديو'), 'audio/*': T('audio', 'صوت'), 'application/pdf': 'PDF' }[a] || a)).join(', ');
P.enhancer('.x-upload', (host) => {
  const accept = host.dataset.accept || '', maxStr = host.dataset.max || '10MB', maxBytes = parseSize(maxStr), multiple = host.dataset.multiple !== 'false';
  const hintId = uid('xh');
  host.innerHTML = `<div class="x-drop" role="button" tabindex="0" aria-describedby="${hintId}">
      <span class="x-drop-ico" aria-hidden="true">${P.icon('upload', 20)}</span>
      <span class="x-drop-t"><b>${esc(T('Drag & drop files here', 'اسحب الملفات وأفلتها هنا'))}</b> ${esc(T('or', 'أو'))} <u>${esc(T('browse', 'تصفّح'))}</u></span>
      <span class="x-drop-h" id="${hintId}">${esc(accept ? acceptLabel(accept) + ' · ' : '')}${esc(T('up to ', 'حتى '))}${esc(maxStr.replace(/(\d)\s*(KB|MB|GB)/i, '$1 $2'))}</span>
    </div>
    <input type="file" class="sr-only" tabindex="-1" aria-hidden="true" ${multiple ? 'multiple' : ''} ${accept ? `accept="${esc(accept)}"` : ''}>
    <ul class="x-files" aria-live="polite" aria-label="${esc(T('Selected files', 'الملفات المحددة'))}"></ul>`;
  const drop = host.querySelector('.x-drop'), fi = host.querySelector('input[type=file]'), ul = host.querySelector('.x-files');
  const api = mount(host, drop);
  let files = [];
  const iconFor = (f) => ((f.type || '').startsWith('image') ? 'image' : (f.type || '').startsWith('video') ? 'video' : 'file');
  const li = (f) => {
    const st = { uploading: T(`Uploading… ${f.pct}%`, `جارٍ الرفع… ${P.fmt.num(f.pct)}٪`), scanning: T('Scanning for malware…', 'جارٍ الفحص بحثًا عن برمجيات خبيثة…'), clean: T('Clean', 'سليم'), error: f.msg }[f.state];
    return `<li class="x-file" data-id="${f.id}" data-state="${f.state}">
      <span class="x-file-ico" aria-hidden="true">${P.icon(iconFor(f), 18)}</span>
      <span class="x-file-main"><span class="x-file-n">${esc(f.name)}</span>
        <span class="x-file-m"><span class="num">${esc(fmtSize(f.size))}</span> · ${f.state === 'scanning' ? '<span class="spin x-spin" aria-hidden="true"></span>' : ''}<span class="x-file-st">${esc(st)}</span></span>
        ${f.state === 'uploading' ? `<span class="progress brand x-file-p" role="progressbar" aria-label="${esc(f.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${f.pct}"><span style="width:${f.pct}%"></span></span>` : ''}</span>
      ${f.state === 'clean' ? `<span class="badge b-green">${P.icon('shield', 11)}${esc(T('Clean', 'سليم'))}</span>` : f.state === 'error' ? `<span class="badge b-red">${esc(T('Blocked', 'مرفوض'))}</span>` : ''}
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-rm="${f.id}" aria-label="${esc(T('Remove ' + f.name, 'إزالة ' + f.name))}">${P.icon('x', 15)}</button></li>`;
  };
  const paintOne = (f) => { const n = ul.querySelector(`[data-id="${f.id}"]`); if (n) n.outerHTML = li(f); };
  const emit = () => { const ok = files.filter((f) => f.state === 'clean').map(({ name, size, type }) => ({ name, size, type })); api.commit(ok, ok.map((f) => f.name).join(',')); };
  const run = (f) => {
    f.state = 'uploading'; f.pct = 0; paintOne(f);
    const iv = setInterval(() => {
      if (!host.isConnected || !files.includes(f)) return clearInterval(iv);
      f.pct = Math.min(100, f.pct + 6 + Math.floor(Math.random() * 14));
      const n = ul.querySelector(`[data-id="${f.id}"]`);
      if (f.pct < 100) { if (n) { n.querySelector('.x-file-st').textContent = T(`Uploading… ${f.pct}%`, `جارٍ الرفع… ${P.fmt.num(f.pct)}٪`); const pb = n.querySelector('.x-file-p'); pb.setAttribute('aria-valuenow', f.pct); pb.firstElementChild.style.width = f.pct + '%'; } return; }
      clearInterval(iv); f.state = 'scanning'; paintOne(f);
      setTimeout(() => {
        if (!host.isConnected || !files.includes(f)) return;
        if (/eicar|virus|malware/i.test(f.name)) { f.state = 'error'; f.msg = T('Threat detected — file quarantined', 'تم اكتشاف تهديد — عُزل الملف'); } else f.state = 'clean';
        paintOne(f); emit();
      }, 1500);
    }, 130);
  };
  const add = (list) => {
    if (api.off()) return;
    [...list].slice(0, multiple ? 50 : 1).forEach((raw) => {
      const f = { id: uid('f'), name: raw.name, size: raw.size, type: raw.type || '', state: 'error', pct: 0, msg: '' };
      if (!multiple) { files = []; ul.innerHTML = ''; }
      files.push(f); ul.insertAdjacentHTML('beforeend', li(f));
      if (!acceptOk(f, accept)) { f.msg = T(`Type not allowed — accepts ${acceptLabel(accept)}`, `نوع غير مسموح — المسموح: ${acceptLabel(accept)}`); paintOne(f); }
      else if (f.size > maxBytes) { f.msg = T(`Too large (${fmtSize(f.size)}) — max ${fmtSize(maxBytes)}`, `الحجم كبير (${fmtSize(f.size)}) — الحد الأقصى ${fmtSize(maxBytes)}`); paintOne(f); }
      else run(f);
    });
  };
  host.addFiles = add;
  drop.addEventListener('click', () => !api.off() && fi.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); !api.off() && fi.click(); } });
  fi.addEventListener('change', (e) => { e.stopPropagation(); add(fi.files); fi.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); if (!api.off()) drop.classList.add('is-drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-drag'); if (ev === 'drop' && e.dataTransfer) add(e.dataTransfer.files); }));
  ul.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; files = files.filter((f) => f.id !== b.dataset.rm); b.closest('li').remove(); emit(); drop.focus(); });
  api.set([], '');
  host._set = (v) => { if (!v || !v.length) { files = []; ul.innerHTML = ''; api.set([], ''); } };
});

/* ================= x-rich (mini rich-text editor with @mentions) ================= */
const RICH_OK = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'P', 'BR', 'A', 'SPAN', 'DIV']);
const RICH_DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'TEXTAREA', 'INPUT', 'BUTTON', 'SELECT']);
const safeUrl = (u) => { u = String(u || '').trim(); if (!u) return ''; if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u) ? 'mailto:' + u : 'https://' + u; return /^(https?:|mailto:)/i.test(u) ? u : ''; };
function sanitizeHtml(html) {
  const src = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html').body;
  const out = document.createElement('div');
  const walk = (from, to) => from.childNodes.forEach((n) => {
    if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.textContent)); return; }
    if (n.nodeType !== 1) return;
    if (RICH_DROP.has(n.tagName)) return;
    if (!RICH_OK.has(n.tagName)) { walk(n, to); return; }
    if (n.tagName === 'SPAN') {
      if (n.classList.contains('x-mention') && n.dataset.user) { const s = document.createElement('span'); s.className = 'x-mention'; s.dataset.user = n.dataset.user; s.setAttribute('contenteditable', 'false'); s.textContent = n.textContent; to.appendChild(s); } else walk(n, to);
      return;
    }
    if (n.tagName === 'DIV') { const p = document.createElement('p'); walk(n, p); to.appendChild(p); return; }
    const c = document.createElement(n.tagName.toLowerCase());
    if (n.tagName === 'A') { const h = safeUrl(n.getAttribute('href')); if (!h) { walk(n, to); return; } c.setAttribute('href', h); c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
    walk(n, c); to.appendChild(c);
  });
  walk(src, out);
  return out.innerHTML;
}
P.enhancer('.x-rich', (host) => {
  const eid = uid('re');
  const bar = document.createElement('div'); bar.className = 'x-rbar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T('Formatting', 'التنسيق')); bar.setAttribute('aria-controls', eid);
  const CMDS = [['bold', 'bold', T('Bold', 'عريض') + ' (Ctrl+B)'], ['italic', 'italic', T('Italic', 'مائل') + ' (Ctrl+I)'], ['ul', 'list', T('Bulleted list', 'قائمة نقطية')], ['link', 'link', T('Link', 'رابط')], ['mention', 'at', T('Mention a teammate', 'ذكر زميل')]];
  bar.innerHTML = CMDS.map(([id, ic, l], i) => `<button type="button" class="x-rbtn" data-cmd="${id}" tabindex="${i ? -1 : 0}" aria-label="${esc(l)}" title="${esc(l)}"${['bold', 'italic', 'ul'].includes(id) ? ' aria-pressed="false"' : ''}>${P.icon(ic, 16)}</button>`).join('');
  const ed = document.createElement('div'); ed.id = eid; ed.className = 'x-editor'; ed.setAttribute('contenteditable', 'true'); ed.setAttribute('role', 'textbox'); ed.setAttribute('aria-multiline', 'true'); ed.spellcheck = true;
  ed.dataset.ph = placeholderOf(host, 'Write a description… type @ to mention', 'اكتب وصفًا… اكتب @ لذكر زميل');
  ed.innerHTML = sanitizeHtml(host.dataset.value || '');
  const frame = document.createElement('div'); frame.className = 'x-richbox'; frame.append(bar, ed); host.prepend(frame);
  const api = mount(host, ed);
  const read = () => (ed.textContent.trim() === '' && !ed.querySelector('li,.x-mention,a') ? '' : sanitizeHtml(ed.innerHTML));
  api.set(read(), read());
  const commit = () => { const v = read(); if (!v && ed.innerHTML === '<br>') ed.innerHTML = ''; api.commit(v, v); };
  const exec = (c, v) => { ed.focus(); document.execCommand(c, false, v); commit(); state(); };
  const state = () => {
    ['bold', 'italic'].forEach((c) => { const b = bar.querySelector(`[data-cmd="${c}"]`); let on = false; try { on = document.queryCommandState(c); } catch (e) { /* noop */ } b.setAttribute('aria-pressed', String(on)); });
    let ul = false; try { ul = document.queryCommandState('insertUnorderedList'); } catch (e) { /* noop */ } bar.querySelector('[data-cmd="ul"]').setAttribute('aria-pressed', String(ul));
  };
  const sel = () => window.getSelection();
  let saved = null;
  const ctx = () => {
    const s = sel(); if (!s.rangeCount || !ed.contains(s.anchorNode) || s.anchorNode.nodeType !== 3) return null;
    const node = s.anchorNode, txt = node.textContent.slice(0, s.anchorOffset);
    const m = /(?:^|\s)@([^\s@]{0,24})$/.exec(txt);
    return m ? { node, start: s.anchorOffset - m[1].length - 1, end: s.anchorOffset, q: m[1] } : null;
  };
  /* mention popover */
  let mp = null, ml = null;
  const mClose = () => { if (mp) { const p = mp; mp = null; p.close(); } ed.removeAttribute('aria-activedescendant'); ed.removeAttribute('aria-controls'); };
  const caretAnchor = () => ({ isConnected: true, contains: () => false, getBoundingClientRect: () => { const s = sel(); let r = s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null; if (!r || (!r.width && !r.height && !r.top)) r = ed.getBoundingClientRect(); return { left: r.left, right: r.left, top: r.top, bottom: r.bottom + 2, width: 0, height: r.height }; } });
  const mInsert = (u) => {
    const c = ctx(); if (!c) return mClose();
    const r = document.createRange(); r.setStart(c.node, c.start); r.setEnd(c.node, c.end); r.deleteContents();
    const sp = document.createElement('span'); sp.className = 'x-mention'; sp.dataset.user = u.v; sp.setAttribute('contenteditable', 'false'); sp.textContent = '@' + u.label;
    r.insertNode(sp); const sp2 = document.createTextNode(' '); sp.after(sp2);
    const nr = document.createRange(); nr.setStart(sp2, 1); nr.collapse(true); const s = sel(); s.removeAllRanges(); s.addRange(nr);
    mClose(); commit();
  };
  const mOpen = () => {
    const c = ctx(); if (!c) return mClose();
    const q = c.q.toLowerCase();
    const data = SOURCES.users().filter((u) => !u.disabled && (!q || u.hay.toLowerCase().includes(q))).slice(0, 6);
    if (!data.length) return mClose();
    ml = ml || listbox({ label: T('Mention a teammate', 'ذكر زميل'), onPick: mInsert, onActive: (aid) => (aid ? ed.setAttribute('aria-activedescendant', aid) : ed.removeAttribute('aria-activedescendant')) });
    ml.set(data, new Set());
    if (!mp) { mp = openPanel(caretAnchor(), ml.el, { matchWidth: false, cls: 'x-panel-mention', onClose: () => { mp = null; ed.removeAttribute('aria-activedescendant'); } }); ed.setAttribute('aria-controls', ml.el.id); } else mp.place();
    ml.setActive(0);
  };
  ed.addEventListener('input', () => { commit(); mOpen(); });
  ed.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (mp) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); mClose(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { if (ml.active >= 0) { e.preventDefault(); ml.pick(); return; } }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) { ml.key(e, { space: false, enter: false }); return; }
    }
  });
  ed.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ed && !(currentPanel && currentPanel.el.contains(document.activeElement))) mClose(); }, 120));
  ed.addEventListener('paste', (e) => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text/plain'); if (t) document.execCommand('insertText', false, t); });
  ed.addEventListener('drop', (e) => { e.preventDefault(); const t = e.dataTransfer && e.dataTransfer.getData('text/plain'); if (t) document.execCommand('insertText', false, t); });
  const onSel = () => { if (!host.isConnected) return document.removeEventListener('selectionchange', onSel); if (document.activeElement === ed) state(); };
  document.addEventListener('selectionchange', onSel);
  /* toolbar */
  bar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  bar.addEventListener('keydown', (e) => {
    const bs = [...bar.querySelectorAll('button')]; const i = bs.indexOf(document.activeElement); if (i < 0) return;
    const nextKey = isRtl() ? 'ArrowLeft' : 'ArrowRight', prevKey = isRtl() ? 'ArrowRight' : 'ArrowLeft';
    let t = null; if (e.key === nextKey) t = bs[(i + 1) % bs.length]; else if (e.key === prevKey) t = bs[(i - 1 + bs.length) % bs.length]; else if (e.key === 'Home') t = bs[0]; else if (e.key === 'End') t = bs[bs.length - 1];
    if (t) { e.preventDefault(); bs.forEach((b) => (b.tabIndex = -1)); t.tabIndex = 0; t.focus(); }
  });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]'); if (!b || api.off()) return;
    const c = b.dataset.cmd;
    if (c === 'bold' || c === 'italic') exec(c);
    else if (c === 'ul') exec('insertUnorderedList');
    else if (c === 'mention') { ed.focus(); document.execCommand('insertText', false, '@'); mOpen(); }
    else if (c === 'link') {
      const s = sel(); saved = s.rangeCount && ed.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null;
      const f = document.createElement('form'); f.className = 'x-linkform';
      f.innerHTML = `<label class="label" for="${eid}-u">${esc(T('Link URL', 'عنوان الرابط'))}</label><div class="row"><input id="${eid}-u" class="input" type="url" inputmode="url" placeholder="https://" autocomplete="off"><button class="btn btn-dark btn-sm" type="submit">${esc(T('Apply', 'تطبيق'))}</button></div><div class="error-text" hidden></div>`;
      const pnl = openPanel(b, f, { role: 'dialog', label: T('Insert link', 'إدراج رابط'), matchWidth: false, cls: 'x-panel-link' });
      trapOut(pnl, b);
      const inp = f.querySelector('input'); inp.focus();
      f.addEventListener('submit', (ev) => {
        ev.preventDefault(); const u = safeUrl(inp.value); const er = f.querySelector('.error-text');
        if (!u) { er.hidden = false; er.textContent = T('Enter a valid http(s) or mailto link', 'أدخل رابط http(s) أو mailto صالحًا'); inp.setAttribute('aria-invalid', 'true'); return; }
        pnl.close(); ed.focus(); if (saved) { const s2 = sel(); s2.removeAllRanges(); s2.addRange(saved); }
        if (sel().isCollapsed) document.execCommand('insertHTML', false, `<a href="${esc(u)}">${esc(u)}</a>&nbsp;`); else document.execCommand('createLink', false, u);
        commit();
      });
    }
  });
  host._set = (v) => { ed.innerHTML = sanitizeHtml(v || ''); const r = read(); api.set(r, r); };
});

/* ================= x-number (stepper) ================= */
const stepBtn = (kind) => `<button type="button" class="x-step" tabindex="-1" data-d="${kind}" aria-label="${esc(kind > 0 ? T('Increase', 'زيادة') : T('Decrease', 'إنقاص'))}">${P.icon(kind > 0 ? 'plus' : 'minus', 14)}</button>`;
P.enhancer('.x-number', (host) => {
  const min = host.dataset.min != null && host.dataset.min !== '' ? +host.dataset.min : null, max = host.dataset.max != null && host.dataset.max !== '' ? +host.dataset.max : null;
  const step = +host.dataset.step || 1, dp = decs(step);
  let value = host.dataset.value != null && host.dataset.value !== '' ? +host.dataset.value : null;
  const wrap = document.createElement('div'); wrap.className = 'x-stepper';
  wrap.innerHTML = `${stepBtn(-1)}<input type="text" class="x-inp" role="spinbutton" inputmode="decimal" autocomplete="off">${host.dataset.unit ? `<span class="x-unit">${esc(host.dataset.unit)}</span>` : ''}${stepBtn(1)}`;
  host.prepend(wrap);
  const input = wrap.querySelector('input'), [bm, bp] = wrap.querySelectorAll('.x-step');
  const api = mount(host, input);
  const rnd = (n) => +n.toFixed(dp);
  const paint = () => {
    input.value = value == null ? '' : String(value);
    if (value == null) input.removeAttribute('aria-valuenow'); else input.setAttribute('aria-valuenow', value);
    if (min != null) input.setAttribute('aria-valuemin', min); if (max != null) input.setAttribute('aria-valuemax', max);
    bm.disabled = api.off() || (min != null && value != null && value <= min); bp.disabled = api.off() || (max != null && value != null && value >= max);
  };
  api.set(value, value == null ? '' : value); paint();
  const setNum = (n, emit = true) => { if (n == null || isNaN(n)) value = null; else { n = rnd(n); if (min != null) n = Math.max(min, n); if (max != null) n = Math.min(max, n); value = n; } paint(); if (emit) api.commit(value, value == null ? '' : value); };
  const parse = () => { const s = normDigits(input.value).replace(/٫/g, '.').replace(',', '.').trim(); return s === '' ? null : /^-?\d*\.?\d+$/.test(s) ? parseFloat(s) : NaN; };
  const by = (d) => setNum((value == null ? (min != null ? min - step : 0) : value) + d * step);
  wrap.addEventListener('click', (e) => { const b = e.target.closest('.x-step'); if (b && !api.off()) { by(+b.dataset.d); input.focus(); } });
  input.addEventListener('keydown', (e) => {
    if (api.off()) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); const p = parse(); if (!isNaN(p) && p !== value) value = p; by(e.shiftKey ? 10 : 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); const p = parse(); if (!isNaN(p) && p !== value) value = p; by(e.shiftKey ? -10 : -1); }
    else if (e.key === 'PageUp') { e.preventDefault(); by(10); } else if (e.key === 'PageDown') { e.preventDefault(); by(-10); }
    else if (e.key === 'Home' && min != null && max != null) { e.preventDefault(); setNum(min); } else if (e.key === 'End' && min != null && max != null) { e.preventDefault(); setNum(max); }
    else if (e.key === 'Enter') { const p = parse(); if (!isNaN(p)) setNum(p); }
  });
  input.addEventListener('blur', () => { const p = parse(); if (isNaN(p)) { host.invalidate(['Enter a valid number', 'أدخل رقمًا صالحًا']); } else if (p !== value) setNum(p); else paint(); });
  host._set = (v) => setNum(v === '' ? null : +v, false);
});

/* ================= x-money ================= */
function parseMoney(s) {
  s = normDigits(String(s)).replace(/[٬\s]/g, '').replace(/٫/g, '.');
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else if (s.includes(',')) { const p = s.split(','); s = p.length === 2 && p[1].length <= 2 ? p[0] + '.' + p[1] : s.replace(/,/g, ''); }
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? parseFloat(s) : NaN;
}
const curDigits = (cur) => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits; } catch (e) { return 2; } };
P.enhancer('.x-money', (host) => {
  let cur = (host.dataset.currency || 'USD').toUpperCase();
  const curs = host.dataset.currencies ? host.dataset.currencies.split(',').map((s) => s.trim().toUpperCase()) : null;
  const min = host.dataset.min != null && host.dataset.min !== '' ? +host.dataset.min : 0;
  let amount = host.dataset.value != null && host.dataset.value !== '' ? parseMoney(host.dataset.value) : null; if (isNaN(amount)) amount = null;
  const wrap = document.createElement('div'); wrap.className = 'x-input x-moneybox';
  wrap.innerHTML = `${curs ? `<select class="x-cur" aria-label="${esc(T('Currency', 'العملة'))}">${curs.map((c) => `<option${c === cur ? ' selected' : ''}>${c}</option>`).join('')}</select>` : `<span class="x-cur" aria-label="${esc(T('Currency', 'العملة'))}: ${cur}">${cur}</span>`}<input type="text" class="x-inp x-amt" inputmode="decimal" autocomplete="off" placeholder="${esc(P.fmt.num(0, { minimumFractionDigits: 2 }))}">`;
  host.prepend(wrap);
  const input = wrap.querySelector('input'), curEl = wrap.querySelector('.x-cur');
  const api = mount(host, input);
  const dp = () => curDigits(cur);
  const rnd = (n) => { const f = 10 ** dp(); return Math.round(n * f) / f; };
  const fmt = (n) => new Intl.NumberFormat(locale(), { minimumFractionDigits: dp(), maximumFractionDigits: dp() }).format(n);
  const hid = () => (amount == null ? '' : amount.toFixed(dp()));
  const val = () => ({ amount, currency: cur });
  const show = () => { input.value = amount == null ? '' : fmt(amount); };
  api.set(val(), hid()); show();
  input.addEventListener('focus', () => { if (amount != null) { input.value = amount.toFixed(dp()); input.select(); } });
  const commitText = () => {
    const t = input.value.trim();
    if (!t) { if (amount != null) { amount = null; api.commit(val(), ''); } show(); return; }
    const n = parseMoney(t);
    if (isNaN(n)) { host.invalidate(['Enter a valid amount, e.g. 1,200.50', 'أدخل مبلغًا صالحًا مثل 1,200.50']); return; }
    if (n < min) { host.invalidate([`Amount must be at least ${min}`, `يجب ألا يقل المبلغ عن ${min}`]); return; }
    const r = rnd(n); host.removeAttribute('data-invalid');
    if (r !== amount) { amount = r; api.commit(val(), hid()); }
    show();
  };
  input.addEventListener('blur', commitText);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitText(); } });
  if (curEl.tagName === 'SELECT') curEl.addEventListener('change', (e) => { e.stopPropagation(); cur = curEl.value; if (amount != null) amount = rnd(amount); show(); api.commit(val(), hid()); });
  host._set = (v) => { if (v && typeof v === 'object') { cur = v.currency || cur; amount = v.amount == null ? null : +v.amount; if (curEl.tagName === 'SELECT') curEl.value = cur; else curEl.textContent = cur; } else amount = v == null || v === '' ? null : parseMoney(v); if (isNaN(amount)) amount = null; show(); api.set(val(), hid()); };
});

/* ================= x-duration (h + m -> minutes) ================= */
P.enhancer('.x-duration', (host) => {
  let mins = host.dataset.value != null && host.dataset.value !== '' ? Math.max(0, Math.round(+host.dataset.value)) : null; if (isNaN(mins)) mins = null;
  const wrap = document.createElement('div'); wrap.className = 'x-dur';
  const mk = (cls, label, unit) => `<span class="x-input x-durf"><input type="text" class="x-inp ${cls}" role="spinbutton" inputmode="numeric" autocomplete="off" aria-label="${esc(label)}" placeholder="0"><span class="x-unit" aria-hidden="true">${esc(unit)}</span></span>`;
  wrap.innerHTML = mk('x-h', T('Hours', 'ساعات'), T('h', 'س')) + mk('x-m', T('Minutes', 'دقائق'), T('m', 'د')) + '<span class="x-dur-sum muted" aria-hidden="true"></span>';
  host.prepend(wrap);
  const hi = wrap.querySelector('.x-h'), mi = wrap.querySelector('.x-m'), sum = wrap.querySelector('.x-dur-sum');
  wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', T('Duration', 'المدة'));
  const api = mount(host, wrap, { focusEl: () => hi });
  if (wrap.hasAttribute('aria-labelledby')) wrap.removeAttribute('aria-label');
  hi.setAttribute('aria-valuemin', 0); mi.setAttribute('aria-valuemin', 0); mi.setAttribute('aria-valuemax', 59);
  const paint = () => {
    if (mins == null) { hi.value = ''; mi.value = ''; sum.textContent = ''; hi.removeAttribute('aria-valuenow'); mi.removeAttribute('aria-valuenow'); return; }
    hi.value = String(Math.floor(mins / 60)); mi.value = String(mins % 60); hi.setAttribute('aria-valuenow', hi.value); mi.setAttribute('aria-valuenow', mi.value);
    sum.textContent = '= ' + P.fmt.mins(mins);
  };
  api.set(mins, mins == null ? '' : mins); paint();
  const read = () => { const h = hi.value.trim(), m = mi.value.trim(); if (h === '' && m === '') return null; const H = parseInt(normDigits(h || '0'), 10), M = parseInt(normDigits(m || '0'), 10); return isNaN(H) || isNaN(M) || H < 0 || M < 0 ? NaN : H * 60 + M; };
  const set = (n) => { if (n !== mins) { mins = n; paint(); api.commit(mins, mins == null ? '' : mins); } else paint(); };
  const onBlur = () => { const n = read(); if (typeof n === 'number' && isNaN(n)) { host.invalidate(['Enter hours and minutes as numbers', 'أدخل الساعات والدقائق كأرقام']); return; } host.removeAttribute('data-invalid'); set(n); };
  [hi, mi].forEach((inp) => {
    inp.addEventListener('blur', () => setTimeout(() => { if (!wrap.contains(document.activeElement)) onBlur(); }, 0));
    inp.addEventListener('keydown', (e) => {
      if (api.off()) return;
      const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
      if (d) { e.preventDefault(); const cur = read(); const base = typeof cur === 'number' && !isNaN(cur) ? cur : 0; const unit = inp === hi ? 60 : (e.shiftKey ? 15 : 5); set(Math.max(0, base + d * unit)); }
      else if (e.key === 'Enter') onBlur();
    });
  });
  host._set = (v) => { mins = v == null || v === '' ? null : Math.max(0, Math.round(+v)); paint(); api.set(mins, mins == null ? '' : mins); };
});

/* ================= x-slider ================= */
P.enhancer('.x-slider', (host) => {
  const min = +(host.dataset.min != null ? host.dataset.min : 0), max = +(host.dataset.max != null ? host.dataset.max : 100), step = +host.dataset.step || 1, dp = decs(step), unit = host.dataset.unit != null ? host.dataset.unit : '%';
  let value = clamp(host.dataset.value != null && host.dataset.value !== '' ? +host.dataset.value : min, min, max);
  const wrap = document.createElement('div'); wrap.className = 'x-slider-box';
  wrap.innerHTML = `<div class="x-sl-track"><div class="x-sl-fill"></div><div class="x-sl-thumb" tabindex="0" role="slider" aria-orientation="horizontal" aria-valuemin="${min}" aria-valuemax="${max}"></div></div><output class="x-sl-out num"></output>`;
  host.prepend(wrap);
  const track = wrap.querySelector('.x-sl-track'), fill = wrap.querySelector('.x-sl-fill'), thumb = wrap.querySelector('.x-sl-thumb'), out = wrap.querySelector('output');
  const api = mount(host, thumb);
  const paint = () => {
    const f = max === min ? 0 : (value - min) / (max - min) * 100;
    fill.style.width = f + '%'; thumb.style.insetInlineStart = f + '%';
    thumb.setAttribute('aria-valuenow', value); const txt = P.fmt.num(value) + (unit ? (unit === '%' ? (P.state.lang === 'ar' ? '٪' : '%') : ' ' + unit) : '');
    thumb.setAttribute('aria-valuetext', txt); out.textContent = txt;
  };
  api.set(value, value); paint();
  const setV = (v, emit = true) => { v = clamp(+(Math.round((v - min) / step) * step + min).toFixed(dp), min, max); if (v === value) return; value = v; paint(); emit && api.commit(value, value); };
  const fromX = (x) => { const r = track.getBoundingClientRect(); let f = (x - r.left) / (r.width || 1); if (isRtl()) f = 1 - f; setV(min + clamp(f, 0, 1) * (max - min)); };
  let drag = false;
  track.addEventListener('pointerdown', (e) => { if (api.off()) return; drag = true; track.setPointerCapture(e.pointerId); thumb.focus(); fromX(e.clientX); wrap.classList.add('is-drag'); });
  track.addEventListener('pointermove', (e) => { if (drag) fromX(e.clientX); });
  const end = () => { drag = false; wrap.classList.remove('is-drag'); };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
  thumb.addEventListener('keydown', (e) => {
    if (api.off()) return;
    const up = isRtl() ? 'ArrowLeft' : 'ArrowRight', dn = isRtl() ? 'ArrowRight' : 'ArrowLeft';
    let d = 0;
    if (e.key === up || e.key === 'ArrowUp') d = step; else if (e.key === dn || e.key === 'ArrowDown') d = -step; else if (e.key === 'PageUp') d = step * 10; else if (e.key === 'PageDown') d = -step * 10;
    else if (e.key === 'Home') { e.preventDefault(); setV(min); return; } else if (e.key === 'End') { e.preventDefault(); setV(max); return; }
    if (d) { e.preventDefault(); setV(value + d); }
  });
  host._set = (v) => { value = clamp(+v || min, min, max); paint(); api.set(value, value); };
});

/* ================= x-rating (segmented 1..max) ================= */
const RATING_DEFAULT = [['Very low', 'منخفض جدًا'], ['Low', 'منخفض'], ['Medium', 'متوسط'], ['High', 'مرتفع'], ['Very high', 'مرتفع جدًا']];
P.enhancer('.x-rating', (host) => {
  const max = clamp(+host.dataset.max || 5, 2, 10);
  let value = +host.dataset.value || 0;
  const labels = J(host.dataset.labels, null) || (max === 5 ? RATING_DEFAULT : null);
  const lab = (i) => (labels && labels[i - 1] ? pairT(labels[i - 1]) : String(i));
  const grp = document.createElement('div'); grp.className = 'x-rate'; grp.setAttribute('role', 'radiogroup');
  const readout = document.createElement('div'); readout.className = 'x-rate-out muted'; readout.setAttribute('aria-live', 'polite');
  grp.innerHTML = Array.from({ length: max }, (_, k) => { const i = k + 1; return `<button type="button" role="radio" class="x-seg" data-i="${i}" aria-checked="false" tabindex="-1" title="${esc(i + ' — ' + lab(i))}" aria-label="${esc(i + ' — ' + lab(i))}"><span aria-hidden="true">${P.fmt.num(i)}</span></button>`; }).join('');
  host.prepend(grp, readout);
  const api = mount(host, grp, { focusEl: () => grp.querySelector('[tabindex="0"]') || grp.firstElementChild });
  const btns = [...grp.children];
  if (!grp.hasAttribute('aria-labelledby') && !grp.hasAttribute('aria-label')) grp.setAttribute('aria-label', T('Rating', 'التقييم'));
  const paint = () => {
    const ratio = value / max; host.dataset.lvl = !value ? '' : host.dataset.tone === 'brand' ? 'brand' : ratio <= 0.4 ? 'low' : ratio <= 0.7 ? 'mid' : 'high';
    btns.forEach((b) => { const i = +b.dataset.i; b.setAttribute('aria-checked', String(i === value)); b.classList.toggle('on', i <= value); b.tabIndex = (value ? i === value : i === 1) ? 0 : -1; });
    readout.textContent = value ? `${P.fmt.num(value)} / ${P.fmt.num(max)} — ${lab(value)}` : T('Not rated', 'غير مقيّم');
  };
  api.set(value || null, value || ''); paint();
  const setV = (v, emit = true) => { value = clamp(v, 1, max); paint(); emit && api.commit(value, value); const b = btns[value - 1]; b && b.focus(); };
  grp.addEventListener('click', (e) => { const b = e.target.closest('.x-seg'); if (b && !api.off()) setV(+b.dataset.i); });
  grp.addEventListener('keydown', (e) => {
    if (api.off()) return;
    const cur = btns.indexOf(document.activeElement) + 1 || value || 1;
    const nx = isRtl() ? 'ArrowLeft' : 'ArrowRight', pv = isRtl() ? 'ArrowRight' : 'ArrowLeft';
    let t = null;
    if (e.key === nx || e.key === 'ArrowDown') t = cur + 1; else if (e.key === pv || e.key === 'ArrowUp') t = cur - 1; else if (e.key === 'Home') t = 1; else if (e.key === 'End') t = max;
    if (t != null) { e.preventDefault(); setV(clamp(t, 1, max)); }
  });
  host._set = (v) => { value = clamp(+v || 0, 0, max); paint(); api.set(value || null, value || ''); };
});

/* ================= x-color ================= */
const PALETTE = [['#111111', 'Ink', 'حبر'], ['#2563EB', 'Blue', 'أزرق'], ['#7C3AED', 'Violet', 'بنفسجي'], ['#0F766E', 'Teal', 'أخضر مزرق'], ['#B45309', 'Amber', 'كهرماني'], ['#DB2777', 'Pink', 'وردي'], ['#4B5563', 'Slate', 'رمادي'], ['#16A34A', 'Green', 'أخضر'], ['#DC2626', 'Red', 'أحمر'], ['#0891B2', 'Cyan', 'سماوي'], ['#7C2D12', 'Brown', 'بني'], ['#CA8A04', 'Gold', 'ذهبي']];
const normHex = (s) => { s = String(s || '').trim().replace(/^#?/, '#'); if (/^#[0-9a-f]{3}$/i.test(s)) s = '#' + s.slice(1).split('').map((c) => c + c).join(''); return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : ''; };
P.enhancer('.x-color', (host) => {
  let value = normHex(host.dataset.value) || '';
  const box = document.createElement('div'); box.className = 'x-colorbox';
  box.innerHTML = `<div class="x-swatches" role="radiogroup" aria-label="${esc(T('Color swatches', 'ألوان جاهزة'))}">${PALETTE.map(([h, en, ar]) => `<button type="button" role="radio" class="x-sw" data-c="${h}" aria-checked="false" tabindex="-1" aria-label="${esc(T(en, ar) + ' ' + h)}" title="${esc(T(en, ar))}" style="--c:${h}"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.6 11.5 12.5 4.8"/></svg></button>`).join('')}</div>
    <div class="x-hexrow"><span class="x-prev" aria-hidden="true"></span><input type="text" class="x-inp x-hex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="${esc(T('Hex color', 'لون Hex'))}" placeholder="#2563EB"></div>`;
  host.prepend(box);
  const sws = [...box.querySelectorAll('.x-sw')], hex = box.querySelector('.x-hex'), prev = box.querySelector('.x-prev');
  const api = mount(host, hex);
  const paint = () => {
    hex.value = value; prev.style.background = value || 'transparent'; prev.classList.toggle('is-empty', !value);
    const idx = sws.findIndex((s) => s.dataset.c === value);
    sws.forEach((s, i) => { s.setAttribute('aria-checked', String(i === idx)); s.tabIndex = (idx >= 0 ? i === idx : i === 0) ? 0 : -1; });
  };
  api.set(value, value); paint();
  const setC = (c) => { value = c; paint(); api.commit(value, value); };
  box.querySelector('.x-swatches').addEventListener('click', (e) => { const b = e.target.closest('.x-sw'); if (b && !api.off()) { setC(b.dataset.c); b.focus(); } });
  box.querySelector('.x-swatches').addEventListener('keydown', (e) => {
    if (api.off()) return; const i = sws.indexOf(document.activeElement); if (i < 0) return;
    const nx = isRtl() ? 'ArrowLeft' : 'ArrowRight', pv = isRtl() ? 'ArrowRight' : 'ArrowLeft';
    let t = null; if (e.key === nx || e.key === 'ArrowDown') t = (i + 1) % sws.length; else if (e.key === pv || e.key === 'ArrowUp') t = (i - 1 + sws.length) % sws.length; else if (e.key === 'Home') t = 0; else if (e.key === 'End') t = sws.length - 1;
    if (t != null) { e.preventDefault(); sws[t].focus(); setC(sws[t].dataset.c); }
  });
  const fromText = () => { const t = hex.value.trim(); if (!t) { if (value) setC(''); return; } const h = normHex(t); if (h) setC(h); else host.invalidate(['Use a hex color like #2563EB', 'استخدم لونًا بصيغة hex مثل #2563EB']); };
  hex.addEventListener('blur', fromText); hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fromText(); } });
  hex.addEventListener('input', () => { const h = normHex(hex.value); if (h) prev.style.background = h; });
  host._set = (v) => { value = normHex(v); paint(); api.set(value, value); };
});

/* ================= x-otp ================= */
P.enhancer('.x-otp', (host) => {
  const len = clamp(+host.dataset.length || 6, 3, 10);
  let digits = Array(len).fill('');
  const init = normDigits(host.dataset.value || '').replace(/\D/g, '').slice(0, len); init.split('').forEach((d, i) => (digits[i] = d));
  const grp = document.createElement('div'); grp.className = 'x-otpbox'; grp.setAttribute('role', 'group'); grp.setAttribute('dir', 'ltr'); grp.setAttribute('aria-label', T('Verification code', 'رمز التحقق'));
  grp.innerHTML = digits.map((_, i) => `<input type="text" class="x-cell" inputmode="numeric" maxlength="1" autocomplete="${i === 0 ? 'one-time-code' : 'off'}" aria-label="${esc(T(`Digit ${i + 1} of ${len}`, `الرقم ${i + 1} من ${len}`))}">`).join('');
  host.prepend(grp);
  const cells = [...grp.children];
  const api = mount(host, grp, { focusEl: () => cells[0] });
  if (grp.hasAttribute('aria-labelledby')) grp.removeAttribute('aria-label');
  const code = () => digits.join('');
  const paint = () => cells.forEach((c, i) => (c.value = digits[i]));
  api.set(code(), code()); paint();
  const emit = () => { api.commit(code(), code()); if (code().length === len) host.dispatchEvent(new CustomEvent('complete', { detail: code(), bubbles: true })); };
  cells.forEach((c, i) => {
    c.addEventListener('input', () => {
      const d = normDigits(c.value).replace(/\D/g, '');
      if (!d) { digits[i] = ''; c.value = ''; emit(); return; }
      if (d.length > 1) { fill(i, d); return; }
      digits[i] = d; c.value = d; emit(); if (i < len - 1) cells[i + 1].focus();
    });
    c.addEventListener('keydown', (e) => {
      if (api.off()) return;
      if (e.key === 'Backspace') { if (!digits[i] && i > 0) { e.preventDefault(); digits[i - 1] = ''; cells[i - 1].value = ''; cells[i - 1].focus(); emit(); } }
      else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); cells[i - 1].focus(); }
      else if (e.key === 'ArrowRight' && i < len - 1) { e.preventDefault(); cells[i + 1].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); cells[0].focus(); } else if (e.key === 'End') { e.preventDefault(); cells[len - 1].focus(); }
    });
    c.addEventListener('focus', () => c.select());
    c.addEventListener('paste', (e) => { e.preventDefault(); fill(i, (e.clipboardData || window.clipboardData).getData('text')); });
  });
  const fill = (from, text) => { const d = normDigits(text).replace(/\D/g, '').split(''); d.forEach((x, k) => { if (from + k < len) digits[from + k] = x; }); paint(); emit(); cells[Math.min(len - 1, from + d.length)].focus(); };
  host._set = (v) => { digits = Array(len).fill(''); normDigits(v || '').replace(/\D/g, '').slice(0, len).split('').forEach((d, i) => (digits[i] = d)); paint(); api.set(code(), code()); };
  host.shake = () => { host.classList.remove('x-shake'); void host.offsetWidth; host.classList.add('x-shake'); };
});

/* ================= x-avatar-picker (multi user pick) ================= */
P.enhancer('.x-avatar-picker', (host) => {
  const src = SOURCES[host.dataset.source] || SOURCES.users;
  const max = +host.dataset.max || 99;
  let value = (J(host.dataset.value, []) || []).map(String);
  const row = document.createElement('div'); row.className = 'x-apick';
  const add = document.createElement('button'); add.type = 'button'; add.className = 'x-apick-add'; add.setAttribute('aria-haspopup', 'listbox'); add.setAttribute('aria-expanded', 'false');
  host.prepend(row);
  const api = mount(host, add);
  const live = document.createElement('span'); live.className = 'sr-only'; live.setAttribute('role', 'status'); host.append(live);
  const find = (id) => src().find((x) => x.v === id);
  const paint = () => {
    row.innerHTML = value.map((id) => { const u = find(id); return u ? `<span class="x-pchip" data-id="${esc(id)}">${P.ui.avatar(id, 'sm')}<span>${esc(u.label)}</span><button type="button" tabindex="-1" aria-label="${esc(T('Remove ' + u.label, 'إزالة ' + u.label))}">${P.icon('x', 12)}</button></span>` : ''; }).join('');
    add.innerHTML = `${P.icon('plus', 14)}<span>${esc(value.length ? T('Add', 'إضافة') : T('Assign people', 'تعيين أشخاص'))}</span>`;
    row.append(add);
    add.disabled = api.off() || value.length >= max;
  };
  api.set(value, value.join(',')); paint();
  const upd = (say) => { api.commit(value.slice(), value.join(',')); paint(); live.textContent = say || ''; };
  row.addEventListener('click', (e) => { const b = e.target.closest('.x-pchip button'); if (!b || api.off()) return; const id = b.closest('.x-pchip').dataset.id; const u = find(id); value = value.filter((x) => x !== id); upd(T(`Removed ${u ? u.label : ''}`, `تمت إزالة ${u ? u.label : ''}`)); add.focus(); });
  let panel = null, list = null;
  const close = (focus) => { if (panel) { const p = panel; panel = null; p.close(); } add.setAttribute('aria-expanded', 'false'); if (focus) add.focus(); };
  const open = () => {
    if (api.off() || panel) return;
    const wrap = document.createElement('div'); wrap.className = 'x-pick-panel';
    const s = document.createElement('input'); s.type = 'text'; s.className = 'input x-pick-search'; s.setAttribute('role', 'combobox'); s.setAttribute('aria-expanded', 'true'); s.setAttribute('aria-autocomplete', 'list'); s.setAttribute('aria-label', T('Search people', 'ابحث عن أشخاص')); s.placeholder = T('Search people…', 'ابحث عن أشخاص…'); s.autocomplete = 'off';
    list = listbox({ multi: true, onPick: (it) => { value = value.includes(it.v) ? value.filter((x) => x !== it.v) : value.length < max ? [...value, it.v] : value; list.setSelected(new Set(value)); upd(T(`${value.length} selected`, `${value.length} محدد`)); panel && panel.place(); }, onActive: (aid) => (aid ? s.setAttribute('aria-activedescendant', aid) : s.removeAttribute('aria-activedescendant')) });
    const fill = () => { const q = s.value.trim().toLowerCase(); const d = src().filter((x) => !q || (x.hay || x.label).toLowerCase().includes(q)); list.set(d, new Set(value)); list.setActive(d.length ? 0 : -1); };
    s.setAttribute('aria-controls', list.el.id);
    s.addEventListener('input', () => { fill(); panel && panel.place(); });
    s.addEventListener('keydown', (e) => { if (e.key === 'Enter' || (e.key === ' ' && false)) { e.preventDefault(); list.pick(); return; } list.key(e, { space: false, enter: false }); });
    wrap.append(s, list.el);
    const foot = document.createElement('div'); foot.className = 'x-panel-foot'; foot.innerHTML = `<span class="muted">${esc(T('Enter toggles · Esc closes', 'Enter للتبديل · Esc للإغلاق'))}</span><button type="button" class="btn btn-sm btn-dark">${esc(T('Done', 'تم'))}</button>`;
    foot.querySelector('button').addEventListener('click', () => close(true)); wrap.append(foot);
    fill();
    panel = openPanel(host, wrap, { role: 'dialog', label: T('Choose people', 'اختيار الأشخاص'), onClose: () => { panel = null; add.setAttribute('aria-expanded', 'false'); } });
    trapOut(panel, add); add.setAttribute('aria-expanded', 'true'); panel.place(); s.focus();
  };
  add.addEventListener('click', () => (panel ? close() : open()));
  host._set = (v) => { value = Array.isArray(v) ? v.map(String) : []; paint(); api.set(value, value.join(',')); };
});

/* ================= PLAN.chart — inline SVG helpers (return SVG strings) ================= */
P.chart = (() => {
  const SERIES = ['var(--brand)', 'var(--ink)', 'var(--teal)', 'var(--amber)', 'var(--violet)', 'var(--faint)'];
  const rt = () => P.state.lang === 'ar';
  const nice = (v) => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
  const fnum = (n) => P.fmt.num(n, { maximumFractionDigits: 1, notation: Math.abs(n) >= 10000 ? 'compact' : 'standard' });
  const open = (w, h, aria, cls = '') => `<svg class="ds-chart ${cls}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(aria)}" style="width:100%;height:auto;display:block"><title>${esc(aria)}</title>`;
  const txt = (x, y, s, anchor = 'middle', extra = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" style="fill:var(--muted);font:500 11px var(--font)" ${extra}>${esc(s)}</text>`;
  const grid = (W, H, padL, padR, padT, padB, minV, maxV, ticks, fx, Y) => {
    let g = '';
    for (let k = 0; k <= ticks; k++) {
      const v = minV + ((maxV - minV) * k) / ticks, y = Y(v);
      g += `<line x1="${fx(padL).toFixed(1)}" x2="${fx(W - padR).toFixed(1)}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" style="stroke:var(--line);stroke-width:1${k === 0 ? '' : ';stroke-dasharray:3 4'}"/>` + txt(fx(padL - 8), y + 3.5, fnum(v), rt() ? 'start' : 'end');
    }
    return g;
  };
  /* line(points, {w,h,labels,compare,area,color,ticks,min,max,dots,aria}) */
  function line(points, o = {}) {
    const W = o.w || 520, H = o.h || 200, padL = 44, padR = 12, padT = 14, padB = o.labels ? 26 : 12, n = points.length, ticks = o.ticks || 4;
    const all = points.concat(o.compare || []); const maxV = o.max != null ? o.max : nice(Math.max(...all)), minV = o.min != null ? o.min : 0;
    const fx = (x) => (rt() ? W - x : x);
    const X = (i) => fx(padL + (n > 1 ? (i * (W - padL - padR)) / (n - 1) : (W - padL - padR) / 2));
    const Y = (v) => padT + (1 - (v - minV) / (maxV - minV || 1)) * (H - padT - padB);
    const path = (arr) => arr.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');
    const gid = uid('g'), color = o.color || 'var(--brand)';
    let s = open(W, H, o.aria || T(`Line chart, ${n} points, from ${points[0]} to ${points[n - 1]}`, `مخطط خطي، ${n} نقاط، من ${points[0]} إلى ${points[n - 1]}`));
    s += `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${color};stop-opacity:.22"/><stop offset="1" style="stop-color:${color};stop-opacity:0"/></linearGradient></defs>`;
    s += grid(W, H, padL, padR, padT, padB, minV, maxV, ticks, fx, Y);
    if (o.compare) s += `<path d="${path(o.compare)}" fill="none" style="stroke:var(--ink);stroke-width:1.5;stroke-dasharray:5 4;opacity:.55;stroke-linejoin:round;stroke-linecap:round"/>`;
    if (o.area !== false) s += `<path d="${path(points)} L${X(n - 1).toFixed(1)} ${Y(minV).toFixed(1)} L${X(0).toFixed(1)} ${Y(minV).toFixed(1)}Z" fill="url(#${gid})"/>`;
    s += `<path d="${path(points)}" fill="none" style="stroke:${color};stroke-width:2.25;stroke-linejoin:round;stroke-linecap:round"/>`;
    points.forEach((v, i) => { if (o.dots || i === n - 1) s += `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${i === n - 1 ? 4.5 : 3}" style="fill:var(--surface);stroke:${color};stroke-width:2"/>`; });
    if (o.labels) { const step = Math.ceil(n / (o.maxLabels || 8)); o.labels.forEach((l, i) => { if (i % step === 0) s += txt(X(i), H - 6, l); }); }
    return s + '</svg>';
  }
  /* bars(values | stackedValues[][], {w,h,labels,colors,color,highlight,showValues,aria}) */
  function bars(values, o = {}) {
    const stacked = Array.isArray(values[0]);
    const W = o.w || 520, H = o.h || 200, padL = 44, padR = 12, padT = 16, padB = o.labels ? 26 : 12, n = values.length, ticks = o.ticks || 4;
    const totals = stacked ? values.map((s) => s.reduce((a, b) => a + b, 0)) : values;
    const maxV = o.max != null ? o.max : nice(Math.max(...totals)), minV = 0;
    const fx = (x) => (rt() ? W - x : x);
    const Y = (v) => padT + (1 - v / (maxV || 1)) * (H - padT - padB);
    const band = (W - padL - padR) / n, bw = Math.min(o.barWidth || 38, band * 0.6);
    const colors = o.colors || SERIES;
    let s = open(W, H, o.aria || T(`${stacked ? 'Stacked bar' : 'Bar'} chart with ${n} categories`, `مخطط أعمدة${stacked ? ' مكدّسة' : ''} بـ ${n} فئات`));
    s += grid(W, H, padL, padR, padT, padB, minV, maxV, ticks, fx, Y);
    values.forEach((v, i) => {
      const cx = fx(padL + band * (i + 0.5));
      if (stacked) {
        let acc = 0; const last = v.map((x, k) => (x > 0 ? k : -1)).reduce((a, b) => Math.max(a, b), -1);
        v.forEach((x, k) => { if (x <= 0) return; const y0 = Y(acc), y1 = Y(acc + x); s += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw}" height="${Math.max(0, y0 - y1 - (k === last ? 0 : 1.5)).toFixed(1)}" rx="${k === last ? 5 : 1.5}" style="fill:${colors[k % colors.length]}"/>`; acc += x; });
      } else {
        const y = Y(v), hi = o.highlight != null ? i === o.highlight : true;
        s += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw}" height="${Math.max(0, Y(0) - y).toFixed(1)}" rx="5" style="fill:${hi ? o.color || 'var(--brand)' : 'var(--ink)'};${hi ? '' : 'opacity:.18'}"/>`;
        if (o.showValues) s += txt(cx, y - 5, fnum(v));
      }
      if (o.labels) s += txt(cx, H - 6, o.labels[i]);
    });
    return s + '</svg>';
  }
  /* donut(parts[{label,value,color}] | numbers[], {size,thick,center:{value,label},aria}) */
  function donut(parts, o = {}) {
    parts = parts.map((p, i) => (typeof p === 'number' ? { value: p, label: String(i + 1) } : p)).map((p, i) => ({ ...p, color: p.color || SERIES[i % SERIES.length] }));
    const size = o.size || 160, thick = o.thick || 20, r = (size - thick) / 2, C = 2 * Math.PI * r, cx = size / 2, total = parts.reduce((a, p) => a + p.value, 0) || 1;
    let s = open(size, size, o.aria || T('Donut chart: ' + parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(', '), 'مخطط دائري: ' + parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}٪`).join('، ')), 'ds-donut');
    s += `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" style="stroke:var(--surface-3);stroke-width:${thick}"/>`;
    let acc = 0;
    parts.forEach((p) => { const len = (p.value / total) * C, gap = parts.length > 1 ? 2.5 : 0; if (len > 0) s += `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" transform="rotate(-90 ${cx} ${cx})" style="stroke:${p.color};stroke-width:${thick}" stroke-dasharray="${Math.max(0, len - gap).toFixed(2)} ${(C - len + gap).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}"/>`; acc += len; });
    if (o.center) s += `<text x="${cx}" y="${cx + 2}" text-anchor="middle" style="fill:var(--ink);font:600 ${size / 6.2}px var(--font)">${esc(o.center.value)}</text>` + txt(cx, cx + size / 7 + 4, o.center.label);
    return s + '</svg>';
  }
  /* spark(values, {w,h,color,label}) */
  function spark(values, o = {}) {
    const W = o.w || 96, H = o.h || 28, n = values.length, mn = Math.min(...values), mx = Math.max(...values), pad = 3;
    const fx = (x) => (rt() ? W - x : x);
    const X = (i) => fx(pad + (n > 1 ? (i * (W - 2 * pad)) / (n - 1) : 0)), Y = (v) => pad + (1 - (v - mn) / (mx - mn || 1)) * (H - 2 * pad);
    const color = o.color || 'var(--brand)';
    const lbl = o.label ? `role="img" aria-label="${esc(o.label)}"` : 'aria-hidden="true"';
    return `<svg class="ds-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" ${lbl}><path d="${values.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ')}" fill="none" style="stroke:${color};stroke-width:1.75;stroke-linejoin:round;stroke-linecap:round"/><circle cx="${X(n - 1).toFixed(1)}" cy="${Y(values[n - 1]).toFixed(1)}" r="2.6" style="fill:${color}"/></svg>`;
  }
  const legend = (items) => `<ul class="ds-legend">${items.map((p, i) => `<li><span class="ds-lg-dot" style="background:${p.color || SERIES[i % SERIES.length]}"></span><span>${esc(p.label)}</span>${p.value != null ? `<b class="num">${esc(typeof p.value === 'number' ? P.fmt.num(p.value) : p.value)}</b>` : ''}</li>`).join('')}</ul>`;
  return { line, bars, donut, spark, legend, series: SERIES };
})();

/* ================= design tokens: read the real CSS custom properties for both themes ================= */
function readTokens() {
  const light = {}, dark = {};
  try {
    [...document.styleSheets].forEach((sh) => {
      let rules; try { rules = sh.cssRules; } catch (e) { return; }
      [...rules].forEach((r) => {
        if (!r.style || !r.selectorText) return;
        const sel = r.selectorText.replace(/\s/g, '');
        const target = sel === ':root' ? light : sel === '[data-theme="dark"]' ? dark : null;
        if (!target) return;
        for (let i = 0; i < r.style.length; i++) { const n = r.style[i]; if (n.startsWith('--')) target[n] = r.style.getPropertyValue(n).trim(); }
      });
    });
  } catch (e) { /* ignore */ }
  if (!Object.keys(light).length) { const cs = getComputedStyle(document.documentElement); ['--bg', '--shell', '--surface', '--surface-2', '--surface-3', '--surface-inv', '--line', '--line-2', '--ink', '--ink-2', '--muted', '--faint', '--on-inv', '--brand', '--brand-600', '--brand-50', '--brand-100', '--green', '--green-bg', '--amber', '--amber-bg', '--red', '--red-bg', '--violet', '--violet-bg', '--blue', '--blue-bg', '--gray', '--gray-bg', '--teal', '--teal-bg'].forEach((n) => { light[n] = cs.getPropertyValue(n).trim(); }); }
  return { light, dark: { ...light, ...dark } };
}
const hexRgb = (h) => { h = String(h || '').trim(); const m = /^#([0-9a-f]{6})$/i.exec(h.length === 4 ? '#' + h.slice(1).split('').map((c) => c + c).join('') : h); return m ? [0, 2, 4].map((i) => parseInt(m[1].substr(i, 2), 16)) : null; };
const lum = (rgb) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]); };
const contrast = (a, b) => { const A = hexRgb(a), B = hexRgb(b); if (!A || !B) return null; const l1 = lum(A), l2 = lum(B); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

/* =====================================================================
   /components — Design-system gallery
   ===================================================================== */
const S = (en, ar) => esc(T(en, ar));
const dsSub = (en, ar, extra = '') => `<h3 class="ds-sub">${S(en, ar)}${extra}</h3>`;
const A = (o) => Object.entries(o).map(([k, v]) => (v === false || v == null ? '' : ` ${k}="${esc(typeof v === 'object' ? JSON.stringify(v) : v)}"`)).join('');
const varStyle = (map) => Object.entries(map).filter(([k]) => !/^--(bg-grad|font|mono)$/.test(k)).map(([k, v]) => `${k}:${v}`).join(';');

/* ---------- 1. Brand & principles ---------- */
function bBrand() {
  const pr = [
    ['sparkles', 'Calm surfaces', 'أسطح هادئة', 'Warm stone background, soft frosted cards, large radii and generous whitespace. Nothing shouts.', 'خلفية حجرية دافئة وبطاقات ناعمة وزوايا كبيرة ومساحات واسعة. لا شيء يصرخ.'],
    ['target', 'Ink for action, brand for meaning', 'الحبر للفعل والأزرق للمعنى', 'Primary actions are ink-black. Brand blue is reserved for links, focus, selection and the primary chart series.', 'الإجراءات الأساسية بالأسود. الأزرق للروابط والتركيز والتحديد وسلسلة المخطط الأساسية فقط.'],
    ['shield', 'Every state is designed', 'كل حالة مصمّمة', 'Loading, empty, error with retry, no access, offline, disabled and invalid are first-class, not afterthoughts.', 'التحميل والفراغ والخطأ مع إعادة المحاولة وعدم الصلاحية وانقطاع الاتصال والتعطيل وعدم الصحة حالات أساسية.'],
    ['globe', 'Equal in both directions', 'متساوية في الاتجاهين', 'English LTR and Arabic RTL, light and dark. Logical CSS properties only; no left/right.', 'الإنجليزية LTR والعربية RTL، فاتح وداكن. خصائص CSS منطقية فقط دون left/right.'],
    ['keyboard', 'Keyboard first', 'لوحة المفاتيح أولًا', 'Every control is operable without a mouse, with visible focus and correct ARIA. Drag always has a menu alternative.', 'كل عنصر يعمل بلا فأرة مع تركيز ظاهر وARIA صحيح. السحب له بديل قائمة دائمًا.'],
    ['alert', 'Never hide a failure', 'لا نُخفي الفشل', 'Status is text plus icon plus color, never color alone. Failures state what happened and what to do next.', 'الحالة نص وأيقونة ولون وليس اللون وحده. الفشل يوضح ما حدث وما التالي.'],
  ];
  return `<div class="grid g-main">
    <div class="card"><div class="row" style="gap:14px"><span class="ds-logo">${P.icon('layers', 26)}</span><div><div class="h2" style="font-size:var(--fs-xl)">PLAN</div><div class="muted">${S('Multi-tenant work management', 'منصة إدارة عمل متعددة المؤسسات')}</div></div></div>
      <p style="margin:14px 0 0;color:var(--ink-2)">${S('Projects, tasks, approvals, a social media studio, time tracking and reports in one calm workspace. The interface should feel like a well-organised desk: quiet until something needs attention.', 'المشاريع والمهام والموافقات واستوديو التواصل وتتبع الوقت والتقارير في مساحة عمل هادئة. الواجهة كمكتب مرتب: ساكنة حتى يحتاج شيء إلى انتباهك.')}</p></div>
    <div class="card inset"><div class="eyebrow">${S('Brand color in practice', 'اللون الأزرق عمليًا')}</div>
      <div class="col" style="gap:12px;margin-top:10px">
        <div class="row wrap"><button class="btn btn-dark">${S('Primary action', 'إجراء أساسي')}</button><span class="muted">${S('ink-black, one per view', 'أسود، واحد في كل شاشة')}</span></div>
        <div class="row wrap"><a href="#/components" class="ds-link" data-ds-noop>${S('Inline link', 'رابط داخل النص')}</a><span class="chip" aria-pressed="true">${S('Active filter', 'مرشح نشط')}</span><span class="ds-focus-sample">${S('Focus ring', 'حلقة التركيز')}</span></div>
        <div class="row wrap"><button class="btn btn-primary btn-sm">${S('Brand button', 'زر العلامة')}</button><span class="muted">${S('rare: onboarding, marketing', 'نادرًا: الانطلاق والتسويق')}</span></div>
      </div></div></div>
    <div class="grid g3 mt">${pr.map(([ic, en, ar, de, da]) => `<div class="card inset ds-principle"><span class="ds-pico">${P.icon(ic, 18)}</span><h3 class="h3">${S(en, ar)}</h3><p class="muted" style="margin:6px 0 0">${S(de, da)}</p></div>`).join('')}</div>`;
}

/* ---------- 2. Color tokens ---------- */
function bColor() {
  const tk = readTokens();
  const groups = [
    ['Surfaces', 'الأسطح', ['--bg', '--shell', '--surface', '--surface-2', '--surface-3', '--surface-inv']],
    ['Lines', 'الخطوط', ['--line', '--line-2']],
    ['Text', 'النص', ['--ink', '--ink-2', '--muted', '--faint', '--on-inv']],
    ['Brand', 'العلامة', ['--brand', '--brand-600', '--brand-100', '--brand-50']],
    ['Status foreground', 'ألوان الحالة (النص)', ['--green', '--amber', '--red', '--violet', '--blue', '--teal', '--gray']],
    ['Status background', 'ألوان الحالة (الخلفية)', ['--green-bg', '--amber-bg', '--red-bg', '--violet-bg', '--blue-bg', '--teal-bg', '--gray-bg']],
  ];
  const sw = (n) => `<button type="button" class="ds-sw" data-copy="var(${n})" title="${esc(T('Copy var()', 'نسخ var()'))}"><span class="ds-sw-chips"><span style="background:${esc(tk.light[n])}"></span><span style="background:${esc(tk.dark[n])}"></span></span><span class="ds-sw-n mono">${n}</span><span class="ds-sw-v mono">${esc(tk.light[n])} <i>/</i> ${esc(tk.dark[n])}</span></button>`;
  const pairs = [['--ink', '--surface'], ['--ink-2', '--surface'], ['--muted', '--surface'], ['--on-inv', '--surface-inv'], ['--brand', '--surface'], ['--green', '--green-bg'], ['--amber', '--amber-bg'], ['--red', '--red-bg'], ['--blue', '--blue-bg'], ['--violet', '--violet-bg'], ['--teal', '--teal-bg']];
  const cr = (m, f, b) => { const c = contrast(m[f], m[b]); return c == null ? '–' : `<b class="num">${c.toFixed(1)}</b> <span class="badge ${c >= 4.5 ? 'b-green' : c >= 3 ? 'b-amber' : 'b-red'}">${c >= 4.5 ? 'AA' : c >= 3 ? 'AA Large' : T('Fail', 'لا يجتاز')}</span>`; };
  const pane = (name, map, label) => `<div class="ds-pane" style="${esc(varStyle(map))};color-scheme:${name}" data-pane="${name}"><div class="row between"><span class="eyebrow">${esc(label)}</span>${P.ui.badge(T('Live', 'مباشر'), 'blue', true)}</div>
      <div class="ds-pane-card"><div class="row between"><b>${S('Checkout page UI', 'واجهة صفحة الدفع')}</b>${P.ui.status('Pending Approval')}</div><div class="progress brand" style="margin:10px 0"><span style="width:68%"></span></div><div class="row wrap"><button class="btn btn-dark btn-sm">${S('Approve', 'موافقة')}</button><button class="btn btn-sm">${S('Request changes', 'طلب تعديلات')}</button>${P.ui.badge(T('On track', 'على المسار'), 'green')}${P.ui.badge(T('At risk', 'في خطر'), 'red')}</div>
      <input class="input" style="margin-top:10px" value="${esc(T('Search tasks…', 'ابحث في المهام…'))}" aria-label="${esc(T('Sample input', 'حقل تجريبي'))}"></div></div>`;
  return `${groups.map(([en, ar, names]) => `${dsSub(en, ar)}<div class="ds-sw-grid">${names.map(sw).join('')}</div>`).join('')}
    <p class="hint" style="margin-top:10px">${S('Each swatch shows light on the left and dark on the right. Click to copy the var(). Values are read live from the stylesheet.', 'كل عينة تعرض الفاتح يسارًا والداكن يمينًا. اضغط لنسخ var(). القيم تُقرأ مباشرة من ملف الأنماط.')}</p>
    ${dsSub('Live in both themes', 'مباشر في المظهرين')}<div class="grid g2">${pane('light', tk.light, T('Light', 'فاتح'))}${pane('dark', tk.dark, T('Dark', 'داكن'))}</div>
    ${dsSub('Contrast pairs (WCAG)', 'أزواج التباين (WCAG)')}
    <div class="table-wrap card flat" style="padding:0"><table class="table ds-contrast"><thead><tr><th scope="col">${S('Foreground on background', 'النص على الخلفية')}</th><th scope="col">${S('Light', 'فاتح')}</th><th scope="col">${S('Dark', 'داكن')}</th></tr></thead><tbody>${pairs.map(([f, b]) => `<tr><td class="mono">${f} / ${b}</td><td>${cr(tk.light, f, b)}</td><td>${cr(tk.dark, f, b)}</td></tr>`).join('')}</tbody></table></div>`;
}

/* ---------- 3. Typography ---------- */
function bType() {
  const rows = [['--fs-3xl', 36, 500, 'Display', 'عرض'], ['--fs-2xl', 28, 600, 'Page title (h1)', 'عنوان الصفحة (h1)'], ['--fs-xl', 22, 600, 'Section title', 'عنوان القسم'], ['--fs-lg', 18, 600, 'Card title (h2)', 'عنوان البطاقة (h2)'], ['--fs-md', 15, 600, 'Subtitle (h3)', 'عنوان فرعي (h3)'], ['--fs', 14, 400, 'Body', 'النص الأساسي'], ['--fs-sm', 12.5, 500, 'Label / small', 'تسمية / صغير'], ['--fs-xs', 11, 600, 'Caption / eyebrow', 'تعليق / عنوان علوي']];
  return `<div class="card"><div class="list">${rows.map(([tok, px, w, en, ar]) => `<div class="list-item ds-type-row"><div class="ds-type-meta"><span class="mono">${tok}</span><span class="muted">${px}px · ${w}</span></div><div class="ds-type-sample" style="font-size:var(${tok});font-weight:${w};letter-spacing:${px > 20 ? '-.025em' : 'normal'}">${S(en, ar)} — ${S('The quick brown fox', 'نص عربي للتجربة')}</div></div>`).join('')}</div></div>
    <div class="grid g3 mt">
      <div class="card inset"><div class="eyebrow">Inter</div><div style="font-size:var(--fs-xl);margin:6px 0">Aa Bb 0123</div><p class="muted" style="margin:0">${S('Latin UI text. Weights 400, 500, 600, 700.', 'نصوص الواجهة اللاتينية. الأوزان 400 و500 و600 و700.')}</p></div>
      <div class="card inset"><div class="eyebrow">IBM Plex Sans Arabic</div><div style="font-size:var(--fs-xl);margin:6px 0">أب ت ٠١٢٣</div><p class="muted" style="margin:0">${S('Arabic UI text. Same weights; line-height 1.45 stays comfortable.', 'نصوص الواجهة العربية بنفس الأوزان وارتفاع سطر مريح 1.45.')}</p></div>
      <div class="card inset"><div class="eyebrow">JetBrains Mono</div><div class="mono" style="font-size:var(--fs-xl);margin:6px 0">WEB-103 · c-8f21</div><p class="muted" style="margin:0">${S('Keys, ids, hex values and code. Always LTR.', 'المفاتيح والمعرّفات وقيم hex والأكواد. دائمًا LTR.')}</p></div>
    </div>
    ${dsSub('Numbers and weights', 'الأرقام والأوزان')}
    <div class="card"><div class="row wrap" style="gap:28px"><div><div class="muted" style="font-size:var(--fs-sm)">${S('Tabular numerals', 'أرقام متجانسة العرض')}</div><div class="num" style="font-size:var(--fs-2xl);font-weight:500">${esc(P.fmt.num(1234.5))}<br>${esc(P.fmt.num(98765.43))}</div></div>
      <div><div class="muted" style="font-size:var(--fs-sm)">${S('Money / percent / duration', 'مبلغ / نسبة / مدة')}</div><div class="num" style="font-size:var(--fs-lg)">${esc(P.fmt.money(1200.5, 'EGP'))} · ${esc(P.fmt.pct(0.68))} · ${esc(P.fmt.mins(90))}</div></div>
      <div class="row" style="gap:16px">${[400, 500, 600, 700].map((w) => `<div style="font-weight:${w};font-size:var(--fs-lg)">Aa<div class="muted" style="font-size:var(--fs-xs);font-weight:400">${w}</div></div>`).join('')}</div></div></div>`;
}

/* ---------- 4. Spacing, radii, shadows ---------- */
function bSpace() {
  const sp = [4, 8, 12, 16, 20, 24, 32, 40, 48];
  const rad = [['--r-xs', 6], ['--r-sm', 8], ['--r', 12], ['--r-lg', 16], ['--r-xl', 22], ['--r-2xl', 28], ['--r-pill', 999]];
  const sh = [['--sh-1', T('Resting (inputs, task cards)', 'ساكن (الحقول وبطاقات المهام)')], ['--sh-2', T('Raised (cards, selected tab)', 'مرتفع (البطاقات والتبويب المحدد)')], ['--sh-3', T('Floating (modal, popover, toast)', 'عائم (النوافذ والقوائم والتنبيهات)')], ['--focus', T('Focus ring (3px brand @ 35%)', 'حلقة التركيز (3px بالأزرق 35٪)')]];
  return `<div class="grid g3">
    <div class="card"><div class="h3">${S('Spacing scale (px)', 'سلّم المسافات (px)')}</div><div class="col" style="gap:8px;margin-top:12px">${sp.map((n) => `<div class="row"><span class="mono ds-sp-n">${n}</span><span class="ds-sp-bar" style="width:${n * 3}px"></span></div>`).join('')}</div><p class="hint" style="margin-top:10px">${S('Gap 16 between cards, 18 card padding, 12 inside lists, 8 between inline controls.', 'مسافة 16 بين البطاقات، و18 حشوة البطاقة، و12 داخل القوائم، و8 بين العناصر المتجاورة.')}</p></div>
    <div class="card"><div class="h3">${S('Radii', 'الزوايا')}</div><div class="ds-rad-grid">${rad.map(([t, px]) => `<div class="ds-rad"><span style="border-radius:var(${t})"></span><span class="mono">${t}</span><span class="muted">${px === 999 ? 'pill' : px + 'px'}</span></div>`).join('')}</div></div>
    <div class="card"><div class="h3">${S('Shadows and focus', 'الظلال والتركيز')}</div><div class="col" style="gap:14px;margin-top:12px">${sh.map(([t, d]) => `<div class="ds-shadow" style="box-shadow:var(${t})"><span class="mono">${t}</span><span class="muted">${esc(d)}</span></div>`).join('')}</div></div></div>
    ${dsSub('Layout constants', 'ثوابت التخطيط')}
    <div class="row wrap" style="gap:10px">${[['--sidebar-w', '72px'], ['--topbar-h', '68px'], ['page padding', '26 / 28px'], ['control height', '40px (30 sm · 46 lg)'], ['min touch target', '24px (WCAG 2.2) · 38px+ buttons'], ['breakpoints', '1100 · 760 · 375']].map(([k, v]) => `<span class="badge" style="height:28px;padding:0 12px"><span class="mono">${k}</span>&nbsp;${esc(v)}</span>`).join('')}</div>`;
}

/* ---------- 5. Icons ---------- */
function bIcons() {
  const names = Object.keys(P.icons).sort();
  return `<div class="row between wrap" style="margin-bottom:12px"><div class="muted">${S(`${names.length} icons · 24px grid, 1.8 stroke, rounded caps. Click to copy the name.`, `${names.length} أيقونة · شبكة 24px وسماكة 1.8 وأطراف مستديرة. اضغط لنسخ الاسم.`)}</div><label class="search ds-icon-search" style="max-width:260px;padding:6px 12px">${P.icon('search', 15)}<input type="search" id="ds-icon-q" placeholder="${esc(T('Filter icons…', 'تصفية الأيقونات…'))}" aria-label="${esc(T('Filter icons', 'تصفية الأيقونات'))}"></label></div>
    <div class="ds-icons" id="ds-icons">${names.map((n) => `<button type="button" class="ds-icon" data-copy="${n}" data-n="${n}" title="${esc(T('Copy name', 'نسخ الاسم'))}">${P.icon(n, 22)}<span>${n}</span></button>`).join('')}</div>
    <div class="grid g3 mt"><div class="card inset"><div class="row" style="gap:14px">${P.icon('arrowRight', 22, 'class="flip"')}${P.icon('chevRight', 22, 'class="flip"')}${P.icon('send', 22, 'class="flip"')}<span class="muted">class="flip"</span></div><p class="hint" style="margin:8px 0 0">${S('Directional icons (arrows, chevrons, send) get class flip so they mirror in RTL.', 'الأيقونات الاتجاهية (الأسهم والأقواس وإرسال) تأخذ الصنف flip لتنعكس في RTL.')}</p></div>
      <div class="card inset"><div class="row" style="gap:14px">${P.icon('check', 22)}${P.icon('clock', 22)}${P.icon('play', 22)}${P.icon('plus', 22)}</div><p class="hint" style="margin:8px 0 0">${S('Symmetric or universal icons (check, clock, plus) never flip.', 'الأيقونات المتماثلة أو العالمية (صح وساعة وزائد) لا تنعكس.')}</p></div>
      <div class="card inset"><div class="row" style="gap:14px">${[14, 16, 18, 22, 28].map((s) => P.icon('star', s)).join('')}</div><p class="hint" style="margin:8px 0 0">${S('Sizes: 14 in badges, 16 in buttons, 18 default, 20 sidebar, 24+ in empty states.', 'الأحجام: 14 في الشارات و16 في الأزرار و18 افتراضي و20 للشريط الجانبي و24+ للحالات الفارغة.')}</p></div></div>`;
}

/* ---------- 6. Buttons ---------- */
function bButtons() {
  const row = (label, inner) => `<div class="ds-row"><div class="ds-row-l">${label}</div><div class="row wrap">${inner}</div></div>`;
  return `<div class="card">${row(S('Variants', 'الأنواع'), `<button class="btn btn-dark">${S('Primary (ink)', 'أساسي (حبر)')}</button><button class="btn btn-primary">${S('Brand', 'العلامة')}</button><button class="btn">${S('Secondary', 'ثانوي')}</button><button class="btn btn-ghost">${S('Ghost', 'شفاف')}</button><button class="btn btn-danger">${S('Destructive', 'حذف')}</button>`)}
    ${row(S('Sizes', 'الأحجام'), `<button class="btn btn-dark btn-sm">${S('Small 30', 'صغير 30')}</button><button class="btn btn-dark">${S('Medium 38', 'متوسط 38')}</button><button class="btn btn-dark btn-lg">${S('Large 46', 'كبير 46')}</button>`)}
    ${row(S('With icon', 'مع أيقونة'), `<button class="btn btn-dark">${P.icon('plus', 16)}${S('New project', 'مشروع جديد')}</button><button class="btn">${P.icon('download', 16)}${S('Export', 'تصدير')}</button><button class="btn">${S('Next', 'التالي')}${P.icon('arrowRight', 16, 'class="flip"')}</button><button class="btn btn-ghost">${P.icon('filter', 16)}${S('Filter', 'تصفية')}</button>`)}
    ${row(S('Icon only', 'أيقونة فقط'), `${P.ui.iconBtn('more', T('More actions', 'المزيد'))}<button class="btn btn-icon" aria-label="${esc(T('Add', 'إضافة'))}">${P.icon('plus')}</button><button class="btn btn-dark btn-icon" aria-label="${esc(T('Send', 'إرسال'))}">${P.icon('send', 16, 'class="flip"')}</button><button class="btn btn-sm btn-icon" aria-label="${esc(T('Edit', 'تعديل'))}">${P.icon('edit', 14)}</button>`)}
    ${row(S('Loading', 'جارٍ التحميل'), `<button class="btn btn-dark" aria-busy="true" data-ds-loading><span class="spin" aria-hidden="true"></span>${S('Saving…', 'جارٍ الحفظ…')}</button><button class="btn" aria-busy="true"><span class="spin" aria-hidden="true"></span>${S('Loading', 'تحميل')}</button><button class="btn btn-dark" data-ds-demo-load>${S('Click to simulate save', 'اضغط لمحاكاة الحفظ')}</button>`)}
    ${row(S('Disabled', 'معطّل'), `<button class="btn btn-dark" disabled>${S('Primary', 'أساسي')}</button><button class="btn" disabled>${S('Secondary', 'ثانوي')}</button><button class="btn btn-danger" aria-disabled="true">${S('Destructive', 'حذف')}</button>`)}
    ${row(S('Group & toggle', 'مجموعة وتبديل'), `<div class="seg" role="group" aria-label="${esc(T('View', 'العرض'))}" data-seg="ds-btn-view"><button data-value="board" aria-pressed="true">${S('Board', 'لوحة')}</button><button data-value="list" aria-pressed="false">${S('List', 'قائمة')}</button><button data-value="gantt" aria-pressed="false">${S('Gantt', 'جانت')}</button></div><button class="btn" aria-pressed="false" data-ds-toggle>${P.icon('star', 16)}${S('Watch', 'متابعة')}</button>`)}</div>`;
}

/* ---------- 7. Segmented, chips, tags, badges ---------- */
function bChips() {
  const stat = Object.keys(P.data.statusMeta);
  return `<div class="grid g2"><div class="card"><div class="h3">${S('Segmented control', 'التحكم المقسّم')}</div><div style="margin-top:12px">${P.ui.seg([['week', T('Week', 'أسبوع')], ['month', T('Month', 'شهر')], ['quarter', T('Quarter', 'ربع')]], 'month', 'ds-seg')}</div><p class="hint" style="margin-top:10px">${S('One choice from 2–4 short options that change the view of the same data.', 'خيار واحد من 2–4 خيارات قصيرة تغيّر عرض البيانات نفسها.')}</p></div>
    <div class="card"><div class="h3">${S('Filter chips (multi-toggle)', 'شرائح التصفية (تبديل متعدد)')}</div><div class="row wrap" style="margin-top:12px" id="ds-chips">${[['Active', 'نشط', true], ['Mine', 'مهامي', false], ['Overdue', 'متأخرة', false], ['Blocked', 'معطلة', true]].map(([en, ar, on]) => `<button type="button" class="chip" aria-pressed="${on}">${S(en, ar)}</button>`).join('')}</div><p class="hint" style="margin-top:10px">${S('Chips filter lists. Pressed state must be conveyed by aria-pressed, not color alone.', 'الشرائح تصفّي القوائم. تُنقل حالة الضغط عبر aria-pressed وليس باللون فقط.')}</p></div></div>
    ${dsSub('Tags', 'الوسوم')}<div class="card"><div class="row wrap">${['design', 'backend', 'security', 'qa', 'a11y', 'checkout'].map((t) => `<span class="tag">${t}</span>`).join('')}</div></div>
    ${dsSub('Badges', 'الشارات')}<div class="card"><div class="row wrap">${[['Neutral', 'محايد', 'gray'], ['Info', 'معلومة', 'blue'], ['Success', 'نجاح', 'green'], ['Warning', 'تحذير', 'amber'], ['Danger', 'خطر', 'red'], ['Review', 'مراجعة', 'violet'], ['Scheduled', 'مجدول', 'teal'], ['Inverse', 'معكوس', 'dark']].map(([en, ar, c]) => P.ui.badge(T(en, ar), c)).join('')}${P.ui.badge(T('With dot', 'مع نقطة'), 'green', true)}</div></div>
    ${dsSub('Status badges (every status in PLAN.data.statusMeta)', 'شارات الحالة (كل حالة في statusMeta)')}<div class="card"><div class="row wrap" style="gap:8px">${stat.map((s) => P.ui.status(s)).join('')}</div><p class="hint" style="margin-top:10px">${S('Always render status through PLAN.ui.status so label, color and dot stay consistent across pages.', 'اعرض الحالة دائمًا عبر PLAN.ui.status ليبقى النص واللون والنقطة متسقة في كل الصفحات.')}</p></div>
    ${dsSub('Priorities', 'الأولويات')}<div class="card"><div class="row wrap">${['Low', 'Normal', 'High', 'Urgent'].map((p) => P.ui.priority(p)).join('')}</div></div>`;
}

/* ---------- 8. Avatars ---------- */
function bAvatars() {
  const U = P.data.users;
  return `<div class="grid g3"><div class="card"><div class="h3">${S('Sizes', 'الأحجام')}</div><div class="row" style="margin-top:12px;gap:14px">${P.ui.avatar('u1', 'sm')}${P.ui.avatar('u1')}${P.ui.avatar('u1', 'lg')}</div><p class="hint" style="margin-top:10px">${S('24 in dense rows, 32 default, 44 in headers.', '24 في الصفوف الكثيفة و32 افتراضي و44 في الترويسات.')}</p></div>
    <div class="card"><div class="h3">${S('Groups', 'المجموعات')}</div><div class="col" style="margin-top:12px;gap:12px">${P.ui.avatars(['u1', 'u2', 'u3'], 'sm', 3)}${P.ui.avatars(['u1', 'u2', 'u3', 'u4', 'u5', 'u6'], 'sm', 3)}${P.ui.avatars(U.slice(0, 7).map((u) => u.id), '', 4)}</div><p class="hint" style="margin-top:10px">${S('Show at most 3–4, then a +N counter. Each avatar keeps its name as accessible label.', 'اعرض 3–4 كحد أقصى ثم عدّاد +N. كل صورة تحتفظ باسمها كتسمية.')}</p></div>
    <div class="card"><div class="h3">${S('Unassigned', 'غير معيّن')}</div><div class="row" style="margin-top:12px;gap:12px"><span class="avatar ds-unassigned" role="img" aria-label="${esc(T('Unassigned', 'غير معيّن'))}">${P.icon('user', 15)}</span><span class="muted">${S('Dashed outline, never a random person.', 'حدود متقطعة وليس شخصًا عشوائيًا.')}</span></div></div></div>
    ${dsSub('With identity', 'مع الهوية')}<div class="card"><div class="list">${U.slice(0, 4).map((u) => `<div class="list-item">${P.ui.avatar(u.id, 'lg')}<div style="flex:1"><div><b>${esc(P.tt(u.name))}</b></div><div class="muted" style="font-size:var(--fs-sm)">${esc(P.tt(u.title))}</div></div>${P.ui.badge(P.tt(P.data.roleLabel(u.role)), 'gray')}</div>`).join('')}</div></div>`;
}

/* ---------- 9. Progress ---------- */
function bProgress() {
  const bar = (label, v, brand, tone) => `<div class="ds-prog"><div class="row between"><span>${label}</span><span class="num muted">${esc(P.fmt.pct(v))}</span></div><div class="progress ${brand ? 'brand' : ''}" role="progressbar" aria-label="${esc(label.replace(/<[^>]+>/g, ''))}" aria-valuenow="${Math.round(v * 100)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${v * 100}%${tone ? `;background:var(--${tone})` : ''}"></span></div></div>`;
  return `<div class="grid g2"><div class="card"><div class="h3">${S('Bars', 'الأشرطة')}</div><div class="col" style="gap:16px;margin-top:14px">${bar(S('Design homepage', 'تصميم الصفحة الرئيسية'), 1, false)}${bar(S('Implement authentication', 'تنفيذ تسجيل الدخول'), 0.62, false)}${bar(S('Brand progress variant', 'نسخة العلامة'), 0.4, true)}${bar(S('Budget used — healthy', 'الميزانية المستهلكة — سليمة'), 0.64, false, 'green')}${bar(S('Budget used — warning', 'الميزانية المستهلكة — تحذير'), 0.91, false, 'amber')}${bar(S('Budget used — over', 'الميزانية المستهلكة — تجاوز'), 1, false, 'red')}</div></div>
    <div class="card"><div class="h3">${S('Rings', 'الحلقات')}</div><div class="row wrap" style="gap:20px;margin-top:14px">${[0, 25, 60, 100].map((p) => `<div class="col" style="align-items:center;gap:6px"><div class="ring" style="--p:${p}" data-label="${esc(P.fmt.pct(p / 100))}" role="img" aria-label="${esc(P.fmt.pct(p / 100))}"></div></div>`).join('')}</div>
      <div class="h3" style="margin-top:22px">${S('Segmented (distribution)', 'مقسّم (توزيع)')}</div><div class="ds-seg-bar" role="img" aria-label="${esc(T('Done 5, In progress 3, Blocked 1', 'مكتمل 5، قيد التنفيذ 3، معطل 1'))}" style="margin-top:12px"><span style="flex:5;background:var(--green)"></span><span style="flex:3;background:var(--brand)"></span><span style="flex:1;background:var(--red)"></span></div><div class="row wrap" style="margin-top:10px;gap:14px"><span class="muted"><i class="ds-lg-dot" style="background:var(--green)"></i> ${S('Done 5', 'مكتمل 5')}</span><span class="muted"><i class="ds-lg-dot" style="background:var(--brand)"></i> ${S('In progress 3', 'قيد التنفيذ 3')}</span><span class="muted"><i class="ds-lg-dot" style="background:var(--red)"></i> ${S('Blocked 1', 'معطل 1')}</span></div></div></div>`;
}

/* ---------- 10. Form controls ---------- */
const STATES = [['default', 'Default', 'الافتراضي'], ['filled', 'Filled', 'معبّأ'], ['invalid', 'Invalid', 'غير صالح'], ['disabled', 'Disabled', 'معطّل']];
const stAttrs = (st, err) => (st === 'invalid' ? A({ 'data-invalid': 'true', 'data-error': err }) : st === 'disabled' ? A({ 'data-disabled': 'true' }) : '');
const statusOptions = () => P.data.taskStates.map((s) => [s, s, P.data.statusMeta[s].ar]);
const deptOptions = () => P.data.departments.map((d) => [d.id, d.name[0], d.name[1]]);
const priOptions = [['Low', 'Low', 'منخفضة'], ['Normal', 'Normal', 'عادية'], ['High', 'High', 'عالية'], ['Urgent', 'Urgent', 'عاجلة']];
const CTLS = [
  { id: 'select', cls: 'x-select', name: ['Select', 'قائمة منسدلة'], note: ['One value from 5–15 options. Typeahead, arrows, Enter/Space, Esc. Use the native-looking trigger, never a free-text field.', 'قيمة واحدة من 5–15 خيارًا. بحث بالكتابة وأسهم وEnter/Space وEsc.'], make: (st, a) => `<div class="x-select" data-name="status" data-options="${esc(JSON.stringify(statusOptions()))}"${st === 'filled' ? ' data-value="In Progress"' : ''}${a} data-placeholder='["Choose a status","اختر حالة"]'></div>`, err: ['Choose a status', 'اختر حالة'] },
  { id: 'multiselect', cls: 'x-multiselect', name: ['Multi-select', 'اختيار متعدد'], note: ['Several values from a short list. The panel stays open; Space toggles each option.', 'عدة قيم من قائمة قصيرة. تبقى اللوحة مفتوحة والمسافة تبدّل كل خيار.'], make: (st, a) => `<div class="x-multiselect" data-name="depts" data-options="${esc(JSON.stringify(deptOptions()))}" data-value='${st === 'filled' ? '["d1","d3","d2","d0"]' : '[]'}'${a}></div>`, err: ['Select at least one department', 'اختر قسمًا واحدًا على الأقل'] },
  { id: 'combobox', cls: 'x-combobox', name: ['Combobox (search & pick)', 'مربع بحث واختيار'], note: ['Pick one record from a large set: users, projects, tasks, brands or social accounts. Type to filter.', 'اختر سجلًا واحدًا من مجموعة كبيرة: مستخدمون ومشاريع ومهام وعلامات وحسابات. اكتب للتصفية.'], make: (st, a) => `<div class="x-combobox" data-name="assignee" data-source="users"${st === 'filled' ? ' data-value="u2"' : ''}${a}></div>`, err: ['Choose an assignee', 'اختر مسؤولًا'],
    extra: () => `${dsSub('Data sources', 'مصادر البيانات')}<div class="ds-states">${[['projects', 'Project', 'المشروع', 'p1'], ['tasks', 'Task', 'المهمة', 't103'], ['brands', 'Brand', 'العلامة', 'b1'], ['accounts', 'Social account', 'حساب التواصل', 'sa1']].map(([src, en, ar, v]) => `<div class="field"><label class="label">${S(en, ar)} <span class="mono muted">data-source="${src}"</span></label><div class="x-combobox" data-source="${src}" data-value="${v}"></div></div>`).join('')}</div>` },
  { id: 'date', cls: 'x-date', name: ['Date picker', 'منتقي التاريخ'], note: ['Single date. Arrow keys move by day/week, PageUp/PageDown by month, Shift+PageUp/Down by year, Home/End to week edges.', 'تاريخ واحد. الأسهم لليوم/الأسبوع، PageUp/PageDown للشهر، Shift+PageUp/Down للسنة، Home/End لحدود الأسبوع.'], make: (st, a) => `<div class="x-date" data-name="due"${st === 'filled' ? ' data-value="2026-12-12"' : ''}${a}></div>`, err: ['Pick a due date', 'اختر تاريخ الاستحقاق'] },
  { id: 'daterange', cls: 'x-daterange', name: ['Date range', 'نطاق التاريخ'], note: ['Start then end, with presets for the common cases. Value is an ISO interval (from/to).', 'البداية ثم النهاية مع اختصارات للحالات الشائعة. القيمة فترة ISO (from/to).'], make: (st, a) => `<div class="x-daterange" data-name="period"${st === 'filled' ? ' data-from="2026-12-01" data-to="2026-12-10"' : ''}${a}></div>`, err: ['Select a date range', 'اختر نطاقًا زمنيًا'] },
  { id: 'time', cls: 'x-time', name: ['Time', 'الوقت'], note: ['Type 9, 9:30, 930 or 9pm, or pick from the list (30-minute steps).', 'اكتب 9 أو 9:30 أو 930 أو 9pm أو اختر من القائمة (بخطوة 30 دقيقة).'], make: (st, a) => `<div class="x-time" data-name="at"${st === 'filled' ? ' data-value="09:00"' : ''}${a}></div>`, err: ['Enter a time', 'أدخل وقتًا'] },
  { id: 'datetimetz', cls: 'x-datetime-tz', wide: true, name: ['Date, time and time zone', 'التاريخ والوقت والمنطقة الزمنية'], note: ['For anything scheduled (publishing, meetings). Stores the UTC instant plus the zone, shows the UTC equivalent, and warns about DST gaps/overlaps.', 'لكل ما يُجدول (النشر والاجتماعات). يحفظ اللحظة بالتوقيت العالمي مع المنطقة ويعرض المقابل ويحذّر من فجوات وتداخلات التوقيت الصيفي.'], make: (st, a) => `<div class="x-datetime-tz" data-name="publish"${st === 'filled' ? ' data-value="2026-12-14T08:00:00Z" data-tz="Africa/Cairo"' : ' data-tz="Africa/Cairo"'}${a}></div>`, err: ['Schedule a publish time', 'حدّد وقت النشر'],
    extra: () => `${dsSub('DST warning demo', 'مثال تحذير التوقيت الصيفي')}<div class="card inset"><p class="muted" style="margin:0 0 12px">${S('Europe/London moves clocks forward on the last Sunday of March, so 01:30 on 28 March 2027 never happens. The control resolves it to the next valid time and asks you to confirm.', 'تتقدم الساعة في لندن آخر أحد من مارس فلا يوجد الوقت 01:30 يوم 28 مارس 2027. يحوّله المنتقي لأقرب وقت صالح ويطلب منك التأكيد.')}</p><div class="x-datetime-tz" id="ds-dst-demo" data-name="dst" data-tz="Europe/London"></div><div class="row wrap" style="margin-top:12px"><button class="btn btn-sm" data-ds-dst="gap">${S('Spring-forward gap (28 Mar 2027 01:30)', 'فجوة التقديم (28 مارس 2027 01:30)')}</button><button class="btn btn-sm" data-ds-dst="overlap">${S('Fall-back overlap (31 Oct 2027 01:30)', 'تداخل التأخير (31 أكتوبر 2027 01:30)')}</button><button class="btn btn-sm" data-ds-dst="ok">${S('Normal time (30 Mar 2027 10:00)', 'وقت عادي (30 مارس 2027 10:00)')}</button></div></div>` },
  { id: 'switch', cls: 'x-switch', name: ['Switch', 'مفتاح تبديل'], note: ['Immediate on/off setting that applies without a Save button. Use a checkbox when the change is submitted with a form.', 'إعداد تشغيل/إيقاف فوري بلا زر حفظ. استخدم مربع الاختيار عندما يُرسَل التغيير مع نموذج.'], bare: true, make: (st) => `<label class="x-switch"${st === 'invalid' ? ' data-invalid="true" data-error=\'["Required to continue","مطلوب للمتابعة"]\'' : ''}${st === 'disabled' ? ' data-disabled="true"' : ''}><input type="checkbox"${st === 'filled' || st === 'disabled' ? ' checked' : ''}> <span>${S('Email me when approved', 'أرسل لي بريدًا عند الموافقة')}</span></label>` },
  { id: 'check', cls: 'x-check', name: ['Checkbox', 'مربع اختيار'], note: ['Independent yes/no or a set of options; supports the indeterminate (mixed) state for select-all.', 'نعم/لا مستقل أو مجموعة خيارات، ويدعم الحالة المختلطة لتحديد الكل.'], bare: true, make: (st) => `<label class="x-check"${st === 'invalid' ? ' data-invalid="true" data-error=\'["You must accept the terms","يجب قبول الشروط"]\'' : ''}${st === 'disabled' ? ' data-disabled="true"' : ''}><input type="checkbox"${st === 'filled' ? ' checked' : ''}> <span>${S('I accept the terms', 'أوافق على الشروط')}</span></label>`,
    extra: () => `${dsSub('Indeterminate (select all)', 'الحالة المختلطة (تحديد الكل)')}<div class="card inset" id="ds-checkall"><label class="x-check"><input type="checkbox" data-all> <span><b>${S('All notifications', 'كل الإشعارات')}</b></span></label><div class="col" style="margin-top:8px;margin-inline-start:28px;gap:8px">${[['Approvals', 'الموافقات', true], ['Mentions', 'الإشارات', true], ['Publishing failures', 'إخفاقات النشر', false]].map(([en, ar, on]) => `<label class="x-check"><input type="checkbox" data-child${on ? ' checked' : ''}> <span>${S(en, ar)}</span></label>`).join('')}</div></div>` },
  { id: 'radio', cls: 'x-radio', name: ['Radio group', 'أزرار الاختيار'], note: ['Exactly one of 2–5 mutually exclusive options that should all be visible. Arrow keys move and select.', 'خيار واحد بالضبط من 2–5 خيارات متنافية ظاهرة كلها. الأسهم تنقل وتحدد.'], bare: true, make: (st) => `<div class="col" style="gap:8px" role="radiogroup" aria-label="${esc(T('Visibility', 'الظهور'))}"${st === 'invalid' ? ' aria-invalid="true"' : ''}>${[['members', 'Members only', 'الأعضاء فقط'], ['org', 'Whole organization', 'المؤسسة كلها'], ['client', 'Client portal', 'بوابة العميل']].map(([v, en, ar], i) => `<label class="x-radio"${st === 'disabled' ? ' data-disabled="true"' : ''}><input type="radio" name="ds-rad-${st}" value="${v}"${(st === 'filled' || st === 'disabled') && i === 1 ? ' checked' : ''}> <span>${S(en, ar)}</span></label>`).join('')}${st === 'invalid' ? `<div class="error-text">${P.icon('alert', 12)}<span>${S('Choose a visibility', 'اختر مستوى الظهور')}</span></div>` : ''}</div>` },
  { id: 'tags', cls: 'x-tags', name: ['Tags', 'الوسوم'], note: ['Free-form labels. Enter or comma adds, Backspace on empty removes the last, suggestions come from existing tags.', 'وسوم حرة. Enter أو الفاصلة تضيف وBackspace على حقل فارغ يحذف الأخير والاقتراحات من الوسوم الموجودة.'], make: (st, a) => `<div class="x-tags" data-name="tags" data-value='${st === 'filled' || st === 'disabled' ? '["design","qa"]' : '[]'}'${a}></div>`, err: ['Add at least one tag', 'أضف وسمًا واحدًا على الأقل'] },
  { id: 'upload', cls: 'x-upload', wide: true, name: ['File upload', 'رفع الملفات'], note: ['Drag-drop or browse. Validates type and size up front, then shows upload progress and a malware-scan step before a file counts as clean.', 'سحب وإفلات أو تصفّح. يتحقق من النوع والحجم أولًا ثم يعرض التقدم وخطوة فحص البرمجيات الخبيثة قبل اعتبار الملف سليمًا.'], make: (st, a) => `<div class="x-upload" data-name="files" data-accept="image/*,video/*,.pdf" data-max="100MB"${a}></div>`, err: ['Attach at least one file', 'أرفق ملفًا واحدًا على الأقل'],
    extra: () => `<div class="row wrap" style="margin-top:12px"><span class="muted">${S('Simulate files:', 'محاكاة ملفات:')}</span><button class="btn btn-sm" data-ds-upload="ok">${S('Valid image', 'صورة صالحة')}</button><button class="btn btn-sm" data-ds-upload="big">${S('Too large (250 MB)', 'كبير جدًا (250 م.ب)')}</button><button class="btn btn-sm" data-ds-upload="type">${S('Wrong type (.exe)', 'نوع خاطئ (.exe)')}</button><button class="btn btn-sm" data-ds-upload="virus">${S('Infected file', 'ملف مصاب')}</button></div>` },
  { id: 'rich', cls: 'x-rich', wide: true, name: ['Rich text with mentions', 'نص منسّق مع إشارات'], note: ['Bold, italic, bullet list, links and @mentions. Pasted HTML is reduced to plain text and stored HTML is sanitised to a small allow-list.', 'عريض ومائل وقائمة وروابط وإشارات @. يُحوَّل HTML الملصوق إلى نص عادي ويُنقّى HTML المخزّن إلى قائمة مسموحة صغيرة.'], make: (st, a) => `<div class="x-rich" data-name="notes"${st === 'filled' || st === 'disabled' ? ` data-value="${esc('<p>Please review the <b>RTL layout</b> before Friday, <span class="x-mention" data-user="u5">@John Carter</span>.</p><ul><li>Check price column</li><li>Verify focus order</li></ul>')}"` : ''}${a}></div>`, err: ['Add a short description', 'أضف وصفًا قصيرًا'] },
  { id: 'number', cls: 'x-number', name: ['Number stepper', 'عدّاد رقمي'], note: ['Small integers or decimals with a known range (story points, quantity). Arrow keys step, PageUp/Down step by 10.', 'أعداد صغيرة أو عشرية بمدى معروف (نقاط القصة والكمية). الأسهم تغيّر القيمة وPageUp/Down بمقدار 10.'], make: (st, a) => `<div class="x-number" data-name="points" data-min="0" data-max="100" data-step="1"${st === 'filled' ? ' data-value="13"' : ''}${a}></div>`, err: ['Enter story points (0–100)', 'أدخل نقاط القصة (0–100)'] },
  { id: 'money', cls: 'x-money', name: ['Money', 'مبلغ مالي'], note: ['Decimal amount with an explicit currency code. Edits as plain digits, formats by locale on blur.', 'مبلغ عشري مع رمز العملة صريح. يُحرَّر كأرقام عادية ويُنسّق حسب اللغة عند مغادرة الحقل.'], make: (st, a) => `<div class="x-money" data-name="budget" data-currency="EGP"${st === 'filled' ? ' data-value="1200.50"' : ''}${a}></div>`, err: ['Enter a budget', 'أدخل الميزانية'],
    extra: () => `<div class="field" style="max-width:360px;margin-top:12px"><label class="label">${S('With currency picker', 'مع اختيار العملة')} <span class="mono muted">data-currencies</span></label><div class="x-money" data-currency="SAR" data-currencies="EGP,SAR,USD,KWD" data-value="45000"></div></div>` },
  { id: 'duration', cls: 'x-duration', name: ['Duration', 'المدة'], note: ['Hours and minutes entered separately, stored as minutes. 75 minutes normalises to 1 h 15 m.', 'ساعات ودقائق منفصلة وتُخزَّن بالدقائق. تتحول 75 دقيقة إلى ساعة و15 دقيقة.'], make: (st, a) => `<div class="x-duration" data-name="estimate"${st === 'filled' ? ' data-value="90"' : ''}${a}></div>`, err: ['Enter an estimate', 'أدخل تقديرًا'] },
  { id: 'slider', cls: 'x-slider', name: ['Slider', 'شريط انزلاقي'], note: ['Approximate value on a continuous range (progress, confidence). Use number input when precision matters.', 'قيمة تقريبية على مدى متصل (التقدم والثقة). استخدم الحقل الرقمي عندما تهم الدقة.'], make: (st, a) => `<div class="x-slider" data-name="progress" data-value="${st === 'filled' || st === 'disabled' ? 40 : 0}"${a}></div>`, err: ['Set the progress above 0%', 'اجعل التقدم أعلى من 0٪'] },
  { id: 'rating', cls: 'x-rating', name: ['Rating scale (1–5)', 'مقياس تقييم (1–5)'], note: ['Segmented ordinal scale for risk probability and impact. The color shifts from calm to severe; the label is always spelled out.', 'مقياس ترتيبي مقسّم لاحتمالية المخاطر وأثرها. يتدرج اللون من الهادئ للشديد ويُكتب المعنى دائمًا.'], make: (st, a) => `<div class="x-rating" data-name="probability" data-max="5"${st === 'filled' || st === 'disabled' ? ' data-value="4"' : ''}${a}></div>`, err: ['Rate the probability', 'قيّم الاحتمالية'] },
  { id: 'color', cls: 'x-color', name: ['Color', 'اللون'], note: ['Brand and calendar colors. Swatches for speed, hex input for precision (3 or 6 digits).', 'ألوان العلامات والتقويم. عينات للسرعة وحقل hex للدقة (3 أو 6 خانات).'], make: (st, a) => `<div class="x-color" data-name="color"${st === 'filled' || st === 'disabled' ? ' data-value="#2563EB"' : ''}${a}></div>`, err: ['Pick a color', 'اختر لونًا'] },
  { id: 'otp', cls: 'x-otp', name: ['One-time code', 'رمز لمرة واحدة'], note: ['Digits auto-advance; Backspace goes back; pasting a full code fills every cell. Emits a complete event when full.', 'تنتقل الخانات تلقائيًا وBackspace يرجع ولصق الرمز كاملًا يملأ كل الخانات. يطلق حدث complete عند الاكتمال.'], make: (st, a) => `<div class="x-otp" data-name="code" data-length="6"${st === 'filled' || st === 'disabled' ? ' data-value="482913"' : ''}${a}></div>`, err: ['That code is incorrect', 'الرمز غير صحيح'] },
  { id: 'avatarpicker', cls: 'x-avatar-picker', name: ['Avatar picker (people)', 'منتقي الأشخاص'], note: ['Assign several people with avatars. Search inside the panel; selected people appear as removable chips.', 'عيّن عدة أشخاص بصورهم. ابحث داخل اللوحة ويظهر المحددون كشرائح قابلة للإزالة.'], make: (st, a) => `<div class="x-avatar-picker" data-name="team" data-value='${st === 'filled' || st === 'disabled' ? '["u1","u2","u3"]' : '[]'}'${a}></div>`, err: ['Assign at least one person', 'عيّن شخصًا واحدًا على الأقل'] },
];
function ctlBlock(c) {
  const cell = (s) => {
    const [st, en, ar] = s;
    const inner = c.make(st, stAttrs(st, c.err));
    const labeled = c.bare ? inner : `<div class="field"><label class="label">${S(...c.name)}</label>${inner}</div>`;
    return `<div class="ds-st"><div class="ds-st-l">${S(en, ar)}</div>${labeled}</div>`;
  };
  return `<article class="ds-ctl" id="ds-c-${c.id}"><header class="ds-ctl-h"><h3 class="h3">${S(...c.name)}</h3><code class="mono ds-cls">.${c.cls}</code></header><p class="muted ds-ctl-note">${S(...c.note)}</p><div class="ds-states${c.wide ? ' wide' : ''}">${STATES.map(cell).join('')}</div>${c.extra ? c.extra() : ''}</article>`;
}
function bControls() {
  return `<div class="banner info" style="margin-bottom:16px">${P.icon('info', 16)}<div><b>${S('Contract', 'العقد')}</b><div>${S('Every control renders a hidden input named by data-name, emits a bubbling change CustomEvent whose detail is the value, and honours data-invalid, data-error=\'["en","ar"]\' and data-disabled.', 'كل عنصر يُنشئ حقلًا مخفيًا باسم data-name ويطلق حدث change فقاعيًا قيمته في detail ويحترم data-invalid وdata-error=\'["en","ar"]\' وdata-disabled.')}</div></div></div>
    <div class="ds-log card flat" aria-live="polite"><span class="eyebrow">${S('Last change event', 'آخر حدث change')}</span> <code class="mono" id="ds-log">${S('interact with any control…', 'تفاعل مع أي عنصر…')}</code></div>
    <div id="ds-controls">${CTLS.map(ctlBlock).join('')}</div>`;
}

/* ---------- 11. Full form example ---------- */
function bForm() {
  const f = (id, label, ctl, { req = false, hint = '', wide = false } = {}) => `<div class="field${wide ? ' ds-wide' : ''}" data-field="${id}"><label class="label" ${/^<(input)/.test(ctl) ? `for="ct-${id}"` : ''}>${label}${req ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>${ctl}${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
  return `<form class="card" id="ds-form" novalidate aria-labelledby="ds-form-h">
    <div class="card-head"><div><h3 class="h3" id="ds-form-h">${S('Create task', 'إنشاء مهمة')}</h3><div class="sub">${S('Fields marked * are required. Errors are summarised and the first invalid field gets focus.', 'الحقول المعلّمة * مطلوبة. تُلخَّص الأخطاء ويُركَّز على أول حقل غير صالح.')}</div></div></div>
    <div id="ds-form-summary" tabindex="-1"></div>
    <div class="form-grid">
      ${f('title', S('Title', 'العنوان'), `<input class="input" id="ct-title" name="title" autocomplete="off" aria-required="true" placeholder="${esc(T('e.g. Payment webhook retries', 'مثال: إعادة محاولة ويبهوك الدفع'))}">`, { req: true, wide: true })}
      ${f('project', S('Project', 'المشروع'), '<div class="x-combobox" data-name="project" data-source="projects"></div>', { req: true })}
      ${f('assignees', S('Assignees', 'المسؤولون'), '<div class="x-avatar-picker" data-name="assignees"></div>', { req: true })}
      ${f('status', S('Status', 'الحالة'), `<div class="x-select" data-name="status" data-value="To Do" data-options="${esc(JSON.stringify(statusOptions().slice(0, 6)))}"></div>`)}
      ${f('priority', S('Priority', 'الأولوية'), `<div class="x-select" data-name="priority" data-value="Normal" data-options="${esc(JSON.stringify(priOptions))}"></div>`)}
      ${f('start', S('Start date', 'تاريخ البداية'), '<div class="x-date" data-name="start" data-value="2026-12-10"></div>')}
      ${f('due', S('Due date', 'تاريخ الاستحقاق'), '<div class="x-date" data-name="due"></div>', { req: true, hint: S('Must be on or after the start date.', 'يجب أن يكون في تاريخ البداية أو بعده.') })}
      ${f('estimate', S('Estimate', 'التقدير'), '<div class="x-duration" data-name="estimate" data-value="120"></div>')}
      ${f('budget', S('Budget', 'الميزانية'), '<div class="x-money" data-name="budget" data-currency="EGP" data-currencies="EGP,SAR,USD"></div>')}
      ${f('probability', S('Risk probability', 'احتمالية المخاطر'), '<div class="x-rating" data-name="probability" data-max="5"></div>')}
      ${f('impact', S('Risk impact', 'أثر المخاطر'), '<div class="x-rating" data-name="impact" data-max="5"></div>')}
      ${f('tags', S('Tags', 'الوسوم'), '<div class="x-tags" data-name="tags" data-value=\'["checkout"]\'></div>', { wide: true })}
      ${f('notes', S('Description', 'الوصف'), '<div class="x-rich" data-name="notes"></div>', { wide: true })}
      ${f('files', S('Attachments', 'المرفقات'), '<div class="x-upload" data-name="files" data-accept="image/*,.pdf" data-max="25MB"></div>', { wide: true })}
    </div>
    <div class="col" style="margin-top:16px;gap:12px"><label class="x-switch"><input type="checkbox" name="notify" checked> <span>${S('Notify assignees by email', 'إشعار المسؤولين بالبريد')}</span></label>
      <div data-field="confirm"><label class="x-check" id="ds-confirm"><input type="checkbox" name="confirm"> <span>${S('Acceptance criteria are defined *', 'معايير القبول محددة *')}</span></label></div></div>
    <div class="modal-foot" style="padding-inline:0;margin-bottom:0"><button type="button" class="btn" id="ds-form-reset">${S('Reset', 'إعادة ضبط')}</button><button type="submit" class="btn btn-dark" id="ds-form-submit">${P.icon('plus', 16)}<span>${S('Create task', 'إنشاء المهمة')}</span></button></div>
    <div id="ds-form-result" aria-live="polite"></div></form>`;
}

/* ---------- 12. Tables ---------- */
function bTables() {
  return `<div class="card ds-tablecard" id="ds-tablecard" style="padding:0">
      <div class="ds-tbar" id="ds-tbar"><div><b>${S('Tasks', 'المهام')}</b> <span class="muted" id="ds-tcount"></span></div><div class="row"><span class="muted" style="font-size:var(--fs-sm)">${S('Click a header to sort · sticky header · scroll inside', 'اضغط على الترويسة للترتيب · ترويسة ثابتة · مرّر داخل الجدول')}</span></div></div>
      <div class="ds-bulk" id="ds-bulk" role="region" aria-label="${esc(T('Bulk actions', 'إجراءات جماعية'))}" hidden><span><b id="ds-bulk-n">0</b> ${S('selected', 'محدد')}</span><span class="ds-bulk-actions"><button class="btn btn-sm" data-bulk="status">${P.icon('flag', 14)}${S('Change status', 'تغيير الحالة')}</button><button class="btn btn-sm" data-bulk="assign">${P.icon('users', 14)}${S('Assign', 'تعيين')}</button><button class="btn btn-sm btn-danger" data-bulk="delete">${P.icon('trash', 14)}${S('Delete', 'حذف')}</button><button class="btn btn-sm btn-ghost" data-bulk="clear">${S('Clear', 'مسح')}</button></span></div>
      <div class="table-wrap ds-tall" id="ds-tw" tabindex="0" role="region" aria-label="${esc(T('Tasks table', 'جدول المهام'))}"></div>
      <div class="ds-pager" id="ds-pager"></div></div>
    <p class="hint" style="margin-top:10px">${S('Cursor pagination: no page numbers. “Load more” appends the next cursor page, keeps scroll position and announces the new count.', 'ترقيم بالمؤشر: بلا أرقام صفحات. «عرض المزيد» يضيف الصفحة التالية ويحافظ على موضع التمرير ويعلن العدد الجديد.')}</p>`;
}

/* ---------- 13. Tabs ---------- */
function bTabs() {
  const tabs = [['overview', 'Overview', 'نظرة عامة', 'A summary of progress, budget and the next milestone.', 'ملخص التقدم والميزانية والمعلم القادم.'], ['tasks', 'Tasks', 'المهام', 'Every task in this project, grouped by status.', 'كل مهام المشروع مجمّعة حسب الحالة.'], ['files', 'Files', 'الملفات', 'Versioned files with a security scan state.', 'ملفات بإصدارات وحالة فحص أمني.'], ['activity', 'Activity', 'النشاط', 'A chronological log of changes and decisions.', 'سجل زمني للتغييرات والقرارات.']];
  return `<div class="card"><div class="tabs" role="tablist" aria-label="${esc(T('Project sections', 'أقسام المشروع'))}" id="ds-tabs">${tabs.map(([id, en, ar], i) => `<button type="button" class="tab" role="tab" id="dst-${id}" aria-controls="dsp-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${S(en, ar)}</button>`).join('')}</div>
      ${tabs.map(([id, en, ar, de, da], i) => `<div role="tabpanel" id="dsp-${id}" aria-labelledby="dst-${id}" tabindex="0"${i ? ' hidden' : ''}><h4 class="h3">${S(en, ar)}</h4><p class="muted" style="margin:6px 0 0">${S(de, da)}</p></div>`).join('')}</div>
    ${dsSub('Section chips (sub-navigation)', 'شرائح التنقل الفرعي')}<nav class="subnav" aria-label="${esc(T('Example sub-navigation', 'مثال تنقل فرعي'))}" style="margin:0">${[['Overview', 'نظرة عامة', true], ['Board', 'اللوحة', false], ['Timeline', 'الجدول الزمني', false], ['Risks', 'المخاطر', false]].map(([en, ar, on]) => `<a class="chip" href="#/components" aria-pressed="${on}" data-ds-noop>${S(en, ar)}</a>`).join('')}</nav>`;
}

/* ---------- 14. Cards & KPI ---------- */
function bCards() {
  const k = (label, icon, value, delta, tone, series) => `<div class="card kpi"><div class="label">${P.icon(icon, 15)}${label}</div><div class="value">${value}</div><div class="row between"><span class="delta" style="color:var(--${tone})">${delta}</span>${P.chart.spark(series, { color: tone === 'red' ? 'var(--red)' : 'var(--brand)' })}</div></div>`;
  return `<div class="grid g4">${P.ui.kpi(T('Total projects', 'إجمالي المشاريع'), P.fmt.num(28), { icon: 'folder', delta: '+3 ' + T('this month', 'هذا الشهر') })}${P.ui.kpi(T('Active tasks', 'المهام النشطة'), P.fmt.num(1324), { icon: 'checkSquare', delta: '+8%' })}${P.ui.kpi(T('Overdue', 'المتأخرة'), P.fmt.num(23), { icon: 'alert', delta: '+5', deltaTone: 'red' })}${P.ui.kpi(T('Team members', 'أعضاء الفريق'), P.fmt.num(46), { icon: 'users' })}</div>
    ${dsSub('KPI with trend', 'مؤشر مع اتجاه')}<div class="grid g3">${k(S('Approval turnaround', 'زمن الموافقة'), 'approve', esc(P.t('31 h', '31 س')), '−12%', 'green', [48, 44, 41, 39, 36, 33, 31])}${k(S('Social reach (7d)', 'الوصول الاجتماعي (7 أيام)'), 'megaphone', esc(P.fmt.num(31200, { notation: 'compact' })), '+9%', 'green', P.data.socialMetrics.reach)}${k(S('Failed publishes', 'إخفاقات النشر'), 'send', esc(P.fmt.num(4)), '+2', 'red', [1, 0, 2, 1, 1, 3, 4])}</div>
    ${dsSub('Card anatomy', 'تشريح البطاقة')}<div class="grid g3">${P.ui.card(T('Project overview', 'نظرة عامة على المشروع'), `<p class="muted" style="margin:0">${S('Cards group one idea. Title on the start, actions on the end, content below.', 'تجمع البطاقة فكرة واحدة: العنوان في البداية والإجراءات في النهاية والمحتوى أسفلها.')}</p>`, { sub: T('Website Redesign', 'إعادة تصميم الموقع'), actions: P.ui.iconBtn('more', T('More', 'المزيد')) })}
      <section class="card inset"><div class="card-head"><h4 class="h3">${S('Inset card', 'بطاقة غائرة')}</h4></div><p class="muted" style="margin:0">${S('Use for secondary groups inside a card or on a busy page. No shadow.', 'للمجموعات الثانوية داخل بطاقة أو في صفحة مزدحمة. بلا ظل.')}</p></section>
      <a class="card ds-hover" href="#/components" data-ds-noop><div class="card-head" style="margin:0"><div><h4 class="h3">${S('Clickable card', 'بطاقة قابلة للضغط')}</h4><div class="sub">${S('Whole card is the link', 'البطاقة كلها رابط')}</div></div>${P.icon('arrowRight', 18, 'class="flip"')}</div></a></div>`;
}

/* ---------- 15. Lists ---------- */
function bLists() {
  const U = P.data.users;
  return `<div class="grid g3">
    <div class="card"><div class="h3">${S('People', 'الأشخاص')}</div><div class="list" style="margin-top:8px">${U.slice(0, 4).map((u) => `<div class="list-item">${P.ui.avatar(u.id)}<div style="flex:1;min-width:0"><div style="font-weight:500">${esc(P.tt(u.name))}</div><div class="muted" style="font-size:var(--fs-sm)">${esc(P.tt(u.title))}</div></div>${P.icon('chevRight', 16, 'class="flip muted"')}</div>`).join('')}</div></div>
    <div class="card"><div class="h3">${S('Tasks', 'المهام')}</div><div class="list" style="margin-top:8px">${P.data.tasks.slice(1, 5).map((t) => `<div class="list-item"><span class="mono muted" style="min-width:64px">${t.key}</span><div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(P.tt(t.title))}</div>${P.ui.status(t.status)}</div>`).join('')}</div></div>
    <div class="card"><div class="h3">${S('Activity', 'النشاط')}</div><div class="list" style="margin-top:8px">${P.data.activity.slice(0, 4).map((a) => `<div class="list-item" style="align-items:flex-start">${P.ui.avatar(a.who, 'sm')}<div style="flex:1;min-width:0;font-size:var(--fs-sm)"><b>${esc(P.tt(P.data.user(a.who).name))}</b> ${esc(P.tt(a.what))} <b>${esc(P.tt(a.obj))}</b><div class="muted" style="font-size:var(--fs-xs)">${esc(P.fmt.rel(a.at))}</div></div></div>`).join('')}</div></div></div>`;
}

/* ---------- 16. Banners ---------- */
function bBanners() {
  const b = (cls, icon, title, text, extra = '') => `<div class="banner ${cls}" role="${cls === 'danger' ? 'alert' : 'status'}">${P.icon(icon, 18)}<div style="flex:1"><b>${title}</b><div>${text}</div>${extra}</div></div>`;
  return `<div class="col" style="gap:12px">${b('info', 'info', S('Heads up', 'تنبيه'), S('Approvals now require a reason when rejecting.', 'أصبحت الموافقات تتطلب سببًا عند الرفض.'))}${b('success', 'check', S('Published', 'تم النشر'), S('Your post is live on Instagram and Facebook.', 'منشورك متاح الآن على إنستغرام وفيسبوك.'))}${b('warn', 'alert', S('Reauthorization needed', 'مطلوب إعادة التفويض'), S('The X connection expires in 2 days.', 'ينتهي ربط X خلال يومين.'), `<button class="btn btn-sm" style="margin-top:8px">${S('Reconnect', 'إعادة الربط')}</button>`)}${b('danger', 'alert', S('Publishing failed', 'فشل النشر'), S('Rate limited by the provider. A retry is scheduled in 4 minutes.', 'تجاوز الحد المسموح لدى المزود. مجدولة إعادة المحاولة بعد 4 دقائق.'), `<button class="btn btn-sm" style="margin-top:8px">${P.icon('refresh', 14)}${S('Retry now', 'أعد المحاولة الآن')}</button>`)}
    <div class="banner" id="ds-dismissible">${P.icon('sparkles', 18)}<div style="flex:1"><b>${S('Dismissible banner', 'شريط قابل للإغلاق')}</b><div class="muted">${S('Neutral announcements the user can close.', 'إعلانات محايدة يمكن للمستخدم إغلاقها.')}</div></div><button class="btn btn-ghost btn-icon btn-sm" data-ds-dismiss aria-label="${esc(T('Dismiss', 'إغلاق'))}">${P.icon('x', 15)}</button></div></div>`;
}

/* ---------- 17. States ---------- */
function bStates() {
  return `<div class="grid g3">
    <div class="card"><div class="eyebrow">${S('Loading', 'جارٍ التحميل')}</div><div style="margin-top:12px">${P.ui.loading(5)}</div><div class="row" style="margin-top:16px;gap:12px"><span class="skeleton" style="width:40px;height:40px;border-radius:50%"></span><div class="col" style="flex:1;gap:8px"><span class="skeleton" style="width:60%"></span><span class="skeleton" style="width:35%;height:10px"></span></div></div></div>
    <div class="card"><div class="eyebrow">${S('Empty', 'فارغ')}</div>${P.ui.empty(T('No tasks yet', 'لا توجد مهام بعد'), T('Create the first task to get this project moving.', 'أنشئ أول مهمة لبدء المشروع.'), `<button class="btn btn-dark btn-sm">${P.icon('plus', 14)}${T('New task', 'مهمة جديدة')}</button>`, 'checkSquare')}</div>
    <div class="card"><div class="eyebrow">${S('Error with retry', 'خطأ مع إعادة المحاولة')}</div>${P.ui.error(T('Could not load tasks', 'تعذّر تحميل المهام'), T('The server did not respond. Your changes are safe.', 'لم يستجب الخادم. تغييراتك محفوظة.'))}</div>
    <div class="card"><div class="eyebrow">${S('No access', 'بلا صلاحية')}</div>${P.ui.noAccess()}</div>
    <div class="card"><div class="eyebrow">${S('Offline', 'غير متصل')}</div><div class="banner warn" role="status" style="margin-top:10px">${P.icon('wifiOff', 18)}<div><b>${S('You are offline', 'أنت غير متصل')}</b><div>${S('Edits are saved on this device and sync when you reconnect.', 'تُحفظ التعديلات على هذا الجهاز وتُزامَن عند عودة الاتصال.')}</div></div></div>${P.ui.empty(T('Showing cached data', 'عرض بيانات مخزّنة'), T('Last synced 3 minutes ago.', 'آخر مزامنة قبل 3 دقائق.'), '', 'wifiOff')}</div>
    <div class="card" style="grid-column:1/-1"><div class="eyebrow">${S('Switchable demo', 'مثال قابل للتبديل')}</div><div style="margin:10px 0">${P.ui.stateSwitcher('ds-state-demo')}</div><div id="ds-state-demo" class="ds-state-demo"><div class="list">${P.data.tasks.slice(0, 3).map((t) => `<div class="list-item"><span class="mono muted">${t.key}</span><span style="flex:1;min-width:0">${esc(P.tt(t.title))}</span>${P.ui.status(t.status)}</div>`).join('')}</div></div></div></div>`;
}

/* ---------- 18. Overlays ---------- */
function bOverlays() {
  const b = (id, icon, en, ar, cls = '') => `<button class="btn ${cls}" data-ds-ov="${id}">${P.icon(icon, 16)}${S(en, ar)}</button>`;
  return `<div class="card"><div class="row wrap">${b('modal', 'layers', 'Open modal', 'فتح نافذة')}${b('drawer', 'portal', 'Open drawer', 'فتح درج')}${b('confirm', 'trash', 'Destructive confirm', 'تأكيد حذف', 'btn-danger')}${b('menu', 'more', 'Popover menu', 'قائمة منبثقة')}</div>
    ${dsSub('Toasts', 'التنبيهات العابرة')}<div class="row wrap">${[['default', 'Default', 'عادي', ''], ['success', 'Success', 'نجاح', 'green'], ['warning', 'Warning', 'تحذير', 'amber'], ['error', 'Error', 'خطأ', 'red'], ['info', 'Info', 'معلومة', 'blue']].map(([id, en, ar]) => `<button class="btn btn-sm" data-ds-toast="${id}">${S(en, ar)}</button>`).join('')}</div></div>
    <div class="grid g3 mt"><div class="card inset"><b>${S('Modal', 'النافذة')}</b><p class="muted" style="margin:6px 0 0">${S('Short, focused tasks (create, edit, decide). Traps focus, Esc closes, focus returns to the trigger.', 'مهام قصيرة ومركّزة (إنشاء وتعديل وقرار). تحبس التركيز وEsc يغلقها ويعود التركيز للزر.')}</p></div><div class="card inset"><b>${S('Drawer', 'الدرج')}</b><p class="muted" style="margin:6px 0 0">${S('Detail and edit panels that keep the page context visible. Slides in from the inline-end edge.', 'لوحات التفاصيل والتعديل مع بقاء سياق الصفحة ظاهرًا. تنزلق من حافة نهاية السطر.')}</p></div><div class="card inset"><b>${S('Confirm', 'التأكيد')}</b><p class="muted" style="margin:6px 0 0">${S('Only for destructive or irreversible actions. Name the object, state the consequence, red button on the end.', 'للإجراءات الهدّامة أو غير القابلة للتراجع فقط. سمِّ العنصر واذكر النتيجة والزر الأحمر في النهاية.')}</p></div></div>`;
}

/* ---------- 19. Kanban card anatomy ---------- */
function kcard(t, { pins = false, extra = '', cls = '' } = {}) {
  const pin = (n) => (pins ? `<span class="ds-pin" aria-hidden="true">${n}</span>` : '');
  const overdue = t.due && t.due < '2026-12-10' && t.status !== 'Completed';
  const cl = P.data.checklists[t.id];
  return `<article class="task-card ${cls}" tabindex="0" aria-label="${esc(t.key + ' ' + P.tt(t.title))}">
    <div class="row between">${pin(1)}<span class="mono muted" style="flex:1">${t.key}</span>${P.ui.priority(t.priority)}<button type="button" class="btn btn-ghost btn-icon btn-sm" data-ds-move aria-haspopup="menu" aria-label="${esc(T('Move task', 'نقل المهمة'))}" title="${esc(T('Move to… (keyboard alternative to drag)', 'نقل إلى… (بديل لوحة المفاتيح للسحب)'))}">${P.icon('more', 15)}</button></div>
    <div style="font-weight:500">${pin(2)}${esc(P.tt(t.title))}</div>
    <div class="row wrap" style="gap:6px">${pin(3)}${t.tags.slice(0, 3).map((x) => `<span class="tag">${x}</span>`).join('')}</div>
    ${cl ? `<div class="row" style="gap:8px">${pin(4)}${P.ui.progress(cl.filter((c) => c[2]).length / cl.length)}<span class="muted num" style="font-size:var(--fs-xs)">${P.fmt.num(cl.filter((c) => c[2]).length)}/${P.fmt.num(cl.length)}</span></div>` : ''}
    ${t.blockedReason ? `<div class="banner danger" style="padding:8px 10px;font-size:var(--fs-sm)">${P.icon('alert', 14)}<span>${esc(P.tt(t.blockedReason))}</span></div>` : ''}
    <div class="row between">${pin(5)}<span class="row" style="gap:10px;color:${overdue ? 'var(--red)' : 'var(--muted)'};font-size:var(--fs-xs)">${t.due ? `<span class="row" style="gap:4px">${P.icon('calendar', 13)}${esc(P.fmt.date(t.due))}</span>` : ''}<span class="row" style="gap:4px;color:var(--muted)">${P.icon('message', 13)}${P.fmt.num(2)}</span><span class="row" style="gap:4px;color:var(--muted)">${P.icon('paperclip', 13)}${P.fmt.num(1)}</span></span>${pin(6)}${t.assignees.length ? P.ui.avatars(t.assignees, 'sm', 3) : '<span class="avatar sm ds-unassigned" aria-label="' + esc(T('Unassigned', 'غير معيّن')) + '"></span>'}</div>${extra}</article>`;
}
function bKanban() {
  const T3 = P.data.task('t103'), T4 = P.data.task('t104'), T7 = P.data.task('t107'), T8 = P.data.task('t108');
  const legend = [['Key + priority — identifies the task at a glance', 'المفتاح + الأولوية — لتعريف المهمة بنظرة'], ['Title — up to two lines, then clamp', 'العنوان — سطران كحد أقصى ثم اقتطاع'], ['Tags — at most three, rest in the detail view', 'الوسوم — ثلاثة كحد أقصى والباقي في التفاصيل'], ['Progress — checklist ratio, only when a checklist exists', 'التقدم — نسبة قائمة المراجعة عند وجودها'], ['Meta — due date (red when overdue), comments, files', 'البيانات — الاستحقاق (أحمر عند التأخر) والتعليقات والملفات'], ['Assignees — up to three avatars, dashed circle if none', 'المسؤولون — حتى ثلاث صور ودائرة متقطعة عند عدم التعيين']];
  return `<div class="grid g-main"><div class="column" style="max-width:360px">${kcard(T3, { pins: true })}</div>
      <div class="card"><div class="h3">${S('Anatomy', 'التشريح')}</div><ol class="ds-legend-list">${legend.map(([en, ar], i) => `<li><span class="ds-pin" aria-hidden="true">${i + 1}</span><span>${S(en, ar)}</span></li>`).join('')}</ol><p class="hint" style="margin:10px 0 0">${S('Status is expressed by the column, never repeated on the card. The kebab opens a “Move to…” menu so drag-and-drop always has a keyboard alternative.', 'الحالة يعبّر عنها العمود ولا تتكرر على البطاقة. زر النقاط يفتح قائمة «نقل إلى…» ليكون للسحب بديل لوحة مفاتيح دائمًا.')}</p></div></div>
    ${dsSub('Variants', 'الأنواع')}<div class="board" style="grid-auto-columns:minmax(260px,1fr)"><div class="column"><div class="column-head"><span>${S('Blocked', 'معطلة')}</span>${P.ui.badge('1', 'red')}</div>${kcard(T4)}</div><div class="column"><div class="column-head"><span>${S('Overdue', 'متأخرة')}</span>${P.ui.badge('1', 'amber')}</div>${kcard(T8)}</div><div class="column"><div class="column-head"><span>${S('Dragging', 'قيد السحب')}</span></div>${kcard(T7, { cls: 'dragging' })}</div><div class="column drop"><div class="column-head"><span>${S('Drop target', 'هدف الإفلات')}</span></div><div class="muted" style="text-align:center;padding:24px 8px;font-size:var(--fs-sm)">${S('Dashed brand outline while a card hovers', 'حد متقطع أزرق أثناء مرور البطاقة')}</div></div></div>`;
}

/* ---------- 20. Calendar grid ---------- */
function bCalendar() {
  const ws = weekStart(), first = '2026-12-01', last = 31;
  const offset = (toDt(first).getUTCDay() - ws + 7) % 7, start = addDays(first, -offset), rows = Math.ceil((offset + last) / 7);
  const ev = {};
  const push = (d, label, c) => { (ev[d] = ev[d] || []).push([label, c]); };
  P.data.tasks.forEach((t) => t.due && push(t.due, t.key, P.data.statusMeta[t.status].c));
  P.data.milestones.forEach((m) => push(m.due, '◆ ' + P.tt(m.name), 'violet'));
  P.data.leave.forEach((l) => { for (let d = l.from; d <= l.to; d = addDays(d, 1)) push(d, T('Leave', 'إجازة'), 'teal'); });
  const dows = Array.from({ length: 7 }, (_, i) => fmtD(addDays('2026-12-06', (ws + i) % 7), { weekday: 'short' }));
  let cells = '';
  for (let r = 0; r < rows; r++) {
    cells += '<div role="row" style="display:contents">';
    for (let c = 0; c < 7; c++) {
      const d = addDays(start, r * 7 + c), p = parseISO(d), out = p.m !== 11, list = ev[d] || [];
      cells += `<div role="gridcell" class="day${out ? ' out' : ''}${d === todayISO() ? ' today' : ''}" tabindex="-1" aria-label="${esc(fmtD(d, { dateStyle: 'full' }))}${list.length ? ', ' + list.length + ' ' + T('items', 'عناصر') : ''}"><span class="ds-dnum">${esc(P.fmt.num(p.d))}</span>${list.slice(0, 2).map(([l, cc]) => `<span class="ds-ev" style="--c:var(--${cc});--cb:var(--${cc}-bg)" title="${esc(l)}">${esc(l)}</span>`).join('')}${list.length > 2 ? `<span class="muted ds-more">+${P.fmt.num(list.length - 2)}</span>` : ''}</div>`;
    }
    cells += '</div>';
  }
  return `<div class="card"><div class="row between wrap" style="margin-bottom:12px"><div class="h3">${esc(fmtD(first, { month: 'long', year: 'numeric' }))}</div><div class="row">${P.ui.iconBtn('chevLeft', T('Previous month', 'الشهر السابق')).replace('<svg', '<svg class="flip"')}${P.ui.iconBtn('chevRight', T('Next month', 'الشهر التالي')).replace('<svg', '<svg class="flip"')}</div></div>
      <div class="ds-calwrap"><div class="cal" role="grid" aria-label="${esc(fmtD(first, { month: 'long', year: 'numeric' }))}"><div role="row" style="display:contents">${dows.map((d) => `<div class="dow" role="columnheader">${esc(d)}</div>`).join('')}</div>${cells}</div></div>
      <div class="row wrap" style="margin-top:12px;gap:14px"><span class="muted"><i class="ds-lg-dot" style="background:var(--today-dot,var(--surface-inv))"></i> ${S('Today (ink fill)', 'اليوم (تعبئة سوداء)')}</span><span class="muted"><i class="ds-lg-dot" style="background:var(--violet)"></i> ${S('Milestone', 'معلم')}</span><span class="muted"><i class="ds-lg-dot" style="background:var(--teal)"></i> ${S('Leave', 'إجازة')}</span><span class="muted"><i class="ds-lg-dot" style="background:var(--blue)"></i> ${S('Task due (colored by status)', 'استحقاق مهمة (بلون الحالة)')}</span></div></div>`;
}

/* ---------- 21. Charts ---------- */
function bCharts() {
  const days = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((d) => fmtD(d, { weekday: 'short' }));
  const reach = P.data.socialMetrics.reach, prev = reach.map((v) => Math.round(v * 0.76));
  const weeks = P.data.weeks.map((w) => P.tt(w));
  const wl = P.data.workload.find((w) => w.user === 'u2').weeks.map((w) => Math.round(w[1] / 60));
  const stacked = [[6, 3, 1], [8, 4, 0], [5, 6, 2], [9, 2, 1]];
  const tk = P.data.tasks, cnt = (f) => tk.filter(f).length;
  const parts = [{ label: T('Completed', 'مكتملة'), value: cnt((t) => t.status === 'Completed'), color: 'var(--green)' }, { label: T('In progress', 'قيد التنفيذ'), value: cnt((t) => ['In Progress', 'Submitted'].includes(t.status)), color: 'var(--brand)' }, { label: T('Review / approval', 'مراجعة / موافقة'), value: cnt((t) => ['In Review', 'Pending Approval', 'Changes Requested'].includes(t.status)), color: 'var(--violet)' }, { label: T('Blocked', 'معطلة'), value: cnt((t) => t.status === 'Blocked'), color: 'var(--red)' }, { label: T('To do / backlog', 'للتنفيذ / متأخرات'), value: cnt((t) => ['To Do', 'Backlog'].includes(t.status)), color: 'var(--faint)' }];
  const fig = (title, svg, foot = '', data = '') => `<figure class="card ds-fig"><figcaption class="h3">${title}</figcaption><div style="margin-top:12px">${svg}</div>${foot}${data}</figure>`;
  const dtab = (head, rowsH) => `<details class="ds-data"><summary>${S('View data as table', 'عرض البيانات كجدول')}</summary><table class="table"><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rowsH.map((r) => `<tr>${r.map((c, i) => (i ? `<td class="num">${esc(c)}</td>` : `<th scope="row" style="font-weight:500;color:var(--ink)">${esc(c)}</th>`)).join('')}</tr>`).join('')}</tbody></table></details>`;
  return `<div class="grid g2">
    ${fig(S('Line — social reach, last 7 days', 'خطي — الوصول الاجتماعي آخر 7 أيام'), P.chart.line(reach, { labels: days, compare: prev, dots: false }), P.chart.legend([{ label: T('This week', 'هذا الأسبوع'), color: 'var(--brand)' }, { label: T('Previous week', 'الأسبوع السابق'), color: 'var(--ink)' }]), dtab([T('Day', 'اليوم'), T('This week', 'هذا الأسبوع'), T('Previous', 'السابق')], days.map((d, i) => [d, P.fmt.num(reach[i]), P.fmt.num(prev[i])])))}
    ${fig(S('Bar — assigned hours per week (Sarah)', 'أعمدة — الساعات المعيّنة أسبوعيًا (سارة)'), P.chart.bars(wl, { labels: weeks, highlight: 1, showValues: true }), `<p class="hint" style="margin:8px 0 0">${S('One highlighted bar (brand) against muted ink bars to direct attention.', 'عمود واحد مميّز (أزرق) مقابل أعمدة رمادية لتوجيه الانتباه.')}</p>`)}
    ${fig(S('Stacked bar — tasks per week', 'أعمدة مكدّسة — المهام أسبوعيًا'), P.chart.bars(stacked, { labels: weeks, colors: ['var(--brand)', 'var(--ink)', 'var(--faint)'] }), P.chart.legend([{ label: T('Done', 'مكتملة'), color: 'var(--brand)' }, { label: T('In progress', 'قيد التنفيذ'), color: 'var(--ink)' }, { label: T('Blocked', 'معطلة'), color: 'var(--faint)' }]))}
    ${fig(S('Donut — task status mix', 'دائري — توزيع حالات المهام'), `<div class="row wrap" style="gap:24px;justify-content:center">${P.chart.donut(parts, { center: { value: P.fmt.num(tk.length), label: T('tasks', 'مهمة') } })}${P.chart.legend(parts)}</div>`)}</div>
    ${dsSub('Sparklines', 'المخططات المصغّرة')}<div class="card"><div class="row wrap" style="gap:28px">${[[T('Reach', 'الوصول'), reach, 'var(--brand)'], [T('Engagement', 'التفاعل'), P.data.socialMetrics.engagement, 'var(--ink)'], [T('Failures', 'الإخفاقات'), [1, 0, 2, 1, 1, 3, 4], 'var(--red)']].map(([l, v, c]) => `<div class="col" style="gap:4px"><span class="muted" style="font-size:var(--fs-sm)">${esc(l)}</span>${P.chart.spark(v, { color: c, w: 140, h: 36, label: l })}</div>`).join('')}</div></div>
    <div class="banner info" style="margin-top:16px">${P.icon('info', 16)}<div><b>${S('Chart rules', 'قواعد المخططات')}</b><div>${S('Primary series = --brand, comparison = --ink (dashed), grid = --line. At most five series. Label directly or with a legend, never color alone. Always provide a data table or text summary. In RTL the time axis and y-axis mirror.', 'السلسلة الأساسية = --brand والمقارنة = --ink (متقطعة) والشبكة = --line. خمس سلاسل كحد أقصى. سمِّ مباشرة أو بمفتاح وليس باللون وحده. وفّر جدول بيانات أو ملخصًا نصيًا دائمًا. في RTL ينعكس محور الزمن والمحور الرأسي.')}</div></div></div>
    <p class="hint">${S('Helpers: PLAN.chart.line / bars / donut / spark / legend return SVG strings.', 'الدوال: PLAN.chart.line / bars / donut / spark / legend تُرجع نصوص SVG.')}</p>`;
}

/* ---------- 22. Keyboard & accessibility ---------- */
function bA11y() {
  const K = (...k) => k.map((x) => `<kbd class="kbd">${x}</kbd>`).join(' ');
  const rows = [
    [S('Select / Multi-select', 'القائمة المنسدلة / المتعددة'), `${K('↑', '↓')} ${K('Home', 'End')} ${K('Enter', 'Space')} ${K('Esc')} ${S('+ type to jump', '+ اكتب للقفز')}`],
    [S('Combobox, Time, Tags', 'مربع البحث والوقت والوسوم'), `${S('Type to filter', 'اكتب للتصفية')} ${K('↓')} ${S('opens', 'يفتح')} · ${K('Enter')} ${S('picks', 'يختار')} · ${K('Esc')} ${S('closes', 'يغلق')} · ${K('Backspace')} ${S('removes last tag', 'يحذف آخر وسم')}`],
    [S('Calendar', 'التقويم'), `${K('←', '→')} ${S('day', 'يوم')} · ${K('↑', '↓')} ${S('week', 'أسبوع')} · ${K('PgUp', 'PgDn')} ${S('month', 'شهر')} · ${K('Shift', 'PgUp')} ${S('year', 'سنة')} · ${K('Home', 'End')} ${S('week edges', 'حدود الأسبوع')}`],
    [S('Slider, Rating, Color', 'الشريط والتقييم واللون'), `${K('←', '→')} ${K('↑', '↓')} ${K('Home', 'End')} ${S('(mirrored in RTL)', '(معكوسة في RTL)')} · ${K('PgUp', 'PgDn')} ${S('step ×10 (slider)', 'خطوة ×10 (الشريط)')}`],
    [S('Rich text', 'النص المنسّق'), `${K('Ctrl', 'B')} ${K('Ctrl', 'I')} · ${K('@')} ${S('then', 'ثم')} ${K('↑', '↓', 'Enter')} · ${S('toolbar: arrows move, Tab leaves', 'الشريط: الأسهم تنقل وTab يغادر')}`],
    [S('One-time code', 'رمز لمرة واحدة'), `${S('Digits advance automatically', 'تتقدم الأرقام تلقائيًا')} · ${K('Backspace')} ${S('goes back', 'يرجع')} · ${S('paste fills all cells', 'اللصق يملأ كل الخانات')}`],
    [S('Modal, drawer, popover', 'النافذة والدرج والقائمة'), `${K('Tab')} ${S('stays inside', 'يبقى بالداخل')} · ${K('Esc')} ${S('closes and returns focus to the trigger', 'يغلق ويعيد التركيز للزر')}`],
    [S('Tabs', 'التبويبات'), `${K('←', '→')} ${S('move and activate', 'تنقل وتفعّل')} · ${K('Home', 'End')} · ${S('only the active tab is in the Tab order', 'التبويب النشط فقط ضمن ترتيب Tab')}`],
  ];
  return `<div class="card"><div class="list">${rows.map(([a, b]) => `<div class="list-item ds-key-row"><div class="ds-key-l">${a}</div><div class="ds-key-r">${b}</div></div>`).join('')}</div></div>
    ${dsSub('Baseline requirements (WCAG 2.2 AA)', 'المتطلبات الأساسية (WCAG 2.2 AA)')}
    <div class="grid g2"><div class="card inset"><ul class="ds-ul">${[['Visible focus on every interactive element (--focus ring, 3px).', 'تركيز ظاهر على كل عنصر تفاعلي (حلقة --focus بسماكة 3px).'], ['Text contrast 4.5:1, large text and UI 3:1 (see the contrast table above).', 'تباين النص 4.5:1 والنص الكبير وعناصر الواجهة 3:1 (راجع جدول التباين).'], ['Status is never color alone: text, icon or shape accompanies it.', 'الحالة ليست باللون وحده: يصاحبها نص أو أيقونة أو شكل.'], ['Targets at least 24×24 CSS px; buttons are 30–46px tall.', 'أهداف لا تقل عن 24×24 بكسل؛ الأزرار بارتفاع 30–46px.']].map(([en, ar]) => `<li>${S(en, ar)}</li>`).join('')}</ul></div>
      <div class="card inset"><ul class="ds-ul">${[['Errors: summary with role="alert", links to fields, focus moves to the first invalid field, aria-invalid + aria-describedby on each.', 'الأخطاء: ملخص بدور alert وروابط للحقول وينتقل التركيز لأول حقل غير صالح مع aria-invalid وaria-describedby.'], ['Async updates announce through aria-live regions (toasts, upload status, tag add/remove).', 'التحديثات غير المتزامنة تُعلَن عبر مناطق aria-live (التنبيهات وحالة الرفع وإضافة/حذف الوسوم).'], ['prefers-reduced-motion disables animations; nothing relies on motion.', 'يلغي prefers-reduced-motion الحركات ولا شيء يعتمد عليها.'], ['Drag-and-drop always has a menu or keyboard alternative.', 'للسحب والإفلات بديل قائمة أو لوحة مفاتيح دائمًا.']].map(([en, ar]) => `<li>${S(en, ar)}</li>`).join('')}</ul></div></div>`;
}

/* ---------- 23. RTL notes ---------- */
function bRtl() {
  return `<div class="grid g2"><div class="card"><ul class="ds-ul">${[['Use logical CSS: margin-inline-start, padding-inline, inset-inline-end, text-align:start. Never left/right.', 'استخدم CSS المنطقي: margin-inline-start وpadding-inline وinset-inline-end وtext-align:start. لا left/right أبدًا.'], ['Directional icons (arrows, chevrons, send, back) get class “flip”. Symmetric icons never flip.', 'الأيقونات الاتجاهية (الأسهم والأقواس وإرسال ورجوع) تأخذ الصنف flip. المتماثلة لا تنعكس.'], ['Numbers, dates and money format through PLAN.fmt, so Arabic gets Arabic-Indic digits and the Saturday week start. Inputs accept both digit sets.', 'الأرقام والتواريخ والمبالغ تُنسَّق عبر PLAN.fmt فتحصل العربية على الأرقام الهندية وبداية الأسبوع السبت. تقبل الحقول مجموعتي الأرقام.'], ['Keep LTR islands LTR: keys (WEB-103), emails, URLs, hex and code. Use dir="ltr" or <bdi> inside Arabic text.', 'أبقِ الجزر LTR كما هي: المفاتيح (WEB-103) والبريد والروابط وhex والأكواد. استخدم dir="ltr" أو <bdi> داخل النص العربي.']].map(([en, ar]) => `<li>${S(en, ar)}</li>`).join('')}</ul></div>
    <div class="card"><ul class="ds-ul">${[['Arrow keys on sliders, ratings, swatches and calendars are mirrored: ← increases in RTL.', 'مفاتيح الأسهم في الشريط والتقييم والألوان والتقويم تنعكس: ← تزيد في RTL.'], ['Progress bars fill from the inline-start; charts mirror the time axis and move the y-axis labels to the right.', 'أشرطة التقدم تمتلئ من بداية السطر والمخططات تعكس محور الزمن وتنقل تسميات المحور الرأسي لليمين.'], ['Drawers slide from the inline-end edge; toasts sit at inline-end; the sidebar is inline-start.', 'الأدراج تنزلق من نهاية السطر والتنبيهات عند النهاية والشريط الجانبي في البداية.'], ['Test every screen in AR + dark. Text can be 20–30% longer in either language: never fix widths on labels.', 'اختبر كل شاشة بالعربية والوضع الداكن. قد يطول النص 20–30٪ في أي لغة: لا تثبّت عرض التسميات.']].map(([en, ar]) => `<li>${S(en, ar)}</li>`).join('')}</ul></div></div>
    ${dsSub('Live examples', 'أمثلة حية')}<div class="card"><div class="row wrap" style="gap:28px"><div><div class="eyebrow">${S('Flip vs fixed', 'انعكاس مقابل ثابت')}</div><div class="row" style="gap:12px;margin-top:8px">${P.icon('arrowRight', 22, 'class="flip"')}${P.icon('chevRight', 22, 'class="flip"')}${P.icon('check', 22)}${P.icon('clock', 22)}</div></div>
      <div><div class="eyebrow">${S('Mixed text', 'نص مختلط')}</div><div style="margin-top:8px">${S('Task', 'المهمة')} <bdi class="mono">WEB-103</bdi> ${S('assigned to', 'أُسندت إلى')} <bdi>Sarah Lee</bdi></div></div>
      <div><div class="eyebrow">${S('Locale numbers', 'أرقام حسب اللغة')}</div><div class="num" style="margin-top:8px">${esc(P.fmt.num(1234567.89))} · ${esc(P.fmt.pct(0.42))} · ${esc(P.fmt.money(2500, 'EGP'))}</div></div>
      <div style="min-width:200px"><div class="eyebrow">${S('Progress direction', 'اتجاه التقدم')}</div><div style="margin-top:12px">${P.ui.progress(0.6, true)}</div></div></div></div>`;
}

/* ---------- section registry ---------- */
const SECS = [
  { id: 'brand', title: ['Brand & principles', 'الهوية والمبادئ'], desc: ['The visual and behavioural principles every screen follows.', 'المبادئ البصرية والسلوكية التي تتبعها كل شاشة.'], rules: [['One ink-black primary action per view; brand blue marks meaning (links, focus, selection), never decoration.', 'إجراء أساسي واحد بالأسود في كل شاشة، والأزرق يدل على المعنى (روابط وتركيز وتحديد) وليس للزينة.'], ['Calm by default: generous space, thin dividers, large radii.', 'هادئ افتراضيًا: مساحات واسعة وفواصل رفيعة وزوايا كبيرة.']], body: bBrand },
  { id: 'color', title: ['Color tokens', 'رموز الألوان'], desc: ['Every color is a CSS variable that changes with the theme. Never hard-code a hex in a component.', 'كل لون متغير CSS يتغير مع المظهر. لا تكتب قيمة hex ثابتة داخل أي مكوّن.'], rules: [['--surface for cards, --surface-2 for inputs and raised items, --surface-3 for inset areas and hover.', '--surface للبطاقات و--surface-2 للحقول والعناصر المرتفعة و--surface-3 للمناطق الغائرة والتمرير.'], ['Status colors come in pairs: text on its -bg tint. Do not mix pairs.', 'ألوان الحالة أزواج: النص على خلفيته -bg. لا تخلط الأزواج.']], body: bColor },
  { id: 'type', title: ['Typography scale', 'سلّم الخطوط'], desc: ['Inter for Latin, IBM Plex Sans Arabic for Arabic, JetBrains Mono for keys and code.', 'Inter للاتينية وIBM Plex Sans Arabic للعربية وJetBrains Mono للمفاتيح والأكواد.'], rules: [['One h1 per page (28px). Card titles use h2/h3 styles, not bigger sizes.', 'عنوان h1 واحد لكل صفحة (28px). عناوين البطاقات بأنماط h2/h3 وليس بأحجام أكبر.'], ['Use tabular numerals (.num) for any number that is compared or summed.', 'استخدم الأرقام المتجانسة (.num) لأي رقم يُقارَن أو يُجمَع.']], body: bType },
  { id: 'space', title: ['Spacing, radii, shadows', 'المسافات والزوايا والظلال'], desc: ['A compact set of steps keeps layouts consistent and easy to implement.', 'مجموعة صغيرة من الخطوات تحافظ على اتساق التخطيط وسهولة التنفيذ.'], rules: [['Bigger container, bigger radius: inputs 12, cards 22, shell 28, pills for buttons and chips.', 'كلما كبرت الحاوية كبر نصف القطر: الحقول 12 والبطاقات 22 والإطار 28 والأزرار والشرائح حبّات.'], ['Shadows only for elevation: raised cards, then floating overlays.', 'الظلال للارتفاع فقط: بطاقات مرتفعة ثم طبقات عائمة.']], body: bSpace },
  { id: 'icons', title: ['Icons', 'الأيقونات'], desc: ['A single stroke icon set (PLAN.icons). Add new ones to PLAN.icons, never inline ad-hoc SVG.', 'مجموعة أيقونات خطية واحدة (PLAN.icons). أضف الجديد إليها ولا تضع SVG عشوائيًا.'], rules: [['Icon-only buttons need an aria-label; icons next to text are decorative (aria-hidden).', 'أزرار الأيقونة فقط تحتاج aria-label، والأيقونات بجانب النص زخرفية (aria-hidden).'], ['Mirror directional icons in RTL with the flip class.', 'اعكس الأيقونات الاتجاهية في RTL بالصنف flip.']], body: bIcons },
  { id: 'buttons', title: ['Buttons', 'الأزرار'], desc: ['Pill-shaped actions. The variant states importance, the size states density.', 'إجراءات على شكل حبّة. النوع يحدد الأهمية والحجم يحدد الكثافة.'], rules: [['Dark = the one primary action. Secondary = other actions. Ghost = tertiary and toolbars. Danger = destructive only.', 'الأسود = الإجراء الأساسي الوحيد. الثانوي = بقية الإجراءات. الشفاف = الثالثي وأشرطة الأدوات. الخطر = الهدّام فقط.'], ['While saving, keep the label, show a spinner and set aria-busy. Disable instead of hiding unavailable actions.', 'أثناء الحفظ أبقِ النص وأظهر مؤشر التحميل مع aria-busy. عطّل الإجراء غير المتاح بدل إخفائه.']], body: bButtons },
  { id: 'chips', title: ['Segmented, chips, tags, badges', 'المقسّم والشرائح والوسوم والشارات'], desc: ['Four compact patterns with different jobs; do not swap them.', 'أربعة أنماط مدمجة بوظائف مختلفة؛ لا تستبدل بعضها ببعض.'], rules: [['Segmented = switch the view. Chip = toggle a filter. Tag = user label. Badge = read-only status.', 'المقسّم = تبديل العرض. الشريحة = تبديل مرشح. الوسم = تسمية المستخدم. الشارة = حالة للقراءة فقط.'], ['Statuses always come from PLAN.ui.status; priorities from PLAN.ui.priority.', 'الحالات من PLAN.ui.status دائمًا والأولويات من PLAN.ui.priority.']], body: bChips },
  { id: 'avatars', title: ['Avatars & groups', 'الصور الرمزية والمجموعات'], desc: ['People are shown by initials on their own color, with the name as a label.', 'يُعرض الأشخاص بالأحرف الأولى على لون خاص بهم مع الاسم كتسمية.'], rules: [['Show 3–4 avatars then +N. Hover/focus reveals the name; never rely on the avatar alone for identity in lists.', 'اعرض 3–4 صور ثم +N. التمرير/التركيز يكشف الاسم ولا تعتمد على الصورة وحدها لتعريف الشخص في القوائم.']], body: bAvatars },
  { id: 'progress', title: ['Progress bars & rings', 'أشرطة وحلقات التقدم'], desc: ['Show completion of a known amount of work.', 'لعرض إنجاز كمية معروفة من العمل.'], rules: [['Ink bar by default, brand when it is the focus of the page. Color (green/amber/red) only for budget or risk thresholds.', 'شريط أسود افتراضيًا وأزرق عندما يكون محور الصفحة. الألوان (أخضر/كهرماني/أحمر) لحدود الميزانية أو المخاطر فقط.'], ['Always pair with a number; expose role="progressbar" with aria-valuenow.', 'اقرنه برقم دائمًا واعرض role="progressbar" مع aria-valuenow.']], body: bProgress },
  { id: 'controls', title: ['Form controls', 'عناصر النماذج'], desc: ['Custom controls built on semantic roles. Each is shown default, filled, invalid and disabled.', 'عناصر مخصصة مبنية على أدوار دلالية. كل عنصر معروض بحالات: افتراضي ومعبّأ وغير صالح ومعطّل.'], rules: [['Pick by data shape: few options → select/radio, many records → combobox, dates → date family, free labels → tags.', 'اختر حسب شكل البيانات: خيارات قليلة → قائمة/أزرار اختيار، سجلات كثيرة → مربع بحث، تواريخ → عائلة التاريخ، وسوم حرة → الوسوم.'], ['Every control needs a visible label, a hint only when it adds information, and an error that says how to fix it.', 'كل عنصر يحتاج تسمية ظاهرة وتلميحًا عند الحاجة فقط ورسالة خطأ تشرح كيف يُصلح.']], body: bControls },
  { id: 'form', title: ['Full form example', 'مثال نموذج كامل'], desc: ['A realistic “Create task” form that combines the controls with validation on submit.', 'نموذج «إنشاء مهمة» واقعي يجمع العناصر مع التحقق عند الإرسال.'], rules: [['Validate on submit, then live as the user fixes. Show an error summary (role=alert) and move focus to the first invalid field.', 'تحقق عند الإرسال ثم مباشرة أثناء الإصلاح. اعرض ملخص أخطاء (role=alert) وانقل التركيز لأول حقل غير صالح.'], ['Mark required fields with *, keep the submit button enabled so users can learn what is missing.', 'علّم الحقول المطلوبة بـ * وأبقِ زر الإرسال مفعّلًا ليعرف المستخدم ما ينقصه.']], body: bForm },
  { id: 'tables', title: ['Tables', 'الجداول'], desc: ['Dense, scannable lists of records with sorting, selection and cursor pagination.', 'قوائم سجلات كثيفة وسهلة المسح مع ترتيب وتحديد وترقيم بالمؤشر.'], rules: [['Sortable headers are buttons with aria-sort. A bulk action bar replaces the toolbar while rows are selected.', 'ترويسات الترتيب أزرار مع aria-sort. يحل شريط الإجراءات الجماعية محل شريط الأدوات عند تحديد صفوف.'], ['Prefer “Load more” (cursor) to page numbers for live data; keep the header sticky in long tables.', 'فضّل «عرض المزيد» (المؤشر) على أرقام الصفحات للبيانات الحية وثبّت الترويسة في الجداول الطويلة.']], body: bTables },
  { id: 'tabs', title: ['Tabs', 'التبويبات'], desc: ['Switch between peer views of the same object.', 'التبديل بين عروض متكافئة للكائن نفسه.'], rules: [['Tabs for content panels on one page; sub-navigation chips when each section is its own URL.', 'تبويبات للوحات المحتوى في صفحة واحدة وشرائح تنقل فرعي عندما يكون لكل قسم رابطه.'], ['Max 6 tabs; label with nouns, no icons required.', 'ستة تبويبات كحد أقصى وتسمياتها أسماء ولا حاجة لأيقونات.']], body: bTabs },
  { id: 'cards', title: ['Cards & KPI cards', 'البطاقات وبطاقات المؤشرات'], desc: ['Frosted containers that group one idea.', 'حاويات ناعمة تجمع فكرة واحدة.'], rules: [['KPI = one number, its label and a delta or trend. Red delta only when the change is bad, not merely negative.', 'المؤشر = رقم واحد وتسميته وفرق أو اتجاه. الفرق الأحمر عندما يكون التغيير سيئًا وليس فقط سالبًا.'], ['Do not nest raised cards; use inset inside a card.', 'لا تضع بطاقات مرتفعة داخل بعضها؛ استخدم الغائرة داخل البطاقة.']], body: bCards },
  { id: 'lists', title: ['Lists', 'القوائم'], desc: ['Vertical rows for people, tasks and activity.', 'صفوف رأسية للأشخاص والمهام والنشاط.'], rules: [['One primary line, one muted secondary line, trailing meta or action. Truncate with ellipsis, never wrap titles twice.', 'سطر أساسي وسطر ثانوي باهت وبيانات أو إجراء في النهاية. اقتطع بنقاط ولا تلفّ العناوين لسطرين.']], body: bLists },
  { id: 'banners', title: ['Banners', 'الأشرطة التنبيهية'], desc: ['Inline messages that stay in the page flow.', 'رسائل ضمن تدفق الصفحة.'], rules: [['Info/success are role=status; danger is role=alert. Say what happened and what to do, with one action.', 'المعلومة والنجاح role=status والخطر role=alert. اذكر ما حدث وما المطلوب مع إجراء واحد.'], ['Use toasts for transient confirmations, banners for states that persist.', 'التنبيهات العابرة لتأكيدات مؤقتة والأشرطة للحالات المستمرة.']], body: bBanners },
  { id: 'states', title: ['States', 'الحالات'], desc: ['Loading, empty, error, no access and offline for every data view.', 'التحميل والفراغ والخطأ وعدم الصلاحية وانقطاع الاتصال لكل عرض بيانات.'], rules: [['Skeletons mirror the final layout. Empty states explain and offer the next action. Errors always offer Retry.', 'الهياكل تحاكي التخطيط النهائي. الحالات الفارغة تشرح وتقترح الإجراء التالي. الأخطاء تقدّم إعادة المحاولة دائمًا.'], ['No-access explains who can grant it; it never leaks whether the object exists.', 'عدم الصلاحية يذكر من يملك المنح ولا يكشف وجود الكائن.']], body: bStates },
  { id: 'overlays', title: ['Overlays', 'الطبقات العائمة'], desc: ['Modal, drawer, confirm, toast and popover menu.', 'النافذة والدرج والتأكيد والتنبيه والقائمة المنبثقة.'], rules: [['Use the lightest overlay that works: popover → modal → drawer. Never stack more than one dialog.', 'استخدم أخف طبقة تكفي: منبثقة ← نافذة ← درج. لا تكدّس أكثر من حوار واحد.'], ['Toasts auto-dismiss after ~4 s and never carry the only copy of important information.', 'تختفي التنبيهات بعد نحو 4 ثوان ولا تحمل النسخة الوحيدة من معلومة مهمة.']], body: bOverlays },
  { id: 'kanban', title: ['Kanban card anatomy', 'تشريح بطاقة كانبان'], desc: ['The task card used on boards and sprint views.', 'بطاقة المهمة المستخدمة في اللوحات وعروض السبرنت.'], rules: [['Keep to six elements. Anything else lives in the task drawer.', 'التزم بستة عناصر. ما عدا ذلك يعيش في درج المهمة.'], ['Drag and drop is an enhancement: the Move to… menu is the accessible path.', 'السحب والإفلات تحسين: قائمة نقل إلى… هي المسار المتاح للجميع.']], body: bKanban },
  { id: 'calendar', title: ['Calendar grid', 'شبكة التقويم'], desc: ['Month grid for deadlines, milestones, leave and scheduled posts.', 'شبكة شهرية للمواعيد والمعالم والإجازات والمنشورات المجدولة.'], rules: [['Max two pills per day then “+N”. Color follows the status of the item, text always shows what it is.', 'قرصان كحد أقصى لكل يوم ثم «+N». اللون يتبع حالة العنصر والنص يوضح ماهيته دائمًا.'], ['Week starts Sunday in English and Saturday in Arabic.', 'يبدأ الأسبوع الأحد بالإنجليزية والسبت بالعربية.']], body: bCalendar },
  { id: 'charts', title: ['Chart primitives', 'عناصر المخططات'], desc: ['Inline SVG charts drawn with theme variables (PLAN.chart).', 'مخططات SVG مرسومة بمتغيرات المظهر (PLAN.chart).'], rules: [['Line for trends, bars for comparisons, stacked for composition over time, donut for a single whole (≤5 parts).', 'الخطي للاتجاهات والأعمدة للمقارنات والمكدّس للتركيب عبر الزمن والدائري لكل واحد (حتى 5 أجزاء).']], body: bCharts },
  { id: 'a11y', title: ['Keyboard & accessibility', 'لوحة المفاتيح وإمكانية الوصول'], desc: ['The interaction contract shared by every control and overlay.', 'عقد التفاعل المشترك بين كل العناصر والطبقات.'], rules: [['If it can be clicked it can be reached with Tab and activated with Enter or Space.', 'ما يمكن الضغط عليه يمكن الوصول إليه بـ Tab وتفعيله بـ Enter أو Space.']], body: bA11y },
  { id: 'rtl', title: ['RTL notes', 'ملاحظات RTL'], desc: ['Arabic is a first-class direction, not a translation layer.', 'العربية اتجاه أساسي وليست طبقة ترجمة.'], rules: [['Switch language from the top bar to verify any component live on this page.', 'بدّل اللغة من الشريط العلوي للتحقق من أي مكوّن مباشرة في هذه الصفحة.']], body: bRtl },
];

function dsSection(s, i) {
  return `<section class="ds-sec" id="ds-s-${s.id}" data-ds="${s.id}" tabindex="-1" aria-labelledby="ds-s-${s.id}-h">
    <header class="ds-sec-head"><div class="eyebrow">${pad(i + 1)} / ${SECS.length}</div><h2 class="ds-h2" id="ds-s-${s.id}-h">${S(...s.title)}</h2><p class="ds-desc">${S(...s.desc)}</p>
      <ul class="ds-rules">${s.rules.map(([en, ar]) => `<li>${P.icon('check', 14)}<span>${S(en, ar)}</span></li>`).join('')}</ul></header>${s.body()}</section>`;
}

/* ---------- page mount: all gallery interactions ---------- */
let spy = null;
function menuWire(el, close, onPick) {
  el.setAttribute('role', 'menu');
  const items = [...el.querySelectorAll('[role="menuitem"]')];
  items.forEach((b) => (b.tabIndex = -1));
  if (items[0]) items[0].focus();
  el.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement); let t = null;
    if (e.key === 'ArrowDown') t = items[(i + 1) % items.length]; else if (e.key === 'ArrowUp') t = items[(i - 1 + items.length) % items.length]; else if (e.key === 'Home') t = items[0]; else if (e.key === 'End') t = items[items.length - 1]; else if (e.key === 'Tab') { close(); return; }
    if (t) { e.preventDefault(); t.focus(); }
  });
  el.addEventListener('click', (e) => { const b = e.target.closest('[role="menuitem"]'); if (b) { close(); onPick && onPick(b.dataset.v, b); } });
}
function dsMount(root, params, query) {
  const $ = (s) => root.querySelector(s);
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* -- TOC + scrollspy -- */
  const links = [...root.querySelectorAll('.ds-toc-a')];
  const setActive = (id) => links.forEach((a) => (a.dataset.dsGo === id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
  const go = (id, smooth = true) => { const el = $('#ds-s-' + id); if (!el) return; el.scrollIntoView({ behavior: smooth && !reduce ? 'smooth' : 'auto', block: 'start' }); el.focus({ preventScroll: true }); setActive(id); P.setQuery({ s: id }); };
  P.on(root, 'click', '[data-ds-go]', (e, a) => { e.preventDefault(); go(a.dataset.dsGo); });
  P.on(root, 'click', '[data-ds-noop]', (e) => e.preventDefault());
  if (spy) spy.disconnect();
  if ('IntersectionObserver' in window) {
    spy = new IntersectionObserver((ents) => { const vis = ents.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (vis) setActive(vis.target.dataset.ds); }, { root: null, rootMargin: '-8% 0px -75% 0px', threshold: 0 });
    root.querySelectorAll('.ds-sec').forEach((s) => spy.observe(s));
  }
  setActive((query && query.s) || SECS[0].id);
  if (query && query.s) setTimeout(() => go(query.s, false), 60);
  $('#ds-top') && $('#ds-top').addEventListener('click', () => { (document.getElementById('main') || window).scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });

  /* -- copy helpers (tokens, icons) -- */
  P.on(root, 'click', '[data-copy]', (e, b) => { const v = b.dataset.copy; try { navigator.clipboard && navigator.clipboard.writeText(v); } catch (er) { /* ignore */ } P.toast(T('Copied ', 'تم نسخ ') + `<code class="mono">${esc(v)}</code>`, { icon: 'copy' }); });
  const iq = $('#ds-icon-q'); iq && iq.addEventListener('input', () => { const q = iq.value.trim().toLowerCase(); root.querySelectorAll('#ds-icons .ds-icon').forEach((b) => (b.hidden = !!q && !b.dataset.n.toLowerCase().includes(q))); });

  /* -- buttons / chips -- */
  P.on(root, 'click', '[data-ds-demo-load]', (e, b) => { if (b.getAttribute('aria-busy') === 'true') return; const h = b.innerHTML; b.setAttribute('aria-busy', 'true'); b.innerHTML = `<span class="spin" aria-hidden="true"></span>${S('Saving…', 'جارٍ الحفظ…')}`; setTimeout(() => { b.removeAttribute('aria-busy'); b.innerHTML = h; P.toast(T('Saved', 'تم الحفظ')); }, 1200); });
  P.on(root, 'click', '[data-ds-toggle]', (e, b) => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'));
  P.on(root, 'click', '#ds-chips .chip', (e, b) => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'));
  P.on(root, 'click', '[data-ds-dismiss]', (e, b) => { const bn = b.closest('.banner'); bn.remove(); P.toast(T('Banner dismissed', 'تم إغلاق الشريط')); });

  /* -- controls: change log, select-all, DST demo, upload simulation -- */
  const ctls = $('#ds-controls');
  if (ctls) {
    ctls.addEventListener('change', (e) => {
      const h = e.target.closest('.x-ctl,.x-tog'); if (!h) return;
      const nm = [...h.classList].find((c) => /^x-/.test(c) && !/^x-(ctl|tog|is-|tz)/.test(c)) || 'x-control';
      let d = e.detail; try { d = JSON.stringify(d); } catch (er) { d = String(d); }
      const log = $('#ds-log'); if (log) log.textContent = `${nm} → ${d && d.length > 140 ? d.slice(0, 140) + '…' : d}`;
    });
    const all = ctls.querySelector('#ds-checkall');
    if (all) {
      const pa = all.querySelector('[data-all]'), ch = [...all.querySelectorAll('[data-child]')];
      const sync = () => { const n = ch.filter((c) => c.checked).length; pa.checked = n === ch.length; pa.indeterminate = n > 0 && n < ch.length; };
      sync();
      all.addEventListener('change', (e) => { if (e.target === pa) { ch.forEach((c) => (c.checked = pa.checked)); pa.indeterminate = false; } sync(); });
    }
    const dst = $('#ds-dst-demo');
    const dstSet = { gap: ['2027-03-28', '01:30', 'Europe/London'], overlap: ['2027-10-31', '01:30', 'Europe/London'], ok: ['2027-03-30', '10:00', 'Europe/London'] };
    dst && dst.setLocal && dst.setLocal(...dstSet.gap);
    P.on(ctls, 'click', '[data-ds-dst]', (e, b) => { dst.setLocal(...dstSet[b.dataset.dsDst]); dst.dispatchEvent(new CustomEvent('change', { detail: dst.value, bubbles: true })); });
    P.on(ctls, 'click', '[data-ds-upload]', (e, b) => {
      const up = $('#ds-c-upload .x-upload'); const MB = 1048576;
      const f = { ok: { name: 'hero-banner.png', size: 2.4 * MB, type: 'image/png' }, big: { name: 'promo-video-final.mp4', size: 250 * MB, type: 'video/mp4' }, type: { name: 'installer.exe', size: 3 * MB, type: 'application/x-msdownload' }, virus: { name: 'eicar-test-invoice.pdf', size: 120 * 1024, type: 'application/pdf' } }[b.dataset.dsUpload];
      up.addFiles([f]);
    });
  }

  /* -- Create task form -- */
  const form = $('#ds-form');
  if (form) {
    const sum = $('#ds-form-summary'), result = $('#ds-form-result');
    let errs = [];
    const host = (f) => form.querySelector(`[data-field="${f}"] .x-ctl`);
    const nativeErr = (field, input, pair) => { let e = form.querySelector(`[data-field="${field}"] .ds-native-err`); if (pair) { if (!e) { e = document.createElement('div'); e.className = 'error-text ds-native-err'; e.id = 'ct-' + field + '-err'; input.closest('.field').append(e); } e.innerHTML = P.icon('alert', 12) + '<span>' + esc(T(pair[0], pair[1])) + '</span>'; input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', e.id); } else { if (e) e.remove(); input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); } };
    const validate = (focus) => {
      errs = [];
      const fail = (label, pair, focusFn) => errs.push({ label, msg: T(pair[0], pair[1]), focus: focusFn });
      const title = form.querySelector('#ct-title');
      if (title.value.trim().length < 3) { nativeErr('title', title, ['Enter a title of at least 3 characters', 'أدخل عنوانًا من 3 أحرف على الأقل']); fail(T('Title', 'العنوان'), ['Enter a title of at least 3 characters', 'أدخل عنوانًا من 3 أحرف على الأقل'], () => title.focus()); } else nativeErr('title', title, null);
      const req = (f, label, ok, pair) => { const h = host(f); if (!ok(h)) { h.invalidate(pair); fail(label, pair, () => h.focus()); } else h.removeAttribute('data-invalid'); };
      req('project', T('Project', 'المشروع'), (h) => !!h.value, ['Choose a project', 'اختر مشروعًا']);
      req('assignees', T('Assignees', 'المسؤولون'), (h) => h.value && h.value.length, ['Assign at least one person', 'عيّن شخصًا واحدًا على الأقل']);
      const start = host('start'), due = host('due');
      req('due', T('Due date', 'تاريخ الاستحقاق'), (h) => !!h.value, ['Pick a due date', 'اختر تاريخ الاستحقاق']);
      if (due.value && start.value && due.value < start.value) { const pair = ['Due date cannot be before the start date', 'لا يمكن أن يسبق الاستحقاق تاريخ البداية']; due.invalidate(pair); fail(T('Due date', 'تاريخ الاستحقاق'), pair, () => due.focus()); }
      const cb = form.querySelector('#ds-confirm'), cbi = cb.querySelector('input');
      if (!cbi.checked) { const pair = ['Confirm the acceptance criteria', 'أكّد معايير القبول']; cb.setAttribute('data-error', JSON.stringify(pair)); cb.setAttribute('data-invalid', 'true'); fail(T('Acceptance criteria', 'معايير القبول'), pair, () => cbi.focus()); } else cb.removeAttribute('data-invalid');
      sum.innerHTML = errs.length ? `<div class="banner danger" role="alert" style="margin-bottom:16px">${P.icon('alert', 18)}<div><b>${esc(T(`Fix ${errs.length} problem${errs.length > 1 ? 's' : ''} before creating the task`, `أصلح ${P.fmt.num(errs.length)} ${errs.length > 2 && errs.length < 11 ? 'مشكلات' : 'مشكلة'} قبل إنشاء المهمة`))}</b><ul class="ds-err-list">${errs.map((er, i) => `<li><a href="#/components" data-ds-fix="${i}">${esc(er.label)}: ${esc(er.msg)}</a></li>`).join('')}</ul></div></div>` : '';
      if (errs.length && focus) errs[0].focus();
      return !errs.length;
    };
    P.on(form, 'click', '[data-ds-fix]', (e, a) => { e.preventDefault(); errs[+a.dataset.dsFix].focus(); });
    const live = () => { if (sum.firstChild) validate(false); };
    form.addEventListener('change', live); form.querySelector('#ct-title').addEventListener('input', live);
    form.addEventListener('submit', (e) => {
      e.preventDefault(); result.innerHTML = '';
      if (!validate(true)) return;
      const btn = $('#ds-form-submit'); btn.disabled = true; btn.setAttribute('aria-busy', 'true'); const h = btn.innerHTML; btn.innerHTML = `<span class="spin" aria-hidden="true"></span><span>${S('Creating…', 'جارٍ الإنشاء…')}</span>`;
      setTimeout(() => {
        btn.disabled = false; btn.removeAttribute('aria-busy'); btn.innerHTML = h;
        const payload = {}; new FormData(form).forEach((v, k) => { payload[k] = typeof v === 'string' ? v : v.name; });
        result.innerHTML = `<div class="banner success" role="status" style="margin-top:16px">${P.icon('check', 18)}<div style="flex:1;min-width:0"><b>${S('Task created', 'تم إنشاء المهمة')}</b><div>${S('This is the payload the form would submit (hidden inputs named by data-name):', 'هذه البيانات التي سيرسلها النموذج (الحقول المخفية بأسماء data-name):')}</div><pre class="ds-payload mono" dir="ltr">${esc(JSON.stringify(payload, null, 2))}</pre></div></div>`;
        P.toast(T('Task created', 'تم إنشاء المهمة'));
      }, 900);
    });
    $('#ds-form-reset').addEventListener('click', () => { P.setQuery({ s: 'form' }); P.render(); });
  }

  /* -- Table: sort, select, bulk bar, sticky header, cursor pagination -- */
  const tw = $('#ds-tw');
  if (tw) {
    let data = P.data.tasks.slice(); const sel = new Set(); const stt = { key: 'due', dir: 'asc', shown: 6 };
    const rank = { Low: 0, Normal: 1, High: 2, Urgent: 3 };
    const cols = [['key', T('Key', 'المفتاح')], ['title', T('Title', 'العنوان')], ['status', T('Status', 'الحالة')], ['priority', T('Priority', 'الأولوية')], ['assignees', T('Assignees', 'المسؤولون'), false], ['due', T('Due', 'الاستحقاق')]];
    const val = (t, k) => (k === 'key' ? t.key : k === 'title' ? P.tt(t.title) : k === 'status' ? P.data.taskStates.indexOf(t.status) : k === 'priority' ? rank[t.priority] : t.due || '');
    const sorted = () => data.slice().sort((a, b) => { const x = val(a, stt.key), y = val(b, stt.key); if (stt.key === 'due') { if (!x && y) return 1; if (x && !y) return -1; } const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), P.state.lang); return stt.dir === 'asc' ? c : -c; });
    const pager = $('#ds-pager'), bulk = $('#ds-bulk'), tbar = $('#ds-tbar');
    const visible = () => sorted().slice(0, stt.shown);
    const draw = () => {
      const rows = visible();
      tw.innerHTML = `<table class="table ds-table"><caption class="sr-only">${S('Tasks, sortable', 'المهام قابلة للترتيب')}</caption><thead><tr><th scope="col" class="ds-cb"><label class="x-check"><input type="checkbox" data-all aria-label="${esc(T('Select all rows', 'تحديد كل الصفوف'))}"></label></th>${cols.map((c) => (c[2] === false ? `<th scope="col">${c[1]}</th>` : `<th scope="col" aria-sort="${stt.key === c[0] ? (stt.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="ds-sortbtn" data-sort="${c[0]}">${c[1]}${P.icon(stt.key === c[0] ? (stt.dir === 'asc' ? 'sortAsc' : 'sortDesc') : 'sortBoth', 14)}</button></th>`)).join('')}</tr></thead><tbody>${rows.map((t) => `<tr data-id="${t.id}"${sel.has(t.id) ? ' class="is-sel"' : ''}><td class="ds-cb"><label class="x-check"><input type="checkbox" data-row="${t.id}"${sel.has(t.id) ? ' checked' : ''} aria-label="${esc(T('Select ', 'تحديد ') + t.key)}"></label></td><td class="mono">${t.key}</td><td style="min-width:200px">${esc(P.tt(t.title))}</td><td>${P.ui.status(t.status)}</td><td>${P.ui.priority(t.priority)}</td><td>${t.assignees.length ? P.ui.avatars(t.assignees, 'sm', 3) : '<span class="muted">—</span>'}</td><td class="num" style="white-space:nowrap${t.due && t.due < '2026-12-10' && t.status !== 'Completed' ? ';color:var(--red)' : ''}">${t.due ? esc(P.fmt.date(t.due)) : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table>`;
      P.enhance(tw);
      $('#ds-tcount').textContent = `· ${P.fmt.num(Math.min(stt.shown, data.length))} / ${P.fmt.num(data.length)}`;
      pager.innerHTML = `<span class="muted" role="status">${esc(T(`Showing ${Math.min(stt.shown, data.length)} of ${data.length}`, `عرض ${P.fmt.num(Math.min(stt.shown, data.length))} من ${P.fmt.num(data.length)}`))}</span>${stt.shown < data.length ? `<button class="btn btn-sm" data-more>${S('Load more', 'عرض المزيد')}</button>` : `<span class="muted">${S('You have reached the end', 'وصلت إلى النهاية')}</span>`}`;
      upd();
    };
    const upd = () => {
      const rows = visible(), n = rows.filter((t) => sel.has(t.id)).length, tot = sel.size;
      tw.querySelectorAll('tbody tr').forEach((tr) => tr.classList.toggle('is-sel', sel.has(tr.dataset.id)));
      const a = tw.querySelector('[data-all]'); if (a) { a.checked = rows.length > 0 && n === rows.length; a.indeterminate = n > 0 && n < rows.length; }
      bulk.hidden = tot === 0; tbar.hidden = tot !== 0; $('#ds-bulk-n').textContent = P.fmt.num(tot);
    };
    tw.addEventListener('click', (e) => {
      const s = e.target.closest('[data-sort]'); if (!s) return;
      const k = s.dataset.sort; if (stt.key === k) stt.dir = stt.dir === 'asc' ? 'desc' : 'asc'; else { stt.key = k; stt.dir = 'asc'; }
      draw(); tw.querySelector(`[data-sort="${k}"]`).focus();
    });
    tw.addEventListener('change', (e) => {
      const i = e.target; if (!i.matches || !i.matches('input')) return;
      if (i.hasAttribute('data-all')) { const rows = visible(); rows.forEach((t) => (i.checked ? sel.add(t.id) : sel.delete(t.id))); tw.querySelectorAll('[data-row]').forEach((c) => (c.checked = i.checked)); }
      else if (i.dataset.row) { i.checked ? sel.add(i.dataset.row) : sel.delete(i.dataset.row); }
      upd();
    });
    pager.addEventListener('click', (e) => { const b = e.target.closest('[data-more]'); if (!b) return; b.setAttribute('aria-busy', 'true'); b.innerHTML = `<span class="spin" aria-hidden="true"></span>${S('Loading…', 'جارٍ التحميل…')}`; setTimeout(() => { stt.shown += 4; draw(); const first = tw.querySelectorAll('tbody tr')[stt.shown - 4]; first && first.scrollIntoView({ block: 'nearest' }); }, 650); });
    bulk.addEventListener('click', (e) => {
      const b = e.target.closest('[data-bulk]'); if (!b) return; const a = b.dataset.bulk, n = sel.size;
      if (a === 'clear') { sel.clear(); tw.querySelectorAll('[data-row]').forEach((c) => (c.checked = false)); upd(); }
      else if (a === 'delete') P.confirm({ title: T(`Delete ${n} task${n > 1 ? 's' : ''}?`, `حذف ${P.fmt.num(n)} من المهام؟`), text: T('They will move to the trash for 30 days. Time already logged is kept.', 'ستنتقل إلى سلة المحذوفات لمدة 30 يومًا ويُحتفظ بالوقت المسجّل.'), danger: true, confirm: T('Delete', 'حذف'), onConfirm: () => { data = data.filter((t) => !sel.has(t.id)); sel.clear(); draw(); P.toast(T('Tasks deleted', 'تم حذف المهام'), { icon: 'trash' }); } });
      else P.toast(a === 'status' ? T(`Status changed for ${n} tasks`, `تم تغيير حالة ${P.fmt.num(n)} مهام`) : T(`Assigned ${n} tasks to Sarah`, `تم تعيين ${P.fmt.num(n)} مهام لسارة`));
    });
    draw();
  }

  /* -- Tabs (roving tabindex, arrows, Home/End) -- */
  const tabs = $('#ds-tabs');
  if (tabs) {
    const tb = [...tabs.querySelectorAll('[role="tab"]')];
    const act = (t, focus) => { tb.forEach((x) => { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; const p = root.querySelector('#' + x.getAttribute('aria-controls')); p && (p.hidden = !on); }); focus && t.focus(); };
    tabs.addEventListener('click', (e) => { const t = e.target.closest('[role="tab"]'); t && act(t, false); });
    tabs.addEventListener('keydown', (e) => {
      const i = tb.indexOf(document.activeElement); if (i < 0) return;
      const nx = isRtl() ? 'ArrowLeft' : 'ArrowRight', pv = isRtl() ? 'ArrowRight' : 'ArrowLeft';
      let t = null; if (e.key === nx) t = tb[(i + 1) % tb.length]; else if (e.key === pv) t = tb[(i - 1 + tb.length) % tb.length]; else if (e.key === 'Home') t = tb[0]; else if (e.key === 'End') t = tb[tb.length - 1];
      if (t) { e.preventDefault(); act(t, true); }
    });
  }

  /* -- States: retry -- */
  P.on(root, 'click', '[data-action="retry"]', (e, b) => {
    const demo = b.closest('#ds-state-demo');
    if (demo) { const sw = $('[data-state-switch="ds-state-demo"]'); sw.querySelector('[data-value="loading"]').click(); setTimeout(() => { sw.querySelector('[data-value="ready"]').click(); P.toast(T('Loaded successfully', 'تم التحميل بنجاح')); }, 900); }
    else { b.setAttribute('aria-busy', 'true'); P.toast(T('Retrying…', 'جارٍ إعادة المحاولة…'), { icon: 'refresh' }); setTimeout(() => b.removeAttribute('aria-busy'), 800); }
  });

  /* -- Overlays -- */
  const menu = (btn, items, onPick) => P.popover(btn, items.map(([v, icon, en, ar, danger]) => `<button type="button" role="menuitem" class="menu-item" data-v="${v}"${danger ? ' style="color:var(--red)"' : ''}>${P.icon(icon, 16)}${esc(T(en, ar))}</button>`).join(''), { onMount: (el, close) => menuWire(el, close, onPick) });
  P.on(root, 'click', '[data-ds-ov]', (e, b) => {
    const k = b.dataset.dsOv;
    if (k === 'modal') P.modal({ title: T('New task', 'مهمة جديدة'), body: `<div class="col" style="gap:14px"><div class="field"><label class="label" for="dm-t">${S('Title', 'العنوان')}</label><input class="input" id="dm-t" autocomplete="off"></div><div class="field"><label class="label">${S('Priority', 'الأولوية')}</label><div class="x-select" data-value="Normal" data-options="${esc(JSON.stringify(priOptions))}"></div></div><div class="field"><label class="label">${S('Due date', 'تاريخ الاستحقاق')}</label><div class="x-date" data-value="2026-12-16"></div></div></div>`, foot: `<button class="btn" data-close>${S('Cancel', 'إلغاء')}</button><button class="btn btn-dark" data-save>${S('Create task', 'إنشاء المهمة')}</button>`, onMount: (el, close) => el.querySelector('[data-save]').addEventListener('click', () => { close(); P.toast(T('Task created', 'تم إنشاء المهمة')); }) });
    else if (k === 'drawer') P.drawer({ title: P.tt(['WEB-103 · Checkout page UI', 'WEB-103 · واجهة صفحة الدفع']), body: `<div class="col" style="gap:16px"><div class="row wrap">${P.ui.status('Pending Approval')}${P.ui.priority('High')}</div><div class="field"><span class="label">${S('Assignees', 'المسؤولون')}</span><div class="x-avatar-picker" data-value='["u2","u5"]'></div></div><div class="field"><span class="label">${S('Estimate', 'التقدير')}</span><div class="x-duration" data-value="720"></div></div><div class="field"><span class="label">${S('Progress', 'التقدم')}</span><div class="x-slider" data-value="85"></div></div></div>`, foot: `<button class="btn" data-close>${S('Close', 'إغلاق')}</button><button class="btn btn-dark" data-close>${S('Save changes', 'حفظ التغييرات')}</button>` });
    else if (k === 'confirm') P.confirm({ title: T('Delete “Website Redesign”?', 'حذف «إعادة تصميم الموقع»؟'), text: T('This archives 124 tasks and revokes client portal access. You can restore it for 30 days.', 'سيؤرشف 124 مهمة ويسحب وصول بوابة العميل. يمكن الاستعادة خلال 30 يومًا.'), danger: true, confirm: T('Delete project', 'حذف المشروع'), onConfirm: () => P.toast(T('Project deleted', 'تم حذف المشروع'), { icon: 'trash', tone: 'red' }) });
    else if (k === 'menu') menu(b, [['edit', 'edit', 'Rename', 'إعادة تسمية'], ['dup', 'copy', 'Duplicate', 'تكرار'], ['share', 'link', 'Copy link', 'نسخ الرابط'], ['del', 'trash', 'Delete…', 'حذف…', true]], (v, it) => P.toast(it.textContent.trim()));
  });
  P.on(root, 'click', '[data-ds-toast]', (e, b) => {
    const k = b.dataset.dsToast;
    const m = { default: [T('Changes saved', 'تم حفظ التغييرات'), {}], success: [T('Post scheduled for 14 Dec, 08:00', 'تمت جدولة المنشور في 14 ديسمبر 08:00'), { tone: 'green', icon: 'check' }], warning: [T('X connection expires in 2 days', 'ينتهي ربط X خلال يومين'), { tone: 'amber', icon: 'alert' }], error: [T('Could not publish: rate limited', 'تعذّر النشر: تجاوز الحد'), { tone: 'red', icon: 'alert' }], info: [T('Sync finished in the background', 'اكتملت المزامنة في الخلفية'), { tone: 'blue', icon: 'info' }] }[k];
    P.toast(m[0], m[1]);
  });

  /* -- Kanban move menu -- */
  P.on(root, 'click', '[data-ds-move]', (e, b) => menu(b, P.data.taskStates.slice(0, 6).map((s) => [s, 'arrowRight', 'Move to ' + s, 'نقل إلى ' + P.data.statusMeta[s].ar]), (v) => P.toast(T('Moved to ', 'تم النقل إلى ') + T(v, P.data.statusMeta[v].ar), { icon: 'kanban' })));
}

/* ---------- registration ---------- */
P.navItem({ id: 'components', icon: 'grid', label: ['Design system', 'نظام التصميم'], href: '/components', group: 'system', order: 95 });
P.page('/components', {
  title: ['Design system', 'نظام التصميم'],
  nav: 'components',
  render() {
    const head = P.ui.pageHead(S('Design system', 'نظام التصميم'), S('Tokens, primitives and every custom control in PLAN. This page is the source of truth the real frontend is built from — switch theme and language from the top bar to see everything live.', 'الرموز والعناصر الأساسية وكل عنصر مخصص في PLAN. هذه الصفحة هي المصدر الذي تُبنى منه الواجهة الفعلية — بدّل المظهر واللغة من الشريط العلوي لترى كل شيء مباشرة.'), `<span class="badge b-blue">${P.icon('sparkles', 12)}${S('v1 reference', 'مرجع الإصدار 1')}</span>`);
    const toc = `<nav class="ds-toc" aria-label="${esc(T('On this page', 'في هذه الصفحة'))}"><div class="eyebrow ds-toc-h">${S('On this page', 'في هذه الصفحة')}</div><ol>${SECS.map((s, i) => `<li><a class="ds-toc-a" href="#/components" data-ds-go="${s.id}"><span class="ds-toc-n">${pad(i + 1)}</span><span>${S(...s.title)}</span></a></li>`).join('')}</ol></nav>`;
    return `${head}<div class="ds-layout">${toc}<div class="ds-main">${SECS.map(dsSection).join('')}<div class="row" style="justify-content:center;margin-top:8px"><button class="btn btn-sm" id="ds-top">${P.icon('arrowUp', 14)}${S('Back to top', 'العودة للأعلى')}</button></div></div></div>`;
  },
  mount: dsMount,
});
