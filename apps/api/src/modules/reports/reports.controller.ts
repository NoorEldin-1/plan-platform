import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createExportBody,
  createScheduleBody,
  runReportQuery,
  updateScheduleBody,
  type CreateExportBody,
  type CreateScheduleBody,
  type RunReportQuery,
  type UpdateScheduleBody,
} from './reports.schemas.js';
import { ReportsService } from './reports.service.js';

/**
 * Reports (task 3.12). Viewing needs `report.read`; exports and schedules need `report.export`. The service narrows
 * every figure to the projects the caller may report on, so a scoped grant only ever sees its own records.
 */
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('types')
  @RequireAnyScope('report.read')
  types() {
    return { items: this.reports.types() };
  }

  @Get('run')
  @RequireAnyScope('report.read')
  run(@CurrentActor() actor: Actor, @Query(new ZodPipe(runReportQuery)) q: RunReportQuery) {
    return this.reports.run(actor, q);
  }

  @Post('exports')
  @RateLimit('export')
  @HttpCode(202)
  @RequireAnyScope('report.export')
  createExport(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createExportBody)) body: CreateExportBody,
  ) {
    return this.reports.createExport(actor, body);
  }

  @Get('exports')
  @RequireAnyScope('report.export')
  listExports(@CurrentActor() actor: Actor) {
    return this.reports.listExports(actor);
  }

  @Get('exports/:id')
  @RequireAnyScope('report.export')
  getExport(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.reports.getExport(actor, id);
  }

  @Get('exports/:id/download')
  @RateLimit('export')
  @RequireAnyScope('report.export')
  download(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.reports.download(actor, id);
  }

  @Post('schedules')
  @RequireAnyScope('report.export')
  createSchedule(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createScheduleBody)) body: CreateScheduleBody,
  ) {
    return this.reports.createSchedule(actor, body);
  }

  @Get('schedules')
  @RequireAnyScope('report.export')
  listSchedules(@CurrentActor() actor: Actor) {
    return this.reports.listSchedules(actor);
  }

  @Patch('schedules/:id')
  @RequireAnyScope('report.export')
  updateSchedule(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateScheduleBody)) body: UpdateScheduleBody,
  ) {
    return this.reports.updateSchedule(actor, id, body);
  }

  @Get('schedules/:id/runs')
  @RequireAnyScope('report.export')
  scheduleRuns(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.reports.scheduleRuns(actor, id);
  }
}
