import { Injectable } from "@nestjs/common";
import { CreatePaymentDto } from "./dto/create-payment.dto";

@Injectable()
export class PaymentsService {

	async createOrUpdate(userId: string, id: string, dto: CreatePaymentDto){}
}