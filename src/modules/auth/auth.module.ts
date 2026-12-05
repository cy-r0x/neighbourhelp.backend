import { Module } from '@nestjs/common';
import { JwtAuthModule } from '../../infra/auth/auth.module.js';
import { UserModule } from '../user/user.module.js';
import { AuthController } from './controller/auth.controller.js';
import { AdminBootstrapService } from './service/admin-bootstrap.service.js';
import { AuthService } from './service/auth.service.js';

@Module({
  imports: [JwtAuthModule, UserModule],
  controllers: [AuthController],
  providers: [AuthService, AdminBootstrapService],
})
export class AuthModule {}
