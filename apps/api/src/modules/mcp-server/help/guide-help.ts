import {
  ROLES,
  SECTIONS,
  type Block,
  type L,
  type Lang,
  type PageEntry,
  type Section,
} from '@plan/types/guide';

/**
 * Searchable help over the in-app user guide (`@plan/types/guide`, the same content as the public /guide page, in
 * English and Arabic). Pure functions: the MCP help tools and the `plan://guide/...` resources are thin wrappers.
 *
 * Topic ids:
 *  - `<sectionId>`            a whole guide section (e.g. `tasks`),
 *  - `page/<navId>`           one entry of "Every page, explained" (e.g. `page/projects`),
 *  - `<sectionId>/<n>`        the n-th block of a section (steps, list, note, flow),
 *  - `<sectionId>/<n>/<m>`    one question of a FAQ block,
 *  - `role/<key>`             one role (what it does and cannot do).
 */

export type HelpKind = 'section' | 'page' | 'block' | 'faq' | 'role';

export interface HelpTopic {
  id: string;
  kind: HelpKind;
  sectionId: string;
  title: L;
  /** Plain text the topic is searched in (title excluded), per language. */
  body: L;
  /** Plane path of the screen it describes (page entries), else the guide anchor. */
  path: string;
}

const join = (parts: L[], sep = '\n'): L => ({
  en: parts.map((p) => p.en).join(sep),
  ar: parts.map((p) => p.ar).join(sep),
});

function blockTitle(block: Block, section: Section): L {
  switch (block.kind) {
    case 'steps':
    case 'flow':
      return block.title;
    case 'list':
      return block.title ?? section.title;
    default:
      return section.title;
  }
}

function blockBody(block: Block): L {
  switch (block.kind) {
    case 'p':
    case 'note':
      return block.text;
    case 'steps':
    case 'list':
      return join(block.items);
    case 'flow':
      return join(block.states.map((s) => join([s.label, s.hint], ': ')));
    case 'pages':
      return join(block.items.map((p) => join([p.name, p.what], ': ')));
    case 'faq':
      return join(block.items.map((f) => join([f.q, f.a], ' ')));
  }
}

function pageTopic(p: PageEntry, sectionId: string): HelpTopic {
  return {
    id: `page/${p.navId}`,
    kind: 'page',
    sectionId,
    title: p.name,
    body: join([p.what, p.who, { en: p.where, ar: p.where }]),
    path: p.where,
  };
}

function buildTopics(): HelpTopic[] {
  const out: HelpTopic[] = [];
  for (const s of SECTIONS) {
    const anchor = `/guide#${s.id}`;
    out.push({
      id: s.id,
      kind: 'section',
      sectionId: s.id,
      title: s.title,
      body: s.intro,
      path: anchor,
    });
    s.blocks.forEach((b, n) => {
      if (b.kind === 'pages') {
        for (const p of b.items) out.push(pageTopic(p, s.id));
        return;
      }
      if (b.kind === 'faq') {
        b.items.forEach((f, m) =>
          out.push({
            id: `${s.id}/${n}/${m}`,
            kind: 'faq',
            sectionId: s.id,
            title: f.q,
            body: f.a,
            path: anchor,
          }),
        );
        return;
      }
      out.push({
        id: `${s.id}/${n}`,
        kind: 'block',
        sectionId: s.id,
        title: blockTitle(b, s),
        body: blockBody(b),
        path: anchor,
      });
    });
  }
  for (const r of ROLES)
    out.push({
      id: `role/${r.key}`,
      kind: 'role',
      sectionId: 'roles',
      title: r.name,
      body: join([r.short, ...r.does, ...r.cannot]),
      path: '/guide#roles',
    });
  return out;
}

/** Every help topic, in guide order. */
export const HELP_TOPICS: readonly HelpTopic[] = Object.freeze(buildTopics());
const BY_ID = new Map(HELP_TOPICS.map((t) => [t.id, t]));

export function helpTopic(id: string): HelpTopic | undefined {
  return BY_ID.get(id.trim().replace(/^\/+|\/+$/g, ''));
}

/**
 * Folds text for matching: lower case, no Arabic diacritics or tatweel, one form of alef/yeh/teh marbuta, Arabic-
 * Indic digits as ASCII, punctuation as spaces.
 */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Words of a text, Arabic definite article (and a leading "و"/"ب"/"ل" before it) removed. */
export function tokens(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/^[وبلف]?ال/, '') : w))
    .filter((w) => w.length > 1 || /\p{N}/u.test(w));
}

export interface HelpHit {
  id: string;
  kind: HelpKind;
  title: string;
  snippet: string;
  score: number;
}

function scoreIn(topic: HelpTopic, lang: Lang, query: string, qTokens: string[]): number {
  const title = normalize(topic.title[lang]);
  const tTokens = new Set(tokens(topic.title[lang]));
  const bTokens = new Set(tokens(topic.body[lang]));
  if (!qTokens.length) return 0;
  let score = 0;
  let matched = 0;
  for (const q of qTokens) {
    let best = 0;
    if (tTokens.has(q)) best = 6;
    else if ([...tTokens].some((t) => t.startsWith(q) || (t.length > 3 && q.startsWith(t))))
      best = 4;
    else if (bTokens.has(q)) best = 1.5;
    else if (q.length > 2 && [...bTokens].some((t) => t.startsWith(q))) best = 0.75;
    if (best > 0) matched++;
    score += best;
  }
  if (!matched) return 0;
  // Every query word present weighs more than many hits of one word.
  score *= matched / qTokens.length;
  if (title === query) score += 30;
  else if (query.length > 2 && title.includes(query)) score += 10;
  // Shorter titles that match are the more specific answer.
  score += 2 / (1 + tTokens.size);
  return score;
}

function snippet(text: string, qTokens: string[], max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const lower = normalize(flat);
  const hit = qTokens.map((q) => lower.indexOf(q)).filter((i) => i >= 0)[0] ?? 0;
  // normalize() keeps lengths close enough for a window; never cut mid-text without an ellipsis.
  const start = Math.max(0, Math.min(hit - 60, flat.length - max));
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + max).trim()}…`;
}

const KIND_ORDER: Record<HelpKind, number> = { page: 0, section: 1, role: 2, block: 3, faq: 4 };

/**
 * Ranks topics for a query. With `lang`, only that language is searched; otherwise both, and each topic is shown
 * in the language that matched best (Arabic when the query is Arabic).
 */
export function searchHelp(query: string, lang?: Lang, limit = 8): HelpHit[] {
  const q = normalize(query);
  const qTokens = [...new Set(tokens(query))];
  if (!q) return [];
  const langs: Lang[] = lang
    ? [lang]
    : /\p{Script=Arabic}/u.test(query)
      ? ['ar', 'en']
      : ['en', 'ar'];
  const hits: HelpHit[] = [];
  for (const t of HELP_TOPICS) {
    let best = 0;
    let bestLang: Lang = langs[0]!;
    for (const l of langs) {
      const s = scoreIn(t, l, q, qTokens);
      if (s > best) {
        best = s;
        bestLang = l;
      }
    }
    if (best > 0)
      hits.push({
        id: t.id,
        kind: t.kind,
        title: t.title[bestLang],
        snippet: snippet(t.body[bestLang], qTokens),
        score: Math.round(best * 100) / 100,
      });
  }
  hits.sort((a, b) => b.score - a.score || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return hits.slice(0, Math.max(1, Math.min(limit, 25)));
}

// --- Markdown rendering (get_help_topic, plan://guide resources) -------------------------------------------------

function renderBlock(b: Block, lang: Lang): string {
  switch (b.kind) {
    case 'p':
      return b.text[lang];
    case 'note':
      return `> ${b.tone === 'warn' ? '⚠ ' : ''}${b.text[lang]}`;
    case 'steps':
      return `**${b.title[lang]}**\n${b.items.map((i, n) => `${n + 1}. ${i[lang]}`).join('\n')}`;
    case 'list':
      return `${b.title ? `**${b.title[lang]}**\n` : ''}${b.items.map((i) => `- ${i[lang]}`).join('\n')}`;
    case 'flow':
      return `**${b.title[lang]}**\n${b.states.map((s) => `- **${s.label[lang]}**: ${s.hint[lang]}`).join('\n')}`;
    case 'pages':
      return b.items.map((p) => renderPage(p, lang)).join('\n\n');
    case 'faq':
      return b.items.map((f) => `**${f.q[lang]}**\n${f.a[lang]}`).join('\n\n');
  }
}

const WHERE: L = { en: 'Where', ar: 'المكان' };
const WHO: L = { en: 'Who sees it', ar: 'مين بيشوفها' };

function renderPage(p: PageEntry, lang: Lang): string {
  return `### ${p.name[lang]}\n${p.what[lang]}\n- ${WHERE[lang]}: \`${p.where}\`\n- ${WHO[lang]}: ${p.who[lang]}`;
}

export function renderSection(s: Section, lang: Lang): string {
  return [`# ${s.title[lang]}`, s.intro[lang], ...s.blocks.map((b) => renderBlock(b, lang))].join(
    '\n\n',
  );
}

/** Full markdown text of a topic, or undefined for an unknown id. */
export function renderTopic(id: string, lang: Lang): string | undefined {
  const t = helpTopic(id);
  if (!t) return undefined;
  const section = SECTIONS.find((s) => s.id === t.sectionId);
  switch (t.kind) {
    case 'section':
      return section && renderSection(section, lang);
    case 'page': {
      const page = SECTIONS.flatMap((s) => s.blocks)
        .flatMap((b) => (b.kind === 'pages' ? b.items : []))
        .find((p) => `page/${p.navId}` === t.id);
      return page && renderPage(page, lang);
    }
    case 'role': {
      const r = ROLES.find((x) => `role/${x.key}` === t.id)!;
      const does: L = { en: 'What you do', ar: 'اللي بتعمله' };
      const cannot: L = { en: 'What you can’t do', ar: 'اللي مش من صلاحيتك' };
      return [
        `# ${r.name[lang]}`,
        r.short[lang],
        `**${does[lang]}**\n${r.does.map((d) => `- ${d[lang]}`).join('\n')}`,
        r.cannot.length
          ? `**${cannot[lang]}**\n${r.cannot.map((d) => `- ${d[lang]}`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    case 'faq':
      return `**${t.title[lang]}**\n${t.body[lang]}`;
    case 'block': {
      const n = Number(t.id.split('/')[1]);
      const b = section?.blocks[n];
      return b && `## ${section!.title[lang]}\n\n${renderBlock(b, lang)}`;
    }
  }
}

/** Every guide page entry (the screens of the sidebar). */
export const PAGE_ENTRIES: readonly PageEntry[] = SECTIONS.flatMap((s) => s.blocks).flatMap((b) =>
  b.kind === 'pages' ? b.items : [],
);

export { SECTIONS as GUIDE_SECTIONS };
