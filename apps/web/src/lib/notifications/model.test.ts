import { describe, expect, it } from 'vitest';
import {
  badgeText,
  countUnread,
  dayGroup,
  filterByTab,
  groupByDay,
  mergeNewest,
  metaOf,
  safeLink,
  textOf,
  type NotificationItem,
} from './model';

const NOW = new Date('2026-12-12T10:00:00Z');
const item = (id: string, createdAt: string, readAt: string | null = null): NotificationItem => ({
  id,
  eventType: 'task.assigned',
  category: 'task',
  title: { en: `T${id}`, ar: `ع${id}` },
  body: null,
  link: '/tasks/1',
  resourceType: null,
  resourceId: null,
  data: {},
  createdAt,
  readAt,
});

describe('textOf', () => {
  it('uses Arabic when present and falls back to English', () => {
    expect(textOf({ en: 'E', ar: 'A' }, 'ar')).toBe('A');
    expect(textOf({ en: 'E' }, 'ar')).toBe('E');
    expect(textOf({ en: 'E', ar: 'A' }, 'en')).toBe('E');
    expect(textOf(null, 'en')).toBe('');
  });
});

describe('dayGroup / groupByDay', () => {
  it('groups by UTC day relative to now, keeping order', () => {
    expect(dayGroup('2026-12-12T00:01:00Z', NOW)).toBe('today');
    expect(dayGroup('2026-12-11T23:59:00Z', NOW)).toBe('yesterday');
    expect(dayGroup('2026-12-10T12:00:00Z', NOW)).toBe('earlier');
    expect(dayGroup('2026-12-13T12:00:00Z', NOW)).toBe('today'); // clock skew
    const groups = groupByDay(
      [
        item('1', '2026-12-12T09:00:00Z'),
        item('2', '2026-12-12T08:00:00Z'),
        item('3', '2026-12-11T08:00:00Z'),
        item('4', '2026-11-01T08:00:00Z'),
      ],
      NOW,
    );
    expect(groups.map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([
      ['today', ['1', '2']],
      ['yesterday', ['3']],
      ['earlier', ['4']],
    ]);
    expect(groupByDay([], NOW)).toEqual([]);
  });
});

describe('filterByTab / countUnread', () => {
  const items = [
    item('1', '2026-12-12T09:00:00Z'),
    item('2', '2026-12-12T08:00:00Z', '2026-12-12T08:30:00Z'),
  ];
  it('splits by read state', () => {
    expect(filterByTab(items, 'all')).toHaveLength(2);
    expect(filterByTab(items, 'unread').map((i) => i.id)).toEqual(['1']);
    expect(filterByTab(items, 'read').map((i) => i.id)).toEqual(['2']);
    expect(countUnread(items)).toBe(1);
  });
});

describe('mergeNewest', () => {
  it('puts a live push on top, and ignores one that is already listed', () => {
    const old = [item('1', '2026-12-12T08:00:00Z')];
    const merged = mergeNewest(old, item('2', '2026-12-12T09:00:00Z'));
    expect(merged.map((i) => i.id)).toEqual(['2', '1']);
    expect(mergeNewest(merged, item('2', '2026-12-12T09:00:00Z'))).toHaveLength(2);
  });
});

describe('safeLink', () => {
  it('only follows app-relative paths', () => {
    expect(safeLink('/tasks/1')).toBe('/tasks/1');
    expect(safeLink('/')).toBe('/');
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      '',
      null,
    ]) {
      expect(safeLink(bad), String(bad)).toBeNull();
    }
  });
});

describe('badgeText / metaOf', () => {
  it('caps the badge and falls back to the system look', () => {
    expect(badgeText(7)).toBe('7');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
    expect(metaOf('approval').tone).toBe('violet');
    expect(metaOf('unheard-of')).toEqual(metaOf('system'));
  });
});
