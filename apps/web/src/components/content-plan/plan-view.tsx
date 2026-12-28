'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import { Button, cx, EmptyState, Icon, useToast } from '@plan/ui';
import { getPostAction, updatePostAction } from '../../app/(shell)/studio/plan/actions';
import type { PlanPost, PlanPostPage, PlanPostPatch } from '../../lib/api/content-plan';
import { useSession } from '../../lib/session-context';
import { useFormat } from '../../lib/use-format';
import { PlanCalendar } from './plan-calendar';
import {
  COLUMNS,
  draftOf,
  emptyDraft,
  FIXED_COLUMNS,
  isFiltered,
  PAGE_SIZE,
  planHref,
  UUID,
  withStatus,
  type Column,
  type PlanView as View,
} from './plan-logic';
import { PlanCards, PlanTable } from './plan-table';
import { PlanToolbar } from './plan-toolbar';
import { PostDrawer, type PlanPeople } from './post-drawer';
import { attempt, usePlanErrors } from './use-plan';

const ExportDialog = dynamic(() => import('./export-dialog').then((m) => m.ExportDialog));

const OneOsDialog = dynamic(() => import('./one-os-dialog').then((m) => m.OneOsDialog));

const COLUMNS_EVENT = 'plan:content-columns';
/** Columns this person hides in this organization, remembered on this device. */
function useHiddenColumns(organizationId: string): [Column[], (next: Column[]) => void] {
  const key = `plan.contentPlan.hidden.${organizationId}`;
  const raw = useSyncExternalStore(
    (changed) => {
      window.addEventListener('storage', changed);
      window.addEventListener(COLUMNS_EVENT, changed);
      return () => {
        window.removeEventListener('storage', changed);
        window.removeEventListener(COLUMNS_EVENT, changed);
      };
    },
    () => {
      try {
        return localStorage.getItem(key) ?? '';
      } catch {
        return '';
      }
    },
    () => '',
  );
  const hidden = useMemo(
    () => COLUMNS.filter((c) => !FIXED_COLUMNS.includes(c) && raw.split(',').includes(c)),
    [raw],
  );
  const save = (next: Column[]) => {
    try {
      localStorage.setItem(key, next.join(','));
    } catch {
      // Storage is off (private window): the choice cannot be kept, the page still works.
    }
    window.dispatchEvent(new Event(COLUMNS_EVENT));
  };
  return [hidden, save];
}

type Open = { post: PlanPost | null; date: string; key: number };

export function PlanView({
  view,
  page,
  lateCount,
  linked,
  oneOs,
  projects,
  people,
  today,
  timeZone,
}: {
  view: View;
  page: PlanPostPage;
  lateCount: number;
  /** The post of a shared link; `missing` when it is deleted or not this person's to see. */
  linked: PlanPost | 'missing' | null;
  /** null while One OS is not connected: then nothing of it is shown. */
  oneOs: { canSend: boolean } | null;
  projects: PlanPeople[];
  people: PlanPeople[];
  today: string;
  timeZone?: string;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const errors = usePlanErrors();
  const { organization } = useSession();
  const [moving, startMove] = useTransition();
  // What was asked for last, before its page arrives: quick clicks add up instead of starting from the old page.
  const [asked, setAsked] = useOptimistic(view);
  const [hidden, setHidden] = useHiddenColumns(organization.id);
  const [exporting, setExporting] = useState(false);
  const [handing, setHanding] = useState(false);
  const [missing, setMissing] = useState(linked === 'missing');
  const [open, setOpen] = useState<Open | null>(
    linked && linked !== 'missing' ? { post: linked, date: linked.plannedDate, key: 0 } : null,
  );

  const [from, setFrom] = useState(page.items);
  const [posts, setPosts] = useState(page.items);
  if (from !== page.items) {
    // A slow answer must not bring back what was changed since.
    const mine = new Map(posts.map((p) => [p.id, p]));
    setFrom(page.items);
    setPosts(
      page.items.map((p) => {
        const local = mine.get(p.id);
        return local && local.version > p.version ? local : p;
      }),
    );
  }

  const go = (patch: Partial<View>) =>
    startMove(() => {
      const next = { ...asked, page: 1, ...patch };
      setAsked(next);
      router.replace(planHref(next), { scroll: false });
    });
  const address = (post?: string) =>
    window.history.replaceState(null, '', planHref(view, { post }));
  const show = (post: PlanPost | null, date = '') => {
    setMissing(false);
    setOpen((o) => ({ post, date, key: (o?.key ?? 0) + 1 }));
    address(post?.id);
  };
  const close = () => {
    setOpen(null);
    address();
  };
  const refresh = useCallback(() => startMove(() => router.refresh()), [router]);

  // One change of a post at a time: a second click waits for the first and then uses its new version.
  const waiting = useRef(new Map<string, Promise<boolean>>());
  const newest = useRef(new Map<string, PlanPost>());
  const put = useCallback((post: PlanPost) => {
    setPosts((all) => all.map((p) => (p.id === post.id ? post : p)));
  }, []);
  const patchPost = useCallback(
    (post: PlanPost, patch: PlanPostPatch): Promise<boolean> => {
      const run = async (): Promise<boolean> => {
        const known = newest.current.get(post.id);
        const was = known && known.version > post.version ? known : post;
        const states = patch.status ? withStatus(draftOf(was), patch.status).channels : null;
        put({
          ...was,
          ...(patch as Partial<PlanPost>),
          channels: was.channels.map((c, i) => (states ? { ...c, state: states[i]!.state } : c)),
        });
        const res = await attempt(() => updatePostAction(was.id, was.version, patch));
        if (res.ok) {
          newest.current.set(post.id, res.data);
          put(res.data);
          refresh();
          return true;
        }
        put(was);
        errors.fail(res.error);
        if (res.error.code === 'STALE_VERSION') {
          const fresh = await attempt(() => getPostAction(post.id));
          if (fresh.ok) {
            newest.current.set(post.id, fresh.data);
            put(fresh.data);
          }
        }
        if (res.error.status === 404) refresh();
        return false;
      };
      const next = (waiting.current.get(post.id) ?? Promise.resolve(true)).then(run);
      waiting.current.set(post.id, next);
      return next;
    },
    [errors, put, refresh],
  );

  const reload = async (id: string) => {
    const fresh = await attempt(() => getPostAction(id));
    if (!fresh.ok) return errors.fail(fresh.error);
    put(fresh.data);
    show(fresh.data);
  };
  const newPost = (date?: string) =>
    show(null, date ?? (today.startsWith(view.month) ? today : `${view.month}-01`));

  const { summary, canWrite, total } = page;
  const pages = Math.ceil(total / PAGE_SIZE);
  const columns = COLUMNS.filter((c) => !hidden.includes(c));
  const list = { posts, canWrite, onOpen: (p: PlanPost) => show(p), onPatch: patchPost };

  return (
    <div data-testid="content-plan" className={cx('cp', moving && 'is-moving')} aria-busy={moving}>
      <PlanToolbar
        view={asked}
        projects={projects}
        canWrite={canWrite}
        hidden={hidden}
        onView={go}
        onHide={setHidden}
        onNew={() => newPost()}
        onExport={() => setExporting(true)}
        onSend={oneOs?.canSend ? () => setHanding(true) : undefined}
      />
      {missing ? (
        <div className="banner warn cp-note" role="alert">
          <Icon name="alert" size={18} />
          <span className="cp-grow">{t('missing')}</span>
          <Button
            size="sm"
            onClick={() => {
              setMissing(false);
              address();
            }}
          >
            {t('close')}
          </Button>
        </div>
      ) : null}
      {lateCount > 0 || view.late ? (
        <div className="banner warn cp-note" role="status" data-testid="plan-late">
          <Icon name="alert" size={18} />
          <span className="cp-grow">{t('lateNotice', { count: lateCount })}</span>
          <Button size="sm" onClick={() => go({ late: !view.late, view: 'table' })}>
            {view.late ? t('showAll') : t('showLate')}
          </Button>
        </div>
      ) : null}

      {view.view === 'calendar' ? (
        <PlanCalendar
          posts={posts}
          month={view.month}
          today={today}
          canWrite={canWrite}
          onOpen={(p) => show(p)}
          onNew={newPost}
        />
      ) : posts.length > 0 ? (
        <>
          <PlanTable {...list} columns={columns} />
          <PlanCards posts={posts} onOpen={list.onOpen} />
        </>
      ) : isFiltered(view) || view.page > 1 ? (
        <EmptyState
          icon="search"
          title={t('noMatchTitle')}
          description={t('noMatchText')}
          action={
            <Button
              onClick={() =>
                go({ status: undefined, channel: undefined, type: undefined, q: '', late: false })
              }
            >
              {t('clearFilters')}
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon="calendar"
          title={t('emptyTitle')}
          description={canWrite ? t('emptyText') : t('emptyRead')}
          action={
            canWrite ? (
              <span className="row wrap">
                <Button variant="dark" icon="plus" onClick={() => newPost()}>
                  {t('newPost')}
                </Button>
                <Link href="/studio/plan/import" className="btn">
                  {t('importSheet')}
                </Link>
              </span>
            ) : null
          }
        />
      )}

      {total > 0 ? (
        <div className="cp-foot" data-testid="plan-totals">
          <span>
            <b>{f.num(summary.posts)}</b> {t('totals.posts', { count: summary.posts })}
          </span>
          <span>
            <b>{f.num(summary.published)}</b> {t('totals.published')}
          </span>
          <span>
            <b>{f.num(summary.views)}</b> {t('totals.views')}
          </span>
          <span>
            <b>{f.num(summary.engagement)}</b> {t('totals.engagement')}
          </span>
          {view.view === 'table' && pages > 1 ? (
            <span className="cp-pager">
              <Button
                size="sm"
                disabled={asked.page <= 1}
                onClick={() => go({ page: asked.page - 1 })}
              >
                {t('previousPage')}
              </Button>
              <span>{t('pageOf', { page: f.num(asked.page), pages: f.num(pages) })}</span>
              <Button
                size="sm"
                disabled={asked.page >= pages}
                onClick={() => go({ page: asked.page + 1 })}
              >
                {t('nextPage')}
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}

      {open ? (
        <OpenPost
          key={`${open.post?.id ?? 'new'}-${open.key}`}
          open={open}
          scope={view.scope}
          projects={projects}
          people={people}
          timeZone={timeZone}
          canWrite={canWrite}
          oneOs={oneOs}
          onOneOs={(changed) => {
            newest.current.set(changed.id, changed);
            put(changed);
            show(changed);
            refresh();
          }}
          onClose={close}
          onReload={() => open.post && void reload(open.post.id)}
          onSaved={(saved) => {
            newest.current.set(saved.id, saved);
            put(saved);
            close();
            const month = saved.plannedDate.slice(0, 7);
            if (!view.late && month !== view.month) {
              toast(t('otherMonth', { month: f.date(saved.plannedDate, { month: 'long' }) }), {
                icon: 'calendar',
                action: (
                  <Button size="sm" onClick={() => go({ month })}>
                    {t('goThere')}
                  </Button>
                ),
              });
            }
            refresh();
          }}
          onGone={(id) => {
            setPosts((all) => all.filter((p) => p.id !== id));
            close();
            refresh();
          }}
        />
      ) : null}
      {handing ? (
        <OneOsDialog
          view={view}
          onClose={() => setHanding(false)}
          onSent={(sent) => {
            for (const p of sent) {
              newest.current.set(p.id, p);
              put(p);
            }
            refresh();
          }}
        />
      ) : null}
      {exporting ? (
        <ExportDialog
          view={view}
          total={total}
          columns={columns}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </div>
  );
}

function OpenPost({
  open,
  scope,
  ...rest
}: { open: Open; scope: string } & Omit<Parameters<typeof PostDrawer>[0], 'post' | 'initial'>) {
  const [initial] = useState(() =>
    open.post ? draftOf(open.post) : emptyDraft(open.date, UUID.test(scope) ? scope : ''),
  );
  return <PostDrawer post={open.post} initial={initial} {...rest} />;
}
