'use client';

import { Icon } from '@plan/ui';
import { useLocale } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { usePrefs } from '../../lib/prefs-context';
import {
  GUIDE_UPDATED,
  ROLES,
  SECTIONS,
  UI,
  tr,
  visibleFor,
  type Block,
  type Lang,
  type RoleKey,
} from './content';

const ROLE_KEYS = new Set<string>(ROLES.map((r) => r.key));

export function GuideView() {
  const lang: Lang = useLocale() === 'ar' ? 'ar' : 'en';
  const { theme, toggleTheme, toggleLocale } = usePrefs();
  const themeBtn = useRef<HTMLButtonElement>(null);
  const [role, setRole] = useState<RoleKey | null>(null);

  // The chosen role lives in ?role= so a manager can send "the guide for designers" as one link.
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get('role');
    if (r && ROLE_KEYS.has(r)) setRole(r as RoleKey);
  }, []);
  const pick = (r: RoleKey | null) => {
    setRole(r);
    const url = new URL(window.location.href);
    if (r) url.searchParams.set('role', r);
    else url.searchParams.delete('role');
    window.history.replaceState(null, '', url);
  };

  const t = (k: keyof typeof UI) => tr(UI[k]!, lang);
  const sections = SECTIONS.filter((s) => visibleFor(s.roles, role));
  const current = ROLES.find((r) => r.key === role);
  const date = new Date(GUIDE_UPDATED).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="guide">
      <header className="g-top">
        <a className="brandmark g-brand" href="/dashboard" aria-label="Plane">
          <span className="logo">
            <Icon name="layers" size={17} />
          </span>
          <span>Plane</span>
        </a>
        <div className="g-top-actions">
          <button type="button" className="btn btn-ghost" onClick={toggleLocale}>
            <Icon name="globe" size={16} />
            {t('language')}
          </button>
          <button
            ref={themeBtn}
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={t('theme')}
            title={t('theme')}
            onClick={() => toggleTheme(themeBtn.current)}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <a className="btn btn-primary" href="/dashboard">
            {t('openApp')}
          </a>
        </div>
      </header>

      <section className="g-hero" aria-labelledby="g-title">
        <h1 id="g-title">{t('title')}</h1>
        <p className="g-lead">{t('lead')}</p>
        <fieldset className="g-roles">
          <legend>{t('pickRole')}</legend>
          <div className="g-chips">
            <button
              type="button"
              className="g-chip"
              aria-pressed={role === null}
              onClick={() => pick(null)}
            >
              {t('everyone')}
            </button>
            {ROLES.map((r) => (
              <button
                key={r.key}
                type="button"
                className="g-chip"
                aria-pressed={role === r.key}
                onClick={() => pick(r.key)}
              >
                {tr(r.name, lang)}
              </button>
            ))}
          </div>
          <p className="g-hint">{t('roleHelp')}</p>
        </fieldset>
      </section>

      <div className="g-body">
        <nav className="g-toc" aria-label={t('contents')}>
          <p className="g-toc-head">{t('contents')}</p>
          <ol>
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{tr(s.title, lang)}</a>
              </li>
            ))}
          </ol>
          <p className="g-updated">
            {t('updated')}: {date}
          </p>
        </nav>

        <main id="main" className="g-main">
          {current ? (
            <p className="g-filter" role="status">
              {t('filtered')}
              <b>{tr(current.name, lang)}</b>
              <button type="button" className="g-link" onClick={() => pick(null)}>
                {t('everyone')}
              </button>
            </p>
          ) : null}

          {sections.map((s) => (
            <section key={s.id} id={s.id} className="g-section" aria-labelledby={`${s.id}-h`}>
              <h2 id={`${s.id}-h`}>{tr(s.title, lang)}</h2>
              <p className="g-intro">{tr(s.intro, lang)}</p>
              {s.id === 'roles' ? (
                <RoleCards lang={lang} role={role} t={t} />
              ) : (
                s.blocks
                  .filter(
                    (b) => b.kind === 'pages' || b.kind === 'faq' || visibleFor(b.roles, role),
                  )
                  .map((b, i) => <BlockView key={i} block={b} lang={lang} role={role} t={t} />)
              )}
            </section>
          ))}
        </main>
      </div>
    </div>
  );
}

type T = (k: keyof typeof UI) => string;

function RoleCards({ lang, role, t }: { lang: Lang; role: RoleKey | null; t: T }) {
  const list = role ? ROLES.filter((r) => r.key === role) : ROLES;
  return (
    <div className="g-rolegrid">
      {list.map((r) => (
        <article key={r.key} className="g-role">
          <h3>{tr(r.name, lang)}</h3>
          <p className="g-role-short">{tr(r.short, lang)}</p>
          <h4 className="g-can">{t('does')}</h4>
          <ul>
            {r.does.map((d, i) => (
              <li key={i}>{tr(d, lang)}</li>
            ))}
          </ul>
          <h4 className="g-cannot">{t('cannot')}</h4>
          <ul>
            {r.cannot.map((d, i) => (
              <li key={i}>{tr(d, lang)}</li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
}

function OpenLink({ href, lang }: { href: string; lang: Lang }) {
  return (
    <a className="g-open" href={href}>
      <Icon name="arrowRight" size={14} flip={lang === 'ar'} />
      {lang === 'ar' ? 'افتح الصفحة' : 'Open this page'}
      <code dir="ltr">{href}</code>
    </a>
  );
}

function BlockView({
  block: b,
  lang,
  role,
  t,
}: {
  block: Block;
  lang: Lang;
  role: RoleKey | null;
  t: T;
}) {
  switch (b.kind) {
    case 'p':
      return (
        <div className="g-block">
          <p>{tr(b.text, lang)}</p>
          {b.link ? <OpenLink href={b.link} lang={lang} /> : null}
        </div>
      );
    case 'note':
      return (
        <aside className={`g-note g-note-${b.tone}`}>
          <Icon name={b.tone === 'warn' ? 'alert' : 'sparkles'} size={18} />
          <p>{tr(b.text, lang)}</p>
        </aside>
      );
    case 'steps':
      return (
        <div className="g-block">
          <h3>{tr(b.title, lang)}</h3>
          <ol className="g-steps">
            {b.items.map((it, i) => (
              <li key={i}>{tr(it, lang)}</li>
            ))}
          </ol>
          {b.link ? <OpenLink href={b.link} lang={lang} /> : null}
        </div>
      );
    case 'list':
      return (
        <div className="g-block">
          {b.title ? <h3>{tr(b.title, lang)}</h3> : null}
          <ul className="g-list">
            {b.items.map((it, i) => (
              <li key={i}>{tr(it, lang)}</li>
            ))}
          </ul>
          {b.link ? <OpenLink href={b.link} lang={lang} /> : null}
        </div>
      );
    case 'flow':
      return (
        <div className="g-block">
          <h3>{tr(b.title, lang)}</h3>
          <ol className="g-flow">
            {b.states.map((st, i) => (
              <li key={i} className={`g-state tone-${st.tone}`}>
                <b>{tr(st.label, lang)}</b>
                <span>{tr(st.hint, lang)}</span>
              </li>
            ))}
          </ol>
        </div>
      );
    case 'pages': {
      const items = b.items.filter((p) => visibleFor(p.roles, role));
      if (items.length === 0) return <p className="g-empty">{t('nothing')}</p>;
      return (
        <ul className="g-pages">
          {items.map((p) => (
            <li key={p.navId} className="g-page">
              <a href={p.where} className="g-page-name">
                {tr(p.name, lang)}
                <Icon name="arrowRight" size={14} flip={lang === 'ar'} />
              </a>
              <p>{tr(p.what, lang)}</p>
              <p className="g-meta">
                <span>
                  {t('who')}: {tr(p.who, lang)}
                </span>
                <code dir="ltr">{p.where}</code>
              </p>
            </li>
          ))}
        </ul>
      );
    }
    case 'faq': {
      const items = b.items.filter((f) => visibleFor(f.roles, role));
      return (
        <div className="g-faq">
          {items.map((f, i) => (
            <details key={i}>
              <summary>{tr(f.q, lang)}</summary>
              <p>{tr(f.a, lang)}</p>
            </details>
          ))}
        </div>
      );
    }
  }
}
