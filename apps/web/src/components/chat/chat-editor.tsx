'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, cx, useToast } from '@plan/ui';
import { RICH_TEXT_LIMITS, RichTextError, sanitizeRichText, type RichDoc } from '@plan/validation';
import type { MentionCandidate } from '../../lib/api/comments';
import { docToText, textToDoc } from '../../lib/chat/rows';
import type { RichEditor as RichEditorType, RichEditorHandle } from '../comments/rich-editor';

export interface ChatEditorHandle {
  focus(): void;
}

type Editor = typeof RichEditorType;
/** Kept after the first load, so the next conversation has the editor in its first frame. */
let loaded: Editor | null = null;
let loading: Promise<Editor> | null = null;
const loadEditor = (): Promise<Editor> =>
  (loading ??= import('../comments/rich-editor').then(
    (m) => (loaded = m.RichEditor),
    (e: unknown) => {
      loading = null; // offline: the plain field keeps working, the next mount tries again
      throw e;
    },
  ));

const EMPTY_DOC = { type: 'doc', content: [] } as unknown as RichDoc;

/** A phone keyboard has no Shift+Enter: there Enter breaks the line and the button sends. */
export const isTouch = () =>
  window.matchMedia?.('(hover: none) and (pointer: coarse)').matches ?? false;

/**
 * The text field of the chat. A plain field is there from the first paint and can already send; the full editor (bold,
 * lists, mentions) takes its place, with the text and the cursor, once its code arrived.
 */
export function ChatEditor({
  label,
  placeholder,
  initial,
  searchPeople,
  onChange,
  onSubmit,
  onCancel,
  onArrowUpEmpty,
  submitLabel,
  autoFocus = false,
  keepAfterSubmit = false,
  busy = false,
  holds = null,
  files,
  hasFiles = false,
  onAttach,
  testId,
  handleRef,
}: {
  label: string;
  placeholder: string;
  initial: RichDoc | null;
  searchPeople(q: string): Promise<{ userId: string; displayName: string }[]>;
  onChange?(state: { doc: RichDoc; empty: boolean }): void;
  onSubmit(doc: RichDoc): void;
  onCancel?(): void;
  onArrowUpEmpty?(): void;
  submitLabel: string;
  autoFocus?: boolean;
  /** Editing a message: the text stays until the change is saved. */
  keepAfterSubmit?: boolean;
  /** Nothing is sent while this is true (a file is on its way); the text stays. */
  busy?: boolean;
  /** Files that are not stored yet hold a new message back: it goes by itself once they are, or says what failed. */
  holds?: 'uploading' | 'failed' | null;
  /** Shown between the text and the buttons. */
  files?: ReactNode;
  /** The message carries files, so it needs no text. */
  hasFiles?: boolean;
  /** Present when files may be attached. */
  onAttach?: (() => void) | undefined;
  testId: string;
  handleRef?: { current: ChatEditorHandle | null };
}) {
  const t = useTranslations('chat');
  const toast = useToast();
  const [Rich, setRich] = useState<Editor | null>(() => loaded);
  const [touch, setTouch] = useState(false);
  const [format, setFormat] = useState(false);
  const [empty, setEmpty] = useState(initial === null);
  const doc = useRef<RichDoc | null>(initial);
  const plain = useRef<HTMLTextAreaElement>(null);
  const rich = useRef<RichEditorHandle | null>(null);
  const takeFocus = useRef(autoFocus);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    setTouch(isTouch());
    if (loaded) return;
    // Typed into the server's page before the browser took over.
    const early = plain.current?.value ?? '';
    if (early.trim() && early !== docToText(initial)) {
      const typed = { doc: textToDoc(early), empty: false };
      doc.current = typed.doc;
      setEmpty(false);
    }
    let alive = true;
    void loadEditor().then(
      (E) => {
        if (!alive) return;
        takeFocus.current = document.activeElement === plain.current;
        setRich(() => E);
      },
      () => undefined,
    );
    return () => void (alive = false);
  }, []);
  useEffect(() => {
    // On a phone opening a conversation must not open the keyboard.
    if (autoFocus && !loaded && !isTouch()) plain.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  useLayoutEffect(() => {
    if (!handleRef) return;
    handleRef.current = { focus: () => (rich.current ?? plain.current)?.focus() };
    return () => void (handleRef.current = null);
  }, [handleRef]);

  const change = useCallback(
    (s: { doc: RichDoc; empty: boolean }) => {
      doc.current = s.empty ? null : s.doc;
      setEmpty(s.empty);
      // Still writing: it is sent when they press again.
      setWaiting(false);
      onChange?.(s);
    },
    [onChange],
  );
  const submit = () => {
    const d = doc.current ?? (hasFiles ? EMPTY_DOC : null);
    if (!d || busy) return;
    // What the server would refuse stays in the field, where it can be made shorter.
    try {
      sanitizeRichText(d);
    } catch (e) {
      const nothing = e instanceof RichTextError && e.code === 'EMPTY';
      if (!nothing)
        return void toast(t('tooLong', { max: RICH_TEXT_LIMITS.maxTextLength }), { icon: 'alert' });
      if (!hasFiles) return;
    }
    if (holds === 'failed') return void toast(t('file.failedFirst'), { icon: 'alert' });
    if (holds) return setWaiting(true);
    setWaiting(false);
    if (!keepAfterSubmit) {
      rich.current?.clear();
      if (plain.current) {
        plain.current.value = '';
        plain.current.style.height = '';
      }
      doc.current = null;
      setEmpty(true);
    }
    onSubmit(d);
  };

  useEffect(() => {
    if (!waiting || holds === 'uploading') return;
    // Stored: send. Failed: say so and let them decide.
    setWaiting(false);
    submit();
  }, [waiting, holds]);

  const keepFocus = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };
  const footer = (
    <>
      {files}
      <div className="ch-tools">
        {onAttach ? (
          <button
            type="button"
            className="ch-tool"
            aria-label={t('attach')}
            title={t('attach')}
            onClick={onAttach}
          >
            <Icon name="paperclip" size={18} />
          </button>
        ) : null}
        <button
          type="button"
          className="ch-tool"
          aria-label={t('formatting')}
          title={t('formatting')}
          aria-pressed={format}
          disabled={!Rich}
          {...keepFocus}
          onClick={() => setFormat((v) => !v)}
        >
          <span aria-hidden="true">Aa</span>
        </button>
        <button
          type="button"
          className="ch-tool"
          aria-label={t('mentionSomeone')}
          title={t('mentionSomeone')}
          disabled={!Rich}
          {...keepFocus}
          onClick={() => rich.current?.insert('@')}
        >
          <span aria-hidden="true">@</span>
        </button>
        <span className="ch-tools-gap" role="status">
          {waiting ? t('file.waiting') : null}
        </span>
        {onCancel ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
            {t('cancel')}
          </button>
        ) : null}
        {keepAfterSubmit ? (
          <button
            type="button"
            className="btn btn-dark btn-sm"
            disabled={empty || busy}
            onClick={submit}
          >
            {submitLabel}
          </button>
        ) : (
          <button
            type="button"
            className="ch-send"
            aria-label={submitLabel}
            title={submitLabel}
            disabled={(empty && !hasFiles) || busy}
            data-testid="chat-send"
            {...keepFocus}
            onClick={submit}
          >
            <Icon name="arrowUp" size={18} />
          </button>
        )}
      </div>
    </>
  );

  return (
    <div className={cx('ch-editor', format && 'has-format')}>
      {Rich ? (
        <Rich
          immediate
          label={label}
          placeholder={placeholder}
          initial={doc.current ?? initial}
          searchPeople={searchPeople as (q: string) => Promise<MentionCandidate[]>}
          onChange={change}
          onSubmit={submit}
          onCancel={onCancel}
          onArrowUpEmpty={onArrowUpEmpty}
          enterSubmits={!touch}
          autoFocus={takeFocus.current && !isTouch()}
          toolbar={format}
          mentionAbove
          testId={testId}
          handleRef={rich}
          footer={footer}
        />
      ) : (
        <div className="x-richbox cm-box">
          <textarea
            ref={plain}
            className="ch-plain"
            rows={1}
            defaultValue={docToText(initial)}
            dir="auto"
            aria-label={label}
            placeholder={placeholder}
            data-testid={`${testId}-plain`}
            onChange={(e) => {
              const el = e.currentTarget;
              el.style.height = 'auto';
              el.style.height = `${el.scrollHeight}px`;
              change({ doc: textToDoc(el.value), empty: el.value.trim() === '' });
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter' && !e.shiftKey && !touch) {
                e.preventDefault();
                submit();
              } else if (e.key === 'Escape') onCancel?.();
            }}
          />
          {footer}
        </div>
      )}
    </div>
  );
}
