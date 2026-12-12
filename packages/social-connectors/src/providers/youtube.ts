import { asBody } from './common.js';
import { ProviderError } from '../types.js';
import type {
  InboxEvent,
  MetricPoint,
  Page,
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  TokenSet,
  ValidationResult,
} from '../types.js';
import { baseValidation, result, str } from './common.js';
import { GoogleAdapter } from './google.js';

const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';

/** First line becomes the title (max 100, no angle brackets), the whole text the description. */
export function youtubeTitle(text: string): string {
  const first = (text.split('\n')[0] ?? '').replace(/[<>]/g, '').trim();
  return first.slice(0, 100);
}

/**
 * YouTube Data API v3 resumable upload. Unverified API projects can only upload private videos, so the privacy
 * status defaults to `private` and is raised explicitly by config. One upload costs 1600 quota units.
 */
export class YouTubeAdapter extends GoogleAdapter {
  readonly id = 'youtube' as const;
  readonly defaultScopes = [
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.force-ssl',
  ] as const;

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const tokens = await this.googleExchange(input);
    const r = await this.api(`${API}/channels?part=snippet&mine=true`, {
      headers: this.bearer(tokens.accessToken),
    });
    const ch = r.json?.items?.[0];
    const id = str(ch?.id);
    if (!id) throw new ProviderError('invalid', 'No YouTube channel is linked to this account');
    return {
      tokens,
      identity: {
        providerAccountId: id,
        displayName: str(ch.snippet?.title) ?? id,
        ...(str(ch.snippet?.customUrl) ? { handle: ch.snippet.customUrl } : {}),
        accountType: 'channel',
      },
    };
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, this.defaultScopes[0], req, {
      maxText: 5000,
      maxMedia: 1,
      minMedia: 1,
      kinds: ['video'],
    });
    if (accountType !== 'channel')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if (youtubeTitle(req.text).length === 0)
      issues.push({ code: 'title_required', message: 'The first line of the text is the title' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const m = req.media[0];
      if (!m) throw new Error('no media');
      const bytes = await ctx.http.download(m.url);
      const session = await ctx.step(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: this.bearer(accessToken, {
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-type': m.mimeType,
          'x-upload-content-length': String(bytes.byteLength),
        }),
        body: JSON.stringify({
          snippet: { title: youtubeTitle(req.text), description: req.text.slice(0, 5000) },
          status: {
            privacyStatus: this.opts.extra?.privacyStatus ?? 'private',
            selfDeclaredMadeForKids: false,
          },
        }),
      });
      const location = session.headers.get('location');
      if (!location) throw new Error('no upload session');
      const r = await ctx.final(location, {
        method: 'PUT',
        headers: { 'content-type': m.mimeType, 'content-length': String(bytes.byteLength) },
        body: asBody(bytes),
      });
      const id = str(r.json?.id);
      if (!id) throw new Error('no video id');
      return {
        status: 'published',
        providerPostId: id,
        url: `https://www.youtube.com/watch?v=${id}`,
      };
    });
  }

  override async fetchMetrics(accessToken: string, cursor?: string): Promise<Page<MetricPoint>> {
    const auth = { headers: this.bearer(accessToken) };
    const ch = await this.api(`${API}/channels?part=contentDetails&mine=true`, auth);
    const uploads = str(ch.json?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads);
    if (!uploads) return { items: [] };
    const pl = await this.api(
      `${API}/playlistItems?${new URLSearchParams({
        part: 'contentDetails',
        playlistId: uploads,
        maxResults: '25',
        ...(cursor ? { pageToken: cursor } : {}),
      })}`,
      auth,
    );
    const ids: string[] = (pl.json?.items ?? []).map(
      (i: { contentDetails: { videoId: string } }) => i.contentDetails.videoId,
    );
    const items: MetricPoint[] = [];
    if (ids.length) {
      const v = await this.api(`${API}/videos?part=statistics&id=${ids.join(',')}`, auth);
      const at = new Date().toISOString();
      for (const vid of v.json?.items ?? [])
        for (const [metric, raw] of Object.entries(vid.statistics ?? {})) {
          const value = Number(raw);
          if (Number.isFinite(value))
            items.push({ providerPostId: vid.id, metric, value, collectedAt: at });
        }
    }
    const next = str(pl.json?.nextPageToken);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }

  override async fetchInbox(accessToken: string, cursor?: string): Promise<Page<InboxEvent>> {
    const auth = { headers: this.bearer(accessToken) };
    const ch = await this.api(`${API}/channels?part=id&mine=true`, auth);
    const channelId = str(ch.json?.items?.[0]?.id);
    if (!channelId) return { items: [] };
    const r = await this.api(
      `${API}/commentThreads?${new URLSearchParams({
        part: 'snippet',
        allThreadsRelatedToChannelId: channelId,
        maxResults: '25',
        ...(cursor ? { pageToken: cursor } : {}),
      })}`,
      auth,
    );
    const items: InboxEvent[] = (r.json?.items ?? []).map(
      (t: { id: string; snippet: { topLevelComment: { snippet: Record<string, string> } } }) => {
        const s = t.snippet.topLevelComment.snippet;
        return {
          id: t.id,
          kind: 'comment' as const,
          from: s.authorDisplayName ?? 'unknown',
          text: s.textOriginal ?? s.textDisplay ?? '',
          at: s.publishedAt ?? new Date().toISOString(),
        };
      },
    );
    const next = str(r.json?.nextPageToken);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
}
