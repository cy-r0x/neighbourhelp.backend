import { Module } from '@nestjs/common';
import { NotificationController } from './controller/notification.controller.js';
import { NotificationService } from './service/notification.service.js';

@Module({
  controllers: [NotificationController],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationModule {}
