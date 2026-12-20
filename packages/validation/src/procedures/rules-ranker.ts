import type { ProcedureDefinition } from './definition.js';

export interface RankedTemplate {
  code: string;
  score: number;
  reasons: string[];
  matched: string[];
}

export interface Ranking {
  ranking: RankedTemplate[];
  noStrongFit: boolean;
  hybrid?: [string, string];
}

/** Score below which the top template is "no strong fit" (PDF p.15). */
export const STRONG_FIT = 60;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function matches(brief: string, term: string): boolean {
  const t = term.toLowerCase();
  // Arabic words take prefixes (ال، و، ب), so non-Latin terms match anywhere; Latin terms match at a word start.
  if (/[^\x20-\x7e]/.test(t)) return brief.includes(t);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(t)}`, 'u').test(brief);
}

/**
 * Deterministic template ranking from each template's keyword signals. Score = 100 x w / (w + 2) where w is the
 * summed weight of matched keywords; top 3; used when AI is off, fails, or in CI.
 */
export function rankTemplates(
  brief: string,
  templates: { code: string; definition: Pick<ProcedureDefinition, 'signals'> }[],
  locale: 'en' | 'ar' = 'en',
): Ranking {
  const text = brief.toLowerCase();
  const scored = templates.map((tpl, index) => {
    const matched = tpl.definition.signals.filter((s) => matches(text, s.term));
    const w = matched.reduce((sum, s) => sum + s.weight, 0);
    const score = Math.max(0, Math.min(100, Math.round((100 * w) / (w + 2))));
    const terms = matched.map((s) => s.term);
    return {
      index,
      code: tpl.code,
      score,
      matched: terms,
      reasons: terms.length
        ? [
            locale === 'ar'
              ? `الموجز يذكر: ${terms.join('، ')}`
              : `Brief mentions: ${terms.join(', ')}`,
          ]
        : [],
    };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const ranking = scored.slice(0, 3).map(({ code, score, reasons, matched }) => ({
    code,
    score,
    reasons,
    matched,
  }));
  const top = ranking[0]?.score ?? 0;
  const noStrongFit = top < STRONG_FIT;
  const result: Ranking = { ranking, noStrongFit };
  if (noStrongFit && ranking.length >= 2) result.hybrid = [ranking[0]!.code, ranking[1]!.code];
  return result;
}
