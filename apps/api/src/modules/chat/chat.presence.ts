import { Injectable } from '@nestjs/common';
import { PresenceService } from '../../realtime/presence.service.js';
import type { Actor } from '../organizations/actor.js';
import { assertStaff } from './chat.access.js';

/** Who of the staff is connected now, for the staff. Kept in memory only, never written to the database. */
@Injectable()
export class ChatPresence {
  constructor(private readonly presence: PresenceService) {}

  async online(actor: Actor): Promise<{ userIds: string[] }> {
    assertStaff(actor);
    return { userIds: await this.presence.online(actor.organizationId) };
  }
}
