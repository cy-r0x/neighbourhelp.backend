import { Module } from '@nestjs/common';
import { ModerationModule } from '../moderation/moderation.module.js';
import { NotificationModule } from '../notification/notification.module.js';
import { UserModule } from '../user/user.module.js';
import { HelpRequestController } from './controller/help-request.controller.js';
import { HelpOfferService } from './service/help-offer.service.js';
import { HelpRequestService } from './service/help-request.service.js';

@Module({
  imports: [UserModule, NotificationModule, ModerationModule],
  controllers: [HelpRequestController],
  providers: [HelpRequestService, HelpOfferService],
  exports: [HelpRequestService, HelpOfferService],
})
export class HelpRequestModule {}
