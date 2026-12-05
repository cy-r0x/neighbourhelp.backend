import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  NotificationType,
  Prisma,
} from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  NotificationPage,
  NotificationView,
} from '../types/notification.types.js';

const NEARBY_RADIUS_KM = 5;
const NEARBY_FANOUT_CAP = 50;

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async listForUser(
    userId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<NotificationPage> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.notification.findMany({
      where: {
        userId,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                {
                  createdAt: cursor.createdAt,
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      include: {
        actor: { select: { id: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });

    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return {
      items: page.map((row) => this.toView(row)),
      nextCursor,
    };
  }

  async unreadCount(userId: string): Promise<{ count: number }> {
    const count = await this.prisma.notification.count({
      where: { userId, readAt: null },
    });
    return { count };
  }

  async markRead(
    userId: string,
    id: string,
  ): Promise<NotificationView> {
    const existing = await this.prisma.notification.findFirst({
      where: { id, userId },
      include: { actor: { select: { id: true, name: true } } },
    });
    if (!existing) {
      throw new NotFoundException('Notification not found');
    }

    if (existing.readAt) {
      return this.toView(existing);
    }

    const updated = await this.prisma.notification.update({
      where: { id },
      data: { readAt: new Date() },
      include: { actor: { select: { id: true, name: true } } },
    });
    return this.toView(updated);
  }

  async markAllRead(userId: string): Promise<{ ok: true }> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }

  async notifyNearbyHelpRequest(input: {
    helpRequestId: string;
    authorId: string;
    authorName: string;
    title: string;
    latitude: number;
    longitude: number;
  }): Promise<void> {
    try {
      const blocked = await this.prisma.userBlock.findMany({
        where: {
          OR: [
            { blockerId: input.authorId },
            { blockedId: input.authorId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      const excluded = new Set<string>([input.authorId]);
      for (const row of blocked) {
        excluded.add(row.blockerId);
        excluded.add(row.blockedId);
      }

      const rows = await this.prisma.$queryRaw<
        Array<{ id: string; distance_km: number }>
      >`
        SELECT
          nearby.id,
          nearby.distance_km
        FROM (
          SELECT
            u.id,
            u."notifyNearbyPosts",
            (
              6371 * acos(
                LEAST(
                  1.0,
                  GREATEST(
                    -1.0,
                    cos(radians(${input.latitude})) * cos(radians(loc.latitude)) *
                    cos(radians(loc.longitude) - radians(${input.longitude})) +
                    sin(radians(${input.latitude})) * sin(radians(loc.latitude))
                  )
                )
              )
            ) AS distance_km
          FROM "User" u
          INNER JOIN "Location" loc ON loc.id = u."locationId"
        ) AS nearby
        WHERE nearby.distance_km <= ${NEARBY_RADIUS_KM}
          AND nearby."notifyNearbyPosts" = true
        ORDER BY nearby.distance_km ASC
        LIMIT ${NEARBY_FANOUT_CAP + excluded.size}
      `;

      const recipientIds = rows
        .map((row) => row.id)
        .filter((id) => !excluded.has(id))
        .slice(0, NEARBY_FANOUT_CAP);

      if (recipientIds.length === 0) return;

      await this.prisma.notification.createMany({
        data: recipientIds.map((userId) => ({
          userId,
          type: NotificationType.NEARBY_HELP_REQUEST,
          title: 'New help nearby',
          body: `${input.authorName} posted “${input.title}” near you.`,
          helpRequestId: input.helpRequestId,
          actorId: input.authorId,
        })),
      });
    } catch (err) {
      this.logger.error(
        `Failed nearby fan-out for ${input.helpRequestId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async notifyOfferReceived(input: {
    authorId: string;
    helperId: string;
    helperName: string;
    helpRequestId: string;
    postTitle: string;
  }): Promise<void> {
    try {
      const author = await this.prisma.user.findUnique({
        where: { id: input.authorId },
        select: { notifyOffers: true },
      });
      if (!author?.notifyOffers) return;

      await this.prisma.notification.create({
        data: {
          userId: input.authorId,
          type: NotificationType.OFFER_RECEIVED,
          title: 'New help offer',
          body: `${input.helperName} offered help on “${input.postTitle}”.`,
          helpRequestId: input.helpRequestId,
          actorId: input.helperId,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return;
      }
      this.logger.error(
        `Failed OFFER_RECEIVED for ${input.helpRequestId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async notifyOfferAccepted(input: {
    helperId: string;
    authorId: string;
    authorName: string;
    helpRequestId: string;
    postTitle: string;
  }): Promise<void> {
    try {
      const helper = await this.prisma.user.findUnique({
        where: { id: input.helperId },
        select: { notifyOffers: true },
      });
      if (!helper?.notifyOffers) return;

      await this.prisma.notification.create({
        data: {
          userId: input.helperId,
          type: NotificationType.OFFER_ACCEPTED,
          title: 'Offer accepted',
          body: `${input.authorName} accepted your offer on “${input.postTitle}”.`,
          helpRequestId: input.helpRequestId,
          actorId: input.authorId,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return;
      }
      this.logger.error(
        `Failed OFFER_ACCEPTED for ${input.helpRequestId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async notifyFeedbackReceived(input: {
    helperId: string;
    authorId: string;
    authorName: string;
    helpRequestId: string;
    postTitle: string;
    rating: number;
  }): Promise<void> {
    try {
      await this.prisma.notification.create({
        data: {
          userId: input.helperId,
          type: NotificationType.FEEDBACK_RECEIVED,
          title: 'New feedback',
          body: `${input.authorName} rated you ${input.rating}/5 for “${input.postTitle}”.`,
          helpRequestId: input.helpRequestId,
          actorId: input.authorId,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return;
      }
      this.logger.error(
        `Failed FEEDBACK_RECEIVED for ${input.helpRequestId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  private toView(row: {
    id: string;
    type: NotificationType;
    title: string;
    body: string;
    helpRequestId: string | null;
    actorId: string | null;
    readAt: Date | null;
    createdAt: Date;
    actor?: { id: string; name: string } | null;
  }): NotificationView {
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      helpRequestId: row.helpRequestId,
      actorId: row.actorId,
      actorName: row.actor?.name ?? null,
      readAt: row.readAt,
      createdAt: row.createdAt,
      cursor: this.encodeCursor(row.createdAt, row.id),
    };
  }

  private encodeCursor(createdAt: Date, id: string): string {
    return Buffer.from(
      JSON.stringify({ createdAt: createdAt.toISOString(), id }),
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(
    value?: string,
  ): { createdAt: Date; id: string } | null {
    if (!value?.trim()) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(value, 'base64url').toString('utf8'),
      ) as { createdAt?: string; id?: string };
      if (!parsed.createdAt || !parsed.id) return null;
      const createdAt = new Date(parsed.createdAt);
      if (Number.isNaN(createdAt.getTime())) return null;
      return { createdAt, id: parsed.id };
    } catch {
      throw new BadRequestException('Invalid cursor');
    }
  }
}
