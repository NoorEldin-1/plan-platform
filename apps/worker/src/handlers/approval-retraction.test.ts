import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from '../errors.js';
import { createApprovalRetractionHandler } from './approval-retraction.js';

describe('createApprovalRetractionHandler', () => {
  const handler = createApprovalRetractionHandler({ db: {} as never });

  it('handles approval.approver.withdrawn only', () => {
    expect(handler.eventTypes).toEqual(['approval.approver.withdrawn']);
  });

  it.each([
    {},
    { requestId: 'nope', approverMembershipId: '00000000-0000-4000-8000-000000000001' },
    { requestId: '00000000-0000-4000-8000-000000000001' },
  ])('dead-letters a malformed payload before touching the database: %o', async (payload) => {
    const event = {
      id: 'e',
      organizationId: 'o',
      eventType: 'approval.approver.withdrawn',
      payload,
    };
    await expect(handler.handle(event as never)).rejects.toBeInstanceOf(PermanentDeliveryError);
  });
});
