import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedItems } from './mock';
import { dayGroup } from './model';

describe('notification mock seed', () => {
  afterEach(() => vi.useRealTimers());

  it.each(['2026-03-10T00:05:00Z', '2026-03-10T23:55:00Z', '2026-03-10T00:00:30Z'])(
    'keeps today/yesterday groups and order stable at %s',
    (iso) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(iso));
      const now = new Date();
      const items = seedItems();
      const groups = items.map((i) => dayGroup(i.createdAt, now));
      expect(groups).toEqual(['today', 'today', 'yesterday', 'yesterday', 'earlier']);
      const ts = items.map((i) => Date.parse(i.createdAt));
      expect(ts[0]).toBeGreaterThan(ts[1]!);
      expect(ts[0]).toBeLessThanOrEqual(now.getTime());
      expect(items.map((i) => i.readAt === null)).toEqual([true, true, false, false, false]);
    },
  );
});
