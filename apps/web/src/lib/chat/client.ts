import type { ChatMessageDto, ChatPersonDto } from '@plan/validation';
import type { LiveFeature } from '../../components/notifications/notifications-provider';
import { createChatApi } from './api';
import { ChatStore, type TypingPush } from './store';

interface Shared {
  key: string;
  store: ChatStore;
  users: number;
  detach?: (() => void) | undefined;
}

/** One store per tab: the navigation badge and the chat page read the same data, and coming back is instant. */
let shared: Shared | null = null;

export function chatStoreFor(organizationId: string, me: ChatPersonDto): ChatStore {
  // On the server every request gets its own: nothing of one person may reach another.
  if (typeof window === 'undefined') return new ChatStore(createChatApi(organizationId), me);
  const key = `${organizationId}:${me.userId}`;
  if (shared?.key !== key) {
    shared?.detach?.();
    shared?.store.dispose();
    shared = { key, store: new ChatStore(createChatApi(organizationId), me), users: 0 };
  }
  return shared.store;
}

function feature(store: ChatStore, organizationId: string): LiveFeature {
  return {
    room: { type: 'chat', id: organizationId },
    onStatus: (live, emit) => store.setLive(live, emit),
    handlers: {
      'chat.message': (d) => store.onMessage(d as ChatMessageDto, true),
      'chat.message_changed': (d) => store.onMessage(d as ChatMessageDto, false),
      'chat.read': (d) => store.onRead(d as { channelId: string; seq: number; unread: number }),
      'chat.file': (d) =>
        store.onFile(d as { channelId: string; fileId: string; status: 'ready' | 'blocked' }),
      'resource.typing': (d) => store.onTyping(d as TypingPush),
      // First the new rooms, then the list: a message in between is in one or the other.
      'chat.channels': (_d, rejoin) => void rejoin().then(() => store.loadChannels()),
    },
  };
}

/** Connects the store to the tab's socket while at least one component uses it. Returns how to stop. */
export function connectChat(
  store: ChatStore,
  organizationId: string,
  attach: (f: LiveFeature) => () => void,
): () => void {
  const s = shared;
  if (!s || s.store !== store) return () => undefined;
  s.users += 1;
  if (s.users === 1) s.detach = attach(feature(store, organizationId));
  let done = false;
  return () => {
    if (done) return;
    done = true;
    s.users -= 1;
    if (s.users > 0) return;
    s.detach?.();
    s.detach = undefined;
    store.setLive(false);
  };
}
