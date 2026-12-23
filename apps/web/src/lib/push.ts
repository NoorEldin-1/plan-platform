import {
  pushSetupAction,
  removePushAction,
  savePushAction,
} from '../app/(shell)/notifications/actions';

/** Notifications of the browser itself. Everything here runs in the browser and is loaded only when needed. */

export type PushState =
  /** This installation or this browser cannot do it. */
  | 'unavailable'
  /** The person refused it in the browser; only they can change that, there. */
  | 'blocked'
  | 'off'
  | 'on';

export interface PushOwner {
  userId: string;
  organizationId: string;
}

/** Who turned it on in this browser, and for which organizations: a browser holds one subscription. */
interface Mark {
  userId: string;
  endpoint: string;
  orgs: string[];
}
const MARK = 'plan.push';

function readMark(): Mark | null {
  try {
    const m = JSON.parse(localStorage.getItem(MARK) ?? 'null') as Mark | null;
    return m && Array.isArray(m.orgs) ? m : null;
  } catch {
    return null;
  }
}
function writeMark(mark: Mark | null): void {
  try {
    if (mark) localStorage.setItem(MARK, JSON.stringify(mark));
    else localStorage.removeItem(MARK);
  } catch {
    // no storage: the state is shown as off, turning it on again repairs it
  }
}

const supported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const subscription = async (): Promise<PushSubscription | null> =>
  (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()) ??
  null;

const keyBytes = (key: string): Uint8Array<ArrayBuffer> => {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
};

export async function pushState(
  owner: PushOwner,
): Promise<{ state: PushState; publicKey: string | null }> {
  const none = { state: 'unavailable', publicKey: null } as const;
  if (!supported()) return none;
  const setup = await pushSetupAction();
  if (!setup.ok || !setup.data.publicKey) return none;
  const { publicKey, devices } = setup.data;
  if (Notification.permission === 'denied') return { state: 'blocked', publicKey };
  const mark = readMark();
  const on =
    devices > 0 &&
    Notification.permission === 'granted' &&
    mark?.userId === owner.userId &&
    mark.orgs.includes(owner.organizationId) &&
    (await subscription())?.endpoint === mark.endpoint;
  return { state: on ? 'on' : 'off', publicKey };
}

/** Must be called from a press: browsers only ask then. Throws when it did not work. */
export async function turnPushOn(owner: PushOwner, publicKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  const { pushManager } = await navigator.serviceWorker.ready;
  const mark = readMark();
  let sub = await pushManager.getSubscription();
  const mine = sub && mark?.userId === owner.userId && mark.endpoint === sub.endpoint;
  if (sub && !mine) {
    // Left by somebody else on this browser: their messages must not arrive here any more.
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
  const { endpoint, keys } = sub.toJSON();
  const saved = await savePushAction({
    endpoint: endpoint ?? '',
    p256dh: keys?.p256dh ?? '',
    auth: keys?.auth ?? '',
  });
  if (!saved.ok) {
    if (!mine) await sub.unsubscribe();
    throw new Error(saved.error.code);
  }
  writeMark({
    userId: owner.userId,
    endpoint: sub.endpoint,
    orgs: [...new Set([...(mine ? mark!.orgs : []), owner.organizationId])],
  });
  return 'on';
}

export async function turnPushOff(owner: PushOwner): Promise<PushState> {
  const mark = readMark();
  if (!mark) return 'off';
  const removed = await removePushAction(mark.endpoint);
  if (!removed.ok) throw new Error(removed.error.code);
  const orgs = mark.orgs.filter((o) => o !== owner.organizationId);
  if (orgs.length) writeMark({ ...mark, orgs });
  else {
    await (await subscription())?.unsubscribe();
    writeMark(null);
  }
  return 'off';
}

/** Whoever signs out gets nothing on this browser any more, in any organization. */
export async function forgetPush(): Promise<void> {
  await (await subscription())?.unsubscribe();
  writeMark(null);
}
