import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { CreateCustomFieldInput, UpdateCustomFieldInput } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { isUniqueViolation } from '../projects/projects.errors.js';
import { toDefinitionDto, type CustomFieldDefinitionDto } from './tasks.dto.js';
import { customFieldKeyTaken, customFieldLimit, invalidFields } from './tasks.errors.js';

const MAX_FIELDS = 50;

/** Typed custom field definitions of a project (values live on the tasks). Managing them needs `project.update`. */
@Injectable()
export class CustomFieldsService {
  constructor(private readonly projects: ProjectsService) {}

  async list(
    actor: Actor,
    projectId: string,
    includeArchived: boolean,
  ): Promise<{ items: CustomFieldDefinitionDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      const rows = await tx.customFieldDefinition.findMany({
        where: {
          organizationId: actor.organizationId,
          projectId,
          ...(includeArchived ? {} : { archivedAt: null }),
        },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      });
      return { items: rows.map(toDefinitionDto) };
    });
  }

  async create(
    actor: Actor,
    projectId: string,
    input: CreateCustomFieldInput,
  ): Promise<CustomFieldDefinitionDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        await this.projects.loadWritable(tx, actor, projectId, 'project.update');
        const count = await tx.customFieldDefinition.count({
          where: { organizationId: actor.organizationId, projectId },
        });
        if (count >= MAX_FIELDS) throw customFieldLimit();
        const row = await tx.customFieldDefinition.create({
          data: {
            organizationId: actor.organizationId,
            projectId,
            key: input.key,
            label: input.label,
            labelAr: input.labelAr ?? null,
            type: input.type,
            options: input.options,
            required: input.required,
            position: count,
          },
        });
        await this.audit(tx, actor, 'custom_field.create', row.id, {
          projectId,
          key: input.key,
          type: input.type,
          required: input.required,
        });
        return toDefinitionDto(row);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw customFieldKeyTaken(input.key);
      throw e;
    }
  }

  async update(
    actor: Actor,
    projectId: string,
    fieldId: string,
    input: UpdateCustomFieldInput,
  ): Promise<CustomFieldDefinitionDto> {
    return this.projects.run(actor, async (tx) => {
      await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const row = await tx.customFieldDefinition.findFirst({
        where: { id: fieldId, organizationId: actor.organizationId, projectId },
      });
      if (!row) throw notFound('Custom field');
      if (input.options !== undefined && row.type !== 'select') {
        throw invalidFields({ options: ['only a select field has options'] });
      }
      if (input.options !== undefined && input.options.length === 0) {
        throw invalidFields({ options: ['a select field needs at least one option'] });
      }
      const updated = await tx.customFieldDefinition.update({
        where: { id: fieldId },
        data: {
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.labelAr !== undefined ? { labelAr: input.labelAr } : {}),
          ...(input.options !== undefined ? { options: input.options } : {}),
          ...(input.required !== undefined ? { required: input.required } : {}),
          ...(input.position !== undefined ? { position: input.position } : {}),
          ...(input.archived !== undefined
            ? { archivedAt: input.archived ? new Date() : null }
            : {}),
        },
      });
      await this.audit(tx, actor, 'custom_field.update', fieldId, {
        projectId,
        key: row.key,
        changed: Object.keys(input),
      });
      return toDefinitionDto(updated);
    });
  }

  private audit(
    tx: Tx,
    actor: Actor,
    operation: string,
    id: string,
    summary: Record<string, unknown>,
  ): Promise<void> {
    return recordChange(tx, actor, {
      operation,
      resourceType: 'custom_field',
      resourceId: id,
      summary: summary as never,
    });
  }
}
