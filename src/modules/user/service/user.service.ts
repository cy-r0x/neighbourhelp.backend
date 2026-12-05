import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { User } from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type { PublicUser } from '../types/user.types.js';

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  async blockUser(
    blockerId: string,
    blockedId: string,
  ): Promise<{ ok: true }> {
    const targetId = String(blockedId ?? '').trim();
    if (!targetId) {
      throw new BadRequestException('User id is required');
    }
    if (targetId === blockerId) {
      throw new BadRequestException('You cannot block yourself');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true },
    });
    if (!target) {
      throw new NotFoundException('User not found');
    }

    await this.prisma.userBlock.upsert({
      where: {
        blockerId_blockedId: {
          blockerId,
          blockedId: targetId,
        },
      },
      create: { blockerId, blockedId: targetId },
      update: {},
    });

    return { ok: true };
  }

  async unblockUser(
    blockerId: string,
    blockedId: string,
  ): Promise<{ ok: true }> {
    const targetId = String(blockedId ?? '').trim();
    if (!targetId) {
      throw new BadRequestException('User id is required');
    }

    await this.prisma.userBlock.deleteMany({
      where: { blockerId, blockedId: targetId },
    });

    return { ok: true };
  }

  async updateMe(
    userId: string,
    raw: Record<string, unknown>,
  ): Promise<PublicUser> {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!existing) {
      throw new NotFoundException('User not found');
    }

    const name =
      raw.name !== undefined ? String(raw.name).trim() : existing.name;
    const phoneRaw =
      raw.phone !== undefined ? String(raw.phone).trim() : undefined;
    const phone =
      raw.phone !== undefined ? phoneRaw || null : existing.phone;

    if (!name) {
      throw new BadRequestException('Name is required');
    }
    if (name.length > 80) {
      throw new BadRequestException('Name must be at most 80 characters');
    }
    if (phone && phone.length > 32) {
      throw new BadRequestException('Phone must be at most 32 characters');
    }

    const hasLocationUpdate =
      raw.latitude !== undefined || raw.longitude !== undefined;

    if (hasLocationUpdate) {
      const latitude = Number(raw.latitude);
      const longitude = Number(raw.longitude);
      if (
        Number.isNaN(latitude) ||
        Number.isNaN(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        throw new BadRequestException(
          'Valid latitude and longitude are required',
        );
      }

      const label =
        raw.label !== undefined
          ? String(raw.label).trim() || null
          : undefined;

      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.location.update({
          where: { id: existing.locationId },
          data: {
            latitude,
            longitude,
            ...(label !== undefined ? { label } : {}),
          },
        });

        return tx.user.update({
          where: { id: userId },
          data: { name, phone },
        });
      });

      return this.toPublicUser(updated);
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { name, phone },
    });

    return this.toPublicUser(updated);
  }

  private toPublicUser(user: User): PublicUser {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      isVerified: user.isVerified,
      locationId: user.locationId,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
