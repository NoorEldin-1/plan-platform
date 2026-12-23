/**
 * The service worker behind the notifications of the browser, served at `/sw.js`. It only shows what the push service
 * brings and opens the conversation; it never touches the network requests of the pages. Plain script on purpose: it
 * runs outside the bundle.
 */
export const PUSH_WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = event.data.json();
  } catch {
    return;
  }
  event.waitUntil(
    (async () => {
      // Somebody who is looking at the app sees the message there.
      if ((await windows()).some((w) => w.focused)) return;
      await self.registration.showNotification(String(data.title), {
        body: String(data.body),
        tag: String(data.tag),
        renotify: true,
        lang: data.lang,
        dir: data.lang === 'ar' ? 'rtl' : 'ltr',
        icon: '/apple-icon.png',
        data: { url: String(data.url) },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      // An open chat goes there; another page may hold unsaved work, so it is left alone.
      const chat = (await windows()).find((w) => /^\\/chat(\\/|$)/.test(new URL(w.url).pathname));
      if (chat) {
        try {
          await chat.focus();
          if (await chat.navigate(url.href)) return;
        } catch {
          // not controlled by this worker: a new window
        }
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});
`;
