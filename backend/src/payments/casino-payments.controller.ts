import {
  Controller,
  Get,
  SerializeOptions,
  Param,
  Query,
  ParseUUIDPipe,
} from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { RequireCasinoRole } from '../casinos/utils/casinos-role.decorator';
import { CasinoPaymentsQueryDto } from './dto/casino-payments-query.dto';
import { casinoPaymentsSchema } from '@transcendence/shared';

@Controller('casinos/:casinoId/payments')
export class CasinoPaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  // Liste les paiements d'un casino et leurs totaux, pour le staff (FLOOR
  // minimum).
  @RequireCasinoRole('FLOOR')
  @Get()
  @SerializeOptions({ schema: casinoPaymentsSchema })
  findForCasino(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Query() query: CasinoPaymentsQueryDto,
  ) {
    return this.paymentsService.findForCasino(casinoId, query);
  }
}
