import { Module } from '@nestjs/common';
import { JwtAuthModule } from '../../infra/auth/auth.module.js';
import { ModerationController } from './controller/moderation.controller.js';
import { ModerationService } from './service/moderation.service.js';

@Module({
  imports: [JwtAuthModule],
  controllers: [ModerationController],
  providers: [ModerationService],
  exports: [ModerationService],
})
export class ModerationModule {}
