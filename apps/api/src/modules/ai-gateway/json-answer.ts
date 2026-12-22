import { z } from 'zod';

/** The first complete `{...}` of a text; braces inside strings do not count. */
function firstObject(text: string): string | null {
  const start = text.indexOf('{');
  let depth = 0;
  let quoted = false;
  for (let i = start; i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * The JSON object in a model's text (possibly fenced, surrounded by words or followed by a stray brace), validated;
 * null when unusable.
 */
export function parseJsonAnswer<T>(content: string | null, schema: z.ZodType<T>): T | null {
  if (!content) return null;
  const whole = content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1);
  for (const candidate of [whole, firstObject(content)]) {
    if (!candidate) continue;
    try {
      const parsed = schema.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // Not JSON: try the next candidate.
    }
  }
  return null;
}

/** A sentence of a model answer. Models sometimes wrap it in an object (`{"action":"..."}`); its texts are used. */
export const answerLine = (max: number) =>
  z
    .unknown()
    .transform((v) =>
      (v && typeof v === 'object' ? Object.values(v) : [v])
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
        .join(': ')
        .slice(0, max),
    )
    .pipe(z.string().min(1));

/** A list of a model answer: items that do not fit are dropped instead of losing the whole answer. */
export const answerList = <T>(item: z.ZodType<T>, max: number) =>
  z
    .unknown()
    .optional()
    .transform((v): T[] =>
      (Array.isArray(v) ? v : [])
        .flatMap((x) => {
          const r = item.safeParse(x);
          return r.success ? [r.data] : [];
        })
        .slice(0, max),
    );
