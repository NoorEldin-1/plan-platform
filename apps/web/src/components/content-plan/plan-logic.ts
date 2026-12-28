import {
  channelsAfterStatus,
  PLAN_CHANNELS,
  PLAN_STATUSES,
  PLAN_TYPES,
  statusAfterChannels,
  type ChannelState,
  type PlanChannel,
  type PlanStatus,
  type PlanType,
} from '@plan/validation';
import type {
  PlanChannelInput,
  PlanPost,
  PlanPostPatch,
  PlanPostQuery,
} from '../../lib/api/content-plan';

/** Brand names: written the same in every language. `color` marks a platform that is not out yet. */
export const CHANNEL_INFO: Record<PlanChannel, { name: string; color: string }> = {
  instagram: { name: 'Instagram', color: '#c13584' },
  facebook: { name: 'Facebook', color: '#1877f2' },
  linkedin: { name: 'LinkedIn', color: '#0a66c2' },
  x: { name: 'X', color: '#71767b' },
  youtube: { name: 'YouTube', color: '#e02020' },
  tiktok: { name: 'TikTok', color: '#25a8a3' },
  snapchat: { name: 'Snapchat', color: '#d6b400' },
  telegram: { name: 'Telegram', color: '#229ed9' },
  whatsapp: { name: 'WhatsApp', color: '#25a55a' },
};

export const COLUMNS = [
  'date',
  'time',
  'channels',
  'type',
  'heading',
  'caption',
  'target',
  'hashtags',
  'imageBrief',
  'designUrl',
  'status',
  'notes',
  'owner',
  'rating',
  'views',
  'engagement',
] as const;
export type Column = (typeof COLUMNS)[number];
/** Always shown: without them a row cannot be recognised. */
export const FIXED_COLUMNS: readonly Column[] = ['date', 'heading'];

export const PAGE_SIZE = 100;
export const SORTS = ['date', 'rating', 'views'] as const;
export interface PlanView {
  month: string;
  scope: string;
  status?: PlanStatus;
  channel?: PlanChannel;
  type?: PlanType;
  late: boolean;
  q: string;
  sort: (typeof SORTS)[number];
  view: 'table' | 'calendar';
  page: number;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? '';
const among = <T extends string>(list: readonly T[], v: string): T | undefined =>
  list.find((x) => x === v);

/** Reads the view out of the query string. Unknown or malformed values are dropped, never trusted. */
export function parsePlanView(sp: Search, today: string): PlanView {
  const scope = one(sp.scope).toLowerCase();
  const page = Number(one(sp.page));
  const late = one(sp.late) === 'true';
  return {
    month: /^20\d{2}-(0[1-9]|1[0-2])$/.test(one(sp.month)) ? one(sp.month) : today.slice(0, 7),
    scope: scope === 'company' || UUID.test(scope) ? scope : 'all',
    status: among(PLAN_STATUSES, one(sp.status)),
    channel: among(PLAN_CHANNELS, one(sp.channel)),
    type: among(PLAN_TYPES, one(sp.type)),
    late,
    q: one(sp.q).trim().slice(0, 120),
    sort: among(SORTS, one(sp.sort)) ?? 'date',
    view: one(sp.view) === 'calendar' && !late ? 'calendar' : 'table',
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}
export const parsePostId = (sp: Search): string | null =>
  UUID.test(one(sp.post)) ? one(sp.post).toLowerCase() : null;

/** The address of a view: defaults are left out, so a shared link stays short. */
export function planHref(view: PlanView, extra: { post?: string } = {}): string {
  const p = new URLSearchParams();
  p.set('month', view.month);
  if (view.scope !== 'all') p.set('scope', view.scope);
  if (view.status) p.set('status', view.status);
  if (view.channel) p.set('channel', view.channel);
  if (view.type) p.set('type', view.type);
  if (view.late) p.set('late', 'true');
  if (view.q) p.set('q', view.q);
  if (view.sort !== 'date') p.set('sort', view.sort);
  if (view.view !== 'table') p.set('view', view.view);
  if (view.page > 1) p.set('page', String(view.page));
  if (extra.post) p.set('post', extra.post);
  return `/studio/plan?${p.toString()}`;
}

/** Late posts are looked for in every month: one that slipped in the last week of a month must not vanish on the 1st. */
export function planQuery(view: PlanView): PlanPostQuery {
  return {
    ...(view.late ? { late: 'true' as const } : { month: view.month }),
    scope: view.scope,
    status: view.status,
    channel: view.channel,
    type: view.type,
    q: view.q || undefined,
    sort: view.sort,
  };
}
export const isFiltered = (v: PlanView): boolean =>
  !!(v.status || v.channel || v.type || v.q || v.late);

export function shiftMonthKey(month: string, by: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
}

/** A whole number typed by hand (Arabic digits and separators allowed). undefined = not a number, null = empty. */
export function parseCount(text: string): number | null | undefined {
  const t = text.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[,٬\s]/g, '');
  if (!t) return null;
  return /^\d{1,10}$/.test(t) && Number(t) <= 2_000_000_000 ? Number(t) : undefined;
}

// ---- the post being edited ----

export interface DraftChannel {
  channel: PlanChannel;
  /** null = uses the shared caption. */
  caption: string | null;
  state: ChannelState;
  url: string;
  error: string;
  views: string;
  engagement: string;
}
export interface PostDraft {
  projectId: string;
  product: string;
  plannedDate: string;
  plannedTime: string;
  type: PlanType;
  heading: string;
  caption: string;
  hashtags: string;
  imageBrief: string;
  designUrl: string;
  notes: string;
  owner: string;
  status: PlanStatus;
  rating: number | null;
  channels: DraftChannel[];
}

export const newChannel = (
  channel: PlanChannel,
  state: ChannelState = 'pending',
): DraftChannel => ({
  channel,
  caption: null,
  state,
  url: '',
  error: '',
  views: '',
  engagement: '',
});
export const emptyDraft = (plannedDate: string, projectId = ''): PostDraft => ({
  projectId,
  product: '',
  plannedDate,
  plannedTime: '',
  type: 'image',
  heading: '',
  caption: '',
  hashtags: '',
  imageBrief: '',
  designUrl: '',
  notes: '',
  owner: '',
  status: 'idea',
  rating: null,
  channels: [],
});
export const draftOf = (p: PlanPost): PostDraft => ({
  projectId: p.projectId ?? '',
  product: p.product ?? '',
  plannedDate: p.plannedDate,
  plannedTime: p.plannedTime ?? '',
  type: p.type,
  heading: p.heading,
  caption: p.caption,
  hashtags: p.hashtags,
  imageBrief: p.imageBrief,
  designUrl: p.designUrl ?? '',
  notes: p.notes,
  owner: p.owner?.membershipId ?? '',
  status: p.status,
  rating: p.rating,
  channels: p.channels.map((c) => ({
    channel: c.channel,
    caption: c.caption,
    state: c.state,
    url: c.url ?? '',
    error: c.error ?? '',
    views: c.views === null ? '' : String(c.views),
    engagement: c.engagement === null ? '' : String(c.engagement),
  })),
});

export function withStatus(d: PostDraft, status: PlanStatus): PostDraft {
  const states = channelsAfterStatus(
    status,
    d.channels.map((c) => c.state),
  );
  return { ...d, status, channels: d.channels.map((c, i) => ({ ...c, state: states[i]! })) };
}
export function withChannels(d: PostDraft, channels: DraftChannel[]): PostDraft {
  return {
    ...d,
    channels,
    status: statusAfterChannels(
      d.status,
      channels.map((c) => c.state),
    ),
  };
}
/** Adds or removes a platform, kept in the usual order. A platform added to a published post is still to come. */
export function togglePlatform(d: PostDraft, channel: PlanChannel): PostDraft {
  const has = d.channels.some((c) => c.channel === channel);
  const next = has
    ? d.channels.filter((c) => c.channel !== channel)
    : [...d.channels, newChannel(channel)];
  next.sort((a, b) => PLAN_CHANNELS.indexOf(a.channel) - PLAN_CHANNELS.indexOf(b.channel));
  return withChannels(d, next);
}
/** True when removing the platform would lose something typed for it. */
export const hasResults = (c: DraftChannel): boolean =>
  c.caption !== null || !!(c.url || c.views || c.engagement) || c.state !== 'pending';

export type DraftProblem =
  'date' | 'heading' | 'platform' | 'designUrl' | `url:${PlanChannel}` | `count:${PlanChannel}`;
const webLink = (text: string): string | null | undefined => {
  const t = text.trim();
  if (!t) return null;
  const full = /^https?:\/\//i.test(t) ? t : /^[a-z][a-z0-9+.-]*:/i.test(t) ? '' : `https://${t}`;
  if (!full || /\s/.test(full) || full.length > 2000 || !URL.canParse(full)) return undefined;
  return new URL(full).hostname.includes('.') ? full : undefined;
};
export function draftProblems(d: PostDraft): DraftProblem[] {
  const out: DraftProblem[] = [];
  if (!d.plannedDate) out.push('date');
  if (!d.heading.trim() && d.status !== 'idea') out.push('heading');
  if (d.status === 'published' && d.channels.length === 0) out.push('platform');
  if (webLink(d.designUrl) === undefined) out.push('designUrl');
  for (const c of d.channels) {
    if (webLink(c.url) === undefined) out.push(`url:${c.channel}`);
    if (parseCount(c.views) === undefined || parseCount(c.engagement) === undefined)
      out.push(`count:${c.channel}`);
  }
  return out;
}

const channelInput = (c: DraftChannel): PlanChannelInput => ({
  channel: c.channel,
  caption: c.caption,
  state: c.state,
  url: webLink(c.url) ?? null,
  error: c.state === 'failed' ? c.error.trim() || null : null,
  views: parseCount(c.views) ?? null,
  engagement: parseCount(c.engagement) ?? null,
});
const values = (d: PostDraft) => ({
  projectId: d.projectId || null,
  product: d.product.trim() || null,
  plannedDate: d.plannedDate,
  plannedTime: d.plannedTime || null,
  type: d.type,
  heading: d.heading.trim(),
  caption: d.caption,
  hashtags: d.hashtags.trim(),
  imageBrief: d.imageBrief.trim(),
  designUrl: webLink(d.designUrl) ?? null,
  notes: d.notes.trim(),
  ownerMembershipId: d.owner || null,
  status: d.status,
  channels: d.channels.map(channelInput),
});
export const draftInput = (d: PostDraft) => values(d);
/** Only what the person changed: two people editing different fields do not overwrite each other by accident. */
export function draftPatch(d: PostDraft, saved: PostDraft): PlanPostPatch {
  const now: Record<string, unknown> = { ...values(d), rating: d.rating };
  const was: Record<string, unknown> = { ...values(saved), rating: saved.rating };
  return Object.fromEntries(
    Object.keys(now)
      .filter((k) => JSON.stringify(now[k]) !== JSON.stringify(was[k]))
      .map((k) => [k, now[k]]),
  ) as PlanPostPatch;
}

/** "2 of 3 out": only worth saying while some platforms are out and others are not. */
export function partlyOut(channels: readonly { state: ChannelState }[]): number | null {
  const out = channels.filter((c) => c.state === 'published').length;
  return out > 0 && out < channels.length ? out : null;
}

/** Why a post cannot go to One OS at all, as an error code; null when it can. */
export const sendBlock = (p: PlanPost): string | null =>
  p.channels.length === 0 ? 'NO_PLATFORM' : p.late ? 'DATE_PASSED' : null;
/** Ready posts, and posts that are in One OS but were changed here since. */
export const isSendable = (p: PlanPost): boolean =>
  p.externalChanged || (p.status === 'ready' && !p.externalRef);
