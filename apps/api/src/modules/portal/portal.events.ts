import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import { afterCommit } from '../../database/after-commit.js';
import { RealtimeService } from '../../realtime/index.js';
import { PORTAL_REALTIME_EVENT, PORTAL_REALTIME_TYPE } from './portal.constants.js';

export type PortalChangeKind = 'access' | 'share' | 'approval';

/**
 * Live updates for the client portal. The payload names the project and what kind of thing changed and NOTHING
 * else: the portal re-reads through the authorized API. Pushed only once the transaction committed.
 */
@Injectable()
export class PortalEvents {
  constructor(private readonly realtime: RealtimeService) {}

  changed(tx: Tx, organizationId: string, projectId: string, kind: PortalChangeKind): void {
    afterCommit(tx, () =>
      this.realtime.publish(
        realtimeRooms.resource(organizationId, PORTAL_REALTIME_TYPE, projectId),
        PORTAL_REALTIME_EVENT,
        { projectId, kind },
      ),
    );
  }

  /** A client lost access: drop its sockets from the project room NOW, then tell it (user room) to reload. */
  revoked(tx: Tx, organizationId: string, projectId: string, userId: string): void {
    afterCommit(tx, async () => {
      this.realtime.evictFromResource(organizationId, userId, PORTAL_REALTIME_TYPE, projectId);
      await this.realtime.publish(
        realtimeRooms.user(organizationId, userId),
        'portal.access_revoked',
        {
          projectId,
        },
      );
    });
  }
}
