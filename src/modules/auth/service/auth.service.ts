import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import type { User } from '../../../infra/prisma/generated/client.js';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';
import type { PublicUser } from '../../user/types/user.types.js';
import type { LoginDto, RefreshTokenDto, RegisterDto } from '../dto/auth.dto.js';
import type { AuthResponse, AuthTokens } from '../types/auth.types.js';

@Injectable()
export class AuthService {
  /** Capstone prototype OTP — no real SMS/email provider. */
  static readonly CAPSTONE_OTP = '123456';

  private static readonly DUMMY_PASSWORD_HASH = bcrypt.hashSync(
    '__invalid_user__',
    10,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponse> {
    this.assertRegisterInput(dto);

    if (dto.otp?.trim() !== AuthService.CAPSTONE_OTP) {
      throw new BadRequestException('Invalid OTP');
    }

    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });
    if (existing) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.$transaction(async (tx) => {
      const location = await tx.location.create({
        data: {
          latitude: dto.latitude,
          longitude: dto.longitude,
          label: dto.label,
        },
      });

      return tx.user.create({
        data: {
          name: dto.name.trim(),
          email: dto.email.toLowerCase(),
          phone: dto.phone,
          passwordHash,
          isVerified: true,
          locationId: location.id,
        },
      });
    });

    const tokens = await this.issueTokens(user);
    return { ...tokens, user: this.toPublicUser(user) };
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    this.assertLoginInput(dto);

    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });

    const passwordHash = user?.passwordHash ?? AuthService.DUMMY_PASSWORD_HASH;
    const matches = await bcrypt.compare(dto.password, passwordHash);

    if (!user || !matches) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const tokens = await this.issueTokens(user);
    return { ...tokens, user: this.toPublicUser(user) };
  }

  async refresh(dto: RefreshTokenDto): Promise<AuthTokens> {
    if (!dto.refreshToken?.trim()) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const tokenHash = this.hashToken(dto.refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    return this.issueTokens(stored.user);
  }

  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    const refreshToken = randomBytes(48).toString('hex');
    const refreshDays = Number(
      this.config.get<string>('JWT_REFRESH_EXPIRES_DAYS') ?? '7',
    );
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + refreshDays);

    await this.prisma.refreshToken.create({
      data: {
        tokenHash: this.hashToken(refreshToken),
        userId: user.id,
        expiresAt,
      },
    });

    return { accessToken, refreshToken };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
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

  private assertRegisterInput(dto: RegisterDto): void {
    if (!dto.name?.trim()) {
      throw new BadRequestException('Name is required');
    }
    if (dto.name.trim().length > 80) {
      throw new BadRequestException('Name must be at most 80 characters');
    }
    if (!dto.email?.trim() || !dto.password?.trim()) {
      throw new BadRequestException('Email and password are required');
    }
    if (!dto.email?.trim() && !dto.phone?.trim()) {
      throw new BadRequestException('Email or phone is required for OTP');
    }
    if (!dto.otp?.trim()) {
      throw new BadRequestException('OTP is required');
    }
    if (
      typeof dto.latitude !== 'number' ||
      typeof dto.longitude !== 'number' ||
      Number.isNaN(dto.latitude) ||
      Number.isNaN(dto.longitude)
    ) {
      throw new BadRequestException('Latitude and longitude are required');
    }
  }

  private assertLoginInput(dto: LoginDto): void {
    if (!dto.email?.trim() || !dto.password?.trim()) {
      throw new BadRequestException('Email and password are required');
    }
  }
}
