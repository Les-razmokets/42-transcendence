import {
  Post,
  Get,
  Controller,
  ParseUUIDPipe,
  Param,
  Body,
  SerializeOptions,
} from '@nestjs/common';
import {
  createPaymentResponseSchema,
  myPaymentSchema,
} from '@transcendence/shared';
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
  @SerializeOptions({ schema: createPaymentResponseSchema })
  createPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.paymentsService.createOrUpdate(user.id, id, dto);
  }

  @Get('payments/me')
  @SerializeOptions({ schema: myPaymentSchema })
  findMine(@CurrentUser() user: AuthenticatedUser) {
    return this.paymentsService.findMine(user.id);
  }
}
