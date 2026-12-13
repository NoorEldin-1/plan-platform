import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  CHAIN_HEADER,
  DELIVERY_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signPayload,
} from '../hmac.js';
import { DestinationBlockedError, resolveSafeAddress, type Lookup } from './ssrf.js';

export interface OutboundConfig {
  /** Only for local test doubles (127.0.0.1 receivers). Refused in production by {@link loadOutboundConfig}. */
  allowPrivate: boolean;
  /** Plain http is accepted only together with `allowPrivate` (test doubles); production requires https. */
  allowHttp: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
  maxRequestBytes: number;
}

export const OUTBOUND_CONFIG = Symbol('AUTOMATION_OUTBOUND_CONFIG');

/**
 * `AUTOMATION_OUTBOUND_ALLOW_PRIVATE=1` lets the HTTP action reach loopback / private receivers (local test doubles
 * only). It is a development surface: in production it refuses to start unless explicitly acknowledged with
 * `AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION=I_UNDERSTAND`.
 */
export function loadOutboundConfig(
  env: Record<string, string | undefined> = process.env,
): OutboundConfig {
  const allowPrivate = env.AUTOMATION_OUTBOUND_ALLOW_PRIVATE === '1';
  if (
    allowPrivate &&
    env.NODE_ENV === 'production' &&
    env.AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION !== 'I_UNDERSTAND'
  ) {
    throw new Error('AUTOMATION_OUTBOUND_ALLOW_PRIVATE must not be set in production');
  }
  return {
    allowPrivate,
    allowHttp: allowPrivate,
    timeoutMs: 10_000,
    maxResponseBytes: 64 * 1024,
    maxRequestBytes: 64 * 1024,
  };
}

export class OutboundError extends Error {
  override readonly name = 'OutboundError';
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface OutboundRequest {
  url: string;
  secret: string;
  body: string;
  deliveryId: string;
  /** Loop-prevention marker of the sending run (X-Plan-Chain). */
  chain?: string;
  now: Date;
  signal?: AbortSignal;
}

const defaultLookup: Lookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family,
  }));

/**
 * Sends one signed POST. Redirects are never followed (a 3xx is a failure), the connection goes to the vetted address
 * only, the whole exchange is bounded in time and the response body in size (it is read and discarded).
 */
export async function sendOutbound(
  config: OutboundConfig,
  req: OutboundRequest,
  lookup: Lookup = defaultLookup,
): Promise<{ status: number }> {
  const url = new URL(req.url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && config.allowHttp))
    throw new OutboundError('DESTINATION_BLOCKED', 'The destination must use https', false);
  if (url.username || url.password)
    throw new OutboundError('DESTINATION_BLOCKED', 'Credentials in the URL are not allowed', false);
  const body = Buffer.from(req.body, 'utf8');
  if (body.length > config.maxRequestBytes)
    throw new OutboundError('PAYLOAD_TOO_LARGE', 'The request body is too large', false);

  let vetted: { address: string; family: 4 | 6 };
  try {
    vetted = await resolveSafeAddress(url.hostname, lookup, config.allowPrivate);
  } catch (e) {
    if (e instanceof DestinationBlockedError)
      throw new OutboundError(
        'DESTINATION_BLOCKED',
        'The destination is not reachable from automations',
        false,
      );
    throw e;
  }
  const pinned: LookupFunction = (_host, options, cb) => {
    if ((options as { all?: boolean }).all) {
      (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
        { address: vetted.address, family: vetted.family },
      ]);
    } else cb(null, vetted.address, vetted.family);
  };
  const ts = Math.floor(req.now.getTime() / 1000);
  const client = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const r = client.request(
      url,
      {
        method: 'POST',
        lookup: pinned,
        timeout: config.timeoutMs,
        headers: {
          'content-type': 'application/json',
          'content-length': String(body.length),
          'user-agent': 'PLAN-Automation/1',
          [TIMESTAMP_HEADER]: String(ts),
          [SIGNATURE_HEADER]: signPayload(req.secret, ts, req.deliveryId, body),
          [DELIVERY_HEADER]: req.deliveryId,
          ...(req.chain ? { [CHAIN_HEADER]: req.chain } : {}),
        },
        ...(req.signal ? { signal: req.signal } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > config.maxResponseBytes) {
            res.destroy();
            r.destroy();
            reject(
              new OutboundError(
                'RESPONSE_TOO_LARGE',
                'The destination answered with too much data',
                false,
              ),
            );
          }
        });
        res.on('end', () => {
          if (status >= 300 && status < 400)
            reject(
              new OutboundError(
                'REDIRECT_REFUSED',
                'The destination redirected; redirects are not followed',
                false,
              ),
            );
          else if (status === 429 || status >= 500)
            reject(
              new OutboundError(
                'DESTINATION_UNAVAILABLE',
                `The destination answered ${status}`,
                true,
              ),
            );
          else if (status >= 400)
            reject(
              new OutboundError(
                'DESTINATION_REJECTED',
                `The destination answered ${status}`,
                false,
              ),
            );
          else resolve({ status });
        });
        res.on('error', () =>
          reject(
            new OutboundError('DESTINATION_UNAVAILABLE', 'The destination connection failed', true),
          ),
        );
      },
    );
    r.on('timeout', () => {
      r.destroy();
      reject(
        new OutboundError('DESTINATION_TIMEOUT', 'The destination did not answer in time', true),
      );
    });
    r.on('error', () =>
      reject(
        new OutboundError('DESTINATION_UNAVAILABLE', 'The destination could not be reached', true),
      ),
    );
    r.end(body);
  });
}
