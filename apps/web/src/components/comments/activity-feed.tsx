'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Avatar, Button, Card, Icon } from '@plan/ui';
import { colorFor } from '../../lib/auth/session-mapper';
import type { ActivityItem, ActivityPage } from '../../lib/api/comments';
import { useFormat } from '../../lib/use-format';
import { RelTime } from '../rel-time';
import { projectActivityAction } from './actions';
import { useResourceLive } from './use-resource-live';

/** Operations the feed knows how to phrase; anything else falls back to a generic line. */
const KNOWN = new Set([
  'project.create',
  'project.update',
  'project.transition',
  'project.archive',
  'project.restore',
  'project.member.add',
  'project.member.update',
  'project.member.remove',
  'project.phase.create',
  'project.milestone.create',
  'project.deliverable.create',
  'project.deliverable.update',
  'project.deliverable.delete',
  'comment.create',
  'comment.update',
  'comment.delete',
]);

export function ActivityFeed({
  projectId,
  initial,
  live = true,
}: {
  projectId: string;
  initial: ActivityPage | null;
  live?: boolean;
}) {
  const t = useTranslations('comments.activity');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const [items, setItems] = useState<ActivityItem[]>(initial?.items ?? []);
  const [cursor, setCursor] = useState<string | null>(initial?.nextCursor ?? null);
  const [failed, setFailed] = useState(initial === null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const res = await projectActivityAction(projectId);
    if (res.ok) {
      setItems(res.data.items);
      setCursor(res.data.nextCursor);
      setFailed(false);
    } else {
      setFailed(true);
    }
  }, [projectId]);

  useEffect(() => {
    if (initial === null) void reload();
  }, [initial, reload]);
  useResourceLive('project', projectId, () => void reload(), live);

  async function more() {
    if (!cursor) return;
    setBusy(true);
    const res = await projectActivityAction(projectId, cursor);
    setBusy(false);
    if (!res.ok) return setFailed(true);
    setItems((cur) => [...cur, ...res.data.items.filter((n) => !cur.some((c) => c.id === n.id))]);
    setCursor(res.data.nextCursor);
  }

  const phrase = (i: ActivityItem): string =>
    KNOWN.has(i.operation) ? t(`ops.${i.operation.replaceAll('.', '_')}`) : t('ops.other');

  return (
    <Card aria-labelledby="act-title" data-testid="activity-feed">
      <div className="card-head">
        <h2 className="h3" id="act-title">
          {t('title')}
        </h2>
      </div>
      {failed ? (
        <div className="banner warn" role="alert">
          <div>{t('loadError')}</div>
          <Button size="sm" onClick={() => void reload()}>
            {t('retry')}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="hint">{t('empty')}</div>
      ) : (
        <ol className="pj-tl cm-activity" aria-label={t('listLabel')} dir={ar ? 'rtl' : 'ltr'}>
          {items.map((i) => {
            const name = i.actor?.displayName || t('system');
            return (
              <li key={i.id} data-testid="activity-item">
                <Avatar
                  name={name}
                  color={colorFor(i.actor?.userId ?? i.id)}
                  size="sm"
                  decorative
                />
                <div>
                  <div>
                    <b>{name}</b> {phrase(i)}
                  </div>
                  <time
                    className="muted pj-sub"
                    dateTime={i.createdAt}
                    title={f.dateLong(i.createdAt)}
                  >
                    <RelTime at={i.createdAt} />
                  </time>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {cursor ? (
        <div className="cm-more">
          <Button size="sm" onClick={() => void more()} disabled={busy}>
            <Icon name="chevDown" size={14} /> {t('more')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
