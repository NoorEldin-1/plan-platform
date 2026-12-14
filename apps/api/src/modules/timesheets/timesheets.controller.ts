import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  exportQuery,
  listMineQuery,
  periodDateParam,
  settingsBody,
  reopenBody,
  reviewQuery,
  submitBody,
  withdrawBody,
  type ExportQuery,
  type ListMineQuery,
  type ReopenBody,
  type ReviewQuery,
  type SettingsBody,
  type SubmitBody,
  type WithdrawBody,
} from './timesheets.schemas.js';
import { TimesheetsService } from './timesheets.service.js';

interface HeaderSetter {
  setHeader(name: string, value: string): void;
}

/** Timesheets (task 3.9). The member's own week, the review list, corrections and the export. */
@Controller('timesheets')
export class TimesheetsController {
  constructor(private readonly sheets: TimesheetsService) {}

  @Get('settings')
  @RequireAnyScope(
    'timesheet.log',
    'timesheet.submit',
    'timesheet.read',
    'timesheet.approve',
    'admin.settings',
  )
  settings(@CurrentActor() actor: Actor) {
    return this.sheets.getSettings(actor);
  }

  @Put('settings')
  @RequireAnyScope('admin.settings')
  setSettings(@CurrentActor() actor: Actor, @Body(new ZodPipe(settingsBody)) body: SettingsBody) {
    return this.sheets.setSettings(actor, body.period);
  }

  @Get('mine')
  @RequireAnyScope('timesheet.log', 'timesheet.submit')
  mine(@CurrentActor() actor: Actor, @Query(new ZodPipe(listMineQuery)) q: ListMineQuery) {
    return this.sheets.listMine(actor, q);
  }

  @Get('period/:date')
  @RequireAnyScope('timesheet.log', 'timesheet.submit')
  period(@CurrentActor() actor: Actor, @Param('date', new ZodPipe(periodDateParam)) date: string) {
    return this.sheets.period(actor, date);
  }

  @Post('period/:date/submit')
  @HttpCode(200)
  @RequireAnyScope('timesheet.submit')
  submit(
    @CurrentActor() actor: Actor,
    @Param('date', new ZodPipe(periodDateParam)) date: string,
    @Body(new ZodPipe(submitBody)) body: SubmitBody,
  ) {
    return this.sheets.submit(actor, date, body);
  }

  @Get('export')
  @RateLimit('export')
  @RequireAnyScope('timesheet.export')
  async export(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(exportQuery)) q: ExportQuery,
    @Res({ passthrough: true }) res: HeaderSetter,
  ): Promise<StreamableFile> {
    const { csv } = await this.sheets.exportCsv(actor, q);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="timesheets-${q.from}-${q.to}.csv"`);
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8' });
  }

  @Get()
  @RequireAnyScope('timesheet.read', 'timesheet.approve')
  review(@CurrentActor() actor: Actor, @Query(new ZodPipe(reviewQuery)) q: ReviewQuery) {
    return this.sheets.review(actor, q);
  }

  @Get(':id')
  @RequireAnyScope('timesheet.log', 'timesheet.submit', 'timesheet.read', 'timesheet.approve')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.sheets.get(actor, id);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequireAnyScope('timesheet.submit')
  withdraw(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(withdrawBody)) body: WithdrawBody,
  ) {
    return this.sheets.withdraw(actor, id, body);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequireAnyScope('timesheet.approve')
  reopen(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(reopenBody)) body: ReopenBody,
  ) {
    return this.sheets.reopen(actor, id, body);
  }
}
