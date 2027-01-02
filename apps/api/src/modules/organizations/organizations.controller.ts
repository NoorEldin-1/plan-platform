import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { RequirePermission, SkipPermissionCheck, SupportReadable } from '@plan/permissions/nest';
import {
  createOrganization,
  transferOwnership,
  updateOrganization,
  type CreateOrganizationInput,
  type TransferOwnershipInput,
  type UpdateOrganizationInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from './actor.js';
import { OrganizationsService, type OrganizationDto } from './organizations.service.js';
import { UuidPipe, ZodPipe } from './zod.pipe.js';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  /** An owner of the current organization creates a new one and becomes its owner. */
  @Post()
  @RequirePermission('org.transfer_ownership')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createOrganization)) body: CreateOrganizationInput,
  ): Promise<OrganizationDto> {
    return this.organizations.create(actor, body);
  }

  /** Any active member may read their own organization's basic profile (membership is already verified). */
  @Get(':id')
  @SkipPermissionCheck()
  @SupportReadable()
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<OrganizationDto> {
    return this.organizations.get(actor, id);
  }

  @Patch(':id')
  @RequirePermission('org.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateOrganization)) body: UpdateOrganizationInput,
  ): Promise<OrganizationDto> {
    return this.organizations.update(actor, id, body);
  }

  @Post(':id/transfer-ownership')
  @HttpCode(200)
  @RequirePermission('org.transfer_ownership')
  transfer(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(transferOwnership)) body: TransferOwnershipInput,
  ): Promise<{ ownerMembershipId: string }> {
    return this.organizations.transferOwnership(actor, id, body);
  }
}
