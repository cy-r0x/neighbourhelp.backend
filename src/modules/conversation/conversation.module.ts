import { Module } from '@nestjs/common';
import { ConversationController } from './controller/conversation.controller.js';
import { ConversationService } from './service/conversation.service.js';

@Module({
  controllers: [ConversationController],
  providers: [ConversationService],
  exports: [ConversationService],
})
export class ConversationModule {}
