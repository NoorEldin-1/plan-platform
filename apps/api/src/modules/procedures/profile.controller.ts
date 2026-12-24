import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  credentialBody,
  credentialPatch,
  environmentBody,
  environmentPatch,
  profileItemBody,
  profileItemPatch,
  type CredentialBody,
  type EnvironmentBody,
  type ProfileItemBody,
  type ProfileItemPatch,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { ProfileService } from './profile.service.js';

/**
 * The project profile: `/projects/:id/profile` (environments without secrets + the profile sections) and
 * `/projects/:id/environments` with their test accounts. The service checks the project-level permission and, for
 * a reveal, project membership.
 */
@Controller('projects/:id')
@RequireFeature('procedures')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('procedure.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.profile.get(actor, id);
  }

  /** Material added by hand to a section, next to what the stages feed. */
  @Post('profile/items')
  @RequireAnyScope('project_profile.manage')
  createItem(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(profileItemBody)) body: ProfileItemBody,
  ) {
    return this.profile.createItem(actor, id, body);
  }

  @Patch('profile/items/:itemId')
  @RequireAnyScope('project_profile.manage')
  updateItem(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('itemId', UuidPipe) itemId: string,
    @Body(new ZodPipe(profileItemPatch)) body: ProfileItemPatch,
  ) {
    return this.profile.updateItem(actor, id, itemId, body);
  }

  @Delete('profile/items/:itemId')
  @HttpCode(204)
  @RequireAnyScope('project_profile.manage')
  async removeItem(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('itemId', UuidPipe) itemId: string,
  ): Promise<void> {
    await this.profile.deleteItem(actor, id, itemId);
  }

  @Get('environments')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('procedure.read')
  async list(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return { items: await this.profile.listEnvironments(actor, id) };
  }

  @Post('environments')
  @RequireAnyScope('project_profile.manage')
  create(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(environmentBody)) body: EnvironmentBody,
  ) {
    return this.profile.createEnvironment(actor, id, body);
  }

  @Patch('environments/:envId')
  @RequireAnyScope('project_profile.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
    @Body(new ZodPipe(environmentPatch)) body: Partial<EnvironmentBody>,
  ) {
    return this.profile.updateEnvironment(actor, id, envId, body);
  }

  @Delete('environments/:envId')
  @HttpCode(204)
  @RequireAnyScope('project_profile.manage')
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
  ): Promise<void> {
    await this.profile.deleteEnvironment(actor, id, envId);
  }

  @Post('environments/:envId/credentials')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('project_profile.manage')
  createCredential(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
    @Body(new ZodPipe(credentialBody)) body: CredentialBody,
  ) {
    return this.profile.createCredential(actor, id, envId, body);
  }

  @Patch('environments/:envId/credentials/:credId')
  @RequireAnyScope('project_profile.manage')
  updateCredential(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
    @Param('credId', UuidPipe) credId: string,
    @Body(new ZodPipe(credentialPatch)) body: Partial<CredentialBody>,
  ) {
    return this.profile.updateCredential(actor, id, envId, credId, body);
  }

  @Delete('environments/:envId/credentials/:credId')
  @HttpCode(204)
  @RequireAnyScope('project_profile.manage')
  async removeCredential(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
    @Param('credId', UuidPipe) credId: string,
  ): Promise<void> {
    await this.profile.deleteCredential(actor, id, envId, credId);
  }

  /** The one response that carries a secret: never cached, audited by the service. */
  @Post('environments/:envId/credentials/:credId/reveal')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('project_secret.reveal')
  reveal(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('envId', UuidPipe) envId: string,
    @Param('credId', UuidPipe) credId: string,
  ) {
    return this.profile.reveal(actor, id, envId, credId);
  }
}
