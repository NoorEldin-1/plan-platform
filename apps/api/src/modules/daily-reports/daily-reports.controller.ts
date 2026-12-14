import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import {
  dayQuery,
  saveReportBody,
  type DayQuery,
  type MyDailyReportDto,
  type SaveReportBody,
  type TeamReportsDto,
} from './daily-reports.schemas.js';
import { DailyReportsService } from './daily-reports.service.js';

/** Employee daily reports (`mine`) and the manager's view of the people in their scope (`team`). */
@Controller('daily-reports')
export class DailyReportsController {
  constructor(private readonly reports: DailyReportsService) {}

  @Get('mine')
  @RequireAnyScope('daily_report.submit')
  mine(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(dayQuery)) query: DayQuery,
  ): Promise<MyDailyReportDto> {
    return this.reports.mine(actor, query);
  }

  @Put('mine')
  @RequireAnyScope('daily_report.submit')
  save(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(saveReportBody)) body: SaveReportBody,
  ): Promise<MyDailyReportDto> {
    return this.reports.save(actor, body);
  }

  @Get('team')
  @RequireAnyScope('daily_report.read')
  team(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(dayQuery)) query: DayQuery,
  ): Promise<TeamReportsDto> {
    return this.reports.team(actor, query);
  }
}
