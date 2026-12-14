'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Segmented,
  Select,
  Textarea,
  useToast,
} from '@plan/ui';
import {
  placeLegalHoldAction,
  releaseLegalHoldAction,
} from '../../app/(shell)/admin/legal-holds/actions';
import type { LegalHold, LegalHoldScope } from '../../lib/api/legal-holds';

export interface HoldOption {
  id: string;
  label: string;
}

/**
 * Legal holds (admin): place a hold on a project or on a person's data, see what is held and release a hold with a
 * reason. A held project or person cannot be deleted and their stored AI content is not purged; every placement and
 * release is written to the audit log by the API.
 */
export function LegalHoldsView({
  holds,
  projects,
  users,
}: {
  holds: LegalHold[];
  projects: HoldOption[];
  users: HoldOption[];
}) {
  const t = useTranslations('legalHolds');
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useState<'active' | 'released' | 'all'>('active');
  const [scope, setScope] = useState<LegalHoldScope>('project');
  const [subject, setSubject] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [releaseReason, setReleaseReason] = useState('');

  const options = scope === 'project' ? projects : users;
  const shown = holds.filter((h) => filter === 'all' || h.status === filter);
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });

  const place = async () => {
    setError(null);
    if (!subject) return setError(t('subjectRequired'));
    if (!reason.trim()) return setError(t('reasonRequired'));
    setBusy(true);
    const res = await placeLegalHoldAction(
      scope === 'project'
        ? { scope, projectId: subject, reason: reason.trim() }
        : { scope, userId: subject, reason: reason.trim() },
    );
    setBusy(false);
    if (!res.ok) {
      setError(
        res.error.code === 'LEGAL_HOLD_ALREADY_PLACED'
          ? t('alreadyHeld')
          : res.error.code === 'NOT_FOUND'
            ? t('subjectGone')
            : t('placeFailed'),
      );
      return;
    }
    setSubject('');
    setReason('');
    toast(t('placed'), { tone: 'green', icon: 'check' });
    router.refresh();
  };

  const release = async (h: LegalHold) => {
    if (!releaseReason.trim()) return;
    setBusy(true);
    const res = await releaseLegalHoldAction(h.id, h.version, releaseReason.trim());
    setBusy(false);
    if (!res.ok) {
      toast(res.error.code === 'STALE_VERSION' ? t('stale') : t('releaseFailed'), {
        tone: 'red',
        icon: 'alert',
      });
      router.refresh();
      return;
    }
    setReleasing(null);
    setReleaseReason('');
    toast(t('released'), { tone: 'green', icon: 'check' });
    router.refresh();
  };

  return (
    <section aria-label={t('title')} data-testid="legal-holds">
      <p className="muted">{t('explain')}</p>

      <Card data-testid="hold-form">
        <h2 className="h3">{t('place')}</h2>
        <div className="row wrap">
          <Segmented
            aria-label={t('scope')}
            value={scope}
            onChange={(v) => {
              setScope(v as LegalHoldScope);
              setSubject('');
            }}
            items={[
              { value: 'project', label: t('scopeProject') },
              { value: 'user', label: t('scopeUser') },
            ]}
          />
          <Field label={scope === 'project' ? t('project') : t('person')}>
            <Select
              value={subject}
              onChange={setSubject}
              placeholder={t('choose')}
              emptyLabel={t('noOptions')}
              options={options.map((o) => ({ value: o.id, label: o.label }))}
            />
          </Field>
        </div>
        <Field label={t('reason')} hint={t('reasonHint')} {...(error ? { error } : {})}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={1000}
            rows={2}
          />
        </Field>
        <Button variant="dark" disabled={busy} onClick={place}>
          {t('placeAction')}
        </Button>
      </Card>

      <div className="row wrap mt mb">
        <Segmented
          aria-label={t('filter')}
          value={filter}
          onChange={(v) => setFilter(v as typeof filter)}
          items={[
            { value: 'active', label: t('active') },
            { value: 'released', label: t('releasedFilter') },
            { value: 'all', label: t('all') },
          ]}
        />
      </div>

      {shown.length === 0 ? (
        <EmptyState icon="shield" title={t('zero')} description={t('zeroText')} />
      ) : (
        <Card>
          <table className="table" data-testid="hold-table">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('col.subject')}</th>
                <th scope="col">{t('col.reason')}</th>
                <th scope="col">{t('col.placed')}</th>
                <th scope="col">{t('col.status')}</th>
                <th scope="col">
                  <span className="sr-only">{t('col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((h) => (
                <tr key={h.id} data-testid="hold-row" data-status={h.status}>
                  <th scope="row">
                    <strong>{h.subject.label || h.subject.id}</strong>
                    <div className="muted">
                      {h.scope === 'project' ? t('scopeProject') : t('scopeUser')}
                      {h.subject.detail ? ` · ${h.subject.detail}` : ''}
                    </div>
                  </th>
                  <td>{h.reason}</td>
                  <td>{when(h.placedAt)}</td>
                  <td>
                    <Badge tone={h.status === 'active' ? 'red' : 'gray'}>
                      {h.status === 'active' ? t('statusActive') : t('statusReleased')}
                    </Badge>
                    {h.releasedAt ? (
                      <div className="muted">
                        {when(h.releasedAt)} · {h.releaseReason}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {h.status === 'active' ? (
                      releasing === h.id ? (
                        <div className="stack">
                          <Field label={t('releaseReason')}>
                            <Textarea
                              value={releaseReason}
                              onChange={(e) => setReleaseReason(e.target.value)}
                              maxLength={1000}
                              rows={2}
                            />
                          </Field>
                          <div className="row">
                            <Button
                              variant="dark"
                              size="sm"
                              disabled={busy || !releaseReason.trim()}
                              onClick={() => release(h)}
                            >
                              {t('confirmRelease')}
                            </Button>
                            <Button size="sm" onClick={() => setReleasing(null)}>
                              {t('cancel')}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => {
                            setReleasing(h.id);
                            setReleaseReason('');
                          }}
                        >
                          {t('release')}
                        </Button>
                      )
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}
