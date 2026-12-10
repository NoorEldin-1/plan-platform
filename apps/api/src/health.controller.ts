import { Controller, Get } from '@nestjs/common';

export interface ReadinessCheck {
  name: string;
  status: 'ok' | 'fail';
}

export interface ReadinessResponse {
  status: 'ready';
  checks: ReadinessCheck[];
}

@Controller()
export class HealthController {
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  // Stub checks; real dependency checks (db, valkey) arrive with later tasks.
  @Get('ready')
  ready(): ReadinessResponse {
    return {
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'cache', status: 'ok' },
      ],
    };
  }
}
