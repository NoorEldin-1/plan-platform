# PLAN Design Reference — Contributor Contract

One self-contained HTML file (`plan-reference.html`) built by `node build.mjs` from:
- `src/base.css` — design tokens + primitive classes (DO NOT EDIT)
- `src/core.js` — runtime: router, shell, i18n, icons, overlays, helpers (DO NOT EDIT)
- `src/data.js` — shared demo data `PLAN.data` (DO NOT EDIT; read it to know what exists)
- `parts/NN-name.js` and optional `parts/NN-name.css` — YOUR files. Each JS part is wrapped in an IIFE automatically. CSS classes you add MUST be prefixed with your part prefix (e.g. `.pj-` for projects) to avoid collisions.

Visual direction: "Planex" (reference image `../option-3.jpg`): warm stone background, soft frosted cards with large radii, ink-black primary buttons (`.btn-dark`), pill controls, calm typography, generous whitespace, thin dividers. Brand accent `#2563EB` (`var(--brand)`) is used sparingly (links, focus, active selection, charts' primary series, `.btn-primary`). Light + dark both via tokens — never hard-code colors; use CSS vars (`--surface`, `--surface-2`, `--surface-3`, `--surface-inv`, `--on-inv`, `--ink`, `--muted`, `--line`, `--brand`, `--green|amber|red|violet|blue|teal` and `*-bg`).

## Registering pages
```js
PLAN.page('/projects/:id/board', {
  title: ['Board', 'اللوحة'],       // [en, ar]
  nav: 'projects',                   // id of sidebar item to highlight
  subnav: 'project',                 // key in PLAN.subnavs OR a function returning [[href,[en,ar]],...]
  roles: ['owner','manager'],        // optional — omit = all roles; others see the no-access state
  bare: false,                       // true = render without app shell (login, invite, portal)
  render(params, query) { return '<html string>'; },
  mount(root, params, query) { /* attach listeners after render */ },
});
PLAN.navItem({ id:'projects', icon:'folder', label:['Projects','المشاريع'], href:'/projects', group:'work', order:20, roles:[...] });
PLAN.subnavs.project = [['/projects/p1/overview',['Overview','نظرة عامة']], ...]; // use a function if it depends on params
```
Re-render the whole page: `PLAN.render()`. Navigate: `PLAN.go('/path')`. URL filters: `PLAN.query()`, `PLAN.setQuery({status:'Blocked'})` — keep filters in the URL.

## Helpers available
- i18n: `PLAN.t(en, ar)`, `PLAN.tt([en, ar])`. EVERY visible string must be bilingual. Use logical CSS (`margin-inline-start`, `inset-inline-end`, `text-align:start`) — never left/right. Directional icons get class `flip`.
- format: `PLAN.fmt.num/money/pct/date/dateLong/time/rel/mins`. `PLAN.now()` is the frozen demo clock (2026-12-10).
- html: `PLAN.html\`\``, `PLAN.esc()`, `PLAN.$`, `PLAN.$$`, `PLAN.on(root, 'click', selector, fn)`, `PLAN.uid()`.
- icons: `PLAN.icon(name, size)` — names in core.js `PLAN.icons`; you may add: `PLAN.icons.myIcon = '<path d="..."/>'` (24px grid, stroke).
- ui: `PLAN.ui.badge/priority/status/avatar/avatars/progress/btn/iconBtn/pageHead/card/kpi/empty/error/noAccess/loading/tabs/seg/field/stateSwitcher`.
- overlays: `PLAN.modal({title, body, foot, onMount(el, close)})`, `PLAN.drawer({...})`, `PLAN.confirm({title, text, danger, onConfirm})`, `PLAN.toast(msg, {tone, icon})`, `PLAN.popover(anchorEl, html, {onMount})`.
- data: `PLAN.data.*` (users, projects, tasks, approvals, posts, jobs, …). Mutate in memory to simulate flows, then `PLAN.render()`; show a toast for every successful action.
- state preview: put `PLAN.ui.stateSwitcher('some-id')` next to a container with `id="some-id"` to let reviewers preview loading/empty/error/no-access.

## Primitive classes (base.css)
Layout `.grid .g2 .g3 .g4 .g-main .row .col .between .wrap .stack .mt .mb` · Cards `.card .card.inset .card-head .kpi .divider` · Buttons `.btn .btn-dark .btn-primary .btn-ghost .btn-danger .btn-sm .btn-lg .btn-icon .seg .chip .tag` · Badges `.badge .b-blue|green|amber|red|violet|teal|dark` · `.avatar(.sm/.lg) .avatars .progress .ring` · Forms `.field .label .hint .error-text .input .textarea .select .input-group .form-grid` · `.table-wrap .table` · `.tabs .tab` · `.list .list-item` · `.state .skeleton .banner(.info/.warn/.danger/.success)` · Kanban `.board .column .column-head .task-card` · Calendar `.cal .dow .day(.out/.today)` · `.page-head .eyebrow .crumbs .h2 .h3 .muted .num .mono`.

## Custom form controls (owned by part 10-components; usable by everyone via markup)
Use these markups anywhere; they are enhanced automatically:
- `<div class="x-select" data-name="status" data-value="Active" data-options='[["Active","نشط"],...]' data-placeholder='["Choose","اختر"]'></div>` — options are `[value, en, ar]` or `[en, ar]` (value = en).
- `<div class="x-multiselect" data-name="..." data-options='...' data-value='["a","b"]'></div>`
- `<div class="x-combobox" data-name="assignee" data-source="users"></div>` — sources: users | projects | tasks | brands | accounts.
- `<div class="x-date" data-name="due" data-value="2026-12-12"></div>`, `<div class="x-daterange" data-from="..." data-to="..."></div>`, `<div class="x-time" data-value="09:00"></div>`, `<div class="x-datetime-tz" data-value="2026-12-14T08:00:00Z" data-tz="Africa/Cairo"></div>`
- `<label class="x-switch"><input type="checkbox"> <span>Label</span></label>`, `<label class="x-check"><input type="checkbox"> <span>Label</span></label>`, `<label class="x-radio"><input type="radio" name="n"> <span>Label</span></label>`
- `<div class="x-tags" data-value='["design","qa"]'></div>`, `<div class="x-upload" data-accept="image/*,video/*" data-max="100MB"></div>`, `<div class="x-rich" data-value="<p>..</p>"></div>` (rich text w/ mentions), `<div class="x-number" data-value="12" data-step="1" data-min="0"></div>`, `<div class="x-money" data-value="1200.50" data-currency="EGP"></div>`, `<div class="x-duration" data-value="90"></div>` (minutes), `<div class="x-slider" data-value="40"></div>`, `<div class="x-rating" data-value="3" data-max="5"></div>` (probability/impact), `<div class="x-color" data-value="#2563EB"></div>`, `<div class="x-otp" data-length="6"></div>`, `<div class="x-avatar-picker" data-value='["u1","u2"]'></div>`
All controls: keyboard operable, `aria-*` correct, emit a bubbling `change` event with `detail` = value, support `data-invalid="true"` + `data-error='["msg","رسالة"]'` and `data-disabled`.

## Quality bar
- Each page shows realistic data from `PLAN.data`, all primary actions work in-memory (with toasts), and includes loading/empty/error/no-access preview where relevant.
- Keyboard: every interactive element reachable; drag-and-drop always has a keyboard/menu alternative.
- Responsive: works at 375px wide (mobile) — stack grids, horizontal-scroll tables/boards.
- No external JS libraries. Charts = inline SVG you draw (use `--brand` and `--ink` series, `--line` grid).
- Do NOT edit files outside your own `parts/NN-*` files. Validate with `node build.mjs` then `node --check` is not enough — open `plan-reference.html` mentally; make sure no JS syntax errors (run `node -e "new Function(require('fs').readFileSync('parts/YOURFILE.js','utf8'))"`).

## Confirmation dialogs (mandatory for important decisions)
Every destructive, irreversible, external or high-impact action MUST confirm first: sign out, delete/archive, remove/suspend member, revoke access/sessions, transfer ownership, approve/reject/request changes, publish/schedule/cancel posts, disconnect integrations, submit timesheets, close sprint, publish workflow versions, apply AI actions, export data.
- Declarative: add `data-confirm='["Title","العنوان"]'` (+ `data-confirm-text`, `data-confirm-ok`, `data-confirm-danger`, `data-confirm-type="DELETE"` for type-to-confirm). On confirm it navigates to `data-href`, follows `href`, dispatches a bubbling `confirmed` event, or (with `data-confirm-click`) re-runs the element's own click handlers.
- Programmatic: `PLAN.confirm({ title, text, confirm, danger, onConfirm })`.

## Sidebar & scrollbars
The sidebar is expandable/collapsible (`PLAN.state.sidebar`, toggle button, `[` shortcut); nav items need `group` so they appear under group headings when expanded. Custom scrollbars are global — never restyle scrollbars per part.
