'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, EmptyState, Icon, Switch, useToast } from '@plan/ui';
import {
  listNotificationsAction,
  markAllReadAction,
  markReadAction,
  markUnreadAction,
  setPreferenceAction,
} from '../../app/(shell)/notifications/actions';
import { useFormat } from '../../lib/use-format';
import { RelTime } from '../rel-time';
import {
  countUnread,
  filterByTab,
  groupByDay,
  mergeNewest,
  metaOf,
  safeLink,
  textOf,
  type Channel,
  type DeliveryItem,
  type NotificationItem,
  type NotificationTab,
  type PreferenceItem,
} from '../../lib/notifications/model';
import type { PushOwner } from '../../lib/push';
import { useNotifications } from './notifications-provider';
import { usePush } from './use-push';
import './notifications.css';

const TABS: NotificationTab[] = ['all', 'unread', 'read'];

export function NotificationsView({
  initialItems,
  initialCursor,
  initialPreferences,
  deliveries,
  pushOwner,
}: {
  initialItems: NotificationItem[];
  initialCursor: string | null;
  initialPreferences: PreferenceItem[];
  /** Failed e-mail deliveries; only passed to organization administrators. */
  deliveries: DeliveryItem[] | null;
  pushOwner?: PushOwner;
}) {
  const t = useTranslations('notifications');
  const locale = useLocale();
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const { setUnread, onCreated, onRead, live } = useNotifications();
  const [items, setItems] = useState(initialItems);
  const [cursor, setCursor] = useState(initialCursor);
  const [tab, setTab] = useState<NotificationTab>('all');
  const [prefs, setPrefs] = useState(initialPreferences);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => new Date());

  // Server re-render (navigation, refresh) hands us fresh data.
  useEffect(() => setItems(initialItems), [initialItems]);
  useEffect(() => setCursor(initialCursor), [initialCursor]);

  const unread = countUnread(items);
  // Catch-up: anything created between the server render and the moment the socket joined its room was never
  // pushed to us. Every time the channel goes live the newest page is read again and merged into the list. That is
  // one small request that touches only this component's state; a router.refresh() here would re-render the whole
  // page on the server on every visit (the socket connects right after each first render).
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    void listNotificationsAction({}).then((res) => {
      if (cancelled || !res.ok) return;
      setItems((cur) => res.data.items.reduce(mergeNewest, cur));
      setUnread(res.data.unreadCount);
    });
    return () => {
      cancelled = true;
    };
  }, [live, setUnread]);

  const syncBell = useCallback((n: number) => setUnread(n), [setUnread]);

  // Live: a push adds the item on top; a read in another tab updates ours.
  useEffect(() => onCreated((item) => setItems((cur) => mergeNewest(cur, item))), [onCreated]);
  useEffect(
    () =>
      onRead((change) =>
        setItems((cur) =>
          cur.map((n) =>
            change.all
              ? { ...n, readAt: n.readAt ?? new Date().toISOString() }
              : n.id === change.id
                ? { ...n, readAt: change.readAt ?? null }
                : n,
          ),
        ),
      ),
    [onRead],
  );

  const visible = useMemo(() => filterByTab(items, tab), [items, tab]);
  const groups = useMemo(() => groupByDay(visible, now), [visible, now]);
  const counts = { all: items.length, unread, read: items.length - unread };

  const toggle = async (n: NotificationItem) => {
    const res = await (n.readAt ? markUnreadAction(n.id) : markReadAction(n.id));
    if (!res.ok) return void toast(t('actionFailed'), { tone: 'red', icon: 'alert' });
    setItems((cur) => cur.map((x) => (x.id === n.id ? { ...x, readAt: res.data.readAt } : x)));
    syncBell(res.data.unreadCount);
    toast(res.data.readAt ? t('markedRead') : t('markedUnread'));
  };

  const open = async (n: NotificationItem) => {
    const link = safeLink(n.link);
    if (n.readAt === null) {
      const res = await markReadAction(n.id);
      if (res.ok) {
        setItems((cur) => cur.map((x) => (x.id === n.id ? { ...x, readAt: res.data.readAt } : x)));
        syncBell(res.data.unreadCount);
      }
    }
    if (link) router.push(link);
  };

  const markAll = async () => {
    const res = await markAllReadAction();
    if (!res.ok) return void toast(t('actionFailed'), { tone: 'red', icon: 'alert' });
    setItems((cur) => cur.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
    syncBell(0);
    toast(t('allMarkedRead'), { tone: 'green' });
  };

  const loadMore = async () => {
    if (!cursor) return;
    setBusy(true);
    const res = await listNotificationsAction({ cursor });
    setBusy(false);
    if (!res.ok) return void toast(t('actionFailed'), { tone: 'red', icon: 'alert' });
    setItems((cur) => [...cur, ...res.data.items.filter((n) => !cur.some((c) => c.id === n.id))]);
    setCursor(res.data.nextCursor);
  };

  const setPref = async (category: string, channel: Channel, enabled: boolean) => {
    const res = await setPreferenceAction({ category, channel, enabled });
    if (!res.ok) return void toast(t('actionFailed'), { tone: 'red', icon: 'alert' });
    setPrefs(res.data);
    toast(t('preferenceSaved'), { icon: 'check' });
  };

  return (
    <div className="hm-notes">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
        <div className="row wrap">
          <span className={`hm-live${live ? ' on' : ''}`} role="status" data-testid="live-status">
            <i aria-hidden="true" />
            {live ? t('live') : t('offline')}
          </span>
          <Button onClick={markAll} disabled={unread === 0} data-testid="mark-all-read">
            <Icon name="check" size={16} />
            {t('markAllRead')}
          </Button>
          <a className="btn" href="#hm-prefs">
            <Icon name="settings" size={16} />
            {t('preferences')}
          </a>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label={t('filters')}>
        {TABS.map((id) => (
          <button
            key={id}
            className="tab"
            role="tab"
            id={`ntab-${id}`}
            aria-selected={tab === id}
            aria-controls="ntab-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
          >
            {t(`tab.${id}`)} <span className="badge">{f.num(counts[id])}</span>
          </button>
        ))}
      </div>

      <div
        className="card hm-nlist"
        id="ntab-panel"
        role="tabpanel"
        aria-labelledby={`ntab-${tab}`}
      >
        {groups.length === 0 ? (
          <EmptyState
            icon="bell"
            title={tab === 'unread' ? t('emptyUnread') : t('empty')}
            description={tab === 'unread' ? t('emptyUnreadText') : t('emptyText')}
          />
        ) : (
          groups.map((g) => (
            <section key={g.group} aria-label={t(`group.${g.group}`)}>
              <div className="eyebrow hm-ng">{t(`group.${g.group}`)}</div>
              <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {g.items.map((n) => {
                  const meta = metaOf(n.category);
                  const title = textOf(n.title, locale);
                  const body = textOf(n.body, locale);
                  return (
                    <li
                      key={n.id}
                      className={`hm-note-i${n.readAt ? '' : ' unread'}`}
                      data-testid="notification-item"
                      data-read={n.readAt ? 'true' : 'false'}
                    >
                      <button type="button" className="hm-ni-main" onClick={() => void open(n)}>
                        <span className={`hm-dot ${meta.tone}`} aria-hidden="true">
                          <Icon name={meta.icon} size={17} />
                        </span>
                        <span className="hm-ni-t">
                          <span>{title}</span>
                          {body ? (
                            <span className="muted" style={{ fontSize: 12 }}>
                              {body}
                            </span>
                          ) : null}
                          <span className="muted" style={{ fontSize: 12 }}>
                            {t(`category.${n.category}`, { default: n.category })} ·{' '}
                            <RelTime at={n.createdAt} />
                          </span>
                        </span>
                        {n.readAt ? null : <i className="hm-unread" aria-label={t('unread')} />}
                      </button>
                      <Button variant="ghost" size="sm" onClick={() => void toggle(n)}>
                        {n.readAt ? t('markUnread') : t('markRead')}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
      {cursor ? (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <Button onClick={loadMore} disabled={busy}>
            {t('loadMore')}
          </Button>
        </div>
      ) : null}

      <section
        className="card"
        id="hm-prefs"
        style={{ marginTop: 24 }}
        aria-labelledby="hm-prefs-h"
      >
        <div className="card-head">
          <div>
            <h2 className="h3" id="hm-prefs-h">
              {t('prefsTitle')}
            </h2>
            <div className="sub">{t('prefsSub')}</div>
          </div>
        </div>
        {pushOwner ? <PushDevice owner={pushOwner} /> : null}
        <div className="banner" style={{ marginBottom: 12 }}>
          <Icon name="lock" size={16} />
          <div>{t('prefsRequiredNote')}</div>
        </div>
        <div className="table-wrap" tabIndex={0}>
          <table className="table hm-prefs">
            <thead>
              <tr>
                <th>{t('prefEvent')}</th>
                <th className="c">{t('prefInApp')}</th>
                <th className="c">{t('prefEmail')}</th>
              </tr>
            </thead>
            <tbody>
              {prefs.map((p) => (
                <tr key={p.category} data-category={p.category}>
                  <td>
                    <b>{t(`prefLabel.${p.category}`, { default: p.category })}</b>
                    {p.required ? (
                      <div
                        className="hint"
                        style={{ display: 'flex', gap: 5, alignItems: 'center', marginTop: 2 }}
                      >
                        <Icon name="lock" size={12} />
                        {t('prefRequired')}
                      </div>
                    ) : null}
                  </td>
                  {(['in_app', 'email'] as const).map((channel) => (
                    <td className="c" key={channel}>
                      <Switch
                        label={
                          <span className="sr-only">
                            {t(`prefLabel.${p.category}`, { default: p.category })} —{' '}
                            {channel === 'in_app' ? t('prefInApp') : t('prefEmail')}
                          </span>
                        }
                        checked={p.channels[channel].enabled}
                        disabled={p.required}
                        onChange={(e) => void setPref(p.category, channel, e.target.checked)}
                        data-testid={`pref-${p.category}-${channel}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {deliveries ? (
        <section
          className="card"
          style={{ marginTop: 24 }}
          aria-labelledby="hm-deliv-h"
          data-testid="delivery-failures"
        >
          <div className="card-head">
            <div>
              <h2 className="h3" id="hm-deliv-h">
                {t('deliveriesTitle')}
              </h2>
              <div className="sub">{t('deliveriesSub')}</div>
            </div>
          </div>
          {deliveries.length === 0 ? (
            <p className="muted">{t('deliveriesNone')}</p>
          ) : (
            <div className="table-wrap" tabIndex={0}>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('deliveryRecipient')}</th>
                    <th>{t('deliveryEvent')}</th>
                    <th>{t('deliveryAttempts')}</th>
                    <th>{t('deliveryError')}</th>
                    <th>{t('deliveryWhen')}</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id} data-testid="delivery-row">
                      <td dir="ltr">{d.recipientEmail}</td>
                      <td>{d.eventType}</td>
                      <td>{f.num(d.attempts)}</td>
                      <td>{d.lastError ?? '-'}</td>
                      <td>{d.lastAttemptAt ? <RelTime at={d.lastAttemptAt} /> : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

/** Notifications of this browser, while the app is closed. Nothing is shown where that is not possible. */
function PushDevice({ owner }: { owner: PushOwner }) {
  const t = useTranslations('notifications');
  const toast = useToast();
  const { state, busy, toggle } = usePush(owner);
  if (state === null || state === 'unavailable') return null;
  const change = async (on: boolean) => {
    if (busy) return;
    const result = await toggle(on);
    if (result === 'failed') toast(t('actionFailed'), { tone: 'red', icon: 'alert' });
    else if (result === 'on') toast(t('push.turnedOn'), { tone: 'green' });
    else if (!on) toast(t('push.turnedOff'));
  };
  return (
    <div className="hm-push" data-testid="push-device" data-state={state}>
      <Switch
        label={<b>{t('push.title')}</b>}
        aria-describedby="hm-push-text"
        checked={state === 'on'}
        disabled={state === 'blocked'}
        onChange={(e) => void change(e.target.checked)}
        data-testid="push-switch"
      />
      <p className="hint" id="hm-push-text">
        {state === 'blocked' ? t('push.blocked') : t('push.text')}
      </p>
    </div>
  );
}
