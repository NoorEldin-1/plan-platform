import type { PrismaClient } from '@plan/database';
import {
  INVITATION_EVENT_TYPES,
  InvalidInvitationEventError,
  sendInvitationEmail,
  type EmailTransport,
  type InvitationDeliveryConfig,
} from '@plan/notifications';
import { createDbDeliveryLedger } from '../delivery-ledger.js';
import { PermanentDeliveryError, TransientDeliveryError } from '../errors.js';
import type { EventHandler } from './registry.js';

export interface InvitationEmailHandlerDeps {
  db: PrismaClient;
  transport: EmailTransport;
  config: InvitationDeliveryConfig;
}

/**
 * `invitation.created` / `invitation.resent` -> invitation e-mail. Idempotent on the outbox event id through a
 * durable ledger; a malformed payload is permanent (dead-letter), a relay failure is retried with backoff.
 */
export function createInvitationEmailHandler({
  db,
  transport,
  config,
}: InvitationEmailHandlerDeps): EventHandler {
  return {
    name: 'invitation-email',
    eventTypes: [INVITATION_EVENT_TYPES.created, INVITATION_EVENT_TYPES.resent],
    async handle(event) {
      try {
        const result = await sendInvitationEmail(
          {
            id: event.id,
            organizationId: event.organizationId,
            eventType: event.eventType,
            payload: event.payload,
          },
          { transport, config, ledger: createDbDeliveryLedger(db, event.organizationId) },
        );
        if (result.status === 'in_progress') {
          throw new TransientDeliveryError(
            'The invitation e-mail is being delivered by another worker',
          );
        }
      } catch (error) {
        if (error instanceof InvalidInvitationEventError)
          throw new PermanentDeliveryError(error.message);
        throw error;
      }
    },
  };
}
