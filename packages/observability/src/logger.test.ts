import { describe, expect, it } from 'vitest';
import { runWithCorrelation, currentCorrelationId } from './correlation.js';
import { createLogger } from './logger.js';

function collect() {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk));
    },
  };
  return { lines, logger: createLogger({ service: 'test-svc', destination }) };
}

describe('logger', () => {
  it('writes service, level label, message and ISO time', () => {
    const { lines, logger } = collect();
    logger.info({ orgId: 'o1' }, 'hello');
    expect(lines[0]).toMatchObject({
      level: 'info',
      message: 'hello',
      service: 'test-svc',
      orgId: 'o1',
    });
    expect(new Date(lines[0]!.time as string).toISOString()).toBe(lines[0]!.time);
  });

  it('adds the bound correlation id, also across awaits', async () => {
    const { lines, logger } = collect();
    await runWithCorrelation('corr-1', async () => {
      await Promise.resolve();
      logger.info('inside');
    });
    logger.info('outside');
    expect(lines[0]!.correlationId).toBe('corr-1');
    expect(lines[1]!.correlationId).toBeUndefined();
  });

  it('redacts tokens, secrets, authorization and cookies', () => {
    const { lines, logger } = collect();
    logger.info(
      {
        req: { headers: { authorization: 'Bearer x', cookie: 'a=b' } },
        account: { accessToken: 'tok', clientSecret: 's' },
        password: 'pw',
      },
      'login',
    );
    const text = JSON.stringify(lines[0]);
    for (const leaked of ['Bearer x', 'a=b', 'tok"', '"s"', 'pw'])
      expect(text).not.toContain(leaked);
    expect(text).toContain('[REDACTED]');
  });
});

describe('correlation', () => {
  it('ignores empty ids', () => {
    expect(runWithCorrelation(null, () => currentCorrelationId())).toBeUndefined();
    expect(runWithCorrelation('c', () => currentCorrelationId())).toBe('c');
  });
});

describe('message redaction', () => {
  it('redacts credentials in the log message itself', () => {
    const { lines, logger } = collect();
    logger.error('upstream said Bearer abc123 for ?access_token=zzz');
    expect(JSON.stringify(lines[0])).not.toMatch(/abc123|zzz/);
  });
});
