import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { JwtAuthModule } from './infra/auth/auth.module.js';
import { JwtAuthGuard } from './infra/auth/guards/jwt-auth.guard.js';
import { MinioModule } from './infra/minio/minio.module.js';
import { PrismaModule } from './infra/prisma/prisma.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ConversationModule } from './modules/conversation/conversation.module.js';
import { HelpRequestModule } from './modules/help-request/help-request.module.js';
import { ModerationModule } from './modules/moderation/moderation.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { UserModule } from './modules/user/user.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    MinioModule,
    JwtAuthModule,
    AuthModule,
    UserModule,
    HelpRequestModule,
    ConversationModule,
    NotificationModule,
    ModerationModule,
    AdminModule,
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'neighbourhelp.backend',
    }),
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
  ],
})
export class AppModule {}
