/** Staggered entrance for page content (reference `Plane.stagger`): cheap opacity/transform, capped at 24 items. */
export function stagger(root: HTMLElement | null): void {
  if (!root || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const items = Array.from(
    root.querySelectorAll<HTMLElement>(
      '.page-head, .subnav, .card, .kpi, .board > .column, .table tbody tr, .list > .list-item, .state',
    ),
  ).filter((el) => !el.closest('.overlay'));
  items.slice(0, 24).forEach((el, i) => {
    el.style.setProperty('--i', String(i));
    el.classList.add('enter');
    el.addEventListener('animationend', () => el.classList.remove('enter'), { once: true });
  });
}
