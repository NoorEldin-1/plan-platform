import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { RequirePermission, SkipPermissionCheck } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  listDeliveriesQuery,
  listNotificationsQuery,
  setPreferenceBody,
  type DeliveryPage,
  type ListDeliveriesQuery,
  type ListNotificationsQuery,
  type NotificationItem,
  type NotificationPage,
  type PreferenceItem,
  type SetPreferenceBody,
} from './notifications.schemas.js';
import { NotificationsService } from './notifications.service.js';

/**
 * The signed-in user's notification center. Every route except `deliveries` is self-service: it only ever sees
 * the caller's own rows (Postgres RLS keys on organization AND user), so no permission is needed.
 */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @SkipPermissionCheck()
  list(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(listNotificationsQuery)) query: ListNotificationsQuery,
  ): Promise<NotificationPage> {
    return this.notifications.list(actor, query);
  }

  @Get('unread-count')
  @SkipPermissionCheck()
  unreadCount(@CurrentActor() actor: Actor): Promise<{ unreadCount: number }> {
    return this.notifications.unreadCount(actor);
  }

  @Post('read-all')
  @HttpCode(200)
  @SkipPermissionCheck()
  readAll(@CurrentActor() actor: Actor): Promise<{ updated: number; unreadCount: number }> {
    return this.notifications.markAllRead(actor);
  }

  @Get('preferences')
  @SkipPermissionCheck()
  preferences(@CurrentActor() actor: Actor): Promise<PreferenceItem[]> {
    return this.notifications.preferences(actor);
  }

  @Put('preferences')
  @SkipPermissionCheck()
  setPreference(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(setPreferenceBody)) body: SetPreferenceBody,
  ): Promise<PreferenceItem[]> {
    return this.notifications.setPreference(actor, body);
  }

  /** Delivery records (failures by default) for organization administrators. */
  @Get('deliveries')
  @RequirePermission('org.manage')
  deliveries(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(listDeliveriesQuery)) query: ListDeliveriesQuery,
  ): Promise<DeliveryPage> {
    return this.notifications.deliveries(actor, query);
  }

  @Post(':id/read')
  @HttpCode(200)
  @SkipPermissionCheck()
  read(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<NotificationItem & { unreadCount: number }> {
    return this.notifications.setRead(actor, id, true);
  }

  @Post(':id/unread')
  @HttpCode(200)
  @SkipPermissionCheck()
  unread(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<NotificationItem & { unreadCount: number }> {
    return this.notifications.setRead(actor, id, false);
  }
}
