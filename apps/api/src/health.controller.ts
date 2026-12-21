import { Controller, Get, Inject, Res } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { Public } from './auth/decorators.js';
import { READINESS_PROBES } from './readiness/readiness.module.js';
import { runReadiness, type ReadinessProbe, type ReadinessReport } from './readiness/readiness.js';

export type { ReadinessCheck, ReadinessReport } from './readiness/readiness.js';

interface StatusSetter {
  status(code: number): unknown;
}

/** Liveness/readiness probes: public by design, no tenant data. */
@Controller()
@Public()
@SkipPermissionCheck()
export class HealthController {
  constructor(@Inject(READINESS_PROBES) private readonly probes: readonly ReadinessProbe[]) {}

  /** Liveness: the process is up. Touches no dependency. */
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** The release this API runs (the image's PLAN_VERSION, e.g. "v1.2.18"); served at /api/v1/version. */
  @Get('version')
  version(): { version: string } {
    return { version: process.env.PLAN_VERSION ?? 'dev' };
  }

  /**
   * Readiness: the dependencies this API needs answer right now (PostgreSQL always; Valkey when VALKEY_URL is
   * configured). 200 when all do, 503 with the failing checks otherwise, so a load balancer stops routing here.
   */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: StatusSetter): Promise<ReadinessReport> {
    const report = await runReadiness(this.probes);
    if (report.status !== 'ready') res.status(503);
    return report;
  }
}
