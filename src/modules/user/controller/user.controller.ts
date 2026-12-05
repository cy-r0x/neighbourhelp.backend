import { Body, Controller, Patch } from '@nestjs/common';
import { CurrentUser } from '../../../infra/auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { UserService } from '../service/user.service.js';

@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Patch('me')
  updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() body: Record<string, unknown>,
  ) {
    return this.userService.updateMe(user.sub, body);
  }
}
