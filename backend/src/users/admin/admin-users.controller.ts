import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  HttpCode,
  Patch,
  Query,
  SerializeOptions,
} from '@nestjs/common';
import {
  adminUserSchema,
  adminUsersPageSchema,
  Role,
} from '@transcendence/shared';
import { CurrentUser } from '../../auth/utils/current-user.decorator';
import { Roles } from '../../auth/utils/roles.decorator';
import { AdminUsersService } from './admin-users.service';
import { AdminUsersQueryDto, AdminUserUpdateDto } from '../dto/admin-users.dto';
import type { AuthenticatedUser } from '../../auth/utils/auth-request';

@Roles(Role.ADMIN)
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get()
  @SerializeOptions({ schema: adminUsersPageSchema })
  list(@Query() query: AdminUsersQueryDto) {
    return this.adminUsersService.list(query.page, query.limit, query.search);
  }

  @Get(':id')
  @SerializeOptions({ schema: adminUserSchema })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminUsersService.findOne(id);
  }

  @Patch(':id')
  @SerializeOptions({ schema: adminUserSchema })
  update(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminUserUpdateDto,
  ) {
    return this.adminUsersService.update(currentUser.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.adminUsersService.remove(currentUser.id, id);
  }
}
