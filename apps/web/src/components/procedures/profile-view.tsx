'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Card, Field, Input, Switch, Textarea, useToast } from '@plan/ui';
import { Select } from '../controls';
import { downloadLinkAction } from '../files/actions';
import {
  createCredentialAction,
  createEnvironmentAction,
  deleteCredentialAction,
  deleteEnvironmentAction,
  revealCredentialAction,
} from '../../app/(shell)/projects/[id]/profile/actions';
import type {
  EnvironmentCredential,
  EnvironmentKind,
  ProfileItem,
  ProfileSection,
  ProjectEnvironment,
  ProjectProfile,
} from '../../lib/api/procedures';

type Locale = 'en' | 'ar';

const KINDS: EnvironmentKind[] = ['staging', 'production', 'demo', 'docs', 'other'];
/** A revealed secret is hidden again after this long. */
const REVEAL_MS = 30_000;
const MASK = '••••••';

/** The Profile tab: environments with their test accounts, then the structure / logic / marketing material. */
export function ProfileView({ profile: p, locale }: { profile: ProjectProfile; locale: Locale }) {
  const t = useTranslations('procedures.profile');
  const sections: ProfileSection[] =
    p.access === 'full' ? ['structure', 'logic', 'environments', 'marketing'] : ['marketing'];
  return (
    <div className="stack" data-testid="profile-view" data-access={p.access}>
      {p.access === 'full' ? (
        <Card>
          <div className="row wrap gap-sm pc-tailor-head">
            <h2>{t('environments')}</h2>
          </div>
          <p className="pf-warn" role="note" data-testid="credentials-warning">
            {t('warning')}
          </p>
          {p.environments.length ? (
            <ul className="pf-envs">
              {p.environments.map((e) => (
                <EnvironmentCard key={e.id} env={e} profile={p} />
              ))}
            </ul>
          ) : (
            <p className="muted" data-testid="no-environments">
              {t('noEnvironments')}
            </p>
          )}
          {p.can.manage ? <EnvironmentForm projectId={p.projectId} /> : null}
        </Card>
      ) : (
        <p className="muted" data-testid="marketing-only">
          {t('marketingOnly')}
        </p>
      )}
      {sections.map((s) => (
        <Card key={s}>
          <h2>{t(`section.${s}`)}</h2>
          <SectionItems items={p.sections[s]} section={s} locale={locale} />
        </Card>
      ))}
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
  const [busy, setBusy] = useState(false);
  const remove = async () => {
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
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={busy}
            onClick={() => void remove()}
            data-testid="env-delete"
          >
            {t('deleteEnvironment')}
          </Button>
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

function EnvironmentForm({ projectId }: { projectId: string }) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<EnvironmentKind>('staging');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const https = /^https:\/\/\S+$/.test(url.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await createEnvironmentAction(projectId, {
      kind,
      label: label.trim(),
      url: url.trim(),
      requiresLogin,
      notes: notes.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return;
    }
    setOpen(false);
    setLabel('');
    setUrl('');
    setNotes('');
    setRequiresLogin(false);
    router.refresh();
  };

  if (!open) {
    return (
      <div>
        <Button size="sm" onClick={() => setOpen(true)} data-testid="env-add">
          {t('addEnvironment')}
        </Button>
      </div>
    );
  }
  return (
    <form className="stack pf-form" onSubmit={(e) => void submit(e)} data-testid="env-form">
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
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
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
    <form className="stack pf-form" onSubmit={(e) => void submit(e)} data-testid="cred-form">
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

function SectionItems({
  items,
  section,
  locale,
}: {
  items: ProfileItem[];
  section: ProfileSection;
  locale: Locale;
}) {
  const t = useTranslations('procedures.profile');
  const toast = useToast();
  const [previews, setPreviews] = useState<Record<string, string>>({});
  if (!items.length) {
    return (
      <p className="muted" data-testid={`section-empty-${section}`}>
        {t('sectionEmpty')}
      </p>
    );
  }
  const name = (i: ProfileItem) => (locale === 'ar' && i.nameAr ? i.nameAr : i.name);
  const media = (i: ProfileItem) =>
    i.file && /^(image|video)\//.test(i.file.mimeType) && i.file.usable;
  const link = async (fileId: string): Promise<string | null> => {
    const res = await downloadLinkAction(fileId);
    if (!res.ok) {
      toast(t('fileUnavailable'), { tone: 'amber', icon: 'lock' });
      return null;
    }
    return res.data.url;
  };

  return (
    <ul
      className={section === 'marketing' ? 'pf-items pf-gallery' : 'pf-items'}
      data-testid={`section-${section}`}
    >
      {items.map((i) => {
        const id = `${i.stageCode}-${i.key}`;
        const preview = previews[id];
        return (
          <li key={id} className="pf-item" data-testid={`profile-item-${id}`}>
            <span className="pc-code">{i.stageCode}</span>
            <span className="pf-item-name">{name(i)}</span>
            {i.linkKind === 'url' && i.url ? (
              <a href={i.url} target="_blank" rel="noopener noreferrer" className="pc-link">
                {t('open')}
              </a>
            ) : null}
            {i.linkKind === 'knowledge' && i.knowledge ? (
              <a href={`/knowledge/${encodeURIComponent(i.knowledge.id)}`} className="pc-link">
                {i.knowledge.title}
              </a>
            ) : null}
            {i.file ? (
              <span className="row wrap gap-sm">
                <span className="muted">{i.file.fileName}</span>
                {media(i) && !preview ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void link(i.file!.id).then(
                        (u) => u && setPreviews((cur) => ({ ...cur, [id]: u })),
                      )
                    }
                  >
                    {t('preview')}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!i.file.usable}
                  onClick={() => void link(i.file!.id).then((u) => u && window.location.assign(u))}
                >
                  {t('download')}
                </Button>
              </span>
            ) : null}
            {preview && i.file ? (
              i.file.mimeType.startsWith('video/') ? (
                <video className="pf-media" src={preview} controls preload="metadata" />
              ) : (
                <img className="pf-media" src={preview} alt={name(i)} />
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
