import { createHash } from 'node:crypto';
import type { PrismaClient } from './generated/client/client.js';
import { closeDb } from './client.js';
import { deterministicUuid, membershipId, roleId, SEED } from './seed-data.js';
import { withSystem, type Tx } from './tenant.js';

/** Demo invitation token (dev only): sha-256 of this is stored. */
export const DEMO_INVITE_TOKEN = 'demo-invite-token-orga-newhire';
export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

async function seedGlobal(tx: Tx): Promise<void> {
  for (const p of SEED.permissions) {
    await tx.permission.upsert({
      where: { key: p.key },
      update: { description: p.description },
      create: p,
    });
  }
  for (const u of SEED.users) {
    await tx.user.upsert({
      where: { oidcIssuer_oidcSubject: { oidcIssuer: SEED.oidcIssuer, oidcSubject: u.id } },
      update: { email: u.email, displayName: u.displayName },
      create: {
        id: u.id,
        oidcIssuer: SEED.oidcIssuer,
        oidcSubject: u.id,
        email: u.email,
        displayName: u.displayName,
      },
    });
  }
}

async function seedOrg(tx: Tx, org: (typeof SEED.orgs)[number]): Promise<void> {
  await tx.organization.upsert({
    where: { id: org.id },
    update: {},
    create: { id: org.id, name: org.name, slug: org.slug },
  });

  // the catalog migration may have inserted a key first (with its own id): always resolve ids from the table
  const permIds = new Map((await tx.permission.findMany()).map((p) => [p.key, p.id]));
  for (const r of SEED.defaultRoles) {
    const id = roleId(org.id, r.key);
    await tx.role.upsert({
      where: { id },
      update: {},
      create: { id, organizationId: org.id, key: r.key, name: r.name, isSystem: true },
    });
    await tx.rolePermission.createMany({
      data: r.permissions.map((key) => ({
        organizationId: org.id,
        roleId: id,
        permissionId:
          permIds.get(key) ??
          (() => {
            throw new Error(
              `seed: role ${r.key} uses permission "${key}", which is not in the permissions table`,
            );
          })(),
      })),
      skipDuplicates: true,
    });
  }

  const workspaceId = deterministicUuid(`workspace:${org.id}:main`);
  await tx.workspace.upsert({
    where: { id: workspaceId },
    update: {},
    create: { id: workspaceId, organizationId: org.id, name: 'Main workspace' },
  });
  const departmentId = deterministicUuid(`department:${org.id}:operations`);
  await tx.department.upsert({
    where: { id: departmentId },
    update: {},
    create: { id: departmentId, organizationId: org.id, name: 'Operations' },
  });
  const teamId = deterministicUuid(`team:${org.id}:delivery`);
  await tx.team.upsert({
    where: { id: teamId },
    update: {},
    create: { id: teamId, organizationId: org.id, departmentId, name: 'Delivery' },
  });

  const owner = SEED.users.find((u) => u.org === org.key && u.role === 'owner');
  for (const u of SEED.users.filter((x) => x.org === org.key)) {
    const mid = membershipId(org.id, u.id);
    await tx.membership.upsert({
      where: { id: mid },
      update: {},
      create: {
        id: mid,
        organizationId: org.id,
        userId: u.id,
        departmentId,
        reportsToMembershipId: owner && owner.id !== u.id ? membershipId(org.id, owner.id) : null,
      },
    });
    const gid = deterministicUuid(`grant:${org.id}:${u.id}:${u.role}`);
    await tx.membershipRoleGrant.upsert({
      where: { id: gid },
      update: {},
      create: {
        id: gid,
        organizationId: org.id,
        membershipId: mid,
        roleId: roleId(org.id, u.role),
        scopeType: 'organization',
        grantedByMembershipId: owner ? membershipId(org.id, owner.id) : null,
      },
    });
  }

  if (owner) {
    // Default change-request approval flow so a local setup can submit change requests out of the box.
    const ownerMid = membershipId(org.id, owner.id);
    const templateId = deterministicUuid(`approval-template:${org.id}:change-request`);
    await tx.approvalTemplate.upsert({
      where: { id: templateId },
      update: {},
      create: {
        id: templateId,
        organizationId: org.id,
        key: 'change-request',
        name: 'Change request',
        resourceType: 'change_request',
        createdByMembershipId: ownerMid,
      },
    });
    const versionId = deterministicUuid(`approval-template-version:${org.id}:change-request:1`);
    await tx.approvalTemplateVersion.upsert({
      where: { id: versionId },
      update: {},
      create: {
        id: versionId,
        organizationId: org.id,
        templateId,
        version: 1,
        createdByMembershipId: ownerMid,
        definition: {
          exceptionOwner: { type: 'person', membershipId: ownerMid },
          steps: [
            {
              key: 'review',
              name: 'Review',
              approvers: [{ type: 'role', roleKey: 'executive' }],
              rule: { mode: 'all' },
            },
          ],
        },
      },
    });
  }

  if (owner) {
    const auditId = deterministicUuid(`audit:${org.id}:seed`);
    await tx.auditLog.upsert({
      where: { id: auditId },
      update: {},
      create: {
        id: auditId,
        organizationId: org.id,
        actorUserId: owner.id,
        operation: 'organization.seeded',
        resourceType: 'organization',
        resourceId: org.id,
        summary: { note: 'demo seed' },
        correlationId: 'seed',
      },
    });
  }
}

/** Idempotent demo seed: Org A + Org B and the three Keycloak demo users. */
export async function seed(db?: PrismaClient): Promise<void> {
  const opts = db ? { db } : {};
  await withSystem(seedGlobal, opts);
  for (const org of SEED.orgs) {
    await withSystem((tx) => seedOrg(tx, org), { ...opts, context: { orgId: org.id } });
  }
  // Pending invitation in Org A (for the invitations flow demo).
  const orgA = SEED.orgs[0];
  await withSystem(
    async (tx) => {
      const id = deterministicUuid('invitation:orga:newhire');
      const tokenHash = sha256Hex(DEMO_INVITE_TOKEN);
      await tx.invitation.upsert({
        where: { id },
        update: {},
        create: {
          id,
          organizationId: orgA.id,
          email: 'newhire@orga.test',
          roleId: roleId(orgA.id, 'employee'),
          tokenHash,
          expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
        },
      });
    },
    { ...opts, context: { orgId: orgA.id } },
  );
}

export { closeDb };
