import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  EngineError,
  parseTemplateDefinition,
  type ApproverSpec,
  type TemplateDefinition,
} from '@plan/workflow-engine';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, ORG_ERROR, staleVersion, unprocessable } from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';
import {
  fromEngineError,
  templateArchived,
  templateKeyTaken,
  templateNotFound,
} from './approvals.errors.js';
import type {
  CreateTemplateBody,
  CreateVersionBody,
  TemplateListQuery,
} from './approvals.schemas.js';

export interface TemplateVersionDto {
  id: string;
  version: number;
  definition: TemplateDefinition;
  createdByMembershipId: string | null;
  createdAt: string;
}

export interface TemplateDto {
  id: string;
  key: string;
  name: string;
  resourceType: string;
  latestVersion: number;
  archivedAt: string | null;
  createdByMembershipId: string | null;
  createdAt: string;
  updatedAt: string;
  /** The version new requests use. */
  latest: TemplateVersionDto;
}

export interface TemplateDetailDto extends TemplateDto {
  versions: TemplateVersionDto[];
}

type VersionRow = {
  id: string;
  version: number;
  definition: Prisma.JsonValue;
  createdByMembershipId: string | null;
  createdAt: Date;
};
type TemplateRow = {
  id: string;
  key: string;
  name: string;
  resourceType: string;
  latestVersion: number;
  archivedAt: Date | null;
  createdByMembershipId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const toVersionDto = (v: VersionRow): TemplateVersionDto => ({
  id: v.id,
  version: v.version,
  definition: v.definition as unknown as TemplateDefinition,
  createdByMembershipId: v.createdByMembershipId,
  createdAt: v.createdAt.toISOString(),
});

function toDto(t: TemplateRow, latest: VersionRow): TemplateDto {
  return {
    id: t.id,
    key: t.key,
    name: t.name,
    resourceType: t.resourceType,
    latestVersion: t.latestVersion,
    archivedAt: t.archivedAt ? t.archivedAt.toISOString() : null,
    createdByMembershipId: t.createdByMembershipId,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    latest: toVersionDto(latest),
  };
}

function specsOf(def: TemplateDefinition): ApproverSpec[] {
  return [
    def.exceptionOwner,
    ...def.steps.flatMap((s) => [
      ...s.approvers,
      ...(s.escalation?.escalateTo ? [s.escalation.escalateTo] : []),
    ]),
  ];
}

@Injectable()
export class ApprovalTemplatesService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private parse(definition: unknown): TemplateDefinition {
    try {
      return parseTemplateDefinition(definition);
    } catch (e) {
      if (e instanceof EngineError) throw fromEngineError(e);
      throw e;
    }
  }

  /** Named people and roles must exist in THIS organization (a foreign id is rejected, not silently routed). */
  private async assertReferences(tx: Tx, actor: Actor, def: TemplateDefinition): Promise<void> {
    const specs = specsOf(def);
    const people = [
      ...new Set(specs.flatMap((s) => (s.type === 'person' ? [s.membershipId] : []))),
    ];
    const roleKeys = [...new Set(specs.flatMap((s) => (s.type === 'role' ? [s.roleKey] : [])))];
    if (people.length > 0) {
      const found = await tx.membership.findMany({
        where: { organizationId: actor.organizationId, id: { in: people } },
        select: { id: true },
      });
      const missing = people.filter((id) => !found.some((m) => m.id === id));
      if (missing.length > 0) {
        throw unprocessable(
          ORG_ERROR.REFERENCE_INVALID,
          'Some named approvers are not members of this organization',
          {
            membershipIds: missing,
          },
        );
      }
    }
    if (roleKeys.length > 0) {
      const found = await tx.role.findMany({
        where: { organizationId: actor.organizationId, key: { in: roleKeys } },
        select: { key: true },
      });
      const missing = roleKeys.filter((k) => !found.some((r) => r.key === k));
      if (missing.length > 0) {
        throw unprocessable(
          ORG_ERROR.REFERENCE_INVALID,
          'Some approver roles do not exist in this organization',
          {
            roleKeys: missing,
          },
        );
      }
    }
  }

  async create(actor: Actor, body: CreateTemplateBody): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
    const definition = this.parse(body.definition);
    try {
      return await this.tx(actor, async (tx) => {
        await this.assertReferences(tx, actor, definition);
        const template = await tx.approvalTemplate.create({
          data: {
            organizationId: actor.organizationId,
            key: body.key,
            name: body.name,
            resourceType: body.resourceType,
            latestVersion: 1,
            createdByMembershipId: actor.membershipId,
          },
        });
        await tx.approvalTemplateVersion.create({
          data: {
            organizationId: actor.organizationId,
            templateId: template.id,
            version: 1,
            definition: definition as unknown as Prisma.InputJsonValue,
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'approval.template.create',
          resourceType: 'approval_template',
          resourceId: template.id,
          summary: {
            after: { key: body.key, name: body.name, resourceType: body.resourceType, version: 1 },
          },
          eventType: 'approval.template.created',
        });
        return this.detail(tx, actor, template.id);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw templateKeyTaken();
      throw e;
    }
  }

  /** Publishes a new immutable version. Running requests keep the version they froze. */
  async createVersion(
    actor: Actor,
    id: string,
    body: CreateVersionBody,
  ): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
    const definition = this.parse(body.definition);
    return this.tx(actor, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "approval_templates"
         WHERE "organization_id" = ${actor.organizationId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) throw templateNotFound();
      const template = await tx.approvalTemplate.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      if (template.archivedAt) throw templateArchived();
      if (
        body.expectedLatestVersion !== undefined &&
        body.expectedLatestVersion !== template.latestVersion
      ) {
        throw staleVersion('Approval template');
      }
      await this.assertReferences(tx, actor, definition);
      const version = template.latestVersion + 1;
      await tx.approvalTemplateVersion.create({
        data: {
          organizationId: actor.organizationId,
          templateId: id,
          version,
          definition: definition as unknown as Prisma.InputJsonValue,
          createdByMembershipId: actor.membershipId,
        },
      });
      await tx.approvalTemplate.updateMany({
        where: { id, organizationId: actor.organizationId },
        data: { latestVersion: version, updatedAt: new Date() },
      });
      await recordChange(tx, actor, {
        operation: 'approval.template.version',
        resourceType: 'approval_template',
        resourceId: id,
        summary: { before: { version: template.latestVersion }, after: { version } },
        eventType: 'approval.template.versioned',
      });
      return this.detail(tx, actor, id);
    });
  }

  async archive(actor: Actor, id: string): Promise<TemplateDetailDto> {
    authorize(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
    return this.tx(actor, async (tx) => {
      const template = await tx.approvalTemplate.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!template) throw templateNotFound();
      if (!template.archivedAt) {
        await tx.approvalTemplate.updateMany({
          where: { id, organizationId: actor.organizationId },
          data: { archivedAt: new Date(), updatedAt: new Date() },
        });
        await recordChange(tx, actor, {
          operation: 'approval.template.archive',
          resourceType: 'approval_template',
          resourceId: id,
          summary: { before: { archived: false }, after: { archived: true } },
          eventType: 'approval.template.archived',
        });
      }
      return this.detail(tx, actor, id);
    });
  }

  async get(actor: Actor, id: string): Promise<TemplateDetailDto> {
    return this.tx(actor, (tx) => this.detail(tx, actor, id));
  }

  async list(actor: Actor, query: TemplateListQuery): Promise<Page<TemplateDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.approvalTemplate.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(query.resourceType ? { resourceType: query.resourceType } : {}),
          ...(query.includeArchived ? {} : { archivedAt: null }),
          ...afterCursor(cursor),
        },
        orderBy: ORDER,
        take: query.limit + 1,
      });
      const page = toPage(rows, query.limit);
      const versions = await tx.approvalTemplateVersion.findMany({
        where: {
          organizationId: actor.organizationId,
          OR: page.items.map((t) => ({ templateId: t.id, version: t.latestVersion })),
        },
      });
      const items = page.items.flatMap((t) => {
        const latest = versions.find((v) => v.templateId === t.id && v.version === t.latestVersion);
        return latest ? [toDto(t, latest)] : [];
      });
      return { items, nextCursor: page.nextCursor };
    });
  }

  private async detail(tx: Tx, actor: Actor, id: string): Promise<TemplateDetailDto> {
    const template = await tx.approvalTemplate.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!template) throw templateNotFound();
    const versions = await tx.approvalTemplateVersion.findMany({
      where: { organizationId: actor.organizationId, templateId: id },
      orderBy: { version: 'asc' },
    });
    const latest = versions.find((v) => v.version === template.latestVersion);
    if (!latest) throw notFound('Approval template version');
    return { ...toDto(template, latest), versions: versions.map(toVersionDto) };
  }
}
