import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { Role } from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';

const ADMIN_EMAIL = 'admin@admin.com';
const ADMIN_PASSWORD = '123456';
/** Dhaka — placeholder profile pin for the seeded admin. */
const ADMIN_LAT = 23.8103;
const ADMIN_LNG = 90.4125;

@Injectable()
export class AdminBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(AdminBootstrapService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    const existing = await this.prisma.user.findUnique({
      where: { email: ADMIN_EMAIL },
      select: { id: true, role: true },
    });

    if (existing) {
      if (existing.role !== Role.ADMIN) {
        await this.prisma.user.update({
          where: { id: existing.id },
          data: { role: Role.ADMIN },
        });
        this.logger.log(`Ensured ${ADMIN_EMAIL} has ADMIN role`);
      }
      return;
    }

    const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 10);

    await this.prisma.$transaction(async (tx) => {
      const location = await tx.location.create({
        data: {
          latitude: ADMIN_LAT,
          longitude: ADMIN_LNG,
          label: 'Dhaka',
        },
      });

      await tx.user.create({
        data: {
          name: 'Admin',
          email: ADMIN_EMAIL,
          passwordHash,
          role: Role.ADMIN,
          isVerified: true,
          locationId: location.id,
        },
      });
    });

    this.logger.log(`Seeded admin user ${ADMIN_EMAIL}`);
  }
}
