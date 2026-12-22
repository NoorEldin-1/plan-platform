import type { z } from 'zod';

/** The JSON object in a model's text (possibly fenced or surrounded by words), validated; null when unusable. */
export function parseJsonAnswer<T>(content: string | null, schema: z.ZodType<T>): T | null {
  if (!content) return null;
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(content.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
