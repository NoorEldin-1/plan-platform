import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from '../errors.js';
import {
  createNotificationHandler,
  describeDeliveryError,
  isPermanentMailError,
} from './notification.js';

describe('describeDeliveryError', () => {
  it('is one bounded line without control characters', () => {
    expect(describeDeliveryError(new Error('550 no\r\nsuch  user'))).toBe('550 no such user');
    expect(describeDeliveryError('x'.repeat(900))).toHaveLength(500);
    expect(describeDeliveryError(new Error(''))).toBe('delivery failed');
  });
});

describe('isPermanentMailError', () => {
  it('treats SMTP 5xx as permanent and everything else as retryable', () => {
    expect(isPermanentMailError(Object.assign(new Error('x'), { responseCode: 550 }))).toBe(true);
    expect(isPermanentMailError(Object.assign(new Error('x'), { responseCode: 421 }))).toBe(false);
    expect(isPermanentMailError(new Error('ETIMEDOUT'))).toBe(false);
    expect(isPermanentMailError(null)).toBe(false);
  });
});

describe('createNotificationHandler', () => {
  const handler = createNotificationHandler({
    db: {} as never,
    transport: { send: () => Promise.reject(new Error('unused')) },
    appUrl: 'http://localhost:3000',
    unsubscribeKey: Buffer.alloc(32),
  });

  it('handles notification.requested only', () => {
    expect(handler.eventTypes).toEqual(['notification.requested']);
  });

  it('turns a malformed payload into a permanent (dead-letter) error before touching the database', async () => {
    const event = {
      id: 'e',
      organizationId: 'o',
      eventType: 'notification.requested',
      payload: { version: 9 },
    };
    await expect(handler.handle(event as never)).rejects.toBeInstanceOf(PermanentDeliveryError);
  });
});
