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
  Prisma,
  ReportReason,
  Urgency,
} from '../../../infra/prisma/generated/client.js';
import { MinioService } from '../../../infra/minio/minio.service.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  CreateHelpRequestDto,
  UpdateHelpRequestDto,
} from '../dto/help-request.dto.js';
import type {
  HelpRequestView,
  NearbyHelpRequestView,
} from '../types/help-request.types.js';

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

@Injectable()
export class HelpRequestService {
  private readonly publicBaseUrl: string;
  private readonly bucket: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly minio: MinioService,
    config: ConfigService,
  ) {
    this.bucket = config.get<string>('MINIO_BUCKET') ?? 'neighbourhelp';
    this.publicBaseUrl = (
      config.get<string>('MINIO_PUBLIC_URL') ?? 'http://localhost:9000'
    ).replace(/\/$/, '');
  }

  async listNearby(
    viewerId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: NearbyHelpRequestView[]; nextCursor: string | null }> {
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
      WHERE nearby.distance_km <= ${NEARBY_RADIUS_KM}
      ${cursorSql}
      ORDER BY nearby."createdAt" DESC, nearby.id DESC
      LIMIT ${take + 1}
    `;

    const pageRows = rows.slice(0, take);
    const ids = pageRows.map((row) => row.id);
    if (ids.length === 0) {
      return { items: [], nextCursor: null };
    }

    const distanceById = new Map(
      pageRows.map((row) => [row.id, Number(row.distance_km)]),
    );

    const fullRows = await this.prisma.helpRequest.findMany({
      where: { id: { in: ids } },
      include: {
        location: true,
        media: true,
        author: {
          select: { id: true, name: true },
        },
      },
    });

    const byId = new Map(fullRows.map((row) => [row.id, row]));
    const items = ids
      .map((id) => {
        const row = byId.get(id);
        if (!row) return null;
        const view = this.toView(row);
        return {
          ...view,
          distanceKm: Number((distanceById.get(id) ?? 0).toFixed(2)),
          author: {
            id: row.author.id,
            name: row.author.name,
          },
          cursor: this.encodeCursor(row.createdAt, row.id),
        } satisfies NearbyHelpRequestView;
      })
      .filter((item): item is NearbyHelpRequestView => item !== null);

    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return { items, nextCursor };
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
      },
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

  async create(
    authorId: string,
    raw: Record<string, string | undefined>,
    files: Express.Multer.File[],
  ): Promise<HelpRequestView> {
    const dto = this.parseCreateDto(raw);
    this.assertFiles(files);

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
        },
      });
    });

    return this.toView(created);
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
        },
        include: {
          location: true,
          media: true,
        },
      });
    });

    return this.toView(updated);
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
      select: { id: true, authorId: true },
    });
    if (!post) {
      throw new NotFoundException('Help request not found');
    }
    if (post.authorId === reporterId) {
      throw new BadRequestException('You cannot report your own post');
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
    };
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

  private toView(row: {
    id: string;
    title: string;
    description: string;
    category: HelpCategory;
    urgency: Urgency;
    status: HelpRequestView['status'];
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
  }): HelpRequestView {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category,
      urgency: row.urgency,
      status: row.status,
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
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
