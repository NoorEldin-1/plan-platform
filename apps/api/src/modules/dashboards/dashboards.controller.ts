import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { malformedId } from '../organizations/errors.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import type { DrilldownDto, ExecutiveDashboardDto } from './dashboards.dto.js';
import {
  DRILLDOWN_METRICS,
  drilldownQuery,
  executiveQuery,
  type DrilldownMetric,
  type DrilldownQuery,
  type ExecutiveQuery,
} from './dashboards.schemas.js';
import { DashboardsService } from './dashboards.service.js';

/**
 * Executive dashboard (task 2.13). Needs `report.read` somewhere (the guard); the service then narrows every
 * figure to the projects the caller may report on, so a scoped grant only ever sees its own records.
 */
@Controller('dashboards/executive')
export class DashboardsController {
  constructor(private readonly dashboards: DashboardsService) {}

  @Get()
  @RequireAnyScope('report.read')
  executive(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(executiveQuery)) query: ExecutiveQuery,
  ): Promise<ExecutiveDashboardDto> {
    return this.dashboards.executive(actor, query);
  }

  @Get('drilldown/:metric')
  @RequireAnyScope('report.read')
  drilldown(
    @CurrentActor() actor: Actor,
    @Param('metric') metric: string,
    @Query(new ZodPipe(drilldownQuery)) query: DrilldownQuery,
  ): Promise<DrilldownDto> {
    if (!(DRILLDOWN_METRICS as readonly string[]).includes(metric)) throw malformedId();
    return this.dashboards.drilldown(actor, metric as DrilldownMetric, query);
  }
}
