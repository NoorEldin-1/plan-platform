'use client';

import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Avatar,
  Button,
  Field,
  Icon,
  Input,
  Modal,
  Radio,
  RadioGroup,
  cx,
  useToast,
} from '@plan/ui';
import type { ChatChannelDto, ChatMemberDto, ChatPersonDto } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import { openChannel } from '../../lib/chat/navigate';
import { ChannelIcon } from './channel-list';
import { useChannel, useChannelName, useChannels, useChatError, useStore } from './use-chat';

export type DialogName = 'switch' | 'message' | 'create' | 'browse' | 'members' | 'add' | 'edit';

/** Everything that opens over the chat. Its code is loaded with the first dialog, not with the page. */
export default function Dialogs({
  name,
  channelId,
  onClose,
  onDialog,
}: {
  name: DialogName;
  channelId: string | null;
  onClose(): void;
  onDialog(name: DialogName): void;
}) {
  const go = useCallback(
    (id: string) => {
      onClose();
      openChannel(id);
    },
    [onClose],
  );
  switch (name) {
    case 'switch':
      return <Switcher onClose={onClose} go={go} />;
    case 'message':
      return <NewMessage onClose={onClose} go={go} />;
    case 'create':
      return <NewChannel onClose={onClose} go={go} />;
    case 'browse':
      return <Browse onClose={onClose} go={go} onCreate={() => onDialog('create')} />;
    case 'members':
      return channelId ? (
        <Members id={channelId} onClose={onClose} onAdd={() => onDialog('add')} />
      ) : null;
    case 'add':
      return channelId ? <AddMembers id={channelId} onClose={onClose} /> : null;
    case 'edit':
      return channelId ? <EditChannel id={channelId} onClose={onClose} /> : null;
  }
}

/** The newest answer of a search that runs while typing; an older answer never replaces it. */
function useSearch<T>(
  search: (q: string) => Promise<T[]>,
  q: string,
): { items: T[]; loading: boolean; failed: boolean; retry(): void } {
  const [state, setState] = useState<{ items: T[]; loading: boolean; failed: boolean }>({
    items: [],
    loading: true,
    failed: false,
  });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () => {
        search(q).then(
          (items) => alive && setState({ items, loading: false, failed: false }),
          () => alive && setState({ items: [], loading: false, failed: true }),
        );
      },
      q ? 120 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, q, again]);
  return { ...state, retry: () => setAgain((n) => n + 1) };
}

interface Option {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  selected?: boolean;
}

/** A search field over a list: arrows move, Enter picks, the focus stays in the field. */
function SearchList({
  label,
  placeholder,
  query,
  onQuery,
  options,
  onPick,
  empty,
  loading = false,
  failed = false,
  onRetry,
  inputRef,
  multi = false,
}: {
  label: string;
  placeholder: string;
  query: string;
  onQuery(q: string): void;
  options: Option[];
  onPick(id: string): void;
  empty: ReactNode;
  loading?: boolean;
  failed?: boolean;
  onRetry?(): void;
  inputRef: { current: HTMLInputElement | null };
  multi?: boolean;
}) {
  const t = useTranslations('chat');
  const uid = useId();
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => setIndex(0), [query]);
  const at = Math.min(index, Math.max(0, options.length - 1));
  useEffect(() => {
    list.current
      ?.querySelector('[data-active]')
      ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [at]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (options.length)
        setIndex((at + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const o = options[at];
      if (o) onPick(o.id);
    }
  };
  return (
    <div className="ch-find">
      <Input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded
        data-always-open
        aria-controls={`${uid}-list`}
        aria-activedescendant={options[at] ? `${uid}-${options[at].id}` : undefined}
        aria-autocomplete="list"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        dir="auto"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <ul
        ref={list}
        id={`${uid}-list`}
        role="listbox"
        aria-label={label}
        aria-multiselectable={multi || undefined}
        className="ch-options"
      >
        {options.map((o, i) => (
          <li
            key={o.id}
            id={`${uid}-${o.id}`}
            role="option"
            aria-selected={multi ? Boolean(o.selected) : i === at}
            data-active={i === at ? '' : undefined}
            className={cx('ch-option', i === at && 'is-active')}
            onMouseMove={() => i !== at && setIndex(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(o.id)}
          >
            {o.icon}
            <span className="ch-option-text">
              <bdi>{o.label}</bdi>
              {o.hint ? <small dir="auto">{o.hint}</small> : null}
            </span>
            {o.selected ? <Icon name="check" size={16} /> : null}
          </li>
        ))}
      </ul>
      {failed ? (
        <div className="ch-find-note" role="alert">
          <span>{t('searchFailed')}</span>
          <Button size="sm" onClick={onRetry}>
            {t('retry')}
          </Button>
        </div>
      ) : !loading && options.length === 0 ? (
        <div className="ch-find-note" role="status">
          {empty}
        </div>
      ) : null}
    </div>
  );
}

const personIcon = (p: ChatPersonDto) => (
  <Avatar
    decorative
    size="sm"
    className="ch-av-s"
    name={p.displayName}
    color={colorFor(p.userId)}
  />
);

function Switcher({ onClose, go }: { onClose(): void; go(id: string): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const channels = useChannels(store);
  const nameOf = useChannelName();
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  // Not deferred: Enter right after typing must pick from the list of what was typed.
  const query = q.trim().toLocaleLowerCase();
  const options = useMemo(() => {
    const found = (channels ?? [])
      .map((c) => ({ c, label: nameOf(c) }))
      .filter((x) => !query || x.label.toLocaleLowerCase().includes(query));
    // Unread first, then the most recent: what the person most likely wants.
    found.sort(
      (a, b) =>
        Number(b.c.unread > 0) - Number(a.c.unread > 0) ||
        (b.c.lastMessageAt ?? '').localeCompare(a.c.lastMessageAt ?? ''),
    );
    return found.slice(0, 50).map(({ c, label }) => ({
      id: c.id,
      label,
      icon: <ChannelIcon channel={c} name={label} />,
      ...(c.archived ? { hint: t('archived') } : {}),
    }));
  }, [channels, nameOf, query, t]);
  return (
    <Modal
      open
      title={t('jump')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
    >
      <SearchList
        inputRef={input}
        label={t('jump')}
        placeholder={t('jumpHint')}
        query={q}
        onQuery={setQ}
        options={options}
        onPick={go}
        empty={t('noMatch')}
      />
    </Modal>
  );
}

function PeoplePicker({
  picked,
  onChange,
  max,
  exclude,
  inputRef,
}: {
  picked: ChatPersonDto[];
  onChange(p: ChatPersonDto[]): void;
  max: number;
  exclude?: ReadonlySet<string>;
  inputRef: { current: HTMLInputElement | null };
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const [q, setQ] = useState('');
  const search = useCallback((s: string) => store.api.people(s), [store]);
  const { items, loading, failed, retry } = useSearch(search, q.trim());
  const people = items.filter((p) => p.userId !== store.me.userId && !exclude?.has(p.userId));
  const full = picked.length >= max;
  const toggle = (userId: string) => {
    if (picked.some((p) => p.userId === userId))
      return onChange(picked.filter((p) => p.userId !== userId));
    const p = people.find((x) => x.userId === userId);
    if (!p || full) return;
    onChange([...picked, p]);
    setQ('');
  };
  return (
    <div>
      {picked.length ? (
        <ul className="ch-chips" aria-label={t('chosen')}>
          {picked.map((p) => (
            <li key={p.userId}>
              <bdi>{p.displayName}</bdi>
              <button
                type="button"
                aria-label={t('removePerson', { name: p.displayName })}
                onClick={() => {
                  toggle(p.userId);
                  inputRef.current?.focus();
                }}
              >
                <Icon name="x" size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <SearchList
        multi
        inputRef={inputRef}
        label={t('findPeople')}
        placeholder={t('findPeople')}
        query={q}
        onQuery={setQ}
        loading={loading}
        failed={failed}
        onRetry={retry}
        options={people.map((p) => ({
          id: p.userId,
          label: p.displayName,
          icon: personIcon(p),
          selected: picked.some((x) => x.userId === p.userId),
        }))}
        onPick={toggle}
        empty={t('noPeople')}
      />
      {full ? <p className="hint">{t('groupFull', { count: max })}</p> : null}
    </div>
  );
}

function NewMessage({ onClose, go }: { onClose(): void; go(id: string): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const [picked, setPicked] = useState<ChatPersonDto[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const start = async () => {
    setBusy(true);
    try {
      const c = await store.api.open(picked.map((p) => p.userId));
      store.putChannel(c);
      go(c.id);
    } catch (e) {
      errors.toast(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('newMessage')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
      footer={
        <Button
          variant="dark"
          loading={busy}
          disabled={!picked.length}
          onClick={() => void start()}
        >
          {t('startChat')}
        </Button>
      }
    >
      <PeoplePicker picked={picked} onChange={setPicked} max={8} inputRef={input} />
    </Modal>
  );
}

function NewChannel({ onClose, go }: { onClose(): void; go(id: string): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const create = async () => {
    if (!name.trim()) {
      setError(t('nameRequired'));
      input.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const c = await store.api.create({
        name: name.trim(),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
        visibility,
        userIds: [],
      });
      store.putChannel(c);
      go(c.id);
    } catch (e) {
      setError(errors.text(e));
      setBusy(false);
      input.current?.focus();
    }
  };
  return (
    <Modal
      open
      title={t('newChannel')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
      footer={
        <Button variant="dark" loading={busy} type="submit" form="ch-create">
          {t('createChannel')}
        </Button>
      }
    >
      <form
        id="ch-create"
        className="ch-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void create();
        }}
      >
        <ChannelFields
          name={name}
          onName={(v) => {
            setName(v);
            setError(null);
          }}
          topic={topic}
          onTopic={setTopic}
          error={error}
          inputRef={input}
        />
        <RadioGroup
          aria-label={t('whoCanRead')}
          value={visibility}
          onChange={(v) => setVisibility(v as 'public' | 'private')}
        >
          <Radio value="public" label={t('publicLabel')} />
          <Radio value="private" label={t('privateLabel')} />
        </RadioGroup>
      </form>
    </Modal>
  );
}

function ChannelFields({
  name,
  onName,
  topic,
  onTopic,
  error,
  inputRef,
}: {
  name: string;
  onName(v: string): void;
  topic: string;
  onTopic(v: string): void;
  error: string | null;
  inputRef: { current: HTMLInputElement | null };
}) {
  const t = useTranslations('chat');
  return (
    <>
      <Field label={t('channelName')} error={error ?? undefined} required>
        <Input
          ref={inputRef}
          value={name}
          maxLength={80}
          dir="auto"
          autoComplete="off"
          onChange={(e) => onName(e.target.value)}
        />
      </Field>
      <Field label={t('topic')} hint={t('topicHint')}>
        <Input
          value={topic}
          maxLength={250}
          dir="auto"
          autoComplete="off"
          onChange={(e) => onTopic(e.target.value)}
        />
      </Field>
    </>
  );
}

function EditChannel({ id, onClose }: { id: string; onClose(): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const channel = useChannel(store, id);
  const errors = useChatError();
  const toast = useToast();
  const [name, setName] = useState(channel?.name ?? '');
  const [topic, setTopic] = useState(channel?.topic ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!channel) return null;
  const save = async () => {
    if (!name.trim()) return setError(t('nameRequired'));
    setBusy(true);
    try {
      store.putChannel(
        await store.api.update(id, {
          name: name.trim(),
          topic: topic.trim() || null,
          expectedVersion: channel.version,
        }),
      );
      toast(t('channelSaved'));
      onClose();
    } catch (e) {
      setError(errors.text(e));
      setBusy(false);
      void store.loadChannels();
    }
  };
  return (
    <Modal
      open
      title={t('editChannel')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
      footer={
        <Button variant="dark" loading={busy} type="submit" form="ch-edit-channel">
          {t('save')}
        </Button>
      }
    >
      <form
        id="ch-edit-channel"
        className="ch-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <ChannelFields
          name={name}
          onName={(v) => {
            setName(v);
            setError(null);
          }}
          topic={topic}
          onTopic={setTopic}
          error={error}
          inputRef={input}
        />
      </form>
    </Modal>
  );
}

function Browse({
  onClose,
  go,
  onCreate,
}: {
  onClose(): void;
  go(id: string): void;
  onCreate(): void;
}) {
  const t = useTranslations('chat');
  const store = useStore();
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const search = useCallback((s: string) => store.api.browse(s), [store]);
  const { items, loading, failed, retry } = useSearch<ChatChannelDto>(search, q.trim());
  return (
    <Modal
      open
      title={t('browse')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
      footer={
        <Button icon="plus" onClick={onCreate}>
          {t('newChannel')}
        </Button>
      }
    >
      <SearchList
        inputRef={input}
        label={t('browse')}
        placeholder={t('browseHint')}
        query={q}
        onQuery={setQ}
        loading={loading}
        failed={failed}
        onRetry={retry}
        options={items.map((c) => ({
          id: c.id,
          label: c.name ?? '',
          icon: <ChannelIcon channel={c} name={c.name ?? ''} />,
          hint: [c.joined ? t('joined') : null, c.topic].filter(Boolean).join(' – '),
        }))}
        onPick={go}
        empty={t('noChannels')}
      />
    </Modal>
  );
}

function Members({ id, onClose, onAdd }: { id: string; onClose(): void; onAdd(): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const channel = useChannel(store, id);
  const errors = useChatError();
  const [members, setMembers] = useState<ChatMemberDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    store.api.members(id).then(setMembers, () => setFailed(true));
  }, [store, id]);
  useEffect(load, [load]);

  const remove = async (m: ChatMemberDto) => {
    setRemoving(m.userId);
    try {
      await store.api.removeMember(id, m.userId);
      setMembers((all) => all?.filter((x) => x.userId !== m.userId) ?? null);
    } catch (e) {
      errors.toast(e);
    } finally {
      setRemoving(null);
    }
  };
  const query = q.trim().toLocaleLowerCase();
  const shown = (members ?? []).filter(
    (m) => !query || m.displayName.toLocaleLowerCase().includes(query),
  );
  const canAdd =
    channel?.kind === 'channel' &&
    !channel.archived &&
    channel.joined &&
    (channel.visibility === 'public' || channel.capabilities.manage);
  return (
    <Modal
      open
      title={members ? t('membersCount', { count: members.length }) : t('members')}
      closeLabel={t('close')}
      onClose={onClose}
      className="ch-dialog"
      footer={
        canAdd ? (
          <Button icon="plus" onClick={onAdd}>
            {t('addPeople')}
          </Button>
        ) : undefined
      }
    >
      {channel?.kind === 'project' ? <p className="hint">{t('projectMembersNote')}</p> : null}
      {members && members.length > 8 ? (
        <Input
          type="search"
          aria-label={t('findPeople')}
          placeholder={t('findPeople')}
          dir="auto"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      ) : null}
      {failed ? (
        <div className="ch-find-note" role="alert">
          <span>{t('searchFailed')}</span>
          <Button size="sm" onClick={load}>
            {t('retry')}
          </Button>
        </div>
      ) : (
        <ul className="ch-members" aria-label={t('members')} aria-busy={members === null}>
          {shown.map((m) => (
            <li key={m.userId}>
              {personIcon(m)}
              <bdi className="ch-option-text">{m.displayName}</bdi>
              {m.role === 'admin' ? <small>{t('manager')}</small> : null}
              {channel?.capabilities.manage && !channel.archived && m.userId !== store.me.userId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={removing === m.userId}
                  aria-label={t('removePerson', { name: m.displayName })}
                  onClick={() => void remove(m)}
                >
                  {t('remove')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function AddMembers({ id, onClose }: { id: string; onClose(): void }) {
  const t = useTranslations('chat');
  const store = useStore();
  const errors = useChatError();
  const toast = useToast();
  const [picked, setPicked] = useState<ChatPersonDto[]>([]);
  const [inside, setInside] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    store.api.members(id).then(
      (m) => setInside(new Set(m.map((x) => x.userId))),
      () => undefined, // adding somebody twice changes nothing
    );
  }, [store, id]);
  const add = async () => {
    setBusy(true);
    try {
      await store.api.addMembers(
        id,
        picked.map((p) => p.userId),
      );
      toast(t('peopleAdded', { count: picked.length }));
      onClose();
    } catch (e) {
      errors.toast(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('addPeople')}
      closeLabel={t('close')}
      onClose={onClose}
      initialFocus={input}
      className="ch-dialog"
      footer={
        <Button variant="dark" loading={busy} disabled={!picked.length} onClick={() => void add()}>
          {t('add')}
        </Button>
      }
    >
      <PeoplePicker
        picked={picked}
        onChange={setPicked}
        max={50}
        exclude={inside}
        inputRef={input}
      />
    </Modal>
  );
}
