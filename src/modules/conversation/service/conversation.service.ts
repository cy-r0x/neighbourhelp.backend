import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Conversation, Message, User } from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  ConversationView,
  MessageView,
} from '../types/conversation.types.js';

const MAX_MESSAGE_BODY = 2000;

type ConversationWithUsers = Conversation & {
  userOne: Pick<User, 'id' | 'name'>;
  userTwo: Pick<User, 'id' | 'name'>;
};

@Injectable()
export class ConversationService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: ConversationView[]; nextCursor: string | null }> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeListCursor(options.cursor);

    const rows = await this.prisma.conversation.findMany({
      where: {
        AND: [
          { OR: [{ userOneId: userId }, { userTwoId: userId }] },
          ...(cursor
            ? [
                {
                  OR: [
                    { updatedAt: { lt: cursor.updatedAt } },
                    {
                      updatedAt: cursor.updatedAt,
                      id: { lt: cursor.id },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      include: {
        userOne: { select: { id: true, name: true } },
        userTwo: { select: { id: true, name: true } },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });

    const page = rows.slice(0, take);
    const unreadCounts = await this.countUnreadBatch(userId, page);
    const blockStates = await this.getBlockStatesBatch(
      userId,
      page.map((row) => this.peerIdOf(row, userId)),
    );

    const items = page.map((row) => {
      const peerId = this.peerIdOf(row, userId);
      const blocks = blockStates.get(peerId) ?? {
        youBlocked: false,
        blockedByPeer: false,
      };
      return this.toConversationView(
        row,
        userId,
        unreadCounts.get(row.id) ?? 0,
        blocks,
      );
    });
    const next =
      rows.length > take
        ? this.encodeListCursor(page[page.length - 1]!)
        : null;

    return { items, nextCursor: next };
  }

  async open(
    userId: string,
    raw: Record<string, unknown>,
  ): Promise<ConversationView> {
    const peerId = String(raw.peerId ?? '').trim();
    if (!peerId) {
      throw new BadRequestException('peerId is required');
    }
    if (peerId === userId) {
      throw new BadRequestException('Cannot start a conversation with yourself');
    }

    const peer = await this.prisma.user.findUnique({
      where: { id: peerId },
      select: { id: true, name: true },
    });
    if (!peer) {
      throw new NotFoundException('User not found');
    }

    const [userOneId, userTwoId] = this.orderedPair(userId, peerId);

    const existing = await this.prisma.conversation.findUnique({
      where: { userOneId_userTwoId: { userOneId, userTwoId } },
      include: {
        userOne: { select: { id: true, name: true } },
        userTwo: { select: { id: true, name: true } },
      },
    });

    if (existing) {
      const unread = await this.countUnread(userId, existing);
      const blocks = await this.getBlockState(userId, peerId);
      return this.toConversationView(existing, userId, unread, blocks);
    }

    const created = await this.prisma.conversation.create({
      data: { userOneId, userTwoId },
      include: {
        userOne: { select: { id: true, name: true } },
        userTwo: { select: { id: true, name: true } },
      },
    });

    const blocks = await this.getBlockState(userId, peerId);
    return this.toConversationView(created, userId, 0, blocks);
  }

  async listMessages(
    userId: string,
    conversationId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: MessageView[]; nextCursor: string | null }> {
    const conversation = await this.requireMember(userId, conversationId);
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeMessageCursor(options.cursor);

    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });

    await this.markRead(userId, conversation);

    const page = rows.slice(0, take).reverse();
    const next =
      rows.length > take
        ? this.encodeMessageCursor(rows[take - 1]!)
        : null;

    return {
      items: page.map((row) => this.toMessageView(row)),
      nextCursor: next,
    };
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    raw: Record<string, unknown>,
  ): Promise<MessageView> {
    const conversation = await this.requireMember(userId, conversationId);
    const peerId = this.peerIdOf(conversation, userId);
    const blocks = await this.getBlockState(userId, peerId);
    if (blocks.youBlocked) {
      throw new ForbiddenException('You blocked this person');
    }
    if (blocks.blockedByPeer) {
      throw new ForbiddenException('You cannot reply to this conversation');
    }

    const body = String(raw.body ?? '').trim();
    if (!body) {
      throw new BadRequestException('Message body is required');
    }
    if (body.length > MAX_MESSAGE_BODY) {
      throw new BadRequestException(
        `Message must be at most ${MAX_MESSAGE_BODY} characters`,
      );
    }

    const now = new Date();
    const isUserOne = conversation.userOneId === userId;

    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId,
          senderId: userId,
          body,
        },
      });

      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: now,
          lastMessageBody: body.slice(0, 280),
          ...(isUserOne
            ? { userOneLastReadAt: now }
            : { userTwoLastReadAt: now }),
        },
      });

      return created;
    });

    return this.toMessageView(message);
  }

  private orderedPair(a: string, b: string): [string, string] {
    return a < b ? [a, b] : [b, a];
  }

  private peerIdOf(
    conversation: Pick<Conversation, 'userOneId' | 'userTwoId'>,
    userId: string,
  ): string {
    return conversation.userOneId === userId
      ? conversation.userTwoId
      : conversation.userOneId;
  }

  private async getBlockState(
    userId: string,
    peerId: string,
  ): Promise<{ youBlocked: boolean; blockedByPeer: boolean }> {
    const [youBlocked, blockedByPeer] = await Promise.all([
      this.prisma.userBlock.findUnique({
        where: {
          blockerId_blockedId: { blockerId: userId, blockedId: peerId },
        },
        select: { id: true },
      }),
      this.prisma.userBlock.findUnique({
        where: {
          blockerId_blockedId: { blockerId: peerId, blockedId: userId },
        },
        select: { id: true },
      }),
    ]);

    return {
      youBlocked: !!youBlocked,
      blockedByPeer: !!blockedByPeer,
    };
  }

  private async getBlockStatesBatch(
    userId: string,
    peerIds: string[],
  ): Promise<Map<string, { youBlocked: boolean; blockedByPeer: boolean }>> {
    const uniquePeerIds = [...new Set(peerIds)];
    const result = new Map<
      string,
      { youBlocked: boolean; blockedByPeer: boolean }
    >();
    for (const peerId of uniquePeerIds) {
      result.set(peerId, { youBlocked: false, blockedByPeer: false });
    }
    if (uniquePeerIds.length === 0) return result;

    const rows = await this.prisma.userBlock.findMany({
      where: {
        OR: [
          { blockerId: userId, blockedId: { in: uniquePeerIds } },
          { blockedId: userId, blockerId: { in: uniquePeerIds } },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });

    for (const row of rows) {
      if (row.blockerId === userId) {
        const current = result.get(row.blockedId) ?? {
          youBlocked: false,
          blockedByPeer: false,
        };
        result.set(row.blockedId, { ...current, youBlocked: true });
      }
      if (row.blockedId === userId) {
        const current = result.get(row.blockerId) ?? {
          youBlocked: false,
          blockedByPeer: false,
        };
        result.set(row.blockerId, { ...current, blockedByPeer: true });
      }
    }

    return result;
  }

  private async requireMember(
    userId: string,
    conversationId: string,
  ): Promise<Conversation> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }
    if (
      conversation.userOneId !== userId &&
      conversation.userTwoId !== userId
    ) {
      throw new ForbiddenException('Not a participant of this conversation');
    }
    return conversation;
  }

  private async markRead(userId: string, conversation: Conversation) {
    const now = new Date();
    const isUserOne = conversation.userOneId === userId;
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: isUserOne
        ? { userOneLastReadAt: now }
        : { userTwoLastReadAt: now },
    });
  }

  private async countUnread(
    userId: string,
    conversation: Conversation,
  ): Promise<number> {
    const isUserOne = conversation.userOneId === userId;
    const lastReadAt = isUserOne
      ? conversation.userOneLastReadAt
      : conversation.userTwoLastReadAt;

    return this.prisma.message.count({
      where: {
        conversationId: conversation.id,
        senderId: { not: userId },
        ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}),
      },
    });
  }

  private async countUnreadBatch(
    userId: string,
    conversations: Conversation[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (conversations.length === 0) return result;

    await Promise.all(
      conversations.map(async (conversation) => {
        const count = await this.countUnread(userId, conversation);
        result.set(conversation.id, count);
      }),
    );
    return result;
  }

  private toConversationView(
    row: ConversationWithUsers,
    userId: string,
    unread: number,
    blocks: { youBlocked: boolean; blockedByPeer: boolean },
  ): ConversationView {
    const peer = row.userOneId === userId ? row.userTwo : row.userOne;
    return {
      id: row.id,
      peer: { id: peer.id, name: peer.name },
      lastMessage: row.lastMessageBody ?? '',
      updatedAt: row.updatedAt,
      unread,
      youBlocked: blocks.youBlocked,
      blockedByPeer: blocks.blockedByPeer,
      cursor: this.encodeListCursor(row),
    };
  }

  private toMessageView(row: Message): MessageView {
    return {
      id: row.id,
      conversationId: row.conversationId,
      senderId: row.senderId,
      body: row.body,
      createdAt: row.createdAt,
      cursor: this.encodeMessageCursor(row),
    };
  }

  private encodeListCursor(row: { id: string; updatedAt: Date }): string {
    return Buffer.from(
      JSON.stringify({
        id: row.id,
        updatedAt: row.updatedAt.toISOString(),
      }),
      'utf8',
    ).toString('base64url');
  }

  private decodeListCursor(
    raw?: string,
  ): { id: string; updatedAt: Date } | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(raw, 'base64url').toString('utf8'),
      ) as { id?: string; updatedAt?: string };
      if (!parsed.id || !parsed.updatedAt) return null;
      return { id: parsed.id, updatedAt: new Date(parsed.updatedAt) };
    } catch {
      throw new BadRequestException('Invalid cursor');
    }
  }

  private encodeMessageCursor(row: {
    id: string;
    createdAt: Date;
  }): string {
    return Buffer.from(
      JSON.stringify({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
      }),
      'utf8',
    ).toString('base64url');
  }

  private decodeMessageCursor(
    raw?: string,
  ): { id: string; createdAt: Date } | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(raw, 'base64url').toString('utf8'),
      ) as { id?: string; createdAt?: string };
      if (!parsed.id || !parsed.createdAt) return null;
      return { id: parsed.id, createdAt: new Date(parsed.createdAt) };
    } catch {
      throw new BadRequestException('Invalid cursor');
    }
  }
}
