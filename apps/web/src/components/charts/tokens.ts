import { FALLBACK_TOKENS, SERIES_VARS, type ChartTokens } from './options';

/** Reads the design tokens of the page, so a chart follows the theme (light or dark) it is drawn in. */
export function readChartTokens(el: Element): ChartTokens {
  const cs = getComputedStyle(el);
  const get = (name: string, fallback: string): string =>
    cs.getPropertyValue(name).trim() || fallback;
  return {
    series: SERIES_VARS.map((v, i) => get(v, FALLBACK_TOKENS.series[i] ?? FALLBACK_TOKENS.ink)),
    ink: get('--ink', FALLBACK_TOKENS.ink),
    muted: get('--muted', FALLBACK_TOKENS.muted),
    faint: get('--faint', FALLBACK_TOKENS.faint),
    line: get('--line', FALLBACK_TOKENS.line),
    surface: get('--surface', FALLBACK_TOKENS.surface),
    track: get('--surface-3', FALLBACK_TOKENS.track),
    font: get('--font', FALLBACK_TOKENS.font),
  };
}
