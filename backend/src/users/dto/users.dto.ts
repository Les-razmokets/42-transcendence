import {
  OAUTH_PSEUDO_PREFIX,
  PSEUDO_MAX_LEN,
  PSEUDO_PATTERN,
} from '@transcendence/shared';
import { Transform } from 'class-transformer';
import {
  IsString,
  IsEmail,
  IsStrongPassword,
  IsDate,
  IsPhoneNumber,
  MinLength,
  MaxLength,
  MaxDate,
  IsNotEmpty,
  IsOptional,
  Matches,
  MinDate,
} from 'class-validator';
import { Anonymize } from '../utils/anonymization.utils';
import { PartialType, PickType } from '@nestjs/mapped-types';

export const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
export const trimToLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
const eighteenYearsAgo = () => {
  const date = new Date();
  date.setFullYear(date.getFullYear() - 18);
  return date;
};
const toDate = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return value;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10) === value ? date : value;
};

export class UsersCreationDto {
  @Anonymize('Deleted')
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  firstName: string;

  @Anonymize('User')
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  lastName: string;

  @Anonymize((userId) => `deleted-${userId}`)
  @Transform(trimToLower)
  @IsString()
  @MinLength(1)
  @MaxLength(PSEUDO_MAX_LEN)
  @Matches(PSEUDO_PATTERN, {
    message: 'pseudo: letters, numbers, "_" and "-" only',
  })
  @Matches(new RegExp(`^(?!${OAUTH_PSEUDO_PREFIX})`), {
    message: `pseudo: the "${OAUTH_PSEUDO_PREFIX}" prefix is reserved`,
  })
  pseudo: string;

  @Anonymize((userId) => `deleted-${userId}@example.invalid`)
  @Transform(trimToLower)
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @IsStrongPassword()
  @MaxLength(128)
  password: string;

  @Anonymize(() => new Date('1900-01-01T00:00:00.000Z'))
  @Transform(toDate)
  @IsDate()
  @MaxDate(eighteenYearsAgo, {
    message: 'You must be eighteen to register.',
  })
  @MinDate(new Date('1900-01-01'), {
    message: 'birthDate is too far in the past',
  })
  birthDate: Date;

  @Anonymize(null)
  @IsOptional()
  @IsString()
  @IsPhoneNumber('CH')
  phone?: string;
}

// DELETE /users/me body. password is optional: 42-only accounts have none (checked in verifyDeletion).
export class UsersDeleteDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

// PATCH /users/me body. PickType keeps only these 4 fields WITH their registration validators;
// PartialType makes each one optional. Email and birthDate are not editable on purpose.
export class UpdateMeDto extends PartialType(
  PickType(UsersCreationDto, [
    'firstName',
    'lastName',
    'pseudo',
    'phone',
  ] as const),
) {}
