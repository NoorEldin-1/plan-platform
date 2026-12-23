'use client';

import Mention from '@tiptap/extension-mention';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { isLatestAnswer, isNameLike, stillFitting } from './mention-query';
import { Icon } from '@plan/ui';
import { safeHref, type RichDoc } from '@plan/validation';
import type { MentionCandidate } from '../../lib/api/comments';
import './comments.css';

/** The structural slice of Tiptap's suggestion props this component uses. */
interface SuggestionLike {
  items: MentionCandidate[];
  /** The text typed after `@` that these items answer. */
  query: string;
  command(item: { id: string; label: string }): void;
  clientRect?: (() => DOMRect | null) | null;
}

interface MentionState {
  items: MentionCandidate[];
  index: number;
  rect: { left: number; right: number; top: number; bottom: number } | null;
  command: SuggestionLike['command'];
}

export interface RichEditorHandle {
  clear(): void;
  focus(): void;
  /** Types text at the cursor (`@` opens the people picker). */
  insert(text: string): void;
}

export interface RichEditorProps {
  label: string;
  placeholder?: string;
  initial?: RichDoc | null;
  /** Looks up people for the @-picker (already limited to readers of the resource by the API). */
  searchPeople(query: string): Promise<MentionCandidate[]>;
  onChange?(state: { doc: RichDoc; empty: boolean }): void;
  /** Ctrl/Cmd+Enter. */
  onSubmit?(): void;
  /** Escape (outside the mention picker). */
  onCancel?(): void;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Chat: Enter submits and Shift+Enter breaks the line (lists and code keep their own Enter). */
  enterSubmits?: boolean;
  /** Arrow up in an empty editor. */
  onArrowUpEmpty?(): void;
  /** The formatting buttons; on by default. */
  toolbar?: boolean;
  /** Opens the people list upwards, for an editor at the bottom of the screen. */
  mentionAbove?: boolean;
  /** The editor is only ever mounted in the browser, so it can be there from its first frame. */
  immediate?: boolean;
  testId?: string;
  /** Inside the frame, under the text. */
  footer?: ReactNode;
  /** Receives imperative helpers once the editor exists. */
  handleRef?: { current: RichEditorHandle | null };
}

/**
 * Copied from a spreadsheet the cells would run into each other, and Google Docs wraps everything in a `b` that is not
 * bold.
 */
export const cleanPastedHtml = (html: string): string =>
  html
    .replace(/<\/(t[dh])>(?=\s*<t[dh][\s>])/gi, ' | </$1>')
    .replace(/<b\s[^>]*font-weight:\s*normal[^>]*>/gi, '<span>');

const isEmpty = (editor: Editor): boolean => {
  if (editor.getText().trim().length > 0) return false;
  let mention = false;
  editor.state.doc.descendants((n) => {
    if (n.type.name === 'mention') mention = true;
    return !mention;
  });
  return !mention;
};

export function RichEditor({
  label,
  placeholder,
  initial,
  searchPeople,
  onChange,
  onSubmit,
  onCancel,
  autoFocus,
  disabled,
  handleRef,
  enterSubmits = false,
  onArrowUpEmpty,
  toolbar = true,
  mentionAbove = false,
  immediate = false,
  testId = 'comment-editor',
  footer,
}: RichEditorProps) {
  const t = useTranslations('comments.editor');
  const uid = useId();
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  mentionRef.current = mention;
  // The people search is async and its answers can arrive out of order (typing "@Autoa" fires one search per key).
  // Only the answer to the latest query may be shown, or a stale, unfiltered list replaces the right one.
  const latestQuery = useRef('');
  const nobody = useRef<string | null>(null);
  /** The ref is set at once: the next key can come before the next render. A sentence shows no list. */
  const showMention = (m: MentionState | null) => {
    const next = m && !m.items.length && /\s/.test(latestQuery.current) ? null : m;
    mentionRef.current = next;
    setMention(next);
  };
  const answered = (props: SuggestionLike) => {
    if (!isLatestAnswer(props.query, latestQuery.current)) return;
    showMention({
      items: props.items,
      index: 0,
      rect: props.clientRect?.() ?? null,
      command: props.command,
    });
  };
  const callbacks = useRef({
    onChange,
    onSubmit,
    onCancel,
    searchPeople,
    onArrowUpEmpty,
    enterSubmits,
  });
  callbacks.current = {
    onChange,
    onSubmit,
    onCancel,
    searchPeople,
    onArrowUpEmpty,
    enterSubmits,
  };
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const [linkError, setLinkError] = useState(false);
  const linkInput = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    immediatelyRender: immediate,
    shouldRerenderOnTransaction: true,
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    content: initial ?? undefined,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        horizontalRule: false,
        underline: false,
        link: {
          openOnClick: false,
          autolink: false,
          protocols: ['http', 'https', 'mailto'],
          isAllowedUri: (url) => safeHref(url) !== undefined,
          HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
        },
      }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
      Mention.configure({
        HTMLAttributes: { class: 'x-mention' },
        renderText: ({ node }) => `@${String(node.attrs.label ?? node.attrs.id)}`,
        suggestion: {
          char: '@',
          // "@Sara Om": people have a first and a last name
          allowSpaces: true,
          items: async ({ query }: { query: string }) => {
            latestQuery.current = query;
            const shown = mentionRef.current;
            if (/\s/.test(query)) {
              if (shown)
                showMention({ ...shown, items: stillFitting(shown.items, query), index: 0 });
              // Nobody was called like the beginning of this, so nobody is called like all of it.
              const none = nobody.current;
              if (!isNameLike(query) || (none !== null && query.startsWith(none))) return [];
            }
            const found = await callbacks.current.searchPeople(query);
            nobody.current = found.length ? null : query;
            return found;
          },
          render: () => ({
            onStart: answered,
            onUpdate: answered,
            onKeyDown: ({ event }: { event: KeyboardEvent }) => {
              const m = mentionRef.current;
              if (!m) return false;
              if (event.key === 'Escape') {
                event.stopPropagation(); // it closes the list only, not the panel around the editor
                showMention(null);
                return true;
              }
              if (m.items.length === 0) return false;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setMention({ ...m, index: (m.index + step + m.items.length) % m.items.length });
                return true;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const pick = m.items[m.index];
                if (pick) m.command({ id: pick.userId, label: pick.displayName });
                return true;
              }
              return false;
            },
            onExit: () => showMention(null),
          }),
        },
      }),
    ],
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        class: 'x-editor cm-editor',
        'data-testid': testId,
        dir: 'auto',
      },
      transformPastedHTML: cleanPastedHtml,
      handleKeyDown: (view, event) => {
        // The Enter that ends an Arabic/IME composition or picks a person is not a submit.
        if (event.isComposing || event.keyCode === 229) return false;
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          callbacks.current.onSubmit?.();
          return true;
        }
        if (
          event.key === 'Enter' &&
          callbacks.current.enterSubmits &&
          !event.shiftKey &&
          !event.altKey &&
          !mentionRef.current?.items.length
        ) {
          const { $from } = view.state.selection;
          for (let d = $from.depth; d > 0; d--)
            if (['listItem', 'codeBlock'].includes($from.node(d).type.name)) return false;
          callbacks.current.onSubmit?.();
          return true;
        }
        if (
          event.key === 'ArrowUp' &&
          callbacks.current.onArrowUpEmpty &&
          view.state.doc.childCount === 1 &&
          view.state.doc.content.size <= 2
        ) {
          callbacks.current.onArrowUpEmpty();
          return true;
        }
        if (event.key === 'Escape' && !mentionRef.current) {
          callbacks.current.onCancel?.();
          return false;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) =>
      callbacks.current.onChange?.({ doc: plainDoc(ed), empty: isEmpty(ed) }),
  });

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!handleRef || !editor) return;
    handleRef.current = {
      clear: () => {
        editor.commands.clearContent(true);
        callbacks.current.onChange?.({ doc: plainDoc(editor), empty: true });
      },
      focus: () => void editor.commands.focus('end'),
      insert: (text) => void editor.chain().focus().insertContent(text).run(),
    };
    return () => {
      handleRef.current = null;
    };
  }, [editor, handleRef]);

  useEffect(() => {
    if (linkOpen) linkInput.current?.focus();
  }, [linkOpen]);

  if (!editor) return <div className="x-richbox cm-box" aria-busy="true" />;

  const btn = (
    name: string,
    labelText: string,
    active: boolean,
    run: () => void,
    content: React.ReactNode,
  ) => (
    <button
      type="button"
      className="x-rbtn"
      data-testid={`rt-${name}`}
      aria-label={labelText}
      title={labelText}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {content}
    </button>
  );
  const chain = () => editor.chain().focus();

  const applyLink = () => {
    const href = safeHref(linkValue);
    if (!href) {
      setLinkError(true);
      return;
    }
    chain().extendMarkRange('link').setLink({ href }).run();
    setLinkOpen(false);
    setLinkValue('');
    setLinkError(false);
  };

  return (
    <div className="x-richbox cm-box">
      {toolbar ? (
        <div className="x-rbar" role="toolbar" aria-label={t('toolbar')} aria-controls={uid}>
          {btn(
            'bold',
            t('bold'),
            editor.isActive('bold'),
            () => chain().toggleBold().run(),
            <b>B</b>,
          )}
          {btn(
            'italic',
            t('italic'),
            editor.isActive('italic'),
            () => chain().toggleItalic().run(),
            <i>I</i>,
          )}
          {btn(
            'strike',
            t('strike'),
            editor.isActive('strike'),
            () => chain().toggleStrike().run(),
            <s>S</s>,
          )}
          {btn(
            'code',
            t('code'),
            editor.isActive('code'),
            () => chain().toggleCode().run(),
            <span aria-hidden="true">{'</>'}</span>,
          )}
          {btn(
            'bullet',
            t('bulletList'),
            editor.isActive('bulletList'),
            () => chain().toggleBulletList().run(),
            <Icon name="list" size={16} />,
          )}
          {btn(
            'ordered',
            t('orderedList'),
            editor.isActive('orderedList'),
            () => chain().toggleOrderedList().run(),
            <span aria-hidden="true">1.</span>,
          )}
          {btn(
            'quote',
            t('quote'),
            editor.isActive('blockquote'),
            () => chain().toggleBlockquote().run(),
            <span aria-hidden="true">&ldquo;</span>,
          )}
          {btn(
            'link',
            t('link'),
            editor.isActive('link') || linkOpen,
            () => {
              if (editor.isActive('link')) chain().unsetLink().run();
              else setLinkOpen((v) => !v);
            },
            <Icon name="link" size={16} />,
          )}
          {btn(
            'mention',
            t('mention'),
            false,
            () => chain().insertContent('@').run(),
            <span aria-hidden="true">@</span>,
          )}
        </div>
      ) : null}
      {linkOpen ? (
        <form
          className="x-linkform cm-linkform"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <input
            ref={linkInput}
            className="input"
            type="url"
            inputMode="url"
            dir="ltr"
            value={linkValue}
            placeholder="https://"
            aria-label={t('linkUrl')}
            aria-invalid={linkError}
            aria-describedby={linkError ? `${uid}-link-err` : undefined}
            onChange={(e) => {
              setLinkValue(e.target.value);
              setLinkError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setLinkOpen(false);
                editor.commands.focus();
              }
            }}
          />
          {linkError ? (
            <span id={`${uid}-link-err`} className="field-error" role="alert">
              {t('linkInvalid')}
            </span>
          ) : null}
          <button type="submit" className="btn btn-sm">
            {t('linkApply')}
          </button>
        </form>
      ) : null}
      <div id={uid}>
        <EditorContent editor={editor} />
      </div>
      {footer}
      <div className="sr-only" role="status" aria-live="polite">
        {mention ? t('mentionCount', { count: mention.items.length }) : ''}
      </div>
      {mention ? (
        <ul
          className="cm-mention-list"
          role="listbox"
          aria-label={t('mentionList')}
          data-testid="mention-list"
          style={
            mention.rect
              ? {
                  position: 'fixed',
                  // The rectangle is physical, so `left` is right in both directions; kept inside the window.
                  left: Math.max(8, Math.min(mention.rect.left, window.innerWidth - 216)),
                  ...(mentionAbove
                    ? { bottom: window.innerHeight - mention.rect.top + 6 }
                    : { top: mention.rect.bottom + 4 }),
                }
              : undefined
          }
        >
          {mention.items.length === 0 ? (
            <li className="cm-mention-empty muted">{t('mentionNone')}</li>
          ) : (
            mention.items.map((p, i) => (
              <li
                key={p.userId}
                id={`${uid}-m-${i}`}
                role="option"
                aria-selected={i === mention.index}
                className={i === mention.index ? 'cm-mention-opt is-active' : 'cm-mention-opt'}
                onMouseDown={(e) => {
                  e.preventDefault();
                  mention.command({ id: p.userId, label: p.displayName });
                }}
              >
                {p.displayName}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * ProseMirror attrs can be null-prototype objects, which React server actions refuse to serialize (they arrive as
 * opaque temporary references). A JSON round trip yields plain objects.
 */
function plainDoc(editor: Editor): RichDoc {
  return JSON.parse(JSON.stringify(editor.getJSON())) as RichDoc;
}
