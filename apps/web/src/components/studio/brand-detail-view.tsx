'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState } from '@plan/ui';
import {
  addBrandMemberAction,
  assignBrandAccountAction,
  removeBrandMemberAction,
  unassignBrandAccountAction,
  updateBrandAction,
} from '../../app/(shell)/studio/actions';
import type { BrandDetail, Campaign } from '../../lib/api/studio';
import { PageHead } from '../organization/page-state';
import { useStudioLabels } from './use-labels';
import { useStudioActions } from './use-studio-actions';
import { Select } from '../controls';

export type Loaded<T> = { ok: true; data: T } | { ok: false; reason: 'forbidden' | 'failed' };

interface Props {
  brand: BrandDetail;
  campaigns: Loaded<Campaign[]>;
  /** Connected accounts that belong to no brand yet. */
  assignable: Loaded<{ id: string; provider: string; name: string }[]>;
  /** Active members that are not part of the brand yet. */
  candidates: Loaded<{ membershipId: string; displayName: string }[]>;
}

function SectionError({ reason, what }: { reason: 'forbidden' | 'failed'; what: string }) {
  const t = useTranslations('studioHub.brand');
  return (
    <p className="banner warn" role="status" data-testid="section-error">
      {reason === 'forbidden' ? t('sectionForbidden', { what }) : t('sectionFailed', { what })}
    </p>
  );
}

export function BrandDetailView({ brand, campaigns, assignable, candidates }: Props) {
  const t = useTranslations('studioHub.brand');
  const tb = useTranslations('studioAdmin.brands');
  const tcs = useTranslations('studioAdmin.campaigns');
  const { exec } = useStudioActions();
  const labels = useStudioLabels();
  const [member, setMember] = useState('');
  const [account, setAccount] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const archived = brand.status === 'archived';
  const manage = brand.canManage;
  const locked = !manage || archived;

  /** One mutation at a time: a second click while it runs is ignored. */
  async function run(key: string, ...args: Parameters<typeof exec>) {
    if (pending) return { ok: false as const, message: '' };
    setPending(key);
    try {
      return await exec(...args);
    } finally {
      setPending(null);
    }
  }
  const archivedMessages = { INVALID_STATE: t('archivedRefusal') };

  return (
    <>
      <PageHead
        title={brand.name}
        sub={brand.description ?? t('sub')}
        actions={
          <>
            <Badge tone={archived ? 'gray' : 'green'}>{tb(`status.${brand.status}`)}</Badge>
            {manage ? (
              <Button
                size="sm"
                disabled={pending !== null}
                onClick={() =>
                  void run(
                    'status',
                    updateBrandAction(brand.id, brand.version, {
                      status: archived ? 'active' : 'archived',
                    }),
                    archived ? tb('restoredToast') : tb('archivedToast'),
                  )
                }
              >
                {archived ? tb('restore') : tb('archive')}
              </Button>
            ) : null}
          </>
        }
      />
      <p>
        <Link href="/studio/brands">{t('back')}</Link>
      </p>
      {archived ? (
        <div className="banner warn" role="status" data-testid="brand-archived">
          {t('archivedNote')}
        </div>
      ) : null}
      <div className="grid g2">
        <Card data-testid="brand-members">
          <h2 className="h3">{t('members')}</h2>
          {brand.members.length === 0 ? (
            <p className="muted">{t('noMembers')}</p>
          ) : (
            <ul className="col" style={{ listStyle: 'none', padding: 0 }}>
              {brand.members.map((m) => (
                <li
                  key={m.membershipId}
                  className="row"
                  style={{ justifyContent: 'space-between' }}
                  data-testid="brand-member"
                >
                  <span>{m.displayName}</span>
                  {!locked ? (
                    <Button
                      size="sm"
                      disabled={pending !== null}
                      aria-label={t('removeMember', { name: m.displayName })}
                      onClick={() =>
                        void run(
                          `m-${m.membershipId}`,
                          removeBrandMemberAction(brand.id, m.membershipId),
                          t('memberRemoved'),
                        )
                      }
                    >
                      {t('remove')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {manage && !candidates.ok ? (
            <SectionError reason={candidates.reason} what={t('memberPicker')} />
          ) : null}
          {!locked && candidates.ok && candidates.data.length > 0 ? (
            <div className="row wrap">
              <Select
                aria-label={t('pickMember')}
                value={member}
                onChange={setMember}
                options={[
                  { value: '', label: t('pickMember') },
                  ...candidates.data.map((c) => ({ value: c.membershipId, label: c.displayName })),
                ]}
              />
              <Button
                disabled={!member || pending !== null}
                onClick={async () => {
                  const r = await run(
                    'add-member',
                    addBrandMemberAction(brand.id, member),
                    t('memberAdded'),
                    archivedMessages,
                  );
                  if (r.ok) setMember('');
                }}
              >
                {t('addMember')}
              </Button>
            </div>
          ) : null}
        </Card>

        <Card data-testid="brand-accounts">
          <h2 className="h3">{t('accounts')}</h2>
          {brand.accounts.length === 0 ? (
            <p className="muted">{t('noAccounts')}</p>
          ) : (
            <ul className="col" style={{ listStyle: 'none', padding: 0 }}>
              {brand.accounts.map((a) => (
                <li
                  key={a.socialAccountId}
                  className="row"
                  style={{ justifyContent: 'space-between' }}
                  data-testid="brand-account"
                >
                  <span>
                    {a.displayName} <span className="muted">({labels.provider(a.provider)})</span>{' '}
                    {a.status !== 'connected' ? (
                      <Badge tone="amber">{t('needsAttention')}</Badge>
                    ) : null}
                  </span>
                  {!locked ? (
                    <Button
                      size="sm"
                      disabled={pending !== null}
                      aria-label={t('unassignAccount', { name: a.displayName })}
                      onClick={() =>
                        void run(
                          `a-${a.socialAccountId}`,
                          unassignBrandAccountAction(brand.id, a.socialAccountId),
                          t('accountUnassigned'),
                        )
                      }
                    >
                      {t('unassign')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {!assignable.ok ? (
            <SectionError reason={assignable.reason} what={t('accountPicker')} />
          ) : null}
          {!locked && assignable.ok && assignable.data.length > 0 ? (
            <div className="row wrap">
              <Select
                aria-label={t('pickAccount')}
                value={account}
                onChange={setAccount}
                options={[
                  { value: '', label: t('pickAccount') },
                  ...assignable.data.map((a) => ({
                    value: a.id,
                    label: `${a.name} (${labels.provider(a.provider)})`,
                  })),
                ]}
              />
              <Button
                disabled={!account || pending !== null}
                onClick={async () => {
                  const r = await run(
                    'assign',
                    assignBrandAccountAction(brand.id, account),
                    t('accountAssigned'),
                    archivedMessages,
                  );
                  if (r.ok) setAccount('');
                }}
              >
                {t('assignAccount')}
              </Button>
            </div>
          ) : null}
        </Card>
      </div>

      <h2 className="h3" style={{ marginTop: 24 }}>
        {t('campaigns')}
      </h2>
      {!campaigns.ok ? (
        <SectionError reason={campaigns.reason} what={t('campaigns')} />
      ) : campaigns.data.length === 0 ? (
        <EmptyState icon="megaphone" title={tcs('emptyTitle')} description={t('noCampaigns')} />
      ) : (
        <ul className="col" style={{ listStyle: 'none', padding: 0 }} data-testid="brand-campaigns">
          {campaigns.data.map((c) => (
            <li key={c.id} className="row wrap">
              <Link href={`/studio/campaigns/${c.id}`}>{c.name}</Link>
              <Badge tone="gray">{tcs(`status.${c.status}`)}</Badge>
            </li>
          ))}
        </ul>
      )}
      {archived ? <p className="muted">{t('archivedCampaigns')}</p> : null}
    </>
  );
}
