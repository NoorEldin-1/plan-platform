'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useRef } from 'react';
import { useToast } from '@plan/ui';
import { CHAT_FILES_MAX, type RichDoc } from '@plan/validation';
import { draftKey } from '../../lib/chat/store';
import { usePermissions } from '../../lib/session-context';
import { uploadFile } from '../files/upload-file';
import { DraftFiles } from './attachments';
import { ChatEditor, type ChatEditorHandle, isTouch } from './chat-editor';
import { useDraftFiles, useStore, useTyping } from './use-chat';

/** Attaches files to the message being written; null when this person may not upload. */
export function useAttach(
  channelId: string,
  thread: string | null,
): ((files: Iterable<File>) => void) | null {
  const t = useTranslations('chat.file');
  const store = useStore();
  const toast = useToast();
  const { can } = usePermissions();
  const add = useCallback(
    (files: Iterable<File>) => {
      const draft = draftKey(channelId, thread);
      const all = [...files];
      const room = CHAT_FILES_MAX - store.files(draft).length;
      if (all.length > room) toast(t('tooMany', { count: CHAT_FILES_MAX }), { icon: 'alert' });
      const chosen = all.slice(0, Math.max(0, room));
      if (chosen.length)
        store.attach(draft, chosen, (file, onProgress) =>
          uploadFile({ resourceType: 'chat_channel', resourceId: channelId }, file, { onProgress }),
        );
    },
    [channelId, thread, store, t, toast],
  );
  return can('file.upload') ? add : null;
}

/** Files in the clipboard. Copied words or cells also bring a picture of themselves; then the words are meant. */
const pasted = (d: DataTransfer): File[] => (d.types.includes('text/plain') ? [] : [...d.files]);

/** Where a message or an answer in a thread is written: text, files, and who else is writing. */
export function Composer({
  channelId,
  thread = null,
  label,
  handle,
  onSent,
  onEditLast,
}: {
  channelId: string;
  thread?: string | null;
  label: string;
  handle: { current: ChatEditorHandle | null };
  onSent(): void;
  onEditLast(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const draft = draftKey(channelId, thread);
  const files = useDraftFiles(store, draft);
  const attach = useAttach(channelId, thread);
  const input = useRef<HTMLInputElement>(null);
  const searchPeople = useCallback(
    (q: string) => store.api.people(q, channelId),
    [store, channelId],
  );
  const onChange = useCallback(
    (s: { doc: RichDoc; empty: boolean }) => {
      store.setDraft(draft, s.empty ? null : s.doc);
      if (!s.empty) store.tellTyping(channelId, thread);
    },
    [store, draft, channelId, thread],
  );
  const send = (body: RichDoc) => {
    store.setDraft(draft, null);
    store.send(channelId, body, { parentId: thread, files: store.takeFiles(draft) });
    onSent();
  };
  return (
    <div
      className="ch-composer"
      onPasteCapture={(e) => {
        const found = attach ? pasted(e.clipboardData) : [];
        if (!found.length) return;
        e.preventDefault();
        e.stopPropagation();
        attach!(found);
      }}
    >
      <ChatEditor
        handleRef={handle}
        label={label}
        placeholder={label}
        initial={store.draft(draft) ?? null}
        searchPeople={searchPeople}
        onChange={onChange}
        onSubmit={send}
        onArrowUpEmpty={onEditLast}
        submitLabel={t('send')}
        autoFocus
        // A failed file is not left out silently: it is removed or tried again first.
        holds={
          files.some((f) => f.error) ? 'failed' : files.some((f) => !f.id) ? 'uploading' : null
        }
        hasFiles={files.length > 0}
        files={
          <DraftFiles
            files={files}
            onRemove={(key) => store.detach(draft, key)}
            onAgain={(key) => store.attachAgain(draft, key)}
          />
        }
        onAttach={attach ? () => input.current?.click() : undefined}
        testId={thread ? 'chat-reply' : 'chat-composer'}
      />
      {attach ? (
        <input
          ref={input}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-label={t('attach')}
          data-testid={thread ? 'chat-reply-file' : 'chat-file-input'}
          onChange={(e) => {
            attach([...(e.currentTarget.files ?? [])]);
            e.currentTarget.value = '';
            // Enter sends the files instead of opening the file picker again.
            if (!isTouch()) handle.current?.focus();
          }}
        />
      ) : null}
      <TypingLine draft={draft} />
    </div>
  );
}

/** Always takes its line, so nothing moves when somebody starts writing. */
function TypingLine({ draft }: { draft: string }) {
  const t = useTranslations('chat.typing');
  const people = useTyping(useStore(), draft);
  const [a, b] = people;
  return (
    <p className="ch-typing" data-testid="chat-typing">
      {!a
        ? null
        : people.length === 1
          ? t('one', { name: a.displayName })
          : people.length === 2
            ? t('two', { first: a.displayName, second: b!.displayName })
            : t('many')}
    </p>
  );
}
