'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Field, Input, useToast } from '@plan/ui';
import type { ChatMemberDto, ChatMessageDto } from '@plan/validation';
import { ChatError } from '../../lib/chat/api';
import { docToText, mentionedIn } from '../../lib/chat/rows';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';
import { useChannels, useChatError, useStore } from './use-chat';

const TITLE = 200;

/** A task from a message: its text is the title (and the description when it is longer), whoever it mentions is asked. */
export default function TaskDialog({
  message: m,
  onClose,
}: {
  message: ChatMessageDto;
  onClose(): void;
}) {
  const t = useTranslations('chat.task');
  const store = useStore();
  const toast = useToast();
  const errors = useChatError();
  const projects = (useChannels(store) ?? []).filter((c) => c.projectId && !c.archived);
  const [text] = useState(() => docToText(m.body));
  const [title, setTitle] = useState(() => (text.split('\n')[0] ?? '').trim().slice(0, TITLE));
  const [channel, setChannel] = useState(
    () =>
      (projects.find((c) => c.id === m.channelId) ?? (projects.length === 1 ? projects[0] : null))
        ?.id ?? '',
  );
  const [people, setPeople] = useState<ChatMemberDto[]>([]);
  const [assignee, setAssignee] = useState('');
  const [dueDate, setDueDate] = useState('');
  const project = projects.find((c) => c.id === channel);

  useEffect(() => {
    setPeople([]);
    setAssignee('');
    if (!channel) return;
    let alive = true;
    store.api.members(channel).then(
      (all) => {
        if (!alive) return;
        setPeople(all);
        const asked = mentionedIn(m.body);
        setAssignee(all.find((p) => asked.includes(p.userId))?.membershipId ?? '');
      },
      () => undefined, // the task can be assigned later
    );
    return () => {
      alive = false;
    };
  }, [store, channel, m.body]);

  const submit = async (): Promise<string | null> => {
    try {
      const made = await store.makeTask(m, {
        projectId: project!.projectId!,
        title: title.trim(),
        status: 'todo',
        ...(text && text !== title.trim() ? { description: text } : {}),
        ...(assignee ? { assigneeMembershipIds: [assignee] } : {}),
        ...(dueDate ? { dueDate } : {}),
      });
      toast(t('created', { code: made.code }), { tone: 'green', icon: 'check' });
      return null;
    } catch (e) {
      return e instanceof ChatError && e.code === 'FORBIDDEN' ? t('forbidden') : errors.text(e);
    }
  };

  return (
    <FormModal
      title={t('title')}
      submitLabel={t('submit')}
      valid={title.trim().length > 0 && project !== undefined}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={t('name')} required>
        <Input
          autoFocus
          dir="auto"
          maxLength={TITLE}
          autoComplete="off"
          value={title}
          data-testid="chat-task-title"
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('project')} required {...(projects.length ? {} : { hint: t('noProjects') })}>
        <Select
          value={channel}
          onChange={setChannel}
          disabled={!projects.length}
          testId="chat-task-project"
          options={projects.map((c) => ({ value: c.id, label: c.name ?? '' }))}
        />
      </Field>
      <Field label={t('assignee')}>
        <Select
          value={assignee}
          onChange={setAssignee}
          emptyOption={t('nobody')}
          disabled={!people.length}
          testId="chat-task-assignee"
          options={people.map((p) => ({ value: p.membershipId, label: p.displayName }))}
        />
      </Field>
      <Field label={t('dueDate')}>
        <DatePicker value={dueDate} clearable testId="chat-task-due" onChange={setDueDate} />
      </Field>
    </FormModal>
  );
}
