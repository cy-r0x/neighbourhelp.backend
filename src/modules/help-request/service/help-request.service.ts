import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HelpCategory,
  MediaKind,
  OfferStatus,
  Prisma,
  ReportReason,
  RequestStatus,
  Urgency,
} from '../../../infra/prisma/generated/client.js';
import { MinioService } from '../../../infra/minio/minio.service.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import { ModerationService } from '../../moderation/service/moderation.service.js';
import { NotificationService } from '../../notification/service/notification.service.js';
import { UserService } from '../../user/service/user.service.js';
import type {
  CreateHelpRequestDto,
  UpdateHelpRequestDto,
} from '../dto/help-request.dto.js';
import type {
  FeedbackEnrichment,
  FeedbackSummaryView,
} from '../types/help-offer.types.js';
import type {
  HelpRequestView,
  NearbyHelpRequestView,
} from '../types/help-request.types.js';
import { HelpOfferService } from './help-offer.service.js';

const IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const VIDEO_MIME = new Set(['video/mp4', 'video/webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 5;
const NEARBY_RADIUS_KM = 5;
const CREATE_RATE_LIMIT = 5;
const CREATE_RATE_WINDOW_MS = 60 * 60 * 1000;

@Injectable()
export class HelpRequestService {
  private readonly publicBaseUrl: string;
  private readonly bucket: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly minio: MinioService,
    private readonly helpOfferService: HelpOfferService,
    private readonly userService: UserService,
    private readonly notificationService: NotificationService,
    private readonly moderationService: ModerationService,
    config: ConfigService,
  ) {
    this.bucket = config.get<string>('MINIO_BUCKET') ?? 'neighbourhelp';
    this.publicBaseUrl = (
      config.get<string>('MINIO_PUBLIC_URL') ?? 'http://localhost:9000'
    ).replace(/\/$/, '');
  }

  async listNearby(
    viewerId: string,
    options: {
      cursor?: string;
      limit?: number;
      category?: string;
      urgency?: string;
      status?: string;
      radiusKm?: number;
    } = {},
  ): Promise<{
    items: NearbyHelpRequestView[];
    nextCursor: string | null;
    viewerLocation: { latitude: number; longitude: number };
  }> {
    const viewer = await this.prisma.user.findUnique({
      where: { id: viewerId },
      include: { location: true },
    });
    if (!viewer) {
      throw new NotFoundException('User not found');
    }

    const take = Math.min(Math.max(options.limit ?? 10, 1), 50);
    const cursor = this.decodeCursor(options.cursor);
    const viewerLat = viewer.location.latitude;
    const viewerLng = viewer.location.longitude;
    const radiusKm = this.parseRadiusKm(options.radiusKm);
    const category = this.parseOptionalEnum(
      options.category,
      HelpCategory,
      'category',
    );
    const urgency = this.parseOptionalEnum(
      options.urgency,
      Urgency,
      'urgency',
    );
    const statusRaw = String(options.status ?? '')
      .trim()
      .toUpperCase();
    const includeAllStatuses = statusRaw === 'ALL';
    const status = includeAllStatuses
      ? undefined
      : this.parseOptionalEnum(options.status, RequestStatus, 'status');

    const blocked = await this.prisma.userBlock.findMany({
      where: { blockerId: viewerId },
      select: { blockedId: true },
    });
    const blockedIds = blocked.map((row) => row.blockedId);

    const cursorSql = cursor
      ? Prisma.sql`
          AND (
            nearby."createdAt" < ${cursor.createdAt}
            OR (
              nearby."createdAt" = ${cursor.createdAt}
              AND nearby.id < ${cursor.id}
            )
          )
        `
      : Prisma.empty;

    const categorySql = category
      ? Prisma.sql`AND nearby.category = ${category}::"HelpCategory"`
      : Prisma.empty;
    const urgencySql = urgency
      ? Prisma.sql`AND nearby.urgency = ${urgency}::"Urgency"`
      : Prisma.empty;
    const statusSql = status
      ? Prisma.sql`AND nearby.status = ${status}::"RequestStatus"`
      : includeAllStatuses
        ? Prisma.empty
        : Prisma.sql`AND nearby.status NOT IN ('CANCELLED'::"RequestStatus", 'RESOLVED'::"RequestStatus", 'UNDER_REVIEW'::"RequestStatus")`;
    const blockedSql =
      blockedIds.length > 0
        ? Prisma.sql`AND nearby."authorId" NOT IN (${Prisma.join(blockedIds)})`
        : Prisma.empty;

    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; distance_km: number; createdAt: Date }>
    >`
      SELECT
        nearby.id,
        nearby.distance_km,
        nearby."createdAt"
      FROM (
        SELECT
          hr.id,
          hr."createdAt",
          hr."authorId",
          hr.category,
          hr.urgency,
          hr.status,
          (
            6371 * acos(
              LEAST(
                1.0,
                GREATEST(
                  -1.0,
                  cos(radians(${viewerLat})) * cos(radians(loc.latitude)) *
                  cos(radians(loc.longitude) - radians(${viewerLng})) +
                  sin(radians(${viewerLat})) * sin(radians(loc.latitude))
                )
              )
            )
          ) AS distance_km
        FROM "HelpRequest" hr
        INNER JOIN "Location" loc ON loc.id = hr."locationId"
      ) AS nearby
      WHERE nearby.distance_km <= ${radiusKm}
      ${categorySql}
      ${urgencySql}
      ${statusSql}
      ${blockedSql}
      ${cursorSql}
      ORDER BY nearby."createdAt" DESC, nearby.id DESC
      LIMIT ${take + 1}
    `;

    const viewerLocation = {
      latitude: viewerLat,
      longitude: viewerLng,
    };

    const pageRows = rows.slice(0, take);
    const ids = pageRows.map((row) => row.id);
    if (ids.length === 0) {
      return { items: [], nextCursor: null, viewerLocation };
    }

    const distanceById = new Map(
      pageRows.map((row) => [row.id, Number(row.distance_km)]),
    );

    const fullRows = await this.prisma.helpRequest.findMany({
      where: { id: { in: ids } },
      include: {
        location: true,
        media: true,
        emergencySimulation: {
          select: { id: true, isTest: true, createdAt: true },
        },
        author: {
          select: { id: true, name: true },
        },
      },
    });

    const byId = new Map(fullRows.map((row) => [row.id, row]));
    const offerMap = await this.helpOfferService.enrichForViewer(
      viewerId,
      ids,
    );
    const feedbackMap = await this.enrichFeedbackForViewer(
      viewerId,
      fullRows,
      offerMap,
    );
    const authorMap = await this.userService.getAuthorViews(
      fullRows.map((row) => row.authorId),
    );
    const items = ids
      .map((id) => {
        const row = byId.get(id);
        if (!row) return null;
        const view = this.toView(
          row,
          offerMap.get(id),
          feedbackMap.get(id),
        );
        const author =
          authorMap.get(row.authorId) ??
          ({
            id: row.author.id,
            name: row.author.name,
            isVerified: false,
            ratingAvg: null,
            ratingCount: 0,
          } as const);
        return {
          ...view,
          distanceKm: Number((distanceById.get(id) ?? 0).toFixed(2)),
          author,
          cursor: this.encodeCursor(row.createdAt, row.id),
        } satisfies NearbyHelpRequestView;
      })
      .filter((item): item is NearbyHelpRequestView => item !== null);

    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return { items, nextCursor, viewerLocation };
  }

  async listMine(
    authorId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: HelpRequestView[]; nextCursor: string | null }> {
    const take = Math.min(Math.max(options.limit ?? 10, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.helpRequest.findMany({
      where: {
        authorId,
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
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      include: {
        location: true,
        media: true,
        emergencySimulation: {
          select: { id: true, isTest: true, createdAt: true },
        },
      },
    });

    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    const ids = page.map((row) => row.id);
    const offerMap = await this.helpOfferService.enrichForViewer(
      authorId,
      ids,
    );
    const feedbackMap = await this.enrichFeedbackForViewer(
      authorId,
      page,
      offerMap,
    );

    return {
      items: page.map((row) =>
        this.toView(row, offerMap.get(row.id), feedbackMap.get(row.id)),
      ),
      nextCursor,
    };
  }

  async create(
    authorId: string,
    raw: Record<string, string | undefined>,
    files: Express.Multer.File[],
  ): Promise<HelpRequestView> {
    const dto = this.parseCreateDto(raw);
    this.assertFiles(files);
    await this.assertCreateRateLimit(authorId);

    const author = await this.prisma.user.findUnique({
      where: { id: authorId },
      select: { id: true, name: true },
    });
    if (!author) {
      throw new NotFoundException('User not found');
    }

    const uploaded = await Promise.all(
      files.map((file) =>
        this.minio.uploadObject({
          buffer: file.buffer,
          mimeType: file.mimetype,
          folder: `help-requests/${authorId}`,
          originalName: file.originalname || 'upload.bin',
        }),
      ),
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const location = await tx.location.create({
        data: {
          latitude: dto.latitude,
          longitude: dto.longitude,
          label: dto.label,
        },
      });

      return tx.helpRequest.create({
        data: {
          title: dto.title,
          description: dto.description,
          category: dto.category,
          urgency: dto.urgency,
          isEmergency: dto.isEmergency,
          authorId,
          locationId: location.id,
          media: {
            create: uploaded.map((item, index) => ({
              objectKey: item.objectKey,
              mimeType: item.mimeType,
              kind: this.mediaKind(files[index]!.mimetype),
              sizeBytes: item.sizeBytes,
            })),
          },
        },
        include: {
          location: true,
          media: true,
          emergencySimulation: {
            select: { id: true, isTest: true, createdAt: true },
          },
        },
      });
    });

    void this.notificationService.notifyNearbyHelpRequest({
      helpRequestId: created.id,
      authorId,
      authorName: author.name,
      title: created.title,
      latitude: created.location.latitude,
      longitude: created.location.longitude,
    });

    return this.toView(created);
  }

  private async assertCreateRateLimit(authorId: string) {
    const since = new Date(Date.now() - CREATE_RATE_WINDOW_MS);
    const recent = await this.prisma.helpRequest.count({
      where: {
        authorId,
        createdAt: { gte: since },
      },
    });
    if (recent >= CREATE_RATE_LIMIT) {
      throw new BadRequestException(
        `You can create at most ${CREATE_RATE_LIMIT} help requests per hour`,
      );
    }
  }

  async update(
    authorId: string,
    id: string,
    raw: Record<string, unknown>,
  ): Promise<HelpRequestView> {
    const existing = await this.prisma.helpRequest.findUnique({
      where: { id },
      include: { location: true, media: true },
    });
    if (!existing) {
      throw new NotFoundException('Help request not found');
    }
    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only edit your own posts');
    }

    const dto = this.parseUpdateDto(raw);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.location.update({
        where: { id: existing.locationId },
        data: {
          latitude: dto.latitude,
          longitude: dto.longitude,
        },
      });

      return tx.helpRequest.update({
        where: { id },
        data: {
          title: dto.title,
          description: dto.description,
          category: dto.category,
          urgency: dto.urgency,
          isEmergency: dto.isEmergency,
        },
        include: {
          location: true,
          media: true,
          emergencySimulation: {
            select: { id: true, isTest: true, createdAt: true },
          },
        },
      });
    });

    return this.toView(updated);
  }

  async resolve(authorId: string, id: string): Promise<HelpRequestView> {
    const existing = await this.requireAuthorPost(authorId, id);
    if (existing.status !== RequestStatus.IN_PROGRESS) {
      throw new BadRequestException(
        'Only in-progress requests can be marked resolved',
      );
    }

    const updated = await this.prisma.helpRequest.update({
      where: { id },
      data: { status: RequestStatus.RESOLVED },
      include: {
        location: true,
        media: true,
        emergencySimulation: {
          select: { id: true, isTest: true, createdAt: true },
        },
      },
    });

    return this.toEnrichedView(authorId, updated);
  }

  async cancel(authorId: string, id: string): Promise<HelpRequestView> {
    const existing = await this.requireAuthorPost(authorId, id);
    const cancellable: RequestStatus[] = [
      RequestStatus.OPEN,
      RequestStatus.HELP_OFFERED,
      RequestStatus.IN_PROGRESS,
    ];
    if (!cancellable.includes(existing.status)) {
      throw new BadRequestException('This request cannot be cancelled');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (
        existing.status === RequestStatus.OPEN ||
        existing.status === RequestStatus.HELP_OFFERED
      ) {
        await tx.helpOffer.updateMany({
          where: { helpRequestId: id, status: OfferStatus.PENDING },
          data: { status: OfferStatus.DENIED },
        });
      }

      return tx.helpRequest.update({
        where: { id },
        data: { status: RequestStatus.CANCELLED },
        include: {
          location: true,
          media: true,
          emergencySimulation: {
            select: { id: true, isTest: true, createdAt: true },
          },
        },
      });
    });

    return this.toEnrichedView(authorId, updated);
  }

  async submitEmergencyReport(
    authorId: string,
    id: string,
    raw: Record<string, unknown>,
  ): Promise<HelpRequestView> {
    const notesRaw = raw.notes != null ? String(raw.notes).trim() : '';
    if (notesRaw.length > 1000) {
      throw new BadRequestException('Notes must be at most 1000 characters');
    }
    const notes = notesRaw || null;

    const existing = await this.prisma.helpRequest.findUnique({
      where: { id },
      select: {
        id: true,
        authorId: true,
        status: true,
        isEmergency: true,
        emergencySimulation: { select: { id: true } },
      },
    });
    if (!existing) {
      throw new NotFoundException('Help request not found');
    }
    if (existing.authorId !== authorId) {
      throw new ForbiddenException(
        'Only the author can file an emergency report',
      );
    }
    if (!existing.isEmergency) {
      throw new BadRequestException(
        'Only emergency-flagged requests can file a simulated report',
      );
    }
    if (existing.emergencySimulation) {
      throw new BadRequestException('A simulated report was already filed');
    }
    if (
      existing.status === RequestStatus.ESCALATED ||
      existing.status === RequestStatus.CANCELLED ||
      existing.status === RequestStatus.RESOLVED
    ) {
      throw new BadRequestException(
        'This request cannot be escalated',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (
        existing.status === RequestStatus.OPEN ||
        existing.status === RequestStatus.HELP_OFFERED
      ) {
        await tx.helpOffer.updateMany({
          where: { helpRequestId: id, status: OfferStatus.PENDING },
          data: { status: OfferStatus.DENIED },
        });
      }

      await tx.emergencySimulation.create({
        data: {
          helpRequestId: id,
          reporterId: authorId,
          notes,
          isTest: true,
        },
      });

      return tx.helpRequest.update({
        where: { id },
        data: { status: RequestStatus.ESCALATED },
        include: {
          location: true,
          media: true,
          emergencySimulation: {
            select: { id: true, isTest: true, createdAt: true },
          },
        },
      });
    });

    return this.toEnrichedView(authorId, updated);
  }

  async submitFeedback(
    authorId: string,
    id: string,
    raw: Record<string, unknown>,
  ): Promise<HelpRequestView> {
    const rating = Number(raw.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new BadRequestException('Rating must be an integer from 1 to 5');
    }
    const commentRaw = raw.comment != null ? String(raw.comment).trim() : '';
    if (commentRaw.length > 500) {
      throw new BadRequestException('Comment must be at most 500 characters');
    }
    const comment = commentRaw || null;

    const post = await this.prisma.helpRequest.findUnique({
      where: { id },
      include: {
        location: true,
        media: true,
        emergencySimulation: {
          select: { id: true, isTest: true, createdAt: true },
        },
      },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post.authorId !== authorId) {
      throw new ForbiddenException('Only the author can leave feedback');
    }
    if (post.status !== RequestStatus.RESOLVED) {
      throw new BadRequestException(
        'Feedback is only allowed on resolved requests',
      );
    }

    const accepted = await this.prisma.helpOffer.findFirst({
      where: { helpRequestId: id, status: OfferStatus.ACCEPTED },
      select: { helperId: true },
    });
    if (!accepted) {
      throw new BadRequestException('No accepted helper to rate');
    }

    const existing = await this.prisma.feedback.findUnique({
      where: { helpRequestId: id },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException('Feedback was already submitted');
    }

    await this.prisma.feedback.create({
      data: {
        helpRequestId: id,
        fromUserId: authorId,
        toUserId: accepted.helperId,
        rating,
        comment,
      },
    });

    const author = await this.prisma.user.findUnique({
      where: { id: authorId },
      select: { name: true },
    });
    void this.notificationService.notifyFeedbackReceived({
      helperId: accepted.helperId,
      authorId,
      authorName: author?.name ?? 'Neighbour',
      helpRequestId: id,
      postTitle: post.title,
      rating,
    });

    return this.toEnrichedView(authorId, post);
  }

  private async requireAuthorPost(authorId: string, id: string) {
    const existing = await this.prisma.helpRequest.findUnique({
      where: { id },
      select: { id: true, authorId: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException('Help request not found');
    }
    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only update your own posts');
    }
    return existing;
  }

  async report(
    reporterId: string,
    helpRequestId: string,
    raw: Record<string, unknown>,
  ): Promise<{ ok: true }> {
    const reasonRaw = String(raw.reason ?? '')
      .trim()
      .toUpperCase();
    const details = raw.details
      ? String(raw.details).trim().slice(0, 500) || undefined
      : undefined;

    if (
      !Object.values(ReportReason).includes(reasonRaw as ReportReason)
    ) {
      throw new BadRequestException('Invalid report reason');
    }

    const post = await this.prisma.helpRequest.findUnique({
      where: { id: helpRequestId },
      select: { id: true, authorId: true, status: true },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post.authorId === reporterId) {
      throw new BadRequestException('You cannot report your own post');
    }
    if (
      post.status === RequestStatus.CANCELLED ||
      post.status === RequestStatus.RESOLVED
    ) {
      throw new BadRequestException('This request cannot be reported');
    }

    const existing = await this.prisma.report.findUnique({
      where: {
        reporterId_helpRequestId: {
          reporterId,
          helpRequestId,
        },
      },
    });
    if (existing) {
      throw new BadRequestException('You already reported this post');
    }

    await this.prisma.report.create({
      data: {
        reason: reasonRaw as ReportReason,
        details,
        reporterId,
        helpRequestId,
      },
    });

    await this.moderationService.markUnderReview(helpRequestId);

    return { ok: true };
  }

  async remove(authorId: string, id: string): Promise<{ ok: true }> {
    const existing = await this.prisma.helpRequest.findUnique({
      where: { id },
      include: { media: true },
    });
    if (!existing) {
      throw new NotFoundException('Help request not found');
    }
    if (existing.authorId !== authorId) {
      throw new ForbiddenException('You can only delete your own posts');
    }

    await Promise.all(
      existing.media.map((item) => this.minio.deleteObject(item.objectKey)),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.helpRequest.delete({ where: { id } });

      const locationUsage = await tx.helpRequest.count({
        where: { locationId: existing.locationId },
      });
      const userOnLocation = await tx.user.count({
        where: { locationId: existing.locationId },
      });
      if (locationUsage === 0 && userOnLocation === 0) {
        await tx.location.delete({ where: { id: existing.locationId } });
      }
    });

    return { ok: true };
  }

  private parseUpdateDto(raw: Record<string, unknown>): UpdateHelpRequestDto {
    const title = String(raw.title ?? '').trim();
    const description = String(raw.description ?? '').trim();
    const category = String(raw.category ?? '')
      .trim()
      .toUpperCase();
    const urgency = String(raw.urgency ?? '')
      .trim()
      .toUpperCase();
    const latitude = Number(raw.latitude);
    const longitude = Number(raw.longitude);

    if (!title || !description) {
      throw new BadRequestException('Title and description are required');
    }
    if (title.length > 120) {
      throw new BadRequestException('Title must be at most 120 characters');
    }
    if (description.length > 5000) {
      throw new BadRequestException(
        'Description must be at most 5000 characters',
      );
    }
    if (!this.isHelpCategory(category)) {
      throw new BadRequestException('Invalid category');
    }
    if (!this.isUrgency(urgency)) {
      throw new BadRequestException('Invalid urgency');
    }
    if (
      Number.isNaN(latitude) ||
      Number.isNaN(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      throw new BadRequestException('Valid latitude and longitude are required');
    }

    return {
      title,
      description,
      category,
      urgency,
      latitude,
      longitude,
      isEmergency: this.parseBoolean(raw.isEmergency),
    };
  }

  private parseCreateDto(
    raw: Record<string, string | undefined>,
  ): CreateHelpRequestDto {
    const title = raw.title?.trim();
    const description = raw.description?.trim();
    const category = raw.category?.trim().toUpperCase();
    const urgency = raw.urgency?.trim().toUpperCase();
    const latitude = Number(raw.latitude);
    const longitude = Number(raw.longitude);
    const label = raw.label?.trim() || undefined;

    if (!title || !description) {
      throw new BadRequestException('Title and description are required');
    }
    if (title.length > 120) {
      throw new BadRequestException('Title must be at most 120 characters');
    }
    if (description.length > 5000) {
      throw new BadRequestException(
        'Description must be at most 5000 characters',
      );
    }
    if (!this.isHelpCategory(category)) {
      throw new BadRequestException('Invalid category');
    }
    if (!this.isUrgency(urgency)) {
      throw new BadRequestException('Invalid urgency');
    }
    if (
      Number.isNaN(latitude) ||
      Number.isNaN(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      throw new BadRequestException('Valid latitude and longitude are required');
    }

    return {
      title,
      description,
      category,
      urgency,
      latitude,
      longitude,
      label,
      isEmergency: this.parseBoolean(raw.isEmergency),
    };
  }

  private parseBoolean(value: unknown, fallback = false): boolean {
    if (typeof value === 'boolean') return value;
    if (value == null || value === '') return fallback;
    const normalized = String(value).trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
    return fallback;
  }

  private assertFiles(files: Express.Multer.File[]) {
    if (files.length > MAX_FILES) {
      throw new BadRequestException(`At most ${MAX_FILES} media files allowed`);
    }

    for (const file of files) {
      const mime = file.mimetype;
      if (IMAGE_MIME.has(mime)) {
        if (file.size > MAX_IMAGE_BYTES) {
          throw new BadRequestException('Each image must be at most 5MB');
        }
        continue;
      }
      if (VIDEO_MIME.has(mime)) {
        if (file.size > MAX_VIDEO_BYTES) {
          throw new BadRequestException('Each video must be at most 50MB');
        }
        continue;
      }
      throw new BadRequestException(
        `Unsupported media type: ${mime || 'unknown'}`,
      );
    }
  }

  private mediaKind(mimeType: string): MediaKind {
    return IMAGE_MIME.has(mimeType) ? MediaKind.IMAGE : MediaKind.VIDEO;
  }

  private isHelpCategory(value: string | undefined): value is HelpCategory {
    return (
      !!value &&
      Object.values(HelpCategory).includes(value as HelpCategory)
    );
  }

  private isUrgency(value: string | undefined): value is Urgency {
    return !!value && Object.values(Urgency).includes(value as Urgency);
  }

  private parseRadiusKm(value?: number): number {
    const allowed = [1, 2, 5, 10];
    if (value === undefined || Number.isNaN(value)) {
      return NEARBY_RADIUS_KM;
    }
    if (!allowed.includes(value)) {
      throw new BadRequestException('radiusKm must be 1, 2, 5, or 10');
    }
    return value;
  }

  private parseOptionalEnum<T extends string>(
    value: string | undefined,
    enumObject: Record<string, T>,
    label: string,
  ): T | undefined {
    const raw = String(value ?? '')
      .trim()
      .toUpperCase();
    if (!raw) return undefined;
    if (!Object.values(enumObject).includes(raw as T)) {
      throw new BadRequestException(`Invalid ${label}`);
    }
    return raw as T;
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

  private async toEnrichedView(
    viewerId: string,
    row: {
      id: string;
      title: string;
      description: string;
      category: HelpCategory;
      urgency: Urgency;
      status: HelpRequestView['status'];
      isEmergency: boolean;
      authorId: string;
      createdAt: Date;
      updatedAt: Date;
      location: {
        id: string;
        latitude: number;
        longitude: number;
        label: string | null;
      };
      media: Array<{
        id: string;
        objectKey: string;
        mimeType: string;
        kind: MediaKind;
        sizeBytes: number;
        createdAt: Date;
      }>;
      emergencySimulation?: HelpRequestView['emergencySimulation'];
    },
  ): Promise<HelpRequestView> {
    const offerMap = await this.helpOfferService.enrichForViewer(viewerId, [
      row.id,
    ]);
    const feedbackMap = await this.enrichFeedbackForViewer(
      viewerId,
      [row],
      offerMap,
    );
    return this.toView(row, offerMap.get(row.id), feedbackMap.get(row.id));
  }

  private async enrichFeedbackForViewer(
    viewerId: string,
    rows: Array<{
      id: string;
      authorId: string;
      status: RequestStatus;
    }>,
    offerMap: Map<
      string,
      {
        offerCount: number;
        myOffer: HelpRequestView['myOffer'];
        acceptedOffer: HelpRequestView['acceptedOffer'];
      }
    >,
  ): Promise<Map<string, FeedbackEnrichment>> {
    const result = new Map<string, FeedbackEnrichment>();
    const resolvedAuthorIds = rows
      .filter(
        (row) =>
          row.authorId === viewerId &&
          row.status === RequestStatus.RESOLVED,
      )
      .map((row) => row.id);

    const feedbackRows =
      resolvedAuthorIds.length > 0
        ? await this.prisma.feedback.findMany({
            where: {
              helpRequestId: { in: resolvedAuthorIds },
              fromUserId: viewerId,
            },
            select: {
              id: true,
              helpRequestId: true,
              rating: true,
              comment: true,
            },
          })
        : [];

    const feedbackByPost = new Map(
      feedbackRows.map((row) => [row.helpRequestId, row]),
    );

    for (const row of rows) {
      if (row.authorId !== viewerId) {
        result.set(row.id, { myFeedback: null, feedbackPending: false });
        continue;
      }

      const existing = feedbackByPost.get(row.id);
      const myFeedback: FeedbackSummaryView | null = existing
        ? {
            id: existing.id,
            rating: existing.rating,
            comment: existing.comment,
          }
        : null;
      const acceptedOffer = offerMap.get(row.id)?.acceptedOffer ?? null;
      result.set(row.id, {
        myFeedback,
        feedbackPending:
          row.status === RequestStatus.RESOLVED &&
          !!acceptedOffer &&
          !myFeedback,
      });
    }

    return result;
  }

  private toView(
    row: {
      id: string;
      title: string;
      description: string;
      category: HelpCategory;
      urgency: Urgency;
      status: HelpRequestView['status'];
      isEmergency: boolean;
      authorId: string;
      createdAt: Date;
      updatedAt: Date;
      location: {
        id: string;
        latitude: number;
        longitude: number;
        label: string | null;
      };
      media: Array<{
        id: string;
        objectKey: string;
        mimeType: string;
        kind: MediaKind;
        sizeBytes: number;
        createdAt: Date;
      }>;
      emergencySimulation?: HelpRequestView['emergencySimulation'];
    },
    enrichment?: {
      offerCount: number;
      myOffer: HelpRequestView['myOffer'];
      acceptedOffer: HelpRequestView['acceptedOffer'];
    },
    feedback?: FeedbackEnrichment,
  ): HelpRequestView {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category,
      urgency: row.urgency,
      status: row.status,
      isEmergency: row.isEmergency,
      authorId: row.authorId,
      location: {
        id: row.location.id,
        latitude: row.location.latitude,
        longitude: row.location.longitude,
        label: row.location.label,
      },
      media: row.media.map((item) => ({
        id: item.id,
        objectKey: item.objectKey,
        url: `${this.publicBaseUrl}/${this.bucket}/${item.objectKey}`,
        mimeType: item.mimeType,
        kind: item.kind,
        sizeBytes: item.sizeBytes,
        createdAt: item.createdAt,
      })),
      emergencySimulation: row.emergencySimulation ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      offerCount: enrichment?.offerCount ?? 0,
      myOffer: enrichment?.myOffer ?? null,
      acceptedOffer: enrichment?.acceptedOffer ?? null,
      myFeedback: feedback?.myFeedback ?? null,
      feedbackPending: feedback?.feedbackPending ?? false,
    };
  }
}
