import { ProviderError } from '../types.js';
import type {
  CompetitorSnapshot,
  InboxEvent,
  MetricPoint,
  Page,
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  TokenSet,
  ValidationResult,
} from '../types.js';
import {
  MediaReadError,
  NetworkError,
  asBody,
  baseValidation,
  classify,
  result,
  str,
} from './common.js';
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

  private get chunkBytes(): number {
    const n = Number(this.opts.extra?.uploadChunkBytes);
    const unit = 256 * 1024; // the API requires multiples of 256 KiB
    return Number.isInteger(n) && n >= unit ? Math.floor(n / unit) * unit : 8 * 1024 * 1024;
  }

  /** Asks the upload session how much it has. `next` is the first byte it still needs. */
  private async sessionStatus(
    location: string,
    total: number,
  ): Promise<{ done: string } | { next: number } | 'lost' | 'unreachable'> {
    let r;
    try {
      r = await this.http.upload(location, {
        method: 'PUT',
        headers: { 'content-range': `bytes */${total}`, 'content-length': '0' },
      });
    } catch {
      return 'unreachable';
    }
    if (r.status === 200 || r.status === 201) {
      const id = str(r.json?.id);
      return id ? { done: id } : 'lost';
    }
    if (r.status === 308) {
      const m = /bytes=0-(\d+)/.exec(r.headers.get('range') ?? '');
      return { next: m ? Number(m[1]) + 1 : 0 };
    }
    return r.status >= 500 ? 'unreachable' : 'lost';
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx) => {
      const m = req.media[0];
      if (!m) throw new Error('no media');
      const source = await ctx.http.open(m.url, m.sizeBytes);
      try {
        const total = source.size;
        const session = await ctx.step(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
          method: 'POST',
          headers: this.bearer(accessToken, {
            'content-type': 'application/json; charset=UTF-8',
            'x-upload-content-type': m.mimeType,
            'x-upload-content-length': String(total),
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
        const published = (id: string): PublishOutcome => ({
          status: 'published',
          providerPostId: id,
          url: `https://www.youtube.com/watch?v=${id}`,
        });
        let offset = 0;
        while (offset < total) {
          const chunk = await source.take(Math.min(this.chunkBytes, total - offset));
          if (chunk.byteLength === 0) throw new MediaReadError();
          let buf = chunk;
          let start = offset;
          for (let attempt = 0; ; attempt += 1) {
            ctx.sent = true;
            let r;
            try {
              r = await ctx.http.upload(location, {
                method: 'PUT',
                headers: {
                  'content-type': m.mimeType,
                  'content-length': String(buf.byteLength),
                  'content-range': `bytes ${start}-${start + buf.byteLength - 1}/${total}`,
                },
                body: asBody(buf),
              });
            } catch (e) {
              if (!(e instanceof NetworkError)) throw e;
            }
            if (r && r.status === 308) break;
            if (r && r.ok) {
              const id = str(r.json?.id);
              return id ? published(id) : { status: 'uncertain' };
            }
            if (r) {
              const kind = classify(r, this.hint);
              if (kind === 'revoked' || kind === 'rate_limited' || kind === 'invalid') ctx.fail(r);
            }
            // The chunk may or may not have landed: ask the session before giving up.
            if (attempt >= 4) return { status: 'uncertain' };
            const st = await this.sessionStatus(location, total);
            if (st === 'lost') return { status: 'uncertain' };
            if (st === 'unreachable') {
              await this.sleep(1000 * 2 ** attempt);
              continue;
            }
            if ('done' in st) return published(st.done);
            if (st.next >= start + buf.byteLength) break; // it landed
            if (st.next < start) return { status: 'uncertain' };
            buf = buf.subarray(st.next - start);
            start = st.next;
          }
          offset += chunk.byteLength;
        }
        return { status: 'uncertain' }; // all bytes accepted but no video id came back
      } finally {
        await source.close();
      }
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

  /** Public statistics of another channel by handle. A channel that hides its subscriber count reports no followers. */
  async fetchCompetitor(accessToken: string, handle: string): Promise<CompetitorSnapshot> {
    const name = handle.replace(/[^A-Za-z0-9._-]/g, '');
    const r = await this.api(
      `${API}/channels?${new URLSearchParams({ part: 'snippet,statistics', forHandle: `@${name}` })}`,
      { headers: this.bearer(accessToken) },
    );
    const c = r.json?.items?.[0];
    const id = str(c?.id);
    if (!id) throw new ProviderError('invalid', 'The channel was not found');
    const stats = c.statistics ?? {};
    const num = (v: unknown): number | null => {
      const n = Number(v);
      return v !== undefined && Number.isFinite(n) ? n : null;
    };
    return {
      providerProfileId: id,
      displayName: str(c.snippet?.title) ?? name,
      followers: stats.hiddenSubscriberCount ? null : num(stats.subscriberCount),
      mediaCount: num(stats.videoCount),
      avgLikes: null,
      avgComments: null,
      sampledPosts: 0,
    };
  }
}
