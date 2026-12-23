'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Avatar, Button, Card, Icon, useConfirm, useToast } from '@plan/ui';
import { colorFor } from '../../lib/auth/session-mapper';
import type {
  Comment,
  CommentPage,
  CommentRevision,
  CommentThread as Thread,
  ResourceRef,
  RichDoc,
} from '../../lib/api/comments';
import { useFormat } from '../../lib/use-format';
import { RelTime } from '../rel-time';
import {
  commentHistoryAction,
  createCommentAction,
  deleteCommentAction,
  listCommentsAction,
  mentionCandidatesAction,
  updateCommentAction,
} from './actions';
import { RichEditor, type RichEditorHandle } from './rich-editor';
import { RichView } from './rich-view';
import { useResourceLive } from './use-resource-live';

const EMPTY: RichDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

type Failure = { status: number; code: string; message: string };

export interface CommentThreadProps extends ResourceRef {
  /** Server-rendered first page (so the thread is visible without JavaScript round trips). */
  initial: CommentPage | null;
  /** The signed-in user, for "you" markers. */
  currentUserId: string;
  /** Hide the composer (archived project, no write access to comment). */
  readOnly?: boolean;
  /** Subscribe to live updates (false for sessions without a realtime backend). */
  live?: boolean;
}

export function CommentThread({
  resourceType,
  resourceId,
  initial,
  currentUserId,
  readOnly = false,
  live = true,
}: CommentThreadProps) {
  const t = useTranslations('comments');
  const f = useFormat();
  const toast = useToast();
  const confirm = useConfirm();
  const ref: ResourceRef = { resourceType, resourceId };
  const [items, setItems] = useState<Thread[]>(initial?.items ?? []);
  const [cursor, setCursor] = useState<string | null>(initial?.nextCursor ?? null);
  const [loadError, setLoadError] = useState(initial === null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<string, CommentRevision[] | 'loading' | 'error'>>(
    {},
  );

  const errorText = useCallback(
    (e: Failure): string => {
      const known: Record<string, string> = {
        COMMENT_INVALID_BODY: t('errors.invalidBody'),
        COMMENT_DELETED: t('errors.deleted'),
        COMMENT_INVALID_PARENT: t('errors.invalidParent'),
        PROJECT_ARCHIVED: t('errors.archived'),
        STALE_VERSION: t('errors.stale'),
        NOT_FOUND: t('errors.notFound'),
        FORBIDDEN: t('errors.forbidden'),
      };
      return known[e.code] ?? t('errors.generic');
    },
    [t],
  );

  const reload = useCallback(async () => {
    const res = await listCommentsAction(ref);
    if (res.ok) {
      setItems(res.data.items);
      setCursor(res.data.nextCursor);
      setLoadError(false);
    } else {
      setLoadError(true);
    }
  }, [resourceType, resourceId]);

  useEffect(() => {
    if (initial === null) void reload();
  }, [initial, reload]);

  useResourceLive(resourceType, resourceId, () => void reload(), live);

  const searchPeople = useCallback(
    async (q: string) => {
      const res = await mentionCandidatesAction(ref, q);
      return res.ok ? res.data : [];
    },
    [resourceType, resourceId],
  );

  async function loadMore() {
    if (!cursor) return;
    setMoreBusy(true);
    const res = await listCommentsAction(ref, cursor);
    setMoreBusy(false);
    if (!res.ok) return toast(errorText(res.error), { tone: 'red', icon: 'alert' });
    setItems((cur) => [...cur, ...res.data.items.filter((n) => !cur.some((c) => c.id === n.id))]);
    setCursor(res.data.nextCursor);
  }

  async function remove(c: Comment) {
    const ok = await confirm({
      title: t('delete.title'),
      text: t('delete.text'),
      confirmLabel: t('delete.confirm'),
      danger: true,
    });
    if (!ok) return;
    const res = await deleteCommentAction(c.id);
    if (!res.ok) return toast(errorText(res.error), { tone: 'red', icon: 'alert' });
    toast(t('delete.done'), { icon: 'trash' });
    await reload();
  }

  async function toggleHistory(c: Comment) {
    if (history[c.id]) {
      setHistory(({ [c.id]: _gone, ...rest }) => rest);
      return;
    }
    setHistory((h) => ({ ...h, [c.id]: 'loading' }));
    const res = await commentHistoryAction(c.id);
    setHistory((h) => ({ ...h, [c.id]: res.ok ? res.data : 'error' }));
  }

  const renderComment = (c: Comment, isReply: boolean) => {
    const name = c.author?.displayName ?? t('unknownAuthor');
    const mine = c.author?.userId === currentUserId;
    const hist = history[c.id];
    return (
      <li
        key={c.id}
        className={`list-item pj-cmt cm-item${isReply ? ' cm-reply' : ''}`}
        data-testid="comment"
        data-comment-id={c.id}
      >
        <Avatar name={name} color={colorFor(c.author?.userId ?? c.id)} size="sm" decorative />
        <div className="cm-main">
          <div className="row between cm-head">
            <span>
              <b>{name}</b>
              {mine ? <span className="muted cm-you"> · {t('you')}</span> : null}
            </span>
            <span className="muted pj-sub">
              <time dateTime={c.createdAt} title={f.dateLong(c.createdAt)}>
                <RelTime at={c.createdAt} />
              </time>
              {c.editedAt && !c.deletedAt ? (
                <span title={f.dateLong(c.editedAt)}> · {t('edited')}</span>
              ) : null}
            </span>
          </div>
          {c.deletedAt || !c.body ? (
            <p className="muted cm-deleted">{t('deletedNote')}</p>
          ) : editing === c.id ? (
            <CommentComposer
              resource={ref}
              initial={c.body}
              submitLabel={t('save')}
              label={t('editorLabelEdit')}
              onCancel={() => setEditing(null)}
              searchPeople={searchPeople}
              onSubmit={async (doc) => {
                const res = await updateCommentAction(c.id, doc, c.version);
                if (res.ok) {
                  setEditing(null);
                  await reload();
                }
                return res.ok ? null : errorText(res.error);
              }}
            />
          ) : (
            <div className="pj-cbody">
              <RichView doc={c.body} />
            </div>
          )}
          {!c.deletedAt && editing !== c.id ? (
            <div className="row gap-sm cm-actions">
              {!isReply && !readOnly ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setReplyTo(replyTo === c.id ? null : c.id)}
                  aria-expanded={replyTo === c.id}
                >
                  {t('reply')}
                </button>
              ) : null}
              {c.capabilities.edit ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setEditing(c.id)}
                >
                  {t('edit')}
                </button>
              ) : null}
              {c.capabilities.delete ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void remove(c)}
                >
                  {t('delete.action')}
                </button>
              ) : null}
              {c.version > 1 && (mine || c.capabilities.delete) ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-expanded={Boolean(hist)}
                  onClick={() => void toggleHistory(c)}
                >
                  <Icon name="history" size={14} /> {t('history.toggle')}
                </button>
              ) : null}
            </div>
          ) : null}
          {hist === 'loading' ? <p className="muted">{t('history.loading')}</p> : null}
          {hist === 'error' ? (
            <p className="field-error" role="alert">
              {t('history.error')}
            </p>
          ) : null}
          {Array.isArray(hist) ? (
            <ol className="cm-history" aria-label={t('history.label')}>
              {hist.map((r) => (
                <li key={r.revision}>
                  <div className="muted pj-sub">
                    {t('history.revision', { n: f.num(r.revision) })} · {f.dateLong(r.editedAt)}
                  </div>
                  <RichView doc={r.body} />
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <Card aria-labelledby="cm-title" data-testid="comment-thread">
      <div className="card-head">
        <h2 className="h3" id="cm-title">
          {t('title')}
        </h2>
        <span className="badge">
          {f.num(items.length)}
          {cursor ? '+' : ''}
        </span>
      </div>
      {readOnly ? (
        <p className="hint cm-ro" role="note">
          {t('readOnly')}
        </p>
      ) : (
        <div className="pj-compose">
          <CommentComposer
            resource={ref}
            submitLabel={t('post')}
            label={t('editorLabel')}
            placeholder={t('placeholder')}
            hint={t('hint')}
            searchPeople={searchPeople}
            onSubmit={async (doc) => {
              const res = await createCommentAction(ref, doc);
              if (res.ok) await reload();
              return res.ok ? null : errorText(res.error);
            }}
          />
        </div>
      )}
      {loadError ? (
        <div className="banner warn mt" role="alert">
          <div>{t('loadError')}</div>
          <Button size="sm" onClick={() => void reload()}>
            {t('retry')}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="hint cm-empty">{t('empty')}</div>
      ) : (
        <ul className="list cm-list" style={{ marginTop: 12 }} aria-label={t('listLabel')}>
          {items.map((c) => (
            <li key={c.id} className="cm-thread">
              <ul className="cm-thread-list">
                {renderComment(c, false)}
                {c.replies.map((r) => renderComment(r, true))}
                {replyTo === c.id && !readOnly ? (
                  <li className="cm-reply-box">
                    <CommentComposer
                      resource={ref}
                      submitLabel={t('postReply')}
                      label={t('editorLabelReply')}
                      autoFocus
                      onCancel={() => setReplyTo(null)}
                      searchPeople={searchPeople}
                      onSubmit={async (doc) => {
                        const res = await createCommentAction(ref, doc, c.id);
                        if (res.ok) {
                          setReplyTo(null);
                          await reload();
                        }
                        return res.ok ? null : errorText(res.error);
                      }}
                    />
                  </li>
                ) : null}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {cursor ? (
        <div className="cm-more">
          <Button size="sm" onClick={() => void loadMore()} disabled={moreBusy}>
            {t('loadMore')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

interface ComposerProps {
  resource: ResourceRef;
  initial?: RichDoc | null;
  submitLabel: string;
  label: string;
  placeholder?: string;
  hint?: string;
  autoFocus?: boolean;
  searchPeople(q: string): Promise<{ userId: string; displayName: string }[]>;
  /** Resolves to an error message, or null on success. */
  onSubmit(doc: RichDoc): Promise<string | null>;
  onCancel?(): void;
}

function CommentComposer({
  initial,
  submitLabel,
  label,
  placeholder,
  hint,
  autoFocus,
  searchPeople,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const t = useTranslations('comments');
  const doc = useRef<RichDoc>(initial ?? EMPTY);
  const [empty, setEmpty] = useState(!initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<RichEditorHandle | null>(null);

  const submit = async () => {
    if (empty || busy) return;
    setBusy(true);
    setError(null);
    const failure = await onSubmit(doc.current);
    setBusy(false);
    if (failure) setError(failure);
    else handle.current?.clear();
  };

  return (
    <div className="cm-composer">
      <RichEditor
        label={label}
        {...(placeholder ? { placeholder } : {})}
        initial={initial ?? null}
        searchPeople={searchPeople}
        autoFocus={Boolean(autoFocus || initial)}
        disabled={busy}
        handleRef={handle}
        onChange={(s) => {
          doc.current = s.doc;
          setEmpty(s.empty);
        }}
        onSubmit={() => void submit()}
        {...(onCancel ? { onCancel } : {})}
      />
      {error ? (
        <p className="field-error" role="alert" data-testid="comment-error">
          {error}
        </p>
      ) : null}
      <div className="row cm-composer-row">
        <span className="hint" style={{ flex: 1 }}>
          {hint ?? ''}
        </span>
        {onCancel ? (
          <Button size="sm" onClick={onCancel} disabled={busy}>
            {t('cancel')}
          </Button>
        ) : null}
        <Button
          variant="dark"
          size="sm"
          onClick={() => void submit()}
          disabled={empty || busy}
          data-testid="comment-submit"
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
