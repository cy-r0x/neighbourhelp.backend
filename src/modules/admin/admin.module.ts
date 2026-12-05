import { Module } from '@nestjs/common';
import { JwtAuthModule } from '../../infra/auth/auth.module.js';
import { AdminController } from './controller/admin.controller.js';
import { AdminService } from './service/admin.service.js';

@Module({
  imports: [JwtAuthModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
