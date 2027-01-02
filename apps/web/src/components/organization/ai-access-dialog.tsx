'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, LoadingState, Modal, useConfirm, useToast } from '@plan/ui';
import {
  listMemberAiAccessAction,
  revokeMemberAiAccessAction,
} from '../../app/(shell)/organization/actions';
import type { Member, MemberAiAccess } from '../../lib/api/org';
import { friendlyClientName } from '../../lib/mcp-client-name';
import { useErrorMessage } from './use-org-actions';

/** AI apps and personal tokens that act in one member's name, for whoever may suspend them: cut one, or all. */
export function AiAccessDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const t = useTranslations('org.members.aiAccess');
  const tServer = useTranslations('mcpServer');
  const format = useFormatter();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const [items, setItems] = useState<MemberAiAccess[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await listMemberAiAccessAction(member.id);
    if (r.ok) setItems(r.data);
    else setError(message(r.error));
  }, [member.id, message]);
  useEffect(() => {
    void load();
  }, [member.id]);

  const nameOf = (a: MemberAiAccess) =>
    (a.kind === 'token' ? a.name : friendlyClientName(a.name)) ?? tServer('activity.unknownClient');
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  async function cut(one?: MemberAiAccess) {
    const ok = await confirm({
      title: one
        ? t('cutTitle', { name: nameOf(one) })
        : t('cutAllTitle', { name: member.displayName }),
      text: t('cutText', { name: member.displayName }),
      confirmLabel: one ? t('cut') : t('cutAll'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    const r = await revokeMemberAiAccessAction(member.id, one?.id);
    setBusy(false);
    if (r.ok) toast(t('done'), { tone: 'green', icon: 'check' });
    else setError(message(r.error));
    await load();
  }

  return (
    <Modal
      open
      title={t('title', { name: member.displayName })}
      onClose={onClose}
      width="560px"
      footer={
        <>
          {items && items.length > 1 ? (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void cut()}
              data-testid="ai-access-cut-all"
            >
              {t('cutAll')}
            </Button>
          ) : null}
          <Button variant="dark" onClick={onClose}>
            {t('close')}
          </Button>
        </>
      }
    >
      <div className="col" style={{ gap: 16 }}>
        <p className="muted" style={{ margin: 0 }}>
          {t('sub')}
        </p>
        {error ? (
          <div className="banner danger" role="alert">
            {error}
          </div>
        ) : null}
        {items === null ? (
          error ? null : (
            <LoadingState rows={2} />
          )
        ) : items.length === 0 ? (
          <p className="muted">{t('empty')}</p>
        ) : (
          <ul className="list" aria-label={t('title', { name: member.displayName })}>
            {items.map((a) => (
              <li className="list-item" key={a.id} data-testid="ai-access-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row wrap">
                    <b dir="auto" style={{ overflowWrap: 'anywhere' }}>
                      {nameOf(a)}
                    </b>
                    <Badge tone="gray">{t(a.kind)}</Badge>
                  </div>
                  <div className="muted og-sm">
                    {tServer('tokens.lastUsed')}:{' '}
                    {a.lastUsedAt ? when(a.lastUsedAt) : tServer('tokens.never')}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void cut(a)}
                  aria-label={t('cutNamed', { name: nameOf(a) })}
                  data-testid="ai-access-cut"
                >
                  {t('cut')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
