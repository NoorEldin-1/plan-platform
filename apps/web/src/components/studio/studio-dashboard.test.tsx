// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en.json';
import { StudioDashboard } from './studio-dashboard';

const wrap = (props: Parameters<typeof StudioDashboard>[0]) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <StudioDashboard {...props} />
    </NextIntlClientProvider>,
  );

const now = '2026-12-13T10:00:00Z';
const post = (status: string, i: number) => ({
  id: `p${status}${i}`,
  title: `Post ${i}`,
  status,
  dueAt: null,
  brandId: 'b',
});

describe('StudioDashboard', () => {
  it('keeps working sections when another one fails, and says why', () => {
    wrap({
      brands: { ok: true, data: { items: [{}, {}], nextCursor: null } },
      campaigns: { ok: false, reason: 'forbidden' },
      posts: { ok: false, reason: 'failed' },
      scheduled: { ok: false, reason: 'failed' },
      attention: { ok: false, reason: 'failed' },
      nowIso: now,
    });
    expect(screen.getByTestId('kpi-brands').textContent).toContain('2');
    expect(screen.getAllByTestId('section-unavailable').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId('kpi-campaigns').textContent).toContain('do not have access');
    expect(screen.getByTestId('kpi-review').textContent).toContain('could not be loaded');
  });

  it('marks capped counts with a plus and counts in-review plus changes requested', () => {
    wrap({
      brands: { ok: true, data: { items: new Array(100).fill({}), nextCursor: 'c' } },
      campaigns: { ok: true, data: { items: [], nextCursor: null } },
      scheduled: { ok: true, data: { items: [], total: 0 } },
      attention: { ok: true, data: { items: [], total: 0 } },
      posts: {
        ok: true,
        data: [
          post('in_review', 1),
          post('changes_requested', 2),
          ...Array.from({ length: 198 }, (_, i) => post('published', i)),
        ],
      },
      nowIso: now,
    });
    expect(screen.getByTestId('kpi-brands').textContent).toContain('100+');
    expect(screen.getByTestId('kpi-review').textContent).toContain('2+');
    expect(screen.getByTestId('upcoming').textContent).toContain('Nothing scheduled');
  });

  it('lists upcoming jobs and failures, with a reconnect link for connection errors', () => {
    const job = (over: Record<string, unknown>) => ({
      id: String(over.id),
      postId: 'p1',
      socialAccountId: 'a1',
      provider: 'mock',
      status: 'scheduled',
      runAt: '2026-12-20T10:00:00Z',
      lastErrorCode: null,
      lastErrorMessage: null,
      testMode: true,
      ...over,
    });
    wrap({
      brands: { ok: true, data: { items: [], nextCursor: null } },
      campaigns: { ok: true, data: { items: [], nextCursor: null } },
      posts: { ok: true, data: [{ ...post('draft', 1), id: 'p1', title: 'Launch post' }] },
      scheduled: {
        ok: true,
        data: {
          items: [job({ id: 'j1' }), job({ id: 'j0', runAt: '2026-12-01T10:00:00Z' })],
          total: 2,
        },
      },
      attention: {
        ok: true,
        data: {
          items: [
            job({
              id: 'j2',
              status: 'failed',
              lastErrorCode: 'revoked',
              lastErrorMessage: 'Token revoked',
            }),
            job({ id: 'j3', status: 'reconciliation_required', lastErrorCode: 'uncertain' }),
          ],
          total: 2,
        },
      },
      nowIso: now,
    });
    // the past scheduled job is not "upcoming"
    expect(screen.getAllByTestId('upcoming-job')).toHaveLength(1);
    expect(screen.getByTestId('upcoming').textContent).toContain('Launch post');
    const rows = screen.getAllByTestId('failure-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Token revoked');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/studio/accounts');
    expect(rows[1]?.querySelector('a')).toBeNull();
    expect(screen.getByTestId('kpi-attention').textContent).toContain('2');
  });
});
