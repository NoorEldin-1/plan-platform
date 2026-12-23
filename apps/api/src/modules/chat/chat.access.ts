import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import { canReadProject, type ProjectAccessRow } from '@plan/permissions';
import type { ChatChannelKind } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { forbidden, notFound } from '../organizations/errors.js';
import { messageDeleted, readOnlyChannel } from './chat.errors.js';
import type { MessageRow } from './message.dto.js';

export type ChannelRow = Prisma.ChatChannelGetPayload<object>;
export type ChannelMemberRow = Prisma.ChatChannelMemberGetPayload<object>;

/** Who asks. A socket subscription has the same facts as a request, so both use the same rule. */
export type ChatSubject = Pick<Actor, 'userId' | 'organizationId' | 'membershipId' | 'principal'>;

export interface LoadedChannel {
  row: ChannelRow;
  kind: ChatChannelKind;
  me: ChannelMemberRow | null;
  project: (ProjectAccessRow & { title: string; status: string }) | null;
  /** Archived channel or project: nothing can be written. */
  readOnly: boolean;
  canManage: boolean;
}

/** Chat is for the people of the organization; an external client never reaches it. */
export function assertStaff(subject: Pick<Actor, 'principal'>): void {
  if (subject.principal.membershipType !== 'internal' || subject.principal.status !== 'active')
    throw forbidden();
}

/**
 * The one access rule of chat, used by REST, sockets and MCP alike:
 *  - private channel, direct message, group: its members (also enforced by the row level security of the table),
 *  - project channel: whoever may read the project RIGHT NOW (no copy of the project's members is kept),
 *  - general and open channels: everybody in the organization.
 * Anything else is 404: nothing says whether a conversation exists.
 */
@Injectable()
export class ChatAccess {
  async load(tx: Tx, subject: ChatSubject, id: string): Promise<LoadedChannel> {
    assertStaff(subject);
    const { organizationId, userId } = subject;
    const row = await tx.chatChannel.findFirst({ where: { id, organizationId } });
    if (!row) throw notFound('Conversation');
    const me = await tx.chatChannelMember.findFirst({
      where: { organizationId, channelId: id, userId },
    });
    let project: LoadedChannel['project'] = null;
    if (row.projectId) {
      const p = await tx.project.findFirst({
        where: { id: row.projectId, organizationId },
        include: {
          members: { where: { membershipId: subject.membershipId }, select: { id: true } },
        },
      });
      if (!p || !canReadProject(subject.principal, p, p.members.length > 0))
        throw notFound('Conversation');
      project = p;
    } else if (row.visibility === 'private' && !me?.joined) {
      throw notFound('Conversation');
    }
    return {
      row,
      kind: row.kind as ChatChannelKind,
      me,
      project,
      readOnly: row.archivedAt !== null || project?.status === 'archived',
      canManage: row.kind === 'channel' && me?.joined === true && me.role === 'admin',
    };
  }

  async loadWritable(tx: Tx, subject: ChatSubject, id: string): Promise<LoadedChannel> {
    const channel = await this.load(tx, subject, id);
    if (channel.readOnly) throw readOnlyChannel();
    return channel;
  }

  /** A message is reachable exactly when its conversation is. */
  async loadMessage(
    tx: Tx,
    subject: ChatSubject,
    id: string,
  ): Promise<{ row: MessageRow; ch: LoadedChannel }> {
    const row = await tx.chatMessage.findFirst({
      where: { id, organizationId: subject.organizationId },
    });
    if (!row) throw notFound('Message');
    return { row, ch: await this.load(tx, subject, row.channelId) };
  }

  /** The next change number of the conversation. Its row stays locked until the transaction ends. */
  async nextChange(tx: Tx, channelId: string): Promise<number> {
    const ch = await tx.chatChannel.update({
      where: { id: channelId },
      data: { lastChange: { increment: 1 } },
      select: { lastChange: true },
    });
    return ch.lastChange;
  }

  /** Something around the text changed (a reaction, a pin): devices catch up on it, the version stays. */
  async touch(
    tx: Tx,
    row: MessageRow,
    data: Prisma.ChatMessageUpdateManyMutationInput = {},
  ): Promise<MessageRow> {
    const changeNo = await this.nextChange(tx, row.channelId);
    const changed = await tx.chatMessage.updateMany({
      where: { id: row.id, organizationId: row.organizationId, deletedAt: null },
      data: { ...data, changeNo },
    });
    if (changed.count !== 1) throw messageDeleted();
    return tx.chatMessage.findUniqueOrThrow({ where: { id: row.id } });
  }
}
