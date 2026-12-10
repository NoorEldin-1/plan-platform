# Design System

**Source of truth:** `design/reference/plan-reference.html` (single self-contained HTML; contributor contract in `design/reference/CONTRACT.md`; rebuild with `node design/reference/build.mjs`).

Direction: "Planex" - warm stone light theme, near-black dark theme, ink-black primary actions, brand accent `#2563EB`.

The reference defines design tokens (colors, type, radii, shadows, motion), the app shell (sticky collapsible sidebar, topbar, org switcher, role preview), 24 custom `x-*` form controls, confirmation dialogs (`data-confirm`), overlays, loading/empty/error/no-access states, motion (compositor-only, reduced-motion aware), EN/AR RTL, and every page in the spec app map.

Rules:
- Tokens map to the Tailwind theme; `x-*` controls map to shadcn-based components in `packages/ui`; pages map to Next.js routes.
- Any UI not in the reference is added to the reference first.
- WCAG 2.2 AA; keyboard alternatives to drag and drop; visible focus.
- Strings in `apps/web/messages/{en,ar}.json`; mirror directional UI in Arabic; keep identifiers, emails, and URLs LTR.
