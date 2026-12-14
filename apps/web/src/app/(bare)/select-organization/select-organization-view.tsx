'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  Input,
  LoadingState,
  NoAccessState,
  Segmented,
  useToast,
} from '@plan/ui';
import { BareFrame } from '../../../components/bare-frame';
import { COOKIES, writeCookie } from '../../../lib/prefs';
import type { SessionOrganization } from '../../../lib/session-model';
import { useFormat } from '../../../lib/use-format';
import { isDevToolsEnabled } from '../../../lib/dev-tools';
import { useViewTransition } from '../../../lib/view-transitions';
import { useSignOut } from '../../../components/sign-out';
import { createOrganizationAction } from './actions';

type Preview = 'ready' | 'loading' | 'empty' | 'error' | 'noaccess';

/** Organization picker (reference `/select-organization`). Suspended memberships are listed but not selectable. */
export function SelectOrganizationView({
  organizations,
  currentId,
  isOwner,
  csrfToken,
}: {
  organizations: SessionOrganization[];
  currentId: string | null;
  isOwner: boolean;
  /** Present for real sessions: sign-out is then a CSRF-protected POST. */
  csrfToken?: string;
}) {
  const t = useTranslations('orgs');
  const ts = useTranslations('states');
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const { push } = useViewTransition();
  const [preview, setPreview] = useState<Preview>('ready');
  const signOut = useSignOut(csrfToken);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [nameError, setNameError] = useState(false);
  const [busy, setBusy] = useState(false);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) {
      setNameError(true);
      return;
    }
    setBusy(true);
    const res = await createOrganizationAction(name);
    setBusy(false);
    if (!res.ok) {
      toast(t('createFailed'));
      return;
    }
    writeCookie(COOKIES.org, res.data.id);
    toast(t('created', { name: res.data.name }));
    router.refresh();
    push('/dashboard');
  };

  const choose = (o: SessionOrganization) => {
    writeCookie(COOKIES.org, o.id);
    toast(t('switchedTo', { name: o.name }));
    router.refresh();
    push('/dashboard');
  };

  return (
    <BareFrame
      actions={
        <>
          {signOut.form}
          <Button
            size="sm"
            icon="logout"
            onClick={() => (signOut.submit ? signOut.submit() : push('/login'))}
          >
            {t('signOut')}
          </Button>
        </>
      }
    >
      <div className="hm-orgs card">
        <div className="row between wrap" style={{ marginBottom: 6 }}>
          <div>
            <h1 className="hm-h">{t('heading')}</h1>
            <p className="muted" style={{ margin: '6px 0 0' }}>
              {t('sub')}
            </p>
          </div>
          {isDevToolsEnabled() ? (
            <Segmented
              aria-label={t('previewState')}
              value={preview}
              onChange={(v) => setPreview(v as Preview)}
              items={[
                { value: 'ready', label: t('previewReady') },
                { value: 'loading', label: t('previewLoading') },
                { value: 'empty', label: t('previewEmpty') },
                { value: 'error', label: t('previewError') },
                { value: 'noaccess', label: t('previewNoAccess') },
              ]}
            />
          ) : null}
        </div>

        <div className="hm-orglist" role="list">
          {preview === 'ready' && organizations.length === 0 ? (
            <EmptyState title={t('noOrgsTitle')} description={t('noOrgsText')} />
          ) : preview === 'ready' ? (
            organizations.map((o) => {
              const suspended = o.status === 'suspended';
              return (
                <div role="listitem" key={o.id} style={{ display: 'contents' }}>
                  <button
                    type="button"
                    className="hm-org"
                    disabled={suspended}
                    aria-current={!suspended && o.id === currentId ? 'true' : undefined}
                    onClick={() => choose(o)}
                    data-org={o.id}
                  >
                    <Avatar
                      decorative
                      size="lg"
                      name={o.name}
                      initials={o.initials}
                      color={o.color}
                    />
                    <span className="hm-org-main">
                      <b>{o.name}</b>
                      <span className="muted">
                        {o.roleLabel} · {f.num(o.members)} {t('members')}
                      </span>
                      {suspended ? (
                        <span className="hm-reason">
                          <Icon name="ban" size={13} />
                          {o.suspendedReason}
                        </span>
                      ) : o.lastUsed ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {t('lastUsed')} {f.rel(o.lastUsed, new Date('2026-12-10T09:30:00Z'))}
                        </span>
                      ) : null}
                    </span>
                    {suspended ? (
                      <Badge tone="red">{t('suspended')}</Badge>
                    ) : o.id === currentId ? (
                      <Badge tone="dark">{t('current')}</Badge>
                    ) : (
                      <Icon name="chevRight" size={18} flip />
                    )}
                  </button>
                </div>
              );
            })
          ) : preview === 'loading' ? (
            <LoadingState rows={5} label={ts('loading')} />
          ) : preview === 'empty' ? (
            <EmptyState title={ts('emptyTitle')} description={ts('emptyText')} />
          ) : preview === 'error' ? (
            <ErrorState
              title={ts('errorTitle')}
              description={ts('errorText')}
              onRetry={() => setPreview('ready')}
              retryLabel={ts('retry')}
            />
          ) : (
            <NoAccessState title={ts('noAccessTitle')} description={ts('noAccessText')} />
          )}
        </div>

        <div className="divider" />
        {isOwner ? (
          creating ? (
            <form onSubmit={create} noValidate data-testid="create-org-form">
              <Field label={t('createName')} error={nameError ? t('createNameError') : undefined}>
                <Input
                  autoFocus
                  maxLength={120}
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    if (nameError) setNameError(false);
                  }}
                />
              </Field>
              <div className="row gap-sm" style={{ marginTop: 12 }}>
                <Button type="submit" variant="primary" icon="plus" disabled={busy}>
                  {t('createSubmit')}
                </Button>
                <Button type="button" onClick={() => setCreating(false)} disabled={busy}>
                  {t('createCancel')}
                </Button>
              </div>
            </form>
          ) : (
            <Button icon="plus" onClick={() => setCreating(true)}>
              {t('create')}
            </Button>
          )
        ) : (
          <div className="hm-note">
            <Icon name="lock" size={15} />
            <span>{t('ownersOnly')}</span>
          </div>
        )}
      </div>
    </BareFrame>
  );
}
