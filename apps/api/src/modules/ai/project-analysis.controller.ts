import { Body, Controller, Header, HttpCode, Param, Post } from '@nestjs/common';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  analysisBody,
  ProjectAnalysisService,
  type AnalysisBody,
  type ProjectAnalysisDto,
} from './project-analysis.service.js';

/** The analysis of one project. Works without AI (calculated); with AI on, the assistant words the same facts. */
@Controller('projects/:id/analysis')
export class ProjectAnalysisController {
  constructor(private readonly analysis: ProjectAnalysisService) {}

  @Post()
  @RateLimit('ai')
  @HttpCode(200)
  @RequireAnyScope('project.read')
  @Header('Cache-Control', 'no-store')
  analyze(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(analysisBody)) body: AnalysisBody,
  ): Promise<ProjectAnalysisDto> {
    return this.analysis.analyze(actor, id, body);
  }
}
