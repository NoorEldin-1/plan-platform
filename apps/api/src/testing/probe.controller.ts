import { Controller, Get, Module } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import type { AuthContext } from '../auth/auth.types.js';
import { CurrentAuth } from '../auth/decorators.js';

/** Test-only routes that exercise the guard chain; registered by test apps only, never by AppModule. */
@Controller('probe')
export class ProbeController {
  @Get('read')
  @RequirePermission('project.read')
  read(@CurrentAuth() auth: AuthContext) {
    return { ok: true, organizationId: auth.organization?.organizationId, userId: auth.user.id };
  }

  @Get('admin')
  @RequirePermission('role.manage')
  admin() {
    return { ok: true };
  }

  /** No permission decorator: deny-by-default must apply. */
  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController] })
export class ProbeModule {}
