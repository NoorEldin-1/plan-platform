/**
 * Test double for the network. Responses are hand-built from each provider's public API documentation (no live
 * recording is possible without credentials), so passing them proves the adapter's mapping, not the provider.
 */
export interface Reply {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  bytes?: Uint8Array;
  /** Simulates a dropped connection / timeout. */
  network?: true;
}

export interface Route {
  name: string;
  /** Matched against `METHOD url`. */
  match: RegExp;
  reply: Reply;
}

export interface Call {
  route: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export class FakeNet {
  readonly calls: Call[] = [];
  private readonly overrides = new Map<string, Reply>();
  constructor(private readonly routes: Route[]) {}

  override(name: string, reply: Reply): this {
    this.overrides.set(name, reply);
    return this;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const route = this.routes.find((r) => r.match.test(`${method} ${url}`));
    if (!route) throw new Error(`Unexpected request: ${method} ${url}`);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    this.calls.push({ route: route.name, method, url, headers, body: init?.body });
    const reply = this.overrides.get(route.name) ?? route.reply;
    if (reply.network) throw new TypeError('fetch failed');
    const h = new Headers(reply.headers);
    if (reply.json !== undefined) h.set('content-type', 'application/json');
    if (reply.bytes) h.set('content-length', String(reply.bytes.byteLength));
    const body = reply.bytes ?? (reply.json !== undefined ? JSON.stringify(reply.json) : null);
    return new Response(body as ConstructorParameters<typeof Response>[0], {
      status: reply.status ?? 200,
      headers: h,
    });
  };

  called(name: string): Call[] {
    return this.calls.filter((c) => c.route === name);
  }
}
