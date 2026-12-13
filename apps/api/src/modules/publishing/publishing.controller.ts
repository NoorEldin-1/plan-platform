import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  analyticsQuery,
  cancelBody,
  createScheduleBody,
  jobActionBody,
  jobListQuery,
  rescheduleBody,
  resolveJobBody,
  scheduleListQuery,
  type CancelBody,
  type CreateScheduleBody,
  type JobActionBody,
  type AnalyticsQuery,
  type JobListQuery,
  type RescheduleBody,
  type ResolveJobBody,
  type ScheduleListQuery,
} from './publishing.schemas.js';
import { PublishingService } from './publishing.service.js';

/**
 * `/publishing`: schedules (one per scheduling decision) and their per-account jobs, the queue the Studio shows
 * (retries, failures, uncertain sends) and the recovery actions. The guard is the coarse gate; the service re-checks
 * the organization-level permission and the brand visibility (a hidden brand is a 404).
 */
@Controller('publishing')
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  @Post('posts/:postId/schedules')
  @RequireAnyScope('social.schedule')
  schedule(
    @CurrentActor() actor: Actor,
    @Param('postId', UuidPipe) postId: string,
    @Body(new ZodPipe(createScheduleBody)) body: CreateScheduleBody,
  ) {
    return this.publishing.schedule(actor, postId, body);
  }

  @Get('schedules')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  listSchedules(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(scheduleListQuery)) q: ScheduleListQuery,
  ) {
    return this.publishing.listSchedules(actor, q);
  }

  @Get('schedules/:id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  getSchedule(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.publishing.getSchedule(actor, id);
  }

  @Post('schedules/:id/cancel')
  @HttpCode(200)
  @RequireAnyScope('social.schedule')
  cancelSchedule(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(cancelBody)) body: CancelBody,
  ) {
    return this.publishing.cancelSchedule(actor, id, body);
  }

  @Post('schedules/:id/reschedule')
  @HttpCode(200)
  @RequireAnyScope('social.schedule')
  reschedule(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(rescheduleBody)) body: RescheduleBody,
  ) {
    return this.publishing.reschedule(actor, id, body);
  }

  /** Results grouped by content item, platform, brand, campaign or account (aggregated in SQL, paged by group). */
  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  analytics(@CurrentActor() actor: Actor, @Query(new ZodPipe(analyticsQuery)) q: AnalyticsQuery) {
    return this.publishing.analytics(actor, q);
  }

  @Get('jobs')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  listJobs(@CurrentActor() actor: Actor, @Query(new ZodPipe(jobListQuery)) q: JobListQuery) {
    return this.publishing.listJobs(actor, q);
  }

  /** One job with its full attempt history (claims, provider outcomes, retries, reconciliation, resolutions). */
  @Get('jobs/:id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  getJob(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.publishing.getJob(actor, id);
  }

  @Post('jobs/:id/cancel')
  @HttpCode(200)
  @RequireAnyScope('social.schedule')
  cancelJob(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(jobActionBody)) body: JobActionBody,
  ) {
    return this.publishing.cancelJob(actor, id, body);
  }

  @Post('jobs/:id/retry')
  @HttpCode(200)
  @RequireAnyScope('social.publish')
  retry(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(jobActionBody)) body: JobActionBody,
  ) {
    return this.publishing.retry(actor, id, body);
  }

  @Post('jobs/:id/lookup')
  @HttpCode(200)
  @RequireAnyScope('social.publish')
  lookup(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(jobActionBody)) body: JobActionBody,
  ) {
    return this.publishing.lookup(actor, id, body);
  }

  @Post('jobs/:id/resolve')
  @HttpCode(200)
  @RequireAnyScope('social.publish')
  resolve(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(resolveJobBody)) body: ResolveJobBody,
  ) {
    return this.publishing.resolve(actor, id, body);
  }
}
