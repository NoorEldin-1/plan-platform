import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  connectAccountBody,
  disconnectAccountBody,
  listAccountsQuery,
  listMetricsQuery,
  oauthCallbackBody,
  reauthorizeAccountBody,
  updateAccountBody,
  type ConnectAccountBody,
  type DisconnectAccountBody,
  type ListAccountsQuery,
  type ListMetricsQuery,
  type OauthCallbackBody,
  type ReauthorizeAccountBody,
  type UpdateAccountBody,
} from './social-accounts.schemas.js';
import { SocialAccountsService } from './social-accounts.service.js';

/**
 * `/social`. The guard is the coarse gate; the service checks the organization-level permission. Nothing returned here
 * ever contains token material, and nothing is cacheable.
 */
@Controller('social')
export class SocialAccountsController {
  constructor(private readonly accounts: SocialAccountsService) {}

  @Get('providers')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  providers(@CurrentActor() actor: Actor) {
    return { items: this.accounts.providers(actor) };
  }

  @Get('accounts')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listAccountsQuery)) q: ListAccountsQuery) {
    return this.accounts.list(actor, q);
  }

  /** Step 1 of connecting: returns the provider authorization URL (PKCE + state). */
  @Post('accounts/connect')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.connect_account')
  connect(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(connectAccountBody)) body: ConnectAccountBody,
  ) {
    return this.accounts.connect(actor, body);
  }

  /** Step 2: the web callback page posts the provider's `state` and `code`. */
  @Post('accounts/callback')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @RequireAnyScope('social.connect_account')
  callback(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(oauthCallbackBody)) body: OauthCallbackBody,
  ) {
    return this.accounts.callback(actor, body);
  }

  /** The latest reading of every metric per post (task 3.7b; the Studio analytics screen). */
  @Get('metrics')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  metrics(@CurrentActor() actor: Actor, @Query(new ZodPipe(listMetricsQuery)) q: ListMetricsQuery) {
    return this.accounts.metrics(actor, q);
  }

  @Get('accounts/:id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.accounts.get(actor, id);
  }

  @Patch('accounts/:id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.connect_account')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateAccountBody)) body: UpdateAccountBody,
  ) {
    return this.accounts.update(actor, id, body);
  }

  @Post('accounts/:id/reauthorize')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.connect_account')
  reauthorize(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(reauthorizeAccountBody)) body: ReauthorizeAccountBody,
  ) {
    return this.accounts.reauthorize(actor, id, body);
  }

  /** Refreshes the credentials now, so an account whose grant is gone shows up as needing reauthorization. */
  @Post('accounts/:id/check')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @RequireAnyScope('social.connect_account')
  check(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.accounts.check(actor, id);
  }

  @Post('accounts/:id/disconnect')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @RequireAnyScope('social.connect_account')
  disconnect(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(disconnectAccountBody)) body: DisconnectAccountBody,
  ) {
    return this.accounts.disconnect(actor, id, body);
  }
}
