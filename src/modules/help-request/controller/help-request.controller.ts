import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { CurrentUser } from '../../../infra/auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { HelpRequestService } from '../service/help-request.service.js';

@Controller('help-requests')
export class HelpRequestController {
  constructor(private readonly helpRequestService: HelpRequestService) {}

  @Get('me')
  listMine(
    @CurrentUser() user: JwtPayload,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.helpRequestService.listMine(user.sub, {
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get()
  listNearby(
    @CurrentUser() user: JwtPayload,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('category') category?: string,
    @Query('urgency') urgency?: string,
    @Query('status') status?: string,
    @Query('radiusKm') radiusKm?: string,
  ) {
    return this.helpRequestService.listNearby(user.sub, {
      cursor,
      limit: limit ? Number(limit) : undefined,
      category,
      urgency,
      status,
      radiusKm: radiusKm ? Number(radiusKm) : undefined,
    });
  }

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

  @Post(':id/report')
  report(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.report(user.sub, id, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.update(user.sub, id, body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.helpRequestService.remove(user.sub, id);
  }
}
