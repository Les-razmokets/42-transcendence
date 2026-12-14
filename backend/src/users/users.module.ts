import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PrismaModule } from '../prisma/prisma.module';
import { Argon2Hasher } from '../auth/argon2-hasher.service';
import { AdminUsersController } from './admin/admin-users.controller';
import { AdminUsersService } from './admin/admin-users.service';

@Module({
  imports: [PrismaModule],
  controllers: [UsersController, AdminUsersController],
  providers: [UsersService, AdminUsersService, Argon2Hasher],
  exports: [UsersService, Argon2Hasher],
})
export class UsersModule {}
