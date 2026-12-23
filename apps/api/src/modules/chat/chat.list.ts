import { randomUUID } from 'node:crypto';
import { Prisma, type Tx } from '@plan/database';
import { canLeadProject } from '@plan/permissions';
import type { ChatChannelDto, ChatChannelKind, ChatPersonDto } from '@plan/validation';
import type { ChatSubject } from './chat.access.js';

interface Row {
  id: string;
  kind: ChatChannelKind;
  visibility: 'public' | 'private';
  name: string | null;
  topic: string | null;
  project_id: string | null;
  archived: boolean;
  last_seq: number;
  last_change: number;
  root_count: number;
  last_message_at: Date | null;
  version: number;
  project_updates: boolean;
  owner_membership_id: string | null;
  workspace_id: string | null;
  department_id: string | null;
  project_visibility: 'members' | 'org' | 'portal' | null;
  role: string | null;
  joined: boolean | null;
  muted: boolean | null;
  last_read_seq: number | null;
  read_root_no: number | null;
  mentions: number;
}

/** Projects the caller is in (its owner or a member), not deleted. */
const myProjects = (s: ChatSubject): Prisma.Sql => Prisma.sql`
  SELECT p."id", p."title", p."status", p."owner_membership_id", p."workspace_id", p."department_id",
         p."visibility"::text AS "visibility" FROM "projects" p
   WHERE p."organization_id" = ${s.organizationId}::uuid AND p."deleted_at" IS NULL
     AND (p."owner_membership_id" = ${s.membershipId}::uuid
       OR EXISTS (SELECT 1 FROM "project_members" pm
                   WHERE pm."organization_id" = p."organization_id" AND pm."project_id" = p."id"
                     AND pm."membership_id" = ${s.membershipId}::uuid))`;

/**
 * Creates what is missing for this person: the general channel, the channel of each of their running projects, and
 * their reading position in those (starting now, so a newcomer does not get years of history as unread). Needs no
 * hook in project creation and also covers projects that existed before chat. One read when nothing is missing.
 */
export async function ensureChannels(tx: Tx, s: ChatSubject): Promise<void> {
  const org = s.organizationId;
  const [need] = await tx.$queryRaw<{ org: boolean; project: boolean; pos: boolean }[]>(Prisma.sql`
    WITH mine AS (${myProjects(s)}),
         auto AS (SELECT c."id", c."project_id" FROM "chat_channels" c
                   WHERE c."organization_id" = ${org}::uuid
                     AND (c."kind" = 'org' OR c."project_id" IN (SELECT "id" FROM mine)))
    SELECT NOT EXISTS (SELECT 1 FROM auto WHERE "project_id" IS NULL) AS "org",
           EXISTS (SELECT 1 FROM mine m WHERE m."status" <> 'archived'
                      AND NOT EXISTS (SELECT 1 FROM auto a WHERE a."project_id" = m."id")) AS "project",
           EXISTS (SELECT 1 FROM auto a WHERE NOT EXISTS (
                     SELECT 1 FROM "chat_channel_members" cm
                      WHERE cm."organization_id" = ${org}::uuid AND cm."channel_id" = a."id"
                        AND cm."user_id" = ${s.userId}::uuid)) AS "pos"`);
  if (!need || (!need.org && !need.project && !need.pos)) return;
  if (need.org)
    await tx.$executeRaw`
      INSERT INTO "chat_channels" ("id", "organization_id", "kind", "visibility", "created_by_user_id")
      VALUES (${randomUUID()}::uuid, ${org}::uuid, 'org', 'public', ${s.userId}::uuid) ON CONFLICT DO NOTHING`;
  if (need.project)
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "chat_channels" ("organization_id", "kind", "visibility", "project_id", "created_by_user_id")
      SELECT ${org}::uuid, 'project', 'private', m."id", ${s.userId}::uuid
        FROM (${myProjects(s)}) m WHERE m."status" <> 'archived'
      ON CONFLICT DO NOTHING`);
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "chat_channel_members"
      ("organization_id", "channel_id", "user_id", "joined", "last_read_seq", "read_root_no")
    SELECT c."organization_id", c."id", ${s.userId}::uuid, false, c."last_seq", c."root_count"
      FROM "chat_channels" c
     WHERE c."organization_id" = ${org}::uuid
       AND (c."kind" = 'org' OR c."project_id" IN (SELECT "id" FROM (${myProjects(s)}) m))
    ON CONFLICT DO NOTHING`);
}

/** Whoever runs the project decides whether its channel tells what happens in it. */
const leads = (s: ChatSubject, r: Row): boolean =>
  r.project_id !== null &&
  r.owner_membership_id !== null &&
  canLeadProject(s.principal, 'project.update', {
    id: r.project_id,
    organizationId: s.organizationId,
    workspaceId: r.workspace_id,
    departmentId: r.department_id,
    ownerMembershipId: r.owner_membership_id,
    visibility: r.project_visibility ?? 'members',
    deletedAt: null,
  });

/** The caller's conversations with unread counts: two statements, whatever the number of messages. */
export async function listChannels(
  tx: Tx,
  s: ChatSubject,
  only?: string,
): Promise<ChatChannelDto[]> {
  const org = s.organizationId;
  const scope = only
    ? Prisma.sql`c."id" = ${only}::uuid`
    : Prisma.sql`(c."kind" = 'org' OR mine."id" IS NOT NULL
        OR (c."project_id" IS NULL AND me."joined" AND c."archived_at" IS NULL))`;
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`
    WITH mine AS (${myProjects(s)})
    SELECT c."id", c."kind", c."visibility", c."topic", c."project_id", c."last_seq", c."last_change",
           c."root_count", c."last_message_at", c."version", c."project_updates",
           mine."owner_membership_id", mine."workspace_id", mine."department_id", mine."visibility" AS "project_visibility",
           COALESCE(c."name", mine."title") AS "name",
           (c."archived_at" IS NOT NULL OR COALESCE(mine."status" = 'archived', false)) AS "archived",
           me."role", me."joined", me."muted", me."last_read_seq", me."read_root_no",
           (SELECT count(*)::int FROM "chat_mentions" x
             WHERE x."organization_id" = c."organization_id" AND x."mentioned_user_id" = ${s.userId}::uuid
               AND x."channel_id" = c."id" AND x."seq" > COALESCE(me."last_read_seq", 0)) AS "mentions"
      FROM "chat_channels" c
      LEFT JOIN mine ON mine."id" = c."project_id"
      LEFT JOIN "chat_channel_members" me
        ON me."organization_id" = c."organization_id" AND me."channel_id" = c."id"
       AND me."user_id" = ${s.userId}::uuid
     WHERE c."organization_id" = ${org}::uuid AND ${scope}
     ORDER BY c."last_message_at" DESC NULLS LAST, c."created_at" DESC`);
  const direct = rows.filter((r) => r.kind === 'dm' || r.kind === 'group').map((r) => r.id);
  const people = new Map<string, ChatPersonDto[]>();
  if (direct.length) {
    const found = await tx.$queryRaw<
      { channel_id: string; user_id: string; display_name: string }[]
    >`
      SELECT m."channel_id", m."user_id", u."display_name"
        FROM "chat_channel_members" m JOIN "users" u ON u."id" = m."user_id"
       WHERE m."organization_id" = ${org}::uuid AND m."channel_id" = ANY(${direct}::uuid[])
         AND m."user_id" <> ${s.userId}::uuid
       ORDER BY u."display_name"`;
    for (const p of found) {
      const list = people.get(p.channel_id) ?? [];
      list.push({ userId: p.user_id, displayName: p.display_name });
      people.set(p.channel_id, list);
    }
  }
  return rows.map((r) => {
    const auto = r.kind === 'org' || r.kind === 'project';
    const joined = auto || r.joined === true;
    return {
      id: r.id,
      kind: r.kind,
      visibility: r.visibility,
      name: r.name,
      topic: r.topic,
      projectId: r.project_id,
      people: people.get(r.id) ?? [],
      joined,
      muted: r.muted === true,
      archived: r.archived,
      lastSeq: r.last_seq,
      lastChange: r.last_change,
      lastReadSeq: r.last_read_seq ?? r.last_seq,
      unread: joined ? Math.max(0, r.root_count - (r.read_root_no ?? r.root_count)) : 0,
      mentions: r.mentions,
      lastMessageAt: r.last_message_at?.toISOString() ?? null,
      version: r.version,
      projectUpdates: r.kind === 'project' && r.project_updates,
      capabilities: {
        post: !r.archived,
        manage: r.kind === 'channel' && joined && r.role === 'admin',
        leave: r.kind === 'channel' && joined,
        projectUpdates: !r.archived && leads(s, r),
      },
    };
  });
}
