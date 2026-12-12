import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  BUILTIN_TEMPLATES,
  templateDefinition,
  type CreateProjectTemplateInput,
  type TemplateDefinition,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound } from '../organizations/errors.js';
import { isUniqueViolation, templateNameTaken } from './projects.errors.js';

export interface ProjectTemplateDto {
  /** Built-in templates are addressed by `key` (create body `templateKey`), custom ones by `id` (`templateId`). */
  id: string | null;
  key: string | null;
  builtin: boolean;
  name: string;
  nameAr: string | null;
  description: string | null;
  definition: TemplateDefinition;
  createdAt: string | null;
}

@Injectable()
export class ProjectTemplatesService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private tx<T>(actor: Actor, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async list(actor: Actor): Promise<ProjectTemplateDto[]> {
    const rows = await this.tx(actor, (tx) =>
      tx.projectTemplate.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    const custom = rows.flatMap((r): ProjectTemplateDto[] => {
      const parsed = templateDefinition.safeParse(r.definition);
      if (!parsed.success) return [];
      return [
        {
          id: r.id,
          key: null,
          builtin: false,
          name: r.name,
          nameAr: r.nameAr,
          description: r.description,
          definition: parsed.data,
          createdAt: r.createdAt.toISOString(),
        },
      ];
    });
    const builtin = BUILTIN_TEMPLATES.map((t): ProjectTemplateDto => ({
      id: null,
      key: t.key,
      builtin: true,
      name: t.name,
      nameAr: t.nameAr,
      description: t.description,
      definition: t.definition,
      createdAt: null,
    }));
    return [...builtin, ...custom];
  }

  async create(actor: Actor, input: CreateProjectTemplateInput): Promise<ProjectTemplateDto> {
    authorize(actor.principal, 'project.create', orgResource(actor.organizationId));
    try {
      return await this.tx(actor, async (tx) => {
        const dup = await tx.projectTemplate.findFirst({
          where: { organizationId: actor.organizationId, name: input.name },
          select: { id: true },
        });
        if (dup) throw templateNameTaken();
        const row = await tx.projectTemplate.create({
          data: {
            organizationId: actor.organizationId,
            name: input.name,
            nameAr: input.nameAr ?? null,
            description: input.description ?? null,
            definition: input.definition as unknown as Prisma.InputJsonValue,
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'project_template.create',
          resourceType: 'project_template',
          resourceId: row.id,
          summary: { after: { name: row.name } },
        });
        return {
          id: row.id,
          key: null,
          builtin: false,
          name: row.name,
          nameAr: row.nameAr,
          description: row.description,
          definition: input.definition,
          createdAt: row.createdAt.toISOString(),
        };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw templateNameTaken();
      throw e;
    }
  }

  async remove(actor: Actor, id: string): Promise<void> {
    authorize(actor.principal, 'project.create', orgResource(actor.organizationId));
    await this.tx(actor, async (tx) => {
      const row = await tx.projectTemplate.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!row) throw notFound('Template');
      await tx.projectTemplate.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'project_template.delete',
        resourceType: 'project_template',
        resourceId: id,
        summary: { before: { name: row.name } },
      });
    });
  }
}
