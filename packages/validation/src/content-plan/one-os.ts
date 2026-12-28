import { z } from 'zod';
import { localNow, statusAfterChannels } from './status.js';
import {
  PLAN_CHANNELS,
  type ChannelState,
  type PlanChannel,
  type PlanStatus,
  type PlanType,
} from './vocab.js';

/**
 * What Plane and One OS say to each other about a post. Plane writes a post and hands it over; One OS publishes it and
 * is the one who knows what became of it. Only words live here, no network: the API sends and reads them.
 */

/** Posts sent in one request; each is one call to One OS. */
export const ONE_OS_MAX_SEND = 20;

export const oneOsConnectBody = z.strictObject({
  apiKey: z
    .string()
    .trim()
    .min(8)
    .max(500)
    .regex(/^[\x21-\x7e]+$/, 'The key has characters a key cannot have'),
});
export type OneOsConnectBody = z.output<typeof oneOsConnectBody>;
export const oneOsSendBody = z.strictObject({
  postIds: z
    .array(z.guid().transform((s) => s.toLowerCase()))
    .min(1)
    .max(ONE_OS_MAX_SEND)
    .refine((v) => new Set(v).size === v.length, { message: 'Each post once' }),
});
export type OneOsSendBody = z.output<typeof oneOsSendBody>;

/** The instant a wall clock of `timeZone` shows this date and time (the later one is never chosen in a repeated hour). */
export function instantOf(date: string, time: string, timeZone: string): Date {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offset = (at: number): number => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        hourCycle: 'h23',
      })
        .formatToParts(at)
        .map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
  };
  // Twice: the first guess may lie on the other side of a clock change.
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess));
}

export interface OneOsSource {
  id: string;
  plannedDate: string;
  plannedTime: string | null;
  type: PlanType;
  heading: string;
  caption: string;
  hashtags: string;
  imageBrief: string;
  designUrl: string | null;
  channels: readonly { channel: PlanChannel; caption: string | null }[];
}
/** The body of a post for One OS. The key order is fixed: the text of this object tells whether anything changed. */
export function oneOsPayload(post: OneOsSource, timeZone: string) {
  return {
    external_id: post.id,
    planned_date: post.plannedDate,
    scheduled_at: post.plannedTime
      ? instantOf(post.plannedDate, post.plannedTime, timeZone).toISOString()
      : null,
    type: post.type,
    title: post.heading,
    text: post.caption,
    hashtags: post.hashtags,
    image_description: post.imageBrief,
    design_url: post.designUrl,
    channels: PLAN_CHANNELS.flatMap((channel) => {
      const c = post.channels.find((x) => x.channel === channel);
      return c ? [{ channel, text: c.caption }] : [];
    }),
  };
}
export type OneOsPayload = ReturnType<typeof oneOsPayload>;

/** Control characters are left out: the database refuses some of them, and one such answer would stop every later read. */
const words = (max: number) =>
  z.string().transform((s) => s.replace(/\p{Cc}+/gu, ' ').slice(0, max));
const plain = z
  .string()
  .min(1)
  .max(200)
  .regex(/^\P{Cc}+$/u);
/** A link we can store; anything else counts as not given, it never fails the whole answer. */
const link = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .regex(/^\P{Cc}+$/u)
  .nullish()
  .catch(null);
const count = z.number().int().min(0).max(2_000_000_000).nullish().catch(null);
const instant = z.iso.datetime({ offset: true });

export const oneOsAccount = z.object({
  workspace: z.object({ id: plain, name: words(200) }),
});
/** Unknown fields and platforms are ignored: One OS may grow without breaking Plane. */
export const oneOsPost = z.object({
  id: plain,
  external_id: z.string().nullish(),
  url: link,
  status: z.enum(['draft', 'scheduled', 'publishing', 'published', 'failed', 'deleted']),
  scheduled_at: instant.nullish(),
  design_url: link,
  updated_at: instant,
  channels: z
    .array(
      z.object({
        channel: z.string(),
        status: z.enum(['pending', 'published', 'failed']),
        url: link,
        error: words(500).nullish(),
        published_at: instant.nullish().catch(null),
        views: count,
        engagement: count,
      }),
    )
    .default([]),
});
export type OneOsPost = z.output<typeof oneOsPost>;
/** `items` are read one by one, so a single odd post does not hold back all the others. */
export const oneOsChanges = z.object({
  items: z.array(z.unknown()).max(500),
  next_cursor: z.string().max(2000).nullish(),
});

/** Where a post stands in the calendar of One OS, on the wall clock of the organization; null when it has no slot there. */
export function oneOsSlot(
  remote: Pick<OneOsPost, 'status' | 'scheduled_at'>,
  timeZone: string,
): { plannedDate: string; plannedTime: string } | null {
  if (!remote.scheduled_at || !['scheduled', 'publishing'].includes(remote.status)) return null;
  const { date, time } = localNow(new Date(remote.scheduled_at), timeZone);
  return { plannedDate: date, plannedTime: time };
}

export interface OneOsChannelState {
  channel: PlanChannel;
  state: ChannelState;
  url: string | null;
  error: string | null;
  publishedAt: string | null;
  views: number | null;
  engagement: number | null;
}
export interface OneOsResult {
  status: PlanStatus;
  externalUrl: string | null;
  designUrl: string | null;
  channels: OneOsChannelState[];
}

/**
 * The post after One OS has spoken. What is out stays out, a link or number One OS does not give is kept, and
 * platforms the post does not have are ignored. A design link is taken only when the post has none.
 */
export function applyOneOs(
  now: OneOsResult,
  remote: Pick<OneOsPost, 'status' | 'url' | 'design_url' | 'channels'>,
): OneOsResult {
  const told = new Map(remote.channels.map((c) => [c.channel, c]));
  const all: ChannelState =
    remote.status === 'published' || remote.status === 'failed' ? remote.status : 'pending';
  const channels = now.channels.map((c): OneOsChannelState => {
    const r = told.get(c.channel);
    const said = r?.status ?? (remote.channels.length === 0 ? all : c.state);
    const state = c.state === 'published' ? 'published' : said;
    return {
      channel: c.channel,
      state,
      url: r?.url ?? c.url,
      error: state === 'failed' ? (r?.error ?? c.error) : null,
      publishedAt: state === 'published' ? (r?.published_at ?? c.publishedAt) : null,
      views: r?.views ?? c.views,
      engagement: r?.engagement ?? c.engagement,
    };
  });
  const base: PlanStatus = remote.status === 'draft' ? 'sent' : 'scheduled';
  return {
    status: statusAfterChannels(
      base,
      channels.map((c) => c.state),
    ),
    externalUrl: remote.url ?? now.externalUrl,
    designUrl: now.designUrl ?? remote.design_url ?? null,
    channels,
  };
}
