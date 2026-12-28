import { createHash } from 'node:crypto';
import type {
  OneOsPayload,
  OneOsResult,
  OneOsSource,
  PlanChannel,
  PlanStatus,
  PlanType,
} from '@plan/validation';
import { dayOf } from './content-plan.access.js';
import type { PostRow } from './posts.service.js';

/** The stored post as One OS gets it. */
export const sourceOf = (r: PostRow): OneOsSource => ({
  id: r.id,
  plannedDate: dayOf(r.plannedDate),
  plannedTime: r.plannedTime,
  type: r.type as PlanType,
  heading: r.heading,
  caption: r.caption,
  hashtags: r.hashtags,
  imageBrief: r.imageBrief,
  designUrl: r.designUrl,
  channels: r.channels.map((c) => ({ channel: c.channel as PlanChannel, caption: c.caption })),
});

/** What of a post One OS may change. */
export const resultOf = (r: PostRow): OneOsResult => ({
  status: r.status as PlanStatus,
  externalUrl: r.externalUrl,
  designUrl: r.designUrl,
  channels: r.channels.map((c) => ({
    channel: c.channel as PlanChannel,
    state: c.state as OneOsResult['channels'][number]['state'],
    url: c.url,
    error: c.error,
    publishedAt: c.publishedAt?.toISOString() ?? null,
    views: c.views,
    engagement: c.engagement,
  })),
});

export const oneOsHash = (payload: OneOsPayload): string =>
  createHash('sha256').update(JSON.stringify(payload)).digest('hex');
