import { PartialType, PickType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { trim, UsersCreationDto } from './users.dto';
import { PaginationDto } from '../../casinos/dto/pagination.dto';
import { Role } from '@transcendence/shared';

export class AdminUsersQueryDto extends PaginationDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(254)
  search?: string;
}

export class AdminUserUpdateDto extends PartialType(
  PickType(UsersCreationDto, ['firstName', 'lastName', 'phone'] as const),
) {
  @IsOptional()
  @IsEnum(Role)
  role?: Role;
}
