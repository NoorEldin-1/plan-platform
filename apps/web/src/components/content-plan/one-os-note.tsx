'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button, Icon, useConfirm, useToast } from '@plan/ui';
import { sendToOneOsAction, takeBackAction } from '../../app/(shell)/studio/plan/actions';
import type { PlanPost } from '../../lib/api/content-plan';
import { sendBlock } from './plan-logic';
import { attempt, usePlanErrors } from './use-plan';

/** Where an open post stands with One OS, and what can be done about it. Shows nothing when there is nothing to say. */
export function OneOsNote({
  post,
  dirty,
  canSend,
  onChanged,
}: {
  post: PlanPost;
  /** Unsaved changes in the panel: what is sent is what is saved, so saving comes first. */
  dirty: boolean;
  canSend: boolean;
  onChanged: (post: PlanPost) => void;
}) {
  const t = useTranslations('contentPlan');
  const errors = usePlanErrors();
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState<'send' | 'back' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const there = post.externalRef !== null;
  const block = sendBlock(post);
  if (!there && post.status !== 'ready') return null;

  const once = async (what: 'send' | 'back', fn: () => Promise<PlanPost | string>) => {
    if (running.current) return;
    running.current = true;
    setBusy(what);
    setError(null);
    const out = await fn();
    running.current = false;
    setBusy(null);
    if (typeof out === 'string') return setError(out);
    toast(t(what === 'send' ? 'oneOs.sentOne' : 'oneOs.takenBack'), {
      tone: 'green',
      icon: 'check',
    });
    onChanged(out);
  };
  const send = () =>
    once('send', async () => {
      const res = await attempt(() => sendToOneOsAction([post.id]));
      if (!res.ok) return errors.text(res.error);
      const r = res.data.results[0];
      return r?.ok && r.post
        ? r.post
        : (r?.message ?? errors.text({ code: r?.code ?? '', status: 0, message: '' }));
    });
  const takeBack = async () => {
    const ok = await confirm({
      title: t('oneOs.backTitle'),
      text: t('oneOs.backText'),
      confirmLabel: t('oneOs.back'),
      cancelLabel: t('cancel'),
    });
    if (!ok) return;
    await once('back', async () => {
      const res = await attempt(() => takeBackAction(post.id, post.version));
      return res.ok ? res.data : errors.text(res.error);
    });
  };

  const words = post.externalChanged
    ? t('oneOs.isChanged')
    : there
      ? t('oneOs.isThere')
      : block
        ? errors.text({ code: block, status: 0, message: '' })
        : t('oneOs.isReady');
  const out = post.channels.some((c) => c.state === 'published');
  return (
    <div
      className={`banner cp-one ${post.externalChanged ? 'warn' : ''}`}
      data-testid="one-os-note"
    >
      <Icon name={there ? 'link' : 'send'} size={18} />
      <div className="cp-grow">
        <span>{words}</span>
        {error ? (
          <p className="error-text" role="alert" dir="auto">
            {error}
          </p>
        ) : null}
        {dirty && canSend && (!there || post.externalChanged) ? (
          <p className="cp-sub">{t('oneOs.saveFirst')}</p>
        ) : null}
      </div>
      <span className="row wrap">
        {post.externalUrl ? (
          <a className="btn sm" href={post.externalUrl} target="_blank" rel="noopener noreferrer">
            {t('oneOs.open')}
          </a>
        ) : null}
        {canSend && there && !out ? (
          <Button
            size="sm"
            loading={busy === 'back'}
            disabled={dirty || busy !== null}
            onClick={() => void takeBack()}
          >
            {t('oneOs.back')}
          </Button>
        ) : null}
        {canSend && (!there || post.externalChanged) ? (
          <Button
            size="sm"
            variant="dark"
            loading={busy === 'send'}
            disabled={dirty || block !== null || busy !== null}
            onClick={() => void send()}
            data-testid="one-os-send-one"
          >
            {t(there ? 'oneOs.sendChanges' : 'oneOs.button')}
          </Button>
        ) : null}
      </span>
    </div>
  );
}
