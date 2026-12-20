import { Module } from '@nestjs/common';
import { TemplatesService } from './templates.service.js';

/** Delivery procedure (v1.2): templates, project stages and gates, progress, the project profile. */
@Module({ providers: [TemplatesService], exports: [TemplatesService] })
export class ProceduresModule {}
