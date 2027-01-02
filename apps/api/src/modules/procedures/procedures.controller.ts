import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { recommendBody, roleDefaultsBody, type RoleDefaultsBody } from '@plan/validation';
import { z } from 'zod';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { RecommendService } from './recommend.service.js';
import { RolesService } from './roles.service.js';
import { TemplatesService } from './templates.service.js';

const draftBody = z.object({ definition: z.unknown() });
const recommendInput = recommendBody.extend({ locale: z.enum(['en', 'ar']).default('en') });

/** `/procedure-templates`: the organization's delivery procedure library (built-ins and versioned custom copies). */
@Controller('procedure-templates')
@RequireFeature('procedures')
export class ProcedureTemplatesController {
  constructor(
    private readonly templates: TemplatesService,
    private readonly recommender: RecommendService,
  ) {}

  /** Ranks the templates for a project brief (AI when on and useful, keyword rules otherwise); stored for audit. */
  @Post('recommend')
  @RateLimit('ai')
  @HttpCode(200)
  @RequireAnyScope('project.create')
  recommend(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(recommendInput)) body: z.output<typeof recommendInput>,
  ) {
    return this.recommender.recommend(actor, body.brief, body.locale);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('procedure.read')
  list(@CurrentActor() actor: Actor) {
    return this.templates.list(actor);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('procedure.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.templates.get(actor, id);
  }

  @Post(':id/copy')
  @RequirePermission('procedure.manage')
  copy(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.templates.copy(actor, id);
  }

  @Put(':id/draft')
  @RequirePermission('procedure.manage')
  saveDraft(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(draftBody)) body: { definition: unknown },
  ) {
    return this.templates.saveDraft(actor, id, body.definition);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequirePermission('procedure.manage')
  publish(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.templates.publish(actor, id);
  }
}

/** `/organization/procedure-roles`: the default person or team for each procedure role. */
@Controller('organization/procedure-roles')
@RequireFeature('procedures')
export class ProcedureRolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('procedure.read')
  get(@CurrentActor() actor: Actor) {
    return this.roles.getDefaults(actor);
  }

  @Put()
  @RequirePermission('procedure.manage')
  set(@CurrentActor() actor: Actor, @Body(new ZodPipe(roleDefaultsBody)) body: RoleDefaultsBody) {
    return this.roles.setDefaults(actor, body.roles);
  }
}
