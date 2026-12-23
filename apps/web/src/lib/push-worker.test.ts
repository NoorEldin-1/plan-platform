import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { PUSH_WORKER } from './push-worker';

type Listener = (event: Record<string, unknown>) => void;
interface Win {
  url: string;
  focused: boolean;
  focus: () => Promise<void>;
  navigate: (url: string) => Promise<unknown>;
}

function boot(windows: Win[] = []) {
  const on: Record<string, Listener> = {};
  const showNotification = vi.fn(() => Promise.resolve());
  const openWindow = vi.fn(() => Promise.resolve());
  const self = {
    addEventListener: (name: string, l: Listener) => void (on[name] = l),
    skipWaiting: vi.fn(),
    clients: { matchAll: () => Promise.resolve(windows), claim: vi.fn(), openWindow },
    registration: { showNotification },
    location: { origin: 'https://plan.test' },
  };
  runInContext(PUSH_WORKER, createContext({ self, URL, String }));
  const fire = async (name: string, event: Record<string, unknown>) => {
    let work: Promise<unknown> = Promise.resolve();
    on[name]!({ ...event, waitUntil: (p: Promise<unknown>) => void (work = p) });
    await work;
  };
  return { fire, showNotification, openWindow };
}
const win = (url: string, focused = false): Win => ({
  url,
  focused,
  focus: vi.fn(() => Promise.resolve()),
  navigate: vi.fn(() => Promise.resolve({})),
});
const message = {
  title: 'سارة',
  body: 'أرسل لك رسالة',
  lang: 'ar',
  url: '/chat/1?m=5',
  tag: 'chat:1',
};
const push = { data: { json: () => message } };

describe('push', () => {
  it('shows the message while the app is closed or in the background', async () => {
    const w = boot([win('https://plan.test/chat/1')]);
    await w.fire('push', push);
    expect(w.showNotification).toHaveBeenCalledWith(
      'سارة',
      expect.objectContaining({
        body: message.body,
        tag: 'chat:1',
        dir: 'rtl',
        data: { url: message.url },
      }),
    );
  });
  it('stays quiet while somebody looks at the app, and for a message it cannot read', async () => {
    const w = boot([win('https://plan.test/dashboard', true)]);
    await w.fire('push', push);
    const other = boot();
    await other.fire('push', { data: null });
    expect(w.showNotification).not.toHaveBeenCalled();
    expect(other.showNotification).not.toHaveBeenCalled();
  });
});

describe('a press on the notification', () => {
  const click = (url = message.url) => ({ notification: { close: vi.fn(), data: { url } } });

  it('goes there in the open chat', async () => {
    const chat = win('https://plan.test/chat/9');
    const w = boot([win('https://plan.test/tasks/3'), chat]);
    await w.fire('notificationclick', click());
    expect(chat.navigate).toHaveBeenCalledWith('https://plan.test/chat/1?m=5');
    expect(w.openWindow).not.toHaveBeenCalled();
  });
  it('opens a window instead of taking another page away, or when the chat cannot be steered', async () => {
    const task = win('https://plan.test/tasks/3');
    const stuck = { ...win('https://plan.test/chat'), navigate: () => Promise.reject(new Error()) };
    for (const open of [[task], [stuck], []]) {
      const w = boot(open);
      await w.fire('notificationclick', click());
      expect(w.openWindow).toHaveBeenCalledWith('https://plan.test/chat/1?m=5');
    }
    expect(task.navigate).not.toHaveBeenCalled();
  });
  it('never leaves the site', async () => {
    const w = boot();
    await w.fire('notificationclick', click('https://evil.test/'));
    expect(w.openWindow).not.toHaveBeenCalled();
  });
});
