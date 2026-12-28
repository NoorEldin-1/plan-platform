import type { OneOsPayload } from '@plan/validation';
import { oneOsAccount, oneOsChanges, oneOsPost, type OneOsPost } from '@plan/validation';
import type { z } from 'zod';

/**
 * Why One OS did not do it:
 *   key          the key is wrong, withdrawn or may not do this
 *   rejected     this post is not accepted; the message says why
 *   gone         One OS does not have the post
 *   busy         too many requests, try later
 *   unavailable  no answer, a broken one, or one we do not understand
 */
export type OneOsFailure = 'key' | 'rejected' | 'gone' | 'busy' | 'unavailable';
export class OneOsError extends Error {
  override readonly name = 'OneOsError';
  constructor(
    readonly kind: OneOsFailure,
    message = '',
  ) {
    super(message);
  }
}

const MAX_BYTES = 2_000_000;

/** Reads a body up to a limit: a broken or hostile server must not fill the memory. */
async function readText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new OneOsError('unavailable', 'The answer is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The five calls Plane makes. Redirects are refused, so the key never travels to another address. */
export class OneOsClient {
  constructor(private readonly options: { baseUrl: string; apiKey: string; timeoutMs: number }) {}

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.options.baseUrl}/v1${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.timeoutMs),
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          accept: 'application/json',
          'user-agent': 'Plane/1',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      status = res.status;
      text = await readText(res);
    } catch (e) {
      if (e instanceof OneOsError) throw e;
      throw new OneOsError('unavailable', 'No answer');
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (status >= 200 && status < 300) return json;
    if (status === 401 || status === 403) throw new OneOsError('key');
    if (status === 404 || status === 410) throw new OneOsError('gone');
    if (status === 429) throw new OneOsError('busy');
    if (status >= 400 && status < 500) throw new OneOsError('rejected', messageOf(json));
    throw new OneOsError('unavailable', `Answered ${status}`);
  }

  private read<S extends z.ZodType>(schema: S, json: unknown): z.output<S> {
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new OneOsError('unavailable', 'The answer was not understood');
    return parsed.data;
  }

  async account() {
    return this.read(oneOsAccount, await this.call('GET', '/me'));
  }
  /** Safe to repeat: One OS answers with the post it already has for the same `external_id`. */
  async create(post: OneOsPayload): Promise<OneOsPost> {
    return this.read(oneOsPost, await this.call('POST', '/posts', post));
  }
  async update(id: string, post: OneOsPayload): Promise<OneOsPost> {
    return this.read(oneOsPost, await this.call('PATCH', `/posts/${encodeURIComponent(id)}`, post));
  }
  async remove(id: string): Promise<void> {
    await this.call('DELETE', `/posts/${encodeURIComponent(id)}`);
  }
  async changes(since: Date, cursor?: string) {
    const q = new URLSearchParams({ updated_since: since.toISOString(), limit: '100' });
    if (cursor) q.set('cursor', cursor);
    return this.read(oneOsChanges, await this.call('GET', `/posts?${q.toString()}`));
  }
}

/** The reason in `{error: {message}}`, `{message}` or `{error: "…"}`: short, plain, never more than a sentence or two. */
function messageOf(json: unknown): string {
  const o = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
  const inner = (typeof o.error === 'object' && o.error !== null ? o.error : o) as Record<
    string,
    unknown
  >;
  const text = inner.message ?? o.error;
  return typeof text === 'string'
    ? text
        .replace(/[\p{Cc}\p{Surrogate}]+/gu, ' ')
        .trim()
        .slice(0, 300)
    : '';
}
