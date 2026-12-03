import {
  SerializeOptions,
  Post,
  Controller,
  ParseUUIDPipe,
  Param,
  Body,
} from '@nestjs/common';
import { paymentSchema } from '@transcendence/shared';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { Roles } from '../auth/utils/roles.decorator';
import { Role } from '../generated/prisma/client';
import { PaymentsService } from './payments.service';
import { CurrentUser } from '../auth/utils/current-user.decorator';
import type { AuthenticatedUser } from '../auth/utils/auth-request';

@Roles(Role.USER)
@Controller()
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('reservations/:id/payment')
  createPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.paymentsService.createOrUpdate(user.id, id, dto);
  }
}
