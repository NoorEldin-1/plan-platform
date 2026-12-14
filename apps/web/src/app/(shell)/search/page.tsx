import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, PageHead } from '../../../components/organization/page-state';
import '../../../components/knowledge/knowledge.css';
import { snippetParts } from '../../../lib/api/knowledge';
import { SEARCH_TYPES, type SearchType } from '../../../lib/api/search';
import { getSearchApi } from '../../../lib/api/search.server';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('search');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

/** Global search (reference `/search`): projects, tasks, people and articles, each group permission-filtered by the API. */
export default async function SearchPage({ searchParams }: { searchParams: Search }) {
  const [t, locale, sp] = await Promise.all([getTranslations('search'), getLocale(), searchParams]);
  const q = one(sp.q).trim().slice(0, 100);
  const typeParam = one(sp.type);
  const type = (SEARCH_TYPES as readonly string[]).includes(typeParam)
    ? (typeParam as SearchType)
    : undefined;
  const ar = locale === 'ar';

  const form = (
    <form className="kb-search" role="search" action="/search" method="get">
      <label className="sr-only" htmlFor="gs-q">
        {t('label')}
      </label>
      <input
        id="gs-q"
        name="q"
        type="search"
        className="input"
        defaultValue={q}
        placeholder={t('placeholder')}
        maxLength={100}
        autoFocus
      />
      {type ? <input type="hidden" name="type" value={type} /> : null}
      <button type="submit" className="btn btn-dark">
        {t('submit')}
      </button>
    </form>
  );
  const head = <PageHead title={t('title')} sub={t('sub')} />;

  if (!q) {
    return (
      <>
        {head}
        {form}
        <EmptyState icon="search" title={t('startTitle')} description={t('startText')} />
      </>
    );
  }

  const res = await load(async () => (await getSearchApi()).search(q, type));
  if (res.kind !== 'ok') {
    return (
      <>
        {head}
        {form}
        <LoadFailed />
      </>
    );
  }
  const g = res.data.groups;
  const total = g.projects.length + g.tasks.length + g.people.length + g.articles.length;

  return (
    <>
      {head}
      {form}
      <nav className="row" aria-label={t('filter')} style={{ gap: 8, marginBlock: 12 }}>
        {[undefined, ...SEARCH_TYPES].map((k) => (
          <Link
            key={k ?? 'all'}
            className={`btn btn-sm ${k === type ? 'btn-dark' : 'btn-ghost'}`}
            aria-current={k === type ? 'page' : undefined}
            href={`/search?${new URLSearchParams(k ? { q, type: k } : { q }).toString()}`}
          >
            {t(`groups.${k ?? 'all'}`)}
          </Link>
        ))}
      </nav>
      {total === 0 ? (
        <EmptyState
          icon="search"
          title={t('noResultsTitle')}
          description={t('noResultsText', { q })}
        />
      ) : (
        <div className="stack" data-testid="global-search-results" style={{ gap: 24 }}>
          {g.projects.length ? (
            <section aria-labelledby="gs-projects">
              <h2 id="gs-projects" className="h3">
                {t('groups.projects')}
              </h2>
              <ul className="kb-list">
                {g.projects.map((p) => (
                  <li key={p.id} className="kb-hit" data-testid="search-project">
                    <Link href={`/projects/${p.id}`} dir="auto">
                      <b>{ar && p.titleAr ? p.titleAr : p.title}</b>
                    </Link>{' '}
                    <span className="muted mono">{p.code}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {g.tasks.length ? (
            <section aria-labelledby="gs-tasks">
              <h2 id="gs-tasks" className="h3">
                {t('groups.tasks')}
              </h2>
              <ul className="kb-list">
                {g.tasks.map((task) => (
                  <li key={task.id} className="kb-hit" data-testid="search-task">
                    <Link href={`/tasks/${task.id}`} dir="auto">
                      <b>{task.title}</b>
                    </Link>{' '}
                    <span className="muted mono">{task.code}</span>
                    <p className="muted" dir="auto">
                      {ar && task.project.titleAr ? task.project.titleAr : task.project.title}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {g.people.length ? (
            <section aria-labelledby="gs-people">
              <h2 id="gs-people" className="h3">
                {t('groups.people')}
              </h2>
              <ul className="kb-list">
                {g.people.map((m) => (
                  <li key={m.membershipId} className="kb-hit" data-testid="search-person">
                    <b dir="auto">{m.displayName}</b>{' '}
                    {m.title ? (
                      <span className="muted" dir="auto">
                        {m.title}
                      </span>
                    ) : null}
                    <p className="muted" dir="ltr">
                      {m.email}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {g.articles.length ? (
            <section aria-labelledby="gs-articles">
              <h2 id="gs-articles" className="h3">
                {t('groups.articles')}
              </h2>
              <ul className="kb-list">
                {g.articles.map((a) => (
                  <li key={a.id} className="kb-hit" data-testid="search-article">
                    <Link href={`/knowledge/${a.id}`} dir="auto">
                      <b>{a.title}</b>
                    </Link>
                    <p className="muted" dir="auto">
                      {snippetParts(a.snippet).map((p, i) =>
                        p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}
