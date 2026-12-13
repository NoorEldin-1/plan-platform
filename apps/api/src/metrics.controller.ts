import {
  Controller,
  Get,
  Header,
  Headers,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { authorizeMetrics, getMetrics } from '@plan/observability';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { Public } from './auth/decorators.js';

/**
 * Prometheus scrape endpoint. Skips the user-session guard because Prometheus is not a user, and is protected by
 * its own bearer token instead (`METRICS_TOKEN`). No token configured: the endpoint does not exist (404).
 */
@Controller()
@Public()
@SkipPermissionCheck()
export class MetricsController {
  @Get('metrics')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async metrics(@Headers('authorization') authorization: string | undefined): Promise<string> {
    const access = authorizeMetrics(authorization, process.env.METRICS_TOKEN);
    if (access === 'disabled') throw new NotFoundException();
    if (access === 'denied') throw new UnauthorizedException();
    return getMetrics().registry.metrics();
  }
}
