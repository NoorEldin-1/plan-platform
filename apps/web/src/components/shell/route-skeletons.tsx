import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Skeleton } from '@plan/ui';

/**
 * Route-level loading states (`loading.tsx`). They are drawn with the design tokens only (the `.skeleton`, `.card`,
 * `.page-head`, `.board`, `.column`, `.table` primitives of design/reference/plan-reference.html), so they match the
 * screens they stand in for in both themes and both directions. Server components: they ship no client JS and are
 * what Next prefetches for a dynamic route, so a click on the sidebar paints a page at once.
 */

async function Frame({ children }: { children: ReactNode }) {
  const t = await getTranslations('common');
  return (
    <div className="hm-pg" role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">{t('loading')}</span>
      {children}
    </div>
  );
}

function Head({ actions = 1 }: { actions?: number }) {
  return (
    <div className="page-head" aria-hidden="true">
      <div className="col" style={{ gap: 8 }}>
        <Skeleton width={96} height={10} />
        <Skeleton width={240} height={28} />
        <Skeleton width={320} height={12} />
      </div>
      <div className="row">
        {Array.from({ length: actions }, (_, i) => (
          <Skeleton key={i} width={104} height={38} style={{ borderRadius: 'var(--r-pill)' }} />
        ))}
      </div>
    </div>
  );
}

function Kpis({ count = 4 }: { count?: number }) {
  return (
    <div className="grid g4 mb" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="card kpi" key={i}>
          <Skeleton width={96} height={12} />
          <Skeleton width={72} height={32} />
          <Skeleton width={120} height={10} />
        </div>
      ))}
    </div>
  );
}

function Lines({ rows = 6 }: { rows?: number }) {
  return (
    <div className="col" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div className="row" key={i} style={{ padding: '8px 0' }}>
          <Skeleton width={32} height={32} style={{ borderRadius: '50%', flex: 'none' }} />
          <div className="col" style={{ flex: 1, gap: 6 }}>
            <Skeleton width={`${78 - (i % 3) * 14}%`} />
            <Skeleton width={`${46 - (i % 2) * 12}%`} height={10} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Any page: a heading and a card of rows. */
export async function PageSkeleton() {
  return (
    <Frame>
      <Head />
      <div className="card">
        <Lines />
      </div>
    </Frame>
  );
}

/** Tables and lists: toolbar plus a table of rows. */
export async function ListSkeleton({ rows = 9 }: { rows?: number }) {
  return (
    <Frame>
      <Head actions={2} />
      <div className="row mb" aria-hidden="true">
        <Skeleton width={240} height={38} style={{ borderRadius: 'var(--r-pill)' }} />
        <Skeleton width={88} height={30} style={{ borderRadius: 'var(--r-pill)' }} />
        <Skeleton width={88} height={30} style={{ borderRadius: 'var(--r-pill)' }} />
      </div>
      <div className="card" aria-hidden="true">
        <div className="col">
          {Array.from({ length: rows }, (_, i) => (
            <div className="row between" key={i} style={{ padding: '10px 0' }}>
              <Skeleton width={`${52 - (i % 4) * 6}%`} />
              <Skeleton width={72} height={22} />
              <Skeleton width={96} />
              <Skeleton width={32} height={32} style={{ borderRadius: '50%' }} />
            </div>
          ))}
        </div>
      </div>
    </Frame>
  );
}

/** Dashboards: KPI cards, a wide panel and a side panel. */
export async function DashboardSkeleton() {
  return (
    <Frame>
      <Head actions={2} />
      <Kpis />
      <div className="grid g-main" aria-hidden="true">
        <div className="card">
          <Skeleton width={160} height={18} style={{ marginBottom: 16 }} />
          <Lines rows={5} />
        </div>
        <div className="card">
          <Skeleton width={120} height={18} style={{ marginBottom: 16 }} />
          <Lines rows={4} />
        </div>
      </div>
    </Frame>
  );
}

/** Kanban: columns of cards. */
export async function BoardSkeleton() {
  return (
    <Frame>
      <Head actions={2} />
      <div className="board" aria-hidden="true">
        {Array.from({ length: 4 }, (_, c) => (
          <div className="column" key={c}>
            <div className="column-head">
              <Skeleton width={96} height={12} />
              <Skeleton width={24} height={16} />
            </div>
            {Array.from({ length: 3 - (c % 2) }, (_, i) => (
              <div className="task-card" key={i}>
                <Skeleton width={`${88 - i * 14}%`} />
                <Skeleton width="55%" height={10} />
                <div className="row between">
                  <Skeleton width={56} height={20} />
                  <Skeleton width={26} height={26} style={{ borderRadius: '50%' }} />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Frame>
  );
}

/** A single record: header, a main column and a side column. */
export async function DetailSkeleton() {
  return (
    <Frame>
      <Head />
      <div className="grid g-main" aria-hidden="true">
        <div className="card">
          <Skeleton width="60%" height={22} style={{ marginBottom: 16 }} />
          <div className="col">
            <Skeleton />
            <Skeleton width="92%" />
            <Skeleton width="76%" />
            <Skeleton width="84%" />
          </div>
        </div>
        <div className="card">
          <div className="col">
            {Array.from({ length: 5 }, (_, i) => (
              <div className="row between" key={i}>
                <Skeleton width={72} height={12} />
                <Skeleton width={104} height={12} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Frame>
  );
}

/** Standalone screens without the shell (login, organization picker, invitations). */
export async function BareSkeleton() {
  const t = await getTranslations('common');
  return (
    <div
      className="state"
      role="status"
      aria-busy="true"
      style={{ minHeight: '60vh', justifyContent: 'center' }}
    >
      <span className="sr-only">{t('loading')}</span>
      <div className="col" style={{ width: 'min(360px, 80vw)' }} aria-hidden="true">
        <Skeleton height={28} width="50%" />
        <Skeleton height={40} />
        <Skeleton height={40} />
        <Skeleton height={38} style={{ borderRadius: 'var(--r-pill)' }} />
      </div>
    </div>
  );
}
