import { PUSH_WORKER } from '../../lib/push-worker';

export const dynamic = 'force-static';

/** The service worker must live at the root to cover the whole app. */
export function GET(): Response {
  return new Response(PUSH_WORKER, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache',
    },
  });
}
