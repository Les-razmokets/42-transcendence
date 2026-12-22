import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Res,
  SerializeOptions,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { Public } from '../auth/utils/public.decorator';
import { CurrentUser } from '../auth/utils/current-user.decorator';
import type { AuthenticatedUser } from '../auth/utils/auth-request';
import {
  publicUserSchema,
  myProfileWithMembershipsSchema,
  PublicUser,
  exportMyProfileCompleteSchema,
  type Language,
} from '@transcendence/shared';
import type { Response } from 'express';
import { COOKIE_NAME, cookieOptions } from '../auth/utils/cookie';
import { ConfigService } from '@nestjs/config';
import { UpdateMeDto, UsersDeleteDto } from './dto/users.dto';
import { CurrentSession } from '../auth/utils/current-session.decorator';
import type { VerifiedSession } from '../auth/utils/verified.session';
import { RequestLanguage } from '../common/request-language.decorator';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly config: ConfigService,
  ) {}

  @SerializeOptions({ schema: myProfileWithMembershipsSchema })
  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser) {
    const currentUser = this.usersService.me(user.id);
    return currentUser;
  }

  // basic response when we try GET /api/users/:id
  @SerializeOptions({ schema: publicUserSchema })
  @Public()
  @Get(':id')
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PublicUser> {
    const user = await this.usersService.findById(id);
    if (user.deletedAt) throw new NotFoundException();
    return user;
  }

  // GDPR erasure: confirm (password or fresh login), anonymize, then log the user out.
  @Delete('me')
  @HttpCode(204)
  async delete(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSession() session: VerifiedSession,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: UsersDeleteDto,
    @RequestLanguage() language: Language,
  ) {
    await this.usersService.verifyDeletion(user.id, session, dto);
    await this.usersService.deleteAccount(user.id, language);
    // clearCookie needs the same options as when the cookie was set (path, sameSite...),
    // minus maxAge, which would turn it back into a cookie that expires later.
    const { maxAge: _maxAge, ...clearOptions } = cookieOptions(this.config);
    res.clearCookie(COOKIE_NAME, clearOptions);
  }

  // GDPR access: everything we store about the user, as JSON. The schema strips secrets.
  @SerializeOptions({ schema: exportMyProfileCompleteSchema })
  @Get('me/export')
  async exportMe(
    @CurrentUser() user: AuthenticatedUser,
    @RequestLanguage() language: Language,
  ) {
    return await this.usersService.exportMe(user.id, language);
  }

  // GDPR rectification. Same response as GET /users/me, so the frontend can reuse it as is.
  @SerializeOptions({ schema: myProfileWithMembershipsSchema })
  @Patch('me')
  async updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateMeDto,
    @RequestLanguage() language: Language,
  ) {
    return await this.usersService.updateMe(user.id, dto, language);
  }
}
