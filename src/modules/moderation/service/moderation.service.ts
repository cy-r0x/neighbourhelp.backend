import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ModerationDecision,
  OfferStatus,
  ReportStatus,
  RequestStatus,
} from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  ModerationActionResult,
  ModerationQueueItem,
  ModerationQueuePage,
} from '../types/moderation.types.js';

const REVIEWABLE: RequestStatus[] = [
  RequestStatus.OPEN,
  RequestStatus.HELP_OFFERED,
  RequestStatus.IN_PROGRESS,
  RequestStatus.UNDER_REVIEW,
];

@Injectable()
export class ModerationService {
  constructor(private readonly prisma: PrismaService) {}

  async listQueue(
    options: { cursor?: string; limit?: number } = {},
  ): Promise<ModerationQueuePage> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const pendingGroups = await this.prisma.report.groupBy({
      by: ['helpRequestId'],
      where: { status: ReportStatus.PENDING },
      _count: { _all: true },
      _max: { createdAt: true },
    });

    if (pendingGroups.length === 0) {
      return { items: [], nextCursor: null };
    }

    const countById = new Map(
      pendingGroups.map((row) => [row.helpRequestId, row._count._all]),
    );
    const latestById = new Map(
      pendingGroups.map((row) => [
        row.helpRequestId,
        row._max.createdAt ?? new Date(0),
      ]),
    );

    const ids = pendingGroups.map((row) => row.helpRequestId);
    const posts = await this.prisma.helpRequest.findMany({
      where: { id: { in: ids } },
      include: {
        author: { select: { id: true, name: true } },
        reports: {
          where: { status: ReportStatus.PENDING },
          orderBy: { createdAt: 'desc' },
          include: {
            reporter: { select: { id: true, name: true } },
          },
        },
      },
    });

    const sorted = posts
      .map((post) => {
        const latest = latestById.get(post.id) ?? post.updatedAt;
        return { post, latest };
      })
      .sort((a, b) => {
        const time = b.latest.getTime() - a.latest.getTime();
        if (time !== 0) return time;
        return b.post.id.localeCompare(a.post.id);
      })
      .filter(({ post, latest }) => {
        if (!cursor) return true;
        if (latest.getTime() < cursor.createdAt.getTime()) return true;
        if (
          latest.getTime() === cursor.createdAt.getTime() &&
          post.id < cursor.id
        ) {
          return true;
        }
        return false;
      });

    const page = sorted.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      sorted.length > take && last
        ? this.encodeCursor(last.latest, last.post.id)
        : null;

    const items: ModerationQueueItem[] = page.map(({ post }) => ({
      id: post.id,
      title: post.title,
      description: post.description,
      category: post.category,
      urgency: post.urgency,
      status: post.status,
      isEmergency: post.isEmergency,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      pendingReportCount: countById.get(post.id) ?? post.reports.length,
      author: post.author,
      reports: post.reports.map((report) => ({
        id: report.id,
        reason: report.reason,
        details: report.details,
        status: report.status,
        createdAt: report.createdAt,
        reporter: report.reporter,
      })),
      cursor: this.encodeCursor(
        latestById.get(post.id) ?? post.updatedAt,
        post.id,
      ),
    }));

    return { items, nextCursor };
  }

  async dismiss(
    actorId: string,
    helpRequestId: string,
    note?: string,
  ): Promise<ModerationActionResult> {
    return this.resolve(actorId, helpRequestId, ModerationDecision.DISMISS, note);
  }

  async remove(
    actorId: string,
    helpRequestId: string,
    note?: string,
  ): Promise<ModerationActionResult> {
    return this.resolve(actorId, helpRequestId, ModerationDecision.REMOVE, note);
  }

  private async resolve(
    actorId: string,
    helpRequestId: string,
    decision: ModerationDecision,
    noteRaw?: string,
  ): Promise<ModerationActionResult> {
    const note = noteRaw?.trim().slice(0, 500) || null;

    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: {
        id: true,
        status: true,
        statusBeforeReview: true,
        _count: {
          select: {
            reports: { where: { status: ReportStatus.PENDING } },
          },
        },
      },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post._count.reports === 0) {
      throw new BadRequestException('No pending reports for this post');
    }

    const reportStatus =
      decision === ModerationDecision.DISMISS
        ? ReportStatus.DISMISSED
        : ReportStatus.ACTIONED;

    const nextStatus =
      decision === ModerationDecision.DISMISS
        ? post.statusBeforeReview &&
          post.statusBeforeReview !== RequestStatus.UNDER_REVIEW
          ? post.statusBeforeReview
          : RequestStatus.OPEN
        : RequestStatus.CANCELLED;

    await this.prisma.$transaction(async (tx) => {
      await tx.report.updateMany({
        where: {
          helpRequestId,
          status: ReportStatus.PENDING,
        },
        data: {
          status: reportStatus,
          resolvedAt: new Date(),
        },
      });

      if (decision === ModerationDecision.REMOVE) {
        await tx.helpOffer.updateMany({
          where: {
            helpRequestId,
            status: { in: [OfferStatus.PENDING, OfferStatus.ACCEPTED] },
          },
          data: { status: OfferStatus.DENIED },
        });
      }

      await tx.helpRequest.update({
        where: { id: helpRequestId },
        data: {
          status: nextStatus,
          statusBeforeReview: null,
        },
      });

      await tx.moderationAudit.create({
        data: {
          helpRequestId,
          actorId,
          decision,
          note,
        },
      });
    });

    return {
      helpRequestId,
      status: nextStatus,
      decision,
    };
  }

  /** Used by help-request report flow. */
  async markUnderReview(helpRequestId: string): Promise<void> {
    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: {
        id: true,
        status: true,
        statusBeforeReview: true,
      },
    });
    if (!post) return;
    if (!REVIEWABLE.includes(post.status)) return;
    if (post.status === RequestStatus.UNDER_REVIEW) return;

    await this.prisma.helpRequest.update({
      where: { id: helpRequestId },
      data: {
        statusBeforeReview: post.statusBeforeReview ?? post.status,
        status: RequestStatus.UNDER_REVIEW,
      },
    });

    if (
      post.status === RequestStatus.OPEN ||
      post.status === RequestStatus.HELP_OFFERED
    ) {
      await this.prisma.helpOffer.updateMany({
        where: { helpRequestId, status: OfferStatus.PENDING },
        data: { status: OfferStatus.DENIED },
      });
    }
  }

  private encodeCursor(createdAt: Date, id: string): string {
    return Buffer.from(
      JSON.stringify({ createdAt: createdAt.toISOString(), id }),
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(
    cursor?: string,
  ): { createdAt: Date; id: string } | null {
    if (!cursor) return null;
    try {
      const raw = JSON.parse(
        Buffer.from(cursor, 'base64url').toString('utf8'),
      ) as { createdAt?: string; id?: string };
      if (!raw.createdAt || !raw.id) {
        throw new BadRequestException('Invalid cursor');
      }
      const createdAt = new Date(raw.createdAt);
      if (Number.isNaN(createdAt.getTime())) {
        throw new BadRequestException('Invalid cursor');
      }
      return { createdAt, id: raw.id };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Invalid cursor');
    }
  }
}
