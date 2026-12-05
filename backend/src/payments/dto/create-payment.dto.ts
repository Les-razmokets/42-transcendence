import { IsInt, IsPositive } from 'class-validator';

export class CreatePaymentDto {
  @IsPositive()
  @IsInt()
  amount: number;
}
