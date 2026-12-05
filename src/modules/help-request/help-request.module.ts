import { Module } from '@nestjs/common';
import { HelpRequestController } from './controller/help-request.controller.js';
import { HelpOfferService } from './service/help-offer.service.js';
import { HelpRequestService } from './service/help-request.service.js';

@Module({
  controllers: [HelpRequestController],
  providers: [HelpRequestService, HelpOfferService],
  exports: [HelpRequestService, HelpOfferService],
})
export class HelpRequestModule {}
