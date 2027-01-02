import { Body, Controller, Get, Patch } from '@nestjs/common';
import { RequirePermission, SkipPermissionCheck, SupportReadable } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import {
  updateFeatureFlagsBody,
  updateTenantSettingsBody,
  type UpdateFeatureFlagsBody,
  type UpdateTenantSettingsBody,
} from './tenant-settings.schemas.js';
import {
  TenantSettingsService,
  type FeatureFlagsDto,
  type TenantSettingsDto,
} from './tenant-settings.service.js';

/** Tenant settings and feature flags (task 4.6a). Changing either needs the organization-level `settings.manage`. */
@Controller('settings')
export class TenantSettingsController {
  constructor(private readonly settings: TenantSettingsService) {}

  @Get()
  @RequirePermission('settings.manage')
  get(@CurrentActor() actor: Actor): Promise<TenantSettingsDto> {
    return this.settings.getSettings(actor);
  }

  @Patch()
  @RequirePermission('settings.manage')
  update(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(updateTenantSettingsBody)) body: UpdateTenantSettingsBody,
  ): Promise<TenantSettingsDto> {
    return this.settings.updateSettings(actor, body);
  }

  /**
   * Readable by every active member of the organization: the web session needs the enabled flags to hide
   * navigation for everyone. It reveals only which features are on, never who changed them.
   */
  @Get('feature-flags')
  @SkipPermissionCheck()
  @SupportReadable()
  flags(@CurrentActor() actor: Actor): Promise<FeatureFlagsDto> {
    return this.settings.getFlags(actor);
  }

  @Patch('feature-flags')
  @RequirePermission('settings.manage')
  updateFlags(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(updateFeatureFlagsBody)) body: UpdateFeatureFlagsBody,
  ): Promise<FeatureFlagsDto> {
    return this.settings.updateFlags(actor, body);
  }
}
