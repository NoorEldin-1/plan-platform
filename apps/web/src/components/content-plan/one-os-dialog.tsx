'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Modal, useToast } from '@plan/ui';
import { sendToOneOsAction } from '../../app/(shell)/studio/plan/actions';
import type { PlanPost } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { Platforms } from './bits';
import { isSendable, sendBlock, type PlanView } from './plan-logic';
import { attempt, readAllPosts, usePlanErrors } from './use-plan';

/** One request carries a few posts: each is a call to One OS, and progress stays visible. */
const CHUNK = 5;

/** Sends the ready posts of the month. Posts that did not arrive stay in the list with the reason. */
export function OneOsDialog({
  view,
  onSent,
  onClose,
}: {
  view: PlanView;
  onSent: (posts: PlanPost[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const toast = useToast();
  const errors = usePlanErrors();
  const [posts, setPosts] = useState<PlanPost[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [why, setWhy] = useState<ReadonlyMap<string, string>>(new Map());
  const [done, setDone] = useState<number | null>(null);
  const running = useRef(false);
  const { month, scope } = view;
  const { text } = errors;

  useEffect(() => {
    let gone = false;
    void readAllPosts({ month, scope }).then((res) => {
      if (gone) return;
      if (res.ok) setPosts(res.data.filter(isSendable));
      else setFailed(text(res.error));
    });
    return () => {
      gone = true;
    };
  }, [month, scope, text]);

  const free = (posts ?? []).filter((p) => !sendBlock(p));
  const chosen = free.filter((p) => !off.has(p.id));
  const busy = done !== null;

  const run = async () => {
    if (running.current || chosen.length === 0) return;
    running.current = true;
    setDone(0);
    setWhy(new Map());
    const arrived: PlanPost[] = [];
    const reasons = new Map<string, string>();
    for (let i = 0; i < chosen.length; i += CHUNK) {
      const part = chosen.slice(i, i + CHUNK);
      const res = await attempt(() => sendToOneOsAction(part.map((p) => p.id)));
      if (!res.ok) {
        // Nothing after this would go either: say it once for all that is left.
        for (const p of chosen.slice(i)) reasons.set(p.id, text(res.error));
        break;
      }
      for (const r of res.data.results) {
        if (r.ok && r.post) arrived.push(r.post);
        else if (!r.ok)
          reasons.set(r.postId, r.message ?? text({ code: r.code ?? '', status: 0, message: '' }));
      }
      setDone(Math.min(i + CHUNK, chosen.length));
    }
    running.current = false;
    setDone(null);
    if (arrived.length > 0) {
      onSent(arrived);
      toast(t('oneOs.sent', { count: arrived.length }), { tone: 'green', icon: 'check' });
    }
    if (reasons.size === 0) return onClose();
    const there = new Set(arrived.map((p) => p.id));
    setPosts((all) => (all ?? []).filter((p) => !there.has(p.id)));
    setWhy(reasons);
  };

  return (
    <Modal
      open
      onClose={() => !running.current && onClose()}
      title={t('oneOs.title')}
      closeLabel={t('close')}
      width="600px"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button
            variant="dark"
            icon="send"
            loading={busy}
            disabled={chosen.length === 0}
            onClick={() => void run()}
            data-testid="one-os-go"
          >
            {busy
              ? t('oneOs.progress', { done: f.num(done), total: f.num(chosen.length) })
              : t('oneOs.go', { count: chosen.length })}
          </Button>
        </>
      }
    >
      <div className="cp-form" data-testid="one-os-dialog">
        <p className="muted">
          {t('oneOs.intro', { month: f.date(`${month}-01`, { month: 'long', year: 'numeric' }) })}
        </p>
        {failed ? (
          <p className="error-text" role="alert">
            {failed}
          </p>
        ) : posts === null ? (
          <p className="muted" role="status">
            {t('oneOs.loading')}
          </p>
        ) : posts.length === 0 ? (
          <p role="status">{t('oneOs.nothing')}</p>
        ) : (
          <>
            {free.length > 1 ? (
              <Checkbox
                label={t('oneOs.all')}
                checked={chosen.length === free.length}
                indeterminate={chosen.length > 0 && chosen.length < free.length}
                disabled={busy}
                onChange={(e) =>
                  setOff(e.target.checked ? new Set() : new Set(free.map((p) => p.id)))
                }
              />
            ) : null}
            <ul className="cp-send">
              {posts.map((p) => {
                const block = sendBlock(p);
                const reason =
                  why.get(p.id) ??
                  (block ? text({ code: block, status: 0, message: '' }) : undefined);
                return (
                  <li key={p.id} data-testid="one-os-row">
                    <Checkbox
                      label={<bdi>{p.heading || t('noHeading')}</bdi>}
                      checked={!block && !off.has(p.id)}
                      disabled={busy || block !== null}
                      onChange={(e) => {
                        const next = new Set(off);
                        if (e.target.checked) next.delete(p.id);
                        else next.add(p.id);
                        setOff(next);
                      }}
                    />
                    <div className="cp-send-sub">
                      <span className="cp-sub">
                        {f.date(p.plannedDate, { day: 'numeric', month: 'short' })}
                        {p.plannedTime ? <bdi dir="ltr"> {p.plannedTime}</bdi> : null}
                        {p.externalChanged ? ` · ${t('oneOs.changed')}` : ''}
                      </span>
                      <Platforms channels={p.channels.map(({ channel }) => ({ channel }))} />
                    </div>
                    {reason ? (
                      <p className="error-text" dir="auto">
                        {reason}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
