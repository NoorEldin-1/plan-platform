import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { correlationMiddleware, resolveCorrelationId } from './correlation.js';
import { toErrorResponse } from './error.filter.js';

describe('toErrorResponse', () => {
  it('uses the code and message of structured HttpException bodies', () => {
    const { status, body } = toErrorResponse(
      new ForbiddenException({ code: 'NOT_A_MEMBER', message: 'nope' }),
      'cid',
    );
    expect(status).toBe(403);
    expect(body).toEqual({
      error: { code: 'NOT_A_MEMBER', message: 'nope', correlationId: 'cid' },
    });
  });

  it('falls back to default codes by status', () => {
    expect(toErrorResponse(new NotFoundException(), 'c').body.error.code).toBe('NOT_FOUND');
    expect(toErrorResponse(new UnauthorizedException(), 'c').body.error.code).toBe(
      'UNAUTHENTICATED',
    );
    expect(toErrorResponse(new BadRequestException('bad'), 'c').body.error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'bad',
    });
    expect(toErrorResponse(new HttpException('slow down', 429), 'c').body.error.code).toBe(
      'RATE_LIMITED',
    );
  });

  it('keeps details when provided', () => {
    const { body } = toErrorResponse(
      new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'invalid',
        details: [{ field: 'x' }],
      }),
      'c',
    );
    expect(body.error.details).toEqual([{ field: 'x' }]);
  });

  it('never leaks the message of unexpected errors', () => {
    const { status, body } = toErrorResponse(
      new Error('connection to db at 10.0.0.5 refused, password=hunter2'),
      'c',
    );
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
  });

  it('hides the message of 5xx HttpExceptions except 503', () => {
    expect(
      toErrorResponse(new HttpException('stack at /srv/app', 500), 'c').body.error.message,
    ).toBe('Internal server error');
    expect(toErrorResponse(new HttpException('try later', 503), 'c').body.error.message).toBe(
      'try later',
    );
  });
});

describe('correlation ids', () => {
  it('accepts safe client ids and generates fresh ones otherwise', () => {
    expect(resolveCorrelationId('req-1.a_b')).toBe('req-1.a_b');
    expect(resolveCorrelationId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveCorrelationId('x'.repeat(200))).not.toBe('x'.repeat(200));
    expect(resolveCorrelationId('bad value')).not.toBe('bad value');
    expect(resolveCorrelationId(['ok-1', 'ok-2'])).toBe('ok-1');
  });

  it('middleware sets the request property and the response header', () => {
    const headers: Record<string, string> = {};
    const req = { headers: { 'x-correlation-id': 'abc' } } as {
      headers: Record<string, string>;
      correlationId?: string;
    };
    let called = false;
    correlationMiddleware(req, { setHeader: (n, v) => (headers[n] = v) }, () => (called = true));
    expect(req.correlationId).toBe('abc');
    expect(headers['x-correlation-id']).toBe('abc');
    expect(called).toBe(true);
  });
});
