'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState, Segmented, useToast } from '@plan/ui';
import { Select } from '../controls';
import { updateInboxItemAction } from '../../app/(shell)/studio/inbox/actions';
import type { InboxFilter, InboxItem, InboxList, InboxSync } from '../../lib/api/studio-inbox';
import { syncReason } from '../../lib/api/studio-inbox';
import type { StudioAccount } from '../../lib/api/publishing';
import { usePermissions } from '../../lib/session-context';

export interface InboxMember {
  membershipId: string;
  displayName: string;
}

/**
 * The conversations the worker pulled from the connected accounts (reference `/studio/inbox`): open / done filter,
 * account chips, the list and the selected conversation with assign and close. Replies are written in the
 * provider's own app: nothing is ever sent to a provider from here.
 */
export function StudioInboxConversations({
  list,
  sync,
  accounts,
  members,
  status,
  accountId,
}: {
  list: InboxList;
  sync: InboxSync[];
  accounts: StudioAccount[];
  members: InboxMember[];
  status: InboxFilter;
  accountId: string;
}) {
  const t = useTranslations('studioPublishing.inbox');
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const { can } = usePermissions();
  const canHandle = can('social.publish');
  const [selectedId, setSelectedId] = useState<string | null>(list.items[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const byAccount = new Map(accounts.map((a) => [a.id, a]));
  const syncByAccount = new Map(sync.map((s) => [s.socialAccountId, s]));
  const selected = list.items.find((i) => i.id === selectedId) ?? list.items[0] ?? null;

  const go = (next: { status?: InboxFilter; accountId?: string }) => {
    const sp = new URLSearchParams();
    sp.set('status', next.status ?? status);
    const a = next.accountId ?? accountId;
    if (a) sp.set('account', a);
    router.replace(`?${sp}`);
  };

  const change = async (item: InboxItem, patch: Parameters<typeof updateInboxItemAction>[2]) => {
    setBusy(true);
    const res = await updateInboxItemAction(item.id, item.version, patch);
    setBusy(false);
    if (!res.ok) {
      toast(res.error.code === 'STALE_VERSION' ? t('stale') : t('updateFailed'), {
        tone: 'red',
        icon: 'alert',
      });
      router.refresh();
      return;
    }
    router.refresh();
  };

  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const kindLabel = (k: InboxItem['kind']) => t(`kind.${k}`);
  const nameOf = (id: string | null) =>
    id ? (members.find((m) => m.membershipId === id)?.displayName ?? t('someone')) : null;

  return (
    <section aria-labelledby="inbox-conversations-h" data-testid="inbox-conversations">
      <h2 id="inbox-conversations-h" className="h3">
        {t('conversations')}
      </h2>
      <div className="row wrap mb">
        <Segmented
          aria-label={t('statusLabel')}
          value={status}
          onChange={(v) => go({ status: v as InboxFilter })}
          items={[
            { value: 'open', label: t('open') },
            { value: 'done', label: t('done') },
            { value: 'all', label: t('all') },
          ]}
        />
        <Select
          aria-label={t('accountFilter')}
          value={accountId || 'all'}
          onChange={(v) => go({ accountId: v === 'all' ? '' : v })}
          options={[
            { value: 'all', label: t('allAccounts') },
            ...accounts.map((a) => ({ value: a.id, label: `${a.displayName} (${a.provider})` })),
          ]}
        />
      </div>

      <ul className="stack" aria-label={t('syncLabel')} style={{ listStyle: 'none', padding: 0 }}>
        {accounts
          .filter((a) => !accountId || a.id === accountId)
          .map((a) => {
            const reason = syncReason(syncByAccount.get(a.id));
            return (
              <li key={a.id} data-testid="inbox-sync" data-reason={reason} className="muted">
                <strong>{a.displayName}</strong> · {t(`sync.${reason}`)}
              </li>
            );
          })}
      </ul>

      {list.items.length === 0 ? (
        <EmptyState icon="inbox" title={t('zero')} description={t('zeroText')} />
      ) : (
        <div className="grid g2">
          <Card>
            <ul
              aria-label={t('list')}
              style={{ margin: 0, padding: 0, listStyle: 'none' }}
              data-testid="inbox-list"
            >
              {list.items.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    className="btn"
                    style={{ width: '100%', textAlign: 'start', marginBlockEnd: 6 }}
                    aria-current={selected?.id === i.id}
                    data-testid="inbox-item"
                    data-status={i.status}
                    onClick={() => setSelectedId(i.id)}
                  >
                    <strong>{i.author}</strong>{' '}
                    <span className="muted">
                      {i.provider} · {when(i.occurredAt)}
                    </span>
                    <span style={{ display: 'block' }} className="muted">
                      {i.body.length > 140 ? `${i.body.slice(0, 139)}…` : i.body}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {list.hasMore ? (
              <p className="muted">{t('more', { shown: list.items.length, total: list.total })}</p>
            ) : null}
          </Card>
          {selected ? (
            <Card data-testid="inbox-detail">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h3 className="h3" style={{ margin: 0 }}>
                  {selected.author}
                </h3>
                <span className="row">
                  <Badge tone="blue">{kindLabel(selected.kind)}</Badge>
                  <Badge tone={selected.status === 'done' ? 'green' : 'amber'}>
                    {t(selected.status === 'done' ? 'done' : 'open')}
                  </Badge>
                </span>
              </div>
              <p className="muted">
                {byAccount.get(selected.socialAccountId)?.displayName ?? selected.provider} ·{' '}
                {when(selected.occurredAt)}
              </p>
              <p style={{ whiteSpace: 'pre-wrap' }}>{selected.body}</p>
              {selected.assigneeMembershipId ? (
                <p className="muted">
                  {t('assignedTo', { name: nameOf(selected.assigneeMembershipId) ?? '' })}
                </p>
              ) : null}
              {canHandle ? (
                <div className="row wrap">
                  {members.length > 0 ? (
                    <Select
                      aria-label={t('assign')}
                      disabled={busy}
                      value={selected.assigneeMembershipId ?? 'none'}
                      onChange={(v) =>
                        change(selected, { assigneeMembershipId: v === 'none' ? null : v })
                      }
                      options={[
                        { value: 'none', label: t('unassigned') },
                        ...members.map((m) => ({ value: m.membershipId, label: m.displayName })),
                      ]}
                    />
                  ) : null}
                  <Button
                    disabled={busy}
                    onClick={() =>
                      change(selected, { status: selected.status === 'done' ? 'open' : 'done' })
                    }
                  >
                    {selected.status === 'done' ? t('reopen') : t('markDone')}
                  </Button>
                </div>
              ) : null}
              <p className="hint">{t('replyElsewhere')}</p>
            </Card>
          ) : null}
        </div>
      )}
    </section>
  );
}
