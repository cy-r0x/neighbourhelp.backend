import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import type { User } from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  AuthorPublicView,
  PublicUser,
} from '../types/user.types.js';

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { location: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.toPublicUser(user, {
      id: user.location.id,
      latitude: user.location.latitude,
      longitude: user.location.longitude,
      label: user.location.label,
    });
  }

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
      include: { location: true },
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

    let email = existing.email;
    if (raw.email !== undefined) {
      const nextEmail = String(raw.email).trim().toLowerCase();
      if (!nextEmail || !nextEmail.includes('@')) {
        throw new BadRequestException('A valid email is required');
      }
      if (nextEmail !== existing.email) {
        const currentPassword = String(raw.currentPassword ?? '');
        if (!currentPassword) {
          throw new BadRequestException(
            'Current password is required to change email',
          );
        }
        const matches = await bcrypt.compare(
          currentPassword,
          existing.passwordHash,
        );
        if (!matches) {
          throw new UnauthorizedException('Current password is incorrect');
        }
        const taken = await this.prisma.user.findUnique({
          where: { email: nextEmail },
          select: { id: true },
        });
        if (taken && taken.id !== userId) {
          throw new ConflictException('Email is already registered');
        }
        email = nextEmail;
      }
    }

    let passwordHash = existing.passwordHash;
    if (raw.newPassword !== undefined) {
      const newPassword = String(raw.newPassword);
      const currentPassword = String(raw.currentPassword ?? '');
      if (!currentPassword) {
        throw new BadRequestException(
          'Current password is required to change password',
        );
      }
      if (newPassword.length < 8) {
        throw new BadRequestException(
          'New password must be at least 8 characters',
        );
      }
      const matches = await bcrypt.compare(
        currentPassword,
        existing.passwordHash,
      );
      if (!matches) {
        throw new UnauthorizedException('Current password is incorrect');
      }
      passwordHash = await bcrypt.hash(newPassword, 10);
    }

    const notifyNearbyPosts =
      raw.notifyNearbyPosts !== undefined
        ? Boolean(raw.notifyNearbyPosts)
        : existing.notifyNearbyPosts;
    const notifyOffers =
      raw.notifyOffers !== undefined
        ? Boolean(raw.notifyOffers)
        : existing.notifyOffers;
    const notifyMessages =
      raw.notifyMessages !== undefined
        ? Boolean(raw.notifyMessages)
        : existing.notifyMessages;

    const userData = {
      name,
      phone,
      email,
      passwordHash,
      notifyNearbyPosts,
      notifyOffers,
      notifyMessages,
    };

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
        const location = await tx.location.update({
          where: { id: existing.locationId },
          data: {
            latitude,
            longitude,
            ...(label !== undefined ? { label } : {}),
          },
        });

        const user = await tx.user.update({
          where: { id: userId },
          data: userData,
        });

        return { user, location };
      });

      return this.toPublicUser(updated.user, {
        id: updated.location.id,
        latitude: updated.location.latitude,
        longitude: updated.location.longitude,
        label: updated.location.label,
      });
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: userData,
    });

    return this.toPublicUser(updated, {
      id: existing.location.id,
      latitude: existing.location.latitude,
      longitude: existing.location.longitude,
      label: existing.location.label,
    });
  }

  async toPublicUser(
    user: User,
    location?: PublicUser['location'],
  ): Promise<PublicUser> {
    const ratings = await this.getRatingStats([user.id]);
    const stats = ratings.get(user.id) ?? { avg: null, count: 0 };
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      isVerified: user.isVerified,
      locationId: user.locationId,
      ratingAvg: stats.avg,
      ratingCount: stats.count,
      notifyNearbyPosts: user.notifyNearbyPosts,
      notifyOffers: user.notifyOffers,
      notifyMessages: user.notifyMessages,
      ...(location ? { location } : {}),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  async getAuthorViews(
    userIds: string[],
  ): Promise<Map<string, AuthorPublicView>> {
    const unique = [...new Set(userIds.filter(Boolean))];
    const result = new Map<string, AuthorPublicView>();
    if (unique.length === 0) return result;

    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true, isVerified: true },
    });
    const ratings = await this.getRatingStats(unique);

    for (const user of users) {
      const stats = ratings.get(user.id) ?? { avg: null, count: 0 };
      result.set(user.id, {
        id: user.id,
        name: user.name,
        isVerified: user.isVerified,
        ratingAvg: stats.avg,
        ratingCount: stats.count,
      });
    }

    return result;
  }

  async getRatingStats(
    userIds: string[],
  ): Promise<Map<string, { avg: number | null; count: number }>> {
    const result = new Map<string, { avg: number | null; count: number }>();
    for (const id of userIds) {
      result.set(id, { avg: null, count: 0 });
    }
    if (userIds.length === 0) return result;

    const rows = await this.prisma.feedback.groupBy({
      by: ['toUserId'],
      where: { toUserId: { in: userIds } },
      _avg: { rating: true },
      _count: { _all: true },
    });

    for (const row of rows) {
      const avg =
        row._avg.rating == null
          ? null
          : Math.round(row._avg.rating * 10) / 10;
      result.set(row.toUserId, {
        avg,
        count: row._count._all,
      });
    }

    return result;
  }
}
