'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, Field, Input } from '@plan/ui';
import {
  grantAccessAction,
  inviteClientAction,
  requestApprovalAction,
  revokeAccessAction,
  shareAction,
  unshareAction,
} from '../../app/(shell)/projects/[id]/client-access/actions';
import type { ClientAccessOverview, ClientShare, ShareableType } from '../../lib/api/portal';
import { useFormat } from '../../lib/use-format';
import { usePortalActions } from './use-portal-actions';
import { Select } from '../controls';

/** Staff side: who in the client may open this project, and exactly what they may see. Nothing is shared by default. */
export function ClientAccessView({
  projectId,
  overview,
}: {
  projectId: string;
  overview: ClientAccessOverview;
}) {
  const t = useTranslations('clientAccess');
  const f = useFormat();
  const { exec } = usePortalActions();
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [pick, setPick] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [issued, setIssued] = useState<{ email: string; inviteLink: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Who the next share is addressed to: nobody picked = every client with access to the project.
  const [audience, setAudience] = useState<string[]>([]);
  const nameOf = (membershipId: string) =>
    overview.grants.find((g) => g.membershipId === membershipId)?.displayName ?? '';

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    await fn();
    setBusy(null);
  }

  const shareRow = (
    key: string,
    label: string,
    type: ShareableType,
    id: string,
    share: ClientShare | null,
    extra?: { revision?: number | null; canShare?: boolean },
  ) => (
    <li key={key} className="pt-share-row" data-testid={`share-row-${type}`}>
      <div>
        <strong>{label}</strong>
        {share ? (
          <>
            {' '}
            <Badge tone="green">
              {share.revision ? t('sharedRevision', { n: share.revision }) : t('shared')}
            </Badge>{' '}
            <Badge>
              {share.audience === 'named'
                ? t('sharedWith', { names: share.recipientIds.map(nameOf).join(', ') })
                : t('sharedWithAll')}
            </Badge>
          </>
        ) : (
          <>
            {' '}
            <Badge>{t('notShared')}</Badge>
          </>
        )}
      </div>
      <div className="row wrap">
        {share ? (
          <Button
            size="sm"
            loading={busy === key}
            onClick={() =>
              run(key, () => exec(unshareAction(projectId, share.id), t('unsharedToast')))
            }
          >
            {t('unshare')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="dark"
            disabled={extra?.canShare === false}
            loading={busy === key}
            onClick={() =>
              run(key, () =>
                exec(
                  shareAction(projectId, type, id, extra?.revision ?? undefined, audience),
                  t('sharedToast'),
                ),
              )
            }
          >
            {t('share')}
          </Button>
        )}
      </div>
    </li>
  );

  return (
    <div data-testid="client-access-view">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
      </div>

      {overview.procedureHold ? (
        <p className="pc-warn" role="status" data-testid="procedure-hold">
          {t('procedureHold', {
            stage: `${overview.procedureHold.requires.code} ${
              locale === 'ar'
                ? overview.procedureHold.requires.nameAr
                : overview.procedureHold.requires.name
            }`,
          })}{' '}
          {overview.procedureHold.current
            ? t('procedureHoldCurrent', {
                stage: `${overview.procedureHold.current.code} ${
                  locale === 'ar'
                    ? overview.procedureHold.current.nameAr
                    : overview.procedureHold.current.name
                }`,
              })
            : null}
        </p>
      ) : null}

      <section className="pt-section" aria-labelledby="ca-clients">
        <h2 id="ca-clients">{t('clients')}</h2>
        {overview.grants.length === 0 ? <p className="muted">{t('noClients')}</p> : null}
        <ul className="pt-list">
          {overview.grants.map((g) => (
            <li key={g.id}>
              <Card className="pt-share-row" data-testid="client-grant">
                <div>
                  <strong>{g.displayName}</strong>
                  <div className="muted">{g.email}</div>
                  <div className="muted">{t('since', { date: f.dateLong(g.createdAt) })}</div>
                </div>
                <Button
                  size="sm"
                  loading={busy === g.id}
                  onClick={() =>
                    run(g.id, () => exec(revokeAccessAction(projectId, g.id), t('revokedToast')))
                  }
                >
                  {t('revoke')}
                </Button>
              </Card>
            </li>
          ))}
        </ul>
        {overview.eligibleClients.length > 0 ? (
          <div className="row wrap" style={{ marginTop: 12, alignItems: 'flex-end' }}>
            <Field label={t('addClient')}>
              <Select
                value={pick}
                onChange={setPick}
                placeholder={t('choose')}
                options={overview.eligibleClients.map((c) => ({
                  value: c.membershipId,
                  label: `${c.displayName} (${c.email})`,
                }))}
              />
            </Field>
            <Button
              variant="dark"
              disabled={!pick}
              loading={busy === 'grant'}
              onClick={() =>
                run('grant', async () => {
                  const r = await exec(grantAccessAction(projectId, pick), t('grantedToast'));
                  if (r.ok) setPick('');
                })
              }
            >
              {t('grant')}
            </Button>
          </div>
        ) : null}
        <form
          className="row wrap"
          style={{ marginTop: 12, alignItems: 'flex-end' }}
          onSubmit={(e) => {
            e.preventDefault();
            void run('invite', async () => {
              const r = await exec(
                inviteClientAction(projectId, inviteEmail.trim(), locale),
                t('invitedToast'),
              );
              if (r.ok) {
                setIssued({ email: r.data.email, inviteLink: r.data.inviteLink });
                setInviteEmail('');
              }
            });
          }}
        >
          <Field label={t('inviteLabel')} hint={t('inviteHint')}>
            <Input
              type="email"
              inputMode="email"
              autoComplete="off"
              dir="ltr"
              placeholder="client@company.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              data-testid="client-invite-email"
            />
          </Field>
          <Button
            type="submit"
            variant="dark"
            disabled={!/^\S+@\S+\.\S+$/.test(inviteEmail.trim())}
            loading={busy === 'invite'}
          >
            {t('inviteSend')}
          </Button>
        </form>
        {issued ? (
          <Field label={t('inviteLink', { email: issued.email })} hint={t('inviteLinkHint')}>
            <Input
              className="mono"
              dir="ltr"
              readOnly
              value={issued.inviteLink}
              data-testid="client-invite-link"
              onFocus={(e) => e.currentTarget.select()}
            />
          </Field>
        ) : null}
      </section>

      {overview.grants.length > 0 ? (
        <fieldset className="pt-section" data-testid="share-audience">
          <legend>{t('audience')}</legend>
          <p className="muted">{t('audienceHint')}</p>
          {overview.grants.map((g) => (
            <label key={g.membershipId} className="row gap-sm">
              <input
                type="checkbox"
                checked={audience.includes(g.membershipId)}
                onChange={(e) =>
                  setAudience((cur) =>
                    e.target.checked
                      ? [...cur, g.membershipId]
                      : cur.filter((m) => m !== g.membershipId),
                  )
                }
              />
              {g.displayName}
            </label>
          ))}
        </fieldset>
      ) : null}

      <section className="pt-section" aria-labelledby="ca-ms">
        <h2 id="ca-ms">{t('milestones')}</h2>
        {overview.milestones.length === 0 ? <p className="muted">{t('none')}</p> : null}
        <ul className="pt-list">
          {overview.milestones.map((m) =>
            shareRow(
              `m${m.id}`,
              `${m.name} · ${f.dateLong(m.dueDate)}`,
              'milestone',
              m.id,
              m.share,
            ),
          )}
        </ul>
      </section>

      <section className="pt-section" aria-labelledby="ca-dl">
        <h2 id="ca-dl">{t('deliverables')}</h2>
        {overview.deliverables.length === 0 ? (
          <p className="muted" data-testid="no-deliverables">
            {t('noDeliverables')}{' '}
            <a href={`/projects/${projectId}/files`} className="pc-link">
              {t('openFiles')}
            </a>
          </p>
        ) : null}
        <ul className="pt-list">
          {overview.deliverables.map((d) => (
            <li key={d.id}>
              <Card className="pt-item">
                <ul className="pt-list">
                  {shareRow(`d${d.id}`, d.name, 'deliverable', d.id, d.share, {
                    revision: d.latestRevision,
                    canShare: d.latestRevision !== null,
                  })}
                </ul>
                {d.latestRevision === null ? <p className="muted">{t('noVersion')}</p> : null}
                {d.share ? (
                  <div className="row wrap">
                    {d.approval ? (
                      <Badge tone={d.approval.status === 'approved' ? 'green' : 'amber'}>
                        {t('approval', { status: d.approval.status, n: d.approval.revision })}
                      </Badge>
                    ) : null}
                    <Button
                      size="sm"
                      loading={busy === `a${d.id}`}
                      onClick={() =>
                        run(`a${d.id}`, () =>
                          exec(requestApprovalAction(projectId, d.id), t('approvalRequested')),
                        )
                      }
                    >
                      {t('requestApproval')}
                    </Button>
                  </div>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section className="pt-section" aria-labelledby="ca-cm">
        <h2 id="ca-cm">{t('comments')}</h2>
        {overview.comments.length === 0 ? <p className="muted">{t('none')}</p> : null}
        <ul className="pt-list">
          {overview.comments.map((c) =>
            shareRow(
              `c${c.id}`,
              `${c.authorName}: ${c.text.length > 80 ? `${c.text.slice(0, 80)}…` : c.text}`,
              'comment',
              c.id,
              c.share,
            ),
          )}
        </ul>
      </section>
    </div>
  );
}
