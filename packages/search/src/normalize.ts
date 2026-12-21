/**
 * Arabic-aware text normalization and light stemming for keyword search (ASSIST-11). The SAME rules run on the
 * query (here) and on the indexed text (in SQL, see {@link normalizedSql}), so «طلبات الإجازة» finds «طلب الإجازة».
 * Deliberately light: one prefix and one suffix at most, and a stem is never shorter than {@link MIN_STEM} letters.
 */

/** Shortest stem kept after stripping a prefix or a suffix. */
export const MIN_STEM = 3;
/** Shorter query terms are ignored by the normalized matcher (they would match almost everything). */
export const MIN_TERM = 2;

/** Arabic diacritics (harakat, tanwin, shadda, sukun, superscript alef) and tatweel. */
const MARKS = /[\u064B-\u065F\u0670\u0640]/g;

/** Character folding shared with SQL: alef forms -> ا, alef maqsura -> ي, ta marbuta -> ه. */
export const FOLD_FROM = 'أإآٱىة';
export const FOLD_TO = 'اااايه';

/** Prefixes, longest first (only one is stripped). */
const PREFIXES = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال', 'و', 'ب', 'ف', 'ل'] as const;
/** Plural / possessive / nisba suffixes in NORMALIZED form (ية is يه after folding), longest first. */
const SUFFIXES = ['ات', 'ون', 'ين', 'ان', 'ها', 'هم', 'يه'] as const;

const ARABIC = /[\u0600-\u06FF]/;

/** Lowercases, removes diacritics and tatweel, folds alef / ya / ta marbuta forms. */
export function normalizeText(text: string): string {
  let out = text.normalize('NFC').toLowerCase().replace(MARKS, '');
  for (let i = 0; i < FOLD_FROM.length; i += 1) out = out.split(FOLD_FROM[i]!).join(FOLD_TO[i]!);
  return out;
}

/** Light stem of ONE normalized token. Arabic: one prefix + one suffix; English: simple plural (s / es). */
export function stemToken(token: string): string {
  let t = token;
  if (ARABIC.test(t)) {
    for (const p of PREFIXES) {
      if (t.startsWith(p) && t.length - p.length >= MIN_STEM) {
        t = t.slice(p.length);
        break;
      }
    }
    for (const s of SUFFIXES) {
      if (t.endsWith(s) && t.length - s.length >= MIN_STEM) {
        t = t.slice(0, -s.length);
        break;
      }
    }
    return t;
  }
  if (/^[a-z]+$/.test(t)) {
    if (/(ss|us|is)$/.test(t)) return t; // class, status, analysis: not plurals
    if (/(ches|shes|xes|zes|sses)$/.test(t) && t.length - 2 >= MIN_STEM) return t.slice(0, -2);
    if (t.endsWith('ies') && t.length - 3 >= MIN_STEM - 1) return `${t.slice(0, -3)}y`;
    if (t.endsWith('s') && t.length - 1 >= MIN_STEM) return t.slice(0, -1);
  }
  return t;
}

/** Splits normalized text into word tokens (letters and digits of any script). */
export function tokenize(text: string): string[] {
  return normalizeText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * The distinct stems of a query, each of which must occur (as a substring) in the normalized indexed text. A stem is
 * always a substring of its token, so matching the stem also covers the unstemmed form.
 */
export function searchTerms(query: string): string[] {
  const out: string[] = [];
  for (const tok of tokenize(query)) {
    const s = stemToken(tok);
    if (s.length >= MIN_TERM && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 12);
}

/**
 * SQL twin of {@link normalizeText} for a text expression (PostgreSQL): lower, fold, drop diacritics and tatweel.
 * Used on the indexed side at query time, so no stored column or data rewrite is needed.
 */
export function normalizedSql(expr: string): string {
  return `regexp_replace(translate(lower(${expr}), '${FOLD_FROM}', '${FOLD_TO}'), '[\u064B-\u065F\u0670\u0640]', '', 'g')`;
}
