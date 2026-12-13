/**
 * Webhook bodies must be verified BEFORE they are parsed: this middleware, mounted ahead of the JSON parser for
 * `/api/v1/webhooks/*`, reads the raw bytes (bounded) into `req.body` as a Buffer and marks the body as consumed, so
 * no parser touches it. The handler verifies the signature over these exact bytes and only then parses them.
 */
export const WEBHOOK_PATH_PREFIX = '/api/v1/webhooks/';
export const MAX_WEBHOOK_BYTES = 256 * 1024;

interface RawRequest {
  url?: string;
  originalUrl?: string;
  method?: string;
  body?: unknown;
  _body?: boolean;
  on(event: 'data', cb: (chunk: Buffer) => void): void;
  on(event: 'end' | 'error', cb: (e?: Error) => void): void;
  destroy?(): void;
}

interface RawResponse {
  status(code: number): RawResponse;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

export function webhookRawBody(
  req: RawRequest,
  res: RawResponse,
  next: (e?: unknown) => void,
): void {
  const url = req.originalUrl ?? req.url ?? '';
  if (req.method !== 'POST' || !url.startsWith(WEBHOOK_PATH_PREFIX)) return next();
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size > MAX_WEBHOOK_BYTES) {
      done = true;
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'The webhook payload is too large' },
      });
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    req.body = Buffer.concat(chunks);
    req._body = true;
    next();
  });
  req.on('error', (e) => {
    if (done) return;
    done = true;
    next(e);
  });
}
