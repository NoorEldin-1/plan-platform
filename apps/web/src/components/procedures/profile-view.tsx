'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import {
  Badge,
  Button,
  Card,
  Field,
  Icon,
  Input,
  Modal,
  Switch,
  Textarea,
  useConfirm,
  useToast,
} from '@plan/ui';
import { Select } from '../controls';
import { ProfileSectionCard } from './profile-section';
import {
  createCredentialAction,
  createEnvironmentAction,
  deleteCredentialAction,
  deleteEnvironmentAction,
  revealCredentialAction,
  updateEnvironmentAction,
} from '../../app/(shell)/projects/[id]/profile/actions';
import type {
  EnvironmentCredential,
  EnvironmentKind,
  ProfileSection,
  ProjectEnvironment,
  ProjectProfile,
} from '../../lib/api/procedures';

type Locale = 'en' | 'ar';

const KINDS: EnvironmentKind[] = ['staging', 'production', 'demo', 'docs', 'other'];
/** A revealed secret is hidden again after this long. */
const REVEAL_MS = 30_000;
const MASK = '••••••';

/** The Profile tab: environments with their test accounts, then the structure / logic / links / marketing material. */
export function ProfileView({ profile: p, locale }: { profile: ProjectProfile; locale: Locale }) {
  const t = useTranslations('procedures.profile');
  const sections: ProfileSection[] =
    p.access === 'full' ? ['structure', 'logic', 'environments', 'marketing'] : ['marketing'];
  return (
    <div className="pf-page" data-testid="profile-view" data-access={p.access}>
      {p.access === 'full' ? (
        <Card
          title={t('environments')}
          sub={t('environmentsSub')}
          actions={p.can.manage ? <EnvironmentDialog projectId={p.projectId} /> : null}
        >
          {p.environments.length ? (
            <ul className="pf-envs">
              {p.environments.map((e) => (
                <EnvironmentCard key={e.id} env={e} profile={p} />
              ))}
            </ul>
          ) : (
            <p className="pf-empty" data-testid="no-environments">
              {t('noEnvironments')}
            </p>
          )}
          <p className="pf-warn" role="note" data-testid="credentials-warning">
            <Icon name="lock" size={14} /> {t('warning')}
          </p>
        </Card>
      ) : (
        <p className="muted" data-testid="marketing-only">
          {t('marketingOnly')}
        </p>
      )}
      <div className="pf-sections">
        {sections.map((s) => (
          <ProfileSectionCard key={s} section={s} profile={p} locale={locale} />
        ))}
      </div>
    </div>
  );
}

function EnvironmentCard({
  env,
  profile: p,
}: {
  env: ProjectEnvironment;
  profile: ProjectProfile;
}) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    const ok = await confirm({
      title: t('deleteEnvironmentTitle', { name: env.label }),
      text: t('deleteEnvironmentText'),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await deleteEnvironmentAction(p.projectId, env.id);
    setBusy(false);
    if (!res.ok) toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
    else router.refresh();
  };
  return (
    <li className="pf-env" data-testid={`env-${env.id}`} data-kind={env.kind}>
      <div className="row wrap gap-sm">
        <Badge tone={env.kind === 'production' ? 'red' : 'blue'}>{t(`kind.${env.kind}`)}</Badge>
        <b>{env.label}</b>
        {env.requiresLogin ? (
          <Badge tone="amber" data-testid="login-required">
            {t('loginRequired')}
          </Badge>
        ) : null}
      </div>
      <a className="pf-url" href={env.url} target="_blank" rel="noopener noreferrer">
        {env.url}
      </a>
      {env.notes ? <p className="muted">{env.notes}</p> : null}
      {env.credentials.length ? (
        <ul className="pf-creds">
          {env.credentials.map((c) => (
            <CredentialRow key={c.id} cred={c} env={env} profile={p} />
          ))}
        </ul>
      ) : null}
      {p.can.manage ? (
        <div className="pf-env-foot">
          <CredentialForm projectId={p.projectId} envId={env.id} />
          <span className="pf-acts">
            <EnvironmentDialog projectId={p.projectId} env={env} />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="trash"
              aria-label={t('deleteNamed', { name: env.label })}
              disabled={busy}
              onClick={() => void remove()}
              data-testid="env-delete"
            />
          </span>
        </div>
      ) : null}
    </li>
  );
}

function CredentialRow({
  cred,
  env,
  profile: p,
}: {
  cred: EnvironmentCredential;
  env: ProjectEnvironment;
  profile: ProjectProfile;
}) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const reveal = async (): Promise<string | null> => {
    setBusy(true);
    const res = await revealCredentialAction(p.projectId, env.id, cred.id);
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return null;
    }
    setSecret(res.data.secret);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSecret(null), REVEAL_MS);
    return res.data.secret;
  };
  const copy = async () => {
    const value = secret ?? (await reveal());
    if (value === null) return;
    try {
      await navigator.clipboard.writeText(value);
      toast(t('copied'), { tone: 'green', icon: 'check' });
    } catch {
      toast(t('copyFailed'), { tone: 'red', icon: 'alert' });
    }
  };
  const remove = async () => {
    const ok = await confirm({
      title: t('deleteAccountTitle', { name: cred.label }),
      text: t('deleteAccountText'),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await deleteCredentialAction(p.projectId, env.id, cred.id);
    setBusy(false);
    if (!res.ok) toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
    else router.refresh();
  };

  return (
    <li className="pf-cred" data-testid={`cred-${cred.id}`}>
      <span className="pf-cred-label">{cred.label}</span>
      <span className="mono pf-cred-user">{cred.username}</span>
      <span className="mono pf-secret" data-testid="cred-secret" aria-live="polite">
        {secret ?? MASK}
      </span>
      <span className="pf-cred-act">
        {p.can.reveal ? (
          <>
            {secret === null ? (
              <Button
                size="sm"
                icon="eye"
                disabled={busy}
                onClick={() => void reveal()}
                data-testid="cred-reveal"
              >
                {t('reveal')}
              </Button>
            ) : (
              <Button size="sm" icon="eye" onClick={() => setSecret(null)} data-testid="cred-hide">
                {t('hide')}
              </Button>
            )}
            <Button
              size="sm"
              icon="copy"
              disabled={busy}
              onClick={() => void copy()}
              data-testid="cred-copy"
            >
              {t('copy')}
            </Button>
          </>
        ) : null}
        {p.can.manage ? (
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={busy}
            onClick={() => void remove()}
            data-testid="cred-delete"
          >
            {t('delete')}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** "Add environment", or the pencil of an existing one: the same form in a dialog. */
function EnvironmentDialog({ projectId, env }: { projectId: string; env?: ProjectEnvironment }) {
  const t = useTranslations('procedures.profile');
  const [open, setOpen] = useState(false);
  return (
    <>
      {env ? (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="edit"
          aria-label={t('editNamed', { name: env.label })}
          onClick={() => setOpen(true)}
          data-testid="env-edit"
        />
      ) : (
        <Button size="sm" icon="plus" onClick={() => setOpen(true)} data-testid="env-add">
          {t('addEnvironment')}
        </Button>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={env ? t('editEnvironment') : t('addEnvironment')}
        closeLabel={t('close')}
        width="520px"
      >
        <EnvironmentForm projectId={projectId} env={env} onClose={() => setOpen(false)} />
      </Modal>
    </>
  );
}

function EnvironmentForm({
  projectId,
  env,
  onClose,
}: {
  projectId: string;
  env: ProjectEnvironment | undefined;
  onClose: () => void;
}) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const [kind, setKind] = useState<EnvironmentKind>(env?.kind ?? 'staging');
  const [label, setLabel] = useState(env?.label ?? '');
  const [url, setUrl] = useState(env?.url ?? '');
  const [requiresLogin, setRequiresLogin] = useState(env?.requiresLogin ?? false);
  const [notes, setNotes] = useState(env?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const https = /^https:\/\/\S+$/.test(url.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const body = {
      kind,
      label: label.trim(),
      url: url.trim(),
      requiresLogin,
      notes: notes.trim(),
    };
    const res = env
      ? await updateEnvironmentAction(projectId, env.id, body)
      : await createEnvironmentAction(projectId, body);
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return;
    }
    onClose();
    router.refresh();
  };

  return (
    <form className="pf-form" onSubmit={(e) => void submit(e)} data-testid="env-form">
      <Field label={t('kindLabel')}>
        <Select
          value={kind}
          onChange={(v) => setKind(v as EnvironmentKind)}
          options={KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
          testId="env-kind"
        />
      </Field>
      <Field label={t('label')}>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} data-testid="env-label" />
      </Field>
      <Field label={t('url')} hint={t('httpsOnly')}>
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          inputMode="url"
          placeholder="https://"
          data-testid="env-url"
        />
      </Field>
      <Switch
        label={t('loginRequired')}
        checked={requiresLogin}
        onChange={(e) => setRequiresLogin(e.target.checked)}
        data-testid="env-login"
      />
      <Field label={t('notes')}>
        <Textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          data-testid="env-notes"
        />
      </Field>
      <div className="row gap-sm">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !label.trim() || !https}
          data-testid="env-save"
        >
          {t('save')}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

function CredentialForm({ projectId, envId }: { projectId: string; envId: string }) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await createCredentialAction(projectId, envId, {
      label: label.trim(),
      username: username.trim(),
      secret,
    });
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return;
    }
    setOpen(false);
    setLabel('');
    setUsername('');
    setSecret('');
    router.refresh();
  };

  if (!open) {
    return (
      <Button size="sm" icon="plus" onClick={() => setOpen(true)} data-testid="cred-add">
        {t('addAccount')}
      </Button>
    );
  }
  return (
    <form className="pf-form" onSubmit={(e) => void submit(e)} data-testid="cred-form">
      <Field label={t('accountLabel')}>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} data-testid="cred-label" />
      </Field>
      <Field label={t('username')}>
        <Input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="off"
          data-testid="cred-username"
        />
      </Field>
      <Field label={t('secret')}>
        <Input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          autoComplete="new-password"
          data-testid="cred-secret-input"
        />
      </Field>
      <div className="row gap-sm">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !label.trim() || !secret}
          data-testid="cred-save"
        >
          {t('save')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
