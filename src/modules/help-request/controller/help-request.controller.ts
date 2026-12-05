import {
  Controller,
  Post,
  UploadedFiles,
  UseInterceptors,
  Body,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { CurrentUser } from '../../../infra/auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { HelpRequestService } from '../service/help-request.service.js';

@Controller('help-requests')
export class HelpRequestController {
  constructor(private readonly helpRequestService: HelpRequestService) {}

  @Post()
  @UseInterceptors(
    FilesInterceptor('media', 5, {
      storage: memoryStorage(),
      limits: {
        fileSize: 50 * 1024 * 1024,
        files: 5,
      },
    }),
  )
  create(
    @CurrentUser() user: JwtPayload,
    @Body() body: Record<string, string>,
    @UploadedFiles() files?: Express.Multer.File[],
  ) {
    return this.helpRequestService.create(user.sub, body, files ?? []);
  }
}
