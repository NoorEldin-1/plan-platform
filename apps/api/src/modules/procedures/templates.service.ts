import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  procedureDefinition,
  validateForPublish,
  type ProcedureDefinition,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound } from '../organizations/errors.js';
import { definitionInvalid, noDraft } from './procedures.errors.js';
import { seedBuiltinProcedures } from './templates.seed.js';

export interface TemplateSummaryDto {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  builtIn: boolean;
  latestVersion: number;
  latestVersionId: string;
  hasDraft: boolean;
  copiedFromTemplateId: string | null;
}

export interface TemplateDetailDto extends TemplateSummaryDto {
  definition: ProcedureDefinition;
  draft: ProcedureDefinition | null;
  versions: { version: number; publishedAt: string }[];
}

type TemplateRow = Awaited<ReturnType<Tx['procedureTemplate']['findFirstOrThrow']>>;

const json = (d: ProcedureDefinition) => d as unknown as Prisma.InputJsonValue;

/** Procedure templates of an organization: the built-in library plus custom copies (versioned, immutable versions). */
@Injectable()
export class TemplatesService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /**
   * Makes sure the organization has the five built-in procedures. Called on organization creation and lazily before
   * any procedure read (organizations created by other paths, and every organization that existed before v1.2).
   */
  seedBuiltins(tx: Tx, organizationId: string): Promise<number> {
    return seedBuiltinProcedures(tx, organizationId);
  }

  /** The published definition of one version (validated on read: a stored row is never trusted blindly). */
  async versionDefinition(
    tx: Tx,
    organizationId: string,
    versionId: string,
  ): Promise<{ id: string; templateId: string; version: number; definition: ProcedureDefinition }> {
    const v = await tx.procedureTemplateVersion.findFirst({
      where: { organizationId, id: versionId },
    });
    if (!v) throw notFound('Procedure template version');
    return {
      id: v.id,
      templateId: v.templateId,
      version: v.version,
      definition: procedureDefinition.parse(v.definition),
    };
  }

  /** Latest published version of a template. */
  async latest(
    tx: Tx,
    organizationId: string,
    templateId: string,
  ): Promise<{ template: TemplateRow; versionId: string; definition: ProcedureDefinition }> {
    const template = await tx.procedureTemplate.findFirst({
      where: { organizationId, id: templateId, archivedAt: null },
    });
    if (!template) throw notFound('Procedure template');
    const v = await tx.procedureTemplateVersion.findFirst({
      where: { organizationId, templateId, version: template.latestVersion },
    });
    if (!v) throw notFound('Procedure template version');
    return { template, versionId: v.id, definition: procedureDefinition.parse(v.definition) };
  }

  private async summaries(tx: Tx, organizationId: string, rows: TemplateRow[]) {
    const versions = rows.length
      ? await tx.procedureTemplateVersion.findMany({
          where: {
            organizationId,
            OR: rows.map((r) => ({ templateId: r.id, version: r.latestVersion })),
          },
          select: { id: true, templateId: true },
        })
      : [];
    const byTemplate = new Map(versions.map((v) => [v.templateId, v.id]));
    return rows.map((r): TemplateSummaryDto => ({
      id: r.id,
      code: r.code,
      name: r.name,
      nameAr: r.nameAr,
      description: r.description,
      descriptionAr: r.descriptionAr,
      builtIn: r.builtIn,
      latestVersion: r.latestVersion,
      latestVersionId: byTemplate.get(r.id) ?? '',
      hasDraft: r.draftDefinition !== null,
      copiedFromTemplateId: r.copiedFromTemplateId,
    }));
  }

  /** Every published template, built-ins first (MASTER, T1..T4), then custom ones by name. */
  async listIn(tx: Tx, organizationId: string): Promise<TemplateSummaryDto[]> {
    await this.seedBuiltins(tx, organizationId);
    const rows = await tx.procedureTemplate.findMany({
      where: { organizationId, archivedAt: null },
      orderBy: [{ builtIn: 'desc' }, { code: 'asc' }],
    });
    return this.summaries(tx, organizationId, rows);
  }

  list(actor: Actor): Promise<{ items: TemplateSummaryDto[] }> {
    authorize(actor.principal, 'procedure.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => ({ items: await this.listIn(tx, actor.organizationId) }));
  }

  private async detail(tx: Tx, organizationId: string, id: string): Promise<TemplateDetailDto> {
    const { template, definition } = await this.latest(tx, organizationId, id);
    const versions = await tx.procedureTemplateVersion.findMany({
      where: { organizationId, templateId: id },
      orderBy: { version: 'asc' },
      select: { version: true, publishedAt: true },
    });
    const [summary] = await this.summaries(tx, organizationId, [template]);
    const draft =
      template.draftDefinition === null
        ? null
        : (procedureDefinition.safeParse(template.draftDefinition).data ?? null);
    return {
      ...summary!,
      definition,
      draft,
      versions: versions.map((v) => ({
        version: v.version,
        publishedAt: v.publishedAt.toISOString(),
      })),
    };
  }

  get(actor: Actor, id: string): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'procedure.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      await this.seedBuiltins(tx, actor.organizationId);
      return this.detail(tx, actor.organizationId, id);
    });
  }

  /** A custom, editable copy of a template's latest version (version 1 of the copy). */
  copy(actor: Actor, id: string): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'procedure.manage', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.seedBuiltins(tx, org);
      const source = await this.latest(tx, org, id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`procedures_copy:${org}`}))`;
      const custom = await tx.procedureTemplate.count({
        where: { organizationId: org, builtIn: false },
      });
      let n = custom + 1;
      while (
        await tx.procedureTemplate.findFirst({ where: { organizationId: org, code: `C${n}` } })
      )
        n++;
      const created = await tx.procedureTemplate.create({
        data: {
          organizationId: org,
          code: `C${n}`,
          name: `${source.template.name} (copy)`.slice(0, 200),
          nameAr: `${source.template.nameAr} (نسخة)`.slice(0, 200),
          description: source.template.description,
          descriptionAr: source.template.descriptionAr,
          builtIn: false,
          latestVersion: 1,
          copiedFromTemplateId: source.template.id,
        },
      });
      await tx.procedureTemplateVersion.create({
        data: {
          organizationId: org,
          templateId: created.id,
          version: 1,
          definition: json(source.definition),
          publishedByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.template.copied',
        resourceType: 'procedure_template',
        resourceId: created.id,
        summary: {
          fromTemplateId: source.template.id,
          fromCode: source.template.code,
          code: created.code,
        },
      });
      return this.detail(tx, org, created.id);
    });
  }

  /** Saves unpublished edits. The shape must be valid; publish-time rules (weights = 100) are checked on publish. */
  saveDraft(actor: Actor, id: string, definition: unknown): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'procedure.manage', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const org = actor.organizationId;
      // existence first: another organization's id is "not found" whatever the body says
      await this.latest(tx, org, id);
      const parsed = procedureDefinition.safeParse(definition);
      if (!parsed.success) {
        throw definitionInvalid(
          parsed.error.issues.map((i) => `${i.path.join('.') || 'definition'}: ${i.message}`),
        );
      }
      await tx.procedureTemplate.updateMany({
        where: { organizationId: org, id },
        data: { draftDefinition: json(parsed.data) },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.template.draft_saved',
        resourceType: 'procedure_template',
        resourceId: id,
        summary: { weightTotal: parsed.data.stages.reduce((s, x) => s + x.weight, 0) },
      });
      return this.detail(tx, org, id);
    });
  }

  /** Publishes the draft as the next version. Earlier versions (and every project locked to them) never change. */
  publish(actor: Actor, id: string): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'procedure.manage', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const org = actor.organizationId;
      await tx.$executeRaw`SELECT "id" FROM "procedure_templates" WHERE "organization_id" = ${org}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
      const { template } = await this.latest(tx, org, id);
      if (template.draftDefinition === null) throw noDraft();
      const parsed = procedureDefinition.safeParse(template.draftDefinition);
      if (!parsed.success) {
        throw definitionInvalid(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        );
      }
      const check = validateForPublish(parsed.data);
      if (!check.ok) throw definitionInvalid(check.errors);
      const version = template.latestVersion + 1;
      await tx.procedureTemplateVersion.create({
        data: {
          organizationId: org,
          templateId: id,
          version,
          definition: json(parsed.data),
          publishedByMembershipId: actor.membershipId,
        },
      });
      await tx.procedureTemplate.updateMany({
        where: { organizationId: org, id },
        data: { latestVersion: version, draftDefinition: Prisma.DbNull },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.template.published',
        resourceType: 'procedure_template',
        resourceId: id,
        summary: { code: template.code, version },
        eventType: 'procedure.template.published',
      });
      return this.detail(tx, org, id);
    });
  }
}
