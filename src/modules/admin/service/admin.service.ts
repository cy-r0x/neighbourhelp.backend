import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ReportStatus,
  RequestStatus,
  Role,
} from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type {
  AdminAuditPage,
  AdminEmergencyPage,
  AdminStats,
  AdminUserPage,
  AdminUserRow,
} from '../types/admin.types.js';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async getStats(): Promise<AdminStats> {
    const [
      users,
      pendingReports,
      emergencySimulations,
      moderationAudits,
      statusGroups,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.report.count({ where: { status: ReportStatus.PENDING } }),
      this.prisma.emergencySimulation.count(),
      this.prisma.moderationAudit.count(),
      this.prisma.helpRequest.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const postsByStatus: Record<string, number> = {};
    for (const status of Object.values(RequestStatus)) {
      postsByStatus[status] = 0;
    }
    for (const row of statusGroups) {
      postsByStatus[row.status] = row._count._all;
    }

    return {
      users,
      postsByStatus,
      pendingReports,
      emergencySimulations,
      moderationAudits,
    };
  }

  async listUsers(
    options: { cursor?: string; limit?: number } = {},
  ): Promise<AdminUserPage> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.user.findMany({
      where: cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              {
                createdAt: cursor.createdAt,
                id: { lt: cursor.id },
              },
            ],
          }
        : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isVerified: true,
        createdAt: true,
      },
    });

    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return {
      items: page.map(
        (row): AdminUserRow => ({
          ...row,
          cursor: this.encodeCursor(row.createdAt, row.id),
        }),
      ),
      nextCursor,
    };
  }

  async updateUserRole(
    actorId: string,
    userId: string,
    roleRaw: unknown,
  ): Promise<AdminUserRow> {
    const role = String(roleRaw ?? '')
      .trim()
      .toUpperCase();
    if (!Object.values(Role).includes(role as Role)) {
      throw new BadRequestException('Invalid role');
    }
    const nextRole = role as Role;

    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isVerified: true,
        createdAt: true,
      },
    });
    if (!target) {
      throw new NotFoundException('User not found');
    }

    if (target.role === Role.ADMIN && nextRole !== Role.ADMIN) {
      const adminCount = await this.prisma.user.count({
        where: { role: Role.ADMIN },
      });
      if (adminCount <= 1) {
        throw new BadRequestException('Cannot demote the last admin');
      }
      if (target.id === actorId) {
        throw new BadRequestException('You cannot demote your own admin role');
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { role: nextRole },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isVerified: true,
        createdAt: true,
      },
    });

    return {
      ...updated,
      cursor: this.encodeCursor(updated.createdAt, updated.id),
    };
  }

  async listEmergencySimulations(
    options: { cursor?: string; limit?: number } = {},
  ): Promise<AdminEmergencyPage> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.emergencySimulation.findMany({
      where: cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              {
                createdAt: cursor.createdAt,
                id: { lt: cursor.id },
              },
            ],
          }
        : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      include: {
        helpRequest: {
          select: { id: true, title: true, status: true },
        },
        reporter: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return {
      items: page.map((row) => ({
        id: row.id,
        isTest: row.isTest,
        notes: row.notes,
        createdAt: row.createdAt,
        helpRequest: row.helpRequest,
        reporter: row.reporter,
        cursor: this.encodeCursor(row.createdAt, row.id),
      })),
      nextCursor,
    };
  }

  async listAudits(
    options: { cursor?: string; limit?: number } = {},
  ): Promise<AdminAuditPage> {
    const take = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const cursor = this.decodeCursor(options.cursor);

    const rows = await this.prisma.moderationAudit.findMany({
      where: cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              {
                createdAt: cursor.createdAt,
                id: { lt: cursor.id },
              },
            ],
          }
        : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      include: {
        helpRequest: {
          select: { id: true, title: true, status: true },
        },
        actor: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > take && last
        ? this.encodeCursor(last.createdAt, last.id)
        : null;

    return {
      items: page.map((row) => ({
        id: row.id,
        decision: row.decision,
        note: row.note,
        createdAt: row.createdAt,
        helpRequest: row.helpRequest,
        actor: row.actor,
        cursor: this.encodeCursor(row.createdAt, row.id),
      })),
      nextCursor,
    };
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
