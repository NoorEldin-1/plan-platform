'use client';

import { Badge, Button } from '@plan/ui';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  approveSupportAccessAction,
  denySupportAccessAction,
  revokeSupportAccessAction,
} from '../../app/(shell)/admin/support-access/actions';
import type { ActionResult } from '../../lib/api/org';
import { mfaRequiredHref, type SupportGrant } from '../../lib/api/support-access';

const TONE: Record<SupportGrant['status'], 'amber' | 'green' | 'gray' | 'red'> = {
  requested: 'amber',
  active: 'green',
  denied: 'gray',
  revoked: 'red',
  expired: 'gray',
};

/** Owner view of support access: decide requests (approve for at most `maxHours`), revoke active grants. */
export function SupportAccessView({
  grants,
  maxHours,
}: {
  grants: SupportGrant[];
  maxHours: number;
}) {
  const t = useTranslations('security.supportAccess');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [hours, setHours] = useState<Record<string, number>>({});
  const when = (iso: string | null): string =>
    iso
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(iso),
        )
      : '';

  const run = (fn: () => Promise<ActionResult<SupportGrant>>): void => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (result.ok) {
        router.refresh();
        return;
      }
      // Privileged decision without a second factor: step up, then come back here.
      if (result.error.code === 'MFA_REQUIRED') {
        router.push(mfaRequiredHref(pathname));
        return;
      }
      setError(t('failed'));
    });
  };

  if (grants.length === 0)
    return (
      <p className="muted" data-testid="support-access-empty">
        {t('empty')}
      </p>
    );

  return (
    <>
      {error ? (
        <div className="banner danger" role="alert">
          {error}
        </div>
      ) : null}
      <div className="table-wrap">
        <table className="table" data-testid="support-access-table">
          <caption className="sr-only">{t('caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('operator')}</th>
              <th scope="col">{t('reason')}</th>
              <th scope="col">{t('scope')}</th>
              <th scope="col">{t('status')}</th>
              <th scope="col">{t('expires')}</th>
              <th scope="col">
                <span className="sr-only">{t('actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {grants.map((g) => {
              const who = g.requestedBy.displayName ?? g.requestedBy.email ?? g.requestedBy.userId;
              const chosen = hours[g.id] ?? Math.min(g.requestedHours, maxHours);
              return (
                <tr key={g.id} data-testid="support-access-row" data-status={g.status}>
                  <td>
                    <bdi>{who}</bdi>
                  </td>
                  <td>
                    <bdi>{g.reason}</bdi>
                  </td>
                  <td>
                    <bdi>{(g.status === 'requested' ? g.requestedScope : g.scope).join(', ')}</bdi>
                  </td>
                  <td>
                    <Badge tone={TONE[g.status]}>{t(`statuses.${g.status}`)}</Badge>
                  </td>
                  <td>{g.status === 'active' ? when(g.expiresAt) : ''}</td>
                  <td>
                    <div className="row wrap">
                      {g.status === 'requested' ? (
                        <>
                          <label className="row">
                            <span className="sr-only">{t('hoursFor', { who })}</span>
                            <select
                              className="input"
                              value={chosen}
                              onChange={(e) =>
                                setHours((h) => ({ ...h, [g.id]: Number(e.target.value) }))
                              }
                            >
                              {Array.from({ length: maxHours }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>
                                  {t('hours', { count: n })}
                                </option>
                              ))}
                            </select>
                          </label>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={pending}
                            data-testid="support-access-approve"
                            onClick={() => run(() => approveSupportAccessAction(g.id, chosen))}
                          >
                            {t('approve')}
                          </Button>
                          <Button
                            size="sm"
                            disabled={pending}
                            data-testid="support-access-deny"
                            onClick={() => run(() => denySupportAccessAction(g.id))}
                          >
                            {t('deny')}
                          </Button>
                        </>
                      ) : null}
                      {g.status === 'active' ? (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={pending}
                          data-testid="support-access-revoke"
                          onClick={() => run(() => revokeSupportAccessAction(g.id))}
                        >
                          {t('revoke')}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
