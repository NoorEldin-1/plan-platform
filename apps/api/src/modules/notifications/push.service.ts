import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { loadPushPublicKey } from '@plan/notifications';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import type {
  PushDevices,
  PushSetup,
  RemovePushSubscriptionBody,
  SavePushSubscriptionBody,
} from './notifications.schemas.js';

const MAX_DEVICES = 20;

/** The browsers of the signed-in user that show notifications while Plane is closed. */
@Injectable()
export class PushService {
  private readonly publicKey = loadPushPublicKey();

  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private count(tx: Tx, actor: Actor): Promise<number> {
    return tx.pushSubscription.count({
      where: { organizationId: actor.organizationId, userId: actor.userId },
    });
  }

  async setup(actor: Actor): Promise<PushSetup> {
    return {
      publicKey: this.publicKey,
      devices: await this.run(actor, (tx) => this.count(tx, actor)),
    };
  }

  /** The browser belongs to whoever turned it on last. A person keeps their newest devices. */
  async save(actor: Actor, body: SavePushSubscriptionBody): Promise<PushDevices> {
    const mine = { organizationId: actor.organizationId, userId: actor.userId };
    return this.run(actor, async (tx) => {
      await tx.pushSubscription.deleteMany({
        where: { organizationId: actor.organizationId, endpoint: body.endpoint },
      });
      await tx.pushSubscription.createMany({
        data: [{ ...mine, endpoint: body.endpoint, p256dh: body.p256dh, auth: body.auth }],
        skipDuplicates: true,
      });
      const old = await tx.pushSubscription.findMany({
        where: mine,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: MAX_DEVICES,
        select: { id: true },
      });
      if (old.length)
        await tx.pushSubscription.deleteMany({
          where: { ...mine, id: { in: old.map((s) => s.id) } },
        });
      return { devices: await this.count(tx, actor) };
    });
  }

  /** Without an endpoint: every device of the caller. */
  async remove(actor: Actor, body: RemovePushSubscriptionBody): Promise<PushDevices> {
    return this.run(actor, async (tx) => {
      await tx.pushSubscription.deleteMany({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...(body.endpoint ? { endpoint: body.endpoint } : {}),
        },
      });
      return { devices: await this.count(tx, actor) };
    });
  }
}
