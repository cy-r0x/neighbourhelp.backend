import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OfferStatus,
  RequestStatus,
} from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  HelpOfferView,
  OfferEnrichment,
  OfferSummaryView,
} from '../types/help-offer.types.js';

const CLOSED_FOR_OFFERS: RequestStatus[] = [
  RequestStatus.IN_PROGRESS,
  RequestStatus.RESOLVED,
  RequestStatus.CANCELLED,
  RequestStatus.UNDER_REVIEW,
  RequestStatus.ESCALATED,
];

@Injectable()
export class HelpOfferService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    helperId: string,
    helpRequestId: string,
  ): Promise<HelpOfferView> {
    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: { id: true, title: true, status: true, authorId: true },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post.authorId === helperId) {
      throw new BadRequestException('You cannot offer help on your own post');
    }
    if (CLOSED_FOR_OFFERS.includes(post.status)) {
      throw new BadRequestException('This request is not open for offers');
    }

    const blocked = await this.prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: post.authorId, blockedId: helperId },
          { blockerId: helperId, blockedId: post.authorId },
        ],
      },
      select: { id: true },
    });
    if (blocked) {
      throw new ForbiddenException('Cannot offer help due to a block');
    }

    const helper = await this.prisma.user.findUnique({
      where: { id: helperId },
      select: { id: true, name: true },
    });
    if (!helper) {
      throw new NotFoundException('User not found');
    }

    const existing = await this.prisma.helpOffer.findUnique({
      where: {
        helpRequestId_helperId: { helpRequestId, helperId },
      },
    });

    if (existing?.status === OfferStatus.PENDING) {
      return this.toOfferView(existing, helper, post);
    }
    if (existing?.status === OfferStatus.ACCEPTED) {
      throw new BadRequestException('Your offer was already accepted');
    }

    const offer = await this.prisma.$transaction(async (tx) => {
      const upserted = existing
        ? await tx.helpOffer.update({
            where: { id: existing.id },
            data: { status: OfferStatus.PENDING },
          })
        : await tx.helpOffer.create({
            data: {
              helpRequestId,
              helperId,
              status: OfferStatus.PENDING,
            },
          });

      if (post.status === RequestStatus.OPEN) {
        await tx.helpRequest.update({
          where: { id: helpRequestId },
          data: { status: RequestStatus.HELP_OFFERED },
        });
      }

      return upserted;
    });

    return this.toOfferView(offer, helper, {
      ...post,
      status:
        post.status === RequestStatus.OPEN
          ? RequestStatus.HELP_OFFERED
          : post.status,
    });
  }

  async listForPost(
    authorId: string,
    helpRequestId: string,
  ): Promise<HelpOfferView[]> {
    const post = await this.requireAuthorPost(authorId, helpRequestId);
    const offers = await this.prisma.helpOffer.findMany({
      where: { helpRequestId },
      include: { helper: { select: { id: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }],
    });
    return offers.map((offer) =>
      this.toOfferView(offer, offer.helper, post),
    );
  }

  async listReceived(
    authorId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: HelpOfferView[]; nextCursor: string | null }> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.helpOffer.findMany({
      where: {
        helpRequest: { authorId },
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
        helper: { select: { id: true, name: true } },
        helpRequest: {
          select: { id: true, title: true, status: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });

    const page = rows.slice(0, take);
    const next =
      rows.length > take
        ? this.encodeCursor(page[page.length - 1]!)
        : null;

    return {
      items: page.map((row) =>
        this.toOfferView(row, row.helper, row.helpRequest),
      ),
      nextCursor: next,
    };
  }

  async listFromPeer(
    authorId: string,
    peerId: string,
  ): Promise<HelpOfferView[]> {
    const peer = String(peerId ?? '').trim();
    if (!peer) {
      throw new BadRequestException('peerId is required');
    }

    const rows = await this.prisma.helpOffer.findMany({
      where: {
        helperId: peer,
        helpRequest: { authorId },
      },
      include: {
        helper: { select: { id: true, name: true } },
        helpRequest: {
          select: { id: true, title: true, status: true },
        },
      },
      orderBy: [
        { status: 'asc' },
        { createdAt: 'desc' },
      ],
    });

    // PENDING first visually: Prisma enum order may not match; sort in memory
    const rank: Record<OfferStatus, number> = {
      [OfferStatus.PENDING]: 0,
      [OfferStatus.ACCEPTED]: 1,
      [OfferStatus.DENIED]: 2,
      [OfferStatus.WITHDRAWN]: 3,
    };
    rows.sort(
      (a, b) =>
        rank[a.status] - rank[b.status] ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );

    return rows.map((row) =>
      this.toOfferView(row, row.helper, row.helpRequest),
    );
  }

  async accept(
    authorId: string,
    helpRequestId: string,
    offerId: string,
  ): Promise<HelpOfferView> {
    const post = await this.requireAuthorPost(authorId, helpRequestId);
    if (
      post.status !== RequestStatus.OPEN &&
      post.status !== RequestStatus.HELP_OFFERED
    ) {
      throw new BadRequestException('This request cannot accept offers now');
    }

    const offer = await this.prisma.helpOffer.findFirst({
      where: { id: offerId, helpRequestId },
      include: { helper: { select: { id: true, name: true } } },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new BadRequestException('Only pending offers can be accepted');
    }

    const existingAccepted = await this.prisma.helpOffer.findFirst({
      where: {
        helpRequestId,
        status: OfferStatus.ACCEPTED,
      },
      select: { id: true },
    });
    if (existingAccepted) {
      throw new BadRequestException('An offer was already accepted');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const accepted = await tx.helpOffer.update({
        where: { id: offer.id },
        data: { status: OfferStatus.ACCEPTED },
        include: { helper: { select: { id: true, name: true } } },
      });

      await tx.helpOffer.updateMany({
        where: {
          helpRequestId,
          status: OfferStatus.PENDING,
          id: { not: offer.id },
        },
        data: { status: OfferStatus.DENIED },
      });

      if (post.status === RequestStatus.OPEN) {
        await tx.helpRequest.update({
          where: { id: helpRequestId },
          data: { status: RequestStatus.HELP_OFFERED },
        });
      }

      return accepted;
    });

    return this.toOfferView(updated, updated.helper, {
      ...post,
      status:
        post.status === RequestStatus.OPEN
          ? RequestStatus.HELP_OFFERED
          : post.status,
    });
  }

  async deny(
    authorId: string,
    helpRequestId: string,
    offerId: string,
  ): Promise<HelpOfferView> {
    const post = await this.requireAuthorPost(authorId, helpRequestId);
    const offer = await this.prisma.helpOffer.findFirst({
      where: { id: offerId, helpRequestId },
      include: { helper: { select: { id: true, name: true } } },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new BadRequestException('Only pending offers can be denied');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const denied = await tx.helpOffer.update({
        where: { id: offer.id },
        data: { status: OfferStatus.DENIED },
        include: { helper: { select: { id: true, name: true } } },
      });

      const remaining = await tx.helpOffer.count({
        where: {
          helpRequestId,
          status: { in: [OfferStatus.PENDING, OfferStatus.ACCEPTED] },
        },
      });

      if (remaining === 0 && post.status === RequestStatus.HELP_OFFERED) {
        await tx.helpRequest.update({
          where: { id: helpRequestId },
          data: { status: RequestStatus.OPEN },
        });
      }

      return { denied, reverted: remaining === 0 };
    });

    return this.toOfferView(updated.denied, updated.denied.helper, {
      ...post,
      status:
        updated.reverted && post.status === RequestStatus.HELP_OFFERED
          ? RequestStatus.OPEN
          : post.status,
    });
  }

  async onMyWay(
    helperId: string,
    helpRequestId: string,
    offerId: string,
  ): Promise<{ ok: true; status: RequestStatus }> {
    const offer = await this.prisma.helpOffer.findFirst({
      where: { id: offerId, helpRequestId, helperId },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (offer.status !== OfferStatus.ACCEPTED) {
      throw new BadRequestException('Only an accepted offer can go on the way');
    }

    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: { id: true, status: true },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (
      post.status !== RequestStatus.HELP_OFFERED &&
      post.status !== RequestStatus.OPEN
    ) {
      throw new BadRequestException('Request cannot move to in progress');
    }

    await this.prisma.helpRequest.update({
      where: { id: helpRequestId },
      data: { status: RequestStatus.IN_PROGRESS },
    });

    return { ok: true, status: RequestStatus.IN_PROGRESS };
  }

  async withdraw(
    helperId: string,
    helpRequestId: string,
  ): Promise<{ ok: true }> {
    const offer = await this.prisma.helpOffer.findUnique({
      where: {
        helpRequestId_helperId: { helpRequestId, helperId },
      },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new BadRequestException('Only pending offers can be withdrawn');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.helpOffer.update({
        where: { id: offer.id },
        data: { status: OfferStatus.WITHDRAWN },
      });

      const post = await tx.helpRequest.findUnique({
        where: { id: helpRequestId },
        select: { status: true },
      });
      if (!post) return;

      const remaining = await tx.helpOffer.count({
        where: {
          helpRequestId,
          status: { in: [OfferStatus.PENDING, OfferStatus.ACCEPTED] },
        },
      });

      if (remaining === 0 && post.status === RequestStatus.HELP_OFFERED) {
        await tx.helpRequest.update({
          where: { id: helpRequestId },
          data: { status: RequestStatus.OPEN },
        });
      }
    });

    return { ok: true };
  }

  async enrichForViewer(
    viewerId: string,
    helpRequestIds: string[],
  ): Promise<Map<string, OfferEnrichment>> {
    const result = new Map<string, OfferEnrichment>();
    for (const id of helpRequestIds) {
      result.set(id, {
        offerCount: 0,
        myOffer: null,
        acceptedOffer: null,
      });
    }
    if (helpRequestIds.length === 0) return result;

    const offers = await this.prisma.helpOffer.findMany({
      where: {
        helpRequestId: { in: helpRequestIds },
        status: {
          in: [
            OfferStatus.PENDING,
            OfferStatus.ACCEPTED,
            OfferStatus.DENIED,
            OfferStatus.WITHDRAWN,
          ],
        },
      },
      include: {
        helper: { select: { id: true, name: true } },
      },
    });

    for (const offer of offers) {
      const current = result.get(offer.helpRequestId) ?? {
        offerCount: 0,
        myOffer: null,
        acceptedOffer: null,
      };

      if (offer.status === OfferStatus.PENDING) {
        current.offerCount += 1;
      }

      if (offer.helperId === viewerId) {
        current.myOffer = {
          id: offer.id,
          status: offer.status,
          helperId: offer.helperId,
        };
      }

      if (offer.status === OfferStatus.ACCEPTED) {
        current.acceptedOffer = {
          id: offer.id,
          status: offer.status,
          helperId: offer.helperId,
          helperName: offer.helper.name,
        };
      }

      result.set(offer.helpRequestId, current);
    }

    return result;
  }

  private async requireAuthorPost(authorId: string, helpRequestId: string) {
    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: { id: true, title: true, status: true, authorId: true },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post.authorId !== authorId) {
      throw new ForbiddenException('Only the author can manage offers');
    }
    return post;
  }

  private toOfferView(
    offer: {
      id: string;
      helpRequestId: string;
      status: OfferStatus;
      createdAt: Date;
      updatedAt: Date;
    },
    helper: { id: string; name: string },
    post: { id: string; title: string; status: RequestStatus },
  ): HelpOfferView {
    return {
      id: offer.id,
      helpRequestId: offer.helpRequestId,
      status: offer.status,
      helper: { id: helper.id, name: helper.name },
      post: {
        id: post.id,
        title: post.title,
        status: post.status,
      },
      createdAt: offer.createdAt,
      updatedAt: offer.updatedAt,
      cursor: this.encodeCursor(offer),
    };
  }

  private encodeCursor(row: { id: string; createdAt: Date }): string {
    return Buffer.from(
      JSON.stringify({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
      }),
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(
    raw?: string,
  ): { id: string; createdAt: Date } | null {
    if (!raw?.trim()) return null;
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

export type { OfferSummaryView };
