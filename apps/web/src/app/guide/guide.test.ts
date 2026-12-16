import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '../../lib/nav';
import { ROLES, SECTIONS, type Block, type L } from './content';

const pages = SECTIONS.flatMap((s) => s.blocks).flatMap((b) => (b.kind === 'pages' ? b.items : []));

// The guide must follow the platform: a new sidebar page without a guide entry fails here.
describe('user guide', () => {
  it('documents every sidebar page', () => {
    const documented = new Set(pages.map((p) => p.navId));
    const missing = NAV_ITEMS.filter((n) => !n.devOnly && !n.comingSoon && !documented.has(n.id));
    expect(missing.map((n) => n.id)).toEqual([]);
  });

  it('links each page entry to the same route as the sidebar', () => {
    for (const p of pages) expect(NAV_ITEMS.find((n) => n.id === p.navId)?.href).toBe(p.where);
  });

  it('has English and Arabic for every text', () => {
    const texts: L[] = [];
    const walk = (b: Block) => {
      if (b.kind === 'p' || b.kind === 'note') texts.push(b.text);
      if (b.kind === 'steps' || b.kind === 'list')
        texts.push(...(b.title ? [b.title] : []), ...b.items);
      if (b.kind === 'flow') texts.push(b.title, ...b.states.flatMap((s) => [s.label, s.hint]));
      if (b.kind === 'pages') texts.push(...b.items.flatMap((p) => [p.name, p.what, p.who]));
      if (b.kind === 'faq') texts.push(...b.items.flatMap((f) => [f.q, f.a]));
    };
    SECTIONS.forEach((s) => {
      texts.push(s.title, s.intro);
      s.blocks.forEach(walk);
    });
    ROLES.forEach((r) => texts.push(r.name, r.short, ...r.does, ...r.cannot));
    for (const x of texts) {
      expect(x.en.trim()).not.toBe('');
      expect(x.ar.trim()).not.toBe('');
    }
  });
});
