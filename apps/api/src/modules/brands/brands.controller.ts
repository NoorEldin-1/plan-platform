import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  addBrandMemberBody,
  assignAccountBody,
  brandListQuery,
  createBrandBody,
  updateBrandBody,
  type AddBrandMemberBody,
  type AssignAccountBody,
  type BrandListQuery,
  type CreateBrandBody,
  type UpdateBrandBody,
} from './brands.schemas.js';
import { BrandsService } from './brands.service.js';

/** Brands of the Studio (task 3.1). The service re-checks visibility (membership) and the manage permission. */
@Controller('brands')
export class BrandsController {
  constructor(private readonly brands: BrandsService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(brandListQuery)) q: BrandListQuery) {
    return this.brands.list(actor, q);
  }

  @Post()
  @RequireAnyScope('social.manage_brand')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createBrandBody)) body: CreateBrandBody) {
    return this.brands.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.brands.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('social.manage_brand')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateBrandBody)) body: UpdateBrandBody,
  ) {
    return this.brands.update(actor, id, body);
  }

  @Post(':id/members')
  @RequireAnyScope('social.manage_brand')
  addMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(addBrandMemberBody)) body: AddBrandMemberBody,
  ) {
    return this.brands.addMember(actor, id, body);
  }

  @Delete(':id/members/:membershipId')
  @HttpCode(204)
  @RequireAnyScope('social.manage_brand')
  async removeMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('membershipId', UuidPipe) membershipId: string,
  ): Promise<void> {
    await this.brands.removeMember(actor, id, membershipId);
  }

  @Post(':id/accounts')
  @RequireAnyScope('social.manage_brand')
  assignAccount(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(assignAccountBody)) body: AssignAccountBody,
  ) {
    return this.brands.assignAccount(actor, id, body);
  }

  @Delete(':id/accounts/:socialAccountId')
  @HttpCode(204)
  @RequireAnyScope('social.manage_brand')
  async unassignAccount(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('socialAccountId', UuidPipe) socialAccountId: string,
  ): Promise<void> {
    await this.brands.unassignAccount(actor, id, socialAccountId);
  }
}
