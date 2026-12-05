import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  Roles,
  RolesGuard,
} from '../../../infra/auth/index.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { AdminService } from '../service/admin.service.js';

@Controller('admin')
@UseGuards(RolesGuard)
@Roles('ADMIN')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('stats')
  getStats() {
    return this.adminService.getStats();
  }

  @Get('users')
  listUsers(
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.listUsers({
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Patch('users/:id/role')
  updateUserRole(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.adminService.updateUserRole(user.sub, id, body.role);
  }

  @Get('emergency-simulations')
  listEmergencies(
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.listEmergencySimulations({
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('audits')
  listAudits(
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.listAudits({
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
