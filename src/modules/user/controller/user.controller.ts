import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../../infra/auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { UserService } from '../service/user.service.js';

@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('me')
  getMe(@CurrentUser() user: JwtPayload) {
    return this.userService.getMe(user.sub);
  }

  @Patch('me')
  updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() body: Record<string, unknown>,
  ) {
    return this.userService.updateMe(user.sub, body);
  }

  @Post(':id/block')
  block(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.userService.blockUser(user.sub, id);
  }

  @Delete(':id/block')
  unblock(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.userService.unblockUser(user.sub, id);
  }
}
