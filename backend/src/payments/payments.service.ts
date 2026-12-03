import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from './stripe.service';
import { Prisma } from '../generated/prisma/client';
import { isValidBuyIn, PaymentStatus, ReservationStatus } from '@transcendence/shared';
import { table } from 'console';

const PAYMENT_DELAY_MS = 15 * 60 * 1000;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly stripeService: StripeService,
  ) {}
  async createOrUpdate(userId: string, id: string, dto: CreatePaymentDto) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { id: id, userId: userId },
      include: { payment: true, seat: { include: { table: true } } },
    });
	const expiresAt = new Date(reservation?.createdAt) + PAYMENT_DELAY_MS;
	if (!reservation)
		throw new NotFoundException('');
	if (reservation.status !== ReservationStatus.PENDING_PAYMENT)
		throw new ConflictException('');
	if (new Date() >= expiresAt)
		throw new ConflictException('');
	isValidBuyIn(dto.amount, table.bigblind * 100)

	if (reservation.payment)
	{
		if (reservation.payment.status === PaymentStatus.SUCCEEDED || reservation.payment.status === PaymentStatus.REFUNDED)
			throw new ConflictException('');
		if (reservation.payment.status === PaymentStatus.PENDING || reservation.payment.status === PaymentStatus.FAILED)
			this.stripeService.client.paymentIntents.update(payment)
	}
  }
}
