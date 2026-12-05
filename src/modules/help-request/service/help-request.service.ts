import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HelpCategory,
  MediaKind,
  Urgency,
} from '../../../infra/prisma/generated/client.js';
import { MinioService } from '../../../infra/minio/minio.service.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type { CreateHelpRequestDto } from '../dto/help-request.dto.js';
import type { HelpRequestView } from '../types/help-request.types.js';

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
