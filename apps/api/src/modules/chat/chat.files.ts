import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { FileAuthorizerRegistry } from '../files/index.js';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';
import { ChatAccess } from './chat.access.js';
import { invalidFiles } from './chat.errors.js';

/** `files.resource_type` of what is attached to a conversation. */
export const CHAT_FILE_TYPE = 'chat_channel';

/**
 * Files of a conversation follow it: whoever may write may attach, whoever may read may open what a message carries.
 * A file nobody has sent yet belongs to its uploader alone, and the files of a deleted message are gone for everybody.
 */
@Injectable()
export class ChatFiles implements OnModuleInit {
  constructor(
    private readonly registry: FileAuthorizerRegistry,
    private readonly access: ChatAccess,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      resourceType: CHAT_FILE_TYPE,
      authorizeRead: async (tx, actor, channelId, fileId) => {
        await this.access.load(tx, actor, channelId);
        // The files of a conversation are listed with their messages (GET /chat/channels/:id/files).
        if (!fileId) throw notFound('Conversation');
        const attachment = await tx.chatAttachment.findFirst({
          where: { organizationId: actor.organizationId, fileId },
          select: { messageId: true },
        });
        if (!attachment) {
          const own = await tx.storedFile.count({
            where: {
              id: fileId,
              organizationId: actor.organizationId,
              uploadedByMembershipId: actor.membershipId,
            },
          });
          if (!own) throw notFound('File');
          return;
        }
        const live = await tx.chatMessage.count({
          where: {
            id: attachment.messageId,
            organizationId: actor.organizationId,
            deletedAt: null,
          },
        });
        if (!live) throw notFound('File');
      },
      authorizeUpload: async (tx, actor, channelId) => {
        await this.access.loadWritable(tx, actor, channelId);
      },
    });
  }

  /** The caller's own finished uploads to this conversation, not used by another message. Anything else is refused. */
  async assertAttachable(
    tx: Tx,
    actor: Actor,
    channelId: string,
    fileIds: readonly string[],
  ): Promise<void> {
    if (fileIds.length === 0) return;
    const where = { organizationId: actor.organizationId };
    const ok = await tx.storedFile.count({
      where: {
        ...where,
        id: { in: [...fileIds] },
        resourceType: CHAT_FILE_TYPE,
        resourceId: channelId,
        uploadedByMembershipId: actor.membershipId,
        status: { in: ['uploaded', 'clean'] },
      },
    });
    const used = await tx.chatAttachment.count({
      where: { ...where, fileId: { in: [...fileIds] } },
    });
    if (ok !== fileIds.length || used > 0) throw invalidFiles();
  }
}
