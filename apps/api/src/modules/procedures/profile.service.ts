import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { StoredFile, Tx } from '@plan/database';
import { can, type Permission } from '@plan/permissions';
import type {
  CredentialBody,
  EnvironmentBody,
  ProfileItemBody,
  ProfileItemPatch,
  ProfileSection,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { forbidden, notFound } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { credentialAad, PROFILE_SECRETS, type ProfileSecrets } from './profile.config.js';

export interface CredentialDto {
  id: string;
  label: string;
  username: string;
  updatedAt: string;
}

export interface EnvironmentDto {
  id: string;
  kind: string;
  label: string;
  url: string;
  requiresLogin: boolean;
  notes: string;
  position: number;
  credentials: CredentialDto[];
}

export interface ProfileItemDto {
  /** `stage`: a linked output of a stage. `manual`: added to the section by a person. */
  source: 'stage' | 'manual';
  /** Set on manual items: what the update and delete calls take. */
  id: string | null;
  notes: string;
  stageCode: string | null;
  stageName: string | null;
  stageNameAr: string | null;
  key: string;
  name: string;
  nameAr: string;
  /** Null on a manual item that is a title and notes only. */
  linkKind: 'url' | 'knowledge' | 'file' | null;
  url: string | null;
  knowledge: { id: string; title: string } | null;
  file: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    usable: boolean;
  } | null;
}

export interface ProjectProfileDto {
  projectId: string;
  /** `full` for readers of the project; `marketing` for a marketing member outside it (marketing section only). */
  access: 'full' | 'marketing';
  environments: EnvironmentDto[];
  sections: Record<ProfileSection, ProfileItemDto[]>;
  can: { manage: boolean; reveal: boolean };
}

const SECTIONS: ProfileSection[] = ['structure', 'logic', 'environments', 'marketing'];
const MARKETING_ROLE = 'marketing_manager';

/**
 * The project profile (spec §3): environments with their test accounts, and the structure / logic / environment /
 * marketing sections: the linked outputs of stages that carry a profile section, then what people added. Secrets are
 * sealed with `PROFILE_SECRETS` (aad binds each to its credential row), never listed, and revealed one at a time by
 * a project member holding `project_secret.reveal`; every reveal is audited without the secret.
 */
@Injectable()
export class ProfileService {
  constructor(
    private readonly projects: ProjectsService,
    @Inject(PROFILE_SECRETS) private readonly secrets: ProfileSecrets,
  ) {}

  // ---- reads ---------------------------------------------------------------------------------------

  async get(actor: Actor, projectId: string): Promise<ProjectProfileDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      const project = await this.projects.loadReadable(tx, actor, projectId);
      const full = this.fullAccess(actor, project);
      const sections = await this.sections(tx, org, projectId, full ? SECTIONS : ['marketing']);
      return {
        projectId,
        access: full ? 'full' : 'marketing',
        environments: full ? await this.environments(tx, org, projectId) : [],
        sections,
        can: {
          manage: full && this.may(actor, project, 'project_profile.manage'),
          reveal:
            full &&
            this.may(actor, project, 'project_secret.reveal') &&
            this.isMember(actor, project),
        },
      };
    });
  }

  async listEnvironments(actor: Actor, projectId: string): Promise<EnvironmentDto[]> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      if (!this.fullAccess(actor, project)) throw forbidden();
      return this.environments(tx, actor.organizationId, projectId);
    });
  }

  // ---- environments --------------------------------------------------------------------------------

  async createEnvironment(
    actor: Actor,
    projectId: string,
    body: EnvironmentBody,
  ): Promise<EnvironmentDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      const position =
        body.position ??
        (await tx.projectEnvironment.count({ where: { organizationId: org, projectId } }));
      const env = await tx.projectEnvironment.create({
        data: {
          organizationId: org,
          projectId,
          kind: body.kind,
          label: body.label,
          url: body.url,
          requiresLogin: body.requiresLogin,
          notes: body.notes,
          position,
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.environment.created',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: env.id, kind: env.kind, label: env.label },
      });
      return this.environment(tx, org, projectId, env.id);
    });
  }

  async updateEnvironment(
    actor: Actor,
    projectId: string,
    envId: string,
    body: Partial<EnvironmentBody>,
  ): Promise<EnvironmentDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      await this.envRow(tx, org, projectId, envId);
      await tx.projectEnvironment.updateMany({
        where: { organizationId: org, projectId, id: envId },
        data: {
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.url !== undefined ? { url: body.url } : {}),
          ...(body.requiresLogin !== undefined ? { requiresLogin: body.requiresLogin } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.position !== undefined ? { position: body.position } : {}),
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.environment.updated',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: envId, changed: Object.keys(body) },
      });
      return this.environment(tx, org, projectId, envId);
    });
  }

  async deleteEnvironment(actor: Actor, projectId: string, envId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      const env = await this.envRow(tx, org, projectId, envId);
      const creds = await tx.environmentCredential.deleteMany({
        where: { organizationId: org, environmentId: envId },
      });
      await tx.projectEnvironment.deleteMany({
        where: { organizationId: org, projectId, id: envId },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.environment.deleted',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: envId, label: env.label, credentialsDeleted: creds.count },
      });
    });
  }

  // ---- section items added by hand ----------------------------------------------------------------

  async createItem(
    actor: Actor,
    projectId: string,
    body: ProfileItemBody,
  ): Promise<ProfileItemDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      if (body.fileId) await this.projectFile(tx, org, projectId, body.fileId);
      const row = await tx.projectProfileItem.create({
        data: {
          organizationId: org,
          projectId,
          section: body.section,
          title: body.title,
          url: body.url ?? null,
          fileId: body.fileId ?? null,
          notes: body.notes ?? '',
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.profile_item.created',
        resourceType: 'project',
        resourceId: projectId,
        summary: { itemId: row.id, section: row.section, title: row.title },
      });
      return this.item(tx, org, projectId, row.id);
    });
  }

  async updateItem(
    actor: Actor,
    projectId: string,
    itemId: string,
    body: ProfileItemPatch,
  ): Promise<ProfileItemDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      const before = await this.itemRow(tx, org, projectId, itemId);
      if (body.fileId && body.fileId !== before.fileId)
        await this.projectFile(tx, org, projectId, body.fileId);
      await tx.projectProfileItem.updateMany({
        where: { organizationId: org, projectId, id: itemId },
        data: {
          ...(body.section !== undefined ? { section: body.section } : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.url !== undefined ? { url: body.url } : {}),
          ...(body.fileId !== undefined ? { fileId: body.fileId } : {}),
          ...(body.url ? { fileId: null } : {}),
          ...(body.fileId ? { url: null } : {}),
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.profile_item.updated',
        resourceType: 'project',
        resourceId: projectId,
        summary: { itemId, changed: Object.keys(body) },
      });
      return this.item(tx, org, projectId, itemId);
    });
  }

  async deleteItem(actor: Actor, projectId: string, itemId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      const row = await this.itemRow(tx, org, projectId, itemId);
      await tx.projectProfileItem.deleteMany({
        where: { organizationId: org, projectId, id: itemId },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.profile_item.deleted',
        resourceType: 'project',
        resourceId: projectId,
        summary: { itemId, section: row.section, title: row.title },
      });
    });
  }

  // ---- credentials ---------------------------------------------------------------------------------

  async createCredential(
    actor: Actor,
    projectId: string,
    envId: string,
    body: CredentialBody,
  ): Promise<CredentialDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      await this.envRow(tx, org, projectId, envId);
      // The id is chosen first so the sealed secret is bound to its own row.
      const id = randomUUID();
      const cred = await tx.environmentCredential.create({
        data: {
          id,
          organizationId: org,
          environmentId: envId,
          label: body.label,
          username: body.username,
          secretCiphertext: this.secrets.seal(body.secret, credentialAad(org, id)),
          secretKeyVersion: this.secrets.activeKeyId,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.credential.created',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: envId, credentialId: cred.id, label: cred.label },
      });
      return toCredential(cred);
    });
  }

  async updateCredential(
    actor: Actor,
    projectId: string,
    envId: string,
    credId: string,
    body: Partial<CredentialBody>,
  ): Promise<CredentialDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      await this.envRow(tx, org, projectId, envId);
      await this.credRow(tx, org, envId, credId);
      await tx.environmentCredential.updateMany({
        where: { organizationId: org, environmentId: envId, id: credId },
        data: {
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.username !== undefined ? { username: body.username } : {}),
          ...(body.secret !== undefined
            ? {
                secretCiphertext: this.secrets.seal(body.secret, credentialAad(org, credId)),
                secretKeyVersion: this.secrets.activeKeyId,
              }
            : {}),
        },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.credential.updated',
        resourceType: 'project',
        resourceId: projectId,
        // Which fields changed, never their values.
        summary: { environmentId: envId, credentialId: credId, changed: Object.keys(body) },
      });
      return toCredential(await this.credRow(tx, org, envId, credId));
    });
  }

  async deleteCredential(
    actor: Actor,
    projectId: string,
    envId: string,
    credId: string,
  ): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.projects.loadWritable(tx, actor, projectId, 'project_profile.manage');
      await this.envRow(tx, org, projectId, envId);
      const cred = await this.credRow(tx, org, envId, credId);
      await tx.environmentCredential.deleteMany({
        where: { organizationId: org, environmentId: envId, id: credId },
      });
      await recordChange(tx, actor, {
        operation: 'procedure.credential.deleted',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: envId, credentialId: credId, label: cred.label },
      });
    });
  }

  /** Opens one secret for a project member holding `project_secret.reveal`; audited without the secret. */
  async reveal(
    actor: Actor,
    projectId: string,
    envId: string,
    credId: string,
  ): Promise<{ secret: string }> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'project_secret.reveal', projectResource(project));
      if (!this.isMember(actor, project))
        throw forbidden('Only project members can reveal secrets');
      await this.envRow(tx, org, projectId, envId);
      const cred = await this.credRow(tx, org, envId, credId);
      const aad = credentialAad(org, cred.id);
      const secret = this.secrets.open(cred.secretCiphertext, aad);
      // Key rotation: a secret sealed with an older key is sealed again with the active key when it is read.
      const resealed = this.secrets.resealIfStale(cred.secretCiphertext, aad);
      if (resealed) {
        await tx.environmentCredential.updateMany({
          where: { organizationId: org, id: cred.id },
          data: { secretCiphertext: resealed, secretKeyVersion: this.secrets.activeKeyId },
        });
      }
      await recordChange(tx, actor, {
        operation: 'procedure.credential.revealed',
        resourceType: 'project',
        resourceId: projectId,
        summary: { environmentId: envId, credentialId: cred.id, label: cred.label },
      });
      return { secret };
    });
  }

  // ---- internals -----------------------------------------------------------------------------------

  private may(actor: Actor, project: ProjectDetailRow, permission: Permission): boolean {
    return can(actor.principal, permission, projectResource(project));
  }

  /**
   * Readers of the project see the whole profile, except marketing members outside the project (they may read every
   * project for reports): they get the marketing section only, no environments, structure or logic.
   */
  private fullAccess(actor: Actor, project: ProjectDetailRow): boolean {
    return (
      !this.isMarketing(actor) ||
      this.isMember(actor, project) ||
      project.ownerMembershipId === actor.membershipId ||
      this.may(actor, project, 'project_profile.manage')
    );
  }

  private isMember(actor: Actor, project: ProjectDetailRow): boolean {
    return project.members.some((m) => m.membershipId === actor.membershipId);
  }

  private isMarketing(actor: Actor): boolean {
    return actor.principal.grants.some(
      (g) => g.role.key === MARKETING_ROLE && g.scopeType === 'org',
    );
  }

  private async envRow(tx: Tx, org: string, projectId: string, envId: string) {
    const env = await tx.projectEnvironment.findFirst({
      where: { organizationId: org, projectId, id: envId },
    });
    if (!env) throw notFound('Environment');
    return env;
  }

  private async credRow(tx: Tx, org: string, envId: string, credId: string) {
    const cred = await tx.environmentCredential.findFirst({
      where: { organizationId: org, environmentId: envId, id: credId },
    });
    if (!cred) throw notFound('Credential');
    return cred;
  }

  private async itemRow(tx: Tx, org: string, projectId: string, itemId: string) {
    const row = await tx.projectProfileItem.findFirst({
      where: { organizationId: org, projectId, id: itemId },
    });
    if (!row) throw notFound('Profile item');
    return row;
  }

  private async item(
    tx: Tx,
    org: string,
    projectId: string,
    itemId: string,
  ): Promise<ProfileItemDto> {
    const row = await this.itemRow(tx, org, projectId, itemId);
    const file = row.fileId
      ? await tx.storedFile.findFirst({ where: { organizationId: org, id: row.fileId } })
      : null;
    return toManualItem(row, file);
  }

  /** Only a live file of this very project can be linked (the row is locked: a deletion waits, then sees the link). */
  private async projectFile(tx: Tx, org: string, projectId: string, fileId: string) {
    await tx.$queryRaw`SELECT id FROM files WHERE organization_id = ${org}::uuid AND id = ${fileId}::uuid FOR UPDATE`;
    const file = await tx.storedFile.findFirst({
      where: {
        organizationId: org,
        id: fileId,
        resourceType: { in: ['project', 'project_studio'] },
        resourceId: projectId,
        status: { in: ['uploaded', 'clean'] },
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!file) throw notFound('File');
  }

  private async environment(
    tx: Tx,
    org: string,
    projectId: string,
    envId: string,
  ): Promise<EnvironmentDto> {
    const [env] = (await this.environments(tx, org, projectId)).filter((e) => e.id === envId);
    if (!env) throw notFound('Environment');
    return env;
  }

  private async environments(tx: Tx, org: string, projectId: string): Promise<EnvironmentDto[]> {
    const envs = await tx.projectEnvironment.findMany({
      where: { organizationId: org, projectId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    const creds = envs.length
      ? await tx.environmentCredential.findMany({
          where: { organizationId: org, environmentId: { in: envs.map((e) => e.id) } },
          orderBy: { createdAt: 'asc' },
          // Never the ciphertext: a list carries labels and usernames only.
          select: { id: true, environmentId: true, label: true, username: true, updatedAt: true },
        })
      : [];
    return envs.map((e) => ({
      id: e.id,
      kind: e.kind,
      label: e.label,
      url: e.url,
      requiresLogin: e.requiresLogin,
      notes: e.notes,
      position: e.position,
      credentials: creds.filter((c) => c.environmentId === e.id).map(toCredential),
    }));
  }

  private async sections(
    tx: Tx,
    org: string,
    projectId: string,
    wanted: ProfileSection[],
  ): Promise<Record<ProfileSection, ProfileItemDto[]>> {
    const out = Object.fromEntries(SECTIONS.map((s) => [s, [] as ProfileItemDto[]])) as Record<
      ProfileSection,
      ProfileItemDto[]
    >;
    const stages = await tx.projectStage.findMany({
      where: {
        organizationId: org,
        projectId,
        kind: 'stage',
        profileSections: { hasSome: wanted },
      },
      orderBy: { position: 'asc' },
    });
    const outputs = stages.length
      ? await tx.stageOutput.findMany({
          where: {
            organizationId: org,
            stageId: { in: stages.map((s) => s.id) },
            linkKind: { not: null },
          },
          orderBy: { position: 'asc' },
        })
      : [];
    const manual = await tx.projectProfileItem.findMany({
      where: { organizationId: org, projectId, section: { in: wanted } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const fileIds = [...outputs, ...manual].flatMap((o) => (o.fileId ? [o.fileId] : []));
    const docIds = outputs.flatMap((o) => (o.knowledgeDocumentId ? [o.knowledgeDocumentId] : []));
    const [files, docs] = await Promise.all([
      fileIds.length
        ? tx.storedFile.findMany({ where: { organizationId: org, id: { in: fileIds } } })
        : [],
      docIds.length
        ? tx.knowledgeDocument.findMany({
            where: { organizationId: org, id: { in: docIds } },
            select: { id: true, title: true },
          })
        : [],
    ]);
    for (const stage of stages) {
      for (const o of outputs.filter((x) => x.stageId === stage.id)) {
        const f = o.fileId ? files.find((x) => x.id === o.fileId) : undefined;
        const d = o.knowledgeDocumentId
          ? docs.find((x) => x.id === o.knowledgeDocumentId)
          : undefined;
        const item: ProfileItemDto = {
          source: 'stage',
          id: null,
          notes: '',
          stageCode: stage.code,
          stageName: stage.name,
          stageNameAr: stage.nameAr,
          key: o.key,
          name: o.name,
          nameAr: o.nameAr,
          linkKind: o.linkKind as ProfileItemDto['linkKind'],
          url: o.url,
          knowledge: d ? { id: d.id, title: d.title } : null,
          file: f ? toItemFile(f) : null,
        };
        for (const s of stage.profileSections as ProfileSection[]) {
          if (wanted.includes(s)) out[s].push(item);
        }
      }
    }
    for (const row of manual)
      out[row.section as ProfileSection].push(
        toManualItem(row, files.find((x) => x.id === row.fileId) ?? null),
      );
    return out;
  }
}

function toItemFile(f: StoredFile): NonNullable<ProfileItemDto['file']> {
  return {
    id: f.id,
    fileName: f.fileName,
    mimeType: f.detectedMime ?? f.declaredMime,
    sizeBytes: Number(f.sizeBytes),
    usable: f.status === 'clean',
  };
}

function toManualItem(
  row: { id: string; title: string; url: string | null; notes: string },
  file: StoredFile | null,
): ProfileItemDto {
  return {
    source: 'manual',
    id: row.id,
    notes: row.notes,
    stageCode: null,
    stageName: null,
    stageNameAr: null,
    key: row.id,
    name: row.title,
    nameAr: row.title,
    linkKind: row.url ? 'url' : file ? 'file' : null,
    url: row.url,
    knowledge: null,
    file: file ? toItemFile(file) : null,
  };
}

function toCredential(c: { id: string; label: string; username: string; updatedAt: Date }) {
  return { id: c.id, label: c.label, username: c.username, updatedAt: c.updatedAt.toISOString() };
}
