'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { EmptyState, ErrorState } from '@plan/ui';
import type { ChatSummaryDto } from '@plan/validation';
import { SidePanel } from './side-panel';
import { useStore } from './use-chat';

/** What the person missed in the conversation: the main points, who wrote and where they are mentioned. */
export function Summary({
  channelId,
  go,
  onClose,
}: {
  channelId: string;
  go(m: { channelId: string; seq: number }): void;
  onClose(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [data, setData] = useState<ChatSummaryDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  // Fixed when it opens: what arrives meanwhile is on the screen beside it.
  const after = useRef(store.newFrom.get(channelId));
  const missed = after.current !== undefined;

  useEffect(() => {
    let alive = true;
    setFailed(false);
    store.summary(channelId, after.current, locale).then(
      (s) => alive && setData(s),
      () => alive && setFailed(true),
    );
    return () => void (alive = false);
  }, [store, channelId, locale, n]);

  const jump = (seq: number) => go({ channelId, seq });
  const list = new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' });
  return (
    <SidePanel
      title={t(missed ? 'summary.missed' : 'summary.title')}
      onClose={onClose}
      testId="chat-summary"
    >
      <div className="ch-side-body" aria-busy={!data && !failed}>
        {failed ? (
          <ErrorState
            title={t('summary.failed')}
            retryLabel={t('retry')}
            onRetry={() => setN((x) => x + 1)}
          />
        ) : !data ? (
          <p className="ch-sum-wait" role="status">
            <span className="spin" aria-hidden="true" />
            {t('summary.reading')}
          </p>
        ) : data.count === 0 ? (
          <EmptyState icon="check" title={t('summary.none')} description={t('summary.noneHint')} />
        ) : (
          <div className="ch-sum">
            <p>
              {t('summary.count', { count: data.count })}{' '}
              {data.people.length ? (
                <bdi>
                  {list.format(
                    data.people.slice(0, 6).map((p) =>
                      t('summary.person', {
                        name: `\u2068${p.displayName}\u2069`,
                        count: p.messages,
                      }),
                    ),
                  )}
                </bdi>
              ) : null}
            </p>
            {data.more ? <p>{t('summary.more')}</p> : null}
            {data.points.length ? (
              <section>
                <h3>{t('summary.points')}</h3>
                <ul>
                  {data.points.map((p, i) => (
                    <li key={i}>
                      <button type="button" dir="auto" onClick={() => jump(p.seq)}>
                        {p.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {data.mentions.length ? (
              <section>
                <h3>{t('summary.mentions')}</h3>
                <ul>
                  {data.mentions.map((m) => (
                    <li key={m.seq}>
                      <button type="button" dir="auto" onClick={() => jump(m.seq)}>
                        <b>
                          <bdi>{m.author.displayName}</bdi>
                        </b>{' '}
                        {m.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <small>{t(data.source === 'ai' ? 'summary.byAi' : 'summary.plain')}</small>
          </div>
        )}
      </div>
    </SidePanel>
  );
}
