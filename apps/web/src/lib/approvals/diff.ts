/** Field-level diff between the data of two submissions of the same resource (revision diff view). */
export interface DataChange {
  key: string;
  kind: 'added' | 'removed' | 'changed' | 'same';
  before: string | null;
  after: string | null;
}

export function display(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function diffData(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): DataChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.map((key) => {
    const inB = key in before;
    const inA = key in after;
    const b = inB ? display(before[key]) : null;
    const a = inA ? display(after[key]) : null;
    if (!inB) return { key, kind: 'added', before: null, after: a };
    if (!inA) return { key, kind: 'removed', before: b, after: null };
    return { key, kind: b === a ? 'same' : 'changed', before: b, after: a };
  });
}
