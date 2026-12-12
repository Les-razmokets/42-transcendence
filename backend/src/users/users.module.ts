import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PrismaModule } from '../prisma/prisma.module';
import { Argon2Hasher } from '../auth/argon2-hasher.service';

@Module({
  imports: [PrismaModule],
  controllers: [UsersController],
  providers: [UsersService, Argon2Hasher],
  exports: [UsersService, Argon2Hasher],
})
export class UsersModule {}
