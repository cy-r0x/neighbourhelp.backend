import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  Roles,
  RolesGuard,
} from '../../../infra/auth/index.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { ModerationService } from '../service/moderation.service.js';

@Controller('moderation')
@UseGuards(RolesGuard)
@Roles('MODERATOR', 'ADMIN')
export class ModerationController {
  constructor(private readonly moderationService: ModerationService) {}

  @Get('queue')
  listQueue(
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.moderationService.listQueue({
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('posts/:id/dismiss')
  dismiss(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const note =
      body.note != null ? String(body.note) : undefined;
    return this.moderationService.dismiss(user.sub, id, note);
  }

  @Post('posts/:id/remove')
  remove(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const note =
      body.note != null ? String(body.note) : undefined;
    return this.moderationService.remove(user.sub, id, note);
  }
}
